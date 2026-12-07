# M1 Proposal — Foundation Shell and Design System

**Status: authorized (AUTH-2, 2026-12-07) and implemented on `feat/v1.2-m1-foundation`; PR open for review, not merged.** Decisions Q2–Q4 are resolved as D22–D24. Results are recorded in `HANDOFF.md`.

## 1. Goal
An empty but production-quality V2 shell. It contains:
- the design tokens, typography and icons;
- the eight pages with approved navigation on phone and desktop;
- clear "not yet available" states.

It also includes the tooling and CI that every later milestone relies on. M1 has no data, no accounts, no network services and no deployment.

## 2. Requirement IDs covered
- Spec §2: tokens, fonts, layout, touch targets, safe areas, accessibility, the Double Flow icon, and the reduced-motion part of appearance preferences.
- §3 navigation; **D2**, **D20**, **A9**.
- Spec §8 accessibility, layout and performance budget.
- §5: isolated app directory, dev server on loopback, no hard-coded owner data.

Every other page requirement shows only a shell (title, artwork slot left empty, "Coming in a later milestone").

## 3. Out of scope (deferred)
Data storage, the V1 import, auth, sync, the service worker/PWA, artwork files (until supplied), real page content, settings persistence (only the reduced-motion OS preference is honored), and any deployment, including the preview.

## 4. Prerequisites
1. Node.js LTS installed by the owner. Then verify with `node -v` and `npm -v`. On ARM64 Windows, the official ARM64 installer is used.
2. Answers to **Q2** (breakpoint), **Q3** (CI workflow) and **Q4** (secret scanning), below.
3. Font licence verification (done at the start of M1; if a font fails, stop and report).

## 5. Proposed implementation steps
1. Branch `feat/v1.2-m1-foundation` from `main`.
2. Scaffold `app/` with Vite + React + TypeScript (strict) + Tailwind.
   - Pin exact dependency versions that are at least two weeks old; commit `package-lock.json`.
   - `vite.config.ts`: `server.host = '127.0.0.1'`, `base` set for the future Pages path, hash routing.
3. **Tokens:** Tailwind theme from `DESIGN_SYSTEM.md` §2 (colors, spacing, radii, calendar categories) plus CSS variables. Tabular numerals utility.
4. **Fonts:** self-host woff2 subsets of Cinzel, Cormorant Garamond and Inter (with the licence files) in `app/public/fonts/`, with system fallbacks and no runtime Google requests.
5. **Icons:** `lucide-react` + `ui/icons/DoubleFlowIcon.tsx`, using the exact path and attributes, `currentColor` and Lucide-compatible sizing.
6. **Shell:**
   - `AppLayout` with a safe-area-aware header (wordmark + menu: Coach, Schedule, Settings).
   - A mobile bottom tab bar (Today, Train, Fuel, Recover, Progress).
   - A desktop sidebar with all eight pages from the breakpoint up (Q2).
   - A skip link, focus management on route change, and `aria-current`.
7. **Pages:** eight route components with a title and a "Not yet available — arrives in M#" state. Today shows the time-window greeting (A11) **with no name**, because no profile exists yet.
8. **Quality tooling:**
   - ESLint (TypeScript + React hooks + jsx-a11y) and Prettier.
   - Vitest: token contrast test (WCAG AA for the defined text/background pairs), `DoubleFlowIcon` attribute test, greeting time-window test.
   - Playwright (Node, `channel: 'msedge'`): layout at 320/390/768/1024/1440 px, navigation, keyboard, touch target size, reduced motion, axe-core scan, and a check for no requests to non-local origins.
   - A bundle-size check script (fails above 250 KB compressed initial JS).
   - npm scripts: `dev`, `build`, `test`, `test:e2e`, `lint`, `typecheck`, `size`.
9. **CI (if Q3 approved):** `.github/workflows/ci.yml` on pull requests runs install, lint, typecheck, unit tests, build, size, e2e, and the existing Python V1 suite. No deploy job.
10. **Docs:** update `CLAUDE.md`/`AGENTS.md` with the V2 commands; record the milestone in `HANDOFF.md` and `CHANGELOG.md`.
11. **Privacy review** of the full diff (no personal data, no mockup, no keys), then push the branch and open a PR. **Do not merge without approval.**

## 6. Acceptance criteria
- [ ] `npm run build`, `lint`, `typecheck`, `test` and `test:e2e` pass locally (and in CI if approved).
- [ ] Mobile: five bottom tabs plus a header menu with Coach, Schedule and Settings. Desktop: an eight-item sidebar. Every page is reachable by keyboard and touch.
- [ ] No horizontal scroll at 320/390/768/1024/1440 px. Safe-area padding is applied.
- [ ] Interactive targets ≥ 44×44 CSS px.
- [ ] Text/background token pairs pass WCAG AA (automated).
- [ ] Axe: zero serious or critical violations on all eight pages.
- [ ] `prefers-reduced-motion` disables transitions.
- [ ] `DoubleFlowIcon` renders exactly the approved path and attributes and inherits color. No wheelchair icon is used anywhere.
- [ ] Fonts load from the app origin only, with licence files present. No third-party network requests.
- [ ] Initial JS ≤ 250 KB compressed (the measured value is reported).
- [ ] V1 untouched: `index.html` hash unchanged; the Python suite still passes 38/38.
- [ ] No owner data, artwork or mockup in the diff. The secret/PII scan is clean.
- [ ] Screenshots (phone + desktop, synthetic) attached to the PR.

## 7. Limitations after M1
- There is no data or functionality. Pages are placeholders.
- No artwork.
- Not installable or offline yet (M7).
- The shell is not deployed anywhere: it is reviewed from screenshots and a local run (`npm run dev` on 127.0.0.1).

## 8. Privacy review plan
- Diff scan for names, targets, dates, emails, keys and image or JSON files.
- Confirm `private/`, the spec folder and the backups are ignored.

## 9. Rollback
M1 adds only the `app/` folder, an optional CI workflow and docs. Production (V1.1 at the repo root) is unaffected. Rollback = close the PR or revert it.

## 10. Decisions needed before M1
- **Q2:** breakpoint for sidebar vs bottom tabs (proposed: 1024 px).
- **Q3:** add the PR-only CI workflow. GitHub Actions is free for public repositories **[UNVERIFIED — check the current GitHub docs before relying on it]**.
- **Q4:** turn on GitHub secret scanning and push protection (a repository setting, free for public repos **[UNVERIFIED]**).
- React major version: the current stable release at install time (proposed).
- Owner confirmation that Node LTS is installed.
