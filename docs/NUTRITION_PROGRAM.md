# Nutrition Program

Changes to targets or meals need owner approval. Personal values (calorie/protein targets, weight-gain band, bodyweight milestone) are **private settings**, not recorded here — see the privacy rule in `MASTER_SPEC.md`.

## Settings (in the app)

| Setting | Where | Since |
|---|---|---|
| Daily calorie target | Settings → Targets | V1.0 (no default since V1.1) |
| Daily protein target | Settings → Targets | V1.0 (no default since V1.1) |
| Bodyweight milestone | Settings → Targets | V1.1 |
| Weekly gain band | — | V1.4 |

## Predefined meals

Three quick-log meals (breakfast, chicken bowl, pasta) live in the prototype source with kcal/protein values labeled "provisional estimates". **[OPEN — owner]** In V1.2 they become user data (meal templates), seeded on first import from the user's own records rather than from source code. **[OPEN — ChatGPT]** Supply ingredient quantities so values can be computed.

## Requirements by release

- **V1.4** Food items with per-serving values; meal templates built from ingredient quantities (kcal/protein computed, not typed); portion multipliers; custom meal library; nutrition history (daily totals vs targets, weekly averages); weekly bodyweight-change vs the private gain band with a *suggested* (never auto-applied) target adjustment — rule from ChatGPT.
- Every value not taken from a label is marked as an estimate.
- **[OPEN]** Carbs/fat tracking — not requested.
