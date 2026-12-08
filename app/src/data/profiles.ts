import { newId } from './ids';

// Local profile registry (O-1, A15). Each profile has its own database `sv2-p-<profileId>`.
// There is deliberately NO binding function here: in M3 a profile is bound to an account only after the
// owner explicitly confirms it, never automatically to whoever signs in first. `profile_id` is a
// provenance and isolation key, not authorization, and browser-local isolation is not encryption.

export const REGISTRY_KEY = 'sv2:profiles';

export type ProfileEntry = {
  profileId: string;
  dbName: string;
  label: string;
  createdAt: string;
  boundUserId: null;
  bindingState: 'unbound';
};

export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>;

export class RegistryUnreadableError extends Error {
  override name = 'RegistryUnreadableError';
  constructor() {
    super('The local profile list is unreadable. Nothing was changed; it is never reset automatically.');
  }
}

const isEntry = (x: unknown): x is ProfileEntry =>
  !!x &&
  typeof x === 'object' &&
  typeof (x as ProfileEntry).profileId === 'string' &&
  (x as ProfileEntry).dbName === `sv2-p-${(x as ProfileEntry).profileId}`;

export function listProfiles(kv: KeyValueStore = localStorage): ProfileEntry[] {
  const raw = kv.getItem(REGISTRY_KEY);
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new RegistryUnreadableError();
  }
  if (!Array.isArray(parsed) || !parsed.every(isEntry)) throw new RegistryUnreadableError();
  return parsed;
}

export function createProfile(label: string, kv: KeyValueStore = localStorage, now = new Date()): ProfileEntry {
  const list = listProfiles(kv); // throws rather than overwriting an unreadable registry
  const profileId = newId();
  const entry: ProfileEntry = { profileId, dbName: `sv2-p-${profileId}`, label, createdAt: now.toISOString(), boundUserId: null, bindingState: 'unbound' };
  kv.setItem(REGISTRY_KEY, JSON.stringify([...list, entry]));
  return entry;
}

/** The first profile, created on first use. */
export function defaultProfile(kv: KeyValueStore = localStorage): ProfileEntry {
  return listProfiles(kv)[0] ?? createProfile('This device', kv);
}
