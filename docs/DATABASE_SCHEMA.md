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
| `profile_id` | Local profile (provenance and isolation key, **not authorization**; A15, A24) |
| `owner_id` | Set by the server from `auth.uid()`, never from client payloads (null locally until binding) |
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
| Program | `programs` | Program identity (UUID v5 of the program key) |
| | `exercises` | **Stable exercise identity** across versions and renames (A16): key and current display name |
| | `program_versions` | **Immutable validated content document** (A16): equipment catalogue and profiles, exercise specs (name, laterality, load convention, requirements), phases, role effort, session templates, prescriptions (role per prescription, typed targets, rest range, optional, sets per phase, replacements), substitutions, progression models, skill pathways, mobility routines and schedule, conditioning, pending fields. Plus `content_sha256` (canonical JSON), `effective_from` and import sequence. Identical content → same id (idempotent); changed content → new version. **[REFINED in M2a: version-specific items live inside the immutable document instead of mutable tables.]** |
| | `skill_stage_log` | Manual skill-stage records (append-only; no automatic advancement) |
| Schedule | `schedule_templates`, `schedule_exceptions` | Recurrence on local dates; time blocks or exact times |
| | `schedule_occurrences` | Materialized when touched (moved, skipped, completed) |
| Training | `sessions` | `local_date`, template, status (`planned`, `active`, `completed`, `skipped`), mode (guided or full), **`prescription_snapshot` JSON** (frozen at creation, never rewritten; `null` + `legacy=true` for V1 data), resume state, timer state (`started_at`, `duration_s`) |
| | `session_exercises` | Prescribed vs performed, order, temporary substitution (never changes the program) |
| | `sets` | `kind` (warmup or working), **`side`** (`both`, `left`, `right`: one prescribed unilateral set covers both sides, logged per side), load (mode per R11: `barbell_total`, `per_dumbbell`, `per_hand`, `working_hand`, `added`, `bodyweight`, `machine`; **assistance stored separately** from load), canonical + entry value, reps, duration, effort (RIR or quality), `completed_at`, set number |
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
| System | `outbox`, `outbox_failed`, `record_revisions`, `meta` (incl. `change_counter`) | Local (M2a) |
| | `import_ledger`, `import_conflicts` (quarantine, A17), `legacy_sources` (exact bytes, A18), `restore_snapshots` (A22) | Local (M2b) |
| | `devices`, `processed_ops`, `sync_state` (`purge_horizon`) | Server |

Derived values (PRs, averages, trends, weekly objectives) are **computed from source records**. Any cache can be rebuilt.

### 3a. Implemented local schema (M2b, schema v2)
- **Entity stores (synced in M3):** `programs`, `exercises`, `program_versions`, `skill_stage_log`, `sessions`, `session_exercises`, `sets`, `activities`, `mobility_completions`, `meal_logs`, `checkins`, `recovery_metrics`, `bodyweights`, `photo_meta`, `profile`, `preferences`.
- **Local-only stores:** `meta`, `outbox`, `record_revisions`, `photo_blobs` (original bytes as `Uint8Array`), `legacy_sources` (metadata of exact source files), `import_ledger` (V1 imports and restores), `import_conflicts` (quarantine), `restore_snapshots` (metadata), `blob_chunks`.
- **`blob_chunks`** holds the bytes of sources and safety copies as ordered 16 MB parts. They're reassembled and SHA-256-verified on read; a missing part is an error. Browsers cap a single IndexedDB value (Chromium: about 127 MB), which a 410 MB benchmark source hit when it was stored whole.
- **Legacy rows** carry `legacy_hash` (the SHA-256 of their imported content).
- **Entered values** are `{text, value, unit, unit_source?}`. `null` means not recorded.

## 4. Dexie (local)

- Databases are per local profile: `sv2-p-<profileId>`. The profile registry is the IndexedDB database `sv2-registry` (O-1, refined by AUTH-5 F2: localStorage isn't atomic across tabs). Binding to an account happens only by explicit confirmation (A15, M3).
- An open returns `ready`, `update-required`, `blocked`, `closed-by-other-tab` or `error` (A23). It never resets automatically.
- Each schema change is a new `db.version(n).stores(...).upgrade(...)`. Upgrades are additive and idempotent, and each has a fixture test that opens data from the previous version.
- The outbox entry is written in the same transaction as the record.

## 5. Postgres (Supabase) and security

> **Implemented in M3a (PR #8, under review).** Tables, privileges and RPC contracts as built: `M3_PROPOSAL.md` §11. Migrations: `supabase/migrations/`.

- **Tables.** One table per synced entity, with the common columns and `owner_id uuid not null references auth.users`. **Primary key `(owner_id, id)`** (A28): deterministic ids can't collide across accounts, and references resolve only inside the owner's data. The full client row is kept in `data jsonb`; typed key, parent and flag columns are generated from it.
- **Unique keys [REFINED, AUTH-11]:** exactly the client's unique keys, so the server never refuses data the client accepts:
  - `programs (owner_id, key)`;
  - `exercises (owner_id, program_id, key)`;
  - `program_versions (owner_id, program_id, content_sha256)`.

  The earlier proposal of one check-in or bodyweight per date is dropped; same-date entries from two devices are separate rows.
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
- `private.processed_ops(owner_id, op_id, payload_hash, result, created_at)`: idempotency. **Kept indefinitely during M3** (A26).
- `devices(id, owner_id, label, last_cursor, last_seen)` and `sync_state(owner_id, purge_horizon)`: tombstone purging and long-offline detection.

## 7. Legacy migration mapping (V1 → V2)

| V1 | V2 |
|---|---|
| Distinct exercise name in `days[*].sets` | Legacy exercise identity with its original name, linked to a program exercise **only** through an approved alias whose context agrees (AUTH-4). Otherwise it stays legacy-only. |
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
- **Collisions (A17):** if a record with the same id but different content exists, the active record stays unchanged and the incoming one is stored in `import_conflicts` with both versions and provenance. It's **inactive** (excluded from statistics, totals and unique keys) until the owner resolves it. Children of a quarantined parent are quarantined with it. A repeated import finds the same conflict id.
- **Exercise aliases (AUTH-4):**
  - mapped only when movement and equipment context agree;
  - the original legacy name, context and mapping provenance are kept;
  - bodyweight legacy names that may correspond to loaded variants stay distinct and are linked as related;
  - ambiguous names stay legacy-only.
- **Source (A18):** the original file bytes are stored unchanged with their SHA-256.

## 8. Backup archive (ZIP, D14)

Safety limits (A20), consistent export (A21) and non-destructive undo (A22): `ARCHITECTURE.md` §8. `profile_id` in the manifest is provenance only (A24).

```
manifest.json   { format: "solo-virtus-backup", format_version: 1, schema_version, app_version, exported_at, profile_id, change_counter,
                  counts: {table: n}, files: [{path, sha256, bytes}],
                  photos: [{id, sha256, media_type, path}], sources: [{id, sha256, path}],
                  incomplete: false | {reasons: [...]}, omitted: [{kind: "photo"|"source", id, reason}],
                  exclusions: [{store, reason}], notice }
data/<table>.json      every entity table + record_revisions, import_ledger, import_conflicts, legacy_sources (all required)
photos/<id>.<ext>      original bytes, stored uncompressed
sources/<id>.bin       exact V1 source files
README.txt             "not encrypted" notice (and the incomplete reasons, if any)
```

- **Validation (review F8):** strict table-specific schemas in `app/src/data/backupSchemas.ts`. Unknown fields, invalid ids, dates, timestamps, enums or non-finite numbers are rejected. Deterministic ids must match their keys or content. Program content must pass the approved program schema. Counts, unique keys, references, photo and source metadata vs bytes, and bookkeeping integrity are checked. Nothing is normalized.
- **Incomplete backups (F12):** `incomplete` is set if and only if `omitted` lists something. A live photo or source record without its file is accepted only if it's listed in `omitted`.
- **Size (F11):** a backup is at most **100 MB** (`SUPPORTED.maxBackupBytes`). Export refuses to build anything larger, so every exported backup can be restored.

V2 also imports V1 JSON (§1 format). V1.1 can't read the ZIP format; that is why "Export for V1" exists (`ARCHITECTURE.md` §10).
