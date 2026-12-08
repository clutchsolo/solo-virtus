import { z } from 'zod';
import { isLocalDate, nextDay } from '../dates';
import { LOAD_MODES, UNITS } from '../units';

// `solo-virtus-program` v1 (M2_PROPOSAL §2): the typed contract for a private program file.
// Strict objects reject unknown fields (typos never pass silently); cross-references are checked below.
// Nothing is inferred: anything unresolved must be marked `pending` and is listed in the preview.

// No JIT: zod's eval fast path would conflict with the app's Content Security Policy (no 'unsafe-eval').
z.config({ jitless: true });

export const ROLES = ['primary', 'secondary', 'accessory', 'power', 'skill', 'core', 'carry', 'mobility'] as const;
export type Role = (typeof ROLES)[number];
/** RIR is used only for these roles (R2); the others use quality, controlled effort or range. */
export const RIR_ROLES: readonly Role[] = ['primary', 'secondary', 'accessory'];
const ALLOWED_EFFORT: Record<Role, readonly string[]> = {
  primary: ['rir', 'pending'],
  secondary: ['rir', 'pending'],
  accessory: ['rir', 'pending'],
  power: ['quality', 'pending'],
  skill: ['quality', 'pending'],
  core: ['controlled', 'pending'],
  carry: ['posture_grip', 'pending'],
  mobility: ['range', 'pending'],
};

const key = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/, 'Use lowercase letters, digits and hyphens');
const name = z.string().trim().min(1).max(120);
const localDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .refine(isLocalDate, 'Not a real calendar date');
const count = z.int().min(0).max(100_000);
const range = (unit: string) =>
  z.strictObject({ min: count, max: count }).refine((r) => r.min <= r.max, `min ${unit} must not exceed max`);
const quantity = z.strictObject({ value: z.number().min(0).max(100_000), unit: z.enum(Object.keys(UNITS) as [keyof typeof UNITS]) });

export const effortSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('rir'), min: z.int().min(0).max(10), max: z.int().min(0).max(10), qualifier: z.literal('generally').optional() }),
  z.strictObject({ kind: z.literal('quality'), cue: z.string().max(200).optional() }),
  z.strictObject({ kind: z.literal('controlled'), cue: z.string().max(200).optional() }),
  z.strictObject({ kind: z.literal('posture_grip'), cue: z.string().max(200).optional() }),
  z.strictObject({ kind: z.literal('range'), cue: z.string().max(200).optional() }),
  z.strictObject({ kind: z.literal('rpe'), min: z.number().min(1).max(10), max: z.number().min(1).max(10), qualifier: z.literal('approximately').optional() }),
  z.strictObject({ kind: z.literal('pending'), note: z.string().min(1).max(300) }),
]);
export type Effort = z.infer<typeof effortSchema>;

const per = z.enum(['set', 'side', 'direction']);
export const targetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('reps'), min: z.int().min(1).max(1000), max: z.int().min(1).max(1000), per }),
  z.strictObject({ kind: z.literal('duration'), min_s: z.int().min(1).max(86_400), max_s: z.int().min(1).max(86_400), per }),
  z.strictObject({ kind: z.literal('distance'), min_m: z.number().positive().max(100_000), max_m: z.number().positive().max(100_000), per }),
  z.strictObject({ kind: z.literal('pending'), note: z.string().min(1).max(300) }),
]);
export type Target = z.infer<typeof targetSchema>;

const segment = z.strictObject({
  kind: z.enum(['warmup', 'interval', 'recovery', 'cooldown', 'steady', 'strides']),
  repeats: z.int().min(1).max(100).optional(),
  duration_s: range('seconds').optional(),
  effort: effortSchema.optional(),
  note: z.string().max(300).optional(),
});

export const programSchema = z
  .strictObject({
    format: z.literal('solo-virtus-program'),
    format_version: z.literal(1),
    program: z.strictObject({ key, name, approved_at: z.string().max(40).optional(), notes: z.string().max(2000).optional() }),
    equipment: z.array(z.strictObject({ key, name, kind: z.enum(['equipment', 'support', 'space']).default('equipment') })).max(500),
    equipment_profiles: z
      .array(
        z.strictObject({
          key,
          name,
          available: z.array(z.strictObject({ equipment: key, max_load: quantity.optional() })).max(500),
          unconfirmed: z.array(key).max(500).default([]),
        }),
      )
      .min(1)
      .max(50),
    exercises: z
      .array(
        z.strictObject({
          key,
          name,
          default_role: z.enum(ROLES),
          laterality: z.enum(['bilateral', 'unilateral']),
          load: z.enum(LOAD_MODES),
          /** All groups must be satisfied; within a group any one item is enough. [] = no equipment. */
          requires: z.array(z.array(key).min(1).max(20)).max(20),
          progression: key.optional(),
          related: z.array(key).max(20).default([]),
          notes: z.string().max(1000).optional(),
        }),
      )
      .min(1)
      .max(2000),
    role_effort: z.array(z.strictObject({ phases: z.array(key).min(1), effort: z.partialRecord(z.enum(ROLES), effortSchema) })).max(200),
    phases: z
      .array(z.strictObject({ key, label: name, start: localDate, end: localDate.nullable(), profile: key }))
      .min(1)
      .max(200),
    session_templates: z
      .array(
        z.strictObject({
          key,
          profile: key,
          weekday: z.int().min(1).max(7), // ISO: 1 = Monday
          kind: z.enum(['strength', 'skill', 'mobility', 'rest']),
          name,
        }),
      )
      .max(500),
    prescriptions: z
      .array(
        z.strictObject({
          key,
          session: key,
          exercise: key,
          order: z.int().min(1).max(1000),
          role: z.enum(ROLES),
          target: targetSchema,
          rest_s: range('rest seconds').nullable(),
          optional: z.boolean(),
          effort_override: effortSchema.optional(),
          by_phase: z.record(
            key,
            z.union([z.strictObject({ sets: z.int().min(1).max(50) }), z.strictObject({ sets_range: range('sets') })]),
          ),
          /** Optional work that takes an equal number of sets from another prescription (R8). */
          replaces: z.strictObject({ prescription: key, mode: z.literal('equal_sets') }).optional(),
          skill: z.strictObject({ pathway: key, stage: key.optional() }).optional(),
          notes: z.string().max(1000).optional(),
        }),
      )
      .max(5000),
    substitutions: z.array(z.strictObject({ from: key, to: key, note: z.string().max(300).optional() })).max(5000),
    progression_models: z
      .array(z.strictObject({ key, rule: z.string().min(1).max(500), increment: quantity.optional(), automation: z.literal('disabled').default('disabled') }))
      .max(100),
    skill_pathways: z
      .array(
        z.strictObject({
          key,
          name,
          stages: z.array(z.strictObject({ key, name, criteria: z.string().max(1000).nullable().default(null) })).min(1).max(50),
          assessment_candidates: z.array(key).max(50).default([]),
          advancement: z.literal('manual').default('manual'),
        }),
      )
      .max(20),
    mobility_routines: z
      .array(
        z.strictObject({
          key,
          name,
          minutes: range('minutes'),
          variant_of: key.optional(),
          steps: z.array(z.strictObject({ key, name, target: targetSchema, sets: z.int().min(1).max(20).optional() })).max(100),
          pending_note: z.string().max(500).optional(),
        }),
      )
      .max(100),
    mobility_schedule: z
      .array(
        z.strictObject({
          weekday: z.int().min(1).max(7),
          routine: key,
          when: z.enum(['before_session', 'before_run', 'before_skill', 'standalone']),
          optional: z.boolean().default(false),
          condition: z.string().max(300).optional(),
        }),
      )
      .max(200),
    conditioning: z
      .array(
        z.strictObject({
          key,
          weekday: z.int().min(1).max(7),
          optional: z.boolean(),
          condition: z.string().max(300).optional(),
          options: z
            .array(
              z.strictObject({
                key,
                name,
                kind: z.enum(['run', 'sport', 'other']),
                duration_s: range('seconds').optional(),
                effort: effortSchema.optional(),
                segments: z.array(segment).max(20).default([]),
                note: z.string().max(500).optional(),
              }),
            )
            .min(1)
            .max(20),
          eligibility: z.array(z.strictObject({ phases: z.array(key).min(1), options: z.array(key).min(1) })).min(1),
        }),
      )
      .max(50),
    pending: z.array(z.strictObject({ path: z.string().min(1).max(200), note: z.string().min(1).max(500) })).max(500).default([]),
  })
  .superRefine((p, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    const unique = <T extends { key: string }>(list: T[], at: string) => {
      const seen = new Set<string>();
      list.forEach((x, i) => (seen.has(x.key) ? issue([at, i, 'key'], `Duplicate key "${x.key}"`) : seen.add(x.key)));
      return seen;
    };
    const equipment = unique(p.equipment, 'equipment');
    const profiles = unique(p.equipment_profiles, 'equipment_profiles');
    const exercises = unique(p.exercises, 'exercises');
    const phases = unique(p.phases, 'phases');
    const sessions = unique(p.session_templates, 'session_templates');
    unique(p.prescriptions, 'prescriptions');
    const models = unique(p.progression_models, 'progression_models');
    const pathways = unique(p.skill_pathways, 'skill_pathways');
    const routines = unique(p.mobility_routines, 'mobility_routines');
    unique(p.conditioning, 'conditioning');
    const ref = (set: Set<string>, value: string, path: (string | number)[], what: string) =>
      set.has(value) || issue(path, `Unknown ${what} "${value}"`);

    p.equipment_profiles.forEach((pr, i) => {
      pr.available.forEach((a, j) => ref(equipment, a.equipment, ['equipment_profiles', i, 'available', j, 'equipment'], 'equipment'));
      pr.unconfirmed.forEach((u, j) => ref(equipment, u, ['equipment_profiles', i, 'unconfirmed', j], 'equipment'));
      const avail = new Set(pr.available.map((a) => a.equipment));
      pr.unconfirmed.forEach((u, j) => avail.has(u) && issue(['equipment_profiles', i, 'unconfirmed', j], `"${u}" is both available and unconfirmed`));
    });
    const exerciseByKey = new Map(p.exercises.map((e) => [e.key, e]));
    p.exercises.forEach((e, i) => {
      e.requires.forEach((g, j) => g.forEach((k, m) => ref(equipment, k, ['exercises', i, 'requires', j, m], 'equipment')));
      if (e.progression) ref(models, e.progression, ['exercises', i, 'progression'], 'progression model');
      e.related.forEach((r, j) => ref(exercises, r, ['exercises', i, 'related', j], 'exercise'));
    });

    // Phases: valid ranges, only the last may be open, no overlaps and no gaps (inclusive local dates).
    // (Dates that already failed validation are reported above and skipped here, never re-parsed.)
    const sorted = [...p.phases]
      .map((ph, i) => ({ ph, i }))
      .filter(({ ph }) => isLocalDate(ph.start) && (ph.end === null || isLocalDate(ph.end)))
      .sort((a, b) => (a.ph.start < b.ph.start ? -1 : 1));
    sorted.forEach(({ ph, i }, n) => {
      ref(profiles, ph.profile, ['phases', i, 'profile'], 'equipment profile');
      if (ph.end !== null && ph.end < ph.start) issue(['phases', i, 'end'], `Phase "${ph.key}" ends before it starts`);
      const next = sorted[n + 1];
      if (!next) return;
      if (ph.end === null) return issue(['phases', i, 'end'], `Only the last phase may be open-ended ("${ph.key}")`);
      const dayAfter = nextDay(ph.end);
      if (next.ph.start <= ph.end) issue(['phases', next.i, 'start'], `Phase "${next.ph.key}" overlaps "${ph.key}"`);
      else if (next.ph.start !== dayAfter) issue(['phases', next.i, 'start'], `Gap between "${ph.key}" and "${next.ph.key}"`);
    });
    const phaseByKey = new Map(p.phases.map((ph) => [ph.key, ph]));

    // Effort: RIR only for primary/secondary/accessory; each role has its allowed effort kinds.
    const effortFor = new Map<string, Effort>(); // `${phase}|${role}`
    p.role_effort.forEach((re, i) => {
      re.phases.forEach((ph, j) => ref(phases, ph, ['role_effort', i, 'phases', j], 'phase'));
      for (const [role, eff] of Object.entries(re.effort) as [Role, Effort][]) {
        if (!ALLOWED_EFFORT[role].includes(eff.kind)) issue(['role_effort', i, 'effort', role], `${eff.kind} effort is not allowed for ${role}`);
        if (eff.kind === 'rir' && eff.min > eff.max) issue(['role_effort', i, 'effort', role], 'RIR min exceeds max');
        for (const ph of re.phases) {
          if (effortFor.has(`${ph}|${role}`)) issue(['role_effort', i, 'effort', role], `Effort for ${role} in "${ph}" is defined twice`);
          effortFor.set(`${ph}|${role}`, eff);
        }
      }
    });

    const templateByKey = new Map(p.session_templates.map((t) => [t.key, t]));
    const strengthSlots = new Set<string>();
    p.session_templates.forEach((t, i) => {
      ref(profiles, t.profile, ['session_templates', i, 'profile'], 'equipment profile');
      const slot = `${t.profile}|${t.weekday}|${t.kind}`;
      if (strengthSlots.has(slot)) issue(['session_templates', i], `Two ${t.kind} templates for profile "${t.profile}" on weekday ${t.weekday}`);
      strengthSlots.add(slot);
    });

    const presByKey = new Map(p.prescriptions.map((x) => [x.key, x]));
    p.prescriptions.forEach((x, i) => {
      const at = (...rest: (string | number)[]) => ['prescriptions', i, ...rest];
      ref(sessions, x.session, at('session'), 'session template');
      ref(exercises, x.exercise, at('exercise'), 'exercise');
      const ex = exerciseByKey.get(x.exercise);
      const tpl = templateByKey.get(x.session);
      if (x.target.kind !== 'pending') {
        const t = x.target;
        const [lo, hi] = t.kind === 'reps' ? [t.min, t.max] : t.kind === 'duration' ? [t.min_s, t.max_s] : [t.min_m, t.max_m];
        if (lo > hi) issue(at('target'), 'Target min exceeds max');
        if (t.per === 'direction') issue(at('target', 'per'), '"per direction" is only for mobility steps');
        if (ex?.laterality === 'unilateral' && t.per !== 'side') issue(at('target', 'per'), `"${x.exercise}" is unilateral: its target must be per side`);
        if (ex?.laterality === 'bilateral' && t.per === 'side') issue(at('target', 'per'), `"${x.exercise}" is bilateral but its target is per side`);
      }
      if (x.rest_s && x.rest_s.min > x.rest_s.max) issue(at('rest_s'), 'Rest min exceeds max');
      if (x.effort_override && !ALLOWED_EFFORT[x.role].includes(x.effort_override.kind)) {
        issue(at('effort_override'), `${x.effort_override.kind} effort is not allowed for ${x.role}`);
      }
      const entries = Object.entries(x.by_phase);
      if (entries.length === 0) issue(at('by_phase'), 'A prescription needs at least one phase');
      for (const [phKey, entry] of entries) {
        const ph = phaseByKey.get(phKey);
        if (!ph) {
          issue(at('by_phase', phKey), `Unknown phase "${phKey}"`);
          continue;
        }
        if (tpl && ph.profile !== tpl.profile) issue(at('by_phase', phKey), `Phase "${phKey}" uses profile "${ph.profile}" but session "${x.session}" is for "${tpl.profile}"`);
        if (!x.effort_override && !effortFor.has(`${phKey}|${x.role}`)) issue(at('by_phase', phKey), `No ${x.role} effort defined for phase "${phKey}"`);
        if ('sets_range' in entry && !x.replaces) issue(at('by_phase', phKey), 'A set range is only allowed for optional replacement work');
      }
      if (x.replaces) {
        if (!x.optional) issue(at('replaces'), 'Replacement work must be optional');
        const target = presByKey.get(x.replaces.prescription);
        if (!target) issue(at('replaces', 'prescription'), `Unknown prescription "${x.replaces.prescription}"`);
        else {
          if (target.session !== x.session) issue(at('replaces', 'prescription'), 'Replaced prescription must be in the same session');
          if (target.replaces) issue(at('replaces', 'prescription'), 'Cannot replace replacement work');
          for (const [phKey, entry] of entries) {
            const base = target.by_phase[phKey];
            const baseSets = base && 'sets' in base ? base.sets : 0;
            const min = 'sets' in entry ? entry.sets : entry.sets_range.min;
            if (min > baseSets) issue(at('by_phase', phKey), `Replaces at least ${min} sets but "${target.key}" has ${baseSets} in "${phKey}"`);
          }
        }
      }
      if (x.skill) {
        ref(pathways, x.skill.pathway, at('skill', 'pathway'), 'skill pathway');
        const pw = p.skill_pathways.find((s) => s.key === x.skill?.pathway);
        if (pw && x.skill.stage && !pw.stages.some((s) => s.key === x.skill?.stage)) issue(at('skill', 'stage'), `Unknown stage "${x.skill.stage}"`);
      }
    });

    const subs = new Set<string>();
    p.substitutions.forEach((s, i) => {
      ref(exercises, s.from, ['substitutions', i, 'from'], 'exercise');
      ref(exercises, s.to, ['substitutions', i, 'to'], 'exercise');
      if (s.from === s.to) issue(['substitutions', i], 'An exercise cannot substitute for itself');
      const id = `${s.from}>${s.to}`;
      if (subs.has(id)) issue(['substitutions', i], `Duplicate substitution ${s.from} → ${s.to}`);
      subs.add(id);
    });
    p.skill_pathways.forEach((pw, i) => {
      unique(pw.stages, `skill_pathways.${i}.stages`);
      pw.assessment_candidates.forEach((c, j) => pw.stages.some((s) => s.key === c) || issue(['skill_pathways', i, 'assessment_candidates', j], `Unknown stage "${c}"`));
    });
    p.mobility_routines.forEach((r, i) => {
      if (r.variant_of) ref(routines, r.variant_of, ['mobility_routines', i, 'variant_of'], 'mobility routine');
      if (r.steps.length === 0 && !r.pending_note) issue(['mobility_routines', i, 'steps'], 'A routine without steps must explain what is pending');
      unique(r.steps, `mobility_routines.${i}.steps`);
    });
    p.mobility_schedule.forEach((m, i) => ref(routines, m.routine, ['mobility_schedule', i, 'routine'], 'mobility routine'));
    p.conditioning.forEach((c, i) => {
      const opts = unique(c.options, `conditioning.${i}.options`);
      c.eligibility.forEach((e, j) => {
        e.phases.forEach((ph, k) => ref(phases, ph, ['conditioning', i, 'eligibility', j, 'phases', k], 'phase'));
        e.options.forEach((o, k) => ref(opts, o, ['conditioning', i, 'eligibility', j, 'options', k], 'option'));
      });
    });
  });

export type ProgramContent = z.output<typeof programSchema>;
export type ProgramIssue = { path: string; message: string };
export type ParseResult = { ok: true; program: ProgramContent } | { ok: false; issues: ProgramIssue[] };

/** Validate an already-parsed JSON value. Issues have a readable dotted path and a plain message. */
export function parseProgram(value: unknown): ParseResult {
  const r = programSchema.safeParse(value);
  if (r.success) return { ok: true, program: r.data };
  return { ok: false, issues: r.error.issues.map((i) => ({ path: i.path.map(String).join('.') || '(file)', message: i.message })) };
}

/** Parse file text; JSON syntax errors become a single readable issue. */
export function parseProgramText(text: string): ParseResult {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return { ok: false, issues: [{ path: '(file)', message: `Not valid JSON: ${(e as Error).message}` }] };
  }
  return parseProgram(json);
}
