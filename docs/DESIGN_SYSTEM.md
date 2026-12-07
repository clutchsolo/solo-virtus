# Design System

Direction: premium athletic interface with a classical Greek/Roman influence. Minimal, mobile-first, low friction during workouts. No unnecessary animation, clutter, social features or ads.

## Current tokens (from `index.html`)

| Role | Value |
|---|---|
| Background | `#121311` |
| Surface (sections) | `#1c1e19` |
| Input / button surface | `#24251f` |
| Border | `#393b32` / `#48483e` |
| Accent (antique gold) | `#d4b77b` |
| Text (ivory) | `#eee9dc` |
| Muted text | `#aaa99e` |
| Timer bar | bg `#28291f`, border `#55513d` |
| Headings | Georgia (serif), normal weight; H1 letter-spacing 5px |
| Body | system-ui, 15px |
| Radius | 7px controls, 12px panels, 8px timer/images |

## Principles for the next version **[UNVERIFIED — proposal for owner review]**

- **Touch targets** ≥ 44×44 px; set-logging rows usable one-handed with sweaty fingers (large numeric inputs, `inputmode="decimal"`).
- **Contrast**: ivory on charcoal and gold on charcoal meet WCAG AA for normal text; gold should not be used for small text on light surfaces.
- **Typography**: serif display face for headings (Georgia or a free Google Font such as Cormorant Garamond / Cinzel for the wordmark only — **[OPEN]**); system sans for data.
- **Classical motifs**: sparing — thin gold rules, a meander (Greek key) divider, column-inspired section headers. Never behind data.
- **Charts**: single gold series on charcoal, muted gridlines, label values directly; bodyweight trend with 7-day rolling average.
- **Motion**: none except state feedback (button press, timer completion).
- **Theme**: dark only for now **[OPEN]** — a light theme is not requested.
- **Workout mode**: sticky rest timer, current exercise always visible, no modal dialogs mid-set.
