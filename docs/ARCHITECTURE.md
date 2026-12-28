# Architecture

## 1. Stack

| Layer | Choice |
|---|---|
| Shell | Electron 45 (Node 22+, Chromium), `electron-vite` 6, Vite 7 |
| Renderer | React 19 + TypeScript 5.9, Zustand 5, lucide-react icons, Inter Variable + JetBrains Mono (bundled via `@fontsource-variable`, imported in renderer entry) |
| Main / preload | TypeScript compiled by electron-vite (CJS output in `out/main`, `out/preload`) |
| Shared domain | Pure TypeScript in `src/shared` (types, codec, parsers, data JSON) imported by main, preload types and renderer |
| Tests | Vitest 5 (node env default; renderer tests opt into jsdom with `// @vitest-environment jsdom`), `@testing-library/react`, Playwright (`playwright-core` `_electron`) for E2E |
| Packaging | electron-builder 26 (`nsis`, `portable`, `dir`) |

No native Node addons. Downloads/archives use global `fetch` and the `tar` package (extract DXVK
`.tar.gz`); ZIP creation for the diagnostics package is implemented in `src/main/services/zip.ts`
(pure Node, stored entries + CRC32). `safeStorage` for secrets, `Notification`, `Tray`, `screen`,
`dialog`, `shell`, `app.setLoginItemSettings`.

## 2. Process model

```
┌──────────────────────────── Electron main (src/main) ────────────────────────────┐
│ index.ts ─ window/tray/menu/lifecycle ─ ipc.ts (single 'gw:invoke' handler)       │
│ services: config, secrets, logger, notifications, game(detect/launcher/process/   │
│           sessions), mods(catalog/install/loadout/backups), gwtoolbox(plugins),   │
│           trade(ws/history/alerts/quotes/webhook), events, builds, wiki, backup,   │
│           bridge(discovery/normalize/service/hud), diagnostics(+package),          │
│           systemCheck, update                                              │
│ shared: contracts, domain/{buildCodec,trade,events,args,autoMinimize}, data/*       │
└───────────────┬───────────────────────────────────────────────┬───────────────────┘
      ipcRenderer.invoke('gw:invoke', channel, payload)    webContents.send('gw:event:<name>', payload)
                │                                               │
        preload (src/preload/index.ts, contextBridge → window.gw)  — sandboxed, no Node APIs
                │                                               │
┌───────────────▼──────────────── React renderer (src/renderer) ────────────────────┐
│ main.tsx → App (shell + router by ViewId) │ #hud → HudApp (compact focus overlay)   │
│ store (Zustand), bridge wrapper, i18n de/en, views, components, design tokens CSS   │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

- All network access and filesystem access happens in main. Renderer CSP: `default-src 'self'`,
  `script-src 'self'`, `img-src 'self' data: https:`, `connect-src 'self'`, no frames/objects.
  (Injected only into production build by `productionCsp()` plugin in `electron.vite.config.ts`.)
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` for all windows.
- External URLs are opened with `shell.openExternal` only after validating `https:`/`http:` scheme.
- Renderer never receives secret values; only `SecretsStatus` booleans.

## 3. Directory layout & ownership (mutex)

```
package.json, tsconfig*.json, electron.vite.config.ts, vite.renderer.config.ts, vitest.config.ts,
electron-builder.yml, .gitignore, scripts/postinstall.js        → commander (config), devops may change build files later
docs/**                                                          → commander + each role's reports (own files)
docs/reference/**                                                → research artifacts (not shipped)
src/shared/contracts.ts                                          → commander (backend may extend additively, never break)
src/shared/** (domain, data, channels)                           → backend (frontend only imports)
src/main/**                                                      → backend
src/preload/**                                                   → backend
src/renderer/**                                                  → frontend
tests/unit/**, tests/integration/**                              → backend (unit) / QA (e2e, acceptance)
tests/ui/**                                                      → frontend (optional) / QA
docs/qa/**, tests/e2e/**                                         → QA
scripts/** (packaging, icons)                                    → devops
```

No role edits another role's files. Contract changes go through the commander (additive extensions are
allowed in `src/shared/contracts.ts` only if reported to the commander immediately).

## 4. Shared domain modules (backend implements, frontend consumes)

| Module | Purpose |
|---|---|
| `src/shared/contracts.ts` | All IPC/domain types (source of truth) |
| `src/shared/domain/buildCodec.ts` | `encodeSkillTemplate(...): string`; `decodeSkillTemplate(code): ... \| null`; `getUsedAttributePoints(attributes): number`; constants `ATTRIBUTE_RANK_COSTS`, `MAX_ATTRIBUTE_POINTS = 200`, `MAX_RANK = 12` |
| `src/shared/domain/trade.ts` | `parseTradeIntent(text)`, `matchesAlertRule(alert, message)`, `parsePriceHints(text)`, `formatGold(price)`; type `PriceHint` |
| `src/shared/domain/events.ts` | `EVENT_DEFINITIONS` + `computeEvents(now)` (active + upcoming, sorted, countdowns) |
| `src/shared/domain/args.ts`, `argsTokenizer.ts` | Launch-argument tokenizing, validation and building |
| `src/shared/domain/autoMinimize.ts` | `shouldAutoMinimize(enabled, prev, next)` – true only when enabled and the state transitions into `running` from another state (own launch incl. crash auto-restart; external/resumed sessions never call it) |
| `src/shared/domain/buildValidation.ts`, `util.ts` | Build validation helpers, shared utilities |
| `src/shared/data/skills.json` | `BuildCatalog` (2,100 skills, 10 professions, 42 attributes) – own data |
| `src/shared/data/trader-items.json` | `Record<string,string>` trader quote key → item name (230 entries) |

The skill catalog, the build-template codec and the seasonal event calendar are this project's own
implementation and data (see `docs/THIRD_PARTY_NOTICES.md`).

## 5. Main-process services (`src/main/services/`)

| Service | Responsibilities |
|---|---|
| `configService.ts` | defaults, load/migrate/save atomic (tmp + rename, `.bak`), deep merge patch, validation/clamps, emits `config:changed`; owns `Config` type; helper `getConfig()` |
| `configValidation.ts` | pure validation/clamping of `AppConfig` patches (incl. `api.mode` `bridge`\|`off`, saved character names, quote alerts) |
| `secretsService.ts` | safeStorage encrypt/decrypt JSON file `secrets.json` (base64), status, never log values |
| `logger.ts` | append-only `logs/app.log` with size rotation (~2 MB, keep 2), in-memory ring buffer 300 lines, redaction of password/webhook patterns, `tail(n)` |
| `notificationService.ts` | notification center (persist `notifications.json`, max 100), desktop Notification (respect quiet hours/settings), `notify()`, emit `notifications:changed` |
| `discordWebhook.ts` | Discord webhook posting (allow-listed hosts, serial queue + rate limit) used by trade and quote alerts |
| `gameDetect.ts` | pure-ish detection: config path, Steam `libraryfolders.vdf` parsing (app 29720), registry via `reg query`, common paths; `GameInstallInfo`; patch baseline |
| `gameLauncher.ts` | args tokenizer/validator/builder, spawn/stop/state machine, asynchronous single-flight `tasklist` probe (only while stopped or tracking an external session), GWToolbox side-launch, crash auto-restart, sessions/playtime persistence (`sessions.json`), auto-minimize on entering `running`, emits status/session events |
| `keyboardLayoutGuard.ts` | remembers the active Windows keyboard layout before `Gw.exe` starts and posts `WM_INPUTLANGCHANGEREQUEST` to the game window (up to 180 s) when Guild Wars switches it |
| `characterAutoEnter.ts` | opt-in: after a character switch, waits for character select of the new process, focuses the window and clicks „Spielen“ proportionally |
| `modsService.ts` | tool registry, GitHub latest-release resolution + cache, downloads (progress), DXVK tar extraction, manual DLL import validation (PE32/x86), TPF library, loadout staging/apply/restore, backups, conflicts (incl. `game-dir-changed`); emits `mods:state`, `mods:progress` |
| `gwtoolboxService.ts` | GWToolbox++ plugin management in the local profile (`Documents\GWToolboxpp\<COMPUTERNAME>`): lists `plugins/*.dll`, toggles `enabled_plugins`, World Completion settings, atomic writes + `.bak`, mutations await a fresh async process probe and stay blocked while GW/GWToolbox is confirmed running (probe failure = not confirmed, fail-open) |
| `tradeService.ts` | WS clients (per channel) + REST history + persistence + dedupe/ring, trade alerts and edge-triggered quote alerts, Discord webhook; emits `trade:message/status/alert/quoteAlert` |
| `quotesService.ts` | trader_quotes fetch/merge/normalize/cache, periodic refresh; emits `trade:quotes` |
| `eventsService.ts` | compute events, notifier threshold crossing, scheduled minute ticker; emits `events:state` when active set changes |
| `buildsService.ts` | CRUD on `builds.json`, validation with codec + catalog, emits `builds:state` |
| `bridgeDiscovery.ts` | reads `bridge-<pid>.json` discovery files, stale-entry cleanup, port/token lookup (loopback only) |
| `bridgeService.ts` | REST/WS client for ReforgedBridge, polling, snapshot state, inject/rescan/actions (apply build, set character, party loadout); emits `bridge:state` |
| `bridgeNormalize.ts`, `liveNormalize.ts` | normalisation of raw bridge payloads into `BridgeSnapshot` / shared live view models |
| `hudController.ts` | Focus-HUD window lifecycle (`hud:setOpen`, config `window.hudOpen`, idempotent, `GW_REFORGED_NO_HUD=1` honoured) |
| `systemCheck.ts` | `app:systemCheck` report: grouped checks (`app`, `system`, `gpu`, `storage`, `game`, `mods`, `bridge`, `gwtoolbox`, `trade`) with status `ok`/`warn`/`error`/`info` |
| `diagnostics.ts` | checks with stable ids (`game-install`, `game-executable`, `encryption`, `trade-kamadan`, `trade-ascalon`, `refbridge`, `mods-state`, `config-writable`, `autostart`) |
| `diagnosticsPackage.ts` | builds the redacted diagnostics ZIP (manifest, diagnostics, system check, redacted config/state, log tails, bridge discovery without token, GWToolbox info) |
| `zip.ts` | minimal ZIP writer (stored entries, CRC32) used by the diagnostics package |
| `backupService.ts` | export/import config+builds (no secrets), open folders, diagnostics report, logs |
| `updateService.ts` | update check (GitHub Releases or custom `latest.json` feed URL), download with SHA-256 verification, install/restart |
| `wikiService.ts` | MediaWiki search proxy with timeout/cleanup |
| `paths.ts`, `stateStore.ts`, `fsUtil.ts`, `common.ts` | path derivation, persisted runtime state, atomic file helpers, shared types |
| `ipc.ts` | registers `gw:invoke`, validates channel against handler table, error wrapping, typed helper `broadcast(event, payload)`, initialises services in dependency order, cleans up on quit |
| `windows.ts` | main window (titleBarOverlay), tray, HUD window, single instance, navigation from tray, theme overlay colors |
| `menu.ts`, `navigation.ts` | minimal app menu, tray/navigation targets |

Service construction: keep a single `AppContext` object in `index.ts`/`ipc.ts` wiring config, logger,
notifications, events etc. Avoid giant circular imports; use event callbacks or a tiny emitter.

## 6. Persistence (under `app.getPath('userData')`, app name "GW Reforged Tool")

| File | Content |
|---|---|
| `config.json` (+ `.bak`) | `AppConfig` (no secrets) |
| `secrets.json` | `{ gamePassword?: enc, discordWebhook?: enc }` via safeStorage |
| `builds.json` | `BuildRecord[]` |
| `sessions.json` | `PlaySession[]` (keep 500 newest) |
| `notifications.json` | `AppNotification[]` (keep 100 newest) |
| `state.json` | internal runtime state: last known `Gw.dat` mtime/size, event notification ledger, applied mods state (`modsState`: enabled map, tpf mods, appliedAt, appliedGameDir, needsApply), trade quote cache metadata |
| `mods/tpf/*` | imported texture mods |
| `mods/originals/*` | pristine copies of managed game-dir files + `originals.json` (per game folder; archived originals under `mods/originals/archive/<hash>/`) |
| `backups/mods/<id>/` | loadout snapshots (manifest incl. `gameDir` + files, keep last 20) |
| `tools/<modid>/` | installed tools (GWToolbox, gMod, DXVK, ReShade, DSOAL) + `version.json` |
| `trade-history.jsonl` | persisted trade messages (cap `historyLimit`/channel) |
| `trader-quotes-cache.json` | last trader quotes snapshot |
| `logs/app.log` | application log |

Writes must be tolerant of corrupt/missing files (reset to defaults, log warning). All paths derived
from `app.getPath('userData')` at runtime; tests can inject a temp base dir (services accept a
`ctx` with `userDataPath`).

### Config schema (main groups)

- `api`: `mode: 'bridge' | 'off'`, `bridge: { enabled, injectOnLaunch, pollIntervalMs, entityRange, maxEntities }`.
- `window`: `sidebarCollapsed`, `onboardingDone`, `lastView`, `hudOpen`, `autoMinimizeOnGameStart`.
- `game`: `executablePath`, `extraArgs`, presets, `autoLogin`, `email`, `characterName`, `savedCharacterNames` (max 20, ≤32 chars), `autoRestartOnCrash`, `maxAutoRestarts`, `detectPatches`, `autoEnterCharacter`.
- `trade`: `autoConnect`, `kamadan`, `ascalon`, `historyLimit`, `traderRefreshSeconds`, `alerts`, `quoteWatchlist`, `quoteAlerts` (max 100).
- `notifications`, `discord`, `events`, `update`, `theme`, `locale`.

Config migration on load: legacy API mode values are mapped (`auto` → `bridge`, removed provider
mode → `off`), the old HUD flag is migrated to `window.hudOpen`, and legacy provider config blocks
are stripped silently.

## 7. External endpoints

| Purpose | Endpoint |
|---|---|
| ReforgedBridge (own injected API) | `http://127.0.0.1:5180` (REST) + `ws://127.0.0.1:5180` (WebSocket), token auth, loopback only |
| Kamadan trade history / WS | `GET https://kamadan.gwtoolbox.com/m`, `wss://kamadan.gwtoolbox.com/` |
| Ascalon trade history / WS | `GET https://ascalon.gwtoolbox.com/m`, `wss://ascalon.gwtoolbox.com/` |
| Trader quotes | `GET https://kamadan.gwtoolbox.com/trader_quotes` |
| GWToolbox releases | GitHub API `repos/gwdevhub/GWToolboxpp/releases/latest` |
| gMod releases | GitHub API `repos/gwdevhub/gMod/releases/latest` |
| DXVK releases | GitHub API `repos/doitsujin/dxvk/releases/latest` |
| GW Wiki search | `https://wiki.guildwars.com/api.php?action=query&list=search&...` |
| ReShade download page | `https://reshade.me` (external link only) |

GitHub requests use `User-Agent: GW-Reforged-Tool`, 10 s timeout, in-memory cache 10 min.
`releases/latest` 404/rate-limit → clear error for the action, tool still shows installed state.

## 8. Testing strategy

- Unit (Vitest, node): pure shared domain + service logic with temp dirs and mocked `fetch`/timers.
  Main-process services should be importable without Electron when possible (inject `app`-dependent
  paths/safeStorage wrappers) so unit tests run in plain Node. Keep Electron-specific glue thin in
  `index.ts`/`windows.ts`/`ipc.ts`.
- E2E (QA): push Playwright `_electron.launch({ args: ['.'] })`, or electron executable + `out/main`.
  Use an isolated `--user-data-dir`/env override (support `GW_REFORGED_USER_DATA` env var in main for
  tests) so E2E never touches the real config. E2E must not launch the real game or modify the real
  game folder (only inspect; use a fake game dir / temp files for mods tests).
- Never access the network in unit tests; E2E network checks are informational only.

## 9. Dev commands

```
npm run dev            # electron-vite dev (Electron window with HMR)
npm run dev:renderer   # browser-only preview (frontend fallback demo bridge) on Vite port 5174
npm run build          # typecheck + electron-vite build → out/
npm run start          # electron-vite preview (runs built app)
npm test               # vitest run
npm run package        # electron-builder --dir → release/win-unpacked
npm run dist           # installer + portable
```

Special env vars honoured by main for testing: `GW_REFORGED_USER_DATA` (override userData dir),
`GW_REFORGED_DISABLE_EXTERNAL=1` (skip external Gw.exe polling in tests), `GW_REFORGED_NO_HUD=1`,
`GW_REFORGED_GWTOOLBOX_PROFILE` (override the GWToolbox profile folder).
