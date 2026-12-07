# Master Specification

Requirements source of truth. **[UNVERIFIED]** = not yet confirmed; **[OPEN]** = owner/ChatGPT decision needed.

> **Privacy rule:** this repo is public. Personal profile details, calorie/protein targets, bodyweight goals and personal schedule dates are **not** recorded here. They are private, configurable settings inside the app (and in the owner's git-ignored `private/` notes).

## 1. Product

| Item | Value |
|---|---|
| Name | SOLO Virtus |
| Tagline | Strength. Discipline. Excellence. |
| Repo | github.com/clutchsolo/solo-virtus (public) |
| Live site | https://clutchsolo.github.io/solo-virtus/ |
| Users | One (the owner) |
| Platforms | Mobile and desktop browsers; installable PWA |
| Budget | $0/month wherever possible; no paid services without explicit approval |
| Owner coding experience | Beginner — explain decisions in plain language |

## 2. Athletic objectives

Functional + aesthetic physique combining classical proportions, gymnastics and athleticism:

- Functional strength, hypertrophy, cardiovascular endurance, explosiveness, athletic aesthetics
- Calisthenics proficiency and **muscle-up progression**
- Sustainable, gradual weight gain toward a personal bodyweight milestone (private setting)
- **No marathon-specific programming.**

## 3. Training structure

| Day | Focus |
|---|---|
| Mon | Upper-body strength + muscle-up development |
| Tue | Lower-body strength + core |
| Wed | Aerobic endurance + mobility |
| Thu | Upper-body hypertrophy + optional easy run |
| Fri | Lower-body hypertrophy, explosiveness + core |
| Sat | Running, conditioning or recreational sports |
| Sun | Rest + optional mobility |

**Training phases** (e.g. reduced-volume reintroduction, progressive gym, limited equipment — pull-up bar and light dumbbells, full gym) are configured in the app with private dates. Phase dates must never be hard-coded.

Existing exercise prescriptions are preserved until ChatGPT supplies an approved update (`TRAINING_PROGRAM.md`).

## 4. Nutrition

- Daily calorie and protein targets, a weekly bodyweight-gain band and meal frequency (three meals) are private settings.
- Predefined meal logging first; also individual foods, portion adjustment, custom meals, nutrition history.
- Values editable, labeled as estimates where appropriate, and eventually **calculated from ingredient quantities**.

## 5. Feature list and release mapping

Status vs. the prototype: ✅ present · 🟡 partial · ❌ missing. Release = target version (see `ROADMAP.md`).

| Feature | Status | Release |
|---|---|---|
| Daily dashboard | ✅ | — |
| Adaptive workout generation | 🟡 | V1.3 |
| Equipment-based substitutions | 🟡 whole-table swap | V1.3 |
| Set / weight / reps / RIR logging | ✅ | — |
| Previous performance | ✅ | — |
| Rest timers | ✅ | — |
| Progressive overload recommendations (double progression) | ❌ | V1.3 |
| Personal records (categorized) | ❌ | V1.3 |
| Muscle-up skill progression, mobility routines | ❌ | V1.3 |
| Nutrition & meal tracking | 🟡 | V1.4 |
| Custom meal library, portions, ingredient-based values, history | ❌ | V1.4 |
| Recovery assessment (explainable, adjustable) | 🟡 | V1.3 |
| Manual Garmin metric entry | ✅ | — |
| Running / sports tracking | ✅ | — |
| Bodyweight trends | 🟡 list only | V1.3 |
| Private progress photos | 🟡 | V1.1 (local), V1.2 (cloud) |
| Export / restore | ✅ | V1.1 hardened |
| Configurable training phases | ❌→ V1.1 | V1.1 |
| AI coaching check-in (clipboard) | ✅ | — |
| Authentication + cross-device sync | ❌ | **V1.2 (core requirement)** |
| Installable PWA, offline | ❌ | V1.2 |
| Direct AI integration | ❌ | V2.0 |

## 6. Recovery engine requirements

Inputs: sleep duration, sleep score, Garmin training readiness, HRV status, resting HR + personal baseline, energy, soreness, recent demanding sports, pain/illness.

- Recommendations are **explainable** (show which rule fired) and **adjustable** (thresholds editable).
- Never presented as clinically validated.
- Correlated wearable metrics (e.g. readiness already reflects HRV and sleep) must not be blindly counted as independent fatigue signals.
- No training increases based solely on wearable metrics.
- Pain and illness handled separately and always override.

## 7. Technical decisions (approved 2026-12-07)

React + TypeScript + Vite + Tailwind; IndexedDB local-first persistence; Supabase auth, Postgres, private storage and cross-device sync; GitHub Pages hosting; PWA install + offline; modular configurable training and nutrition engines. Details: `ARCHITECTURE.md`, `DATABASE_SCHEMA.md`.

## 8. Design

See `DESIGN_SYSTEM.md`.

## 9. Security & privacy

- Never commit workout, recovery or nutrition records, progress photos, credentials, private backups, or secret environment variables.
- Personal settings live in the user's data, not in source code or public docs.
- Supabase: auth, RLS on every table, private storage policies; all records isolated to the owner.
- Future AI calls via a backend only.
- Review the full git diff for sensitive information before requesting permission to push.

## 10. Open requirements

- **[OPEN — ChatGPT]** Muscle-up skill progression, mobility routines, double-progression rules and per-exercise increments, PR categories, recovery rule set accounting for correlated metrics. To be supplied in the V1.3/V1.4 phases.
- **[OPEN — ChatGPT]** Ingredient quantities behind the predefined meals.
- **[OPEN — owner]** Predefined meal names/values are still in production code; move into private settings in V1.2?
- **[OPEN — owner]** Older commits on GitHub still contain the previously hard-coded targets and dates. Removing them requires rewriting git history (destructive); recommended to accept rather than rewrite.
- **[UNVERIFIED]** Units: lb for loads/bodyweight, miles for running (prototype behavior).
- **[UNVERIFIED]** Week starts Monday for weekly summaries.
