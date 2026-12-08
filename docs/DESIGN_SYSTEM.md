# Design System

Source: `MASTER_SPEC.md` §2, confirmed by `DECISIONS.md` A9, D2 and D20. This file governs V2 (from M1). The current V1.1 values are kept in §9 for reference.

## 1. Identity
- Roman luxury athletic / performance-lab identity.
- Quiet, objective coaching. No guilt, no streak pressure, no leaderboards, no arbitrary aggregate fitness score.
- Mobile-first; desktop secondary.

## 2. Color tokens

| Token | Hex | Use |
|---|---|---|
| `obsidian` | `#10110F` | App background |
| `graphite` | `#1E211E` | Cards, surfaces |
| `marble` | `#EAE5D9` | Primary text |
| `bronze` | `#C6A66B` | Accent, primary action, active nav |
| `olive` | `#788675` | Success, completed |
| `terracotta` | `#B76F65` | Warning |
| `stone` | `#969B91` | Secondary text, inactive icons |

Calendar category colors:

| Category | Color |
|---|---|
| strength | bronze |
| endurance | `#829B9D` |
| mobility | `#9C96B0` |
| recovery | olive |
| nutrition | `#BA9275` |
| coaching | `#B3A38B` |

- **Never use color alone** to carry meaning: pair it with an icon or text.
- Contrast pairs must meet WCAG AA, checked by an automated test in M1. Small bronze text on graphite is checked explicitly.

## 3. Typography
- **Cinzel**: wordmark and brand only.
- **Cormorant Garamond**: selected editorial headings (greeting, page titles).
- **Inter**: all interface text and performance data, with tabular numerals.
- **Self-hosted** woff2 subsets with system fallbacks, so there are no runtime requests to Google. The licences (believed SIL OFL) are verified and copied into the repo before the fonts are added (M1) **[UNVERIFIED until then]**.

## 4. Layout and density
- Compact cards with restrained borders and rounded corners. Consistent spacing scale.
- No decorative gaps and no large artwork banners that add scrolling.
- Responsive from 320 to 1440+ px, with safe-area insets respected (notch, home indicator). No horizontal page scroll.
- Touch targets ≥ 44×44 CSS px. Set-logging inputs are large and numeric (`inputmode="decimal"`).
- **Adjustable** (A10): artwork intensity, density and motion. The original palette is the default. Preferences are shared across devices; layout and density can be overridden per device.

## 5. Navigation (D2)
- **Mobile:** bottom tabs for **Today, Train, Fuel, Recover, Progress**. The header has the wordmark plus a menu with **Coach, Schedule, Settings**.
  - The reference shows calendar and sliders icons in the header. Coach must be equally easy to find, e.g. a labelled menu.
- **Desktop:** a persistent sidebar with all eight pages.
- **Breakpoint: 1024 CSS px** (D22). Below it: bottom tabs + header menu. From 1024: sidebar.
- **Large text (D25):**
  - At normal size, the bottom tabs are one row of five equal 64 px columns.
  - When a label no longer fits its column, the tabs wrap onto more rows instead of truncating or shrinking text.
  - The tab bar is sticky at the end of the page, so its full height is always reserved after the content.
  - The header is sticky only on viewports at least 512 CSS px tall. On shorter screens it scrolls away.
  - The More panel fits the screen width and scrolls if it's taller than the space below it.
- Keyboard: visible focus rings; skip-to-content link; logical tab order.

## 6. Icons
- Lucide icons at consistent sizes. State colors: active = bronze, inactive = stone, completed = olive; on the calendar, the category color.
- **Double Flow** is the standard mobility icon and replaces every wheelchair or accessibility symbol. It is one shared component:

```tsx
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
     stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M3 8 C6 2 9 2 12 8 S18 14 21 8 M3 16 C6 10 9 10 12 16 S18 22 21 16"/>
</svg>
```

  It matches the surrounding Lucide icons in size and visual weight. Don't substitute wheelchair imagery.

## 7. Artwork (A9, D20)

| Where | Direction |
|---|---|
| Today | Detailed bronze Colosseum engraving faded into the right of the greeting. Text stays legible and it adds no extra height. |
| Progress | Subtle bronze laurel, for meaningful milestones only |
| Coach | Faded Marcus Aurelius engraving |
| Welcome / onboarding | Pantheon architectural engraving |
| Train / Fuel / Recover | Restrained stone texture / subtle natural texture / clean scientific surfaces |

- **Assets:** standalone, optimized local files with responsive crops, cached for offline use, and no artificial loading delays.
- **Final artwork is supplied or approved separately.** Usage rights must be verified for every external source.
- Until then, pages render **without** artwork. There are no lookalike placeholders.
- **Status (D28, 2026-12-07):** all four production artwork concepts are approved and packaged separately (kept locally in the git-ignored `solo-virtus-artwork/`). They are **not integrated in M1**; integration is a later, separately authorized step.
- **The personalized Today reference mockup is private and is never committed.** Any public reference must use synthetic data with no personal identifiers.

## 8. Motion and accessibility
- Motion only for state feedback, and `prefers-reduced-motion` is honored.
- Screen-reader labels on icon buttons. Charts carry text equivalents.
- Status is never conveyed by color alone.

## 9. Legacy V1.1 values (current production, `index.html`)

| Role | Value |
|---|---|
| Background | `#121311` |
| Surface | `#1c1e19` |
| Input surface | `#24251f` |
| Border | `#393b32` / `#48483e` |
| Accent | `#d4b77b` |
| Text | `#eee9dc` |
| Muted text | `#aaa99e` |
| Fonts | Georgia headings; system-ui body |
