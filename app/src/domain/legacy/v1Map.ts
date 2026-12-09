import { canonicalJson, sha256Hex } from '../canonical';
import { quantity } from '../units';
import { dayContext, resolveAlias, type AliasFile } from './aliases';
import type { Entry, V1Backup } from './v1Parse';

// Map a parsed V1 backup to planned V2 rows (DATABASE_SCHEMA §7). Pure apart from hashing.
// - Ids are UUID v5 of natural keys (passed to `idOf`), so a repeated import yields the same identities.
// - Every row carries `legacy_hash` = SHA-256 of its canonical content, so a re-import recognises it even
//   after the owner edited the row.
// - Missing stays null; 0 stays 0. The only reinterpretation is O-6: a Sports/Walk entry with 0 miles has
//   an unknown distance, with the source value kept in `provenance`.
// - Rows are grouped into chunks (days in date order; each photo alone) applied as separate transactions.

export type PlannedRow = {
  table: string;
  id: string;
  fields: Record<string, unknown>;
  hash: string;
  parent: { table: string; id: string } | null;
  /** Photo bytes for `photo_meta` rows (stored in photo_blobs, local only). */
  blob?: { bytes: Uint8Array; media_type: string; sha256: string };
};
export type ImportPlan = { chunks: PlannedRow[][]; mapping: { mapped: number; related: number; unmapped: string[]; ambiguous: { date: string; name: string; reason: string }[]; programMissing: string[] } };
export type MapOptions = {
  idOf: (naturalKey: string) => string;
  aliases: AliasFile | null;
  /** Live program exercises by key (for the alias file's program); missing ones are reported, not created. */
  programExercises: Map<string, string>;
  daysPerChunk?: number;
};

const ev = (e: Entry | null, unit: string | null, unitSource?: string) =>
  e ? { text: e.text, value: e.value, unit: e.value === null ? null : unit, ...(unitSource && e.value !== null ? { unit_source: unitSource } : {}) } : null;
const RUN_KIND: Record<string, 'run' | 'sport' | 'walk'> = { Run: 'run', Sports: 'sport', Walk: 'walk' };

export async function planV1Import(b: V1Backup, opts: MapOptions): Promise<ImportPlan> {
  const { idOf } = opts;
  const chunks: PlannedRow[][] = [];
  const mapping: ImportPlan['mapping'] = { mapped: 0, related: 0, unmapped: [], ambiguous: [], programMissing: [] };
  const row = async (table: string, naturalKey: string, fields: Record<string, unknown>, parent: PlannedRow['parent'] = null): Promise<PlannedRow> => ({
    table,
    id: idOf(`legacy:v1:${naturalKey}`),
    fields,
    hash: await sha256Hex(canonicalJson({ table, fields })),
    parent,
  });
  const occurrences = (keyOf: (x: unknown) => string) => {
    const seen = new Map<string, number>();
    return (x: unknown) => {
      const k = keyOf(x);
      const n = (seen.get(k) ?? 0) + 1;
      seen.set(k, n);
      return `${k}:${n}`;
    };
  };

  const first: PlannedRow[] = [];
  if (b.targets || b.settings) first.push(await row('profile', 'profile', { legacy_targets: b.targets, legacy_settings: b.settings }));

  let current: PlannedRow[] = first;
  const per = opts.daysPerChunk ?? 30;
  let daysInChunk = 0;
  for (const d of b.days) {
    const rows: PlannedRow[] = [];
    const hasSession = d.exercises.length > 0 || d.notes !== null || d.override !== null || d.equipment !== null || d.dumbbells !== null;
    if (hasSession) {
      const session = await row('sessions', `session:${d.date}`, {
        local_date: d.date,
        status: 'completed',
        program_version_id: null,
        prescription_snapshot: null,
        legacy: { notes: d.notes, override: d.override, equipment: d.equipment, dumbbells: d.dumbbells },
      });
      rows.push(session);
      const ctx = dayContext(d, b.settings);
      for (const ex of d.exercises) {
        const res = resolveAlias(ex.name, ctx, opts.aliases);
        let exercise_id: string | null = null;
        let related_exercise_id: string | null = null;
        let status: string = res.status;
        if (res.status === 'mapped' || res.status === 'related') {
          const id = opts.programExercises.get(res.alias.exercise) ?? null;
          if (!id) {
            status = 'program-missing';
            mapping.programMissing.push(res.alias.exercise);
          } else if (res.status === 'mapped') {
            exercise_id = id;
            mapping.mapped++;
          } else {
            related_exercise_id = id;
            mapping.related++;
          }
        } else if (res.status === 'unmapped') mapping.unmapped.push(ex.name);
        else if (res.status === 'ambiguous') mapping.ambiguous.push({ date: d.date, name: ex.name, reason: res.reason });
        const se = await row(
          'session_exercises',
          `session-exercise:${d.date}:${ex.name}`,
          {
            session_id: session.id,
            order: ex.order + 1,
            legacy_name: ex.name,
            exercise_id,
            related_exercise_id,
            mapping: {
              alias: res.status === 'mapped' || res.status === 'related' ? res.alias.key : null,
              relation: res.status === 'mapped' ? 'same' : res.status === 'related' ? 'related' : null,
              status,
              context: ctx,
            },
          },
          { table: 'sessions', id: session.id },
        );
        rows.push(se);
        for (const s of ex.sets) {
          const load = s.w && /^\s*bw\s*$/i.test(s.w.text) ? { text: s.w.text, value: null, unit: null, meaning: 'bodyweight' } : ev(s.w, 'lb', 'V1 load field hint "lb / BW"');
          rows.push(
            await row(
              'sets',
              `set:${d.date}:${ex.name}:${s.index}`,
              { session_exercise_id: se.id, set_number: s.index + 1, kind: 'working', side: 'both', load, reps: ev(s.r, null), rir: ev(s.rir, null), done: s.done, legacy: true },
              { table: 'session_exercises', id: se.id },
            ),
          );
        }
      }
    }
    const foodKey = occurrences((f) => canonicalJson([(f as { name: unknown }).name, (f as { cal: unknown }).cal, (f as { protein: unknown }).protein]));
    for (const f of d.foods) {
      rows.push(await row('meal_logs', `meal:${d.date}:${foodKey(f)}`, { local_date: d.date, name: f.name, calories: ev(f.cal, 'kcal'), protein_g: ev(f.protein, 'g'), legacy_estimate: true }));
    }
    const runKey = occurrences((r) => canonicalJson(r));
    for (const r of d.runs) {
      const kind = RUN_KIND[r.kind ?? ''] ?? 'other';
      const zeroDistanceUnknown = (kind === 'sport' || kind === 'walk') && r.miles?.value === 0;
      const { index: _index, ...content } = r;
      void _index;
      rows.push(
        await row('activities', `activity:${d.date}:${runKey(content)}`, {
          local_date: d.date,
          kind,
          legacy_kind: r.kind,
          duration_s: r.mins?.value != null ? r.mins.value * 60 : null,
          duration: ev(r.mins, 'min'),
          distance_m: zeroDistanceUnknown || r.miles?.value == null ? null : quantity(r.miles.value, 'mi').canonical,
          distance: zeroDistanceUnknown ? null : ev(r.miles, 'mi'),
          avg_hr: ev(r.hr, 'bpm'),
          effort: ev(r.effort, 'rpe'),
          provenance: zeroDistanceUnknown ? { rule: 'O-6', source_field: 'miles', source_value: r.miles!.text } : null,
        }),
      );
    }
    const rc = d.recovery;
    if (rc.energy || rc.sore || rc.sports !== undefined || rc.pain !== undefined) {
      rows.push(
        await row('checkins', `checkin:${d.date}`, {
          local_date: d.date,
          energy: ev(rc.energy ?? null, '/10'),
          soreness: ev(rc.sore ?? null, '/10'),
          demanding_sports: rc.sports ?? null,
          pain_or_illness_legacy: rc.pain ?? null,
        }),
      );
    }
    const METRICS = { sleep: 'h', score: null, ready: null, rhr: 'bpm', baseline: 'ms' } as const;
    for (const [metric, unit] of Object.entries(METRICS) as [keyof typeof METRICS, string | null][]) {
      if (rc[metric]) rows.push(await row('recovery_metrics', `metric:${d.date}:${metric}`, { local_date: d.date, metric, value: ev(rc[metric] ?? null, unit), source_kind: 'manual' }));
    }
    if (rc.hrv) rows.push(await row('recovery_metrics', `metric:${d.date}:hrv_status`, { local_date: d.date, metric: 'hrv_status', value: { text: rc.hrv, value: null, unit: null }, source_kind: 'manual' }));
    if (d.weight) rows.push(await row('bodyweights', `bodyweight:${d.date}`, { local_date: d.date, weight: ev(d.weight, 'lb', 'V1 bodyweight field "lbs"') }));

    if (rows.length) {
      current.push(...rows);
      if (++daysInChunk >= per) {
        chunks.push(current);
        current = [];
        daysInChunk = 0;
      }
    }
  }
  if (current.length) chunks.push(current);
  for (const p of b.photos) {
    const sha = await sha256Hex(p.bytes);
    const meta = await row('photo_meta', `photo:${sha}`, { local_date: p.date, sha256: sha, media_type: p.mediaType, bytes: p.bytes.length, sync_mode: 'local' });
    chunks.push([{ ...meta, blob: { bytes: p.bytes, media_type: p.mediaType, sha256: sha } }]);
  }
  return { chunks, mapping };
}
