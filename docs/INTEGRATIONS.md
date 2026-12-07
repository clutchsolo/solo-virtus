# Integrations and External Services

Free-first. **No paid service or upgrade without explicit owner approval.** Every integration keeps a manual fallback.

Labels: **[VERIFIED-OFFICIAL]** = confirmed on the provider's own documentation on the date shown. **[REPORTED]** = third-party or forum report. **[UNVERIFIED]** = not yet checked.

## Supabase (D13)
- **Project.** The owner created a project named `solo-virtus`. It is configured **only after M3 acceptance tests pass and the owner approves**. No duplicate production project.
- **Free plan (official pricing page, checked 2026-12-07)** **[VERIFIED-OFFICIAL]**, to be re-checked before production configuration:

  | Item | Limit |
  |---|---|
  | Database | 500 MB |
  | File storage | 1 GB |
  | Egress | 5 GB |
  | Monthly active users | 50,000 |
  | Active free projects | 2 |
  | Edge Function invocations | 500,000/month (billing docs) |

- **Pausing.** Free projects pause after about a week of low activity; the restore window is 90 days **[VERIFIED-OFFICIAL: Supabase "Project pausing" docs]**.
  - Local-first means the app keeps working while paused; sync resumes after restore.
  - Single-user data volume is far below these limits.
- **Development (D12).** Local stack: Supabase CLI + Docker. If that's impractical, a separate free dev project with synthetic data only. That would be the second active free project.
- **Keys.** Only the public anon key goes in the client, and it is safe only with RLS everywhere. The service-role key never appears in the client, the repo, CI logs or build artifacts.

## Garmin (D18) — V1.3
- **Owner observation:** a "Personal API Key" option appears in their Garmin account settings.
- **[VERIFIED-OFFICIAL: Garmin Personal API FAQ, developer.garmin.com]:**
  - The Personal API gives an individual access to **their own** data with a self-generated key.
  - Keys expire after a chosen period (30 days, 90 days, 180 days or 1 year).
  - The key is exchanged for an OAuth2 token at a token endpoint; it can't be used directly.
- **[REPORTED]** Activity data (JSON/FIT) and health data (JSON), pull-only. A forum user reported a request limit of `100` with an unknown time window. **Neither is official.**
- **[UNVERIFIED]** Exact endpoints and which metrics exist (sleep, readiness, HRV, body battery, load), historical depth, rate limits, terms of use, cost.
- **Before any implementation:** review the official Personal API documentation and terms, then record the verified endpoints and metrics here.
- **Rules:**
  - No key is generated until a secure server-side integration exists and the owner approves.
  - The key and tokens live only in server-side secret storage (Edge Function secrets).
  - Scheduled and on-open pulls are throttled, use idempotent external ids and record provenance.
  - Manual entry is the permanent fallback. No metric is ever fabricated.

## Food data (D11) — V1.4
- **Candidates:** USDA FoodData Central (search; believed public domain with a free API key) **[UNVERIFIED]**; Open Food Facts (barcodes; ODbL database licence with attribution and share-alike terms) **[UNVERIFIED for this use]**.
- **Barcode scanning:** the `BarcodeDetector` API isn't available in all browsers (iOS Safari believed unsupported) **[UNVERIFIED]**, so a JS decoder may be needed.
- Terms, attribution, licensing, API limits and cost are verified before integration. Manual entry is permanent.

## Calendar (S3)
`.ics` **export only**. No external calendar sync and no calendar permissions. Stable UIDs, and no private details by default.

## Coaching (C3)
Manual export with a privacy preview, plus structured JSON proposal import (`COACHING_ENGINE.md` §6). There's no automatic access from GitHub and no direct AI connection. A native AI API is a separate cost and would be V2.0 with approval, through a backend only.

## PWA and notifications
- **Install:** Android Chrome and iOS Safari ("Add to Home Screen") **[UNVERIFIED on the owner's phone]**.
- **Web push on iOS** requires an installed home-screen app (iOS 16.4+) and a push sender, i.e. a server function **[UNVERIFIED]**. Notifications are optional, and exact background timer alerts aren't promised.
- **Storage persistence:** WebKit may evict script-written storage for sites not used for about 7 days unless the site is installed to the Home Screen **[UNVERIFIED for the current iOS]**. Recommendation: install the app and keep exporting backups.

## Fonts and artwork
- **Cinzel, Cormorant Garamond, Inter:** believed SIL Open Font License **[UNVERIFIED]**. Licence files are verified and committed before the fonts are self-hosted (M1).
- **Artwork:** old engravings may be public domain, but each source scan's terms must be checked. Final assets are supplied or approved separately (A9).

## Development tooling (checked 2026-12-07 on the owner's PC)

| Tool | State |
|---|---|
| Git 2.56, GitHub CLI 2.106, Python 3.12 + Playwright (Edge) | Installed |
| Node.js / npm | **Not installed** (owner installs Node LTS) |
| Docker / WSL | **Not installed** |

- **The PC is Windows 11 Home on ARM64** (Snapdragon X), with 15.6 GB RAM and a hypervisor present.
- **Docker Desktop for Windows on Arm** is listed by Docker as **Early Access** and needs WSL 2 **[VERIFIED-OFFICIAL: docs.docker.com install page]**.
- Supabase local images on Windows ARM64 **[UNVERIFIED]**.
- Assessment is in `HANDOFF.md`. Nothing is installed automatically.
