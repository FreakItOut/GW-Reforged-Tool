# Reviewer v1.1.0 — Fix Re-Review (targeted, read-only)

Reviewer: `reviewer` · Date: 2026-12-25
Scope: re-verification of every finding in the v1.1 review (report retired) against the applied backend/frontend/native fixes. No source or test file was edited; only this report was written. Scratch repros live under `%TEMP%\opencode\reviewer-v11`.

## Verdict

**Ship with caveats — original P1/P2 findings are fixed for normal and requested inputs; no P0/P1 regression; one narrow residual P2 in the portable helper (user-data paths containing `[` or `]`) and two P3 edges.**

Per-finding status:

| Finding | Status | Short evidence |
|---|---|---|
| P1-1 portable `cmd.exe` relaunch | **PARTIAL** | Default paths and paths with spaces, `&`, `%`, parentheses and other tested characters work; `Start-Process` fails if the path contains `[` or `]` (new P2-1) |
| P2-1 zero-duration effect remaining time | **FIXED** | `gwca.rs:751-783`, `:1543-1553`; tests `2593-2624` |
| P2-2 HTTPS redirect bypass | **FIXED** | `updateService.ts:1559-1627`; tests `1333-1481` |
| P2-3 async spawn error still quits | **FIXED** | `updateService.ts:2156-2269`; tests `1692-1794` |
| P2-4 `-character` override ignored | **FIXED** | `args.ts:249-275`; tests `187-244` (one P3 edge in N-P3-2) |
| P2-5 stale install race | **FIXED** | `updateService.ts:1941-1961`, `:1999-2148`, `:1056-1098`; tests `1796-1965` |
| P3-1 TOCTOU | **ACCEPTED (documented)** | Code comment `updateService.ts:2051-2054`; spec `UPDATE_SPEC.md:127-129` |
| P3-2 concurrent restart different name | **FIXED** | `gameLauncher.ts:520-535`; tests `1496-1505` |
| P3-3 ping 0 rejected vs spec | **FIXED (spec aligned)** | `gwca.rs:789-793`; `BRIDGE_SPEC.md:356-358` |
| P3-4 bag enum mapping | **FIXED** | `gwca.rs:959-972`; tests `2277-2284` |
| P3-5 sanitizer C1/bidi | **FIXED** | `gwca.rs:593-632`; tests `2563-2580` |
| P3-6 reserved device filenames | **FIXED** | `updateService.ts:228-250`; tests `424-449` |
| P3-7 UpdatesSection flush / stale getStatus | **FIXED** | `SettingsView.tsx:1104-1116`, `:1206-1236`, `:1309-1383`; `store/index.ts:479-488`; `settings-updates.test.tsx` |

New findings: **0 P0, 0 P1, 1 P2, 2 P3** (the P2 is the residual bracket-path failure also referenced by P1-1 PARTIAL).

## New findings

### N-P2-1 (confirmed, residual of P1-1) · Portable relaunch silently fails when the target path contains `[` or `]`

**File:** `src/main/services/updateService.ts:272` (`Start-Process -FilePath $target`), helper builder `:316-344`.

**Evidence:**
- PowerShell 5.1 `Start-Process -FilePath` treats `[`/`]` as wildcard characters and fails with "Die angegebene Datei konnte nicht gefunden werden" even though `Test-Path -LiteralPath $target` returns `True` for the same path. The helper has `$ErrorActionPreference = 'Stop'` but its hidden process output is discarded; `launchDetached` already saw `cmd.exe` spawn successfully, so `runInstall` sets `installing`, quits the old app after 300 ms, and the target is never launched.
- Independent scratch with the exact helper script/args/env (real compiled `.exe` target writing a marker beside itself): 13 directory-name variants passed (`plain`, `paren (test)`, `apos 'x'`, `bang !x!`, `caret ^x`, `semi ;x`, `comma ,x`, `eq =x`, `plus +x`, `tilde ~x`, `amp & x`, `pct %x%`, `dollar $x`), while `bracket [x]` and a combined path containing `[z]` failed (marker absent after 6 s). Direct `powershell.exe -Command` repro printed `exists=True` followed by `ERR: Die angegebene Datei konnte nicht gefunden werden.` and exit 7.
- Existing real integration test (`tests/unit/updateService.test.ts:2222-2309`) covers spaces, `&` and `%x%` but not square brackets.
- Trigger: user-data path with `[` or `]` (valid NTFS directory characters; possible via redirected `%APPDATA%`, custom profile folder, or `GW_REFORGED_USER_DATA`, e.g. QA temp directories). Default `C:\Users\<account>\AppData\Roaming\...` normally avoids this.

**Fix:** Do not call `Start-Process -FilePath` on an unescaped path. Use a .NET launch that takes the literal path, e.g. `$psi = [System.Diagnostics.ProcessStartInfo]::new(); $psi.FileName = $target; $psi.WorkingDirectory = Split-Path -Parent $target; $psi.UseShellExecute = $true; [void][System.Diagnostics.Process]::Start($psi)` (or `Start-Process` with a wildcard-escaped path / `& $target` after `Push-Location -LiteralPath`). Extend the real Windows integration test with a bracket path (and optionally the combined-character path) and verify the marker.

### N-P3-1 (confirmed by code) · Spawn readiness timeout does not terminate a child that spawns later

**File:** `src/main/services/updateService.ts:2266-2267` (timeout), `:2181-2187` (`kill`), `:2085-2100` (failure handling).

**Evidence:** On the 5 s timeout `finish({ ok:false, error:'spawn timeout' })` resolves without calling `kill()` or `unref()`. `runInstall` treats `!launch.ok` as an error and does not call `launch.kill()` (only the stale/cancelled branch at `:2085-2095` does). A child that emits `spawn` after the timeout can therefore still launch the installer/portable while the app reports `error` and stays open. Very unlikely on real process startup, hence P3.

**Fix:** In the timeout callback call `kill()` best-effort before `finish(...)` (and `unref()`); add a timeout test asserting `child.killCalls === 1`.

### N-P3-2 (confirmed by code) · Character stripping is position-unaware for quoted literal `-character` values

**File:** `src/shared/domain/args.ts:232-264` (`composeLaunchArgs`), `tokenizeArgs` (`:233`) drops quote provenance.

**Evidence:** The strip loop removes every token parsed as `-character`/`--character` at any position. Two edge consequences:
- `baseArgs: '-password "-character"'` tokenizes to `['-password', '-character']`; the loop treats the password value as a character flag and removes it, leaving `-password` followed by the appended `-character <override>` (the password value is lost).
- `baseArgs: '-character "-Old"'` tokenizes to `['-character', '-Old']`; the next token looks like a flag so it is not consumed, `-Old` survives as an orphan argument, and the override is appended.
Normal auth and preset forms (`-email`, `-password secret`, `-password=…`, duplicate `-character`, mixed case/double dash, trailing bare `-character`) are handled correctly and tested (`args.test.ts:187-244`). These require a password/name literally starting with `-character` or `-`, extremely unusual; P3 only.

**Fix:** Use `tokenizeArgsDetailed` in `composeLaunchArgs` (or track quoted flags) so only top-level character flags are stripped and a quoted next token is always consumed as the value; do not strip inside another flag's value. Add the two edge tests.

## Per-finding verification notes

### P1-1 (PARTIAL) · Portable relaunch helper

- `buildPortableRelaunchCommand` (`updateService.ts:316-344`) now uses a fixed, target-free argv with `windowsVerbatimArguments: true`: `ComSpec /d /s /c start "" /b "<powershell>" -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand <base64>`. Target only in `env.GW_UPDATE_TARGET`; script reads the env var, sleeps 1500 ms, and calls `Start-Process -FilePath $target -WorkingDirectory (Split-Path -Parent $target)` (`:267-273`, `:321`).
- Verified: `resolvePowerShellExecutable` resolves `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` (exists on this Win10/11-class machine) and falls back to `powershell.exe`; `ComSpec` falls back through env → `process.env` → `cmd.exe`; env merge preserves inherited `PATH`/other vars while forcing `GW_UPDATE_TARGET`; base64 is UTF-16LE with no cmd metacharacters; command line length ~700 chars, far below cmd's 8191 limit; control chars in the path are rejected before launch (`:2016-2021`).
- The real Windows integration test passes (`2031 ms`, marker verified) for a path containing spaces, `&` and `%x%`. My independent scratch confirms parentheses, apostrophe, `!`, `^`, `;`, `,`, `=`, `+`, `~`, `$` also work for a real `.exe` target. Only `[`/`]` fails (N-P2-1).
- Residual accepted by spec: if Windows PowerShell is missing/blocked, the helper cannot start the target after the old app quits (`UPDATE_SPEC.md:122-123`); acceptable on supported Windows where Windows PowerShell 5.1 is present. Live packaging still needs a real portable end-to-end run.

### P2-1 (FIXED) · Effect remaining time

- `collect_agent_effects` decodes `duration` f32 at `+0x10` from the 24-byte validated Effect struct (stride 24) and does **not** call the export when missing/non-finite/≤0 (`gwca.rs:1543-1553`).
- `map_effect_remaining_ms` rejects missing export, invalid duration, `u32::MAX`, values >24 h, and values > `ceil(duration*1000)`; genuine `0` with positive duration stays `Some(0)` (`gwca.rs:751-783`). `le_f32` test added; upstream `Effect` layout confirmed in prior review.
- Tests cover zero/negative/NaN/Inf, `u32::MAX`, 24 h cap, fractional ceil (`2610-2624`).

### P2-2 (FIXED) · Download redirects

- `fetchDownloadResponse` loops manually with `redirect:'manual'`, validates every current and next URL with `isAllowedDownloadUrl` before fetching, resolves relative `Location` against the current URL, rejects missing/invalid Location, caps at 5 hops, and defensively checks `response.redirected`/`response.url` (`updateService.ts:1559-1627`). Headers (User-Agent), method (GET), and abort signal are reused each hop; 301/302/303/307/308 all fall in the 3xx branch.
- Tests cover HTTPS→remote-HTTP blocked before fetch, HTTPS→HTTPS relative, loopback HTTP→HTTP, chain cap (r0..r5 fetched, r6 not), missing/invalid Location, and a real local HTTP 302 with manual mode (`updateService.test.ts:1333-1481`). All pass.
- Minor note (not a finding): all 3xx including 304 are treated as redirects requiring Location; harmless for unconditional GET asset downloads.

### P2-3 (FIXED) · Async spawn errors

- `launchDetached` awaits `spawn`/`error` (5 s timeout), removes one-shot listeners, keeps a passive `error` logger after success, unrefs on success, and returns `kill` (`updateService.ts:2156-2269`). `runInstall` checks `isCurrent()` before/after and only sets `installing` and schedules quit after `launch.ok` (`:2085-2144`).
- Sync throw, async `'error'` (installer and portable), delayed `'spawn'`, and timeout are tested (`updateService.test.ts:1674-1794`) and pass. No unhandled error listener path found for real `ChildProcess` (it has `.on`/`.removeListener`); error after `spawn` is consumed by the passive listener. Timeout kill gap is N-P3-1 (P3).

### P2-4 (FIXED) · Character override stripping

- With explicit non-empty override, all parsed `-character`/`--character` tokens (any case, two-token or inline, duplicates, bare at end) are removed and exactly one `-character <override>` appended; `-password`/`-email` and unknown tokens are preserved in normal forms; non-override behavior unchanged (`args.ts:217-278`). Tests `args.test.ts:187-269` cover two-token, inline, mixed case, double dash, duplicates, bare-before-flag, auto-login. Pass.
- Launcher status/log uses the override (`gameLauncher.ts:431-439, 840`), and tests assert preset containing `-character Old` relaunches with the new name (`gameLauncher.test.ts:1637-1665`, verified by full suite). P3 edge in N-P3-2.

### P2-5 (FIXED) · Install races

- Install captures `token/feedEpoch/assetKey/path`, stores `activeInstall`, has an `AbortController`, and re-validates after hash and after spawn wait (`updateService.ts:1941-1961`, `:1999-2148`). `sha256File` supports abort; `raceAbort` cancels promptly. Stale attempts return `{ok:false,error:'Update was cancelled'}` without spawning, mutating status, or quitting.
- `check()` aborts an in-flight install verification; `syncConfig` aborts on feed change; `dispose()` increments `installEpoch`, clears `activeInstall`, aborts the hash. `cleanupUpdatesDir` protects `activeInstall.path`/`installingPath` (`:1477-1505`), and feed changes while `installing` return early without resetting status or deleting the file (`:1061-1070`), with `onConfigChanged` also stopping timers.
- Tests cover check during hash (file survives, status stays `available`), feed change during hash (idle, file survives), dispose during hash (signal aborted, cancelled), feed change during spawn wait (`child.kill`, no quit/status), and config change/check while installing (status/file/quit preserved) (`updateService.test.ts:1796-1965`). All pass. `check()`/`download()` during `installing` are blocked; manual check during `activeInstall` cancels instead. No stale path found that sets `installing` or schedules quit.

### P3 findings

- **P3-1 ACCEPTED:** TOCTOU is explicitly documented as out-of-scope same-user local attacker in code (`updateService.ts:2051-2054`) and spec (`UPDATE_SPEC.md:127-129`). No further code change required.
- **P3-2 FIXED:** `restartWithCharacter` joins only same trimmed character; different name returns `Character restart is in progress` (`gameLauncher.ts:520-535`). Tests cover same-name join, different name, different case (`gameLauncher.test.ts:1496-1505`).
- **P3-3 FIXED (spec aligned):** code keeps `1..=10000` with comment; `BRIDGE_SPEC.md:356-358` updated to `1-10000 ms` with `0` sentinel. Test expects 10,000 accepted and 0/10,001 rejected.
- **P3-4 FIXED:** `bag_type_name` maps 0–5 to None/Inventory/Equipped/NotCollected/Storage/MaterialStorage, else Unknown (`gwca.rs:959-972`), matching upstream `Item.h` and repo bindings; tests cover 0–6 and 21.
- **P3-5 FIXED:** shared `is_dropped_format_char` strips C0/C1 (`char::is_control`), U+061C, 200B–200F, 202A–202E, 2060–206F, FEFF; both names and chat use it; normal German `Ärger im Wald` remains (`gwca.rs:593-632`, tests `2563-2580`). Pre-existing heuristic still strips U+0100–U+0110 / U+0A30–U+0A4F as GW markers; that is the documented heuristic and not newly wrong.
- **P3-6 FIXED:** reserved Windows device basenames (case-insensitive, with any extension) fall back to `update-<version>-<kind>.exe` (`updateService.ts:154, 228-250`); tests cover NUL/CON/COM1/LPT9 variants and lookalikes (`updateService.test.ts:424-449`).
- **P3-7 FIXED:** unmount cleanup flushes only fields with pending timers through `flushUpdateTextPatches`/`decideUpdateTextCommit` and the serialized `persistUpdateRef` queue; invalid drafts skipped; blur-cleared timers prevent double saves (`SettingsView.tsx:1201-1236`). Store adds `updateStatusEventSeq`, `receiveUpdateStatus`, `bumpUpdateStatusSeq`, `applyUpdateStatusSnapshot`; App uses `receiveUpdateStatus`; mount/syncStatus capture revision and ignore stale snapshots; RPC actions bump before starting and on result (`store/index.ts:479-488`, `SettingsView.tsx:1104-1116, 1309-1383`). Component tests (`tests/ui/settings-updates.test.tsx`, 7 tests) exercise unmount flush (single save, invalid skipped, blur no double-save, feed clear), stale-event overwrite, fresh snapshot apply, and stale snapshot vs action; all pass.

**Residual note on P3-7 (theoretical, not counted):** the save serialization queue is per mounted `UpdatesSection` instance. An unmount flush from instance A and a very fast remount edit in instance B could issue two full-`update`-subtree `config:update` calls concurrently (each builds from the store before the other's response). The 650 ms debounce makes this unlikely; a shared module/main-level serialization would close it if desired.

## Tests run (read-only)

| Check | Result |
|---|---|
| `npx vitest run` | **35 files / 754 tests passed** |
| `npx vitest run tests/unit/updateService.test.ts tests/unit/args.test.ts tests/unit/gameLauncher.test.ts tests/ui/update.test.ts tests/ui/settings-updates.test.tsx` | **5 files / 224 tests passed** |
| Real Windows integration (`updateService.test.ts -t "real Windows integration"`) | **1 passed** (~2.0 s, marker created for spaces/`&`/`%x%` path) |
| `cargo test --workspace --offline` | **54 passed, 0 failed** |
| Scratch helper matrix (temp dirs, real `.exe` target) | 13 variants OK; `bracket [x]` and combined `[z]` path **FAIL** (N-P2-1) |
| Scratch PowerShell direct repro for bracket path | `exists=True`, then `Start-Process` error "file not found", exit 7 |

## Residual / live-unverified

- **N-P2-1 bracket path** is the only open functional defect found; fix before relying on arbitrary user-data locations. Normal default `%APPDATA%` paths and requested spaces/`&`/`%`/parentheses work.
- **PowerShell absent/blocked** after old app quits remains a documented residual (`UPDATE_SPEC.md:122-123`); Windows 10/11 normally ships Windows PowerShell 5.1. A fallback that refuses install (preflight `powershell.exe` check) would still not cover being blocked after quit; acceptable.
- **Live portable end-to-end**: real packaged portable app relaunch via the helper is still not exercised (test uses a `.cmd` target and a compiled `.exe` scratch target, not the actual electron-builder portable exe/single-instance handoff).
- **Live GWCA**: effect durations/remaining values, sanitized agent/item names (including whether legitimate non-ASCII names collide with the marker ranges), bag labels in real `/inventory`, and ping readings remain live-unverified as before; static logic and tests are now correct.
- **Frontend save queue** cross-instance race is theoretical (see residual note); no test covers unmount flush followed by immediate remount edit before the first save settles.

## Final Confirmation (15:17 build)

**Verdict: SHIP.** All three residual findings from the previous re-review are fixed; no new P0/P1/P2 found. No source/test files were edited in this confirmation; only this section was appended.

| Residual finding | Status | Evidence |
|---|---|---|
| N-P2-1 portable relaunch fails on `[`/`]` paths | **FIXED** | `updateService.ts:270-280` now uses `System.Diagnostics.ProcessStartInfo` (`FileName=$target`, `WorkingDirectory=Split-Path -Parent $target`, `UseShellExecute=$true`, `Process::Start`); real integration test path is `gwrt update [x] & %x% space ` (`updateService.test.ts:2273`); scratch with real `.exe` target passes `plain`, `bracket [x]`, and the combined punctuation path |
| N-P3-1 spawn timeout does not kill/unref later child | **FIXED** | `updateService.ts:2275-2283` calls `kill()` + `unref()` before `finish({ok:false,error:'spawn timeout'})`; `finish` removes one-shot listeners, adds a no-op `error` listener, and resolves `ok:false` (`:2228-2259`); test `updateService.test.ts:1789-1816` asserts `killCalls=1`, `unrefCalled=1`, no `installing`/quit, and late `spawn`/`error` events do not mutate state or throw |
| N-P3-2 `-character` strip is position-unaware | **FIXED** | `args.ts:232-290` uses `tokenizeArgsDetailed` quote provenance; value-taking flags preserve their value tokens (`-password "-character"`, `-email`, `-fps`, inline forms), quoted `-character "-Old"` consumes its value, inline `-character=-Old` stripped; tests `args.test.ts:246-315` cover all listed cases; existing character/override/auth tests unchanged and passing |

**Specific checks:**
- **(a) Helper script:** target remains env-only (`GW_UPDATE_TARGET`); the script contains no target path, and no argv token contains the target or `&`/`%`/`[x]` (asserted by the integration test). `ProcessStartInfo` avoids PowerShell cmdlet wildcard handling for `[`/`]`; base64 UTF-16LE command line ~730 chars; `UseShellExecute=$true` handles both `.cmd` (integration test) and `.exe` (scratch). No new injection path: target is read as a variable, never interpolated into script or command text.
- **(b) Timeout cleanup:** no unhandled error path found: timeout unrefs/kills and `finish(false)` attaches a no-op `error` listener; late `'spawn'` has no one-shot listener left; `runInstall` sees `ok:false`, sets status `error`, and does not schedule quit. A child that survives best-effort `kill()` after timeout is unref'd and cannot mutate state; launching after a 5 s readiness timeout is a theoretical OS-level stall only.
- **(c) Args parsing:** normal parsing unchanged (`composeLaunchArgs` still uses `tokenizeArgsDetailed`; unbalanced quote handling intact); non-override `-character`/configured-name behavior unchanged; auto-login credential append logic still checks existing flags; `-password`/`-email`/other value flags keep their values even when a value literally equals `-character`.
- **(d) New findings:** none (0 P0, 0 P1, 0 P2, 0 P3).

**Verification runs (read-only):**
- `npx vitest run tests/unit/updateService.test.ts tests/unit/args.test.ts tests/unit/gameLauncher.test.ts tests/ui/update.test.ts tests/ui/settings-updates.test.tsx` → **5 files / 225 tests passed** (includes real Windows `[x] & %x% space` helper integration).
- `npx vitest run` → **35 files / 755 tests passed**.
- Scratch real-`.exe` helper matrix with new `ProcessStartInfo` script → `plain`, `bracket [x]`, combined `ALL pad & %x% (q) 'a' ! ^ ; , = + [z] ~ $y` all **OK**.
- Native Rust untouched since the 15:04 build (`cargo test --workspace --offline` was 54 passed in the previous round; commander verified 54 on the 15:17 build).

**Residual / live-unverified (unchanged, non-blocking):** PowerShell unavailable/blocked after quit remains documented (`UPDATE_SPEC.md:122-123`); real packaged portable-to-new-portable handoff with single-instance behavior still needs a live smoke test; live GWCA effects/names/bag labels/ping remain live-unverified; cross-instance frontend save queue race is theoretical only.
