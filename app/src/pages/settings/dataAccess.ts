import { closedMessage, type Access, type Closed } from '../../auth/access';
import { browserDeps } from '../../auth/deps';
import { onLockChange } from '../../auth/locks';
import { hasCapturedRecovery } from '../../auth/recoveryUrl';
import { accessFor, recoveryPending } from '../../auth/service';
import { ENTITY_TABLES, openProfileDb, type SvDb } from '../../data/db';
import { REGISTRY_DB, ensureDefaultProfile, getProfile, listProfiles, unlistedProfileDatabases, type ProfileEntry } from '../../data/profiles';
import { Repository } from '../../data/repo';

// Shared access for the Settings → Data screen (lazy chunk). One repository per page, opened on first use:
// merely visiting Settings creates nothing.

export const OPEN_ERRORS: Record<string, string> = {
  'update-required': 'This data was saved by a newer version of SOLO Virtus. Reload the page to update. Nothing was changed.',
  blocked: 'Another SOLO Virtus tab is using an older version of the data. Close other tabs, then reload.',
  closed: 'SOLO Virtus was updated in another tab. Reload this page to continue.',
};

/** The profile is locked or otherwise closed for this browser session (A35–A37). Its records are untouched. */
export class ProfileLockedError extends Error {
  override name = 'ProfileLockedError';
  constructor(
    readonly closed: Closed,
    readonly entry: ProfileEntry,
  ) {
    super(closedMessage(closed, entry));
  }
}

async function assertOpen(profileId: string): Promise<ProfileEntry> {
  const entry = await getProfile(profileId);
  if (!entry) throw new Error('This profile no longer exists.');
  const access = await accessFor(browserDeps(), entry);
  if (!access.open) throw new ProfileLockedError(access, entry);
  return entry;
}

let current: Promise<Repository> | null = null;
let openDb: SvDb | null = null;
let stopWatching: (() => void) | null = null;

/** Close the open profile when it becomes locked in this or another tab (A35): the screen shows the lock, and
 *  the repository refuses further writes. */
function watchLocks(profileId: string) {
  stopWatching?.();
  stopWatching = onLockChange(() => {
    void assertOpen(profileId).catch(() => closeProfile());
  });
}
/** Close the open profile now (A35 step 1: before the SDK is called on sign-out). Records are untouched. */
export function closeProfile() {
  if (!current && !openDb) return;
  openDb?.close();
  openDb = null;
  current = null;
  stopWatching?.();
  stopWatching = null;
  closedListeners.forEach((fn) => fn());
}

/** The default (oldest) profile and whether it may open now. Read-only: viewing never creates the registry, a
 *  profile or its database. With no profile yet there is nothing to lock (an unbound profile opens). */
export async function defaultProfileAccess(): Promise<{ entry: ProfileEntry | null; access: Access }> {
  const exists = (await indexedDB.databases?.())?.some((d) => d.name === REGISTRY_DB) ?? true;
  const entry = exists ? ([...(await listProfiles())].sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0] ?? null) : null;
  const pending = exists ? await recoveryPending(browserDeps()) : hasCapturedRecovery();
  if (!entry) return { entry: null, access: pending ? { open: false, reason: 'recovery_pending' } : { open: true } };
  return { entry, access: await accessFor(browserDeps(), entry) };
}

/** Record counts of the default profile, for the binding confirmation (only when it is open). */
export async function recordCounts(): Promise<{ total: number }> {
  const repo = await getRepo();
  const counts = await Promise.all(ENTITY_TABLES.map((t) => repo.db.table(t).count()));
  return { total: counts.reduce((a, b) => a + b, 0) };
}

const closedListeners = new Set<() => void>();
export function onClosedByOtherTab(fn: () => void): () => void {
  closedListeners.add(fn);
  return () => {
    closedListeners.delete(fn);
  };
}

export function getRepo(): Promise<Repository> {
  current ??= (async () => {
    const profile = await assertOpen((await ensureDefaultProfile()).profileId);
    const r = await openProfileDb(profile.dbName, {
      onClosedByOtherTab: () => {
        current = null;
        closedListeners.forEach((fn) => fn());
      },
    });
    if (r.status === 'ready') {
      openDb = r.db;
      watchLocks(profile.profileId);
      return new Repository(r.db, profile.profileId, { guard: async () => void (await assertOpen(profile.profileId)) });
    }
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
