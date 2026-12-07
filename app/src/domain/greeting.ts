// Today greeting by local time window (DECISIONS.md A11).
// Morning: before 12:00 · Afternoon: 12:00–16:59 · Evening: 17:00 onward.
// No personal identifiers: the owner's name will come from the private profile (M2+), never from source.

export type TimeWindow = 'morning' | 'afternoon' | 'evening';

export const AFTERNOON_START_HOUR = 12;
export const EVENING_START_HOUR = 17;

export function timeWindow(now: Date): TimeWindow {
  const h = now.getHours();
  if (h < AFTERNOON_START_HOUR) return 'morning';
  if (h < EVENING_START_HOUR) return 'afternoon';
  return 'evening';
}

export function greeting(now: Date): string {
  return `Good ${timeWindow(now)}.`;
}

/** e.g. "Monday / January 7" (English UI, local date). */
export function dateEyebrow(now: Date): string {
  const weekday = now.toLocaleDateString('en-US', { weekday: 'long' });
  const monthDay = now.toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
  return `${weekday} / ${monthDay}`;
}
