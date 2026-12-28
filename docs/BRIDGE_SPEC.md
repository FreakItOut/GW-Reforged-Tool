# ReforgedBridge — Own Injected API (Scope: Stufe 1 + Stufe 2, read-only)

Status: specified 2026-12-24, consolidated for v1.0.0. Scope decision by user: **Stufe 1 + Stufe 2 only**; Stufe 3
(UI actions, chat send, bot-like automation) is explicitly excluded. The Live API is **only** ReforgedBridge:
`ApiMode = 'bridge' | 'off'` (no other live-API provider exists).

Goal: our **own** x86 DLL **ReforgedBridge** reads game data through the community library **GWCA** (from GWToolboxpp,
MIT) and exposes our own JSON REST + WebSocket API. Our desktop app is its primary client.

> Live-game verification is still required with a running Guild Wars Reforged client (injection/GWCA ABI/hooks).
> Everything up to the protocol is testable offline (Rust unit tests, mock bridge server, Electron mock servers, E2E
> against `refbridge-mock`).

## 0. Delivery status (2026-12-25)

- **Implemented & verified offline:** `native/refbridge-core` (HTTP/WS protocol, auth, discovery, rings), `refbridge.dll`
  (dynamic GWCA C-ABI loading, Stufe-1 collectors/actions, Stufe-2 collectors via GWCA + polling event diffing),
  `refbridge-injector.exe`, `refbridge-mock.exe`, `scripts/build-bridge.mjs`, Electron `BridgeService` (discovery,
  WS + REST, actions, launcher auto-injection, `api` config, diagnostics `refbridge`), full UI (Kompass Stufe 1+2,
  Settings „Eigene API“, provider-aware Dashboard/Builds/HUD).
- **Tests:** `cargo test --workspace` → 45 passed; Vitest → 30 files / 610 tests (566 Backend/Domain + 44 UI);
  QA Electron E2E with the real `refbridge-mock.exe`. Reviews: all P0/P1/P2 fixed; reopen conditions documented in
  `docs/reviews/reviewer-bridge*.md`.
- **Live-game validation (user, 2026-12-25):** ReforgedBridge injected, connected and ran a full game session **both without
  GWToolbox and together with GWToolbox++ 8.34** after two live compatibility fixes:
  1. our vendored GWCA is loaded as `refbridge_gwca.dll` (unique module name) because GWToolbox 8.34 forcibly
     terminates/unloads any foreign module named `gwca.dll` (`LoadGWCADll` → `FreeLibrary`) which previously caused
     execute-AV crashes (`0xC0000005`) after ~10–35 s; and
  2. GWToolbox is launched headless with `GWToolbox.exe /pid <Gw.exe pid>` because launching it without arguments opens
     its interactive injection-selection window (the "dummy" window) and cancels with `InjectReply_Cancel` if closed.
  Both GWCA engines now coexist in the same game process (confirmed by user).
  3. **Combat crash with both hook engines active (user report 2026-12-25):** with GWToolbox actually
     injected (`/pid` fix), combat caused `0xC0000374` heap corruption and a dump faulting at
     `refbridge_gwca.dll + 0x3ca2d` on the game thread with both GWCA DLLs loaded. Fix: when GWToolbox is
     installed+enabled for a launch, the launcher sets `REFBRIDGE_NO_HOOKS=1`; the bridge calls
     `GW_DisableHooks()` right after `GW_Initialize()` (before GWToolbox starts) and runs in direct-memory
     read + polling mode while GWToolbox alone owns the hooks. Manual/external injection auto-detects an
     already-loaded GWToolbox/foreign `gwca.dll`. **Combat validation of this hookless mode passed (user
     confirmed 2026-12-25: GWToolbox + ReforgedBridge work together in combat).** Optional follow-up checks:
     whether every Stufe-1 action (build apply/party) works without our hooks and the depth of some Stufe-2
     collectors (effect remaining times, events on map change, social lists).
- **Still to validate over longer sessions:** Stufe-1 actions (build apply, party loadout) and remaining
  Stufe-2 collector details beyond normal play. Checklist: `native/README.md`.
- **Deliberate deviations / live-unverified items (capability-gated):**
  - Native GWCA path does **not** implement **chat** (chat-buffer parsing needs live verification) and does **not**
    implement **character switching** (`POST /character-select/{identifier}` → 503 `unsupported`; needs UI automation);
    the mock implements both. UI hides chat when capability `chat` is absent; character switching is offered through
    the launcher (`game:restartWithCharacter`, restart with `-character`).
  - Stufe-2 quality depends on GWCA data: agent names mostly null (self only), effect `remainingMs` may be null,
    inventory item names may be missing (`name: null`; items are kept), `pingMs`/`gameThreadHz` are always null (no
    safe read), events are polling-derived (no StoC hooks), friend names read as bounded 20-byte narrow fields.
  - Account data (login, roster) is read account-wide (available at character select) and kept as last known if the
    game pointers become temporarily unreadable; per-character in-game data is cleared to 503/null outside the game.
  - Injector exit code 6 = target rejected (not x86 / not `Gw.exe`).
  - **Live-game validation still pending** (GWCA ABI/offsets/thread context, injector into real `Gw.exe`, hooks,
    action side effects, GWToolbox gwca.dll coexistence) — checklist in `native/README.md`.

## 1. Components & ownership

| Component | Path (owner) | Deliverable |
|---|---|---|
| Protocol core (Rust rlib, host-testable) | `native/refbridge-core/**` (backend) | HTTP/WS server engine, auth, discovery, state rings, JSON DTOs, tests |
| Bridge DLL (Rust cdylib, **i686-pc-windows-msvc**) | `native/refbridge/**` (backend) | `refbridge.dll`: DLL entry, worker thread, GWCA FFI data source, actions |
| Injector (Rust bin, i686) | `native/refbridge-injector/**` (backend) | `refbridge-injector.exe <pid> <dllPath>` → LoadLibraryW in target |
| Mock server (Rust bin, host arch) | `native/refbridge-mock/**` (backend) | Serves the same protocol with synthetic data + simulated events/WS for dev/E2E |
| Vendored GWCA C-ABI DLL | `native/vendor/refbridge_gwca.dll` (commander) | GWCA library from **GWToolbox++ / gwdevhub** (MIT; C ABI 551 C exports); renamed to a unique module name so GWToolbox's own `gwca.dll` (GWToolbox unloads foreign modules named `gwca.dll`) stays untouched |
| Build script | `scripts/build-bridge.mjs` (backend) | builds release outputs to `native/dist/win-x86/` + copies `refbridge_gwca.dll` |
| Electron integration | `src/main/**`, `src/shared/**` (backend) | bridgeService, discovery/normalize, launcher injection, RPCs/events, config, diagnostics |
| UI | `src/renderer/**` (frontend) | bridge-only Kompass, Stufe-2 cards, Settings, Dashboard/HUD, demo bridge, i18n |
| Packaging | `electron-builder.yml`, `scripts/verify-package.mjs` (devops) | ship `native/dist/win-x86/*` under `resources/bridge/` (`extraResources`) |

Toolchain verified: Rust 1.100 + `i686-pc-windows-msvc` target installed; VS 2022 BuildTools linker present; x86 cdylib
build tested. Crates allowed: `serde`, `serde_json` (both pure Rust, build fine for i686); avoid async runtimes and
heavy HTTP/WS crates (implement minimal HTTP/1.1 + RFC6455 WS in `refbridge-core` with std only). No new npm deps.

## 2. Native artifact layout & runtime files

Build output `native/dist/win-x86/`:
- `refbridge.dll` — injected bridge
- `refbridge_gwca.dll` — vendored GWCA C ABI (unique module name; same directory as `refbridge.dll`; loaded by full path)
- `refbridge-injector.exe` — x86 injector
- `refbridge-mock.exe` — mock server (optional in packaging, helpful for diagnostics; include)
- `README.txt` maybe
- **GWToolbox coexistence:** GWToolbox 8.34 embeds its own `gwca.dll` and, on injection, terminates/unloads any foreign module named `gwca.dll` before loading its own. Our unique filename `refbridge_gwca.dll` avoids that collision; the bridge only observes foreign modules for logging. Both engines can then stay loaded, but double-hooking interactions remain to be validated live.

Runtime files (bridge process side; directory `REFBRIDGE_DIR` env override, default `%LOCALAPPDATA%\GW Reforged Tool\bridge`):
- `bridge-<pid>.json` discovery file (written atomically on startup, deleted on shutdown):
  `{ "pid": 1234, "port": 5181, "token": "<64 hex chars>", "protocol": 1, "bridgeVersion": "1.0.0", "gwcaVersion": "4.13.1", "startedAt": "ISO" }`
- `bridge.log` (append-only, small, rotate > 1 MB, no secrets) for diagnosis.

Environment variables:
- `REFBRIDGE_DIR` — discovery/log directory override
- `REFBRIDGE_PORT` — preferred port (if free); default scan range 5180–5200, then ephemeral
- `REFBRIDGE_TOKEN` — token override (default random 32 bytes hex)
- `REFBRIDGE_MOCK=1` — only for mock binary (no GWCA needed)

Electron test overrides (in main): `GW_REFORGED_BRIDGE_DIR` (discovery dir override), `GW_REFORGED_BRIDGE_BIN_DIR`
(bridge binary dir override; default dev `<repo>/native/dist/win-x86`, packaged `process.resourcesPath/bridge`),
`GW_REFORGED_DISABLE_BRIDGE=1` (no discovery/injection; tests).

## 3. Protocol v1 (own schema, JSON UTF-8, camelCase)

Base: `http://127.0.0.1:<port>/api/v1`. **All** `/api/v1/*` endpoints (HTTP + WS) require the token:
HTTP header `X-Reforged-Token: <token>`; WS query `?token=<token>` (WS upgrade with missing/wrong token → HTTP 401).
401 body `{ "ok": false, "error": "unauthorized" }`. Unknown path → 404 `{ok:false,error:"not_found"}`. Wrong method → 405.
All responses `Content-Type: application/json; charset=utf-8`, `Cache-Control: no-store`.
Server binds `127.0.0.1` only. CORS not needed (no browser access); OPTIONS → 204 without CORS headers.

### 3.1 Health & capabilities — `GET /api/v1/health`
```json
{
  "ok": true,
  "processId": 1234,
  "protocol": 1,
  "bridgeVersion": "1.0.0",
  "gwcaVersion": "4.13.1",
  "capabilities": ["state","character-select","build","party","inventory","entities","target","skillbar","events","chat","social","metrics","actions"],
  "startedAt": "2026-12-24T18:00:00.000Z",
  "error": null
}
```
If GWCA failed to initialise/validate, the HTTP server still starts: `ok:false`, `error:"<short reason>"`,
`capabilities:[]`; Electron surfaces it as status `error` (no endless reconnect loop; rescan retries).

`capabilities` lists only features actually implemented/available at runtime. Stufe-1 capabilities required:
`state`, `character-select`, `build`, `party`, `inventory`, `actions`. Stufe-2: `entities`, `target`, `skillbar`,
`events`, `chat`, `social`, `metrics` — advertise only what works; if a GWCA function is missing the endpoint
returns `{ "ok": false, "error": "unsupported" }` / `null` data and the capability is omitted. Goal: all listed.

### 3.2 Stufe 1 endpoints
Payload shapes are the normalised camelCase shapes already defined in `src/shared/contracts.ts`:
- `GET /api/v1/login` → `{ "email": "...", "characterName": "..." }` or `null` (503/`null` outside character select/in-game).
- `GET /api/v1/character-select` → `{ "currentCharacter": Character|null, "characters": Character[] }`,
  `Character = { uuid, name, primary, secondary, campaign, mapId, level, pvp }` (numeric primary/secondary; campaign
  string or number as available; mapId = character select map).
- `POST /api/v1/character-select/{identifier}` → `{ "ok": true }` or `{ "ok": false, "error": "..." }` (404/409/503);
  identifier = UUID or character name, URL-encoded.
- `GET /api/v1/player/state` → PlayerState (`currentExperience, level, currentLuxon, currentKurzick, currentImperial,
  currentBalthazar, maxLuxon, maxKurzick, maxImperial, maxBalthazar, totalLuxon, totalKurzick, totalImperial,
  totalBalthazar, currentHp, maxHp, currentEnergy, maxEnergy, primaryProfession, secondaryProfession, posX, posY`);
  `null` with HTTP 503 if not in-game.
- `GET /api/v1/player/info` → `{ uuid, email, characterName, accountName, wins, losses, rating, qualifierPoints, rank,
  tournamentRewardPoints }` or 503.
- `GET /api/v1/player/instance-info` → `{ mapId, districtNumber, foesKilled, foesToKill, type, districtRegion,
  language, campaign, continent, region, difficulty }` (enum-ish fields as strings) or 503.
- `GET /api/v1/player/title` → `{ id, titleName, isPercentage, currentPoints, pointsForCurrentRank, pointsForNextRank,
  tierNumber, maxTierNumber }` or 503. `titleName` may be `null`.
- `GET /api/v1/player/build-context` → `{ primaryProfessionId, unlockedProfessions, unlockedCharacterSkills:number[] }` or 503.
- `GET /api/v1/player/build` → BuildEntry `{ primary, secondary, attributes:[{id,basePoints,totalPoints}], skills:number[8] }` or 503.
- `POST /api/v1/player/build?code=<urlencoded template code>` → `{ "ok": true }` or `{ "ok": false, "error": "invalid_code"|"not_in_game"|"failed" }`.
- `GET /api/v1/player/quest-log` → `{ currentQuestId, quests:[{questId, mapFrom}] }` or 503.
- `GET /api/v1/party` → `{ entries:[{ heroId, heroBehavior, build: BuildEntry }] }` or 503.
- `POST /api/v1/party` body `{ entries:[{ heroId, heroBehavior, build: BuildEntry }] }` → `{ "ok": true }` / `{ ok:false, error }`.
- `GET /api/v1/inventory` → **Electron normalises to summary**; wire returns full inventory info:
  `{ bags:[{ bagType, items:[{ itemModelId, name?, quantity, ... }] }] }` (at minimum `bagType`, items with
  `itemModelId`/`name`/`quantity`; extra fields allowed). Electron maps to the inventory summary
  `{ bagCount, itemCount, bags:[{type,itemCount}] }`; `name` is nullable and items without a readable name are
  kept (`name: null` → UI shows „(Name nicht lesbar)“ with the model id).

### 3.3 Stufe 2 endpoints (read-only)
- `GET /api/v1/entities?range=<u>&limit=<n>` → 
  `{ "targetId": <agentId|null>, "range": 1500, "totalCount": 42, "updatedAt": "ISO", "entities": [ BridgeEntity... ] }`
  - Entities sorted by `distance` ascending, filtered to `distance <= range` (default from Electron config, clamp 200–5000),
    truncated to `limit` (default maxEntities clamp 10–500). `totalCount` = count within range before truncation.
  - `BridgeEntity`: `{ id:number, type:'player'|'ally'|'enemy'|'npc'|'item'|'gadget'|'unknown', name:string|null,
    primary:number|null, secondary:number|null, level:number|null, hp:number|null, maxHp:number|null, x:number, y:number,
    distance:number, alive:boolean, effects:[{ skillId:number, remainingMs:number|null }] }`.
    Player agents: `name`, `primary`, `secondary`, `level`, `hp/maxHp` where available; NPC/enemy names may be null.
    Classification best-effort from GWCA agent allegiance/type; never crash on unknown types.
- `GET /api/v1/skillbar` → `{ "slots":[{ slot:1..8, skillId:number, rechargeRemainingMs:number|null }], "updatedAt":"ISO" }`.
  `rechargeRemainingMs` null if the client cannot provide cooldowns.
- `GET /api/v1/events?since=<seq>` → `{ "latestSeq": 120, "events": BridgeEvent[] }` (all events with `seq > since`, ascending,
  max 200; `since` omitted → latest up to 100). `BridgeEvent`: `{ seq:number (monotonic from bridge start), type,
  timestampMs:number (epoch ms), data:object (scalar values only) }`.
  Event types (best-effort; `capabilities` may omit some): `map_change {mapId}`, `instance_start {mapId}`,
  `instance_end {mapId?}`, `player_died {}`, `player_respawned {}`, `target_changed {targetId:number|null}`,
  `level_up {level}`, `skill_used {skillId, targetId?}`, `chat_message {channel, sender, message}`,
  `dialogue {dialogId?}`, `loot {itemId?, name?}`, `other {kind?, ...}`. **Required baseline:** `target_changed`,
  `player_died`, `player_respawned`, `map_change`; the rest best-effort. Rings: last 500 events retained.
- `GET /api/v1/chat?since=<seq>&limit=<n>` → `{ "latestSeq": 80, "messages":[{ seq, channel, sender, message, timestampMs }] }`
  (ascending seq; default last 100, max 300). Channels: `all|trade|team|guild|alliance|whisper|local|emote|system|other`.
  Read-only. Ring: last 300 messages. Captures the in-game chat buffer only; local only.
- `GET /api/v1/social` → `{ "guild": { "name": "...", "tag": "[TAG]" }|null, "members":[{ name, rank:number|null, online:boolean|null }],
  "friends":[{ name, online:boolean }], "updatedAt":"ISO" }` (bounded: members max 200, friends max 200).
- `GET /api/v1/metrics` → `{ "pingMs": number|null, "gameThreadHz": number|null, "uptimeSeconds": number, "updatedAt":"ISO" }`.

### 3.4 WebSocket push — `ws://127.0.0.1:<port>/api/v1/ws?token=<token>`
RFC6455 text frames with JSON. Server → client frames:
- `{ "type":"hello", "protocol":1, "processId":1234, "bridgeVersion":"1.0.0", "gwcaVersion":"...", "capabilities":[...], "startedAt":"ISO" }` immediately on connect.
- `{ "type":"tick", "data":{ "playerState": PlayerState|null, "skillbar": Skillbar|null, "metrics": Metrics|null } }` — every 500 ms while connected when data exists.
- `{ "type":"entities", "data":{ targetId, range, totalCount, updatedAt, entities } }` — every 500 ms (uses range/limit from last REST query or defaults 1500/200; a WS client may send `{ "type":"config", "entityRange":1500, "maxEntities":200 }`).
- `{ "type":"event", "data": BridgeEvent }` — on each new event.
- `{ "type":"chat", "data": BridgeChatMessage }` — on each new chat message.
- `{ "type":"heartbeat", "timestampMs": <epoch ms> }` — every 5 s.
- Client may send `{ "type":"ping" }` → `{ "type":"pong", "timestampMs": ... }`.
- Malformed client frames are ignored (no crash). Server closes on write errors. Multiple WS clients supported (broadcast via shared list); simple per-client bounded queue, drop oldest on backpressure.

### 3.5 Error semantics
- JSON error body `{ "ok": false, "error": "<code>", "message": "<human text>"? }` with appropriate HTTP status:
  400 invalid input, 401 unauthorized, 404 not available/unknown path, 409 conflict (e.g. cannot switch char now),
  500/503 GWCA call failed/not in game. Never panic across FFI boundary; all GWCA calls wrapped; poisoned mutexes recovered.

## 4. Native implementation notes

- **DLL entry**: on `DLL_PROCESS_ATTACH` spawn worker thread (don't do heavy work in DllMain); on `DLL_PROCESS_DETACH`
  signal shutdown (best effort), remove discovery file. Export `RefBridge_Start` (idempotent) and `RefBridge_Stop`,
  `RefBridge_GetVersion` for diagnostics.
- **GWCA loading**: `LoadLibraryW(<dir of refbridge.dll>\refbridge_gwca.dll)` (unique module name — never plain
  `gwca.dll`, which GWToolbox would forcibly unload); resolve required exports via `GetProcAddress`
  (missing optional exports → omit capability, missing required → health ok:false). Validate ABI via
  `GWCA_ValidateApi` if available (GWCA headers from gwdevhub/GWToolboxpp, MIT); call GWCA initialisation sequence
  (`GW_Initialize`, hooks). Log failures; never crash the game. Do **not** call `MemoryPatcher` or
  packet injection; only read APIs + documented action APIs (apply build, character switch, party set). GWCA `EnableHooks`
  / event callbacks as needed for events/chat; keep hooks minimal and removable.
- **Hooks mode:** without GWToolbox the bridge runs with its **own GWCA hooks enabled**; with GWToolbox installed for
  the launch it runs hookless (`GW_DisableHooks()` after `GW_Initialize()`, `REFBRIDGE_NO_HOOKS=1`). Hooks-enabled
  startup logs `bridge mode: GWCA hooks enabled (no GWToolbox detected)`.
- **Threading**: all GWCA access is serialised on one worker thread (collector + command executor). HTTP/WS handler
  threads only read cached snapshots (Arc<Mutex<State>>) and enqueue actions with a reply channel + timeout (3 s).
  Worker cadence: update player state/skillbar/metrics/entities every ~250–500 ms; heavy data (inventory, info,
  character select, quest, party, social, title, build-context) every ~1–2 s; event rings pushed to WS subscribers.
  Compute diffs so WS events/chat are sent once. Game-thread safety: follow the documented GWCA thread-safety rules for
  which calls need game-thread/hook context; wrap everything, degrade gracefully (null field) instead of faulting.
- **Stufe 1/2 sources**: GWCA headers (`Dependencies/GWCA/include/GWCA/**` in gwdevhub/GWToolboxpp, MIT) and the
  C ABI exports of our vendored `refbridge_gwca.dll` (inspect with a PE export dump): Agents (get agent array /
  agent by id, char data, allegiance/type, pos, hp, effects), SkillbarMgr (skillbar skills,
  recharge), StoCMgr/EventMgr (packet hooks for events + chat; register callbacks), GuildMgr/FriendListMgr, Render/GameThread
  for metrics if available. If a specific value cannot be obtained reliably, return `null` and do not advertise that
  optional capability detail; document it in `native/README.md`.
- **Mock binary** (`refbridge-mock.exe`): same core server; synthetic state driven by a timer (HP/energy vary, position
  drifts, target changes, simulated entities/skillbar/social/metrics, periodic events + chat); supports env
  `REFBRIDGE_DIR`, `REFBRIDGE_PORT`, `REFBRIDGE_TOKEN`, `REFBRIDGE_MOCK=gwca-fail` (health ok:false) for tests; no game needed.
  Also accept `--scenario <name>` or env `REFBRIDGE_MOCK_SCENARIO=default|offline|degraded` if useful.
- **Injector**: `refbridge-injector.exe <pid> <dllPath>`: OpenProcess(PROCESS_ALL_ACCESS subset), VirtualAllocEx,
  WriteProcessMemory wide path, CreateRemoteThread(LoadLibraryW), WaitForSingleObject (≤5 s), GetExitCodeThread,
  VirtualFreeEx, CloseHandle. Exit codes: 0 ok, 2 bad args, 3 open process failed, 4 write/alloc failed, 5 LoadLibrary
  failed/timeout. Works on x86 Gw.exe from an x86 injector. Print one concise status line.
- **Build** (`scripts/build-bridge.mjs`): `cargo build --release` for `refbridge-core` tests/host, then cross-build
  `--target i686-pc-windows-msvc` for `refbridge` (cdylib) and `refbridge-injector` (bin), host build for
  `refbridge-mock`; copy artifacts + `native/vendor/gwca.dll` → `native/dist/win-x86/`. Support `--skip-tests`/fast mode
  if useful; must work offline after first cargo fetch (document `cargo fetch`).

## 5. Electron main integration (backend, wave N2)

- **Config** (`contracts.ts`): `config.api = { mode:'auto', bridge:{ enabled:true, injectOnLaunch:true, pollIntervalMs:1000, entityRange:1500, maxEntities:200 } }`.
  Validation: mode enum; booleans strict; clamp pollIntervalMs 1000–10000 (test-only override allowed internally), entityRange 200–5000, maxEntities 10–500.
  Existing config files without `api` receive defaults. `config:update` reacts (service restart/reconnect, launcher injection
  flag on next launch).
- **`bridgeService.ts`**:
  - Discovery: read `GW_REFORGED_BRIDGE_DIR` or `%LOCALAPPDATA%\GW Reforged Tool\bridge\*.json`; validate shape
    (`pid, port, token, protocol`); stale files (pid dead / health 401/timeout) ignored and optionally cleaned.
    Probe `GET /api/v1/health` with token (`AbortSignal.timeout(800)`). Prefer candidate whose `pid` matches running
    Gw.exe (own or external detection); else first healthy. Rescan every 5 s while disconnected; explicit `bridge:rescan`.
    `api.mode === 'off'` → service disabled (status `unavailable`, no polling/WS). `bridge` → active (subject to
    `bridge.enabled`).
  - Connected: status `connected` with health fields; open WS (`/api/v1/ws?token=`) with reconnect backoff; on `hello`
    update capabilities; REST poll loop (single-flight, setTimeout-after-settle) every `pollIntervalMs` for
    `/player/state` + `/skillbar` + `/metrics` + `/entities?range&limit` (or rely on WS tick/entities frames and only
    fallback REST if no frame for >2× interval); slow batch every 5 cycles: `/login`, `/character-select`, `/player/info`,
    `/player/instance-info`, `/player/title`, `/player/build-context`, `/player/build`, `/player/quest-log`, `/party`,
    `/inventory`, `/social`, `/health`. Normalise to `BridgeSnapshot` (reuse the existing bridge normalizer shapes; inventory full →
    summary `{bagCount,itemCount,bags:[{type,itemCount}]}`). `null`/503 → field null (not disconnect); only health probe
    failures (2 consecutive) → disconnect (reset data, status unavailable/error, emit status+snapshot). Emit
    `bridge:snapshot` on change (ignore updatedAt) + `bridge:status` on state change; WS `event`/`chat` frames: append to
    bounded slices (events last 200, chat last 200), emit `bridge:event`/`bridge:chat` AND include in snapshot state.
    Ring updates must dedupe by seq.
  - Actions: `bridge:applyBuild {code}` → POST `/player/build?code=`; `bridge:setCharacter {identifier}` → POST
    `/character-select/<enc>`; `bridge:setPartyLoadout {loadout}` → POST `/party`; `bridge:inject` → locate running
    Gw.exe pid (own status pid or external probe), run injector exe `<binDir>/refbridge-injector.exe <pid> <binDir>/refbridge.dll`
    (spawn, timeout 8 s), then poll discovery up to 6 s; return `{ok}` / `{ok:false,error}`. Disabled mode → clear error.
  - Launcher: after spawning Gw.exe (owned), if `config.api.mode === 'bridge'` and `config.api.bridge.enabled &&
    injectOnLaunch`, schedule injection after ~1.2 s (non-blocking, log failures non-fatal; do not abort launch). Reuse
    bridgeService.injectIntoPid(pid). Do not inject when mode is `off`. External Gw.exe processes are never auto-injected;
    only via the explicit `bridge:inject` button.
  - `api.mode` semantics: `bridge` → bridge active (subject to `bridge.enabled`); `off` → bridgeService disabled, no
    discovery/polling/injection, data reset. HUD is bridge-only.
  - Diagnostics: check id `refbridge`: `ok:true` when connected; `ok:false` when mode==='bridge' and state==='error';
    available/disabled/not running → null.
  - `app:bootstrap` includes `bridge` snapshot; initial status scanning/unavailable. New RPCs/events per contracts.
    Preload allowlists updated. Redact token: never log/emit token, never include in snapshot (token only internal).
- **Tests (Vitest)**: discovery file parsing/stale, auth header, 401 handling, health error state, WS tick/entities/event/chat
  ingestion + dedupe + reconnect, REST polling fallback, slow batch normalisation incl. inventory summary, disconnect after
  2 health failures, config mode switching (bridge/off), actions POST paths/errors, inject spawn args/timeouts
  (injected spawn/discovery), launcher hook injection timing (fake timers), no token leakage in logs/snapshots, diagnostics.

## 6. Frontend (frontend; starts immediately against contracts + demo data)

- Store: `bridge: BridgeSnapshot` hydrated from bootstrap; reducers for `bridge:status`, `bridge:snapshot`, `bridge:event`
  (append dedupe by seq, cap 200), `bridge:chat` (append dedupe, cap 200).
- **Kompass**: header provider badge ("Eigene API · ReforgedBridge" / offline), bridge info
  (port, version, capabilities as small chips). Disconnected state: setup for ReforgedBridge (game via tool start
  → auto-inject; "Bridge jetzt injizieren" button when game running; rescan; link to docs). Connected: Stufe-1 cards +
  **Stufe-2 cards** (capability-gated):
  1. **In der Nähe** — target highlighted, counts per type (Spieler/Verbündete/Gegner/NPCs/Items), search + type filter
     chips, dense rows: type icon, name/id („(Name nicht lesbar)“ when null), level/profs, HP bar, distance, effects chips
     (skill names via catalog when available), sort by distance (fixed), range hint; empty state "Keine Entities in Reichweite".
  2. **Skillleiste** — 8 slots in bar layout with skill names/icons from catalog, recharge countdown/progress if
     `rechargeRemainingMs` present, empty slot styling.
  3. **Ereignis-Feed** — newest first events with localized descriptions + timestamp; cap ~30 visible; empty state.
  4. **Chat (lokal)** — read-only badge, channel-colored chips, sender, message, time; filter optional; last ~30.
  5. **Gilde & Freunde** — guild name/tag, member count + online dots, friends list; empty states.
  6. **Metriken** — Ping `n/v` ("Nicht verfügbar", tooltip), game-thread Hz `—`, bridge uptime (small stat cards or inline).
  All new labels DE/EN complete; use existing design tokens/cards.
- **Settings**: section "Eigene API" (Live-API): mode segmented/select (ReforgedBridge, Aus),
  bridge enabled + injectOnLaunch toggles, poll interval select (1s/2s/3s/5s), entity range + max entities inputs
  (clamped), connection status (state, port, version, pid, capabilities), buttons "Jetzt injizieren", "Neu suchen".
  Update `/ settings.api.*` i18n DE/EN.
- **Dashboard** live card + **HUD**: label "Eigene API"; HUD open state is `window.hudOpen` (RPC `hud:setOpen`), bridge-only.
  Keep existing E2E-stable structure; QA will adapt tests.
- **Demo bridge** (`demoBridge.ts`): synthesize realistic `bridge` snapshot + timers for WS-like tick/entities/events/chat
  updates, so browser preview shows all Stufe-2 cards (entities around player with target, skillbar with cooldowns,
  events, chat, guild/friends, metrics, capabilities). Demo uses `api.mode:'bridge'`, bridge connected.
- **i18n**: all new keys in de.ts/en.ts (events types, entity types, channels, settings, empty states).
- Avoid breaking existing 65 E2E steps; QA updates tests for new Kompass copy and adds bridge-mock flow.

## 7. QA / acceptance for this feature

- Rust `cargo test` (core): HTTP parsing, auth 401/200, endpoints shape, entities filter/sort/limit, rings, WS handshake/
  frames/broadcast, discovery atomic write, mock scenario, token random. `node scripts/build-bridge.mjs` produces artifacts.
- Run `refbridge-mock.exe` on a temp discovery dir; verify with real HTTP/WS calls (script) or Electron.
- Electron Vitest: bridge service (mock server), config/api validation, diagnostics, launcher injection hook.
- Electron E2E (QA): fresh profile → Kompass disconnected (bridge-focused copy); start `refbridge-mock.exe` (or Node mock)
  with discovery dir in `GW_REFORGED_BRIDGE_DIR`/child env? E2E launches app with env pointing discovery dir; mock writes
  discovery file; trigger rescan → connected; verify provider badge, Stufe-1 cards + Stufe-2 cards (entities incl. target,
  skillbar, events feed receiving new simulated event, chat receiving new message, social, metrics); Settings "Eigene API"
  section controls persist; mode `off` disables bridge; HUD shows bridge provider; actions buttons call mock POST
  (build apply/character switch) with success/error toast; no console errors; screenshots of new Kompass + settings.

## 9. v1.1 — collector & feature upgrades (2026-12-25)

Norm for auto-update: `docs/UPDATE_SPEC.md` (custom updater, GitHub/manifest feed, SHA-256 verify, install
flow, `update:*` RPCs/events, `AppConfig.update`, bootstrap `updateStatus`).

Native (Rust) additions — all capability-gated / safe-read (`ReadProcessMemory`-style guards, no
`unsafe` pointer derefs without bounds; live-unverified, unit-tested pure parsers):
- **Chat (capability `chat`)** via `GW_Chat_GetChatLog()` → `ChatBuffer*` (GWCA header `Managers/ChatMgr.h`):
  `struct ChatBuffer { u32 next, unk1, unk2; ChatMessage* messages[0x200]; }`,
  `struct ChatMessage { u32 channel; u32 unk1; FILETIME timestamp; wchar_t message[]; }` (flexible wchar string).
  Poll ring safely; dedupe by message slot/timestamp/text hash; map channel enum → our channel strings
  (ALLIANCE=0→alliance, ALLIES=1→team/other, ALL=3/GLOBAL=10→all, GUILD=9→guild, GROUP=11→team, TRADE=12→trade,
  EMOTE=6→emote, WHISPER=14→whisper, others→other/system); timestamp FILETIME → epoch ms; sender heuristics:
  if text starts with `"Sender: message"` split first `":"` (sender ≤ 40 chars, no leading bracket markers) else
  sender `""` and full text as message; strip control chars, cap 512 chars. Feed `/chat` REST + WS `chat`
  frames (ring 300, seq monotonic). Mock already implements chat; native now advertises `chat` too.
- **Effect remaining time**: use optional `GW_Effect_GetTimeRemaining(EffectData* self)` (see bindings) for
  each effect in `/entities` (`remainingMs`), fallback null if export missing/invalid. (Also elapsed if
  useful.) Must map the existing effect struct pointer correctly; test helper math/pure mapping.
- **Agent/item names**: `GW_Agents_GetAgentEncNameByAgent(agent)` / `...ById(id)` → wide string (safe read,
  cap 64) fills `BridgeEntity.name` when available (players stay; NPCs/monsters/items too). Inventory items:
  reading item wide name pointers; prefer plain fields, strip GW encoded markers `\x01..\x10` heuristically,
  cap 80) → wire `/inventory` items include `name` (nullable). Electron normalizer exposes
  `BridgeSnapshot.inventoryItems` (up to 100 `{name,quantity}`) and **keeps unnamed items** with
  `name: null`; the UI shows them as „(Name nicht lesbar)“ with the model id (title/expandable list).
- **Ping (removed in v1.2.7 crash hotfix, still removed in v1.0.0)**: the worker previously called
  `GW_UI_GetFrameByLabel(L"DnStat")` + `GW_UI_GetFrameContext(frame)` and read `LatencyFrameContext.current_ping`.
  Because that was the only worker-loop call depending on GWCA hooks (the prime suspect for a `0xC0000005` game
  crash in hooks mode), the UI-frame ping read was **completely removed from the worker**: `state.ping_ms` is
  always `None` → `metrics.pingMs` is always `null`, the UI shows `n/v` / "Nicht verfügbar", the 60 s perf line ends
  with `ping n/a`, and no `perf: ping spike` lines are emitted. `gameThreadHz` also stays null (do not fake it).
- **Character switch (feature)**: native in-game UI automation remains NOT implemented (too risky without
  live validation). Instead the app offers a robust launcher-based switch for the bridge provider:
  new RPC `game:restartWithCharacter { characterName }` (see UPDATE_SPEC §7) stops the running game and
  relaunches it with `-character "<name>"` (uses existing `-character` launch override/auto-login). Frontend
  shows „Wechseln“ buttons for bridge provider with a confirm dialog („Spiel wird beendet und mit <Name> neu
  gestartet …“). If the game is not running, the RPC simply launches with the character override.

## 8. Known constraints / honesty

- Without a running game, the GWCA-based native collector cannot be validated end-to-end; only compilation, unit tests,
  mock protocol and Electron integration are verified. Live verification checklist must be provided in `native/README.md`
  (how to start game via tool, check discovery/health, expected capabilities, what to do if gwca ABI conflicts with
  GWToolbox's gwca.dll).
- Risk: GWCA C ABI / struct layouts are version-specific. Our vendored `refbridge_gwca.dll` is the GWCA C ABI library
  from GWToolbox++/gwdevhub (551 C exports, SHA-256 `791FE6A6…F967C`); if GWToolbox loads another gwca.dll, our bridge
  loads its own by full path; conflicts are possible and documented in `native/README.md`.
- Save/build action and party action call GWCA functions that may require game-thread context; if they turn out
  unreliable, they are advertised/implemented best-effort and must not crash the game. Never enable Stufe 3 features.
- Antivirus may flag our injector; unsigned binaries caveat remains. GWCA license notices: `docs/THIRD_PARTY_NOTICES.md`.

## 10. v1.0.0 status notes (2026-12-28)

- **Config:** `api = { mode: 'bridge' | 'off', bridge: { enabled, injectOnLaunch, pollIntervalMs, entityRange, maxEntities } }`;
  HUD state is `window.hudOpen` (RPC `hud:setOpen`); new `window.autoMinimizeOnGameStart`,
  `game.savedCharacterNames`, `trade.quoteAlerts`. Legacy API modes are migrated on load (`auto` → `bridge`,
  removed provider mode → `off`), the old HUD flag migrates to `window.hudOpen`, and legacy provider config
  blocks are stripped silently.
- **Collector performance (v1.2.6):** entities are pre-filtered to `entityRange` before name/effect work, agent
  headers are read as one bounded 0x1C0-byte block with a pure parser, chat ring text is cached per slot, bag
  pointer arrays are read in one block, and the WS broadcast loop with zero clients only advances sequence
  cursors (no frame building/serialisation).
- **Perf logs in `bridge.log`:** every 60 s one INFO line
  `perf: 60s fast avg/max X/Y ms, heavy avg/max A/B ms, entities N, ping n/a`; rate-limited slow-cycle lines
  `perf: collect_fast slow X ms (entities N)` (≥ 100 ms) and `perf: collect_heavy slow X ms` (≥ 250 ms).
- **Hooks mode:** `bridge mode: GWCA hooks enabled (no GWToolbox detected)` is logged when the bridge runs with its
  own hooks; hookless lines are unchanged when GWToolbox is detected.
- **Inventory/entity names:** `name` is nullable; unnamed items/entities are kept and rendered with the
  „(Name nicht lesbar)“ placeholder plus the id.
