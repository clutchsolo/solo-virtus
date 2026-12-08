import { Unzip, UnzipInflate, zipSync, type Zippable } from 'fflate';

// ZIP container for backups (D14, A20). Writing: JSON deflated, photos stored as-is (already compressed).
// Reading is streamed so resource limits are enforced BEFORE unbounded decompression or allocation:
// the archive size first, then per entry the path, duplicates and entry count, then the declared sizes
// and compression ratio, and finally the actual decompressed bytes as they arrive (declared sizes are not
// trusted). Any violation aborts with a clear, specific error. Integrity checks elsewhere (SHA-256 against
// the manifest) do not establish authenticity and are not encryption.

export type ArchiveLimits = {
  maxArchiveBytes: number;
  maxTotalBytes: number;
  maxEntryBytes: number;
  maxEntries: number;
  /** Maximum decompressed:compressed ratio per entry (checked once an entry exceeds `ratioFloorBytes`). */
  maxRatio: number;
  ratioFloorBytes: number;
};
export const DEFAULT_LIMITS: ArchiveLimits = {
  maxArchiveBytes: 1024 * 1024 * 1024, // 1 GB
  maxTotalBytes: 2 * 1024 * 1024 * 1024, // 2 GB
  maxEntryBytes: 512 * 1024 * 1024, // 512 MB
  maxEntries: 20_000,
  maxRatio: 100,
  ratioFloorBytes: 1024 * 1024, // ratios of tiny entries are not meaningful
};

export type ArchiveErrorCode = 'too-large' | 'too-many-entries' | 'entry-too-large' | 'total-too-large' | 'ratio' | 'unsafe-path' | 'duplicate-path' | 'malformed' | 'size-mismatch';
export class ArchiveRejectedError extends Error {
  override name = 'ArchiveRejectedError';
  constructor(
    readonly code: ArchiveErrorCode,
    message: string,
  ) {
    super(`Backup not restored, nothing was changed: ${message}`);
  }
}

/** Relative paths of plain segments only: no absolute paths, drive letters, backslashes, `..` or control characters. */
export function isSafePath(path: string): boolean {
  if (path.length === 0 || path.length > 200) return false;
  const forbidden = (c: string) => c === '\\' || c === ':' || c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f;
  if ([...path].some(forbidden) || path.startsWith('/')) return false;
  return path.split('/').every((seg) => seg.length > 0 && seg !== '.' && seg !== '..' && /^[A-Za-z0-9._-]+$/.test(seg));
}

export function buildZip(entries: { path: string; bytes: Uint8Array; store?: boolean }[]): Uint8Array {
  const z: Zippable = {};
  for (const e of entries) {
    if (!isSafePath(e.path)) throw new RangeError(`Unsafe archive path: ${e.path}`);
    if (z[e.path]) throw new RangeError(`Duplicate archive path: ${e.path}`);
    z[e.path] = [e.bytes, { level: e.store ? 0 : 6 }];
  }
  return zipSync(z, { mtime: new Date('2000-01-01T12:00:00Z') }); // fixed: identical content → identical archive
}

/** Read every entry under the limits. Throws ArchiveRejectedError before any limit can be exceeded. */
export function readZipSafely(bytes: Uint8Array, limits: ArchiveLimits = DEFAULT_LIMITS): Map<string, Uint8Array> {
  if (bytes.length > limits.maxArchiveBytes) throw new ArchiveRejectedError('too-large', `the file is ${bytes.length} bytes; the limit is ${limits.maxArchiveBytes}.`);
  if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new ArchiveRejectedError('malformed', 'the file is not a ZIP archive.');
  // A complete archive ends with an end-of-central-directory record (within the last 64 KB + 22 bytes).
  let eocd = false;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557) && !eocd; i--) {
    eocd = bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06;
  }
  if (!eocd) throw new ArchiveRejectedError('malformed', 'the archive is incomplete (truncated or damaged).');
  const pending = new Set<string>();
  const out = new Map<string, Uint8Array>();
  let failure: ArchiveRejectedError | null = null;
  let entries = 0;
  let total = 0;
  const fail = (e: ArchiveRejectedError) => (failure ??= e);
  const uz = new Unzip();
  uz.register(UnzipInflate);
  uz.onfile = (file) => {
    if (failure) return;
    if (++entries > limits.maxEntries) return void fail(new ArchiveRejectedError('too-many-entries', `more than ${limits.maxEntries} entries.`));
    if (file.name.endsWith('/')) return; // directory record: nothing to read
    if (!isSafePath(file.name)) return void fail(new ArchiveRejectedError('unsafe-path', `unsafe path "${file.name.slice(0, 80)}".`));
    if (out.has(file.name)) return void fail(new ArchiveRejectedError('duplicate-path', `"${file.name}" appears more than once.`));
    const declared = file.originalSize;
    if (declared !== undefined && declared > limits.maxEntryBytes) return void fail(new ArchiveRejectedError('entry-too-large', `"${file.name}" declares ${declared} bytes.`));
    if (declared !== undefined && file.size !== undefined && declared > limits.ratioFloorBytes && declared / Math.max(file.size, 1) > limits.maxRatio) {
      return void fail(new ArchiveRejectedError('ratio', `"${file.name}" expands more than ${limits.maxRatio}:1.`));
    }
    const parts: Uint8Array[] = [];
    let got = 0;
    pending.add(file.name);
    file.ondata = (err, chunk, final) => {
      if (failure) return;
      if (err) return void fail(new ArchiveRejectedError('malformed', `"${file.name}" cannot be read (${err.message}).`));
      got += chunk.length;
      total += chunk.length;
      if (got > limits.maxEntryBytes) return (fail(new ArchiveRejectedError('entry-too-large', `"${file.name}" is larger than ${limits.maxEntryBytes} bytes.`)), file.terminate());
      if (total > limits.maxTotalBytes) return (fail(new ArchiveRejectedError('total-too-large', `the contents exceed ${limits.maxTotalBytes} bytes.`)), file.terminate());
      if (declared !== undefined && got > declared) return (fail(new ArchiveRejectedError('size-mismatch', `"${file.name}" is larger than it declares.`)), file.terminate());
      if (file.size !== undefined && got > limits.ratioFloorBytes && got / Math.max(file.size, 1) > limits.maxRatio) {
        return (fail(new ArchiveRejectedError('ratio', `"${file.name}" expands more than ${limits.maxRatio}:1.`)), file.terminate());
      }
      parts.push(chunk);
      if (final) {
        if (declared !== undefined && got !== declared) return void fail(new ArchiveRejectedError('size-mismatch', `"${file.name}" has ${got} bytes but declares ${declared}.`));
        const buf = new Uint8Array(got);
        let at = 0;
        for (const p of parts) {
          buf.set(p, at);
          at += p.length;
        }
        out.set(file.name, buf);
        pending.delete(file.name);
      }
    };
    file.start();
  };
  try {
    uz.push(bytes, true);
  } catch (e) {
    fail(new ArchiveRejectedError('malformed', `the archive is damaged (${(e as Error).message}).`));
  }
  if (failure) throw failure;
  if (pending.size) throw new ArchiveRejectedError('malformed', `"${[...pending][0]}" is incomplete (truncated archive).`);
  return out;
}
