import { buildSnapshot, resolveSession, versionFor, type ResolveOptions } from '../domain/program/resolve';
import type { ProgramContent } from '../domain/program/schema';
import type { SessionRow, SkillStageRow } from './db';
import { NotFoundError } from './errors';
import { programVersions } from './programImport';
import type { Repository } from './repo';

// Sessions store only a frozen prescription snapshot in M2a (no logging UI until M4). Once written, the
// snapshot is never rewritten, whatever later program versions say.

export async function planSession(repo: Repository, programKey: string, localDate: string, opts: ResolveOptions = {}): Promise<SessionRow> {
  const version = versionFor(await programVersions(repo, programKey), localDate);
  if (!version) throw new NotFoundError(`No program version is in effect on ${localDate}`);
  const resolution = resolveSession(version.content as ProgramContent, localDate, opts);
  const snapshot = buildSnapshot(version, resolution, repo.now());
  return repo.create<SessionRow>(
    'sessions',
    { local_date: localDate, status: 'planned', program_version_id: version.id, prescription_snapshot: snapshot },
    { source: 'manual' },
  );
}

/** Manual skill-stage record (R8): append-only; the app never advances a stage by itself. */
export async function recordSkillStage(repo: Repository, versionId: string, pathwayKey: string, stageKey: string, note: string | null = null): Promise<SkillStageRow> {
  const version = await repo.db.program_versions.get(versionId);
  const pathway = (version?.content as ProgramContent | undefined)?.skill_pathways.find((p) => p.key === pathwayKey);
  if (!pathway?.stages.some((s) => s.key === stageKey)) throw new NotFoundError(`Unknown skill stage ${pathwayKey}/${stageKey}`);
  return repo.create<SkillStageRow>(
    'skill_stage_log',
    { pathway_key: pathwayKey, stage_key: stageKey, program_version_id: versionId, recorded_at: repo.now(), note },
    { source: 'manual' },
  );
}
