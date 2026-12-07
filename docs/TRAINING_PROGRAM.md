# Training Program

**Status (2026-12-07):**
- **V1 baseline.** The tables below are transcribed from `index.html` and are what V1.1 (production) prescribes. They stay unchanged until V2 replaces V1.
- **V1.2 personalized program.** It was approved on 2026-12-07 (`DECISIONS.md` D8) and is held in **private owner configuration**, not in this public file (D7). It is imported privately into V2; V2 source code ships no owner program.
- Any change to either program needs owner approval. Record proposals in "Proposed changes" first, without private values.

Format: sets × reps (rest seconds). Default rest 120 s.

## Weekly split

| Day | Session (app label) | Spec focus |
|---|---|---|
| Mon | Upper A · Strength | Upper strength + muscle-up development |
| Tue | Lower A · Strength | Lower strength + core |
| Wed | Easy aerobic run — 30–45 min conversational | Aerobic + mobility |
| Thu | Upper B · Hypertrophy | Upper hypertrophy + optional easy run |
| Fri | Lower B · Athleticism | Lower hypertrophy, explosiveness + core |
| Sat | Running / sports — 40–60 min easy run or sports; harder efforts only when recovered | Running / conditioning / sports |
| Sun | Recovery — rest or gentle mobility | Rest + optional mobility |

V1 gaps that the V1.2 personalized program addresses privately (D8): Wednesday mobility, Thursday's optional easy run, and the Saturday running/sports structure. Muscle-up pathway criteria are still pending (A14, V1.3).

## Full gym

**Mon — Upper A · Strength**
Explosive pull-ups 3×3 · Bench press 3×4–6 (180) · Pull-ups 3×4–6 (180) · Overhead press 3×5–8 · Chest-supported row 3×6–10 · Dips 2×6–10 · Hammer curls 2×8–12 (90)

**Tue — Lower A · Strength**
Back squat 3×4–6 (180) · Romanian deadlift 3×6–8 (180) · Bulgarian split squat 3×8/leg · Leg curl 2×10–15 (90) · Calf raise 3×10–15 (90) · Ab wheel 3×6–12 (60) · Pallof press 2×10/side (60)

**Thu — Upper B · Hypertrophy**
Incline dumbbell press 3×8–12 · Chin-ups 3×6–10 · Cable row 3×8–12 · Dumbbell shoulder press 2×8–12 · Lateral raise 3×12–20 (60) · Reverse fly 2×12–20 (60) · Incline curl 3×10–15 (90) · Triceps extension 3×10–15 (90)

**Fri — Lower B · Athleticism**
Box jumps 3×3 · Broad jumps 2×3 · Front squat 3×6–10 (180) · Hip thrust 3×8–12 · Walking lunges 2×10/leg · Leg curl 2×10–15 · Seated calf raise 3×12–20 · Hanging leg raise 3×8–12 (60) · Farmer carry 3×40 m (90)

## Limited equipment (pull-up bar / home)

**Mon**: Explosive pull-ups 3×3 · Strict pull-ups 4×6–10 · Archer push-ups 3×6–10/side · Pike push-ups 3×6–12 · Close-grip push-ups 3×10–20

**Tue**: Bulgarian split squat 4×8–15/leg · Single-leg RDL 4×10–15/leg · Reverse lunge 3×10–15/leg · Sliding hamstring curl 3×8–15 · Single-leg calf raise 3×15–25 · Hollow hold 3×30–45 sec · Side plank 2×30–45 sec

**Thu**: Chin-ups 4×6–12 · Feet-elevated push-ups 4×10–20 · Pike push-ups 3×8–15 · Diamond push-ups 3×10–20

**Fri**: Broad jumps 3×3 · Squat jumps 3×3 · Assisted pistol squat 3×6–10/leg · Bulgarian split squat 3×12–20/leg · Single-leg glute bridge 3×12–20 · Single-leg calf raise 3×15–25 · Hanging leg raise 3×8–15

**With dumbbells (Mon & Thu add)**: Dumbbell row 3×10–15 · Dumbbell curl 2×10–15

All home exercises use 120 s rest.

## Training phases and volume modifiers

Since V1.1, phases are private settings (Settings → Training phases). Their dates aren't in code or public docs.
- The first phase whose inclusive date range contains the day applies.
- Days outside every phase use full gym + full prescription, and V1.1 shows a "Setup needed" warning for them unless the owner opts out.

| Phase setting | Effect |
|---|---|
| Equipment: Full gym / Pull-up bar / home | Chooses the gym or limited-equipment tables above |
| Volume: Full | Prescribed sets, RIR 2–3 |
| Volume: Max 3 sets | Sets capped at 3, RIR 2–3 |
| Volume: Reduced | Sets capped at 2, RIR 3–4 |

Phase types in the current plan: reduced-volume gym reintroduction → progressive gym (max 3 sets) → limited equipment (pull-up bar, light dumbbells possible) → gym reintroduction (reduced) → full gym.

Per-day overrides: workout override (any session), equipment (gym/home/auto), dumbbells-available checkbox. Recovery flags can also force the reduced rule — see `COACHING_ENGINE.md`.

V1.1 limitation (D1): "Max 3 sets" caps every exercise. Where the private program prescribes fewer sets for some exercises in that phase, the owner follows those counts by hand until V2.

## V1.2 program model (A5, D1, D15)

- **Exercise roles** (editable): Primary, Secondary, Accessory, Power, Skill, Core, Carry, Mobility. Roles describe training purpose only.
- **Prescriptions** are per exercise per session template: sets, rep range or duration, RIR, rest (range allowed), load guidance, optional flag, equipment condition (e.g. "dumbbells available").
  - A prescription can carry a **phase-specific override**, so every phase can set individual exercise prescriptions.
  - Role-based caps are never the only mechanism.
- **Phases:** inclusive dates (open-ended allowed), equipment profile, default RIR range. Uncovered dates are flagged; there is no silent fallback.
- **Versions:** a program version is immutable once used. Permanent edits create a new version with an effective date. Each session stores an **immutable prescription snapshot** when it starts.
- **Substitutions:** temporary substitutions or changes apply to that session only and never alter future programs. Completed records change only through an explicit owner edit (audited).
- **Duration estimate (A13):** warm-up + working sets × expected set time + prescribed rests + transitions. It is labelled an estimate and rounded.
- **Unspecified rest** inherits the V1 default of 120 s.
- **Seeding:** the owner program is imported from a private, git-ignored file. Tests use a synthetic program.

## Pending before M2 (private, ChatGPT review)

- Complete exercise-role mapping and phase-prescription matrix for the personalized program, including exact prescriptions for the initial adaptation phase. Kept in the private folder and **not published**.

## Proposed changes

_None pending publicly. The 2026-12-07 personalized changes were approved privately (D8)._
