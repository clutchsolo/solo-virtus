import 'fake-indexeddb/auto';
import type { BaseRow, EntityTableName } from '../src/data/db';
import { confirmLegacyImport, previewLegacyImport } from '../src/data/legacyImport';
import { confirmProgramImport, previewProgramImport } from '../src/data/programImport';
import { freshProfileDb } from '../src/data/testSupport';
import { syntheticProgram } from '../src/test/syntheticProgram';
import { SYNCED_TABLES } from '../src/test/serverSchemas';
import { syntheticAliases, toBytes, typicalV1Backup } from '../src/test/v1Fixtures';

// Realistic SYNTHETIC client rows, produced by the real M2 client code (program import + V1 import) in Node with
// an in-memory IndexedDB. Used for parity (every real row must be accepted) and for the Profile A storage
// measurement. No owner data is involved.

export type ClientRow = BaseRow & Record<string, unknown>;
export type TableRows = Partial<Record<EntityTableName, ClientRow[]>>;

export async function clientRows(opts: { days: number }): Promise<TableRows> {
  const { db, repo } = await freshProfileDb();
  const pp = await previewProgramImport(repo, JSON.stringify(syntheticProgram()));
  if (!pp.ok) throw new Error('synthetic program is invalid');
  await confirmProgramImport(repo, pp, { effectiveFrom: '2030-01-01' });
  const preview = await previewLegacyImport(repo, toBytes(typicalV1Backup({ days: opts.days, photos: 0 })), 'v1.json', JSON.stringify(syntheticAliases()));
  if (!preview.ok) throw new Error(preview.reason);
  await confirmLegacyImport(repo, preview);
  const out: TableRows = {};
  for (const t of SYNCED_TABLES) out[t] = (await db.table(t).toArray()) as ClientRow[];
  db.close();
  return out;
}

/** Rows in dependency order (parents first), as an initial upload would send them. */
export function inUploadOrder(rows: TableRows): { table: EntityTableName; row: ClientRow }[] {
  return SYNCED_TABLES.flatMap((t) => (rows[t] ?? []).map((row) => ({ table: t, row })));
}
