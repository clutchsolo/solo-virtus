import { SUPPORTED, TooLargeError } from '../domain/backup/limits';
import { canonicalJson, deepFreeze, sha256Hex } from '../domain/canonical';
import { parseAliasFile, type AliasFile } from '../domain/legacy/aliases';
import { planV1Import, type ImportPlan, type PlannedRow } from '../domain/legacy/v1Map';
import { parseV1Backup, type Reject } from '../domain/legacy/v1Parse';
import type { BaseRow, EntityTableName, LedgerRow } from './db';
import { putChunks, readChunks } from './chunks';
import { ConcurrentOperationError, ImmutableError, NotFoundError, PreviewIntegrityError, ProfileMismatchError, StalePreviewError } from './errors';
import { programId, stableId } from './ids';
import { PARENTS, SYSTEM_FIELDS, type Repository } from './repo';

// V1 JSON backup import (M2b; A6, A17, A18, A19, A21, A24). Read-only towards V1: only a file is read.
// preview (dry run, nothing written) → confirm (exact source bytes + ledger, stale check) → chunks
// (one transaction each; resumable from the ledger cursor) → complete. Undo is dependency-aware.
//
// Each planned row is classified against the database at write time:
//   new → inserted (source legacy_import, source_ref import:<ledger>, legacy_hash);
//   identical → nothing (same legacy_hash, or same content) — repeated imports are no-ops;
//   conflict → quarantined in import_conflicts (inactive: never counted, never in unique keys), with the
//              active and incoming versions; children of a quarantined parent are quarantined too;
//   deleted → a tombstoned identity is never resurrected; its children are skipped (reported).

export type RowClass = 'new' | 'identical' | 'conflict' | 'parent-conflict' | 'deleted' | 'parent-deleted';
export type ClassCounts = Record<string, Partial<Record<RowClass, number>>>;

export type LegacyPreview = {
  readonly ok: true;
  readonly profileId: string;
  readonly sourceSha256: string;
  readonly fileName: string;
  readonly byteLength: number;
  readonly changeCounter: number;
  readonly counts: ClassCounts;
  readonly toWrite: number;
  readonly rejects: readonly Reject[];
  readonly notImported: readonly string[];
  readonly mapping: ImportPlan['mapping'];
  readonly photos: number;
  readonly aliasFile: AliasFile | null;
  readonly previousImports: readonly { id: string; status: LedgerRow['status'] }[];
  /**
   * Legacy records already in V2 for dates this backup covers, but absent from this backup (e.g. a meal
   * deleted or changed in V1 later). They are KEPT (nothing is deleted by an import) and listed so the
   * owner can review possible double counting.
   */
  readonly missingFromSource: Readonly<Record<string, number>>;
};
export type LegacyPreviewResult = { ok: false; reason: string; issues?: { path: string; message: string }[] } | LegacyPreview;

const issued = new WeakMap<object, { profileId: string; dbName: string; bytes: Uint8Array; aliasText: string | null }>();

const business = (row: Record<string, unknown>) => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) if (!(SYSTEM_FIELDS as readonly string[]).includes(k) && k !== 'legacy_hash' && k !== 'restored_from') out[k] = v;
  return out;
};
const sameContent = (existing: Record<string, unknown>, fields: Record<string, unknown>) =>
  canonicalJson(Object.fromEntries(Object.keys(fields).map((k) => [k, existing[k] ?? null]))) === canonicalJson(fields);

async function programExercises(repo: Repository, aliases: AliasFile | null): Promise<Map<string, string>> {
  if (!aliases) return new Map();
  const pid = programId(aliases.program_key);
  const rows = await repo.db.exercises.where('[program_id+key]').between([pid, ''], [pid, '￿']).toArray();
  return new Map(rows.filter((r) => !r.deleted_at).map((r) => [r.key, r.id]));
}

async function buildPlan(repo: Repository, bytes: Uint8Array, aliasText: string | null) {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const parsed = parseV1Backup(text);
  if (!parsed.ok) return { ok: false as const, reason: parsed.reason };
  let aliases: AliasFile | null = null;
  if (aliasText !== null) {
    const a = parseAliasFile(aliasText);
    if (!a.ok) return { ok: false as const, reason: 'The alias file is not valid.', issues: a.issues };
    aliases = a.file;
  }
  const plan = await planV1Import(parsed.backup, { idOf: stableId, aliases, programExercises: await programExercises(repo, aliases) });
  return { ok: true as const, backup: parsed.backup, plan, aliases };
}

/** Classify planned rows against the current database (read-only). Parents precede children. */
async function classify(repo: Repository, rows: PlannedRow[], parentClass: Map<string, RowClass>): Promise<Map<PlannedRow, RowClass>> {
  const out = new Map<PlannedRow, RowClass>();
  for (const r of rows) {
    const p = r.parent ? parentClass.get(r.parent.id) : undefined;
    const existing = (await repo.db.table(r.table).get(r.id)) as (BaseRow & Record<string, unknown>) | undefined;
    let c: RowClass;
    if (existing?.deleted_at) c = 'deleted';
    else if (existing && (existing.legacy_hash === r.hash || sameContent(existing, r.fields))) c = 'identical';
    else if (p === 'deleted' || p === 'parent-deleted') c = 'parent-deleted';
    else if (p === 'conflict' || p === 'parent-conflict') c = existing ? 'conflict' : 'parent-conflict';
    else c = existing ? 'conflict' : 'new';
    out.set(r, c);
    parentClass.set(r.id, c);
  }
  return out;
}

export async function previewLegacyImport(repo: Repository, bytes: Uint8Array, fileName: string, aliasText: string | null = null): Promise<LegacyPreviewResult> {
  if (bytes.length > SUPPORTED.maxV1ImportBytes) throw new TooLargeError(`The V1 backup "${fileName}"`, bytes.length, SUPPORTED.maxV1ImportBytes, 'It cannot be imported safely in this app.');
  const built = await buildPlan(repo, bytes, aliasText);
  if (!built.ok) return built;
  const sourceSha256 = await sha256Hex(bytes);
  const result = await repo.db.transaction('r', repo.db.tables, async () => {
    const changeCounter = await repo.changeCounter();
    const counts: ClassCounts = {};
    const parentClass = new Map<string, RowClass>();
    let toWrite = 0;
    for (const chunk of built.plan.chunks) {
      for (const [r, c] of await classify(repo, chunk, parentClass)) {
        (counts[r.table] ??= {})[c] = (counts[r.table]![c] ?? 0) + 1;
        if (c !== 'identical' && c !== 'deleted' && c !== 'parent-deleted') toWrite++;
      }
    }
    const previousImports = (await repo.db.import_ledger.where('source_sha256').equals(sourceSha256).toArray()).map((l) => ({ id: l.id, status: l.status }));
    const planned = new Set(built.plan.chunks.flat().map((r) => r.id));
    const dates = built.backup.days.map((d) => d.date);
    const missingFromSource: Record<string, number> = {};
    for (const t of ['meal_logs', 'activities', 'bodyweights', 'checkins', 'sessions'] as const) {
      const rows = (await repo.db.table(t).where('local_date').anyOf(dates).toArray()) as BaseRow[];
      const n = rows.filter((r) => r.source === 'legacy_import' && !r.deleted_at && !planned.has(r.id)).length;
      if (n) missingFromSource[t] = n;
    }
    return { changeCounter, counts, toWrite, previousImports, missingFromSource };
  });
  const preview: LegacyPreview = {
    ok: true,
    profileId: repo.profileId,
    sourceSha256,
    fileName,
    byteLength: bytes.length,
    ...result,
    rejects: built.backup.rejects,
    notImported: built.backup.notImported,
    mapping: built.plan.mapping,
    photos: built.backup.photos.length,
    aliasFile: built.aliases,
  };
  deepFreeze(preview);
  issued.set(preview, { profileId: repo.profileId, dbName: repo.db.name, bytes: bytes.slice(), aliasText });
  return preview;
}

export type LegacyImportResult = { ledgerId: string | null; status: 'nothing-to-import' | 'complete'; written: number };

/** Confirm: store the exact source bytes and a ledger, then apply every chunk (resumable). */
export async function confirmLegacyImport(repo: Repository, preview: LegacyPreview, onProgress?: (done: number, total: number) => void): Promise<LegacyImportResult> {
  const origin = issued.get(preview);
  if (!origin) throw new PreviewIntegrityError('This preview was not created by this app session. Choose the file again.');
  if (origin.profileId !== repo.profileId || origin.dbName !== repo.db.name) throw new ProfileMismatchError('This preview', repo.profileId);
  if ((await sha256Hex(origin.bytes)) !== preview.sourceSha256) throw new PreviewIntegrityError('The source bytes changed since the preview.');
  if (preview.toWrite === 0) {
    if ((await repo.changeCounter()) !== preview.changeCounter) throw new StalePreviewError();
    return { ledgerId: null, status: 'nothing-to-import', written: 0 };
  }
  const built = await buildPlan(repo, origin.bytes, origin.aliasText);
  if (!built.ok) throw new PreviewIntegrityError(built.reason);
  const ops = repo.internal;
  const now = ops.now();
  const ledgerId = stableId(`import:${preview.sourceSha256}:${repo.profileId}:${now}`);
  const sourceId = stableId(`source:${preview.sourceSha256}`);
  await ops.write(async () => {
    if ((await repo.changeCounter()) !== preview.changeCounter) throw new StalePreviewError();
    ops.step('source');
    // A18: the original bytes, exactly. Re-hashing them must give the source SHA-256 (tested).
    if (!(await repo.db.legacy_sources.get(sourceId))) {
      const chunks = await putChunks(repo.db, `source:${sourceId}`, origin.bytes);
      await repo.db.legacy_sources.add({ id: sourceId, sha256: preview.sourceSha256, byte_length: origin.bytes.length, chunks, file_name: preview.fileName, received_at: now });
    }
    await repo.db.import_ledger.add({
      id: ledgerId,
      kind: 'v1-import',
      status: 'applying',
      source_sha256: preview.sourceSha256,
      created_at: now,
      updated_at: now,
      cursor: 0,
      total_chunks: built.plan.chunks.length,
      details: { source_id: sourceId, file_name: preview.fileName, alias_text: origin.aliasText, rejects: preview.rejects, not_imported: preview.notImported, mapping: preview.mapping },
    });
    await ops.bump();
  });
  return applyChunks(repo, ledgerId, built.plan, onProgress);
}

async function applyChunks(repo: Repository, ledgerId: string, plan: ImportPlan, onProgress?: (done: number, total: number) => void): Promise<LegacyImportResult> {
  const ops = repo.internal;
  const start = (await repo.db.import_ledger.get(ledgerId))!;
  const prov = { source: 'legacy_import' as const, source_ref: `import:${ledgerId}` };
  const parentClass = new Map<string, RowClass>();
  // Parent classes of chunks already applied (their rows now exist).
  for (let i = 0; i < start.cursor; i++) await repo.db.transaction('r', repo.db.tables, () => classify(repo, plan.chunks[i]!, parentClass));
  for (let i = start.cursor; i < plan.chunks.length; i++) {
    await ops.write(async () => {
      ops.step(`chunk:${i}`);
      // F9: the ledger is checked and advanced in the SAME transaction as the rows. IndexedDB serializes
      // read-write transactions across tabs, so two tabs can never apply the same step twice, and an
      // import that was undone or completed elsewhere is never continued or re-marked.
      const cur = await repo.db.import_ledger.get(ledgerId);
      if (!cur || cur.status !== 'applying') throw new ConcurrentOperationError(`This import is now ${cur?.status ?? 'missing'} (changed in another tab or step); nothing more was written.`);
      if (cur.cursor !== i) throw new ConcurrentOperationError('Another tab is continuing this import; nothing was written here.');
      let n = 0;
      const classes = await classify(repo, plan.chunks[i]!, parentClass);
      for (const [r, c] of classes) {
        if (c === 'new') {
          await ops.insert(r.table as EntityTableName, { id: r.id, ...r.fields, legacy_hash: r.hash } as never, prov);
          if (r.blob && !(await repo.db.photo_blobs.get(r.id))) await repo.db.photo_blobs.add({ id: r.id, bytes: r.blob.bytes, media_type: r.blob.media_type, sha256: r.blob.sha256 });
          n++;
        } else if (c === 'conflict' || c === 'parent-conflict') {
          const id = stableId(`conflict:${r.table}:${r.id}:${r.hash}`);
          if (!(await repo.db.import_conflicts.get(id))) {
            await repo.db.import_conflicts.add({
              id,
              import_id: ledgerId,
              table: r.table as EntityTableName,
              row_id: r.id,
              incoming: { ...r.fields, legacy_hash: r.hash },
              active: c === 'conflict' ? ((await repo.db.table(r.table).get(r.id)) ?? null) : null,
              parent_conflict_id: c === 'parent-conflict' && r.parent ? stableId(`conflict-parent:${r.parent.id}`) : null,
              status: 'open',
              created_at: ops.now(),
            });
            n++;
          }
        }
      }
      await repo.db.import_ledger.put({ ...cur, cursor: i + 1, updated_at: ops.now(), details: { ...cur.details, written: Number(cur.details.written ?? 0) + n } });
      await ops.bump();
    });
    onProgress?.(i + 1, plan.chunks.length);
  }
  return ops.write(async () => {
    const cur = await repo.db.import_ledger.get(ledgerId);
    if (!cur || cur.status !== 'applying' || cur.cursor !== plan.chunks.length) throw new ConcurrentOperationError(`This import is now ${cur?.status ?? 'missing'}; it was not marked complete.`);
    const conflicts = await repo.db.import_conflicts.where('import_id').equals(ledgerId).count();
    await repo.db.import_ledger.put({ ...cur, status: 'complete', updated_at: ops.now(), details: { ...cur.details, conflicts } });
    return { ledgerId, status: 'complete' as const, written: Number(cur.details.written ?? 0) };
  });
}

export async function interruptedImports(repo: Repository): Promise<LedgerRow[]> {
  return (await repo.db.import_ledger.where('status').anyOf('applying', 'undoing').toArray()).filter((l) => l.kind === 'v1-import');
}

/** Continue an interrupted import from its ledger cursor, using the stored exact source bytes. */
export async function resumeLegacyImport(repo: Repository, ledgerId: string, onProgress?: (done: number, total: number) => void): Promise<LegacyImportResult> {
  const ledger = await repo.db.import_ledger.get(ledgerId);
  if (!ledger || ledger.kind !== 'v1-import') throw new NotFoundError(`Import ${ledgerId} not found`);
  if (ledger.status !== 'applying') throw new ImmutableError(`Import ${ledgerId} is ${ledger.status}; only an interrupted import can be resumed`);
  const source = await repo.db.legacy_sources.get(ledger.details.source_id as string);
  const bytes = source ? await readChunks(repo.db, `source:${source.id}`, source.chunks, source.byte_length) : null;
  if (!bytes || (await sha256Hex(bytes)) !== ledger.source_sha256) throw new PreviewIntegrityError('The stored source no longer matches its checksum; the import cannot be resumed safely.');
  const built = await buildPlan(repo, bytes, (ledger.details.alias_text as string | null) ?? null);
  if (!built.ok) throw new PreviewIntegrityError(built.reason);
  if (built.plan.chunks.length !== ledger.total_chunks) throw new PreviewIntegrityError('The import plan changed since it started; undo it and import again.');
  return applyChunks(repo, ledgerId, built.plan, onProgress);
}

// ---------------------------------------------------------------- undo (A19)

const UNDO_ORDER: EntityTableName[] = ['sets', 'session_exercises', 'sessions', 'meal_logs', 'activities', 'checkins', 'recovery_metrics', 'bodyweights', 'mobility_completions', 'photo_meta', 'profile'];
export type UndoPlan = {
  ledgerId: string;
  tombstone: { table: EntityTableName; id: string; revision: number }[];
  kept: { table: EntityTableName; id: string; reason: 'edited after import' | 'referenced by a later record' | 'parent of a kept record' }[];
  alreadyDeleted: number;
  conflictsToDiscard: number;
  /** The data state this preview describes; undo refuses to run if it changed (F10). */
  changeCounter: number;
};
export type UndoOutcome = {
  tombstoned: number;
  kept: { table: EntityTableName; id: string; reason: string }[];
};

/** What undo would do (read-only, one consistent read): which imported rows go, which stay and why. */
export async function planUndoImport(repo: Repository, ledgerId: string): Promise<UndoPlan> {
  return repo.db.transaction('r', repo.db.tables, async () => {
    const ledger = await repo.db.import_ledger.get(ledgerId);
    if (!ledger || ledger.kind !== 'v1-import') throw new NotFoundError(`Import ${ledgerId} not found`);
    if (ledger.status === 'undone') throw new ImmutableError('This import has already been undone.');
    const ref = `import:${ledgerId}`;
    const mine = new Map<string, { table: EntityTableName; row: BaseRow }>();
    let alreadyDeleted = 0;
    for (const t of UNDO_ORDER) {
      for (const row of (await repo.db.table(t).toArray()) as BaseRow[]) {
        if (row.source_ref !== ref) continue;
        if (row.deleted_at) alreadyDeleted++;
        else mine.set(row.id, { table: t, row });
      }
    }
    const kept = new Map<string, UndoPlan['kept'][number]>();
    for (const { table, row } of mine.values()) if (row.revision > 1) kept.set(row.id, { table, id: row.id, reason: 'edited after import' });
    for (const [child, parents] of Object.entries(PARENTS) as [EntityTableName, { field: string; table: EntityTableName }[]][]) {
      for (const p of parents) {
        for (const row of (await repo.db.table(child).toArray()) as (BaseRow & Record<string, unknown>)[]) {
          if (row.deleted_at || row.source_ref === ref) continue;
          const parentId = row[p.field] as string | null;
          if (parentId && mine.has(parentId) && !kept.has(parentId)) kept.set(parentId, { table: p.table, id: parentId, reason: 'referenced by a later record' });
        }
      }
    }
    for (let changed = true; changed; ) {
      changed = false;
      for (const k of [...kept.values()]) {
        const entry = mine.get(k.id);
        if (!entry) continue;
        for (const p of PARENTS[entry.table] ?? []) {
          const parentId = (entry.row as unknown as Record<string, unknown>)[p.field] as string | null;
          if (parentId && mine.has(parentId) && !kept.has(parentId)) {
            kept.set(parentId, { table: p.table, id: parentId, reason: 'parent of a kept record' });
            changed = true;
          }
        }
      }
    }
    const tombstone = UNDO_ORDER.flatMap((t) => [...mine.values()].filter((m) => m.table === t && !kept.has(m.row.id)).map((m) => ({ table: t, id: m.row.id, revision: m.row.revision })));
    const conflictsToDiscard = (await repo.db.import_conflicts.where('import_id').equals(ledgerId).toArray()).filter((c) => c.status === 'open').length;
    return { ledgerId, tombstone, kept: [...kept.values()], alreadyDeleted, conflictsToDiscard, changeCounter: await repo.changeCounter() };
  });
}

/**
 * Undo an import (A19, F9, F10). With `expectedCounter` (from the preview the owner saw) a stale preview is
 * refused. The import is switched to "undoing" atomically, which stops any resume in another tab. Every
 * row is re-checked when it is about to be tombstoned: rows edited since the plan, or with a live record
 * depending on them, are kept and reported. Resumable and idempotent; reports the ACTUAL outcome.
 */
export async function undoLegacyImport(repo: Repository, ledgerId: string, opts: { chunkSize?: number; expectedCounter?: number } = {}): Promise<UndoPlan & { outcome: UndoOutcome }> {
  const ops = repo.internal;
  const chunkSize = opts.chunkSize ?? 200;
  const existing = await repo.db.import_ledger.get(ledgerId);
  if (existing?.kind === 'v1-import' && existing.status === 'undone') {
    // Idempotent: undoing again changes nothing and reports what the undo did.
    const done = (existing.details.undo as UndoOutcome | undefined) ?? { tombstoned: 0, kept: [] };
    return { ledgerId, tombstone: [], kept: [], alreadyDeleted: 0, conflictsToDiscard: 0, changeCounter: await repo.changeCounter(), outcome: done };
  }
  const plan = await planUndoImport(repo, ledgerId);
  await ops.write(async () => {
    if (opts.expectedCounter !== undefined && (await repo.changeCounter()) !== opts.expectedCounter) throw new StalePreviewError();
    const l = await repo.db.import_ledger.get(ledgerId);
    if (!l || l.status === 'undone') throw new ConcurrentOperationError('This import was already undone (perhaps in another tab).');
    const prior = (l.details.undo as UndoOutcome | undefined) ?? { tombstoned: 0, kept: [] };
    await repo.db.import_ledger.put({ ...l, status: 'undoing', updated_at: ops.now(), details: { ...l.details, undo: { tombstoned: prior.tombstoned, kept: [] } } });
    await ops.bump();
  });
  for (let i = 0; i < plan.tombstone.length; i += chunkSize) {
    await ops.write(async () => {
      ops.step(`undo:${i / chunkSize}`);
      const l = await repo.db.import_ledger.get(ledgerId);
      if (l?.status !== 'undoing') throw new ConcurrentOperationError(`This undo was ${l?.status ?? 'removed'} in another tab; stopped.`);
      const outcome = l.details.undo as UndoOutcome;
      for (const t of plan.tombstone.slice(i, i + chunkSize)) {
        const current = (await repo.db.table(t.table).get(t.id)) as BaseRow | undefined;
        if (!current || current.deleted_at) continue; // idempotent
        if (current.revision !== t.revision) {
          outcome.kept.push({ table: t.table, id: t.id, reason: 'edited after the undo was planned' });
          continue;
        }
        if ((await ops.liveChildren(t.table, t.id)).length) {
          outcome.kept.push({ table: t.table, id: t.id, reason: 'referenced by a later record' });
          continue;
        }
        await ops.tombstone(t.table, t.id, t.revision, `undo of import ${ledgerId}`);
        outcome.tombstoned++;
      }
      await repo.db.import_ledger.put({ ...l, updated_at: ops.now(), details: { ...l.details, undo: outcome } });
      await ops.bump();
    });
  }
  const outcome = await ops.write(async () => {
    const l = await repo.db.import_ledger.get(ledgerId);
    if (l?.status !== 'undoing') throw new ConcurrentOperationError(`This undo was ${l?.status ?? 'removed'} in another tab.`);
    for (const c of await repo.db.import_conflicts.where('import_id').equals(ledgerId).toArray()) {
      if (c.status === 'open') await repo.db.import_conflicts.put({ ...c, status: 'discarded-by-undo' });
    }
    const done = l.details.undo as UndoOutcome;
    const final: UndoOutcome = { tombstoned: done.tombstoned, kept: [...plan.kept, ...done.kept] };
    await repo.db.import_ledger.put({ ...l, status: 'undone', updated_at: ops.now(), details: { ...l.details, undo: final } });
    await ops.bump();
    return final;
  });
  return { ...plan, outcome };
}

/** Active records only: quarantined conflicts are never part of these (A17). */
export const ACTIVE_NOTE = 'Records in import_conflicts are inactive until the owner resolves them.';
export const _private = { business };

/** The exact original bytes of a stored V1 source (reassembled and checksum-verified). */
export async function sourceBytes(repo: Repository, sourceId: string): Promise<Uint8Array> {
  const s = await repo.db.legacy_sources.get(sourceId);
  if (!s) throw new NotFoundError(`Source ${sourceId} not found`);
  const bytes = await readChunks(repo.db, `source:${sourceId}`, s.chunks, s.byte_length);
  if ((await sha256Hex(bytes)) !== s.sha256) throw new PreviewIntegrityError('The stored source does not match its checksum.');
  return bytes;
}
