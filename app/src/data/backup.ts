import { z } from 'zod';
import { buildZip, readZipSafely, scanCentralDirectory, type ArchiveLimits } from '../domain/backup/archive';
import { SUPPORTED, SUPPORTED_ARCHIVE_LIMITS, TooLargeError } from '../domain/backup/limits';
import { canonicalJson, deepFreeze, sha256Hex } from '../domain/canonical';
import { imageMatches, IMAGE_TYPES } from '../domain/legacy/v1Parse';
import { LOCAL_SCHEMAS, ROW_SCHEMAS, checkRowSemantics } from './backupSchemas';
import { putChunks, readChunks } from './chunks';
import { DB_VERSION, ENTITY_TABLES, type BaseRow, type EntityTableName, type LedgerRow, type LegacySourceRow } from './db';
import { ImmutableError, NotFoundError, PreviewIntegrityError, ProfileMismatchError, StalePreviewError } from './errors';
import { stableId } from './ids';
import { PARENTS, SYSTEM_FIELDS, type Repository } from './repo';

// Backup and restore (D14, A17, A20–A24; review F7, F8, F10, F11, F12). Backups are complete, portable
// ZIP files — and NOT encrypted.
//
// Export reads every included store in ONE read transaction (a consistent logical snapshot), then checks
// every photo and source against its checksum OUTSIDE it: anything unreadable or corrupt is omitted and
// listed, and the backup is marked incomplete — never presented as complete or as verified. Export is
// refused if the archive would exceed the supported limits (checked early from the stored bytes, then
// exactly on the built archive with restore's own preflight), so every backup the app makes can also be
// restored by it.
//
// Restore never writes before the archive passes the safety limits and full domain validation (strict
// table schemas, program schema, deterministic ids, references, unique keys, photo/source consistency,
// bookkeeping integrity). Deletion semantics (F7):
// - a record deleted here is never brought back by a restore unless the owner explicitly chose
//   "restore records deleted here" (previewed and counted), which is a revisioned undelete;
// - an incoming tombstone is kept even when the record never existed here (remembered for sync);
// - immutable program versions and append-only skill history are never rewritten or deleted by Replace;
// - nothing is deleted while a live record still depends on it, and no live child is attached to a
//   deleted or quarantined parent;
// - an incomplete backup never causes deletions in Replace (its gaps could be read failures).
// Undo (F10) re-checks every row at execution time; a stale undo preview is refused.

export const BACKUP_FORMAT = 'solo-virtus-backup';
export const BACKUP_FORMAT_VERSION = 1;
export const NOT_ENCRYPTED_NOTICE =
  'This backup contains private data and is NOT encrypted. Anyone with the file can read it. Checksums only detect damaged or altered files; they do not prove who made the backup or protect it. Store it somewhere private.';
/** Stores never included in a backup, and why (documented in the manifest). */
export const EXCLUSIONS = [
  { store: 'outbox', reason: 'device-specific sync queue' },
  { store: 'meta', reason: 'device-specific counters and schema marker' },
  { store: 'restore_snapshots', reason: 'safety copies on this device (would nest backups)' },
  { store: 'blob_chunks', reason: 'storage parts; their content is exported as sources/ files' },
  { store: 'sync_state', reason: 'device-specific sync position and status' },
  { store: 'server_meta', reason: 'device-specific server revisions' },
  { store: 'sync_inflight', reason: 'device-specific changes being uploaded' },
  { store: 'sync_snapshot', reason: 'device-specific approved upload copy' },
  { store: 'sync_conflicts', reason: 'device-specific sync conflicts (exported as diagnostics from M3c-3)' },
  { store: 'sync_deferred', reason: 'device-specific downloaded records waiting for related records' },
  { store: 'sync_failed', reason: 'device-specific changes the server refused (exported as diagnostics from M3c-3)' },
] as const;
const LOCAL_DATA = ['record_revisions', 'import_ledger', 'import_conflicts', 'legacy_sources'] as const;
const DATA_TABLES = [...ENTITY_TABLES, ...LOCAL_DATA] as const;
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const enc = (s: string) => new TextEncoder().encode(s);

const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const fileEntry = z.strictObject({ path: z.string().max(200), sha256: hex64, bytes: z.int().min(0) });
const omittedEntry = z.strictObject({ kind: z.enum(['photo', 'source']), id: z.string().max(100), reason: z.string().max(300) });
export const manifestSchema = z.strictObject({
  format: z.literal(BACKUP_FORMAT),
  format_version: z.literal(BACKUP_FORMAT_VERSION),
  schema_version: z.int().min(1),
  app_version: z.string().max(40),
  exported_at: z.string().max(40),
  profile_id: z.string().max(80),
  change_counter: z.int().min(0),
  counts: z.record(z.string(), z.int().min(0)),
  files: z.array(fileEntry).max(20_000),
  photos: z.array(z.strictObject({ id: z.string().max(100), sha256: hex64, media_type: z.enum(IMAGE_TYPES as [string, ...string[]]), path: z.string().max(200) })),
  sources: z.array(z.strictObject({ id: z.string().max(100), sha256: hex64, path: z.string().max(200) })),
  incomplete: z.union([z.literal(false), z.strictObject({ reasons: z.array(z.string().max(300)).min(1) })]),
  omitted: z.array(omittedEntry),
  exclusions: z.array(z.strictObject({ store: z.string(), reason: z.string() })),
  notice: z.string(),
});
export type Manifest = z.output<typeof manifestSchema>;

export type ExportResult = { bytes: Uint8Array; manifest: Manifest; fileName: string };

/** Export a consistent backup of this profile (never writes). Refused before building if too large. */
export async function exportBackup(repo: Repository, appVersion = '0.2.0-m2b', limitBytes: number = SUPPORTED.maxBackupBytes): Promise<ExportResult> {
  const snapshot = await repo.db.transaction('r', repo.db.tables, async () => {
    const tables: Record<string, unknown[]> = {};
    for (const t of DATA_TABLES) tables[t] = await repo.db.table(t).toArray();
    const blobs = await repo.db.photo_blobs.toArray();
    const sourceBytes = new Map<string, Uint8Array | string>();
    for (const s of tables.legacy_sources as LegacySourceRow[]) {
      try {
        sourceBytes.set(s.id, await readChunks(repo.db, `source:${s.id}`, s.chunks, s.byte_length));
      } catch (e) {
        sourceBytes.set(s.id, (e as Error).message); // unreadable: reported below, never fatal (F12)
      }
    }
    return { tables, blobs, sourceBytes, counter: await repo.changeCounter() };
  });

  // Budget (F11). Photos and sources are stored uncompressed, so their total is a LOWER bound on the
  // archive size: refuse early, before building anything, when that alone is too large.
  const tooLarge = (bytes: number) =>
    new TooLargeError('This backup', bytes, limitBytes, 'Photos and imported V1 files are usually the largest part. Your data stays on this device; please report this so the supported size can be reviewed.');
  const blobBytes = snapshot.blobs.reduce((n, b) => n + b.bytes.length, 0);
  const sourceTotal = [...snapshot.sourceBytes.values()].reduce((n, b) => n + (typeof b === 'string' ? 0 : b.length), 0);
  if (blobBytes + sourceTotal > limitBytes) throw tooLarge(blobBytes + sourceTotal);
  const json = Object.fromEntries(DATA_TABLES.map((t) => [t, enc(JSON.stringify(snapshot.tables[t]))]));

  const files: { path: string; bytes: Uint8Array; store?: boolean }[] = DATA_TABLES.map((t) => ({ path: `data/${t}.json`, bytes: json[t]! }));
  const reasons: string[] = [];
  const omitted: Manifest['omitted'] = [];
  const blobById = new Map(snapshot.blobs.map((b) => [b.id, b]));
  const photos: Manifest['photos'] = [];
  for (const m of snapshot.tables.photo_meta as (BaseRow & { sha256: string; media_type: string })[]) {
    const blob = blobById.get(m.id);
    const why = !blob ? 'could not be read from this device' : (await sha256Hex(blob.bytes)) !== m.sha256 || blob.sha256 !== m.sha256 ? 'is damaged on this device (checksum mismatch)' : null;
    if (why) {
      omitted.push({ kind: 'photo', id: m.id, reason: why });
      reasons.push(`photo ${m.id} ${why}; not included`);
      continue;
    }
    const path = `photos/${m.id}.${EXT[blob!.media_type] ?? 'bin'}`;
    files.push({ path, bytes: blob!.bytes, store: true });
    photos.push({ id: m.id, sha256: m.sha256, media_type: blob!.media_type, path });
  }
  const sources: Manifest['sources'] = [];
  for (const s of snapshot.tables.legacy_sources as LegacySourceRow[]) {
    const b = snapshot.sourceBytes.get(s.id)!;
    // Corrupt bytes are never presented as the verified original (F12).
    const why = typeof b === 'string' ? `could not be read (${b})` : (await sha256Hex(b)) !== s.sha256 ? 'is damaged on this device (checksum mismatch)' : null;
    if (why) {
      omitted.push({ kind: 'source', id: s.id, reason: why });
      reasons.push(`original V1 file ${s.file_name} ${why}; not included`);
      continue;
    }
    const path = `sources/${s.id}.bin`;
    files.push({ path, bytes: b as Uint8Array, store: true });
    sources.push({ id: s.id, sha256: s.sha256, path });
  }
  files.push({ path: 'README.txt', bytes: enc(`SOLO Virtus backup (format ${BACKUP_FORMAT} v${BACKUP_FORMAT_VERSION}).\n\n${NOT_ENCRYPTED_NOTICE}\n${reasons.length ? `\nINCOMPLETE BACKUP: ${reasons.join('; ')}\n` : ''}`) });
  const manifest: Manifest = {
    format: BACKUP_FORMAT,
    format_version: BACKUP_FORMAT_VERSION,
    schema_version: DB_VERSION,
    app_version: appVersion,
    exported_at: repo.internal.now(),
    profile_id: repo.profileId,
    change_counter: snapshot.counter,
    counts: Object.fromEntries(DATA_TABLES.map((t) => [t, snapshot.tables[t]!.length])),
    files: await Promise.all(files.map(async (f) => ({ path: f.path, sha256: await sha256Hex(f.bytes), bytes: f.bytes.length }))),
    photos,
    sources,
    incomplete: reasons.length ? { reasons } : false,
    omitted,
    exclusions: EXCLUSIONS.map((e) => ({ ...e })),
    notice: NOT_ENCRYPTED_NOTICE,
  };
  const bytes = buildZip([{ path: 'manifest.json', bytes: enc(JSON.stringify(manifest, null, 2)) }, ...files]);
  // Exact check on the built archive with the SAME preflight restore uses: every backup this app
  // exports passes restore's size, total, entry and ratio limits (F11). Export writes nothing.
  if (bytes.length > limitBytes) throw tooLarge(bytes.length);
  try {
    scanCentralDirectory(bytes, { ...SUPPORTED_ARCHIVE_LIMITS, maxArchiveBytes: limitBytes });
  } catch (e) {
    throw new TooLargeError('This backup', bytes.length, limitBytes, `It could not be restored by this app (${(e as Error).message.replace(/^Backup not restored, nothing was changed: /, '')}). Your data stays on this device; please report this.`);
  }
  return { bytes, manifest, fileName: `solo-virtus-backup-${manifest.exported_at.slice(0, 10)}${reasons.length ? '-INCOMPLETE' : ''}.zip` };
}

// ------------------------------------------------------------------ validation (F8)

export class BackupInvalidError extends Error {
  override name = 'BackupInvalidError';
  constructor(message: string) {
    super(`Backup not restored, nothing was changed: ${message}`);
  }
}

type Row = BaseRow & Record<string, unknown>;
export type ParsedBackup = { manifest: Manifest; rows: Record<string, Row[]>; local: Record<string, Record<string, unknown>[]>; photos: Map<string, { bytes: Uint8Array; media_type: string; sha256: string }>; sources: Map<string, Uint8Array> };

const issue = (e: z.ZodError) => `${e.issues[0]?.path.join('.') || '(record)'}: ${e.issues[0]?.message}`;

/** Validate a backup completely (A20, F8) without touching the database. */
export async function parseBackup(bytes: Uint8Array, limits: ArchiveLimits = SUPPORTED_ARCHIVE_LIMITS): Promise<ParsedBackup> {
  const files = readZipSafely(bytes, limits);
  const mf = files.get('manifest.json');
  if (!mf) throw new BackupInvalidError('manifest.json is missing.');
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(mf));
  } catch {
    throw new BackupInvalidError('manifest.json is not valid JSON.');
  }
  const m = manifestSchema.safeParse(json);
  if (!m.success) throw new BackupInvalidError(`manifest.json is invalid (${issue(m.error)}).`);
  const manifest = m.data;
  if (manifest.schema_version > DB_VERSION) throw new BackupInvalidError(`it was made by a newer app (schema ${manifest.schema_version}); update the app first.`);
  const listed = new Set(manifest.files.map((f) => f.path));
  if (listed.size !== manifest.files.length) throw new BackupInvalidError('the manifest lists a file twice.');
  for (const name of files.keys()) if (name !== 'manifest.json' && !listed.has(name)) throw new BackupInvalidError(`unexpected file "${name}" (not in the manifest).`);
  for (const f of manifest.files) {
    const got = files.get(f.path);
    if (!got) throw new BackupInvalidError(`"${f.path}" is missing.`);
    if (got.length !== f.bytes || (await sha256Hex(got)) !== f.sha256) throw new BackupInvalidError(`"${f.path}" does not match its checksum (damaged or altered).`);
  }
  for (const t of DATA_TABLES) if (!listed.has(`data/${t}.json`)) throw new BackupInvalidError(`required file data/${t}.json is missing.`);
  if ((manifest.incomplete === false) !== (manifest.omitted.length === 0)) throw new BackupInvalidError('the incomplete flag and the list of omitted items disagree.');
  const readJson = (path: string): unknown[] => {
    let v: unknown;
    try {
      v = JSON.parse(new TextDecoder().decode(files.get(path)!));
    } catch {
      throw new BackupInvalidError(`"${path}" is not valid JSON.`);
    }
    if (!Array.isArray(v)) throw new BackupInvalidError(`"${path}" is not a list of records.`);
    return v;
  };
  const rows: ParsedBackup['rows'] = {};
  for (const t of ENTITY_TABLES) {
    rows[t] = readJson(`data/${t}.json`).map((r, i) => {
      const v = ROW_SCHEMAS[t].safeParse(r);
      if (!v.success) throw new BackupInvalidError(`data/${t}.json record ${i}: ${issue(v.error)}`);
      return r as Row;
    });
  }
  const local: ParsedBackup['local'] = {};
  for (const t of LOCAL_DATA) {
    local[t] = readJson(`data/${t}.json`).map((r, i) => {
      const v = LOCAL_SCHEMAS[t].safeParse(r);
      if (!v.success) throw new BackupInvalidError(`data/${t}.json record ${i}: ${issue(v.error)}`);
      return r as Record<string, unknown>;
    });
  }
  for (const t of DATA_TABLES) {
    const list = (rows[t] ?? local[t])!;
    if (list.length !== (manifest.counts[t] ?? -1)) throw new BackupInvalidError(`data/${t}.json has ${list.length} records but the manifest says ${manifest.counts[t] ?? 'nothing'}.`);
    if (new Set(list.map((r) => r.id)).size !== list.length) throw new BackupInvalidError(`data/${t}.json repeats a record id.`);
  }
  // Unique keys (as enforced by the database).
  const uniq = (t: string, keyOf: (r: Row) => string) => {
    const seen = new Set<string>();
    for (const r of rows[t]!) {
      const k = keyOf(r);
      if (seen.has(k)) throw new BackupInvalidError(`data/${t}.json has two records with the same key.`);
      seen.add(k);
    }
  };
  uniq('programs', (r) => String(r.key));
  uniq('exercises', (r) => `${r.program_id}|${r.key}`);
  uniq('program_versions', (r) => `${r.program_id}|${r.content_sha256}`);
  const programKeyById = new Map(rows.programs!.map((r) => [r.id, r.key as string]));
  for (const t of ENTITY_TABLES) {
    for (const r of rows[t]!) {
      const why = await checkRowSemantics(t, r, programKeyById);
      if (why) throw new BackupInvalidError(`data/${t}.json record ${r.id}: ${why}.`);
    }
  }
  // Photos: every live photo has bytes, or is explicitly listed as omitted; bytes match their record.
  const photos: ParsedBackup['photos'] = new Map();
  if (new Set(manifest.photos.map((p) => p.id)).size !== manifest.photos.length) throw new BackupInvalidError('the manifest lists a photo twice.');
  const omittedPhotos = new Set(manifest.omitted.filter((o) => o.kind === 'photo').map((o) => o.id));
  for (const p of manifest.photos) {
    const b = files.get(p.path);
    if (!b) throw new BackupInvalidError(`photo "${p.path}" is missing.`);
    if ((await sha256Hex(b)) !== p.sha256) throw new BackupInvalidError(`photo "${p.path}" does not match its checksum.`);
    // A signature (magic number) check: the bytes start like the declared format. Images are not decoded.
    if (!imageMatches(p.media_type, b)) throw new BackupInvalidError(`photo "${p.path}" does not have a valid ${p.media_type} signature.`);
    const meta = rows.photo_meta!.find((x) => x.id === p.id);
    if (!meta || meta.sha256 !== p.sha256 || meta.media_type !== p.media_type || meta.bytes !== b.length) throw new BackupInvalidError(`photo "${p.path}" does not match its record.`);
    photos.set(p.id, { bytes: b, media_type: p.media_type, sha256: p.sha256 });
  }
  for (const meta of rows.photo_meta!) {
    if (!photos.has(meta.id) && !omittedPhotos.has(meta.id) && !meta.deleted_at) throw new BackupInvalidError(`photo record ${meta.id} has no photo file and is not listed as omitted.`);
  }
  // Sources: every source record has its bytes (or is listed as omitted) with matching size and checksum.
  const sources: ParsedBackup['sources'] = new Map();
  if (new Set(manifest.sources.map((s) => s.id)).size !== manifest.sources.length) throw new BackupInvalidError('the manifest lists a source twice.');
  const omittedSources = new Set(manifest.omitted.filter((o) => o.kind === 'source').map((o) => o.id));
  const sourceRows = new Map(local.legacy_sources!.map((r) => [r.id as string, r as unknown as LegacySourceRow]));
  for (const s of manifest.sources) {
    const b = files.get(s.path);
    const row = sourceRows.get(s.id);
    if (!b || !row) throw new BackupInvalidError(`source "${s.path}" has no file or no record.`);
    if ((await sha256Hex(b)) !== s.sha256 || row.sha256 !== s.sha256 || row.byte_length !== b.length) throw new BackupInvalidError(`source "${s.path}" does not match its record or checksum.`);
    sources.set(s.id, b);
  }
  for (const id of sourceRows.keys()) if (!sources.has(id) && !omittedSources.has(id)) throw new BackupInvalidError(`source record ${id} has no file and is not listed as omitted.`);
  // Bookkeeping integrity: conflicts and history refer to things that exist.
  const ledgerIds = new Set(local.import_ledger!.map((l) => l.id as string));
  for (const c of local.import_conflicts!) if (!ledgerIds.has(c.import_id as string)) throw new BackupInvalidError(`conflict record ${String(c.id)} refers to an unknown import or restore.`);
  return { manifest, rows, local, photos, sources };
}

// ------------------------------------------------------------------ restore planning (F7)

export type RestoreMode = 'merge' | 'replace';
type Action =
  | 'insert'
  | 'insert-tombstone'
  | 'identical'
  | 'conflict'
  | 'parent-conflict'
  | 'parent-deleted'
  | 'skip-deleted'
  | 'undelete'
  | 'tombstone-local'
  | 'keep-local-newer'
  | 'replace'
  | 'tombstone-missing'
  | 'keep-has-dependents'
  | 'keep-immutable'
  | 'keep-incomplete-backup';
type Step = { table: EntityTableName; id: string; action: Action; incoming: Row | null; local: Row | null };
export type PlanOptions = { mode: RestoreMode; restoreDeleted: boolean };

const business = (row: Record<string, unknown>) => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) if (!(SYSTEM_FIELDS as readonly string[]).includes(k) && k !== 'restored_from') out[k] = v;
  return out;
};
const same = (a: Record<string, unknown>, b: Record<string, unknown>) => canonicalJson(business(a)) === canonicalJson(business(b));
const IMMUTABLE_TABLES: EntityTableName[] = ['program_versions', 'skill_stage_log'];
const IMMUTABLE_FIELDS: Partial<Record<EntityTableName, string[]>> = { sessions: ['prescription_snapshot', 'program_version_id', 'local_date'], exercises: ['key', 'program_id'], programs: ['key'] };
const PARENTS_FIRST: EntityTableName[] = ['programs', 'exercises', 'program_versions', 'skill_stage_log', 'sessions', 'session_exercises', 'sets', 'activities', 'mobility_completions', 'meal_logs', 'checkins', 'recovery_metrics', 'bodyweights', 'photo_meta', 'profile', 'preferences'];
const relsOf = (t: EntityTableName) => (PARENTS[t] ?? []) as { field: string; table: EntityTableName; nullable?: boolean }[];

async function planRestore(repo: Repository, p: ParsedBackup, opts: PlanOptions): Promise<Step[]> {
  const steps: Step[] = [];
  /** Final state of each record after this restore. */
  const state = new Map<string, 'live' | 'deleted'>();
  /** Incoming records that are quarantined: their incoming children are quarantined with them (A17). */
  const blocked = new Set<string>();
  const localRows = new Map<EntityTableName, Map<string, Row>>();
  for (const t of PARENTS_FIRST) localRows.set(t, new Map(((await repo.db.table(t).toArray()) as Row[]).map((r) => [r.id, r])));
  const stateOf = (table: EntityTableName, id: string): 'live' | 'deleted' | 'missing' => {
    const known = state.get(id);
    if (known) return known;
    const local = localRows.get(table)!.get(id);
    return !local ? 'missing' : local.deleted_at ? 'deleted' : 'live';
  };
  const FINAL: Record<Action, 'live' | 'deleted' | 'local'> = {
    insert: 'live',
    undelete: 'live',
    replace: 'live',
    'keep-local-newer': 'live',
    'keep-has-dependents': 'live',
    'insert-tombstone': 'deleted',
    'tombstone-local': 'deleted',
    'tombstone-missing': 'deleted',
    'skip-deleted': 'deleted',
    'parent-deleted': 'deleted',
    'parent-conflict': 'deleted', // not written here; quarantined
    conflict: 'local', // the active local record stays as it is
    identical: 'local',
    'keep-immutable': 'local',
    'keep-incomplete-backup': 'local',
  };

  // Phase 1 — incoming records, parents first.
  for (const t of PARENTS_FIRST) {
    for (const b of p.rows[t]!) {
      const local = localRows.get(t)!.get(b.id) ?? null;
      const refs = relsOf(t).filter((rel) => b[rel.field] !== null && b[rel.field] !== undefined);
      const parentBlocked = refs.some((rel) => blocked.has(b[rel.field] as string));
      const parentDead = refs.some((rel) => stateOf(rel.table, b[rel.field] as string) !== 'live');
      let action: Action;
      if (!local) action = b.deleted_at ? 'insert-tombstone' : parentBlocked ? 'parent-conflict' : parentDead ? 'parent-deleted' : 'insert';
      else if (local.deleted_at && !b.deleted_at) action = opts.restoreDeleted && !parentBlocked && !parentDead && !IMMUTABLE_TABLES.includes(t) ? (same(local, b) ? 'undelete' : 'conflict') : 'skip-deleted';
      else if (local.deleted_at && b.deleted_at) action = 'identical';
      else if (!local.deleted_at && b.deleted_at) action = opts.mode === 'replace' || local.updated_at <= b.deleted_at ? 'tombstone-local' : 'keep-local-newer';
      else if (same(local, b)) action = 'identical';
      else {
        const immutableDiff = IMMUTABLE_TABLES.includes(t) || (IMMUTABLE_FIELDS[t] ?? []).some((f) => canonicalJson(local[f] ?? null) !== canonicalJson(b[f] ?? null));
        action = opts.mode === 'replace' && !immutableDiff && !parentBlocked && !parentDead ? 'replace' : 'conflict';
      }
      if (action === 'tombstone-local' && IMMUTABLE_TABLES.includes(t)) action = 'keep-immutable';
      steps.push({ table: t, id: b.id, action, incoming: b, local });
      const final = FINAL[action];
      if (final !== 'local') state.set(b.id, final);
      if (action === 'conflict' || action === 'parent-conflict') blocked.add(b.id);
    }
  }
  // A tombstone-local is only possible if no live record will still depend on it (checked below).
  // Phase 2 — local records the backup doesn't have (Replace), and dependency checks, children first.
  const liveChild = (table: EntityTableName, id: string) => {
    for (const [child, rels] of Object.entries(PARENTS) as [EntityTableName, { field: string; table: EntityTableName }[]][]) {
      for (const rel of rels) {
        if (rel.table !== table) continue;
        for (const r of localRows.get(child)!.values()) if (r[rel.field] === id && stateOf(child, r.id) === 'live') return true;
        for (const r of p.rows[child]!) if (r[rel.field] === id && stateOf(child, r.id) === 'live') return true;
      }
    }
    return false;
  };
  const incomplete = p.manifest.incomplete !== false;
  for (const t of [...PARENTS_FIRST].reverse()) {
    const incomingIds = new Set(p.rows[t]!.map((r) => r.id));
    if (opts.mode === 'replace') {
      for (const local of localRows.get(t)!.values()) {
        if (incomingIds.has(local.id) || local.deleted_at) continue;
        const action: Action = IMMUTABLE_TABLES.includes(t) ? 'keep-immutable' : incomplete ? 'keep-incomplete-backup' : liveChild(t, local.id) ? 'keep-has-dependents' : 'tombstone-missing';
        steps.push({ table: t, id: local.id, action, incoming: null, local });
        if (action === 'tombstone-missing') state.set(local.id, 'deleted');
      }
    }
    for (const s of steps) {
      if (s.table === t && s.action === 'tombstone-local' && liveChild(t, s.id)) {
        s.action = 'keep-has-dependents';
        state.set(s.id, 'live');
      }
    }
  }
  return steps;
}

/** Bring a row to a target content and deletion state with revisioned writes (immutable rows: state only). */
async function applyTarget(repo: Repository, table: EntityTableName, local: Row, target: Record<string, unknown>, targetDeleted: string | null, reason: string, extra: Record<string, unknown> = {}) {
  const ops = repo.internal;
  if (same(local, target) || IMMUTABLE_TABLES.includes(table)) {
    if (local.deleted_at && !targetDeleted) return ops.restore(table, local.id, local.revision, {}, reason);
    if (!local.deleted_at && targetDeleted) return ops.tombstone(table, local.id, local.revision, reason);
    return local;
  }
  return ops.replace(table, local.id, local.revision, { ...business(target), ...extra }, targetDeleted, reason);
}

export type RestorePreview = {
  readonly ok: true;
  readonly profileId: string;
  readonly backupProfileId: string;
  readonly crossProfile: boolean;
  readonly mode: RestoreMode;
  readonly restoreDeleted: boolean;
  readonly changeCounter: number;
  readonly exportedAt: string;
  readonly incomplete: Manifest['incomplete'];
  readonly omitted: Manifest['omitted'];
  readonly counts: Readonly<Record<string, Readonly<Partial<Record<Action, number>>>>>;
  /** Records deleted here that this backup has; restored only if the owner opts in. */
  readonly deletedHereInBackup: number;
  readonly photos: number;
  readonly bytes: number;
};
const issued = new WeakMap<object, { profileId: string; dbName: string; bytes: Uint8Array; limits: ArchiveLimits }>();

/** Validate and describe a restore (read-only). Throws BackupInvalidError/ArchiveRejectedError if unsafe. */
export async function previewRestore(repo: Repository, bytes: Uint8Array, mode: RestoreMode = 'merge', opts: { restoreDeleted?: boolean; limits?: ArchiveLimits } = {}): Promise<RestorePreview> {
  const limits = opts.limits ?? SUPPORTED_ARCHIVE_LIMITS;
  if (bytes.length > limits.maxArchiveBytes) throw new TooLargeError('This backup file', bytes.length, limits.maxArchiveBytes, 'This app cannot restore it safely. Use the original device, or a smaller backup.');
  const parsed = await parseBackup(bytes, limits);
  const restoreDeleted = !!opts.restoreDeleted;
  const result = await repo.db.transaction('r', repo.db.tables, async () => {
    // References must resolve within the backup or this database (A20).
    for (const [child, rels] of Object.entries(PARENTS) as [EntityTableName, { field: string; table: EntityTableName; nullable?: boolean }[]][]) {
      for (const r of parsed.rows[child]!) {
        for (const rel of rels) {
          const pid = r[rel.field] as string | null;
          if (pid === null && rel.nullable) continue;
          if (!parsed.rows[rel.table]!.some((x) => x.id === pid) && !(await repo.db.table(rel.table).get(pid as string))) {
            throw new BackupInvalidError(`${child} ${r.id} refers to a missing ${rel.table} record.`);
          }
        }
      }
    }
    const steps = await planRestore(repo, parsed, { mode, restoreDeleted });
    const counts: Record<string, Partial<Record<Action, number>>> = {};
    for (const s of steps) (counts[s.table] ??= {})[s.action] = (counts[s.table]![s.action] ?? 0) + 1;
    const deletedHere = restoreDeleted ? steps.filter((s) => s.action === 'undelete').length : steps.filter((s) => s.action === 'skip-deleted').length;
    return { counts, deletedHere, changeCounter: await repo.changeCounter() };
  });
  const preview: RestorePreview = {
    ok: true,
    profileId: repo.profileId,
    backupProfileId: parsed.manifest.profile_id,
    crossProfile: parsed.manifest.profile_id !== repo.profileId,
    mode,
    restoreDeleted,
    changeCounter: result.changeCounter,
    exportedAt: parsed.manifest.exported_at,
    incomplete: parsed.manifest.incomplete,
    omitted: parsed.manifest.omitted,
    counts: result.counts,
    deletedHereInBackup: result.deletedHere,
    photos: parsed.photos.size,
    bytes: bytes.length,
  };
  deepFreeze(preview);
  issued.set(preview, { profileId: repo.profileId, dbName: repo.db.name, bytes: bytes.slice(), limits });
  return preview;
}

export class SnapshotSpaceError extends Error {
  override name = 'SnapshotSpaceError';
  constructor(readonly snapshot: Uint8Array) {
    super('There is not enough storage to keep a safety copy of the current data on this device. Download the safety copy first, then restore again.');
  }
}

export type RestoreOptions = {
  /** Replace requires typing exactly "REPLACE". */
  typedConfirmation?: string;
  /** A backup from another profile requires explicit review (A24). */
  acceptOtherProfile?: boolean;
  /** An incomplete backup requires explicit acknowledgement (F12). */
  acceptIncomplete?: boolean;
  /** The owner downloaded the safety copy because it could not be kept on this device. */
  snapshotDownloaded?: boolean;
  /** For tests: storage estimate (defaults to navigator.storage.estimate when available). */
  estimate?: () => Promise<{ usage?: number; quota?: number } | undefined>;
};
export type RestoreResult = { restoreId: string; snapshotId: string | null; counts: RestorePreview['counts'] };

/** Apply a validated restore preview in one transaction, after storing a pre-restore snapshot. */
export async function confirmRestore(repo: Repository, preview: RestorePreview, opts: RestoreOptions = {}): Promise<RestoreResult> {
  const origin = issued.get(preview);
  if (!origin) throw new PreviewIntegrityError('This restore preview was not created by this app session. Choose the file again.');
  if (origin.profileId !== repo.profileId || origin.dbName !== repo.db.name) throw new ProfileMismatchError('This restore preview', repo.profileId);
  if (preview.mode === 'replace' && opts.typedConfirmation !== 'REPLACE') throw new ImmutableError('Replace needs the typed confirmation "REPLACE".');
  if (preview.crossProfile && !opts.acceptOtherProfile) throw new ProfileMismatchError('This backup (made by another profile; review and accept it explicitly)', repo.profileId);
  if (preview.incomplete && !opts.acceptIncomplete) throw new ImmutableError('This backup is incomplete. Review what it is missing and accept it explicitly before restoring.');
  const parsed = await parseBackup(origin.bytes, origin.limits); // re-validated outside the transaction
  // Safety copy of the current state (A22): kept on this device, or downloaded by the owner. If even the
  // current data is too large to back up, the restore is refused before anything changes (F11).
  const snap = await exportBackup(repo);
  const est = await (opts.estimate ?? (() => navigator.storage?.estimate?.() ?? Promise.resolve(undefined)))();
  const room = est?.quota !== undefined && est.usage !== undefined ? est.quota - est.usage : Number.POSITIVE_INFINITY;
  const keepSnapshot = room > snap.bytes.length * 2;
  if (!keepSnapshot && !opts.snapshotDownloaded) throw new SnapshotSpaceError(snap.bytes);

  const ops = repo.internal;
  const now = ops.now();
  const archiveSha256 = await sha256Hex(origin.bytes); // hashing happens before the transaction
  const snapSha256 = await sha256Hex(snap.bytes);
  const restoreId = stableId(`restore:${repo.profileId}:${now}:${archiveSha256}`);
  const snapshotId = keepSnapshot ? stableId(`snapshot:${restoreId}`) : null;
  const prov = { source: 'restore' as const, source_ref: `restore:${restoreId}` };
  return ops.write(async () => {
    if ((await repo.changeCounter()) !== preview.changeCounter || (await repo.changeCounter()) !== snap.manifest.change_counter) throw new StalePreviewError();
    const steps = await planRestore(repo, parsed, { mode: preview.mode, restoreDeleted: preview.restoreDeleted });
    const touched: { table: EntityTableName; id: string; before: number | null; after: number }[] = [];
    const restoredFrom = (b: BaseRow) => ({ profile_id: b.profile_id, source: b.source, source_ref: b.source_ref, revision: b.revision, created_at: b.created_at });
    if (snapshotId) {
      const chunks = await putChunks(repo.db, `snapshot:${snapshotId}`, snap.bytes);
      await repo.db.restore_snapshots.add({ id: snapshotId, kind: 'pre-restore', restore_id: restoreId, created_at: now, sha256: snapSha256, byte_length: snap.bytes.length, chunks });
    }
    const addBlob = async (b: Row) => {
      if (parsed.photos.has(b.id) && !(await repo.db.photo_blobs.get(b.id))) await repo.db.photo_blobs.add({ id: b.id, ...parsed.photos.get(b.id)! });
    };
    // Parents first for inserts and revivals; children first for deletions.
    const order = (s: Step) => PARENTS_FIRST.indexOf(s.table) * (s.action === 'tombstone-missing' || s.action === 'tombstone-local' ? -1 : 1);
    for (const s of [...steps].sort((a, b) => order(a) - order(b))) {
      ops.step(`restore:${s.action}`);
      const b = s.incoming;
      if (s.action === 'insert' && b) {
        const row = await ops.insert(s.table, { id: b.id, ...business(b), restored_from: restoredFrom(b) } as never, prov);
        touched.push({ table: s.table, id: s.id, before: null, after: row.revision });
        if (s.table === 'photo_meta') await addBlob(b);
      } else if (s.action === 'insert-tombstone' && b) {
        await ops.insertTombstone(s.table, { id: b.id, ...business(b), restored_from: restoredFrom(b) }, b.deleted_at!, prov);
      } else if ((s.action === 'replace' || s.action === 'undelete') && s.local && b) {
        const row = await applyTarget(repo, s.table, s.local, b, null, `restore ${restoreId} (${s.action})`, { restored_from: restoredFrom(b) });
        touched.push({ table: s.table, id: s.id, before: s.local.revision, after: row.revision });
        if (s.table === 'photo_meta') await addBlob(b);
      } else if ((s.action === 'tombstone-local' || s.action === 'tombstone-missing') && s.local) {
        if ((await ops.liveChildren(s.table, s.id)).length) continue; // never orphan (re-checked at write time)
        const row = await ops.tombstone(s.table, s.id, s.local.revision, `restore ${restoreId} (${s.action})`);
        touched.push({ table: s.table, id: s.id, before: s.local.revision, after: row.revision });
      } else if ((s.action === 'conflict' || s.action === 'parent-conflict') && b) {
        const id = stableId(`conflict:${s.table}:${s.id}:${restoreId}`);
        await repo.db.import_conflicts.put({ id, import_id: restoreId, table: s.table, row_id: s.id, incoming: b, active: s.local, parent_conflict_id: null, status: 'open', created_at: now });
      }
    }
    // Bookkeeping stores: added by id when absent (history and provenance are append-only).
    for (const t of ['record_revisions', 'import_ledger', 'import_conflicts'] as const) {
      for (const r of parsed.local[t]!) if (!(await repo.db.table(t).get(r.id as string))) await repo.db.table(t).add(r);
    }
    for (const r of parsed.local.legacy_sources!) {
      const bytes = parsed.sources.get(r.id as string);
      if (bytes && !(await repo.db.legacy_sources.get(r.id as string))) {
        const chunks = await putChunks(repo.db, `source:${r.id as string}`, bytes);
        await repo.db.legacy_sources.add({ ...(r as unknown as LegacySourceRow), byte_length: bytes.length, chunks });
      }
    }
    const counts = preview.counts;
    await repo.db.import_ledger.add({
      id: restoreId,
      kind: 'restore',
      status: 'complete',
      source_sha256: archiveSha256,
      created_at: now,
      updated_at: now,
      cursor: 1,
      total_chunks: 1,
      details: { mode: preview.mode, restore_deleted: preview.restoreDeleted, backup_profile_id: preview.backupProfileId, cross_profile: preview.crossProfile, incomplete: preview.incomplete !== false, snapshot_id: snapshotId, snapshot_downloaded: !keepSnapshot, touched, counts },
    } satisfies LedgerRow);
    await ops.bump();
    return { restoreId, snapshotId, counts };
  });
}

// ------------------------------------------------------------------ undo restore (A22, F10)

export type UndoRestorePlan = { restoreId: string; revert: number; keep: { table: string; id: string; reason: string }[]; createdAfter: number; snapshotAvailable: boolean; changeCounter: number };
type Touched = { table: EntityTableName; id: string; before: number | null; after: number };

export async function planUndoRestore(repo: Repository, restoreId: string): Promise<UndoRestorePlan> {
  return repo.db.transaction('r', repo.db.tables, async () => {
    const ledger = await repo.db.import_ledger.get(restoreId);
    if (!ledger || ledger.kind !== 'restore') throw new NotFoundError(`Restore ${restoreId} not found`);
    if (ledger.status !== 'complete') throw new ImmutableError(`Restore ${restoreId} is ${ledger.status}`);
    const touched = ledger.details.touched as Touched[];
    let revert = 0;
    const keep: UndoRestorePlan['keep'] = [];
    for (const t of touched) {
      const cur = (await repo.db.table(t.table).get(t.id)) as BaseRow | undefined;
      if (cur && cur.revision === t.after) revert++;
      else keep.push({ table: t.table, id: t.id, reason: 'changed after the restore' });
    }
    let createdAfter = 0;
    for (const t of ENTITY_TABLES) createdAfter += ((await repo.db.table(t).toArray()) as BaseRow[]).filter((r) => r.created_at > ledger.created_at && r.source_ref !== `restore:${restoreId}`).length;
    const snapshotAvailable = !!ledger.details.snapshot_id && !!(await repo.db.restore_snapshots.get(ledger.details.snapshot_id as string));
    return { restoreId, revert, keep, createdAfter, snapshotAvailable, changeCounter: await repo.changeCounter() };
  });
}

/**
 * Undo a restore without discarding later work. Every touched row is re-checked at execution time: rows
 * changed since the restore are kept, and no row is deleted while a live record depends on it. A stale
 * preview (data changed after it was shown) is refused. A "redo" copy of the current state is stored first.
 */
export async function undoRestore(repo: Repository, restoreId: string, opts: { snapshotBytes?: Uint8Array; expectedCounter?: number } = {}): Promise<UndoRestorePlan & { redoSnapshotId: string; reverted: number; kept: number }> {
  const plan = await planUndoRestore(repo, restoreId);
  if (opts.expectedCounter !== undefined && plan.changeCounter !== opts.expectedCounter) throw new StalePreviewError();
  const ledger = (await repo.db.import_ledger.get(restoreId))!;
  const snapRow = ledger.details.snapshot_id ? await repo.db.restore_snapshots.get(ledger.details.snapshot_id as string) : undefined;
  const snapBytes = snapRow ? await snapshotBytes(repo, snapRow.id) : opts.snapshotBytes;
  if (!snapBytes) throw new NotFoundError('The pre-restore safety copy is not on this device. Provide the downloaded safety copy to undo.');
  const before = await parseBackup(snapBytes);
  const redo = await exportBackup(repo);
  const redoSha = await sha256Hex(redo.bytes);
  const ops = repo.internal;
  const redoSnapshotId = stableId(`redo:${restoreId}:${ops.now()}`);
  let reverted = 0;
  let kept = 0;
  await ops.write(async () => {
    if (opts.expectedCounter !== undefined && (await repo.changeCounter()) !== opts.expectedCounter) throw new StalePreviewError();
    const current = await repo.db.import_ledger.get(restoreId);
    if (current?.status !== 'complete') throw new ImmutableError(`Restore ${restoreId} is ${current?.status ?? 'missing'}`);
    const chunks = await putChunks(repo.db, `snapshot:${redoSnapshotId}`, redo.bytes);
    await repo.db.restore_snapshots.add({ id: redoSnapshotId, kind: 'pre-undo', restore_id: restoreId, created_at: ops.now(), sha256: redoSha, byte_length: redo.bytes.length, chunks });
    const touched = ledger.details.touched as Touched[];
    // Children first, so a parent is only deleted once its own restored children are gone.
    const order = [...touched].sort((a, b) => PARENTS_FIRST.indexOf(b.table) - PARENTS_FIRST.indexOf(a.table));
    for (const t of order) {
      const cur = (await repo.db.table(t.table).get(t.id)) as Row | undefined;
      if (!cur || cur.revision !== t.after) {
        kept++;
        continue; // changed after the restore: kept (A22)
      }
      const prior = before.rows[t.table]!.find((r) => r.id === t.id);
      const goesAway = !prior || !!prior.deleted_at;
      if (goesAway && !cur.deleted_at && (await ops.liveChildren(t.table, t.id)).length) {
        kept++;
        continue; // a live record depends on it: kept (no orphans)
      }
      if (!prior) await ops.tombstone(t.table, t.id, cur.revision, `undo restore ${restoreId}`);
      else await applyTarget(repo, t.table, cur, prior, prior.deleted_at, `undo restore ${restoreId}`, prior.restored_from !== undefined ? { restored_from: prior.restored_from } : {});
      reverted++;
    }
    for (const c of await repo.db.import_conflicts.where('import_id').equals(restoreId).toArray()) if (c.status === 'open') await repo.db.import_conflicts.put({ ...c, status: 'discarded-by-undo' });
    await repo.db.import_ledger.put({ ...ledger, status: 'undone', updated_at: ops.now(), details: { ...ledger.details, redo_snapshot_id: redoSnapshotId, undo: { reverted, kept } } });
    await ops.bump();
  });
  return { ...plan, redoSnapshotId, reverted, kept };
}

/** Bytes of a stored safety copy (to download, or to restore as "redo"). */
export async function snapshotBytes(repo: Repository, id: string): Promise<Uint8Array> {
  const s = await repo.db.restore_snapshots.get(id);
  if (!s) throw new NotFoundError(`Safety copy ${id} not found`);
  const bytes = await readChunks(repo.db, `snapshot:${id}`, s.chunks, s.byte_length);
  if ((await sha256Hex(bytes)) !== s.sha256) throw new PreviewIntegrityError('The stored safety copy does not match its checksum.');
  return bytes;
}
