import { expect, test } from 'vitest';
import { dropped, type Entry, type Item } from '../../src/files.ts';

const file = (name: string) => new File(['x'], name);

function leaf(path: string, content: File): Entry {
  return { isFile: true, isDirectory: false, fullPath: path, file: (done) => done(content) };
}

function folder(path: string, ...batches: Entry[][]): Entry {
  const rest = [...batches, []];
  return {
    isFile: false,
    isDirectory: true,
    fullPath: path,
    createReader: () => ({ readEntries: (done) => done(rest.shift() ?? []) }),
  };
}

const item = (entry: Entry | null, content: File | null = null): Item => ({
  kind: 'file',
  webkitGetAsEntry: () => entry,
  getAsFile: () => content,
});

test('files and folders are collected with their paths, and a folder is read in batches', async () => {
  const found = await dropped([
    item(null, file('single.xml')),
    item(
      folder(
        '/reports',
        [
          leaf('/reports/a.xml', file('a.xml')),
          folder('/reports/deep', [leaf('/reports/deep/b.xml', file('b.xml'))]),
        ],
        [leaf('/reports/c.xml', file('c.xml'))],
      ),
    ),
  ]);
  expect(found.map((input) => input.name)).toEqual([
    'single.xml',
    'reports/a.xml',
    'reports/deep/b.xml',
    'reports/c.xml',
  ]);
});

test('an item that is not a file is left out', async () => {
  const found = await dropped([
    { kind: 'string', webkitGetAsEntry: () => null, getAsFile: () => file('x') },
  ]);
  expect(found).toEqual([]);
});

test('a file that cannot be read makes the drop fail', async () => {
  const broken: Entry = {
    isFile: true,
    isDirectory: false,
    fullPath: '/x',
    file: (_, failed) => failed(new Error('gone')),
  };
  await expect(dropped([item(folder('/f', [broken]))])).rejects.toThrow('gone');
  await expect(
    dropped([item(folder('/f', [{ isFile: true, isDirectory: false, fullPath: '/y' }]))]),
  ).rejects.toThrow('not a file');
});

test('a folder that holds more files than the limit is cut off at the limit and one more, so that the limit is noticed', async () => {
  const many = Array.from({ length: 20_005 }, (_, number) =>
    leaf(`/f/${number}`, file(`${number}`)),
  );
  const found = await dropped([item(folder('/f', many))]);
  expect(found).toHaveLength(20_001);
});
