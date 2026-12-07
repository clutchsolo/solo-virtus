# Database Schema

## 1. V1.x prototype: `localStorage['soloVirtus1']`

```ts
type DB = {
  days: Record<'YYYY-MM-DD', Day>;
  photos: { date: string; src: string }[];          // legacy; [] since V1.1 (photos live in IndexedDB)
  targets: { cal?: number; protein?: number; goal?: number };   // private user settings, no code defaults since V1.1
  settings?: { phases: Phase[] };                   // V1.1
};
type Phase = { label: string; start: string /* '' = open */; end: string; equipment: 'gym'|'home'; volume: 'full'|'3'|'reduced' };
type Day = {
  sets: Record<ExerciseName, ({ w?: string; r?: string; rir?: string; done?: boolean } | null)[]>; // null = gap
  foods: { name: string; cal: number; protein: number }[];
  recovery: { sleep?; score?; ready?; rhr?; baseline?; energy?; sore?: number; hrv?: string; sports?: boolean; pain?: boolean };
  runs: { kind: string; mins: number; miles: number; hr: string; effort: string }[];
  weight?: number; notes?: string; override?: 0|1|2|3|4|5|6; equipment?: ''|'gym'|'home'; dumbbells?: boolean;
};
```

IndexedDB `soloVirtus` v1 (V1.1): store `photos` `{id, date, src}` (keyPath `id`), store `meta` (keys `preRestore`, `unreadableData`).

**Backup file format** = the `DB` shape above with photos inlined. All future versions must import it (V1.0 backups have no `settings`; V1.0 `photos` contain data URLs).

## 2. V1.2 IndexedDB (Dexie)

Every synced table has: `id` (UUID v7, primary key), `updated_at` (server time, null until synced), `version` (int), `deleted_at`, `dirty` (0/1, indexed).

```ts
db.version(1).stores({
  settings:          'id',                                   // single row: targets, units, recovery thresholds, backup reminder
  phases:            'id, start_date',
  exercises:         'id, &slug',                            // catalogue; stable ids replace name keys (A8)
  program_slots:     'id, [weekday+equipment]',
  workout_sessions:  'id, &date_slot, date',                 // date_slot = `${date}#${slot}`
  set_logs:          'id, session_id, exercise_id, &[session_id+exercise_id+set_no]',
  foods:             'id, name',
  meal_templates:    'id, name',
  food_entries:      'id, date',
  recovery_checkins: 'id, &date',
  activities:        'id, date',
  bodyweights:       'id, &date',
  photos:            'id, date',                             // Blob + remote_path + upload_state
  outbox:            '++seq, table, record_id',
  outbox_failed:     '++seq',
  conflict_log:      '++seq, table, record_id',
  meta:              'key'                                   // last_pulled_at per table, schema info, legacy_import_done
});
```

**Migrations**: each schema change is a new `db.version(n).stores(...).upgrade(tx => ...)`; upgrades are additive and idempotent; each has a fixture test that opens the previous version's data.

## 3. V1.2 Supabase (Postgres) — plan only, not created

Common columns on every table:

```sql
id uuid primary key,                         -- client generated (v7)
user_id uuid not null default auth.uid() references auth.users,
created_at timestamptz not null default now(),
updated_at timestamptz not null default now(),   -- set by trigger on every write
version int not null default 1,                  -- incremented by trigger
deleted_at timestamptz
```

| Table | Columns (besides common) | Unique |
|---|---|---|
| `owner` | `user_id` only (one row) | pk user_id |
| `settings` | `targets jsonb`, `recovery_rules jsonb`, `units text` | `(user_id)` |
| `phases` | `label`, `start_date date null`, `end_date date null`, `equipment text check in ('gym','home')`, `volume text check in ('full','3','reduced')` | — |
| `exercises` | `slug`, `name`, `category`, `equipment`, `is_bodyweight`, `increment_lb numeric`, `archived` | `(user_id, slug)` |
| `program_slots` | `weekday smallint`, `equipment`, `position`, `exercise_id`, `sets`, `reps_text`, `rest_s` | — |
| `workout_sessions` | `date`, `slot smallint`, `session_index`, `equipment`, `dumbbells`, `notes`, `status` | `(user_id, date, slot)` |
| `set_logs` | `session_id`, `exercise_id`, `set_no`, `load_lb numeric`, `reps int`, `duration_s int`, `raw_load text`, `raw_reps text`, `rir numeric`, `done bool` | `(session_id, exercise_id, set_no)` |
| `foods` | `name`, `serving_desc`, `kcal`, `protein_g`, `is_estimate`, `ingredients jsonb` | — |
| `meal_templates` | `name`, `items jsonb` (food id + qty) | — |
| `food_entries` | `date`, `food_id null`, `template_id null`, `name`, `portion numeric`, `kcal`, `protein_g`, `is_estimate` | — |
| `recovery_checkins` | `date`, `sleep_h`, `sleep_score`, `readiness`, `hrv_status`, `rhr`, `rhr_baseline`, `energy`, `soreness`, `sports bool`, `pain bool` | `(user_id, date)` |
| `activities` | `date`, `kind`, `minutes`, `miles`, `avg_hr`, `rpe` | — |
| `bodyweights` | `date`, `weight_lb` | `(user_id, date)` |
| `progress_photos` | `date`, `storage_path`, `width`, `height` | — |

`raw_load`/`raw_reps` keep V1 free-text entries ("BW", "30 sec") losslessly; parsed numeric columns filled when parseable.

### Row-level security (every table)

```sql
alter table public.<t> enable row level security;
create policy "<t>: owner only" on public.<t>
  for all to authenticated
  using      (user_id = auth.uid() and exists (select 1 from public.owner o where o.user_id = auth.uid()))
  with check (user_id = auth.uid() and exists (select 1 from public.owner o where o.user_id = auth.uid()));
-- no policies for anon → anon gets nothing
```
`owner` table: RLS on, `select` only for `user_id = auth.uid()`, no insert/update policy (row inserted once via SQL editor).

### Private storage

Bucket `progress-photos`, `public = false`, file size limit ~2 MB, MIME `image/jpeg`.

```sql
create policy "photos: owner read/write own folder" on storage.objects
  for all to authenticated
  using      (bucket_id = 'progress-photos' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'progress-photos' and (storage.foldername(name))[1] = auth.uid()::text);
```

## 4. Legacy migration (V1.x → V1.2)

Runs once per device (flag `meta.legacy_import_done`), also available as "Import V1 backup file".

1. Read `localStorage['soloVirtus1']` and IndexedDB `soloVirtus.photos`; or parse a backup file → run the same validation as V1.1 `clean()`.
2. Exercises: map each distinct exercise name to a catalogue entry (create custom entries for unknown names).
3. For each day: `workout_sessions` row (slot 0) if it has sets/notes/overrides; `set_logs` from each non-null set (set_no = array index + 1); `food_entries`; `recovery_checkins`; `activities`; `bodyweights`.
4. **Deterministic ids**: UUID v5 derived from `legacy:{date}:{kind}:{index}` so importing the same data twice (or on two devices) produces the same ids → no duplicates after sync.
5. Targets and phases → `settings`, `phases`.
6. The legacy localStorage entry is **not deleted**; a "V1 data imported on {date}" marker is stored separately.
7. Import report shown (counts per type, skipped entries).

## 5. Backup compatibility

- V1.2 export: `{ format: 'solo-virtus', version: 2, exported_at, tables: {...} }` with photos as base64 (optional "exclude photos").
- V1.2 import accepts version 2 and the V1 shape.
- V1.1 restore rejects version-2 files with a clear message (no silent partial import).
