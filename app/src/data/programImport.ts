import { canonicalJson, sha256Hex } from '../domain/canonical';
import { parseProgramText, type ProgramContent, type ProgramIssue } from '../domain/program/schema';
import type { ExerciseRow, ProgramRow, ProgramVersionRow } from './db';
import { ImmutableError, StalePreviewError } from './errors';
import { exerciseId, newId, programId, programVersionId } from './ids';
import type { Repository } from './repo';

// Program import (M2_PROPOSAL §1.5, §2; A16, A21). Preview validates and compares without writing;
// confirm writes in one transaction only if nothing changed since the preview. Identical content is a
// no-op (even an older version's content: nothing is reactivated). Changed content becomes a new
// immutable version. Exercise identities are stable across versions; a rename updates only the display
// name of the identity (revisioned), while every version and snapshot keeps the name it was created with.

export type ImportStatus = 'new-program' | 'new-version' | 'identical-current' | 'identical-older' | 'identical-deleted';

export type ImportPreview =
  | { ok: false; issues: ProgramIssue[] }
  | {
      ok: true;
      content: ProgramContent;
      contentSha256: string;
      programId: string;
      versionId: string;
      status: ImportStatus;
      changeCounter: number;
      program: { key: string; name: string };
      counts: { exercises: number; phases: number; prescriptions: number; optional: number; substitutions: number; mobility_routines: number };
      newExercises: string[];
      renamedExercises: { key: string; from: string; to: string }[];
      /** Exercise identities deleted locally; the import will not restore them unless the owner says so. */
      deletedExercises: string[];
      pending: { path: string; note: string }[];
    };

export async function previewProgramImport(repo: Repository, text: string): Promise<ImportPreview> {
  const parsed = parseProgramText(text);
  if (!parsed.ok) return { ok: false, issues: parsed.issues };
  const content = parsed.program;
  const contentSha256 = await sha256Hex(canonicalJson(content));
  const pid = programId(content.program.key);
  const versionId = programVersionId(content.program.key, contentSha256);

  // One read transaction, so the counter and the rows describe the same state.
  return repo.db.transaction('r', ['meta', 'programs', 'program_versions', 'exercises'], async () => {
    const changeCounter = await repo.changeCounter();
    const versions = await repo.db.program_versions.where('program_id').equals(pid).toArray();
    const existing = versions.find((v) => v.id === versionId);
    const live = versions.filter((v) => !v.deleted_at);
    const latest = live.reduce<ProgramVersionRow | null>((a, v) => (!a || v.import_seq > a.import_seq ? v : a), null);
    const status: ImportStatus = existing
      ? existing.deleted_at
        ? 'identical-deleted'
        : existing.id === latest?.id
          ? 'identical-current'
          : 'identical-older'
      : (await repo.db.programs.get(pid))
        ? 'new-version'
        : 'new-program';
    const rows = new Map((await repo.db.exercises.where('[program_id+key]').between([pid, ''], [pid, '￿']).toArray()).map((e) => [e.key, e]));
    const newExercises: string[] = [];
    const renamedExercises: { key: string; from: string; to: string }[] = [];
    const deletedExercises: string[] = [];
    for (const e of content.exercises) {
      const row = rows.get(e.key);
      if (!row) newExercises.push(e.key);
      else if (row.deleted_at) deletedExercises.push(e.key);
      else if (row.name !== e.name) renamedExercises.push({ key: e.key, from: row.name, to: e.name });
    }
    return {
      ok: true as const,
      content,
      contentSha256,
      programId: pid,
      versionId,
      status,
      changeCounter,
      program: { key: content.program.key, name: content.program.name },
      counts: {
        exercises: content.exercises.length,
        phases: content.phases.length,
        prescriptions: content.prescriptions.length,
        optional: content.prescriptions.filter((p) => p.optional).length,
        substitutions: content.substitutions.length,
        mobility_routines: content.mobility_routines.length,
      },
      newExercises,
      renamedExercises,
      deletedExercises,
      pending: content.pending,
    };
  });
}

export type ConfirmOptions = {
  /** Local date from which this version applies (YYYY-MM-DD). */
  effectiveFrom: string;
  /** Explicit owner choice to restore exercise identities that were deleted locally. */
  restoreDeletedExercises?: boolean;
};

export type ImportResult = { status: ImportStatus; versionId: string; changed: boolean };

export async function confirmProgramImport(repo: Repository, preview: Extract<ImportPreview, { ok: true }>, opts: ConfirmOptions): Promise<ImportResult> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.effectiveFrom)) throw new RangeError('Effective date must be YYYY-MM-DD');
  const { content, contentSha256, programId: pid, versionId } = preview;
  if (preview.deletedExercises.length && !opts.restoreDeletedExercises) {
    throw new ImmutableError(`Deleted exercises would be restored (${preview.deletedExercises.join(', ')}). Confirm explicitly to restore them.`);
  }
  return repo.write(['programs', 'exercises', 'program_versions'], async () => {
    if ((await repo.changeCounter()) !== preview.changeCounter) throw new StalePreviewError();
    const existing = await repo.db.program_versions.get(versionId);
    if (existing) return { status: preview.status, versionId, changed: false }; // identical content: no-op
    const prov = { source: 'program_import' as const, source_ref: `sha256:${contentSha256}` };

    repo.step('program');
    const program = await repo.db.programs.get(pid);
    if (!program) await repo.insert<ProgramRow>('programs', { id: pid, key: content.program.key, name: content.program.name }, prov);
    else if (program.name !== content.program.name && !program.deleted_at) {
      await repo.patch<ProgramRow>('programs', pid, program.revision, { name: content.program.name }, 'program renamed by import');
    }

    repo.step('exercises');
    for (const e of content.exercises) {
      const id = exerciseId(content.program.key, e.key);
      const row = await repo.db.exercises.get(id);
      if (!row) await repo.insert<ExerciseRow>('exercises', { id, program_id: pid, key: e.key, name: e.name }, prov);
      else if (row.deleted_at) {
        // Explicitly confirmed above: restore the identity as a new revision (history keeps the tombstone).
        await repo.db.record_revisions.add({ id: newId(), table: 'exercises', row_id: id, revision: row.revision, row, reason: 'restored by program import (owner confirmed)', recorded_at: repo.now() });
        const next = { ...row, name: e.name, deleted_at: null, revision: row.revision + 1, updated_at: repo.now() };
        await repo.db.exercises.put(next);
        await repo.enqueue('exercises', next, 'upsert', row.revision);
      } else if (row.name !== e.name) {
        await repo.patch<ExerciseRow>('exercises', id, row.revision, { name: e.name }, 'renamed in a new program version');
      }
    }

    repo.step('version');
    const seq = (await repo.db.program_versions.where('program_id').equals(pid).count()) + 1;
    await repo.insert<ProgramVersionRow>(
      'program_versions',
      { id: versionId, program_id: pid, program_key: content.program.key, content_sha256: contentSha256, effective_from: opts.effectiveFrom, import_seq: seq, format_version: 1, content },
      prov,
    );
    await repo.bump();
    return { status: preview.status, versionId, changed: true };
  });
}

/** All versions of a program, oldest first (immutable rows). */
export async function programVersions(repo: Repository, programKey: string): Promise<ProgramVersionRow[]> {
  const rows = await repo.db.program_versions.where('program_id').equals(programId(programKey)).toArray();
  return rows.sort((a, b) => a.import_seq - b.import_seq);
}
