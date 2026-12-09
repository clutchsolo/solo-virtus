# M2b phone test procedure

_For the owner. Synthetic data only. Results count only when the owner reports them (AGENTS.md rule 13); Claude Code has not run these on a phone._

**What this checks:** the M2b Data screen on a real phone. That covers program import, V1 import, backup, restore, undo, duplicates, error messages and oversized-file refusal, using the **built** app served from this computer.

**What it does not check:** offline use. There is no service worker yet (that's M7), so nothing here says the app works offline.

## Safety rules (both phones)

- **Synthetic files only.** Never use the real V1 backup or anything from `Documents\solo-virtus-private\`.
- **Only the built app is served,** from a copy outside the repository. Never serve the repository root (no `python -m http.server` in the repo for this).
- **Production is untouched.** The test app has its own address, which is a different site from `clutchsolo.github.io`. Its data is completely separate, so V1.1 data can't be read or changed.
- No deployment, no router change, no paid service, no security protection turned off.

## Which phone

| Phone | Path | Status |
|---|---|---|
| **iPhone** (Safari) | The iPhone's own **Personal Hotspot** + HTTPS with a single-use test certificate | **Approved (AUTH-9) and run on 2026-12-09:** 15 of 15 passed, owner-reported (iPhone 15, iOS 27.2.1). Results are in HANDOFF. |
| **Android** (Chrome or Edge) | USB cable + `adb reverse` | Ready. Needs Android *platform-tools* (free, from Google), which the owner confirms first. |

## iPhone: why this method

Safari only gives the app the features it needs (Web Crypto, used for every checksum) on a **secure** page: HTTPS, or `localhost` on the phone itself. An iPhone has no `adb reverse`, so the page has to come over a network with HTTPS.

| Option | Verdict |
|---|---|
| **A. iPhone Personal Hotspot + single-use test certificate** | **Recommended.** The only devices on that network are the iPhone and this computer. Nothing goes on the internet; no account or new service is needed. |
| B. Home Wi-Fi + the same certificate | Not recommended on a shared Wi-Fi (apartment building, dorm, café): other people would be on the same network, and such networks often block device-to-device traffic anyway. |
| C. Tailscale (free private network) | A workable fallback, but it's a new external account plus VPN apps on both devices, and the computer's name would appear in public certificate logs. Separate approval needed. |
| D. Public tunnels (ngrok, Cloudflare) or a test deploy | Rejected: they put the app on the public internet. |

### What changes, and how each is undone

| Change | Where | Why | Undone by |
|---|---|---|---|
| Computer joins the iPhone's **Personal Hotspot** | Windows Wi-Fi | A two-device private network | Reconnect to the usual Wi-Fi. Note: while connected, the computer's own internet traffic (for example Windows Update) uses the phone's mobile data. The test files and app travel only between the two devices. |
| **Two temporary firewall rules:** Node.js only, Wi-Fi adapter only, computer's hotspot address only, from the iPhone's address only; port 8080 (certificate handover, removed straight after) and port 8443 (test server) | Windows Firewall (admin) | Lets the phone reach the test server and nothing else | `Remove-NetFirewallRule` (steps 8.7 and cleanup) |
| **Turn off two existing rules** named "Node.js JavaScript Runtime" | Windows Firewall (admin) | **Found during this check:** they already allow Node.js to accept connections from *anyone* on *any* port on public networks (probably from an earlier Windows prompt). Nothing in this project needs them, because dev servers listen only on `127.0.0.1`. | Recommended to leave them off. `Enable-NetFirewallRule` restores them if wanted. |
| **Test certificate authority** installed and trusted on the iPhone | iPhone Settings | Makes Safari accept the test server as secure without bypassing any warning | Delete the profile (cleanup step) |
| Safari downloads saved **On My iPhone** | iPhone Settings → Apps → Safari → Downloads | Keeps test files and backups off iCloud | Set it back to your previous choice |

**Why the test certificate is safe to trust temporarily:**
- It is valid for **7 days** and only for **one address** (the computer's hotspot address). That limit is written into the certificate as a "name constraint".
- Its private key file is **deleted** (an ordinary file deletion, not guaranteed secure erasure) as soon as the server certificate is made, so the helper keeps no way to sign anything else with it.
- Only the public certificate goes to the phone. You check its fingerprint on the iPhone against the one printed on the computer before trusting it.
- **[UNVERIFIED]** whether iOS enforces the name constraint. The deleted key is the main protection either way.

**The test server** (`app/scripts/phone-test.mjs`, Node only, no new software):
- serves only `site\` (a copy of `app\dist`) and `fixtures\` from a folder outside the repository;
- listens on the hotspot address only, never on "all networks";
- answers only the iPhone's address;
- allows read requests only, refuses `..` paths, sends `no-store`;
- stops by itself after 2 hours (`--minutes`, at most 240).

It was checked on `127.0.0.1` with the same certificate type: app, assets and test files load; seven path-escape attempts got 404; POST got 405; other addresses were refused; the unsigned connection was rejected; it stopped on time. It was then **used with Safari** on an iPhone in the AUTH-9 acceptance run (2026-12-09).

**Before the next use** (AUTH-10 PH-1, PH-2, PH-4):
- make sure a failed certificate step also removes the temporary signing key;
- harden the outside-repository folder check against symbolic links and junctions;
- reword the helper's "key deleted" message as an ordinary file deletion.

## iPhone setup (only after the owner approves)

All commands run in PowerShell. `$T` is the test folder; it's outside the repository and the helper refuses any folder inside it.

1. **On this computer, still on your normal Wi-Fi:** build the app and create the synthetic files (about 200 MB):
   ```
   cd $env:USERPROFILE\Documents\solo-virtus\app
   $T = "$env:LOCALAPPDATA\sv-phone-test"
   npm run build
   node scripts/phone-test.mjs prepare --dir $T
   $env:SV_PHONE_FIXTURES = "$T\fixtures"; npx vitest run src/test/phoneFixtures.test.ts; Remove-Item Env:SV_PHONE_FIXTURES
   ```
2. **iPhone:**
   - Settings → Apps → Safari → Downloads → **On My iPhone**.
   - Settings → **Personal Hotspot** → turn on *Allow Others to Join*, and also *Maximize Compatibility* if the computer can't see the hotspot.
3. **Computer:** join the iPhone's hotspot in the Wi-Fi menu. If Windows asks whether this computer should be discoverable, answer **No** (that keeps the network "Public").
4. **Find both addresses:** run `ipconfig`. Under *Wireless LAN adapter Wi-Fi*, the computer's address is next to **IPv4 Address** (usually `172.20.10.2`); the iPhone's is **Default Gateway** (usually `172.20.10.1`). Then:
   ```
   $PC = "172.20.10.2"     # replace with your IPv4 Address
   $PHONE = "172.20.10.1"  # replace with your Default Gateway
   ```
5. **Make the certificates:**
   ```
   node scripts/phone-test.mjs cert --dir $T --ip $PC
   ```
   Write down the **fingerprint** it prints.
6. **Check that only the iPhone is on the hotspot.**
   - On the iPhone, the Personal Hotspot screen must show exactly **1 connection**.
   - On the computer, `Get-NetNeighbor -InterfaceAlias "Wi-Fi" -AddressFamily IPv4 | Where-Object State -ne Unreachable` must list only the iPhone's address (plus broadcast/multicast entries such as `.15`, `224.x`, `239.x` and `255.255.255.255`).
7. **Firewall (administrator PowerShell):** right-click PowerShell → *Run as administrator*, then set `$PC` and `$PHONE` again.
   1. **Check the existing broad rules** before turning them off:
      ```
      Get-NetFirewallRule -DisplayName "Node.js JavaScript Runtime" | ForEach-Object { [pscustomobject]@{Name=$_.Name; Action=$_.Action; Profile=$_.Profile; Program=($_|Get-NetFirewallApplicationFilter).Program; Port=($_|Get-NetFirewallPortFilter).LocalPort; Remote=($_|Get-NetFirewallAddressFilter).RemoteAddress} } | Format-List
      ```
      Turn them off only if each rule is *Allow* for `node.exe` with Port and Remote both `Any`:
      ```
      Get-NetFirewallRule -DisplayName "Node.js JavaScript Runtime" | Disable-NetFirewallRule
      ```
   2. **Two narrow rules,** each limited to the Node.js program, the Wi-Fi adapter, the computer's address and the iPhone's address:
      ```
      $common = @{ Direction='Inbound'; Action='Allow'; Protocol='TCP'; Program='C:\Program Files\nodejs\node.exe'; InterfaceAlias='Wi-Fi'; LocalAddress=$PC; RemoteAddress=$PHONE; Profile='Any' }
      New-NetFirewallRule -DisplayName "SV phone test CA (temporary)" -LocalPort 8080 @common
      New-NetFirewallRule -DisplayName "SV phone test (temporary)" -LocalPort 8443 @common
      ```
      - **Port 8080** exists only to hand over the public certificate. It has to be plain HTTP, because the iPhone can't trust HTTPS before it has that certificate. It is removed right after the handover (step 8.7).
      - **Port 8443** is the HTTPS test server.
   If a *Windows Security Alert* about Node.js appears at any point, **stop and tell Claude Code**. Don't click either button, because Cancel creates a block rule.
8. **Install the certificate on the iPhone:**
   1. On the computer, run `node scripts/phone-test.mjs ca --dir $T --ip $PC --client $PHONE`. It serves only the public certificate, once, then stops by itself (after 10 minutes at most). It refuses to start if the signing key still exists.
   2. In Safari on the iPhone, open `http://<PC address>:8080/ca.crt`, then tap **Allow**.
   3. Settings → General → **VPN & Device Management** → *SOLO Virtus phone test CA (temporary)*.
   4. Tap *More Details* → the certificate. Check that **SHA-256** matches the fingerprint from step 5. If it doesn't, stop.
   5. Go back, tap **Install** and enter your passcode.
   6. Settings → General → About → **Certificate Trust Settings** → turn on full trust for *SOLO Virtus phone test CA (temporary)*.
   7. **Close port 8080** in the administrator PowerShell: `Remove-NetFirewallRule -DisplayName "SV phone test CA (temporary)"`. The certificate server has already stopped by itself.
9. **Start the test server:**
   ```
   node scripts/phone-test.mjs serve --dir $T --ip $PC --client $PHONE
   ```
10. **Safari on the iPhone:**
   1. Open `https://<PC address>:8443/fixtures/` and download the seven files **one at a time**: wait for each download to finish before tapping the next. They go to Files → On My iPhone → Downloads.
   2. **Check the sizes** (press and hold → Get Info; iOS counts 1 MB = 1,000,000 bytes): `4-v1-three-years-50-photos.json` **41.7 MB**, `6-too-big-backup.zip` **105.9 MB**, `7-too-big-v1.json` **53.5 MB**. A smaller size means an incomplete download: delete it and download it again. In the 2026-12-09 run, the first copy of file 4 arrived 47,735 bytes short, and the app correctly refused it as invalid JSON.
   3. Then open `https://<PC address>:8443/#/settings`. There must be **no** certificate warning. If there is one, stop; never tap through it.

## Android setup

1. Create the files outside the repository (as in iPhone step 1, using any outside folder).
2. Copy them over USB: `adb push "<folder>\fixtures" /sdcard/Download/sv-phone-test`.
3. In `app\`: `npm run build`, then `npm run preview`. It serves `app/dist` on `127.0.0.1:4173` only.
4. Plug in the phone, accept the debugging prompt, then run `adb reverse tcp:4173 tcp:4173`.
5. Open `http://localhost:4173/#/settings`. This counts as a secure page, so no certificate is needed.

## The 15 tests

Record **pass/fail** for each test, plus the phone model and iOS/browser version. "The test address" is `https://<PC address>:8443` on iPhone and `http://localhost:4173` on Android. After each restore or undo, open **Today**, then come back to **Settings**: everything should still be there.

| # | Area | Steps | Expected |
|---|---|---|---|
| 1 | Navigation | Tap all five tabs and the More menu (Coach, Schedule, Settings). | Every page opens; nothing overlaps or is cut off. |
| 2 | Program import | *Import program* → `1-program.json` → Preview → Import. | Preview shows counts, then "imported". |
| 3 | Persistence | Close the browser completely (iPhone: swipe Safari away in the app switcher), reopen the test address `/#/settings`. | The program is still listed; the storage line says local data exists. |
| 4 | Migration | *Import a V1 backup* → `2-v1-small.json` → Preview → Import. | Preview lists records by type; then "Imported N records". |
| 5 | Duplicates | Import `2-v1-small.json` again. | "already here", and the button says *Nothing to import*. |
| 6 | Three years | Import `3-v1-three-years.json`, then `4-v1-three-years-50-photos.json`. Note roughly how long each takes. | Both finish; the progress steps advance; the phone stays responsive. |
| 7 | Download | *Export backup*. | A `solo-virtus-backup-YYYY-MM-DD.zip` file is saved (check Downloads and note its size). No "incomplete" warning. |
| 8 | Restore (Merge) | Restore the file from step 7 with *Merge*. | The preview says "already here" for almost everything, then "Restore complete (merge)". |
| 9 | Deleted stay deleted | Undo the V1 import of `2-v1-small.json` (*Undo…* next to it). Then restore the step 7 backup again (Merge). | The preview says some records "were deleted on this device; they stay deleted"; after restoring they are still gone. Previewing `2-v1-small.json` again then shows *Nothing to import*: an import never brings back deleted records either. |
| 10 | Restore into empty storage | Clear this site's data. iPhone: Settings → Apps → Safari → Advanced → Website Data → find the PC address → delete. Android: site settings for `localhost` → clear. Reopen Settings, restore the step 7 file and tick the "another profile" box. | Restore completes; records, photos and the program are back. |
| 11 | Undo restore | *Undo…* next to that restore → *Undo restore*. | "Restore undone". *Download redo copy* appears and works. |
| 12 | Error message | Restore `5-not-a-backup.zip`. | A clear message that it's not a ZIP backup; nothing changed. |
| 13 | Oversized backup | Restore `6-too-big-backup.zip`. | Almost instantly: "…101.0 MB, above the supported 100 MB. Nothing was changed and your data is still here." |
| 14 | Oversized V1 | Import `7-too-big-v1.json`. | "…51.0 MB, above the supported 50 MB…". |
| 15 | Data still accessible | After 13 and 14: *Export backup* again, then open Today and Settings. | Export works and all data is still there; the page didn't freeze or reload. |

**Optional, two tabs:** open the same address in a second tab and repeat test 11 in both tabs at once. One tab should finish; the other should explain that another tab changed it.

## Cleanup

### iPhone

1. **Delete the site data:** Settings → Apps → Safari → Advanced → Website Data → the PC address.
2. **Delete the test files:** Files → On My iPhone → Downloads → the seven test files and the downloaded backups.
3. **Remove the certificate:** Settings → General → VPN & Device Management → the test CA → **Remove Profile**. This also removes its trust setting.
4. **Check:** Settings → General → About → Certificate Trust Settings no longer lists the test CA.
5. **Restore settings:** set Safari Downloads back to your previous choice; turn Personal Hotspot off once the computer is back on its usual network.

⚠️ In Website Data, delete **only** the test address. *Remove All Website Data* would also erase the real V1.1 data on `clutchsolo.github.io`.

### Computer

1. Stop the server with Ctrl+C. It also stops by itself.
2. In an **administrator** PowerShell, run `Remove-NetFirewallRule -DisplayName "SV phone test*"` (removes both test rules if either remains).
   - Leaving the two "Node.js JavaScript Runtime" rules off is recommended.
   - To restore them instead: `Get-NetFirewallRule -DisplayName "Node.js JavaScript Runtime" | Enable-NetFirewallRule`.
3. Rejoin your usual Wi-Fi.
4. Delete the test folder (app copy, synthetic files, certificates and test key): `Remove-Item -Recurse -Force "$env:LOCALAPPDATA\sv-phone-test"`.
5. **Verify** that nothing temporary remains: `Get-NetFirewallRule -DisplayName "SV phone test*"` finds nothing; `Get-NetTCPConnection -State Listen -LocalPort 8080,8443` finds nothing; `Test-Path "$env:LOCALAPPDATA\sv-phone-test"` is `False`.

### Android

1. Clear the site data for `localhost` and delete `Download/sv-phone-test` and the backups.
2. On the computer: `adb reverse --remove-all`, stop `npm run preview`, and delete the fixture folder.
3. Optionally turn USB debugging off again.

## Limitations

- **Owner-reported.** Claude Code saw the server's request log and the owner's reports, not the phone screen.
- **One device.** Only one iPhone and iOS version (2026-12-09), and that's not an Android result.
- **No offline, installed-app or memory measurement.** Timings are the owner's rough estimates.
- **Name constraint [UNVERIFIED].** Whether iOS enforces the certificate's single-address limit isn't confirmed; deleting the signing key is the protection relied on.
- **Temporary method.** This procedure is only for testing on a phone. It is not a deployment or hosting method.
