import { z } from 'zod';
import { buildZip, readZipSafely, DEFAULT_LIMITS, type ArchiveLimits } from '../domain/backup/archive';
import { canonicalJson, deepFreeze, sha256Hex } from '../domain/canonical';
import { isLocalDate } from '../domain/dates';
import { imageMatches, IMAGE_TYPES } from '../domain/legacy/v1Parse';
import { DB_VERSION, ENTITY_TABLES, type BaseRow, type EntityTableName, type LedgerRow, type LegacySourceRow } from './db';
import { ImmutableError, NotFoundError, PreviewIntegrityError, ProfileMismatchError, StalePreviewError } from './errors';
import { programVersionId, stableId } from './ids';
import { putChunks, readChunks } from './chunks';
import { PARENTS, SYSTEM_FIELDS, type Repository } from './repo';

// Backup and restore (D14, A17, A20–A24). Backups are complete, portable ZIP files — and NOT encrypted.
//
// Export reads every included store in ONE read transaction (a consistent logical snapshot even while
// other tabs write), then hashes and zips outside it. Restore never writes before the whole archive has
// passed the safety limits, manifest, checksum, image, record and reference checks. Merge (default) adds
// what is missing and quarantines differences; Replace (typed confirmation) makes this profile match the
// backup with revisioned writes. Both store a pre-restore snapshot first (or refuse), apply in one
// transaction, and can be undone without discarding records created or changed after the restore.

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
] as const;
const LOCAL_DATA = ['record_revisions', 'import_ledger', 'import_conflicts', 'legacy_sources'] as const;
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const enc = (s: string) => new TextEncoder().encode(s);

const fileEntry = z.strictObject({ path: z.string().max(200), sha256: z.string().regex(/^[0-9a-f]{64}$/), bytes: z.int().min(0) });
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
  photos: z.array(z.strictObject({ id: z.string().max(100), sha256: z.string().regex(/^[0-9a-f]{64}$/), media_type: z.enum(IMAGE_TYPES as [string, ...string[]]), path: z.string().max(200) })),
  sources: z.array(z.strictObject({ id: z.string().max(100), sha256: z.string().regex(/^[0-9a-f]{64}$/), path: z.string().max(200) })),
  incomplete: z.union([z.literal(false), z.strictObject({ reasons: z.array(z.string().max(300)).min(1) })]),
  exclusions: z.array(z.strictObject({ store: z.string(), reason: z.string() })),
  notice: z.string(),
});
export type Manifest = z.output<typeof manifestSchema>;

export type ExportResult = { bytes: Uint8Array; manifest: Manifest; fileName: string };

/** Export a complete, consistent backup of this profile. Never writes to the database. */
export async function exportBackup(repo: Repository, appVersion = '0.2.0-m2b'): Promise<ExportResult> {
  const snapshot = await repo.db.transaction('r', repo.db.tables, async () => {
    const tables: Record<string, unknown[]> = {};
    for (const t of [...ENTITY_TABLES, ...LOCAL_DATA]) tables[t] = await repo.db.table(t).toArray();
    const blobs = await repo.db.photo_blobs.toArray();
    const sourceBytes = new Map<string, Uint8Array>();
    for (const s of tables.legacy_sources as LegacySourceRow[]) sourceBytes.set(s.id, await readChunks(repo.db, `source:${s.id}`, s.chunks, s.byte_length));
    const counter = await repo.changeCounter();
    return { tables, blobs, sourceBytes, counter };
  });
  const files: { path: string; bytes: Uint8Array; store?: boolean }[] = [];
  const reasons: string[] = [];
  const sources = (snapshot.tables.legacy_sources as LegacySourceRow[]).map((s) => ({ ...s, bytes: snapshot.sourceBytes.get(s.id)! }));
  for (const [t, rows] of Object.entries(snapshot.tables)) files.push({ path: `data/${t}.json`, bytes: enc(JSON.stringify(rows)) });
  const blobById = new Map(snapshot.blobs.map((b) => [b.id, b]));
  const photos: Manifest['photos'] = [];
  for (const m of snapshot.tables.photo_meta as (BaseRow & { sha256: string; media_type: string })[]) {
    const blob = blobById.get(m.id);
    if (!blob) {
      if (!m.deleted_at) reasons.push(`photo ${m.id} could not be read from this device`);
      continue;
    }
    const path = `photos/${m.id}.${EXT[blob.media_type] ?? 'bin'}`;
    files.push({ path, bytes: blob.bytes, store: true });
    photos.push({ id: m.id, sha256: blob.sha256, media_type: blob.media_type, path });
  }
  const srcEntries: Manifest['sources'] = [];
  for (const s of sources) {
    const path = `sources/${s.id}.bin`;
    files.push({ path, bytes: s.bytes, store: true });
    srcEntries.push({ id: s.id, sha256: s.sha256, path });
  }
  files.push({ path: 'README.txt', bytes: enc(`SOLO Virtus backup (format ${BACKUP_FORMAT} v${BACKUP_FORMAT_VERSION}).\n\n${NOT_ENCRYPTED_NOTICE}\n`) });
  const manifest: Manifest = {
    format: BACKUP_FORMAT,
    format_version: BACKUP_FORMAT_VERSION,
    schema_version: DB_VERSION,
    app_version: appVersion,
    exported_at: repo.internal.now(),
    profile_id: repo.profileId,
    change_counter: snapshot.counter,
    counts: Object.fromEntries(Object.entries(snapshot.tables).map(([t, rows]) => [t, rows.length])),
    files: await Promise.all(files.map(async (f) => ({ path: f.path, sha256: await sha256Hex(f.bytes), bytes: f.bytes.length }))),
    photos,
    sources: srcEntries,
    incomplete: reasons.length ? { reasons } : false,
    exclusions: EXCLUSIONS.map((e) => ({ ...e })),
    notice: NOT_ENCRYPTED_NOTICE,
  };
  const bytes = buildZip([{ path: 'manifest.json', bytes: enc(JSON.stringify(manifest, null, 2)) }, ...files]);
  return { bytes, manifest, fileName: `solo-virtus-backup-${manifest.exported_at.slice(0, 10)}.zip` };
}

// ------------------------------------------------------------------ validation

export class BackupInvalidError extends Error {
  override name = 'BackupInvalidError';
  constructor(message: string) {
    super(`Backup not restored, nothing was changed: ${message}`);
  }
}

const SOURCES = ['manual', 'program_import', 'legacy_import', 'restore', 'system'];
type Kind = 'string' | 'number' | 'boolean' | 'object' | 'date' | 'string|null';
const REQUIRED: Record<EntityTableName, Record<string, Kind>> = {
  programs: { key: 'string', name: 'string' },
  exercises: { program_id: 'string', key: 'string', name: 'string' },
  program_versions: { program_id: 'string', program_key: 'string', content_sha256: 'string', effective_from: 'date', import_seq: 'number', content: 'object' },
  skill_stage_log: { pathway_key: 'string', stage_key: 'string', program_version_id: 'string', recorded_at: 'string' },
  sessions: { local_date: 'date', status: 'string', program_version_id: 'string|null' },
  session_exercises: { session_id: 'string', order: 'number', legacy_name: 'string' },
  sets: { session_exercise_id: 'string', set_number: 'number', done: 'boolean' },
  activities: { local_date: 'date', kind: 'string' },
  mobility_completions: { local_date: 'date' },
  meal_logs: { local_date: 'date' },
  checkins: { local_date: 'date' },
  recovery_metrics: { local_date: 'date', metric: 'string', value: 'object' },
  bodyweights: { local_date: 'date', weight: 'object' },
  photo_meta: { sha256: 'string', media_type: 'string', bytes: 'number' },
  profile: {},
  preferences: {},
};
const isKind = (v: unknown, k: Kind) =>
  k === 'date' ? isLocalDate(v) : k === 'string|null' ? v === null || typeof v === 'string' : k === 'object' ? !!v && typeof v === 'object' : typeof v === k;

function checkRow(table: EntityTableName, r: unknown, i: number): BaseRow & Record<string, unknown> {
  const bad = (why: string) => new BackupInvalidError(`data/${table}.json row ${i}: ${why}`);
  if (!r || typeof r !== 'object' || Array.isArray(r)) throw bad('not an object');
  const x = r as Record<string, unknown>;
  if (typeof x.id !== 'string' || !x.id || x.id.length > 100) throw bad('invalid id');
  if (typeof x.profile_id !== 'string' || x.owner_id !== null) throw bad('invalid ownership fields');
  if (typeof x.created_at !== 'string' || typeof x.updated_at !== 'string') throw bad('invalid timestamps');
  if (!Number.isInteger(x.revision) || (x.revision as number) < 1) throw bad('invalid revision');
  if (x.deleted_at !== null && typeof x.deleted_at !== 'string') throw bad('invalid deleted_at');
  if (!Number.isInteger(x.schema_version) || !SOURCES.includes(x.source as string)) throw bad('invalid provenance');
  if (x.source_ref !== null && typeof x.source_ref !== 'string') throw bad('invalid source_ref');
  for (const [f, k] of Object.entries(REQUIRED[table])) if (!isKind(x[f], k)) throw bad(`field "${f}" is missing or not a ${k}`);
  return x as BaseRow & Record<string, unknown>;
}

type Parsed = { manifest: Manifest; rows: Record<string, (BaseRow & Record<string, unknown>)[]>; local: Record<string, Record<string, unknown>[]>; photos: Map<string, { bytes: Uint8Array; media_type: string; sha256: string }>; sources: Map<string, Uint8Array> };

/** Validate a backup completely (A20) without touching the database. */
export async function parseBackup(bytes: Uint8Array, limits: ArchiveLimits = DEFAULT_LIMITS): Promise<Parsed> {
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
  if (!m.success) throw new BackupInvalidError(`manifest.json is invalid (${m.error.issues[0]?.path.join('.')}: ${m.error.issues[0]?.message}).`);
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
  const readJson = (path: string): unknown[] => {
    const b = files.get(path);
    if (!b) return [];
    let v: unknown;
    try {
      v = JSON.parse(new TextDecoder().decode(b));
    } catch {
      throw new BackupInvalidError(`"${path}" is not valid JSON.`);
    }
    if (!Array.isArray(v)) throw new BackupInvalidError(`"${path}" is not a list of records.`);
    return v;
  };
  const rows: Parsed['rows'] = {};
  for (const t of ENTITY_TABLES) {
    rows[t] = readJson(`data/${t}.json`).map((r, i) => checkRow(t, r, i));
    if (rows[t]!.length !== (manifest.counts[t] ?? 0)) throw new BackupInvalidError(`data/${t}.json has ${rows[t]!.length} records but the manifest says ${manifest.counts[t] ?? 0}.`);
    if (new Set(rows[t]!.map((r) => r.id)).size !== rows[t]!.length) throw new BackupInvalidError(`data/${t}.json repeats a record id.`);
  }
  // Immutable program versions must still match their own content (A16).
  for (const v of rows.program_versions!) {
    const sha = await sha256Hex(canonicalJson(v.content));
    if (sha !== v.content_sha256 || programVersionId(v.program_key as string, sha) !== v.id) throw new BackupInvalidError(`program version ${v.id} does not match its content.`);
  }
  const local: Parsed['local'] = {};
  for (const t of LOCAL_DATA) {
    local[t] = readJson(`data/${t}.json`).map((r, i) => {
      if (!r || typeof r !== 'object' || typeof (r as { id?: unknown }).id !== 'string') throw new BackupInvalidError(`data/${t}.json row ${i} is invalid.`);
      return r as Record<string, unknown>;
    });
  }
  const photos: Parsed['photos'] = new Map();
  for (const p of manifest.photos) {
    const b = files.get(p.path);
    if (!b) throw new BackupInvalidError(`photo "${p.path}" is missing.`);
    if ((await sha256Hex(b)) !== p.sha256) throw new BackupInvalidError(`photo "${p.path}" does not match its checksum.`);
    if (!imageMatches(p.media_type, b)) throw new BackupInvalidError(`photo "${p.path}" is not a real ${p.media_type} image.`);
    const meta = rows.photo_meta!.find((x) => x.id === p.id);
    if (!meta || meta.sha256 !== p.sha256 || meta.media_type !== p.media_type) throw new BackupInvalidError(`photo "${p.path}" does not match its record.`);
    photos.set(p.id, { bytes: b, media_type: p.media_type, sha256: p.sha256 });
  }
  const sources: Parsed['sources'] = new Map();
  for (const s of manifest.sources) {
    const b = files.get(s.path)!;
    if ((await sha256Hex(b)) !== s.sha256) throw new BackupInvalidError(`source "${s.path}" does not match its checksum.`);
    sources.set(s.id, b);
  }
  return { manifest, rows, local, photos, sources };
}

// ------------------------------------------------------------------ restore planning

export type RestoreMode = 'merge' | 'replace';
type Action = 'insert' | 'identical' | 'conflict' | 'parent-conflict' | 'skip-deleted' | 'tombstone-local' | 'keep-local-newer' | 'replace' | 'tombstone-missing' | 'skip-tombstone';
type Step = { table: EntityTableName; id: string; action: Action; incoming: (BaseRow & Record<string, unknown>) | null; local: (BaseRow & Record<string, unknown>) | null };

const business = (row: Record<string, unknown>) => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) if (!(SYSTEM_FIELDS as readonly string[]).includes(k) && k !== 'restored_from') out[k] = v;
  return out;
};
const same = (a: Record<string, unknown>, b: Record<string, unknown>) => canonicalJson(business(a)) === canonicalJson(business(b));
const IMMUTABLE_FIELDS: Partial<Record<EntityTableName, string[]>> = { sessions: ['prescription_snapshot', 'program_version_id', 'local_date'], exercises: ['key', 'program_id'], programs: ['key'] };
const PARENTS_FIRST: EntityTableName[] = ['programs', 'exercises', 'program_versions', 'skill_stage_log', 'sessions', 'session_exercises', 'sets', 'activities', 'mobility_completions', 'meal_logs', 'checkins', 'recovery_metrics', 'bodyweights', 'photo_meta', 'profile', 'preferences'];

async function planRestore(repo: Repository, p: Parsed, mode: RestoreMode): Promise<Step[]> {
  const steps: Step[] = [];
  const blocked = new Set<string>();
  for (const t of PARENTS_FIRST) {
    const incomingIds = new Set<string>();
    for (const b of p.rows[t]!) {
      incomingIds.add(b.id);
      const local = ((await repo.db.table(t).get(b.id)) ?? null) as (BaseRow & Record<string, unknown>) | null;
      const parentBlocked = (PARENTS[t] ?? []).some((rel) => blocked.has(b[rel.field] as string));
      let action: Action;
      if (!local) action = b.deleted_at ? 'skip-tombstone' : parentBlocked ? 'parent-conflict' : 'insert';
      else if (local.deleted_at && !b.deleted_at) action = mode === 'replace' && !parentBlocked ? 'replace' : 'skip-deleted';
      else if (!local.deleted_at && b.deleted_at) action = mode === 'replace' ? 'replace' : local.updated_at > b.deleted_at ? 'keep-local-newer' : 'tombstone-local';
      else if (same(local, b)) action = 'identical';
      else {
        const immutableDiff = t === 'program_versions' || t === 'skill_stage_log' || (IMMUTABLE_FIELDS[t] ?? []).some((f) => canonicalJson(local[f] ?? null) !== canonicalJson(b[f] ?? null));
        action = mode === 'replace' && !immutableDiff ? 'replace' : 'conflict';
      }
      if (action === 'conflict' || action === 'parent-conflict') blocked.add(b.id);
      steps.push({ table: t, id: b.id, action, incoming: b, local });
    }
    if (mode === 'replace') {
      for (const local of (await repo.db.table(t).toArray()) as (BaseRow & Record<string, unknown>)[]) {
        if (!incomingIds.has(local.id) && !local.deleted_at) steps.push({ table: t, id: local.id, action: 'tombstone-missing', incoming: null, local });
      }
    }
  }
  return steps;
}

/**
 * Bring a row to a target content and deletion state with revisioned writes. When only the deletion
 * state differs (always the case for immutable program versions and skill history), the row is
 * undeleted or tombstoned instead of rewritten.
 */
async function applyTarget(repo: Repository, table: EntityTableName, local: BaseRow & Record<string, unknown>, target: Record<string, unknown>, targetDeleted: string | null, reason: string, extra: Record<string, unknown> = {}) {
  const ops = repo.internal;
  if (same(local, target)) {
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
  readonly changeCounter: number;
  readonly exportedAt: string;
  readonly incomplete: Manifest['incomplete'];
  readonly counts: Readonly<Record<string, Readonly<Partial<Record<Action, number>>>>>;
  readonly photos: number;
  readonly bytes: number;
};
const issued = new WeakMap<object, { profileId: string; dbName: string; bytes: Uint8Array; limits: ArchiveLimits }>();

/** Validate and describe a restore (read-only). Throws BackupInvalidError/ArchiveRejectedError if unsafe. */
export async function previewRestore(repo: Repository, bytes: Uint8Array, mode: RestoreMode = 'merge', limits: ArchiveLimits = DEFAULT_LIMITS): Promise<RestorePreview> {
  const parsed = await parseBackup(bytes, limits);
  // References must resolve within the backup or this database (A20).
  const result = await repo.db.transaction('r', repo.db.tables, async () => {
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
    const steps = await planRestore(repo, parsed, mode);
    const counts: Record<string, Partial<Record<Action, number>>> = {};
    for (const s of steps) (counts[s.table] ??= {})[s.action] = (counts[s.table]![s.action] ?? 0) + 1;
    return { counts, changeCounter: await repo.changeCounter() };
  });
  const preview: RestorePreview = {
    ok: true,
    profileId: repo.profileId,
    backupProfileId: parsed.manifest.profile_id,
    crossProfile: parsed.manifest.profile_id !== repo.profileId,
    mode,
    changeCounter: result.changeCounter,
    exportedAt: parsed.manifest.exported_at,
    incomplete: parsed.manifest.incomplete,
    counts: result.counts,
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
  const parsed = await parseBackup(origin.bytes, origin.limits); // re-validated outside the transaction
  // Safety copy of the current state (A22): kept on this device, or downloaded by the owner.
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
    const steps = await planRestore(repo, parsed, preview.mode);
    const touched: { table: EntityTableName; id: string; before: number | null; after: number }[] = [];
    const restoredFrom = (b: BaseRow) => ({ profile_id: b.profile_id, source: b.source, source_ref: b.source_ref, revision: b.revision, created_at: b.created_at });
    if (snapshotId) {
      const chunks = await putChunks(repo.db, `snapshot:${snapshotId}`, snap.bytes);
      await repo.db.restore_snapshots.add({ id: snapshotId, kind: 'pre-restore', restore_id: restoreId, created_at: now, sha256: snapSha256, byte_length: snap.bytes.length, chunks });
    }
    for (const s of steps) {
      ops.step(`restore:${s.action}`);
      const b = s.incoming;
      if (s.action === 'insert' && b) {
        const row = await ops.insert(s.table, { id: b.id, ...business(b), restored_from: restoredFrom(b) } as never, prov);
        touched.push({ table: s.table, id: s.id, before: null, after: row.revision });
        if (s.table === 'photo_meta' && parsed.photos.has(b.id) && !(await repo.db.photo_blobs.get(b.id))) await repo.db.photo_blobs.add({ id: b.id, ...parsed.photos.get(b.id)! });
      } else if ((s.action === 'replace' || s.action === 'tombstone-local') && s.local) {
        const row =
          s.action === 'tombstone-local'
            ? await ops.tombstone(s.table, s.id, s.local.revision, `restore ${restoreId}`)
            : await applyTarget(repo, s.table, s.local, b!, b!.deleted_at, `restore ${restoreId} (replace)`, { restored_from: restoredFrom(b!) });
        touched.push({ table: s.table, id: s.id, before: s.local.revision, after: row.revision });
        if (s.table === 'photo_meta' && b && parsed.photos.has(b.id) && !(await repo.db.photo_blobs.get(b.id))) await repo.db.photo_blobs.add({ id: b.id, ...parsed.photos.get(b.id)! });
      } else if (s.action === 'tombstone-missing' && s.local) {
        const row = await ops.tombstone(s.table, s.id, s.local.revision, `restore ${restoreId} (replace: not in backup)`);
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
        await repo.db.legacy_sources.add({ ...(r as LegacySourceRow), byte_length: bytes.length, chunks });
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
      details: { mode: preview.mode, backup_profile_id: preview.backupProfileId, cross_profile: preview.crossProfile, snapshot_id: snapshotId, snapshot_downloaded: !keepSnapshot, touched, counts },
    } satisfies LedgerRow);
    await ops.bump();
    return { restoreId, snapshotId, counts };
  });
}

// ------------------------------------------------------------------ undo restore (A22)

export type UndoRestorePlan = { restoreId: string; revert: number; keep: { table: string; id: string; reason: string }[]; createdAfter: number; snapshotAvailable: boolean };

export async function planUndoRestore(repo: Repository, restoreId: string): Promise<UndoRestorePlan> {
  const ledger = await repo.db.import_ledger.get(restoreId);
  if (!ledger || ledger.kind !== 'restore') throw new NotFoundError(`Restore ${restoreId} not found`);
  if (ledger.status !== 'complete') throw new ImmutableError(`Restore ${restoreId} is ${ledger.status}`);
  const touched = ledger.details.touched as { table: EntityTableName; id: string; before: number | null; after: number }[];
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
  return { restoreId, revert, keep, createdAfter, snapshotAvailable };
}

/**
 * Undo a restore without discarding later work: rows the restore touched return to their pre-restore
 * state only if nothing changed them since; rows created or changed afterwards are kept. A "redo"
 * snapshot of the current state is stored first.
 */
export async function undoRestore(repo: Repository, restoreId: string, opts: { snapshotBytes?: Uint8Array } = {}): Promise<UndoRestorePlan & { redoSnapshotId: string }> {
  const plan = await planUndoRestore(repo, restoreId);
  const ledger = (await repo.db.import_ledger.get(restoreId))!;
  const snapRow = ledger.details.snapshot_id ? await repo.db.restore_snapshots.get(ledger.details.snapshot_id as string) : undefined;
  const snapBytes = snapRow ? await snapshotBytes(repo, snapRow.id) : opts.snapshotBytes;
  if (!snapBytes) throw new NotFoundError('The pre-restore safety copy is not on this device. Provide the downloaded safety copy to undo.');
  const before = await parseBackup(snapBytes);
  const redo = await exportBackup(repo);
  const redoSha = await sha256Hex(redo.bytes);
  const ops = repo.internal;
  const redoSnapshotId = stableId(`redo:${restoreId}:${ops.now()}`);
  await ops.write(async () => {
    const chunks = await putChunks(repo.db, `snapshot:${redoSnapshotId}`, redo.bytes);
    await repo.db.restore_snapshots.add({ id: redoSnapshotId, kind: 'pre-undo', restore_id: restoreId, created_at: ops.now(), sha256: redoSha, byte_length: redo.bytes.length, chunks });
    const touched = ledger.details.touched as { table: EntityTableName; id: string; before: number | null; after: number }[];
    for (const t of [...touched].reverse()) {
      const cur = (await repo.db.table(t.table).get(t.id)) as BaseRow | undefined;
      if (!cur || cur.revision !== t.after) continue; // changed after the restore: kept (A22)
      const prior = before.rows[t.table]!.find((r) => r.id === t.id);
      if (!prior) await ops.tombstone(t.table, t.id, cur.revision, `undo restore ${restoreId}`);
      else await applyTarget(repo, t.table, cur as BaseRow & Record<string, unknown>, prior, prior.deleted_at, `undo restore ${restoreId}`, prior.restored_from !== undefined ? { restored_from: prior.restored_from } : {});
    }
    for (const c of await repo.db.import_conflicts.where('import_id').equals(restoreId).toArray()) if (c.status === 'open') await repo.db.import_conflicts.put({ ...c, status: 'discarded-by-undo' });
    await repo.db.import_ledger.put({ ...ledger, status: 'undone', updated_at: ops.now(), details: { ...ledger.details, redo_snapshot_id: redoSnapshotId } });
    await ops.bump();
  });
  return { ...plan, redoSnapshotId };
}

/** Bytes of a stored safety copy (to download, or to restore as "redo"). */
export async function snapshotBytes(repo: Repository, id: string): Promise<Uint8Array> {
  const s = await repo.db.restore_snapshots.get(id);
  if (!s) throw new NotFoundError(`Safety copy ${id} not found`);
  const bytes = await readChunks(repo.db, `snapshot:${id}`, s.chunks, s.byte_length);
  if ((await sha256Hex(bytes)) !== s.sha256) throw new PreviewIntegrityError('The stored safety copy does not match its checksum.');
  return bytes;
}
