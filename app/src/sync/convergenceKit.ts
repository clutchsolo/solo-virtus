import type { BaseRow, EntityTableName, MealLogRow, SessionRow, SetRow, SvDb } from '../data/db';
import { ENTITY_TABLES } from '../data/db';
import { programId } from '../data/ids';
import { seed } from '../data/testSupport';
import type { Repository } from '../data/repo';
import { contentHash, LOCAL_ONLY_TABLES } from './content';
import { previewConflict, resolveConflict } from './conflicts';
import { GEN_KEY, SyncAbortedError, type ContextGuard, type SyncContext } from './context';
import { SyncEngine, type EngineDeps } from './engine';
import { SyncRpcError, type SyncServer } from './transport';

// C22 / A46: randomized multi-device convergence, compared BY CONTENT (never by counts). Shared by the unit test
// (in-memory server) and the CI database job (the real server). Test-only; synthetic data only.
//
// Each round, on each device: random local edits (inserts with dependencies, renames, deletes, undeletes, protected
// records), then faulty cycles — responses lost after commit, failed requests, refused page tokens, local edits made
// WHILE a push is in flight, authentication changes and generation raises at random request/commit boundaries, and
// restarts. Then every device is driven to quiescence (conflicts resolved with fresh previews against the newest
// server revision) and, for EVERY record, compared with the server: canonical content, server revision, tombstone
// state; plus each device's open conflicts, pending operations, in-flight envelopes, deferred and failed rows
// against the expected (empty) sets.

export type Rng = () => number;
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Wraps a server with injectable faults (works for the fake and the real server alike). */
export class FaultyServer implements SyncServer {
  lose = 0;
  failApply = 0;
  failPull = 0;
  failAck = 0;
  corruptToken = false;
  bytesIn = 0;
  bytesOut = 0;
  calls = 0;
  constructor(private readonly inner: SyncServer) {}
  private count(req: unknown, res: unknown) {
    this.calls++;
    this.bytesIn += new TextEncoder().encode(JSON.stringify(req ?? null)).length;
    this.bytesOut += new TextEncoder().encode(JSON.stringify(res ?? null)).length;
  }
  async applyChanges(ops: Parameters<SyncServer['applyChanges']>[0], initId?: string | null) {
    if (this.failApply > 0 && this.failApply--) throw new SyncRpcError('temporary', 'network');
    const r = await this.inner.applyChanges(ops, initId);
    this.count(ops, r);
    if (this.lose > 0 && this.lose--) throw new SyncRpcError('temporary', 'network'); // committed, answer lost
    return r;
  }
  async pull(since: string | null, token: string | null, limit?: number) {
    if (this.failPull > 0 && this.failPull--) throw new SyncRpcError('temporary', 'network');
    let t = token;
    if (t && this.corruptToken) {
      this.corruptToken = false;
      t = `x${t.slice(1, -2)}zz`;
    }
    const r = await this.inner.pull(since, t, limit);
    this.count({ since, t }, r);
    return r;
  }
  async ack(token: string) {
    if (this.failAck > 0 && this.failAck--) throw new SyncRpcError('temporary', 'network');
    const r = await this.inner.ack(token);
    this.count(token, r);
    return r;
  }
}

class FlipGuard implements ContextGuard {
  dead = false;
  async check() {
    if (this.dead) throw new SyncAbortedError('authentication changed');
  }
}

export type SimDevice = { name: string; db: SvDb; repo: Repository; ctx: SyncContext; server: FaultyServer };
export type ServerRecord = { revision: number; deleted: boolean; data: Record<string, unknown> };
export type ConvergenceEnv = {
  devices: SimDevice[];
  /** Every server record of the account, keyed `table/id`. */
  serverRecords: () => Promise<Map<string, ServerRecord>>;
  pullLimit?: number | undefined;
};
export type RoundReport = { round: number; records: number; conflictsResolved: number; aborted: number; errors: number; requests: number; bytesIn: number; bytesOut: number };


function engine(env: ConvergenceEnv, d: SimDevice, rng: Rng, opts: { faults: boolean }, counters: { aborted: number }): SyncEngine {
  const guard = new FlipGuard();
  const hooks: EngineDeps['hooks'] = opts.faults
    ? {
        at: async (point) => {
          const x = rng();
          if (x < 0.03) {
            guard.dead = true; // signed out / another account at this boundary
            counters.aborted++;
          } else if (x < 0.05 && point.startsWith('commit:')) {
            // A lock elsewhere raised the generation exactly in the gap before this commit.
            await d.db.transaction('rw', d.db.sync_state, async () => {
              const n = Number((await d.db.sync_state.get(GEN_KEY))?.value ?? 0);
              await d.db.sync_state.put({ key: GEN_KEY, value: n + 1 });
            });
            counters.aborted++;
          } else if (x < 0.12 && (point === 'after:push' || point === 'before:push' || point === 'after:pull')) {
            await randomEdit(d, rng); // the user keeps logging while sync runs
          }
        },
      }
    : undefined;
  return new SyncEngine({ repo: d.repo, server: d.server, ctx: d.ctx, guard, hooks, limits: { pullLimit: env.pullLimit ?? 7, maxOps: 5 } });
}

/** After a generation raise, the device "restarts" with a fresh context. */
async function refreshCtx(d: SimDevice) {
  const gen = Number((await d.db.sync_state.get(GEN_KEY))?.value ?? 0);
  if (gen !== d.ctx.syncGen) d.ctx = Object.freeze({ ...d.ctx, syncGen: gen });
}

const pick = <T>(rng: Rng, xs: T[]): T | undefined => (xs.length ? xs[Math.floor(rng() * xs.length)] : undefined);
const T = (n: number) => new Date(Date.UTC(2030, 0, 1) + n * 1000).toISOString();
let stamp = 0;
const entry = (v: number) => ({ text: String(v), value: v, unit: null });

export async function randomEdit(d: SimDevice, rng: Rng): Promise<void> {
  d.repo.internal.now = () => T(++stamp);
  const live = async <R extends BaseRow>(t: EntityTableName) => ((await d.db.table(t).toArray()) as R[]).filter((r) => !r.deleted_at);
  const dead = async <R extends BaseRow>(t: EntityTableName) => ((await d.db.table(t).toArray()) as R[]).filter((r) => r.deleted_at);
  const x = rng();
  try {
    if (x < 0.22) {
      await seed(d.repo, 'meal_logs', { local_date: '2030-01-02', name: `meal ${Math.floor(rng() * 1e6)}`, calories: entry(400), protein_g: null, legacy_estimate: false });
    } else if (x < 0.42) {
      const m = pick(rng, await live<MealLogRow>('meal_logs'));
      if (m) await d.repo.update('meal_logs', m.id, m.revision, { name: `${d.name} ${Math.floor(rng() * 1e6)}` }, 'sim');
    } else if (x < 0.5) {
      const m = pick(rng, await live<MealLogRow>('meal_logs'));
      if (m) await d.repo.remove('meal_logs', m.id, m.revision, 'sim');
    } else if (x < 0.55) {
      const m = pick(rng, await dead<MealLogRow>('meal_logs'));
      if (m)
        await d.repo.internal.write(async () => {
          await d.repo.internal.restore('meal_logs', m.id, m.revision, {}, 'sim');
          await d.repo.internal.bump();
        });
    } else if (x < 0.65) {
      const s = await seed<SessionRow>(d.repo, 'sessions', { local_date: '2030-01-02', status: 'completed', program_version_id: null, prescription_snapshot: null });
      const se = await seed(d.repo, 'session_exercises', { session_id: s.id, order: 1, legacy_name: 'Squat', exercise_id: null, related_exercise_id: null, mapping: null });
      await seed(d.repo, 'sets', { session_exercise_id: se.id, set_number: 1, kind: 'working', side: 'both', load: entry(100), reps: entry(5), rir: null, done: false, legacy: false });
    } else if (x < 0.78) {
      const s = pick(rng, await live<SetRow>('sets'));
      if (s) await d.repo.update('sets', s.id, s.revision, { done: !s.done }, 'sim');
    } else if (x < 0.84) {
      const s = pick(rng, await live<SetRow>('sets'));
      if (s) await d.repo.remove('sets', s.id, s.revision, 'sim');
    } else if (x < 0.92) {
      const s = pick(rng, await live<SessionRow>('sessions'));
      if (s) await d.repo.update('sessions', s.id, s.revision, { notes: `${d.name} note ${Math.floor(rng() * 1e3)}` } as never, 'sim');
    } else {
      // Program ids derive from their key in the app (programImport), so two devices creating the same program
      // create the SAME record (an `exists` conflict), never two records with one key.
      const key = `k${Math.floor(rng() * 6)}`;
      await seed(d.repo, 'programs', { id: programId(key), key, name: `Program ${d.name}` });
    }
  } catch {
    /* a refused local edit (e.g. a duplicate program key, a deleted parent) is part of normal use */
  }
}

async function resolveAll(env: ConvergenceEnv, d: SimDevice, rng: Rng): Promise<number> {
  const e = engine(env, d, rng, { faults: false }, { aborted: 0 });
  let n = 0;
  for (const c of await d.db.sync_conflicts.where('status').equals('open').toArray()) {
    const p = await previewConflict(e, c.id);
    const choice = p.choices.includes('keep_server') && rng() < 0.5 ? 'keep_server' : p.choices.includes('accept_delete') ? 'accept_delete' : (pick(rng, p.choices.filter((x) => x !== 'edit')) ?? null);
    if (!choice) continue;
    await resolveConflict(e, c.id, choice, p, { confirmReplaceLaterEdits: true });
    n++;
  }
  return n;
}

export type Mismatch = string;

/** Compare every device with the server, record by record. Returns the differences (empty = converged). */
export async function compare(env: ConvergenceEnv): Promise<Mismatch[]> {
  const server = await env.serverRecords();
  const out: Mismatch[] = [];
  for (const d of env.devices) {
    const pending = { outbox: await d.db.outbox.count(), inflight: await d.db.sync_inflight.count(), conflicts: await d.db.sync_conflicts.where('status').equals('open').count(), deferred: await d.db.sync_deferred.count(), failed: await d.db.sync_failed.count() };
    for (const [k, v] of Object.entries(pending)) if (v !== 0) out.push(`${d.name}: ${v} ${k} (expected none)`);
    const seen = new Set<string>();
    // Every synced table, not only the ones the simulation edits: anything on the server must be on every device.
    for (const t of ENTITY_TABLES.filter((x) => !LOCAL_ONLY_TABLES.has(x))) {
      for (const r of (await d.db.table(t).toArray()) as Record<string, unknown>[]) {
        const k = `${t}/${r.id as string}`;
        seen.add(k);
        const s = server.get(k);
        const meta0 = await d.db.server_meta.get([t, r.id as string]);
        if (!s && r.deleted_at && !meta0) continue; // created and deleted here before it was ever sent (§4.1)
        if (!s) {
          out.push(`${d.name}: ${k} is not on the server`);
          continue;
        }
        if (contentHash(r) !== contentHash(s.data)) out.push(`${d.name}: ${k} content differs`);
        if (!!r.deleted_at !== s.deleted) out.push(`${d.name}: ${k} tombstone differs`);
        const meta = await d.db.server_meta.get([t, r.id as string]);
        if (!meta || meta.applied !== s.revision || meta.base !== s.revision || meta.known !== s.revision) out.push(`${d.name}: ${k} revisions ${JSON.stringify(meta && { known: meta.known, base: meta.base, applied: meta.applied })} ≠ server ${s.revision}`);
      }
    }
    for (const k of server.keys()) if (!seen.has(k)) out.push(`${d.name}: ${k} missing locally`);
  }
  return out;
}

export async function runConvergence(env: ConvergenceEnv, opts: { seed: number; rounds: number; onRound?: (r: RoundReport) => void }): Promise<RoundReport[]> {
  const rng = mulberry32(opts.seed);
  const reports: RoundReport[] = [];
  for (let round = 1; round <= opts.rounds; round++) {
    const counters = { aborted: 0 };
    let errors = 0;
    // 1. Random local work and faulty cycles, interleaved across devices.
    for (let step = 0; step < 6; step++) {
      const d = env.devices[Math.floor(rng() * env.devices.length)]!;
      for (let i = 0, n = 1 + Math.floor(rng() * 3); i < n; i++) await randomEdit(d, rng);
      const x = rng();
      if (x < 0.15) d.server.lose = 1;
      else if (x < 0.22) d.server.failApply = 1;
      else if (x < 0.28) d.server.failPull = 1;
      else if (x < 0.33) d.server.failAck = 1;
      else if (x < 0.4) d.server.corruptToken = true;
      const r = await engine(env, d, rng, { faults: true }, counters).runCycle();
      if (r.status === 'error') errors++;
      await refreshCtx(d);
      d.server.lose = d.server.failApply = d.server.failPull = d.server.failAck = 0;
      d.server.corruptToken = false;
    }
    // 2. Quiescence: plain cycles and conflict resolution until nothing is left.
    let resolved = 0;
    for (let pass = 0; pass < 12; pass++) {
      for (const d of env.devices) {
        await refreshCtx(d);
        const r = await engine(env, d, rng, { faults: false }, counters).runCycle();
        if (r.status !== 'ok') throw new Error(`round ${round}: ${d.name} cycle ${JSON.stringify(r)}`);
        resolved += await resolveAll(env, d, rng);
      }
      if (!(await compare(env)).length) break;
    }
    const mismatches = await compare(env);
    if (mismatches.length) throw new Error(`round ${round} (seed ${opts.seed}) did not converge:\n${mismatches.slice(0, 20).join('\n')}`);
    const rep: RoundReport = {
      round,
      records: (await env.serverRecords()).size,
      conflictsResolved: resolved,
      aborted: counters.aborted,
      errors,
      requests: env.devices.reduce((s, d) => s + d.server.calls, 0),
      bytesIn: env.devices.reduce((s, d) => s + d.server.bytesIn, 0),
      bytesOut: env.devices.reduce((s, d) => s + d.server.bytesOut, 0),
    };
    reports.push(rep);
    opts.onRound?.(rep);
  }
  return reports;
}
