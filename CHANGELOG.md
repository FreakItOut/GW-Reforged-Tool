# Changelog

All notable changes to **GW Reforged Tool** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added (repository infrastructure, not part of the 1.0.0 binaries)

- CI hardening: all GitHub Actions pinned to full commit SHAs, separate Rust test/build job, production npm audit gate + full audit report, Rust advisory scan, Dependabot for npm, Cargo and GitHub Actions.
- Release automation workflow (`release.yml`) with dry-run mode, bilingual generated release notes, `latest.json`, `SHA256SUMS.txt` and build-provenance attestations.
- Repository docs: `CHANGELOG.md`, `SECURITY.md`, `CONTRIBUTING.md`, `docs/RELEASE_CHECKLIST.md`, issue and pull-request templates.
- `README.en.md` (complete English README) with a language switcher at the top of both READMEs.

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
