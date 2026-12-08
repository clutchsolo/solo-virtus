import { describe, expect, it } from 'vitest';
import { assertLocalDate, daysInMonth, isLeapYear, isLocalDate, nextDay } from './dates';
import { isoWeekday, phaseFor, versionFor } from './program/resolve';

// F1: real calendar dates at every boundary (format AND existence).

describe('local calendar dates (F1)', () => {
  it('accepts real dates, including real leap days', () => {
    for (const d of ['2030-01-01', '2030-12-31', '2028-02-29', '2000-02-29', '2030-04-30', '0001-01-01']) expect(isLocalDate(d), d).toBe(true);
  });

  it('rejects impossible dates, months, leap days and wrong shapes', () => {
    for (const d of ['2030-02-29', '1900-02-29', '2100-02-29', '2030-02-30', '2030-04-31', '2030-06-31', '2030-13-01', '2030-00-10', '2030-01-00', '2030-01-32', '0000-01-01', '2030-1-1', '30-01-01', '2030/01/01', ' 2030-01-01', '2030-01-01T00:00', '', 20300101, null, undefined]) {
      expect(isLocalDate(d), String(d)).toBe(false);
    }
  });

  it('knows leap years and month lengths', () => {
    expect([1900, 2000, 2028, 2030, 2100].map(isLeapYear)).toEqual([false, true, true, false, false]);
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((m) => daysInMonth(2030, m))).toEqual([31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]);
    expect(daysInMonth(2028, 2)).toBe(29);
  });

  it('nextDay crosses month, leap-day and year boundaries', () => {
    expect(nextDay('2030-01-31')).toBe('2030-02-01');
    expect(nextDay('2028-02-28')).toBe('2028-02-29');
    expect(nextDay('2028-02-29')).toBe('2028-03-01');
    expect(nextDay('2030-02-28')).toBe('2030-03-01');
    expect(nextDay('2030-12-31')).toBe('2031-01-01');
    expect(() => nextDay('2030-02-30')).toThrow(RangeError);
  });

  it('domain functions refuse impossible dates instead of silently rolling them over', () => {
    expect(() => assertLocalDate('2030-02-30', 'Session date')).toThrow(/Session date must be a real calendar date/);
    expect(() => isoWeekday('2030-02-30')).toThrow(RangeError);
    expect(() => phaseFor({ phases: [] } as never, '2030-13-01')).toThrow(RangeError);
    expect(() => versionFor([], '2030-02-29')).toThrow(RangeError);
  });
});
