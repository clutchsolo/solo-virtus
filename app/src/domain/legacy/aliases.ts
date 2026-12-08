import { z } from 'zod';
import type { V1Backup, V1Day } from './v1Parse';

// Legacy exercise aliases (AUTH-4 §6, AUTH-6 §4.3). A private, optional `solo-virtus-legacy-aliases` v1 file
// maps V1 exercise names to program exercises. Mapping is conservative:
// - an alias applies only when its context is VERIFIED from the backup itself;
// - a V1 template weekday never establishes identity on its own: it also needs verified equipment;
// - `related` links a legacy movement to a program exercise without merging histories or PRs;
// - zero or several matching aliases → the exercise stays legacy-only (unmapped / ambiguous).
// The original name, the context and the alias used are always recorded as provenance.

z.config({ jitless: true });

const key = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
export const aliasFileSchema = z.strictObject({
  format: z.literal('solo-virtus-legacy-aliases'),
  format_version: z.literal(1),
  program_key: key,
  aliases: z
    .array(
      z
        .strictObject({
          key,
          legacy_name: z.string().min(1).max(120),
          exercise: key,
          relation: z.enum(['same', 'related']),
          when: z
            .strictObject({
              equipment: z.enum(['gym', 'home']).optional(),
              /** V1 template weekdays (V1 numbering: 0 = Sunday … 6 = Saturday). Requires `equipment`. */
              template_weekdays: z.array(z.int().min(0).max(6)).min(1).max(7).optional(),
            })
            .refine((w) => !w.template_weekdays || w.equipment, 'A template weekday needs verified equipment too')
            .optional(),
          note: z.string().max(300).optional(),
        }),
    )
    .max(500),
}).superRefine((f, ctx) => {
  const seen = new Set<string>();
  f.aliases.forEach((a, i) => (seen.has(a.key) ? ctx.addIssue({ code: 'custom', path: ['aliases', i, 'key'], message: `Duplicate alias key "${a.key}"` }) : seen.add(a.key)));
});
export type AliasFile = z.output<typeof aliasFileSchema>;
export type Alias = AliasFile['aliases'][number];

export function parseAliasFile(text: string): { ok: true; file: AliasFile } | { ok: false; issues: { path: string; message: string }[] } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return { ok: false, issues: [{ path: '(file)', message: `Not valid JSON: ${(e as Error).message}` }] };
  }
  const r = aliasFileSchema.safeParse(json);
  return r.success ? { ok: true, file: r.data } : { ok: false, issues: r.error.issues.map((i) => ({ path: i.path.map(String).join('.') || '(file)', message: i.message })) };
}

/** Context of a V1 day, derived only from what the backup records (never guessed). */
export type DayContext = { template: number; template_source: 'override' | 'calendar'; equipment: 'gym' | 'home' | null; equipment_source: 'day' | 'phase' | null };

export function dayContext(day: V1Day, settings: V1Backup['settings']): DayContext {
  const calendar = new Date(`${day.date}T12:00:00Z`).getUTCDay();
  let equipment: DayContext['equipment'] = day.equipment;
  let equipment_source: DayContext['equipment_source'] = day.equipment ? 'day' : null;
  if (!equipment && settings && !settings.noPhases) {
    // V1 `phase(date)`: the first phase whose (inclusive, possibly open) range contains the date.
    const ph = settings.phases.find((p) => (!p.start || day.date >= p.start) && (!p.end || day.date <= p.end));
    if (ph) {
      equipment = ph.equipment;
      equipment_source = 'phase';
    }
  }
  return day.override !== null
    ? { template: day.override, template_source: 'override', equipment, equipment_source }
    : { template: calendar, template_source: 'calendar', equipment, equipment_source };
}

export type AliasResolution =
  | { status: 'mapped' | 'related'; alias: Alias }
  | { status: 'unmapped' }
  | { status: 'ambiguous'; reason: string; candidates: string[] };

export function resolveAlias(name: string, ctx: DayContext, file: AliasFile | null): AliasResolution {
  const candidates = (file?.aliases ?? []).filter((a) => a.legacy_name === name);
  if (!candidates.length) return { status: 'unmapped' };
  const fits = (a: Alias) => {
    const w = a.when;
    if (!w) return true;
    if (w.equipment && ctx.equipment !== w.equipment) return false; // unknown equipment never matches
    if (w.template_weekdays && !w.template_weekdays.includes(ctx.template)) return false;
    return true;
  };
  const matching = candidates.filter(fits);
  if (matching.length === 1) return { status: matching[0]!.relation === 'same' ? 'mapped' : 'related', alias: matching[0]! };
  return {
    status: 'ambiguous',
    reason: matching.length ? 'several aliases match this context' : ctx.equipment ? 'no alias matches this day’s verified context' : 'the day’s equipment is not recorded, so the context cannot be verified',
    candidates: candidates.map((a) => a.key),
  };
}
