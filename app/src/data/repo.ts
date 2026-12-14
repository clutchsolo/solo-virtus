import type { Transaction } from 'dexie';
import { type BaseRow, type EntityTableName, type SvDb } from './db';
import { ConflictError, ImmutableError, NotFoundError, ProfileMismatchError, classifyStorageError } from './errors';
import { newId } from './ids';

// The only write path to the local database (M2_PROPOSAL §1.7, review F5).
// Public methods (get, list, update, remove) enforce per-table rules, so ordinary calls cannot change keys,
// relationships, immutable versions, snapshots or append-only history. Creating rows and other low-level
// steps live on `repo.internal` and are used only by validated domain operations in `src/data/`
// (ESLint forbids `.internal` elsewhere). Each logical write is one transaction covering the row, its
// prior version (record_revisions), an outbox op for M3 sync and the change counter: all or nothing.
// Updates and deletes are compare-and-set on `revision`; deletes are tombstones, never hard deletes.

export const SCHEMA_VERSION = 1;
export const SYSTEM_FIELDS = ['id', 'profile_id', 'owner_id', 'created_at', 'updated_at', 'revision', 'deleted_at', 'schema_version', 'source', 'source_ref'] as const;

/** What ordinary (public) calls may do to each table. Everything else needs a domain operation. */
export const TABLE_RULES: Record<EntityTableName, { update: readonly string[]; remove: boolean }> = {
  programs: { update: ['name'], remove: true }, // key is the stable identity
  exercises: { update: ['name'], remove: true }, // key and program_id are stable
  program_versions: { update: [], remove: false }, // immutable
  skill_stage_log: { update: [], remove: false }, // append-only history
  sessions: { update: ['notes'], remove: true }, // the prescription snapshot is frozen
  session_exercises: { update: [], remove: true }, // legacy name and mapping provenance are kept as imported
  sets: { update: ['done'], remove: true },
  activities: { update: [], remove: true },
  mobility_completions: { update: [], remove: true },
  meal_logs: { update: ['name'], remove: true },
  checkins: { update: [], remove: true },
  recovery_metrics: { update: [], remove: true },
  bodyweights: { update: [], remove: true },
  photo_meta: { update: [], remove: true }, // the photo bytes themselves are never modified
  profile: { update: [], remove: false },
  preferences: { update: ['values'], remove: false },
};

/** Parent references checked inside the write transaction (must exist and not be deleted). */
export const PARENTS: Partial<Record<EntityTableName, { field: string; table: EntityTableName; nullable?: boolean }[]>> = {
  exercises: [{ field: 'program_id', table: 'programs' }],
  program_versions: [{ field: 'program_id', table: 'programs' }],
  sessions: [{ field: 'program_version_id', table: 'program_versions', nullable: true }],
  skill_stage_log: [{ field: 'program_version_id', table: 'program_versions' }],
  session_exercises: [{ field: 'session_id', table: 'sessions' }],
  sets: [{ field: 'session_exercise_id', table: 'session_exercises' }],
};

export type Provenance = { source: BaseRow['source']; source_ref?: string | null };
/** Test hook: called at each logical step inside a transaction; throwing aborts the whole write. */
export type StepHook = (step: string) => void;
/** Checked before every write transaction (M3b, A35): throws when the profile has been locked meanwhile. The
 *  registry is a separate database, so a write that already started finishes; every later write is refused. */
export type WriteGuard = () => Promise<void>;
type Fields<T> = Omit<T, keyof BaseRow>;

const validName = (v: unknown) => typeof v === 'string' && v.trim().length > 0 && v.length <= 120;

export class Repository {
  readonly internal: InternalOps;

  constructor(
    readonly db: SvDb,
    readonly profileId: string,
    opts: { now?: () => Date; onStep?: StepHook; guard?: WriteGuard } = {},
  ) {
    // A repository can only write the database that belongs to its profile.
    if (db.name !== `sv2-p-${profileId}`) throw new ProfileMismatchError(db.name, profileId);
    this.internal = new InternalOps(this, opts);
  }

  async changeCounter(): Promise<number> {
    return Number((await this.db.meta.get('change_counter'))?.value ?? 0);
  }

  async get<T extends BaseRow>(table: EntityTableName, id: string): Promise<T | undefined> {
    return (await this.db.table(table).get(id)) as T | undefined;
  }

  /** Live (not tombstoned) rows. */
  async list<T extends BaseRow>(table: EntityTableName): Promise<T[]> {
    return ((await this.db.table(table).toArray()) as T[]).filter((r) => !r.deleted_at);
  }

  /** Compare-and-set update of the fields the table allows (e.g. a display name). */
  async update<T extends BaseRow>(table: EntityTableName, id: string, expectedRevision: number, changes: Partial<Fields<T>>, reason: string): Promise<T> {
    const allowed = TABLE_RULES[table].update;
    for (const f of Object.keys(changes)) {
      if (!allowed.includes(f)) throw new ImmutableError(`${table}.${f} cannot be changed here${allowed.length ? ` (editable: ${allowed.join(', ')})` : ''}`);
    }
    if ('name' in changes && !validName((changes as { name?: unknown }).name)) throw new RangeError('Name must be 1–120 characters');
    return this.internal.write(async () => {
      const row = await this.internal.patch<T>(table, id, expectedRevision, changes, reason);
      await this.internal.bump();
      return row;
    });
  }

  /** Tombstone a row (compare-and-set). Tombstones are kept so sync can never resurrect the row (A24). */
  async remove(table: EntityTableName, id: string, expectedRevision: number, reason: string): Promise<BaseRow> {
    if (!TABLE_RULES[table].remove) throw new ImmutableError(`${table} rows cannot be deleted (immutable or append-only)`);
    return this.internal.write(async () => {
      const row = await this.internal.tombstone(table, id, expectedRevision, reason);
      await this.internal.bump();
      return row;
    });
  }
}

/** Low-level steps for validated domain operations in `src/data/` only. Always run inside `write`. */
export class InternalOps {
  constructor(
    private readonly repo: Repository,
    private readonly opts: { now?: () => Date; onStep?: StepHook; guard?: WriteGuard },
  ) {}

  now = () => (this.opts.now?.() ?? new Date()).toISOString();
  step = (name: string) => this.opts.onStep?.(name);

  /** One read-write transaction over every entity and bookkeeping table. */
  async write<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
    await this.opts.guard?.();
    try {
      return await this.repo.db.transaction('rw', this.repo.db.tables, fn);
    } catch (e) {
      throw classifyStorageError(e);
    }
  }

  async bump(): Promise<void> {
    this.step('counter');
    const n = Number((await this.repo.db.meta.get('change_counter'))?.value ?? 0);
    await this.repo.db.meta.put({ key: 'change_counter', value: n + 1 });
  }

  async enqueue(table: EntityTableName, row: BaseRow, op: 'upsert' | 'delete', baseRevision: number | null, intent?: 'replace'): Promise<void> {
    this.step('outbox');
    await this.repo.db.outbox.add({
      ...(intent ? { intent } : {}),
      op_id: newId(),
      profile_id: this.repo.profileId,
      table,
      row_id: row.id,
      op,
      base_revision: baseRevision,
      revision: row.revision,
      payload: row,
      created_at: this.now(),
    });
  }

  private async checkParents(table: EntityTableName, row: Record<string, unknown>): Promise<void> {
    for (const { field, table: parentTable, nullable } of PARENTS[table] ?? []) {
      if (nullable && (row[field] === null || row[field] === undefined)) continue;
      const parent = (await this.repo.db.table(parentTable).get(row[field] as string)) as BaseRow | undefined;
      if (!parent) throw new NotFoundError(`${table}.${field} points to a missing ${parentTable} row`);
      if (parent.deleted_at) throw new ImmutableError(`${table}.${field} points to a deleted ${parentTable} row; restore it first`);
      if (parent.profile_id !== this.repo.profileId) throw new ProfileMismatchError(parentTable, this.repo.profileId);
    }
  }

  /** Insert a new row with full provenance, after checking its parents. */
  async insert<T extends BaseRow>(table: EntityTableName, fields: Fields<T> & { id?: string }, prov: Provenance): Promise<T> {
    for (const f of SYSTEM_FIELDS) if (f !== 'id' && f in fields) throw new ImmutableError(`${f} is maintained by the repository`);
    await this.checkParents(table, fields as Record<string, unknown>);
    const now = this.now();
    const row = {
      ...fields,
      id: fields.id ?? newId(),
      profile_id: this.repo.profileId,
      owner_id: null,
      created_at: now,
      updated_at: now,
      revision: 1,
      deleted_at: null,
      schema_version: SCHEMA_VERSION,
      source: prov.source,
      source_ref: prov.source_ref ?? null,
    } as unknown as T;
    this.step('row');
    await this.repo.db.table(table).add(row);
    await this.enqueue(table, row, 'upsert', null);
    return row;
  }

  private async current<T extends BaseRow>(table: EntityTableName, id: string, expectedRevision: number): Promise<T> {
    this.step('read');
    const row = (await this.repo.db.table(table).get(id)) as T | undefined;
    if (!row) throw new NotFoundError(`${table} ${id} not found`);
    if (row.profile_id !== this.repo.profileId) throw new ProfileMismatchError(table, this.repo.profileId);
    if (row.revision !== expectedRevision) throw new ConflictError(table, id, expectedRevision, row.revision);
    return row;
  }

  private async history(table: EntityTableName, row: BaseRow, reason: string): Promise<void> {
    this.step('history');
    await this.repo.db.record_revisions.add({ id: newId(), table, row_id: row.id, revision: row.revision, row, reason, recorded_at: this.now() });
  }

  /** Compare-and-set update of non-key fields. Immutable tables and append-only history are refused. */
  async patch<T extends BaseRow>(table: EntityTableName, id: string, expectedRevision: number, changes: Partial<Fields<T>>, reason: string): Promise<T> {
    if (table === 'program_versions' || table === 'skill_stage_log') throw new ImmutableError(`${table} rows cannot be changed`);
    const KEYS: Partial<Record<EntityTableName, string[]>> = { programs: ['key'], exercises: ['key', 'program_id'], sessions: ['prescription_snapshot', 'program_version_id', 'local_date'] };
    for (const f of [...SYSTEM_FIELDS, ...(KEYS[table] ?? [])]) if (f in changes) throw new ImmutableError(`${table}.${f} cannot be changed`);
    const current = await this.current<T>(table, id, expectedRevision);
    if (current.deleted_at) throw new ImmutableError(`${table} ${id} is deleted; restore it first`);
    await this.history(table, current, reason);
    const next = { ...current, ...changes, revision: current.revision + 1, updated_at: this.now() } as T;
    this.step('row');
    await this.repo.db.table(table).put(next);
    await this.enqueue(table, next, 'upsert', current.revision);
    return next;
  }

  async tombstone(table: EntityTableName, id: string, expectedRevision: number, reason: string): Promise<BaseRow> {
    const current = await this.current<BaseRow>(table, id, expectedRevision);
    if (current.deleted_at) return current;
    await this.history(table, current, reason);
    const now = this.now();
    const next = { ...current, deleted_at: now, updated_at: now, revision: current.revision + 1 };
    this.step('row');
    await this.repo.db.table(table).put(next);
    await this.enqueue(table, next, 'delete', current.revision);
    return next;
  }

  /**
   * Revisioned overwrite of a row's content (restore Replace mode and restore undo only). The prior
   * version goes to record_revisions; identity, ownership and provenance fields of the row are kept.
   * Immutable tables are refused here; callers quarantine such differences instead.
   */
  async replace<T extends BaseRow>(table: EntityTableName, id: string, expectedRevision: number, fields: Record<string, unknown>, deletedAt: string | null, reason: string): Promise<T> {
    if (table === 'program_versions' || table === 'skill_stage_log') throw new ImmutableError(`${table} rows cannot be overwritten`);
    for (const f of SYSTEM_FIELDS) if (f in fields) throw new ImmutableError(`${f} is maintained by the repository`);
    const current = await this.current<T>(table, id, expectedRevision);
    await this.history(table, current, reason);
    const { id: _id, profile_id, owner_id, created_at, schema_version, source, source_ref } = current;
    void _id;
    const next = { id, profile_id, owner_id, created_at, schema_version, source, source_ref, ...fields, deleted_at: deletedAt, revision: current.revision + 1, updated_at: this.now() } as unknown as T;
    this.step('row');
    await this.repo.db.table(table).put(next);
    await this.enqueue(table, next, deletedAt ? 'delete' : 'upsert', current.revision, 'replace');
    return next;
  }

  /**
   * Insert a row that is already deleted (a tombstone carried over from a backup), so the deletion is
   * remembered for future sync even when the record never existed here. No parent check: a tombstone
   * makes no live reference. Outbox op: delete.
   */
  async insertTombstone<T extends BaseRow>(table: EntityTableName, fields: Record<string, unknown> & { id: string }, deletedAt: string, prov: Provenance): Promise<T> {
    for (const f of SYSTEM_FIELDS) if (f !== 'id' && f in fields) throw new ImmutableError(`${f} is maintained by the repository`);
    const now = this.now();
    const row = { ...fields, profile_id: this.repo.profileId, owner_id: null, created_at: now, updated_at: now, revision: 1, deleted_at: deletedAt, schema_version: SCHEMA_VERSION, source: prov.source, source_ref: prov.source_ref ?? null } as unknown as T;
    this.step('row');
    await this.repo.db.table(table).add(row);
    await this.enqueue(table, row, 'delete', null);
    return row;
  }

  /**
   * Apply a record received from the server (M3c sync only): the prior version goes to record_revisions, the local
   * revision increases, the change counter rises (so open previews become stale) and NO outbox entry is written.
   * The caller has already checked parents, children and unique keys and holds the sync commit guard.
   */
  async applyRemote(table: EntityTableName, content: Record<string, unknown>, reason: string): Promise<BaseRow> {
    const id = content.id as string;
    const current = (await this.repo.db.table(table).get(id)) as BaseRow | undefined;
    if (current && current.profile_id !== this.repo.profileId) throw new ProfileMismatchError(table, this.repo.profileId);
    if (current) await this.history(table, current, reason);
    const next = { ...content, id, profile_id: this.repo.profileId, owner_id: null, revision: (current?.revision ?? 0) + 1 } as BaseRow;
    this.step('row');
    await this.repo.db.table(table).put(next);
    await this.bump();
    return next;
  }

  /** Live rows (in any table) whose parent reference points at `table`/`id`. Uses indexes where they exist. */
  async liveChildren(table: EntityTableName, id: string): Promise<{ table: EntityTableName; id: string }[]> {
    const out: { table: EntityTableName; id: string }[] = [];
    for (const [child, rels] of Object.entries(PARENTS) as [EntityTableName, { field: string; table: EntityTableName }[]][]) {
      for (const rel of rels) {
        if (rel.table !== table) continue;
        const t = this.repo.db.table(child);
        const indexed = t.schema.indexes.some((i) => i.name === rel.field);
        const rows = (indexed ? await t.where(rel.field).equals(id).toArray() : (await t.toArray()).filter((r: Record<string, unknown>) => r[rel.field] === id)) as BaseRow[];
        for (const r of rows) if (!r.deleted_at) out.push({ table: child, id: r.id });
      }
    }
    return out;
  }

  /** Explicit owner-confirmed restore of a tombstoned row; history keeps the tombstone. */
  async restore<T extends BaseRow>(table: EntityTableName, id: string, expectedRevision: number, changes: Partial<Fields<T>>, reason: string): Promise<T> {
    const current = await this.current<T>(table, id, expectedRevision);
    if (!current.deleted_at) throw new ImmutableError(`${table} ${id} is not deleted`);
    await this.history(table, current, reason);
    const next = { ...current, ...changes, deleted_at: null, revision: current.revision + 1, updated_at: this.now() } as T;
    this.step('row');
    await this.repo.db.table(table).put(next);
    await this.enqueue(table, next, 'upsert', current.revision);
    return next;
  }
}
