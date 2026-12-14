import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { EntityTableName } from '../data/db';
import { newId } from '../data/ids';
import { freshProfileDb } from '../data/testSupport';
import { readSyncGen } from './context';
import { FaultyServer, runConvergence, type ConvergenceEnv, type SimDevice } from './convergenceKit';
import { markInitialized } from './engine';
import { FakeSyncServer } from './testServer';
import { T0 } from './testKit';

// C22 (unit level, in-memory server): ≥ 25 seeded rounds, two and three devices, every listed fault, compared per
// record by content, revision and tombstone; conflicts, pending, in-flight, deferred and failed must all be empty.
// The CI database job runs the same driver against the real server (server-tests/sync.test.ts).

const U = '33333333-3333-4333-8333-333333333333';

async function env(fake: FakeSyncServer, n: number): Promise<ConvergenceEnv> {
  const devices: SimDevice[] = [];
  for (let i = 0; i < n; i++) {
    const { db, repo, profileId } = await freshProfileDb();
    await markInitialized(db, T0);
    const deviceId = newId();
    devices.push({ name: `dev${i + 1}`, db, repo, ctx: Object.freeze({ profileId, boundUserId: U, sessionId: 's', epoch: 0, syncGen: await readSyncGen(db), deviceId }), server: new FaultyServer(fake.client(U, deviceId)) });
  }
  return {
    devices,
    serverRecords: async () => {
      const out = new Map<string, { revision: number; deleted: boolean; data: Record<string, unknown> }>();
      for (const [k, v] of fake.account(U).rows) out.set(k, v);
      return out;
    },
  };
}

describe('C22 convergence by content (in-memory server)', () => {
  for (const seed of [1, 2, 3]) {
    it(`two devices, 25 rounds, seed ${seed}`, async () => {
      const fake = new FakeSyncServer();
      const reports = await runConvergence(await env(fake, 2), { seed, rounds: 25 });
      expect(reports).toHaveLength(25);
      expect(reports.at(-1)!.records).toBeGreaterThan(20);
      // The run really exercised conflicts, aborts and errors.
      expect(reports.reduce((s, r) => s + r.conflictsResolved, 0)).toBeGreaterThan(0);
      expect(reports.reduce((s, r) => s + r.aborted, 0)).toBeGreaterThan(0);
      expect(reports.reduce((s, r) => s + r.errors, 0)).toBeGreaterThan(0);
    }, 120_000);
  }
  it('three devices, 25 rounds', async () => {
    const fake = new FakeSyncServer();
    const reports = await runConvergence(await env(fake, 3), { seed: 42, rounds: 25 });
    expect(reports).toHaveLength(25);
  }, 120_000);

  it('the comparison catches a real divergence (it does not pass on counts)', async () => {
    const fake = new FakeSyncServer();
    const e = await env(fake, 2);
    await runConvergence(e, { seed: 7, rounds: 2 });
    // Corrupt one record's content on one device without changing any count.
    const d = e.devices[0]!;
    const t: EntityTableName = 'meal_logs';
    const r = (await d.db.table(t).toArray())[0] as Record<string, unknown> | undefined;
    if (!r) throw new Error('no meal to corrupt');
    await d.db.table(t).put({ ...r, name: 'silently different' });
    const { compare } = await import('./convergenceKit');
    expect((await compare(e)).some((m) => m.includes('content differs'))).toBe(true);
  }, 60_000);
});
