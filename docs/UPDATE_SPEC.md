# Auto-Updater Specification (own updater — no extra npm dependency)

The app checks for a newer release, downloads the matching Windows artifact with progress, verifies its
SHA-256, and lets the user install/restart. Default source: GitHub Releases of a configurable repo;
optional custom `latest.json` manifest URL. Signed installers/code signing remain out of scope (unsigned
binaries → SmartScreen warning on first run of each new version); integrity is enforced via SHA-256.

> **Version reset (1.0.0 line, current public release v1.1.1):** the
> 1.0.0 line is a fresh start after the 1.2 line. Because `1.0.x`/`1.1.x` sort **below** `1.2.7`, the in-app updater cannot downgrade an
> existing 1.2.7 install (it only offers newer versions). **One manual install of 1.0.x/1.1.x is required**
> for those installs; afterwards automatic updates work normally. The first public release was **v1.0.0**
> (which also equals the version number of an earlier internal 1.0.0 pre-release iteration: an existing old
> 1.0.0 install cannot auto-update to the public v1.0.0 either - it needs one manual installation).
> **v1.1.0** was published through `.github/workflows/release.yml` (tag `v*`, dry run by default via
> manual dispatch); 1.0.0 installs can update to 1.1.0 normally (`1.1.0` > `1.0.0`). **v1.1.1** is a
> hotfix release (GWToolbox 8.35 compatibility + bridge exit-crash fix) and updates normally from 1.0.0
> and 1.1.0 (`1.1.1` > `1.1.0` > `1.0.0`); **v1.1.1 was published on 2026-12-30** by the release
> workflow, which builds, attests and publishes `latest.json` and `SHA256SUMS.txt` from the pushed tag.

## 1. Config (`AppConfig.update`, new — defaults)

```json
{ "autoCheck": true, "feedUrl": "", "repo": "FreakItOut/GW-Reforged-Tool" }
```

- `autoCheck` boolean (default true): automatic check ~5 s after startup, **only when packaged**
  (`app.isPackaged`) or when custom `feedUrl` is set (dev/tests can exercise it). Failures are non-fatal
  (logged, status `error` visible in Settings only).
- `feedUrl` optional custom manifest URL (`http(s)`, localhost allowed for tests; trimmed; ≤ 500 chars; empty =
  use GitHub). Must parse as URL.
- `repo` GitHub `owner/name` (`^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`, ≤ 120 chars; empty allowed only when
  `feedUrl` non-empty? Keep default; reject malformed on config:update).
- Existing configs merge defaults. Changing `feedUrl`/`repo` resets a previous check result to
  `idle`/`lastCheckedAt:null` and re-checks on next auto/manual check.

## 2. Feeds

### 2.1 Custom manifest (`feedUrl` non-empty) — source `'custom'`
`GET feedUrl` (10 s timeout, `Accept: application/json`, UA `GW-Reforged-Tool/<version>`):
```json
{
  "version": "1.1.0",
  "notes": "Änderungen …",
  "publishedAt": "2026-12-25T12:00:00.000Z",
  "assets": {
    "installer": { "url": "https://…/GW-Reforged-Tool-1.1.0-x64.exe", "sizeBytes": 127211439, "sha256": "HEX64" },
    "portable":  { "url": "https://…/GW-Reforged-Tool-1.1.0-portable.exe", "sizeBytes": 114500000, "sha256": "HEX64" }
  }
}
```
- `url` may be relative → resolve against the manifest URL. `sha256` 64 hex (case-insensitive), required
  for an asset to be usable (else that asset is ignored; if none usable → state `error`, `no_checksum`).
- `sizeBytes` optional; used for progress total and max-size guard.

### 2.2 GitHub Releases (`feedUrl` empty) — source `'github'`
`GET https://api.github.com/repos/<repo>/releases/latest` (10 s timeout, UA, `Accept: application/vnd.github+json`).
- 404/403/network → state `error` with clear message (403 rate limit hint); no crash.
- `tag_name` stripped of leading `v` = latest version; `body` → notes; `published_at`.
- If an asset named **`latest.json`** exists → fetch it (same manifest schema as 2.1; URLs relative to the
  asset URL) and use its assets/notes (version must match/take manifest version if newer).
- Otherwise map release assets:
  - installer: asset name matches `*-x64.exe` (case-insensitive) and not `*.blockmap`;
  - portable: asset name matches `*portable*.exe`;
  - `sha256`: from GitHub asset `digest` (`"sha256:<64hex>"`) if present; otherwise `null` (→ asset not
    usable → state `error`, `no_checksum`). `sizeBytes` from `size`.
- Only assets with a valid `sha256` are considered. Choose the asset for this runtime kind (see §3).

## 3. Runtime kind & asset choice

`installKind`: `'portable'` if `process.env.PORTABLE_EXECUTABLE_DIR` is set (electron-builder portable) or
injected runtime info says so; else `'installer'` if `app.isPackaged`; else `'dev'` (unpackaged `electron .`).
- `portable` runtime prefers `portable` asset (fallback installer asset if no portable listed but still mark
  install kind portable? No: if no matching asset → asset null/canInstall false? Prefer: choose matching kind;
  if missing, choose the other kind and set canInstall accordingly: installer asset on portable runtime =
  canInstall false with hint "Installer manuell ausführen"). Simplify:
  - portable runtime: asset = portable if usable else installer (canInstall = asset.kind === 'portable';
    if asset.kind==='installer' → `canInstall:false`, manual hint).
  - installer runtime: asset = installer if usable (canInstall true) else portable (canInstall false).
  - dev: asset = installer ?? portable; canInstall false (`installKind:'dev'`).
- `UpdateStatus.installKind` = `'portable' | 'installer' | 'dev'`; `canInstall` true only when downloaded +
  verified and (kind portable→asset portable) or (kind installer→asset installer).

## 4. Version comparison & states

- Parse semver-ish `^v?(\d+)\.(\d+)\.(\d+)` (+ ignore suffix for compare; invalid → error `invalid_version`).
  Update available iff latest > current (`app.getVersion()` or injected currentVersion).
- `UpdateState` flow: `idle` → `checking` → `up_to_date` | `available` | `error`;
  `available` → `downloading` (progress) → `downloaded` | `error`; `downloaded` → `installing` → app quits
  (`install` returns `{ok:true}` before quit) | `error`. A new check resets download/downloadedPath.
- `UpdateStatus`: `{ state, currentVersion, latestVersion, notes, publishedAt, asset, download,
  downloadedPath, lastCheckedAt, error, source, canInstall, installKind }` (see contracts.ts).
- Errors are short English codes/messages (e.g. `network: …`, `http 404`, `no_release`, `no_checksum`,
  `invalid_version`, `download failed`, `checksum_mismatch`, `unsupported`). No stack traces/secrets.
- Single-flight: concurrent check/download/install calls return current status (or await in-flight);
  never two downloads. Changing feed/repo while downloading cancels/ignores stale result.

## 5. Download

- Destination: `join(app.getPath('userData'), 'updates', <sanitized fileName>)`; sanitize basename only,
  no path separators, replace unsafe chars, prefix fallback `update-<version>-<kind>.exe`; max file size
  512 MB (reject if `sizeBytes`/content-length exceeds). Write to `<name>.part`, stream chunks, update
  `download {receivedBytes,totalBytes,percent}` + emit `update:status` throttled (≥150 ms or ≥1% steps);
  compute SHA-256 while streaming; on complete compare (case-insensitive) → mismatch: delete `.part`,
  state `error` (`checksum_mismatch`), keep available asset. Success: atomic rename to final path, state
  `downloaded`, `canInstall` per §3, `downloadedPath`.
- HTTPS required except `http://localhost` / `http://127.0.0.1` (tests). Redirects are followed manually
  (max 5 hops); **every hop** must satisfy the same URL rule before it is requested (no HTTPS→remote-HTTP
  downgrade). 30 s connect/headers timeout, 60 s idle timeout; abort on error. Cleanup stale `*.part` /
  old downloads on startup/check — never while an install is in progress.

## 6. Install / restart

- `update:install`: requires state `downloaded`, file exists and still matches sha256; otherwise `{ok:false,error}`.
  An install token/feed epoch is checked after every await (`sha256File`, spawn readiness); a concurrent
  check, feed/repo change or `dispose()` cancels the install without spawning or overwriting state. Config
  changes during `installing` must not reset status or delete the updates directory.
  - kind `installer`: spawn downloaded installer **detached** (args `[]`; visible NSIS wizard; user confirms
    update) with cwd = its dir. Wait for the child's `spawn`/`error` event (short timeout); on async
    `error` set state `error`, `canInstall:false`, no quit, return `{ok:false,error}`. On success set state
    `installing`, schedule `app.quit()` (~400 ms) and return `{ok:true}`. Document: installer may restart
    the app itself/user reopens.
  - kind `portable`: spawn a detached, hidden helper that waits ~1.5 s and then starts the target via
    `Start-Process` **without shell interpolation of the path**. On Windows/Node 24 a directly detached
    `powershell.exe` exits without executing (`DETACHED_PROCESS`), so the detached child is the command
    interpreter (`ComSpec`/`cmd.exe`) with `windowsVerbatimArguments: true` and a **fixed** command line:
    `cmd /d /s /c start "" /b "<systemRoot>\System32\WindowsPowerShell\v1.0\powershell.exe | powershell.exe>" -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand <base64>`
    where the base64 UTF-16LE script sleeps 1500 ms, reads the target from the inherited env
    `GW_UPDATE_TARGET` (only non-empty, never in argv/script) and launches it via literal
    `System.Diagnostics.ProcessStartInfo` (`UseShellExecute = true`, `FileName = $target`,
    `WorkingDirectory = Split-Path -Parent $target`) — **not** `Start-Process -FilePath`, which treats
    `[`/`]` in paths as wildcards. This is robust for user-data paths containing spaces, `&`, `%`,
    parentheses and brackets (C0/C1 control chars/NUL rejected); Node's default `cmd.exe` argv quoting
    would corrupt embedded quotes and cmd re-parses metacharacters. Wait for helper `spawn`/`error` first (async error → state `error`, no quit); then state
    `installing`, `app.quit()` (~300 ms) and return `{ok:true}`. New portable launches after the old process
    exited (single-instance safe). Requires a Windows-only real integration test with paths containing
    spaces, `&` and `%`. Residual: if PowerShell is unavailable/blocked (unusual on supported Windows), the
    helper cannot start the new build after the old app has quit; the user reopens the downloaded portable.
  - kind `dev`: `{ok:false,error:'Updates cannot be installed in development mode'}`.
- Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`, with or without an
  extension) are never used as download filenames (fallback `update-<version>-<kind>.exe`).
- Threat model: SHA-256 protects against corrupted/tampered downloads from the feed; a same-user process that
  can replace the verified file in the local updates directory between hash check and execution is out of
  scope (local same-privilege attacker) and documented in code.
- All spawn inputs come from validated paths we downloaded ourselves; no shell interpolation of user strings
  beyond quoted file path (reject quotes/control chars in filename via sanitizer).
- Unit tests inject runtime info (`currentVersion`, `installKind`, `userDataPath`, fetch, spawn, quit) — no
  real network or process spawning in `tests/unit`.

## 7. Electron wiring

- New `src/main/services/updateService.ts` (injectable options: getConfig, getBootstrapConfig/current
  version, paths, fetchFn, spawnFn, quitFn, runtime {isPackaged, portableDir, userDataPath}, clock,
  emit, logger, appVersion). Registered in `src/main/ipc.ts`/`index.ts`.
- RPCs: `update:getStatus`, `update:check`, `update:download`, `update:install`; event `update:status`
  (broadcast to all windows; full UpdateStatus each time, progress throttled); `app:bootstrap` includes
  `updateStatus` (initial `idle`; auto check scheduled ~5 s after ready when eligible, see §1).
- `config:update` with `update` changes → updateService.onConfigChanged (reset status / reschedule auto
  check if autoCheck toggled). Config validation per §1; defaults merged for existing configs.
- Diagnostics: optional check id `updater` not required; skip to keep 10 checks stable.
- `game:restartWithCharacter` (new RPC, in gameLauncher/ipc): trims name (1–64 chars, reject control chars,
  empty → error). If game running (owned or external): request stop, wait until state `stopped` (poll/event;
  timeout 15 s → `{ok:false,error:'Could not stop the game'}`), then launch with
  `characterOverride: name` (existing launch path/build args: `-character "<name>"` appended unless already in
  args; auto-login as configured). If not running: start directly with override. Return `{ok:true,pid}` or
  error. Manual stop must not trigger crash auto-restart. Serialize with existing launch guard.
- Preload allowlists updated (`update:*` RPCs, `update:status` event, `game:restartWithCharacter`).

## 8. UI (frontend)

- Settings new section **„Updates“** (nav id `updates`): current version; auto-check toggle; GitHub repo
  input (owner/name); custom manifest URL input (optional, overrides repo); hint about unsigned/SmartScreen;
  button **„Jetzt prüfen“** (`update:check`, spinner while `checking`); status badge; if `available`: version,
  notes, asset kind/size, button **„Update herunterladen“** (`update:download`); while `downloading`: progress
  bar + %/bytes; if `downloaded`: button **„Update installieren & neu starten“** (installer label differs:
  „Installer starten & App beenden“) enabled only when `canInstall`; disabled/hint otherwise (`dev` →
  „Nur in der installierten/portablen Version“; installer-asset-on-portable → manual hint); errors inline.
  Save config fields via `config:update` update subtree; debounce; avoid stale overwrites.
- Kompass character switch for bridge provider: replace info-only hint with buttons **„Wechseln“** for each
  non-current character → ConfirmDialog („Spiel wird beendet und mit <Name> neu gestartet. Nicht gespeicherten
  Fortschritt beachten.“; if `!config.game.autoLogin` add hint that login may be required) → on confirm call
  `game:restartWithCharacter({characterName})`; toast result/error; reset busy state.
- Chat card: already rendered when capability `chat` present — no new UI needed; ensure effects chips show
  remaining time when `remainingMs` non-null (e.g. `2,3 s`), metrics card shows ping/Hz when non-null.
- Demo bridge (`demoBridge.ts`): add `updateStatus` demo state (e.g. available 1.1.0) for browser preview and
  handle `update:*`/`game:restartWithCharacter` in demo; Electron uses real service.
- i18n DE/EN mirrored for all new strings; tests in `tests/ui` for update state rendering/provider-switch
  helper if pure.

## 9. Devops / release integration

- `scripts/make-update-manifest.mjs`: after packaging, read `package.json` version, `release/*`
  artifacts and hashes, optional `--notes-file`, emit `release/latest.json` matching §2.1 manifest schema
  with absolute URLs under `https://github.com/<repo>/releases/download/v<version>/`. `--check` validates
  the manifest against the files on disk.
- `scripts/release-notes.mjs`: extracts the `## [<version>]` section from `CHANGELOG.md`, writes the
  ASCII-only notes for `latest.json` (`--ascii-out`) and a bilingual GitHub release body with download
  table, sizes and SHA-256 (`--body-out`).
- `scripts/make-checksums.mjs`: writes a sorted `SHA256SUMS.txt` (`<hex>  <filename>`, lowercase hex,
  two spaces) for the release assets.
- `.github/workflows/release.yml`: triggered by `push` tags `v*` or manually via `workflow_dispatch`
  (`tag` optional, `dry_run` default **true**). It runs typecheck, tests, build, both electron-builder
  targets, full `verify-package.mjs`, generates `latest.json` + `SHA256SUMS.txt`, attests build
  provenance and uploads workflow artifacts. Only a real tag push (or `dry_run=false`) creates the
  GitHub release with installer, portable, blockmap, `latest.json` and `SHA256SUMS.txt` (plus optional
  `SHA256SUMS.txt.minisig`).
- Optional minisign signing: if the repository secret `MINISIGN_SECRET_KEY` is configured and
  `minisign` is available on the runner, `SHA256SUMS.txt.minisig` is produced; otherwise the step is
  skipped without failing.
- `docs/DEVOPS.md` documents commands, hashes and platform caveats; the v1.0.0 release itself was built
  and published manually before `release.yml` existed (see the final DEVOPS sections).

## 10. Beta/test channel and update package format

- **Beta/test channel without code changes:** set `update.feedUrl` (Settings → Updates → custom
  manifest URL) to a prerelease `latest.json` (e.g. from a GitHub pre-release or a separate URL). The
  updater downloads and verifies it exactly like the stable feed; leave the field empty to return to
  GitHub Releases of `FreakItOut/GW-Reforged-Tool`.
- **Full-package downloads only:** every update is a complete installer or portable executable download
  whose SHA-256 is verified against `latest.json`. There is no delta/blockmap patching. The
  `*.blockmap` file is emitted by electron-builder for tooling/metadata and is included in
  `SHA256SUMS.txt`, but the updater never uses it to patch files.
- **v1.1.0** was the first release produced by `.github/workflows/release.yml` (triggered by a `v*` tag
  push or manually with `dry_run=false`). **v1.1.1** (hotfix, 2026-12-30) was published through the same
  workflow. The workflow builds installer + portable, runs the full
  `verify-package.mjs`, generates `latest.json` and `SHA256SUMS.txt`, attests build provenance and
  publishes the release assets.
- **v1.1.0 comfort features:** automatic background check repeats every 24 h while the app runs; tray
  hint „Update verfügbar: vX.Y.Z“ navigates to Settings → Updates; `update.installOnQuit` (default
  false) installs a downloaded, verified update on quit.
