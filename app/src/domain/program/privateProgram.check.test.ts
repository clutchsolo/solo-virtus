import 'fake-indexeddb/auto';
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openProfileDb } from '../../data/db';
import { newId } from '../../data/ids';
import { confirmProgramImport, previewProgramImport } from '../../data/programImport';
import { Repository } from '../../data/repo';
import { canonicalJson, sha256Hex } from '../canonical';
import { parseAliasFile } from '../legacy/aliases';
import { isoWeekday, resolveSession, totalSets } from './resolve';
import { parseProgramText } from './schema';

// Opt-in validation of a PRIVATE program file kept outside the repository (AUTH-4 §7). Skipped unless
//   SV_PROGRAM_FILE=<path> [SV_ALIAS_FILE=<path>] [SV_PROGRAM_REPORT=<path>] npx vitest run privateProgram
// It contains no owner data; the file and the report stay wherever the owner keeps them.
const file = process.env.SV_PROGRAM_FILE;

describe.skipIf(!file)('private program file validation', () => {
  it('validates against the M2a schema and resolves every day of every phase', async () => {
    const text = readFileSync(file!, 'utf8');
    const parsed = parseProgramText(text);
    const report: Record<string, unknown> = { file: file!.split(/[\\/]/).pop(), valid: parsed.ok };
    if (!parsed.ok) {
      report.issues = parsed.issues;
      if (process.env.SV_PROGRAM_REPORT) writeFileSync(process.env.SV_PROGRAM_REPORT, JSON.stringify(report, null, 2));
      expect(parsed.issues).toEqual([]);
      return;
    }
    const p = parsed.program;
    report.content_sha256 = await sha256Hex(canonicalJson(p));
    const phases: Record<string, unknown> = {};
    for (const ph of p.phases) {
      // One full week of the phase (or the days it has, if shorter); open phases use their first week.
      const start = Date.parse(`${ph.start}T00:00:00Z`);
      const days = [...Array(7)].map((_, i) => new Date(start + i * 86_400_000).toISOString().slice(0, 10)).filter((d) => ph.end === null || d <= ph.end);
      const mandatoryRx = p.prescriptions.filter((x) => !x.optional && x.by_phase[ph.key]);
      const expected = mandatoryRx.reduce((s, x) => s + ('sets' in x.by_phase[ph.key]! ? (x.by_phase[ph.key] as { sets: number }).sets : 0), 0);
      let resolved = 0;
      let withSkill = 0;
      const covered = new Set<number>();
      const skillKeys = p.prescriptions.filter((x) => x.replaces).map((x) => x.key);
      for (const d of days) {
        covered.add(isoWeekday(d));
        const r = resolveSession(p, d);
        expect(r.phase?.key, d).toBe(ph.key);
        resolved += totalSets(r);
        const s = resolveSession(p, d, { includeOptional: skillKeys, replacementSets: Object.fromEntries(skillKeys.map((k) => [k, 3])) });
        withSkill += totalSets(s);
        for (const i of r.items) if (['power', 'skill', 'core', 'carry', 'mobility'].includes(i.role)) expect(i.effort.kind).not.toBe('rir');
      }
      const fullWeek = covered.size === 7;
      if (fullWeek) {
        expect(resolved, `${ph.key} mandatory sets`).toBe(expected);
        expect(withSkill, `${ph.key} skill work does not add volume`).toBe(expected);
      }
      phases[ph.key] = { days: days.length, mandatory_sets_matrix: expected, mandatory_sets_resolved: fullWeek ? resolved : 'partial week', with_optional_skill: fullWeek ? withSkill : 'partial week' };
    }
    report.phases = phases;
    report.counts = {
      exercises: p.exercises.length,
      prescriptions: p.prescriptions.length,
      optional: p.prescriptions.filter((x) => x.optional).length,
      substitutions: p.substitutions.length,
      mobility_routines: p.mobility_routines.length,
      conditioning_templates: p.conditioning.length,
    };
    report.unilateral_targets_per_side = p.prescriptions.every((x) => {
      const ex = p.exercises.find((e) => e.key === x.exercise)!;
      return x.target.kind === 'pending' || (ex.laterality === 'unilateral') === (x.target.per === 'side');
    });
    report.pending = p.pending;

    // Through the real import path, in a throwaway in-memory database: new program, then idempotent.
    const checkProfile = newId();
    const opened = await openProfileDb(`sv2-p-${checkProfile}`);
    if (opened.status !== 'ready') throw new Error(opened.status);
    const repo = new Repository(opened.db, checkProfile);
    const first = await previewProgramImport(repo, text);
    if (!first.ok) throw new Error('preview failed');
    const imported = await confirmProgramImport(repo, first, { effectiveFrom: p.phases[0]!.start });
    const again = await previewProgramImport(repo, text);
    report.import = { first: imported.status, changed: imported.changed, reimport: again.ok ? again.status : 'invalid' };
    expect(again.ok && again.status).toBe('identical-current');
    opened.db.close();
    if (process.env.SV_ALIAS_FILE) {
      const aliases = parseAliasFile(readFileSync(process.env.SV_ALIAS_FILE, 'utf8'));
      expect(aliases.ok ? [] : aliases.issues).toEqual([]);
      if (aliases.ok) {
        expect(aliases.file.program_key).toBe(p.program.key);
        const keys = new Set(p.exercises.map((e) => e.key));
        expect(aliases.file.aliases.filter((x) => !keys.has(x.exercise)).map((x) => x.key)).toEqual([]);
        report.aliases = {
          count: aliases.file.aliases.length,
          legacy_names: new Set(aliases.file.aliases.map((x) => x.legacy_name)).size,
          related: aliases.file.aliases.filter((x) => x.relation === 'related').map((x) => x.legacy_name),
          context_bound: aliases.file.aliases.filter((x) => x.when).length,
        };
      }
    }
    if (process.env.SV_PROGRAM_REPORT) writeFileSync(process.env.SV_PROGRAM_REPORT, JSON.stringify(report, null, 2));
    console.log(`Program file valid. ${p.prescriptions.length} prescriptions, ${p.pending.length} pending fields.`);
  });
});
