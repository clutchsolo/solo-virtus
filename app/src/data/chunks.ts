import type { SvDb } from './db';

// Large byte payloads (exact V1 sources, safety copies) are stored as ordered chunks in `blob_chunks`.
// Browsers cap the size of a single IndexedDB value (Chromium: about 127 MB); a real-browser benchmark
// with a 410 MB V1 backup hit that limit when the source was stored as one value. Chunks are written in the
// caller's transaction and reassembled on read; callers verify the SHA-256 of the result.

let CHUNK_BYTES = 16 * 1024 * 1024;
/** For tests: use small chunks to exercise multi-chunk storage cheaply. */
export const setChunkSizeForTests = (n: number) => (CHUNK_BYTES = n);
export const chunkSize = () => CHUNK_BYTES;

/** Inside a transaction: store bytes under `owner` as ordered chunks. Returns the chunk count. */
export async function putChunks(db: SvDb, owner: string, bytes: Uint8Array): Promise<number> {
  const n = Math.max(1, Math.ceil(bytes.length / CHUNK_BYTES));
  for (let i = 0; i < n; i++) {
    await db.blob_chunks.put({ id: `${owner}#${String(i).padStart(6, '0')}`, owner, index: i, bytes: bytes.slice(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES) });
  }
  return n;
}

/** Reassemble the bytes stored under `owner`; throws if a chunk is missing. */
export async function readChunks(db: SvDb, owner: string, expectedChunks: number, byteLength: number): Promise<Uint8Array> {
  const rows = (await db.blob_chunks.where('owner').equals(owner).toArray()).sort((a, b) => a.index - b.index);
  if (rows.length !== expectedChunks || rows.some((r, i) => r.index !== i)) throw new Error(`Stored data "${owner}" is incomplete (${rows.length} of ${expectedChunks} parts).`);
  const out = new Uint8Array(byteLength);
  let at = 0;
  for (const r of rows) {
    out.set(r.bytes, at);
    at += r.bytes.length;
  }
  if (at !== byteLength) throw new Error(`Stored data "${owner}" has ${at} bytes, expected ${byteLength}.`);
  return out;
}
