// SYNTHETIC FIXTURE — generic demo data for tests only. Not the owner's program; never imported by app code.
// The marker string below is scanned for in the production build to prove fixtures are not bundled.
export const FIXTURE_MARKER = 'SYNTHETIC-FIXTURE-7c1e';

export function syntheticProgram() {
  return {
    format: 'solo-virtus-program',
    format_version: 1,
    program: { key: 'demo', name: `Demo program ${FIXTURE_MARKER}`, approved_at: '2030-01-01T09:00:00-05:00' },
    equipment: [
      { key: 'barbell-rack', name: 'Barbell and rack' },
      { key: 'cable-station', name: 'Cable station' },
      { key: 'band-anchor', name: 'Band and anchor' },
      { key: 'dumbbells', name: 'Dumbbells' },
      { key: 'pull-up-bar', name: 'Pull-up bar' },
      { key: 'step', name: 'Step', kind: 'support' },
      { key: 'landing-area', name: 'Clear landing area', kind: 'space' },
    ],
    equipment_profiles: [
      { key: 'gym', name: 'Full gym', available: [{ equipment: 'barbell-rack' }, { equipment: 'cable-station' }, { equipment: 'dumbbells' }, { equipment: 'pull-up-bar' }, { equipment: 'step' }, { equipment: 'landing-area' }] },
      { key: 'home', name: 'Home', available: [{ equipment: 'pull-up-bar' }], unconfirmed: ['step', 'landing-area'] },
      { key: 'home-db', name: 'Home + dumbbells', available: [{ equipment: 'pull-up-bar' }, { equipment: 'dumbbells', max_load: { value: 20, unit: 'lb' } }], unconfirmed: ['step', 'landing-area'] },
    ],
    exercises: [
      { key: 'demo-squat', name: 'Demo squat', default_role: 'primary', laterality: 'bilateral', load: 'barbell_total', requires: [['barbell-rack']], progression: 'demo-barbell' },
      { key: 'demo-pull', name: 'Demo pull', default_role: 'primary', laterality: 'bilateral', load: 'bodyweight', requires: [['pull-up-bar']] },
      { key: 'demo-jump', name: 'Demo jump', default_role: 'power', laterality: 'bilateral', load: 'bodyweight', requires: [['landing-area']] },
      { key: 'demo-split', name: 'Demo split squat', default_role: 'secondary', laterality: 'unilateral', load: 'per_dumbbell', requires: [] },
      { key: 'demo-anti-rotation', name: 'Demo anti-rotation', default_role: 'core', laterality: 'unilateral', load: 'machine', requires: [['cable-station', 'band-anchor']] },
      { key: 'demo-db-row', name: 'Demo one-arm row', default_role: 'secondary', laterality: 'unilateral', load: 'per_dumbbell', requires: [['dumbbells']] },
      { key: 'demo-calf', name: 'Demo single-leg calf raise', default_role: 'accessory', laterality: 'unilateral', load: 'bodyweight', requires: [['step']] },
      { key: 'demo-carry', name: 'Demo carry', default_role: 'carry', laterality: 'bilateral', load: 'per_hand', requires: [['dumbbells']] },
      { key: 'demo-skill', name: 'Demo skill drill', default_role: 'skill', laterality: 'bilateral', load: 'bodyweight', requires: [['pull-up-bar']] },
      { key: 'demo-alt-only', name: 'Demo alternative (no target)', default_role: 'secondary', laterality: 'bilateral', load: 'pending', requires: [] },
    ],
    role_effort: [
      { phases: ['base', 'home-block'], effort: { primary: { kind: 'rir', min: 3, max: 4 }, secondary: { kind: 'rir', min: 3, max: 4 }, accessory: { kind: 'rir', min: 3, max: 4 }, power: { kind: 'quality' }, skill: { kind: 'quality' }, core: { kind: 'controlled' }, carry: { kind: 'posture_grip' } } },
      { phases: ['build'], effort: { primary: { kind: 'rir', min: 2, max: 2, qualifier: 'generally' }, secondary: { kind: 'rir', min: 2, max: 2 }, accessory: { kind: 'rir', min: 1, max: 2 }, power: { kind: 'quality' }, skill: { kind: 'quality' }, core: { kind: 'controlled' }, carry: { kind: 'posture_grip' } } },
    ],
    phases: [
      { key: 'base', label: 'Base', start: '2030-01-07', end: '2030-01-13', profile: 'gym' },
      { key: 'home-block', label: 'Home block', start: '2030-01-14', end: '2030-01-20', profile: 'home' },
      { key: 'build', label: 'Build', start: '2030-01-21', end: null, profile: 'gym' },
    ],
    session_templates: [
      { key: 'gym-mon', profile: 'gym', weekday: 1, kind: 'strength', name: 'Gym Monday' },
      { key: 'home-mon', profile: 'home', weekday: 1, kind: 'strength', name: 'Home Monday' },
    ],
    prescriptions: [
      { key: 'gym-mon-jump', session: 'gym-mon', exercise: 'demo-jump', order: 1, role: 'power', target: { kind: 'reps', min: 3, max: 3, per: 'set' }, rest_s: { min: 120, max: 120 }, optional: false, by_phase: { base: { sets: 2 }, build: { sets: 3 } } },
      { key: 'gym-mon-squat', session: 'gym-mon', exercise: 'demo-squat', order: 2, role: 'primary', target: { kind: 'reps', min: 4, max: 6, per: 'set' }, rest_s: { min: 180, max: 180 }, optional: false, by_phase: { base: { sets: 2 }, build: { sets: 3 } } },
      { key: 'gym-mon-pull', session: 'gym-mon', exercise: 'demo-pull', order: 3, role: 'primary', target: { kind: 'reps', min: 6, max: 10, per: 'set' }, rest_s: { min: 120, max: 120 }, optional: false, by_phase: { base: { sets: 2 }, build: { sets: 4 } } },
      { key: 'gym-mon-skill', session: 'gym-mon', exercise: 'demo-skill', order: 4, role: 'skill', target: { kind: 'pending', note: 'stage-specific drill to be set after assessment' }, rest_s: null, optional: true, by_phase: { base: { sets_range: { min: 2, max: 3 } }, build: { sets_range: { min: 2, max: 3 } } }, replaces: { prescription: 'gym-mon-pull', mode: 'equal_sets' }, skill: { pathway: 'demo-pathway' } },
      { key: 'gym-mon-split', session: 'gym-mon', exercise: 'demo-split', order: 5, role: 'secondary', target: { kind: 'reps', min: 8, max: 12, per: 'side' }, rest_s: { min: 90, max: 90 }, optional: false, by_phase: { base: { sets: 1 }, build: { sets: 3 } } },
      { key: 'gym-mon-core', session: 'gym-mon', exercise: 'demo-anti-rotation', order: 6, role: 'core', target: { kind: 'reps', min: 10, max: 10, per: 'side' }, rest_s: { min: 60, max: 60 }, optional: false, by_phase: { base: { sets: 1 }, build: { sets: 2 } } },
      { key: 'gym-mon-carry', session: 'gym-mon', exercise: 'demo-carry', order: 7, role: 'carry', target: { kind: 'distance', min_m: 40, max_m: 40, per: 'set' }, rest_s: { min: 90, max: 90 }, optional: false, by_phase: { base: { sets: 2 }, build: { sets: 3 } } },
      { key: 'home-mon-pull', session: 'home-mon', exercise: 'demo-pull', order: 1, role: 'primary', target: { kind: 'reps', min: 6, max: 12, per: 'set' }, rest_s: { min: 120, max: 120 }, optional: false, by_phase: { 'home-block': { sets: 4 } } },
      { key: 'home-mon-split', session: 'home-mon', exercise: 'demo-split', order: 2, role: 'primary', target: { kind: 'reps', min: 12, max: 20, per: 'side' }, rest_s: { min: 120, max: 120 }, optional: false, by_phase: { 'home-block': { sets: 3 } } },
      { key: 'home-mon-calf', session: 'home-mon', exercise: 'demo-calf', order: 3, role: 'accessory', target: { kind: 'reps', min: 15, max: 25, per: 'side' }, rest_s: { min: 60, max: 60 }, optional: false, by_phase: { 'home-block': { sets: 3 } } },
      { key: 'home-mon-row', session: 'home-mon', exercise: 'demo-db-row', order: 4, role: 'secondary', target: { kind: 'reps', min: 10, max: 15, per: 'side' }, rest_s: { min: 120, max: 120 }, optional: true, by_phase: { 'home-block': { sets: 3 } } },
    ],
    substitutions: [
      { from: 'demo-squat', to: 'demo-split' },
      { from: 'demo-carry', to: 'demo-db-row' },
      { from: 'demo-anti-rotation', to: 'demo-alt-only' },
    ],
    progression_models: [{ key: 'demo-barbell', rule: 'add load once every set reaches the top of the range', increment: { value: 5, unit: 'lb' } }],
    skill_pathways: [
      { key: 'demo-pathway', name: 'Demo skill', stages: [{ key: 'foundation', name: 'Foundation' }, { key: 'explosive', name: 'Explosive' }, { key: 'transition', name: 'Transition' }], assessment_candidates: ['explosive'] },
    ],
    mobility_routines: [
      { key: 'demo-prep', name: 'Demo prep', minutes: { min: 5, max: 8 }, steps: [{ key: 'hold', name: 'Demo hold', target: { kind: 'duration', min_s: 30, max_s: 30, per: 'side' } }, { key: 'swing', name: 'Demo swing', target: { kind: 'reps', min: 10, max: 10, per: 'direction' } }, { key: 'scap', name: 'Demo scap', target: { kind: 'reps', min: 6, max: 6, per: 'set' }, sets: 2 }] },
      { key: 'demo-prep-short', name: 'Demo prep (short)', minutes: { min: 3, max: 5 }, variant_of: 'demo-prep', steps: [], pending_note: 'shortened sequence not yet specified' },
    ],
    mobility_schedule: [{ weekday: 1, routine: 'demo-prep', when: 'before_session' }, { weekday: 3, routine: 'demo-prep-short', when: 'standalone' }],
    conditioning: [
      {
        key: 'demo-sat',
        weekday: 6,
        optional: false,
        options: [
          { key: 'easy', name: 'Easy run', kind: 'run', duration_s: { min: 1800, max: 2400 }, effort: { kind: 'rpe', min: 3, max: 4 } },
          { key: 'intervals', name: 'Intervals', kind: 'run', segments: [{ kind: 'warmup', duration_s: { min: 600, max: 600 } }, { kind: 'interval', repeats: 3, duration_s: { min: 180, max: 180 }, effort: { kind: 'rpe', min: 7, max: 7, qualifier: 'approximately' } }, { kind: 'cooldown', duration_s: { min: 300, max: 600 } }] },
        ],
        eligibility: [{ phases: ['base', 'home-block'], options: ['easy'] }, { phases: ['build'], options: ['easy', 'intervals'] }],
      },
      { key: 'demo-thu', weekday: 4, optional: true, condition: 'only when recovered', options: [{ key: 'easy-short', name: 'Short easy run', kind: 'run', duration_s: { min: 1200, max: 1800 }, effort: { kind: 'rpe', min: 3, max: 4 } }], eligibility: [{ phases: ['build'], options: ['easy-short'] }] },
    ],
    pending: [{ path: 'exercises.demo-alt-only.load', note: 'load convention to be confirmed' }],
  };
}

export type SyntheticProgram = ReturnType<typeof syntheticProgram>;
