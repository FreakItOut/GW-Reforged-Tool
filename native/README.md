# ReforgedBridge — Native Components (Wave N1)

Own injected API providing live game state to ReforgedBridge. Scope is **Stufe 1 + Stufe 2**
(Stufe 1 read + build/character/party actions; Stufe 2 read-only). **Stufe 3 (UI automation, chat send,
packet injection, MemoryPatcher) is intentionally not implemented.**

Normative protocol spec: [`docs/BRIDGE_SPEC.md`](../docs/BRIDGE_SPEC.md) §1–§4 and
`docs/IPC_CONTRACT.md` Addendum B. This README documents the native build, runtime files, live-test
checklist and the exact GWCA mapping / known limitations.

## Architecture

| Component | Path | Target | Deliverable |
|---|---|---|---|
| Protocol core | `native/refbridge-core` | host-testable rlib | `refbridge_core`: HTTP/1.1 server, auth, discovery, port selection, state snapshots, event/chat rings, RFC6455 WebSocket framing + broadcast, logging |
| Bridge DLL | `native/refbridge` | `i686-pc-windows-msvc` cdylib | `refbridge.dll`: `DllMain` + worker thread, dynamic GWCA loader/validator, thread-safe collectors, action executor, exports `RefBridge_Start` / `RefBridge_Stop` / `RefBridge_GetVersion` |
| Injector | `native/refbridge-injector` | `i686-pc-windows-msvc` bin | `refbridge-injector.exe <pid> <dllPath>` (CreateRemoteThread → LoadLibraryW) |
| Mock server | `native/refbridge-mock` | host arch bin | `refbridge-mock.exe`: same core/protocol with synthetic data, simulated events/chat, local actions |
| Vendored GWCA | `native/vendor/refbridge_gwca.dll` | x86 | C-ABI GWCA library (MIT, from GWToolboxpp; 551 exports, SHA-256 `791FE6A6…F967C`), copied next to `refbridge.dll` as `refbridge_gwca.dll` (unique module name, see GWToolbox coexistence) |

Design constraints honoured:
- Rust crates: only `serde` + `serde_json` (pure Rust). No async runtime, no HTTP/WS crates; HTTP + RFC6455
  WebSocket + SHA-1 + base64 are implemented in `refbridge-core` with `std`.
- Single-threaded GWCA access: all GWCA reads and actions run on **one** worker thread. HTTP/WS handler
  threads only read the cached `Arc<Mutex<BridgeState>>`; POST actions are sent to the worker over a
  channel and wait at most 3 s for a reply.
- Dynamic GWCA resolution: `refbridge_gwca.dll` is loaded by **full path** from the directory containing
  `refbridge.dll` (`LoadLibraryW`), so its module base name is `refbridge_gwca.dll` (never `gwca.dll`;
  GWToolbox's collision check then cannot match it). No import library is linked; every export is resolved
  with `GetProcAddress` and typed manually. Missing optional exports omit the capability/field instead of
  crashing; missing required exports (including `GW_GetAbiVersion`), a failed `GWCA_ValidateApi`, or a
  failed `GW_Initialize` still starts the HTTP server with `/api/v1/health` `ok:false`, `capabilities:[]`,
  `error:<short reason>`. On any validation/export error after `LoadLibraryW`, `FreeLibrary` is called so
  no mismatched GWCA copy stays loaded in `Gw.exe`.
- Safety: raw-memory reads check null/alignment and array bounds (`size <= capacity <= 0x10000`), collector
  and action bodies run inside `catch_unwind`, and no `MemoryPatcher`/packet-injection/Stufe-3 APIs are used.
  A fault from a wrong offset inside the game process cannot be caught by Rust (see "Unverified offline").
- Fresh game state: every fast-collector cycle checks for a valid game context, character, world and
  player agent. When out of game (character select, logout, loading, missing player agent)
  `clear_game_state()` resets all per-character in-game fields (`player_state`, `skillbar`, `info`,
  `instance`, `title`, `build*`, `quest_log`, `party`, `inventory`, `social`, entities/target), so those
  endpoints return `503 null` (entities `200` empty with `targetId:null`) instead of the previous
  character's data; event diff baselines reset too. Entities are never collected with a `(0,0)` fallback
  player position.
- Account-wide data is collected independently of the live-player-agent/in-game gate: the heavy collector
  reads `GW_GetAvailableChars` for the roster/current character and `CharContext` for `/login` even at
  character select (`clear_game_state()` preserves `login`, `current_character`, `characters`). Only
  health/startup errors (`set_error` / `clear_account_state()`) clear the account fields.

### Runtime files & environment variables

Discovery/log directory: `REFBRIDGE_DIR` override, else `%LOCALAPPDATA%\GW Reforged Tool\bridge`
(Electron additionally supports `GW_REFORGED_BRIDGE_DIR` / `GW_REFORGED_DISABLE_BRIDGE=1` in wave N2).
- `bridge-<pid>.json` — written atomically (tmp + rename) on startup, removed on graceful stop:
  `{ pid, port, token, protocol: 1, bridgeVersion, gwcaVersion, startedAt }` (token is 64 hex chars
  from 32 random bytes unless overridden; never logged).
- `bridge.log` — append-only diagnostic log, rotated to `bridge.log.1` above 1 MB; no token values.

| Env var | Used by | Meaning |
|---|---|---|
| `REFBRIDGE_DIR` | all | Discovery/log directory override |
| `REFBRIDGE_PORT` | all | Preferred port (tried first); default scan 5180–5200, then ephemeral; binds `127.0.0.1` only |
| `REFBRIDGE_TOKEN` | all | Token override (default random 32 bytes hex) |
| `REFBRIDGE_NO_HOOKS` | refbridge.dll | `1`/`true`/`yes` (case-insensitive): after `GW_Initialize()` call `GW_DisableHooks()` for GWToolbox coexistence (direct-memory mode); also auto-enabled if `GWToolboxdll.dll`/foreign `gwca.dll` is loaded before init. Electron sets `1` for owned launches when GWToolbox is installed+enabled (never overwrites a user value) |
| `REFBRIDGE_MOCK` | mock | `ok`/`1`/unset = healthy mock; `gwca-fail` (or `0`) = startup failure mode (`ok:false`, empty capabilities, 503 data) |
| `REFBRIDGE_MOCK_SCENARIO` / `--scenario` | mock | `default` \| `offline` (same as failure) \| `degraded` (no chat/social capability) |
| `REFBRIDGE_MOCK_EXIT_AFTER_MS` | mock | Diagnostic/test hook: self-exit cleanly after N ms (used by smoke scripts) |

## Build

Prerequisites: Rust 1.100+, target `i686-pc-windows-msvc` (`rustup target add i686-pc-windows-msvc`),
VS 2022 Build Tools MSVC linker, Node.js (only for the build script). Dependencies are only
`serde`/`serde_json`; after a first `cd native && cargo fetch`, everything works offline.

```powershell
# Full build: host tests + x86 DLL/injector + host mock + copy artifacts to native/dist/win-x86/
node scripts/build-bridge.mjs

# Faster/lower-bandwidth variants
node scripts/build-bridge.mjs --skip-tests
node scripts/build-bridge.mjs --skip-tests --offline

# Rust tests only (host):
cd native
cargo test --workspace --offline
```

The script verifies PE machine type (`0x014c` for `refbridge.dll`, `refbridge-injector.exe`,
`refbridge_gwca.dll`; host machine for `refbridge-mock.exe`), prints size + SHA-256 of each artifact, and
exits non-zero on any failure. Outputs in `native/dist/win-x86/`:
`refbridge.dll`, `refbridge-injector.exe`, `refbridge-mock.exe`, `refbridge_gwca.dll`, `README.txt`.
The dist directory must not contain a `gwca.dll` file (unique module name for GWToolbox coexistence).

## Protocol summary

See `docs/BRIDGE_SPEC.md` §3 for the authoritative shapes. Quick reference:
- Base `http://127.0.0.1:<port>/api/v1`; every `/api/v1/*` requires `X-Reforged-Token` (WS uses
  `?token=`; missing/wrong → 401 JSON `{"ok":false,"error":"unauthorized"}`). `OPTIONS` → 204 (no CORS headers).
- Errors: JSON `{ok:false,error,message?}`; 400/401/404/405/409/503. Data endpoints return HTTP 503 with
  body `null` when no data exists (not in game / capability missing).
- `GET /health`, `/login`, `/character-select`, `/player/state|info|instance-info|title|build-context|build|quest-log`,
  `/party`, `/inventory`, `/entities?range&limit`, `/skillbar`, `/events?since`, `/chat?since&limit`,
  `/social`, `/metrics`.
- `POST /player/build?code=<urlencoded>`, `POST /character-select/{identifier}`, `POST /party` (`{entries:[…]}`).
  `POST /party` validates `entries` (≤ 8 entries, `heroId` 0–40, ≤ 12 attributes, ≤ 8 skills) and returns
  `400 too_many_entries` / `400 invalid_body` before dispatching any GWCA action.
- `ws://127.0.0.1:<port>/api/v1/ws?token=`: immediate `hello`, `tick` + `entities` every 500 ms,
  `event`/`chat` on new entries, `heartbeat` every 5 s, client `{"type":"ping"}` → `{"type":"pong"}`,
  client `{"type":"config","entityRange":…,"maxEntities":…}` updates the shared entity query.
  Per-client queue is bounded (128 frames, oldest dropped on backpressure); malformed frames are ignored.
  The client frame reader is incrementally buffered, so a frame split across the 250 ms read timeout is
  preserved instead of desynchronising the stream. `chat` is gated on the `chat` capability for REST
  and WS broadcast (the mock `degraded` scenario therefore emits no chat).

## Mock server (local E2E / protocol demos)

```powershell
$env:REFBRIDGE_DIR = "$env:TEMP\refbridge-demo"
$env:REFBRIDGE_PORT = "5181"
$env:REFBRIDGE_TOKEN = "demo-token"        # optional
.\native\dist\win-x86\refbridge-mock.exe
# prints: refbridge-mock listening on 127.0.0.1:5181 / discovery: ...
```

Synthetic data: player state varies over time (HP/energy/position), 8-slot skillbar with cooldown
countdown, 9 entities around the player (player/ally/enemies/npc/item/gadget, one target, effects),
periodic events (`target_changed`, `skill_used`, `player_died`/`player_respawned`, `level_up`) and chat
messages, guild + friends, ping/gameThreadHz metrics, all Stufe-1 payloads including character list.
`Ctrl+C` (console ctrl handler) or `REFBRIDGE_MOCK_EXIT_AFTER_MS` shuts down cleanly and removes the
discovery file. `REFBRIDGE_MOCK=gwca-fail` exercises the health-failure path.

## Live-test checklist (running Guild Wars Reforged client)

The native GWCA collector could not be verified against a running game in this environment. Use this
checklist after the Electron wave N2 integration (or manually):

1. **Build & inspect artifacts**: run `node scripts/build-bridge.mjs`; copy/keep
   `native/dist/win-x86/` together (`refbridge.dll`, `refbridge_gwca.dll`, injector). Check
   `refbridge_gwca.dll` SHA-256 starts `791fe6a6…` / ends `…f967c`.
2. **Start the game via the tool** (wave N2 auto-injects ~1.2 s after owned launch), or inject manually
   into running `Gw.exe` (x86): `refbridge-injector.exe <Gw.exe pid> "…\win-x86\refbridge.dll"`.
   Target must be a 32-bit x86 process whose image name is `Gw.exe` (verified with
   `IsWow64Process2`/`IsWow64Process` + `QueryFullProcessImageNameW`); other targets are rejected.
   Exit code 0 = success; 2 bad args, 3 open process failed (try same elevation), 4 write/alloc failed,
   5 LoadLibrary failed/timeout, 6 target validation failed (not x86 / not `Gw.exe` / query failed).
   On a LoadLibrary timeout the remote path buffer is intentionally left allocated while the remote
   thread may still read it (handles are closed). No separate status window is created (DLL has no console).
3. **Discovery file**: expect `%LOCALAPPDATA%\GW Reforged Tool\bridge\bridge-<gwPID>.json` with
   `pid`, `port` (5180–5200 or `REFBRIDGE_PORT`), 64-hex `token`, `protocol:1`, `bridgeVersion:"1.0.0"`,
   `gwcaVersion:"4.13.1"`, `startedAt`. Keep the token private.
4. **Health**: `GET http://127.0.0.1:<port>/api/v1/health` with `X-Reforged-Token`.
   - Without token → 401.
   - Healthy → `ok:true`, `gwcaVersion:"4.13.1"`, `capabilities` expected:
     `state, character-select, build, party, inventory, entities, target, skillbar, events, chat, social, metrics, actions`
     (`chat` is advertised when `GW_Chat_GetChatLog` resolves; the mock always provides chat).
   - Failure → `ok:false`, `capabilities:[]`, `error` explaining missing `refbridge_gwca.dll` /
     validation / `GW_Initialize` / missing export; HTTP still serves `/health`.
5. **Stufe 1 reads**: at character select check `/login`, `/character-select` (currentCharacter +
   characters) — account-wide roster/login are read independently of the in-game player-agent gate, while
   per-character in-game endpoints stay `503 null` there; in-game check `/player/state`
   (HP/energy/position/factions/level), `/player/info`, `/player/instance-info`, `/player/title`
   (`titleName` is null), `/player/build-context`, `/player/build`, `/player/quest-log`, `/party`,
   `/inventory`.
6. **Actions** (outpost only; game must be in an outpost, not explorable/loading): `POST /player/build?code=…`
   with a valid template; `POST /party` with `{entries:[…]}`; check game UI reflects it. These calls are
   best-effort/unverified live — if they fail they return `{ok:false,error}` and must not crash the game.
   `POST /character-select/{identifier}` currently returns `{ok:false,error:"unsupported"}` (see below).
7. **Stufe 2 reads**: `/entities?range=1500&limit=50` (sorted by distance, targetId, agent names via
   `GW_Agents_GetAgentEncNameBy*` when available, effects with skillId and `remainingMs` via optional
   `GW_Effect_GetTimeRemaining`; buffs have `remainingMs:null`); `/skillbar` (8 slots,
   `rechargeRemainingMs` if GWCA recharge export behaves as expected, else null); `/events` (after
   changing map/target/level/dying/respawning/using a skill); `/inventory` (items include `name` from
   item wide name pointers when present); `/social` (guild/tag/members/friends); `/metrics`
   (`pingMs` always null since v1.2.7 (UI-frame ping walk removed); `gameThreadHz:null`;
   `uptimeSeconds` live). Open `ws://…/api/v1/ws?token=…` and observe `hello`, `tick`, `entities`,
   `event`, `chat` (direct ChatBuffer polling), `heartbeat` — chat works on both native and mock.
8. **Collect logs/diagnostics**: read
   `%LOCALAPPDATA%\GW Reforged Tool\bridge\bridge.log` (rotated at 1 MB; no token values). Note the
   `loaded refbridge_gwca.dll from …` line to confirm which copy was loaded. Report the log + which
   endpoints returned data/null; also look for the GWToolbox coexistence log lines below and the
   `perf:` lines from v1.2.6 (see "v1.2.6 performance changes") when investigating latency spikes.
9. **GWToolbox coexistence**: run with GWToolbox enabled and confirm the log contains
   `GWToolbox detected: using independent refbridge_gwca.dll (no module collision)` (and optionally the
   foreign `gwca.dll` note) while the bridge stays connected for several minutes. See
   [Koexistenz mit GWToolbox](#koexistenz-mit-gwtoolbox) for why our DLL has a unique name. Never replace
   `refbridge_gwca.dll` with a file named `gwca.dll`.
10. **Unload/cleanup**: exiting the game/app removes `bridge-<pid>.json` on graceful stop; stale
    discovery files for dead PIDs and stale `.bridge-<pid>.<hex>.tmp` leftovers are cleaned by the
    native writer and by the Electron bridge service (wave N2). DLL detach is best-effort only (worker
    thread shutdown is not joined under the loader lock); see review hardening notes above.

## Koexistenz mit GWToolbox

GWToolbox 8.34 embeds its own (C++/different-version) `gwca.dll`. At startup/injection GWToolbox's
`LoadGWCADll` calls `GetModuleHandleW(L"gwca.dll")`; if it finds a foreign module with that name it
tries to disable/terminate that GWCA and **FreeLibrary-loops until `gwca.dll` is unloaded**, then loads
its own copy. If the ReforgedBridge DLL had loaded a sibling file named `gwca.dll`, its cached GWCA
function pointers became unmapped, causing execute access violations (`0xC0000005`) a few seconds after
GWToolbox launched.

To prevent this module-name collision, the vendored C-ABI library is shipped and loaded under the unique
file/module base name **`refbridge_gwca.dll`**:
- `refbridge.dll` resolves its own directory via `GetModuleHandleExW(FROM_ADDRESS)` and calls
  `LoadLibraryW` with the **full path** `<own dir>\refbridge_gwca.dll` (never a bare `gwca.dll` and never
  via the default DLL search path), so its loaded module base name is `refbridge_gwca.dll`.
- GWToolbox's `GetModuleHandleW(L"gwca.dll")` therefore does not match our module and it loads its own
  `gwca.dll` alongside ours; both engines stay mapped independently.
- At startup and once when it appears later, the worker logs whether `GWToolboxdll.dll` and/or a foreign
  `gwca.dll` are loaded (e.g. `GWToolbox detected: using independent refbridge_gwca.dll (no module
  collision)`). It only observes module handles via `GetModuleHandleW`; it never terminates, unloads or
  modifies other modules.
- The file bytes/hash are unchanged (`791FE6A6…F967C`); only the filename/module base name differs.
  The dist folder must never contain a `gwca.dll` copy from us.
- Two independent GWCA engines that both install inline hooks still conflict during combat (heap
  corruption / access violation inside one GWCA engine's hook). Therefore **hookless compatibility mode**
  is enabled whenever GWToolbox is part of the launch or already loaded before our init:
  - Trigger: `REFBRIDGE_NO_HOOKS=1|true|yes` (case-insensitive) **or**
    `GetModuleHandleW("GWToolboxdll.dll")` / foreign `gwca.dll` already loaded before bridge init
    (manual/external injection).
  - Behaviour: after successful `GW_Initialize()`, our bridge resolves the optional `GW_DisableHooks`
    export and calls it immediately, before the HTTP server/collector starts and before GWToolbox is
    launched (~1.2 s bridge inject vs ~2.5 s GWToolbox). Logs:
    `GWToolbox compatibility: initialising GWCA without hooks (REFBRIDGE_NO_HOOKS=1)` (or
    `(... GWToolbox/foreign gwca.dll already loaded)`) and
    `GWCA hooks disabled for GWToolbox compatibility (direct-memory mode)`.
    The bridge never calls `GW_EnableHooks`. If `GW_DisableHooks` is missing/fails, an error is logged
    and the bridge continues running.
  - Electron launcher: when spawning an owned `Gw.exe` and `options.toolbox()` reports GWToolbox
    installed+enabled+exePath, the child env gets `REFBRIDGE_NO_HOOKS=1` unless the user already set
    `REFBRIDGE_NO_HOOKS` (existing value is preserved). The GWToolbox launcher itself is unchanged.
  - All bridge reads use direct game memory getters + polling diffs (v1.1 chat, effect remaining, agent/
    item names included; new pointer walks use `ReadProcessMemory` safe reads), so
    state/entities/skillbar/party/inventory/social/quests/title/contexts/chat/metrics should work in
    direct-memory mode.
  - **GameContext in hookless mode (live-verified 2026-12-25)**: our vendored GWCA's own
    `GW_GetGameContext` returns its internal GameContext global, which stays `0` after
    `GW_DisableHooks()` because its lazy game-TLS resolver is dispatched through the disabled
    hook-gated helper (all collectors/actions then saw no game context => empty live data and
    `503 not_in_game`). The bridge now adopts GWToolbox's live GameContext pointer on demand:
    `GW_GetGameContext` thunk bytes (`A1 <global_va> C3`) are read safely, the global address is
    parsed, GWToolbox's valid pointer is obtained via its loaded `gwca.dll` export
    `?GetGameContext@GW@@YAPAUGameContext@1@XZ` (RVA `0xafec` in GWToolbox 8.34;
    `GetModuleHandleW(L"gwca.dll")` only, never LoadLibrary/Initialize/EnableHooks/FreeLibrary), and
    written into our own runtime global with `WriteProcessMemory`. The foreign export is
    authoritative on **every** `game_context()` call in hookless mode: our own global is synced to
    the current foreign pointer (or cleared to `0` when GWToolbox has no context, e.g. character
    select/logout/unloaded module), the bridge verifies its export reads back the desired value, and
    logs once `hookless: adopted GWToolbox GameContext via gwca.dll` on first successful adoption
    (or once on pattern/write failure). It never falls back to a stale cached own pointer. This
    fixes all collectors (`collect_fast`/`collect_heavy`/account scope) and actions because they all
    use `game_context()`. Live memory patch verification: with GWToolbox 8.34 loaded, all live
    endpoints (`/player/state|info|instance-info|build-context|build`, `/party`, `/inventory`,
    `/skillbar`) returned real data and `POST /player/build?code=...` returned `{ok:true}` with the
    skillbar/secondary profession changing and the log showing
    `apply_build: delegated to GWToolbox gwca.dll (LoadSkillTemplate struct export)`.
  - **Build/party template loads in hookless mode**: the vendored GWCA `GW_SkillbarMgr_LoadSkillTemplate`
    silently no-ops (yet returns true) once our hooks are disabled. When `hooks_disabled` is true (our
    `GW_DisableHooks()` succeeded), `POST /player/build` and the template loads of `POST /party`
    lazily look up GWToolbox's already-loaded `gwca.dll` via `GetModuleHandleW(L"gwca.dll")` only
    (never `LoadLibrary`/`Initialize`/`EnableHooks`/`FreeLibrary`) and call its exported
    `?LoadSkillTemplate@SkillbarMgr@GW@@YA_NIAAUSkillTemplate@12@@Z` (struct overload, mutable
    140-byte `SkillTemplate` reference; Rust passes `&mut template` because the export writes
    primary/secondary back) — or, for `/player/build` only, fallback
    `?LoadSkillTemplate@SkillbarMgr@GW@@YA_NIPBD@Z` (code overload). Missing foreign module/exports
    → `503 unsupported`; foreign export returns false → `503 failed`; success logs
    `apply_build: delegated to GWToolbox gwca.dll ...`; never a false success through our no-op.
    Own-hooks mode keeps the direct own-DLL call. `/party` still uses our own kick/add/behavior calls
    (not delegated); its template loads require the foreign struct export and fail `503 unsupported`
    in hookless mode if no foreign `gwca.dll` is loaded. Live-validated in an Outpost for GameContext
    adoption + `/player/build` (action on `gwca.dll` GameThread enqueue); party loadout template
    application and long sessions remain live-unverified.
  - **Hookless without GWToolbox**: all hookless live reads/actions depend on GWToolbox's `gwca.dll`
    being loaded/active (it provides the GameContext pointer adopted into our GWCA global, and the
    foreign template loader). Running with `REFBRIDGE_NO_HOOKS=1` while GWToolbox/`gwca.dll` is not
    loaded leaves no GameContext in our own GWCA, so live data/actions stay unavailable (account
    roster via `GW_GetAvailableChars`/`/character-select` may still work); use normal own-hooks mode
    without GWToolbox.
  - Limitation: starting GWToolbox manually *after* bridge init without `REFBRIDGE_NO_HOOKS` is not
    auto-covered (bridge already initialised with hooks); use the env var or launch GWToolbox first.
    `GW_DisableHooks`/hook semantics on the vendored 4.13.1 ABI still need live confirmation.

## GWCA mapping per capability (Stufe 1 + Stufe 2)

Validation/init sequence (nothing beyond GWCA / GWToolbox++ is bundled): load sibling
`refbridge_gwca.dll` by full path → resolve `GWCA_ValidateApi` → validate
`{size:24, abi:0x040D0100, schema:0x641353BAC54269E0, pointerSize:4}` → require status 0 → resolve
**required** `GW_GetAbiVersion` (must be `0x040D0100` = `"4.13.1"`; missing export fails loading) →
resolve required exports → call `GW_Initialize()`. Any validation/export error after loading calls
`FreeLibrary` on `refbridge_gwca.dll`. Required exports: `GW_Initialize`, `GW_GetGameContext`, `GW_GetAvailableChars`,
`GW_Agents_GetAgentArray`, `GW_Agents_GetAgentByID`, `GW_PlayerMgr_GetPlayerAgentId`,
`GW_SkillbarMgr_GetPlayerSkillbar`, `GW_SkillbarMgr_LoadSkillTemplate`,
`GW_SkillbarMgr_DecodeSkillTemplate`, `GW_Map_GetRegion`, `GW_Map_GetInstanceType`,
`GW_Map_GetLanguage`, `GW_PartyMgr_GetPartyInfo`, `GW_Items_GetInventory`, `GW_Items_GetBagByIndex`,
`GW_GuildMgr_GetPlayerGuild`, `GW_FriendListMgr_GetNumberOfFriends`,
`GW_FriendListMgr_GetFriendByIndex`. Optional exports are resolved if exported and simply disable the
associated field/action when absent (e.g. `GW_Agents_GetEvaluatedTargetId`/`GW_Agents_GetTargetId`,
`GW_Effects_GetAgentEffectsArray`, `GW_SkillbarMgr_GetSkillbar`, `GW_SkillbarSkill_GetRecharge`,
`GW_Map_GetMapInfo`, `GW_PartyMgr_AddHero`/`KickAllHeroes`/`SetHeroBehavior`/`GetIsPartyInHardMode`,
`GW_PlayerMgr_GetActiveTitle`/`GetActiveTitleId`, `GW_QuestMgr_GetActiveQuestId`, `GW_Chat_GetChatLog`,
`GW_Effect_GetTimeRemaining`, `GW_Agents_GetAgentEncNameByAgent`/`GW_Agents_GetAgentEncNameById`).
(`GW_UI_GetFrameByLabel`/`GW_UI_GetFrameContext` are no longer resolved since v1.2.7.) Missing
optional exports disable/omit only the associated field/capability (`chat` is advertised only when
`GW_Chat_GetChatLog` resolves).

### v1.1 collector upgrades (direct reads, no hooks required)

All new pointer walks (ChatBuffer/ChatMessage, agent name wchar pointers, Item name pointers/struct,
effect struct validation and effect/buff arrays) use `ReadProcessMemory` on the
current process plus validated/bounded helpers; invalid pages return `None` instead of faulting. The
collectors are wrapped in `catch_unwind` and work unchanged in GWToolbox hookless mode.
- **Encoded-string handling (v1.2.5 hotfix)**: item `single_item_name`/`customized`/`name_enc`
  fields, agent enc names and chat messages can arrive as GW encoded wide strings. v1.2.4 tried
  to decode them via vendored GWCA `GW_UI_AsyncDecodeStrWithCallback` from the bridge worker
  thread; live testing showed this deadlocks/crashes Guild Wars (GWToolbox crash dialog) after
  entering the world in hookless mode. **Game-decoder FFI is disabled again in v1.2.5** and is
  never called from the worker (no blocking, no callback/wait machinery, export no longer
  resolved). Only the non-blocking fallback cleaner `strip_encoded_glyph_runs` + sanitizer run:
  it strips encoded glyph runs (`0x8100..=0x81FF` start + following non-ASCII continuation
  words), GW/colour/format markers (0x100..=0x1FF low-byte tags, 0xA30..=0xA4F rarity) and
  colour wrappers while preserving readable plain text (e.g. live chat raw -> `God Lord Of
  Dervish`) and Latin-1 umlauts. Fully encoded item names become `None` (unnamed; `inventoryItems`
  keeps the slot with `name: null` and the UI renders a placeholder); plain `customized` names
  still show when readable. Fully encoded agent names become `None` (existing `"Player"`/null
  fallback); chat messages keep their readable ASCII
  remainder and empty messages are skipped. Plain social/guild/member/friend names are unchanged.
  Future safe decoding (game-thread-only decoder or pure lookup table) remains an open follow-up.
- **Chat**: `GW_Chat_GetChatLog()` → `ChatBuffer { next, unk1, unk2, messages[0x200] }` polled every
  second fast cycle (~600 ms); each `ChatMessage { channel@0, timestamp FILETIME@8, wchar message[]@0x10 }`
  is read safely (cap 512 chars). Dedupe/diff is per ring slot on `(slot, timestamp, FNV hash of
  channel+text)`; new/changed entries are sorted by FILETIME and fed to the core chat ring
  (`push_chat_at`, cap 300, monotonic seq, REST `/chat` + WS `chat`). Channel mapping:
  alliance 0→`alliance`, allies 1→`team`, all 3/global 10→`all`, emote 6→`emote`, guild 9→`guild`,
  group 11→`team`, trade 12→`trade`, whisper 14→`whisper`, warning/advisory/moderator 7/13/5→`system`,
  others→`other`. Sender heuristic: sanitized text starting with `Sender: message` splits at the first
  `:` only when sender is non-empty, ≤40 chars and not starting with `[`/`<`/`(`/`{`;
  otherwise sender is `""` and the full sanitized text (≤512 chars) is the message. Control chars
  (C0+C1) and bidi/zero-width format chars (U+061C, U+200B–U+200F, U+202A–U+202E, U+2060–U+206F,
  U+FEFF) are stripped via the shared text sanitizer. FILETIME is converted to Unix epoch ms
  (1601→1970 offset).
- **Effect remaining time**: optional `GW_Effect_GetTimeRemaining(Effect*)` is called only after the
  24-byte Effect struct in the agent's Effects array (stride 24, `EffectArray` at AgentEffects+0x14) was
  validated via safe read AND its `duration` f32 at `+0x10` is finite and `> 0` (zero-duration/invalid
  effects skip the export entirely; the export has no zero/expired guard and would wrap to ~49 days).
  After the call, `u32::MAX`, values above 24 h or above `ceil(duration*1000)` → `null`; a genuine `0`
  with a valid positive duration stays `0` (expired). Missing export or unreadable struct → `null`.
  Buffs array (stride 16) keeps `remainingMs:null`.
- **Agent names**: optional `GW_Agents_GetAgentEncNameByAgent(agent*)` then fallback
  `GW_Agents_GetAgentEncNameById(id)`; returned wchar pointer is read safely (max 64 chars), GW
  markers/control chars/bidi+zero-width format chars stripped via the shared sanitizer, whitespace
  collapsed; applies to players, NPCs/monsters, gadgets and item agents. Player falls back to
  `"Player"` only when no name is available.
- **Inventory item names**: Item struct read safely (0x54 bytes/Item); name pointer priority
  `single_item_name@0x3C` → `customized@0x18` → `name_enc@0x34`; wide read max 128 units, marker
  sanitisation (control `\x01..\x1F`, C0/C1 controls and bidi/zero-width format chars via the shared
  sanitizer, inline colour codes like `\x101`/`\x107`/`\x108`, rarity wrappers `0xA30..0xA4F` stripped
  heuristically), whitespace collapsed, cap 80 chars. Wire `/inventory` items
  include `name` when non-empty; the mock already ships names on all items.
- **Ping (disabled in v1.2.7)**: the earlier DnStat UI-frame read (`GW_UI_GetFrameByLabel` +
  `GW_UI_GetFrameContext` → `LatencyFrameContext`) is **removed from the runtime worker** and both UI
  frame exports are no longer resolved. `metrics.pingMs` is always `null` until a game-thread-safe
  ping read exists; `gameThreadHz` remains `null` too. See "v1.2.7 crash hotfix" below.
- **Character switch**: native `POST /character-select/{id}` remains `503 unsupported`; Electron Wave B
  offers launcher-level restart with `-character` instead. No UI automation was added.

### v1.2.6 performance changes (hookless GWToolbox coexist, diagnostics)

v1.2.6 cuts the per-cycle work of the native bridge worker (which polls in-process game memory with
`ReadProcessMemory` safe reads) and adds low-volume perf lines to `bridge.log`. Observable API/JSON
and protocol semantics are unchanged; no new threads, no priority changes.
- **Entity range pre-filter**: `collect_entities` now receives `state.entity_range` (clamped
  `200..=5000`, same as `entities_response`) and skips agents whose `distance` exceeds the range
  BEFORE calling the foreign GWCA name/effect exports or reading further fields. Agents with
  `id == 0`, a type other than `0xDB`/`0x200`/`0x400`, or a non-finite position are skipped
  immediately. `entity_limit` is still applied only in `entities_response`, so `totalCount` stays
  the count of entities within range.
- **One block read per agent**: the agent pointer array is walked as before, and each candidate
  agent header (`[0x00..0x1C0)`: id 0x2C, x 0x74, y 0x78, type 0x9C, model_type 0xF6, primary
  0x10E, secondary 0x10F, level 0x110, hp_pct 0x134, max_hp 0x138, type_map 0x15C, login_number
  0x184, allegiance 0x1B5) is read once with `safe_read_bytes` and parsed by the pure,
  unit-tested `parse_agent_header` helper; a failed read skips the agent safely (candidate agents
  are never raw-dereferenced). The player agent in `collect_fast_inner` uses the same block read
  instead of ~15 individual reads. Out-of-range agents now cost 1 safe read (no name/effect calls,
  no per-effect reads); in-range living agents keep name + effect calls as before.
- **Chat ring text cache**: the 512 ring slot pointers are read once as before; each non-null slot
  reads its 16-byte header and computes the key `(pointer, channel_code, filetime)`. If the key
  matches the cached entry for that slot, the previously cleaned text is reused without calling
  `safe_wide_units`/`clean_gw_encoded_units`; otherwise the text is read and cleaned as before
  and the cache updated. Null/invalid slot pointers invalidate the entry. Output and the
  per-slot `ChatRingTracker` diff/dedupe semantics are unchanged (each chat message still appears
  exactly once).
- **Inventory batching**: each bag's item-pointer array (`count.min(128)` pointers) is read in one
  `safe_read_bytes` call instead of one read per item; the 0x54-byte item header read and
  `InventoryItem` output are unchanged.
- **Idle WebSocket broadcast**: when no WS client is connected, the 40 ms broadcast loop only
  advances its event/chat cursors to the current latest seq (`WsRegistry::has_clients()` check
  under the clients mutex). It skips cloning events/chat and skips building/serializing
  tick/entities/heartbeat frames; the loop/sleep cadence is unchanged. A client connecting later
  still receives `hello`, then fresh tick/entities/heartbeat frames, without old events/chat being
  replayed.
- **Perf diagnostics in `bridge.log` only** (ASCII, prefix `perf:`, no per-cycle logging otherwise):
  - Every 60 s one INFO line:
    `perf: 60s fast avg/max X/Y ms, heavy avg/max A/B ms, entities N, ping P ms (max M ms)`
    (`ping n/a` when no ping was published in the window; `(max M ms)` only when the window max
    exceeds the latest ping). `X/Y` and `A/B` are wall-clock averages/maxima of `collect_fast`
    (300 ms cadence) and `collect_heavy` (1500 ms cadence) measured outside the state lock;
    `entities N` is the latest within-range entity count handed to `state.raw_entities`.
  - Rate-limited to at most one per 5 s: `perf: collect_fast slow X ms (entities N)` when one
    `collect_fast` takes >= 100 ms; `perf: collect_heavy slow X ms` when one `collect_heavy` takes
    >= 250 ms; `perf: ping spike P ms (last fast X ms, heavy Y ms Z s ago, entities N)` when the
    ping published by `collect_fast` is >= 400 ms.
  - How to read it: compare spike/slow timestamps with the `perf: 60s` windows. If ping spikes
    coincide with slow `collect_fast`/`collect_heavy` lines (or with heavy-cycle maxes in the 60 s
    summary), the bridge's memory polling is correlated with the latency; if spikes occur while
    fast/heavy stays low (e.g. fast avg < ~5 ms, heavy avg < ~20 ms, no slow lines), the latency
    originates outside the bridge collector. `last fast`/`heavy ... ago` in a spike line shows the
    collector timing right around the spike. Check `%LOCALAPPDATA%\GW Reforged Tool\bridge\bridge.log`.

### v1.2.7 crash hotfix (hooks-enabled mode)

Live evidence (2026-12-28): the first **hooks-enabled** (non-GWToolbox) session in days crashed
Guild Wars with `0xC0000005` (access violation) after ~117 s, while hooks-disabled GWToolbox
sessions had been stable for 70–90 min. The bridge was the only new component and its `perf: 60s`
line showed ping readable (`64 ms`) in that hooks-mode session — every hookless session logs
`ping n/a`.
- **Root-cause mitigation — UI-frame ping read removed**: the worker called foreign GWCA
  `GW_UI_GetFrameByLabel(L"DnStat")` + `GW_UI_GetFrameContext(frame)` from the `refbridge-worker`
  thread every 300 ms in `collect_fast`. Those UI exports walk live game UI frame structures that
  are only populated when GWCA hooks are enabled and are not thread-safe off the game thread
  (map load / UI changes can free them concurrently) → access violation inside `Gw.exe`. v1.2.7
  removes `read_ping_ms()`, the `LatencyFrameContext` walk, the `parse_latency_ping_bytes` helper
  and the `GW_UI_GetFrameByLabel`/`GW_UI_GetFrameContext` export resolution entirely.
  `state.ping_ms` stays `None` (`/metrics` `pingMs: null`; the 60 s perf line reports `ping n/a`
  and no ping-spike lines are emitted; the perf summary/spike code is unchanged otherwise).
  `gameThreadHz` stays `null`. Ping display stays unavailable until a game-thread-safe read
  (e.g. read on the game thread, not the bridge worker) exists.
- **Hooks-mode audit**: the UI-frame ping path was the only worker-loop call that only works with
  GWCA hooks enabled. All other worker-loop calls (`game_context()`, agent array/name/effects
  exports, chat/inventory/map/party/social reads, `safe_read_bytes` walks) run identically in
  hookless GWToolbox mode, which is stable. Own `get_game_context()` in hooks mode is a single
  global pointer read and stays as-is. Hook initialisation, `GW_DisableHooks`, GameContext adoption
  and hookless delegation logic are unchanged. Residual hooks-mode risks outside the worker loop
  remain (the vendored GWCA engine installs its own inline hooks during `GW_Initialize`; build/party
  actions call its exports) — not changed in this hotfix.
- **Explicit mode log line**: hooks-enabled sessions now log one extra INFO line right after
  successful `GW_Initialize()`:
  `bridge mode: GWCA hooks enabled (no GWToolbox detected)`.
  Hookless sessions keep their existing `GWToolbox compatibility: initialising GWCA without hooks
  (...)` and `GWCA hooks disabled for GWToolbox compatibility (direct-memory mode)` lines unchanged.

Struct offsets are x86 offsets from the public GWCA / GWToolbox++ (MIT) headers and bindings
(live validation still required):

| Capability / endpoint | GWCA source (exports + read offsets) | Status / notes |
|---|---|---|
| `state` — `/player/state` | `GW_PlayerMgr_GetPlayerAgentId(0)` → `GW_Agents_GetAgentByID`; `GW_GetGameContext`→`World` (`Experience` 0x740, `Level` 0x788, faction fields 0x748–0x7C4, `PartyProfessionStates` 0x6BC); `AgentLiving` HP 0x134/0x138, energy 0x120/0x124, `Tags` 0x108 (professions), pos 0x74/0x78 | Implemented; HP/energy scaled by their maximum values |
| `character-select` GET | `GW_GetAvailableChars` (`GuildWarsArray<CharacterInformation>`, stride 0x84) + `CharContext.PlayerUuid` 0x64; props bitfields per `CharacterInformationExtensions` | Implemented; current char matched by UUID (falls back to first) |
| `character-select` POST | — | **Not implemented natively** (`503 {ok:false,error:"unsupported"}`): switching characters via the character-select UI frame carousel/Play click is not implemented. Electron Wave B switches characters by launcher restart with `-character` |
| `login` / `/player/info` | `GameContext.Character` (`PlayerName` 0x74, `PlayerEmail` 0x3D0, `PlayerUuid` 0x64), `World.AccountInfo` (0x00 → name ptr, wins/losses/rating/qp/rank/trp) | Implemented |
| `player/instance-info` | `CharContext.MapId` 0x198, `DistrictNumber` 0x22C, `Language` 0x230; `World` FoesKilled/ToKill 0x84C/0x850; `GW_Map_GetInstanceType/GetRegion/GetLanguage`, optional `GW_Map_GetMapInfo(0)` (`AreaInfo` campaign/continent/region), optional `GetIsPartyInHardMode` | Implemented; enum names mapped to human-readable strings |
| `player/title` | optional `GW_PlayerMgr_GetActiveTitleId`/`GetActiveTitle` (`Title` offsets 0x0–0x20) | Implemented when exports exist; `titleName` always null |
| `player/build-context` / `player/build` | `World.PartyProfessionStates` (stride 20), `World.UnlockedCharacterSkills` 0x710, `World.Attributes` 0xAC (`PartyAttribute` stride 4+54×20), `GW_SkillbarMgr_GetPlayerSkillbar` (stride 0x14 slots at 0x04), optional `GW_SkillbarMgr_GetSkillbar`, `World.Skillbar` 0x6F0 fallback | Implemented; attributes filtered `LevelBase>0 && Level>=LevelBase`; 8 skills |
| `player/build` POST (action) | `GW_SkillbarMgr_DecodeSkillTemplate` into 140-byte `SkillTemplate` → `GW_SkillbarMgr_LoadSkillTemplate(playerAgentId, …)`; rejects Loading/Explorable (`409 not_in_game`) | Best-effort, unverified with live game-thread context |
| `player/quest-log` | optional `GW_QuestMgr_GetActiveQuestId` or `World.ActiveQuestId` 0x528; `World.QuestLog` 0x52C (`Quest` stride 0x34, `QuestId` 0x0, `MapFrom` 0x14) | Implemented, max 200 |
| `party` GET | `GW_PartyMgr_GetPartyInfo(0)` (`Heroes` array 0x24, `HeroPartyMember` stride 24), `World.PartyProfessionStates`/`Attributes`/`Skillbar` and `World.HeroFlags` 0x584 (`HeroFlag.HeroBehavior` 0xC → Fight/Guard/Avoid) | Implemented; includes player entry (heroId 0, "Undefined") + heroes; empty build if agent data unavailable |
| `party` POST (action) | `GW_PartyMgr_KickAllHeroes`, `GW_PartyMgr_AddHero`, 600 ms wait, re-read party info, `GW_SkillbarMgr_LoadSkillTemplate` per entry (player/heroes; in hookless mode delegated to GWToolbox's `gwca.dll` struct `LoadSkillTemplate` export), optional `GW_PartyMgr_SetHeroBehavior` | Best-effort, unverified live; bounded ≤ 8 entries / heroId 0–40 / ≤ 12 attributes / ≤ 8 skills (`400 too_many_entries` or `invalid_body`); returns `503 unsupported` if required exports missing (hookless: if templates are needed and no foreign struct export is available, or `503 failed` if a foreign template load fails) |
| `inventory` | `GW_Items_GetInventory` + `GW_Items_GetBagByIndex(0..22)`; `BagStruct` type/items array; `ItemStruct` ModelId 0x2C, Type 0x20, Quantity 0x4C, Value 0x24, ModelFileId 0x1C; name pointers `single_item_name`@0x3C / `customized`@0x18 / `name_enc`@0x34 | Implemented safely (ReadProcessMemory); item `name` from first non-empty safe wide read (priority single_item_name → customized → name_enc), GW markers stripped heuristically, cap 80; `itemType` is `"Type<enum>"`, all extra fields documented in wire JSON; mock items all include `name` |
| `entities` / `target` | `GW_Agents_GetAgentArray` (assumed `GuildWarsArray<Agent*>` wrapper), `Agent` type 0x9C (0xDB living, 0x200 gadget, 0x400 item), `AgentLiving` allegiance 0x1B5, `TypeMap` 0x15C, model type 0xF6, LoginNumber 0x184, level 0x110, primary/secondary 0x10E/0x10F, HP 0x134/0x138; optional `GW_Agents_GetEvaluatedTargetId`/`GetTargetId`; optional agent name exports `GW_Agents_GetAgentEncNameByAgent(agent*)`/`...ById(id)`; optional `GW_Effects_GetAgentEffectsArray` (`Buffs` @0x4 stride 16, `Effects` @0x14 stride 24) + optional `GW_Effect_GetTimeRemaining(Effect*)` | Implemented best-effort; agent names read via safe wide-string helper (cap 64, markers stripped) for players/NPCs/monsters/gadgets/items, fallback `"Player"`/null; effect `remainingMs` from optional export (0=expired, buffs/null if missing); classification uses allegiance/type map |
| `skillbar` | `GW_SkillbarMgr_GetPlayerSkillbar` slots (skillId at +0x0C of each 0x14 slot); optional `GW_SkillbarSkill_GetRecharge` for `rechargeRemainingMs`; `null` when export unavailable | Implemented; recharge semantics to be verified live (0xFFFFFFFF → null) |
| `events` | Polling diffs in the worker: mapId change → `map_change`; instance type transition → `instance_start`/`instance_end`; target id change → `target_changed`; dead bit (`TypeMap & 0x08`/HP) → `player_died`/`player_respawned`; level increase → `level_up`; player `AgentLiving.Skill` 0x1B8 change → `skill_used` | Baseline implemented via polling (no EventMgr/StoC hooks registered, avoiding hook conflicts). `dialogue`/`loot`/`other` are not produced; `chat_message` not produced |
| `chat` | `GW_Chat_GetChatLog()` → `ChatBuffer { next, unk1, unk2, ChatMessage* messages[0x200] }`; `ChatMessage { channel@0, timestamp FILETIME@8, wchar message[]@0x10 }` | **Implemented (v1.1)** via direct safe ring polling (no hooks); dedupe/diff per slot on `(slot, timestamp, text hash)`, channel mapping/emote/team/trade/whisper/system/other, FILETIME→epoch ms, sender `"Sender: msg"` heuristic, cap 512, feeds `/chat` ring 300 + WS `chat`. Capability advertised when `GW_Chat_GetChatLog` resolves. Live-unverified offsets/encoding; mock still provides chat. |
| `social` | `GW_GuildMgr_GetPlayerGuild` (`Guild.Name` 0x30 wchar[32], `Tag` 0x80 wchar[8]); `GameContext.Guild` 0x3C → `GuildContext.PlayerRoster` 0x358 pointers to `GuildPlayer` (`CurrentName` 0x30, `Offline` 0xDC, `MemberType` as rank 0xE0); `GW_FriendListMgr_GetNumberOfFriends(1)` + `GW_FriendListMgr_GetFriendByIndex` (`Friend.Type` 1=Friend, Status 0x4, Alias@0x18 20 bytes, Charname@0x2C 20 bytes, FriendId@0x40) | Implemented best-effort, bounded 200 each; friend Alias/Charname are read as bounded 20-byte narrow ASCII/UTF-8 fields (never 40-byte UTF-16); guild member rank/online mapping, friend encoding and friend status enum need live confirmation |
| `metrics` | no ping source in the worker (v1.2.7 removed the DnStat UI-frame walk; `pingMs` always null); `gameThreadHz` has no reliable non-hook source; `uptimeSeconds` from bridge start; `updatedAt` from collector | **`pingMs` always null** until a game-thread-safe read exists (v1.2.7 hooks-mode crash hotfix); **`gameThreadHz` always null** (not faked); capability advertised |
| `actions` | Build + party actions above; character switch unsupported | Capability advertised because build/party POST work best-effort; `actions` does **not** mean character-select POST works (see `character-select` POST row: always `503 unsupported`) |

### Review hardening notes

- Out-of-game / missing-player-agent cycles clear all per-character in-game state (`clear_game_state()`)
  and event baselines; in-game endpoints answer `503 null` (entities `200` empty, `targetId:null`) instead
  of serving stale data, and entities are never collected with a `(0,0)` fallback position. Account-wide
  `/login` and `/character-select` (roster + current character) remain served at character select; only
  health/startup errors clear them.
- Injector: path allocation/write includes the UTF-16 NUL terminator (`len * 2` bytes); target must be
  32-bit x86 `Gw.exe` (exit code 6 otherwise); on LoadLibrary timeout the remote path buffer is left
  allocated intentionally while the remote thread may still read it (handles are closed).
- GWCA loader: `GW_GetAbiVersion` is required; `refbridge_gwca.dll` (unique module name) is unloaded via
  `FreeLibrary` on any validation/export failure after a successful load. GWToolbox coexistence is
  observed/logged only, never modified.
- `Friend` names: bounded 20-byte narrow fields at `0x18`/`0x2C` (next field `FriendId` at `0x40`);
  no 20-char UTF-16 (40-byte) over-read.
- `POST /party`: bounded validation (`too_many_entries` / `invalid_body`) in both core and Electron.
- Protocol core: buffered incremental WS reader across read timeouts; state mutex dropped before socket
  writes; chat gated by capability; discovery cleans stale `.bridge-<pid>.<hex>.tmp` leftovers without
  logging their contents; Electron retains future-protocol discovery files and ignores nested
  `updatedAt` in snapshot change detection.
- `DllMain` (`DLL_PROCESS_DETACH`) only signals shutdown and removes the discovery file best-effort; it
  does not join the worker thread under the loader lock, so a `FreeLibrary` unload while the worker is
  still running remains an accepted risk (the injector never calls `FreeLibrary`). `RefBridge_Start`
  resets `STARTED` if the worker fails to start its server.

### Unverified offline / explicit limitations

- **All GWCA live calls/offsets are unverified against a running Guild Wars Reforged client.** Offsets and
  struct layouts were transcribed from the generated bindings reference; the Rust code uses raw x86
  offsets, not C headers linked at compile time. Misaligned/wrong offsets inside `Gw.exe` can cause an
  access violation that Rust cannot catch — live smoke testing in an outpost/explorable is required
  before shipping the auto-injection default.
- `GW_Agents_GetAgentArray` is exported by the vendored DLL (verified with `dumpbin /exports`), but its
  return struct was `TODO` in the bindings; we assume the standard `GuildWarsArray<Agent*>` header layout
  (`buffer, capacity, size, param`). Likewise `AgentContext` / `PartyContext` arrays were not traversed
  directly (we use exports).
- Effect `remainingMs` now calls optional `GW_Effect_GetTimeRemaining(Effect*)` only for a safe-read
  validated Effect struct with finite positive `duration` (`+0x10`), then rejects wrapped/over-duration
  results; the duration field semantics and the Effects array pointer must be confirmed live. Buffs
  keep `null`. Inventory bag labels follow the current GWCA `BagType` enum (None/Inventory/Equipped/
  NotCollected/Storage/MaterialStorage; other values `Unknown`). Ping accepts `1–10000 ms`
  (`0` = no ping measured yet is rejected and falls back to the average or `null`).
- Agent and item names read encoded wide strings using the new safe-read helpers; whether the raw
  fields are plain or encoded can vary by game locale/build — marker stripping is heuristic and needs
  live confirmation. Priority for item names is `single_item_name` → `customized` → `name_enc`.
- Chat is now collected from `GW_Chat_GetChatLog()` directly (no hooks); the ChatBuffer layout,
  channel enum values, FILETIME timestamp and encoded message text are live-unverified. Sender parsing
  is a best-effort `"Sender: message"` heuristic (fallback sender `""`).
- Ping is unavailable since v1.2.7: the DnStat UI-frame walk (`GW_UI_GetFrameByLabel`/
  `GW_UI_GetFrameContext`) crashed hooks-enabled sessions (`0xC0000005`) and was removed from the
  worker; `pingMs` stays `null` until a game-thread-safe read exists; `gameThreadHz` remains `null`.
- Character switch (POST `/character-select/{identifier}`) remains unsupported natively
  (`503 unsupported`); Electron Wave B uses launcher-level restart with `-character`.
- Party/build actions call `GW_SkillbarMgr_LoadSkillTemplate`, `GW_PartyMgr_*` directly from our worker
  thread, without UI-frame fallbacks. If they prove
  unreliable, the HTTP API returns `{ok:false,error:"failed"|"unsupported"}`; they never enable Stufe 3.
- `GW_Initialize` / hooks: we call `GW_Initialize`, then in GWToolbox compatibility/no-hooks mode call
  `GW_DisableHooks()` once; we never call `GW_EnableHooks` or register packet callbacks. The vendored
  DLL may enable hooks internally during initialize before we disable them. `GW_TerminateNative` is not
  called on detach (best-effort shutdown only removes discovery/HTTP server).
- `bridge.log` rotation keeps one rotated file (`bridge.log.1`); no secrets are logged (the token is
  only written into the discovery JSON file).
- Licensing: `refbridge_gwca.dll` is built from GWCA / GWToolbox++ (MIT) and is redistributed as
  `native/vendor/refbridge_gwca.dll` (shipped as `refbridge_gwca.dll`, unique module name). It is the
  only third-party runtime component bundled with ReforgedBridge; all bridge code is our own.
