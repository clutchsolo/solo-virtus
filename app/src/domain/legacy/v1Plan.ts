// V1.1 plan() and recovery-v1, ported exactly for parity testing (M2-17). Source: the production
// index.html (V1.1, merge bca168e). The exercise tables below are copied verbatim from it by a script.
// This module only reproduces V1 behaviour so V2 can be compared with it; it does not change V1, and it
// is not the V2 program model (the approved private program replaces these tables in V2 by design).

type E = { n: string; s: number; r: string; t: number };
const E = (n: string, s: number, r: string, t = 120): E => ({ n, s, r, t });

export const V1_GYM: Record<number, E[]> = {1:[E('Explosive pull-ups',3,'3'),E('Bench press',3,'4–6',180),E('Pull-ups',3,'4–6',180),E('Overhead press',3,'5–8'),E('Chest-supported row',3,'6–10'),E('Dips',2,'6–10'),E('Hammer curls',2,'8–12',90)],2:[E('Back squat',3,'4–6',180),E('Romanian deadlift',3,'6–8',180),E('Bulgarian split squat',3,'8/leg'),E('Leg curl',2,'10–15',90),E('Calf raise',3,'10–15',90),E('Ab wheel',3,'6–12',60),E('Pallof press',2,'10/side',60)],4:[E('Incline dumbbell press',3,'8–12'),E('Chin-ups',3,'6–10'),E('Cable row',3,'8–12'),E('Dumbbell shoulder press',2,'8–12'),E('Lateral raise',3,'12–20',60),E('Reverse fly',2,'12–20',60),E('Incline curl',3,'10–15',90),E('Triceps extension',3,'10–15',90)],5:[E('Box jumps',3,'3'),E('Broad jumps',2,'3'),E('Front squat',3,'6–10',180),E('Hip thrust',3,'8–12'),E('Walking lunges',2,'10/leg'),E('Leg curl',2,'10–15'),E('Seated calf raise',3,'12–20'),E('Hanging leg raise',3,'8–12',60),E('Farmer carry',3,'40 m',90)]};
export const V1_HOME: Record<number, E[]> = {1:[E('Explosive pull-ups',3,'3'),E('Strict pull-ups',4,'6–10'),E('Archer push-ups',3,'6–10/side'),E('Pike push-ups',3,'6–12'),E('Close-grip push-ups',3,'10–20')],2:[E('Bulgarian split squat',4,'8–15/leg'),E('Single-leg RDL',4,'10–15/leg'),E('Reverse lunge',3,'10–15/leg'),E('Sliding hamstring curl',3,'8–15'),E('Single-leg calf raise',3,'15–25'),E('Hollow hold',3,'30–45 sec'),E('Side plank',2,'30–45 sec')],4:[E('Chin-ups',4,'6–12'),E('Feet-elevated push-ups',4,'10–20'),E('Pike push-ups',3,'8–15'),E('Diamond push-ups',3,'10–20')],5:[E('Broad jumps',3,'3'),E('Squat jumps',3,'3'),E('Assisted pistol squat',3,'6–10/leg'),E('Bulgarian split squat',3,'12–20/leg'),E('Single-leg glute bridge',3,'12–20'),E('Single-leg calf raise',3,'15–25'),E('Hanging leg raise',3,'8–15')]};

export type V1Recovery = { sleep?: unknown; energy?: unknown; sore?: unknown; ready?: unknown; sports?: unknown; pain?: unknown; hrv?: unknown };
export type V1PhaseSetting = { label: string; start: string; end: string; equipment: 'gym' | 'home'; volume: 'full' | '3' | 'reduced' };
export type V1DayInput = { override?: number; equipment?: '' | 'gym' | 'home'; dumbbells?: boolean; recovery?: V1Recovery };

/** recovery-v1 flag count, exactly as V1.1 computes it (same coercions, same thresholds). */
export function v1RecoveryFlags(r: V1Recovery): number {
  const n = (v: unknown) => +(v as number);
  return (
    (n(r.sleep) < 6 && r.sleep !== undefined ? 1 : 0) +
    (n(r.energy) <= 4 && r.energy !== undefined ? 1 : 0) +
    (n(r.sore) >= 7 ? 1 : 0) +
    (n(r.ready) < 25 && r.ready !== undefined ? 1 : 0) +
    (r.sports ? 1 : 0) +
    (r.hrv === 'Low' || r.hrv === 'Unbalanced' ? 1 : 0)
  );
}

export function v1Status(r: V1Recovery): string {
  return r.pain ? 'Rest / assess symptoms' : v1RecoveryFlags(r) >= 2 ? 'Reduce workload' : 'Controlled training';
}

/** V1.1 `plan()` for one date, given that day's record and the phase settings. */
export function v1Plan(day: V1DayInput | undefined, phases: V1PhaseSetting[], date: string) {
  const d = day ?? {};
  const w = d.override ?? new Date(date + 'T12:00:00').getDay();
  const ph = phases.find((p) => (!p.start || date >= p.start) && (!p.end || date <= p.end));
  const limited = d.equipment ? d.equipment === 'home' : ph?.equipment === 'home';
  const r = d.recovery ?? {};
  const flags = v1RecoveryFlags(r);
  const status = v1Status(r);
  let base = (limited ? V1_HOME : V1_GYM)[w] || [];
  if (limited && d.dumbbells && [1, 4].includes(w)) base = [...base, E('Dumbbell row', 3, '10–15'), E('Dumbbell curl', 2, '10–15')];
  const reduced = ph?.volume === 'reduced' || flags >= 2;
  return {
    w,
    limited,
    phase: ph?.label || '',
    status,
    rir: reduced ? '3–4' : '2–3',
    ex: r.pain ? [] : base.map((e) => ({ ...e, s: reduced ? Math.min(2, e.s) : ph?.volume === '3' ? Math.min(e.s, 3) : e.s })),
    text: r.pain
      ? 'Avoid demanding training; seek care for concerning symptoms.'
      : w === 3
        ? '30–45 min conversational run'
        : w === 6
          ? '40–60 min easy run or sports; harder efforts only when recovered'
          : w === 0
            ? 'Rest or gentle mobility'
            : 'Warm up 8–10 minutes. Stop for sharp pain.',
  };
}
