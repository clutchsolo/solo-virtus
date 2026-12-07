# Handoff

_Last updated: 2026-12-07 by Claude Code. V1.1 released; V1.2 docs finalized in a docs PR awaiting review. **No V1.2 application code has been written.**_

## Current state

| Item | State |
|---|---|
| Production | **V1.1 live** at https://clutchsolo.github.io/solo-virtus/. PR #1 merged as **`bca168e`** (merge commit). GitHub Pages ("deploy from branch", `main` /root) built `bca168e`; the live `index.html` is byte-identical to it. |
| Owner phone smoke test | **Pending owner confirmation.** Not claimed. |
| V1.2 docs | Branch `docs/v1.2-final`, PR for review. **Not merged.** |
| V1.2 implementation | **Not started.** Each milestone needs individual authorization. Next: M1 (`docs/M1_PROPOSAL.md`). |
| Supabase | The owner has a project named `solo-virtus`. **Not configured** (D13: only after M3 tests + approval). |
| Garmin | No credentials (D18). |

## V1.1 release record (2026-12-07)

**Preflight:**
- PR head was the reviewed `9d0fd68`, and the merge was pinned to that SHA.
- The PR contained only the approved 19 files.
- Working tree clean.
- Docs work preserved on a separate branch first.

**Checks:**

| Check | Result |
|---|---|
| Regression suite | **38/38 passed** (`pytest tests -p no:playwright`) |
| Plan equivalence vs V1.0 | **0 differences in 11,616 cases** (121 dates × 96 scenarios). Compared against a byte-exact copy of the previous `main`. The script stays outside the repo because it contains private dates. |
| Prescriptions and meals | Byte-identical to V1.0 |
| Privacy scan of the diff and tracked files | Clean: no private config, backups, photos (only a 1×1 test pixel), credentials or mockups. Date matches were only document dates. |

**Live verification:**
- At 390×844 and 1280×800 in Edge with a fresh profile: page loads, no JS errors, all 7 tabs open, the "Setup needed" reminder appears, and IndexedDB `photos` and `meta` stores are created.

**Rollback:**
1. On GitHub, open PR #1 and click **Revert**, then merge the revert PR. Pages redeploys V1.0.
2. V1.0 reads the same localStorage. Photos moved to IndexedDB won't show in V1.0, but they are kept and reappear when V1.1 returns.
3. Export a backup first.

## Owner actions (V1.1) ⚠
1. **Phone smoke test** (checklist in the final report of this session). Report the results so they can be recorded here.
2. **Enter the training phases** (Settings → Training phases) and **targets** (Settings → Targets) from the private profile.
   - The progressive phase uses "Max 3 sets": do the lower private set counts by hand (D1).
   - From the end of the last dated phase, add an open-ended "Full gym" phase.
3. **Export an initial backup** (Settings → Export all data). Keep it outside the repo folder or in the ignored `solo-virtus-backups/`.
4. Add the site to the phone's Home Screen.

## V1.2 documentation (this session)
- `MASTER_SPEC.md`: approved contract, verbatim, never edited.
- New files:
  - `DECISIONS.md`: register of D1–D20, A1–A14 and open clarifications Q1–Q4;
  - `PAGE_SPECIFICATIONS.md`;
  - `INTEGRATIONS.md`;
  - `ACCEPTANCE_CRITERIA.md`;
  - `M1_PROPOSAL.md`.
- Rewritten: `ARCHITECTURE.md` (lossless commit-ordered change feed, offline/sign-out security, photos, ZIP backup, rollback after cut-over), `DATABASE_SCHEMA.md`, `DESIGN_SYSTEM.md`, `ROADMAP.md`, `COACHING_ENGINE.md`, `NUTRITION_PROGRAM.md`.
- Updated: `TRAINING_PROGRAM.md` (V1 baseline kept; V2 model; personalized program private), `AGENTS.md`, `CLAUDE.md`, `README.md`, `.gitignore`.
- `V1.2_RECONCILIATION_PLAN.md` is kept as a superseded review record, with private prescription details removed.
- **Private** (git-ignored, not in any commit): `private/V1.2_PROGRAM_APPROVAL.md` holds the approved personalized program changes and the hydration target. The companion config stays outside the repo folder or in the ignored `solo-virtus-specification/`.

## Tooling (checked 2026-12-07)

| Tool | State |
|---|---|
| Git 2.56.1, gh 2.106.1 (authenticated), Python 3.12.10 + pytest/Playwright (Edge) | OK |
| **Node.js / npm** | **Not installed.** Owner installs Node LTS (ARM64 build). Needed for M1. |
| Docker | Not installed |
| WSL | Not installed (`wsl --install` would need admin + reboot) |

- **Platform:** Windows 11 Home build 26300, **ARM64 (Snapdragon X, 10 cores)**, 15.6 GB RAM, 765 GB free, hypervisor present.
- **Docker assessment (D12):**
  - Docker Desktop for Windows on Arm is officially **Early Access** and needs WSL 2.
  - RAM meets Docker's 8 GB minimum.
  - Whether Supabase's local images run on Windows ARM64 is **unverified**.
  - Recommendation: before M3, try WSL 2 + Docker Desktop (owner-run, nothing automatic). If the Supabase local stack fails, use a separate free dev cloud project with synthetic data (D12). M1 and M2 don't need Docker.

## Open items
- Q1–Q4 in `DECISIONS.md` (Q2–Q4 needed before M1).
- A14 items (role mapping and phase-prescription matrix before M2; coaching schema before M6; others before V1.3).
- Supabase limits to be re-verified before production configuration. Garmin endpoints, metrics and limits unverified.
- Old git history still contains early hard-coded personal values (owner accepted; no history rewrite).

## Next steps
1. Owner: phone smoke test + V1.1 setup + backup; install Node LTS.
2. ChatGPT reviews the docs PR and `M1_PROPOSAL.md`. Owner answers Q2–Q4 and authorizes M1.
3. After approval: merge the docs PR, then branch `feat/v1.2-m1-foundation` from `main`.
