# Coaching Engine

Rule-based guidance only. It is **not a clinically validated readiness score or medical advice**. Methodology owner: ChatGPT. Changes need owner approval.

Sources: `MASTER_SPEC.md` §4 and `DECISIONS.md` D3, D4, D10, A2, A14.

## 1. Principles
- Deterministic, versioned rules first. No paid AI is required.
- Every output records: decision id, rule id and version, evidence ids and timestamps, data sufficiency, old and new values, effective date, rationale, permission class, status and reversal link.
- **Minor** adjustments may be automatic, within approved bounds (bounds pending, A14). Examples: recommended working weight (V1.3), a bounded daily volume or intensity reduction, an approved temporary equivalent substitution, mobility or food suggestions.
- **Major** changes always need explicit owner approval: weekly split, permanent exercises, frequency, calorie baseline, goals and priorities, a new program.
- **The app classifies** minor vs major. Imported proposals can't override that classification.
- The owner can override safe recommendations. **Never silently escalate load on missing data.** Historical decisions and actuals are preserved.

## 2. recovery-v1 (current; kept in V1.2 per D3)

**Inputs:** sleep hours, sleep score, Garmin readiness, resting HR, usual resting HR, energy (/10), soreness (/10), HRV status, recent demanding sports, pain/illness.

**Flags** (one point each):

| Flag | Condition |
|---|---|
| Short sleep | sleep < 6 h |
| Low energy | energy ≤ 4 |
| High soreness | soreness ≥ 7 |
| Low readiness | readiness < 25 |
| Recent sports | ticked |
| HRV | Low or Unbalanced |

**Outcome:**
1. Pain/illness → "Rest / assess symptoms". No exercises. Advise stopping and seeking appropriate care for concerning symptoms. **Overrides everything.**
2. ≥ 2 flags → "Reduce workload": sets capped at 2, RIR 3–4.
3. Otherwise → "Controlled training", RIR 2–3, unless a reduced phase applies.

**V1.2 implementation:**
- The rules become the pure domain module `recovery-v1`, with **parity tests** against V1.1 `plan()`.
- The **explanation** lists each fired rule in plain language, e.g. "Sleep 5.2 h < 6 h".
- **Missing or stale inputs** never count as favorable (D21). With no data:
  - the label is **"No recovery data — standard prescription."**;
  - nothing implies optimal recovery or favorable readiness;
  - the planned workout is allowed with no recovery-driven increases;
  - a manual check-in is offered.
- **Known limitation, accepted until V1.3:** v1 counts correlated signals (readiness, HRV, sleep) as separate flags. In this direction it can only *reduce* load, never increase it.

## 3. recovery-v2 (proposed heuristics; disabled until validated, V1.3)

- **Signals and bands:**

  | Signal | Favorable | Caution | Significant |
  |---|---|---|---|
  | Sleep | ≥ 7.5 h | 6–7.5 h | < 6 h |
  | Sleep score | ≥ 80 | 65–79 | < 65 |
  | Readiness | ≥ 50 | 25–49 | < 25 |
  | Resting HR vs baseline | within 4 bpm | +5–9 bpm | ≥ +10 bpm |
  | Energy | 7–10 | 5–6 | 1–4 |
  | Soreness | 0–3 | 4–6 | 7–10 |

  HRV: balanced vs unbalanced or persistently abnormal. Demanding sports are contextual.
- **Correlated signals are grouped** (sleep, readiness, HRV, …) and not summed blindly. A sufficient baseline is required.
- **Four states:**
  - normal;
  - controlled: maintain volume, conservative RIR;
  - reduced: typically 25–40% fewer sets;
  - recovery/rest or assessment.
- Pain/illness is a separate gate. There is **no automatic intensity increase from a wearable score.**
- **Enabling** requires validation fixtures (A14), owner/ChatGPT approval and a new rule version. Naming: v1's "Controlled training" would become "Normal" when v2 ships.

## 4. Progression (V1.3; V1.2 shows "Last time" only, D4)
- **Double progression:** progress when all prescribed working sets reach the top of the rep range at the appropriate RIR with good technique.
  - Increments: upper body +2.5–5 lb; lower body +5–10 lb; dumbbells by the smallest available increment; weighted calisthenics +2.5–5 lb. Bounds and equipment increments are configurable.
  - If sets are incomplete, maintain or reduce as warranted. No forced progression.
- **Bodyweight exercises** progress by reps or difficulty. **Explosive work** progresses by quality, height or speed, and stops when quality drops.
- **Estimated 1RM:** Epley, labelled an estimate, only for comparable low-to-moderate rep sets; never equated with an actual max.
- **Muscle-up pathway:** foundation → explosive pull → assisted transition → assisted full → unassisted → repeatable mastery. Criteria are pending (A14).

## 5. Mobility (spec §4)
Baseline durations: upper day 8–10 min, lower 8–12, run day 5–10, midweek 10–15, rest day 15–20. Adapt without forcing painful range of motion.

## 6. Coaching proposals (C3, A2; schema draft for review, not production)

**Envelope (draft):**

```jsonc
{
  "schema": "solo-virtus.proposal", "schema_version": 1,
  "proposal_id": "uuid", "source": "chatgpt-checkin", "created_at": "ISO-8601",
  "effective_date": "YYYY-MM-DD", "summary": "text",
  "base": { "entity": "program_version", "id": "uuid", "revision": 7 },
  "operations": [
    { "op": "update_prescription",          // allow-listed op types only
      "target": { "prescription_id": "uuid" },
      "expected": { "sets": 3, "reps": "8-12" },
      "proposed": { "sets": 2 },
      "units": { "load": "lb" },
      "reasoning": "text", "evidence": ["session:uuid"] }
  ]
}
```

**Validation and behavior:**
- Strict schema, with an allow-list of operation types.
- Reject unknown references, invalid values or units, a stale `base` or `expected` (conflict), and a duplicate `proposal_id`.
- **No executable content:** strings are rendered as text only.
- Show an exact diff, then approve, reject or defer.
- An accepted proposal is applied in one transaction that creates a new program version. Completed history is untouched.
- Every proposal gets a decision record. Reversal works by a new versioned change.
- **The production schema waits for ChatGPT review before M6 (D10).**

## 7. Check-in export
- **V1.1 (current):** `coach()` copies the date, today's plan, targets and the last 14 days to the clipboard, with no photos.
- **V2:** the owner chooses which data to export and sees a privacy preview first. There's no direct AI access. A future direct integration (V1.5 or V2.0) must go through a backend so no secret reaches the browser.
