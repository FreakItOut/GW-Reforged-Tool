# Reviewer v1.1.1 — Targeted Safety Review (auto-login + hookless build apply)

Reviewer: `reviewer` · Date: 2026-12-25
Scope: v1.1.1 live-bugfix changes in `src/shared/domain/args.ts` and `native/refbridge/src/{gwca.rs,lib.rs}` (+ tests/docs). Read-only; only this report was written. No source/test edits.

## Verdict

**Safe to live-test — no P0/P1 found; one P2 FFI-soundness fix recommended before the final native binary, plus two P3/live notes. Functional behavior of both live fixes is sound and fails honestly (no silent success) when the foreign export is absent.**

- Auto-login placeholder logic is correct for configured character, override, base `-character`, base credentials, missing credentials, `autoLogin=false`, redaction and log output.
- Hookless `ApplyBuild` route selection is correct: own DLL only when our hooks are active; otherwise foreign GWToolbox struct export → code export → `503 unsupported`; `false` → `503 failed`; party loadout resolves the foreign struct export before mutating the party. `GetModuleHandleW(L"gwca.dll")` cannot match our `refbridge_gwca.dll`.
- The foreign export names, calling convention (x86 `__cdecl` static member returning bool), 140-byte `SkillTemplate` layout and 0x23-dword copy are confirmed against the user's actual `gwca.dll` disassembly. `GameThread::Enqueue` is mutex-protected and safe to call from our worker thread when initialized.

## Findings

### P2-1 (confirmed by disassembly; FFI soundness, low practical crash risk) · Foreign struct export mutates the template, but Rust passes a `*const` derived from a shared borrow

**Files:** `native/refbridge/src/gwca.rs:93` (`FnForeignLoadSkillTemplateStruct = extern "C" fn(u32, *const SkillTemplateRaw) -> bool`), `:2192` (`ApplyBuild`), `:2310-2314` (`SetPartyLoadout`).

**Evidence:** Disassembly of `C:\Users\FreakItOut\Documents\GWToolboxpp\DESKTOP-F7P5S82\gwca.dll` export `?LoadSkillTemplate@SkillbarMgr@GW@@YA_NIAAUSkillTemplate@12@@Z` (RVA `0x13450`) shows the function writes back into the referenced template: `mov [esi+4], eax` at `0x100134e4` and `mov [esi], eax` at `0x100134ea` (where `esi = [ebp+0xc]`, the template pointer), before copying 0x23 dwords (140 bytes) into its enqueue closure. `ApplyBuild` passes `&template as *const SkillTemplateRaw` and the party loop passes `&template` where `template` is an immutable local (`let template = template_from_build(...)`). Mutating through a pointer derived from a Rust shared reference is UB under Rust's aliasing model, even though in practice the stack memory is writable and the template is not read after the call (no observed crash/miscompile expected).

**Minimal fix (same ABI, trivial, do in the native rebuild):** change the foreign struct type to `unsafe extern "C" fn(u32, *mut SkillTemplateRaw) -> bool`; in `ApplyBuild` call `load(agent_id, &mut template)`; in the party loop use `let mut template = template_from_build(...)` and `load(agent_id, &mut template)`. No calling-convention or layout change. (Own `self.api.load_skill_template` can stay as-is.)

### P3-1 (confirmed by code, extremely narrow) · `has('-character')` is token-scan and can be fooled by a literal value of another flag

**File:** `src/shared/domain/args.ts:253-257` (`has`), used at `:307-324`.

**Evidence:** `has('-character')` scans every token, including values of other flags. Base args `-email a@b.c -password "-character"` with `autoLogin=true` make `baseHasEmail/baseHasPassword` true (so no duplicate credentials are appended) and `has('-character')` true because the password value token parses as `-character`; therefore neither a configured character nor the `AUTO_LOGIN_CHARACTER_PLACEHOLDER` is appended. Same false positive for any value token literally equal to `-email`/`-password`/`-character`. Requires a password (or other value) literally `-character`; normal auth/preset forms are covered by tests and pass.

**Fix if desired:** compute `has` with the same position-aware walk (skip values of value-taking flags using `quoted` provenance) or capture top-level flags during the existing detailed-token scan.

### P3-2 (confirmed by disassembly; live timing note) · Foreign `LoadSkillTemplate` can return true after `GameThread::Enqueue` silently drops the task when GWToolbox's GameThread is not initialized

**Files:** `native/refbridge/src/gwca.rs:2192-2199` (return-value trust); foreign DLL behavior.

**Evidence:** In the user's `gwca.dll`, `LoadSkillTemplate` returns `true` unconditionally after calling `GameThread::Enqueue` (`0x1000b59c`), as long as its earlier SkillbarMgr/agent checks pass. `Enqueue` first checks its initialized flag `[0x10053929]`; if zero it skips the queue and just destroys the closure, and `LoadSkillTemplate` still returns `AL=1`. The queue path takes an internal critical section (`0x10053bec` via `[0x10037030]`/`[0x10037034]`), so calling from our worker thread is thread-safe; and `LoadSkillTemplate` checks `[0x10053e9c]` before touching state, returning `false` safely if its manager is not ready. Residual risk is therefore only a false success if `gwca.dll` is loaded without GWToolbox's game-thread hook active (e.g., an unusual setup or a very early action). The return value exposes no way for us to detect the dropped enqueue.

**Note / optional mitigation:** not a blocker for normal GWToolbox launches; verify live. If a false success is observed, require `GWToolboxdll.dll` to be loaded and/or retry briefly, or treat an action request before GWToolbox is fully ready as unsupported.

## Focus-item verification

### (a) FFI safety / calling convention

- `?LoadSkillTemplate@SkillbarMgr@GW@@YA_NIAAUSkillTemplate@12@@Z` decodes as `__cdecl` (`YA`), returns `bool`, takes `unsigned int, SkillTemplate&`; no `this` pointer. Rust `unsafe extern "C" fn(u32, *const SkillTemplateRaw) -> bool` matches the C ABI (reference == pointer; bool returned in `AL`, only 0/1 written). `extern "C"` on x86 is cdecl. Good.
- `SkillTemplateRaw` is `#[repr(C)]`, fields 3×u32 + 12×u32 + 12×u32 + 8×u32 = 140 bytes, compile-time asserted (`gwca.rs:148-160`), matching the foreign struct (0x23 dwords copied in disassembly) and GWCA header. Good.
- `CString c_code` in `ApplyBuild` lives through the fallback code-export call (`c_code.as_ptr()`), which is synchronous; good. The struct overload is preferred.
- Only P2-1 above. No pointer/stack-lifetime issue in the enqueue closure itself: the foreign function copies the 140-byte struct before enqueueing (confirmed by `rep movsd` at `0x1001352a`).

### (b) Threading

- `GameThread::Enqueue` uses a mutex (`0x10053bec`) and an initialized-flag guard; safe to call from our worker thread in normal GWToolbox operation, no crash if uninitialized (task dropped). The foreign function's pre-checks read game memory only. The only thread caveat is the false-success window in P3-2. No lock shared with GWToolbox is needed for the queue itself.
- Our worker calls actions serially on one thread (same as before); foreign call is synchronous and fast (enqueue only).

### (c) Resolve timing / module identity

- `hooks_disabled` is set true only after our own `GW_DisableHooks()` succeeds (`lib.rs:194-228`); if the export is missing/fails, our hooks remain the own route (no false delegation). `no_hooks` covers env or GWToolbox/foreign module already loaded before init.
- Foreign lookup is lazy at action time (`resolve_foreign_template_exports`), so GWToolbox starting ~1.5 s after the bridge is fine: an action before `gwca.dll` is loaded returns `503 unsupported` honestly, and a retry after injection resolves it. If foreign `gwca.dll` is loaded but not initialized, the foreign export returns false safely (no crash).
- `find_loaded_foreign_gwca_module` uses `GetModuleHandleW(L"gwca.dll")` only (never LoadLibrary/FreeLibrary/Initialize). Our vendored module is `refbridge_gwca.dll` (exact base name differs), so it can never match ours. A wrong module named `gwca.dll` would also need to export the exact mangled names to be called; architecture is x86 in this process.

### (d) `GetModuleHandleW` / mangled names

- `win::GetModuleHandleW(lpModuleName: *const u16) -> Handle` is declared in the `kernel32` block (`gwca.rs:36`), `Handle = *mut c_void`; `wide_null("gwca.dll")` produces a NUL-terminated UTF-16 buffer (`gwca.rs:56-58, 2386-2391`). Correct.
- Both mangled export byte strings (`gwca.rs:101-104`) match the actual exports in the user's `gwca.dll` exactly, including leading `?`, parameter encoding and trailing `@Z` (`?LoadSkillTemplate@SkillbarMgr@GW@@YA_NIAAUSkillTemplate@12@@Z` and `?LoadSkillTemplate@SkillbarMgr@GW@@YA_NIPBD@Z`). Verified with `pefile` export table.

### (e) Error/status semantics

- `ApplyBuild`: missing foreign module/export → `503 unsupported`; foreign load returns false → `503 failed`; own-hooks route unchanged; no path returns success through the known own-DLL no-op when hooks are disabled (`select_template_load_route`, `gwca.rs:2431-2450`). `/player/build` HTTP handler maps action reply codes as before; `bridgeService.actionRequest` returns `{ok:false,error:'HTTP 503 unsupported'|'HTTP 503 failed'}` and the renderer shows the 503 "not ready" hint; no false success.
- `SetPartyLoadout` hookless: resolves required foreign struct export **before** kick/add (no partial mutation when unsupported); if any template load or agent resolution fails it returns `503 failed` (does not report partial success); no-template loadout still works and returns ok. Own-hooks mode keeps old partial-success behavior. `foreign_exports.expect(...)` is only reached when `need_templates` was true and the ready export was checked, and is wrapped by `catch_unwind` anyway.
- Logs contain only route/outcome strings (no template code/password/token). `GetModuleHandleW`/`GetProcAddress` have no side effects on the foreign module.

### (f) Auto-login placeholder

- `AUTO_LOGIN_CHARACTER_PLACEHOLDER = 'Reforged'` (`args.ts:18-23`); appended only when `autoLogin === true` and credentials are active (appended here or both `-email` and `-password` present in base args), no override, no configured character, and no base `-character`.
- Verified cases: configured character wins over placeholder; non-empty override strips base character and emits exactly one override (no placeholder); base `-character`/`-character=`/`--character` wins; placeholder follows appended or pre-existing base credentials; `autoLogin=false` adds neither credentials nor placeholder; incomplete credentials (missing email/password, or only one credential in base) add no placeholder; whitespace-only configured name treated as unset. `has('-character')` false-positive edge is P3-1.
- Redaction/logging: `formatArgsForLog` masks only the password; placeholder/email remain visible as intended (tests `args.test.ts:622-750, 875-915`); `argsLine` still contains password by design (never log it; `gameLauncher` uses `formatArgsForLog`).
- `validateArgs` (extra args) is unchanged; the placeholder is only composed at launch, so managed-flag warnings/behavior are untouched. `GameStatus.characterName` remains the configured/override name or null (placeholder is not a chosen character), so session/toast wording is consistent.

## Tests run (read-only)

| Check | Result |
|---|---|
| `npx vitest run tests/unit/args.test.ts tests/unit/gameLauncher.test.ts` | **2 files / 120 tests passed** (includes placeholder/override/base-wins/redaction cases) |
| `cargo test --workspace --offline` | **55 passed, 0 failed** (refbridge 17 incl. new foreign-route test, core 17, protocol 12, injector 5, mock 4) |
| `pefile`/`capstone` disassembly of user's `gwca.dll` (`0x13450`, `0x1000b59c`, `0x13450` writes) | confirmed export names, cdecl/bool ABI, 140-byte copy, template mutation (P2-1), mutex/initialized-flag behavior of Enqueue (P3-2) |
| Commander's full run | 35 files / 755 tests, typecheck/build verified on the 15:17 build (not fully re-run here beyond targeted suites) |

## Live-test risk notes (non-blocking)

- **Auto-login:** the core assumption that Guild Wars performs `-email`/`-password` login with any non-empty `-character` value (and lands on character select if the name does not match) is still live-unverified; the user test is the arbiter. A user with a real character literally named `Reforged` would be logged into that character when no character is configured (skip placeholder or pick a non-name value only if the live test shows this matters). If the client rejects an unknown `-character` value instead of falling back to character select, the placeholder value may need adjustment.
- **Hookless build apply:** works only when GWToolbox's `gwca.dll` is loaded and its game-thread hook is active; an action before GWToolbox finishes loading returns `503 unsupported` (UI shows "not ready" hint) and succeeds on retry. A test apply immediately after game launch should wait until GWToolbox is active. No crash is expected if called early (flags checked before dereference). Live verify: build applies in outpost/explorable, party loadout with templates, no crash in combat/with GWToolbox, and log lines show `delegated to GWToolbox gwca.dll (LoadSkillTemplate struct export)`.
- **DLL rebuild required:** the native changes (and the recommended P2-1 pointer-mutability tweak) only take effect after rebuilding `refbridge.dll` into `native/dist/win-x86` (and the packaged resources); a stale DLL would still show the old no-op success.

## P2-1 Confirmation (mutable template)

**Verdict: P2-1 FIXED — no residual.**

- `gwca.rs:95`: foreign struct fn is now `unsafe extern "C" fn(u32, *mut SkillTemplateRaw) -> bool`; comment at `:91-94` documents the mutation/aliasing reason.
- Call sites: `ApplyBuild` uses `let mut template = SkillTemplateRaw::default()` (`gwca.rs:2157`) and passes `&mut template` (`:2194`); `SetPartyLoadout` uses `let mut template = template_from_build(&entry.build)` (`:2312`) and passes `&mut template` (`:2316`). No remaining `*const` call of the foreign struct export; `struct_load` type (`:2378`) and `resolve_fn::<FnForeignLoadSkillTemplateStruct>` (`:2406`) match. Own-GWCA `FnLoadSkillTemplate` (`:89`) and decode call are unchanged.
- ABI unchanged: `*const` → `*mut` is the same x86 cdecl pointer argument; 140-byte layout/assert untouched; only Rust aliasing soundness improved. `native/README.md:239` updated to note the mutable struct overload.
- Artifact check: `native/dist/win-x86/refbridge.dll` is **585,216 bytes**, SHA-256 **`33391d8fc4a7f550912d06cb38f98f59fdb1272385e49ad54247d8a60de31b18`**, matching the reported rebuild.
- No long tests re-run (per request); read-only code/artifact check only. Live-test caveats from the review above remain in force.

## GameContext Adoption (final native rebuild)

**Verdict: DO NOT SHIP / CHANGES REQUESTED — P1 blocker: the foreign export name in code does not exist in the user's GWToolbox `gwca.dll`, so adoption will never resolve and all endpoints/actions will stay `503` again.** Artifact matches the reported rebuild: `native/dist/win-x86/refbridge.dll` 586,752 B, SHA-256 `bf0f3597c461dff4c2bad612047029857c6bb01126a681fb3dc8e87f8ba96952`; `cargo test --workspace --offline` 56 passed.

### P1-1 (confirmed) · Wrong mangled name for foreign `GetGameContext` export

**File:** `native/refbridge/src/gwca.rs:116-118, 1126-1127`; built DLL contains the same string.

**Evidence:** Code resolves `?GetGameContext@GW@@YAPAUPreGameContext@1@XZ`. The actual `C:\Users\FreakItOut\Documents\GWToolboxpp\DESKTOP-F7P5S82\gwca.dll` (348,878 B, the only foreign `gwca.dll` on the machine; tools dir has no own copy) exports:
- `?GetGameContext@GW@@YAPAUGameContext@1@XZ` → RVA `0xafec`: `mov eax, [0x10053be8]; ret` (pure global read, returns `GameContext*`)
- `?GetPreGameContext@GW@@YAPAUPreGameContext@1@XZ` → RVA `0xaff2`: `mov eax, [0x10053bd8]; test eax,eax; je ...; mov eax,[eax]; ret` (double deref, returns `PreGameContext*`)

Raw-byte counts in that DLL: `?GetGameContext@GW@@YAPAUPreGameContext@1@XZ` = **0**, `?GetGameContext@GW@@YAPAUGameContext@1@XZ` = 1, `?GetPreGameContext@GW@@YAPAUPreGameContext@1@XZ` = 1. The constant appears to have mixed the function name from the first with the return-type mangling from the second. Consequently `resolve_fn` returns `None`, `resolve_foreign_game_context` returns `None`, `game_context()` returns `None`, and no write ever happens (own global stays 0). The unit test only asserts the constant equals itself, so it cannot catch this.

**Minimal fix:** change the export bytes to `?GetGameContext@GW@@YAPAUGameContext@1@XZ\0` (or try that first, then fall back to `?GetGameContext@GW@@YAPAUPreGameContext@1@XZ` for hypothetical other builds; do not use `GetPreGameContext` unless its double-deref semantics are intended). Update comment/test, rebuild, verify log `hookless: adopted GWToolbox GameContext via gwca.dll`.

### P2-1 (confirmed by code; applies after P1-1 is fixed) · Adopted pointer is cached forever in our global; stale GameContext is never refreshed or cleared

**Files:** `native/refbridge/src/gwca.rs:1099-1111` (`game_context` checks own global first), `:1140-1185` (`adopt_foreign_game_context` writes once).

**Evidence:** After one successful adoption, our own `GW_GetGameContext` global is non-null, so every later `game_context()` returns `Some(own)` immediately and never asks GWToolbox again. GWToolbox's pointer can change or become null at character select/logout/loading/map transitions, or its `gwca.dll` can unload/reload; our global keeps the old pointer. `collect_fast_inner` immediately does raw dereferences on it (`rptr(gc, 0x2C)` / `rptr(gc, 0x44)` at `:1210-1211`) before any safe-read gate, so if the old context memory was freed/unmapped this is an access-violation risk (not caught by `catch_unwind`); even if still mapped, endpoints can keep serving a stale context instead of 503. The reverse race also exists: if GWToolbox updates the pointer between our read and write, we cache the previous pointer permanently.

**Suggested fix (in the same rebuild):** in hookless mode make the foreign export authoritative on every `game_context()` call (it is a cheap pure global read): read `foreign = resolve_foreign_game_context()` first; if plausible, patch our global only when the current own value differs and return `foreign`; if foreign is null/unavailable, return `None` (and optionally write 0 to our own global when it is currently non-zero) rather than falling through to our cached value. This also tracks pointer changes and handles not-in-game cleanly.

### Checked-good (no issue)

- `WriteProcessMemory` declaration matches Win32 (`HANDLE, LPVOID, LPCVOID, SIZE_T, SIZE_T*` → `BOOL`, `extern "system"` = stdcall on x86); call passes current process pseudo-handle, 4-byte `u32` value from `foreign as usize as u32` (x86 process), and checks `ok != 0 && written == 4`, then verifies our export actually returns the same pointer. Own `GW_GetGameContext` in `refbridge_gwca.dll` is exactly `A1 34 14 09 69 C3` → global `0x69091434` in writable `.data` (`0xC0000040`); pattern parser and safe 6-byte RPM read are correct and fail closed (log once, no write) if bytes differ; unit tests cover exact/threshold/short/bad-opcode cases.
- All call sites use `game_context()` (fast/heavy collectors and actions: `:1209, 1767, 2243`), and only the single worker thread calls it; `GC_ADOPT_*_LOG` `Once`s prevent log spam; failure path does not dereference foreign pointer; GWToolbox absent → `resolve_foreign` returns None safely.
- P2-1-mutable template from the prior round is retained (`gwca.rs:95, 2157, 2194, 2312, 2316`); ABI/layout unchanged.
- Struct-layout compatibility: both DLLs point at the game's own `GameContext` object; live observation showed `/player/state`, `/player/info`, instance, build-context, build, party, inventory and skillbar working, so own 4.13.1 offsets read GWToolbox's pointer correctly. Residual live-unverified: transitions at character select/logout/reload, and `GWToolboxdll.dll` unloading/reloading `gwca.dll` while our worker holds the pointer.
- `native/README.md:234-270` documents the adoption and its GWToolbox-active precondition; it currently repeats the wrong export name (`GetGameContext...PreGameContext`) and should be corrected with the code.
