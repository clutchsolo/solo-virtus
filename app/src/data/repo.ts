import type { Transaction } from 'dexie';
import type { BaseRow, EntityTableName, SvDb } from './db';
import { ConflictError, ImmutableError, NotFoundError, classifyStorageError } from './errors';
import { newId } from './ids';

// The only write path to the local database (M2_PROPOSAL §1.7). Each logical write is one transaction
// covering the row, its prior version (record_revisions), an outbox op for M3 sync and the change counter,
// so it commits completely or not at all. No non-IndexedDB awaits happen inside a transaction.
// Updates and deletes are compare-and-set on `revision`; deletes are tombstones, never hard deletes.

export const SCHEMA_VERSION = 1;
const IMMUTABLE_TABLES: readonly EntityTableName[] = ['program_versions'];
const IMMUTABLE_FIELDS: Partial<Record<EntityTableName, readonly string[]>> = {
  sessions: ['prescription_snapshot', 'program_version_id', 'local_date'],
};
const SYSTEM_FIELDS = ['id', 'profile_id', 'owner_id', 'created_at', 'updated_at', 'revision', 'deleted_at', 'schema_version', 'source', 'source_ref'] as const;

export type Provenance = { source: BaseRow['source']; source_ref?: string | null };
/** Test hook: called at each logical step inside a transaction; throwing aborts the whole write. */
export type StepHook = (step: string) => void;
type Fields<T> = Omit<T, keyof BaseRow>;

export class Repository {
  constructor(
    readonly db: SvDb,
    readonly profileId: string,
    private readonly opts: { now?: () => Date; onStep?: StepHook } = {},
  ) {}

  now = () => (this.opts.now?.() ?? new Date()).toISOString();
  step = (name: string) => this.opts.onStep?.(name);

  /** Run a read-write transaction over the given tables plus the bookkeeping tables. */
  async write<T>(tables: readonly EntityTableName[], fn: (tx: Transaction) => Promise<T>): Promise<T> {
    try {
      return await this.db.transaction('rw', [...tables, 'meta', 'outbox', 'record_revisions'], fn);
    } catch (e) {
      throw classifyStorageError(e);
    }
  }

  async changeCounter(): Promise<number> {
    return Number((await this.db.meta.get('change_counter'))?.value ?? 0);
  }

  /** Inside a transaction: bump the change counter (used to detect stale previews, A21). */
  async bump(): Promise<void> {
    this.step('counter');
    const n = Number((await this.db.meta.get('change_counter'))?.value ?? 0);
    await this.db.meta.put({ key: 'change_counter', value: n + 1 });
  }

  /** Inside a transaction: record an outbox op for M3 sync (not sent in M2). */
  async enqueue(table: EntityTableName, row: BaseRow, op: 'upsert' | 'delete', baseRevision: number | null): Promise<void> {
    this.step('outbox');
    await this.db.outbox.add({
      op_id: newId(),
      profile_id: this.profileId,
      table,
      row_id: row.id,
      op,
      base_revision: baseRevision,
      revision: row.revision,
      payload: row,
      created_at: this.now(),
    });
  }

  /** Inside a transaction: insert a new row with full provenance. */
  async insert<T extends BaseRow>(table: EntityTableName, fields: Fields<T> & { id?: string }, prov: Provenance): Promise<T> {
    const now = this.now();
    const row = {
      ...fields,
      id: fields.id ?? newId(),
      profile_id: this.profileId,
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
    await this.db.table(table).add(row);
    await this.enqueue(table, row, 'upsert', null);
    return row;
  }

  async create<T extends BaseRow>(table: EntityTableName, fields: Fields<T> & { id?: string }, prov: Provenance): Promise<T> {
    return this.write([table], async () => {
      const row = await this.insert<T>(table, fields, prov);
      await this.bump();
      return row;
    });
  }

  /** Inside a transaction: compare-and-set update; the prior version goes to record_revisions. */
  async patch<T extends BaseRow>(table: EntityTableName, id: string, expectedRevision: number, changes: Partial<Fields<T>>, reason: string): Promise<T> {
    if (IMMUTABLE_TABLES.includes(table)) throw new ImmutableError(`${table} rows are immutable; import a new version instead`);
    for (const f of IMMUTABLE_FIELDS[table] ?? []) if (f in changes) throw new ImmutableError(`${table}.${f} cannot be changed`);
    for (const f of SYSTEM_FIELDS) if (f in changes) throw new ImmutableError(`${f} is maintained by the repository`);
    this.step('read');
    const current = (await this.db.table(table).get(id)) as T | undefined;
    if (!current) throw new NotFoundError(`${table} ${id} not found`);
    if (current.revision !== expectedRevision) throw new ConflictError(table, id, expectedRevision, current.revision);
    if (current.deleted_at) throw new ImmutableError(`${table} ${id} is deleted`);
    await this.saveRevision(table, current, reason);
    const next = { ...current, ...changes, revision: current.revision + 1, updated_at: this.now() } as T;
    this.step('row');
    await this.db.table(table).put(next);
    await this.enqueue(table, next, 'upsert', current.revision);
    return next;
  }

  async update<T extends BaseRow>(table: EntityTableName, id: string, expectedRevision: number, changes: Partial<Fields<T>>, reason: string): Promise<T> {
    return this.write([table], async () => {
      const row = await this.patch<T>(table, id, expectedRevision, changes, reason);
      await this.bump();
      return row;
    });
  }

  /** Tombstone a row (compare-and-set). Tombstones are kept so sync can never resurrect the row (A24). */
  async remove(table: EntityTableName, id: string, expectedRevision: number, reason: string): Promise<BaseRow> {
    if (IMMUTABLE_TABLES.includes(table)) throw new ImmutableError(`${table} rows are immutable`);
    return this.write([table], async () => {
      this.step('read');
      const current = (await this.db.table(table).get(id)) as BaseRow | undefined;
      if (!current) throw new NotFoundError(`${table} ${id} not found`);
      if (current.revision !== expectedRevision) throw new ConflictError(table, id, expectedRevision, current.revision);
      if (current.deleted_at) return current;
      await this.saveRevision(table, current, reason);
      const now = this.now();
      const next = { ...current, deleted_at: now, updated_at: now, revision: current.revision + 1 };
      this.step('row');
      await this.db.table(table).put(next);
      await this.enqueue(table, next, 'delete', current.revision);
      await this.bump();
      return next;
    });
  }

  private async saveRevision(table: EntityTableName, row: BaseRow, reason: string): Promise<void> {
    this.step('history');
    await this.db.record_revisions.add({ id: newId(), table, row_id: row.id, revision: row.revision, row, reason, recorded_at: this.now() });
  }

  async get<T extends BaseRow>(table: EntityTableName, id: string): Promise<T | undefined> {
    return (await this.db.table(table).get(id)) as T | undefined;
  }

  /** Live (not tombstoned) rows. */
  async list<T extends BaseRow>(table: EntityTableName): Promise<T[]> {
    return ((await this.db.table(table).toArray()) as T[]).filter((r) => !r.deleted_at);
  }
}
