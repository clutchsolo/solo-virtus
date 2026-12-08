import { Dexie, type EntityTable, type Table } from 'dexie';

// Local database (M2_PROPOSAL §1, ARCHITECTURE §4.1). One Dexie database per local profile.
// Schema changes are new `this.version(n)` declarations: additive, idempotent and tested with a fixture
// from the previous version. Every version records its number in meta 'schema', so an older app can
// recognise a newer database and stop (A23) instead of reading or writing it.

export const DB_VERSION = 1;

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
  source: 'manual' | 'program_import' | 'system';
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
  status: 'planned';
  program_version_id: string;
  prescription_snapshot: unknown; // frozen at creation, never rewritten
};

export type EntityTableName = 'programs' | 'exercises' | 'program_versions' | 'skill_stage_log' | 'sessions';
export const ENTITY_TABLES: readonly EntityTableName[] = ['programs', 'exercises', 'program_versions', 'skill_stage_log', 'sessions'];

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
};
export type RevisionRow = { id: string; table: EntityTableName; row_id: string; revision: number; row: unknown; reason: string; recorded_at: string };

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

export class SvDb extends Dexie {
  meta!: Table<MetaRow, string>;
  outbox!: Table<OutboxRow, number>;
  record_revisions!: EntityTable<RevisionRow, 'id'>;
  programs!: EntityTable<ProgramRow, 'id'>;
  exercises!: EntityTable<ExerciseRow, 'id'>;
  program_versions!: EntityTable<ProgramVersionRow, 'id'>;
  skill_stage_log!: EntityTable<SkillStageRow, 'id'>;
  sessions!: EntityTable<SessionRow, 'id'>;

  constructor(name: string) {
    super(name);
    this.version(1).stores(SCHEMA_V1);
    this.on('populate', (tx) => {
      void tx.table('meta').add({ key: 'schema', value: 1 });
      void tx.table('meta').add({ key: 'change_counter', value: 0 });
    });
  }
}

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
