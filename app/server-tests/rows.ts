import type { EntityTableName } from '../src/data/db';
import { exerciseId, newId, programId } from '../src/data/ids';
import { clientRows, type ClientRow, type TableRows } from './fixtures';

// Minimal valid SYNTHETIC client rows per table, shaped exactly like the client's (backupSchemas.ts ROW_SCHEMAS).

export const T0 = '2030-01-01T08:00:00.000Z';
const PROFILE = '0193f000-0000-7000-8000-000000000001';

export function base(fields: Record<string, unknown>, id = newId()): ClientRow {
  return { id, profile_id: PROFILE, owner_id: null, created_at: T0, updated_at: T0, revision: 1, deleted_at: null, schema_version: 1, source: 'manual', source_ref: null, ...fields } as ClientRow;
}
const entry = (text: string, value: number | null, unit: string | null = null) => ({ text, value, unit });

export const make = {
  program: (key: string) => base({ key, name: `Program ${key}` }, programId(key)),
  exercise: (programKey: string, key: string) => base({ program_id: programId(programKey), key, name: `Exercise ${key}` }, exerciseId(programKey, key)),
  session: (local_date = '2030-01-02', extra: Record<string, unknown> = {}) => base({ local_date, status: 'completed', program_version_id: null, prescription_snapshot: null, ...extra }),
  sessionExercise: (session_id: string) => base({ session_id, order: 1, legacy_name: 'Squat', exercise_id: null, related_exercise_id: null, mapping: null }),
  set: (session_exercise_id: string, set_number = 1) =>
    base({ session_exercise_id, set_number, kind: 'working', side: 'both', load: entry('100', 100, 'lb'), reps: entry('5', 5), rir: null, done: true, legacy: false }),
  activity: (local_date = '2030-01-02') => base({ local_date, kind: 'run', legacy_kind: null, duration_s: 1800, duration: null, distance_m: 5000, distance: null, avg_hr: null, effort: null, provenance: null }),
  meal: (name = 'Oats', local_date = '2030-01-02') => base({ local_date, name, calories: entry('400', 400), protein_g: null, legacy_estimate: false }),
  checkin: (local_date = '2030-01-02') => base({ local_date, energy: entry('7', 7), soreness: null, demanding_sports: null, pain_or_illness_legacy: null }),
  bodyweight: (local_date = '2030-01-02') => base({ local_date, weight: entry('180', 180, 'lb') }),
  preferences: () => base({ values: { density: 'comfortable' } }),
};

let cached: TableRows | null = null;
/** Real rows from the client's own program + V1 import (30 synthetic days). */
export async function realRows(): Promise<TableRows> {
  return (cached ??= await clientRows({ days: 30 }));
}
export const first = async (t: EntityTableName) => {
  const r = (await realRows())[t]?.[0];
  if (!r) throw new Error(`no ${t} row in the synthetic fixture`);
  return structuredClone(r);
};
