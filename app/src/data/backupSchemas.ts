import { z } from 'zod';
import { canonicalJson, sha256Hex } from '../domain/canonical';
import { isLocalDate } from '../domain/dates';
import { parseProgram } from '../domain/program/schema';
import { ENTITY_TABLES, type EntityTableName } from './db';
import { exerciseId, programId, programVersionId } from './ids';
import { SCHEMA_VERSION } from './repo';

// Table-specific record schemas for backup validation (review F8). A backup with valid checksums but
// invalid DOMAIN content is rejected. Nothing is normalized: fields are strict (unknown fields refused),
// enums are closed, numbers must be finite, dates must be real, nested values are typed, and program
// content must satisfy the approved program schema. These are STRUCTURAL rules only: no numerical
// training limits are invented (coaching bounds are pending decisions, A14).

z.config({ jitless: true });

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 'not a valid id');
const key = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const timestamp = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/, 'not a UTC timestamp')
  .refine((s) => isLocalDate(s.slice(0, 10)) && Number.isFinite(Date.parse(s)), 'not a real timestamp');
const localDate = z.string().refine(isLocalDate, 'not a real calendar date');
const finite = z.number().refine(Number.isFinite, 'not a finite number');
const text = (max: number) => z.string().max(max);
const entry = z.strictObject({
  text: text(200),
  value: finite.nullable(),
  unit: text(20).nullable(),
  unit_source: text(200).optional(),
  meaning: z.literal('bodyweight').optional(),
});
const restoredFrom = z.strictObject({ profile_id: text(80), source: text(40), source_ref: text(200).nullable(), revision: z.int().min(1), created_at: text(40) });

const base = {
  id: uuid,
  profile_id: uuid,
  owner_id: z.null(),
  created_at: timestamp,
  updated_at: timestamp,
  revision: z.int().min(1).max(1_000_000_000),
  deleted_at: timestamp.nullable(),
  schema_version: z.literal(SCHEMA_VERSION),
  source: z.enum(['manual', 'program_import', 'legacy_import', 'restore', 'system']),
  source_ref: text(200).nullable(),
  restored_from: restoredFrom.optional(),
};
const legacyHash = { legacy_hash: hex64.nullable().optional() };

export const ROW_SCHEMAS: Record<EntityTableName, z.ZodType> = {
  programs: z.strictObject({ ...base, key, name: text(120).min(1) }),
  exercises: z.strictObject({ ...base, program_id: uuid, key, name: text(120).min(1) }),
  program_versions: z.strictObject({ ...base, program_id: uuid, program_key: key, content_sha256: hex64, effective_from: localDate, import_seq: z.int().min(1), format_version: z.literal(1), content: z.record(z.string(), z.unknown()) }),
  skill_stage_log: z.strictObject({ ...base, pathway_key: key, stage_key: key, program_version_id: uuid, recorded_at: timestamp, note: text(1000).nullable() }),
  sessions: z.strictObject({
    ...base,
    ...legacyHash,
    local_date: localDate,
    status: z.enum(['planned', 'completed']),
    program_version_id: uuid.nullable(),
    prescription_snapshot: z.strictObject({ program_version_id: uuid, content_sha256: hex64, created_at: timestamp, resolution: z.record(z.string(), z.unknown()) }).nullable(),
    legacy: z.strictObject({ notes: text(10_000).nullable(), override: z.int().min(0).max(6).nullable(), equipment: z.enum(['gym', 'home']).nullable(), dumbbells: z.boolean().nullable() }).nullable().optional(),
    notes: text(10_000).optional(),
  }),
  session_exercises: z.strictObject({
    ...base,
    ...legacyHash,
    session_id: uuid,
    order: z.int().min(1).max(10_000),
    legacy_name: text(120).min(1),
    exercise_id: uuid.nullable(),
    related_exercise_id: uuid.nullable(),
    mapping: z.strictObject({ alias: text(100).nullable(), relation: z.enum(['same', 'related']).nullable(), status: z.enum(['mapped', 'related', 'unmapped', 'ambiguous', 'program-missing']), context: z.unknown() }).nullable(),
  }),
  sets: z.strictObject({ ...base, ...legacyHash, session_exercise_id: uuid, set_number: z.int().min(1).max(10_000), kind: z.enum(['working', 'warmup']), side: z.enum(['both', 'left', 'right']), load: entry.nullable(), reps: entry.nullable(), rir: entry.nullable(), done: z.boolean(), legacy: z.boolean() }),
  activities: z.strictObject({
    ...base,
    ...legacyHash,
    local_date: localDate,
    kind: z.enum(['run', 'sport', 'walk', 'other']),
    legacy_kind: text(100).nullable(),
    duration_s: finite.min(0).nullable(),
    duration: entry.nullable(),
    distance_m: finite.min(0).nullable(),
    distance: entry.nullable(),
    avg_hr: entry.nullable(),
    effort: entry.nullable(),
    provenance: z.strictObject({ rule: z.literal('O-6'), source_field: z.literal('miles'), source_value: text(200) }).nullable(),
  }),
  mobility_completions: z.strictObject({ ...base, ...legacyHash, local_date: localDate, routine_key: key.nullable(), legacy_name: text(120).nullable() }),
  meal_logs: z.strictObject({ ...base, ...legacyHash, local_date: localDate, name: text(200).nullable(), calories: entry.nullable(), protein_g: entry.nullable(), legacy_estimate: z.boolean() }),
  checkins: z.strictObject({ ...base, ...legacyHash, local_date: localDate, energy: entry.nullable(), soreness: entry.nullable(), demanding_sports: z.boolean().nullable(), pain_or_illness_legacy: z.boolean().nullable() }),
  recovery_metrics: z.strictObject({ ...base, ...legacyHash, local_date: localDate, metric: z.enum(['sleep', 'score', 'ready', 'rhr', 'baseline', 'hrv_status']), value: entry, source_kind: z.literal('manual') }),
  bodyweights: z.strictObject({ ...base, ...legacyHash, local_date: localDate, weight: entry }),
  photo_meta: z.strictObject({ ...base, ...legacyHash, local_date: localDate.nullable(), sha256: hex64, media_type: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/gif']), bytes: z.int().min(1), sync_mode: z.literal('local') }),
  profile: z.strictObject({ ...base, ...legacyHash, legacy_targets: z.record(z.enum(['cal', 'protein', 'goal']), z.strictObject({ text: text(200), value: finite.nullable() })).nullable(), legacy_settings: z.unknown() }),
  preferences: z.strictObject({ ...base, values: z.record(z.string(), z.unknown()) }),
};

export const LOCAL_SCHEMAS = {
  record_revisions: z.strictObject({ id: uuid, table: z.enum(ENTITY_TABLES as [EntityTableName, ...EntityTableName[]]), row_id: uuid, revision: z.int().min(1), row: z.record(z.string(), z.unknown()), reason: text(500), recorded_at: timestamp }),
  import_ledger: z
    .strictObject({
      id: uuid,
      kind: z.enum(['v1-import', 'restore']),
      status: z.enum(['applying', 'complete', 'undoing', 'undone', 'failed']),
      source_sha256: z.union([hex64, z.literal('')]),
      created_at: timestamp,
      updated_at: timestamp,
      cursor: z.int().min(0),
      total_chunks: z.int().min(0),
      details: z.record(z.string(), z.unknown()),
    })
    .refine((l) => l.cursor <= l.total_chunks, 'cursor beyond the total'),
  import_conflicts: z.strictObject({
    id: uuid,
    import_id: uuid,
    table: z.enum(['photo_blobs', ...ENTITY_TABLES] as [string, ...string[]]),
    row_id: uuid,
    incoming: z.record(z.string(), z.unknown()),
    active: z.record(z.string(), z.unknown()).nullable(),
    parent_conflict_id: uuid.nullable(),
    status: z.enum(['open', 'discarded-by-undo', 'resolved']),
    created_at: timestamp,
  }),
  legacy_sources: z.strictObject({ id: uuid, sha256: hex64, byte_length: z.int().min(0), chunks: z.int().min(1), file_name: text(255), received_at: timestamp }),
} as const;

export type RowIssue = string;

/** Domain checks that need several fields or other rows (deterministic ids, program content). */
export async function checkRowSemantics(table: EntityTableName, r: Record<string, unknown>, programKeyById: Map<string, string>): Promise<RowIssue | null> {
  if (table === 'programs' && r.id !== programId(r.key as string)) return 'id does not match the program key';
  if (table === 'exercises') {
    const pk = programKeyById.get(r.program_id as string);
    if (pk && r.id !== exerciseId(pk, r.key as string)) return 'id does not match the program and exercise key';
  }
  if (table === 'program_versions') {
    const parsed = parseProgram(r.content);
    if (!parsed.ok) return `program content is not valid (${parsed.issues[0]?.path}: ${parsed.issues[0]?.message})`;
    if (canonicalJson(parsed.program) !== canonicalJson(r.content)) return 'program content is not in validated form';
    const sha = await sha256Hex(canonicalJson(r.content));
    if (sha !== r.content_sha256 || programVersionId(r.program_key as string, sha) !== r.id || programId(r.program_key as string) !== r.program_id) return 'does not match its content';
  }
  if (table === 'sessions') {
    const snap = r.prescription_snapshot as { program_version_id: string } | null;
    if (snap && snap.program_version_id !== r.program_version_id) return 'prescription snapshot belongs to another program version';
  }
  return null;
}
