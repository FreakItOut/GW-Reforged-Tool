# IPC Contract & Domain Behaviour (normative)

Types live in `src/shared/contracts.ts` — that file is authoritative for shapes. This document is
authoritative for **behaviour**, defaults and edge cases.

## 0. Conventions

- Transport: preload exposes `window.gw = { invoke(channel, ...args), on(event, listener) }`.
  - `invoke`: `ipcRenderer.invoke('gw:invoke', channel, payload)` → main `ipcMain.handle('gw:invoke')`.
  - `on`: `ipcRenderer.on('gw:event:' + event, (_e, payload) => listener(payload))`, returns unsubscribe.
  - Main broadcasts via a helper that sends to every live BrowserWindow/webContents (main + HUD).
- `invoke(channel)` with `req: void` must be callable without a second argument; payload may be
  `undefined`. Renderer helper wraps this ergonomically.
- Expected failures (user action cannot complete) return a structured result
  `{ ok: false, error: '...' }` where the contract defines one. Unexpected exceptions reject the
  invoke promise; main logs them (without secrets) and rejects with a short message. Renderer shows a
  toast and never leaves the UI stuck (finally blocks / optimistic rollback).
- All RPC handlers validate payloads defensively (no crash on undefined/garbage).
- Locale: backend error/hint messages are English; the renderer maps common failure cases to localized
  UI strings and only falls back to the raw backend message.
- Timestamps in results/events are ISO-8601 UTC strings unless a numeric epoch ms field is specified.
  `TradeMessage.timestamp` is epoch **milliseconds**.
- Config updates: `config:update` deep-merges plain objects (arrays are replaced wholesale), validates
  types/limits, writes atomically, emits `config:changed` to all windows, returns the full config.
  Services react to config changes (channels reconnect, quotes timer, API discovery, HUD open/close).
- Never leak secrets through any RPC/event/log; `SecretsStatus` only exposes booleans.

## 0b. Shared domain exports (exact names — backend implements, frontend imports)

`src/shared/domain/buildCodec.ts`
```ts
export const MAX_ATTRIBUTE_POINTS = 200;
export const MAX_RANK = 12;
export const ATTRIBUTE_RANK_COSTS: readonly number[]; // [1,2,3,4,5,6,7,9,11,13,16,20]
export interface SkillTemplateData { primary: number; secondary: number; attributes: { attributeId: number; rank: number }[]; skills: number[]; }
export function encodeSkillTemplate(t: SkillTemplateData): string;
export function decodeSkillTemplate(code: string): SkillTemplateData | null;
export function getUsedAttributePoints(attributes: ReadonlyArray<{ rank: number }>): number;
```
`src/shared/domain/trade.ts`
```ts
export type PriceUnit = 'ecto' | 'plat' | 'gold' | 'arms' | 'k' | 'zkeys' | 'unknown';
export interface PriceHint { raw: string; amount: number; unit: PriceUnit; goldEstimate?: number; }
export function parseTradeIntent(text: string): 'wts' | 'wtb' | 'other';
export function matchesAlertRule(alert: TradeAlert, message: TradeMessage): boolean;
export function parsePriceHints(text: string): PriceHint[];
export function formatGold(price: number): string;
```
`src/shared/domain/events.ts`
```ts
export interface EventDefinition { id: string; title: string; description: string; wikiUrl: string; from: [month, day]; to: [month, day]; }
export const EVENT_DEFINITIONS: readonly EventDefinition[];
export function computeEvents(now: Date = new Date()): GameEventInfo[]; // active first (ending soonest), then upcoming
```

## 1. Default config (`AppConfig`, `version: 1`)

```jsonc
{
  "version": 1,
  "locale": "de",
  "theme": { "mode": "dark", "accent": "gold", "density": "comfortable" },
  "notifications": { "desktop": true, "sound": true, "quietHoursEnabled": false, "quietFrom": "22:00", "quietTo": "08:00" },
  "discord": { "enabled": false, "hasWebhook": false },
  "game": {
    "executablePath": "", "extraArgs": "", "presets": [], "activePresetId": null,
    "autoLogin": false, "email": "", "characterName": "", "savedCharacterNames": [],
    "autoRestartOnCrash": true, "maxAutoRestarts": 2, "detectPatches": true, "autoEnterCharacter": false
  },
  "trade": {
    "autoConnect": true, "kamadan": true, "ascalon": true, "historyLimit": 5000,
    "traderRefreshSeconds": 30, "alerts": [], "quoteWatchlist": [], "quoteAlerts": []
  },
  "events": { "enabled": true, "notifyOnStart": true, "notifyMinutesBefore": 15 },
  "api": {
    "mode": "bridge",
    "bridge": { "enabled": true, "injectOnLaunch": true, "pollIntervalMs": 1000, "entityRange": 1500, "maxEntities": 200 }
  },
  "update": { "autoCheck": true, "feedUrl": "", "repo": "FreakItOut/GW-Reforged-Tool" },
  "window": {
    "sidebarCollapsed": false, "onboardingDone": false, "lastView": "dashboard",
    "hudOpen": false, "autoMinimizeOnGameStart": false
  }
}
```

Validation/clamps: `locale ∈ {de,en}`, `theme.mode ∈ {dark,light,system}`, `accent ∈ {gold,violet,crimson,jade,azure}`,
`density ∈ {comfortable,compact}`, quiet times match `^([01]\d|2[0-3]):[0-5]\d$`,
`maxAutoRestarts` 0–5, `historyLimit` 500–20000, `traderRefreshSeconds` 10–3600,
`api.bridge.pollIntervalMs` 1000–10000, `api.bridge.entityRange` 200–5000, `api.bridge.maxEntities` 10–500,
`api.mode ∈ {bridge,off}`, `savedCharacterNames` max 20 (trimmed, deduped case-insensitively, ≤ 32 chars each),
`trade.quoteAlerts` max 100 (`price` > 0 and ≤ 1e9), `notifyMinutesBefore` 0–1440, `lastView` must be a valid `ViewId`
(fallback `dashboard`). `discord.hasWebhook` is derived from secrets (ignore incoming value).
`config.version` must stay 1 (`CONFIG_VERSION = 1` is the internal schema version; the app version is
independently `1.0.0`). Missing/corrupt config → defaults + warning log; backup `.bak` of previous
valid config on save. Config file permissions default; no secrets inside.

Config migration on load: legacy API mode values map (`auto` → `bridge`, the removed provider mode → `off`),
the old provider HUD flag migrates to `window.hudOpen`, and legacy provider config blocks are stripped silently.

`secrets:set` keys: `gamePassword`, `discordWebhook`. Value `null`/empty string deletes the secret.
On set of `discordWebhook`, update `config.discord.hasWebhook` and emit `config:changed` + `secrets:changed`.
If `safeStorage.isEncryptionAvailable()` is false, still store obfuscated (base64) but report
`encryptionAvailable: false`; `secrets:set` returns status.

## 2. App / system RPCs

| Channel | Behaviour |
|---|---|
| `app:bootstrap` | Returns `BootstrapPayload` immediately using cached/initial states. Must NOT wait on network: trade WS/quote fetch, GitHub, bridge discovery and wiki run async. Startup order: load config/secrets → logger → notifications → mods state (disk) → builds → sessions/game status/detect install → events → trade state (persisted history + cached quotes) → bridge initial snapshot (`status.state = 'scanning'` or `'unavailable'`) → return. Background loops start after window creation. |
| `app:openExternal` | Accept only `http://`/`https://`; `shell.openExternal(url)`. Other schemes → throw/ignore. |
| `app:openPath` | `userData`/`logs`/`backups`/`mods`/`tools`: `shell.openPath` (create dir first). `gameDir`: requires known install else `{ok:false,error}`. |
| `app:logs` | Tail last `lines` (default 200, clamp 1–2000) lines from logger. |
| `app:diagnostics` | `DiagnosticsReport` with current checks. Check ids (exactly 9): `game-install` (found), `game-executable` (exists), `encryption` (safeStorage available), `trade-kamadan`, `trade-ascalon` (channel state connected), `refbridge` (bridge connected → true; unavailable/disabled/not running → null; `api.mode==='bridge'` and state error → false), `mods-state` (no error conflicts / needsApply false), `config-writable` (write test / config load ok), `autostart` (openAtLogin). `ok` boolean or null for informational. |
| `app:systemCheck` | Runs the grouped system check and returns `SystemCheckReport { generatedAt, groups: [{ id, title, checks: [{ id, title, status: 'ok'\|'warn'\|'error'\|'info', detail? }] }] }` for groups `app`, `system`, `gpu`, `storage`, `game`, `mods`, `bridge`, `gwtoolbox`, `trade`. Read-only, no secrets, bounded timeouts. Bridge mode is parsed only from definitive lifecycle lines across `bridge.log.1` + `bridge.log`; UNC game folders are probed directly; storage uses async `statfs` (never blocks the main thread). |
| `diagnostics:exportPackage` | Native save dialog → writes a ZIP `GW-Reforged-Tool-Diagnose-YYYYMMDD-HHmmss.zip` with `manifest.json`, `diagnostics.json`, `system-check.json`, `config.redacted.json`, `state.redacted.json`, `app.log.txt` (tail ≤ 2 MB), `bridge.log.txt` (tail ≤ 2 MB), `bridge-discovery.json` (token removed), `gwtoolbox.json`. Never includes `secrets.json`, `trade-history.jsonl` or backups. Redaction: secret-ish keys (password/passwd/pwd/secret/token/webhook/api_key/apikey/authorization/cookie/credential/private_key, case-insensitive) keep the key but their string values become `"[REDACTED]"` (harmless booleans/numbers such as `hasWebhook` are kept); headers `X-Reforged-Token`, `Cookie`, `Set-Cookie` are redacted; logs are redacted before capping; all JSON artifacts pass through `redactPackageJson`. Returns `{ ok, path?, error? }`. |
| `backup:export` | `dialog.showSaveDialog` default `gw-reforged-backup-YYYYMMDD.json`; JSON `{ format: 'gw-reforged-backup', version: 1, exportedAt, config, builds }` where config has no secrets (`discord.hasWebhook` false, `hasWebhook` recomputed on import). Return `{ok:true,path}` or `{ok:false}` on cancel (`error` only on failure). |
| `backup:import` | `dialog.showOpenDialog` JSON; validate format/version; write builds first, then config (preserve `window`; replace all except version/hasWebhook normalization; skip invalid builds); a failure of either step rolls back so config/builds/files stay consistent; save; emit events; return `{ok:true,config}`. Cancel → `{ok:false}`. Corrupt → `{ok:false,error}`. |
| `autostart:get` / `autostart:set` | `app.getLoginItemSettings().openAtLogin` / `app.setLoginItemSettings({ openAtLogin, args: ['--minimized'] })`; return actual resulting boolean. Non-Windows still works where supported; wrap errors → false. |
| `dialog:pickFile` | `dialog.showOpenDialog({ properties: multi ? ['openFile','multiSelections'] : ['openFile'], filters, title, defaultPath })` → selected paths or `[]` on cancel. |
| `dialog:pickDirectory` | `dialog.showOpenDialog({ properties: ['openDirectory','createDirectory'] })` → first path or null. |
| `app:quit` | `app.quit()` (after cleaning up services). |
| `app:showMain` | restore/show/focus main window. |

## 3. Game (`game:*`)

### 3.1 Detection — `game:detectInstall`
Order (first valid existing `Gw.exe` wins):
1. `config.game.executablePath` (if points to file or dir containing `Gw.exe`) → source `config`.
2. Steam: parse Steam install path (registry `HKCU\Software\Valve\Steam\SteamPath` or default
   `C:\Program Files (x86)\Steam`), read `steamapps/libraryfolders.vdf` for libraries, check
   `<lib>/steamapps/common/Guild Wars Reforged/Gw.exe`, `.../Guild Wars/Gw.exe`, and
   `<lib>/steamapps/common/*/Gw.exe`; also appmanifest 29720 `installdir` if feasible → `steam`.
3. Windows registry keys (`HKLM\SOFTWARE\WOW6432Node\ArenaNet\Guild Wars`, `...\Guild Wars Reforged`,
   `HKCU\Software\ArenaNet\Guild Wars`, values `Path`/`InstallPath`/`ExePath`) via `reg query` if
   feasible (read-only) → `registry`.
4. Common paths (`C:\Program Files (x86)\Guild Wars\Gw.exe`, `C:\Program Files\Guild Wars\Gw.exe`,
   `C:\Program Files (x86)\Guild Wars Reforged\Gw.exe`, `D:\`, `E:\Guild Wars`, etc.) → `common`.
5. Else `found:false`, source `none`.

Reads `Gw.dat` (same directory or `%APPDATA%\Guild Wars`? prefer executable dir `Gw.dat`; fall back to
user documents path) size + mtime. `warnings`: e.g. missing `Gw.dat`, exe not writable (mods need write
access). Cache result; `game:detectInstall` re-detects. If exe path changed vs. known install, emit
`game:install`. Patch detection: persist `{exePath, datModifiedAt, datSizeBytes}` in state; when
`detectPatches` and a previous baseline exists and (mtime or size differs) → emit `game:install` +
notification kind `info` (title "Spiel aktualisiert" / "Game updated" based on locale, body mentions
new `Gw.dat` size/time) once per change. Refresh baseline after notifying. Also refresh on launch/exit.

### 3.2 Args — `game:validateArgs`
- Tokenizer: whitespace split, double quotes group, `\"` escapes inside quotes. Unterminated quote →
  `ok:false`, warning `{token:'"', message}`; normalized = tokens joined with quoting when needed.
- Flags managed by the tool: `-email`, `-password`, `-character` in extra args → warning
  ("managed by the tool; enable auto-login / character in the launcher instead"), still `ok` stays true
  unless syntax invalid.
- Known GW1 flags (no warning): `-clientport`, `-port`, `-windowed`, `-fullscreen`, `-nosound`,
  `-dx8`, `-dx9`, `-noshaders`, `-fps`, `-bpp`, `-screen`, `-geom`, `-repair`, `-image`, `-update`,
  `-email`, `-password`, `-character`, `-verbose`, `-verify`, `-uninstall`, `-mute`, `-nojoystick`,
  `-nosplash`, `-allowMultipleInstances`(ignored/unknown), `-lua`, `-autologin`? Unknown `-flag` tokens
  → warning "unknown argument (passed through)" but `ok:true`.
- A bare token not consumed as value for a preceding value-taking flag (`-clientport`, `-port`,
  `-fps`, `-bpp`, `-screen`, `-geom`, `-email`, `-password`, `-character`, `-dx8`? no) → warning.
- Warnings carry localized-independent English messages; renderer may display as returned.

### 3.3 `game:launch`
Payload optional: `{ presetId?, argsOverride?, characterOverride? }`.
1. If state != stopped → `{ok:false, code:'already_running', error:'Game is already running'}`.
2. Detect install if needed; no exe → `{ok:false, code:'not_found', error}`.
3. Mods: if `mods.needsApply` and gameDir exists → call `applyLoadout()`; if fails, abort with
   `{ok:false, code:'mods_apply_failed', error}`.
4. Build args: base = `argsOverride ?? preset.args (by presetId or activePresetId) ?? config.game.extraArgs`;
   then tokenize; if `autoLogin` and secret `gamePassword` and `config.game.email` and no `-email`
   present → append `-email <email>` and `-password <secret>`; character = `characterOverride ??
   config.game.characterName`; if non-empty and no `-character` → append `-character <name>`.
   Escape each token with quotes when containing spaces.
5. Spawn `Gw.exe` with args, `cwd = gameDir`, `detached:false`, stdio ignore or pipe to log.
   State `starting` → on successful spawn `running` (pid, startedAt=now, external=false,
   characterName=resolved, autoRestarts=0? Keep autoRestarts count during chain; manual launch resets).
   Emit `game:status`. Return `{ok:true,pid}`.
6. If GWToolbox tool is installed & enabled → after 2.5 s and if same game process still running, spawn
   `tools/gwtoolbox/GWToolbox.exe` detached (cwd tools/gwtoolbox), remember pid; log failure only.
7. On process `exit`: record session (reason: if stop requested → `stopped`; else code===0/null → `normal`;
   else `crash`), append to sessions, emit `game:session-ended`; clear state. If reason crash and
   `autoRestartOnCrash` and `autoRestarts < maxAutoRestarts`: increment autoRestarts, schedule relaunch
   after 10 s (first) / 30 s (second+), keeping chain count; else state stopped. Never auto-restart
   after manual stop. Clean up spawned GWToolbox process if still alive.
8. Stop (`game:stop`): set `stopping`, mark manual; try graceful close (taskkill /PID <pid> without /F on
   Windows, SIGTERM otherwise), after 4 s if alive force kill (`taskkill /PID <pid> /F`, SIGKILL); on
   success → exit handler records `stopped`. If only external process → kill by image name? For external
   sessions we may not own the child; use tasklist to find PID and kill it. Return `{ok:true}` when
   initiated; unknown/no process → `{ok:false,error}`.
9. External detection: unless `config.game...` (always; skipped if env `GW_REFORGED_DISABLE_EXTERNAL=1`),
   poll every 4 s while state stopped: Windows `tasklist /FI "IMAGENAME eq Gw.exe" /FO CSV /NH`; if PID
   found → state running, external true, startedAt=now, pid. While running externally, if process gone →
   end session (`normal`/`unknown`? use `'normal'`), emit. Do not auto-restart external sessions.

`game:sessions` → newest first, `limit` default 50 (clamp 1–500). Persist max 500.
`game:getStatus` → current `GameStatus`.
Events: `game:status` on every transition; `game:install` on detection/patch; `game:session-ended`.

## 4. Mods (`mods:*`)

### 4.1 Tool registry (ids, labels, sources)
- `gwtoolbox`: name "GWToolbox++", lib `gwdevhub/GWToolboxpp`, kind `loader`, installMode `auto`,
  proxyTarget null, sourceUrl `https://github.com/gwdevhub/GWToolboxpp`. Release tag e.g. `8.34_Release`,
  assets `GWToolbox.exe`, `GWToolboxdll.dll` (download both into `tools/gwtoolbox/`). Version shown
  without `_Release` (8.34). Tagline: quest tracker, overlays, travel, builds, timer tools.
- `gmod`: name "gMod", lib `gwdevhub/gMod`, kind `proxy`, target `d3d9.dll`, installMode `auto`,
  asset `gMod.dll` → `tools/gmod/gMod.dll`, sourceUrl `https://github.com/gwdevhub/gMod`. Version =
  release tag without leading `v`. Tagline: texture-mod loader (successor to uMod/Texmod).
- `dxvk`: name "DXVK", lib `doitsujin/dxvk`, kind `proxy`, target `d3d9.dll`, installMode `auto`,
  asset `dxvk-<tag>.tar.gz` → extract member ending `/x32/d3d9.dll` to `tools/dxvk/x32/d3d9.dll`.
  Version = tag without leading `v`.
- `reshade`: name "ReShade", manual import of `ReShade32.dll` (validate PE x86) →
  `tools/reshade/ReShade32.dll`, installMode `manual`, kind `proxy`, target `d3d9.dll`, sourceUrl
  `https://reshade.me`. Version null / "manual" not required.
- `dsoal`: name "DSOAL", manual import of `dsound.dll` (validate PE x86) → `tools/dsoal/dsound.dll`,
  installMode `manual`, kind `proxy`, target `dsound.dll`, sourceUrl
  `https://github.com/Themaister/dsoal` (informational).

Each tool's `notes` are short English hints (e.g. ReShade/manual import instructions are rendered by UI
from `installMode`; notes can mention compatibility: gMod + ReShade ≥5.0.1 are known to conflict).

Installed detection: expected file exists in tools dir. Version from `tools/<id>/version.json`
(`{version, installedAt, source}`); for auto tools latest version resolved via GitHub
`releases/latest` with 10-min cache; `updateAvailable = installed && latest && latest !== version`
(normalize leading v / _Release). Network failure → latestVersion null, updateAvailable false; store
`error` only from failed actions, not from passive version check.

### 4.2 Staging state
Persist in `state.json` (`mods`): `{ enabled: Record<ModId, boolean>, tpfMods: TpfMod[],
appliedAt: string|null, needsApply: boolean }`. Defaults: all disabled, no TPF.
`ModsState` is recomputed on every emit: combine registry + disk + state + conflicts.
`needsApply`: true after any staged change until successful apply (persisted). `appliedAt` last
successful apply. `applied` per tool:
- proxies: managed target file in gameDir exists AND sha256 equals installed payload hash AND this tool
  is the enabled target owner (for gMod also requires `modlist.txt` in gameDir).
- loader (gwtoolbox): `installed && enabled` (no game-dir file).
- If gameDir unknown → applied false.

### 4.3 `mods:action`
- `install`/`update`: auto tools only (manual → `{ok:false,error:'Manual install: import the DLL file'}`).
  Requires network. Download into `tools/<id>.tmp/` then move into place atomically; write
  `version.json`. Emits `mods:progress` phases download/extract/install with percent when known.
  Allowed while game running (tool dir only). Return `{ok:true}` after state emit.
- `uninstall`: delete tool dir; if it was enabled → enabled=false and needsApply=true (if it was
  applied, the game dir still has the old proxy until next apply; conflicts/needsApply reflect that).
- `enable`: requires installed (else error). For `gmod|dxvk|reshade`: disable the other two d3d9
  proxies automatically. Set enabled true; needsApply = true. (No game dir write.)
- `disable`: set enabled false; needsApply true.
- `openFolder`: ensure dir exists, `shell.openPath`.
All mutating actions emit `mods:state`. No action other than successful `applyLoadout` writes to gameDir.

### 4.4 Manual import — `mods:installFromFile`
Only for `reshade`/`dsoal` (reject others). Validate file exists, `.dll`, PE header machine = 0x014C
(x86) (read MZ/PE header); reject 64-bit with clear error. Copy to canonical path (`ReShade32.dll` /
`dsound.dll`), write `version.json` `{version:'manual', source:'import', importedFrom: basename}`.
Emit state. Return `{ok:true}`. (Upload folder errors surfaced.)

### 4.5 TPF library
- `mods:importTpf`: show multi-select dialog filters `tpf`, `zip` (and `All files`? keep tpf/zip).
  For each: copy to `mods/tpf/<uuid>.<ext>`, compute sha256 (streaming), `name` = basename without
  extension (trim), `id` = uuid, `enabled:true`, `tags:[]`, `importedAt` now, `filePath` canonical.
  Skip duplicates by sha256. Persist in state; needsApply = true if any imported (enabled). Emit state.
  Cancel → `{ok:true, imported:0}`. Return `{ok:true, imported:n}`. Size limit: warn/reject files
  > 2 GB.
- `mods:updateTpf`: update `enabled`/`name`/`tags` (trim, dedupe, ≤ 8 tags, ≤ 24 chars each); if
  `enabled` changed → needsApply = true. Emit state. Return `ModsState`.
- `mods:removeTpf`: delete file, remove entry; if existed → needsApply = true. Emit state.
- `mods:refresh` → recompute (re-check disk, no network unless cache missing? keep local only) and emit.

### 4.6 `mods:applyLoadout`
1. GameDir required. If game state != stopped → `{ok:false,error:'Close the game before applying the loadout'}`.
2. Verify every enabled tool is installed; verify at most one d3d9 proxy enabled (state rules prevent
   more; if corrupted state → error). TPF enabled entries missing on disk → drop from modlist with
   warning (not fatal).
3. Before touching files: ensure originals saved in `mods/originals/`: `originals.json` maps target
   (`d3d9.dll`,`dsound.dll`,`modlist.txt`) → `{existed:boolean, originalFile?: 'original'}` with a copy
   of the original file. Also create snapshot `backups/mods/<id>/` (id `YYYYMMDD-HHmmss-SSS`) with
   manifest `{id, createdAt, files: string[], existed: Record<string, boolean>}` and copies; prune to 20.
   `ModBackupInfo.files` = target names.
4. For each target:
   - `d3d9.dll`: if gmod enabled → copy gmod payload; elif dxvk enabled → copy dxvk payload; elif
     reshade enabled → copy reshade payload; else if original existed → restore original copy; else
     delete target if present.
   - `dsound.dll`: if dsoal enabled → copy payload; else restore/remove.
   - `modlist.txt`: if gmod enabled → write enabled TPF canonical paths (one per line, UTF-8 no BOM,
     only existing files, forward or native backslashes as-is from canonical path); else restore/remove.
   - Always remove temp files; wrap in try/catch → on error return `{ok:false,error}` and keep
     needsApply=true (log details).
5. Set `appliedAt=now`, `needsApply=false`, persist, emit state, return `{ok:true}`.

### 4.7 Backups — `mods:restoreBackup`
Restore a snapshot by id: copy back files that existed (overwriting current), delete targets that
didn't exist. Update state: appliedAt=null, needsApply=true (keep enabled/TPF staging), emit. Return
`{ok:true}` or not found error. (Originals remain intact in `mods/originals`.)

### 4.8 Conflicts (computed, order stable)
- `missing-game` (error) when any tool enabled or TPF enabled but no gameDir.
- `game-running` (warning) when game running and needsApply.
- `missing-install` (error) enabled tool not installed.
- `proxy-conflict` (error) >1 d3d9 proxy enabled (defensive; shouldn't happen through RPC).
- `missing-tpf` (warning) enabled TPF file missing on disk.
- `no-mods` (warning) gmod enabled with zero enabled TPF mods.
Conflict `message` concise English; `mods` lists involved ids ([] when not mod-specific).

`ModsState.tools` order: gwtoolbox, gmod, dxvk, reshade, dsoal.

## 5. Trade

### 5.1 Connection (`tradeService`)
- For each channel with config `autoConnect && channelEnabled`: status `connecting` → connect
  `WebSocket('wss://<channel>.gwtoolbox.com/')`.
- **Single ingest path** `ingest(raw, { live: boolean })`. Alerts, `trade:alert`, notification-center
  entries, OS notifications and Discord posts run **only** when `raw` came from the live WebSocket
  (`live === true`) **and** its id was not already in the dedupe set. History backfill
  (`GET https://<channel>.gwtoolbox.com/m`, JSON `{t,s,m,r?}`) and startup hydration from
  `trade-history.jsonl` are `live:false` and must never trigger alerts (no flooding on start/reconnect).
- Startup order per channel: hydrate in-memory messages + dedupe set from JSONL → connect WS → on
  `open`, fetch `/m` history and merge (dedupe by id, sort asc, cap). Per-channel processing is
  serialized (queue) so alert order matches message order. History messages may be emitted once as
  `trade:message` (renderer dedupes + sorts newest-first); they are never alerted on.
- `id = sha1(`${channel}|${t}|${s}|${m}`).slice(0,16)` prefixed with channel. `TradeMessage.timestamp`
  = epoch ms; `r` is ignored for identity. If a payload carries `r` (epoch ms of a message being
  replaced/retracted): remove the message with `timestamp === Number(r)` in that channel from memory and
  persisted history, emit `trade:remove { channel, timestamp }`, then ingest the new live message.
- On live message: insert chronological; cap in-memory per channel `historyLimit`; append JSONL;
  enforce `historyLimit` on disk (periodic compaction of JSONL to newest `historyLimit` per channel,
  at startup and when file exceeds ~1.5×); emit `trade:message`; evaluate alerts; emit `trade:status`
  when lastMessageAt changed (throttle to ≤ 1/s).
- Reconnect: on close/error while enabled & not closed by app → status `reconnecting`, retry backoff
  1s, 2s, 4s … max 30s; on successful reconnect reset backoff. Disabled channel / autoConnect false →
  close socket, status `disabled`, cancel timers, flag closed-by-app so handlers do not re-arm.
- Config changes: reconnect only affected channels; toggling autoConnect toggles both.
- `lastMessageAt` = timestamp of latest WS message (or history max on hydrate).
- Discord webhook: only if `config.discord.enabled` and secret exists; validate URL starts with
  `https://discord.com/api/webhooks/` or `https://discordapp.com/api/webhooks/` (reject others, log
  without URL); max 1 in-flight POST, ≥ 1 s spacing, 8 s timeout; embed
  `{title, description, fields:[{name:'Sender',value,inline:true},{name:'Channel',...}], timestamp:
  new Date(ts).toISOString(), color:0xE2B25C}`; failures logged only.
- Quiet hours: helper `isQuietHours(config.notifications, nowLocal)`; handles overnight ranges
  (from > to). Desktop notifications require `config.notifications.desktop` and not quiet.
- Sound is renderer-side from `actions.sound` on `trade:alert`.

`trade:getState`: `{status, messages (both channels, newest first, cap 400), quotes, alertHits (newest
first, cap 50), historyCount}`.
`trade:history`: filters persisted+in-memory messages: channel default `all`, query case-insensitive
substring on sender/message, limit default 200 clamp 1–1000; newest first.
`trade:clearHistory`: clear memory and file, historyCount 0, return state.
`trade:status` event emitted on any channel status/connection change (lastMessageAt throttled).

### 5.2 Alerts matching (pure helper `matchesAlertRule(alert, message)` in `src/shared/domain/trade.ts`)
- enabled required; channel in alert.channels OR channels empty.
- direction: `any` matches; `wts`/`wtb` uses `parseTradeIntent(message.message)`:
  - normalize lower; regex `/\b(wts|wtb|wtt|selling|buying|s>|b>|wts\/wtb|wtb\/wts)\b/i`? Define
    precisely: explicit WTS/SELL → wts; WTB/BUY → wtb; both WTS & WTB → check first occurrence; WTT or
    neither → `other`. `selling` → wts, `buying` → wtb. Return `'wts'|'wtb'|'other'`.
  - direction `wts` requires intent `wts`; `wtb` requires `wtb`.
- pattern: non-empty; `contains` → case-sensitive or -insensitive substring; `regex` → `new RegExp(pattern,
  caseSensitive ? '' : 'i')` (invalid regex → no match, never throw). Contains matches sender OR
  message? **Message body only** (pattern aimed at trade text). (Keep simple and documented.)
- On match: `TradeAlertHit { id: uuid, alertId, alertName, message, matchedAt: ISO, actions: copy }`;
  push to hits (cap 50); emit `trade:alert`; notification center entry kind `trade`, view `trade`,
  title `${alert.name} · ${channelLabel}` body `${sender}: ${message}`; desktop OS notification if
  `actions.desktop && notifications.desktop && !quietHours`; Discord if `actions.discord`.

### 5.3 Price helpers (`src/shared/domain/trade.ts`)
- `formatGold(price: number): string` — locked rule: finite, clamp ≥ 0; `< 1000` →
  `${Math.round(price)}g`; `>= 1000` → `${trimZeros((price / 1000).toFixed(2))}k` where trailing zeros
  and a trailing dot are removed. Vectors: 0→"0g", 600→"600g", 999→"999g", 1000→"1k", 1500→"1.5k",
  5250→"5.25k", 50000→"50k". Trader quote `p`/buy/sell values are gold.
- `parsePriceHints(message)` → `{ raw: string; amount: number; unit: 'ecto'|'plat'|'gold'|'arms'|'k'|'zkeys'|'unknown'; goldEstimate?: number }[]`.
  Regex-based, case-insensitive, sorted by match index; match amount + unit at word boundaries only
  (`(\d+(?:[.,]\d+)?)\s*(ectos?|e\b|arms?|k\b|g\b|plat(?:inum)?|zkeys?|z\b)`); decimal comma allowed
  (`1,5k` → 1.5). Do not match inside words (`5 keys` is not `k`). `goldEstimate` only where
  unambiguous: k→×1000, plat→×1000, g→×1; arms/ecto/zkeys/unknown none. UI shows chips (`1e`, `5k`,
  `750g`).
- `parseTraderQuotes(raw, names)` in backend service; grouping by name (Rune → rune; Dye/Vial → dye;
  mapped non-rune → material; unknown key → other, `name = key`). Never drop unknown keys.
- `quoteWatchlist` stores trader quote **API keys** (e.g. `0b0399`), not display names.

### 5.4 Quotes polling
- `quotesService.refresh()` fetch `https://kamadan.gwtoolbox.com/trader_quotes` (10 s timeout);
  validate shape; merge buy/sell by key; `updatedAt` from quote `t` (seconds → ms) else now; entries
  sorted by name; cache file; source live. On failure: last cached snapshot (source cache if from disk,
  error message) or empty `{updatedAt: now, entries: [], source:'none', error}`.
- Timer every `clamp(config.trade.traderRefreshSeconds,10,3600)` s; immediate refresh at startup (after
  bootstrap, non-blocking); `trade:refreshQuotes` forces; emit `trade:quotes`.
- `trades:quotes` cache loaded during bootstrap so UI has data before first live refresh.

## 6. Events

`computeEvents(now: Date = new Date()): GameEventInfo[]` pure in `src/shared/domain/events.ts` (returns the array directly; `eventsService` wraps it into `EventsState`):
- Definitions (id, title, From month/day, To month/day, description EN, wiki URL) from our own event data in
  `src/shared/domain/events.ts` with stable ids: `wintersday-january`, `canthan-new-year`,
  `lucky-treats-week`, `april-fools`, `sweet-treats-week`, `anniversary`, `dragon-festival`,
  `wintersday-july`, `wayfarers-reverie`, `pirate-week`, `breast-cancer-awareness`,
  `halloween`, `special-treats-week`, `wintersday-december`.
- For each event compute window for current year (and adjacent years when needed):
  `start = Date.UTC(year, fromMonth-1, fromDay, 19, 0, 0)`, `end = Date.UTC(year, toMonth-1, toDay, 19, 0, 0)`.
  Active when `start <= now <= end`. If no active/upcoming instance this year (start in past) roll to
  next year's window for `startsInSeconds`. `endsInSeconds = (end - now)/1000` for active.
  `startsInSeconds = (start - now)/1000` for upcoming else null. Sort: active first (ending soonest
  first), then upcoming by start. `now` returned ISO.
- Example sanity: on 2026-12-24, `wintersday-december` active (ends 2026-12-31 19:00 UTC);
  `wintersday-january` upcoming (2027-01-01 19:00 UTC).
- Notifier ticker every 30 s: for events where `start - now <= notifyMinutesBefore*60_000 && now >= start - ...`
  and ledger `state.eventNotifications[id+':'+startISO]` not set: if `config.events.enabled &&
  config.events.notifyOnStart` → notification center kind `event` view `events` + desktop OS
  notification (respect desktop/quiet hours); mark ledger always (also when disabled) to prevent
  repeats. Emit `events:state` when active-set signature changes (and at least once after start).
  `events:getState` returns fresh `computeEvents(new Date())` wrapped with config and `now`.

## 7. Builds

### 7.1 Codec (`src/shared/domain/buildCodec.ts`)
- Bit stream **LSB-first** per character: alphabet `ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=`.
  Encoding: write bits LSB-first to a bit array;
  pack every 6 bits into a character index (bit i of group at position 2^(i)); append `=` only if a
  partial group? The final partial group is padded with zeros and encoded (no `=` suffix
  in normal codes). Implement: while bits remain take up to 6, pad with zeros, emit alphabet[index].
- Skill template: header 4 bits = 14, version 4 bits = 0. Professions: compute p-bits = max(4,
  ((bitLength(maxProfId) - 4 + 1) / 2) * 2 + 4)? Formula: `professionLengthCode =
  max(0, floor((bitLength(maxProfId) - 4) / 2))`, `professionIdLength = code*2 + 4`. Write 2-bit code,
  primary (p bits), secondary (p bits). Attributes: sort input? Encode in given order; 4-bit count,
  attribute-length code `max(0, bitLength(maxAttributeId) - 4)` 4 bits, length = code+4; each: id
  (length bits), rank (4 bits, clamp 0–15). Skills: 4 bits code = `max(0, bitLength(maxSkillId) - 8)`,
  length = code + 8; always write 8 skill ids (missing = 0). **Tail: write 1 zero bit (non-optional
  per wiki).** Then pad the final partial 6-bit group with zeros to a full character. `bitLength(0) = 1`.
- Decoder: strip whitespace; reject empty/invalid chars; decode chars → 6 bits LSB-first; read 4-bit
  header must equal 14; read version (accept 0 only? accept any but warn? return null if != 0);
  read profession length code (2 bits) → len = code*2+4; primary/secondary; attr count 4 bits; attr
  length code 4 bits → len = code+4; read count pairs (id, rank 4 bits); skill length code 4 bits →
  len = code+8; read 8 skill ids. Validate primary/secondary 1..10 (secondary may be 0), attrs count
  <= 32, skills length. Return `{primary, secondary, attributes, skills}` with attributes filtered?
  Keep all decoded attrs (including rank 0), caller normalizes. Trailing bits ignored (padding).
- Round-trip test fixtures: canonical known templates (e.g. any real GW1 skill template from wiki/Guild
  Wars build sites, e.g. `OgAjc...`); verify decode→encode produces a code that decodes to identical
  data (not necessarily identical string if padding differs; ideally identical). The backend agent
  should craft at least 3 fixtures by encoding known sample builds and cross-checking against
  independent reference codes (`docs/reference/build-fixtures.md`).

### 7.2 Services
- Catalog loaded from bundled JSON (import `@shared/data/skills.json` or fs at runtime — electron-vite
  bundles JSON imports; ensure main build resolves). `BuildsState.maxPoints = 200`.
- `builds:save`: validate input as described in product spec. Normalize: trim name (required 1–80),
  tags trimmed/dedupe/max 8, notes trim ≤ 4000, attributes: keep rank>0 only, unique attributeId, valid
  IDs, sort by attributeId asc; skills: 8 entries integers, 0 = empty, each nonzero must exist in
  catalog; primary 1–10; secondary 0–10; usedPoints ≤ 200; points computed via
  `getUsedAttributePoints`. If id exists → update preserve createdAt; else new UUID + timestamps.
  Compute `code`. Persist `builds.json` atomically. Emit `builds:state`. Return `{ok:true,build}`.
  Invalid → `{ok:false,error}` (no partial write).
- `builds:delete`: remove by id (idempotent), persist, emit, return state.
- No seeding. `getState` sorts builds by updatedAt desc.

## 8. Live API (ReforgedBridge) & HUD

- The Live API is only our own **ReforgedBridge**: `api.mode = 'bridge' | 'off'`, `api.bridge.enabled` toggles the
  service. Discovery: read `%LOCALAPPDATA%\GW Reforged Tool\bridge\bridge-<pid>.json` (override
  `GW_REFORGED_BRIDGE_DIR`); probe `GET /api/v1/health` with the token (800 ms timeout); prefer the candidate whose
  `pid` matches a running `Gw.exe`; rescan while disconnected (5 s, with rescan backoff) and on explicit
  `bridge:rescan`. `mode === 'off'` → service disabled (status `unavailable`, no polling/WS/injection, data reset).
- Polling once connected: WS `/api/v1/ws?token=` for tick/entities/event/chat frames; REST single-flight every
  `pollIntervalMs` for `/player/state`, `/skillbar`, `/metrics`, `/entities?range&limit`; slow batch every 5 cycles
  for `/login`, `/character-select`, `/player/info`, `/player/instance-info`, `/player/title`,
  `/player/build-context`, `/player/build`, `/player/quest-log`, `/party`, `/inventory`, `/social`, `/health`.
  `null`/503 → field null (not a disconnect); 2 consecutive health failures → disconnect, reset data, emit status.
- Normalisation (`bridgeNormalize.ts`, `liveNormalize.ts`) maps wire payloads to `BridgeSnapshot` and the shared
  `Live*` view models. Metrics: **`pingMs` is always `null`** (no safe ping read in hookless or GWToolbox mode; UI
  shows `n/v` / „Nicht verfügbar“), `gameThreadHz` is always `null`, `uptimeSeconds` is real.
- Inventory items have a nullable `name`: unnamed items are kept and shown as „(Name nicht lesbar)“ with the model
  id; the same placeholder applies to entities without a readable name.
- `bridge:inject` runs `refbridge-injector.exe <pid> <refbridge.dll>`; the launcher injects ~1.2 s after an owned
  game start when `api.mode === 'bridge'` and `injectOnLaunch` is enabled. External games are only injected via the
  explicit button.
- HUD: `hud:setOpen { open }` updates `config.window.hudOpen` (persist + emit `config:changed`) and creates/destroys
  the HUD window; returns the actual `{ open }`. Idempotent; `GW_REFORGED_NO_HUD=1` is honoured. Closing the HUD by
  the user updates config + emits. The HUD is bridge-only.
- Config change: bridge config changes restart/reconnect the service; `mode='off'` disables it immediately.

## 9. Notifications

- `notify({kind,title,body,view?,desktop?})`: prepend to notification list (max 100), mark read=false,
  persist, emit `notifications:changed`; if desktop (default: depends on kind/settings: explicit bool;
  callers decide per feature rules) and `config.notifications.desktop` and not quiet hours → Electron
  `Notification({title, body, silent: true})` (sound handled separately), click → show/focus main window
  + emit `navigate` with view.
- `notifications:list` → list newest first. `notifications:markRead` marks one or all read, emits,
  returns list. `notifications:clear` empties list, emits, returns [].
- `notifications:test` creates a notification center entry kind info + desktop OS notification
  (ignores quiet hours for the test) with provided/default title/body.

## 10. Wiki

- `wiki:search`: trim query; empty → `{query:'',results:[],error:null}`. GET MediaWiki API with
  `origin=*` and UA `GW-Reforged-Tool/1.0`, 10 s timeout. Map `query.search[]` → title, snippet (strip
  HTML tags & decode basic entities, collapse whitespace), url. Errors/network → `results:[]` with
  `error` string (never throw). Limit 8.

## 11. Window / lifecycle notes for backend

- `app.setName('GW Reforged Tool')`; honour `GW_REFORGED_USER_DATA` env by `app.setPath('userData', ...)`
  before ready (create dir).
- Single instance lock: second instance focuses existing window.
- Main window: 1440×920 default (min 1120×720), `show:false` until `ready-to-show`, background colour
  matching theme. `titleBarStyle: 'hidden'`, `titleBarOverlay` on win/linux: height 46, color = theme
  surface (`#0a0d13` dark / `#f7f5f0` light), symbolColor text; update via `setTitleBarOverlay` when
  config theme mode changes (resolve `system` via `nativeTheme.shouldUseDarkColors`; listen to
  `nativeTheme.on('updated')`). On macOS use `hiddenInset` with traffic light position.
- Load renderer: dev `process.env['ELECTRON_RENDERER_URL']`; prod `loadFile(join(__dirname,
  '../renderer/index.html'))`. HUD: same URL + `#hud` (dev: `${url}#hud`; prod `loadFile(..., {hash:'hud'})`).
- Tray: icon (use `resources/icon.png`/`icon.ico` if available; fallback generated nativeImage from
  data URL); tooltip "GW Reforged Tool"; context menu: Öffnen, Spiel starten/stop (enabled), Fokus-HUD
  umschalten, Beenden. Left click → show main window. Tray labels follow config.locale.
- App menu: hide default menu on Windows/Linux (`Menu.setApplicationMenu(null)` or minimal), keep
  DevTools shortcut in dev only.
- Quit cleanup: close WS, clear timers, destroy HUD, stop child monitoring; do not force-kill the game
  child on app quit (leave game running; detach monitoring) unless user explicitly stopped.
- Tray/window should not crash if icon assets missing.

---

# Addendum A — Hardening decisions (normative, from advisor review 2026-12-24)

Where this addendum conflicts with earlier text, **this addendum wins**.

## A.1 Config & contracts
- `pollIntervalMs` clamp is **1000–10000** everywhere.
- `config:update` invalid input **throws** (rejects invoke) with a clear message naming the field; it never
  partially mutates state. Ignore incoming `version` and `discord.hasWebhook` (derived from secrets).
  Reject invalid alert regex (must compile with the chosen case flag), duplicate ids in alerts/presets,
  arrays of wrong shape; cap arrays (alerts ≤ 100, presets ≤ 50, quoteWatchlist ≤ 500); pattern ≤ 200
  chars, alert name 1–60, preset name 1–40. Unknown keys are ignored. Only main window edits config
  arrays (alerts/presets): always send the complete new array built from the latest config.
- `notifications:markRead` with `{}` or omitted = mark all read. `game:validateArgs`: warnings never make
  `ok:false` (only quote syntax errors do); `normalized` must mask any value following `-password` as
  `-password ***`; never log raw game argv (mask `-password` values before any log line).
- `safeStorage` unavailable: store only base64 obfuscation, set `encryptionAvailable:false`; UI must not
  call it encrypted. `diagnostics` checks are cheap/in-memory (no fresh network probes on call).
- `builds:getState` and `app:bootstrap` carry the full catalog. **`builds:state` events and
  `builds:delete` results must carry `catalog: []`**; the renderer keeps its cached catalog from
  bootstrap and fills it only when a non-empty catalog arrives. HUD never calls `builds:getState` and
  discards catalog fields.
- All Electron-dependent wiring stays in `index.ts`/`windows.ts`/`ipc.ts`; services accept an injected
  context (userDataPath, fetch, now, spawn, safeStorage-wrapped methods…) so they can be unit-tested in
  plain Node. Every fetch has a timeout (`AbortSignal.timeout` or manual abort); every polling loop is
  single-flight (schedule next tick after the previous settles) and abortable on quit.
- Broadcast helper: iterate only live windows, skip `isDestroyed()`, wrap `webContents.send` in
  try/catch. `app:bootstrap` is idempotent and side-effect-free; background loops start once at app
  ready. Renderer subscribes before invoking bootstrap (and re-requests status snapshots after
  subscribing) to avoid startup race loss.

## A.2 Mods loadout safety (replaces §4.6 details)
- **Single-flight**: all mod mutations (install/update/uninstall/enable/disable/TPF changes/apply/restore
  and the implicit apply inside `game:launch`) share one async mutex/queue; concurrent calls wait or
  return a clear "busy" error. No two applies, ever.
- **Apply preconditions** (checked in order): gameDir known; `game:status` not running AND a synchronous
  process check (Windows `tasklist` for `Gw.exe`) finds nothing (closes the 4 s poll race); write-access
  preflight by creating + deleting a temp probe file in gameDir **before** any state/meta write; every
  enabled tool installed; at most one enabled d3d9 owner; TPF paths validated as existing files (missing
  ones are dropped from modlist with a warning, not fatal).
- **Ownership-aware originals**: only the three constant targets (`d3d9.dll`, `dsound.dll`,
  `modlist.txt`) are ever managed — never enumerate or copy other files, never allow paths from
  manifests to escape. Maintain `originals.json` = for each target `{ existed: boolean, hash?: string,
  backupFile?: 'original' }` plus `appliedHashes` for what we wrote. On each apply, for each target:
  - let `cur` = current file hash (or null if absent);
  - if `cur !== null` and `cur !== appliedHash(target)` (from our last apply) then the file was changed
    externally (game patch, Steam verify, user, other tool): treat **current** content as the new
    original (store it, `existed:true`), replacing the stale stored original;
  - if we previously created a file (`appliedHash` exists) and it is unchanged, keep the stored original;
  - only delete a target when the stored original says `existed:false` **and** current content equals
    our last applied payload (or the file is absent); otherwise restore the original.
- **Atomic staged apply with rollback**: copy/prepare all new target payloads to temp files in gameDir
  first (e.g. `.gwrt-<rand>.tmp`), re-check process immediately before replacing, then swap using
  rename with backups of current content (in memory/temp) so any failure restores the previous exact
  content and returns `{ok:false,error}` with `needsApply:true`. Remove temp files in `finally`.
- Backup snapshots: `backups/mods/<timestamp>/` containing the managed targets that existed before the
  apply + `manifest.json`; keep newest 20; `ModBackupInfo.files` = target names; `description` =
  `Loadout YYYY-MM-DD HH:mm`. `restoreBackup` only restores manifest targets with validated names,
  sets `appliedAt=null`, `needsApply=true`, keeps staged enabled state, emits state.
- `applied` computation: proxy target exists AND hash equals installed payload hash AND that tool is the
  enabled owner; for gMod also `modlist.txt` hash equals the expected enabled-TPF list hash (stored at
  apply); otherwise `applied:false`. If `needsApply` is true, `applied` reflects the old on-disk state.
- Downloads: stream to temp with progress, idle/overall deadlines (e.g. no chunk for 20 s / total 5 min),
  size sanity cap, validate final file; DXVK: extract **only** the `*/x32/d3d9.dll` entry into a temp dir
  (tar filter), verify PE32 x86, then move; tool version normalization strips leading `v` and trailing
  `_Release` for installed and latest before comparison; `mods:installFromFile` validates full PE header
  (MZ, e_lfanew bounds, `PE\0\0`, machine `0x014C`), `.dll`, ≤ 100 MB, x86 only.
- TPF import: stream copy + incremental SHA-256 (no full buffer), dedupe by hash across the existing
  library, `{ok:true, imported:n}` even with partial failures (log failures). `mods:updateTpf` unknown
  id returns current state (no throw). `ModProgress.action` union is defined in `contracts.ts`.
- Additional TPF path safety: store canonical absolute paths only; when writing `modlist.txt` skip
  entries whose file is missing; UTF-8, one path per line, no BOM.

## A.3 Playtime / sessions
- Persist the active session in `state.json` (`activeSession: { pid, startedAt, characterName, external,
  autoRestarts, lastSeenAt }`) and update `lastSeenAt` while running and on app quit. On startup: if the
  pid is still alive, resume it as the current running session with its original `startedAt` (mark
  external=true unless we own it); if gone, finalize it (`endedAt = lastSeenAt`, `reason:'unknown'`
  unless known) and append to sessions before serving bootstrap. App quit while the game runs does not
  lose playtime. Never spawn/kill anything during reconciliation.

## A.4 Trade (`trade:remove` event added)
- `trade:remove { channel, timestamp }` is emitted when a live payload's `r` retracts a message;
  renderer removes the matching message (channel + timestamp) from its list. (See §5.1 rewrite.)
- Quote parsing: API `t` is **seconds** → entry `updatedAt = t * 1000` (ms epoch; max of buy/sell for
  that key); snapshot `updatedAt` = ISO of max `t * 1000` (fallback now). Missing side → `null`; keep
  unknown keys (`group:'other'`, `name = key`); cache write only when content changed; on consecutive
  failures back off (e.g. 30 s → 60 s → 120 s capped) while keeping cached snapshot with `error`.
- History: hydrate in-memory messages + dedupe from `trade-history.jsonl` during bootstrap (cached), with
  in-memory array for `trade:history` search (no per-query file re-read); JSONL compacted on startup and
  periodically to respect `historyLimit`.

## A.5 Events
- Per-event rollover: for each event take the current-year window; if `now > end` (ended) use next
  year's window for countdown; active if `start <= now <= end`; upcoming if `start > now`. Never use a
  global "year has no event" shortcut. `computeEvents` returns active (soonest-ending first) + upcoming
  (soonest-starting first) and may return zero active events (renderer hero must handle that, showing
  next upcoming).
- Ledger: key `${id}:${startISO}`; write it only when the in-app notification-center entry is created
  (`config.events.enabled && notifyOnStart` and crossing `start - notifyMinutesBefore*60000 <= now`,
  with `now < start` or active? define: `now >= start - lead` and key absent). When `events.enabled` is
  false, do not write the ledger (so re-enabling before the event can still notify). Desktop OS toast
  additionally requires `notifications.desktop` + not quiet hours. Prune ledger entries whose occurrence
  start is older than 14 days. Emit `events:state` when active-set signature changes and whenever
  `config.events` changes.

## A.6 Live API (ReforgedBridge) & HUD
- `CharacterSelectEntry` JSON field is **`map`** (not `mapId`) → normalize `mapId = Number(map ?? mapId ?? 0)`.
- `titleName` may be `null` (API has no title name): keep `null` unless the API supplies a non-empty
  name/titleName; renderer falls back to `Title #<id>`.
- Enum-like strings: `String(value)` only for non-null/undefined values; fallback `'unknown'` (never the
  string "null"/"undefined").
- Health: endpoint returns HTTP 200 even when unhealthy; discovery checks JSON shape `{processId,
  entries}` and may connect with status "Unhealthy"/"Degraded" (surface health entries in UI). Health
  fetch failures (network/5xx/timeouts) count toward the 2-consecutive-failure disconnect; `503` from
  any optional endpoint is normal "not available now" → null, does NOT count toward disconnect.
- Poller: single-flight `setTimeout`-after-settle loop, abortable; per-request timeout 800 ms for
  health/state; heavy endpoints on first cycle and every 5th cycle, skipped if previous heavy batch is
  still in flight; interval changes apply next tick. Emit `bridge:snapshot` only when normalized data
  changed ignoring `updatedAt`; `getSnapshot` returns current with fresh status.
- Actions (`applyBuild`, `setCharacter`, `setPartyLoadout`): POST to our own API, 8 s timeout, non-2xx →
  `{ok:false,error:'HTTP <status>'}`; reject when not connected. 503 → renderer hint that the API is
  not ready (be in-game with a character loaded).
- HUD: `hud:setOpen` idempotent; if open, return existing; honour `GW_REFORGED_NO_HUD=1` (report
  actual open=false); create HUD only after main window ready; on user close update `config.window.hudOpen=false`
  + emit config:changed without re-creating. Window flags: `frame:false, transparent:true,
  resizable:false, hasShadow:false, skipTaskbar:true, alwaysOnTop:true, minimizable:false,
  maximizable:false, show:false` → show on `ready-to-show`; load dev `${ELECTRON_RENDERER_URL}#hud`,
  prod `loadFile(index.html,{hash:'hud'})`. Sandboxed preload imports only `electron` (+ erased type
  imports); `on()` wraps listener as `(_e,payload)=>listener(payload)`; unsubscribe removes that wrapper.

## A.7 Windows shell
- `app.setName('GW Reforged Tool')`, set `userData` from `GW_REFORGED_USER_DATA` (mkdir) **before**
  `requestSingleInstanceLock()` and before services create paths; set `app.setAppUserModelId
  ('de.freakitout.gwreforgedtool')` on Windows before notifications.
- Titlebar overlay: height 46, colors `#0a0d13`/`#f2f5fa` (dark) and `#f5f3ee`/`#131720` (light);
  update via `win.setTitleBarOverlay` on config change and `nativeTheme.updated` when mode is `system`.
  HUD never gets titleBarOverlay.
- Production renderer CSP requires the literal `<!--CSP-->` placeholder in `src/renderer/index.html`
  (the build plugin now throws if missing). Verify `out/renderer/index.html` uses relative `./assets/...`
  paths after the first build.

## A.8 Scope priorities (if the clock runs short)
Must-have acceptance: builds/typecheck + unit tests + `npm run build` + Electron E2E smoke + screenshots
(dark/light, gold + one alternate accent at 1440×900 and 1280×800) + `electron-builder --dir` runnable.
Stretch (do after must-have): DXVK auto-install polish, extra live-API cards (character,
HP/energy, level/XP, map/instance, currencies, title progress, health, character switch, apply build),
installer/portable artifacts, extra accent matrix screenshots. The bridge poller still normalizes all
fields (cheap).

---

# Addendum B — Own injected API ("ReforgedBridge", Stufe 1 + Stufe 2)

Normative specification: **`docs/BRIDGE_SPEC.md`**. Summary of Electron-facing contract additions:

- `AppConfig.api` (defaults): `{ mode: 'bridge', bridge: { enabled: true, injectOnLaunch: true,
  pollIntervalMs: 1000, entityRange: 1500, maxEntities: 200 } }`.
  Validation: mode ∈ `bridge|off`; booleans strict; clamp `pollIntervalMs` 1000–10000
  (internal/test override may go lower), `entityRange` 200–5000, `maxEntities` 10–500. Existing configs
  without `api` get defaults. Missing `bridge` keys merge from defaults.
- Mode semantics: `bridge` = ReforgedBridge active (subject to `bridge.enabled`); `off` = bridge off
  (service disabled, data reset). The Electron bridge service runs/polls only in `bridge` mode; the
  launcher injects the bridge DLL only when `bridge.enabled && bridge.injectOnLaunch`.
- New RPCs: `bridge:getSnapshot` → `BridgeSnapshot`; `bridge:rescan` → `BridgeSnapshot`;
  `bridge:inject` → `ModActionResult` (inject into the running Gw.exe; error if none/game not running);
  `bridge:applyBuild { code }`, `bridge:setCharacter { identifier }`, `bridge:setPartyLoadout { loadout }`
  → `ModActionResult` (POST to own API).
- New events: `bridge:status` (`BridgeStatus`), `bridge:snapshot` (`BridgeSnapshot`), `bridge:event`
  (`BridgeEvent`), `bridge:chat` (`BridgeChatMessage`). `app:bootstrap` now includes `bridge: BridgeSnapshot`.
- Token security: discovery file contains token; token stays internal to main (never logged, never placed
  in snapshots/events/IPC). Auth via `X-Reforged-Token` header / `?token=` WS; no CORS; localhost only.
- Diagnostics: new check id `refbridge`: `true` when connected; `false` only for mode `bridge`/active bridge
  in `error` state; otherwise `null` (neutral, e.g. game not running/unavailable).
- Launcher: after spawning Gw.exe (owned), bridge injection is scheduled asynchronously (~1.2 s) when
  enabled; failures are logged and never abort the game launch. External games are only injected via the
  explicit `bridge:inject` RPC.
- Discovery directory: `GW_REFORGED_BRIDGE_DIR` env override or default `%LOCALAPPDATA%\GW Reforged Tool\bridge`.
  Bridge binaries dir: `GW_REFORGED_BRIDGE_BIN_DIR` env override or packaged `process.resourcesPath/bridge`
  (dev: `native/dist/win-x86`). `GW_REFORGED_DISABLE_BRIDGE=1` disables bridge service/injection (tests).
- HUD open state is `window.hudOpen` via `hud:setOpen`; all previously documented HUD/Kompass behaviour is
  bridge-only.

---

# Addendum C — v1.1 (Auto-Updater + launcher character switch + bridge extras)

Norm: **`docs/UPDATE_SPEC.md`** (auto-updater) and **`docs/BRIDGE_SPEC.md` §9** (native chat/effects/names/ping,
inventory items, launcher character switch).

- `AppConfig.update` (defaults `{ autoCheck: true, feedUrl: '', repo: 'FreakItOut/GW-Reforged-Tool' }`),
  validation per UPDATE_SPEC §1. `AppConfig.version` stays 1 (schema additive).
- `app:bootstrap` includes `updateStatus: UpdateStatus` (initial `idle`). Existing configs merge defaults.
- New RPCs: `update:getStatus`, `update:check`, `update:download`, `update:install` → `UpdateStatus` /
  `ModActionResult`; event `update:status`. Auto-check ~5 s after startup when eligible (`autoCheck` and
  packaged or custom feedUrl). No secrets; errors short English messages.
- `game:restartWithCharacter { characterName }` → `{ ok, pid?, error? }`: stop running game if needed (wait
  stopped ≤15 s) then launch with `characterOverride: characterName` (same launch path, `-character` arg,
  auto-login rules); no crash auto-restart on the manual stop; serialize with launch guard.
- `BridgeSnapshot.inventoryItems: { name, quantity }[] | null` (new required field; backend sets from
  `/inventory` names, cap 100; mock/demo/QA mocks updated). Native `/inventory` wire items gain optional
  `name`; native advertises `chat` capability now; effects `remainingMs`, entity/item names, `metrics.pingMs`
  populated best-effort (null if unavailable).
- Version bumped to **1.1.0** (`package.json`); release artifact names use 1.1.0; `scripts/make-update-manifest.mjs`
  generates `release/latest.json` per UPDATE_SPEC §9.
- Frontend: Settings section `updates` (see UPDATE_SPEC §8), Kompass character-switch via
  `game:restartWithCharacter` + confirm dialog, inventory card shows named items when `inventoryItems` present
  (unnamed items kept as „(Name nicht lesbar)“), entities effects show remaining seconds,
  i18n DE/EN mirrored, demo bridge updated (`updateStatus`, inventoryItems, restart RPC).

---

# Addendum D — v1.0.0 (system/diagnostics, GWToolbox plugins, quote alerts, character names)

Normative additions to the RPC map (`src/shared/contracts.ts` is the source of truth):

- **HUD:** `hud:setOpen { open } → { open }`; config `window.hudOpen` (replaces the old provider HUD flag,
  migrated on load). `window.autoMinimizeOnGameStart` (default false) minimizes the main window only when
  **the app's own launch** (including crash auto-restart) transitions `starting → running`; never for
  externally detected/already-running games or resumed/reconciled sessions (pure helper
  `shouldAutoMinimize(enabled, prev, next)` in `src/shared/domain/autoMinimize.ts`); the HUD is untouched
  and there is no auto-restore.
- **Diagnostics:** `app:diagnostics` has exactly 9 ids (`game-install`, `game-executable`, `encryption`,
  `trade-kamadan`, `trade-ascalon`, `refbridge`, `mods-state`, `config-writable`, `autostart`).
  `app:systemCheck → SystemCheckReport` and `diagnostics:exportPackage → DiagnosticsExportResult`
  (see §2). The export ZIP is written by `diagnosticsPackage.ts` using the pure Node ZIP writer `zip.ts`;
  the test-only ZIP reader enforces bounds/limits on untrusted archives.
- **Character names:** `game.savedCharacterNames: string[]` (max 20, trimmed, dedupe case-insensitive,
  ≤ 32 chars each) is a UI shortcut list only; `game.characterName` is what becomes `-character "<Name>"`.
- **GWToolbox plugins:** `gwtoolbox:getState → GWToolboxPluginsState`, `gwtoolbox:setPluginEnabled
  { fileName, enabled } → GWToolboxMutationResult`, `gwtoolbox:setWorldCompletionSettings
  WorldCompletionSettings → GWToolboxMutationResult`. Profile dir `Documents\GWToolboxpp\<COMPUTERNAME>`
  (override `GW_REFORGED_GWTOOLBOX_PROFILE`); edits target `configs/default/modules/Plugins.json`
  (`enabled_plugins`) and `plugins/World Completion.json` with atomic write + `.bak`, preserving unknown
  keys; mutations await a fresh async process probe and are refused while GW or GWToolbox is confirmed
  running (a probe failure counts as "not confirmed running" – fail-open, documented) and take effect
  after a GWToolbox restart. `gwtoolbox:getState` runs the async probe in an async IPC handler; read-only
  RPCs, systemCheck and diagnostics never block the main thread.
- **Quote alerts:** `trade.quoteAlerts: TradeQuoteAlert[]` (max 100) evaluated edge-triggered on fresh live
  quotes (`price = entry.sell ?? entry.buy`; `above` at `>=`, `below` at `<=`; re-arms when false). Every hit
  always shows an in-app toast („Preisalarm: {name}“ / „{price} g · {condition}“) independent of the alert
  actions; sound plays only if `actions.sound && notifications.sound`; hits appear in the hits card and as a
  backend notification-center entry; Discord webhook from the backend when configured. Edited or re-enabled
  alerts re-arm (fingerprint `{key,direction,price}` plus enabled transitions; only fresh live snapshots fire).
  Event `trade:quoteAlert` with `{ alert, entry, price, at }`.
- **Mods:** state gains `appliedGameDir`; conflict kind `game-dir-changed`; `needsApply` is set when the
  game folder changed or managed files are missing/mismatched (a zero-managed-file Apply does not flag
  `game-dir-changed`). Originals are archived **before** any unlink/replace (an archive failure aborts
  Apply/restore without touching originals or game files); originals are kept per folder (old ones under
  `mods/originals/archive/<hash>/`); restoring a backup from another folder is rejected with
  `game_dir_mismatch` (legacy backups without `gameDir` are rejected only after a folder change and
  allowed when there is no change evidence); after a folder reset, persisted old-folder ownership hashes
  are ignored (identical files in the new folder are captured as originals); a failed restore rolls back
  `.orig` bytes, manifest, game files and state. Legacy state is adopted when hashes match.
- **Inventory/entities:** `name` is nullable; unnamed items/entities are kept and rendered with the
  „(Name nicht lesbar)“ placeholder plus the id.
- **Metrics:** `pingMs` and `gameThreadHz` are always `null` (no safe read); UI shows `n/v` /
  „Nicht verfügbar“.

---

# Addendum E — v1.1 improvement package, Batch 1 (first-run locale, updater comfort, HUD controls)

Normative additions to `src/shared/contracts.ts` (source of truth). `AppConfig.version` stays 1
(additive schema). New config fields are optional in the TypeScript interfaces only so existing
renderer/demo literals keep compiling; the backend always writes concrete values and merges the
defaults into older config files without warnings.

## E.1 First-run language auto-detection

- Pure helper `src/shared/domain/firstRunLocale.ts`:
  `resolveFirstRunLocale(systemLocale: string | undefined | null, env?: Record<string, string | undefined>): 'de' | 'en'`.
- Fresh profile only (no `config.json` yet): `config.locale = 'de'` when the OS display language
  (`app.getLocale()`) starts with `de` (case-insensitive), otherwise `'en'`; `'de'` when detection
  is empty/undefined/throws. Existing configs keep their stored `locale` unchanged (detection is
  not consulted).
- Env override `GW_REFORGED_UI_LOCALE` (`de`/`en`, case-insensitive, trimmed; invalid ignored)
  wins for the fresh-profile detection (tests/E2E).
- Sidebar/Settings changes keep using `config:update { locale }` as before.

## E.2 Auto-updater comfort

- **Periodic background check:** in addition to the existing check ~5 s after startup,
  `UpdateService` re-runs the check every 24 h (`AUTO_CHECK_INTERVAL_MS = 86_400_000`) while the
  app is running. Same gating as auto-check (`config.update.autoCheck === true` AND packaged or
  non-empty `feedUrl`). The next run is scheduled only after the previous check settled (no
  overlap); disabling `autoCheck` cancels it; `dispose()`/quit clears the unref'd timer; network
  errors keep the normal `error` status and retry on the next interval.
- **Tray hint:** pure helper `resolveTrayUpdateHint(locale, status)` in
  `src/shared/domain/updateHint.ts`. While `updateStatus.state` is `available` or `downloaded`
  and `latestVersion` is non-empty, the tray menu shows a first item
  „Update verfügbar: vX.Y.Z“ (EN: „Update available: vX.Y.Z“) and the tray tooltip appends the
  same hint. The item disappears/restores for `idle`, `checking`, `up_to_date`, `downloading`,
  `installing`, `error`, `unsupported`. Clicking it focuses/shows the main window and broadcasts
  the existing event `navigate` with payload `'settings'` (frontend routes to Settings → Updates).
- **`update.installOnQuit`:** `boolean`, default `false` (in `UpdateConfig`; optional in the TS
  type for compatibility, always written by backend; merged/sanitized like `autoCheck`; strict
  `config:update { update: { installOnQuit: boolean } }` throws on non-boolean). `UpdateStatus`
  gains `installOnQuit: boolean` (mirror of the config; emitted via `update:status` when toggled).
  When quitting (tray Quit, `app:quit`, window close, menu/OS quit), if `installOnQuit === true`
  AND state is `downloaded` AND `canInstall === true` for this runtime kind AND a downloaded path
  and 64-hex SHA-256 asset are present, the quit is captured and the existing `install()` flow is
  launched (it re-hashes the file; mismatches abort with `checksum_mismatch` and fall through to
  a normal quit). Otherwise the app quits normally. Portable-shortcut cleanup and `will-quit`
  still run on the real exit.

## E.3 Focus-HUD controls

- Config additions under `AppConfig.window` (defaults written by backend):
  - `window.hudOpacity: number` — 0.3–1.0, default `1.0` (rounded to 2 decimals; out-of-range
    numeric values are clamped in sanitize and `config:update`, wrong types throw/warn).
  - `window.hudClickThrough: boolean` — default `false`.
  - `window.hudBounds: HudBounds | null` — default `null`; `HudBounds = { x, y, width, height }`
    in DIP/virtual-screen coordinates (may be negative on multi-monitor setups). Coordinates are
    rounded; width/height are clamped to 240–1600 × 120–1200 on persist. Persisted (debounced
    300 ms) on user move/resize; `null` means “center on primary display on open”.
- RPCs (callable from the main window; the HUD stays controllable from the main window because
  click-through disables HUD mouse input):
  - `hud:getOptions` `void → HudOptionsState`.
  - `hud:setOptions` `{ opacity?: number; clickThrough?: boolean } → HudOptionsState`.
    Non-number/non-finite opacity or non-boolean clickThrough (or non-object payload) rejects with
    `Invalid HUD options…`; numeric opacity is clamped to 0.3–1.0. Persists via
    `window.hudOpacity` / `window.hudClickThrough` (emits `config:changed`) and applies live
    (`setOpacity`, `setIgnoreMouseEvents(clickThrough, { forward: true })`). `{}` returns current
    state without writing config.
  - `hud:resetPosition` `void → HudOptionsState`. Clears `window.hudBounds` and re-centers the
    open HUD on the primary display.
  - `hud:setOpen { open } → { open }` unchanged (`window.hudOpen`, `GW_REFORGED_NO_HUD=1` honoured).
  - `HudOptionsState = { open: boolean; opacity: number; clickThrough: boolean; bounds: HudBounds | null }`.
  - Optional extra `config:update { window: { hudOpacity, hudClickThrough, hudBounds } }` also
    applies live via `syncFromConfig`.
- Geometry (`src/shared/domain/hudGeometry.ts`): on open the saved rectangle is restored only if
  at least 48×32 DIP overlaps a connected display work area; it is clamped fully into that
  display. If no longer visible (monitor unplugged/layout changed) it is moved to the nearest
  connected display and clamped inside its work area (never off-screen; null → centered on
  primary). Display add/remove/metrics changes re-clamp an open HUD and persist the clamped
  bounds. Windows HUD BrowserWindow remains `resizable: false`; size changes only come from
  clamping.

---

# Addendum F — Batch 2 (trade price history + CSV export, GWToolbox binary verification, font scaling)

## F.1 Trade price history (7-day trend)

- Store: `<userData>/price-history.jsonl` (next to `trade-history.jsonl`), one compact JSON line
  per sample: `{"t": <epochMs>, "prices": { "<traderKey>": <gold> }}`. Only numeric, finite,
  strictly positive prices are stored. **Primary price = `sell ?? buy`** (same as quote alerts /
  `quoteAlertPrice`; the sell side the UI shows when present, otherwise buy).
- Recording: on every successful **fresh live** trader-quotes fetch (same gating as quote alerts;
  never on cache loads or fetch errors). Sampling is throttled to **at most one snapshot per
  15 minutes** (`PRICE_HISTORY_MIN_INTERVAL_MS`); a sample is skipped when the previous sample is
  younger. Empty/zero/NaN prices are dropped; a snapshot with no valid price is not written.
- Retention/safety: samples older than **14 days** are pruned on load and on append; max 2000
  snapshots. Writes are serialized (sync append / atomic rewrite on prune). Corrupt or partial
  trailing lines are skipped, logged and compacted. `trade:clearHistory` does **not** clear price
  history. Like `trade-history.jsonl`, it is not included in diagnostics packages or backups
  (prices only, no secrets).
- RPC: `trade:priceHistory` request `TradePriceHistoryRequest | void`:
  `{ keys?: string[]; days?: number }` — `days` clamped to 1–14 (default 7); `keys` omitted or
  empty = all keys with data, otherwise only the requested keys (trimmed, unique, max 500).
  Response `TradePriceHistory`:
  ```ts
  interface TradePricePoint { t: number; price: number } // epoch ms, gold
  interface TradePriceHistory { generatedAt: number; days: number; series: Record<string, TradePricePoint[]> }
  ```
  `generatedAt` = server time (epoch ms); only keys with at least one point in the window are
  present; points are ascending by `t`.

## F.2 Trade history CSV export

- RPC: `trade:exportCsv` `void → TradeCsvExportResult`:
  `{ canceled: true }` on dialog cancel, else
  `{ canceled: false; path: string; rows: number; skipped: number }`.
- Opens a native save dialog parented to the focused/main window, title “Export trade history as
  CSV”, filter `CSV (*.csv)`, default path `Documents/gw-reforged-trade-history-YYYY-MM-DD.csv`
  (UTC date). Missing history exports a header-only CSV. Dialog/read/write failures reject with a
  clear message (`Could not open save dialog…`, `Could not read trade history…`,
  `Could not write CSV file…`) for the renderer toast.
- Format: UTF-8 with BOM (`\uFEFF`), RFC 4180 quoting (fields with `"`, `,`, CR/LF are quoted and
  embedded quotes doubled), CRLF line endings. Columns in order:
  `timestamp,channel,sender,message,id` — `timestamp` is ISO-8601 UTC; `channel` is
  `kamadan|ascalon`. `TradeMessage` has no direction/intent/price fields, so no such columns exist.
  Corrupt/partial lines in `trade-history.jsonl` are skipped and counted in `skipped`; `rows` is
  the number of exported messages (excluding header).

## F.3 GWToolbox++ binary verification

- Additive optional fields on `ModToolInfo` (only set for `id === 'gwtoolbox'` when installed):
  - `signatureStatus: 'valid' | 'unsigned' | 'invalid' | 'unknown'`
  - `signerSubject: string | null` (certificate subject when signed/available)
  - `sha256: string | null` (lowercase hex of `GWToolbox.exe`)
  - `peValid: boolean` (valid PE32 x86 image)
- Verification runs for `<userData>/tools/gwtoolbox/GWToolbox.exe` and is cached per
  path + mtime + size (polls/`getState()` do not re-hash or respawn PowerShell for an unchanged
  file). SHA-256 is always computed when readable. PE check: MZ, PE signature, machine `0x014c`
  (x86) and optional-header magic `0x10b` (PE32); x64/PE32+/non-PE fails.
- Authenticode: a valid PE32 without an embedded certificate table is `unsigned` directly (no
  PowerShell spawn). If a certificate table exists on Windows, `Get-AuthenticodeSignature
  -LiteralPath <path>` (PowerShell, 8 s timeout, path passed via env var) runs and maps
  `Valid → valid`, `NotSigned → unsigned`, `HashMismatch|NotTrusted → invalid`, anything else
  (including missing PowerShell/timeout/unparsable output) → `unknown`. Non-Windows never spawns
  PowerShell: signed files report `unknown`, unsigned remain `unsigned`.
- Policy: **unsigned/invalid/unknown never blocks GWToolbox++ start or actions** (reported for a
  UI badge). An **invalid PE32/x86 binary** is reported through the existing `ModToolInfo.error`
  field (`GWToolbox.exe verification failed: …`) when no action error is present; `signatureStatus`
  is then `unknown`. Never throws/crashes the mods check.

## F.4 Font scaling config

- `AppConfig.theme.fontScale: number` — default `1.0`, allowed range **0.85–1.3**, rounded to two
  decimals (helper `clampFontScale` in `src/shared/domain/theme.ts`). Optional in the TypeScript
  interface for compatibility; the backend always writes it and merges it silently into older
  configs without warnings. Sanitize clamps out-of-range numbers (warns + falls back to 1.0 on
  wrong types); `config:update { theme: { fontScale: number } }` clamps numbers and throws
  `Invalid config: theme.fontScale` for non-numbers/NaN. The renderer applies the scale.
