import type { ArchiveLimits } from './archive';

// Supported operational limits (review F11, AUTH-7 D31). These are what the app enforces; the reader's
// FORMAT_CEILING (archive.ts) is only an absolute backstop. Rationale (measured on desktop Edge, see
// HANDOFF): files are processed whole in memory, so peak JS heap grows with archive size AND record
// count (realistic Profile B: 82 MB archive → ≈ 550 MB peak during restore). Phone browser memory is
// unverified, so the supported size keeps the expected peak under about 700 MB. All realistic profiles
// fit (the largest, B, at 82% of the limit).
// The same limit governs export AND restore, so every backup the app produces can be restored by it.

export const MB = 1024 * 1024;

export const SUPPORTED = {
  /** Largest backup the app will create or restore. */
  maxBackupBytes: 100 * MB,
  /** Largest V1 backup file the app will import. */
  maxV1ImportBytes: 50 * MB,
  /** Largest program or alias file. */
  maxSmallFileBytes: 5 * MB,
} as const;

export const SUPPORTED_ARCHIVE_LIMITS: ArchiveLimits = {
  maxArchiveBytes: SUPPORTED.maxBackupBytes,
  maxTotalBytes: 2 * SUPPORTED.maxBackupBytes,
  maxEntryBytes: SUPPORTED.maxBackupBytes,
  maxEntries: 20_000,
  maxRatio: 100,
  ratioFloorBytes: MB,
};

export class TooLargeError extends Error {
  override name = 'TooLargeError';
  constructor(
    readonly what: string,
    readonly bytes: number,
    readonly limit: number,
    advice: string,
  ) {
    super(`${what} is ${(bytes / MB).toFixed(1)} MB, above the supported ${(limit / MB).toFixed(0)} MB. Nothing was changed and your data is still here. ${advice}`);
  }
}

/** Preflight a selected file BEFORE reading it into memory (uses only its size). */
export function checkFileSize(file: { size: number; name: string }, limit: number, what: string, advice: string): void {
  if (file.size > limit) throw new TooLargeError(`${what} "${file.name}"`, file.size, limit, advice);
}
