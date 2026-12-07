# Nutrition Program

Changes to targets or meals need owner approval.

**Personal values are private settings** and are not recorded here (`AGENTS.md` rule 2). This covers calorie/protein targets, the gain band, the bodyweight milestone, the hydration target and meal templates.

## Current (V1.1, production)

| Setting | Where |
|---|---|
| Daily calorie and protein targets | Settings → Targets (no code defaults) |
| Bodyweight milestone | Settings → Targets |

Three quick-log meals remain in the V1 source with **unverified prototype estimates**. They stay until V2 replaces V1; changing them in V1 is out of scope.

## V1.2 rules (D9, A10, spec §3 F1–F4, §4)

- **Meal templates are editable private user data**, seeded privately and never shipped in source.
- **Prototype totals aren't authoritative.** Template values are calculated from ingredient quantities, preparation state (raw or cooked), nutrition labels or verified food data. Until a value is verified it shows as unknown or estimated, never as fact.
- **Unknown ≠ 0.** Missing nutrients stay `null` and are displayed as unknown. Totals show when they are incomplete.
- **Snapshots:** each meal log stores its nutrient values when it is logged, so editing a template or ingredient never changes past logs.
- **Legacy V1 meal logs** are kept as history and labelled **"legacy estimate"**.
- **Hydration:** quick logging toward a configurable daily target. The owner's starting target is private. It is an **adjustable recommendation** (exercise, environment, individual needs), not a rigid requirement.
- **No supplement tracking.**
- **Units:** imperial display by default, configurable; canonical storage (g, kcal, ml) with the original entry kept.

## Adjustment rules (spec §4; proposals only)

- Rolling bodyweight average vs the private target gain range.
- **Below range** for two weeks with adequate logging → *propose* +150–250 kcal.
- **Above range** for two weeks (after allowing for transient water changes) → *propose* −100–200 kcal.
- If intake logging is insufficient, address logging consistency first.
- **No automatic baseline changes.** Every baseline change needs owner approval (major decision, `COACHING_ENGINE.md`).
- Show uncertainty, and don't double-count exercise calories.

## By release
- **V1.2:** targets, one-tap templates, custom and manual foods, undo, hydration, macros where known.
- **V1.4:** recipes (ingredients, preparation, servings, scaling, substitutions), meal planner, grocery list with pantry subtraction (never negative), food search and barcode (USDA FoodData Central and Open Food Facts candidates, D11; terms verified first; manual fallback permanent), demanding-day suggestions.
