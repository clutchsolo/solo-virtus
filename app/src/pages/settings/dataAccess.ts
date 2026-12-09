import { openProfileDb } from '../../data/db';
import { REGISTRY_DB, ensureDefaultProfile, listProfiles, unlistedProfileDatabases } from '../../data/profiles';
import { Repository } from '../../data/repo';

// Shared access for the Settings → Data screen (lazy chunk). One repository per page, opened on first use:
// merely visiting Settings creates nothing.

export const OPEN_ERRORS: Record<string, string> = {
  'update-required': 'This data was saved by a newer version of SOLO Virtus. Reload the page to update. Nothing was changed.',
  blocked: 'Another SOLO Virtus tab is using an older version of the data. Close other tabs, then reload.',
  closed: 'SOLO Virtus was updated in another tab. Reload this page to continue.',
};

let current: Promise<Repository> | null = null;
const closedListeners = new Set<() => void>();
export function onClosedByOtherTab(fn: () => void): () => void {
  closedListeners.add(fn);
  return () => {
    closedListeners.delete(fn);
  };
}

export function getRepo(): Promise<Repository> {
  current ??= (async () => {
    const profile = await ensureDefaultProfile();
    const r = await openProfileDb(profile.dbName, {
      onClosedByOtherTab: () => {
        current = null;
        closedListeners.forEach((fn) => fn());
      },
    });
    if (r.status === 'ready') return new Repository(r.db, profile.profileId);
    current = null;
    throw new Error(r.status === 'error' ? `Could not open local data: ${String((r.error as Error)?.message ?? r.error)}` : OPEN_ERRORS[r.status]);
  })();
  return current;
}

/** Plain-language storage status for this device (read-only; never throws). */
export async function describeStorage(): Promise<string> {
  try {
    const exists = (await indexedDB.databases?.())?.some((d) => d.name === REGISTRY_DB) ?? false;
    const has = exists && (await listProfiles()).length > 0;
    const unlisted = exists ? (await unlistedProfileDatabases()).length : 0;
    const persisted = (await navigator.storage?.persisted?.()) ?? false;
    const est = await navigator.storage?.estimate?.();
    const used = est?.usage !== undefined ? `${(est.usage / 1024 / 1024).toFixed(1)} MB used` : 'usage unknown';
    const extra = unlisted ? ` · ${unlisted} local database(s) not in the profile list (kept, not deleted)` : '';
    return `${has ? 'Local data exists on this device' : 'No local data yet'} · ${used} · ${persisted ? 'protected from automatic clearing' : 'the browser may clear it under storage pressure'}${extra}`;
  } catch (e) {
    return (e as Error).message;
  }
}

/** Save bytes as a file (no network; a temporary blob: URL that is revoked straight away). */
export function download(bytes: Uint8Array, fileName: string, type: string) {
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const readFile = async (f: File) => new Uint8Array(await f.arrayBuffer());

/** Shared Tailwind classes (Roman design tokens) for the data screens. */
export const ui = {
  primary: 'min-h-11 rounded-lg bg-bronze px-4 text-sm font-semibold text-obsidian disabled:opacity-50',
  secondary: 'min-h-11 rounded-lg border border-line px-4 text-sm font-medium text-marble disabled:opacity-50',
  file: 'mt-2 block min-h-11 w-full rounded-lg border border-line bg-obsidian px-3 py-2 text-sm text-marble file:mr-3 file:min-h-9 file:rounded-md file:border-0 file:bg-graphite file:px-3 file:text-marble',
  label: 'block text-sm font-medium text-marble',
  box: 'space-y-3 rounded-lg border border-line p-3',
  alert: 'rounded-lg border border-terracotta p-3 text-sm text-marble',
  status: 'rounded-lg border border-olive p-3 text-sm text-marble',
  h2: 'mt-2 text-lg font-semibold text-marble',
  note: 'mt-1 text-sm text-stone',
};
