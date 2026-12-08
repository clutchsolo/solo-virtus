import { Unzip, UnzipInflate, zipSync, type Zippable } from 'fflate';

// ZIP container for backups (D14, A20, review F11). Writing: JSON deflated, photos stored as-is.
//
// Reading is done in two stages so limits constrain ACTUAL resource use, not just accepted output:
// 1. Central-directory preflight, with no decompression at all: entry count, safe and unique paths,
//    declared sizes, total, compression ratio, bounds, and rejection of ZIP64, encryption and unknown
//    compression methods. Anything malformed is refused here.
// 2. Decompression fed in small slices (≤ 16 KB of compressed input per push), so one callback can
//    allocate at most ≈ 16.5 MB (DEFLATE's maximum ratio is 1032:1). The actual bytes of every entry are
//    counted and must equal the central directory's declared size; local headers whose names don't
//    match the directory are refused. Ratio and size limits are enforced as data arrives.
// Integrity checks elsewhere (SHA-256 against the manifest) do not establish authenticity and are not
// encryption.

export type ArchiveLimits = {
  maxArchiveBytes: number;
  maxTotalBytes: number;
  maxEntryBytes: number;
  maxEntries: number;
  /** Maximum decompressed:compressed ratio per entry (checked once an entry exceeds `ratioFloorBytes`). */
  maxRatio: number;
  ratioFloorBytes: number;
};

/**
 * Format safety ceiling: the absolute limits the reader will ever accept. The SUPPORTED operational
 * limits (backup/limits.ts) are lower and are what the app uses.
 */
export const FORMAT_CEILING: ArchiveLimits = {
  maxArchiveBytes: 1024 * 1024 * 1024,
  maxTotalBytes: 2 * 1024 * 1024 * 1024,
  maxEntryBytes: 512 * 1024 * 1024,
  maxEntries: 20_000,
  maxRatio: 100,
  ratioFloorBytes: 1024 * 1024,
};
/** @deprecated use SUPPORTED_ARCHIVE_LIMITS (backup/limits.ts); kept as the format ceiling. */
export const DEFAULT_LIMITS = FORMAT_CEILING;
const SLICE = 16 * 1024;

export type ArchiveErrorCode = 'too-large' | 'too-many-entries' | 'entry-too-large' | 'total-too-large' | 'ratio' | 'unsafe-path' | 'duplicate-path' | 'malformed' | 'size-mismatch' | 'unsupported';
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

export type CentralEntry = { name: string; method: number; compressedSize: number; size: number; localOffset: number };

/** Stage 1: read and check the central directory. No decompression happens here. */
export function scanCentralDirectory(bytes: Uint8Array, limits: ArchiveLimits): Map<string, CentralEntry> {
  const bad = (code: ArchiveErrorCode, msg: string) => new ArchiveRejectedError(code, msg);
  if (bytes.length > limits.maxArchiveBytes) throw bad('too-large', `the file is ${bytes.length} bytes; the limit is ${limits.maxArchiveBytes}.`);
  if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw bad('malformed', 'the file is not a ZIP archive.');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw bad('malformed', 'the archive is incomplete (truncated or damaged).');
  const total = dv.getUint16(eocd + 10, true);
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  if (dv.getUint16(eocd + 4, true) !== 0 || dv.getUint16(eocd + 6, true) !== 0 || dv.getUint16(eocd + 8, true) !== total) throw bad('unsupported', 'multi-part archives are not supported.');
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw bad('unsupported', 'ZIP64 archives are not supported.');
  if (total > limits.maxEntries) throw bad('too-many-entries', `more than ${limits.maxEntries} entries.`);
  if (cdOffset + cdSize > eocd) throw bad('malformed', 'the archive directory is out of bounds.');
  const entries = new Map<string, CentralEntry>();
  let p = cdOffset;
  let declaredTotal = 0;
  let compressedTotal = 0;
  for (let n = 0; n < total; n++) {
    if (p + 46 > cdOffset + cdSize || dv.getUint32(p, true) !== 0x02014b50) throw bad('malformed', 'the archive directory is damaged.');
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const compressedSize = dv.getUint32(p + 20, true);
    const size = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOffset = dv.getUint32(p + 42, true);
    if (p + 46 + nameLen > cdOffset + cdSize) throw bad('malformed', 'the archive directory is damaged.');
    let name: string;
    try {
      name = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(p + 46, p + 46 + nameLen));
    } catch {
      throw bad('unsafe-path', 'an entry name is not valid text.');
    }
    p += 46 + nameLen + extraLen + commentLen;
    if (flags & 0x1) throw bad('unsupported', `"${name.slice(0, 80)}" is encrypted.`);
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) throw bad('unsupported', 'ZIP64 entries are not supported.');
    if (method !== 0 && method !== 8) throw bad('unsupported', `"${name.slice(0, 80)}" uses an unsupported compression method.`);
    if (name.endsWith('/')) continue; // directory record
    if (!isSafePath(name)) throw bad('unsafe-path', `unsafe path "${name.slice(0, 80)}".`);
    if (entries.has(name)) throw bad('duplicate-path', `"${name}" appears more than once.`);
    if (size > limits.maxEntryBytes) throw bad('entry-too-large', `"${name}" declares ${size} bytes; the limit is ${limits.maxEntryBytes}.`);
    if (method === 0 && size !== compressedSize) throw bad('malformed', `"${name}" has inconsistent sizes.`);
    if (size > limits.ratioFloorBytes && size / Math.max(compressedSize, 1) > limits.maxRatio) throw bad('ratio', `"${name}" expands more than ${limits.maxRatio}:1.`);
    if (localOffset + 30 + compressedSize > cdOffset) throw bad('malformed', `"${name}" lies outside the archive data.`);
    declaredTotal += size;
    compressedTotal += compressedSize;
    if (declaredTotal > limits.maxTotalBytes) throw bad('total-too-large', `the contents exceed ${limits.maxTotalBytes} bytes.`);
    entries.set(name, { name, method, compressedSize, size, localOffset });
  }
  if (compressedTotal > cdOffset) throw bad('malformed', 'the archive data sizes are inconsistent.');
  return entries;
}

/** Read every entry under the limits. Throws ArchiveRejectedError before any limit can be exceeded. */
export function readZipSafely(bytes: Uint8Array, limits: ArchiveLimits = FORMAT_CEILING, observe?: (chunkBytes: number) => void): Map<string, Uint8Array> {
  const directory = scanCentralDirectory(bytes, limits);
  const out = new Map<string, Uint8Array>();
  let failure: ArchiveRejectedError | null = null;
  let total = 0;
  const fail = (e: ArchiveRejectedError) => (failure ??= e);
  const pending = new Set<string>();
  const uz = new Unzip();
  uz.register(UnzipInflate);
  uz.onfile = (file) => {
    if (failure || file.name.endsWith('/')) return;
    const entry = directory.get(file.name);
    // Local headers must agree with the (already checked) central directory.
    if (!entry) return void fail(new ArchiveRejectedError('malformed', `"${file.name.slice(0, 80)}" is not in the archive directory.`));
    if (out.has(file.name) || pending.has(file.name)) return void fail(new ArchiveRejectedError('duplicate-path', `"${file.name}" appears more than once.`));
    pending.add(file.name);
    const parts: Uint8Array[] = [];
    let got = 0;
    file.ondata = (err, chunk, final) => {
      if (failure) return;
      if (err) return void fail(new ArchiveRejectedError('malformed', `"${file.name}" cannot be read (${err.message}).`));
      observe?.(chunk.length);
      got += chunk.length;
      total += chunk.length;
      if (got > entry.size) return (fail(new ArchiveRejectedError('size-mismatch', `"${file.name}" is larger than it declares.`)), file.terminate());
      if (total > limits.maxTotalBytes) return (fail(new ArchiveRejectedError('total-too-large', `the contents exceed ${limits.maxTotalBytes} bytes.`)), file.terminate());
      if (got > limits.ratioFloorBytes && got / Math.max(entry.compressedSize, 1) > limits.maxRatio) {
        return (fail(new ArchiveRejectedError('ratio', `"${file.name}" expands more than ${limits.maxRatio}:1.`)), file.terminate());
      }
      parts.push(chunk);
      if (final) {
        if (got !== entry.size) return void fail(new ArchiveRejectedError('size-mismatch', `"${file.name}" has ${got} bytes but declares ${entry.size}.`));
        const buf = new Uint8Array(got);
        let at = 0;
        for (const part of parts) {
          buf.set(part, at);
          at += part.length;
        }
        out.set(file.name, buf);
        pending.delete(file.name);
      }
    };
    file.start();
  };
  try {
    for (let at = 0; at < bytes.length && !failure; at += SLICE) uz.push(bytes.subarray(at, Math.min(at + SLICE, bytes.length)), at + SLICE >= bytes.length);
  } catch (e) {
    fail(new ArchiveRejectedError('malformed', `the archive is damaged (${(e as Error).message}).`));
  }
  if (failure) throw failure;
  if (pending.size) throw new ArchiveRejectedError('malformed', `"${[...pending][0]}" is incomplete (truncated archive).`);
  for (const name of directory.keys()) if (!out.has(name)) throw new ArchiveRejectedError('malformed', `"${name}" is listed in the directory but has no data.`);
  return out;
}
