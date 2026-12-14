import { Dexie, type EntityTable, type Table } from 'dexie';

// Local database (M2_PROPOSAL §1, ARCHITECTURE §4.1). One Dexie database per local profile.
// Schema changes are new `this.version(n)` declarations: additive, idempotent and tested with a fixture
// from the previous version. Every version records its number in meta 'schema', so an older app can
// recognise a newer database and stop (A23) instead of reading or writing it.

export const DB_VERSION = 3;

/** Columns every synchronizable row carries (DATABASE_SCHEMA §2). */
export type BaseRow = {
  id: string;
  profile_id: string;
  owner_id: null; // set server-side from auth.uid() in M3; never trusted from the client
  created_at: string;
  updated_at: string;
  revision: number;
  deleted_at: string | null;
  schema_version: number;
  source: 'manual' | 'program_import' | 'legacy_import' | 'restore' | 'system';
  source_ref: string | null;
};

export type ProgramRow = BaseRow & { key: string; name: string };
export type ExerciseRow = BaseRow & { program_id: string; key: string; name: string };
export type ProgramVersionRow = BaseRow & {
  program_id: string;
  program_key: string;
  content_sha256: string;
  effective_from: string;
  import_seq: number;
  format_version: 1;
  content: unknown; // validated `solo-virtus-program` content, immutable
};
export type SkillStageRow = BaseRow & { pathway_key: string; stage_key: string; program_version_id: string; recorded_at: string; note: string | null };
export type SessionRow = BaseRow & {
  local_date: string;
  status: 'planned' | 'completed';
  program_version_id: string | null; // null for legacy V1 sessions ("Prescription not recorded (V1)")
  prescription_snapshot: unknown; // frozen at creation, never rewritten; null for legacy sessions
  legacy?: { notes: string | null; override: number | null; equipment: 'gym' | 'home' | null; dumbbells: boolean | null } | null;
  legacy_hash?: string | null;
};

/** An entered value kept exactly as typed, plus its parsed number when the text is purely numeric. */
export type EntryValue = { text: string; value: number | null; unit: string | null; unit_source?: string };

// Schema v2 (M2b). Legacy rows carry `legacy_hash`: the SHA-256 of the incoming content at import time,
// so a repeated import of the same source is recognised even after the owner edited the row.
export type SessionExerciseRow = BaseRow & {
  session_id: string;
  order: number;
  legacy_name: string; // the original V1 exercise name, always preserved
  exercise_id: string | null; // set only for an approved, context-verified "same" alias
  related_exercise_id: string | null; // "related" alias: linked, never merged for PRs
  mapping: { alias: string | null; relation: 'same' | 'related' | null; status: 'mapped' | 'related' | 'unmapped' | 'ambiguous' | 'program-missing'; context: unknown } | null;
  legacy_hash?: string | null;
};
export type SetRow = BaseRow & {
  session_exercise_id: string;
  set_number: number;
  kind: 'working' | 'warmup';
  side: 'both' | 'left' | 'right';
  load: EntryValue | null;
  reps: EntryValue | null;
  rir: EntryValue | null;
  done: boolean;
  legacy: boolean;
  legacy_hash?: string | null;
};
export type ActivityRow = BaseRow & {
  local_date: string;
  kind: 'run' | 'sport' | 'walk' | 'other';
  legacy_kind: string | null;
  duration_s: number | null;
  duration: EntryValue | null;
  distance_m: number | null;
  distance: EntryValue | null;
  avg_hr: EntryValue | null;
  effort: EntryValue | null;
  provenance: unknown;
  legacy_hash?: string | null;
};
export type MobilityCompletionRow = BaseRow & { local_date: string; routine_key: string | null; legacy_name: string | null; legacy_hash?: string | null };
export type MealLogRow = BaseRow & {
  local_date: string;
  name: string | null; // null = not recorded (never invented)
  calories: EntryValue | null;
  protein_g: EntryValue | null;
  legacy_estimate: boolean;
  legacy_hash?: string | null;
};
export type CheckinRow = BaseRow & {
  local_date: string;
  energy: EntryValue | null;
  soreness: EntryValue | null;
  demanding_sports: boolean | null;
  pain_or_illness_legacy: boolean | null;
  legacy_hash?: string | null;
};
export type RecoveryMetricRow = BaseRow & { local_date: string; metric: string; value: EntryValue; source_kind: 'manual'; legacy_hash?: string | null };
export type BodyweightRow = BaseRow & { local_date: string; weight: EntryValue; legacy_hash?: string | null };
export type PhotoMetaRow = BaseRow & {
  local_date: string | null;
  sha256: string;
  media_type: string;
  bytes: number;
  sync_mode: 'local';
  legacy_hash?: string | null;
};
export type ProfileRow = BaseRow & { legacy_targets: unknown; legacy_settings: unknown; legacy_hash?: string | null };
export type PreferencesRow = BaseRow & { values: Record<string, unknown> };

export type EntityTableName =
  | 'programs'
  | 'exercises'
  | 'program_versions'
  | 'skill_stage_log'
  | 'sessions'
  | 'session_exercises'
  | 'sets'
  | 'activities'
  | 'mobility_completions'
  | 'meal_logs'
  | 'checkins'
  | 'recovery_metrics'
  | 'bodyweights'
  | 'photo_meta'
  | 'profile'
  | 'preferences';
export const ENTITY_TABLES: readonly EntityTableName[] = [
  'programs',
  'exercises',
  'program_versions',
  'skill_stage_log',
  'sessions',
  'session_exercises',
  'sets',
  'activities',
  'mobility_completions',
  'meal_logs',
  'checkins',
  'recovery_metrics',
  'bodyweights',
  'photo_meta',
  'profile',
  'preferences',
];

// Local-only stores (never synced as rows).
export type PhotoBlobRow = { id: string; bytes: Uint8Array; media_type: string; sha256: string };
/** Exact source file; its bytes live in blob_chunks (owner `source:<id>`), see chunks.ts. */
export type LegacySourceRow = { id: string; sha256: string; byte_length: number; chunks: number; file_name: string; received_at: string };
export type BlobChunkRow = { id: string; owner: string; index: number; bytes: Uint8Array };
export type LedgerRow = {
  id: string;
  kind: 'v1-import' | 'restore';
  status: 'applying' | 'complete' | 'undoing' | 'undone' | 'failed';
  source_sha256: string;
  created_at: string;
  updated_at: string;
  cursor: number;
  total_chunks: number;
  details: Record<string, unknown>;
};
export type ConflictRow = {
  id: string;
  import_id: string;
  table: EntityTableName | 'photo_blobs';
  row_id: string;
  incoming: unknown;
  active: unknown;
  parent_conflict_id: string | null;
  status: 'open' | 'discarded-by-undo' | 'resolved';
  created_at: string;
};
/** Safety copy (a full backup archive); its bytes live in blob_chunks (owner `snapshot:<id>`). */
export type RestoreSnapshotRow = { id: string; kind: 'pre-restore' | 'pre-undo'; restore_id: string; created_at: string; sha256: string; byte_length: number; chunks: number };

export type MetaRow = { key: string; value: unknown };
export type OutboxRow = {
  seq?: number;
  op_id: string;
  profile_id: string;
  table: EntityTableName;
  row_id: string;
  op: 'upsert' | 'delete';
  base_revision: number | null;
  revision: number;
  payload: unknown;
  created_at: string;
  /** M3c: set by whole-record overwrites (restore Replace, restore undo) so sync sends a `replace`, not an `update`. */
  intent?: 'replace';
};
export type RevisionRow = { id: string; table: EntityTableName; row_id: string; revision: number; row: unknown; reason: string; recorded_at: string };

/** Schema v1 (M2a), kept for the upgrade fixture tests. */
export const SCHEMA_V1 = {
  meta: 'key',
  outbox: '++seq, &op_id, [table+row_id]',
  record_revisions: 'id, [table+row_id], recorded_at',
  programs: 'id, &key',
  exercises: 'id, &[program_id+key]',
  program_versions: 'id, program_id, &[program_id+content_sha256], effective_from',
  skill_stage_log: 'id, pathway_key, recorded_at',
  sessions: 'id, local_date, status',
} as const;

/** Schema v2 (M2b): only additions. Existing stores and indexes are unchanged. */
export const SCHEMA_V2_ADDITIONS = {
  session_exercises: 'id, session_id, legacy_name, exercise_id',
  sets: 'id, session_exercise_id',
  activities: 'id, local_date, kind',
  mobility_completions: 'id, local_date',
  meal_logs: 'id, local_date',
  checkins: 'id, local_date',
  recovery_metrics: 'id, local_date, metric',
  bodyweights: 'id, local_date',
  photo_meta: 'id, local_date, sha256',
  profile: 'id',
  preferences: 'id',
  photo_blobs: 'id, sha256',
  legacy_sources: 'id, sha256',
  import_ledger: 'id, kind, status, source_sha256',
  import_conflicts: 'id, import_id, [table+row_id], status',
  restore_snapshots: 'id, restore_id, created_at',
  blob_chunks: 'id, owner',
} as const;
export const SCHEMA_V2 = { ...SCHEMA_V1, ...SCHEMA_V2_ADDITIONS } as const;

/** Schema v3 (M3c-1, M3C_PLAN §3): synchronization stores only. Entity stores, the outbox and their indexes are unchanged.
 *  All of them are device-specific: never exported as rows, never restored (A44). */
export const SCHEMA_V3_ADDITIONS = {
  sync_state: 'key',
  server_meta: '[table+row_id]',
  sync_inflight: 'op_id, [table+row_id], order',
  sync_snapshot: '[init_id+table+row_id]', // M3c-2 (A40); created now so the schema changes once
  sync_conflicts: 'id, [table+row_id], status',
  sync_deferred: '[table+row_id], reason',
  sync_failed: 'op_id, [table+row_id]',
} as const;
export const SCHEMA_V3 = { ...SCHEMA_V2, ...SCHEMA_V3_ADDITIONS } as const;
export const SYNC_TABLES = Object.keys(SCHEMA_V3_ADDITIONS) as (keyof typeof SCHEMA_V3_ADDITIONS)[];

/** Server knowledge of one record (A41, AUTH-17 §3):
 *  - `known`: highest server revision this device has heard of. Never decreases. Never used as a compare-and-set base.
 *  - `base`: the server revision the local copy (before any pending local edits) is based on. Pending edits are sent
 *    against THIS revision, so a newer concurrent server edit is detected as a conflict instead of being overwritten.
 *  - `applied` / `applied_sha256`: the latest server revision whose content is applied locally, and its content hash.
 *    An acknowledgement of a merged write (`update`/`delete`) never advances it, so the pull still applies the merge.
 *  - `base_deleted`: whether the server copy at `base` is a tombstone. `server_profile_id`: the record's profile_id
 *    on the server (provenance; kept as first written, so updates never try to change it). */
export type ServerMetaRow = {
  table: EntityTableName;
  row_id: string;
  known: number;
  base: number;
  base_deleted: boolean;
  applied: number;
  applied_sha256: string | null;
  server_profile_id: string;
};
export type SyncOp = 'insert' | 'update' | 'delete' | 'undelete' | 'replace';
/** An immutable push envelope (A27): resent byte-identical until settled. */
export type InflightRow = {
  op_id: string;
  table: EntityTableName;
  row_id: string;
  op: SyncOp;
  base_revision: number | null;
  payload: Record<string, unknown>;
  payload_hash: string;
  local_revision: number;
  covers_seq: number;
  order: number;
  profile_id: string;
  user_id: string;
  sync_gen: number;
  created_at: string;
};
export type ServerRow = { revision: number; deleted: boolean; data: Record<string, unknown> };
export type SyncConflictRow = {
  id: string;
  table: EntityTableName;
  row_id: string;
  reason: string;
  envelope: InflightRow | null; // null for conflicts detected on pull (protected deletes)
  server: ServerRow | null;
  local_at_conflict: unknown;
  status: 'open' | 'resolved' | 'superseded';
  resolution: string | null;
  created_at: string;
  resolved_at: string | null;
};
export type SyncDeferredRow = {
  table: EntityTableName;
  row_id: string;
  revision: number;
  deleted: boolean;
  data: Record<string, unknown>;
  reason: 'pending_local' | 'parent_missing' | 'parent_deleted' | 'has_live_children' | 'duplicate_key';
  first_seen_round: number;
  updated_at: string;
};
export type SyncFailedRow = { op_id: string; table: EntityTableName; row_id: string; envelope: InflightRow; reason: string; created_at: string };
export type SyncStateRow = { key: string; value: unknown };

export class SvDb extends Dexie {
  meta!: Table<MetaRow, string>;
  outbox!: Table<OutboxRow, number>;
  record_revisions!: EntityTable<RevisionRow, 'id'>;
  programs!: EntityTable<ProgramRow, 'id'>;
  exercises!: EntityTable<ExerciseRow, 'id'>;
  program_versions!: EntityTable<ProgramVersionRow, 'id'>;
  skill_stage_log!: EntityTable<SkillStageRow, 'id'>;
  sessions!: EntityTable<SessionRow, 'id'>;
  session_exercises!: EntityTable<SessionExerciseRow, 'id'>;
  sets!: EntityTable<SetRow, 'id'>;
  activities!: EntityTable<ActivityRow, 'id'>;
  mobility_completions!: EntityTable<MobilityCompletionRow, 'id'>;
  meal_logs!: EntityTable<MealLogRow, 'id'>;
  checkins!: EntityTable<CheckinRow, 'id'>;
  recovery_metrics!: EntityTable<RecoveryMetricRow, 'id'>;
  bodyweights!: EntityTable<BodyweightRow, 'id'>;
  photo_meta!: EntityTable<PhotoMetaRow, 'id'>;
  profile!: EntityTable<ProfileRow, 'id'>;
  preferences!: EntityTable<PreferencesRow, 'id'>;
  photo_blobs!: EntityTable<PhotoBlobRow, 'id'>;
  legacy_sources!: EntityTable<LegacySourceRow, 'id'>;
  import_ledger!: EntityTable<LedgerRow, 'id'>;
  import_conflicts!: EntityTable<ConflictRow, 'id'>;
  restore_snapshots!: EntityTable<RestoreSnapshotRow, 'id'>;
  blob_chunks!: EntityTable<BlobChunkRow, 'id'>;
  sync_state!: Table<SyncStateRow, string>;
  server_meta!: Table<ServerMetaRow, [string, string]>;
  sync_inflight!: EntityTable<InflightRow, 'op_id'>;
  sync_snapshot!: Table<Record<string, unknown>, [string, string, string]>;
  sync_conflicts!: EntityTable<SyncConflictRow, 'id'>;
  sync_deferred!: Table<SyncDeferredRow, [string, string]>;
  sync_failed!: EntityTable<SyncFailedRow, 'op_id'>;

  constructor(name: string) {
    super(name);
    this.version(1).stores(SCHEMA_V1);
    // v2 (M2b): additive stores only; existing rows are untouched. The upgrade just records the version.
    this.version(2)
      .stores(SCHEMA_V2_ADDITIONS)
      .upgrade(async (tx) => {
        await tx.table('meta').put({ key: 'schema', value: 2 });
      });
    // v3 (M3c-1): additive synchronization stores; nothing existing changes.
    this.version(3)
      .stores(SCHEMA_V3_ADDITIONS)
      .upgrade(async (tx) => {
        await tx.table('meta').put({ key: 'schema', value: 3 });
      });
    this.on('populate', (tx) => {
      void tx.table('meta').add({ key: 'schema', value: DB_VERSION });
      void tx.table('meta').add({ key: 'change_counter', value: 0 });
    });
  }
}

/** Local stores that are never synced as rows (bookkeeping, blobs, sources). */
export const LOCAL_TABLES = ['photo_blobs', 'legacy_sources', 'import_ledger', 'import_conflicts', 'restore_snapshots', 'blob_chunks'] as const;

export type OpenResult<D extends Dexie = SvDb> =
  | { status: 'ready'; db: D }
  | { status: 'update-required'; found: number; supported: number }
  | { status: 'blocked' }
  | { status: 'error'; error: unknown };

export type OpenOptions<D extends Dexie> = {
  /** Called when another tab upgrades the database: this connection is closed at once. */
  onClosedByOtherTab?: () => void;
  /** For tests: a database class with a different schema version. */
  create?: (name: string) => D;
  supportedVersion?: number;
};

export class SchemaMetadataError extends Error {
  override name = 'SchemaMetadataError';
}

/**
 * Open a profile database and report its state (A23, review F6). Never deletes, resets, downgrades or
 * overwrites a database. Every failure path closes the connection it opened:
 * - written by a newer app → `update-required` (closed again without reading or writing records);
 * - an upgrade blocked by an older connection in another tab → `blocked`;
 * - missing, malformed or unreadable schema metadata, or any other failure → `error`;
 * - a `versionchange` from another tab later closes this connection and calls `onClosedByOtherTab`.
 */
export async function openProfileDb<D extends Dexie = SvDb>(name: string, opts: OpenOptions<D> = {}): Promise<OpenResult<D>> {
  const db = opts.create ? opts.create(name) : (new SvDb(name) as unknown as D);
  const supported = opts.supportedVersion ?? DB_VERSION;
  let blocked = false;
  db.on('versionchange', () => {
    db.close();
    opts.onClosedByOtherTab?.();
    return false;
  });
  const blockedSignal = new Promise<'blocked'>((resolve) =>
    db.on('blocked', () => {
      blocked = true;
      resolve('blocked');
    }),
  );
  try {
    const first = await Promise.race([db.open().then(() => 'open' as const), blockedSignal]);
    if (first === 'blocked') {
      db.close();
      return { status: 'blocked' };
    }
    const meta = await db.table('meta').get('schema');
    const found = (meta as MetaRow | undefined)?.value;
    if (meta === undefined) throw new SchemaMetadataError('Schema metadata is missing; the database was not changed.');
    if (typeof found !== 'number' || !Number.isInteger(found) || found < 1) throw new SchemaMetadataError(`Schema metadata is malformed (${JSON.stringify(found)}); the database was not changed.`);
    if (found > supported) {
      db.close();
      return { status: 'update-required', found, supported };
    }
    if (found < db.verno) throw new SchemaMetadataError(`Schema metadata (${found}) is older than the opened version (${db.verno}); the database was not changed.`);
    return { status: 'ready', db };
  } catch (error) {
    db.close();
    if (blocked) return { status: 'blocked' };
    if ((error as Error)?.name === 'VersionError') return { status: 'update-required', found: Number.NaN, supported };
    return { status: 'error', error };
  }
}
