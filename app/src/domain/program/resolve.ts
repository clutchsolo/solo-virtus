import { deepFreeze } from '../canonical';
import { assertLocalDate } from '../dates';
import type { Effort, ProgramContent, Role, Target } from './schema';

// Pure plan resolution (M2_PROPOSAL §2.3). No I/O, no clock: the date is an argument.
// Rules: an uncovered date has no phase (never a silent default); a prescription without an entry for
// the phase is not prescribed; optional work is never included unless chosen; substitutes keep the
// slot's set count but use their own target, rest and effort, or ask the owner (never invented);
// skill replacement never increases total sets.

type Phase = ProgramContent['phases'][number];
type Exercise = ProgramContent['exercises'][number];

/** ISO weekday (1 = Monday … 7 = Sunday) of a local calendar date. */
export function isoWeekday(localDate: string): number {
  assertLocalDate(localDate);
  const d = new Date(`${localDate}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** The phase containing a local date (inclusive start and end; `end: null` is open). */
export function phaseFor(program: ProgramContent, localDate: string): Phase | null {
  assertLocalDate(localDate);
  return program.phases.find((p) => p.start <= localDate && (p.end === null || localDate <= p.end)) ?? null;
}

export type VersionRef = { id: string; effective_from: string; import_seq: number; deleted_at?: string | null };
/** The version in force on a date: greatest `effective_from` ≤ date; ties go to the later import. */
export function versionFor<T extends VersionRef>(versions: readonly T[], localDate: string): T | null {
  assertLocalDate(localDate);
  let best: T | null = null;
  for (const v of versions) {
    if (v.deleted_at || v.effective_from > localDate) continue;
    if (!best || v.effective_from > best.effective_from || (v.effective_from === best.effective_from && v.import_seq > best.import_seq)) best = v;
  }
  return best;
}

export type EquipmentCheck = { ok: boolean; missing: string[][]; unconfirmed: string[] };
/** Every requirement group needs one available item; unconfirmed supports are never assumed available. */
export function checkEquipment(program: ProgramContent, exercise: Exercise, profileKey: string): EquipmentCheck {
  const profile = program.equipment_profiles.find((p) => p.key === profileKey);
  const available = new Set(profile?.available.map((a) => a.equipment) ?? []);
  const unconfirmed = new Set(profile?.unconfirmed ?? []);
  const missing: string[][] = [];
  const pending: string[] = [];
  for (const group of exercise.requires) {
    if (group.some((k) => available.has(k))) continue;
    const u = group.filter((k) => unconfirmed.has(k));
    if (u.length) pending.push(...u);
    else missing.push(group);
  }
  return { ok: missing.length === 0 && pending.length === 0, missing, unconfirmed: pending };
}

export function effortFor(program: ProgramContent, phaseKey: string, role: Role, override?: Effort): Effort {
  if (override) return override;
  for (const re of program.role_effort) if (re.phases.includes(phaseKey) && re.effort[role]) return re.effort[role];
  return { kind: 'pending', note: `No ${role} effort for this phase` };
}

export type ResolveOptions = {
  /** Equipment profile for the day (e.g. home + dumbbells); defaults to the phase's profile. */
  equipmentProfile?: string;
  /** Optional prescription keys the owner chose to include. */
  includeOptional?: readonly string[];
  /** Sets chosen for optional replacement work (clamped to its range and to the replaced sets). */
  replacementSets?: Readonly<Record<string, number>>;
  /** Temporary substitutions: prescription key → exercise key. */
  substitute?: Readonly<Record<string, string>>;
  /** Prescriptions the owner skips today. */
  skip?: readonly string[];
};

export type Substitution = {
  exercise: { key: string; name: string };
  catalogued: boolean;
  status: 'ready' | 'needs_target' | 'missing_equipment';
  target: Target | null;
  rest_s: { min: number; max: number } | null;
  effort: Effort;
  equipment: EquipmentCheck;
  pr_equivalent: false;
};

export type PlanItem = {
  prescription: string;
  order: number;
  exercise: { key: string; name: string; laterality: Exercise['laterality']; load: Exercise['load'] };
  role: Role;
  optional: boolean;
  included: boolean;
  skipped: boolean;
  sets: number;
  sets_range: { min: number; max: number } | null;
  target: Target;
  rest_s: { min: number; max: number } | null;
  effort: Effort;
  equipment: EquipmentCheck;
  substitution: Substitution | null;
  replaces: { prescription: string; sets: number } | null;
  sets_given_to: { prescription: string; sets: number } | null;
  skill: { pathway: string; stage?: string | undefined } | null;
};

export type Resolution = {
  date: string;
  weekday: number;
  status: 'no-phase' | 'no-session' | 'planned';
  phase: { key: string; label: string } | null;
  profile: string | null;
  sessions: { key: string; name: string; kind: string }[];
  items: PlanItem[];
  conditioning: { key: string; optional: boolean; condition?: string; options: { key: string; name: string; kind: string }[] }[];
  mobility: { routine: string; name: string; when: string; optional: boolean }[];
};

export function resolveSession(program: ProgramContent, localDate: string, opts: ResolveOptions = {}): Resolution {
  const weekday = isoWeekday(localDate);
  const phase = phaseFor(program, localDate);
  const base: Resolution = { date: localDate, weekday, status: 'no-phase', phase: null, profile: null, sessions: [], items: [], conditioning: [], mobility: [] };
  if (!phase) return base;
  const profile = opts.equipmentProfile ?? phase.profile;
  const exercises = new Map(program.exercises.map((e) => [e.key, e]));
  const templates = program.session_templates.filter((t) => t.profile === phase.profile && t.weekday === weekday);
  const templateKeys = new Set(templates.map((t) => t.key));
  const include = new Set(opts.includeOptional ?? []);
  const skip = new Set(opts.skip ?? []);

  const items: PlanItem[] = [];
  for (const p of program.prescriptions) {
    if (!templateKeys.has(p.session)) continue;
    const entry = p.by_phase[phase.key];
    if (!entry) continue; // not prescribed in this phase
    const ex = exercises.get(p.exercise)!;
    const included = !p.optional || include.has(p.key);
    items.push({
      prescription: p.key,
      order: p.order,
      exercise: { key: ex.key, name: ex.name, laterality: ex.laterality, load: ex.load },
      role: p.role,
      optional: p.optional,
      included,
      skipped: skip.has(p.key),
      sets: 'sets' in entry ? entry.sets : entry.sets_range.min,
      sets_range: 'sets_range' in entry ? entry.sets_range : null,
      target: p.target,
      rest_s: p.rest_s,
      effort: effortFor(program, phase.key, p.role, p.effort_override),
      equipment: checkEquipment(program, ex, profile),
      substitution: null,
      replaces: null,
      sets_given_to: null,
      skill: p.skill ?? null,
    });
  }
  items.sort((a, b) => a.order - b.order);

  // Optional replacement work (R8): takes an equal number of sets from the named prescription, never more
  // than it has; if nothing can be taken it is not included. Total sets never increase.
  const byKey = new Map(items.map((i) => [i.prescription, i]));
  for (const item of items) {
    const rx = program.prescriptions.find((p) => p.key === item.prescription)!;
    if (!rx.replaces) continue;
    if (!item.included || item.skipped) {
      item.sets = 0;
      continue;
    }
    const target = byKey.get(rx.replaces.prescription);
    const available = target && target.included && !target.skipped ? target.sets : 0;
    const range = item.sets_range ?? { min: item.sets, max: item.sets };
    const wanted = Math.min(Math.max(opts.replacementSets?.[item.prescription] ?? range.min, range.min), range.max);
    const n = Math.min(wanted, available);
    if (n < range.min || !target) {
      item.included = false;
      item.sets = 0;
      continue;
    }
    item.sets = n;
    item.replaces = { prescription: target.prescription, sets: n };
    target.sets -= n;
    target.sets_given_to = { prescription: item.prescription, sets: n };
  }

  // Temporary substitutions (R4): keep the slot's sets; own target/rest/effort or owner input; not PR-equivalent.
  for (const [presKey, exKey] of Object.entries(opts.substitute ?? {})) {
    const item = byKey.get(presKey);
    const sub = exercises.get(exKey);
    if (!item || !sub) throw new RangeError(`Unknown prescription "${presKey}" or exercise "${exKey}"`);
    const own =
      program.prescriptions.find((p) => p.exercise === exKey && p.target.kind !== 'pending' && program.session_templates.some((t) => t.key === p.session && t.profile === phase.profile)) ??
      program.prescriptions.find((p) => p.exercise === exKey && p.target.kind !== 'pending');
    const equipment = checkEquipment(program, sub, profile);
    const role = own?.role ?? sub.default_role;
    item.substitution = {
      exercise: { key: sub.key, name: sub.name },
      catalogued: program.substitutions.some((s) => s.from === item.exercise.key && s.to === exKey),
      status: !equipment.ok ? 'missing_equipment' : own ? 'ready' : 'needs_target',
      target: own?.target ?? null,
      rest_s: own?.rest_s ?? null,
      effort: effortFor(program, phase.key, role, own?.effort_override),
      equipment,
      pr_equivalent: false,
    };
  }

  const conditioning = program.conditioning
    .filter((c) => c.weekday === weekday)
    .map((c) => {
      const allowed = new Set(c.eligibility.filter((e) => e.phases.includes(phase.key)).flatMap((e) => e.options));
      return { key: c.key, optional: c.optional, ...(c.condition ? { condition: c.condition } : {}), options: c.options.filter((o) => allowed.has(o.key)).map((o) => ({ key: o.key, name: o.name, kind: o.kind })) };
    })
    .filter((c) => c.options.length > 0);
  const routines = new Map(program.mobility_routines.map((r) => [r.key, r]));
  const mobility = program.mobility_schedule
    .filter((m) => m.weekday === weekday)
    .map((m) => ({ routine: m.routine, name: routines.get(m.routine)!.name, when: m.when, optional: m.optional }));

  return {
    ...base,
    status: templates.length || conditioning.length ? 'planned' : 'no-session',
    phase: { key: phase.key, label: phase.label },
    profile,
    sessions: templates.map((t) => ({ key: t.key, name: t.name, kind: t.kind })),
    items,
    conditioning,
    mobility,
  };
}

/** Sum of working sets the owner is asked to do (included, not skipped). */
export const totalSets = (r: Resolution) => r.items.filter((i) => i.included && !i.skipped).reduce((s, i) => s + i.sets, 0);

export type PrescriptionSnapshot = Readonly<{
  program_version_id: string;
  content_sha256: string;
  created_at: string;
  resolution: Resolution;
}>;

/** Freeze the resolved prescription as it is now. Later program versions never change it. */
export function buildSnapshot(version: { id: string; content_sha256: string }, resolution: Resolution, createdAt: string): PrescriptionSnapshot {
  return deepFreeze(structuredClone({ program_version_id: version.id, content_sha256: version.content_sha256, created_at: createdAt, resolution }));
}
