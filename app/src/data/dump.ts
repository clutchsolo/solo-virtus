import { canonicalJson } from '../domain/canonical';
import type { SvDb } from './db';

/**
 * Logical dump of every store (rows sorted by primary key, canonical JSON). Tests compare dumps to prove
 * an aborted transaction changed nothing; physical IndexedDB bytes are never compared.
 */
export async function logicalDump(db: SvDb): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const table of db.tables) {
    const rows = await table.toArray();
    const keyOf = (r: unknown) => canonicalJson(table.schema.primKey.keyPath ? (Array.isArray(table.schema.primKey.keyPath) ? table.schema.primKey.keyPath.map((k) => (r as Record<string, unknown>)[k]) : (r as Record<string, unknown>)[table.schema.primKey.keyPath]) : null);
    out[table.name] = canonicalJson(rows.map((r) => [keyOf(r), r]).sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)));
  }
  return out;
}
