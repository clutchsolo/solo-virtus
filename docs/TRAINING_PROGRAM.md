# Training Program

**Status: transcribed from the current `index.html` (2026-12-07). These are the approved prescriptions until ChatGPT supplies an update and the owner approves it.** Do not change values here or in code without that approval; record proposed changes in the "Proposed changes" section first.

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

Gaps vs spec **[OPEN — ChatGPT]**: no explicit muscle-up progression on Monday (only explosive pull-ups); no mobility protocol for Wed/Sun; Thursday's optional easy run isn't shown in the app.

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

Since V1.1, phases are private settings (Settings → Training phases); dates are not in code or public docs. The first phase whose (inclusive) date range contains the day applies; days outside every phase use full gym + full prescription.

| Phase setting | Effect |
|---|---|
| Equipment: Full gym / Pull-up bar / home | Chooses the gym or limited-equipment tables above |
| Volume: Full | Prescribed sets, RIR 2–3 |
| Volume: Max 3 sets | Sets capped at 3, RIR 2–3 |
| Volume: Reduced | Sets capped at 2, RIR 3–4 |

Phase types in the current plan: reduced-volume gym reintroduction → progressive gym (max 3 sets) → limited equipment (pull-up bar, light dumbbells possible) → gym reintroduction (reduced) → full gym.

Per-day overrides: workout override (any session), equipment (gym/home/auto), dumbbells-available checkbox. Recovery flags can also force the reduced rule — see `COACHING_ENGINE.md`.

## Proposed changes

_None pending. ChatGPT proposals go here with date, rationale and owner approval status._
