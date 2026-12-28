# Backend Review Follow-Up — Verification of Fixes

Reviewer: `reviewer` (read-only)
Date: 2026-12-24
Supersedes (status only): the earlier backend review report (retired)
Scope: the backend commits that address the P1/P2 findings — `src/main/services/modsService.ts`, `src/main/services/gameLauncher.ts`, `src/main/services/quotesService.ts`, `src/main/navigation.ts`, `src/main/windows.ts`, `src/main/index.ts`, `src/shared/domain/args.ts`, `resources/icon.*`, `electron-builder.yml`, and the new regression tests in `tests/unit/**`.

Project files were not modified; the scratch reproduction harness lives under `%LOCALAPPDATA%\Temp\opencode\review-scratch` (outside the repo).

## Verification runs

| Check | Result |
|---|---|
| `npx vitest run tests/unit` | **26 files, 482 passed** (was 25 / 440; +42 tests incl. `tests/unit/navigation.test.ts`) |
| `npx tsc --noEmit -p tsconfig.node.json` | exit 0 |
| Scratch reproduction re-run against the new code (temp dir) | A, B, D, E, args, navigation **pass**; C reproduces a narrow residual (see below) |
| `resources/icon.ico` / `icon.png` structural check | ICO type 1, 7 entries (16/24/32/48/64/128 bpp32 BMP + 256 PNG), PNG 512×512 RGBA, valid signatures |
| Packaged layout (read-only look at concurrent `release/`) | `release/win-unpacked/resources/resources/icon.ico` (127,383 B) and `icon.png` (52,386 B) present next to `app.asar`; installer artifact was being written when checked (packaging in progress — full confirmation belongs to devops via `scripts/verify-package.mjs`) |

---

## Status per finding

| Finding | Status |
|---|---|
| P1-1 restoreBackup/originals overwrite | **Fixed** (core + common cases verified; two narrow residuals noted, one P2) |
| P1-2 packaging `resources/` + `resolveIconPath` | **Fixed** (assets present, backend lookup matches `extraResources` layout, packaged dir confirms; final packaging sign-off by devops) |
| P2-1 `-password=<value>` masking / duplicate flags | **Fixed** (one display nit for the `--password=` form noted) |
| P2-2 `savePersisted` failure after swap | **Fixed** |
| P2-3 fail-closed process probe | **Fixed** (one pre-existing reconciliation nit noted) |
| P2-4 `will-navigate` opaque-origin allowance | **Fixed** |
| P2-5 quotes emit-on-unchanged / dispose emission | **Fixed** |
| P2-6 `removeTpf` path containment | **Fixed** |
| P2-7 launch guard before pre-launch hook | **Fixed** |

---

## Details

### P1-1 — Fixed

**Code**
- `modsService.ts:1435-1554` `performRestoreBackup`: after restoring the snapshot files it re-derives ownership per target (`isOwnedContent`, `:1681-1689`). Restored content that is ours (persisted applied hash, installed payload hash of a d3d9 proxy / DSOAL, persisted or expected gMod modlist, or a modlist whose lines all reference our TPF library) keeps the stored `originals.json` entry and is written back into `appliedHashes` (`modlistHash` for `modlist.txt`). Everything else restored becomes the stored original (`*.orig` + manifest hash); an absent restored target sets `{existed:false}` and removes the `.orig`. The manifest write + state persist are inside one try/catch that restores the previous game-dir files and the previous originals manifest on failure (`:1521-1551`).
- `modsService.ts:1317-1357` `refreshOriginals`: `ownedByUs = currentHash !== null && isOwnedContent(...)`; owned content can never enter the "externally changed → new original" branch, even when `appliedHashes` are missing or stale.

**Independent reproduction (scratch, real `ModsService`)**
- A: enable gMod → apply #1 (pristine snapshot) → apply #2 (applied-state snapshot contains gMod DLL) → `restoreBackup(appliedSnapshot)` → re-apply while enabled → disable → apply. Result: `game/d3d9.dll = PRISTINE-ORIGINAL-D3D9`, `mods/originals/d3d9.dll.orig = PRISTINE-ORIGINAL-D3D9`, `originals.json` `d3d9.dll {existed:true, hash:<pristine>}`, `modlist.txt {existed:false}`, `modlist.txt` gone from game dir, `applied:false`. (Previously: `.orig` became the gMod payload and the disabled proxy stayed in place.)
- B: apply, then wipe `appliedHashes`/`modlistHash` in `state.json` (crash window), re-apply, wipe again, disable + apply → `game/d3d9.dll = PRISTINE-ORIGINAL-B`. Stored `.orig` stays pristine.
- D (P2-2 overlap): state persist throws after swap → game dir rolled back to `ORIG-D`, `modlist.txt` absent, `needsApply:true`; subsequent apply succeeds.

**New regression tests (meaningful, not tautological):** `modsService.test.ts:1287-1344` (applied-snapshot restore → re-apply → disable + apply; asserts game dir, `.orig`, `originals.json`, persisted `appliedHashes`/`modlistHash`), `:1346-1385` (pristine snapshot restore + re-apply; `appliedHashes` is `{}` and `applied:false` after restore; re-apply then restores correctly), `:1387-1425` (lost `appliedHashes` with a TPF modlist; original kept, then disable restores pristine and removes modlist), `:1427-1451` (restored payload with `originals.json` wiped → `{existed:false}` for both targets, disable+apply deletes both).

**Residual R1 (P2-level, still open, narrow): restoring an *older* applied snapshot after a tool payload upgrade.** Reproduced (scratch C): gMod v1 installed → apply (originals pristine) → upgrade payload to v2 → apply (snapshot #2 captures the v1 payload; disk becomes v2, `appliedHashes['d3d9.dll'] = H(v2)`) → `restoreBackup(snapshot #2)` (restores the v1 payload) → the v1 payload matches neither `appliedHashes` (H(v2)) nor the currently installed payload (v2), so `isOwnedContent` is false → `originals/d3d9.dll.orig` is overwritten with the v1 payload and, after disable + apply, `game/d3d9.dll` is the old v1 gMod DLL while gMod is disabled. Needs two preconditions (payload version changed + restoring a snapshot taken before the change), hence P2 rather than a reopened P1; the true pristine copy still exists in the earliest backup. Suggested fix: record the on-disk `appliedHashes` (and expected modlist hash) inside each `BackupManifest` at snapshot time (the snapshot is taken before the swap, so `persisted.appliedHashes` describe the files being copied), and let `performRestoreBackup` treat a restored target as ours when its hash equals the manifest's recorded applied hash; alternatively keep a small `knownPayloadHashes` history per tool.

**Residual R2 (cosmetic, P2 nit): empty `modlist.txt` with zero TPF mods.** With no TPF mods, our apply writes a 0-byte `modlist.txt` (hash of `''`). If `appliedHashes`/`modlistHash` are lost while gMod is enabled, `isOwnedContent('modlist.txt', ...)` is false (expected content is empty → skipped by `expected.length > 0`; `modlistMatchesLibrary` returns false for empty text), so `originals.json` records `modlist.txt {existed:true}` and a 0-byte `modlist.txt` remains after disable + apply. No proxy is active and no user data is lost; only an inert empty file stays behind. (The unit test at `:1387` uses a TPF mod so the expected content is non-empty and does not hit this.) Optional fix: treat an empty current modlist as ours when `persisted.tpfMods` has no enabled entries and gMod was previously applied, or ignore 0-byte `modlist.txt` when restoring the "not existed" state.

### P1-2 — Fixed (backend part; devops assets in place)

- `windows.ts:45-70` `resolveIconPath()` now checks `join(process.resourcesPath, 'resources', 'icon.ico'|'icon.png')` first (lines 49-51), then the previous resources-root and dev candidates.
- `resources/icon.ico` (7 entries, 16–256 px, valid type-1 ICO header/sizes) and `resources/icon.png` (512×512 RGBA) exist; `electron-builder.yml:10-15` now limits `extraResources` to `icon.ico`/`icon.png` (SVG and README are no longer copied).
- Observed on disk (read-only): `release/win-unpacked/resources/resources/icon.ico` and `icon.png` plus `app.asar`; an NSIS installer `GW-Reforged-Tool-1.0.0-x64.exe` (~126 MB) was present while the packaging job was still writing artifacts. That path is exactly what `resolveIconPath()` now probes first.
- Not verified by me: the final result of the running packaging job (`scripts/verify-package.mjs`, portable exe, runtime tray icon in the packaged app). That is devops' check; nothing backend-side remains open here.

### P2-1 — Fixed

- `args.ts:62, 71-101`: `parseFlagToken` recognises `-flag=value` (case-insensitive flag, value may contain `=`); `maskInlinePassword` / `redactInlinePassword` preserve key casing.
- `validateArgs` (`:110-168`): inline values of value-taking flags are consumed (no bogus "missing value"/stray-value warnings); `-password=...`, `-email=...`, `-character=...` produce the tool-managed warning with the password value masked; `normalized` uses `maskSensitiveArgs` which now also masks the inline form.
- `composeLaunchArgs` (`:195-222`): `has()` uses `parseFlagToken`, so `-email=…` / `-password=…` / `-character=…` block duplicates; auto-login is appended only when neither `-email` nor `-password` is already present in either form.
- `redactArgsForLog`/`maskSensitiveArgs` (`:228-276`): inline password masked; a flag following a bare `-password` (missing value) stays visible and keeps its own masking behaviour.
- Scratch: `validateArgs('OQARUhAAAAAAAAAAAB -password=supersecret')` → `normalized: "... -password=***"`, warnings show `token: "-password=***"` and no `supersecret`; `composeLaunchArgs` with `-password=supersecret` yields only that token; `formatArgsForLog` → `-password=[REDACTED] -password [REDACTED]`.
- Tests `args.test.ts:187-290` are concrete (exact normalized strings, asserts the secret is absent from the full JSON result, duplicates prevented, casing preserved, classic form still warns).
- Residual nit (display only): `--password=secret` is not a flag token (`isFlagToken` requires `^-[A-Za-z]`), so `validateArgs` echoes it verbatim in `normalized`/warnings. `Logger.redactText` still masks that form in `app.log`, and GW1 uses single-dash flags. Optional: match `/^--?password=/i` directly in `maskSensitiveArgs`/`redactArgsForLog`.

### P2-2 — Fixed

- `modsService.ts:1283-1306`: hashes are computed from `desired` before writing; `savePersisted` is wrapped; on failure `rollbackTargets(gameDir, done, previous)` restores the exact previous content (or deletes newly created targets), clears the hash cache and returns `Failed to save the loadout state: ...` without `appliedAt`/`needsApply` changes.
- Scratch D and tests `modsService.test.ts:1455-1507` (pre-existing target and newly-created-target variants) verify game-dir rollback, no `.gwrt-*` temp files, state still pending with empty `appliedHashes`, and a clean retry.

### P2-3 — Fixed

- `gameLauncher.ts:76, 177-193, 996-1013`: `ProcessProbeResult = {ok:true, pids} | {ok:false, error}`; `defaultProbeGwProcesses` only returns `{ok:true, pids}` on a clean `tasklist` exit and `{ok:false}` on non-zero/timeout/ENOENT; `listProcesses` injection wraps throws as `{ok:false}`; `listProcessesFn` stays as a legacy view (`[]` when unknown).
- `checkGameProcessRunning()` (`:287-296`) → `boolean | null` (`null` on failed probe, `false` when external detection is disabled), logs the first failure only.
- `modsService.probeGameProcess` (`:1615-1625`): `null`/throw → `{running:true, unknown:true}` → apply/restore refuse with `Could not verify that the game is closed` at the pre-check and at both mid-swap rechecks; `forLaunch` skips only the launcher-state check, never the process probe.
- `monitorTick` (`:782-788`): failed probe → no adoption, no finalization, state preserved; `forceStop` (`:747-750`): failed probe → still attempts the forced kill.
- Scratch E + tests `modsService.test.ts:1511-1555` and `gameLauncher.test.ts:756-824` cover null probe, throwing probe, monitor tick suppression, null return, force-kill on unknown, and `externalEnabled=false` skip.
- Residual nit (pre-existing, rare): startup `reconcileActiveSession`'s default `isPidAliveFn` on win32 is `probe.ok && pids.includes(pid)` (`:204-207`), so a transient `tasklist` failure at that exact moment finalizes a still-running session as gone (`endedAt=lastSeenAt`, `reason:'unknown'`), and the monitor later re-adopts the process as a new session with a fresh `startedAt`. Could leave `activeSession` untouched and defer reconciliation when the probe is unknown.

### P2-4 — Fixed

- New pure module `src/main/navigation.ts`: `isAllowedNavigation(currentUrl, nextUrl, rendererUrl?)` allows (1) same-document navigation (same protocol/host/pathname/search, hash ignored), (2) in dev, only `http(s)` targets on the `rendererUrl` origin, (3) in production, only the exact same `file:` document URL ignoring the hash; everything else (other `file://` paths, queries, `javascript:`, `data:`, `about:`, malformed URLs, invalid `rendererUrl`) is rejected. `stripUrlHash` exported.
- `windows.ts:408-420` calls `isAllowedNavigation(win.webContents.getURL(), url, this.options.rendererUrl)` in `will-navigate` and otherwise `preventDefault()` + `safeOpenExternal`.
- `tests/unit/navigation.test.ts` is a real truth table: exact entry, hash changes, query change rejected, other `file://` paths/other HTML/case-different names rejected, dev same-origin allowed, other port/host/scheme/`file:` rejected, invalid dev URL fails closed, plus a static wiring check on `windows.ts`.

### P2-5 — Fixed

- `quotesService.ts:239` `doRefresh` returns immediately when disposed (no network); `:255` returns before mutating the snapshot if disposed while the request was in flight; `:268` emits only `if (changed)`; catch at `:270-272` returns early when disposed (no snapshot mutation, no warning, no emit); `scheduleNext` already ignores `!started || disposed`.
- Tests `quotesService.test.ts:421-502`: identical live payload emits nothing (only changed content emits), `dispose()` during an in-flight (aborting) request leaves the snapshot, warnings and events untouched, `dispose()` before a successful response resolves leaves everything untouched, and a post-dispose `refresh()` does not hit the network.

### P2-6 — Fixed

- `modsService.ts:1108-1140` `removeTpf`: candidates are `entry.filePath` plus `join(tpfDir, fileName)` only when `basename(fileName) === fileName` and no `..`; each candidate goes through `resolveContainedPath(candidate, tpfDir)` (`:1691-1713`: `resolve` + `relative` containment rejecting `..`, absolute paths and same-prefix siblings, then `realpathSync` containment against symlinks) before `unlinkSync`; nothing outside `mods/tpf` is touched.
- Test `modsService.test.ts:1559-1604` tampers `filePath` to an outside file and to a sibling directory with a misleading prefix (`tpf-evil`), then also tampers `fileName` (`..\\tpf-evil\\evil.tpf`): the outside/sibling files survive, the managed file is removed via the sanitized fallback, and state updates. Meaningful containment test.

### P2-7 — Fixed

- `gameLauncher.ts:304-395` `launch()`: after the install check, it cancels any pending restart and sets `state='starting'` + emits synchronously before awaiting `onBeforeLaunch`; a second concurrent `launch()` hits the entry check → `already_running` without entering the hook. All failure paths after the guard (`hook` throws / returns `!ok` / disposed / invalid args) revert to `stopped` with a status emit; `not_found` happens before the guard. `spawnGame(..., guardAlreadyHeld=true)` (`:551-558`) keeps the guard through the spawn handshake and resets to `stopped` on every spawn failure.
- `index.ts:228-233` passes `{ forLaunch: true }`; `modsService.applyLoadout({forLaunch:true})` (`:1149-1159, 1615-1625`) skips only the launcher-state check while still requiring the synchronous process probe; the renderer-facing `mods:applyLoadout` IPC (`ipc.ts:308`) and `restoreBackup` keep the full check, so an apply/restore click during launch is refused instead of double-applying.
- Tests `gameLauncher.test.ts:828-923`: second launch during a pending hook → `already_running` (hook called once, no spawn, single `starting→running`), hook failure/throw reverts to `stopped` and retry succeeds, invalid args reverts with `['starting','stopped']`, missing install emits nothing, two concurrent launches → one hook call / one spawn. `wave2Integration.test.ts:133, 251` mirror the real `applyLoadout({forLaunch:true})` hook, so the launch-with-pending-mods and launch-abort paths exercise the new option for real.
- Note (not a defect): while the hook waits behind a busy mods queue (e.g. a long download), the launcher stays in `starting` and `stop()` answers "Game is still starting"; this matches the "wait" option in Addendum A.2 and resolves as soon as the queue settles.

---

## New regression-test credibility

All new tests assert observable outcomes (files on disk, `originals.json`, persisted `state.json` fields, emitted events, status transitions, exact warning objects) and fail against the pre-fix code paths I reproduced earlier; none mirror implementation internals or assert tautologies. Two small notes, neither blocking:
- `gameLauncher.test.ts:902` is titled "against a real slow applyLoadout hook" but uses an inline async stand-in, not `ModsService.applyLoadout`; the guard itself is genuinely exercised, and the real `ModsService` hook shape is covered by `wave2Integration.test.ts`.
- The download-guard tests (`modsService.test.ts:1607+`: declared-size cap, 20 s idle abort, 5 min overall abort with temp cleanup) close the coverage gap I noted in the first review; the older-payload snapshot residual (R1) and the zero-TPF empty-modlist residual (R2) are not covered.

## New issues noticed

None blocking. Only the residuals above: R1 (older-payload applied snapshot after a tool upgrade, P2), R2 (cosmetic empty `modlist.txt` bookkeeping), the `--password=` display echo nit, and the pre-existing startup-reconciliation probe-failure corner.

## Verdict

**All P1 and P2 findings are fixed and verified (0 P0, 0 open P1); only narrow, low-probability residuals remain (R1 is the one worth a follow-up ticket).**
