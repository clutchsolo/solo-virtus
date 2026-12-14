import { ROW_SCHEMAS } from '../data/backupSchemas';
import { ENTITY_TABLES, type EntityTableName } from '../data/db';
import { PARENTS } from '../data/repo';
import { programId } from '../data/ids';
import { envelopeHash } from './content';
import { SyncRpcError, type ApplyResult, type PulledRow, type PullPage, type SyncServer, type WireOp } from './transport';

// An in-memory model of the M3a server contract for deterministic unit tests (never bundled; synthetic data only).
// It follows `private.apply_op` / `apply_one` / `sv_pull_changes` / `sv_ack_pull` rule for rule: compare-and-set
// on the server revision, merges for update/delete, whole-record undelete/replace, idempotent op ids with a
// fingerprint, parent/child/unique conflicts, update_required releasing the claim, and a transaction-ordered feed
// with signed (here: opaque) page and ack tokens. The CI database job runs the same engine against the real server.

const UPDATE_FIELDS: Record<EntityTableName, string[]> = {
  programs: ['name'],
  exercises: ['name'],
  program_versions: [],
  skill_stage_log: [],
  sessions: ['notes'],
  session_exercises: [],
  sets: ['done'],
  activities: [],
  mobility_completions: [],
  meal_logs: ['name'],
  checkins: [],
  recovery_metrics: [],
  bodyweights: [],
  photo_meta: [],
  profile: [],
  preferences: ['values'],
};
const REMOVE = new Set<EntityTableName>(['programs', 'exercises', 'sessions', 'session_exercises', 'sets', 'activities', 'mobility_completions', 'meal_logs', 'checkins', 'recovery_metrics', 'bodyweights', 'photo_meta']);
const UNIQUE: Partial<Record<EntityTableName, string[][]>> = { programs: [['key']], exercises: [['program_id', 'key']], program_versions: [['program_id', 'content_sha256']] };
const ORD = new Map(ENTITY_TABLES.map((t, i) => [t, i + 1]));

type Stored = { revision: number; deleted: boolean; data: Record<string, unknown>; txid: number };
type Account = { rows: Map<string, Stored>; processed: Map<string, { hash: string; result: ApplyResult | null }>; devices: Map<string, number>; allowed: boolean };

const k = (t: string, id: string) => `${t}/${id}`;
const enc = (o: object) => btoa(JSON.stringify(o));
const dec = (s: string) => JSON.parse(atob(s)) as Record<string, unknown>;

export class FakeSyncServer {
  accounts = new Map<string, Account>();
  private txid = 1;
  /** Every request: `fn@user/device#token`. */
  log: string[] = [];
  schemaVersions = [1];
  /** Validate final records like the server (off only to model fields from a newer record schema). */
  validate = true;
  /** Fault injection: the next N apply calls commit but their response is lost (network error after commit). */
  loseResponses = 0;
  /** The next N calls of the named fn fail with a temporary error before doing anything. */
  failNext = new Map<string, number>();
  /** Tokens issued before this generation are refused (simulates expiry / key rotation). */
  tokenGen = 0;
  bytesIn = 0;
  bytesOut = 0;
  private holds = new Map<string, (() => Promise<void>)[]>();

  account(user: string): Account {
    let a = this.accounts.get(user);
    if (!a) this.accounts.set(user, (a = { rows: new Map(), processed: new Map(), devices: new Map(), allowed: true }));
    return a;
  }
  /** The next call of `fn` waits until the returned function is called. */
  hold(fn: string): () => void {
    let open!: () => void;
    const p = new Promise<void>((r) => (open = r));
    this.holds.set(fn, [...(this.holds.get(fn) ?? []), () => p]);
    return open;
  }
  private async gate(fn: string) {
    const g = this.holds.get(fn)?.shift();
    if (g) await g();
  }

  /** A client for one device of one account, sending `token` (recorded, as the real server would see it). */
  client(user: string, device: string, token = `t-${user}`, valid: () => boolean = () => true): SyncServer {
    const call = async <T>(fn: string, args: unknown, run: (a: Account) => T): Promise<T> => {
      this.log.push(`${fn}@${user}/${device}#${token}`);
      this.bytesIn += JSON.stringify(args ?? null).length;
      await this.gate(fn);
      const n = this.failNext.get(fn) ?? 0;
      if (n > 0) {
        this.failNext.set(fn, n - 1);
        throw new SyncRpcError('temporary', 'network');
      }
      if (!valid()) throw new SyncRpcError('jwt', 'jwt');
      const a = this.account(user);
      if (!a.allowed) throw new SyncRpcError('not_authorized', 'sv:not_authorized');
      if (!a.devices.has(device)) a.devices.set(device, 0);
      const out = run(a);
      this.bytesOut += JSON.stringify(out ?? null).length;
      return out;
    };
    return {
      applyChanges: (ops) =>
        call('sv_apply_changes', ops, (a) => {
          const tx = this.txid++;
          const results = ops.map((op) => this.applyOne(a, tx, op));
          if (this.loseResponses > 0) {
            this.loseResponses--;
            throw new SyncRpcError('temporary', 'network');
          }
          return { results };
        }),
      pull: (since, pageToken, limit = 1000) => call('sv_pull_changes', { since, pageToken }, (a) => this.pull(a, user, device, since, pageToken, limit)),
      ack: (ackToken) =>
        call('sv_ack_pull', ackToken, (a) => {
          const t = this.verify(ackToken, 'ack', user, device);
          const w = Number(t.w);
          a.devices.set(device, Math.max(a.devices.get(device) ?? 0, w));
          return { acked_cursor: String(a.devices.get(device)) };
        }),
    };
  }

  private verify(token: string, kind: string, user: string, device: string): Record<string, unknown> {
    let t: Record<string, unknown>;
    try {
      t = dec(token);
    } catch {
      throw new SyncRpcError('invalid_token', 'sv:invalid_token');
    }
    if (t.k !== kind || t.o !== user || t.d !== device || t.g !== this.tokenGen) throw new SyncRpcError('invalid_token', 'sv:invalid_token');
    return t;
  }

  private applyOne(a: Account, tx: number, e: WireOp): ApplyResult {
    const hash = envelopeHash({ table: e.table, row_id: e.row_id, op: e.op, base_revision: e.base_revision, payload: e.payload, local_revision: e.local_revision });
    const prev = a.processed.get(e.op_id);
    let res: ApplyResult;
    if (prev) {
      if (prev.hash !== hash) return { op_id: e.op_id, status: 'rejected', reason: 'op_id_reused' };
      res = { ...prev.result!, replayed: true };
    } else {
      res = this.applyOp(a, tx, e, hash);
      if (res.reason !== 'update_required') a.processed.set(e.op_id, { hash, result: res });
    }
    if (res.status === 'conflict') {
      const cur = a.rows.get(k(e.table, e.row_id));
      res = { ...res, server_row: cur ? { revision: cur.revision, deleted: cur.deleted, data: structuredClone(cur.data) } : null };
    }
    return res;
  }

  private applyOp(a: Account, tx: number, e: WireOp, hash: string): ApplyResult {
    const r = (status: ApplyResult['status'], reason?: string, extra: Partial<ApplyResult> = {}): ApplyResult => ({ op_id: e.op_id, status, ...(reason ? { reason } : {}), ...extra });
    if (!ORD.has(e.table)) return r('rejected', 'invalid');
    if (e.payload_hash !== hash) return r('rejected', 'payload_hash_mismatch');
    if (e.payload.id !== e.row_id || e.payload.revision !== e.local_revision) return r('rejected', 'invalid');
    if (!this.schemaVersions.includes(e.payload.schema_version as number)) return r('rejected', 'update_required');
    const id = k(e.table, e.row_id);
    const cur = a.rows.get(id);
    const write = (data: Record<string, unknown>, deleted: boolean): ApplyResult => {
      // The server validates the FINAL record with schemas generated from these client schemas (serverSchemas test).
      if (this.validate && !ROW_SCHEMAS[e.table].safeParse(data).success) return r('rejected', 'invalid');
      // Like the real server's semantic checks: a program's id must derive from its key.
      if (this.validate && e.table === 'programs' && data.id !== programId(String(data.key))) return r('rejected', 'invalid');
      const clash = this.checkWrite(a, e.table, e.row_id, data, deleted);
      if (clash) return r('conflict', clash);
      const revision = (cur?.revision ?? 0) + 1;
      a.rows.set(id, { revision, deleted, data: structuredClone(data), txid: tx });
      return r('applied', undefined, { revision });
    };
    const base = e.base_revision;
    if (e.op === 'insert') {
      if (base !== null || e.payload.deleted_at) return r('rejected', 'invalid');
      if (cur) return r('conflict', cur.deleted ? 'deleted' : 'exists');
      return write(e.payload, false);
    }
    if (e.op === 'delete') {
      if (!REMOVE.has(e.table)) return r('rejected', 'not_allowed');
      if (!e.payload.deleted_at) return r('rejected', 'invalid');
      if (!cur) return base !== null ? r('conflict', 'not_found') : write(e.payload, true);
      if (cur.revision !== base) return r('conflict', 'stale');
      if (cur.deleted) return r('applied', undefined, { revision: cur.revision, noop: true });
      for (const [f, v] of Object.entries(e.payload)) {
        if (!['deleted_at', 'updated_at', 'revision', 'schema_version'].includes(f) && JSON.stringify(v) !== JSON.stringify(cur.data[f])) return r('rejected', 'not_allowed');
      }
      return write({ ...cur.data, deleted_at: e.payload.deleted_at, updated_at: e.payload.updated_at, revision: e.payload.revision }, true);
    }
    if (e.op === 'update') {
      if (!cur) return r('conflict', 'not_found');
      if (cur.deleted) return r('conflict', 'deleted');
      if (cur.revision !== base) return r('conflict', 'stale');
      if (e.payload.deleted_at) return r('rejected', 'invalid');
      const allowed = [...UPDATE_FIELDS[e.table], 'updated_at', 'revision'];
      for (const [f, v] of Object.entries(e.payload)) {
        if (f !== 'schema_version' && JSON.stringify(v) !== JSON.stringify(cur.data[f]) && !allowed.includes(f)) return r('rejected', 'not_allowed');
      }
      const merged = { ...cur.data };
      for (const f of allowed) if (f in e.payload) merged[f] = e.payload[f];
      return write(merged, false);
    }
    // undelete / replace
    if (!cur) return r('conflict', 'not_found');
    if (e.op === 'undelete' && !cur.deleted) return r('conflict', 'not_deleted');
    if (e.op === 'replace' && cur.deleted) return r('conflict', 'deleted');
    if (e.op === 'undelete' && !REMOVE.has(e.table)) return r('rejected', 'not_allowed');
    if (cur.revision !== base) return r('conflict', 'stale');
    if (e.payload.deleted_at) return r('rejected', 'invalid');
    if (e.table === 'program_versions' || e.table === 'skill_stage_log') return r('rejected', 'immutable');
    return write(e.payload, false);
  }

  /** Parent, child and unique-key rules (the server's triggers and indexes). */
  private checkWrite(a: Account, table: EntityTableName, rowId: string, data: Record<string, unknown>, deleted: boolean): string | null {
    if (!deleted) {
      for (const rel of PARENTS[table] ?? []) {
        const pid = data[rel.field];
        if (pid === null || pid === undefined) continue;
        const p = a.rows.get(k(rel.table, pid as string));
        if (!p) return 'parent_missing';
        if (p.deleted) return 'parent_deleted';
      }
      for (const cols of UNIQUE[table] ?? []) {
        for (const [key, s] of a.rows) {
          if (!key.startsWith(`${table}/`) || key === k(table, rowId)) continue;
          if (cols.every((c) => JSON.stringify(s.data[c]) === JSON.stringify(data[c]))) return 'duplicate_key';
        }
      }
    } else {
      for (const [child, rels] of Object.entries(PARENTS) as [EntityTableName, { field: string; table: EntityTableName }[]][]) {
        for (const rel of rels) {
          if (rel.table !== table) continue;
          for (const [key, s] of a.rows) if (key.startsWith(`${child}/`) && !s.deleted && s.data[rel.field] === rowId) return 'has_live_children';
        }
      }
    }
    return null;
  }

  private pull(a: Account, user: string, device: string, since: string | null, pageToken: string | null, limit: number): PullPage {
    let s: number;
    let w: number;
    let after: [number, number, string] | null = null;
    if (pageToken) {
      const t = this.verify(pageToken, 'page', user, device);
      s = Number(t.s);
      w = Number(t.w);
      after = t.a as [number, number, string];
    } else {
      if (since === null || !/^[0-9]{1,20}$/.test(since)) throw new SyncRpcError('invalid_token', 'sv:invalid_cursor');
      s = Number(since);
      if (s !== 0 && s > (a.devices.get(device) ?? 0)) throw new SyncRpcError('invalid_token', 'sv:invalid_cursor');
      w = this.txid; // every transaction below has finished (the fake has no concurrent ones)
    }
    const all = [...a.rows]
      .map(([key, v]) => {
        const [table, id] = key.split('/') as [EntityTableName, string];
        return { table, id, v, rank: v.deleted ? 100 - ORD.get(table)! : ORD.get(table)! };
      })
      .filter((x) => x.v.txid >= s && x.v.txid < w)
      .sort((x, y) => x.v.txid - y.v.txid || x.rank - y.rank || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
      .filter((x) => !after || cmp([x.v.txid, x.rank, x.id], after) > 0);
    const page = all.slice(0, limit);
    const more = all.length > limit;
    const rows: PulledRow[] = page.map((x) => ({ table: x.table, id: x.id, txid: String(x.v.txid), revision: x.v.revision, deleted: x.v.deleted, data: structuredClone(x.v.data) }));
    const last = page[page.length - 1];
    if (more && last) return { rows, watermark: String(w), page_bytes: 0, next_page_token: enc({ k: 'page', o: user, d: device, s, w, a: [last.v.txid, last.rank, last.id], g: this.tokenGen }) };
    return { rows, watermark: String(w), page_bytes: 0, next_page_token: null, ack_token: enc({ k: 'ack', o: user, d: device, w, g: this.tokenGen }) };
  }

  /** Server copy of one record (for assertions). */
  row(user: string, table: EntityTableName, id: string): Stored | undefined {
    return this.account(user).rows.get(k(table, id));
  }
  /** Another device's write made directly on the server (as if pushed elsewhere). */
  external(user: string, table: EntityTableName, data: Record<string, unknown>, deleted = false): number {
    const a = this.account(user);
    const id = k(table, data.id as string);
    const revision = (a.rows.get(id)?.revision ?? 0) + 1;
    a.rows.set(id, { revision, deleted, data: structuredClone(data), txid: this.txid++ });
    return revision;
  }
}

const cmp = (x: [number, number, string], y: [number, number, string]) => x[0] - y[0] || x[1] - y[1] || (x[2] < y[2] ? -1 : x[2] > y[2] ? 1 : 0);
