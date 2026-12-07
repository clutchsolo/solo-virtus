# Database Schema

§1 is the **current** V1.1 format, which is in production. §2–§8 are the **V1.2 design** [PROPOSED]. It is approved in principle (`DECISIONS.md`) and finalized when M2 and M3 are implemented and reviewed. Design rules come from `ARCHITECTURE.md` §5–§10.

## 1. V1.x: `localStorage['soloVirtus1']` [CURRENT]

```ts
type DB = {
  days: Record<'YYYY-MM-DD', Day>;
  photos: { date: string; src: string }[];          // legacy; [] once migrated (photos live in IndexedDB)
  targets: { cal?: number; protein?: number; goal?: number };   // private user settings, no code defaults
  settings?: { phases: Phase[]; noPhases?: boolean };           // V1.1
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

IndexedDB `soloVirtus` v1:
- store `photos` holds `{id, date, src}` (keyPath `id`; migrated ids are `legacy-<FNV hash>-<length>`);
- store `meta` has the keys `pending`, `preRestore`, `restoreState` and `unreadableData`.

**Backup file format** = the `DB` shape above, with photos inlined as data URLs. Every future version must import it.

## 2. V2 conventions

**Common columns** on every synced entity (Dexie and Postgres):

| Column | Meaning |
|---|---|
| `id` | UUID v7 for new records; UUID v5 for legacy imports |
| `owner_id` | Set by the server from `auth.uid()`, never from client payloads |
| `created_at`, `updated_at` | Server time (`updated_at` set by trigger) |
| `revision` | bigint, incremented by trigger; used for compare-and-set |
| `txid` | `xid8` of the last writing transaction (change-feed cursor; server only) |
| `deleted_at` | Tombstone |
| `schema_version` | Row format version |
| `source` | `manual` / `legacy_import` / `restore` / `coach_proposal` / `garmin` / `system` |
| `source_ref` | Import-ledger id, proposal id or external id |

**Dated records** also carry `local_date` (`YYYY-MM-DD`), `tz` (IANA) and `occurred_at` (UTC).

**Units:**
- Values are stored canonically: kg, m, s, g, kcal, ml.
- The original `entry_value` and `entry_unit` are kept, so a load entered as 135 lb is shown as 135 lb, never 134.99.
- Display units come from per-metric settings (imperial default).

**Local-only columns** (Dexie): `server_revision`, `dirty`.

## 3. Entities

| Area | Entity | Notes |
|---|---|---|
| Account | `profile` | Private targets (calories, protein, bodyweight milestone, gain band, hydration), units per metric, week start (Mon) |
| | `preferences` | Synced: Today modules, appearance (artwork intensity, density, motion), notifications |
| | `device_overrides` | **Local only**, keyed by device id: layout and density overrides |
| Program | `exercises` | Stable id, name, default **role** (D15: primary, secondary, accessory, power, skill, core, carry, mobility), equipment needs, bodyweight flag, load increment |
| | `exercise_alternatives` | Approved equivalent substitutions (content pending, A14) |
| | `equipment_profiles` | e.g. full gym, home: pull-up bar, home + dumbbells (≤ max load) |
| | `programs`, `program_versions` | A version is **immutable once used**; edits create a new version with an effective date |
| | `phases` | `program_version_id`, start/end (inclusive, open-ended allowed), `equipment_profile_id`, label, default RIR range |
| | `session_templates` | Weekday slot, name, kind (strength, aerobic, sports, mobility, rest) |
| | `prescriptions` | `session_template_id`, `exercise_id`, **optional `phase_id`** (phase-specific override, D1), order, role override, sets, rep range or duration, RIR, rest seconds (range allowed), load guidance, optional flag, equipment condition |
| Schedule | `schedule_templates`, `schedule_exceptions` | Recurrence on local dates; time blocks or exact times |
| | `schedule_occurrences` | Materialized when touched (moved, skipped, completed) |
| Training | `sessions` | `local_date`, template, status (`planned`, `active`, `completed`, `skipped`), mode (guided or full), **`prescription_snapshot` JSON** (frozen at start; `null` + `legacy=true` for V1 data), resume state, timer state (`started_at`, `duration_s`) |
| | `session_exercises` | Prescribed vs performed, order, temporary substitution (never changes the program) |
| | `sets` | `kind` (warmup or working), load (canonical + entry), reps, duration, RIR, `completed_at`, set number |
| | `activities` | **Unified** (D19): run, sport, mobility, other. Duration, distance, HR, elevation, effort, type (easy, tempo, interval, race, sport), `external_id` for Garmin dedupe |
| Fuel | `foods` | Source (manual, label, USDA, OFF), raw/cooked, serving mass, nutrients **nullable = unknown** |
| | `recipes`, `recipe_versions`, `recipe_ingredients` | Totals computed from ingredients |
| | `meal_logs` | **Nutrient snapshot** at logging time; `legacy_estimate` flag for V1 entries |
| | `hydration_logs` | Volume |
| | `pantry_items`, `grocery_lists` | V1.4 |
| Recover | `checkins` | Energy, soreness (overall plus optional muscle groups), stress, pain, illness, demanding sports; `pain_or_illness_legacy` for V1 |
| | `recovery_metrics` | Metric, value, source (manual or Garmin), `measured_at`, manual-override provenance |
| | `mobility_routines`, `mobility_completions` | |
| Progress | `bodyweights`, `measurements` | |
| | `photo_meta` | Pose, `sync_mode` (local or cloud), `upload_state`, checksum, `storage_path` |
| | `photo_blobs` | **Local only**: Blob store, never synced as rows |
| | `assessments`, `skill_pathways` | V1.3 |
| Coach | `goals` | Short, medium and long term |
| | `decisions` | Id, rule id + version, evidence ids, confidence/data sufficiency, old/new values, effective date, permission class (minor or major), status, reversal link |
| | `proposals` | Imported JSON, validation result, diff, status (pending, approved, rejected, deferred) |
| | `reviews` | Weekly/monthly summaries generated from actual records |
| System | `outbox`, `outbox_failed`, `conflict_log`, `import_ledger`, `meta` | Local |
| | `devices`, `processed_ops`, `sync_state` (`purge_horizon`) | Server |

Derived values (PRs, averages, trends, weekly objectives) are **computed from source records**. Any cache can be rebuilt.

## 4. Dexie (local)

- The database is named `sv2-<user-id>`.
- Each schema change is a new `db.version(n).stores(...).upgrade(...)`. Upgrades are additive and idempotent, and each has a fixture test that opens data from the previous version.
- The outbox entry is written in the same transaction as the record.

## 5. Postgres (Supabase) and security

- **Tables.** One table per synced entity, with the common columns and `owner_id uuid not null references auth.users`.
- **Unique keys:** `(owner_id, local_date)` for `checkins` and `bodyweights`; `(session_id, exercise_id, set_number, kind)` for `sets`.
- **RLS on every table:**
  ```sql
  create policy "<t>: owner select" on public.<t> for select to authenticated
    using (owner_id = auth.uid() and exists (select 1 from public.owner o where o.user_id = auth.uid()));
  revoke insert, update, delete on public.<t> from anon, authenticated;   -- writes only via RPC
  ```
- **Triggers:** `revision = old.revision + 1`, `updated_at = now()`, `txid = pg_current_xact_id()`.
- **RPCs:** `apply_changes`, `pull_changes`, `list_manifest`. All are `security definer`, use `search_path = ''`, check ownership explicitly and set `owner_id` server-side. Execute permission is granted to `authenticated` only. Algorithms: `ARCHITECTURE.md` §5.
- **`owner` table:** one row, inserted by hand; RLS `select` only where `user_id = auth.uid()`. Sign-ups are disabled after the owner account exists.
- **Storage:** bucket `progress-photos`, `public = false`, size and MIME limits. Policies allow access only to the path prefix `{auth.uid()}/` and only for the owner. Access is through short-lived signed URLs.

## 6. Sync bookkeeping
- `processed_ops(owner_id, op_id pk, result jsonb, created_at)`: idempotency. Entries are kept at least as long as tombstones.
- `devices(id, owner_id, label, last_cursor, last_seen)` and `sync_state(owner_id, purge_horizon)`: tombstone purging and long-offline detection.

## 7. Legacy migration mapping (V1 → V2)

| V1 | V2 |
|---|---|
| Distinct exercise name in `days[*].sets` | `exercises` (gym and home variants with the same name share one record, as in V1) |
| A day with sets, notes or overrides | `sessions` with `prescription_snapshot = null`, `legacy = true`, shown as "Prescription not recorded (V1)" |
| `sets[name][i]` (non-null) | `sets` with `set_number = i + 1`, `kind = working`, `legacy = true`. Free text such as "BW" or "30 sec" is kept as the entry value; numeric fields are filled when the text can be parsed |
| `foods[]` | `meal_logs` with `legacy_estimate = true` (values kept as history, not reused as templates, D9) |
| `recovery` | `checkins` + `recovery_metrics` (source `manual`, legacy); `pain` → `pain_or_illness_legacy` |
| `runs[]` | `activities` (kind run) |
| `weight` | `bodyweights` |
| Photos (IndexedDB `photos`, or `db.photos` data URLs) | `photo_meta` + `photo_blobs`, `sync_mode = local`, de-duplicated by checksum |
| `targets`, `settings.phases` | `profile`, `phases` (+ equipment profile), in the private owner program |
| `meta.preRestore`, `restoreState`, `unreadableData`, `pending` | **Not imported**; listed in the import report and left in V1 storage |

- **Ids:** `uuidv5(NAMESPACE_SV, "legacy:v1:<kind>:<date>:<natural key>")`, e.g. `sets:<date>:<exercise>:<index>`, `photo:<content id>`.
- **Collisions:** if a record with the same id but different content exists, both are kept, with the clash recorded in `import_ledger`.

## 8. Backup archive (ZIP, D14)

```
manifest.json   { format: "solo-virtus-backup", format_version, schema_version, app_version, exported_at,
                  counts: {table: n}, files: [{path, sha256, bytes}], photos: [{id, sync_mode, path}],
                  incomplete: false | {reasons: [...]} }
data/<table>.json
photos/<id>.jpg
```

V2 also imports V1 JSON (§1 format). V1.1 can't read the ZIP format; that is why "Export for V1" exists (`ARCHITECTURE.md` §10).
