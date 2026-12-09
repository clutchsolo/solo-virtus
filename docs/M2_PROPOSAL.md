# M2 Proposal — Data layer, program model, V1 migration and backups

_Status: **APPROVED (AUTH-4, 2026-12-07).**_
- **M2a** (data layer and program model) is **authorized**.
- **M2b** (V1 migration, backup/restore, parity, full Data screen) was authorized by AUTH-6, and its review corrections F7–F12 by AUTH-8 (`DECISIONS.md`).

_This revision applies AUTH-4: decisions O-1…O-10 approved with safeguards, amendments **A15–A24**, and the training reconciliation outcomes R1–R13. It builds on `ARCHITECTURE.md` and `DATABASE_SCHEMA.md`, which were updated in the same change._

**Privacy.** Every example is **synthetic**. The owner's matrix, reconciliation and program file live in the owner's private directory **outside the repository**. Public docs describe reconciliation outcomes only in generic terms.

**IDs:** A3–A7, A13–A24, D1, D3, D4, D8, D9, D14, D15, D19, D21; spec §3 TR1/TR3, F1, R1–R3, P1, C1/C2, SE1–SE3; §5 Legacy.

---

## 0. Summary

| Part | PR | What it delivers |
|---|---|---|
| Local data foundation | **M2a** | IndexedDB (Dexie), profile registry, versioned schema, update-required handling, stable ids, canonical units, a repository-only write path in atomic transactions, revision compare-and-set, provenance, record history, tombstones, a local outbox (not sent) |
| Program model and import | **M2a** | Typed `solo-virtus-program` v1 contract (zod), immutable content-hashed program versions, stable exercise identities, dry-run preview with stale-preview detection, idempotent re-import, pure resolver and snapshot builder, a minimal program-import screen |
| V1 migration | M2b | Read-only V1 JSON import: ledger, conflict quarantine (A17), exact source preservation (A18), dependency-aware undo (A19) |
| Backup and restore | M2b | ZIP + SHA-256 manifest with archive safety limits (A20), consistent snapshots (A21), non-destructive restore undo (A22) |
| V1 parity, full Data screen | M2b | TS ports of V1 `plan()` and recovery-v1 proven equal on a synthetic grid; import, backup, restore and storage status |

---

## 1. Local data architecture (M2a)

### 1.1 Profiles and account scoping (O-1, A15, A24)
- **Local profile registry [REFINED by AUTH-5 F2]:** a dedicated IndexedDB database **`sv2-registry`** (store `profiles`: `{ profileId, dbName, label, createdAt, boundUserId: null, bindingState: 'unbound' }`).
  - Its read-write transactions are serialized across tabs, so the first-use default profile is created exactly once.
  - Entries are validated strictly; an inconsistent registry is reported, never reset.
  - The first M2a build's `localStorage['sv2:profiles']` is copied once and left in place.
  - One database per profile: **`sv2-p-<profileId>`**. Unlisted `sv2-p-*` databases are reported, never deleted.
- **Every row** carries `profile_id`. This is provenance and an isolation key, **not authorization**.
- **A15:**
  - M2 implements **no** authentication and **no** binding code path.
  - At M3, an unbound profile is **never bound automatically** to the account that signs in.
  - The owner must explicitly confirm before a profile is bound, or before any existing local record is uploaded.
  - A profile already bound to a different user id can't be opened by another account.
- **Honest labelling:** browser-local profile isolation **is not encryption** and is no security boundary against someone with access to the browser profile.

### 1.2 Schema versions and compatibility (A23)
- **Upgrades:** `db.version(n).stores(...).upgrade(...)`. Upgrades are additive and idempotent. Each version has a fixture test opening data written by version n−1.
- **Interrupted upgrades:** an upgrade runs inside IndexedDB's version-change transaction. If it throws or is interrupted, the database stays at the old version with its data intact. This is tested.
- **Opening a database** returns an explicit state:

  | State | Cause | Behavior |
  |---|---|---|
  | `ready` | Normal | Use the database |
  | `update-required` | The database version is newer than this app (`VersionError`) | Stop and show "This data was saved by a newer version. Reload to update." **No read-only promise, no reset, no overwrite.** |
  | `blocked` | Another tab holds an older connection during an upgrade | Ask the user to close other tabs. Retry. |
  | `closed-by-other-tab` | `versionchange` received | Close the connection immediately and ask the user to reload |
  | `error` | Anything else | Report it. Never delete. |
- **The app never deletes or recreates an incompatible database.**

### 1.3 Stores (schema version 1, M2a)

**Common columns:**
- `id`, `profile_id`, `owner_id` (null until M3);
- `created_at`, `updated_at`;
- `revision` (local, starting at 1), `deleted_at` (tombstone);
- `schema_version`, `source`, `source_ref`.

| Store | Key / indexes | Purpose |
|---|---|---|
| `meta` | `key` | Profile metadata, `change_counter` (preview staleness, A21), schema info |
| `outbox` | `++seq, &op_id, [table+row_id]` | One op per write (`upsert` or `delete`), with base/new revision and the row payload. **Not sent in M2.** |
| `record_revisions` | `id, [table+row_id], recorded_at` | The prior row version before every update or delete |
| `programs` | `id, &key` | Program identity |
| `program_versions` | `id, program_id, &[program_id+content_sha256], effective_from` | **Immutable** validated program content (a document), its hash, effective date, import seq |
| `exercises` | `id, &key` | **Stable exercise identity** across versions (A16). The current display name; historical names live in each version's content. |
| `skill_stage_log` | `id, pathway_key, recorded_at` | Manual stage tracking (append-only) |
| `sessions` | `id, local_date, status` | Planned or started sessions with a **frozen `prescription_snapshot`**. M2a only stores snapshots; there's no logging UI. |

**Program content as an immutable document [REFINES DATABASE_SCHEMA §3]:**
- Phases, templates, prescriptions, substitutions, effort tables, equipment, mobility and conditioning are stored **inside the version's validated content**. They are not spread across mutable tables.
- Each version is therefore immutable by construction, and identical to the reviewed file.
- Only identities (`programs`, `exercises`) are separate rows.
- A later program editor (M6) produces new versions; it never edits existing ones.

### 1.4 Identifiers
| Origin | Id |
|---|---|
| Created in the app | UUID v7 |
| Program identity | UUID v5 of `program:<programKey>` |
| Exercise identity | UUID v5 of `exercise:<programKey>:<exerciseKey>`: stable across versions and renames |
| Program version | UUID v5 of `program-version:<programKey>:<content_sha256>`: identical content → identical id (idempotent) |
| Version-specific items (prescriptions, phases …) | Their `key` within the immutable version content. The pair (version id, key) is unique. |
| V1 legacy import (M2b) | UUID v5 of `legacy:v1:<kind>:<natural key>` |

The project namespace UUID is a published constant.

### 1.5 Canonical content hash and effective dates (A16)
- **`content_sha256`:** the SHA-256 of the **canonical JSON** of the validated file. Canonical JSON means:
  - object keys sorted;
  - no insignificant whitespace;
  - numbers in JSON shortest form;
  - array order preserved, since order is meaningful.

  Formatting differences don't create new versions.
- **`effective_from`** (local date, chosen at import, default today) decides which version applies to a date:
  - the version with the greatest `effective_from` ≤ date wins;
  - ties go to the later import.
- **Earlier versions stay unchanged** for earlier dates and for history. Session snapshots never change.
- **Re-importing** the same content (same hash) is a **no-op**, even if that content is an older version. Nothing is reactivated.

### 1.6 Canonical units and loads (R11)
- **Units:** values are stored canonically in kg, m, s (ml, g, kcal later), with the original `entry_value` + `entry_unit` kept for exact display. `null` = unknown; `0` = an explicitly recorded zero.
- **Load conventions** (set per exercise; generic rules):

  | Mode | Meaning |
  |---|---|
  | `barbell_total` | Total including the bar |
  | `per_dumbbell` | Load of one dumbbell |
  | `per_hand` | Load in each hand (carries) |
  | `working_hand` | Load in the working hand (one-sided carry) |
  | `added` | Added external load; 0 valid when recorded |
  | `assisted` | **Separate assistance amount**, never a negative load |
  | `bodyweight` | No load field |
  | `machine` | Displayed stack or pin value, with machine context |
  | `pending` | Not yet specified; the exercise can't be logged with a load until it's set |

  **No starting loads are inferred.** "Last time" prefill is an M4 UI feature, not a recommendation (D4).

### 1.7 Atomic writes, compare-and-set, history, tombstones
- **The repository is the only write path.**
- **Each logical write is one `rw` transaction**, covering:
  - the row;
  - the prior version in `record_revisions` (updates and deletes);
  - the `outbox` op;
  - a `meta.change_counter` increment.

  Either all of it commits or none of it does.
- **No non-IndexedDB `await` inside a transaction.** Hashing and parsing happen before it opens.
- **Update and delete take `expectedRevision`.** A mismatch (for example a write from another tab) throws `ConflictError`, so there are no lost updates.
- **Delete = tombstone** (`deleted_at`, revision + 1). Tombstoned rows are never resurrected by a later re-import or restore without an explicit owner action (A24).
- **Error classification:** quota errors become a `StorageFullError` with a plain message; nothing is partially written.

### 1.8 Sync compatibility (A24)
- Outbox ops carry `op_id`, `profile_id`, table, row id, base revision and new revision.
- At M3 they're pushed through the compare-and-set RPCs. The commit-ordered server change feed (A3) remains required.
- **Imports, restores and undos are ordinary revisioned writes:**
  - they create outbox ops;
  - undo creates tombstones;
  - nothing is hard-deleted.

  So sync can't resurrect deleted rows or silently drop changes.
- **A backup's `profile_id` / `owner_id` is provenance only.** Restoring into a different profile requires an explicit review step, and the restored rows take the **current** profile's identity. They never inherit another account's authority.

---

## 2. Training configuration (M2a model; owner values private)

### 2.1 `solo-virtus-program` v1 contract (summary)

```jsonc
// SYNTHETIC EXAMPLE — not the owner's program
{
  "format": "solo-virtus-program", "format_version": 1,
  "program": { "key": "demo", "name": "Demo hybrid", "approved_at": "2030-01-01T09:00:00-05:00" },
  "equipment": [{ "key": "barbell-rack", "name": "Barbell and rack" }, { "key": "dumbbells", "name": "Dumbbells" },
                { "key": "step", "name": "Step", "kind": "support" }],
  "equipment_profiles": [
    { "key": "gym", "name": "Full gym", "available": [{ "equipment": "barbell-rack" }, { "equipment": "dumbbells" }] },
    { "key": "home", "name": "Home", "available": [], "unconfirmed": ["step"] },
    { "key": "home-db", "name": "Home + dumbbells", "available": [{ "equipment": "dumbbells", "max_load": { "value": 20, "unit": "lb" } }] }],
  "exercises": [
    { "key": "squat-demo", "name": "Demo squat", "default_role": "primary", "laterality": "bilateral",
      "load": "barbell_total", "requires": [["barbell-rack"]], "progression": "lower-barbell" },
    { "key": "split-demo", "name": "Demo split squat", "default_role": "secondary", "laterality": "unilateral",
      "load": "bodyweight", "requires": [] }],
  "role_effort": [
    { "phases": ["base"], "effort": { "primary": { "kind": "rir", "min": 3, "max": 4 }, "power": { "kind": "quality" } } }],
  "phases": [{ "key": "base", "label": "Base", "start": "2030-01-07", "end": null, "profile": "gym" }],
  "session_templates": [{ "key": "gym-mon", "profile": "gym", "weekday": 1, "kind": "strength", "name": "Lower" }],
  "prescriptions": [
    { "key": "gym-mon-squat", "session": "gym-mon", "exercise": "squat-demo", "order": 1, "role": "primary",
      "target": { "kind": "reps", "min": 4, "max": 6, "per": "set" }, "rest_s": { "min": 180, "max": 180 },
      "optional": false, "by_phase": { "base": { "sets": 3 } } },
    { "key": "gym-mon-split", "session": "gym-mon", "exercise": "split-demo", "order": 2, "role": "secondary",
      "target": { "kind": "reps", "min": 8, "max": 12, "per": "side" }, "rest_s": { "min": 90, "max": 90 },
      "optional": false, "by_phase": { "base": { "sets": 2 } } }],
  "substitutions": [{ "from": "squat-demo", "to": "split-demo" }],
  "progression_models": [{ "key": "lower-barbell", "rule": "add load after all sets reach the top of the range",
                           "increment": { "value": 5, "unit": "lb" } }],
  "skill_pathways": [{ "key": "demo-skill", "name": "Demo skill",
                       "stages": [{ "key": "s1", "name": "Stage 1" }, { "key": "s2", "name": "Stage 2" }],
                       "assessment_candidates": ["s2"] }],
  "mobility_routines": [{ "key": "prep", "name": "Prep", "minutes": { "min": 5, "max": 8 },
    "steps": [{ "key": "hold", "name": "Demo hold", "target": { "kind": "duration", "min_s": 30, "max_s": 30, "per": "side" } }] }],
  "mobility_schedule": [{ "weekday": 1, "routine": "prep", "when": "before_session" }],
  "conditioning": [{ "key": "sat", "weekday": 6, "optional": false,
    "options": [{ "key": "easy", "name": "Easy run", "kind": "run", "duration_s": { "min": 2400, "max": 3600 },
                  "effort": { "kind": "rpe", "min": 3, "max": 4 } }],
    "eligibility": [{ "phases": ["base"], "options": ["easy"] }] }],
  "pending": [{ "path": "exercises.split-demo.load", "note": "load convention to be confirmed" }]
}
```

### 2.2 Approved modelling rules (AUTH-4, generic)

| Topic | Rule |
|---|---|
| Roles (R6) | The role belongs to the **prescription**. An exercise may have different roles in different sessions. `default_role` is informational only. |
| Effort (R2) | Phase-level effort per **role class**. **RIR applies only to primary, secondary and accessory.** Power and skill use movement quality (stop before quality deteriorates), core uses controlled effort, carry uses posture and grip quality, mobility uses controlled range. Explicit per-prescription overrides are supported. No RIR is ever forced on the other roles. |
| Sets | `by_phase[phase].sets`. **Individually approved set counts override any role-based cap.** A missing phase entry means not prescribed. There's no fallback. |
| Targets (R3) | Typed: `reps {min,max,per}`, `duration {min_s,max_s,per}`, `distance {min_m,max_m,per}`, or `pending`. `per ∈ set, side, direction`. **One unilateral set includes both sides.** Set counts are never doubled. Logging (M4) records each side separately. A unilateral exercise must state `per` explicitly. |
| Rest | `{min,max}` seconds, exercise-specific. A future timer may adjust rest temporarily without changing the program. |
| Optional | Never added automatically; the owner opts in per session. Optional items never count toward mandatory volume. |
| Equipment (R7) | A catalogue, plus per-exercise `requires` (all-of groups of any-of alternatives, e.g. a cable station **or** a band anchor). Profiles: full gym, home, home + dumbbells, custom. **Supports, sliding surfaces, steps and landing areas aren't assumed:** they stay `unconfirmed` until the owner confirms them. Availability (`available`) is separate from load capacity (`max_load`, editable). |
| Substitutions (R4, R5) | Temporary and session-only. The original prescription is preserved, and the performed exercise is recorded separately. The substitute **keeps the slot's set count** and uses **its own target, rest and effort**. If none is defined → **owner input required** (status `needs_target`); nothing is invented. Substitutes require their equipment and are **not PR-equivalent**. Skipping is always allowed. Substitution-only exercises are never prescribed automatically. |
| Progression | Models are stored with automation **disabled** (V1.3). |
| Skill pathway (R8) | Ordered stages and assessment candidates. **Manual advancement only** (`skill_stage_log`). Criteria are null until assessed. Optional skill work may **replace an equal number of a named prescription's sets** and never more than are prescribed, so total volume can't increase automatically. Existing power work can be linked to a stage without duplicate logging. |
| Mobility (R9) | Editable routines with typed steps. A weekday schedule with `when` (before a session, before any run, standalone, optional). A shortened variant references its parent routine. Any unspecified sequence is `pending`. Mobility completions never count toward strength volume or PRs. |
| Conditioning (R10) | Per weekday, with options, per-phase eligibility (allowed options, optional extra runs) and typed segments (warm-up, intervals, recovery, cool-down; RPE ranges). Rotation suggestions are a later UI feature. No recovery-driven increases (D3, D21). |
| Pending | Every unresolved field is listed in `pending[]` and shown in the import preview. The importer never fills gaps. |

### 2.3 Resolver and snapshot (pure domain functions)
- `phaseFor(date)`: inclusive local dates; open end allowed. An uncovered date → **no phase**, never a silent default.
- `resolveSession(date, opts)`:
  1. Phase → equipment profile (an override for the day is allowed) → the weekday template.
  2. Prescriptions present in the phase.
  3. Effort by role class, or the explicit override.
  4. Optional items excluded unless chosen.
  5. Equipment checks (missing or unconfirmed equipment is reported).
  6. Temporary substitutions and skill-set replacement applied under the rules above.
- `buildSnapshot(resolution)` → a deep-frozen plain object: program version id + content hash, phase, and items with names, targets, effort, rest and substitutions **as of that moment**. It's stored on `sessions` and never rewritten.

### 2.4 Private steps (never committed)
- **P1 (done):** ChatGPT and the owner resolved R1–R11 and the alias rules (AUTH-4).
- **P2 (M2a):** Claude Code produces, **outside the repository**:
  - an updated private matrix (the original is kept unchanged);
  - a decision record;
  - the owner's `solo-virtus-program` v1 file;
  - a validation report;
  - the list of pending fields.

  The owner imports the file locally when they choose.

---

## 3. V1 migration (M2b, not authorized; design updated for A17–A19, A21)

- **Read-only source:** a V1 JSON file. V1 storage is never written. A same-origin read is added at M7.
- **Exact source preservation (A18):** the **original file bytes** are stored unchanged (`legacy_sources.bytes`, with `sha256`). No lossy rewrite is substituted. A test re-hashes the stored bytes and must equal the original SHA-256. Derived data (parsed rows, photo blobs) is stored separately.
- **Pipeline:** hash → validate (zod port of V1.1 `clean()` **without coercions**) → dry run → confirm → apply in chunks (one transaction each, including the ledger cursor) → complete.
- **Preview staleness (A21):** the preview records `meta.change_counter`. Confirm aborts with "Data changed since preview — review again" if it moved.
- **Deterministic ids and conflicts (A17):** the natural keys are in `DATABASE_SCHEMA.md` §7.
  - **Identical** → skip.
  - **Different content for the same identity** → the incoming record goes to `import_conflicts` (**quarantine**). It holds the original and incoming versions with provenance. It is **inactive**: excluded from statistics, totals and unique constraints, so meals, workouts, activities and measurements are never double-counted.
  - **Re-importing** the same file finds the same conflict id and doesn't duplicate it.
  - **References** from quarantined children point to their quarantined parent, never to an active row.
  - Resolution (keep active / take incoming / keep both as separate records) is an explicit owner action.
- **Missing vs zero:**
  - absent, `''` or `null` → `null`;
  - explicit 0 → 0;
  - **only** V1 Sports/Walk entries with 0 miles become an unknown distance (O-6), with the original value and provenance kept;
  - no other zero is reinterpreted.
- **Legacy exercise aliases** (AUTH-4 §6), mapped only where the movement and equipment context genuinely match:
  - the original name, source context and mapping provenance are kept;
  - **a lifted variation is never assumed** without evidence: a legacy bodyweight name stays its own legacy exercise, **linked as related**, not equivalent for PRs;
  - **a weekday never overrides contradictory context**;
  - ambiguous names stay legacy-only.

  The owner's alias table is private; tests use synthetic aliases.
- **Undo import (A19):**
  1. Compute the import's rows.
  2. **Keep** rows edited after the import, and rows referenced by later records (each with a reason).
  3. Tombstone the rest **children before parents**, so no relationship is left orphaned.
  4. Write outbox ops for tombstones.
  5. Undo is idempotent and resumable after interruption.

  Rows created after the import are never touched.
- **Photos (O-5):** original bytes are kept locally, `sync_mode = local`. EXIF and location are stripped **only on upload copies** (M3+). The local original is never modified silently.

## 4. Backup and restore (M2b, not authorized; design updated for A20–A22, A24)

- **Format:**
  - `manifest.json`: format, versions, `exported_at`, `profile_id` (**provenance only**), the change counter at export, counts, per-file SHA-256 and bytes, the photo list, and the `incomplete` flag;
  - `data/<table>.json`;
  - `photos/<id>.<ext>`;
  - `README.txt`, which states that the file contains private data and is **not encrypted**.
- **Consistent export (A21):** all tables are read in **one read-only transaction**, so other tabs' writes can't produce a mixed state. Photo blobs are read in the same transaction. Hashing and zipping happen afterwards.
- **Archive safety (A20)** — configurable limits, each with a clear error, checked **before any write**:

  | Check | Format ceiling | Supported (AUTH-8, F11) |
  |---|---|---|
  | Archive size | ≤ 1 GB | **≤ 100 MB** (export and restore) |
  | Total decompressed size | ≤ 2 GB | ≤ 200 MB |
  | Entries | ≤ 20,000 | ≤ 20,000 |
  | Per-entry compression ratio | ≤ 100:1 | ≤ 100:1 |

  The format ceiling is only the reader's backstop; the supported limits are what the app enforces (`ARCHITECTURE.md` §8).

  Also rejected:
  - duplicate paths;
  - absolute paths, `..` segments, backslashes, drive letters and control characters;
  - malformed manifest, unsupported format or schema version;
  - missing or unexpected entries;
  - SHA-256 or size mismatch;
  - image bytes whose magic number doesn't match the declared media type (a signature check, not decoding);
  - invalid rows or references.

  **SHA-256 checks integrity against the manifest only. It doesn't prove authenticity, prevent deliberate modification, or encrypt.**
- **Restore:** validate → preview (records `change_counter`; stale → re-review, A21) → mode: **Merge** (default) or **Replace** (typed confirmation).
  - Before applying, a **pre-restore snapshot** (a full backup of the current state) is stored, or downloaded if quota is short.
  - If neither is possible, restore is refused.
  - Apply happens in one transaction. Merge conflicts follow the A17 quarantine rules.
- **Cross-profile restore (A24):** a backup from another profile requires an explicit review. Rows are re-owned by the current profile, and tombstones from the backup aren't applied to rows newer than the tombstone.
- **Non-destructive undo (A22):**
  1. "Undo restore" first previews the changes: rows created or modified **after** the restore are listed.
  2. It snapshots the **current** state (a recoverable "redo" point).
  3. It then applies the pre-restore snapshot as a **Merge that keeps later rows**, unless the owner chooses otherwise after the preview.

  Repeated restore/undo, quota failure and interruption are tested. Every step is a revisioned write (A24).

## 5. Dependencies (O-3)

**Install for M2a only:** dexie 4.4.7, zod 4.6.7, uuid 14.0.3, and fake-indexeddb 6.2.8 (dev).

**fflate 0.8.3 is deferred to M2b:** M2a has no ZIP requirement.

**Verified before installation (§M2a report):**
- availability;
- registry provenance and signatures (`npm audit signatures`);
- licence;
- TS and browser compatibility;
- `npm audit`;
- measured bundle impact.

Exact pins and a committed lockfile. No Dexie Cloud. No paid services.

The Dexie and zod code loads **only** with the program-import screen (a lazy chunk), so the initial JS bundle stays close to M1's size.

## 6. Acceptance criteria

The M2a criteria are implemented in PR M2a. The M2b criteria are tests to write when M2b is authorized. Equality checks use **logical record and blob equality** (canonical dumps of every store), never physical IndexedDB bytes.

| ID | Part | Criterion |
|---|---|---|
| M2-01 | a | Schema v1 stores and indexes as declared. A test-only v2 upgrade preserves 100% of v1 rows. A throwing upgrade leaves the database at v1 with its data intact. |
| M2-02 | a | The program schema rejects (path + reason): unknown references; overlapping or gapped phases; unilateral targets without `per`; RIR on power, skill, core, carry or mobility; inverted ranges; unknown units; duplicate keys; substitution to self; optional replacement work whose **minimum** sets exceed the replaced prescription's sets in a phase (at run time the replacement is also capped at the sets actually present). ≥ 40 cases. |
| M2-03 | a | Resolver: inclusive boundaries, open end, uncovered date → no phase; missing phase entry → not prescribed; optional items excluded unless chosen; role-class and override effort; equipment and unconfirmed-support reporting; substitution keeps set count, uses its own target or `needs_target`; skill replacement never exceeds the prescribed sets and never increases total sets. Includes property tests over randomized synthetic programs. |
| M2-04 | a | Units round-trip exactly. `null` ≠ 0. Load modes as in §1.6 (assisted is separate from added load). |
| M2-05 | a | A repository write persists (new connection) with its outbox op, revision entry and counter increment. |
| M2-06 | a | A fault injected at **each** logical step of a write, delete and program import → logical dump identical to before. |
| M2-07 | a | A quota error → `StorageFullError`, no partial write. |
| M2-08 | a | Two connections (simulated tabs): stale `expectedRevision` → `ConflictError`, no lost update. |
| M2-09 | a | Program versions are immutable. Identical re-import is a no-op (including an older version's content). Changed content → new version. Renaming an exercise keeps its id, while old versions and snapshots keep the old name and prescriptions. Effective-date resolution. Stale preview → `StalePreviewError`. |
| M2-10 … M2-24 | b | Migration accuracy, idempotence, A17 quarantine (no double counting, unique keys respected, repeat-import stable), A18 exact SHA-256 source preservation, A19 dependency-aware and resumable undo, V1 storage logically unchanged, parity (0 differences), backup round-trip, A20 malicious-archive suite (≥ 25 cases), A21 consistent export under concurrent writes and stale preview, A22 restore/undo/redo with later records preserved, quota and interruption, disclosure text. |
| M2-25 | a | No owner data in the repo: a tracked-file check plus a diff scan against a deny-list kept **outside** the repo. Synthetic fixtures only. |
| M2-26 | a | The build output contains no fixture or program data (marker scan in CI). |
| M2-27 | a | Profiles are isolated: separate databases, no cross-profile reads. The registry never binds automatically (A15). |
| M2-28 | a | V1 suite 38/38. `index.html` and `tests/` unchanged. |
| M2-29 | a | M1 tests and accessibility still pass. The import screen has 0 axe violations, keyboard operation and 44 px targets. |
| M2-30 | a | Initial JS ≤ 250 KB gzip, measured. Lazy chunk sizes reported. |
| M2-31 | a | DB compatibility (A23): newer database → `update-required` without modification; a blocked upgrade reports `blocked`; `versionchange` closes the connection. |
| M2-32 | a | Tombstones: delete sets `deleted_at`, keeps history, writes an outbox `delete`. Re-import doesn't resurrect tombstoned identities. |
| M2-33 | a | **F1:** only real calendar dates are accepted (impossible days, months and leap days rejected) at the program schema, effective date, phase/version resolution and session creation. |
| M2-34 | a | **F2:** simultaneous first use from separate connections or tabs creates one default profile and one database. Concurrent creations lose no entries. Malformed or inconsistent registry entries → an error with nothing changed. Unlisted databases reported. Verified in the browser with two tabs. |
| M2-35 | a | **F3:** no new or identical version, session or skill stage for a deleted program without explicit restore. Restore is revisioned and keeps history. |
| M2-36 | a | **F4:** forged, copied, mutated or cross-profile previews are refused. Content, hash and ids are re-checked. Deleted identities are decided from the database at confirm time. |
| M2-37 | a | **F5:** public updates can't change keys, relationships, immutable versions, snapshots, append-only history or provenance. Inserts require live parents of the same profile. A repository can't be paired with another profile's database. A session snapshot always matches one whole existing version under concurrent import. |
| M2-38 | a | **F6:** missing, malformed or unreadable schema metadata → `error`, connection closed, data untouched. A blocked open closes its own connection. |

## 7. Scope, sequencing and decisions

- **M2a (authorized):** branch `feat/v1.2-m2-data-layer`. Everything in §1, §2, §5 and the M2a criteria. A minimal **Settings → Data → Import program** screen (O-2): file, preview, effective date, confirm, storage status.
- **M2b (not authorized):** §3, §4, parity, the full Data screen.
- **Later:**
  - **M3:** auth, explicit binding (A15), Supabase, sync.
  - **M4–M6:** UI and coaching features.
  - **M7:** deployment, same-origin V1 read, cut-over, deployment isolation (O-9).
- **Still not authorized:** Supabase configuration, Docker/WSL changes, Garmin, artwork, deployment, production-serving changes, progression automation, recovery-v2, automatic skill advancement.

| ID | Decision (AUTH-4) |
|---|---|
| O-1 | Profile registry + `sv2-p-<profileId>`; explicit binding (A15) |
| O-2 | Minimal Data screen. M2a = program-import interface only; full screen in M2b |
| O-3 | Dependencies approved in principle; verify before installing. fflate deferred to M2b. |
| O-4 | Merge default; Replace with typed confirmation; subject to A17, A19–A24 |
| O-5 | Original legacy photo bytes kept; sync off by default; EXIF stripped on upload copies only |
| O-6 | Only V1 Sports/Walk 0 miles → unknown distance, with source value and provenance kept |
| O-7 | `solo-virtus-program` v1; the owner's file is generated privately; public fixtures are synthetic |
| O-8 | R1–R13 resolved (private record; generic rules in §2.2) |
| O-9 | Current Pages behavior temporarily accepted. No serving changes in M2. Isolation at M7. The unbuilt `app/` path isn't a supported app. |
| O-10 | Two PRs: M2a, then M2b (separately authorized) |

**Open after AUTH-4:** the pending fields listed in the owner's private validation report (e.g. unspecified shortened mobility sequences and unspecified load conventions). These are **not** decided by the implementation.

## 8. M2b implementation checklist (AUTH-6, written before coding)

| # | Item | Criteria |
|---|---|---|
| 1 | **Schema v2 (additive):** entity stores `session_exercises`, `sets`, `activities`, `mobility_completions`, `meal_logs`, `checkins`, `recovery_metrics`, `bodyweights`, `photo_meta`, `profile`, `preferences`; local stores `photo_blobs`, `legacy_sources`, `import_ledger`, `import_conflicts`, `restore_snapshots`. Upgrade test from a populated M2a (v1) database. | M2-01 |
| 2 | **V1 parser:** strict validation without coercion (a port of `clean()` that keeps missing ≠ 0). Item-level rejects with reasons; file-level rejection only when the file isn't a V1 backup. | M2-10, M2-15, M2-23 |
| 3 | **Mapping:** deterministic UUID v5 ids; units with entry values (bodyweight lb, runs mi/min, set loads as entered with lb from the V1 "lb / BW" hint); the O-6 zero-distance rule only; photos as original bytes with SHA-256 and a type check. | M2-10 |
| 4 | **Legacy aliases:** a private `solo-virtus-legacy-aliases` v1 file (optional at import). A match needs the movement **and** a verified context. A template weekday needs verified equipment. `related` links never merge histories. Unmatched or ambiguous names stay legacy-only with provenance. | AUTH-4 §6 |
| 5 | **Import:** preview (dry run, counter) → confirm → exact source bytes + ledger → chunked transactions → complete. Resume from the ledger cursor. Idempotent (`legacy_hash`). A17 quarantine (inactive; children of quarantined parents also quarantined). Tombstoned identities never resurrected. | M2-11…M2-14, A17, A18, A21 |
| 6 | **Undo import (A19):** keep edited, referenced and parent-of-kept rows (with reasons); tombstone the rest children-first, with outbox ops; resumable, idempotent; conflicts discarded. | M2-13, M2-14 |
| 7 | **Backup export:** one read transaction (A21); fflate ZIP; manifest, SHA-256, README "not encrypted"; original photo bytes; incomplete flag; documented exclusions (`outbox`, `meta`, `restore_snapshots`). | M2-18, M2-22, M2-24 |
| 8 | **Archive safety (A20):** size, entry count, total decompressed size, compression ratio (streamed, aborted early), paths, duplicates, manifest, versions, missing or unexpected files, checksums, image magic, row and reference validation. | M2-19 |
| 9 | **Restore:** preview with counter; Merge (default) / Replace (typed confirmation); pre-restore snapshot or refusal; one transaction; quarantine; tombstone rules; cross-profile review. **Undo** with preview, redo snapshot, later records kept. | M2-20, M2-21, A22, A24 |
| 10 | **Parity:** TS port of V1 `plan()` and recovery-v1, compared with the production `index.html` in Edge on a synthetic grid. | M2-17 |
| 11 | **Settings → Data:** program import, V1 import (progress, resume, undo, conflicts), backup, restore (modes, undo), storage status. Lazy-loaded, accessible. | M2-29 |
| 12 | **Fixtures and benchmark:** a synthetic V1 fixture generator; an opt-in large-backup benchmark with measured time and memory. | M2-25, M2-26 |

## 9. M2b as implemented (PR `feat/v1.2-m2b-migration-backup`, for review)

- **Schema v2:** additive. Every M2a store, row, index, history entry and outbox op is preserved; tested by upgrading a populated M2a database.
- **Legacy identity keys:** `session:<date>`, `session-exercise:<date>:<name>`, `set:<date>:<name>:<index>`, `meal:<date>:<content>:<n>`, `activity:<date>:<content>:<n>`, `checkin:<date>`, `metric:<date>:<metric>`, `bodyweight:<date>`, `photo:<sha256>`, `profile`.
  - Meals and activities are identified by content, so a record later changed in V1 arrives as a new one. The preview therefore lists V2 legacy records **missing from the new source** for the dates it covers. They're kept, for the owner to review; an import never deletes.
- **Units:** V1 bodyweight in lb ("lbs" label); runs in mi and min; set loads keep the exact entry text, with lb taken from V1's "lb / BW" field hint (recorded as `unit_source`). "BW" is kept as text with the meaning "bodyweight". No load convention is inferred for legacy sets.
- **Aliases:** a private `solo-virtus-legacy-aliases` v1 file is optional at import. Without it, every V1 name stays legacy-only.
- **Restore actions:**
  - **Merge:** add / identical / conflict (quarantined) / skip-deleted (no resurrection) / keep-local-newer / tombstone-local (when the backup's tombstone is newer).
  - **Replace:** also replace (revisioned) and tombstone-missing.
  - Immutable rows (program versions, skill history, frozen snapshot fields) are never rewritten: differences are quarantined; only their deleted state can change.
- **Large payloads:** exact V1 sources and safety copies are stored as 16 MB parts (`blob_chunks`), because of per-value IndexedDB limits (Chromium about 127 MB, found by the benchmark).
- **Pre-restore safety copy:** stored in `restore_snapshots` when free space is at least 2× its size. Otherwise the restore is refused until the owner downloads it (and undo then needs that file).
- **Archive limits (defaults):** 1 GB archive, 2 GB total decompressed, 512 MB per entry, 20,000 entries, 100:1 ratio (above 1 MB). Checks: end-of-archive record, completeness of every entry, safe paths, duplicates.
- **Parity grid:** 25,200 cases: 7 days × 5 phase setups × 8 overrides × 3 equipment × 2 dumbbells × 15 recovery inputs, including threshold boundaries. Five deliberate mutations of the port were all detected.
