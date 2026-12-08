import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../domain/canonical';
import type { ProgramContent } from '../domain/program/schema';
import { syntheticProgram } from '../test/syntheticProgram';
import { type ExerciseRow, type ProgramRow, type SvDb } from './db';
import { logicalDump } from './dump';
import { ImmutableError, NotFoundError, PreviewIntegrityError, ProfileMismatchError, StalePreviewError } from './errors';
import { exerciseId, programId } from './ids';
import { checkPreviewContent, confirmProgramImport, previewProgramImport, programVersions, type ImportPreview, type ValidPreview } from './programImport';
import type { Repository } from './repo';
import { planSession, recordSkillStage } from './sessions';
import { freshProfileDb, seed } from './testSupport';

// M2-09 (A16 immutable versions, idempotence, renames, effective dates, A21 stale previews),
// fault injection for imports, M2-32 no resurrection, snapshots never rewritten.

async function setup(onStep?: (s: string) => void): Promise<{ db: SvDb; repo: Repository }> {
  const { db, repo } = await freshProfileDb(onStep);
  return { db, repo };
}
const text = (mutate: (p: ReturnType<typeof syntheticProgram>) => void = () => {}) => {
  const p = syntheticProgram();
  mutate(p);
  return JSON.stringify(p, null, 2);
};
const ok = (p: ImportPreview) => {
  if (!p.ok) throw new Error(JSON.stringify(p.issues));
  return p;
};
async function importText(repo: Repository, t: string, effectiveFrom = '2030-01-01') {
  return confirmProgramImport(repo, ok(await previewProgramImport(repo, t)), { effectiveFrom });
}

describe('preview (dry run)', () => {
  it('validates and summarizes without writing anything', async () => {
    const { db, repo } = await setup();
    const before = await logicalDump(db);
    const p = ok(await previewProgramImport(repo, text()));
    expect(p).toMatchObject({ status: 'new-program', program: { key: 'demo' }, counts: { exercises: 10, phases: 3, prescriptions: 11, optional: 2, substitutions: 3, mobility_routines: 2 } });
    expect(p.newExercises).toHaveLength(10);
    expect(p.pending).toEqual([{ path: 'exercises.demo-alt-only.load', note: 'load convention to be confirmed' }]);
    expect(await logicalDump(db)).toEqual(before);
    db.close();
  });

  it('returns readable issues for invalid files and writes nothing', async () => {
    const { db, repo } = await setup();
    const p = await previewProgramImport(repo, text((x) => (x.prescriptions[0]!.exercise = 'missing')));
    expect(p).toMatchObject({ ok: false, issues: [expect.objectContaining({ path: 'prescriptions.0.exercise', message: 'Unknown exercise "missing"' })] });
    expect(await db.program_versions.count()).toBe(0);
    db.close();
  });
});

describe('immutable, content-hashed versions (A16)', () => {
  it('identical content is idempotent regardless of formatting; nothing changes on re-import', async () => {
    const { db, repo } = await setup();
    const first = await importText(repo, text());
    expect(first).toMatchObject({ status: 'new-program', changed: true });
    const after = await logicalDump(db);
    const compact = JSON.stringify(JSON.parse(text())); // same content, different whitespace
    const reordered = canonicalJson(JSON.parse(text())); // same content, keys reordered
    for (const t of [text(), compact, reordered]) {
      const again = await importText(repo, t);
      expect(again).toEqual({ status: 'identical-current', versionId: first.versionId, changed: false });
    }
    expect(await logicalDump(db)).toEqual(after);
    db.close();
  });

  it('changed content creates a new immutable version; earlier versions are untouched', async () => {
    const { db, repo } = await setup();
    const v1 = await importText(repo, text(), '2030-01-01');
    const v1Row = structuredClone(await db.program_versions.get(v1.versionId));
    const v2 = await importText(repo, text((p) => (p.prescriptions[1]!.by_phase.build = { sets: 4 })), '2030-02-01');
    expect(v2).toMatchObject({ status: 'new-version', changed: true });
    expect(v2.versionId).not.toBe(v1.versionId);
    expect(await db.program_versions.get(v1.versionId)).toEqual(v1Row);
    const versions = await programVersions(repo, 'demo');
    expect(versions.map((v) => [v.import_seq, v.effective_from])).toEqual([[1, '2030-01-01'], [2, '2030-02-01']]);
    // Re-importing the older content is a no-op: it is not reactivated.
    expect(await importText(repo, text(), '2030-03-01')).toEqual({ status: 'identical-older', versionId: v1.versionId, changed: false });
    expect(await db.program_versions.count()).toBe(2);
    db.close();
  });

  it('a renamed exercise keeps its stable identity; old versions and snapshots keep the old name', async () => {
    const { db, repo } = await setup();
    await importText(repo, text(), '2030-01-01');
    const before = await planSession(repo, 'demo', '2030-01-21');
    const snapBefore = structuredClone(before.prescription_snapshot);
    const id = exerciseId('demo', 'demo-squat');
    const renamed = text((p) => (p.exercises[0]!.name = 'Demo back squat'));
    const preview = ok(await previewProgramImport(repo, renamed));
    expect(preview.renamedExercises).toEqual([{ key: 'demo-squat', from: 'Demo squat', to: 'Demo back squat' }]);
    await confirmProgramImport(repo, preview, { effectiveFrom: '2030-02-01' });
    expect(await db.exercises.get(id)).toMatchObject({ key: 'demo-squat', name: 'Demo back squat', revision: 2 });
    expect(await db.exercises.count()).toBe(10); // no new identity
    const [v1, v2] = await programVersions(repo, 'demo');
    expect((v1!.content as ProgramContent).exercises[0]!.name).toBe('Demo squat');
    expect((v2!.content as ProgramContent).exercises[0]!.name).toBe('Demo back squat');
    expect((await db.sessions.get(before.id))!.prescription_snapshot).toEqual(snapBefore);
    // Effective dates: before the new version the old name applies, from it the new one.
    const jan = (await planSession(repo, 'demo', '2030-01-28')).prescription_snapshot as { resolution: { items: { exercise: { name: string } }[] } };
    const feb = (await planSession(repo, 'demo', '2030-02-04')).prescription_snapshot as { resolution: { items: { exercise: { name: string } }[] } };
    expect(jan.resolution.items.map((i) => i.exercise.name)).toContain('Demo squat');
    expect(feb.resolution.items.map((i) => i.exercise.name)).toContain('Demo back squat');
    expect(await db.record_revisions.where('[table+row_id]').equals(['exercises', id]).count()).toBe(1);
    db.close();
  });
});

describe('stale previews and conflicts (A21)', () => {
  it('a preview is rejected if any data changed before confirmation', async () => {
    const { db, repo } = await setup();
    const preview = ok(await previewProgramImport(repo, text()));
    await seed(repo, 'programs', { key: 'unrelated', name: 'Other' }); // e.g. another tab
    await expect(confirmProgramImport(repo, preview, { effectiveFrom: '2030-01-01' })).rejects.toBeInstanceOf(StalePreviewError);
    expect(await db.program_versions.count()).toBe(0);
    const fresh = ok(await previewProgramImport(repo, text()));
    expect((await confirmProgramImport(repo, fresh, { effectiveFrom: '2030-01-01' })).changed).toBe(true);
    db.close();
  });

  it('two previews of different content: the second confirm is stale after the first commits', async () => {
    const { db, repo } = await setup();
    const a = ok(await previewProgramImport(repo, text()));
    const b = ok(await previewProgramImport(repo, text((p) => (p.program.name = 'Other name'))));
    await confirmProgramImport(repo, a, { effectiveFrom: '2030-01-01' });
    await expect(confirmProgramImport(repo, b, { effectiveFrom: '2030-01-01' })).rejects.toBeInstanceOf(StalePreviewError);
    db.close();
  });

  it('rejects a malformed effective date', async () => {
    const { db, repo } = await setup();
    const preview = ok(await previewProgramImport(repo, text()));
    for (const bad of ['01/01/2030', '2030-02-29', '2028-02-30', '2030-13-01', '2030-04-31', '2030-00-10', '2030-1-1', '']) {
      await expect(confirmProgramImport(repo, preview, { effectiveFrom: bad }), bad).rejects.toThrow(/real calendar date/);
    }
    expect(await db.program_versions.count()).toBe(0);
    expect((await confirmProgramImport(repo, preview, { effectiveFrom: '2028-02-29' })).changed).toBe(true); // a real leap day
    db.close();
  });
});

describe('import is atomic (M2-06)', () => {
  for (const step of ['program', 'row', 'exercises', 'version', 'outbox', 'counter']) {
    it(`failure at "${step}" leaves the database logically unchanged (new program and new version)`, async () => {
      for (const existing of [false, true]) {
        let armed = false;
        const { db, repo } = await setup((s) => {
          if (armed && s === step) throw new Error(`injected at ${s}`);
        });
        if (existing) await importText(repo, text());
        const before = await logicalDump(db);
        const preview = ok(await previewProgramImport(repo, text((p) => (p.exercises[0]!.name = 'Changed'))));
        armed = true;
        await expect(confirmProgramImport(repo, preview, { effectiveFrom: '2030-02-01' })).rejects.toThrow(`injected at ${step}`);
        expect(await logicalDump(db)).toEqual(before);
        db.close();
      }
    });
  }
});

describe('tombstoned identities are not resurrected (A24, M2-32)', () => {
  it('re-import requires explicit confirmation to restore a deleted exercise', async () => {
    const { db, repo } = await setup();
    await importText(repo, text());
    const id = exerciseId('demo', 'demo-calf');
    const row = (await db.exercises.get(id)) as ExerciseRow;
    await repo.remove('exercises', id, row.revision, 'owner deleted');
    const changed = text((p) => (p.program.name = 'v2'));
    const preview = ok(await previewProgramImport(repo, changed));
    expect(preview.deletedExercises).toEqual(['demo-calf']);
    await expect(confirmProgramImport(repo, preview, { effectiveFrom: '2030-02-01' })).rejects.toBeInstanceOf(ImmutableError);
    expect((await db.exercises.get(id))!.deleted_at).not.toBeNull();
    await confirmProgramImport(repo, preview, { effectiveFrom: '2030-02-01', restoreDeletedExercises: true });
    expect(await db.exercises.get(id)).toMatchObject({ deleted_at: null, revision: 3 });
    expect(await db.record_revisions.where('[table+row_id]').equals(['exercises', id]).count()).toBe(2);
    db.close();
  });
});

describe('sessions and manual skill stages', () => {
  it('planned sessions freeze the resolved prescription; there is no version before the first effective date', async () => {
    const { db, repo } = await setup();
    const { versionId } = await importText(repo, text(), '2030-01-07');
    await expect(planSession(repo, 'demo', '2030-01-06')).rejects.toThrow(/No program version/);
    const s = await planSession(repo, 'demo', '2030-01-07', { includeOptional: ['gym-mon-skill'] });
    expect(s.prescription_snapshot).toMatchObject({ program_version_id: versionId, resolution: { phase: { key: 'base' } } });
    expect(Object.isFrozen(s.prescription_snapshot)).toBe(true);
    db.close();
  });

  it('skill stages are recorded manually and validated; nothing advances automatically', async () => {
    const { db, repo } = await setup();
    const { versionId } = await importText(repo, text());
    await expect(recordSkillStage(repo, versionId, 'demo-pathway', 'nope')).rejects.toThrow(/Unknown skill stage/);
    const r = await recordSkillStage(repo, versionId, 'demo-pathway', 'foundation', 'set by owner');
    expect(r).toMatchObject({ pathway_key: 'demo-pathway', stage_key: 'foundation', source: 'manual' });
    expect(await db.skill_stage_log.count()).toBe(1);
    db.close();
  });
});

describe('deleted programs stay deleted unless explicitly restored (F3)', () => {
  it('a new or identical version for a deleted program is refused; sessions and skill stages too; history kept', async () => {
    const { db, repo } = await setup();
    const v1 = await importText(repo, text());
    const pid = programId('demo');
    const prog = (await db.programs.get(pid)) as ProgramRow;
    await repo.remove('programs', pid, prog.revision, 'owner deleted');
    await expect(planSession(repo, 'demo', '2030-01-07')).rejects.toThrow(/deleted/);
    await expect(recordSkillStage(repo, v1.versionId, 'demo-pathway', 'foundation')).rejects.toThrow(/deleted/);

    const changed = ok(await previewProgramImport(repo, text((p) => (p.program.name = 'Changed'))));
    expect(changed).toMatchObject({ status: 'new-version', programDeleted: true });
    await expect(confirmProgramImport(repo, changed, { effectiveFrom: '2030-02-01' })).rejects.toThrow(/was deleted on this device/);
    const identical = ok(await previewProgramImport(repo, text()));
    await expect(confirmProgramImport(repo, identical, { effectiveFrom: '2030-02-01' })).rejects.toThrow(/was deleted on this device/);
    expect(await db.program_versions.count()).toBe(1);
    expect((await db.programs.get(pid))!.deleted_at).not.toBeNull();
    expect(await db.sessions.count()).toBe(0);
    db.close();
  });

  it('explicit restore revives the program (revisioned), keeps old versions and adds the new one', async () => {
    const { db, repo } = await setup();
    const v1 = await importText(repo, text());
    const pid = programId('demo');
    await repo.remove('programs', pid, 1, 'owner deleted');
    const changed = ok(await previewProgramImport(repo, text((p) => (p.program.name = 'Changed'))));
    const r = await confirmProgramImport(repo, changed, { effectiveFrom: '2030-02-01', restoreDeletedProgram: true });
    expect(r.changed).toBe(true);
    expect(await db.programs.get(pid)).toMatchObject({ deleted_at: null, name: 'Changed', revision: 3 });
    expect((await programVersions(repo, 'demo')).map((v) => v.id)).toEqual([v1.versionId, r.versionId]);
    expect(await db.record_revisions.where('[table+row_id]').equals(['programs', pid]).count()).toBe(2);
    expect((await planSession(repo, 'demo', '2030-02-04')).program_version_id).toBe(r.versionId);
    db.close();
  });
});

describe('preview integrity (F4)', () => {
  it('previews are frozen: mutating one throws', async () => {
    const { db, repo } = await setup();
    const p = ok(await previewProgramImport(repo, text()));
    expect(Object.isFrozen(p) && Object.isFrozen(p.content) && Object.isFrozen(p.content.prescriptions[0])).toBe(true);
    expect(() => ((p as { contentSha256: string }).contentSha256 = 'x')).toThrow(TypeError);
    expect(() => ((p.content.prescriptions[0]!.by_phase as Record<string, unknown>).base = { sets: 50 })).toThrow(TypeError);
    db.close();
  });

  it('a forged or copied preview is refused, even with valid content', async () => {
    const { db, repo } = await setup();
    const p = ok(await previewProgramImport(repo, text()));
    const forged = structuredClone(p) as ValidPreview;
    await expect(confirmProgramImport(repo, forged, { effectiveFrom: '2030-01-01' })).rejects.toBeInstanceOf(PreviewIntegrityError);
    expect(await db.program_versions.count()).toBe(0);
    db.close();
  });

  it('a preview from another profile cannot be confirmed in this one', async () => {
    const a = await setup();
    const b = await setup();
    const p = ok(await previewProgramImport(a.repo, text()));
    await expect(confirmProgramImport(b.repo, p, { effectiveFrom: '2030-01-01' })).rejects.toBeInstanceOf(ProfileMismatchError);
    expect(await b.db.program_versions.count()).toBe(0);
    a.db.close();
    b.db.close();
  });

  it('content checks catch invalid content, wrong hashes and mismatched identifiers', async () => {
    const { db, repo } = await setup();
    const good = structuredClone(ok(await previewProgramImport(repo, text()))) as ValidPreview;
    await expect(checkPreviewContent(good)).resolves.toBeTruthy();
    const invalid = structuredClone(good);
    (invalid.content.prescriptions[0] as { exercise: string }).exercise = 'missing';
    await expect(checkPreviewContent(invalid)).rejects.toThrow(/no longer valid/);
    const changedSets = structuredClone(good);
    (changedSets.content.prescriptions[1]!.by_phase as Record<string, unknown>).base = { sets: 5 }; // valid but different
    await expect(checkPreviewContent(changedSets)).rejects.toThrow(/checksum/);
    await expect(checkPreviewContent({ ...good, contentSha256: '0'.repeat(64) })).rejects.toThrow(/checksum/);
    await expect(checkPreviewContent({ ...good, programId: programId('other') })).rejects.toThrow(/identifiers/);
    await expect(checkPreviewContent({ ...good, versionId: programId('other') })).rejects.toThrow(/identifiers/);
    db.close();
  });

  it('deleted-exercise restoration is decided from the database at confirm time, not from the preview', async () => {
    const { db, repo } = await setup();
    await importText(repo, text());
    const preview = ok(await previewProgramImport(repo, text((p) => (p.program.name = 'v2'))));
    expect(preview.deletedExercises).toEqual([]);
    // Delete an exercise after the preview, then put the counter back so the stale-preview check alone
    // would not notice: confirm must still see the deletion in the database.
    const counter = await repo.changeCounter();
    await repo.remove('exercises', exerciseId('demo', 'demo-calf'), 1, 'owner deleted');
    await db.meta.put({ key: 'change_counter', value: counter });
    await expect(confirmProgramImport(repo, preview, { effectiveFrom: '2030-02-01' })).rejects.toThrow(/Deleted exercises would be restored \(demo-calf\)/);
    db.close();
  });
});

describe('sessions and dates (F1, F5)', () => {
  it('session dates must be real calendar dates; unknown programs are reported', async () => {
    const { db, repo } = await setup();
    await importText(repo, text());
    for (const bad of ['2030-02-30', '2030-13-01', 'tomorrow']) await expect(planSession(repo, 'demo', bad), bad).rejects.toThrow(/real calendar date/);
    await expect(planSession(repo, 'nope', '2030-01-07')).rejects.toBeInstanceOf(NotFoundError);
    db.close();
  });

  it('sessions planned while an import commits always snapshot one whole, existing version', async () => {
    const { db, repo } = await setup();
    await importText(repo, text(), '2030-01-01');
    const preview = ok(await previewProgramImport(repo, text((p) => (p.exercises[0]!.name = 'Renamed squat'))));
    const results = await Promise.allSettled([
      planSession(repo, 'demo', '2030-02-04'),
      confirmProgramImport(repo, preview, { effectiveFrom: '2030-02-01' }),
      planSession(repo, 'demo', '2030-02-04'),
    ]);
    const imp = results[1]!;
    if (imp.status === 'rejected') expect(imp.reason).toBeInstanceOf(StalePreviewError); // never a partial import
    const versions = await programVersions(repo, 'demo');
    for (const r of [results[0]!, results[2]!]) {
      expect(r.status).toBe('fulfilled');
      const snap = (r as PromiseFulfilledResult<{ prescription_snapshot: unknown }>).value.prescription_snapshot as { program_version_id: string; content_sha256: string };
      expect(snap.content_sha256).toBe(versions.find((v) => v.id === snap.program_version_id)!.content_sha256);
    }
    db.close();
  });
});
