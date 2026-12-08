// Canonical units (DATABASE_SCHEMA §2, M2_PROPOSAL §1.6). Values are stored canonically (kg, m, s, ml)
// next to the value and unit the owner entered, so a load entered as 135 lb is shown as 135 lb, never 134.99.
// null always means "unknown"; 0 is a real, explicitly recorded zero.

export const UNITS = {
  kg: { dimension: 'mass', toCanonical: 1 },
  g: { dimension: 'mass', toCanonical: 0.001 },
  lb: { dimension: 'mass', toCanonical: 0.45359237 },
  m: { dimension: 'distance', toCanonical: 1 },
  km: { dimension: 'distance', toCanonical: 1000 },
  mi: { dimension: 'distance', toCanonical: 1609.344 },
  yd: { dimension: 'distance', toCanonical: 0.9144 },
  s: { dimension: 'duration', toCanonical: 1 },
  min: { dimension: 'duration', toCanonical: 60 },
  h: { dimension: 'duration', toCanonical: 3600 },
  ml: { dimension: 'volume', toCanonical: 1 },
  l: { dimension: 'volume', toCanonical: 1000 },
} as const;

export type Unit = keyof typeof UNITS;
export type Dimension = (typeof UNITS)[Unit]['dimension'];
export const CANONICAL: Record<Dimension, Unit> = { mass: 'kg', distance: 'm', duration: 's', volume: 'ml' };

export const isUnit = (u: string): u is Unit => Object.hasOwn(UNITS, u);

/** A measured quantity: the canonical value plus exactly what was entered. */
export type Quantity = { canonical: number; unit: Unit; entry_value: number; entry_unit: Unit };

export function quantity(entryValue: number, entryUnit: Unit): Quantity {
  if (!Number.isFinite(entryValue)) throw new RangeError(`Not a finite number: ${entryValue}`);
  const u = UNITS[entryUnit];
  return {
    canonical: entryValue * u.toCanonical,
    unit: CANONICAL[u.dimension],
    entry_value: entryValue,
    entry_unit: entryUnit,
  };
}

/** Convert a quantity for display. The entered unit returns the entered value exactly (no float drift). */
export function inUnit(q: Quantity, unit: Unit): number {
  if (UNITS[unit].dimension !== UNITS[q.entry_unit].dimension) {
    throw new TypeError(`Cannot express ${UNITS[q.entry_unit].dimension} in ${unit}`);
  }
  return unit === q.entry_unit ? q.entry_value : q.canonical / UNITS[unit].toCanonical;
}

/**
 * Load conventions (R11, generic). Assistance is its own field and is never a negative load.
 * `value: null` = unknown; a quantity of 0 is valid when explicitly recorded (e.g. 0 added load).
 */
export const LOAD_MODES = [
  'barbell_total', // total including the bar
  'per_dumbbell', // one dumbbell
  'per_hand', // each hand (carries)
  'working_hand', // the working hand (one-sided carry)
  'added', // added external load (weighted calisthenics)
  'assisted', // separate assistance amount
  'bodyweight', // no load field
  'machine', // displayed stack or pin value, with machine context
  'pending', // not yet specified: cannot be logged with a load
] as const;
export type LoadMode = (typeof LOAD_MODES)[number];

export type Load =
  | { mode: Exclude<LoadMode, 'assisted' | 'bodyweight' | 'pending'>; value: Quantity | null; machine?: string }
  | { mode: 'assisted'; assistance: Quantity | null }
  | { mode: 'bodyweight' };

export function load(mode: LoadMode, entry: { value: number; unit: Unit } | null = null, machine?: string): Load {
  if (mode === 'pending') throw new TypeError('Load convention is pending for this exercise; it cannot be logged yet');
  if (mode === 'bodyweight') {
    if (entry) throw new TypeError('Bodyweight exercises have no load value');
    return { mode };
  }
  if (entry && UNITS[entry.unit].dimension !== 'mass') throw new TypeError(`${entry.unit} is not a mass unit`);
  if (entry && entry.value < 0) throw new RangeError('Loads and assistance are never negative');
  const q = entry ? quantity(entry.value, entry.unit) : null;
  if (mode === 'assisted') return { mode, assistance: q };
  return machine === undefined ? { mode, value: q } : { mode, value: q, machine };
}
