import { describe, expect, it } from 'vitest';
import { syntheticProgram } from '../../test/syntheticProgram';
import { buildSnapshot, checkEquipment, isoWeekday, phaseFor, resolveSession, totalSets, versionFor } from './resolve';
import { parseProgram, type ProgramContent } from './schema';

// M2-03: resolver rules on synthetic programs, plus seeded property tests over randomized programs.

function program(mutate: (p: ReturnType<typeof syntheticProgram>) => void = () => {}): ProgramContent {
  const raw = syntheticProgram();
  mutate(raw);
  const r = parseProgram(raw);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.program;
}
const MON_BASE = '2030-01-07'; // Monday, first day of "base"
const SUN_BASE = '2030-01-13'; // last day of "base"
const MON_HOME = '2030-01-14';
const MON_BUILD = '2030-01-21';
const item = (r: ReturnType<typeof resolveSession>, key: string) => r.items.find((i) => i.prescription === key)!;

describe('phases and dates', () => {
  it('uses inclusive boundaries and an open last phase; uncovered dates have no phase', () => {
    const p = program();
    expect(isoWeekday(MON_BASE)).toBe(1);
    expect(isoWeekday(SUN_BASE)).toBe(7);
    expect(phaseFor(p, MON_BASE)?.key).toBe('base');
    expect(phaseFor(p, SUN_BASE)?.key).toBe('base');
    expect(phaseFor(p, MON_HOME)?.key).toBe('home-block');
    expect(phaseFor(p, '2099-12-31')?.key).toBe('build');
    expect(phaseFor(p, '2030-01-06')).toBeNull();
    const r = resolveSession(p, '2030-01-06');
    expect(r).toMatchObject({ status: 'no-phase', phase: null, items: [] });
  });

  it('a prescription without an entry for the phase is not prescribed; rest days have no session', () => {
    const p = program();
    const base = resolveSession(p, MON_BASE);
    expect(base.items.map((i) => i.prescription)).not.toContain('home-mon-pull');
    expect(resolveSession(p, '2030-01-08')).toMatchObject({ status: 'no-session', items: [] }); // Tuesday
  });

  it('uses each phase’s individually approved set counts', () => {
    const p = program();
    expect(item(resolveSession(p, MON_BASE), 'gym-mon-squat').sets).toBe(2);
    expect(item(resolveSession(p, MON_BUILD), 'gym-mon-squat').sets).toBe(3);
    expect(item(resolveSession(p, MON_BASE), 'gym-mon-split').sets).toBe(1);
  });
});

describe('effort by role (R2)', () => {
  it('RIR only for primary/secondary/accessory; quality, controlled and posture for the others', () => {
    const r = resolveSession(program(), MON_BASE);
    expect(item(r, 'gym-mon-squat').effort).toEqual({ kind: 'rir', min: 3, max: 4 });
    expect(item(r, 'gym-mon-jump').effort).toEqual({ kind: 'quality' });
    expect(item(r, 'gym-mon-core').effort).toEqual({ kind: 'controlled' });
    expect(item(r, 'gym-mon-carry').effort).toEqual({ kind: 'posture_grip' });
    expect(item(resolveSession(program(), MON_BUILD), 'gym-mon-squat').effort).toEqual({ kind: 'rir', min: 2, max: 2, qualifier: 'generally' });
  });

  it('an explicit per-prescription override wins', () => {
    const p = program((raw) => {
      (raw.prescriptions[1] as Record<string, unknown>).effort_override = { kind: 'rir', min: 4, max: 5 };
    });
    expect(item(resolveSession(p, MON_BUILD), 'gym-mon-squat').effort).toEqual({ kind: 'rir', min: 4, max: 5 });
  });
});

describe('optional work, equipment and targets', () => {
  it('optional work is never included unless the owner chooses it', () => {
    const p = program();
    const r = resolveSession(p, MON_HOME);
    expect(item(r, 'home-mon-row')).toMatchObject({ optional: true, included: false });
    const chosen = resolveSession(p, MON_HOME, { includeOptional: ['home-mon-row'], equipmentProfile: 'home-db' });
    expect(item(chosen, 'home-mon-row')).toMatchObject({ included: true, equipment: { ok: true } });
    expect(totalSets(chosen)).toBe(totalSets(r) + 3);
  });

  it('reports missing equipment and never assumes unconfirmed supports', () => {
    const p = program();
    const home = resolveSession(p, MON_HOME, { includeOptional: ['home-mon-row'] });
    expect(item(home, 'home-mon-row').equipment).toEqual({ ok: false, missing: [['dumbbells']], unconfirmed: [] });
    expect(item(home, 'home-mon-calf').equipment).toEqual({ ok: false, missing: [], unconfirmed: ['step'] });
    expect(item(home, 'home-mon-pull').equipment.ok).toBe(true);
    // Any one item of a requirement group is enough (cable station OR band anchor).
    const ex = p.exercises.find((e) => e.key === 'demo-anti-rotation')!;
    expect(checkEquipment(p, ex, 'gym').ok).toBe(true);
    expect(checkEquipment(p, ex, 'home')).toEqual({ ok: false, missing: [['cable-station', 'band-anchor']], unconfirmed: [] });
  });

  it('unilateral targets are per side and never double the set count (R3)', () => {
    const r = resolveSession(program(), MON_BUILD);
    expect(item(r, 'gym-mon-split')).toMatchObject({ sets: 3, target: { kind: 'reps', min: 8, max: 12, per: 'side' }, exercise: { laterality: 'unilateral' } });
  });
});

describe('temporary substitution (R4)', () => {
  it('keeps the slot’s sets, uses its own target/rest/effort, is not PR-equivalent and leaves the original intact', () => {
    const p = program();
    const r = resolveSession(p, MON_BUILD, { substitute: { 'gym-mon-squat': 'demo-split' } });
    const it2 = item(r, 'gym-mon-squat');
    expect(it2.sets).toBe(3);
    expect(it2.exercise.key).toBe('demo-squat'); // original prescription preserved
    expect(it2.substitution).toMatchObject({
      exercise: { key: 'demo-split' },
      catalogued: true,
      status: 'ready',
      target: { kind: 'reps', min: 8, max: 12, per: 'side' },
      rest_s: { min: 90, max: 90 },
      effort: { kind: 'rir', min: 2, max: 2 },
      pr_equivalent: false,
    });
    expect(p.prescriptions.find((x) => x.key === 'gym-mon-squat')!.exercise).toBe('demo-squat');
  });

  it('asks the owner for a target instead of inventing one, and reports missing equipment', () => {
    const p = program();
    const r = resolveSession(p, MON_BUILD, { substitute: { 'gym-mon-core': 'demo-alt-only' } });
    expect(item(r, 'gym-mon-core').substitution).toMatchObject({ status: 'needs_target', target: null, rest_s: null });
    const home = resolveSession(p, MON_HOME, { substitute: { 'home-mon-pull': 'demo-db-row' } });
    expect(item(home, 'home-mon-pull').substitution).toMatchObject({ status: 'missing_equipment', catalogued: false });
  });

  it('skipping is always allowed', () => {
    const r = resolveSession(program(), MON_BUILD, { skip: ['gym-mon-carry'] });
    expect(item(r, 'gym-mon-carry').skipped).toBe(true);
  });
});

describe('optional skill replacement (R8)', () => {
  it('takes an equal number of sets from the named prescription and never increases total sets', () => {
    const p = program();
    const plain = resolveSession(p, MON_BUILD);
    for (const n of [2, 3]) {
      const r = resolveSession(p, MON_BUILD, { includeOptional: ['gym-mon-skill'], replacementSets: { 'gym-mon-skill': n } });
      expect(item(r, 'gym-mon-skill')).toMatchObject({ included: true, sets: n, replaces: { prescription: 'gym-mon-pull', sets: n } });
      expect(item(r, 'gym-mon-pull').sets).toBe(4 - n);
      expect(totalSets(r)).toBe(totalSets(plain));
    }
  });

  it('never replaces more sets than are prescribed (clamped), and is dropped when it cannot fit', () => {
    const p = program();
    const r = resolveSession(p, MON_BASE, { includeOptional: ['gym-mon-skill'], replacementSets: { 'gym-mon-skill': 3 } });
    expect(item(r, 'gym-mon-skill').sets).toBe(2); // base has only 2 pull sets
    expect(item(r, 'gym-mon-pull').sets).toBe(0);
    const skipped = resolveSession(p, MON_BASE, { includeOptional: ['gym-mon-skill'], skip: ['gym-mon-pull'] });
    expect(item(skipped, 'gym-mon-skill')).toMatchObject({ included: false, sets: 0 });
  });

  it('is excluded unless chosen', () => {
    expect(item(resolveSession(program(), MON_BUILD), 'gym-mon-skill')).toMatchObject({ included: false });
  });
});

describe('conditioning and mobility', () => {
  it('offers only options eligible in the phase; optional runs only where eligible', () => {
    const p = program();
    expect(resolveSession(p, '2030-01-12').conditioning).toEqual([{ key: 'demo-sat', optional: false, options: [{ key: 'easy', name: 'Easy run', kind: 'run' }] }]);
    expect(resolveSession(p, '2030-01-26').conditioning[0]!.options.map((o) => o.key)).toEqual(['easy', 'intervals']);
    expect(resolveSession(p, '2030-01-10').conditioning).toEqual([]); // optional Thursday not eligible in base
    expect(resolveSession(p, '2030-01-24').conditioning).toEqual([{ key: 'demo-thu', optional: true, condition: 'only when recovered', options: [{ key: 'easy-short', name: 'Short easy run', kind: 'run' }] }]);
  });

  it('lists the scheduled mobility routine for the weekday', () => {
    expect(resolveSession(program(), MON_BASE).mobility).toEqual([{ routine: 'demo-prep', name: 'Demo prep', when: 'before_session', optional: false }]);
  });
});

describe('versions and snapshots', () => {
  it('picks the version in force: greatest effective date ≤ day, later import wins ties, deleted ignored', () => {
    const vs = [
      { id: 'a', effective_from: '2030-01-01', import_seq: 1 },
      { id: 'b', effective_from: '2030-02-01', import_seq: 2 },
      { id: 'c', effective_from: '2030-02-01', import_seq: 3 },
      { id: 'd', effective_from: '2030-03-01', import_seq: 4, deleted_at: '2030-01-01T00:00:00Z' },
    ];
    expect(versionFor(vs, '2029-12-31')).toBeNull();
    expect(versionFor(vs, '2030-01-31')?.id).toBe('a');
    expect(versionFor(vs, '2030-02-01')?.id).toBe('c');
    expect(versionFor(vs, '2030-04-01')?.id).toBe('c');
  });

  it('snapshots are deep-frozen copies', () => {
    const r = resolveSession(program(), MON_BASE);
    const snap = buildSnapshot({ id: 'v1', content_sha256: 'x' }, r, '2030-01-07T08:00:00Z');
    expect(Object.isFrozen(snap.resolution.items[0])).toBe(true);
    expect(() => {
      (snap.resolution.items[0] as { sets: number }).sets = 99;
    }).toThrow(TypeError);
    r.items[0]!.sets = 99; // mutating the source does not affect the snapshot
    expect(snap.resolution.items[0]!.sets).toBe(2);
  });
});

describe('property tests over randomized synthetic programs (seeded)', () => {
  // Small deterministic PRNG so failures are reproducible.
  const rng = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

  it('for 300 random programs × 30 random dates: phase rules, set accounting and no hidden defaults hold', () => {
    for (let s = 1; s <= 300; s++) {
      const rand = rng(s);
      const int = (a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
      const p = program((raw) => {
        // Random contiguous phases (the last open-ended), random set counts and optional flags.
        let day = Date.UTC(2030, 0, 1 + int(0, 6));
        const keys = ['base', 'home-block', 'build'] as const;
        raw.phases = keys.map((key, i) => {
          const start = new Date(day).toISOString().slice(0, 10);
          day += int(1, 20) * 86_400_000;
          const end = i === keys.length - 1 ? null : new Date(day - 86_400_000).toISOString().slice(0, 10);
          return { key, label: key, start, end: end as string, profile: key === 'home-block' ? 'home' : 'gym' };
        });
        for (const x of raw.prescriptions) {
          for (const ph of Object.keys(x.by_phase)) {
            const entry = (x.by_phase as Record<string, { sets?: number }>)[ph]!;
            if (entry.sets !== undefined && !('replaces' in x)) entry.sets = int(1, 5);
          }
          if (!('replaces' in x) && x.key !== 'gym-mon-pull') x.optional = rand() < 0.3;
        }
        const pull = raw.prescriptions.find((x) => x.key === 'gym-mon-pull')!;
        pull.by_phase = { base: { sets: int(2, 5) }, build: { sets: int(2, 5) } };
      });
      const first = p.phases.reduce((a, ph) => (ph.start < a ? ph.start : a), '9999');
      for (let d = 0; d < 30; d++) {
        const date = new Date(Date.UTC(2029, 11, 25) + int(0, 80) * 86_400_000).toISOString().slice(0, 10);
        const chosen = p.prescriptions.filter(() => rand() < 0.5).map((x) => x.key);
        const r = resolveSession(p, date, { includeOptional: chosen, replacementSets: { 'gym-mon-skill': int(1, 4) } });
        const phase = phaseFor(p, date);
        if (date < first) expect(r.status).toBe('no-phase');
        if (!phase) {
          expect(r.items).toEqual([]);
          continue;
        }
        const plain = resolveSession(p, date, { includeOptional: chosen.filter((k) => k !== 'gym-mon-skill') });
        expect(totalSets(r)).toBe(totalSets(plain)); // replacement never adds volume
        for (const i of r.items) {
          const rx = p.prescriptions.find((x) => x.key === i.prescription)!;
          expect(rx.by_phase[phase.key], 'only prescriptions of this phase').toBeDefined();
          if (i.optional && !chosen.includes(i.prescription)) expect(i.included).toBe(false);
          if (['power', 'skill', 'core', 'carry', 'mobility'].includes(i.role)) expect(i.effort.kind).not.toBe('rir');
          expect(i.sets).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });
});
