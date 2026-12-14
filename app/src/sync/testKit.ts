import type { BaseRow, EntityTableName, SvDb } from '../data/db';
import { newId, programId } from '../data/ids';
import type { Repository } from '../data/repo';
import { freshProfileDb, seed } from '../data/testSupport';
import { contentOf } from './content';
import { SyncAbortedError, readSyncGen, type ContextGuard, type SyncContext } from './context';
import { SyncEngine, markInitialized, type EngineDeps } from './engine';
import type { FakeSyncServer } from './testServer';
import type { SyncServer } from './transport';

// Helpers for sync unit tests (never bundled). Synthetic records only.

export const T0 = '2030-01-01T08:00:00.000Z';

export type Device = { db: SvDb; repo: Repository; profileId: string; deviceId: string; user: string; ctx: SyncContext; guard: TestGuard; engine: SyncEngine; server: SyncServer };

/** A guard the test controls: `fail(why)` makes every later check abort. */
export class TestGuard implements ContextGuard {
  why: string | null = null;
  checks = 0;
  async check() {
    this.checks++;
    if (this.why) throw new SyncAbortedError(this.why);
  }
  fail(why = 'test') {
    this.why = why;
  }
}

/** A fresh, initialized profile on its own device, syncing with `server` as `user`. */
export async function device(fake: FakeSyncServer, user: string, opts: Partial<EngineDeps> = {}): Promise<Device> {
  const { db, repo, profileId } = await freshProfileDb();
  await markInitialized(db, T0);
  const deviceId = newId();
  const ctx = Object.freeze({ profileId, boundUserId: user, sessionId: 's1', epoch: 0, syncGen: await readSyncGen(db), deviceId });
  const guard = new TestGuard();
  const server = opts.server ?? fake.client(user, deviceId);
  const engine = new SyncEngine({ repo, server, ctx, guard, ...opts });
  return { db, repo, profileId, deviceId, user, ctx, guard, engine, server };
}

/** Rebuild the engine (e.g. after a "restart") with the same database. */
export async function restart(d: Device, fake: FakeSyncServer, opts: Partial<EngineDeps> = {}): Promise<Device> {
  const ctx = Object.freeze({ ...d.ctx, syncGen: await readSyncGen(d.db) });
  const guard = new TestGuard();
  const server = opts.server ?? fake.client(d.user, d.deviceId);
  return { ...d, ctx, guard, server, engine: new SyncEngine({ repo: d.repo, server, ctx, guard, ...opts }) };
}

const entry = (text: string, value: number | null, unit: string | null = null) => ({ text, value, unit });
export const rows = {
  /** Program ids derive from the key, as the app's import does and the server requires. */
  program: (key: string) => ({ id: programId(key), key, name: `Program ${key}` }),
  session: (local_date = '2030-01-02') => ({ local_date, status: 'completed', program_version_id: null, prescription_snapshot: null }),
  sessionExercise: (session_id: string) => ({ session_id, order: 1, legacy_name: 'Squat', exercise_id: null, related_exercise_id: null, mapping: null }),
  set: (session_exercise_id: string, set_number = 1) => ({ session_exercise_id, set_number, kind: 'working', side: 'both', load: entry('100', 100, 'lb'), reps: entry('5', 5), rir: null, done: false, legacy: false }),
  meal: (name = 'Oats', local_date = '2030-01-02') => ({ local_date, name, calories: entry('400', 400), protein_g: null, legacy_estimate: false }),
  bodyweight: (local_date = '2030-01-02') => ({ local_date, weight: entry('180', 180, 'lb') }),
};

export const add = <T extends BaseRow>(d: Device, table: EntityTableName, fields: Record<string, unknown>) => seed<T>(d.repo, table, fields);
export const get = async <T extends BaseRow>(d: Device, table: EntityTableName, id: string) => (await d.db.table(table).get(id)) as T | undefined;
export const outboxCount = async (d: Device) => d.db.outbox.count();

/** Canonical content of every record on a device, by table/id (bookkeeping excluded). */
export async function contents(d: Device): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const t of ['programs', 'exercises', 'sessions', 'session_exercises', 'sets', 'meal_logs', 'bodyweights'] as EntityTableName[]) {
    for (const r of (await d.db.table(t).toArray()) as Record<string, unknown>[]) out.set(`${t}/${r.id as string}`, JSON.stringify(sortKeys(contentOf(r))));
  }
  return out;
}
/** Canonical content of every record on the server for `user`. */
export function serverContents(fake: FakeSyncServer, user: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, v] of fake.account(user).rows) out.set(key, JSON.stringify(sortKeys(contentOf(v.data))));
  return out;
}
const sortKeys = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
