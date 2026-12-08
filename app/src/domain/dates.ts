// Local calendar dates (YYYY-MM-DD) used at every date boundary: program files, effective dates,
// phase resolution and session creation (F1). A string must have the right shape AND name a real day:
// no month 13, no 31 April, no 29 February outside leap years. No time zone is involved.

const SHAPE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const isLeapYear = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

export function daysInMonth(year: number, month: number): number {
  return month === 2 ? (isLeapYear(year) ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function isLocalDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = SHAPE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return y >= 1 && mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

/** Throw a RangeError naming the field unless `value` is a real calendar date. */
export function assertLocalDate(value: unknown, what = 'date'): asserts value is string {
  if (!isLocalDate(value)) throw new RangeError(`${what} must be a real calendar date (YYYY-MM-DD); got ${JSON.stringify(value)}`);
}

/** The next calendar day (pure string arithmetic on validated dates). */
export function nextDay(date: string): string {
  assertLocalDate(date);
  let [y, m, d] = date.split('-').map(Number) as [number, number, number];
  if (++d > daysInMonth(y, m)) {
    d = 1;
    if (++m > 12) {
      m = 1;
      y++;
    }
  }
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
