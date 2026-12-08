import { canonicalJson, deepFreeze, sha256Hex } from '../domain/canonical';
import { assertLocalDate } from '../domain/dates';
import { parseProgram, parseProgramText, type ProgramContent, type ProgramIssue } from '../domain/program/schema';
import type { ExerciseRow, ProgramRow, ProgramVersionRow } from './db';
import { ImmutableError, PreviewIntegrityError, ProfileMismatchError, StalePreviewError } from './errors';
import { exerciseId, programId, programVersionId } from './ids';
import type { Repository } from './repo';

// Program import (M2_PROPOSAL §1.5, §2; A16, A21; review F1, F3, F4).
// Preview validates and compares without writing. The returned preview is deep-frozen and registered as
// issued by this app session for one profile; confirm accepts only such previews, re-validates and
// re-hashes their content (outside the write transaction) and checks the derived ids, then writes in one
// transaction only if nothing changed since the preview. Deleted programs and exercises are derived from
// the database at confirm time and are never restored without an explicit owner choice.
// Identical content is a no-op (even an older version's content: nothing is reactivated). Changed content
// becomes a new immutable version. Exercise identities are stable across versions.

export type ImportStatus = 'new-program' | 'new-version' | 'identical-current' | 'identical-older' | 'identical-deleted';

export type ValidPreview = {
  readonly ok: true;
  readonly profileId: string;
  readonly content: ProgramContent;
  readonly contentSha256: string;
  readonly programId: string;
  readonly versionId: string;
  readonly status: ImportStatus;
  readonly changeCounter: number;
  readonly program: { key: string; name: string };
  readonly counts: { exercises: number; phases: number; prescriptions: number; optional: number; substitutions: number; mobility_routines: number };
  readonly newExercises: readonly string[];
  readonly renamedExercises: readonly { key: string; from: string; to: string }[];
  /** The program itself was deleted on this device; importing needs an explicit restore. */
  readonly programDeleted: boolean;
  /** Exercise identities deleted locally; the import will not restore them unless the owner says so. */
  readonly deletedExercises: readonly string[];
  readonly pending: readonly { path: string; note: string }[];
};
export type ImportPreview = { ok: false; issues: ProgramIssue[] } | ValidPreview;

/** Previews issued by this module, with the database they were made against. */
const issued = new WeakMap<object, { profileId: string; dbName: string }>();

export async function previewProgramImport(repo: Repository, text: string): Promise<ImportPreview> {
  const parsed = parseProgramText(text);
  if (!parsed.ok) return { ok: false, issues: parsed.issues };
  const content = parsed.program;
  const contentSha256 = await sha256Hex(canonicalJson(content));
  const pid = programId(content.program.key);
  const versionId = programVersionId(content.program.key, contentSha256);

  // One read transaction, so the counter and the rows describe the same state.
  const preview = await repo.db.transaction('r', ['meta', 'programs', 'program_versions', 'exercises'], async () => {
    const changeCounter = await repo.changeCounter();
    const program = await repo.db.programs.get(pid);
    const versions = await repo.db.program_versions.where('program_id').equals(pid).toArray();
    const existing = versions.find((v) => v.id === versionId);
    const latest = versions.filter((v) => !v.deleted_at).reduce<ProgramVersionRow | null>((a, v) => (!a || v.import_seq > a.import_seq ? v : a), null);
    const status: ImportStatus = existing
      ? existing.deleted_at
        ? 'identical-deleted'
        : existing.id === latest?.id
          ? 'identical-current'
          : 'identical-older'
      : program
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
      profileId: repo.profileId,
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
      programDeleted: !!program?.deleted_at,
      deletedExercises,
      pending: content.pending,
    };
  });
  deepFreeze(preview);
  issued.set(preview, { profileId: repo.profileId, dbName: repo.db.name });
  return preview;
}

/**
 * Re-check a preview before writing (F4): issued by this session for this profile, content still valid,
 * hash and deterministic ids consistent with the content. Returns the re-validated content.
 */
export async function verifyPreview(repo: Repository, preview: ValidPreview): Promise<ProgramContent> {
  const origin = issued.get(preview);
  if (!origin) throw new PreviewIntegrityError('This preview was not created by this app session. Choose the file again to make a new preview.');
  if (origin.profileId !== repo.profileId || origin.dbName !== repo.db.name || preview.profileId !== repo.profileId) {
    throw new ProfileMismatchError('This preview', repo.profileId);
  }
  return checkPreviewContent(preview);
}

/** The content-level part of `verifyPreview` (also used directly in tests of forged previews). */
export async function checkPreviewContent(preview: ValidPreview): Promise<ProgramContent> {
  const parsed = parseProgram(preview.content);
  if (!parsed.ok) throw new PreviewIntegrityError(`Preview content is no longer valid: ${parsed.issues[0]?.path}: ${parsed.issues[0]?.message}`);
  const content = parsed.program;
  const sha = await sha256Hex(canonicalJson(content));
  if (sha !== preview.contentSha256) throw new PreviewIntegrityError('Preview content does not match its checksum.');
  if (programId(content.program.key) !== preview.programId || programVersionId(content.program.key, sha) !== preview.versionId) {
    throw new PreviewIntegrityError('Preview identifiers do not match its content.');
  }
  return content;
}

export type ConfirmOptions = {
  /** Local date from which this version applies (a real calendar date, YYYY-MM-DD). */
  effectiveFrom: string;
  /** Explicit owner choice to restore a program that was deleted on this device (history is kept). */
  restoreDeletedProgram?: boolean;
  /** Explicit owner choice to restore exercise identities that were deleted locally. */
  restoreDeletedExercises?: boolean;
};

export type ImportResult = { status: ImportStatus; versionId: string; changed: boolean };

export async function confirmProgramImport(repo: Repository, preview: ValidPreview, opts: ConfirmOptions): Promise<ImportResult> {
  assertLocalDate(opts.effectiveFrom, 'Effective date');
  const content = await verifyPreview(repo, preview); // validation and hashing happen outside the transaction
  const { contentSha256, programId: pid, versionId } = preview;
  const ops = repo.internal;

  return ops.write(async () => {
    if ((await repo.changeCounter()) !== preview.changeCounter) throw new StalePreviewError();
    const prov = { source: 'program_import' as const, source_ref: `sha256:${contentSha256}` };

    // Deleted parents and identities are derived from the database now, not from the preview.
    ops.step('program');
    const program = await repo.db.programs.get(pid);
    if (program?.deleted_at && !opts.restoreDeletedProgram) {
      throw new ImmutableError(`The program "${program.name}" was deleted on this device. Choose “restore the program” to import it again; its history is kept.`);
    }
    const deleted: string[] = [];
    for (const e of content.exercises) if ((await repo.db.exercises.get(exerciseId(content.program.key, e.key)))?.deleted_at) deleted.push(e.key);
    if (deleted.length && !opts.restoreDeletedExercises) {
      throw new ImmutableError(`Deleted exercises would be restored (${deleted.join(', ')}). Confirm explicitly to restore them.`);
    }

    const existing = await repo.db.program_versions.get(versionId);
    if (existing && !program?.deleted_at) return { status: preview.status, versionId, changed: false }; // identical content: no-op

    if (!program) await ops.insert<ProgramRow>('programs', { id: pid, key: content.program.key, name: content.program.name }, prov);
    else if (program.deleted_at) await ops.restore<ProgramRow>('programs', pid, program.revision, { name: content.program.name }, 'restored by program import (owner confirmed)');
    else if (program.name !== content.program.name) await ops.patch<ProgramRow>('programs', pid, program.revision, { name: content.program.name }, 'program renamed by import');

    ops.step('exercises');
    for (const e of content.exercises) {
      const id = exerciseId(content.program.key, e.key);
      const row = await repo.db.exercises.get(id);
      if (!row) await ops.insert<ExerciseRow>('exercises', { id, program_id: pid, key: e.key, name: e.name }, prov);
      else if (row.deleted_at) await ops.restore<ExerciseRow>('exercises', id, row.revision, { name: e.name }, 'restored by program import (owner confirmed)');
      else if (row.name !== e.name) await ops.patch<ExerciseRow>('exercises', id, row.revision, { name: e.name }, 'renamed in a new program version');
    }

    if (!existing) {
      ops.step('version');
      const seq = (await repo.db.program_versions.where('program_id').equals(pid).count()) + 1;
      await ops.insert<ProgramVersionRow>(
        'program_versions',
        { id: versionId, program_id: pid, program_key: content.program.key, content_sha256: contentSha256, effective_from: opts.effectiveFrom, import_seq: seq, format_version: 1, content },
        prov,
      );
    }
    await ops.bump();
    return { status: preview.status, versionId, changed: true };
  });
}

/** All versions of a program, oldest first (immutable rows). */
export async function programVersions(repo: Repository, programKey: string): Promise<ProgramVersionRow[]> {
  const rows = await repo.db.program_versions.where('program_id').equals(programId(programKey)).toArray();
  return rows.sort((a, b) => a.import_seq - b.import_seq);
}
