# Changelog

All notable changes to **GW Reforged Tool** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

_Nothing yet._

## [1.1.1] - 2026-12-30

Hotfix release for GWToolbox 8.35 incompatibility and a game exit crash with GWToolbox.

### Added

- Launcher starts GWToolbox++ with `/localdll /pid <game pid>` so the managed copy in `tools/gwtoolbox/` is loaded instead of the self-updating copy in `Documents\GWToolboxpp\`.
- `GWTOOLBOX_PINNED_TAG = '8.34_Release'` in `src/main/services/modsService.ts`: GWToolbox install/update resolves the exact GitHub tag `8.34_Release` (no fallback to `latest`).
- Regression tests for the launcher args, the pinned GWToolbox tag and the Rust safe-read/window-lifecycle guard (Rust tests 67; Vitest 76 files / 1198 tests, unit 51/941, UI 25/257).

### Changed

- GWToolbox++ is pinned to **8.34** (`8.34_Release`) because 8.35 replaced the legacy C++ `gwca.dll` with a new C API, which breaks C++ GWCA plugins like WorldCompletion v0.6.1 (`LoadLibraryW`), and has an open upstream crash-on-exit (`gwdevhub/GWToolboxpp#2791`, `OnUiRoot_UICallback`). Existing self-updated 8.35 copies in `Documents\GWToolboxpp\` are no longer loaded.
- All game-memory reads in `native/refbridge/src/gwca.rs` use safe process reads (`ReadProcessMemory` on the own process) instead of raw pointer dereferences; new window lifecycle guard stops all GWCA/game-memory calls once the visible Guild Wars main window disappears (actions rejected with `action rejected: game window is closing`).
- New `native/dist/win-x86/refbridge.dll`: **608,768 B**, SHA-256 `F4CCD717C309086DAAC3C3E5E32798AD4F19795DF38753F9897CEE155F49350A` (other 4 bridge files unchanged).

### Fixed

- Game crash on exit with GWToolbox caused by raw game-memory reads during game teardown in `refbridge.dll` (access violation; older 8.34 crash dumps).
- WorldCompletion.dll no longer fails to load (kept on GWToolbox 8.34 with legacy C++ GWCA exports).

### Security

- `serde_json` remains at 1.0.157; Rust audit passes without ignores. No new external runtime dependencies.

### Tests

- Vitest: **76 files / 1198 tests** (unit 51/941, UI 25/257).
- Rust: **67 tests** (28 bridge + 17 core + 13 protocol + 5 injector + 4 mock) – backend report; `verify-package.mjs --build-only` 13/13.
- Electron E2E for v1.1.1: pending QA re-run against the 1.1.1 build.

## [1.1.0] - 2026-12-29

Feature and convenience update: 24+ user-approved improvements on top of 1.0.0.

### Added

- **First-run language auto-detection**: a fresh profile (no `config.json` yet) starts in German when the OS display language is German, otherwise in English; an existing config keeps its stored locale. Env override `GW_REFORGED_UI_LOCALE=de|en`.
- **Auto-updater comfort**: background check repeats every 24 h while the app is running; the tray menu shows „Update verfügbar: vX.Y.Z“ (EN: „Update available: vX.Y.Z“) which jumps to Settings → Updates; new option `update.installOnQuit` (default off) installs a downloaded, verified update on quit.
- **Focus HUD controls**: opacity 30–100 % (`window.hudOpacity`), click-through (`window.hudClickThrough`), remembered position/size (`window.hudBounds`, clamped to the nearest connected display on multi-monitor setups) with reset to centered on the primary display. RPCs `hud:getOptions`, `hud:setOptions`, `hud:resetPosition`; pure geometry in `src/shared/domain/hudGeometry.ts`.
- **Trade trends**: 7-day price history per trader key (`price-history.jsonl`, `trade:priceHistory`, max one sample per 15 min, 14-day retention) with Min/Max/Median/Δ/range sparklines for watchlist quotes.
- **Trade history CSV export** (`trade:exportCsv`): UTF-8 with BOM, RFC 4180 quoting, columns `timestamp,channel,sender,message,id`, native save dialog.
- **Font size 85–130 %** (`theme.fontScale`, Settings → Appearance), clamped in shared `src/shared/domain/theme.ts`.
- **GWToolbox++ binary verification**: PE32/x86 check, Authenticode status (PowerShell `Get-AuthenticodeSignature`) and SHA-256 of `GWToolbox.exe`, shown in the Mods card; informational only, never blocks GWToolbox++ start.
- **Inventory valuation in Kompass**: values inventory items against the current trader quotes (only items with a known quote; shows „X von Y bewertet“).
- **Accessibility**: status indicators use shapes/text in addition to colour, `role=group` on grouped controls, and a keyboard-shortcut overview in Settings.
- **"Problem melden" button**: creates the redacted diagnostics ZIP and copies a summary to the clipboard; no telemetry is sent.
- **Onboarding first-steps checklist** to get started (detect game, mods, live API, etc.).
- **Lazy-loaded views**: renderer views are code-split (faster startup, smaller main bundle).
- **Localized backend error messages** (DE/EN); the original English text is kept as detail.
- **Repository infrastructure**: SHA-pinned GitHub Actions, separate Rust CI job, production npm audit gate + full audit report, Rust advisory scan, Dependabot (npm/Cargo/Actions), release automation workflow with dry-run, `SHA256SUMS.txt`, build-provenance attestations, `CHANGELOG.md`, `SECURITY.md`, `CONTRIBUTING.md`, `docs/RELEASE_CHECKLIST.md`, issue/PR templates, `README.en.md`, GitHub Discussions.
- **Beta/test channel** via the existing custom `feedUrl` (e.g. a prerelease `latest.json`); updates remain full-package downloads with SHA-256 verification (no delta/blockmap patching; the blockmap is metadata only).

### Changed

- Renderer views are loaded lazily (code splitting).
- Backend error messages are localized in the UI for German and English.
- Unnamed inventory items/entities stay visible with the „(Name nicht lesbar)“ placeholder plus model id.
- Update check repeats automatically every 24 h; tray shows an update hint.

### Fixed

- **Native bridge rebuilt with `serde_json` 1.0.157** (was 1.0.150); the three `rustsec/audit-check` ignores (`RUSTSEC-2026-0649`, `-0650`, `-0659`) were removed from `.github/workflows/ci.yml`. New `refbridge.dll`: 600,064 B, SHA-256 `87468c907e5a2dc5bb9a9e047e26eb80676d6ed5ca4494186d3dac579c1393d8`.
- HUD: restoring/clamping on display changes never moves the HUD off-screen.
- Windows focus/geometry edge cases handled in `src/shared/domain/hudGeometry.ts` (multi-monitor virtual-screen coordinates may be negative).

### Security

- Rust advisory scan now passes without ignores (`serde_json` 1.0.157 fixes RUSTSEC-2026-0649/-0650/-0659).
- `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities in production dependencies; full audit reports 8 dev-only tooling findings (non-blocking).
- Diagnostics ZIP redaction continues to remove secrets, tokens, webhooks and cookies; no telemetry added.

### Tests

- Vitest: **76 files / 1196 tests** (unit 51/939, UI 25/257).
- Rust: **63 tests** (CI native job).
- Electron E2E: **12 flows / 120 steps** passed (0 failed, 374.8 s; QA run on the improvement build); `--smoke` subset 50 steps in 79.5 s. The final E2E re-run against the tagged 1.1.0 build follows.

## [1.0.0] - 2026-12-28

First public release (fresh start after the internal 1.2 line). Includes all changes of the internal,
never-published pre-release iterations 1.0.1 and 1.0.2.

### Added

- **Own live API ReforgedBridge only** (`api.mode = 'bridge' | 'off'`, bridge-only Focus HUD, `window.hudOpen`, RPC `hud:setOpen`).
- **Language selector (Deutsch / English) directly in the left sidebar** (`sidebar-language`), all views incl. HUD.
- **Diagnostics package export** (`diagnostics:exportPackage`): redacted ZIP `GW-Reforged-Tool-Diagnose-YYYYMMDD-HHmmss.zip` with manifest, diagnostics, system check, redacted config/state, log tails (≤ 2 MB each), bridge discovery without token and GWToolbox info; excludes `secrets.json`, trade history and backups.
- **Character auto-login with saved names**: `game.savedCharacterNames` (max 20, trimmed, case-insensitive dedupe, ≤ 32 chars) as a combobox together with the bridge roster; selected name becomes `-character "<Name>"`.
- **Game-folder move detection** for the mod loadout (`appliedGameDir`, conflict `game-dir-changed`, one-click re-apply banner, per-folder originals, `game_dir_mismatch` guard).
- **Unreadable-name placeholders**: unnamed inventory items and entities are kept (`name: null`) and shown as „(Name nicht lesbar)“ with model id.
- **Honest ping display**: no safe read exists in hookless/GWToolbox mode → `metrics.pingMs` is always `null`, tile shows „n/v“ / „Nicht verfügbar“.
- **GWToolbox++ plugin management**: plugin list/toggles (`enabled_plugins` in `configs/default/modules/Plugins.json`) and World Completion preset (`optimization_quality`, `randomized_restarts`, `relaxation_passes`) via `gwtoolbox:*` RPCs.
- **Trader price alerts** (`trade.quoteAlerts`, max 100, edge-triggered on fresh live quotes, event `trade:quoteAlert`, toast + notification center + optional Discord webhook), item autocomplete and virtualized trade feed.
- **Auto-minimize on own game start** (`window.autoMinimizeOnGameStart`) and **grouped system check** (`app:systemCheck`, Settings → System).

### Changed

- Config migration: legacy API mode values map (`auto` → `bridge`, removed external API mode → `off`), old HUD flag migrates to `window.hudOpen`, legacy provider blocks are stripped silently.
- Diagnostics now has exactly 9 check ids: `game-install`, `game-executable`, `encryption`, `trade-kamadan`, `trade-ascalon`, `refbridge`, `mods-state`, `config-writable`, `autostart`.
- Skill catalog (`skills.json`), build-template codec (`buildCodec.ts`) and seasonal event calendar (`events.ts`) are this project's own data/implementation.

### Fixed

- **Taskbar / Start Menu icon (Windows)**: separate app ids for installed (`de.freakitout.gwreforgedtool`), portable (`.portable`, own product name `GW Reforged Tool Portable`, transient Start Menu entry removed on exit via `portableShortcut.ts`) and dev/E2E (`.dev`); AUMID is logged at startup.
- **Crash hotfix**: the worker UI-frame ping read (`GW_UI_GetFrameByLabel(L"DnStat")` + `GW_UI_GetFrameContext`) was removed; hooks mode logs `bridge mode: GWCA hooks enabled (no GWToolbox detected)`.
- **Native game decoder FFI removed** (fixes the crash / GWToolbox "Plugins used" dialog of earlier builds); fallback cleaner strips format/colour markers and encoded glyph runs.
- **Collector performance**: entity-range pre-filter, single 0x1C0-byte agent header block read with pure parser, chat ring text cache, single-block inventory bag pointer read, zero-client WS broadcast idle.
- **Electron main**: async single-flight `tasklist` probe (3 s timeout) instead of blocking `execFileSync`; rescan backoff (10 s → 20 s → 40 s → cap 60 s) for the live-API discovery.
- **Keyboard-layout guard**, **auto-enter via „Spielen“ click**, auto-login/build/live-data fixes.

### Security

- Diagnostics package redacts secret-ish keys (`"[REDACTED]"`), headers `X-Reforged-Token`/`Cookie`/`Set-Cookie` and logs before truncation; never includes `secrets.json`, `trade-history.jsonl` or backups.
- Passwords and webhooks are stored encrypted via Electron `safeStorage`; renderer CSP, `contextIsolation`, `sandbox`, IPC allowlists unchanged.
- `npm audit --omit=dev`: 0 vulnerabilities in production dependencies at release time.

### Tests

- Vitest: **57 files / 1027 tests** (unit 43/851, UI 14/176) at the release build; Rust: **63 tests**; Electron E2E (QA): **12 flows / 110 steps – 110 passed, 0 failed, 0 skipped in 360.3 s**.

Pre-release iterations v1.0.1 and v1.0.2 were internal, never published, and are included in 1.0.0.
