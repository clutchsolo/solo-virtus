// SYNTHETIC FIXTURE — V1-shaped backups for tests only (never imported by app code, never bundled).
// Exercise names are the public V1.1 baseline names from index.html; every value is generated.
import { FIXTURE_MARKER } from './syntheticProgram';

/** Deterministic PRNG (seeded) so fixtures and failures are reproducible. */
export function rng(seed: number) {
  let s = seed >>> 0 || 1;
  const next = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296);
  return { next, int: (a: number, b: number) => a + Math.floor(next() * (b - a + 1)), pick: <T,>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]! };
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** Bytes that start like a PNG (enough for the type check), with seeded filler. */
export function fakePng(size: number, seed = 1): Uint8Array {
  const r = rng(seed);
  const b = new Uint8Array(Math.max(size, 16));
  b.set(PNG_MAGIC);
  for (let i = PNG_MAGIC.length; i < b.length; i++) b[i] = r.int(0, 255);
  return b;
}
export const dataUrl = (bytes: Uint8Array, type = 'image/png') => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(bin)}`;
};

const GYM: Record<number, string[]> = {
  1: ['Explosive pull-ups', 'Bench press', 'Pull-ups', 'Overhead press', 'Chest-supported row', 'Dips', 'Hammer curls'],
  2: ['Back squat', 'Romanian deadlift', 'Bulgarian split squat', 'Leg curl', 'Calf raise', 'Ab wheel', 'Pallof press'],
  4: ['Incline dumbbell press', 'Chin-ups', 'Cable row', 'Dumbbell shoulder press', 'Lateral raise', 'Reverse fly', 'Incline curl', 'Triceps extension'],
  5: ['Box jumps', 'Broad jumps', 'Front squat', 'Hip thrust', 'Walking lunges', 'Leg curl', 'Seated calf raise', 'Hanging leg raise', 'Farmer carry'],
};
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

/** A typical V1.1 backup: `days` consecutive days of training, food, runs, recovery and bodyweight. */
export function typicalV1Backup(opts: { seed?: number; days?: number; start?: string; photos?: number; photoBytes?: number; phases?: boolean } = {}) {
  const r = rng(opts.seed ?? 7);
  const start = Date.parse(`${opts.start ?? '2030-01-07'}T00:00:00Z`);
  const days: Record<string, unknown> = {};
  for (let i = 0; i < (opts.days ?? 28); i++) {
    const date = iso(start + i * 86_400_000);
    const wd = new Date(start + i * 86_400_000).getUTCDay();
    const d: Record<string, unknown> = { sets: {}, foods: [], recovery: {}, runs: [] };
    for (const name of GYM[wd] ?? []) {
      (d.sets as Record<string, unknown>)[name] = [...Array(r.int(1, 3))].map(() => ({ w: String(r.int(20, 200)), r: String(r.int(4, 12)), rir: String(r.int(1, 4)), done: true }));
    }
    d.foods = [...Array(r.int(1, 3))].map(() => ({ name: r.pick(['Demo oats', 'Demo rice bowl', 'Demo pasta']), cal: r.int(300, 1100), protein: r.int(10, 60) }));
    if (wd === 3 || wd === 6) d.runs = [{ kind: 'Run', mins: r.int(25, 60), miles: r.int(2, 7), hr: String(r.int(120, 160)), effort: String(r.int(2, 5)) }];
    d.recovery = { sleep: r.int(5, 9), energy: r.int(3, 9), sore: r.int(1, 8), hrv: r.pick(['Balanced', 'Low', 'Unknown']) };
    if (i % 3 === 0) d.weight = 150 + r.int(-3, 3) + r.next();
    if (i === 0) d.notes = `First synthetic day ${FIXTURE_MARKER}`;
    days[date] = d;
  }
  const photos = [...Array(opts.photos ?? 0)].map((_, i) => ({ date: iso(start + i * 7 * 86_400_000), src: dataUrl(fakePng(opts.photoBytes ?? 64, 100 + i)) }));
  return {
    days,
    photos,
    targets: { cal: 2600, protein: 120, goal: 160 },
    settings: opts.phases === false ? undefined : { phases: [{ label: 'Synthetic gym', start: '', end: '', equipment: 'gym', volume: 'full' }] },
  };
}

/** Hand-made edge cases: unknown vs zero, gaps, BW loads, duplicates, invalid items, aliases, photos. */
export function edgeCaseV1Backup() {
  return {
    days: {
      '2030-01-07': {
        sets: { 'Pull-ups': [{ w: 'BW', r: '8', rir: '2', done: true }, null, { w: '25', r: '6', rir: '', done: false }], 'Leg curl': [{ w: '90', r: '12' }] },
        foods: [{ name: 'Demo oats', cal: 0, protein: 10 }, { name: 'Demo oats', cal: 0, protein: 10 }, { name: 'No calories recorded', protein: 5 }, { name: 'Bad', cal: 'lots', protein: 1 }],
        runs: [{ kind: 'Sports', mins: 60, miles: 0 }, { kind: 'Run', mins: 30, miles: 0, hr: '', effort: '' }, { kind: 'Walk', mins: '20', miles: '1.5' }],
        recovery: { sleep: 0, energy: '', sore: 7, sports: true, pain: false, hrv: 'Low' },
        weight: 151.4,
        notes: 'synthetic',
        override: 2,
        equipment: 'gym',
      },
      '2030-01-11': { sets: { 'Leg curl': [{ w: '80', r: '10' }] }, foods: [], recovery: {}, runs: [] }, // Friday, equipment from phase
      '2030-01-12': { sets: { 'Leg curl': [{ w: '70', r: '10' }] }, equipment: 'home' }, // Saturday at home: no matching context
      '2030-02-30': { foods: [{ name: 'impossible date', cal: 1, protein: 1 }] },
      'not-a-date': {},
      '2030-01-13': 'not an object',
      '2030-01-14': { sets: { 'Bench press': 'oops' }, override: 9, equipment: 'office', weight: 'heavy' },
    },
    photos: [
      { date: '2030-01-07', src: dataUrl(fakePng(80, 1)) },
      { date: '2030-01-07', src: dataUrl(fakePng(80, 1)) }, // duplicate bytes → one photo
      { date: '', src: dataUrl(fakePng(60, 2)) }, // undated
      { date: '2030-01-07', src: 'javascript:alert(1)' },
      { date: '2030-01-07', src: dataUrl(fakePng(40, 3), 'image/jpeg') }, // declared JPEG, actually PNG
    ],
    targets: { cal: 2600, protein: '', goal: 0 },
    settings: { phases: [{ label: 'Synthetic gym', start: '2030-01-01', end: '', equipment: 'gym', volume: 'full' }], noPhases: false },
    extra_unknown_key: { kept: 'not imported' },
  };
}

/** Synthetic alias file: conservative rules (bodyweight legacy name only "related"; leg curl needs context). */
export function syntheticAliases(programKey = 'demo') {
  return {
    format: 'solo-virtus-legacy-aliases',
    format_version: 1,
    program_key: programKey,
    aliases: [
      { key: 'pullups-related', legacy_name: 'Pull-ups', exercise: 'demo-pull', relation: 'related', note: 'added load unknown in V1' },
      { key: 'legcurl-tue', legacy_name: 'Leg curl', exercise: 'demo-squat', relation: 'same', when: { equipment: 'gym', template_weekdays: [2] } },
      { key: 'legcurl-fri', legacy_name: 'Leg curl', exercise: 'demo-split', relation: 'same', when: { equipment: 'gym', template_weekdays: [5] } },
      { key: 'bench', legacy_name: 'Bench press', exercise: 'not-in-program', relation: 'same' },
    ],
  };
}

export const toBytes = (x: unknown) => new TextEncoder().encode(JSON.stringify(x));
