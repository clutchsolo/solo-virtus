import { describe, expect, it } from 'vitest';
import { dateEyebrow, greeting, timeWindow } from './greeting';

const at = (h: number, m = 0) => new Date(2030, 0, 7, h, m); // synthetic local date (Monday)

describe('greeting time windows (A11)', () => {
  it.each([
    [0, 0, 'morning'],
    [11, 59, 'morning'],
    [12, 0, 'afternoon'],
    [16, 59, 'afternoon'],
    [17, 0, 'evening'],
    [23, 59, 'evening'],
  ] as const)('%i:%i is %s', (h, m, w) => {
    expect(timeWindow(at(h, m))).toBe(w);
  });

  it('contains no personal identifiers', () => {
    expect(greeting(at(9))).toBe('Good morning.');
    expect(greeting(at(13))).toBe('Good afternoon.');
    expect(greeting(at(20))).toBe('Good evening.');
  });

  it('formats the date eyebrow', () => {
    expect(dateEyebrow(at(9))).toBe('Monday / January 7');
  });
});
