# GW Reforged Tool — Product Specification (v1.0)

> A modern, professional companion for **Guild Wars Reforged** (the 2026 remaster of Guild Wars 1).
> Inspired by the user's existing *GW2 Tool* (Electron, German-first, dark graphite design, deep feature
> set) and by classic Guild Wars launcher companions (mod management, trade chat/alerts, event
> calendar, builds, live in-game view) — **without multi-account management**.

## 1. Why this exists

The user already has a polished GW2 multi-account launcher. For Guild Wars Reforged they want a tool
that feels like their GW2 tool in quality and depth, but replaces multi-accounting with mods, trade
intelligence, seasonal events, build templates, GWToolbox plugin management and a live in-game
companion view powered by our **own** injected API (ReforgedBridge) — executed with a **modern,
cohesive, professional** interface.

The workspace is the project root `C:\Users\FreakItOut\Documents\GW Reforged Tool`.

## 2. Product pillars (P0 scope for v1.0)

All features below are in scope. Each must be real and functional (no fake success, no lorem ipsum UI,
no "coming soon" placeholders on P0 surfaces).

### 2.1 Dashboard ("Übersicht")
- Mission-control hero with game launch/stop control, live session timer, active args preset selector,
  detected install chip, playtime quick stats.
- Active/upcoming seasonal event card.
- Stat tiles: playtime last 7 days, total sessions, average session length, mods active/pending,
  unread notifications / alert hits.
- 14-day playtime activity chart (custom SVG; keyboard/title accessible).
- Live trade ticker (latest 3–4 messages, newest first), link to Trade view.
- Active mod loadout summary (proxy chips, pending apply, conflicts) with apply shortcut.
- Live-API status card for ReforgedBridge: connected → mini character + HP/energy; disconnected →
  clear setup CTA.

### 2.2 Spiel ("Spiel" / Launcher)
- Single profile only. **No account list, no account switching, no multi-instance.**
- Install detection: config override → Steam library (`app 29720` in `libraryfolders.vdf`) → Windows
  registry → common paths. Reports source, `Gw.exe` path, `Gw.dat` size + modification time, warnings.
  Allow manual `Gw.exe` selection (file picker) and "Neu erkennen".
- Launch with presets (named arg presets; add/edit/delete/select) and free arguments; live argument
  validation (unbalanced quotes, tool-managed flags like `-email/-password/-character`, unknown tokens).
- Optional auto-login (opt-in): `-email <email>` + `-password <encrypted secret>`; optional
  `-character <name>`. Secrets encrypted with Electron `safeStorage`; never stored/logged/exported in
  plaintext. Show security note that command-line args can be seen by local processes.
- **Saved character names:** `game.savedCharacterNames` keeps up to 20 manually saved names (trimmed,
  deduplicated case-insensitively, ≤ 32 chars each). The launcher shows them as a combobox together
  with the bridge character roster; the chosen name goes into `game.characterName` and is passed as
  `-character "<Name>"`. The `-character Reforged` placeholder is only used when the field is empty.
  Guild Wars then either logs in directly or lands in character select, depending on the arguments.
- Robust process tracking: spawn, state machine `stopped → starting → running → stopping`, external
  Gw.exe detection (asynchronous, single-flight `tasklist` probe on Windows) marked as `external`,
  stop (graceful → force kill fallback).
- Optional crash auto-restart: max 2 automatic restarts after abnormal exit (10 s then 30 s), reset on
  manual start/stop. Session history with start/end/duration/reason/exit code (reason: normal, crash,
  stopped, unknown). Playtime statistics survive restarts.
- Patch detection (`Gw.dat` size/mtime changed) with notification and refreshed info.
- If GWToolbox++ is installed & enabled, the launcher starts `GWToolbox.exe` ~2.5 s after `Gw.exe`
  (GWToolbox injects itself into the running client) and tracks/cleans it up when the game ends.
- Before launching, pending mod loadout changes are applied automatically; failure aborts the launch
  with a clear error.
- Launch log/diagnostics available in Settings; open game folder button.

### 2.3 Mods ("Mods")
Real file-proxy/loader management (no custom code injection, no memory patching). Tools:
| id | kind | install | destination |
|---|---|---|---|
| `gwtoolbox` | loader (official GWToolbox.exe launched alongside game) | auto: latest GitHub release `gwdevhub/GWToolboxpp` (`GWToolbox.exe` + `GWToolboxdll.dll`) | app `tools/gwtoolbox/` |
| `gmod` (gMod, successor of uMod) | d3d9 proxy | auto: latest GitHub release `gwdevhub/gMod` (`gMod.dll`) | app `tools/gmod/gMod.dll` |
| `dxvk` | d3d9 proxy | auto: latest GitHub release `doitsujin/dxvk`, extract `x32/d3d9.dll` from `.tar.gz` | app `tools/dxvk/x32/d3d9.dll` |
| `reshade` | d3d9 proxy | **manual**: user downloads ReShade, imports 32-bit `ReShade32.dll` | app `tools/reshade/ReShade32.dll` |
| `dsoal` | dsound proxy | **manual**: user imports 32-bit `dsound.dll` | app `tools/dsoal/dsound.dll` |

- Cards show status (not installed / installed / update available / error), installed + latest version,
  source link, staged toggle (enabled), actual applied state, install/update/uninstall/open folder.
- Download progress events, version manifests (`version.json`), GitHub API caching; network errors are
  surfaced, never fatal. Manual imports validate PE32/x86 DLL header where applicable.
- **Only one `d3d9.dll` proxy may be enabled at a time** (gmod, dxvk, reshade). Enabling one
  automatically disables the other two (staged); UI explains the swap.
- **TPF library**: import `.tpf`/`.zip` texture mods into app data (multi-select), compute SHA-256,
  dedupe, rename/tag, enable/disable, remove. When gMod is applied, enabled TPF paths are written to
  `<gameDir>/modlist.txt` (one absolute path per line; missing files dropped with warning).
- **Apply loadout** (requires game stopped; refuses while running): backup originals once to app data
  (`mods/originals`), then for each managed target (`d3d9.dll`, `dsound.dll`, `modlist.txt`) either copy
  the enabled payload or restore the original/remove the file. Snapshot backup list (last 20) with
  restore action. Compute `needsApply`, `appliedAt`, `appliedGameDir`, per-tool `applied`, and conflict
  list (`missing-game`, `game-running`, `missing-install`, `proxy-conflict`, `no-mods`, `missing-tpf`,
  `game-dir-changed`).
- **Game folder move:** when the configured game folder changes, the applied state no longer matches:
  `modsState.appliedGameDir` differs from the current folder → conflict `game-dir-changed` and
  `needsApply` is set (also when managed files are missing or hashes do not match; a zero-managed-file
  Apply does not flag `game-dir-changed`). A banner in Mods, Spiel and Übersicht offers a one-click
  re-apply. Backups record the `gameDir` they were made from; originals are kept per folder (originals
  of an old folder are archived under `mods/originals/archive/<hash>/`) and are archived **before** any
  unlink/replace (an archive failure aborts Apply/restore without touching originals or game files).
  Restoring a backup from another folder is rejected with `game_dir_mismatch` (legacy backups without
  `gameDir` only after a folder change; allowed when there is no change evidence). After a folder reset,
  persisted old-folder ownership hashes are ignored so identical files in the new folder are captured as
  originals. A failed restore rolls back `.orig` bytes, manifest, game files and state. Legacy state
  without folder info is adopted when the hashes match.
- UI: safety explanation, conflicts banner, progress, backups section, confirm dialogs for destructive
  actions, and clear hints that the game folder is only modified on explicit "Loadout anwenden".
- Never touch the real game folder during development/tests. Tests use temp directories only.

### 2.4 GWToolbox++ plugins ("Mods" card)
- Reads the local GWToolbox++ profile `Documents\GWToolboxpp\<COMPUTERNAME>` (overridable via
  `GW_REFORGED_GWTOOLBOX_PROFILE`).
- Lists `plugins/*.dll` with size, modification time, enabled state and whether a config exists.
- Toggles plugins by editing `enabled_plugins` in `configs/default/modules/Plugins.json`; edits are
  atomic with a `.bak` backup and preserve unknown keys.
- World Completion preset in `plugins/World Completion.json`: `optimization_quality` (0 Fast,
  1 Balanced, 2 Thorough), `randomized_restarts` (0–64), `relaxation_passes` (0–32).
- Writes are blocked while Guild Wars or GWToolbox is confirmed running (mutations await a fresh async
  process probe; a probe failure counts as "not confirmed running" – fail-open, documented). Changes
  take effect after a GWToolbox restart. Read-only RPCs, system check and diagnostics never block the
  main thread.
- RPCs: `gwtoolbox:getState`, `gwtoolbox:setPluginEnabled`, `gwtoolbox:setWorldCompletionSettings`.

### 2.5 Handel ("Handel")
- Live trade chat for **Kamadan** (`wss://kamadan.gwtoolbox.com/`) and **Ascalon**
  (`wss://ascalon.gwtoolbox.com/`), independent connections with exponential reconnect backoff
  (1 s → 30 s) and status per channel. Initial history from `https://<channel>.gwtoolbox.com/m`.
- Message model `{t,s,m}` (+ optional `r` retract). Deterministic ids + dedupe. Persist last
  `historyLimit` messages per channel (JSONL), reload on start; `trade:history` search.
- Feed UI: newest first, virtualized list, channel/intent badges (WTS/WTB/WTT), sender, time, search,
  channel + direction filter, pause feed toggle (UI freeze), highlight alert keywords, parsed price
  chips (`1e`, `2k`, `750g`, `5 arms`, …), copy message button. Empty/connecting states.
- **Trade alerts**: CRUD rules (name, enabled, channels[], direction any/wts/wtb, mode contains/regex,
  pattern, caseSensitive, actions desktop/sound/discord). Evaluated against every incoming message.
  Hits: last 50, event to renderer (`trade:alert`), notification-center entry, OS notification
  (if desktop notifications enabled and not in quiet hours), renderer chime (sound action), Discord
  webhook embed (if enabled + secret). Invalid regex rejected in UI and ignored safely by backend.
- **Trader quotes**: poll `https://kamadan.gwtoolbox.com/trader_quotes` every
  `traderRefreshSeconds` (default 30, min 10); merge `buy`/`sell` maps; names resolved from bundled
  `trader-items.json` (230 keys); group materials / runes / dyes / other; format prices (`600g`, `5k`),
  show last update + refresh button; watchlist pinning persisted in config. Cache snapshot on disk;
  fall back to cache, never crash offline.
- **Trader price alerts** (`trade.quoteAlerts`, max 100): each alert has `id`, trader `key`, display
  `name` (empty → resolved name), `enabled`, `direction` `above|below`, `price` (> 0, ≤ 1e9 gold),
  `actions` `{desktop,sound,discord}` and `createdAt`. They are evaluated **edge-triggered on fresh
  live quote snapshots only** with `price = entry.sell ?? entry.buy` (`above` fires at `>=`, `below`
  at `<=`) and re-arm when the condition becomes false again; edited or re-enabled alerts re-arm too
  (fingerprint `{key,direction,price}` plus enabled transitions). Every hit always shows an in-app
  toast („Preisalarm: {name}“ / „{price} g · {condition}“) independent of the configured actions, adds
  a hits-card entry and a backend notification-center entry, plays the sound only if
  `actions.sound && notifications.sound`, posts to the Discord webhook from the backend (if
  `actions.discord` and Discord is enabled), and emits `trade:quoteAlert` `{alert, entry, price, at}`.
  UI: price alarm form on quote rows, alert list with toggle/delete, item autocomplete in the alert
  editor, virtualized trade feed.

### 2.6 Ereignisse ("Ereignisse")
- Seasonal Guild Wars calendar (14 entries, 19:00 UTC boundaries) as our own data in
  `src/shared/domain/events.ts`. Computed for the current year: active first, then upcoming, then roll
  over to next year for countdowns.
- Hero for active events with countdown to end; timeline/cards with description, local dates, countdown
  to start, wiki link (external browser).
- Notifier: at `start - notifyMinutesBefore` (once per event occurrence, persisted), desktop
  notification + notification-center entry if enabled. Configurable enabled/notifyOnStart/minutes.
- German event descriptions are authored in the renderer i18n (English originals as fallback).

### 2.7 Builds ("Builds")
- Real Guild Wars **skill template codec** in shared TypeScript: LSB-first bit stream, custom base64
  alphabet `ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=`, header 14 (4 bits),
  version 0, profession bits formula, attributes, 8 skills. Round-trip tested against known templates.
- Attribute point calculator: rank 0–12, costs `[1,2,3,4,5,6,7,9,11,13,16,20]`, max 200 points.
- Bundled catalog (`src/shared/data/skills.json`, 2,100 skills, 10 professions, 42 attributes) – own
  data of this project. Catalog is served once via `builds:getState`.
- Builder UI: profession selectors (profession-colored), attribute rows for both professions with
  steppers, budget ring/bar, 8 skill slots with searchable skill picker (filter by profession / elite /
  attribute / text), skill detail tooltips, live template code with copy + import/paste decode, notes,
  tags, save/delete/duplicate, validation (8 skills, points ≤ 200, ranks ≤ 12, ids valid).
- Persist builds in `builds.json`. "Im Spiel anwenden" sends the code through ReforgedBridge.

### 2.8 Kompass ("Kompass" — own Live-API & Focus HUD)
- Live API is **only our own ReforgedBridge** (see `docs/BRIDGE_SPEC.md`); `api.mode` is
  `'bridge' | 'off'` and `api.bridge.enabled` toggles the bridge itself.
- Live view shows: connection status + port + capabilities; character info + character switch;
  HP/energy bars; level/XP; instance/map; currencies (Luxon/Kurzick/Imperial/Balthazar current+max);
  title progress; party/hero loadout; quest log; account/PvP stats; inventory (named and unnamed items);
  nearby entities; skill bar; event feed; native chat; guild & friends; effect remaining times.
  Graceful empty/disconnected state with setup help and a link to the GWCA docs.
- **Ping is honestly unavailable** ("n/v" / "Nicht verfügbar" with tooltip): no safe ping read exists
  in hookless or GWToolbox mode, `metrics.pingMs` stays `null`.
- **Focus HUD**: compact frameless, transparent, always-on-top, draggable window (`#hud` route in the
  same renderer bundle) showing character, HP/energy, map, live session timer, active event/alert ticker
  and a close button. Open state is `window.hudOpen` (RPC `hud:setOpen`); toggle from
  Kompass/Dashboard/Settings/tray; single instance; `GW_REFORGED_NO_HUD=1` honoured.
- Apply build and switch character actions via the bridge.

### 2.9 Wissen ("Wissen")
- Guild Wars Wiki search via MediaWiki API (`https://wiki.guildwars.com/api.php`, main process only),
  results with cleaned snippet + external open. Curated quick links (Wiki, PvX, GWToolbox, GWCA,
  Reforged news). Offline-friendly error state.

### 2.10 Einstellungen ("Einstellungen")
- Sections: Darstellung (mode, accent preset, density, language), Benachrichtigungen (desktop, sound,
  quiet hours, Discord webhook set/clear + enabled, test notification), Autostart, **Eigene API**
  (mode ReforgedBridge/Aus, bridge enabled, inject on launch, poll interval, entity range/max entities,
  status), **Updates** (auto check, repo/feed URL, manual check, status), **System** (auto-minimize on
  game start, "System prüfen" results, diagnostics package export), Daten & Sicherung
  (export/import backup without secrets, open user data/logs/backups, logs tail, diagnostics report),
  Über (versions, credits, licenses, disclaimer).
- Backup export/import JSON of config + builds. No secrets, no passwords, no webhook. Import writes
  builds first, then config; a failure of either step rolls back so config, builds and files stay
  consistent.

### 2.11 Diagnose
- **Diagnostics report** (`app:diagnostics`) with 9 stable check ids: `game-install`,
  `game-executable`, `encryption`, `trade-kamadan`, `trade-ascalon`, `refbridge`, `mods-state`,
  `config-writable`, `autostart`.
- **System check** (`app:systemCheck`): `SystemCheckReport { generatedAt, groups }` with groups
  `app`, `system`, `gpu`, `storage`, `game`, `mods`, `bridge`, `gwtoolbox`, `trade`; every check has a
  status `ok | warn | error | info`. Shown in Settings → System.
- **Diagnostics package export** (`diagnostics:exportPackage`, Settings → System/Diagnose): native save
  dialog, writes a ZIP `GW-Reforged-Tool-Diagnose-YYYYMMDD-HHmmss.zip` containing `manifest.json`,
  `diagnostics.json`, `system-check.json`, `config.redacted.json`, `state.redacted.json`,
  `app.log.txt` (tail ≤ 2 MB), `bridge.log.txt` (tail ≤ 2 MB), `bridge-discovery.json` (without
  token) and `gwtoolbox.json`. It never contains `secrets.json`, `trade-history.jsonl` or backups.
  Secret-ish keys keep their key but string values become `"[REDACTED]"`; the headers
  `X-Reforged-Token`, `Cookie` and `Set-Cookie` are redacted; logs are redacted before capping; all
  JSON artifacts pass through `redactPackageJson`.

### 2.12 Global shell
- Custom titlebar area (native window controls overlay on Windows; drag region), left sidebar with
  brand + grouped navigation + live status footer, contextual topbar with title, command palette
  trigger (`Strg+K`), notification bell/panel, quick launch button. Tray icon with Open / Start/Stop /
  HUD / Quit. Single instance lock. Native theme-aware titlebar overlay color.
- **Auto-minimize:** `window.autoMinimizeOnGameStart` (default false) minimizes the main window only
  when the app's own launch (including crash auto-restart) transitions `starting → running`
  (`shouldAutoMinimize(enabled, prev, next)`); never for externally detected/already-running games or
  resumed/reconciled sessions. The HUD is untouched and there is no automatic restore.
- Command palette: fuzzy search navigation, quick actions (launch/stop, apply loadout, toggle theme,
  open data folder, new build, open HUD, rescan API…), keyboard-first (`↑↓`, `Enter`, `Esc`).
- Notifications: backend notification center (max 100 persisted), bell with unread badge, popover,
  mark all read, clear; OS notifications via Electron `Notification`; quiet hours; renderer toasts for
  action feedback.
- i18n: German default, English complete; instant switch; locale-aware `Intl` date/number formatting.
- Accessibility: keyboard operability, visible focus, ARIA labels/roles, `prefers-reduced-motion`,
  contrast-checked palettes.
- Onboarding: light first-run welcome modal on Dashboard (3 bullets + "Los geht's") if
  `window.onboardingDone` is false, with buttons to detect game / open Mods / finish. Dismiss persists.

## 3. Non-goals (v1)
- Multi-account management, account switching, multi-instance launching.
- Memory reading, custom DLL injection, automation/botting, gameplay advantages, packet manipulation
  (the ReforgedBridge is our own read-only API built on GWCA, see `docs/BRIDGE_SPEC.md`).
- Cloud sync/accounts, telemetry, auto-update server.
- Loading third-party .NET assemblies or plugins into our process.
- Exact parity with every classic Guild Wars companion screen (Guild Wars executable archive
  management, DirectSong, Graph build sync, party search, market listings, screen placer).

## 4. Ethical & legal guardrails
- Fan-made tool, not affiliated with ArenaNet or NCSoft.
- Mods are applied only via official, documented proxy/loader mechanisms (gMod README's `d3d9.dll`
  rename method, GWToolbox's own executable, DXVK/DSOAL/ReShade DLL proxies). No injection.
- Never modify files in the game directory without explicit user action, and always keep originals.
- Never log, display, or export secrets. Passwords / webhook only via encrypted store.
- Respect third-party licenses (MIT): notices in `docs/THIRD_PARTY_NOTICES.md`.

## 5. Acceptance criteria (v1 done)
1. `npm run typecheck`, `npm test`, `npm run build` pass; Electron app launches and renders all views
   without console errors.
2. Every RPC in `src/shared/contracts.ts` is implemented and handled without unhandled rejections.
3. Unit tests cover: config defaults/migration, arg validation, codec round-trips + known templates,
   attribute points, trade parsing/alerts, event windows, price formatting, mod loadout logic against a
   temp game dir, bridge normalisation, trade alert matching, quote alerts, diagnostics package.
4. Playwright Electron smoke test: bootstrap, navigate every view, create/save/delete a build, create a
   trade alert, toggle theme, open command palette — with screenshots in `docs/screenshots/`.
5. Visual QA: dark + light themes and accent variations look intentional and polished at 1440×900 and
   1280×800; no overflow/truncation/clipped text; consistent spacing/typography.
6. Packaging (`electron-builder --dir`, and installer/portable if feasible) produces a runnable app.
7. Reviewer + QA sign-off with no unresolved P0/P1 findings; final report lists evidence and limits.
