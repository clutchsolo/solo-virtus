# M2 Proposal — Data layer, program model, V1 migration and backups

_Status: **PROPOSED, planning only** (AUTH-3, 2026-12-07). **M2 implementation is not authorized.** For ChatGPT review and owner approval._
_Builds on `ARCHITECTURE.md` §4–§10 and `DATABASE_SCHEMA.md` §2–§8 (approved in principle). Where this document refines them, the change is marked **[REFINES]** and listed in §9._

**Privacy.** Every example here is **synthetic**. The owner's matrix was reconciled privately (`private/M2_TRAINING_MATRIX_RECONCILIATION.md`, git-ignored); findings are cited here only as R1–R13.

**Requirement and decision IDs:** A3–A7, A13, A14, D1, D3, D4, D8, D9, D14, D15, D19, D21; spec §3 TR1/TR3, F1, R1–R3, P1, C1/C2, SE1–SE3; §5 Legacy.

---

## 0. Summary

M2 builds the **local data foundation** inside `app/`. It adds no login, no sync and no deployment:

1. **An account-ready IndexedDB database** (Dexie), with versioned migrations, stable ids, canonical units, provenance, revisions and an outbox ready for M3. Everything is written through one repository layer in atomic transactions.
2. **A typed program model**:
   - exercises, roles, equipment, phases, session templates and phase-specific prescriptions;
   - effort targets (RIR or movement quality), substitutions, progression models, skill pathways, mobility routines, conditioning options;
   - immutable program versions and prescription snapshots.

   It's loaded from a **private program file** the owner imports locally.
3. **A non-destructive V1 importer**:
   - it reads V1 JSON backups only;
   - it produces a dry-run report and needs confirmation;
   - a deterministic-id ledger makes it resumable and undoable;
   - original source data is preserved.
4. **ZIP backups**:
   - a SHA-256 manifest;
   - restore preview;
   - transactional restore with a pre-restore snapshot;
   - legacy JSON accepted.
5. **Domain parity**: V1 `plan()` and recovery-v1 ported as pure functions and proven equal to V1.1 on a synthetic grid.
6. **A minimal Settings → Data screen** for the operations above (import, backup, restore, storage status). This is the only UI in M2.

---

## 1. Local data architecture

### 1.1 Database, scoping and storage

- **Library:** Dexie 4 over IndexedDB (§5).
- **Account scoping before auth exists [REFINES ARCHITECTURE §6]:**
  - M2 has no login, so there's no user id to name the database `sv2-<user-id>`. Proposal:
    - a local **profile registry** at `localStorage['sv2:profiles']` = `[{ profileId, dbName, boundUserId: null, createdAt }]`;
    - the database is named **`sv2-p-<profileId>`** (random UUID).
  - **At M3:** the first sign-in binds the profile (`boundUserId = auth.uid()`). From then on, the app opens only databases bound to the stored session, which meets A4's sign-out lock by lookup rather than by name. There's no copy step, so no risk of a half-copied database.
  - **Alternative:** rename at M3 by copying into `sv2-<user-id>`. IndexedDB can't rename databases, so this means a full copy with verification. Not recommended.
  - **Decision O-1.**
- **V1 storage is never opened for writing.**
  - V2 reads V1 data **only from a V1 JSON file** in M2.
  - Direct same-origin reading of `localStorage['soloVirtus1']` is impossible in M2 anyway: the dev server (`127.0.0.1`) is a different origin from GitHub Pages. It's added at M7, through the same pipeline.
- **Persistence:**
  - `navigator.storage.persist()` is requested before the first import or restore.
  - Settings → Data shows `navigator.storage.estimate()` usage and quota, and whether persistence was granted.
- **Honest labelling (A4):** browser storage isn't encrypted by SOLO Virtus. The same sentence appears on the Data screen.

### 1.2 Schema and migrations

- `db.version(n).stores({...}).upgrade(tx => ...)`. Upgrades are **additive and idempotent**. Every version ships a fixture: a database created at version n−1 is opened and checked at version n.
- Each row carries `schema_version` (its row format). Readers accept the current and previous formats; writers always write the current one.
- A **downgrade guard** applies: if the database version is newer than the app (an older tab or build), the app opens read-only and shows "Reload to update", instead of failing or overwriting.
- `meta` store: `{ key: 'app', schemaVersion, createdAt, profileId }`.

### 1.3 Stores (M2)

Columns follow `DATABASE_SCHEMA.md` §2.

**Common columns:**
- `id`, `owner_id` (null until M3);
- `created_at`, `updated_at`;
- `revision` (local counter in M2; the server revision arrives in M3), `deleted_at`;
- `schema_version`, `source`, `source_ref`.

**Dated rows** add `local_date`, `tz` and `occurred_at`.

| Group | Store (Dexie indexes) | Notes |
|---|---|---|
| System | `meta`, `outbox` (`++seq, op_id, table, row_id`), `import_ledger` (`id, source_sha256, status`), `legacy_sources` (`id, sha256`), `record_revisions` (`id, [table+row_id]`), `restore_snapshots` (`id, created_at`) | `outbox` is **written but not sent** until M3 |
| Account | `profile`, `preferences`, `device_overrides` (local only) | Private targets live here as data, never in code |
| Program | `equipment`, `equipment_profiles`, `exercises`, `exercise_aliases` (`id, [legacy_name+context]`), `exercise_alternatives`, `programs`, `program_versions` (`id, program_id, content_sha256`), `phases` (`id, program_version_id, start, end`), `session_templates`, `prescriptions` (`id, program_version_id, session_template_id`), `progression_models`, `skill_pathways`, `mobility_routines`, `conditioning_templates` | See §2 |
| Training | `sessions` (`id, local_date, status`), `session_exercises` (`id, session_id`), `sets` (`id, session_exercise_id`), `activities` (`id, local_date, kind`), `mobility_completions` | Stores and repositories only; no logging UI until M4 |
| Fuel | `meal_logs` (`id, local_date`) | Legacy estimates (D9). Food database and recipes come later. |
| Recover | `checkins` (`id, &local_date`), `recovery_metrics` (`id, local_date, metric`) | |
| Progress | `bodyweights` (`id, &local_date`), `photo_meta` (`id, local_date, sha256`), `photo_blobs` (`id`) | `photo_blobs` local only; `sync_mode = local` (A7) |

`exercise_aliases`, `legacy_sources`, `record_revisions`, `restore_snapshots`, `progression_models` and `conditioning_templates` are **new** relative to DATABASE_SCHEMA §3 **[REFINES]**.

### 1.4 Stable identifiers

| Record origin | Id |
|---|---|
| Created in the app | **UUID v7** (time-ordered) |
| Imported from V1 | **UUID v5** of `legacy:v1:<kind>:<natural key>` (§3.3) |
| Imported from a program file | **UUID v5** of `program:<programKey>:<kind>:<stable key>`, e.g. `program:main:exercise:bench-press-synthetic` |

- The program file's readable keys stay as `key` fields. Ids never change when names change. Re-importing the same file yields the same ids.
- UUID v5 uses a fixed, published project namespace UUID (generated once, committed as a constant).

### 1.5 Canonical units

- Stored canonically: **kg, m, s, ml, g, kcal**.
- The original is kept as `entry_value` + `entry_unit`, so 135 lb is displayed as 135 lb, never 134.99.
- Display units are per metric (imperial default, A10).
- Conversions are pure, unit-tested functions. Round-trip tests cover every unit pair at boundary values.

**Load kinds** (per exercise):
- `external` (barbell or machine);
- `per_hand` (dumbbells, carries);
- `added` (weighted calisthenics; 0 allowed);
- `assisted` (negative assistance);
- `bodyweight` (no load field).

`null` always means **unknown**, never 0 (D9, F1).

### 1.6 Atomic writes

- **The repository is the only write path** (`app/src/data/repo/`). The UI and domain code never touch Dexie.
- Each logical write is **one `rw` transaction**. It covers the record(s), the `outbox` entry, a `record_revisions` entry when a completed record is edited, and the `import_ledger` update where relevant.
- **Rule:** no non-IndexedDB `await` inside a transaction. Dexie transactions auto-commit when control leaves IndexedDB. So hashing, ZIP decoding and image decoding all happen **before** the transaction opens; tests enforce this.
- **Failure handling:** any thrown error aborts the whole transaction, and the UI reports "Not saved" with the reason. Quota errors are surfaced, never swallowed.
- **Concurrency between tabs:** `revision` compare-and-set on update (`where id and revision = expected`). A mismatch raises a conflict instead of a lost update. M3 extends this to the server.

### 1.7 Revisions, provenance and immutability (A5, C1/C2)

- **`source`:** `manual` / `legacy_import` / `program_import` / `restore` / `system` (`coach_proposal` and `garmin` come later). **`source_ref`** points to the ledger, program version or restore.
- **Completed sessions, sets, meal logs and check-ins stay intact.** An explicit owner edit writes the prior row to `record_revisions` (who, when, why) before updating. There are no silent rewrites.
- **Program versions are immutable once used.** A changed program file creates a new `program_version` with an effective date, and the old one stays.
- **Prescription snapshots:** `sessions.prescription_snapshot` is frozen when a session starts (M4 uses it). M2 provides the resolver and the snapshot builder, with tests. A snapshot contains:
  - the program version id and phase id;
  - per exercise: names, targets, effort, rest and the optional flag, as resolved.

### 1.8 Sync compatibility (M3)

- **Same column names as the Postgres tables.**
  - `owner_id` is set server-side.
  - Tombstones are used (`deleted_at`). There are no hard deletes of synced entities.
  - `photo_blobs` and `device_overrides` are never synced.
- **Outbox entries:** `{ op_id (UUID v7), table, row_id, base_revision, payload, created_at }`, written in the same transaction as the record. M3 drains them via `apply_changes`. **M2 sends nothing.**
- **Imports and restores** create ordinary outbox entries, so imported data syncs once M3 exists. The owner decides when to enable sync (M3).

---

## 2. Training configuration mapping

### 2.1 Private program file (import contract)

The owner's matrix JSON is a **reference, not an import contract** (handoff). M2 defines a typed contract, **`solo-virtus-program` v1**:
- validated with a zod schema;
- every reference must resolve;
- phase boundaries are checked;
- nothing is inferred.

The owner's actual file is produced **privately** (§7, step P2). The repo contains only the schema and **synthetic** example programs.

```jsonc
// SYNTHETIC EXAMPLE — not the owner's program
{
  "format": "solo-virtus-program", "format_version": 1,
  "program": { "key": "demo", "name": "Demo hybrid" },
  "equipment": [{ "key": "barbell-rack" }, { "key": "pull-up-bar" }, { "key": "dumbbells", "max_load": { "value": 20, "unit": "lb" } }],
  "equipment_profiles": [{ "key": "gym", "equipment": ["barbell-rack", "pull-up-bar"] }, { "key": "home", "equipment": ["pull-up-bar", "dumbbells"] }],
  "exercises": [
    { "key": "squat-demo", "name": "Demo squat", "default_role": "primary", "equipment": ["barbell-rack"],
      "laterality": "bilateral", "load_kind": "external", "progression": "lower-barbell" },
    { "key": "split-squat-demo", "name": "Demo split squat", "default_role": "secondary", "equipment": [],
      "laterality": "unilateral", "load_kind": "per_hand", "progression": "bodyweight" }
  ],
  "phases": [
    { "key": "base", "label": "Base", "start": "2030-01-07", "end": "2030-01-13", "profile": "gym",
      "effort": { "primary": { "rir": [3, 4] }, "secondary": { "rir": [3, 4] }, "accessory": { "rir": [3, 4] } } },
    { "key": "build", "label": "Build", "start": "2030-01-14", "end": null, "profile": "gym",
      "effort": { "primary": { "rir": [2, 2] }, "secondary": { "rir": [2, 2] }, "accessory": { "rir": [1, 2] } } }
  ],
  "session_templates": [{ "key": "mon-lower", "weekday": 1, "kind": "strength", "name": "Lower" }],
  "prescriptions": [
    { "key": "mon-squat", "session": "mon-lower", "exercise": "squat-demo", "order": 1, "role": "primary",
      "target": { "kind": "reps", "min": 4, "max": 6, "per": "set" }, "rest_s": [180, 180], "optional": false,
      "by_phase": { "base": { "sets": 2 }, "build": { "sets": 3 } } },
    { "key": "mon-split", "session": "mon-lower", "exercise": "split-squat-demo", "order": 2, "role": "secondary",
      "target": { "kind": "reps", "min": 8, "max": 12, "per": "side" }, "rest_s": [120, 120], "optional": false,
      "by_phase": { "base": { "sets": 1 }, "build": { "sets": 3 } } }
  ],
  "substitutions": [{ "from": "squat-demo", "to": "split-squat-demo", "scope": "temporary", "pr_equivalent": false,
                      "when_missing": ["barbell-rack"] }],
  "progression_models": [{ "key": "lower-barbell", "increment": { "value": 5, "unit": "lb" }, "automation": "disabled_until_v1_3" }],
  "skill_pathways": [{ "key": "demo-skill", "stages": [{ "key": "s1", "name": "Stage 1", "criteria": null }] }],
  "mobility_routines": [{ "key": "demo-prep", "name": "Demo prep", "minutes": [5, 8],
                          "steps": [{ "name": "Demo hold", "target": { "kind": "duration", "min": 30, "max": 30, "per": "side" } }] }],
  "conditioning_templates": [{ "key": "sat", "weekday": 6, "options": [
      { "key": "easy", "kind": "run", "type": "easy", "duration_min": [40, 60], "cue": "conversational" },
      { "key": "sport", "kind": "sport", "cue": "recreational" }],
    "phase_rules": [{ "phases": ["base"], "allowed": ["easy"] }] }]
}
```

### 2.2 Mapping: matrix concept → model

| Matrix concept | Model | Rule |
|---|---|---|
| Phase id, dates, profile | `phases` (`start`/`end` inclusive local dates, `end: null` = open) | Overlaps and gaps are rejected at import. An uncovered date resolves to **"No phase"**, never to a silent default. |
| Phase intensity text | `phases.effort` per **role class** | Role → effort mapping needs confirmation (**R2**) |
| Exercise id/name | `exercises.key` → UUID v5; `name` editable | Renames don't change ids or history (TR3) |
| Role | `prescriptions.role` (+ `exercises.default_role`) | The role lives on the prescription; the same exercise may differ per session (R6) |
| Sets by phase | `prescriptions.by_phase[phaseKey].sets` | **No entry for a phase = not prescribed** in that phase. No fallback and no role-based caps (D1, D15). |
| Target | Typed union: `reps {min,max,per}`, `duration {min,max (s),per}`, `distance {min,max (m),per}`; `per ∈ set, side, leg, direction` | Text like "8/leg" or "30–45 sec" is converted explicitly. A unilateral exercise **must** state `per` (**R3**). |
| Rest | `rest_s: [min, max]` | Range allowed (e.g. 120–180) |
| RIR / quality | Effort union: `{rir:[a,b]}`, `{quality: cue}` (power), `{controlled: cue}` (core, carry), `{rpe:[a,b]}` (runs) | Power never shows RIR |
| Optional | `optional: true` + `equipment` condition | **Optional items are never added automatically** (handoff). The owner opts in per session. |
| Equipment | `equipment` catalogue + `equipment_profiles` (+ optional `max_load`) | Coarse matrix text needs a catalogue (**R7**) |
| Laterality, load unit | `exercises.laterality`, `exercises.load_kind` | Per-hand vs total needs confirmation (**R11**) |
| Substitutions | `exercise_alternatives {from, to, scope: temporary, pr_equivalent: false, when_missing}` | A temporary substitution changes only that session (A5); the substitute's prescription rule is **R4** |
| Progression | `progression_models {increment (entry value+unit), automation: disabled_until_v1_3}` + gate text | No automatic progression in V1.2 (D4: "Last time" prefill only) |
| Skill pathway | `skill_pathways.stages[] {criteria: null}` + owner-set current stage | No automatic advancement. No Skill prescriptions until supplied (**R8**). |
| Mobility routines | `mobility_routines {steps: [{name, target, sets?}], minutes}`. Editable and versioned. | Steps are not exercises and don't feed strength history. Schedule pending (**R9**). |
| Conditioning | `conditioning_templates {weekday, options[], phase_rules[], optional, condition}` | Rotation suggestion and P1 run count pending (**R10**). "If recovered" = the owner's manual check-in, with no recovery-driven increases (D3, D21). |

### 2.3 Proposed equipment catalogue (generic, for R7)

- **Gym:** `barbell-rack`, `bench`, `dip-station`, `cable-station`, `leg-curl-machine`, `calf-machine-standing`, `calf-machine-seated`, `plyo-box`, `ab-wheel`, `dumbbells`, `pull-up-bar`.
- **Home:**
  - `pull-up-bar`, `dumbbells` (with `max_load`);
  - `sliding-surface`, `elevated-surface`, `sturdy-support`, `step`, `chair-or-bench`;
  - `jump-space` (clear landing area).
- **Always available:** `bodyweight`.

### 2.4 Resolver (pure domain function)

`resolvePlan(date, programVersion, overrides) → { phase | 'no-phase', session | 'rest', items[] }`:
1. Find the phase by **inclusive local date**.
2. Find the session template for the weekday.
3. For each prescription, take its `by_phase[phase]` entry; skip it if absent.
4. Apply the phase effort by role class.
5. Mark optional items as **not included** unless the owner opted in.
6. Apply any session-level temporary substitution.

Properties are tested on synthetic programs (§6). This replaces V1 `plan()` for V2 only. V1 parity is tested separately against V1's own program (§3.8).

### 2.5 Unresolved coaching/schema requirements (from the private reconciliation)

| # | Topic | Blocks |
|---|---|---|
| R1 | Some rest values differ from the V1.1 program; confirm intended | Final private program file |
| R2 | Role → effort class mapping, and exceptions to "generally 2 RIR" | Final file |
| R3 | Per-side vs total for several unilateral targets | Final file (the importer rejects ambiguity) |
| R4 | Substitute prescription when replacing a gym exercise; substitutes that need optional equipment | Substitution UI (M4) |
| R5 | Partial substitution coverage | Substitution UI (M4) |
| R7 | Equipment catalogue and dumbbell max load | Final file |
| R8 | Skill prescriptions (which exercise and sets, what Thursday replaces); stage criteria (A14) | Skill UI and automation |
| R9 | Which mobility routine goes when; time estimates | Recover/Train UI (M4/M5) |
| R10 | Adaptation-week run count; Saturday rotation rule; numeric tempo/stride targets | Schedule/conditioning UI |
| R11 | Per-hand vs total loads; added-load convention | Final file |
| — | A14 still open: minor-adjustment bounds, PR eligibility, assessment protocols, recovery-v2, coaching proposal schema | V1.3+ / M6 |

**None of these block the M2 schema**, which represents "pending" explicitly. They block the owner's final program file and any automation.

---

## 3. V1 migration (A6)

### 3.1 Principles
- **Read-only source:** a V1 JSON backup file (V1.0 or V1.1 shape, `DATABASE_SCHEMA.md` §1). V1 storage is never written.
- **Nothing is dropped silently.** Every source item is imported, rejected with a reason, or listed as not imported (V1 `meta` keys).
- **The original is preserved:** `legacy_sources` keeps the exact source JSON as gzip. Photo data URLs are replaced by checksum references, since the photos themselves are imported as blobs. The SHA-256 of the original file is also stored. Re-derivation is possible at any time.

### 3.2 Pipeline
1. **Read and hash** the file (SHA-256, WebCrypto).
2. **Parse and validate** with a zod port of V1.1 `clean()`, **without its coercions**:
   - V1.1 `clean()` turns missing food or run numbers into 0;
   - the importer reads the raw file instead, so missing stays `null`.
3. **Plan (dry run).** Builds every target row in memory and reports:
   - counts per type;
   - rejects with reasons;
   - duplicates and collisions;
   - unmapped exercise names;
   - photos (new, duplicate by checksum, unreadable);
   - fields that won't be imported.
4. **Confirm.** The owner sees the report and confirms.
5. **Apply in chunks.** Each chunk (e.g. 50 days) is **one transaction**: rows, outbox entries and the ledger cursor update.
6. **Complete.** Ledger `status = complete`, with a final report.

### 3.3 Deterministic ids and duplicate prevention

| V1 item | Natural key → UUID v5 |
|---|---|
| Day session | `session:<date>` |
| Set | `set:<date>:<exercise name>:<index>` |
| Food | `food:<date>:<sha256(name,cal,protein)>:<occurrence n>` (content + occurrence, so removing an earlier entry in a later backup doesn't shift ids) |
| Run | `run:<date>:<sha256(fields)>:<occurrence n>` |
| Check-in / bodyweight | `checkin:<date>` / `bodyweight:<date>` |
| Photo | `photo:<sha256 of bytes>` (deduplicated across V1 stores and backups) |

**Insertion rule:**
- **put-if-absent**;
- existing **identical** content → skip, counted as "already imported";
- existing **different** content → **keep both** (the new one gets `:conflict:<import id>`), and log the clash in the ledger;
- a row edited in V2 after import (its `revision` changed) is **never overwritten**.

Re-running the same file changes nothing.

### 3.4 Field mapping and missing vs zero

| V1 | V2 | Missing vs zero |
|---|---|---|
| `sets[name][i] {w,r,rir,done}` | `sessions` (legacy, `prescription_snapshot = null`, "Prescription not recorded (V1)") → `session_exercises` → `sets` (`kind = working`, `legacy = true`) | `''` or absent → `null`. Text like "BW" or "30 sec" is kept as `entry_text`; numeric fields are set only when parsed. `null` entries (gaps) are kept as gaps. |
| Exercise name | `exercise_aliases` (legacy name + context → exercise id). **The mapping table is private and owner-approved.** Unmapped names become **legacy-only exercises**. | Context rule examples: by weekday or day equipment (one V1 name was used for two different exercises) |
| `foods[]` | `meal_logs` with `legacy_estimate = true` (D9) | V1.1's UI required both numbers, so stored 0 is kept as 0. A key **absent** in the raw file → `null`. |
| `runs[]` | `activities` (kind from V1 `kind`: Run, Sports, Walk) | `hr`/`effort` `''` → `null`. `miles = 0` on Sports/Walk → `null` distance (V1 allowed 0 when no distance applied); on Run, kept as 0. **Decision O-6.** |
| `recovery` | `checkins` + `recovery_metrics` (`source = manual`, legacy) | Absent → `null`; 0 is a real value. `pain` → `pain_or_illness_legacy`. |
| `weight` | `bodyweights` (entry unit lb as entered in V1) | |
| `notes`, `override`, `equipment`, `dumbbells` | Session context fields | |
| `targets`, `settings.phases` | `profile` (private targets); V1 phases kept as **legacy settings** (they do **not** create V2 program phases) | |
| Photos (IndexedDB `photos`, or `db.photos` data URLs) | `photo_meta` + `photo_blobs`, `sync_mode = local` | **Original bytes are kept.** EXIF is stripped from the *upload copy* only (A7, M3+) **[REFINES ARCH §7 for legacy photos]**. Undated → `local_date = null` + flag. |
| `meta.*` (`preRestore`, `restoreState`, `pending`, `unreadableData`) | **Not imported**; listed in the report | |

### 3.5 Interruption, retry, rollback
- **Interruption** (tab closed, quota, crash): the ledger is `applying` with a cursor. The next open offers **Resume** or **Undo**. Resume restarts at the cursor; deterministic ids make any re-applied chunk a no-op.
- **Quota error:** the chunk aborts (nothing partial). The ledger records it, and the owner is told how much space is needed.
- **Undo import:** deletes rows with `source_ref = <import id>` whose `revision` is unchanged since import. Rows edited afterwards are **kept and listed**. Rows created after the import are never touched. The ledger keeps the undo record.
- **Rollback of the app (before cut-over):** nothing to do, since V1 is untouched. After cut-over: `ARCHITECTURE.md` §10 ("Export for V1", M7).

### 3.6 Records created after migration
They have UUID v7 ids and `source = manual`, and they never collide with v5 legacy ids. A later re-import (for example a newer V1 backup) only adds what's missing. It never overwrites or removes V2-created rows.

### 3.7 Synthetic fixtures
A seeded generator (committed) produces:
- V1.0- and V1.1-shaped files;
- empty, typical and large (2 years) files;
- edge cases: gaps (`null` sets), "BW" loads, 0 vs absent, duplicate foods, malformed days, invalid dates, photo data URLs (generated images), legacy `db.photos`, `settings.phases` with open ends, unknown keys.

No owner data appears in any fixture.

### 3.8 V1 parity (ROADMAP M2)
- V1 `plan()` and the recovery-v1 rules are ported to `domain/` as pure functions.
- A Playwright test loads the **production** `index.html` and evaluates V1's own functions on a synthetic grid of dates × phases × overrides × equipment × dumbbells × recovery inputs (the V1.1 preflight grid had 11,616 cases).
- It compares their output with the TS port: **0 differences required.**

---

## 4. Backup and restore (D14)

### 4.1 Format `solo-virtus-backup` v1 (ZIP)

```
manifest.json      { format: "solo-virtus-backup", format_version: 1, schema_version, app_version,
                     exported_at, profile_id, counts: { <table>: n },
                     files: [{ path, sha256, bytes }], photos: [{ id, sha256, sync_mode, path }],
                     incomplete: false | { reasons: [...] } }
data/<table>.json  one file per store (arrays of rows, current schema_version)
photos/<id>.<ext>  original bytes; stored, not recompressed
README.txt         plain-language note: what this file is; that it is NOT encrypted
```

- **SHA-256** is computed per file with WebCrypto. JSON is deflated; photos are stored without recompression (already compressed).
- Excluded: `outbox` and `device_overrides`. **Private targets and program data are included**, since a backup is complete by design. **The README and the export dialog state that the file contains private data and is not encrypted.**
- **Streaming:** fflate's streaming `Zip` writes chunk by chunk into a Blob, so large photo sets don't need one giant in-memory buffer. Phone memory limits are tested with a synthetic 300 MB archive **[UNVERIFIED on the owner's phone]**.

### 4.2 Export completeness
Export waits for photo storage. Any unreadable photo → `incomplete` with its reason, and the owner confirms before saving (same rule as V1.1).

### 4.3 Restore
1. **Detect** the type: ZIP → V2 restore; `.json` → legacy V1 importer (§3).
2. **Validate:**
   - every manifest entry exists, and its SHA-256 and byte size match;
   - there are no extra unlisted files;
   - the `format_version` and `schema_version` are supported (older ones are migrated in memory);
   - every row passes zod, and references resolve.

   **Any failure → reject with the reason, and nothing changes.**
3. **Preview** (dry run): counts per table, new / identical / conflicting rows, photos, and the incomplete flag.
4. **Mode:**
   - **Merge** (default): add missing rows; identical rows are skipped; conflicts keep both and are logged.
   - **Replace** (typed confirmation): the restore becomes the database's whole content.
5. **Pre-restore snapshot:** before applying, the current database is exported to a backup blob in `restore_snapshots` (and optionally downloaded). This is the **undo**. If storage is too small for the snapshot, restore is refused unless the owner downloads the snapshot first.
6. **Apply** in one Dexie transaction. All decoding and hashing happen before it.
   - **On failure:** the transaction aborts, nothing changes, and the previous undo snapshot is kept.
   - **On success:** the ledger records it, and **Undo restore** = Replace from the snapshot.

### 4.4 Disclosure (shown in the UI and the README)
> Checksums detect damaged or altered files. **They do not encrypt or protect the backup.** Anyone with the file can read it. Store it somewhere private.

---

## 5. Dependencies (evaluation only; nothing installed)

**Policy:**
- newest stable release published ≥ 14 days before 2026-12-07;
- exact pins;
- lockfile committed.

Versions were checked on the npm registry (`npm view`, 2026-12-07).

| Package | Proposed | Published | License | Runtime deps | Purpose | Gzip impact (estimate) |
|---|---|---|---|---|---|---|
| **dexie** | **4.4.7** | 2026-10-19 | Apache-2.0 | none | IndexedDB: versioning, transactions, compound indexes, live queries | ~27–30 KB, in the main chunk |
| **zod** | **4.6.7** | 2026-10-12 | MIT | none | One schema library for the program file, V1 import, backup and later RPC payloads (ARCH §3) | ~13–17 KB for the classic API; ~3–6 KB with `zod/mini`. Lazy-loaded with import/restore. |
| **fflate** | **0.8.3** | 2026-05-16 | MIT | none | ZIP read/write, streaming, gzip for `legacy_sources` | ~8–10 KB, **lazy-loaded** only in backup/import |
| **uuid** | **14.0.3** | 2026-10-10 | MIT | none | v7 and v5 (`crypto.randomUUID` only does v4) | ~1–2 KB |
| fake-indexeddb (dev) | **6.2.8** | 2026-11-08 | Apache-2.0 | none | Vitest repository and migration tests | 0 (dev only) |

The gzip figures are **estimates [UNVERIFIED]**. The first M2 commit measures them with `npm run size`.

**Main chunk:**
- expected to grow from 72 KB to about **105 KB gzip** (Dexie + uuid + repositories);
- validation and ZIP code load only on the Data screen;
- this is well within the 250 KB budget, and `npm run size` enforces it in CI.

**Compatibility:**
- all are ESM;
- all work in Edge, Chrome and Safari (current versions);
- none needs Node built-ins in the browser;
- Dexie 4 + fake-indexeddb 6 is the documented test combination;
- all have TypeScript types built in.

**Maintenance:**
- Dexie: active since 2014, 9 releases in the past year. The Dexie Cloud add-on is commercial and **not used**.
- zod: very active (26 releases in a year).
- fflate: mature, with infrequent releases (6 in a year), single maintainer.
- uuid: long-lived.

Each is pinned, `npm audit` runs in CI, and there's a review at every milestone.

**Alternatives considered:**
- **idb 8.0.4** (ISC, ~1.2 KB): a thin wrapper. We'd hand-write versioned upgrades, compound queries and transaction-scope safety. Dexie's mature migration and transaction model is worth roughly 28 KB here. *Rejected unless the size budget becomes a problem.*
- **valibot 1.5.0** (MIT, ~1–3 KB tree-shaken): smaller, but its error messages and ecosystem are less familiar. ARCH §3 already allows switching if the budget requires. *Fallback.*
- **JSZip 3.10.2:** dual MIT/GPL license, 4 runtime dependencies (pako, readable-stream…), larger and slower. *Rejected.*
- **@zip.js/zip.js 2.25.0** (BSD-3): capable, but large (8.5 MB unpacked) and with very frequent releases (75 a year), which means more update churn. *Rejected.*
- **Native `CompressionStream`:** gzip/deflate only, with no ZIP container. *Insufficient alone.*
- **WebCrypto `crypto.subtle.digest('SHA-256')`:** native, so **no dependency** for checksums.

**No new dependencies are installed during planning.** Installation happens only after M2 authorization.

---

## 6. Acceptance criteria and tests (M2)

**All with synthetic data.** "Fixture" means the committed generator (§3.7).

| ID | Criterion (measurable) | Test |
|---|---|---|
| **Schema and validation** | | |
| M2-01 | Every store and index matches the declared schema. Opening at version n from a version n−1 fixture preserves 100% of rows. | Vitest + fake-indexeddb, one per version |
| M2-02 | The program-file schema rejects 100% of: unknown references, overlapping or gapped phases, a unilateral target without `per`, RIR on power, negative or inverted ranges, unknown units, duplicate keys. Each rejection gives a field path and reason. | Table-driven unit tests (≥ 40 invalid cases) |
| M2-03 | The resolver: inclusive boundaries (first and last day); `end: null` open; uncovered date → "No phase" (never a default); missing `by_phase` entry → not prescribed; optional items excluded unless opted in; role-class effort applied; power shows quality, never RIR. | Property tests over 10,000 random synthetic programs and dates |
| M2-04 | Units: round-trip of entry value and unit is exact for every supported unit pair. `null` ≠ 0 everywhere. | Unit + property tests |
| **Persistence and transactions** | | |
| M2-05 | A write persists across reload. Record + outbox + revision entry are all present, or none. | e2e (Edge) + unit |
| M2-06 | An injected failure at any step of a multi-store write (after the 1st, 2nd, … store) leaves the database **byte-identical** to before. | Fault-injection unit tests |
| M2-07 | A simulated `QuotaExceededError` → no partial write; the user-facing error names the cause. | Unit + e2e |
| M2-08 | Stale `revision` compare-and-set from a second tab → conflict reported, no lost update. | Two-page e2e |
| M2-09 | An edit to a completed record writes its prior version to `record_revisions`; a prescription snapshot can't be changed by program edits. | Unit |
| **Migration** | | |
| M2-10 | Accuracy: for each fixture, the per-type counts and field values in V2 equal the expected mapping (golden files). Absent → `null`, 0 → 0. | Golden-file tests |
| M2-11 | Idempotence: importing the same file 3× gives an identical database (same ids and content hash). | Unit |
| M2-12 | Duplicates: overlapping backups (old + newer) give no duplicate rows. Content clashes keep both and are logged. Photos are deduplicated by SHA-256. | Unit |
| M2-13 | Interruption: killing the import after chunk k (for every k) → Resume gives a result identical to an uninterrupted import; Undo leaves no imported rows. | Unit + e2e (page close mid-import) |
| M2-14 | Rows created or edited in V2 after import survive re-import and Undo import (they are listed, not removed). | Unit |
| M2-15 | Invalid records are rejected with reasons; valid records in the same file still import, and the report lists each reject. | Unit |
| M2-16 | **V1 storage untouched:** `localStorage` and IndexedDB `soloVirtus` are byte-identical before and after every V2 operation (import, restore, backup). | e2e with V1 data seeded on the same origin |
| M2-17 | Parity: TS ports of V1 `plan()` and recovery-v1 equal V1.1 on the full synthetic grid (0 differences). | Playwright against the production `index.html` |
| **Backup and restore** | | |
| M2-18 | Export → restore (Replace) into an empty database reproduces every table and photo exactly (row hash and blob SHA-256). | e2e |
| M2-19 | Tampering is rejected with nothing changed. Cases: flip one byte in any file, remove a file, add an unlisted file, edit the manifest count, unsupported version. | Unit (≥ 10 cases) |
| M2-20 | A failure injected during restore apply leaves the database unchanged; the previous undo snapshot is still present; Undo restore returns to the pre-restore state. | Fault-injection unit + e2e |
| M2-21 | The preview's counts equal the actual applied counts. | Unit |
| M2-22 | An unreadable photo makes the export `incomplete` with reasons, and the user must confirm. | Unit + e2e |
| M2-23 | Legacy V1.0 and V1.1 JSON both restore via the importer. | Fixtures |
| M2-24 | The disclosure text ("not encrypted") is visible on export and restore, and present in README.txt. | e2e |
| **Privacy and isolation** | | |
| M2-25 | No owner data in the repo: CI scans `app/` and `docs/` for a deny-list (the private-term list is kept **outside** the repo and run locally before each push) plus generic patterns (emails, keys). The test fixtures generator is seeded and synthetic. | Script + review |
| M2-26 | Build artifacts contain no fixture or program data. A dist scan finds no synthetic fixture markers. | CI |
| M2-27 | Database naming is per profile; there's no cross-profile read (two profiles in one browser). | Unit + e2e |
| **Regression and quality** | | |
| M2-28 | V1 Python suite 38/38. `index.html` and `tests/` unchanged. | CI (existing job) |
| M2-29 | M1 e2e and accessibility still pass. The Data screen has 0 axe violations, keyboard-only operation, and 44 px targets. | CI |
| M2-30 | Initial JS ≤ 250 KB gzip (expected ~105 KB). Import, backup and validation chunks are lazy. | `npm run size` in CI |

---

## 7. Scope, sequencing and boundaries

### 7.1 M2 implementation (after authorization)
Branch **`feat/v1.2-m2-data-layer`**, delivered as **two PRs** for reviewability:

**PR M2a: data layer and program model**
1. Dependencies (exact pins, size measured).
2. Dexie schema v1, repositories, transactions, outbox (not sent), revisions, units.
3. Program-file schema, importer (preview + confirm), resolver, snapshot builder.
4. Synthetic programs and tests M2-01…09, 25–30.

**PR M2b: migration, backups, parity**
1. V1 importer + ledger + Resume/Undo, `legacy_sources`.
2. ZIP backup/restore + snapshots.
3. The Settings → Data screen.
4. V1 parity ports.
5. Tests M2-10…24.

**Private steps (never committed):**
- **P1.** ChatGPT and the owner resolve R1–R11 and approve the alias table.
- **P2.** Claude Code converts the approved matrix into a **private** `solo-virtus-program` v1 file outside the repo, with a validation report for owner review. The owner imports it locally on their device when they choose.

### 7.2 Not in M2
- **M3:** auth (email + password), binding the profile to the account, Supabase schema, RLS, RPCs, sync push/pull, conflict UI, photo upload with EXIF stripping, sign-out lock and erase, two-account security tests. Docker/WSL or a free dev project (D12) is decided then.
- **M4:** Today and Train UI, logging, timers, substitution UI, "Last time" prefill, duration estimate (A13).
- **M5:** Fuel and Recover basics (check-in UI, recovery-v1 in the UI, D21 label).
- **M6:** Progress, Coach (proposal import), Schedule, Settings.
- **M7:** PWA, deployment, same-origin V1 read, cut-over, "Export for V1", rollback rehearsal.
- **V1.3+:** progression automation, skill criteria, assessments, Garmin, recovery-v2.
- **Not touched in M2:** production Supabase, Garmin, artwork, deployment.

### 7.3 Decisions requested

| ID | Decision | Recommendation | Who |
|---|---|---|---|
| O-1 | Database scoping before auth: profile registry + `sv2-p-<profileId>` bound at M3, vs copy to `sv2-<user-id>` | Registry (no copy) | ChatGPT review + owner |
| O-2 | Settings → Data screen in M2 (import, backup, restore, storage status) | Yes, minimal | Owner |
| O-3 | Dependencies: dexie 4.4.7, zod 4.6.7, fflate 0.8.3, uuid 14.0.3, fake-indexeddb 6.2.8 (dev) | Approve | Owner |
| O-4 | Restore modes: Merge default + Replace with typed confirmation and a snapshot | Approve | ChatGPT + owner |
| O-5 | Legacy photos keep original bytes locally; EXIF stripped on the upload copy only | Approve | ChatGPT + owner |
| O-6 | V1 `miles = 0` on Sports/Walk imported as unknown distance | Approve | ChatGPT |
| O-7 | Program-file contract `solo-virtus-program` v1 (§2.1), and that the owner's file is produced privately (P2) | Approve | ChatGPT + owner |
| O-8 | Training-matrix items R1–R11 and the legacy alias table (private) | — | ChatGPT + owner |
| O-9 | GitHub Pages now publishes `app/` and `docs/` source from `main` (not a working app; no private data). Options: (a) accept until M7; (b) add a Jekyll `_config.yml` `exclude` for `app/`, `docs/` and `tests/`, which is a production-serving change. | (a) for now; settle with the M7 deploy design | Owner |
| O-10 | Two PRs (M2a, M2b) | Approve | Owner |

### 7.4 Rough effort
M2a and M2b are each about the size of M1 or a little larger. The parity grid and fault-injection tests are the largest parts.
