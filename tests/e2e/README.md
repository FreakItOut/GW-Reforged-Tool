# GW Reforged Tool — Real-Electron E2E / Acceptance suite (v1.1.0)

Black-box acceptance tests that drive the **built Electron app** (`out/main/index.js`) with
`playwright-core`'s `_electron` launcher. No test-runner dependency, no browser preview bridge, no mocked
backend: every flow runs the real main process, preload and React renderer. ReforgedBridge is the only
live API (modes `bridge` / `off`); the removed external provider does not exist anywhere in the suite.

## Run

```powershell
npm run build                 # always test the fresh build (out/)
node tests/e2e/run-all.mjs    # all 12 flows sequentially (~7-9 min), writes docs/qa/last-run.json
node tests/e2e/run-all.mjs --smoke               # fast GUI-safe CI subset: flows 01,02,03,07,12 (~2 min)
node tests/e2e/run-all.mjs --only=03,04          # selected flows
node tests/e2e/run-all.mjs --skip=09,11          # skip screenshot / updater flows
node tests/e2e/03-builds.mjs  # any flow can also run standalone
node tests/e2e/10-bridge-api.mjs     # ReforgedBridge flow with native/dist/win-x86/refbridge-mock.exe (~2 min)
node tests/e2e/11-updater.mjs        # Auto-Updater flow against a local mock update server (~50 s)
node tests/e2e/12-v100-features.mjs  # v1.1.0 feature pass with seeded temp fixtures (~1.5 min)
node tests/e2e/check-shots.mjs       # validate curated release PNGs (also run automatically by run-all after flows 09+10)
```

**CI smoke subset (nightly/manual GitHub Actions, Windows, GUI-safe):**
`node tests/e2e/run-all.mjs --smoke` runs flows `01, 02, 03, 07, 12` (no screenshot flow, no
native `refbridge-mock.exe`, no local update HTTP server/real network dependency; ~2 min locally).
It still runs the Start Menu cleanup/guard; the release-screenshot check is recorded as
`releaseShots.skipped=true` because flows 09+10 are not part of the subset. In CI ensure a desktop
session is available (Electron window), `GW_REFORGED_DISABLE_EXTERNAL=1` / `GW_REFORGED_NO_HUD=1` are
set by the harness per launch, and no real game/Start Menu data is required (all paths are temp dirs).

CI hardening (test-only, no app assertions weakened):

- **Console/page error classification** (`lib/harness.mjs` → `attachPage` / `isExternalNoise(text, sourceUrl)`,
  applied to every Electron window of every flow): only `console` messages of type `error` are classified;
  uncaught `pageerror` exceptions are always fatal. A console error is recorded as tolerated
  `networkErrors` noise (never as `consoleErrors`) when it is not an `Uncaught`/`TypeError`/`ReferenceError`/
  `SyntaxError`/`RangeError` and one of these holds:
  1. **its location URL** (`ConsoleMessage.location().url`) is an `http(s)://` URL on a **non-local host** —
     i.e. anything except `file:`, `data:`, `blob:`, `devtools:`, `localhost`/`*.localhost`, `127.0.0.0/8`,
     `0.0.0.0`, `::1`. Example: `Failed to load resource: the server responded with a status of 403
     (Forbidden)` for `https://wiki.guildwars.com/...` skill icons (HTTP 403 for hosted CI runner IPs; the app
     falls back to icons). App/renderer errors (location `file://…/out/renderer/…` or `localhost`) stay fatal.
  2. **a resource-load failure** (`Failed to load resource`, `net::ERR_*`, `Load failed`, `status of 4xx/5xx`,
     `blocked by CORS`, `Mixed Content`) whose **message text contains an external `http(s)` URL**.
  3. **known external-service noise** without a URL: `net::ERR_*`, `WebSocket connection`, `ws://`/`wss://`,
     wiki/GitHub/reshade/discord resource loads, `/trader_quotes`, `trade:quotes`, `wiki:search`.
  Tolerated entries are stored with `{ url, sourceUrl, text }` and counted as `networkNoise` in the final
  "no console errors / page errors" steps (flows 01, 02, 03, 04, 05, 06, 07, 08, 09, 10, 11, 12).
- **Async waits instead of render-order assumptions**: flow 12 waits for the trend sparkline
  (`[data-testid="quote-sparkline"][data-key="…"]`, 20 s) plus 5 stats / non-empty SVG path after the async
  `trade:priceHistory` RPC; polls inventory valuation `data-valued`/`data-total` (15 s) for the `trade:quotes`
  + `bridge:snapshot` events; waits/polls the GWToolbox verification badge (`data-status` == backend
  `signatureStatus`); polls the onboarding checklist (3 items, `game:ok`, all statuses valid). `saveScreenshot`
  retries transient Windows screenshot file locks.

Expected full-suite size: **12 flows / 120 steps** (flow distribution: 01=9, 02=9, 03=9, 04=7, 05=7,
06=11, 07=8, 08=5, 09=8, 10=21, 11=11, 12=15).

Exit code is `0` only when every executed step passed (currently 12 flows / 120 steps). The screenshot
flow writes to `docs/screenshots/electron/`; flow 10 writes its bridge acceptance set to
`docs/screenshots/electron-bridge/`; flows 10 + 11 write the v1.0 evidence set (Kompass
char-switch/inventory/confirm dialog, Settings → Updates states) to `docs/screenshots/electron-v10/`.
The curated public release sets for GitHub/README are written to **`docs/screenshots/v1.1.0/de/`** and
**`docs/screenshots/v1.1.0/en/`** with identical filenames:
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
| `GW_REFORGED_UI_LOCALE` | `de` for flow 02's main profile; `en` / `de` in its EN first-run case | deterministic first-run UI locale (`de`/`en`); invalid values ignored; existing configs keep their stored locale |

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
| 01 | `01-boot-shell.mjs` | window/brand/title, real bridge (no demo pill), **status cluster a11y** (`.status-cluster[role="group"]` + `aria-label`, `.status-dot[data-shape]` valid shapes), onboarding shown on fresh profile with **checklist** (`[data-testid="onboarding-checklist"]`, items `[data-check="game"|"gwtoolbox"|"bridge"]` with `data-status="ok|warn|neutral"`) + dismissal persisted, all 9 nav views render without error boundary/blank/overflow, sidebar collapse persists across reload, Ctrl+K palette (search → Enter navigates, Esc closes), notification bell popover, quick-launch button present (not clicked), zero console/page errors |
| 02 | `02-theme-i18n.mjs` | **first-run locale auto-detection** (`GW_REFORGED_UI_LOCALE=en` fresh profile → lang/nav EN, config locale en, persisted; relaunch with env=de keeps stored en), **sidebar language dropdown** (`select[data-testid="sidebar-language"]`, options `de`=Deutsch/`en`=English, visible label Sprache/Language, visible on the dashboard without Settings, immediate DE↔EN switch of sidebar/nav, persisted `locale`, still present in collapsed sidebar), **font scale** (`[data-testid="font-scale"]` buttons `[data-value="0.85"|"1"|"1.15"|"1.3"]`, labels 85 %/Standard/Groß/Sehr groß; 1.15 → html `data-font-scale="1.15"` + CSS zoom + `config.theme.fontScale=1.15`; back to 1 → attribute `1`, no zoom, config 1), Settings language segmented DE↔EN, Hell/Dunkel (`data-theme`, screenshots), accent switch (`data-accent` + `--accent`), everything persisted across restart on the same userData (no onboarding) |
| 03 | `03-builds.mjs` | empty library + import field, reference template `OwFj0xfzITOMMMHMie4O0kxZ6PA` decodes (8 skills, 200 pts, saved code identical), new build with professions, attribute steppers update budget live, skill picker search + 4 picks, save → library card + `builds.json`, copy template code → clipboard identical + valid format, delete with confirm, restart persistence, delete → restart → gone |
| 04 | `04-trade-alerts.mjs` | Live-Feed / Alerts / Händlerkurse tabs, status pills, virtualized feed rows/pause toggle, quotes table, invalid regex rejected in UI + valid regex & contains alerts created, persisted in `config.json`, survive restart, deleted with confirm, no console errors; network state recorded as notes |
| 05 | `05-mods-readonly.mjs` | 5 tool cards match `mods:getState` (names, "Nicht installiert", targets, sources, action labels, tagline/description tooltip attributes), status chip "Kein Loadout angewendet" (`is-neutral`) + disabled "Loadout anwenden" with hint, dashboard ModLoadoutCard neutral "never applied" state, conflicts=0, safety callout, TPF + backups empty states; nothing clicked |
| 06 | `06-kompass-hud.mjs` | fresh profile bridge service neutral (unavailable, no error, no error toast) + v1.1.0 config defaults (`api.mode=bridge`, `window.hudOpen=false`, `autoMinimizeOnGameStart=false`), status-row shape check, dashboard single own-API card (`.bridge-card`, `#bridge-card-title`), bridge-only disconnected Kompass setup (4 steps, actions, manual inject note, **no fallback card / URL field**), rescan no-crash, Settings has 8 sections incl. System, Eigene API modes only `ReforgedBridge`/`Aus`, Focus-HUD toggle in own-API card persists `window.hudOpen` via `config:update` (no legacy section/wording), **HUD options card** under Eigene API (`input[type=range][data-testid="hud-opacity"]` 0.3–1.0 step 0.05, `[data-testid="hud-clickthrough"]` switch, `[data-testid="hud-reset-position"]` button → `hud:getOptions`/`hud:setOptions`/`hud:resetPosition`; opacity 0.55 + click-through true persisted in `config.window.hudOpacity`/`hudClickThrough`, reset → `hudBounds:null` + toast, survived page reload, defaults restored), `GW_REFORGED_NO_HUD=1`: warning toast + `hud:setOpen → {open:false}` + no second window; second profile without NO_HUD: opens real `#hud` BrowserWindow (always-on-top, not resizable, bridge-aware offline copy), closes via close button → 1 window + `window.hudOpen=false`, reopens via header toggle, closes via `hud:setOpen` RPC |
| 07 | `07-settings.mjs` | 8 sections `Darstellung · Benachrichtigungen · Autostart · Eigene API · System · Updates · Daten & Sicherung · Über` (no new sections), Eigene API bridge-only + HUD toggle, **Darstellung shortcuts card** (`.shortcuts-card` with 8 `.shortcut-row` entries: keys + description + `data-shortcut`), diagnostics list equals `app:diagnostics` (**9 checks**: `game-install`, `game-executable`, `encryption`, `trade-kamadan`, `trade-ascalon`, `refbridge`, `mods-state`, `config-writable`, `autostart`; `refbridge=false` in bridge mode while unavailable, `autostart` neutral), **System section**: `app:systemCheck` renders 9 groups (`app,system,gpu,storage,game,mods,bridge,gwtoolbox,trade`) with checks, auto-minimize toggle persists `window.autoMinimizeOnGameStart`, „Diagnose-Paket exportieren“ button exists+enabled (not clicked), **„Problem melden“** `[data-testid="report-issue-button"]` present+enabled (not clicked), log viewer lines equal `app:logs`, test notification (toast + notification center + bell popover + mark-all-read), autostart real boolean vs `autostart:get` (not toggled), About v1.1.0/credits (no removed provider)/license |
| 08 | `08-persistence.mjs` | seed alert + build + theme + locale + collapsed sidebar via UI → restart → all survive, no onboarding; fresh userData → onboarding shown again + defaults + empty data |
| 09 | `09-screenshots.mjs` | seeds build + alert via UI, captures the acceptance screenshot set at 1440×900 (dark/light, violet accent, all views, palette, skill picker, System section incl. `System prüfen` report) + **curated release sets `docs/screenshots/v1.1.0/{de,en}/01..09`** (DE set copied from the verified dark/light captures; EN set captured live in English after switching the sidebar language dropdown, incl. light dashboard; every release shot asserts sidebar language dropdown visible, no fatal/overflowX/offscreen) + 1280×800 dashboard/mods, sweeps all views (+ 7 settings sub-sections incl. System and Updates, no legacy section) for overflow/offscreen/clipping at both sizes, theme dark/gold + locale de restored |
| 10 | `10-bridge-api.mjs` | ReforgedBridge with the real `native/dist/win-x86/refbridge-mock.exe` (temp `REFBRIDGE_DIR`, `REFBRIDGE_PORT` default 5291, random `REFBRIDGE_TOKEN`): discovery shape + health 200/401/404, Electron auto-discovery (`GW_REFORGED_BRIDGE_DIR`, NOT `DISABLE_BRIDGE`), Kompass provider strip + 13 capability chips (incl. Chat) + Stufe-1 cards (incl. named inventory items `Mock Sword ×1`, `Mock Dye ×3`, `Mock Tonic ×2`, unnamed gadget entity renders „(Name nicht lesbar)“ + `#9`), Stufe-2 cards (In der Nähe target/filters/search + effect chips, Skillleiste 8 slots + cooldowns, Ereignis-Feed, read-only Chat, Gilde & Freunde, Metriken), live WS updates, sidebar + Dashboard `.bridge-card` live card, screenshots into `docs/screenshots/electron-bridge/` + 9 v1.0 Kompass shots (char-switch / named inventory / confirm dialog, dark+light 1440×900 + dark 1280×800) into `docs/screenshots/electron-v10/`, **release bridge shot `docs/screenshots/v1.1.0/{de,en}/10-kompass-bridge-dark-1440x900.png`** (DE then EN via sidebar language dropdown, restored to DE), Builds bridge-only apply via mock → success toast, character-switch confirm dialog → Cancel only (never confirms), `bridge:setCharacter` RPC known/unknown/empty, Settings Eigene API bridge-only (modes `ReforgedBridge`/`Aus`, HUD toggle), persist/clamp, `enabled` toggle off (disabled state without fallback card) → on, mode `ReforgedBridge` reconnect / mock stop → diagnostics `refbridge=false` / restart + rescan, mode `Aus` off state + dashboard „Live-API“ copy, inject with no game → graceful error toast, token hygiene, final config defaults (`api.mode=bridge`, new v1.1.0 defaults), **legacy config migration** (old `auto` → `bridge` + legacy HUD flag → `window.hudOpen`, old removed-provider mode → `off`, legacy block stripped, runtime-built identifiers keep the file free of legacy literals) |
| 11 | `11-updater.mjs` | Auto-Updater against a local Node HTTP mock update server (`127.0.0.1`, random port; manifests with notes + relative asset URLs + 64 KiB dummy `.exe` payloads with real SHA-256): Settings → Updates initial state (idle, **v1.1.0**, Entwicklungsversion, config defaults incl. `update.installOnQuit=false`, bootstrap `updateStatus.installOnQuit=false`, 8 nav sections incl. System; normal sidebar Settings click opens default section `Darstellung`), **Updates comfort**: `button[role="switch"][data-testid="updates-install-on-quit"]` (aria-label „Update beim Beenden automatisch installieren“) default off → on → `config.update.installOnQuit=true` (other fields intact) + `update:getStatus().installOnQuit=true` → survives page reload → off again; **tray update-hint deep-link**: main `navigate` event `settings` (`gw:event:navigate`) opens Settings → Updates directly (`.updates-panel`, active section Updates) while normal sidebar Settings click keeps last/default section (not forced to Updates), invalid manifest URL validation in UI (ftp/garbage/>500 chars → inline error + `is-invalid`, never persisted), custom manifest v1.2.0 via UI input → persists in `config.json.update.feedUrl` → „Jetzt prüfen“ → `available` (version, notes, installer asset 64 KB + sha256, relative URL resolved, source custom), „Update herunterladen“ → `downloading` progress (percent/bytes, `.part` on disk) → `downloaded` (file in `<temp userData>/updates/`, SHA-256 matches, 64 KiB, no `.part`), dev runtime (`installKind:dev`, `canInstall:false`) → install button disabled + dev hint, `update:install` RPC dev guard (button never clicked), checksum mismatch (v1.2.1 decoy) → feed switch resets + cleans old download → `error` `checksum_mismatch`, no final file, `.part` removed, up-to-date manifest v1.1.0 → `up_to_date`, feed cleared → `update.feedUrl=""` persisted + idle; informational tolerant default GitHub check; no console/page errors; 16 screenshots (`updates-*.png`) into `docs/screenshots/electron-v10/` |
| 12 | `12-v100-features.mjs` | v1.1.0 feature pass with seeded temp fixtures (fake temp game exe, mods state applied to another folder, 2 backup manifests, QuotesTab cache, **price-history.jsonl (3 samples) + watched quote key**, **installed GWToolbox.exe fixture**, GWToolbox profile): Settings → System `app:systemCheck` 9 groups rendered + diagnostics 9 checks + auto-minimize toggle persists + „Diagnose-Paket exportieren“ enabled (not clicked); GameView AutoLoginCard saved character names (chips + datalist, select, remove, case-insensitive dedupe); Mods game-dir-changed banner + Dashboard/GameView callouts + backup `gameDir` badge/disabled restore; **GWToolbox tool-card verification badge** (`[data-testid="gwtoolbox-verification"]` `data-status` in valid/unsigned/invalid/unknown matching backend, `.mod-verify` SHA-256 prefix + informational hint); GWToolbox plugins card (3 plugins, toggle persists in `Plugins.json` keeping unknown keys, World Completion quality 0/1/2 + restarts 0–64 + passes 0–32 validation rejects 65/-1/1.5/33 without writing, valid 2/24/16 saved keeping unknown keys); QuotesTab price alarms (invalid price 0 rejected, row bell → form → alert persisted in `trade.quoteAlerts`, toggle off/on, delete) + **trade trends/stats** (`trade:priceHistory` seeded samples, pinned `.quote-trend-row[data-testid="quote-trend"]` + `[data-testid="quote-sparkline"]` + Min/Max/Median/Δ 7 T./Spanne, unwatched row none) + **CSV export button** `[data-testid="trade-export-csv"]` visible+enabled (not clicked/native dialog) + `trade:quoteAlert` event → always-on info toast + Preisalarm-Treffer hit; synthetic `bridge:snapshot` with null names/null ping → inventory + Nearby „(Name nicht lesbar)“, MetricsCard „n/v“ + „Nicht verfügbar“; **inventory valuation** `[data-testid="inventory-valuation"]` empty (`data-valued=0`, „Keine Kurse für diese Items“) and valued (`data-valued=3 data-total=4`, total `18.5k`, „3 von 4 Items bewertet“ + note) with quotes; relaunch persistence; **GWToolbox card unavailable state**; **onboarding checklist with seeded game path** (`[data-testid="onboarding-checklist"]`, `[data-check="game"][data-status="ok"]`, 1 von 3 bereit, dismissal persisted) |

## Helpers (`lib/harness.mjs`)

`launchApp`, `relaunch`, `closeApp`, `waitReady`, `dismissOnboardingIfPresent`, `navTo`,
`settingsSection`, `rpc`, `inspectView`, `shot`, `saveScreenshot` (screenshot with retries for transient
Windows file locks), `resizeMain`, `listWindows`, `readConfig`, `readUserFile`, `until`, `sleep`,
`createLogger`, `assert`, plus the console-noise filter `isExternalNoise(text, sourceUrl)` / `isExternalUrl(url)`. Everything is plain Node ESM (`.mjs`), assert-based, no extra
dependencies. `launchApp` also isolates `GW_REFORGED_BRIDGE_DIR` and `GW_REFORGED_GWTOOLBOX_PROFILE` in the
per-profile temp root unless a flow supplies its own env.

## Verified UI hooks (Phase B, v1.1.0 renderer)

All selectors in flows 06, 07, 09, 10, 11 and 12 are aligned with the finished Phase 2 renderer and
verified against the built app (120/120 steps green):

- **System section** (`SettingsView.tsx` `SystemSection`): auto-runs `app:systemCheck` on mount and renders
  `.system-check-group` / `.system-check-row` (`.system-check-label`, `.system-check-value`, `is-<status>`);
  trigger button reads `System prüfen` before the first report and `Erneut prüfen` afterwards; auto-minimize
  toggle aria-label `Tool beim Spielstart minimieren`; export button `Diagnose-Paket exportieren` in
  `.settings-button-row` (and mirrored in Daten & Sicherung → Diagnose). Volatile check values (free
  memory/disk) are not compared strictly between the UI run and a separate RPC call — labels, order,
  counts and stable values (`app-version=1.1.0`) are asserted.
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

### Start Menu hygiene (v1.1.0 AUMID split)

After the flows, `run-all.mjs` runs two read-only/cleanup steps and records both in `docs/qa/last-run.json`:

- `releaseShots` — `checkReleaseShots()` (from `check-shots.mjs`) validates all 20 curated PNGs when
  flows 09 + 10 ran: exist, valid PNG signature + IHDR exactly 1440×900, size `> 50 KB` and `< 2 MB`, and
  every DE/EN filename pair is not byte-identical. Failures fail the run (skipped for `--smoke`/`--only`).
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
(number), not a semver string (`1.1.0` app version); flow 10 asserts `config.version === 1` accordingly.
