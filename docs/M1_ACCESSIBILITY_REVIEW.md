# M1 Accessibility Review

_M1 foundation shell, PR #3, after the review correction (bottom navigation and header at large text sizes). 2026-12-07, Claude Code._

**Scope:** automated checks plus the manual review of every item axe flagged as "incomplete" (axe could not decide automatically). **This is not a full WCAG conformance audit, and M1 does not claim WCAG compliance.** A screen-reader pass on a real phone (VoiceOver / TalkBack) has not been done and is listed under limitations.

## 1. Correction made after review

The bottom tabs used a fixed 4rem height with truncated labels, so at large text sizes labels were cut off with "…".

What changed (`app/src/ui/layout/Navigation.tsx`, `AppLayout.tsx`, `index.css`):

| Area | Before | After |
|---|---|---|
| Bottom tabs | Fixed bar, one row, fixed height, labels truncated | One row of five equal tabs at normal size (unchanged look, 64 px). When larger text makes a label wider than its column, the tabs **wrap onto further rows**. Labels are never truncated or shrunk. |
| Space for the tabs | Page padding sized for the fixed bar's normal height | The bar is `sticky` at the end of the page, so its real height (any number of rows) is always reserved after the content. |
| Keyboard focus near bars | Not handled | Header and tab heights are measured and used as scroll padding, so a focused element is not hidden under them (WCAG 2.4.11). |
| Header | Always sticky | Sticky only when the viewport is at least 512 CSS px tall. On short screens (landscape phones, page zoom) it scrolls away with the page. |
| More menu | Fixed 14rem width; could run off-screen at large text; could extend below the viewport | Width capped to the screen; when the header wraps, the More button stays right-aligned; the panel is limited to the space below it and scrolls if needed. |

## 2. Regression tests added (`app/e2e/shell.spec.ts`, "bottom tabs and header at large text sizes")

- **Label visibility:** text at 100%, 150% and 200% on 8 mobile viewports (320×640, 390×844, 768×1024, 1023×800, landscape 844×390, 667×375, 932×430, and 640×400 for 200% page zoom), plus 320×200 (400% zoom). Each of the five labels must be:
  - rendered;
  - not truncated (no ellipsis, no hidden overflow);
  - not shrunk below the user's text size;
  - inside its own link and fully on screen;
  - not covered by another element;
  - not overlapping another label.

  Every link must be at least 44×44 CSS px, there must be no horizontal scroll, and content must end above the tabs.
- **Unchanged normal look:** at 100% text the tabs are one row of five equal columns, 64 px tall.
- **Wrapping:** at 200% text on 320 px the tabs use more than one row.
- **Header and More menu:** 7 combinations of large text and short landscape heights. Checks:
  - the header is sticky or scrolls away as intended;
  - the wordmark and button are fully visible and not clipped;
  - every menu item can be brought fully on screen, stays within the screen width and is at least 44×44;
  - keyboard Tab reaches the last item and it is visible.
- **Scroll padding** equals the measured header and tab heights.

The new tests were also run against the **original** navigation: 13 of them failed there (for example "Today at 200% text: truncated"), so they detect the original problem.

Screenshots: `docs/screenshots/m1/phone-today-text200.png`, `phone-320-progress-text200.png`, `phone-menu-open-text200.png`, `phone-landscape-menu-open-text200.png`, `phone-landscape-today-text150.png` (plus the normal-size set).

## 3. The nine axe "incomplete" items (original PR #3 head `cc1854a`)

To identify them, the axe test now records every incomplete item in `test-results/axe-incomplete.json`. It was run once against the original navigation code.

All nine were the **same check on the same five elements**, one per phone scan (Today, Train, Fuel, Recover, Progress, Coach, Schedule, Settings, and the menu-open scan):

> `color-contrast` on the five bottom-tab labels: "Element's background color could not be determined because it's partially obscured by another element."

**Cause:** the old bar was `position: fixed` with a 95%-opaque background and a backdrop blur, layered over the page. axe cannot compute contrast through layered or translucent backgrounds, so it asks for a manual check.

**Manual check:** worst-case contrast of the label colors on the bar background (95% obsidian `#10110F` over whatever is underneath), computed with the WCAG formula:

| Text color | Over obsidian | Over graphite | Over marble (lightest possible underlay) | Over bronze |
|---|---|---|---|---|
| Stone `#969B91` (inactive) | 6.67:1 | 6.63:1 | **6.05:1** | 6.24:1 |
| Bronze `#C6A66B` (active) | 8.18:1 | 8.13:1 | 7.42:1 | 7.65:1 |

The minimum is 6.05:1, above the 4.5:1 required for small text (WCAG 1.4.3). The blur only mixes these colors further, so it can't lower the contrast below the worst case.

**Outcome for all nine: passing manual check, not an issue.**

With the corrected sticky bar, these nine no longer appear: the phone scans at normal size now report **0 incomplete**.

## 4. Current axe results (corrected navigation)

There are now 18 scans: 8 pages × phone/desktop, the menu open, and **new:** the menu open at 200% text.

| Result | Count |
|---|---|
| Violations | **0** |
| Passing rules (summed over scans) | 570 |
| Incomplete | **1** |

**The one incomplete item:** `color-contrast` in the "menu open at 200% text" scan. axe reports "background color could not be determined because it is overlapped by another element" for six elements, all of which sit underneath the open More panel at that size:
- the date eyebrow;
- the page title;
- two Today-page texts;
- two tab labels.

**Manual check:**
- While the menu is open, those elements are covered by the panel on purpose. They are not meant to be read until the menu closes.
- With the menu closed, the same elements are scanned and pass in the other scans.
- The panel's own items (stone and bronze on graphite) pass automatically.

**Outcome: passing manual check, expected behavior of an open menu.**

## 5. Manual keyboard and visual checks (desktop browser, automated where noted)

| Check | Result |
|---|---|
| Visible focus indicator (bronze outline) on every link and button | Pass (screenshots and tests) |
| Logical tab order: skip link → wordmark → More → tabs (phone); skip link → wordmark → 8 sidebar links (desktop) | Pass (automated) |
| More menu: focus moves in; Escape closes and returns focus; Tab past the last item closes | Pass (automated) |
| Text resize 200% without loss of content or function (1.4.4) | Pass on the tested viewports (automated) |
| Reflow at 400% zoom, 320 CSS px (1.4.10) | Pass: no horizontal scroll; tabs readable (automated) |
| Target size at least 44×44 (above the 2.5.8 AA minimum of 24×24) | Pass (automated) |
| Reduced motion | Pass (automated) |
| Contrast of all text token pairs (unit test on `index.css`) | Pass: all text pairs at least 4.5:1, indicators at least 3:1 |

## 6. Remaining limitations

1. **No screen-reader pass on a real device yet** (VoiceOver or TalkBack). Accessible names and roles are checked by axe and tests only.
2. **Large text uses more of the screen.** At 200% text on a 390×844 phone the sticky header and the two-row tabs together take about a third of the height. On short screens the header scrolls away, but the tabs stay. Text above 200% hasn't been tested.
3. **OS-level text settings:**
   - Tests simulate larger text by enlarging the page's root font size, which matches how Android Chrome's text scaling works.
   - iOS Dynamic Type doesn't resize web text by default; iOS users enlarge text with Safari's page zoom instead, which is covered by the zoom tests.
   - Neither has been checked on a physical phone for the V2 shell.
4. **The More panel sits over content while open.** It covers what's beneath it, as menus do.
5. **Not covered by automation:**
   - WCAG criteria that depend on real content (forms, errors, timing, media) start to apply from M4 onward.
   - Each UI milestone must repeat this review.
