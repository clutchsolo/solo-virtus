import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { canonicalJson, sha256Hex } from '../domain/canonical';
import { edgeCaseV1Backup, fakePng, syntheticAliases, toBytes, typicalV1Backup } from '../test/v1Fixtures';
import { syntheticProgram } from '../test/syntheticProgram';
import { ENTITY_TABLES, type BaseRow, type SvDb } from './db';
import { PreviewIntegrityError, ProfileMismatchError, StalePreviewError, StorageFullError } from './errors';
import { stableId } from './ids';
import { confirmLegacyImport, interruptedImports, sourceBytes, planUndoImport, previewLegacyImport, resumeLegacyImport, undoLegacyImport, type LegacyPreview, type LegacyPreviewResult } from './legacyImport';
import { confirmProgramImport, previewProgramImport } from './programImport';
import { Repository } from './repo';
import { freshProfileDb, seed } from './testSupport';

// M2-10…M2-15 (+A17, A18, A19, A21, A24): accuracy, exact source, idempotence, overlap, quarantine,
// interruption/resume at every chunk, undo with edits and dependents, quota, stale and forged previews.

const ok = (p: LegacyPreviewResult): LegacyPreview => {
  if (!p.ok) throw new Error(p.reason);
  return p;
};
/** Business content of all entity rows (system fields and timestamps excluded): logical equality. */
async function business(db: SvDb, { liveOnly = false } = {}) {
  const out: Record<string, string> = {};
  for (const t of ENTITY_TABLES) {
    const rows = ((await db.table(t).toArray()) as (BaseRow & Record<string, unknown>)[]).filter((r) => !liveOnly || !r.deleted_at);
    out[t] = canonicalJson(rows.map(({ created_at: _c, updated_at: _u, source_ref: _s, profile_id: _p, ...rest }) => (void _c, void _u, void _s, void _p, rest)).sort((a, b) => (a.id < b.id ? -1 : 1)));
  }
  return out;
}
const live = async (db: SvDb, t: string) => ((await db.table(t).toArray()) as BaseRow[]).filter((r) => !r.deleted_at).length;
async function importBytes(repo: Repository, bytes: Uint8Array, aliasText: string | null = null) {
  return confirmLegacyImport(repo, ok(await previewLegacyImport(repo, bytes, 'v1.json', aliasText)));
}

describe('preview and accuracy (M2-10)', () => {
  it('the preview writes nothing; the import writes exactly what the preview counted', async () => {
    const { db, repo } = await freshProfileDb();
    const bytes = toBytes(typicalV1Backup({ days: 28, photos: 2 }));
    const before = await business(db);
    const p = ok(await previewLegacyImport(repo, bytes, 'v1.json'));
    expect(await business(db)).toEqual(before);
    expect(p.counts.sessions?.new).toBeGreaterThan(0);
    expect(p.photos).toBe(2);
    const r = await confirmLegacyImport(repo, p);
    expect(r.status).toBe('complete');
    for (const [t, c] of Object.entries(p.counts)) expect(await live(db, t), t).toBe(c.new ?? 0);
    db.close();
  });

  it('A18: the exact original source bytes are stored and re-hash to the source SHA-256', async () => {
    const { db, repo } = await freshProfileDb();
    const bytes = new TextEncoder().encode(`  ${JSON.stringify(typicalV1Backup({ days: 3 }), null, 3)}\n\n`); // odd formatting kept exactly
    const p = ok(await previewLegacyImport(repo, bytes, 'odd.json'));
    await confirmLegacyImport(repo, p);
    const [src] = await db.legacy_sources.toArray();
    expect(src!.byte_length).toBe(bytes.length);
    const stored = await sourceBytes(repo, src!.id);
    expect(await sha256Hex(stored)).toBe(await sha256Hex(bytes));
    expect(src!.sha256).toBe(p.sourceSha256);
    expect(Array.from(stored)).toEqual(Array.from(bytes));
    db.close();
  });

  it('photos keep their original bytes, are de-duplicated by checksum and stay local-only', async () => {
    const { db, repo } = await freshProfileDb();
    await importBytes(repo, toBytes(edgeCaseV1Backup()));
    const metas = await db.photo_meta.toArray();
    expect(metas).toHaveLength(2); // the duplicate photo collapsed into one
    for (const m of metas) {
      const blob = (await db.photo_blobs.get(m.id))!;
      expect(m).toMatchObject({ sync_mode: 'local', media_type: 'image/png' });
      expect(await sha256Hex(blob.bytes)).toBe(m.sha256);
    }
    expect(metas.find((m) => m.local_date === null)).toBeTruthy(); // undated photo kept, date unknown
    expect(Array.from((await db.photo_blobs.get(metas.find((m) => m.bytes === 80)!.id))!.bytes)).toEqual(Array.from(fakePng(80, 1)));
    db.close();
  });
});

describe('repeated and overlapping imports (M2-11, M2-12)', () => {
  it('importing the same file three times gives an identical database', async () => {
    const { db, repo } = await freshProfileDb();
    const bytes = toBytes(typicalV1Backup({ days: 40, photos: 1 }));
    await importBytes(repo, bytes);
    const once = await business(db);
    for (let i = 0; i < 2; i++) {
      const p = ok(await previewLegacyImport(repo, bytes, 'v1.json'));
      expect(p.toWrite).toBe(0);
      expect(p.previousImports).toHaveLength(1);
      expect(await confirmLegacyImport(repo, p)).toMatchObject({ status: 'nothing-to-import', written: 0 });
    }
    expect(await business(db)).toEqual(once);
    db.close();
  });

  it('overlapping backups (old + newer) create no duplicates', async () => {
    const { db, repo } = await freshProfileDb();
    const full = typicalV1Backup({ days: 42 });
    const dates = Object.keys(full.days).sort();
    const older = { ...full, days: Object.fromEntries(dates.slice(0, 28).map((d) => [d, full.days[d]])) };
    await importBytes(repo, toBytes(older));
    const p = ok(await previewLegacyImport(repo, toBytes(full), 'newer.json'));
    expect(p.counts.meal_logs?.conflict ?? 0).toBe(0);
    await confirmLegacyImport(repo, p);
    const expected = dates.reduce((n, d) => n + (full.days[d] as { foods: unknown[] }).foods.length, 0);
    expect(await live(db, 'meal_logs')).toBe(expected);
    db.close();
  });

  it('a record changed in V1 later is not double-counted silently: the old one is reported as missing from the new source', async () => {
    const { db, repo } = await freshProfileDb();
    const a = typicalV1Backup({ days: 7 });
    await importBytes(repo, toBytes(a));
    const b = structuredClone(a);
    const day = Object.keys(b.days)[0]!;
    ((b.days[day] as { foods: { cal: number }[] }).foods[0]!).cal += 50;
    const p = ok(await previewLegacyImport(repo, toBytes(b), 'changed.json'));
    expect(p.missingFromSource.meal_logs).toBe(1);
    db.close();
  });
});

describe('conflict quarantine (A17)', () => {
  it('conflicting incoming records are quarantined: never active, never double-counted, stable on repeat', async () => {
    const { db, repo } = await freshProfileDb();
    const a = typicalV1Backup({ days: 7 });
    await importBytes(repo, toBytes(a));
    const activeBefore = await business(db, { liveOnly: true });
    const b = structuredClone(a);
    const day = Object.keys(b.days).find((d) => Object.keys((b.days[d] as { sets: object }).sets).length)!;
    const bd = b.days[day] as { recovery: { energy: number }; notes?: string; sets: Record<string, unknown[]> };
    bd.recovery.energy = 1; // conflicts with the imported check-in
    bd.notes = 'changed later'; // session conflict…
    bd.sets['New synthetic exercise'] = [{ w: '10', r: '10' }]; // …so its new children are quarantined with it
    const p = ok(await previewLegacyImport(repo, toBytes(b), 'conflict.json'));
    expect(p.counts.checkins).toMatchObject({ conflict: 1 });
    expect(p.counts.sessions).toMatchObject({ conflict: 1 });
    expect(p.counts.session_exercises?.['parent-conflict']).toBe(1);
    expect(p.counts.sets?.['parent-conflict']).toBe(1);
    await confirmLegacyImport(repo, p);
    expect(await business(db, { liveOnly: true })).toEqual(activeBefore); // nothing active changed
    const conflicts = await db.import_conflicts.toArray();
    expect(conflicts.map((c) => c.table).sort()).toEqual(['checkins', 'session_exercises', 'sessions', 'sets']);
    expect(conflicts.find((c) => c.table === 'checkins')).toMatchObject({ status: 'open', active: expect.objectContaining({ energy: expect.anything() }), incoming: expect.objectContaining({ energy: { text: '1', value: 1, unit: '/10' } }) });
    expect(conflicts.find((c) => c.table === 'sets')!.parent_conflict_id).toBeTruthy();
    await confirmLegacyImport(repo, ok(await previewLegacyImport(repo, toBytes(b), 'conflict.json')));
    expect(await db.import_conflicts.count()).toBe(4); // same conflict ids on repeat
    db.close();
  });

  it('deleted (tombstoned) records are never resurrected by a re-import', async () => {
    const { db, repo } = await freshProfileDb();
    const bytes = toBytes(typicalV1Backup({ days: 3 }));
    await importBytes(repo, bytes);
    const meal = (await db.meal_logs.toArray())[0]!;
    await repo.remove('meal_logs', meal.id, meal.revision, 'owner deleted');
    const p = ok(await previewLegacyImport(repo, bytes, 'v1.json'));
    expect(p.counts.meal_logs?.deleted).toBe(1);
    await confirmLegacyImport(repo, p);
    expect((await db.meal_logs.get(meal.id))!.deleted_at).not.toBeNull();
    db.close();
  });
});

describe('interruption and resume (M2-13)', () => {
  it('stopping after any chunk and resuming gives the same result as an uninterrupted import', async () => {
    const bytes = toBytes(typicalV1Backup({ days: 75, photos: 2 }));
    const clean = await freshProfileDb();
    await importBytes(clean.repo, bytes);
    const expected = await business(clean.db);
    const chunks = (await clean.db.import_ledger.toArray())[0]!.total_chunks;
    expect(chunks).toBeGreaterThanOrEqual(5);
    clean.db.close();
    for (let k = 0; k < chunks; k++) {
      let armed = true;
      const kit = await freshProfileDb((s) => {
        if (armed && s === `chunk:${k}`) throw new Error(`tab closed during chunk ${k}`);
      });
      await expect(importBytes(kit.repo, bytes)).rejects.toThrow(`chunk ${k}`);
      const [ledger] = await interruptedImports(kit.repo);
      expect(ledger).toMatchObject({ status: 'applying', cursor: k });
      armed = false;
      await resumeLegacyImport(kit.repo, ledger!.id);
      expect(await business(kit.db), `stopped at chunk ${k}`).toEqual(expected);
      expect((await kit.db.import_ledger.get(ledger!.id))!.status).toBe('complete');
      kit.db.close();
    }
  });

  it('a storage-full error stops cleanly (no partial chunk) and the import can resume', async () => {
    let full = true;
    const kit = await freshProfileDb((s) => {
      if (full && s === 'chunk:1') throw new DOMException('quota', 'QuotaExceededError');
    });
    const bytes = toBytes(typicalV1Backup({ days: 65 }));
    await expect(importBytes(kit.repo, bytes)).rejects.toBeInstanceOf(StorageFullError);
    const [ledger] = await interruptedImports(kit.repo);
    expect(ledger!.cursor).toBe(1);
    full = false;
    await resumeLegacyImport(kit.repo, ledger!.id);
    const ref = await freshProfileDb();
    await importBytes(ref.repo, bytes);
    expect(await business(kit.db)).toEqual(await business(ref.db));
    kit.db.close();
    ref.db.close();
  });
});

describe('previews are protected (A21, F4 pattern)', () => {
  it('stale, forged and cross-profile previews are refused with nothing written', async () => {
    const a = await freshProfileDb();
    const b = await freshProfileDb();
    const bytes = toBytes(typicalV1Backup({ days: 3 }));
    const p = ok(await previewLegacyImport(a.repo, bytes, 'v1.json'));
    await expect(confirmLegacyImport(a.repo, structuredClone(p))).rejects.toBeInstanceOf(PreviewIntegrityError);
    await expect(confirmLegacyImport(b.repo, p)).rejects.toBeInstanceOf(ProfileMismatchError);
    await seed(a.repo, 'programs', { key: 'other', name: 'Changed elsewhere' });
    await expect(confirmLegacyImport(a.repo, p)).rejects.toBeInstanceOf(StalePreviewError);
    expect(await a.db.import_ledger.count()).toBe(0);
    expect(await a.db.legacy_sources.count()).toBe(0);
    a.db.close();
    b.db.close();
  });
});

describe('undo (A19, M2-14)', () => {
  it('undo tombstones the import children-first with outbox ops; repeating it changes nothing', async () => {
    const { db, repo } = await freshProfileDb();
    const r = await importBytes(repo, toBytes(typicalV1Backup({ days: 10, photos: 1 })));
    const outboxBefore = await db.outbox.count();
    const plan = await undoLegacyImport(repo, r.ledgerId!);
    for (const t of ['sessions', 'sets', 'meal_logs', 'photo_meta', 'profile']) expect(await live(db, t), t).toBe(0);
    expect(await db.outbox.count()).toBe(outboxBefore + plan.tombstone.length);
    const order = plan.tombstone.map((t) => t.table);
    expect(order.indexOf('sets')).toBeLessThan(order.indexOf('session_exercises'));
    expect(order.indexOf('session_exercises')).toBeLessThan(order.indexOf('sessions'));
    expect((await db.import_ledger.get(r.ledgerId!))!.status).toBe('undone');
    const after = await business(db);
    await undoLegacyImport(repo, r.ledgerId!);
    expect(await business(db)).toEqual(after);
    expect(await db.legacy_sources.count()).toBe(1); // the source stays as provenance
    db.close();
  });

  it('keeps rows edited after the import and parents of later records, with reasons; never orphans', async () => {
    const { db, repo } = await freshProfileDb();
    const r = await importBytes(repo, toBytes(typicalV1Backup({ days: 10 })));
    const meal = (await db.meal_logs.toArray())[0]!;
    await repo.update('meal_logs', meal.id, 1, { name: 'Renamed by owner' } as never, 'owner edit');
    const se = (await db.session_exercises.toArray())[0]!;
    const later = await seed(repo, 'sets', { session_exercise_id: se.id, set_number: 9, kind: 'working', side: 'both', load: null, reps: null, rir: null, done: true, legacy: false });
    const plan = await planUndoImport(repo, r.ledgerId!);
    const reasons = Object.fromEntries(plan.kept.map((k) => [k.id, k.reason]));
    expect(reasons[meal.id]).toBe('edited after import');
    expect(reasons[se.id]).toBe('referenced by a later record');
    expect(reasons[se.session_id]).toBe('parent of a kept record');
    await undoLegacyImport(repo, r.ledgerId!);
    expect((await db.meal_logs.get(meal.id))!.deleted_at).toBeNull();
    expect((await db.sets.get(later.id))!.deleted_at).toBeNull();
    expect((await db.session_exercises.get(se.id))!.deleted_at).toBeNull();
    expect((await db.sessions.get(se.session_id))!.deleted_at).toBeNull();
    // Every live child still has a live parent.
    for (const s of (await db.sets.toArray()).filter((x) => !x.deleted_at)) expect((await db.session_exercises.get(s.session_exercise_id))!.deleted_at).toBeNull();
    db.close();
  });

  it('an interrupted undo can simply be run again; conflicts of the import are discarded', async () => {
    let armed = false;
    const { db, repo } = await freshProfileDb((s) => {
      if (armed && s === 'undo:1') throw new Error('closed during undo');
    });
    const a = typicalV1Backup({ days: 30 });
    await importBytes(repo, toBytes(a));
    const b = structuredClone(a);
    (b.days[Object.keys(b.days)[0]!] as { recovery: { energy: number } }).recovery.energy = 1;
    const second = await importBytes(repo, toBytes(b));
    expect(await db.import_conflicts.count()).toBe(1);
    const first = (await db.import_ledger.toArray()).find((l) => l.id !== second.ledgerId)!;
    armed = true;
    await expect(undoLegacyImport(repo, first.id, 50)).rejects.toThrow('closed during undo');
    expect((await db.import_ledger.get(first.id))!.status).toBe('undoing');
    armed = false;
    await undoLegacyImport(repo, first.id, 50);
    for (const t of ['sessions', 'sets', 'meal_logs']) expect(await live(db, t), t).toBe(0);
    await undoLegacyImport(repo, second.ledgerId!);
    expect((await db.import_conflicts.toArray())[0]!.status).toBe('discarded-by-undo');
    db.close();
  });
});

describe('aliases with a real imported program', () => {
  it('maps only verified contexts to existing program exercises; everything else stays legacy-only', async () => {
    const { db, repo } = await freshProfileDb();
    const pp = await previewProgramImport(repo, JSON.stringify(syntheticProgram()));
    if (!pp.ok) throw new Error('program');
    await confirmProgramImport(repo, pp, { effectiveFrom: '2030-01-01' });
    await importBytes(repo, toBytes(edgeCaseV1Backup()), JSON.stringify(syntheticAliases()));
    const ses = await db.session_exercises.toArray();
    const legCurlTue = ses.find((s) => s.id === stableId('legacy:v1:session-exercise:2030-01-07:Leg curl'))!;
    expect(legCurlTue).toMatchObject({ legacy_name: 'Leg curl', exercise_id: stableId('exercise:demo:demo-squat'), mapping: { status: 'mapped', alias: 'legcurl-tue' } });
    expect(ses.find((s) => s.legacy_name === 'Pull-ups')).toMatchObject({ exercise_id: null, related_exercise_id: stableId('exercise:demo:demo-pull'), mapping: { status: 'related' } });
    expect(ses.find((s) => s.id === stableId('legacy:v1:session-exercise:2030-01-12:Leg curl'))).toMatchObject({ exercise_id: null, mapping: { status: 'ambiguous' } });
    db.close();
  });
});

describe('large payloads are stored in chunks (per-value IndexedDB size limits)', () => {
  it('a source spanning many chunks is stored, resumed from and exported byte-exactly', async () => {
    const { setChunkSizeForTests, chunkSize } = await import('./chunks');
    const original = chunkSize();
    setChunkSizeForTests(4096);
    try {
      const { db, repo } = await freshProfileDb();
      const bytes = toBytes(typicalV1Backup({ days: 30, photos: 2, photoBytes: 3000 }));
      await importBytes(repo, bytes);
      const src = (await db.legacy_sources.toArray())[0]!;
      expect(src.chunks).toBe(Math.ceil(bytes.length / 4096));
      expect(await db.blob_chunks.where('owner').equals(`source:${src.id}`).count()).toBe(src.chunks);
      expect(Array.from(await sourceBytes(repo, src.id))).toEqual(Array.from(bytes));
      await db.blob_chunks.delete(`source:${src.id}#000001`); // a missing part is detected, never silently tolerated
      await expect(sourceBytes(repo, src.id)).rejects.toThrow(/incomplete/);
      db.close();
    } finally {
      setChunkSizeForTests(original);
    }
  });
});
