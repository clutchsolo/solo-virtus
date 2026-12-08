import { describe, expect, it } from 'vitest';
import { syntheticProgram, type SyntheticProgram } from '../../test/syntheticProgram';
import { parseProgram, parseProgramText } from './schema';

// M2-02: the program contract rejects every invalid case with a path and a reason. Synthetic data only.

type Mutation = [name: string, mutate: (p: SyntheticProgram) => unknown, expectPath: RegExp | string, expectMessage: RegExp];
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- deliberate invalid mutations

const pres = (p: SyntheticProgram, key: string) => p.prescriptions.find((x) => x.key === key)! as Any;
const ex = (p: SyntheticProgram, key: string) => p.exercises.find((x) => x.key === key)! as Any;

const cases: Mutation[] = [
  ['wrong format', (p) => ({ ...p, format: 'other' }), 'format', /solo-virtus-program/],
  ['unsupported format version', (p) => ({ ...p, format_version: 2 }), 'format_version', /1/],
  ['unknown top-level field', (p) => ({ ...p, extra: true }), '(file)', /Unrecognized key/],
  ['unknown nested field', (p) => ((ex(p, 'demo-squat').weight = 100), p), /^exercises\.0$/, /Unrecognized key/],
  ['bad key format', (p) => ((ex(p, 'demo-squat').key = 'Demo Squat'), p), 'exercises.0.key', /lowercase/],
  ['duplicate exercise key', (p) => (p.exercises.push({ ...p.exercises[0]! }), p), /exercises\.\d+\.key/, /Duplicate key "demo-squat"/],
  ['duplicate prescription key', (p) => (p.prescriptions.push({ ...p.prescriptions[1]! }), p), /prescriptions\.\d+\.key/, /Duplicate key/],
  ['unknown exercise reference', (p) => ((pres(p, 'gym-mon-squat').exercise = 'nope'), p), /prescriptions\.1\.exercise/, /Unknown exercise "nope"/],
  ['unknown session reference', (p) => ((pres(p, 'gym-mon-squat').session = 'nope'), p), /prescriptions\.1\.session/, /Unknown session template/],
  ['unknown phase in by_phase', (p) => ((pres(p, 'gym-mon-squat').by_phase = { nope: { sets: 2 } }), p), /by_phase\.nope/, /Unknown phase/],
  ['phase of another profile', (p) => ((pres(p, 'gym-mon-squat').by_phase = { 'home-block': { sets: 2 } }), p), /by_phase\.home-block/, /profile "home"/],
  ['no phases at all', (p) => ((pres(p, 'gym-mon-squat').by_phase = {}), p), /by_phase/, /at least one phase/],
  ['zero sets', (p) => ((pres(p, 'gym-mon-squat').by_phase.base = { sets: 0 }), p), /by_phase\.base/, /./],
  ['fractional sets', (p) => ((pres(p, 'gym-mon-squat').by_phase.base = { sets: 2.5 }), p), /by_phase\.base/, /./],
  ['set range on normal work', (p) => ((pres(p, 'gym-mon-squat').by_phase.base = { sets_range: { min: 2, max: 3 } }), p), /by_phase\.base/, /only allowed for optional replacement/],
  ['inverted rep range', (p) => ((pres(p, 'gym-mon-squat').target = { kind: 'reps', min: 8, max: 4, per: 'set' }), p), /target/, /min exceeds max/],
  ['inverted duration', (p) => ((pres(p, 'gym-mon-carry').target = { kind: 'duration', min_s: 60, max_s: 30, per: 'set' }), p), /target/, /min exceeds max/],
  ['negative distance', (p) => ((pres(p, 'gym-mon-carry').target = { kind: 'distance', min_m: -1, max_m: 40, per: 'set' }), p), /target/, /./],
  ['unilateral target without per side', (p) => ((pres(p, 'gym-mon-split').target = { kind: 'reps', min: 8, max: 12, per: 'set' }), p), /target\.per/, /unilateral/],
  ['bilateral target per side', (p) => ((pres(p, 'gym-mon-squat').target = { kind: 'reps', min: 4, max: 6, per: 'side' }), p), /target\.per/, /bilateral/],
  ['per direction on a prescription', (p) => ((pres(p, 'gym-mon-squat').target = { kind: 'reps', min: 4, max: 6, per: 'direction' }), p), /target\.per/, /mobility/],
  ['missing per', (p) => ((pres(p, 'gym-mon-squat').target = { kind: 'reps', min: 4, max: 6 }), p), /target\.per/, /./],
  ['unknown target kind', (p) => ((pres(p, 'gym-mon-squat').target = { kind: 'feel', note: 'x' }), p), /target/, /./],
  ['inverted rest', (p) => ((pres(p, 'gym-mon-squat').rest_s = { min: 180, max: 60 }), p), /rest_s/, /must not exceed/],
  ['RIR on power (role effort)', (p) => (((p.role_effort[0]!.effort as Any).power = { kind: 'rir', min: 2, max: 3 }), p), /role_effort\.0\.effort\.power/, /rir effort is not allowed for power/],
  ['RIR on skill', (p) => (((p.role_effort[0]!.effort as Any).skill = { kind: 'rir', min: 2, max: 3 }), p), /effort\.skill/, /not allowed for skill/],
  ['RIR on core', (p) => (((p.role_effort[0]!.effort as Any).core = { kind: 'rir', min: 2, max: 3 }), p), /effort\.core/, /not allowed for core/],
  ['RIR on carry', (p) => (((p.role_effort[0]!.effort as Any).carry = { kind: 'rir', min: 2, max: 3 }), p), /effort\.carry/, /not allowed for carry/],
  ['RIR on mobility', (p) => (((p.role_effort[0]!.effort as Any).mobility = { kind: 'rir', min: 2, max: 3 }), p), /effort\.mobility/, /not allowed for mobility/],
  ['RIR override on power', (p) => ((pres(p, 'gym-mon-jump').effort_override = { kind: 'rir', min: 1, max: 2 }), p), /effort_override/, /not allowed for power/],
  ['quality effort on primary', (p) => (((p.role_effort[0]!.effort as Any).primary = { kind: 'quality' }), p), /effort\.primary/, /not allowed for primary/],
  ['inverted RIR', (p) => (((p.role_effort[0]!.effort as Any).primary = { kind: 'rir', min: 4, max: 2 }), p), /effort\.primary/, /min exceeds max/],
  ['effort defined twice', (p) => (p.role_effort.push({ phases: ['base'], effort: { primary: { kind: 'rir', min: 1, max: 1 } } } as Any as SyntheticProgram['role_effort'][number]), p), /role_effort\.2/, /defined twice/],
  ['missing role effort', (p) => (delete (p.role_effort[1]!.effort as Any).carry, p), /prescriptions\.6\.by_phase\.build/, /No carry effort/],
  ['overlapping phases', (p) => ((p.phases[1]!.start = '2030-01-13'), p), /phases\.1\.start/, /overlaps/],
  ['gap between phases', (p) => ((p.phases[1]!.start = '2030-01-16'), p), /phases\.1\.start/, /Gap/],
  ['open phase not last', (p) => ((p.phases[0]!.end = null as unknown as string), p), /phases\.0\.end/, /Only the last phase/],
  ['phase ends before start', (p) => ((p.phases[0]!.end = '2030-01-01'), p), /phases\.0\.end/, /ends before it starts/],
  ['impossible date', (p) => ((p.phases[0]!.start = '2030-02-30'), p), 'phases.0.start', /real calendar date/],
  ['impossible leap day', (p) => ((p.phases[0]!.end = '2030-02-29'), p), 'phases.0.end', /real calendar date/],
  ['invalid month', (p) => ((p.phases[2]!.start = '2030-13-01'), p), 'phases.2.start', /real calendar date/],
  ['unknown equipment in requirement', (p) => ((ex(p, 'demo-squat').requires = [['laser']]), p), /exercises\.0\.requires/, /Unknown equipment "laser"/],
  ['unknown equipment in profile', (p) => ((p.equipment_profiles[0]!.available as Any[]).push({ equipment: 'laser' }), p), /equipment_profiles\.0\.available/, /Unknown equipment/],
  ['available and unconfirmed at once', (p) => ((p.equipment_profiles[1]!.unconfirmed as string[]).push('pull-up-bar'), p), /unconfirmed/, /both available and unconfirmed/],
  ['unknown load mode', (p) => ((ex(p, 'demo-squat').load = 'heavy'), p), 'exercises.0.load', /./],
  ['negative max load', (p) => (((p.equipment_profiles[2]!.available[1] as Any).max_load = { value: -1, unit: 'lb' }), p), /max_load/, /./],
  ['unknown unit', (p) => (((p.equipment_profiles[2]!.available[1] as Any).max_load = { value: 20, unit: 'stone' }), p), /max_load\.unit/, /./],
  ['substitution to self', (p) => (p.substitutions.push({ from: 'demo-squat', to: 'demo-squat' }), p), /substitutions\.3/, /itself/],
  ['duplicate substitution', (p) => (p.substitutions.push({ from: 'demo-squat', to: 'demo-split' }), p), /substitutions\.3/, /Duplicate substitution/],
  ['substitution to unknown exercise', (p) => (p.substitutions.push({ from: 'demo-squat', to: 'nope' }), p), /substitutions\.3\.to/, /Unknown exercise/],
  ['replacement that is not optional', (p) => ((pres(p, 'gym-mon-skill').optional = false), p), /replaces/, /must be optional/],
  ['replacement needs more sets than exist', (p) => ((pres(p, 'gym-mon-skill').by_phase.base = { sets_range: { min: 3, max: 3 } }), p), /by_phase\.base/, /at least 3 sets.*has 2/],
  ['replacement of unknown prescription', (p) => ((pres(p, 'gym-mon-skill').replaces.prescription = 'nope'), p), /replaces\.prescription/, /Unknown prescription/],
  ['replacement across sessions', (p) => ((pres(p, 'gym-mon-skill').replaces.prescription = 'home-mon-pull'), p), /replaces\.prescription/, /same session/],
  ['unknown skill stage', (p) => ((pres(p, 'gym-mon-skill').skill.stage = 'nope'), p), /skill\.stage/, /Unknown stage/],
  ['unknown assessment candidate', (p) => ((p.skill_pathways[0]!.assessment_candidates as string[]).push('nope'), p), /assessment_candidates/, /Unknown stage/],
  ['automatic progression', (p) => (((p.progression_models[0] as Any).automation = 'enabled'), p), /automation/, /./],
  ['automatic skill advancement', (p) => (((p.skill_pathways[0] as Any).advancement = 'automatic'), p), /advancement/, /./],
  ['routine without steps or note', (p) => (delete (p.mobility_routines[1] as Any).pending_note, p), /mobility_routines\.1\.steps/, /pending/],
  ['unknown routine in schedule', (p) => ((p.mobility_schedule[0]!.routine = 'nope'), p), /mobility_schedule\.0\.routine/, /Unknown mobility routine/],
  ['conditioning option not defined', (p) => ((p.conditioning[0]!.eligibility[1]!.options as string[]).push('nope'), p), /eligibility\.1\.options/, /Unknown option/],
  ['two strength templates in one slot', (p) => (p.session_templates.push({ ...p.session_templates[0]!, key: 'gym-mon-2' }), p), /session_templates\.2/, /Two strength templates/],
  ['weekday out of range', (p) => ((p.session_templates[0]!.weekday = 8), p), 'session_templates.0.weekday', /./],
];

describe('program contract (M2-02)', () => {
  it('accepts the synthetic program', () => {
    const r = parseProgram(syntheticProgram());
    expect(r.ok ? [] : r.issues).toEqual([]);
  });

  it(`rejects ${cases.length} invalid variants, each with a path and a reason`, () => {
    expect(cases.length).toBeGreaterThanOrEqual(40);
    for (const [name, mutate, path, message] of cases) {
      const r = parseProgram(mutate(syntheticProgram()));
      expect(r.ok, name).toBe(false);
      if (r.ok) continue;
      const hit = r.issues.find((i) => (typeof path === 'string' ? i.path === path : path.test(i.path)) && message.test(i.message));
      expect(hit, `${name}: got ${JSON.stringify(r.issues)}`).toBeTruthy();
    }
  });

  it('reports JSON syntax errors as one readable issue', () => {
    const r = parseProgramText('{ "format": ');
    expect(r).toMatchObject({ ok: false, issues: [{ path: '(file)', message: expect.stringMatching(/Not valid JSON/) }] });
  });

  it('fills safe defaults only: automation disabled, manual advancement, no criteria', () => {
    const r = parseProgram(syntheticProgram());
    if (!r.ok) throw new Error('fixture invalid');
    expect(r.program.progression_models[0]!.automation).toBe('disabled');
    expect(r.program.skill_pathways[0]!.advancement).toBe('manual');
    expect(r.program.skill_pathways[0]!.stages.every((s) => s.criteria === null)).toBe(true);
  });
});
