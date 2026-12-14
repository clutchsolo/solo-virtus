import { ENTITY_TABLES, type BaseRow, type EntityTableName, type InflightRow, type OutboxRow, type ServerMetaRow, type SvDb, type SyncDeferredRow, type SyncOp } from '../data/db';
import { classifyStorageError } from '../data/errors';
import { newId } from '../data/ids';
import { PARENTS, type Repository } from '../data/repo';
import { contentHash, envelopeHash, jsonBytes, liveContentHash, LOCAL_ONLY_TABLES, PROTECTED_TABLES, toServer } from './content';
import { GEN_KEY, STATUS_KEY, SyncAbortedError, type ContextGuard, type SyncContext } from './context';
import { MAX_OPS, MAX_RECORD_BYTES, MAX_REQUEST_BYTES, PROTOCOL, PULL_LIMIT, SyncRpcError, classifySyncError, type ApplyResult, type PulledRow, type PullPage, type SyncServer, type WireOp } from './transport';

// The M3c-1 synchronization engine (M3C_PLAN §4–§5, §8; A27, A30, A41, A45; AUTH-17 §3).
//
// Push: pending outbox entries are frozen (one transaction) into immutable envelopes — at most one per record — and
// sent with idempotent op ids; every response is settled in one transaction. Retries resend the same bytes.
// Pull: the signed watermark feed, one transaction per page; a row is applied, recognized as already applied, or
// durably deferred; the cursor moves only after the acknowledgement.
// Revisions (server_meta): `known` only ever grows and is never used as a compare-and-set base; `base` is the server
// revision the local copy is based on, so pending edits are sent against the version the user actually edited
// (a newer concurrent server edit becomes a conflict, never an overwrite); `applied` advances only when the content
// of that server revision is applied locally.
// Every request and every commit is checked against the sync context; every commit also re-checks `syncGen` inside
// its transaction. Sync is disabled for a profile until its initialization is complete (AUTH-17 §2).

export type SyncStatusRow = {
  cursor: string | null;
  pullSession: { since: string; next: string | null; ack: string | null; watermark: string | null } | null;
  init: { status: 'not_started' | 'initialized'; at: string | null };
  roundsCompleted: number;
  lastSuccessAt: string | null;
  lastError: string | null;
  pausedReason: 'update_required' | 'needs_initialization' | null;
  pausedProtocol: number | null;
};
export const EMPTY_STATUS: SyncStatusRow = { cursor: null, pullSession: null, init: { status: 'not_started', at: null }, roundsCompleted: 0, lastSuccessAt: null, lastError: null, pausedReason: null, pausedProtocol: null };

/** Test seam: awaited at every request and commit boundary, so tests can change authentication at each one (C14). */
export type Hooks = { at?: (point: string) => Promise<void> | void };
export type EngineDeps = {
  repo: Repository;
  server: SyncServer;
  ctx: SyncContext;
  guard: ContextGuard;
  /** A definitive `sv:not_authorized`: lock through M3b (A36). */
  onNotAuthorized?: () => Promise<void>;
  now?: (() => Date) | undefined;
  hooks?: Hooks | undefined;
  limits?: { maxOps?: number; maxBytes?: number; pullLimit?: number };
};

export type CycleResult =
  | { status: 'ok'; pushed: number; pulled: number; conflicts: number; failed: number }
  | { status: 'not_initialized' | 'paused' | 'aborted'; reason: string }
  | { status: 'error'; kind: SyncRpcError['kind']; code: string };

const ORD = new Map(ENTITY_TABLES.map((t, i) => [t, i + 1]));
const LIVE_OPS: ReadonlySet<SyncOp> = new Set(['insert', 'update', 'undelete', 'replace']);
const key = (t: string, id: string) => `${t}/${id}`;

export class SyncEngine {
  private readonly db: SvDb;
  readonly repo: Repository;
  constructor(private readonly d: EngineDeps) {
    this.db = d.repo.db;
    this.repo = d.repo;
  }
  private now = () => (this.d.now?.() ?? new Date()).toISOString();
  nowIso = () => this.now();
  private at = async (p: string) => {
    await this.d.hooks?.at?.(p);
  };

  // ------------------------------------------------------------------ state and the commit guard

  async status(): Promise<SyncStatusRow> {
    return { ...EMPTY_STATUS, ...((await this.db.sync_state.get(STATUS_KEY))?.value as Partial<SyncStatusRow> | undefined) };
  }
  private async putStatus(patch: Partial<SyncStatusRow>) {
    const cur = await this.status();
    await this.db.sync_state.put({ key: STATUS_KEY, value: { ...cur, ...patch } });
  }

  /** One profile-database transaction, preceded by the context check and re-checking `syncGen` inside (§8.2). */
  async commit<T>(point: string, fn: () => Promise<T>): Promise<T> {
    await this.d.guard.check();
    await this.at(`commit:${point}`);
    try {
      return await this.db.transaction('rw', this.db.tables, async () => {
        const gen = Number((await this.db.sync_state.get(GEN_KEY))?.value ?? 0);
        if (gen !== this.d.ctx.syncGen) throw new SyncAbortedError('the profile was locked or its session changed');
        return fn();
      });
    } catch (e) {
      if (e instanceof SyncAbortedError || e instanceof SyncRpcError) throw e;
      throw classifyStorageError(e);
    }
  }

  /** A request, with the context checked before it is sent and before its response is used. */
  private async request<T>(point: string, send: () => Promise<T>): Promise<T> {
    await this.d.guard.check();
    await this.at(`before:${point}`);
    let res: T;
    try {
      res = await send();
    } catch (e) {
      throw classifySyncError(e);
    }
    await this.at(`after:${point}`);
    await this.d.guard.check();
    return res;
  }

  // ------------------------------------------------------------------ one cycle

  /** One cycle. Automatic cycles skip a profile paused for `update_required` by this protocol; a manual "Sync now"
   *  (`retryPaused`) tries again and pauses again if the server still refuses. */
  async runCycle(opts: { retryPaused?: boolean } = {}): Promise<CycleResult> {
    const st = await this.status();
    if (st.init.status !== 'initialized') return { status: 'not_initialized', reason: 'this profile has not completed its approved initialization' };
    if (st.pausedReason === 'update_required' && st.pausedProtocol === PROTOCOL && !opts.retryPaused) return { status: 'paused', reason: 'update_required' };
    let pushed = 0;
    let pulled = 0;
    try {
      pushed += await this.pushAll();
      pulled += await this.pullAll();
      pushed += await this.pushAll(); // records unblocked by the pull (e.g. a delete after an update)
      await this.commit('round', async () => {
        const s = await this.status();
        await this.putStatus({ roundsCompleted: s.roundsCompleted + 1, lastSuccessAt: this.now(), lastError: null, pausedReason: null, pausedProtocol: null });
      });
    } catch (e) {
      return this.stopped(e);
    }
    return { status: 'ok', pushed, pulled, conflicts: await this.db.sync_conflicts.where('status').equals('open').count(), failed: await this.db.sync_failed.count() };
  }

  private async stopped(e: unknown): Promise<CycleResult> {
    if (e instanceof SyncAbortedError) return { status: 'aborted', reason: e.why };
    if (!(e instanceof SyncRpcError)) throw e;
    if (e.kind === 'not_authorized') {
      await this.d.onNotAuthorized?.();
    } else if (e.kind === 'update_required' || e.kind === 'stale_initialization' || e.kind === 'not_initialized') {
      const reason = e.kind === 'update_required' ? 'update_required' : 'needs_initialization';
      try {
        await this.commit('pause', () => this.putStatus({ pausedReason: reason, pausedProtocol: PROTOCOL, lastError: e.code }));
      } catch {
        /* the context changed meanwhile: nothing to record */
      }
    } else {
      try {
        await this.commit('error', () => this.putStatus({ lastError: e.kind }));
      } catch {
        /* nothing to record */
      }
    }
    return { status: 'error', kind: e.kind, code: e.code };
  }

  // ------------------------------------------------------------------ push

  private async pushAll(): Promise<number> {
    let n = 0;
    for (let round = 0; round < 1000; round++) {
      const envs = await this.freeze();
      if (!envs.length) return n;
      for (const batch of this.batches(envs)) {
        const res = await this.request('push', () => this.d.server.applyChanges(batch.map(wire)));
        const stop = await this.commit('settle', () => this.settle(res.results));
        n += batch.length;
        if (stop) throw stop;
      }
    }
    return n;
  }

  /** Freeze pending outbox entries into envelopes, or return the unsettled ones unchanged (A27). One transaction. */
  async freeze(): Promise<InflightRow[]> {
    return this.commit('freeze', async () => {
      const existing = await this.db.sync_inflight.orderBy('order').toArray();
      if (existing.length) return existing;
      const entries = (await this.db.outbox.orderBy('seq').toArray()).filter((e) => e.profile_id === this.d.repo.profileId && !LOCAL_ONLY_TABLES.has(e.table));
      const byRecord = new Map<string, OutboxRow[]>();
      for (const e of entries) byRecord.set(key(e.table, e.row_id), [...(byRecord.get(key(e.table, e.row_id)) ?? []), e]);
      const out: Omit<InflightRow, 'order'>[] = [];
      for (const list of byRecord.values()) {
        const { table, row_id } = list[0]!;
        if (await this.blocked(table, row_id)) continue;
        const meta = await this.db.server_meta.get([table, row_id]);
        const local = (await this.db.table(table).get(row_id)) as BaseRow | undefined;
        // Created and deleted here before it ever reached the server: nothing to send (§4.1).
        if (!meta && local?.deleted_at && list[0]!.op === 'upsert' && list[0]!.base_revision === null) {
          await this.db.outbox.bulkDelete(list.map((e) => e.seq!));
          continue;
        }
        const seg = segment(list);
        const last = seg[seg.length - 1]!;
        let op: SyncOp | null;
        if (last.op === 'delete') op = meta ? (meta.base_deleted ? null : 'delete') : 'delete';
        else if (!meta) op = 'insert';
        else if (meta.base_deleted) op = 'undelete';
        else op = seg.some((e) => e.intent === 'replace') ? 'replace' : 'update';
        if (op === null) {
          // Already deleted on the server: the local delete is settled without a request.
          await this.db.outbox.bulkDelete(seg.map((e) => e.seq!));
          continue;
        }
        const payload = toServer(last.payload as Record<string, unknown>, meta);
        const base_revision = op === 'insert' || (op === 'delete' && !meta) ? null : meta!.base;
        const local_revision = payload.revision as number;
        const env = {
          op_id: newId(),
          table,
          row_id,
          op,
          base_revision,
          payload,
          payload_hash: envelopeHash({ table, row_id, op, base_revision, payload, local_revision }),
          local_revision,
          covers_seq: last.seq!,
          profile_id: this.d.repo.profileId,
          user_id: this.d.ctx.boundUserId,
          sync_gen: this.d.ctx.syncGen,
          created_at: this.now(),
        };
        if (jsonBytes(payload) > MAX_RECORD_BYTES) {
          await this.db.sync_failed.put({ op_id: env.op_id, table, row_id, envelope: { ...env, order: 0 }, reason: 'too_large', created_at: env.created_at });
          continue;
        }
        out.push(env);
      }
      // Live writes parents first, deletes children first, then outbox order (§4.2).
      out.sort((a, b) => rank(a) - rank(b) || a.covers_seq - b.covers_seq);
      const rows = out.map((e, i) => ({ ...e, order: i }));
      await this.db.sync_inflight.bulkAdd(rows);
      return rows;
    });
  }

  private batches(envs: InflightRow[]): InflightRow[][] {
    const maxOps = this.d.limits?.maxOps ?? MAX_OPS;
    const maxBytes = (this.d.limits?.maxBytes ?? MAX_REQUEST_BYTES) - 1024;
    const out: InflightRow[][] = [];
    let cur: InflightRow[] = [];
    let bytes = 2;
    for (const e of envs) {
      const b = jsonBytes(wire(e)) + 1;
      if (cur.length && (cur.length >= maxOps || bytes + b > maxBytes)) {
        out.push(cur);
        cur = [];
        bytes = 2;
      }
      cur.push(e);
      bytes += b;
    }
    if (cur.length) out.push(cur);
    return out;
  }

  /** Settle one response (inside the commit). Returns an error to raise AFTER committing (update_required). */
  private async settle(results: ApplyResult[]): Promise<SyncRpcError | null> {
    let stop: SyncRpcError | null = null;
    for (const r of results) {
      const env = await this.db.sync_inflight.get(r.op_id);
      if (!env) continue; // already settled
      const id: [EntityTableName, string] = [env.table, env.row_id];
      if (r.status === 'applied') {
        const rev = r.revision!;
        const meta: ServerMetaRow = (await this.db.server_meta.get(id)) ?? {
          table: env.table,
          row_id: env.row_id,
          known: 0,
          base: 0,
          base_deleted: false,
          applied: 0,
          applied_sha256: null,
          server_profile_id: env.payload.profile_id as string,
        };
        meta.known = Math.max(meta.known, rev);
        if (rev >= meta.base) {
          meta.base = rev;
          meta.base_deleted = env.op === 'delete';
        }
        const later = (await this.db.outbox.where('[table+row_id]').equals(id).toArray()).filter((e) => e.seq! > env.covers_seq);
        // Whole-record writes store exactly the payload; merged writes (update/delete) don't, so `applied` stays
        // and the pull applies the server's merged content (A41).
        if ((env.op === 'insert' || env.op === 'replace' || env.op === 'undelete') && !r.noop && !later.length && rev > meta.applied) {
          meta.applied = rev;
          meta.applied_sha256 = contentHash(env.payload);
        }
        await this.db.server_meta.put(meta);
        await this.db.outbox.bulkDelete((await this.db.outbox.where('[table+row_id]').equals(id).toArray()).filter((e) => e.seq! <= env.covers_seq).map((e) => e.seq!));
        await this.db.sync_inflight.delete(env.op_id);
        await this.retryDeferredFor(env.table, env.row_id);
      } else if (r.status === 'conflict') {
        const meta = await this.db.server_meta.get(id);
        if (meta && r.server_row && r.server_row.revision > meta.known) await this.db.server_meta.put({ ...meta, known: r.server_row.revision });
        await this.db.sync_conflicts.add({
          id: newId(),
          table: env.table,
          row_id: env.row_id,
          reason: r.reason ?? 'conflict',
          envelope: env,
          server: r.server_row ? { revision: r.server_row.revision, deleted: r.server_row.deleted, data: r.server_row.data } : null,
          local_at_conflict: (await this.db.table(env.table).get(env.row_id)) ?? null,
          status: 'open',
          resolution: null,
          created_at: this.now(),
          resolved_at: null,
        });
        await this.db.sync_inflight.delete(env.op_id);
        await this.closeIfIdentical(env.table, env.row_id);
      } else if (r.reason === 'update_required') {
        stop = new SyncRpcError('update_required', 'sv:update_required'); // the envelope stays and is resent later
        await this.putStatus({ pausedReason: 'update_required', pausedProtocol: PROTOCOL });
      } else {
        await this.db.sync_failed.put({ op_id: env.op_id, table: env.table, row_id: env.row_id, envelope: env, reason: r.reason ?? 'rejected', created_at: this.now() });
        await this.db.sync_inflight.delete(env.op_id);
      }
    }
    return stop;
  }

  // ------------------------------------------------------------------ pull

  private async pullAll(): Promise<number> {
    const st = await this.status();
    let n = 0;
    let restarted = false;
    type Session = NonNullable<SyncStatusRow['pullSession']>;
    let session: Session = st.pullSession ?? { since: st.cursor ?? '0', next: null, ack: null, watermark: null };
    if (!session.ack) {
      for (;;) {
        let page: PullPage;
        try {
          const s = session;
          page = await this.request('pull', () => this.d.server.pull(s.next ? null : s.since, s.next, this.d.limits?.pullLimit ?? PULL_LIMIT));
        } catch (e) {
          if (e instanceof SyncRpcError && e.kind === 'invalid_token' && session.next && !restarted) {
            // A refused or expired page token: discard the session and start again from the acknowledged cursor.
            restarted = true;
            session = { since: st.cursor ?? '0', next: null, ack: null, watermark: null };
            await this.commit('pull-reset', () => this.putStatus({ pullSession: null }));
            continue;
          }
          throw e;
        }
        const next: Session = { since: session.since, next: page.next_page_token, ack: page.next_page_token ? null : (page.ack_token ?? null), watermark: page.watermark };
        await this.commit('page', async () => {
          for (const row of page.rows) await this.applyPulled(row);
          await this.retryDeferred();
          await this.putStatus({ pullSession: next });
        });
        n += page.rows.length;
        session = next;
        if (!page.next_page_token) break;
      }
    }
    const ack = session.ack!;
    const watermark = session.watermark!;
    try {
      await this.request('ack', () => this.d.server.ack(ack));
    } catch (e) {
      if (e instanceof SyncRpcError && e.kind === 'invalid_token') {
        // Never acknowledged: start again from the acknowledged cursor next time (re-application is idempotent).
        await this.commit('pull-reset', () => this.putStatus({ pullSession: null }));
      }
      throw e;
    }
    await this.commit('cursor', () => this.putStatus({ cursor: watermark, pullSession: null }));
    return n;
  }

  /** Is there local work for this record that a pulled version must not overwrite? */
  private async blocked(table: EntityTableName, rowId: string): Promise<boolean> {
    const id = [table, rowId];
    if (await this.db.sync_conflicts.where('[table+row_id]').equals(id).filter((c) => c.status === 'open').count()) return true;
    return (await this.db.sync_failed.where('[table+row_id]').equals(id).count()) > 0;
  }
  private async pending(table: EntityTableName, rowId: string): Promise<boolean> {
    const id = [table, rowId];
    if (await this.db.outbox.where('[table+row_id]').equals(id).count()) return true;
    if (await this.db.sync_inflight.where('[table+row_id]').equals(id).count()) return true;
    return this.blocked(table, rowId);
  }

  private async defer(row: PulledRow, reason: SyncDeferredRow['reason']) {
    const cur = await this.db.sync_deferred.get([row.table, row.id]);
    if (cur && cur.revision > row.revision) return; // keep the newer one
    const st = await this.status();
    await this.db.sync_deferred.put({
      table: row.table,
      row_id: row.id,
      revision: row.revision,
      deleted: row.deleted,
      data: row.data,
      reason,
      first_seen_round: cur?.first_seen_round ?? st.roundsCompleted,
      updated_at: this.now(),
    });
  }

  private async raiseKnown(table: EntityTableName, rowId: string, rev: number) {
    const meta = await this.db.server_meta.get([table, rowId]);
    if (meta && rev > meta.known) await this.db.server_meta.put({ ...meta, known: rev });
  }

  /** Apply, skip or defer one pulled row (inside a page commit). Returns what happened. */
  async applyPulled(row: PulledRow): Promise<'applied' | 'identical' | 'skipped' | 'superseded' | 'deferred' | 'conflict'> {
    const { table, id, revision: R } = row;
    const meta = await this.db.server_meta.get([table, id]);
    await this.raiseKnown(table, id, R);
    if (meta && R <= meta.applied) {
      await this.dropDeferred(table, id, R);
      return 'skipped';
    }
    if (await this.pending(table, id)) {
      // Never overwrite pending local work, and never rebase it onto R (AUTH-17): the pending edit is still sent
      // against `base`, so a genuine concurrent edit comes back as a conflict holding both versions.
      if (meta && R < meta.base) {
        await this.dropDeferred(table, id, R);
        return 'superseded';
      }
      await this.defer(row, 'pending_local');
      return 'deferred';
    }
    if (meta && R < meta.base) {
      // Older than this device's own acknowledged write: a newer server version exists and will be delivered.
      await this.dropDeferred(table, id, R);
      return 'superseded';
    }
    const local = (await this.db.table(table).get(id)) as BaseRow | undefined;
    if (row.deleted) {
      if (local && !local.deleted_at && PROTECTED_TABLES.has(table) && liveContentHash(local as Record<string, unknown>) !== liveContentHash(row.data)) {
        // Protected training record deleted elsewhere in a version different from this device's: held (§7.3).
        await this.db.sync_conflicts.add({
          id: newId(),
          table,
          row_id: id,
          reason: 'protected_delete',
          envelope: null,
          server: { revision: R, deleted: true, data: row.data },
          local_at_conflict: local,
          status: 'open',
          resolution: null,
          created_at: this.now(),
          resolved_at: null,
        });
        await this.dropDeferred(table, id, R);
        return 'conflict';
      }
      if (local && !local.deleted_at && (await this.d.repo.internal.liveChildren(table, id)).length) {
        await this.defer(row, 'has_live_children');
        return 'deferred';
      }
    } else {
      for (const rel of PARENTS[table] ?? []) {
        const pid = row.data[rel.field];
        if (pid === null || pid === undefined) continue;
        const parent = (await this.db.table(rel.table).get(pid as string)) as BaseRow | undefined;
        if (!parent) return this.defer(row, 'parent_missing').then(() => 'deferred' as const);
        if (parent.deleted_at) return this.defer(row, 'parent_deleted').then(() => 'deferred' as const);
      }
    }
    if (await this.uniqueClash(table, id, row.data)) {
      await this.defer(row, 'duplicate_key');
      return 'deferred';
    }
    const hash = contentHash(row.data);
    const identical = local ? contentHash(local as Record<string, unknown>) === hash : false;
    if (!identical) await this.d.repo.internal.applyRemote(table, row.data, `sync ${table} r${R}`);
    await this.db.server_meta.put({
      table,
      row_id: id,
      known: Math.max(meta?.known ?? 0, R),
      base: R,
      base_deleted: row.deleted,
      applied: R,
      applied_sha256: hash,
      server_profile_id: (row.data.profile_id as string) ?? meta?.server_profile_id ?? this.d.repo.profileId,
    });
    await this.dropDeferred(table, id, R);
    return identical ? 'identical' : 'applied';
  }

  private async dropDeferred(table: EntityTableName, id: string, upTo: number) {
    const d = await this.db.sync_deferred.get([table, id]);
    if (d && d.revision <= upTo) await this.db.sync_deferred.delete([table, id]);
  }

  private async uniqueClash(table: EntityTableName, id: string, data: Record<string, unknown>): Promise<boolean> {
    const t = this.db.table(table);
    for (const idx of t.schema.indexes) {
      if (!idx.unique) continue;
      const kp = idx.keyPath;
      const value = Array.isArray(kp) ? kp.map((k) => data[k]) : data[kp as string];
      if (value === undefined || (Array.isArray(value) && value.some((v) => v === undefined))) continue;
      const other = (await t.where(idx.name).equals(value as never).first()) as BaseRow | undefined;
      if (other && other.id !== id) return true;
    }
    return false;
  }

  /** Retry deferred rows until no more progress (dependencies can resolve in chains). Inside a commit. */
  private async retryDeferred() {
    for (let pass = 0; pass < 50; pass++) {
      const rows = await this.db.sync_deferred.toArray();
      let progress = false;
      for (const d of rows) {
        const r = await this.applyPulled(fromDeferred(d));
        if (r !== 'deferred') progress = true;
      }
      if (!progress) return;
    }
  }
  private async retryDeferredFor(table: EntityTableName, id: string) {
    const d = await this.db.sync_deferred.get([table, id]);
    if (d) {
      await this.applyPulled(fromDeferred(d));
      await this.retryDeferred();
    }
  }

  /** O-C2: a conflict whose local record already equals the newest server version is closed automatically. The
   *  pending local entries make no difference, so they are settled; nothing is overwritten. Inside a commit. */
  async closeIfIdentical(table: EntityTableName, rowId: string): Promise<boolean> {
    const open = await this.db.sync_conflicts.where('[table+row_id]').equals([table, rowId]).filter((c) => c.status === 'open').toArray();
    if (!open.length) return false;
    const server = await newestServer(this.db, open[open.length - 1]!);
    const local = (await this.db.table(table).get(rowId)) as Record<string, unknown> | undefined;
    if (!server || !local || contentHash(local) !== contentHash(server.data)) return false;
    const meta = await this.db.server_meta.get([table, rowId]);
    await this.db.server_meta.put({
      table,
      row_id: rowId,
      known: Math.max(meta?.known ?? 0, server.revision),
      base: server.revision,
      base_deleted: server.deleted,
      applied: server.revision,
      applied_sha256: contentHash(server.data),
      server_profile_id: (server.data.profile_id as string) ?? meta?.server_profile_id ?? this.d.repo.profileId,
    });
    await this.db.outbox.bulkDelete((await this.db.outbox.where('[table+row_id]').equals([table, rowId]).toArray()).map((e) => e.seq!));
    for (const c of open) await this.db.sync_conflicts.put({ ...c, status: 'resolved', resolution: 'identical', resolved_at: this.now() });
    await this.dropDeferred(table, rowId, server.revision);
    return true;
  }

  // ------------------------------------------------------------------ attention (O-C6)

  /** Items to show the user: open conflicts, failed changes, and deferred rows unresolved after 3 completed rounds. */
  async attention(): Promise<{ conflicts: number; failed: number; deferred: number }> {
    const st = await this.status();
    return {
      conflicts: await this.db.sync_conflicts.where('status').equals('open').count(),
      failed: await this.db.sync_failed.count(),
      deferred: await this.db.sync_deferred.filter((d) => st.roundsCompleted - d.first_seen_round >= 3).count(),
    };
  }
}

/** The first run of entries that one envelope may cover: consecutive upserts, or one delete. A delete is never merged
 *  with edits before it, and an undelete starts a new run, so no op changes meaning (§4.2). */
export function segment(list: OutboxRow[]): OutboxRow[] {
  if (list[0]!.op === 'delete') return [list[0]!];
  const out: OutboxRow[] = [];
  for (const e of list) {
    if (e.op === 'delete') break;
    out.push(e);
  }
  return out;
}

/** The newest server version known for a conflict: its own, or a newer one pulled (and deferred) since. */
export async function newestServer(db: SvDb, c: { table: EntityTableName; row_id: string; server: { revision: number; deleted: boolean; data: Record<string, unknown> } | null }) {
  const d = await db.sync_deferred.get([c.table, c.row_id]);
  if (d && (!c.server || d.revision > c.server.revision)) return { revision: d.revision, deleted: d.deleted, data: d.data };
  return c.server;
}

const rank = (e: { op: SyncOp; table: EntityTableName }) => (LIVE_OPS.has(e.op) ? ORD.get(e.table)! : 1000 - ORD.get(e.table)!);
const fromDeferred = (d: SyncDeferredRow): PulledRow => ({ table: d.table, id: d.row_id, txid: '0', revision: d.revision, deleted: d.deleted, data: d.data });
export const wire = (e: InflightRow): WireOp => ({ op_id: e.op_id, table: e.table, row_id: e.row_id, op: e.op, base_revision: e.base_revision, payload: e.payload, payload_hash: e.payload_hash, local_revision: e.local_revision });

/** Stage 1 has no initialization flow (M3c-2). Tests and the M3c-2 completion step mark a profile initialized. */
export async function markInitialized(db: SvDb, at: string): Promise<void> {
  await db.transaction('rw', db.sync_state, async () => {
    const cur = { ...EMPTY_STATUS, ...((await db.sync_state.get(STATUS_KEY))?.value as Partial<SyncStatusRow> | undefined) };
    await db.sync_state.put({ key: STATUS_KEY, value: { ...cur, init: { status: 'initialized', at } } });
  });
}
