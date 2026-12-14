import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { ArchiveRejectedError, buildZip, readZipSafely } from '../domain/backup/archive';
import { canonicalJson, sha256Hex } from '../domain/canonical';
import { edgeCaseV1Backup, toBytes, typicalV1Backup } from '../test/v1Fixtures';
import { syntheticProgram } from '../test/syntheticProgram';
import { BackupInvalidError, NOT_ENCRYPTED_NOTICE, SnapshotSpaceError, confirmRestore, exportBackup, parseBackup, planUndoRestore, previewRestore, snapshotBytes, undoRestore, type Manifest } from './backup';
import { ENTITY_TABLES, type BaseRow, type SvDb } from './db';
import { logicalDump } from './dump';
import { ImmutableError, PreviewIntegrityError, ProfileMismatchError, StalePreviewError, StorageFullError } from './errors';
import { confirmLegacyImport, previewLegacyImport, sourceBytes } from './legacyImport';
import { confirmProgramImport, previewProgramImport } from './programImport';
import type { Repository } from './repo';
import { programId } from './ids';
import { freshProfileDb, seed } from './testSupport';

// M2-18…M2-24 with A20–A24: round trip, completeness, consistency under concurrent writes, tampering,
// Merge/Replace, stale previews, atomic failure, snapshot space, non-destructive undo, cross-profile.

const SKIP = new Set(['id', 'profile_id', 'owner_id', 'created_at', 'updated_at', 'revision', 'schema_version', 'source', 'source_ref', 'restored_from']);
/** Live business content per table, keyed by id (provenance and bookkeeping excluded). */
async function content(db: SvDb) {
  const out: Record<string, Record<string, string>> = {};
  for (const t of ENTITY_TABLES) {
    out[t] = {};
    for (const r of (await db.table(t).toArray()) as (BaseRow & Record<string, unknown>)[]) {
      if (r.deleted_at) continue;
      out[t]![r.id] = canonicalJson(Object.fromEntries(Object.entries(r).filter(([k]) => !SKIP.has(k))));
    }
  }
  return out;
}
async function populated() {
  const kit = await freshProfileDb();
  const pp = await previewProgramImport(kit.repo, JSON.stringify(syntheticProgram()));
  if (!pp.ok) throw new Error('program');
  await confirmProgramImport(kit.repo, pp, { effectiveFrom: '2030-01-01' });
  const lp = await previewLegacyImport(kit.repo, toBytes(typicalV1Backup({ days: 20, photos: 3, photoBytes: 500 })), 'v1.json');
  if (!lp.ok) throw new Error('legacy');
  await confirmLegacyImport(kit.repo, lp);
  return kit;
}
const restore = async (repo: Repository, bytes: Uint8Array, mode: 'merge' | 'replace' = 'merge', opts = {}) =>
  confirmRestore(repo, await previewRestore(repo, bytes, mode), { typedConfirmation: 'REPLACE', acceptOtherProfile: true, ...opts });

/** Re-zip a valid backup after editing its files; `fixSums` keeps the manifest checksums consistent. */
async function tamper(bytes: Uint8Array, edit: (files: Map<string, Uint8Array>, manifest: Manifest) => void, fixSums = false): Promise<Uint8Array> {
  const files = readZipSafely(bytes);
  const manifest = JSON.parse(new TextDecoder().decode(files.get('manifest.json')!)) as Manifest;
  files.delete('manifest.json');
  edit(files, manifest);
  if (fixSums) {
    for (const f of manifest.files) {
      const b = files.get(f.path);
      if (b) Object.assign(f, { sha256: await sha256Hex(b), bytes: b.length });
    }
  }
  return buildZip([{ path: 'manifest.json', bytes: new TextEncoder().encode(JSON.stringify(manifest)) }, ...[...files].map(([path, b]) => ({ path, bytes: b, store: path.startsWith('photos/') }))]);
}
const json = (files: Map<string, Uint8Array>, path: string) => JSON.parse(new TextDecoder().decode(files.get(path)!)) as Record<string, unknown>[];
const put = (files: Map<string, Uint8Array>, path: string, v: unknown) => files.set(path, new TextEncoder().encode(JSON.stringify(v)));

describe('export (M2-18, M2-22, M2-24, A21)', () => {
  it('round trip: export → restore into an empty profile reproduces every record and photo exactly', async () => {
    const src = await populated();
    const { bytes, manifest } = await exportBackup(src.repo);
    expect(manifest).toMatchObject({ format: 'solo-virtus-backup', format_version: 1, schema_version: 3, incomplete: false, notice: NOT_ENCRYPTED_NOTICE });
    expect(manifest.exclusions.map((e) => e.store)).toEqual(['outbox', 'meta', 'restore_snapshots', 'blob_chunks', 'sync_state', 'server_meta', 'sync_inflight', 'sync_snapshot', 'sync_conflicts', 'sync_deferred', 'sync_failed']);
    expect(new TextDecoder().decode(readZipSafely(bytes).get('README.txt')!)).toContain('NOT encrypted');
    const dst = await freshProfileDb();
    await restore(dst.repo, bytes);
    expect(await content(dst.db)).toEqual(await content(src.db));
    for (const m of await src.db.photo_meta.toArray()) expect(Array.from((await dst.db.photo_blobs.get(m.id))!.bytes)).toEqual(Array.from((await src.db.photo_blobs.get(m.id))!.bytes));
    expect(await dst.db.legacy_sources.count()).toBe(1);
    const srcRow = (await src.db.legacy_sources.toArray())[0]!;
    expect(await sha256Hex(await sourceBytes(dst.repo, srcRow.id))).toBe(srcRow.sha256);
    src.db.close();
    dst.db.close();
  });

  it('an unreadable photo makes the export explicitly incomplete, with reasons', async () => {
    const src = await populated();
    const m = (await src.db.photo_meta.toArray())[0]!;
    await src.db.photo_blobs.delete(m.id);
    const { manifest } = await exportBackup(src.repo);
    expect(manifest.incomplete).toEqual({ reasons: [`photo ${m.id} could not be read from this device; not included`] });
    expect(manifest.omitted).toEqual([{ kind: 'photo', id: m.id, reason: 'could not be read from this device' }]);
    src.db.close();
  });

  it('concurrent writes during export never produce a mixed snapshot', async () => {
    const { db, repo } = await freshProfileDb();
    const c0 = await repo.changeCounter();
    const writes = [...Array(30)].map((_, i) => seed(repo, 'programs', { id: programId(`p${i}`), key: `p${i}`, name: `P${i}` }));
    const [exp] = await Promise.all([exportBackup(repo), ...writes]);
    const parsed = await parseBackup(exp.bytes);
    expect(parsed.rows.programs!.length).toBe(exp.manifest.change_counter - c0); // each write = 1 program + 1 counter step
    db.close();
  });

  it('export never writes', async () => {
    const src = await populated();
    const before = await logicalDump(src.db);
    await exportBackup(src.repo);
    expect(await logicalDump(src.db)).toEqual(before);
    src.db.close();
  });
});

describe('tampered and unsupported backups are rejected before any write (M2-19, A20)', () => {
  const cases: [string, (f: Map<string, Uint8Array>, m: Manifest) => void, boolean, RegExp][] = [
    ['a flipped byte in a data file', (f) => f.get('data/sets.json')!.set([f.get('data/sets.json')![5]! ^ 1], 5), false, /checksum/],
    ['a missing file', (f) => f.delete('data/meal_logs.json'), false, /missing/],
    ['an unlisted extra file', (f) => f.set('data/extra.json', new TextEncoder().encode('[]')), false, /unexpected file/],
    ['a manifest count that does not match', (_f, m) => (m.counts.sets = (m.counts.sets ?? 0) + 1), false, /manifest says/],
    ['an unsupported format version', (_f, m) => ((m as { format_version: number }).format_version = 2), false, /manifest.json is invalid/],
    ['a newer schema', (_f, m) => (m.schema_version = 99), false, /newer app/],
    ['an unknown manifest field', (_f, m) => ((m as Record<string, unknown>).trusted = true), false, /manifest.json is invalid/],
    ['a malformed record (checksums fixed)', (f) => put(f, 'data/sets.json', json(f, 'data/sets.json').map((r, i) => (i === 0 ? { ...r, set_number: 'one' } : r))), true, /set_number/],
    ['a missing parent record (checksums fixed)', (f, m) => (put(f, 'data/sessions.json', json(f, 'data/sessions.json').slice(1)), (m.counts.sessions = (m.counts.sessions ?? 1) - 1)), true, /refers to a missing sessions/],
    ['an altered immutable program version (checksums fixed)', (f) => put(f, 'data/program_versions.json', json(f, 'data/program_versions.json').map((v) => ({ ...v, effective_from: '2030-01-02', content: { ...(v.content as object), program: { key: 'demo', name: 'Hacked' } } }))), true, /does not match its content/],
    ['a photo whose content is not its declared type (checksums fixed)', (_f, m) => (m.photos[0]!.media_type = 'image/jpeg'), true, /does not have a valid image\/jpeg signature|does not match its record/],
    ['a duplicated record id (checksums fixed)', (f, m) => { const rows = json(f, 'data/meal_logs.json'); put(f, 'data/meal_logs.json', [...rows, rows[0]]); m.counts.meal_logs = rows.length + 1; }, true, /repeats a record id/],
    ['an impossible date in a record (checksums fixed)', (f) => put(f, 'data/meal_logs.json', json(f, 'data/meal_logs.json').map((r, i) => (i === 0 ? { ...r, local_date: '2030-02-30' } : r))), true, /local_date/],
    ['no manifest', (f) => f.set('manifest.json', new Uint8Array()), false, /./],
  ];
  for (const [name, edit, fix, msg] of cases) {
    it(name, async () => {
      const src = await populated();
      const { bytes } = await exportBackup(src.repo);
      const bad = name === 'no manifest' ? buildZip([...readZipSafely(bytes)].filter(([p]) => p !== 'manifest.json').map(([path, b]) => ({ path, bytes: b }))) : await tamper(bytes, edit, fix);
      const dst = await freshProfileDb();
      const before = await logicalDump(dst.db);
      const err = await previewRestore(dst.repo, bad).catch((e: unknown) => e);
      expect(err instanceof BackupInvalidError || err instanceof ArchiveRejectedError, String(err)).toBe(true);
      expect((err as Error).message).toMatch(msg);
      expect(await logicalDump(dst.db)).toEqual(before);
      src.db.close();
      dst.db.close();
    });
  }
});

describe('Merge and Replace (O-4, A17, A24)', () => {
  it('Merge keeps local-only and later records, quarantines differences and never resurrects deletions', async () => {
    const src = await populated();
    const { bytes } = await exportBackup(src.repo);
    const meal = (await src.db.meal_logs.toArray())[0]!;
    await src.repo.update('meal_logs', meal.id, meal.revision, { name: 'Edited after backup' } as never, 'edit');
    const local = await seed(src.repo, 'programs', { id: programId('local-only'), key: 'local-only', name: 'Local only' });
    const gone = (await src.db.bodyweights.toArray())[0]!;
    await src.repo.remove('bodyweights', gone.id, gone.revision, 'deleted after backup');
    const p = await previewRestore(src.repo, bytes, 'merge');
    expect(p.crossProfile).toBe(false);
    expect(p.counts.meal_logs).toMatchObject({ conflict: 1 });
    expect(p.counts.bodyweights).toMatchObject({ 'skip-deleted': 1 });
    await confirmRestore(src.repo, p);
    expect((await src.db.meal_logs.get(meal.id))!.name).toBe('Edited after backup');
    expect((await src.db.programs.get(local.id))!.deleted_at).toBeNull();
    expect((await src.db.bodyweights.get(gone.id))!.deleted_at).not.toBeNull();
    expect((await src.db.import_conflicts.toArray()).filter((c) => c.table === 'meal_logs')).toHaveLength(1);
    src.db.close();
  });

  it('Replace needs the typed confirmation and then matches the backup with revisioned writes', async () => {
    const src = await populated();
    const { bytes } = await exportBackup(src.repo);
    const expected = await content(src.db);
    const meal = (await src.db.meal_logs.toArray())[0]!;
    await src.repo.update('meal_logs', meal.id, meal.revision, { name: 'Edited after backup' } as never, 'edit');
    await seed(src.repo, 'programs', { id: programId('added-later'), key: 'added-later', name: 'Added later' });
    const p = await previewRestore(src.repo, bytes, 'replace');
    await expect(confirmRestore(src.repo, p, { typedConfirmation: 'replace' })).rejects.toBeInstanceOf(ImmutableError);
    const outbox = await src.db.outbox.count();
    const r = await confirmRestore(src.repo, p, { typedConfirmation: 'REPLACE' });
    expect(await content(src.db)).toEqual(expected);
    expect(await src.db.outbox.count()).toBeGreaterThan(outbox); // every change is a revisioned, syncable write
    expect((await src.db.record_revisions.where('[table+row_id]').equals(['meal_logs', meal.id]).toArray()).some((h) => (h.row as { name: string }).name === 'Edited after backup')).toBe(true);
    expect(r.snapshotId).toBeTruthy();
    src.db.close();
  });

  it('a backup from another profile needs explicit acceptance; restored rows belong to this profile', async () => {
    const src = await populated();
    const { bytes } = await exportBackup(src.repo);
    const dst = await freshProfileDb();
    const p = await previewRestore(dst.repo, bytes);
    expect(p).toMatchObject({ crossProfile: true, backupProfileId: src.repo.profileId });
    await expect(confirmRestore(dst.repo, p)).rejects.toBeInstanceOf(ProfileMismatchError);
    await confirmRestore(dst.repo, p, { acceptOtherProfile: true });
    const row = (await dst.db.meal_logs.toArray())[0]!;
    expect(row).toMatchObject({ profile_id: dst.repo.profileId, owner_id: null, source: 'restore', restored_from: { profile_id: src.repo.profileId } });
    src.db.close();
    dst.db.close();
  });
});

describe('restore safety (A21, A22)', () => {
  it('stale, forged and cross-database previews are refused', async () => {
    const src = await populated();
    const { bytes } = await exportBackup(src.repo);
    const p = await previewRestore(src.repo, bytes);
    await expect(confirmRestore(src.repo, structuredClone(p))).rejects.toBeInstanceOf(PreviewIntegrityError);
    const other = await freshProfileDb();
    await expect(confirmRestore(other.repo, p)).rejects.toBeInstanceOf(ProfileMismatchError);
    await seed(src.repo, 'programs', { id: programId('x'), key: 'x', name: 'X' });
    await expect(confirmRestore(src.repo, p)).rejects.toBeInstanceOf(StalePreviewError);
    src.db.close();
    other.db.close();
  });

  it('a failure or a full disk during apply changes nothing (no partial restore, no snapshot)', async () => {
    for (const [step, err] of [['restore:insert', new Error('crash')], ['restore:insert', new DOMException('q', 'QuotaExceededError')]] as const) {
      const src = await populated();
      const { bytes } = await exportBackup(src.repo);
      let armed = false;
      const dst = await freshProfileDb((s) => {
        if (armed && s === step) throw err;
      });
      const before = await logicalDump(dst.db);
      const p = await previewRestore(dst.repo, bytes);
      armed = true;
      const e = await confirmRestore(dst.repo, p, { acceptOtherProfile: true }).catch((x: unknown) => x);
      if (err instanceof DOMException) expect(e).toBeInstanceOf(StorageFullError);
      expect(await logicalDump(dst.db)).toEqual(before);
      src.db.close();
      dst.db.close();
    }
  });

  it('without room for the safety copy the restore is refused unless the owner downloaded it', async () => {
    const src = await populated();
    const { bytes } = await exportBackup(src.repo);
    const tiny = async () => ({ usage: 1000, quota: 1001 });
    const p = await previewRestore(src.repo, bytes, 'replace');
    const e = await confirmRestore(src.repo, p, { typedConfirmation: 'REPLACE', estimate: tiny }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(SnapshotSpaceError);
    expect((e as SnapshotSpaceError).snapshot.length).toBeGreaterThan(0);
    const r = await confirmRestore(src.repo, p, { typedConfirmation: 'REPLACE', estimate: tiny, snapshotDownloaded: true });
    expect(r.snapshotId).toBeNull();
    await expect(undoRestore(src.repo, r.restoreId)).rejects.toThrow(/safety copy is not on this device/);
    await undoRestore(src.repo, r.restoreId, { snapshotBytes: (e as SnapshotSpaceError).snapshot }); // with the downloaded copy
    src.db.close();
  });

  it('undo restore reverts untouched rows, keeps records changed or created afterwards, and stores a redo copy', async () => {
    const kit = await populated();
    const before = await content(kit.db);
    const other = await populated(); // a different dataset to restore over this one
    const lp = await previewLegacyImport(other.repo, toBytes(edgeCaseV1Backup()), 'edge.json');
    if (!lp.ok) throw new Error('x');
    await confirmLegacyImport(other.repo, lp);
    const { bytes } = await exportBackup(other.repo);
    const r = await restore(kit.repo, bytes, 'replace');
    const after = await content(kit.db);
    expect(after).not.toEqual(before);
    // Later work: edit one restored row, add a new one.
    const touchedIds = new Set(((await kit.db.import_ledger.get(r.restoreId))!.details.touched as { id: string }[]).map((t) => t.id));
    const meal = (await kit.db.meal_logs.toArray()).find((m) => !m.deleted_at && touchedIds.has(m.id))!;
    await kit.repo.update('meal_logs', meal.id, meal.revision, { name: 'Changed after restore' } as never, 'edit');
    const later = await seed(kit.repo, 'programs', { id: programId('after-restore'), key: 'after-restore', name: 'After restore' });
    const plan = await planUndoRestore(kit.repo, r.restoreId);
    expect(plan.keep).toEqual([{ table: 'meal_logs', id: meal.id, reason: 'changed after the restore' }]);
    expect(plan.createdAfter).toBe(1);
    const u = await undoRestore(kit.repo, r.restoreId);
    const now = await content(kit.db);
    expect((await kit.db.meal_logs.get(meal.id))!.name).toBe('Changed after restore'); // later change kept
    expect((await kit.db.programs.get(later.id))!.deleted_at).toBeNull(); // later record kept
    for (const t of ENTITY_TABLES) {
      for (const [id, v] of Object.entries(before[t]!)) if (!(t === 'meal_logs' && id === meal.id)) expect(now[t]![id], `${t} ${id}`).toBe(v);
    }
    const redo = await parseBackup(await snapshotBytes(kit.repo, u.redoSnapshotId));
    expect(redo.rows.meal_logs!.find((m) => m.id === meal.id)!.name).toBe('Changed after restore');
    await expect(undoRestore(kit.repo, r.restoreId)).rejects.toThrow(/undone/); // not twice
    kit.db.close();
    other.db.close();
  });

  it('repeated restore/undo cycles stay consistent', async () => {
    const kit = await populated();
    const base = await content(kit.db);
    const other = await freshProfileDb();
    await seed(other.repo, 'programs', { id: programId('other'), key: 'other', name: 'Other' });
    const { bytes } = await exportBackup(other.repo);
    for (let i = 0; i < 3; i++) {
      const r = await restore(kit.repo, bytes, 'replace');
      await undoRestore(kit.repo, r.restoreId);
      expect(await content(kit.db), `cycle ${i}`).toEqual(base);
    }
    kit.db.close();
    other.db.close();
  });
});

describe('safety copies are stored in chunks', () => {
  it('a multi-chunk pre-restore safety copy still supports a byte-exact undo', async () => {
    const { setChunkSizeForTests, chunkSize } = await import('./chunks');
    const original = chunkSize();
    setChunkSizeForTests(2048);
    try {
      const kit = await populated();
      const before = await content(kit.db);
      const other = await freshProfileDb();
      await seed(other.repo, 'programs', { id: programId('other'), key: 'other', name: 'Other' });
      const r = await restore(kit.repo, (await exportBackup(other.repo)).bytes, 'replace');
      const snap = (await kit.db.restore_snapshots.get(r.snapshotId!))!;
      expect(snap.chunks).toBeGreaterThan(3);
      expect(await sha256Hex(await snapshotBytes(kit.repo, snap.id))).toBe(snap.sha256);
      await undoRestore(kit.repo, r.restoreId);
      expect(await content(kit.db)).toEqual(before);
      kit.db.close();
      other.db.close();
    } finally {
      setChunkSizeForTests(original);
    }
  });
});

// ------------------------------------------------------------------ review findings F7, F8, F11, F12

const mealOf = async (db: SvDb) => (await db.meal_logs.toArray()).find((m) => !m.deleted_at)!;

describe('F7: deletion semantics', () => {
  for (const mode of ['merge', 'replace'] as const) {
    it(`${mode}: an older backup never silently brings back a record deleted here`, async () => {
      const kit = await populated();
      const { bytes } = await exportBackup(kit.repo);
      const meal = await mealOf(kit.db);
      await kit.repo.remove('meal_logs', meal.id, meal.revision, 'owner deleted');
      const p = await previewRestore(kit.repo, bytes, mode);
      expect(p.deletedHereInBackup).toBe(1);
      expect(p.counts.meal_logs).toMatchObject({ 'skip-deleted': 1 });
      await confirmRestore(kit.repo, p, { typedConfirmation: 'REPLACE' });
      expect((await kit.db.meal_logs.get(meal.id))!.deleted_at).not.toBeNull();
      kit.db.close();
    });
  }

  it('restoring deleted records is an explicit, previewed, revisioned choice; undo deletes them again', async () => {
    const kit = await populated();
    const { bytes } = await exportBackup(kit.repo);
    const meal = await mealOf(kit.db);
    await kit.repo.remove('meal_logs', meal.id, meal.revision, 'owner deleted');
    const p = await previewRestore(kit.repo, bytes, 'merge', { restoreDeleted: true });
    expect(p.counts.meal_logs).toMatchObject({ undelete: 1 });
    const r = await confirmRestore(kit.repo, p);
    expect(await kit.db.meal_logs.get(meal.id)).toMatchObject({ deleted_at: null, revision: meal.revision + 2 });
    await undoRestore(kit.repo, r.restoreId);
    expect((await kit.db.meal_logs.get(meal.id))!.deleted_at).not.toBeNull();
    kit.db.close();
  });

  it('incoming tombstones are preserved even when the record never existed here (also cross-profile)', async () => {
    const src = await populated();
    const meal = await mealOf(src.db);
    await src.repo.remove('meal_logs', meal.id, meal.revision, 'deleted');
    const { bytes } = await exportBackup(src.repo);
    const dst = await freshProfileDb();
    const p = await previewRestore(dst.repo, bytes);
    expect(p.counts.meal_logs).toMatchObject({ 'insert-tombstone': 1 });
    await confirmRestore(dst.repo, p, { acceptOtherProfile: true });
    expect(await dst.db.meal_logs.get(meal.id)).toMatchObject({ deleted_at: expect.any(String), profile_id: dst.repo.profileId, restored_from: { profile_id: src.repo.profileId } });
    expect((await dst.db.outbox.toArray()).some((o) => o.row_id === meal.id && o.op === 'delete')).toBe(true);
    src.db.close();
    dst.db.close();
  });

  it('Replace never deletes immutable program versions and never deletes a parent that still has live children', async () => {
    const kit = await populated();
    const other = await freshProfileDb();
    await seed(other.repo, 'programs', { id: programId('only-other'), key: 'only-other', name: 'Other' });
    const { bytes } = await exportBackup(other.repo);
    const p = await previewRestore(kit.repo, bytes, 'replace');
    expect(p.counts.program_versions).toMatchObject({ 'keep-immutable': 1 });
    expect(p.counts.programs?.['keep-has-dependents']).toBe(1); // owns the kept version: never orphaned
    await confirmRestore(kit.repo, p, { typedConfirmation: 'REPLACE', acceptOtherProfile: true });
    for (const v of await kit.db.program_versions.toArray()) expect((await kit.db.programs.get(v.program_id))!.deleted_at).toBeNull();
    for (const s of (await kit.db.sets.toArray()).filter((x) => !x.deleted_at)) expect((await kit.db.session_exercises.get(s.session_exercise_id))!.deleted_at).toBeNull();
    kit.db.close();
    other.db.close();
  });

  it('no live child is attached to a parent that is deleted here', async () => {
    const src = await populated();
    const { bytes } = await exportBackup(src.repo);
    const dst = await freshProfileDb();
    await confirmRestore(dst.repo, await previewRestore(dst.repo, bytes), { acceptOtherProfile: true });
    const se = (await dst.db.session_exercises.toArray())[0]!;
    for (const s of (await dst.db.sets.toArray()).filter((x) => x.session_exercise_id === se.id)) await dst.repo.remove('sets', s.id, s.revision, 'x');
    await dst.repo.remove('session_exercises', se.id, (await dst.db.session_exercises.get(se.id))!.revision, 'x');
    const p = await previewRestore(dst.repo, bytes);
    expect(p.counts.session_exercises?.['skip-deleted']).toBe(1);
    await confirmRestore(dst.repo, p, { acceptOtherProfile: true });
    for (const s of (await dst.db.sets.toArray()).filter((x) => !x.deleted_at)) expect((await dst.db.session_exercises.get(s.session_exercise_id))!.deleted_at).toBeNull();
    src.db.close();
    dst.db.close();
  });
});

describe('F8: domain validation (checksums recomputed, so only the domain checks can catch these)', () => {
  const editRows = (t: string, fn: (rows: Record<string, unknown>[]) => void) => (f: Map<string, Uint8Array>) => {
    const rows = json(f, `data/${t}.json`);
    fn(rows);
    put(f, `data/${t}.json`, rows);
  };
  const cases: [string, (f: Map<string, Uint8Array>, m: Manifest) => void, RegExp][] = [
    ['a required data file is missing', (f, m) => (f.delete('data/checkins.json'), (m.files = m.files.filter((x) => x.path !== 'data/checkins.json'))), /data\/checkins.json is missing/],
    ['a malformed measurement object', editRows('meal_logs', (r) => (r[0]!.calories = { text: 7, value: 'x', unit: 9 })), /calories/],
    ['a non-finite number', (f) => f.set('data/meal_logs.json', new TextEncoder().encode(new TextDecoder().decode(f.get('data/meal_logs.json')!).replace(/"value":\d+/, '"value":1e999'))), /finite|Infinity/],
    ['an unknown field', editRows('sets', (r) => (r[0]!.injected = true)), /injected|Unrecognized/],
    ['an invalid enum value', editRows('sets', (r) => (r[0]!.kind = 'super')), /kind/],
    ['an invalid timestamp', editRows('sessions', (r) => (r[0]!.updated_at = 'yesterday')), /updated_at/],
    ['an unsupported row schema version', editRows('sessions', (r) => (r[0]!.schema_version = 7)), /schema_version/],
    ['an invalid id', editRows('meal_logs', (r) => (r[0]!.id = 'not-an-id')), /id/],
    ['a program id that does not match its key', editRows('programs', (r) => (r[0]!.key = 'renamed-key')), /does not match the program key/],
    ['an exercise id that does not match its keys', editRows('exercises', (r) => (r[0]!.key = 'other-key')), /does not match the program and exercise key/],
    ['a source record whose size does not match its file', editRows('legacy_sources', (r) => (r[0]!.byte_length = 1)), /does not match its record/],
    ['a ledger whose cursor is beyond its total', editRows('import_ledger', (r) => (r[0]!.cursor = 99)), /cursor beyond/],
    ['a revision-history entry for an unknown table', editRows('record_revisions', (r) => (r[0]!.table = 'nope')), /table/],
    ['a duplicate record id', editRows('meal_logs', (r) => (r[1]!.id = r[0]!.id)), /repeats a record id/],
    ['a record count that disagrees with the manifest', (_f, m) => (m.counts.sets = (m.counts.sets ?? 0) + 1), /manifest says/],
    ['an incomplete flag without omitted items', (_f, m) => (m.incomplete = { reasons: ['made up'] }), /incomplete flag/],
    ['a photo listed twice', (_f, m) => m.photos.push({ ...m.photos[0]! }), /photo twice/],
  ];
  for (const [name, edit, msg] of cases) {
    it(name, async () => {
      const src = await populated();
      const meal = await mealOf(src.db);
      await src.repo.update('meal_logs', meal.id, meal.revision, { name: 'edited' } as never, 'creates history'); // ensures record_revisions exist
      const { bytes } = await exportBackup(src.repo);
      const bad = await tamper(bytes, edit, true);
      const dst = await freshProfileDb();
      const before = await logicalDump(dst.db);
      const err = await previewRestore(dst.repo, bad).catch((e: unknown) => e);
      expect(err instanceof BackupInvalidError || err instanceof ArchiveRejectedError, String(err)).toBe(true);
      expect((err as Error).message).toMatch(msg);
      expect(await logicalDump(dst.db)).toEqual(before);
      src.db.close();
      dst.db.close();
    });
  }

  it('program content must satisfy the approved program schema even with a consistent hash and id', async () => {
    const src = await populated();
    const { bytes } = await exportBackup(src.repo);
    const { programVersionId } = await import('./ids');
    const files = readZipSafely(bytes);
    const m = JSON.parse(new TextDecoder().decode(files.get('manifest.json')!)) as Manifest;
    files.delete('manifest.json');
    const rows = json(files, 'data/program_versions.json');
    const content = rows[0]!.content as { exercises: Record<string, unknown>[] };
    content.exercises[0]!.laterality = 'sideways'; // not an approved value
    const sha = await sha256Hex(canonicalJson(content)); // hash, id and file checksum all made consistent
    rows[0]!.content_sha256 = sha;
    rows[0]!.id = programVersionId(rows[0]!.program_key as string, sha);
    put(files, 'data/program_versions.json', rows);
    for (const f of m.files) {
      const b = files.get(f.path);
      if (b) Object.assign(f, { sha256: await sha256Hex(b), bytes: b.length });
    }
    const rezipped = buildZip([{ path: 'manifest.json', bytes: new TextEncoder().encode(JSON.stringify(m)) }, ...[...files].map(([path, b]) => ({ path, bytes: b, store: path.startsWith('photos/') }))]);
    const dst = await freshProfileDb();
    await expect(previewRestore(dst.repo, rezipped)).rejects.toThrow(/program content is not valid/);
    src.db.close();
    dst.db.close();
  });
});

describe('F12: incomplete backups', () => {
  it('a missing source chunk gives an explicit incomplete backup (no abort); the original is never claimed', async () => {
    const kit = await populated();
    const src = (await kit.db.legacy_sources.toArray())[0]!;
    const chunkKeys = (await kit.db.blob_chunks.toCollection().primaryKeys()).filter((k) => String(k).startsWith(`source:${src.id}`));
    await kit.db.blob_chunks.delete(chunkKeys[0]!);
    const before = await logicalDump(kit.db);
    const { manifest, fileName } = await exportBackup(kit.repo);
    expect(manifest.incomplete).toBeTruthy();
    expect(manifest.omitted).toEqual([{ kind: 'source', id: src.id, reason: expect.stringMatching(/could not be read/) }]);
    expect(manifest.sources).toEqual([]);
    expect(fileName).toMatch(/-INCOMPLETE\.zip$/);
    expect(await logicalDump(kit.db)).toEqual(before); // export never writes
    kit.db.close();
  });

  it('corrupt source bytes and a corrupt photo are omitted and listed, never presented as verified', async () => {
    const kit = await populated();
    const src = (await kit.db.legacy_sources.toArray())[0]!;
    const key = (await kit.db.blob_chunks.toCollection().primaryKeys()).find((k) => String(k).startsWith(`source:${src.id}`))!;
    const chunk = (await kit.db.blob_chunks.get(key))!;
    chunk.bytes[0] = chunk.bytes[0]! ^ 0xff;
    await kit.db.blob_chunks.put(chunk);
    const photo = (await kit.db.photo_blobs.toArray())[0]!;
    photo.bytes[20] = photo.bytes[20]! ^ 0xff;
    await kit.db.photo_blobs.put(photo);
    const { manifest } = await exportBackup(kit.repo);
    expect(manifest.omitted.map((o) => [o.kind, o.reason])).toEqual(expect.arrayContaining([['source', expect.stringMatching(/damaged/)], ['photo', expect.stringMatching(/damaged/)]]));
    expect(manifest.photos.find((p) => p.id === photo.id)).toBeUndefined();
    kit.db.close();
  });

  it('restoring an incomplete backup needs explicit acceptance, and Replace then deletes nothing', async () => {
    const kit = await populated();
    await kit.db.photo_blobs.delete((await kit.db.photo_blobs.toArray())[0]!.id);
    const { bytes } = await exportBackup(kit.repo);
    const extra = await seed(kit.repo, 'programs', { id: programId('after'), key: 'after', name: 'After' });
    const p = await previewRestore(kit.repo, bytes, 'replace');
    expect(p.incomplete).toBeTruthy();
    expect(p.counts.programs?.['keep-incomplete-backup']).toBe(1);
    await expect(confirmRestore(kit.repo, p, { typedConfirmation: 'REPLACE' })).rejects.toThrow(/incomplete/);
    await confirmRestore(kit.repo, p, { typedConfirmation: 'REPLACE', acceptIncomplete: true });
    expect((await kit.db.programs.get(extra.id))!.deleted_at).toBeNull();
    kit.db.close();
  });
});

describe('F11: supported operational limits', () => {
  it('export is refused when it would exceed the supported size (nothing changes)', async () => {
    const kit = await populated();
    const before = await logicalDump(kit.db);
    await expect(exportBackup(kit.repo, 'x', 1000)).rejects.toThrow(/above the supported/);
    expect(await logicalDump(kit.db)).toEqual(before);
    kit.db.close();
  });

  it('export is decided by the real archive size: data whose JSON is large but compresses well is exported and restorable', async () => {
    const kit = await populated();
    const meal = await mealOf(kit.db);
    let rev = meal.revision;
    for (let i = 0; i < 300; i++) rev = (await kit.repo.update('meal_logs', meal.id, rev, { name: `edit ${i} ${'x'.repeat(100)}` } as never, 'history')).revision;
    const { SUPPORTED } = await import('../domain/backup/limits');
    const jsonBytes = (await kit.db.record_revisions.toArray()).reduce((n, r) => n + JSON.stringify(r).length, 0);
    const { bytes } = await exportBackup(kit.repo, 'x', jsonBytes); // uncompressed JSON alone would exceed this limit
    expect(bytes.length).toBeLessThan(jsonBytes);
    expect(bytes.length).toBeLessThan(SUPPORTED.maxBackupBytes);
    const dst = await freshProfileDb();
    await expect(previewRestore(dst.repo, bytes)).resolves.toMatchObject({ ok: true });
    kit.db.close();
    dst.db.close();
  });

  it('a backup file above the supported size is refused before it is parsed', async () => {
    const kit = await freshProfileDb();
    const { SUPPORTED } = await import('../domain/backup/limits');
    await expect(previewRestore(kit.repo, new Uint8Array(SUPPORTED.maxBackupBytes + 1))).rejects.toThrow(/above the supported 100 MB/);
    kit.db.close();
  });

  it('a V1 file above the supported size is refused before it is parsed', async () => {
    const kit = await freshProfileDb();
    const { SUPPORTED } = await import('../domain/backup/limits');
    await expect(previewLegacyImport(kit.repo, new Uint8Array(SUPPORTED.maxV1ImportBytes + 1), 'big.json')).rejects.toThrow(/above the supported 50 MB/);
    kit.db.close();
  });
});

describe('F10: undo restore under concurrency', () => {
  it('a stale undo-restore preview is refused; nothing changes', async () => {
    const src = await populated();
    const { bytes } = await exportBackup(src.repo);
    const dst = await freshProfileDb();
    const r = await restore(dst.repo, bytes);
    const plan = await planUndoRestore(dst.repo, r.restoreId);
    const meal = await mealOf(dst.db);
    await dst.repo.update('meal_logs', meal.id, meal.revision, { name: 'edited after preview' } as never, 'edit');
    const before = await logicalDump(dst.db);
    await expect(undoRestore(dst.repo, r.restoreId, { expectedCounter: plan.changeCounter })).rejects.toBeInstanceOf(StalePreviewError);
    expect(await logicalDump(dst.db)).toEqual(before);
    src.db.close();
    dst.db.close();
  });

  it('a record created after the restore under a restored parent keeps that parent (no orphan), and counts are exact', async () => {
    const src = await populated();
    const { bytes } = await exportBackup(src.repo);
    const dst = await freshProfileDb();
    const r = await restore(dst.repo, bytes);
    const se = (await dst.db.session_exercises.toArray())[0]!;
    await seed(dst.repo, 'sets', { session_exercise_id: se.id, set_number: 99, kind: 'working', side: 'both', load: null, reps: null, rir: null, done: true, legacy: false });
    const res = await undoRestore(dst.repo, r.restoreId);
    expect((await dst.db.session_exercises.get(se.id))!.deleted_at).toBeNull();
    expect((await dst.db.sessions.get(se.session_id))!.deleted_at).toBeNull();
    const ledger = (await dst.db.import_ledger.get(r.restoreId))!;
    expect(ledger.details.undo).toEqual({ reverted: res.reverted, kept: res.kept });
    expect(res.reverted + res.kept).toBe((ledger.details.touched as unknown[]).length);
    src.db.close();
    dst.db.close();
  });

  it('undo restore cannot run twice (two tabs): the second is refused and changes nothing', async () => {
    const src = await populated();
    const { bytes } = await exportBackup(src.repo);
    const dst = await freshProfileDb();
    const r = await restore(dst.repo, bytes);
    const second = await (await import('./db')).openProfileDb(dst.name);
    if (second.status !== 'ready') throw new Error(second.status);
    const { Repository: Repo } = await import('./repo');
    const results = await Promise.allSettled([undoRestore(dst.repo, r.restoreId), undoRestore(new Repo(second.db, dst.profileId), r.restoreId)]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect((await dst.db.import_ledger.get(r.restoreId))!.status).toBe('undone');
    src.db.close();
    dst.db.close();
    second.db.close();
  });
});
