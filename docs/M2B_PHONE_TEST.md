# M2b phone test procedure

_For the owner. Synthetic data only. Results count only when the owner reports them (AGENTS.md rule 13); Claude Code has not run these on a phone._

**What this checks:** the M2b Data screen on a real phone. That covers program import, V1 import, backup, restore, undo, duplicates, error messages and oversized-file refusal, using the **built** app served from this computer.

**What it does not check:** offline use. There is no service worker yet (that's M7), so nothing here says the app works offline.

## Safety rules

- **Synthetic files only.** Never use the real V1 backup or anything from `Documents\solo-virtus-private\`.
- **Nothing is exposed on the network.** The app is served only on `127.0.0.1` (this computer). The phone reaches it through the USB cable (`adb reverse`), never over Wi-Fi or the LAN. Never serve the repository root (no `python -m http.server` in the repo for this). `npm run preview` serves only the built `app/dist` folder.
- **Production is untouched.** The test app runs at `http://localhost:4173` on the phone. That's a different site from `clutchsolo.github.io`, so its data is completely separate from V1.1 and V1.1 data can't be read or changed.
- **Secure context.** Browsers treat `http://localhost` as secure, so the storage and download features behave as they would over HTTPS. No certificate or network change is needed.
- No deployment, no router or firewall change, no new paid service.

## Which phone

| Phone | Path | Status |
|---|---|---|
| **Android** (Chrome or Edge) | USB cable + `adb reverse` | **Ready.** Needs Android *platform-tools* (free, from Google) on this computer and *USB debugging* turned on in the phone's Developer options. Installing platform-tools is a new local tool, so the owner confirms it first. |
| **iPhone** (Safari) | Has no `adb reverse` equivalent. It would need HTTPS on the local network (a local certificate) or a tunnel. | **[OPEN] Needs separate owner approval.** Both options change network exposure. Not set up. |

## Setup (Android)

1. **Create the synthetic files outside the repository.** The generator refuses folders inside the repo. In PowerShell, from `app\`:
   ```
   $env:SV_PHONE_FIXTURES = "$env:USERPROFILE\Desktop\sv-phone-test"
   npx vitest run src/test/phoneFixtures.test.ts
   Remove-Item Env:SV_PHONE_FIXTURES
   ```
   It writes seven files (about 200 MB in total):

   | File | Size | Used for |
   |---|---|---|
   | `1-program.json` | 16 KB | program import |
   | `2-v1-small.json` | 0.6 MB | migration, duplicates |
   | `3-v1-three-years.json` | 0.7 MB | three years of records |
   | `4-v1-three-years-50-photos.json` | 42 MB | three years plus 50 photos |
   | `5-not-a-backup.zip` | 21 B | error message |
   | `6-too-big-backup.zip` | 101 MB | oversized backup refused |
   | `7-too-big-v1.json` | 51 MB | oversized V1 file refused |

2. **Copy them to the phone** over USB: `adb push "$env:USERPROFILE\Desktop\sv-phone-test" /sdcard/Download/sv-phone-test`
3. **Build and serve the app** on this computer only: in `app\`, run `npm run build`, then `npm run preview`. It prints `http://127.0.0.1:4173/`; leave it running.
4. **Connect the phone:** plug in the USB cable, accept the debugging prompt on the phone, then run `adb reverse tcp:4173 tcp:4173`.
5. On the phone, open **`http://localhost:4173/#/settings`**.

## Tests

Record **pass/fail** for each test, the phone model and the browser version. After each restore or undo, open **Today**, then come back to **Settings**: everything should still be there.

| # | Area | Steps | Expected |
|---|---|---|---|
| 1 | Navigation | Tap all five tabs and the More menu (Coach, Schedule, Settings). | Every page opens; nothing overlaps or is cut off. |
| 2 | Program import | *Import program* → `1-program.json` → Preview → Import. | Preview shows counts, then "imported". |
| 3 | Persistence | Close the browser completely, reopen `http://localhost:4173/#/settings`. | The program is still listed; the storage line says local data exists. |
| 4 | Migration | *Import a V1 backup* → `2-v1-small.json` → Preview → Import. | Preview lists records by type; then "Imported N records". |
| 5 | Duplicates | Import `2-v1-small.json` again. | "already here", and the button says *Nothing to import*. |
| 6 | Three years | Import `3-v1-three-years.json`, then `4-v1-three-years-50-photos.json`. Note roughly how long each takes. | Both finish; the progress steps advance; the phone stays responsive. |
| 7 | Download | *Export backup*. | A `solo-virtus-backup-YYYY-MM-DD.zip` file is saved (check the Downloads folder and note its size). No "incomplete" warning. |
| 8 | Restore (Merge) | Restore the file from step 7 with *Merge*. | The preview says "already here" for almost everything, then "Restore complete (merge)". |
| 9 | Deleted stay deleted | Undo the V1 import of `2-v1-small.json` (*Undo…* next to it). Then restore the step 7 backup again (Merge). | The preview says some records "were deleted on this device; they stay deleted"; after restoring they are still gone. |
| 10 | Restore into empty storage | Browser site settings for `localhost` → clear its data. Reopen Settings, restore the step 7 file, and tick the "another profile" box. | Restore completes; records, photos and the program are back. |
| 11 | Undo restore | *Undo…* next to that restore → *Undo restore*. | "Restore undone". *Download redo copy* appears and works. |
| 12 | Error message | Restore `5-not-a-backup.zip`. | A clear message that it's not a ZIP backup; nothing changed. |
| 13 | Oversized backup | Restore `6-too-big-backup.zip`. | Almost instantly: "…101.0 MB, above the supported 100 MB. Nothing was changed and your data is still here." |
| 14 | Oversized V1 | Import `7-too-big-v1.json`. | "…51.0 MB, above the supported 50 MB…". |
| 15 | Data still accessible | After 13 and 14: *Export backup* again, then open Today and Settings. | Export works and all data is still there; the page didn't freeze or reload. |

**Optional (Chrome/Edge only), two tabs:** in a second tab, open the same address and repeat test 11 in both tabs at once. One tab should finish and the other should explain that another tab changed it.

## Cleanup

1. On the phone: browser site settings for `localhost` → clear its data. Delete `Download/sv-phone-test` and the downloaded backup files.
2. On this computer: `adb reverse --remove-all`. Stop `npm run preview` (Ctrl+C). Delete `Desktop\sv-phone-test`.
3. Optionally turn USB debugging off again on the phone.
