import { describe, expect, it } from 'vitest';
import { UNITS, inUnit, load, quantity, type Unit } from './units';

// M2-04: units round-trip exactly; null ≠ 0; load conventions (R11).

describe('quantities', () => {
  const units = Object.keys(UNITS) as Unit[];
  const values = [0, 0.5, 1, 2.5, 45, 135, 225.5, 1609.344, 99999];

  it('returns the entered value exactly in the entered unit, for every unit and value', () => {
    for (const u of units) for (const v of values) expect(inUnit(quantity(v, u), u)).toBe(v);
  });

  it('stores canonical units (kg, m, s, ml) and converts between units of one dimension', () => {
    expect(quantity(135, 'lb')).toEqual({ canonical: 135 * 0.45359237, unit: 'kg', entry_value: 135, entry_unit: 'lb' });
    expect(quantity(1, 'mi').canonical).toBe(1609.344);
    expect(quantity(2, 'min')).toMatchObject({ canonical: 120, unit: 's' });
    expect(inUnit(quantity(100, 'kg'), 'lb')).toBeCloseTo(220.462, 3);
    for (const u of units) for (const w of units) {
      if (UNITS[u].dimension !== UNITS[w].dimension) continue;
      const back = inUnit(quantity(inUnit(quantity(123.25, u), w), w), u);
      expect(back).toBeCloseTo(123.25, 9);
    }
  });

  it('refuses cross-dimension conversion and non-finite values', () => {
    expect(() => inUnit(quantity(5, 'kg'), 'm')).toThrow(TypeError);
    expect(() => quantity(Number.NaN, 'kg')).toThrow(RangeError);
    expect(() => quantity(Number.POSITIVE_INFINITY, 'm')).toThrow(RangeError);
  });
});

describe('load conventions (R11)', () => {
  it('keeps unknown (null) distinct from an explicit zero', () => {
    expect(load('added', null)).toEqual({ mode: 'added', value: null });
    const zero = load('added', { value: 0, unit: 'lb' });
    expect(zero).toMatchObject({ mode: 'added', value: { canonical: 0, entry_value: 0, entry_unit: 'lb' } });
    expect(zero).not.toEqual(load('added', null));
  });

  it('records assistance separately, never as a negative load', () => {
    expect(load('assisted', { value: 30, unit: 'lb' })).toMatchObject({ mode: 'assisted', assistance: { entry_value: 30 } });
    expect(load('assisted', { value: 30, unit: 'lb' })).not.toHaveProperty('value');
    expect(() => load('added', { value: -10, unit: 'lb' })).toThrow(RangeError);
  });

  it('bodyweight has no load value; pending cannot be logged; loads must be mass', () => {
    expect(load('bodyweight')).toEqual({ mode: 'bodyweight' });
    expect(() => load('bodyweight', { value: 10, unit: 'kg' })).toThrow(TypeError);
    expect(() => load('pending')).toThrow(/pending/);
    expect(() => load('per_hand', { value: 40, unit: 'm' })).toThrow(TypeError);
  });

  it('keeps machine context and every mode the owner approved', () => {
    expect(load('machine', { value: 70, unit: 'lb' }, 'Seated curl (pin 7)')).toMatchObject({ mode: 'machine', machine: 'Seated curl (pin 7)' });
    for (const m of ['barbell_total', 'per_dumbbell', 'per_hand', 'working_hand', 'added'] as const) {
      expect(load(m, { value: 20, unit: 'kg' })).toMatchObject({ mode: m, value: { canonical: 20 } });
    }
  });
});
