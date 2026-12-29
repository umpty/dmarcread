import { expect, test } from 'vitest';
import { inflate } from '../../src/inflate.ts';
import { Refused } from '../../src/refuse.ts';
import { crc32, entries, extract } from '../../src/zip.ts';
import { bytes, gzip, zip } from '../support/generate.ts';

const text = bytes('hello hello hello hello');
const mebi = 1024 * 1024;

test('gzip is unpacked', async () => {
  expect(await inflate(await gzip(text), 'gzip', mebi)).toEqual(text);
});

test('data that unpacks past the limit is stopped, however small it is', async () => {
  const bomb = await gzip(new Uint8Array(300 * mebi));
  expect(bomb.length).toBeLessThan(400 * 1024);
  const started = performance.now();
  await expect(inflate(bomb, 'gzip', 8 * mebi)).rejects.toThrow(/more than 8 MiB/);
  expect(performance.now() - started).toBeLessThan(5000);
});

test('damaged and cut off data is refused', async () => {
  const good = await gzip(bytes('x'.repeat(5000)));
  await expect(inflate(good.slice(0, 20), 'gzip', mebi)).rejects.toBeInstanceOf(Refused);
  await expect(inflate(new Uint8Array([1, 2, 3, 4, 5]), 'gzip', mebi)).rejects.toBeInstanceOf(
    Refused,
  );
  await expect(
    inflate(new Uint8Array([0xff, 0xff, 0xff]), 'deflate-raw', mebi),
  ).rejects.toBeInstanceOf(Refused);
});

test('the crc of a known text', () => {
  expect(crc32(bytes('123456789'))).toBe(0xcbf43926);
});

test('a zip file lists its files and unpacks them, stored or deflated', async () => {
  const file = await zip([
    { name: 'a.xml', data: text },
    { name: 'dir/', data: new Uint8Array(0), stored: true },
    { name: 'b.xml', data: bytes('stored'), stored: true },
  ]);
  const { list, more } = entries(file, 10);
  expect(list.map((entry) => entry.name)).toEqual(['a.xml', 'dir/', 'b.xml']);
  expect(more).toBe(0);
  expect(list[1]?.directory).toBe(true);
  expect(await extract(file, list[0] ?? fail(), mebi)).toEqual(text);
  expect(await extract(file, list[2] ?? fail(), mebi)).toEqual(bytes('stored'));
});

function fail(): never {
  throw new Error('missing');
}

test('only as many files as the limit are listed, and the rest is counted', async () => {
  const file = await zip(
    Array.from({ length: 5 }, (_, index) => ({ name: `f${index}`, data: text })),
  );
  expect(entries(file, 3)).toMatchObject({ more: 2 });
});

test('a zip file that is cut off, empty of structure or damaged is refused', async () => {
  const file = await zip([{ name: 'a.xml', data: text }]);
  expect(() => entries(file.slice(0, file.length - 10), 10)).toThrow(/no end record/);
  expect(() => entries(file.slice(0, 40), 10)).toThrow(/no end record/);
  expect(() => entries(new Uint8Array(100), 10)).toThrow(/no end record/);
  const moved = file.slice();
  new DataView(moved.buffer).setUint32(moved.length - 6, 0x7fffffff, true);
  expect(() => entries(moved, 10)).toThrow(/outside the file/);
  const broken = file.slice();
  const directory = new DataView(broken.buffer).getUint32(broken.length - 6, true);
  broken[directory] = 0;
  expect(() => entries(broken, 10)).toThrow(/directory is damaged/);
});

test('a fake end record inside the comment does not move the directory', async () => {
  const inner = await zip([{ name: 'a.xml', data: text }]);
  const fake = new TextDecoder('latin1').decode(inner.slice(inner.length - 22));
  const file = await zip([{ name: 'a.xml', data: text }], `x${fake}`);
  expect(entries(file, 10).list.map((entry) => entry.name)).toEqual(['a.xml']);
});

test('an entry whose size or checksum is not true is refused', async () => {
  const file = await zip([{ name: 'a.xml', data: text, stored: true }]);
  const listed = entries(file, 10).list[0] ?? fail();
  await expect(extract(file, { ...listed, crc: listed.crc + 1 }, mebi)).rejects.toThrow(/checksum/);
  await expect(extract(file, { ...listed, size: listed.size + 1 }, mebi)).rejects.toThrow(
    /checksum/,
  );
});

test('an entry that is encrypted, too large, of another method, or cut off is refused', async () => {
  const file = await zip([{ name: 'a.xml', data: text }]);
  const listed = entries(file, 10).list[0] ?? fail();
  await expect(extract(file, { ...listed, flags: 1 }, mebi)).rejects.toThrow(/encrypted/);
  await expect(extract(file, listed, 5)).rejects.toThrow(/more than/);
  await expect(extract(file, { ...listed, method: 12 }, mebi)).rejects.toThrow(/method 12/);
  await expect(extract(file, { ...listed, offset: file.length - 3 }, mebi)).rejects.toThrow(
    /damaged/,
  );
  await expect(extract(file, { ...listed, packed: file.length }, mebi)).rejects.toThrow(/cut off/);
});

test('an entry that lies about its size cannot unpack past the limit', async () => {
  const big = await zip([{ name: 'z.xml', data: new Uint8Array(40 * mebi) }]);
  const listed = entries(big, 10).list[0] ?? fail();
  await expect(extract(big, { ...listed, size: 100 }, 2 * mebi)).rejects.toThrow(/more than 2 MiB/);
});

test('zip64 is named and not read', async () => {
  const file = await zip([{ name: 'a.xml', data: text }]);
  const changed = file.slice();
  new DataView(changed.buffer).setUint16(changed.length - 12, 0xffff, true);
  expect(() => entries(changed, 10)).toThrow(/zip64/);
});
