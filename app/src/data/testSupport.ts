// Test helpers for src/data tests (not imported by app code, so never bundled).
import { openProfileDb, type BaseRow, type EntityTableName, type SvDb } from './db';
import { newId } from './ids';
import { Repository, type StepHook } from './repo';

/** A fresh, correctly named profile database and its repository. */
export async function freshProfileDb(onStep?: StepHook): Promise<{ db: SvDb; repo: Repository; profileId: string; name: string }> {
  const profileId = newId();
  const name = `sv2-p-${profileId}`;
  const r = await openProfileDb(name);
  if (r.status !== 'ready') throw new Error(r.status);
  return { db: r.db, repo: new Repository(r.db, profileId, onStep ? { onStep } : {}), profileId, name };
}

/** Insert a row through the validated low-level path (one transaction, full bookkeeping). */
export function seed<T extends BaseRow>(repo: Repository, table: EntityTableName, fields: Record<string, unknown>): Promise<T> {
  return repo.internal.write(async () => {
    const row = await repo.internal.insert<T>(table, fields as never, { source: 'manual' });
    await repo.internal.bump();
    return row;
  });
}
