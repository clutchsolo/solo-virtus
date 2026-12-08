// Errors the data layer reports to the UI. Messages are plain language; nothing is half-saved.

export class ConflictError extends Error {
  override name = 'ConflictError';
  constructor(
    readonly table: string,
    readonly id: string,
    readonly expected: number,
    readonly actual: number | null,
  ) {
    super(`This record changed elsewhere (another tab?). Expected revision ${expected}, found ${actual ?? 'none'}. Reload and try again.`);
  }
}

export class StorageFullError extends Error {
  override name = 'StorageFullError';
  constructor(cause?: unknown) {
    super('Not saved: this browser’s storage for SOLO Virtus is full. Free space or export data, then try again.', { cause });
  }
}

export class ImmutableError extends Error {
  override name = 'ImmutableError';
}

export class StalePreviewError extends Error {
  override name = 'StalePreviewError';
  constructor() {
    super('Your data changed after this preview was made. Review the new preview before confirming.');
  }
}

export class NotFoundError extends Error {
  override name = 'RecordNotFoundError'; // not 'NotFoundError': Dexie remaps errors with IndexedDB error names
}

/** A repository, row or preview does not belong to the profile it is used with. */
export class ProfileMismatchError extends Error {
  override name = 'ProfileMismatchError';
  constructor(what: string, profileId: string) {
    super(`${what} does not belong to local profile ${profileId}. Nothing was changed.`);
  }
}

/** Another tab (or an interrupted step) changed this operation's state; nothing was written by this attempt. */
export class ConcurrentOperationError extends Error {
  override name = 'ConcurrentOperationError';
}

/** A preview that this app did not issue, or whose content no longer matches its validation. */
export class PreviewIntegrityError extends Error {
  override name = 'PreviewIntegrityError';
}

/** Map low-level storage failures to errors the UI can explain; everything else passes through. */
export function classifyStorageError(e: unknown): unknown {
  const names = new Set<string>();
  for (let x: unknown = e, i = 0; x && typeof x === 'object' && i < 5; i++) {
    names.add((x as { name?: string }).name ?? '');
    x = (x as { inner?: unknown; cause?: unknown }).inner ?? (x as { cause?: unknown }).cause;
  }
  return names.has('QuotaExceededError') ? new StorageFullError(e) : e;
}
