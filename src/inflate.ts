import { Refused } from './refuse.ts';

/** Unpacks with a hard limit on the size of the result, however small the input is. */
export async function inflate(
  bytes: Uint8Array<ArrayBuffer>,
  format: 'gzip' | 'deflate-raw',
  limit: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new DecompressionStream(format);
  const writer = stream.writable.getWriter();
  const ignore = () => undefined;
  writer.write(bytes).catch(ignore);
  writer.close().catch(ignore);
  const reader = stream.readable.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      size += value.length;
      if (size > limit) {
        await reader.cancel().catch(ignore);
        throw new Refused(`it unpacks to more than ${Math.floor(limit / 1024 / 1024)} MiB`);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof Refused) {
      throw error;
    }
    throw new Refused('the compressed data is damaged or cut off', true, { cause: error });
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
