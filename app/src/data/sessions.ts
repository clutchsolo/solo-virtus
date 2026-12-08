import { assertLocalDate } from '../domain/dates';
import { buildSnapshot, resolveSession, versionFor, type ResolveOptions } from '../domain/program/resolve';
import type { ProgramContent } from '../domain/program/schema';
import type { ProgramVersionRow, SessionRow, SkillStageRow } from './db';
import { ImmutableError, NotFoundError } from './errors';
import { programId } from './ids';
import type { Repository } from './repo';

// Sessions store only a frozen prescription snapshot in M2a (no logging UI until M4). The version lookup,
// deletion checks, resolution and insert happen in ONE transaction, so a concurrent import or delete in
// another tab cannot produce a snapshot of a version that is no longer in force (F5). Resolution is pure
// and synchronous, so it is safe inside the transaction.

export async function planSession(repo: Repository, programKey: string, localDate: string, opts: ResolveOptions = {}): Promise<SessionRow> {
  assertLocalDate(localDate, 'Session date');
  const ops = repo.internal;
  return ops.write(async () => {
    const pid = programId(programKey);
    const program = await repo.db.programs.get(pid);
    if (!program) throw new NotFoundError(`No program "${programKey}" on this device`);
    if (program.deleted_at) throw new ImmutableError(`The program "${program.name}" was deleted; restore it before planning sessions`);
    const versions = await repo.db.program_versions.where('program_id').equals(pid).toArray();
    const version = versionFor(versions, localDate);
    if (!version) throw new NotFoundError(`No program version is in effect on ${localDate}`);
    const resolution = resolveSession(version.content as ProgramContent, localDate, opts);
    const snapshot = buildSnapshot(version, resolution, ops.now());
    const row = await ops.insert<SessionRow>(
      'sessions',
      { local_date: localDate, status: 'planned', program_version_id: version.id, prescription_snapshot: snapshot },
      { source: 'manual' },
    );
    await ops.bump();
    return row;
  });
}

/** Manual skill-stage record (R8): append-only; the app never advances a stage by itself. */
export async function recordSkillStage(repo: Repository, versionId: string, pathwayKey: string, stageKey: string, note: string | null = null): Promise<SkillStageRow> {
  const ops = repo.internal;
  return ops.write(async () => {
    const version = (await repo.db.program_versions.get(versionId)) as ProgramVersionRow | undefined;
    if (!version || version.deleted_at) throw new NotFoundError(`Program version ${versionId} not found`);
    const program = await repo.db.programs.get(version.program_id);
    if (!program || program.deleted_at) throw new ImmutableError('The program was deleted; restore it before recording skill stages');
    const pathway = (version.content as ProgramContent).skill_pathways.find((p) => p.key === pathwayKey);
    if (!pathway?.stages.some((s) => s.key === stageKey)) throw new NotFoundError(`Unknown skill stage ${pathwayKey}/${stageKey}`);
    const row = await ops.insert<SkillStageRow>(
      'skill_stage_log',
      { pathway_key: pathwayKey, stage_key: stageKey, program_version_id: versionId, recorded_at: ops.now(), note },
      { source: 'manual' },
    );
    await ops.bump();
    return row;
  });
}
