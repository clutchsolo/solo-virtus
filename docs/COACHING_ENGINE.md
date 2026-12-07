# Coaching Engine

Rule-based guidance only — **not a clinically validated readiness score or medical advice**. Methodology owner: ChatGPT. Changes need owner approval.

## Current rules (as implemented in `plan()`)

**Inputs** (Recovery tab): sleep hours, sleep score, Garmin readiness, resting HR, usual resting HR, energy /10, soreness /10, HRV status (Unknown/Balanced/Unbalanced/Low), recent demanding sports (checkbox), pain/illness (checkbox).

**Flags** — one point each:

| Flag | Condition |
|---|---|
| Short sleep | sleep < 6 h |
| Low energy | energy ≤ 4 |
| High soreness | soreness ≥ 7 |
| Low readiness | Garmin readiness < 25 |
| Recent sports | checkbox ticked |
| HRV | Low or Unbalanced |

**Outcome**

1. Pain/illness ticked → status "Rest / assess symptoms", no exercises listed, "Avoid demanding training; seek care for concerning symptoms." (Overrides everything.)
2. ≥ 2 flags → "Reduce workload": sets capped at 2, RIR 3–4.
3. Otherwise → "Controlled training", RIR 2–3 (unless a date-based reduced phase applies).

Missing inputs never count as flags.

## Known gaps

- **Unused inputs**: sleep score, resting HR and baseline are collected but ignored. **[OPEN — ChatGPT]** e.g. flag if RHR ≥ baseline + N bpm?
- **Not explainable**: the UI shows the status but not which flags fired.
- **Not adjustable**: thresholds are hard-coded.
- **No progression engine**: nothing recommends adding weight/reps. **[OPEN — ChatGPT]** define, e.g. double progression: when all sets reach the top of the rep range at target RIR, suggest +2.5–5 lb next session.
- Spec constraint to keep: wearable metrics alone must never *increase* load; they may only reduce it. Increases must come from logged performance.

- **Correlated signals** (noted in the 2026-12-07 review): Garmin training readiness already incorporates sleep and HRV, yet the current rule counts readiness, sleep and HRV as three independent flags, so one bad night can trigger "Reduce workload" by itself. Left unchanged in V1.1 (it is an approved prescription); to be redesigned in V1.3 with ChatGPT.

## Permanent engine requirements (V1.3; detailed specs from ChatGPT)

| Capability | Notes |
|---|---|
| Double progression | Per exercise: rep range + target RIR; when all working sets hit the top of the range at ≤ target effort, suggest the next load. |
| Exercise-specific increments | `increment_lb` per exercise (e.g. barbell vs dumbbell vs bodyweight/added weight). |
| RIR targets | From phase + recovery status; shown per exercise. |
| Explainable recovery | Output lists each rule that fired, in plain language; thresholds editable; correlated metrics grouped (e.g. one "wearable" signal) rather than summed. |
| Configurable phases | Done in V1.1 (Settings); becomes `phases` table in V1.2. |
| Muscle-up skill progression | Skill ladder with criteria to advance (e.g. explosive pull-up height, transitions, negatives) — content from ChatGPT. |
| Mobility routines | Reusable named routines attachable to Wed/Sun or any session. |
| Categorized PRs | e.g. heaviest load at reps, estimated 1RM, max reps (bodyweight), longest hold, run distance/pace — categories from ChatGPT. |
| Safety | Wearable metrics may only reduce load; increases come from logged performance. Pain/illness is a separate override path. |

## Target design (proposal)

```ts
type Rule = { id: string; label: string; enabled: boolean; test: (checkin) => boolean; threshold: number };
type Assessment = { status: 'rest' | 'reduce' | 'normal'; fired: Rule[]; rir: string; setCap?: number; explanation: string[] };
```

- Rules and thresholds stored as editable settings with defaults = current values.
- Output lists every fired rule in plain language ("Sleep 5.2 h < 6 h").
- Pain/illness is a separate path, not a flag.

## AI coaching check-in

`coach()` copies: date, today's plan, targets, last 14 days of records (no photos). Pasted manually into ChatGPT; no API connection. A future direct AI integration must run through a backend so no secret key reaches the browser.
