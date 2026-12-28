# GW Reforged Tool — Real-Electron E2E / Acceptance suite (v1.0.0)

Black-box acceptance tests that drive the **built Electron app** (`out/main/index.js`) with
`playwright-core`'s `_electron` launcher. No test-runner dependency, no browser preview bridge, no mocked
backend: every flow runs the real main process, preload and React renderer. ReforgedBridge is the only
live API (modes `bridge` / `off`); the removed external provider does not exist anywhere in the suite.

## Run

```powershell
npm run build                 # always test the fresh build (out/)
node tests/e2e/run-all.mjs    # all 12 flows sequentially (~9–11 min), writes docs/qa/last-run.json
node tests/e2e/run-all.mjs --only=03,04          # selected flows
node tests/e2e/run-all.mjs --skip=09,11          # skip screenshot / updater flows
node tests/e2e/03-builds.mjs  # any flow can also run standalone
node tests/e2e/10-bridge-api.mjs     # ReforgedBridge flow with native/dist/win-x86/refbridge-mock.exe (~2 min)
node tests/e2e/11-updater.mjs        # Auto-Updater flow against a local mock update server (~50 s)
node tests/e2e/12-v100-features.mjs  # v1.0.0 feature pass with seeded temp fixtures (~1.5 min)
```

Exit code is `0` only when every executed step passed (currently 12 flows / 110 steps). The screenshot
flow writes to `docs/screenshots/electron/`; flow 10 writes its bridge acceptance set to
`docs/screenshots/electron-bridge/`; flows 10 + 11 write the v1.0 evidence set (Kompass
char-switch/inventory/confirm dialog, Settings → Updates states) to `docs/screenshots/electron-v10/`.
The curated public release sets for GitHub/README are written to **`docs/screenshots/v1.0.0/de/`** and
**`docs/screenshots/v1.0.0/en/`** with identical filenames:
`01-dashboard-dark-1440x900.png`, `02-mods-dark-1440x900.png`, `03-trade-feed-dark-1440x900.png`,
`04-trade-alerts-dark-1440x900.png`, `05-builds-editor-dark-1440x900.png`, `06-events-dark-1440x900.png`,
`07-wiki-dark-1440x900.png`, `08-settings-dark-1440x900.png`, `09-dashboard-light-1440x900.png`
(flow 09: DE set copied from the verified dark/light captures, EN set captured live after switching the
sidebar language dropdown to English) and `10-kompass-bridge-dark-1440x900.png` (flow 10: connected
ReforgedBridge via `refbridge-mock.exe`, captured in DE and EN). Existing `docs/screenshots/electron*`
outputs are kept untouched.

## Isolation & safety

Each flow launches Electron with a **fresh temp userData directory** and never touches the real profile
or the real game install:

| Env | Value in tests | Effect |
|---|---|---|
| `GW_REFORGED_USER_DATA` | fresh `%TEMP%\gwrt-e2e-<tag>-xxxx\userData` per flow/profile | all config, builds, logs, tools, backups stay in temp |
| `GW_REFORGED_DISABLE_EXTERNAL` | `1` | no external `Gw.exe` process polling |
| `GW_REFORGED_NO_HUD` | `1` for every flow except the HUD part of flow 06 | HUD disabled / enabled explicitly |
| `GW_REFORGED_BRIDGE_DIR` | fresh temp `…\bridge` per userData (flows 01–12), flow 10 = mock discovery dir | isolates discovery from the real `%LOCALAPPDATA%\GW Reforged Tool\bridge`; flow 10 points Electron at the temp dir written by `refbridge-mock.exe` |
| `GW_REFORGED_GWTOOLBOX_PROFILE` | fresh temp `…\gwtoolbox-profile` (empty/nonexistent) per flow; flow 12 = seeded temp profile | isolates GWToolbox profile reads/writes from the real `Documents\GWToolboxpp` profile |

- `Gw.exe` is **never launched**; Start / Play / Loadout anwenden / Wiederherstellen / Installieren /
  Backup export/import / TPF import / openFolder / „Diagnose-Paket exportieren“ (native save dialog)
  are never clicked. Flow 05 is strictly read-only. Flow 12 seeds a **fake temp `Gw.exe` file** only so
  game detection resolves a deterministic game folder for the `game-dir-changed`/backup fixtures — it is
  never executed, and mods apply/restore buttons are asserted but never clicked.
- Temp directories are removed after each flow (with retries for Windows file locks);
  `app.close()` is awaited in `finally`.
- Network calls (trade WebSocket / history, trader quotes, Wiki API, GitHub) are real but treated as
  **environmental**: network-dependent checks are tolerant (recorded as `NOTE` rows with the observed
  state) and network noise is separated from app console errors. No test fails solely because an
  external service is offline. Flow 12 guarantees deterministic QuotesTab rows via a seeded
  `trader-quotes-cache.json` plus an in-app `trade:quotes` event.

## Flows

| # | File | Covers |
|---|---|---|
| 01 | `01-boot-shell.mjs` | window/brand/title, real bridge (no demo pill), onboarding shown + dismissal persisted, all 9 nav views render without error boundary/blank/overflow, sidebar collapse persists across reload, Ctrl+K palette (search → Enter navigates, Esc closes), notification bell popover, quick-launch button present (not clicked), zero console/page errors |
| 02 | `02-theme-i18n.mjs` | **sidebar language dropdown** (`select[data-testid="sidebar-language"]`, options `de`=Deutsch/`en`=English, visible label Sprache/Language, visible on the dashboard without Settings, immediate DE↔EN switch of sidebar/nav, persisted `locale` in config/bootstrap, still present in collapsed sidebar), Settings language segmented DE↔EN, Hell/Dunkel (`data-theme`, screenshots), accent switch (`data-accent` + `--accent`), everything persisted across restart on the same userData (no onboarding) |
| 03 | `03-builds.mjs` | empty library + import field, reference template `OwFj0xfzITOMMMHMie4O0kxZ6PA` decodes (8 skills, 200 pts, saved code identical), new build with professions, attribute steppers update budget live, skill picker search + 4 picks, save → library card + `builds.json`, copy template code → clipboard identical + valid format, delete with confirm, restart persistence, delete → restart → gone |
| 04 | `04-trade-alerts.mjs` | Live-Feed / Alerts / Händlerkurse tabs, status pills, virtualized feed rows/pause toggle, quotes table, invalid regex rejected in UI + valid regex & contains alerts created, persisted in `config.json`, survive restart, deleted with confirm, no console errors; network state recorded as notes |
| 05 | `05-mods-readonly.mjs` | 5 tool cards match `mods:getState` (names, "Nicht installiert", targets, sources, action labels, tagline/description tooltip attributes), status chip "Kein Loadout angewendet" (`is-neutral`) + disabled "Loadout anwenden" with hint, dashboard ModLoadoutCard neutral "never applied" state, conflicts=0, safety callout, TPF + backups empty states; nothing clicked |
| 06 | `06-kompass-hud.mjs` | fresh profile bridge service neutral (unavailable, no error, no error toast) + v1.0.0 config defaults (`api.mode=bridge`, `window.hudOpen=false`, `autoMinimizeOnGameStart=false`), dashboard single own-API card (`.bridge-card`, `#bridge-card-title`), bridge-only disconnected Kompass setup (4 steps, actions, manual inject note, **no fallback card / URL field**), rescan no-crash, Settings has 8 sections incl. System, Eigene API modes only `ReforgedBridge`/`Aus`, Focus-HUD toggle in own-API card persists `window.hudOpen` via `config:update` (no legacy section/wording), `GW_REFORGED_NO_HUD=1`: warning toast + `hud:setOpen → {open:false}` + no second window; second profile without NO_HUD: opens real `#hud` BrowserWindow (always-on-top, not resizable, bridge-aware offline copy), closes via close button → 1 window + `window.hudOpen=false`, reopens via header toggle, closes via `hud:setOpen` RPC |
| 07 | `07-settings.mjs` | 8 sections `Darstellung · Benachrichtigungen · Autostart · Eigene API · System · Updates · Daten & Sicherung · Über`, Eigene API bridge-only + HUD toggle, diagnostics list equals `app:diagnostics` (**9 checks**: `game-install`, `game-executable`, `encryption`, `trade-kamadan`, `trade-ascalon`, `refbridge`, `mods-state`, `config-writable`, `autostart`; `refbridge=false` in bridge mode while unavailable, `autostart` neutral), **System section**: `app:systemCheck` renders 9 groups (`app,system,gpu,storage,game,mods,bridge,gwtoolbox,trade`) with checks, auto-minimize toggle persists `window.autoMinimizeOnGameStart`, „Diagnose-Paket exportieren“ button exists+enabled (not clicked), log viewer lines equal `app:logs`, test notification (toast + notification center + bell popover + mark-all-read), autostart real boolean vs `autostart:get` (not toggled), About v1.0.0/credits (no removed provider)/license |
| 08 | `08-persistence.mjs` | seed alert + build + theme + locale + collapsed sidebar via UI → restart → all survive, no onboarding; fresh userData → onboarding shown again + defaults + empty data |
| 09 | `09-screenshots.mjs` | seeds build + alert via UI, captures the acceptance screenshot set at 1440×900 (dark/light, violet accent, all views, palette, skill picker, System section incl. `System prüfen` report) + **curated release sets `docs/screenshots/v1.0.0/{de,en}/01..09`** (DE set copied from the verified dark/light captures; EN set captured live in English after switching the sidebar language dropdown, incl. light dashboard; every release shot asserts sidebar language dropdown visible, no fatal/overflowX/offscreen) + 1280×800 dashboard/mods, sweeps all views (+ 7 settings sub-sections incl. System and Updates, no legacy section) for overflow/offscreen/clipping at both sizes, theme dark/gold + locale de restored |
| 10 | `10-bridge-api.mjs` | ReforgedBridge with the real `native/dist/win-x86/refbridge-mock.exe` (temp `REFBRIDGE_DIR`, `REFBRIDGE_PORT` default 5291, random `REFBRIDGE_TOKEN`): discovery shape + health 200/401/404, Electron auto-discovery (`GW_REFORGED_BRIDGE_DIR`, NOT `DISABLE_BRIDGE`), Kompass provider strip + 13 capability chips (incl. Chat) + Stufe-1 cards (incl. named inventory items `Mock Sword ×1`, `Mock Dye ×3`, `Mock Tonic ×2`, unnamed gadget entity renders „(Name nicht lesbar)“ + `#9`), Stufe-2 cards (In der Nähe target/filters/search + effect chips, Skillleiste 8 slots + cooldowns, Ereignis-Feed, read-only Chat, Gilde & Freunde, Metriken), live WS updates, sidebar + Dashboard `.bridge-card` live card, screenshots into `docs/screenshots/electron-bridge/` + 9 v1.0 Kompass shots (char-switch / named inventory / confirm dialog, dark+light 1440×900 + dark 1280×800) into `docs/screenshots/electron-v10/`, **release bridge shot `docs/screenshots/v1.0.0/{de,en}/10-kompass-bridge-dark-1440x900.png`** (DE then EN via sidebar language dropdown, restored to DE), Builds bridge-only apply via mock → success toast, character-switch confirm dialog → Cancel only (never confirms), `bridge:setCharacter` RPC known/unknown/empty, Settings Eigene API bridge-only (modes `ReforgedBridge`/`Aus`, HUD toggle), persist/clamp, `enabled` toggle off (disabled state without fallback card) → on, mode `ReforgedBridge` reconnect / mock stop → diagnostics `refbridge=false` / restart + rescan, mode `Aus` off state + dashboard „Live-API“ copy, inject with no game → graceful error toast, token hygiene, final config defaults (`api.mode=bridge`, new v1.0.0 defaults), **legacy config migration** (old `auto` → `bridge` + legacy HUD flag → `window.hudOpen`, old removed-provider mode → `off`, legacy block stripped, runtime-built identifiers keep the file free of legacy literals) |
| 11 | `11-updater.mjs` | Auto-Updater against a local Node HTTP mock update server (`127.0.0.1`, random port; manifests with notes + relative asset URLs + 64 KiB dummy `.exe` payloads with real SHA-256): Settings → Updates initial state (idle, **v1.0.0**, Entwicklungsversion, config defaults, bootstrap `updateStatus`, 8 nav sections incl. System), invalid manifest URL validation in UI (ftp/garbage/>500 chars → inline error + `is-invalid`, never persisted), custom manifest v1.2.0 via UI input → persists in `config.json.update.feedUrl` → „Jetzt prüfen“ → `available` (version, notes, installer asset 64 KB + sha256, relative URL resolved, source custom), „Update herunterladen“ → `downloading` progress (percent/bytes, `.part` on disk) → `downloaded` (file in `<temp userData>/updates/`, SHA-256 matches, 64 KiB, no `.part`), dev runtime (`installKind:dev`, `canInstall:false`) → install button disabled + dev hint, `update:install` RPC dev guard (button never clicked), checksum mismatch (v1.2.1 decoy) → feed switch resets + cleans old download → `error` `checksum_mismatch`, no final file, `.part` removed, up-to-date manifest v1.0.0 → `up_to_date`, feed cleared → `update.feedUrl=""` persisted + idle; informational tolerant default GitHub check; no console/page errors; 16 screenshots (`updates-*.png`) into `docs/screenshots/electron-v10/` |
| 12 | `12-v100-features.mjs` | v1.0.0 feature pass with seeded temp fixtures (fake temp game exe, mods state applied to another folder, 2 backup manifests, QuotesTab cache, GWToolbox profile): Settings → System `app:systemCheck` 9 groups rendered + diagnostics 9 checks + auto-minimize toggle persists + „Diagnose-Paket exportieren“ enabled (not clicked); GameView AutoLoginCard saved character names (chips + datalist, select, remove, case-insensitive dedupe); Mods game-dir-changed banner + Dashboard/GameView callouts + backup `gameDir` badge/disabled restore on folder mismatch; GWToolbox plugins card (3 plugins, toggle persists in `Plugins.json` keeping unknown keys, World Completion quality 0/1/2 + restarts 0–64 + passes 0–32 validation rejects 65/-1/1.5/33 without writing, valid 2/24/16 saved keeping unknown keys) + unavailable profile state; QuotesTab price alarms (invalid price 0 rejected by `config:update`, row bell → form → alert persisted in `trade.quoteAlerts`, toggle off/on, delete) + `trade:quoteAlert` event → toast + recent hit; synthetic `bridge:snapshot` with null names/null ping → inventory + Nearby „(Name nicht lesbar)“, MetricsCard „n/v“ + „Nicht verfügbar“; relaunch persistence |

## Helpers (`lib/harness.mjs`)

`launchApp`, `relaunch`, `closeApp`, `waitReady`, `dismissOnboardingIfPresent`, `navTo`,
`settingsSection`, `rpc`, `inspectView`, `shot`, `resizeMain`, `listWindows`, `readConfig`, `readUserFile`,
`until`, `sleep`, `createLogger`, `assert`. Everything is plain Node ESM (`.mjs`), assert-based, no extra
dependencies. `launchApp` also isolates `GW_REFORGED_BRIDGE_DIR` and `GW_REFORGED_GWTOOLBOX_PROFILE` in the
per-profile temp root unless a flow supplies its own env.

## Verified UI hooks (Phase B, v1.0.0 renderer)

All selectors in flows 06, 07, 09, 10, 11 and 12 are aligned with the finished Phase 2 renderer and
verified against the built app (107/107 steps green):

- **System section** (`SettingsView.tsx` `SystemSection`): auto-runs `app:systemCheck` on mount and renders
  `.system-check-group` / `.system-check-row` (`.system-check-label`, `.system-check-value`, `is-<status>`);
  trigger button reads `System prüfen` before the first report and `Erneut prüfen` afterwards; auto-minimize
  toggle aria-label `Tool beim Spielstart minimieren`; export button `Diagnose-Paket exportieren` in
  `.settings-button-row` (and mirrored in Daten & Sicherung → Diagnose). Volatile check values (free
  memory/disk) are not compared strictly between the UI run and a separate RPC call — labels, order,
  counts and stable values (`app-version=1.0.0`) are asserted.
- **QuotesTab price alarms**: row bell `.quote-alarm-btn` (aria-label `Preisalarm für <item> anlegen`),
  inline `.quote-alarm-form` / `.quote-alert-form` (`role=group`, price `input[aria-label="Schwelle in Gold"]`,
  save `Alarm speichern`), alert list `.quote-alert-row` with role=switch + delete button
  (`Preisalarm <name> löschen`), condition text `ab 5.000 g`.
- **`trade:quoteAlert`**: the renderer stores the hit in `quoteAlertHits`, always pushes an in-app
  toast (kind info: title `Preisalarm: {name}`, message `{price} g · {condition}`, independent of the
  alert's sound/desktop actions), plays the chime when `alert.actions.sound && notifications.sound`, and
  renders the hit in the Alerts tab `.quote-hits-card` („Preisalarm-Treffer“). Flow 12 asserts the toast
  title/body, the hits card, and the sound code path.
- **GWToolbox card**: quality segmented `aria-label="Optimierungsqualität"` with labels
  `Schnell` / `Ausgewogen` / `Gründlich` (0/1/2); World Completion inputs `#wc-restarts`, `#wc-passes`;
  unavailable callout `.gwtoolbox-unavailable`.
- **Mods game-dir callouts**: ModsView `.mods-banner-gamedir` (title `Anderer Spielordner`, sub text with
  applied → current folder, button `Jetzt anwenden`), Dashboard `.mods-dir-change`, GameView
  `.game-gamedir`; backups `.backup-row.is-other-dir` with warning badge and disabled restore.

### Start Menu hygiene (v1.0.0 AUMID split)

After the flows, `run-all.mjs` runs two read-only/cleanup steps and records both in `docs/qa/last-run.json`:

- `startMenuCleanup` — `cleanupDevElectronStartMenuShortcut()` deletes
  `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Electron.lnk` **only** if its target is this repository's
  `node_modules\electron\dist\electron.exe` (raw UTF-16LE/ANSI path check plus WScript.Shell target via
  PowerShell). A removed shortcut is logged as `NOTE Start Menu cleanup: removed dev-only Electron.lnk`;
  unrelated `Electron.lnk` files are left untouched (`existed:true, removed:false`).
- `startMenuGuard` — `inspectStartMenuForStableAumid()` scans all Start Menu `.lnk` files for the stable
  packaged AUMID `de.freakitout.gwreforgedtool` (excluding `.dev`/`.portable`) on an `electron.exe`
  target; violations fail the run. Portable builds use `de.freakitout.gwreforgedtool.portable`, dev/E2E
  use `.dev`, the installed build keeps the stable id.

Backend contract note: `CONFIG_VERSION` in `src/main/services/configValidation.ts` is currently `1`
(number), not a semver string (`1.0.0` app version); flow 10 asserts `config.version === 1` accordingly.
