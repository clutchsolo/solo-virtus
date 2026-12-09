import { describe, expect, it } from 'vitest';
import { edgeCaseV1Backup, fakePng, syntheticAliases, typicalV1Backup } from '../../test/v1Fixtures';
import { stableId } from '../../data/ids';
import { dayContext, parseAliasFile, resolveAlias } from './aliases';
import { planV1Import } from './v1Map';
import { imageMatches, parseV1Backup } from './v1Parse';

// M2-10/M2-15: V1 parsing without coercion (missing ≠ 0), item-level rejects, alias rules (AUTH-4 §6).

const parse = (x: unknown) => {
  const r = parseV1Backup(JSON.stringify(x));
  if (!r.ok) throw new Error(r.reason);
  return r.backup;
};

describe('V1 parser', () => {
  it('rejects files that are not V1 backups (and only those) as a whole', () => {
    expect(parseV1Backup('{nope')).toMatchObject({ ok: false, reason: expect.stringMatching(/not valid JSON/) });
    expect(parseV1Backup('[]')).toMatchObject({ ok: false });
    expect(parseV1Backup('{"photos":[]}')).toMatchObject({ ok: false, reason: expect.stringMatching(/no "days"/) });
    expect(parseV1Backup('{"days":{}}')).toMatchObject({ ok: true });
  });

  it('keeps missing distinct from zero and keeps values exactly as entered', () => {
    const b = parse(edgeCaseV1Backup());
    const d = b.days.find((x) => x.date === '2030-01-07')!;
    expect(d.foods.map((f) => [f.name, f.cal, f.protein])).toEqual([
      ['Demo oats', { text: '0', value: 0 }, { text: '10', value: 10 }],
      ['Demo oats', { text: '0', value: 0 }, { text: '10', value: 10 }],
      ['No calories recorded', null, { text: '5', value: 5 }], // V1 clean() would have made this 0
    ]);
    expect(d.runs[1]).toMatchObject({ kind: 'Run', miles: { value: 0 }, hr: null, effort: null });
    expect(d.runs[2]).toMatchObject({ mins: { text: '20', value: 20 }, miles: { text: '1.5', value: 1.5 } });
    expect(d.recovery).toEqual({ sleep: { text: '0', value: 0 }, sore: { text: '7', value: 7 }, hrv: 'Low', sports: true, pain: false }); // energy '' → absent
    const pull = d.exercises.find((e) => e.name === 'Pull-ups')!;
    expect(pull.sets.map((s) => [s.index, s.w?.text, s.r?.value, s.rir])).toEqual([[0, 'BW', 8, { text: '2', value: 2 }], [2, '25', 6, null]]); // gap at index 1 kept
    expect(b.targets).toEqual({ cal: { text: '2600', value: 2600 }, goal: { text: '0', value: 0 } });
  });

  it('rejects invalid items one by one with reasons and lists what is not imported', () => {
    const b = parse(edgeCaseV1Backup());
    const reasons = Object.fromEntries(b.rejects.map((r) => [r.path, r.reason]));
    expect(reasons['days.2030-02-30']).toMatch(/real calendar date/);
    expect(reasons['days.not-a-date']).toMatch(/real calendar date/);
    expect(reasons['days.2030-01-13']).toMatch(/not an object/);
    expect(reasons['days.2030-01-07.foods.3.cal']).toMatch(/not a number/);
    expect(reasons['days.2030-01-14.sets.Bench press']).toMatch(/not a list/);
    expect(reasons['days.2030-01-14.override']).toMatch(/weekday/);
    expect(reasons['days.2030-01-14.equipment']).toMatch(/gym/);
    expect(reasons['days.2030-01-14.weight']).toMatch(/not a number/);
    expect(reasons['photos.3']).toMatch(/not an embedded/);
    expect(reasons['photos.4']).toMatch(/not a real image\/jpeg/);
    expect(b.notImported).toEqual(['extra_unknown_key']);
    expect(b.days.map((d) => d.date)).toEqual(['2030-01-07', '2030-01-11', '2030-01-12', '2030-01-14']); // valid days kept, sorted
    expect(b.photos.map((p) => [p.date, p.mediaType])).toEqual([['2030-01-07', 'image/png'], ['2030-01-07', 'image/png'], [null, 'image/png']]);
  });

  it('checks image content, not just the declared type', () => {
    expect(imageMatches('image/png', fakePng(20))).toBe(true);
    expect(imageMatches('image/jpeg', fakePng(20))).toBe(false);
    expect(imageMatches('image/jpeg', new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(imageMatches('image/svg+xml', new Uint8Array([60]))).toBe(false);
  });
});

describe('legacy aliases (conservative)', () => {
  const file = (() => {
    const r = parseAliasFile(JSON.stringify(syntheticAliases()));
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    return r.file;
  })();
  const b = parse(edgeCaseV1Backup());
  const day = (date: string) => b.days.find((d) => d.date === date)!;

  it('a template weekday alone never establishes identity: verified equipment is required', () => {
    expect(parseAliasFile(JSON.stringify({ ...syntheticAliases(), aliases: [{ key: 'x', legacy_name: 'Leg curl', exercise: 'demo-squat', relation: 'same', when: { template_weekdays: [2] } }] }))).toMatchObject({ ok: false });
  });

  it('maps only when the verified context matches exactly one alias', () => {
    // 2030-01-07 is a Monday, but the day's override says template 2 (Tuesday) at the gym.
    expect(dayContext(day('2030-01-07'), b.settings)).toEqual({ template: 2, template_source: 'override', equipment: 'gym', equipment_source: 'day' });
    expect(resolveAlias('Leg curl', dayContext(day('2030-01-07'), b.settings), file)).toMatchObject({ status: 'mapped', alias: { key: 'legcurl-tue' } });
    // Friday: equipment comes from the backup's own phase settings.
    expect(dayContext(day('2030-01-11'), b.settings)).toMatchObject({ template: 5, equipment: 'gym', equipment_source: 'phase' });
    expect(resolveAlias('Leg curl', dayContext(day('2030-01-11'), b.settings), file)).toMatchObject({ status: 'mapped', alias: { key: 'legcurl-fri' } });
    // Saturday at home: no alias fits → ambiguous, stays legacy-only.
    expect(resolveAlias('Leg curl', dayContext(day('2030-01-12'), b.settings), file)).toMatchObject({ status: 'ambiguous' });
    // Without any equipment record (no day value, no phases) nothing can be verified.
    const noCtx = { template: 2, template_source: 'calendar' as const, equipment: null, equipment_source: null };
    expect(resolveAlias('Leg curl', noCtx, file)).toMatchObject({ status: 'ambiguous', reason: expect.stringMatching(/not recorded/) });
  });

  it('a bodyweight legacy name is only "related"; unknown names stay unmapped', () => {
    const ctx = dayContext(day('2030-01-07'), b.settings);
    expect(resolveAlias('Pull-ups', ctx, file)).toMatchObject({ status: 'related' });
    expect(resolveAlias('Box jumps', ctx, file)).toEqual({ status: 'unmapped' });
    expect(resolveAlias('Box jumps', ctx, null)).toEqual({ status: 'unmapped' });
  });

  it('the plan records names, context and provenance; program-missing targets are reported, not created', async () => {
    const plan = await planV1Import(b, { idOf: stableId, aliases: file, programExercises: new Map([['demo-squat', 'id-squat'], ['demo-split', 'id-split'], ['demo-pull', 'id-pull']]) });
    const ses = plan.chunks.flat().filter((r) => r.table === 'session_exercises');
    const byName = (date: string, name: string) => ses.find((r) => r.fields.legacy_name === name && (r.id === stableId(`legacy:v1:session-exercise:${date}:${name}`)))!.fields;
    expect(byName('2030-01-07', 'Leg curl')).toMatchObject({ exercise_id: 'id-squat', related_exercise_id: null, mapping: { alias: 'legcurl-tue', relation: 'same', status: 'mapped' } });
    expect(byName('2030-01-07', 'Pull-ups')).toMatchObject({ exercise_id: null, related_exercise_id: 'id-pull', mapping: { status: 'related' } });
    expect(byName('2030-01-12', 'Leg curl')).toMatchObject({ exercise_id: null, related_exercise_id: null, mapping: { status: 'ambiguous' } });
    expect(plan.mapping).toMatchObject({ mapped: 2, related: 1 });
    const plan2 = await planV1Import(parse({ days: { '2030-01-07': { sets: { 'Bench press': [{ w: '100', r: '5' }] } } } }), { idOf: stableId, aliases: file, programExercises: new Map() });
    expect(plan2.mapping.programMissing).toEqual(['not-in-program']);
  });
});

describe('mapping rules', () => {
  it('O-6 applies only to Sports/Walk with 0 miles; units are recorded with their source', async () => {
    const plan = await planV1Import(parse(edgeCaseV1Backup()), { idOf: stableId, aliases: null, programExercises: new Map() });
    const acts = plan.chunks.flat().filter((r) => r.table === 'activities').map((r) => r.fields);
    expect(acts[0]).toMatchObject({ kind: 'sport', distance_m: null, distance: null, provenance: { rule: 'O-6', source_value: '0' } });
    expect(acts[1]).toMatchObject({ kind: 'run', distance_m: 0, distance: { text: '0', value: 0, unit: 'mi' }, provenance: null, avg_hr: null });
    expect(acts[2]).toMatchObject({ kind: 'walk', distance: { value: 1.5, unit: 'mi' }, duration_s: 1200 });
    const sets = plan.chunks.flat().filter((r) => r.table === 'sets').map((r) => r.fields);
    expect(sets[0]).toMatchObject({ set_number: 1, load: { text: 'BW', value: null, meaning: 'bodyweight' } });
    expect(sets[1]).toMatchObject({ set_number: 3, load: { text: '25', value: 25, unit: 'lb', unit_source: expect.stringMatching(/lb \/ BW/) }, rir: null });
    const meals = plan.chunks.flat().filter((r) => r.table === 'meal_logs');
    expect(new Set(meals.map((m) => m.id)).size).toBe(meals.length); // identical foods get distinct ids by occurrence
    expect(meals[2]!.fields).toMatchObject({ name: 'No calories recorded', calories: null, legacy_estimate: true });
    const bw = plan.chunks.flat().find((r) => r.table === 'bodyweights')!;
    expect(bw.fields.weight).toMatchObject({ text: '151.4', value: 151.4, unit: 'lb' });
  });

  it('is deterministic: the same backup always plans the same ids and hashes', async () => {
    const b1 = parse(typicalV1Backup({ seed: 3, photos: 2 }));
    const p1 = await planV1Import(b1, { idOf: stableId, aliases: null, programExercises: new Map() });
    const p2 = await planV1Import(parse(typicalV1Backup({ seed: 3, photos: 2 })), { idOf: stableId, aliases: null, programExercises: new Map() });
    expect(p2.chunks.flat().map((r) => [r.id, r.hash])).toEqual(p1.chunks.flat().map((r) => [r.id, r.hash]));
  });
});
