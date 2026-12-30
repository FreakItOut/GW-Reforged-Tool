[Deutsch](README.md) · **English**

[![CI](https://github.com/FreakItOut/GW-Reforged-Tool/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/FreakItOut/GW-Reforged-Tool/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/FreakItOut/GW-Reforged-Tool)](https://github.com/FreakItOut/GW-Reforged-Tool/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Platform: Windows x64](https://img.shields.io/badge/Platform-Windows%20x64-blue.svg)](docs/DEVOPS.md)

# GW Reforged Tool

**The modern companion for Guild Wars Reforged (v1.1.1)** – launcher, mod manager, live trade with alerts, seasonal events, build library with real Guild Wars template codes, **own injected live API (ReforgedBridge)**, focus HUD, GWToolbox plugin management, **language selector directly in the left sidebar (Deutsch/English)** and **auto-updater** in a standalone desktop app.

> **Current version: v1.1.1 – hotfix release (2026-12-30).** Fixes two issues: (a) **GWToolbox 8.35** broke C++ GWCA plugins such as WorldCompletion v0.6.1 (`LoadLibraryW` fails because 8.35 replaced the legacy C++ `gwca.dll` with a new C API) and has an upstream crash-on-exit bug (gwdevhub/GWToolboxpp#2791) – our launcher now starts GWToolbox with `/localdll` and pins install/update to the known-good **8.34** (`8.34_Release`); already self-updated 8.35 copies in `Documents\GWToolboxpp` are no longer loaded. (b) **Crash on game exit** caused by our injected `refbridge.dll` is fixed: all game-memory reads now go through safe process reads, plus a window-lifecycle guard that stops all GWCA/game-memory calls as soon as the game window disappears (no access violation during teardown). Includes all changes from **v1.1.0** (feature and convenience update) and **v1.0.0**.
>
> **Important for existing installations:** `1.0.x`/`1.1.x` sort semantically **below** the earlier `1.2.x` line, so the built-in updater cannot "downgrade" a 1.2.x installation – this requires **a one-time manual installation**. Updating from **1.0.0/1.1.0 to 1.1.1** works normally (`1.1.1` > `1.1.0` > `1.0.0`) once the GitHub release is published; details in [`docs/UPDATE_SPEC.md`](docs/UPDATE_SPEC.md).

Inspired by *FreakItOut's GW2 Tool* (German-first, dark, feature-deep desktop UI, 500+ tests) – but **without multi-account management**, instead with our own modern design system ("Obsidian & Aurum"), German/English (switchable directly in the sidebar), light/dark and five accent themes. Live data comes exclusively through our own x86 bridge **ReforgedBridge** (Rust + GWCA, own REST/WebSocket protocol).

> **Fan project** – not affiliated with ArenaNet or NCSoft. No game assets included.

**Releases:** [v1.1.1 on GitHub](https://github.com/FreakItOut/GW-Reforged-Tool/releases/tag/v1.1.1) · Repository: [FreakItOut/GW-Reforged-Tool](https://github.com/FreakItOut/GW-Reforged-Tool)

### Screenshots (Deutsch / English)

Every view in both languages (`docs/screenshots/v1.1.0/de/` and `docs/screenshots/v1.1.0/en/`, 10 identical file names each; the v1.0.0 captures remain as history under `docs/screenshots/v1.0.0/`):

| View | Deutsch (path / size) | English (path / size) |
|---|---|---|
| Dashboard (dark) | `docs/screenshots/v1.1.0/de/01-dashboard-dark-1440x900.png` — 471,324 B | `docs/screenshots/v1.1.0/en/01-dashboard-dark-1440x900.png` — 467,214 B |
| Mods | `docs/screenshots/v1.1.0/de/02-mods-dark-1440x900.png` — 256,085 B | `docs/screenshots/v1.1.0/en/02-mods-dark-1440x900.png` — 254,614 B |
| Trade (feed) | `docs/screenshots/v1.1.0/de/03-trade-feed-dark-1440x900.png` — 202,621 B | `docs/screenshots/v1.1.0/en/03-trade-feed-dark-1440x900.png` — 197,201 B |
| Trade (alerts) | `docs/screenshots/v1.1.0/de/04-trade-alerts-dark-1440x900.png` — 215,662 B | `docs/screenshots/v1.1.0/en/04-trade-alerts-dark-1440x900.png` — 214,023 B |
| Builds (editor) | `docs/screenshots/v1.1.0/de/05-builds-editor-dark-1440x900.png` — 250,572 B | `docs/screenshots/v1.1.0/en/05-builds-editor-dark-1440x900.png` — 246,613 B |
| Events | `docs/screenshots/v1.1.0/de/06-events-dark-1440x900.png` — 382,471 B | `docs/screenshots/v1.1.0/en/06-events-dark-1440x900.png` — 376,232 B |
| Knowledge (Wiki) | `docs/screenshots/v1.1.0/de/07-wiki-dark-1440x900.png` — 210,147 B | `docs/screenshots/v1.1.0/en/07-wiki-dark-1440x900.png` — 205,762 B |
| Settings | `docs/screenshots/v1.1.0/de/08-settings-dark-1440x900.png` — 226,359 B | `docs/screenshots/v1.1.0/en/08-settings-dark-1440x900.png` — 216,076 B |
| Dashboard (light) | `docs/screenshots/v1.1.0/de/09-dashboard-light-1440x900.png` — 485,900 B | `docs/screenshots/v1.1.0/en/09-dashboard-light-1440x900.png` — 481,637 B |
| Kompass (ReforgedBridge) | `docs/screenshots/v1.1.0/de/10-kompass-bridge-dark-1440x900.png` — 277,347 B | `docs/screenshots/v1.1.0/en/10-kompass-bridge-dark-1440x900.png` — 269,465 B |

You can switch the language directly in the left sidebar (dropdown **Deutsch / English**). More real Electron captures are in [`docs/screenshots/electron/`](docs/screenshots/electron/) (main app), [`docs/screenshots/electron-bridge/`](docs/screenshots/electron-bridge/) (own API with mock bridge) and [`docs/screenshots/electron-v11/`](docs/screenshots/electron-v11/) (updates screens); design drafts in [`docs/screenshots/ui/`](docs/screenshots/ui/), [`docs/screenshots/ui-bridge/`](docs/screenshots/ui-bridge/) and [`docs/screenshots/ui-v11/`](docs/screenshots/ui-v11/).

---

## What's new in v1.1.1 (hotfix release, 2026-12-30)

- **GWToolbox 8.35 compatibility:**
  - The launcher now starts GWToolbox++ with `/localdll /pid <game pid>`. `GWToolbox.exe` therefore loads the files managed by us in `tools/gwtoolbox/` instead of the self-updating copy in `Documents\GWToolboxpp\`.
  - Install/update is pinned to the known-good release tag **`8.34_Release`** (`GWTOOLBOX_PINNED_TAG` in `src/main/services/modsService.ts`, fetched via `repos/gwdevhub/GWToolboxpp/releases/tags/8.34_Release` – **no fallback to `latest`**).
  - **Why:** GWToolbox **8.35** replaced the legacy C++ `gwca.dll` with a new C API. C++ GWCA plugins such as **WorldCompletion v0.6.1** need the old exports and fail to load (`LoadLibraryW` in `log.txt`). In addition, 8.35 has an open upstream crash-on-exit in `OnUiRoot_UICallback` ([gwdevhub/GWToolboxpp#2791](https://github.com/gwdevhub/GWToolboxpp/issues/2791)).
  - Already self-updated 8.35 copies in `Documents\GWToolboxpp\` are no longer loaded by our tool; manual downgrades are normally not required.
- **Exit crash in `refbridge.dll` fixed:** the old bridge had raw game-memory pointer dereferences that could raise an access violation during game teardown (older 8.34 crash dumps). Now **all** game-memory reads use safe process reads (`ReadProcessMemory` on the own process, so invalid addresses return `None` instead of raising), and a **window lifecycle guard** detects when the visible main window of `Gw.exe` disappears and permanently stops all GWCA/game-memory calls (actions are rejected with `action rejected: game window is closing`).
- **New `refbridge.dll`:** 608,768 B, SHA-256 `F4CCD717C309086DAAC3C3E5E32798AD4F19795DF38753F9897CEE155F49350A` (the other 4 bridge files unchanged). Rust tests: **67** (28 bridge + 17 core + 13 protocol + 5 injector + 4 mock).
- **Tests:** Vitest **76 files / 1198 tests** (unit 51/941, UI 25/257).
- **Troubleshooting GWToolbox 8.35 / WorldCompletion / crash on exit:** see **Known limitations** below. Short version: update the tool (1.1.1) or manually downgrade GWToolbox to 8.34 (restore `GWToolboxdll.dll` from a backup, remove the new `gwca.dll` from `Documents\GWToolboxpp`). Known upstream cause: GWToolbox 8.35 / issue #2791.

## What's new in v1.1.0 (feature and convenience update)

- **First-run language auto-detection:** a fresh profile (no `config.json` yet) starts in German when the Windows display language is German, otherwise in English; existing configs keep their stored language. Override with `GW_REFORGED_UI_LOCALE=de|en`.
- **Auto-updater comfort:** the background check repeats every 24 h while the app is running; the tray shows „Update verfügbar: vX.Y.Z“ (EN „Update available: vX.Y.Z“) and jumps directly to Settings → Updates when clicked; new option **"Install update automatically on quit"** (`update.installOnQuit`, default off).
- **Focus HUD controls:** opacity 30–100 % (`window.hudOpacity`), click-through (`window.hudClickThrough`), remembered position/size (`window.hudBounds`) and reset – multi-monitor-safe (always clamped into a connected display). RPCs `hud:getOptions`, `hud:setOptions`, `hud:resetPosition`.
- **Trade trends:** 7-day price history per trader item (`price-history.jsonl`, `trade:priceHistory`, at most one sample per 15 min, 14-day retention) with Min/Max/Median/Δ/range sparklines for watchlist quotes.
- **Trade history CSV export:** `trade:exportCsv` with native save dialog – UTF-8 with BOM, RFC 4180 quoting, columns `timestamp,channel,sender,message,id`.
- **Font size 85–130 %** (`theme.fontScale`, Settings → Appearance).
- **GWToolbox signature/hash verification:** PE32/x86 check, Authenticode status and SHA-256 of `GWToolbox.exe` in the Mods card – informational only, never blocks startup.
- **Inventory valuation in Kompass:** values inventory items against current trader quotes (only items with a known quote; „X von Y bewertet“).
- **Accessibility:** status shapes instead of colour only, `role=group` on grouped controls, keyboard-shortcut overview in Settings.
- **"Problem melden" button:** creates the redacted diagnostics ZIP and copies a summary to the clipboard – no telemetry is sent.
- **Onboarding first-steps checklist** (detect game, mods, live API, etc.).
- **Lazy-loaded views:** code splitting for faster startup.
- **Localized backend error messages** (DE/EN); the original English text is kept as detail.
- **Bridge DLL with `serde_json 1.0.157`:** fixes `RUSTSEC-2026-0649/-0650/-0659`; the `rustsec/audit-check` ignores were removed. New `refbridge.dll`: 600,064 B, SHA-256 `87468c907e5a2dc5bb9a9e047e26eb80676d6ed5ca4494186d3dac579c1393d8`.
- **CI & release:** SHA-pinned GitHub Actions, separate Rust CI job, production `npm audit` gate + full audit report, Rust advisory scan without ignores, Dependabot (npm/Cargo/Actions), release automation (`.github/workflows/release.yml`, dry run, `SHA256SUMS.txt`, build-provenance attestations), repo hygiene (`CHANGELOG.md`, `SECURITY.md`, `CONTRIBUTING.md`, templates, Discussions, badges) and beta/test channel via the existing `feedUrl` (note: updates remain full-package downloads with SHA-256 verification, no delta/blockmap patching).

## What's new in v1.0.0 (first public release)

- **Own live API as the only source:** the live API is exclusively **ReforgedBridge**; `api.mode` only knows `bridge` and `off` (Settings: ReforgedBridge / Off) plus the `bridge.enabled` toggle. The focus HUD is bridge-only; its state now lives in `window.hudOpen` (RPC `hud:setOpen`).
- **Config migration:** old API mode values are mapped on load (`auto` → `bridge`, removed external API mode → `off`), the old HUD flag moves to `window.hudOpen`, and old external-API blocks are stripped silently.
- **Language selector in the sidebar:** Deutsch / English can be switched directly in the left sidebar (`sidebar-language`); all views including the HUD are fully available in both languages.
- **Diagnostics package export:** Settings → System/Diagnostics creates, via a native save dialog, a ZIP `GW-Reforged-Tool-Diagnose-YYYYMMDD-HHmmss.zip` containing manifest, diagnostics, system check, redacted config/state, log tails (≤ 2 MB each), bridge discovery (without token) and GWToolbox info. Never included: `secrets.json`, trade history, backups. Redaction: values of keys containing password/passwd/pwd/secret/token/webhook/api_key/apikey/authorization/cookie/credential/private_key are replaced with `"[REDACTED]"` (harmless booleans/numbers such as `hasWebhook` stay), headers `X-Reforged-Token`/`Cookie`/`Set-Cookie` are redacted, logs are redacted before truncation, and all JSON artifacts pass through `redactPackageJson`.
- **Character auto-login:** up to 20 saved character names (`game.savedCharacterNames`, trimmed, case-insensitively deduplicated, ≤ 32 chars) as a combobox together with the bridge character list; the selected name is passed as `-character "<Name>"`, the placeholder only when the field is empty.
- **Game folder move:** if the game folder changes, the tool detects it via `appliedGameDir`, sets `needsApply` and the `game-dir-changed` conflict; a banner in Mods/Game/Dashboard offers one-click re-apply. Backups remember their game folder, originals are kept per folder (old ones under `mods/originals/archive/<hash>/`), and a restore from another folder is rejected with `game_dir_mismatch`.
- **Honest names:** unnamed inventory items and entities are no longer dropped but delivered with `name: null` and shown in the UI as **"(Name nicht lesbar)"** (plus model id/`#id`).
- **Honest ping:** there is no safe ping read (hookless or GWToolbox mode) → the ping tile shows **"n/v" / "Nicht verfügbar"** with a tooltip, `metrics.pingMs` stays `null` (no UI-frame access from the worker).
- **GWToolbox plugin management:** Mods card for `plugins/*.dll` from `Documents\GWToolboxpp\<COMPUTERNAME>`, toggle via `enabled_plugins` in `configs/default/modules/Plugins.json` and World Completion preset (`optimization_quality` 0/1/2, `randomized_restarts` 0–64, `relaxation_passes` 0–32) – atomic writes with `.bak`, unknown keys preserved, blocked while GW/GWToolbox is running, takes effect after a GWToolbox restart.
- **Trader price alerts:** up to 100 alerts (`trade.quoteAlerts`) with direction above/below, threshold and actions (desktop/sound/Discord); edge-triggered only on fresh live quotes (`price = sell ?? buy`, above `>=`, below `<=`, re-arms when false). Every hit always shows an in-app toast ("Preisalarm: {name}" / "{price} g · {condition}"), regardless of the actions, and appears in the hits card and the notification center; sound only if `actions.sound && notifications.sound`, Discord webhook from the backend. Edited or re-enabled alerts re-arm via fingerprint (`{key,direction,price}` + enabled transitions). Alert form on quote rows, list with toggle/delete, item autocomplete, virtualized trade feed.
- **Auto-minimize + system check:** `window.autoMinimizeOnGameStart` (default off) minimizes the main window **only on our own game launch** (including crash auto-restart) on the `starting → running` transition – never for externally detected or already running games and not for resumed/reconciled sessions (`shouldAutoMinimize(enabled, prev, next)`); HUD untouched, no auto-restore. `app:systemCheck` returns grouped checks (app, system, gpu, storage, game, mods, bridge, gwtoolbox, trade; status ok/warn/error/info) and Settings has a new **"System"** section with auto-minimize, "System prüfen" and the diagnostics package button.
- **Taskbar/Start Menu icon fix (Windows):** the installed app keeps ProductName `GW Reforged Tool` and the stable app id `de.freakitout.gwreforgedtool`; the portable build runs under its own product name `GW Reforged Tool Portable` (own `electron-builder.portable.yml`) and its own app id `.portable`; dev/test runs use `.dev`. Electron 45 creates a Start Menu shortcut named after the ProductName on the first toast – therefore the portable run can no longer retarget the installed app's Start Menu shortcut to a temp path or affect its taskbar icon; its transient `GW Reforged Tool Portable.lnk` entry is removed on exit. The app id in use is logged at startup: `Windows AppUserModelId: <id> (packaged=<bool>, portable=<bool>)`.
- **Included earlier fixes:** keyboard-layout guard, auto-enter via "Spielen" click, auto-login/build/live-data fixes as well as the native crash hardening of the last hotfixes (no native game decoder call, lighter collector with block reads/chat cache/WS idle, async `tasklist` probe, rescan backoff, worker ping read removed). In hooks mode (without GWToolbox) the bridge explicitly logs `bridge mode: GWCA hooks enabled (no GWToolbox detected)`.

### Internal pre-release iterations (not published)

The internal intermediate builds **v1.0.1** and **v1.0.2** were never delivered to users and are included in **v1.0.0**:
- **v1.0.1:** dev/test runs (electron.exe/unpacked) moved to their own Windows app id `.dev` (fixed the Electron atom icon in the taskbar for the installed app; test runs could no longer retarget the Start Menu shortcut to a dev path).
- **v1.0.2:** portable build with its own product name `GW Reforged Tool Portable` and own app id `.portable`; cleanup of the transient portable Start Menu entry on exit (`src/main/services/portableShortcut.ts`); Start Menu shortcut and taskbar icon of the installed app stay untouched.

---

## Features

### Dashboard (Mission Control)
Hero with start/stop, session timer and preset selector, active seasonal event (e.g. Wintersday), stats (7-day playtime, sessions, avg. session, active mods, alerts), 14-day activity chart, live trade ticker, mod loadout summary and the "Eigene API" live card (ReforgedBridge). When the game folder changes, a banner offers to re-apply the loadout.

### Game (launcher, single profile)
- Automatic detection of `Gw.exe` (config → Steam library app 29720 → registry → common paths), manual selection possible; `Gw.dat` size/modification time and patch detection.
- Argument presets with live validation (quotes, tool-managed flags, unknown flags), optional auto-login (`-email`/`-password`, opt-in) and `-character`. Guild Wars requires `-character` together with the login arguments: with auto-login active and an empty character field, the launcher sets the placeholder `-character Reforged` (login skipped → character select); a configured character is selected directly. Saved character names are available in a combobox.
- Passwords encrypted via Electron `safeStorage` (never plaintext in config, logs, backups or IPC; `-password` values are masked); honest indicator if the OS offers no encryption.
- Process monitoring incl. externally started instances (asynchronous, non-overlapping `tasklist` probe only while the game is stopped or an external session is tracked), stop with graceful→force fallback, crash auto-restart (max 2; 10 s / 30 s), session history and persistent playtime (active session survives app restarts). Optionally minimizes the main window on game start (`window.autoMinimizeOnGameStart`).
- If GWToolbox++ is installed and enabled, it is started headless with `/localdll /pid <game pid>` ~2.5 s after `Gw.exe` (direct DLL injection without selection window) and cleaned up when the game ends; pending loadout changes are applied automatically before launch (abort with a clear error on failure).

### Mods (safe proxy/loader manager – **no DLL injection, no memory patching**)
| Tool | Kind | Installation |
|---|---|---|
| **GWToolbox++** | loader (official `GWToolbox.exe` next to the game) | automatic (GitHub release) |
| **gMod** (uMod successor) | `d3d9.dll` proxy via documented rename + `modlist.txt` | automatic (GitHub release) |
| **DXVK** | `d3d9.dll` proxy (32-bit `x32/d3d9.dll` from the release archive, PE32-checked) | automatic (GitHub release) |
| **ReShade** | `d3d9.dll` proxy | manual import of the 32-bit `ReShade32.dll` (PE32 check) |
| **DSOAL** | `dsound.dll` proxy | manual import of the 32-bit `dsound.dll` (PE32 check) |

- **TPF library**: import `.tpf`/`.zip` (streaming copy + SHA-256, dedupe), rename, tag, enable/disable, remove; active TPF paths are written to `modlist.txt` for gMod.
- **Only one `d3d9.dll` proxy at a time** – enabling one disables the other two.
- **"Loadout anwenden"** is the only action that writes to the game folder: with write test, synchronous process check, single-flight queue, ownership-aware original backups (`mods/originals`) and atomic stage+rollback; snapshot backups (last 20) with restore.
- **Game folder changes** are detected (`game-dir-changed`, `needsApply`) with one-click re-apply; originals are kept per folder and restores from another folder are rejected.
- **GWToolbox++ plugins**: list, toggle and World Completion preset directly in the Mods card (see v1.0.0 above).
- **GWToolbox++ verification (v1.1.0):** the Mods card shows PE32/x86 check, Authenticode status and SHA-256 of `GWToolbox.exe` – informational only, never blocks startup.
- **GWToolbox++ version (v1.1.1):** managed copy pinned to **`8.34_Release`** and started with `/localdll /pid <game pid>`; the self-updating copy in `Documents\GWToolboxpp\` is no longer loaded (no 8.35, no upstream crash on exit, WorldCompletion v0.6.1 keeps working).
- Conflict and safety hints in the UI; the game folder is never modified without an explicit action.

### Trade (Kamadan & Ascalon)
- Real-time trade chat via the public `*.gwtoolbox.com` feeds (WebSocket + history backfill, deduplicated, persisted in `trade-history.jsonl`, compacted), per-channel status, reconnect with backoff.
- Virtualized feed with search, channel/direction filter (WTS/WTB), pause buffer, intent badges, price chips (`1e`, `5k`, `750g` …), copyable messages and alert highlighting.
- **Trade alerts**: contains/regex, channel/direction filter, actions desktop notification, sound (renderer chime), Discord webhook (only `discord.com`/`discordapp.com` webhooks, serial + rate limit). **Alerts fire only for new live messages**, never for history/reconnect backfill; live `r` retracts remove withdrawn messages.
- **Trader quotes** from `kamadan.gwtoolbox.com/trader_quotes` with German/English item names (230 keys), groups (materials/runes/dyes), watchlist pins, cache fallback and backoff.
- **Trader price alerts** (max 100) on quote rows: direction above/below, threshold, actions desktop/sound/Discord; edge-triggered only on fresh live quotes, with in-app toast, hits card, notification-center entry and Discord webhook.
- **Trade trends (v1.1.0):** 7-day price history per watchlist item with Min/Max/Median/Δ/range sparklines (`price-history.jsonl`, `trade:priceHistory`).
- **Trade history CSV export (v1.1.0):** `trade:exportCsv`, UTF-8 with BOM, columns `timestamp,channel,sender,message,id`.

### Events
14 seasonal Guild Wars events with 19:00 UTC boundaries (e.g. Wintersday, Canthan New Year, Dragon Festival, Halloween), correct per-event rollover (including "no active event" gaps), countdowns, wiki links and a notification at event start (configurable lead time, persisted ledger). German descriptions in DE mode, English originals in EN mode. Calendar and descriptions are this project's own data/implementation.

### Builds
- **Real Guild Wars 1 skill template codes** (LSB-first bit stream, custom base64, header 14, version 0, tail bit) – encoder/decoder tested byte-exactly against independent reference codes.
- Attribute point calculator (ranks 0–12, max 200 points), skill catalog with **2,100 skills**, 10 professions, 42 attributes (this project's own data).
- Library + editor: professions, attribute steppers with budget ring, 8 skill slots with searchable skill picker (icons with fallback), skill details, notes, tags, live template code, copy, import/paste, save/delete, "Apply in game" via ReforgedBridge. In hookless GWToolbox mode the bridge delegates applying to GWToolbox's hook-capable `gwca.dll` (reads remain hookless; if no foreign gwca is available or it declines, you get a real error message instead of a silent no-op).

### Own API – ReforgedBridge (stage 1 + stage 2, read-only)
- **Own x86 DLL `refbridge.dll`** (Rust) reads game data via the community library **GWCA** (MIT, from GWToolbox) and provides an **own JSON REST + WebSocket API** on `127.0.0.1:5180` with token auth (schema: [`docs/BRIDGE_SPEC.md`](docs/BRIDGE_SPEC.md)).
- **Own injector** (`refbridge-injector.exe`, checks that the target is x86/`Gw.exe`): the launcher injects the bridge ~1.2 s after game start automatically (can be disabled); for externally started games there is "Bridge jetzt injizieren". Discovery via `bridge-<pid>.json`; the token stays internal (never in UI/logs/snapshots).
- **Stage 1:** login, character list (available at character select), live state (HP/energy/XP/position), instance/map, build context + **apply build**, party (incl. **set loadout**, validated), inventory, quests, titles, PvP/account info.
- **Stage 2 (live via WebSocket + REST fallback):** nearby entities (players/allies/enemies/NPCs/items, target highlight, HP, distance, effects, filter/search), skill bar with cooldowns, event feed (map change, target change, death/respawn, level-up, skill used, loot, dialogue …), **native chat (read only, directly from the chat buffer, hook-capable or hookless)**, guild & friends, **effect remaining times**, **NPC/player/item names**, **inventory list with item names** and uptime. The ping display is deliberately unavailable (`pingMs` = `null`, tile "n/v").
- **Character switch:** the bridge switches by restarting the game with `-character <Name>` (confirm dialog). Guild Wars then lands in character select (the character is preselected); with "Nach Charakterwechsel automatisch eintreten" enabled, the tool opt-in clicks "Spielen". A switch without restart (UI automation in the running game) is deliberately not included.
- **Tool integration:** `api.mode` = ReforgedBridge / Off, `bridge.enabled`, inject on launch, interval, entity range/limit, live status; capability-driven UI hides unavailable cards; `refbridge-mock.exe` for testing/demo without the game.
- **Security:** bridge/write actions only via documented GWCA functions (build/party), **no hooks/StoC/memory patcher**; in hookless GWToolbox mode direct memory reads (no hooks) and adoption of GWToolbox's GameContext pointer from the loaded `gwca.dll`, so only GWToolbox hooks; no chat sending, no UI clicks (stage 3 deliberately excluded); loopback + token only; discovery cleanup only removes clearly stale entries.

### Kompass (own live API)
- Live view with stage-1/stage-2 cards (see above), character switch by restart with `-character <Name>`, "Apply build" from the build editor.
- Ping tile honestly shows **"n/v" / "Nicht verfügbar"** with a tooltip (no safe read); game-thread Hz "—".
- **Inventory valuation (v1.1.0):** values inventory items against current trader quotes (only items with a known quote; „X von Y bewertet“).
- **Focus HUD**: compact, transparent, always-on-top window (`#hud`) with character, HP/energy, map, session timer and alert ticker; bridge-only, idempotent open/close via `hud:setOpen`, persisted in `window.hudOpen`, `GW_REFORGED_NO_HUD=1` is respected. **Controls (v1.1.0):** opacity 30–100 %, click-through, remembered position/size and reset (`hud:getOptions`, `hud:setOptions`, `hud:resetPosition`), multi-monitor-safe.

### Updates (auto-updater, own updater without extra npm dependency)
- Checks automatically if desired (~5 s after start, only packaged or with a custom feed URL) and manually in Settings for a newer version; sources: **GitHub Releases** of the configurable repo (default `FreakItOut/GW-Reforged-Tool`) or a **custom `latest.json` URL** (`feedUrl`).
- **Comfort (v1.1.0):** the background check repeats every 24 h; the tray hint "Update available: vX.Y.Z" jumps to Settings → Updates; option **"Install update automatically on quit"** (`update.installOnQuit`, default off).
- Shows notes, version and download progress, verifies the download via **SHA-256**, and installs/restarts: installer via the setup file, portable via an extracted restart (confirm dialog, detached helper – the target is only in the environment variable `GW_UPDATE_TARGET`, never on the command line; started literally via .NET `ProcessStartInfo`, so robust for paths with `[`/`]`, spaces, `&` or `%`).
- **Version note:** because the 1.0/1.1 line sorts below 1.2.x, the updater cannot downgrade an existing 1.2.x installation – install manually once, then updates work normally again. Existing 1.0.0/1.1.0 installs receive v1.1.1 through the built-in updater (`1.1.1` > `1.1.0` > `1.0.0`).
- **Beta/test channel & update format:** a beta/test channel is possible without code changes via the custom `latest.json` URL (`feedUrl`, e.g. a pre-release manifest); empty field = GitHub Releases. Updates are always full installer/portable downloads with SHA-256 verification – there is no delta/blockmap patching (the blockmap is shipped as metadata only).
- Without a published release/manifest a clear error appears (no crash); GitHub rate limits are treated as an info. Details: [`docs/UPDATE_SPEC.md`](docs/UPDATE_SPEC.md).

### Knowledge
Guild Wars Wiki search via the MediaWiki API (main process only, 10 s timeout, HTML sanitising) plus curated quick links (Wiki, PvX, GWToolbox, GWCA, Reforged News).

### Settings, shell & quality
- Appearance (dark/light/system, 5 accents: Dervish/Mesmer/Assassin/Ritualist/Elementalist, density, **font size 85–130 %**, language DE/EN – language also selectable directly in the left sidebar), notifications incl. quiet hours and Discord webhook (secret), autostart, **Eigene API**, **Updates (auto-check, repo/feed URL, manual check, status, install update automatically on quit)**, **System** (auto-minimize, system check, diagnostics package, "Problem melden"), data & backup (backup export/import **without secrets**, log viewer, diagnostics incl. `refbridge`), **keyboard-shortcut overview**, About/credits.
- **First-run language auto-detection (v1.1.0):** fresh profile in German when the Windows display language is German, otherwise English (`GW_REFORGED_UI_LOCALE` override).
- **Lazy-loaded views (v1.1.0):** code splitting for faster startup; localized backend error messages (DE/EN, original text kept as detail).
- **"Problem melden" button (v1.1.0):** creates the redacted diagnostics ZIP and copies a summary to the clipboard – no telemetry.
- Sidebar with live status, titlebar overlay, command palette (`Ctrl+K`), notification center, toasts, tray, onboarding incl. first-steps checklist, single instance, accessibility (focus, ARIA, status shapes instead of colour only, `role=group`, reduced motion).
- Security: `contextIsolation`, `sandbox`, no `nodeIntegration`, strict CSP in the production build, IPC allowlists in preload and main, external URLs only `http(s)`; update downloads only via verified SHA-256 hashes.

---

## Download & artifacts

Finished Windows x64 builds are in [`release/`](release/) (unsigned – SmartScreen warning on first start possible):

> **Publication status:** the download table shows the currently published release **v1.1.1** (hotfix release of 2026-12-30, built, attested and published by the release workflow). Local release-candidate measurements are additionally documented in [`docs/DEVOPS.md`](docs/DEVOPS.md).

| [`GW-Reforged-Tool-1.1.1-x64.exe`](https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.1/GW-Reforged-Tool-1.1.1-x64.exe) | NSIS installer (per-user, install folder selectable, desktop/Start Menu shortcut) – **published GitHub release asset** | 127,319,389 B (121.42 MiB) | `126B9CFFFEE1D25AB087812D3C4CF9EDC17C0AB649EC6D21E82A989557F03DA3` |
| [`GW-Reforged-Tool-1.1.1-portable.exe`](https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.1/GW-Reforged-Tool-1.1.1-portable.exe) | Portable version (own product name `GW Reforged Tool Portable`, extracts to `%TEMP%` on start) – **published GitHub release asset** | 114,609,765 B (109.30 MiB) | `E5136C15E585A529EEC2ADE15E21180B764A22C320B7FF5B86CED4C2CC95B31E` |
| [`GW-Reforged-Tool-1.1.1-x64.exe.blockmap`](https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.1/GW-Reforged-Tool-1.1.1-x64.exe.blockmap) | Blockmap (optional, metadata) – **published GitHub release asset** | 134,496 B (0.13 MiB) | `E233DA92D8146A0E8C2FC176FD64812C906351CE0A7BD8126CE043D1409BC833` |
| [`latest.json`](https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.1/latest.json) | Update manifest v1.1.1 – **published GitHub release asset** | 2,551 B (0.00 MiB) | `FCFE736A27D2B4414D5A72B2CB938C1C6BE8D17CBD21BE33B456240A9B7C4ACC` |
| [`SHA256SUMS.txt`](https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.1/SHA256SUMS.txt) | Checksums of the 4 release assets (`<hex>  <filename>`) – **published GitHub release asset** | 383 B (0.00 MiB) | `BEA918900BCE7C2BC42A5FC0DF8599F5BF63F0F6525495E4D0BEF4210F70BF8A` |
| `release\win-unpacked\` | Unpacked app of the **local release candidate** (not published as a GitHub release asset): `GW Reforged Tool.exe` 239.38 MiB, SHA-256 `190E0FE53EAC25FA32B95B67A0616DCA380C1C3697EBE1C4152B26497CAB7BE9`; `app.asar` 39.88 MiB; `resources\bridge\` with `refbridge.dll` 600,064 B, injector, mock, `refbridge_gwca.dll`, `README.txt` | – | `app.asar`: `911CCF111AF92CBB6F75D998D0FBEDC4960A4A783E4F2B79C43097678DA4C424` · `refbridge.dll`: `87468C907E5A2DC5BB9A9E047E26EB80676D6ED5CA4494186D3DAC579C1393D8` · `refbridge_gwca.dll`: `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |

> **Local vs. published:** the sizes/hashes of the five GitHub release assets above are the **published** values of release `v1.1.1` (built and attested by the release workflow). The local release-candidate table in [`docs/DEVOPS.md`](docs/DEVOPS.md) describes the separately verified local candidate build (`out/` of 2026-12-30 07:11 UTC, packaged locally) – its installer/portable/blockmap/`latest.json` have different hashes/sizes than the GitHub release because the workflow rebuilds everything on tag push.

**Auto-update / release:** [`release/latest.json`](release/latest.json) describes version, notes and SHA-256 of installer and portable (`node scripts/make-update-manifest.mjs` generates it). Publishing: GitHub release with tag `v1.1.0` (repo `FreakItOut/GW-Reforged-Tool`) and upload of installer, portable, blockmap (optional), `latest.json` and `SHA256SUMS.txt`. The default repo can be configured in Settings (or use your own manifest URL). Without a published release/manifest the updater shows a clear error. Unsigned → SmartScreen warning; integrity is ensured by SHA-256 comparison.

**Release automation & checksums:** releases are built/packaged/verified/attested and published by `.github/workflows/release.yml` (dry run via `gh workflow run release.yml -f dry_run=true`; successful dry run on 2026-12-28, run 52552576639). The published v1.1.0 release was produced by workflow run [52576633393](https://github.com/FreakItOut/GW-Reforged-Tool/actions/runs/52576633393) (tag push `v1.1.0`, 8m32s); every release includes `SHA256SUMS.txt` (`<hex>  <filename>`) and `latest.json`. Verify e.g. with `Get-FileHash <file> -Algorithm SHA256` or `sha256sum -c SHA256SUMS.txt`. The v1.0.0 release was built and published manually before this workflow existed.

Verification (`node scripts/verify-package.mjs`): **21 passed, 0 failed, 0 warnings** (incl. `resources/bridge/*` byte-identical to `native/dist/win-x86` + PE architecture x86/x64, `refbridge.dll` = `F4CCD717…C1393D8` and `latest.json` hashes); `out/main/index.js` contains `.portable`, `.dev`, the resolver, the portable shortcut cleanup logic and `/localdll`, `8.34_Release`, `GWTOOLBOX_PINNED_TAG`; typecheck exit 0, `npm test` **76 files / 1198 tests** (of which `tests/unit` 51/941, `tests/ui` 25/257), `npm run build` exit 0; portable smoke test (isolated `GW_REFORGED_USER_DATA`, 2026-12-30): app starts, `Starting GW Reforged Tool 1.1.1`, `Windows AppUserModelId: de.freakitout.gwreforgedtool.portable (packaged=true, portable=true)`, `Startup complete`, 0 ERROR lines; **Start Menu guard PASS**: installed `GW Reforged Tool.lnk` unchanged (installed EXE, stable AUMID), transient `GW Reforged Tool Portable.lnk` removed after graceful quit (process ended by itself after 1.1 s), no `Electron.lnk`. **Note:** the download table shows the published v1.1.1 release assets (built and attested by the release workflow). The locally verified release candidate is documented in [`docs/DEVOPS.md`](docs/DEVOPS.md); its hashes/sizes may differ from the workflow build.

**Requirements:** Windows 10/11 x64; Guild Wars Reforged (e.g. at `E:\GUILD WARS\Gw.exe`; detected automatically or chosen in the app).

---

## Development

```powershell
npm install
npm run dev            # Electron app with HMR
npm run dev:renderer   # renderer only in the browser (demo bridge, Vite port 5174)
npm run build          # typecheck + production build to out/
npm run start          # built app via electron-vite preview
npm test               # Vitest: 76 files / 1198 tests
npm run test:e2e       # real Electron E2E suite incl. bridge mock and updater flow (requires `npm run build`)
cargo test --workspace --manifest-path native/Cargo.toml   # Rust tests of the bridge (protocol, collector/parser, GWCA helpers, injector, mock)
node scripts/build-bridge.mjs   # builds refbridge.dll + injector (x86) + mock → native/dist/win-x86/
npm run verify:package # checks out/ and release/win-unpacked incl. resources/bridge
npm run package        # build win-unpacked (electron-builder --dir)
npm run dist           # build NSIS installer + portable
node scripts/make-update-manifest.mjs   # generate release/latest.json from the artifacts
npm run icons          # reproducibly generate resources/icon.*
```

Useful environment variables (mainly for tests): `GW_REFORGED_USER_DATA` (own data directory), `GW_REFORGED_DISABLE_EXTERNAL=1` (no external `Gw.exe` monitoring), `GW_REFORGED_NO_HUD=1` (HUD disabled), `GW_REFORGED_GWTOOLBOX_PROFILE` (GWToolbox profile folder).

### Project structure

```
src/main/          Electron main: windows/tray/IPC + services (bridge, launcher, mods, GWToolbox, trade, quotes, events, builds, updates, diagnostics, system check, …)
src/preload/       Sandboxed contextBridge → window.gw
src/shared/        Contracts, domains (buildCodec, trade, events, args, autoMinimize), data (skills.json, trader-items.json)
src/renderer/      React 19 + Zustand + own CSS design system (views, HUD, components, i18n de/en)
native/            Rust workspace: refbridge-core (HTTP/WS protocol), refbridge (x86 DLL + GWCA), injector, mock, vendor/refbridge_gwca.dll
tests/unit/        Vitest backend/domain
tests/ui/          Vitest renderer helpers + bridge UI logic
tests/e2e/         Playwright-core Electron acceptance (incl. refbridge-mock and updater flow)
resources/         Icon assets (SVG, PNG 512, ICO 16–256)
scripts/           Build icons, build bridge, verify package, update manifest, postinstall
docs/              Product/architecture/IPC/bridge/update specifications, design system, reviews, DevOps reports, screenshots
```

Data directory (default `%APPDATA%\GW Reforged Tool`): `config.json` (+`.bak`), `secrets.json` (safeStorage), `builds.json`, `sessions.json`, `notifications.json`, `state.json`, `trade-history.jsonl`, `trader-quotes-cache.json`, `mods/`, `tools/`, `backups/mods/`, `logs/app.log`.

### Documentation

- [`docs/PRODUCT_SPEC.md`](docs/PRODUCT_SPEC.md) – product scope, non-goals, acceptance criteria
- [`CHANGELOG.md`](CHANGELOG.md) – version history and changes
- [`SECURITY.md`](SECURITY.md) – reporting security vulnerabilities (GitHub private vulnerability reporting)
- [`CONTRIBUTING.md`](CONTRIBUTING.md) – contributing, development and tests
- [`docs/RELEASE_CHECKLIST.md`](docs/RELEASE_CHECKLIST.md) – manual release checks in the real game
- [`docs/BRIDGE_SPEC.md`](docs/BRIDGE_SPEC.md) – own injected API (protocol, stage 1+2, implementation status)
- [`docs/UPDATE_SPEC.md`](docs/UPDATE_SPEC.md) – auto-updater (feeds, manifest schema, status, security, version reset)
- [`native/README.md`](native/README.md) – bridge architecture, GWCA mapping, live test checklist
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) – stack, process model, services, persistence, test strategy
- [`docs/IPC_CONTRACT.md`](docs/IPC_CONTRACT.md) – normative IPC contract + addenda
- [`docs/DESIGN_SYSTEM.md`](docs/DESIGN_SYSTEM.md) – "Obsidian & Aurum" design system
- [`docs/reviews/`](docs/reviews/) – reviews incl. follow-ups ([`reviewer-v11-fixes.md`](docs/reviews/reviewer-v11-fixes.md))
- [`docs/DEVOPS.md`](docs/DEVOPS.md) – build/package/release, hashes, auto-update channel, platform notes
- [`docs/THIRD_PARTY_NOTICES.md`](docs/THIRD_PARTY_NOTICES.md) – credits & licenses (GWCA, GWToolbox, DXVK …)

---

## Tested / Quality

- **Vitest:** 76 files / 1198 tests (full; of which `tests/unit` 51 files / 941 tests and `tests/ui` 25 files / 257 tests), **Rust:** 67 tests (CI native job; 28 bridge + 17 core + 13 protocol + 5 injector + 4 mock), typecheck (Node + Web) exit 0 and production build green (v1.1.1).
- **Electron E2E acceptance:** **12 flows / 120 tests green** – 120 passed, 0 failed, 0 skipped in 377.3 s (QA, 2026-12-30, against the final v1.1.1 build, app version 1.1.1 verified, `startMenuGuard` 0 violations / 59 `.lnk`, dev-only `Electron.lnk` cleaned up, `releaseShots` 20/20, 10 DE/EN pairs differ). `--smoke` subset: 50 steps in 78.9 s, 0 failed. Details in `docs/qa/last-run.json` (`generatedAt` `2026-12-30T07:31:53.088Z`).
- **Packaging (v1.1.1, local release candidate):** `verify-package.mjs` **21 passed, 0 failed, 0 warnings**; isolated portable smoke test + Start Menu guard **green** (`Starting GW Reforged Tool 1.1.1`, `.portable` app id in the log, `Startup complete`, 0 ERROR; installed `GW Reforged Tool.lnk` unchanged, transient `GW Reforged Tool Portable.lnk` removed after graceful quit in 1.1 s, no `Electron.lnk`; `leftovers=0`). All measurements and hashes are in [`docs/DEVOPS.md`](docs/DEVOPS.md). The tag-driven release workflow (`.github/workflows/release.yml`) rebuilds and attests fresh assets on publishing; v1.1.1 was published on 2026-12-30 via run [52733088536](https://github.com/FreakItOut/GW-Reforged-Tool/actions/runs/52733088536). Published hashes are in the download table above, the local RC in [`docs/DEVOPS.md`](docs/DEVOPS.md).
- **CI:** SHA-pinned actions, Node and Rust jobs, `npm audit --omit=dev --audit-level=high` (0 vulnerabilities) and Rust advisory scan without ignores; release workflow with dry run (verified successfully).
- Network-dependent live checks during development: Kamadan/Ascalon WS + history, `/trader_quotes` (230/230 items), Guild Wars Wiki search.

## Known limitations

- **Unsigned binaries** (app, `refbridge.dll`, injector, NSIS/portable – no certificate): SmartScreen warning possible; the portable version is not suitable for autostart (extracts to `%TEMP%`). The auto-updater therefore relies on SHA-256 integrity instead of signatures; without a published release/manifest a clear error appears.
- **Ping display unavailable:** there is no safe ping read (hookless or GWToolbox mode). `metrics.pingMs` is always `null`, the tile shows "n/v" / "Nicht verfügbar"; the worker no longer accesses GWCA UI frames (crash hotfix). The game-thread Hz is also "—".
- **Names:** fully encoded item/agent names are not decoded; unnamed entries are shown as "(Name nicht lesbar)" with the model id instead (previously omitted). A safe decoder only on the game thread or via a pure table is future work.
- **Hookless mode without GWToolbox:** without a loaded, active GWToolbox `gwca.dll`, GameContext-dependent live data is missing; applying a build then honestly reports `503 unsupported`/`failed`. Hooks mode (without GWToolbox) runs with its own GWCA hooks (`bridge mode: GWCA hooks enabled (no GWToolbox detected)`).
- **Own API – live test:** injection, connection, live reading and interoperability with GWToolbox++ were confirmed by the user in the real game; also build apply in hookless mode and auto-login. Not yet specifically re-verified: party loadout in the real game, depth of some stage-2 collectors (events on map change, social lists) and text decoding of chat/item names. Checklist: [`native/README.md`](native/README.md).
- **Character switch:** switch by restart with `-character <Name>` (confirm dialog; character preselected). A switch without restart is deliberately not included.
- **Keyboard-layout guard:** before every game start the active layout is remembered and `WM_INPUTLANGCHANGEREQUEST` is posted to the game window for up to 180 s whenever Guild Wars switches to en-US (confirmed by the user: stays German). If the game switches only after 180 s or from an elevated process, the guard cannot act.
- **No real game launch in automated tests**: start/stop, auto-login, crash restart, GWToolbox side-launch and mod installations are covered by unit/integration/E2E logic and contract tests, but `Gw.exe` was not started automatically against a running game.
- **GitHub API rate limits** (HTTP 403 without token) can temporarily block automatic tool-update and auto-updater queries; installation is then possible only after the limit resets (or with a custom feed URL).
- **Manual DLL imports** for ReShade/DSOAL (download and import the 32-bit DLL yourself); GWToolbox++ binaries are checked for existence/size only, not for PE signature.
- **Mods safety margin**: backup snapshots store ownership metadata (`appliedHashes`/`modlistHash`/`ownedHashes`, `gameDir`) and a bounded hash history; old snapshots without metadata are handled fail-safe so stored originals are never overwritten. Extremely narrow display edge case: an unquoted `-password -windowed=1` in free-text arguments is not masked in the validation preview (the log stays protected).
- **German/English**: the UI is fully available in DE and EN; since v1.1.0 backend error messages are localized (the original English text remains as detail). Mod catalog texts and event descriptions are fully translated in DE.
- **Inventory valuation (v1.1.0):** only items with a matching trader quote are valued (EN/catalog names plus a few German aliases) – unknown German names count as unvalued and are reported as „X von Y bewertet“.
- **Auto-updates (delta/blockmap):** updates are always full installer/portable downloads with SHA-256 verification; there is no delta/blockmap patching (the blockmap is metadata only). A beta/test channel is available via the custom `latest.json` URL (`feedUrl`).
- **No multi-account** (deliberate design decision), no cloud sync, no telemetry; **stage 3** (UI automation in the running game, sending chat) is deliberately not included. The only opt-in UI action is the automatic click on "Spielen" in character select after a character switch.
- **Taskbar icon / Start Menu (Windows):** the installed app uses ProductName `GW Reforged Tool` and the stable app id `de.freakitout.gwreforgedtool`; the portable build runs as `GW Reforged Tool Portable` with `.portable`, dev/test runs with `.dev` (the id in use is logged at startup). Its transient Start Menu entry is removed on exit. If the shortcut was damaged by an older pre-release version (≤ 1.0.1) or the Electron icon appears: reinstall 1.1.1 (or the current version) or re-create/repair the shortcut and restart Explorer.
- **GWToolbox signature (v1.1.0):** verification of `GWToolbox.exe` (PE32/x86, Authenticode status, SHA-256) is informational only; it is not a security gate and does not guarantee the trustworthiness of the file.
- **GWToolbox 8.35 / WorldCompletion / crash on exit (v1.1.1):** GWToolbox **8.35** replaces the legacy C++ `gwca.dll` with a new C API; C++ GWCA plugins such as **WorldCompletion v0.6.1** can no longer load their old exports (`LoadLibraryW` error in `log.txt`). 8.35 also has a known upstream crash-on-exit ([gwdevhub/GWToolboxpp#2791](https://github.com/gwdevhub/GWToolboxpp/issues/2791), `OnUiRoot_UICallback`). GW Reforged Tool therefore pins install/update to **`8.34_Release`** and starts `GWToolbox.exe` with `/localdll /pid <pid>`; the managed copy in `tools/gwtoolbox/` is loaded and already self-updated 8.35 files in `Documents\GWToolboxpp\` are no longer used. **Troubleshooting:** install 1.1.1 (or manually restore `GWToolboxdll.dll` in `Documents\GWToolboxpp\` from a backup to 8.34, remove the 8.35 `gwca.dll`, and restart GWToolbox/Explorer). The pin can be removed once upstream ships a fix.
- **Bridge DLL v1.1.1 (exit-crash fix):** `refbridge.dll` **608,768 B**, SHA-256 `F4CCD717C309086DAAC3C3E5E32798AD4F19795DF38753F9897CEE155F49350A`. All game-memory reads use safe process reads (`ReadProcessMemory` on the own process – invalid addresses return `None` instead of an access violation). A window-lifecycle guard detects the disappearance of Guild Wars' main window during exit and permanently stops all GWCA/game-memory calls; actions are then rejected with `action rejected: game window is closing` (visible in `bridge.log`).
- **QA session note**: in the automated Windows test session Electron did not set `WS_EX_TOPMOST` (a minimal Electron repro showed the same); the HUD flags are set correctly, but always-on-top should be briefly re-checked in normal desktop operation.

## Lag spikes / diagnostics

- Note the **time** of a spike in-game and open `%LOCALAPPDATA%\GW Reforged Tool\bridge\bridge.log` after the session (it also shows whether hooks mode was active via `bridge mode: GWCA hooks enabled (no GWToolbox detected)`). The native bridge writes a 60 s INFO summary `perf: 60s fast avg/max X/Y ms, heavy avg/max A/B ms, entities N, ping n/a` (average/max duration of fast and heavy collector cycles in ms and entity count). In addition, rate-limited (max 1 per 5 s per type) slow-cycle lines `perf: collect_fast slow X ms (entities N)` from ≥ 100 ms and `perf: collect_heavy slow X ms` from ≥ 250 ms appear. This lets you check whether lag spikes coincide with high collector load.
- **Ping logging is currently unavailable:** because the worker ping read was removed (crash hotfix), the 60 s summary ends with `ping n/a` and `perf: ping spike` lines are gone completely.
- **Distinguish two different symptoms:** network/ping spikes (delayed actions/chat with an otherwise smooth image) vs. real **screen freezes of 1–4 s** where `Gw.exe` CPU usage drops to near **0 %** while network pings to router/internet stay normal.
- **Possible cause for screen freezes with a CPU drop:** then it is usually not the network but the **game SSD** that is the bottleneck. Cheap or aging SATA SSDs can stall completely under mixed read/write load ("mixed-load stalls") (in one real case on 2026-12-28, read latency under concurrent writes dropped from <1 ms to ~1.1 s average / ~4.5 s maximum, although pure idle reads looked fine).
- **Recommendation:** move Guild Wars to another (preferably NVMe) SSD for a test – copy the game folder (e.g. `E:\GUILD WARS`) and point **Spiel → Gw.exe-Pfad** in the tool to the new copy. Also check drive health and latency with **CrystalDiskInfo** or `Get-PhysicalDisk | Get-StorageReliabilityCounter` (PowerShell as administrator).
- **Tool exclusion in the real-world finding (2026-12-28):** in that case **bridge, tool, GWToolbox and WorldCompletion were not responsible** – the same freezes occurred with `Gw.exe` launched directly without the tool and without GWToolbox (bridge collector at only ~0.2 ms fast / ~0.6 ms heavy, app idle). After moving `E:\GUILD WARS` to an NVMe SSD (`D:`, Samsung 980 PRO), the freezes disappeared completely for the user.

## Credits & license

MIT license (see [`LICENSE`](LICENSE)). **GWCA** (gwdevhub/GWToolboxpp, MIT) as the dynamically loaded community library of ReforgedBridge; **GWToolbox++**, **DXVK**, **ReShade**, **DSOAL** as managed third-party tools; **Guild Wars Wiki** for search and optional skill icons; **Inter** & **JetBrains Mono** (SIL OFL) via Fontsource. Full details: [`docs/THIRD_PARTY_NOTICES.md`](docs/THIRD_PARTY_NOTICES.md).

Guild Wars, Guild Wars Reforged and associated marks are the property of ArenaNet, LLC or NCSoft Corporation. This project is an independent fan-made tool and contains no game assets. When modifying the game folder: always work with backups – the app creates originals and snapshots automatically.
