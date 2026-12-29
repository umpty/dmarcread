import { analyzeViews, type Result } from './analyze.ts';
import { ingest, type Progress } from './ingest.ts';

export type Input = { readonly name: string; readonly file: File };

/** Reads the files and analyzes them. */
export async function run(inputs: readonly Input[], progress: Progress): Promise<Result[]> {
  const sources = inputs.map(({ name, file }) => ({
    name,
    size: file.size,
    read: async () => new Uint8Array(await file.arrayBuffer()),
  }));
  return analyzeViews(await ingest(sources, progress));
}
