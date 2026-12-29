import { limits } from './ingest.ts';
import type { Input } from './run.ts';

type Reader = {
  readEntries(done: (batch: Entry[]) => void, failed: (error: unknown) => void): void;
};

export type Entry = {
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly fullPath: string;
  readonly file?: (done: (file: File) => void, failed: (error: unknown) => void) => void;
  readonly createReader?: () => Reader;
};

export type Item = {
  readonly kind: string;
  webkitGetAsEntry(): Entry | null;
  getAsFile(): File | null;
};

function readFile(entry: Entry): Promise<File> {
  const { file } = entry;
  return new Promise((resolve, reject) =>
    file === undefined ? reject(new Error('not a file')) : file.call(entry, resolve, reject),
  );
}

function readBatch(reader: Reader): Promise<Entry[]> {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
}

async function walk(entry: Entry, found: Input[]): Promise<void> {
  if (entry.isFile) {
    if (found.length <= limits.files) {
      found.push({ name: entry.fullPath.replace(/^\//, ''), file: await readFile(entry) });
    }
  } else if (entry.isDirectory && entry.createReader !== undefined) {
    const reader = entry.createReader();
    for (let batch = await readBatch(reader); batch.length > 0; batch = await readBatch(reader)) {
      for (const child of batch) {
        await walk(child, found);
      }
    }
  }
}

/** The files of a drop, folders included, with the path of each inside what was dropped. */
export async function dropped(items: Iterable<Item>): Promise<Input[]> {
  const found: Input[] = [];
  const folders: Entry[] = [];
  for (const item of [...items]) {
    const entry = item.webkitGetAsEntry();
    const file = item.kind === 'file' ? item.getAsFile() : null;
    if (entry?.isDirectory) {
      folders.push(entry);
    } else if (file !== null && found.length <= limits.files) {
      found.push({ name: file.name, file });
    }
  }
  for (const folder of folders) {
    await walk(folder, found);
  }
  return found;
}

/** The files that a picker gave, folders included. */
export function picked(list: FileList): Input[] {
  return [...list].map((file) => ({ name: file.webkitRelativePath || file.name, file }));
}
