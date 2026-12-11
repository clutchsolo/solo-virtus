# M3b iPhone test (P1–P5)

Owner-run, guided step by step by Claude Code. It reuses the **iPhone method of `M2B_PHONE_TEST.md`** (Personal Hotspot, single-use test certificate, narrow firewall rules, test server `app/scripts/phone-test.mjs`), with its safety rules and cleanup. PH-1, PH-2 and PH-4 are done, so the helper may be reused (OB-6).

## Differences from the M2b run

| Item | M3b |
|---|---|
| App copy | Built with the **development** sign-in configuration: `npx vite build --mode development`, then `prepare` copies it to `%LOCALAPPDATA%\sv-phone-test\site`. Its CSP is the strict build policy: `connect-src 'self'` and the one development project origin. It contains only the public publishable key; the scan finds no secret key, JWT or service-role pattern. `app/dist` is rebuilt normally afterwards. |
| Test files | **None.** The 200 MB fixtures aren't needed (no `phoneFixtures` step). |
| Internet | The iPhone reaches the development project over its own mobile data while it hosts the hotspot. The app files still come only from the computer. |
| Recovery redirect | **Temporary:** `https://<computer hotspot address>:8443/` is added to Supabase → Authentication → URL Configuration → **Redirect URLs** for P2, and **removed in cleanup**. |
| Email limit | P2 sends one reset email. It must be at least an hour after the D5 emails (2 per hour). |
| Accounts | Synthetic A, Synthetic B (passwords from the password manager, typed only on the phone) and the owner's own address for P2. |

## Tests

| # | Steps on the iPhone (Safari) | Expected |
|---|---|---|
| P1 | Sign in as Synthetic A; link "This device"; close Safari completely (swipe it away), reopen it, open the test address | Still signed in; the profile opens |
| P2 | Sign out; request a reset for the owner's address; open the email link **in Safari** on the iPhone; set a new password; sign in with it, then sign out and sign in as A | Address bar shows no code; "Set a new password"; the new password works; A's profile opens again |
| P3 | With the app open, turn on **Airplane Mode**; move between pages and back to Settings (no reload) | The linked profile opens offline; sign-in says it needs a connection |
| P4 | Still in Airplane Mode: sign out. Then Airplane Mode off, the computer back on the hotspot, Safari closed and reopened, the test address opened | Locked at once ("server couldn't be reached"); still locked after reopening; signing in as A unlocks |
| P5 | Sign out; sign in as Synthetic B | Locked: "Another account is signed in on this device" |

**Limitation:** the app has no offline cache yet (no service worker), so a page *reload* without a connection can't load the app at all. P3 therefore tests offline access inside the already-open app, which is what A36 governs.

## Cleanup (in addition to `M2B_PHONE_TEST.md` → Cleanup)

- Supabase → Authentication → URL Configuration → Redirect URLs: **remove** `https://<computer hotspot address>:8443/`.
- Safari Website Data: delete **only** the test address (never "Remove All").
