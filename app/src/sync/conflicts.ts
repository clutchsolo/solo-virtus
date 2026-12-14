import type { BaseRow, EntityTableName, OutboxRow, ServerRow, SyncConflictRow } from '../data/db';
import { newId } from '../data/ids';
import { TABLE_RULES } from '../data/repo';
import { contentHash, IMMUTABLE_TABLES, toServer } from './content';
import { newestServer, type SyncEngine } from './engine';

// Conflict review and resolution logic (M3C_PLAN §7, A42). M3c-1 has no screens; M3c-3 builds them on this.
//
// - A conflict keeps the original envelope, the server version and the local record at the time; later local edits
//   stay ordinary outbox entries. A newer server version pulled since is shown instead (`newestServer`).
// - Resolution starts from a PREVIEW carrying the expected local and server revisions. The resolving commit re-checks
//   both (and the sync context and generation); if either changed, nothing happens and the preview must be renewed.
// - No choice discards later local edits silently: keeping the server version over later edits needs explicit
//   confirmation, and the replaced versions stay in record_revisions. "Keep mine" sends the CURRENT local record
//   (later edits included) against the previewed server revision; if the server moved on, that is a new conflict.
// - No automatic per-field resolution (O-C2); identical content is closed by the engine.

export type Choice = 'keep_server' | 'keep_mine' | 'accept_delete' | 'restore' | 'edit';
export type ConflictPreview = {
  conflict: SyncConflictRow;
  local: BaseRow | null;
  localRevision: number | null;
  server: ServerRow | null;
  serverRevision: number | null;
  laterLocalEdits: boolean;
  liveChildren: { table: EntityTableName; id: string }[];
  choices: Choice[];
};

export class StaleConflictPreviewError extends Error {
  override name = 'StaleConflictPreviewError';
  constructor() {
    super('This record changed on this device or on the server since the comparison was shown. Review it again.');
  }
}
export class NeedsConfirmationError extends Error {
  override name = 'NeedsConfirmationError';
  constructor() {
    super('Changes made on this device after the conflict would be replaced. Confirm to continue; they stay in the record history.');
  }
}
export class ChoiceNotAllowedError extends Error {
  override name = 'ChoiceNotAllowedError';
}

async function later(engine: SyncEngine, c: SyncConflictRow): Promise<OutboxRow[]> {
  const all = await engine.repo.db.outbox.where('[table+row_id]').equals([c.table, c.row_id]).toArray();
  return c.envelope ? all.filter((e) => e.seq! > c.envelope!.covers_seq) : all;
}

async function build(engine: SyncEngine, id: string): Promise<ConflictPreview> {
  const db = engine.repo.db;
  const conflict = await db.sync_conflicts.get(id);
  if (!conflict) throw new ChoiceNotAllowedError('This conflict no longer exists.');
  const local = ((await db.table(conflict.table).get(conflict.row_id)) as BaseRow | undefined) ?? null;
  const server = await newestServer(db, conflict);
  const liveChildren = local && !local.deleted_at ? await engine.repo.internal.liveChildren(conflict.table, conflict.row_id) : [];
  const choices: Choice[] = [];
  if (conflict.status === 'open') {
    if (server && !server.deleted) choices.push('keep_server');
    if (server?.deleted && !liveChildren.length) choices.push('accept_delete');
    if (!IMMUTABLE_TABLES.has(conflict.table)) {
      if (server?.deleted && local && !local.deleted_at) choices.push('restore');
      else choices.push('keep_mine');
      if (local && !local.deleted_at && TABLE_RULES[conflict.table].update.length) choices.push('edit');
    }
  }
  return { conflict, local, localRevision: local?.revision ?? null, server, serverRevision: server?.revision ?? null, laterLocalEdits: (await later(engine, conflict)).length > 0, liveChildren, choices };
}

export const previewConflict = (engine: SyncEngine, id: string) => build(engine, id);

export async function resolveConflict(
  engine: SyncEngine,
  id: string,
  choice: Choice,
  expected: { localRevision: number | null; serverRevision: number | null },
  opts: { confirmReplaceLaterEdits?: boolean; changes?: Record<string, unknown> } = {},
): Promise<void> {
  const db = engine.repo.db;
  await engine.commit('resolve', async () => {
    const p = await build(engine, id);
    if (p.localRevision !== expected.localRevision || p.serverRevision !== expected.serverRevision) throw new StaleConflictPreviewError();
    if (!p.choices.includes(choice)) throw new ChoiceNotAllowedError(`"${choice}" is not possible for this conflict.`);
    const { conflict: c, server: V } = p;
    const now = engine.nowIso();
    const meta = await db.server_meta.get([c.table, c.row_id]);
    const done = async (resolution: string) => {
      await db.sync_conflicts.put({ ...c, status: 'resolved', resolution, resolved_at: now });
      const d = await db.sync_deferred.get([c.table, c.row_id]);
      if (d && V && d.revision <= V.revision) await db.sync_deferred.delete([c.table, c.row_id]);
    };

    if (choice === 'keep_server' || choice === 'accept_delete') {
      if (p.laterLocalEdits && !opts.confirmReplaceLaterEdits) throw new NeedsConfirmationError();
      const local = p.local as Record<string, unknown> | null;
      if (!local || contentHash(local) !== contentHash(V!.data)) await engine.repo.internal.applyRemote(c.table, V!.data, `sync conflict: kept the server version r${V!.revision}`);
      await db.outbox.bulkDelete((await db.outbox.where('[table+row_id]').equals([c.table, c.row_id]).toArray()).map((e) => e.seq!));
      await db.server_meta.put({
        table: c.table,
        row_id: c.row_id,
        known: Math.max(meta?.known ?? 0, V!.revision),
        base: V!.revision,
        base_deleted: V!.deleted,
        applied: V!.revision,
        applied_sha256: contentHash(V!.data),
        server_profile_id: (V!.data.profile_id as string) ?? meta?.server_profile_id ?? engine.repo.profileId,
      });
      await done(choice);
      return;
    }

    // keep_mine / restore / edit: the current local record (later edits included) is sent against the server version
    // shown in the preview.
    let L = p.local!;
    if (choice === 'edit') L = await engine.repo.internal.patch(c.table, c.row_id, L.revision, opts.changes ?? {}, 'sync conflict: edited');
    const entries = await db.outbox.where('[table+row_id]').equals([c.table, c.row_id]).toArray();
    await db.outbox.bulkDelete(entries.map((e) => e.seq!)); // replaced by the equivalent entries below; history keeps every version
    const enqueue = (row: Record<string, unknown>, op: 'upsert' | 'delete', intent?: 'replace') =>
      db.outbox.add({ op_id: newId(), profile_id: engine.repo.profileId, table: c.table, row_id: c.row_id, op, base_revision: L.revision, revision: L.revision, payload: row, created_at: now, ...(intent ? { intent } : {}) });
    if (V) {
      const local = L as unknown as Record<string, unknown>;
      const sent = toServer(local, { server_profile_id: (V.data.profile_id as string) ?? engine.repo.profileId });
      if (!L.deleted_at) await enqueue(local, 'upsert', !V.deleted && fieldsDiffer(c.table, sent, V.data, 'update') ? 'replace' : undefined);
      else if (!V.deleted) {
        // A delete may only change deleted_at: make the server copy equal to this one first.
        if (fieldsDiffer(c.table, sent, V.data, 'delete')) await enqueue({ ...local, deleted_at: null }, 'upsert', 'replace');
        await enqueue(local, 'delete');
      }
      await db.server_meta.put({
        table: c.table,
        row_id: c.row_id,
        known: Math.max(meta?.known ?? 0, V.revision),
        base: V.revision,
        base_deleted: V.deleted,
        applied: meta?.applied ?? 0,
        applied_sha256: meta?.applied_sha256 ?? null,
        server_profile_id: (V.data.profile_id as string) ?? meta?.server_profile_id ?? engine.repo.profileId,
      });
    } else {
      // The server has no such record (e.g. an update for a record it never had): sent again as new.
      await db.server_meta.delete([c.table, c.row_id]);
      if (!L.deleted_at) await enqueue(L as unknown as Record<string, unknown>, 'upsert');
    }
    await engine.repo.internal.bump();
    await done(choice);
  });
}

/** Would the server refuse this `update` (fields outside the table's update list differ) or this `delete` (any field
 *  other than the tombstone bookkeeping differs)? Mirrors `private.apply_op`. */
function fieldsDiffer(table: EntityTableName, local: Record<string, unknown>, server: Record<string, unknown>, op: 'update' | 'delete'): boolean {
  const free = new Set([...(op === 'update' ? TABLE_RULES[table].update : []), 'updated_at', 'revision', 'schema_version', 'deleted_at', 'owner_id']);
  const keys = new Set([...Object.keys(local), ...Object.keys(server)]);
  for (const k of keys) if (!free.has(k) && JSON.stringify(local[k]) !== JSON.stringify(server[k])) return true;
  return false;
}
