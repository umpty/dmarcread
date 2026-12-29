import { inflate } from './inflate.ts';
import { Refused } from './refuse.ts';

export type Entry = {
  readonly name: string;
  readonly directory: boolean;
  readonly method: number;
  readonly flags: number;
  readonly packed: number;
  readonly size: number;
  readonly crc: number;
  readonly offset: number;
};

const table = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (table[(crc ^ byte) & 255] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

const endLength = 22;
const maxComment = 65535;

function findEnd(bytes: Uint8Array): number {
  const data = view(bytes);
  const lowest = Math.max(0, bytes.length - endLength - maxComment);
  for (let at = bytes.length - endLength; at >= lowest; at -= 1) {
    if (
      data.getUint32(at, true) === 0x06054b50 &&
      at + endLength + data.getUint16(at + 20, true) === bytes.length
    ) {
      return at;
    }
  }
  throw new Refused('the zip file has no end record: it is cut off or not a zip file');
}

/** Reads the list of files of a zip file from its central directory, which says where each file is. */
export function entries(bytes: Uint8Array, limit: number): { list: Entry[]; more: number } {
  const data = view(bytes);
  const end = findEnd(bytes);
  const count = data.getUint16(end + 10, true);
  const size = data.getUint32(end + 12, true);
  const start = data.getUint32(end + 16, true);
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) {
    throw new Refused('zip64 files are not read');
  }
  if (start + size > end) {
    throw new Refused('the zip directory points outside the file: it is damaged');
  }
  const decoder = new TextDecoder();
  const list: Entry[] = [];
  let at = start;
  for (let number = 0; number < count; number += 1) {
    if (list.length >= limit) {
      return { list, more: count - number };
    }
    if (at + 46 > end || data.getUint32(at, true) !== 0x02014b50) {
      throw new Refused('the zip directory is damaged');
    }
    const name = data.getUint16(at + 28, true);
    const extra = data.getUint16(at + 30, true);
    const comment = data.getUint16(at + 32, true);
    if (at + 46 + name + extra + comment > end) {
      throw new Refused('the zip directory is damaged');
    }
    const packed = data.getUint32(at + 20, true);
    const unpacked = data.getUint32(at + 24, true);
    if (packed === 0xffffffff || unpacked === 0xffffffff) {
      throw new Refused('zip64 files are not read');
    }
    const label = decoder.decode(bytes.subarray(at + 46, at + 46 + name));
    list.push({
      name: label,
      directory: label.endsWith('/'),
      method: data.getUint16(at + 10, true),
      flags: data.getUint16(at + 8, true),
      packed,
      size: unpacked,
      crc: data.getUint32(at + 16, true),
      offset: data.getUint32(at + 42, true),
    });
    at += 46 + name + extra + comment;
  }
  return { list, more: 0 };
}

/** Unpacks one file of a zip file, and checks it against the size and the checksum that the zip file states. */
export async function extract(
  bytes: Uint8Array<ArrayBuffer>,
  entry: Entry,
  limit: number,
): Promise<Uint8Array<ArrayBuffer>> {
  if (entry.flags & 1) {
    throw new Refused('the file is encrypted');
  }
  if (entry.size > limit) {
    throw new Refused(`it unpacks to more than ${Math.floor(limit / 1024 / 1024)} MiB`);
  }
  const data = view(bytes);
  const at = entry.offset;
  if (at + 30 > bytes.length || data.getUint32(at, true) !== 0x04034b50) {
    throw new Refused('the zip file is damaged: a file starts where there is none');
  }
  const from = at + 30 + data.getUint16(at + 26, true) + data.getUint16(at + 28, true);
  if (from + entry.packed > bytes.length) {
    throw new Refused('the zip file is cut off');
  }
  const packed = bytes.slice(from, from + entry.packed);
  let out: Uint8Array<ArrayBuffer>;
  if (entry.method === 0) {
    out = packed;
  } else if (entry.method === 8) {
    out = await inflate(packed, 'deflate-raw', limit);
  } else {
    throw new Refused(`compression method ${entry.method} is not read`);
  }
  if (out.length !== entry.size || crc32(out) !== entry.crc) {
    throw new Refused(
      'the file does not match the size or checksum in the zip file: it is damaged',
    );
  }
  return out;
}
