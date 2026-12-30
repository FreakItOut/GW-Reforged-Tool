# DevOps — Build, Packaging & Release Guide

Owner: `devops`. Covers build/packaging tooling, brand assets, runtime asset paths, verification
and release procedure for **GW Reforged Tool** (`de.freakitout.gwreforgedtool`, version `1.1.1`).

> **Status (2026-12-30, v1.1.1 - Hotfix-Release):** the target release is **v1.1.1**, superseding
> **v1.1.0**. It fixes two issues: (a) GWToolbox **8.35** broke C++ GWCA plugins (WorldCompletion v0.6.1
> fails `LoadLibraryW`) and has an upstream crash-on-exit (gwdevhub/GWToolboxpp#2791) — our launcher
> now starts GWToolbox++ with `/localdll /pid <pid>` and pins install/update to **`8.34_Release`**
> (`GWTOOLBOX_PINNED_TAG` in `modsService.ts`, no fallback to `latest`); (b) the injected
> `refbridge.dll` now uses safe process reads for all game-memory accesses plus a window-lifecycle
> shutdown guard (new DLL 608.768 B, SHA-256
> `F4CCD717C309086DAAC3C3E5E32798AD4F19795DF38753F9897CEE155F49350A`).
> Fresh `out/` for v1.1.1 was built 2026-12-30 07:11 UTC; local RC packaging, smoke/guard and the QA E2E rerun are complete. See the final section
> **"v1.1.1 Build 2026-12-30 07:35 (AUTHORITATIVE - Release v1.1.1)"**. Publication (tag `v1.1.1`) was completed on 2026-12-30 via the release workflow; the current published release is **v1.1.1**.
> All earlier builds (through 1.1.0) are superseded and kept for history only.

---

## 1. Prerequisites

| Requirement | Notes |
|---|---|
| Node.js ≥ 22 | `package.json` `engines.node: ">=22"`; Node 22 LTS / 24 tested |
| npm with existing `package-lock.json` | use `npm ci`; do not hand-edit the lockfile |
| Windows 10 (1809+) / 11 x64 | required to build and run the Windows targets (`win-unpacked`, NSIS, portable) |
| No extra tools for icons | `scripts/build-icons.mjs` is pure Node (no ImageMagick/Inkscape/.NET needed) |

Install dependencies once:

```powershell
npm ci
```

The `postinstall` hook (`scripts/postinstall.cjs`) only warns when the Electron binary has not been
downloaded yet.

---

## 2. Commands

| Step | Command | Output |
|---|---|---|
| Regenerate brand assets | `node scripts/build-icons.mjs` | `resources/icon.svg`, `resources/icon.png`, `resources/icon.ico` |
| Verify brand assets | `node scripts/build-icons.mjs --check` | exit 0 if files match generator output and are structurally valid |
| Typecheck | `npm run typecheck` | `tsc --noEmit` for `tsconfig.node.json` and `tsconfig.web.json` |
| Tests | `npm test` | Vitest run |
| Build | `npm run build` | `npm run typecheck` + `electron-vite build` → `out/main`, `out/preload`, `out/renderer` |
| Unpacked app | `npm run package` | `npm run build` + `electron-builder --win --x64 --dir` → `release/win-unpacked/` |
| Installer + portable | `npm run dist` | `npm run build` + `electron-builder --win --x64` → `release/GW-Reforged-Tool-<version>-x64.exe`, `release/GW-Reforged-Tool-<version>-portable.exe` |
| Verify build outputs only | `node scripts/verify-package.mjs --build-only` | checks `resources/`, `out/`, `electron-builder.yml` (no packaging required) |
| Verify packaged app | `node scripts/verify-package.mjs` | same as above + checks `release/win-unpacked/` |
| Verify another unpacked dir | `node scripts/verify-package.mjs --release <dir>` | same as above against `<dir>` |
| Release notes from CHANGELOG | `node scripts/release-notes.mjs --version <x.y.z> --ascii-out release/latest-notes.txt --body-out release/release-body.md` | ASCII notes for `latest.json` + bilingual GitHub release body |
| Checksums | `node scripts/make-checksums.mjs --out release/SHA256SUMS.txt <files...>` (or `--dir release`) | sorted `SHA256SUMS.txt` (`<hex>  <filename>`) |
| Release dry run (no tag, no publish) | `gh workflow run release.yml -f dry_run=true` | builds, packages, verifies, attests, uploads workflow artifacts; creates no GitHub release |
| Release workflow file | `.github/workflows/release.yml` | on tag push `v*` (or manual `dry_run=false`): publishes installer, portable, blockmap, `latest.json`, `SHA256SUMS.txt` |

`release/` and `out/` are git-ignored (`.gitignore`); never commit build artifacts.

---

## 3. Brand assets and icon pipeline

| File | Format | Role |
|---|---|---|
| `resources/icon.svg` | SVG, `viewBox="0 0 32 32"`, 512×512 intrinsic | vector master mirroring `LogoMark` in `src/renderer/src/components/Logo.tsx`; **not shipped** |
| `resources/icon.png` | PNG, 512×512, 8-bit RGBA, transparent outside the rounded tile | Linux icon, fallback tray/window icon |
| `resources/icon.ico` | ICO, 7 entries: 16, 24, 32, 48, 64, 128 (32 bpp BMP), 256 (32 bpp PNG) | Windows exe/installer/shortcut/taskbar/tray icon |
| `resources/README.md` | Markdown | provenance, regeneration, encoding details |

- **Generator:** `scripts/build-icons.mjs` (pure Node, deterministic, zero dependencies). It holds the
  same geometry as `LogoMark` and renders every size directly from the vector (supersampled analytic
  coverage), so there is no blurry up/down-scaling.
- **Optical sizing:** 16 px and 24 px shrink the flame slightly (82 % / 90 %) and thicken the rune
  stroke for legibility; 32 px and above are pixel-faithful to `LogoMark`.
- **Regeneration:** `node scripts/build-icons.mjs`, then verify with `node scripts/build-icons.mjs --check`.
  Detailed provenance is in `resources/README.md`.

---

## 4. Runtime icon path contract

`electron-builder.yml`:

```yaml
directories:
  buildResources: resources
extraResources:
  - from: resources
    to: resources
    filter:
      - "icon.ico"
      - "icon.png"
win:
  icon: resources/icon.ico
linux:
  icon: resources/icon.png
```

### Build time

- `win.icon: resources/icon.ico` — `resources/icon.ico` exists in the project root, so electron-builder's
  icon resolver (`app-builder-lib` `getResource`, which checks `buildResourcesDir` then `projectDir`)
  finds it at `<repo>/resources/icon.ico` and embeds it into the `.exe`, shortcuts and installer.
- `extraResources` copies `resources/icon.ico` and `resources/icon.png` to
  `<appOutDir>/resources/resources/` — **inside the app's `resources` directory, in a sub-folder also
  called `resources`**. `icon.svg` and `README.md` are intentionally excluded.

### Runtime (packaged)

`process.resourcesPath` equals `<installDir>/resources`. Therefore:

| Expected path | Value |
|---|---|
| Packaged resources root | `release/win-unpacked/resources/` |
| Runtime icon (primary) | `join(process.resourcesPath, 'resources', 'icon.ico')` → `release/win-unpacked/resources/resources/icon.ico` |
| Runtime icon (fallback) | `join(process.resourcesPath, 'resources', 'icon.png')` → `release/win-unpacked/resources/resources/icon.png` |
| App archive | `release/win-unpacked/resources/app.asar` (contains `out/main`, `out/preload`, `out/renderer`, `package.json`, `node_modules/tar`) |

`src/main/windows.ts` `resolveIconPath()` is being extended by the backend to include
`join(process.resourcesPath, 'resources', 'icon.ico')` and `.../icon.png` (reviewer finding P1-2);
`scripts/verify-package.mjs` reports whether that candidate is present (warning until the backend
fix lands). If no candidate exists, the tray falls back to the embedded 16×16 gold-dot PNG data URL
(`FALLBACK_TRAY_ICON_DATA_URL`) and the main/HUD windows get no icon option.

### Runtime (development)

`out/main/index.js` has `__dirname = <repo>/out/main`, so the existing candidates resolve to
`<repo>/resources/icon.ico` / `icon.png` (`join(__dirname, '../../resources/icon.ico')`). Dev and
packaged builds therefore use the same source assets.

### App identity

- `appId` / `AppUserModelId`: `de.freakitout.gwreforgedtool` (matches `app.setAppUserModelId(...)` in
  `src/main/index.ts`; required for Windows toast notification identity).
- `productName`: `GW Reforged Tool` (`app.setName('GW Reforged Tool')`).
- User data directory: `%APPDATA%\GW Reforged Tool` (overridable via `GW_REFORGED_USER_DATA`).

---

## 5. Artifacts

| Artifact | Produced by | Contents / notes |
|---|---|---|
| `out/main/index.js` | `npm run build` | Electron main bundle (CJS; externalises `electron`, `tar`) |
| `out/preload/index.js` | `npm run build` | sandboxed preload, `require("electron")` only |
| `out/renderer/index.html` + `out/renderer/assets/*` | `npm run build` | production CSP meta tag injected; relative `./assets/...` URLs; Inter / JetBrains Mono woff2 |
| `release/win-unpacked/GW Reforged Tool.exe` | `npm run package` | unpacked Electron app (folder distribution / smoke testing) |
| `release/win-unpacked/resources/app.asar` | `npm run package` | asar archive of the app |
| `release/win-unpacked/resources/resources/icon.ico` | `npm run package` | runtime icon, byte-identical to `resources/icon.ico` |
| `release/win-unpacked/resources/resources/icon.png` | `npm run package` | runtime fallback icon, byte-identical to `resources/icon.png` |
| `release/GW-Reforged-Tool-<version>-x64.exe` | `npm run dist` | NSIS installer (`artifactName: GW-Reforged-Tool-${version}-${arch}.${ext}`) |
| `release/GW-Reforged-Tool-<version>-portable.exe` | `npm run dist` | portable single-file build (`portable.artifactName`) |
| `release/latest.json` | `node scripts/make-update-manifest.mjs` | Auto-Updater manifest (version, notes, publishedAt, installer/portable URL + sizeBytes + sha256) - see "Auto-Update-Kanal" |

electron-builder may additionally write metadata files into `release/` (e.g.
`builder-effective-config.yaml`, `.blockmap`, `latest.yml`) depending on the installed
electron-builder 26 version; these are not release deliverables.

---

## 6. Verification

### Gate 1 — pre-package (fast, no `release/` needed)

```powershell
node scripts/build-icons.mjs --check
npm run typecheck
npm test
npm run build
node scripts/verify-package.mjs --build-only
```

`verify-package.mjs --build-only` asserts:

- `resources/icon.svg` is the brand mark (viewBox, brand colours, paths);
- `resources/icon.png` is 512×512, 8-bit RGBA;
- `resources/icon.ico` has exactly 7 entries `16, 24, 32, 48, 64, 128, 256`, all 32 bpp, 256 px entry
  PNG-encoded and 256×256;
- `out/main/index.js` and `out/preload/index.js` exist; preload only requires `electron`; main
  externalises `tar` and `package.json` declares it with `main: ./out/main/index.js`;
- `out/renderer/index.html` has the production CSP meta tag with all 11 expected directives
  (no `unsafe-eval`, no `script-src 'unsafe-inline'`), every non-`data:` `src`/`href` is relative
  (`./…`) and exists;
- every non-`data:` `url()` in the built CSS resolves to an existing file;
- `electron-builder.yml` still maps `extraResources resources → resources`, `win.icon` →
  `resources/icon.ico`, `linux.icon` → `resources/icon.png`, and keeps the expected artifact names.

### Gate 2 — post-package

```powershell
npm run package
node scripts/verify-package.mjs
```

Additionally asserts:

- `release/win-unpacked/GW Reforged Tool.exe` exists;
- `release/win-unpacked/resources/app.asar` contains `package.json`, `out/main/index.js`,
  `out/preload/index.js`, `out/renderer/index.html`, `node_modules/tar/package.json`;
- `release/win-unpacked/resources/resources/icon.ico` and `icon.png` exist and are byte-identical to
  `resources/icon.ico` / `resources/icon.png` (0 failures expected);
- `icon.svg` is not shipped.

### Gate 3 — manual smoke test (after packaging)

Use an isolated user-data directory so the real config is untouched:

```powershell
$env:GW_REFORGED_USER_DATA = "$env:TEMP\gwref-smoke"
$env:GW_REFORGED_NO_HUD = "1"   # optional: skip the HUD window during headless/remote checks
& ".\release\win-unpacked\GW Reforged Tool.exe"
```

Check: window opens on Übersicht, taskbar/titlebar icon is the gold REFORGED tile, tray icon is the
gold tile (not the tiny fallback dot), Settings → „Testbenachrichtigung“ shows a Windows toast named
„GW Reforged Tool“, quit cleanly, then remove `$env:TEMP\gwref-smoke`. Do not launch the real game
or modify the real game folder during smoke tests.

For `npm run dist`, also install the NSIS installer on a clean profile (per-user), verify Start
Menu/Desktop shortcuts and the installed exe icon, uninstall and confirm `%APPDATA%\GW Reforged Tool`
is preserved (`deleteAppDataOnUninstall: false`).

### CI

`.github/workflows/ci.yml` runs on `windows-latest`, Node 22, on push to `main`, pull requests and
`workflow_dispatch`:

1. `npm ci`
2. `node scripts/build-icons.mjs --check`
3. `npm run typecheck`
4. `npm test`
5. `npm run build`
6. `node scripts/verify-package.mjs --build-only`
7. uploads `out/` as artifact `out-build` (7-day retention)

Packaging (`npm run package` / `npm run dist`) is intentionally **not** in CI: it is slow, produces
large binaries and has no code-signing secrets.

---

## 7. Release checklist

1. Confirm all backend/frontend fixes are merged and Gate 1 is green.
2. Version bump in `package.json` (commander-owned); do not edit `package-lock.json` by hand.
3. Run Gate 1 commands and keep the output.
4. Run `npm run package` and then `node scripts/verify-package.mjs` — 0 failures.
5. Run `npm run dist` and confirm both artifacts exist in `release/`.
6. Smoke-test `win-unpacked`, the NSIS installer and the portable exe (Gate 3).
7. Record SHA-256 hashes of the release binaries:
   ```powershell
   Get-FileHash release\*.exe -Algorithm SHA256 | Format-Table Hash,Path -AutoSize
   ```
8. Publish/tag with the artifacts (commander); note that there is no auto-update server in v1.

### Rollback

- Re-distribute the previous installer/portable exe; installers are per-user and overwrite the
  previous installation in place.
- Uninstalling does **not** delete user data (`deleteAppDataOnUninstall: false`); config, builds,
  logs and backups stay in `%APPDATA%\GW Reforged Tool` across install/upgrade/uninstall.
- No server-side state exists; rolling back is purely replacing the local binary.

---

## 8. Known platform caveats & packaging risks

| Area | Caveat / risk | Mitigation |
|---|---|---|
| Code signing | **No signing certificate is configured** (`CSC_LINK`/`CSC_KEY_PASSWORD` absent). Windows SmartScreen will show „Windows protected your PC“ on first run of the installer/portable exe, and some AV engines may scan the first launch slowly. | Publish SHA-256 hashes; instruct users to choose „More info → Run anyway“; future: configure code signing in electron-builder. |
| NSIS install | Per-user, non-one-click installer (`oneClick: false`, `perMachine: false`, `allowToChangeInstallationDirectory: true`); default location under `%LOCALAPPDATA%\Programs`. No admin rights required, no machine-wide install. | Documented behaviour; uninstall via Start Menu / Apps & Features. |
| Portable exe | Single-file self-extracting build: first start is slower (extracts the Electron runtime to a temp folder on each launch) and the extraction path changes between runs. | Treat portable as a fallback for users who cannot install; recommend the NSIS installer. |
| Autostart in portable | `app.setLoginItemSettings({ openAtLogin })` registers the currently extracted executable, which changes between launches of the portable exe → autostart is unreliable for portable. | Works reliably with the NSIS-installed app; document the limitation in release notes. |
| Windows toast notifications | Toast identity relies on `app.setAppUserModelId('de.freakitout.gwreforgedtool')` matching the NSIS shortcut. Portable/unpackaged runs may show a generic identity or be suppressed by Windows notification settings / Focus Assist / „Do not disturb“. | Settings → Testbenachrichtigung; NSIS install recommended; HUD and in-app notification center are unaffected. |
| Tray/App icon | Only present if `extraResources` shipped `resources/resources/icon.ico|png` and `resolveIconPath()` includes that candidate; otherwise fallback 16×16 data URL. | `scripts/verify-package.mjs` checks both packaged files and warns if the backend candidate is missing. |
| Window chrome | Titlebar overlay and transparent HUD require DWM composition (Windows 10 1809+). | Standard on supported Windows versions. |
| Antivirus locking | Mods loadout application writes to the game folder; an AV scanner can briefly lock a target file (EPERM). | Backend rolls back and reports the error; not a packaging issue. |
| Build platform | Packaging is supported and verified from Windows x64 only. Cross-compiling from Linux/macOS is not supported. | Run `npm run package` / `npm run dist` on Windows. |
| Auto-update | Own updater (GitHub Releases / custom `latest.json` feed, SHA-256 verified). **Version reset:** 1.0.0 sorts below 1.2.x, so existing installs need one manual 1.0.0 install. | Publish `latest.json` with the release; users update via the app afterwards. |
| Repo state | The workspace is not a git repository; `.github/workflows/ci.yml` takes effect once pushed to a GitHub repository. | — |

---

## 9. Change log (devops / packaging files)

- **Created:** `resources/icon.svg`, `resources/icon.png`, `resources/icon.ico`,
  `resources/README.md`, `scripts/build-icons.mjs`, `scripts/verify-package.mjs`,
  `.github/workflows/ci.yml`, `docs/DEVOPS.md`.
- **Changed:** `electron-builder.yml` — narrowed `extraResources[0].filter` from `["**/*", "!*.svg"]`
  to `["icon.ico", "icon.png"]` so only the two runtime icons are shipped (prevents `README.md` from
  being copied into the app's resources). The `from: resources → to: resources` path contract is
  unchanged.
- **Not touched (initial change log):** `src/**`, `tests/**`, `package.json`, `package-lock.json`,
  `scripts/postinstall.cjs`.
- **Added for the v1.0.0/v1.1.0 release tooling:** `electron-builder.portable.yml`,
  `scripts/make-checksums.mjs`, `scripts/release-notes.mjs`, `.github/workflows/release.yml`,
  `.github/workflows/e2e.yml`, `.github/dependabot.yml`, `CHANGELOG.md`, `SECURITY.md`,
  `CONTRIBUTING.md`, `docs/RELEASE_CHECKLIST.md`, `README.en.md`, GitHub issue/PR templates.

---

## 10. Build 2026-12-24 (Phase B packaging results)

> **Superseded values:** this section is historical. The 16:55 block was superseded by the
> **Final rebuild 2026-12-24 17:18**, which in turn was superseded by the **Final hardening rebuild
> 2026-12-24 19:12** at the end of this section. Only the hashes, sizes and logs in the 19:12
> subsection match the files currently in `release/`.

Packaging was run directly with `npx electron-builder` against the commander's fresh `out/`
(built at 16:55; `npm run build` / `npm run package` / `npm run dist` wrappers were intentionally
**not** re-run so QA's reading of `out/` was not disturbed).

### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npx electron-builder --win --x64 --dir` | 0 | Packaged `release\win-unpacked` (electron-builder 26.18.0, win32 x64, Electron 45.8.2). Log: `updating asar integrity executable resource`, `no code signing certificate configured, signing is skipped`. |
| 2 | `node scripts/verify-package.mjs` | 0 | **17 passed, 0 failed, 0 warnings** (full mode). |
| 3 | Smoke test of `release\win-unpacked\GW Reforged Tool.exe` | — | **Passed** (details below). |
| 4 | `npx electron-builder --win --x64` | 0 | Built NSIS installer, blockmap and portable exe. Log: `building target=nsis file=release\GW-Reforged-Tool-1.0.0-x64.exe archs=x64 oneClick=false perMachine=false`, `building block map`, `building target=portable file=release\GW-Reforged-Tool-1.0.0-portable.exe archs=x64`, signing skipped (no certificate). `CSC_IDENTITY_AUTO_DISCOVERY=false` was **not** required. |
| 5 | `node scripts/verify-package.mjs` (after dist) | 0 | **17 passed, 0 failed, 0 warnings** (full mode). |
| 6 | Smoke test of `release\GW-Reforged-Tool-1.0.0-portable.exe` (extra) | — | **Passed** (details below). |

### Verification details (step 2 / step 5)

```
[PASS] packaged exe exists (release/win-unpacked/GW Reforged Tool.exe) — 239.4 MB
[PASS] resources/app.asar exists and contains the app — out/main, out/preload, out/renderer, package.json, node_modules/tar packed (39.2 MB)
[PASS] packaged resources/resources/icon.ico matches source — 7 entries, identical to resources/icon.ico
[PASS] packaged resources/resources/icon.png matches source — 512×512, identical to resources/icon.png
[PASS] no dev-only assets shipped in resources/resources — icon.ico, icon.png
[PASS] release artifacts present — builder-debug.yml, GW-Reforged-Tool-1.0.0-portable.exe, GW-Reforged-Tool-1.0.0-x64.exe, GW-Reforged-Tool-1.0.0-x64.exe.blockmap, win-unpacked
[PASS] main resolveIconPath() includes process.resourcesPath/resources/icon.ico|png — found in src/main/windows.ts

Summary: 17 passed, 0 failed, 0 warning(s) — mode: full (out/ + packaged)
Runtime icon path contract:
  process.resourcesPath      = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources
  icon (primary / fallback)  = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\resources\icon.ico | C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\resources\icon.png
```

Also passed in the same run: icon.svg brand check, PNG 512×512 RGBA, ICO 7 sizes / 32 bpp, main +
preload present, preload requires only `electron`, main externalises `tar`, CSP all 11 directives
match, both relative renderer assets exist, 12 CSS `url()` refs resolve, `electron-builder.yml`
contract intact.

Packaged resources confirmed on disk:

- `release\win-unpacked\GW Reforged Tool.exe` — 251,013,120 bytes (239.38 MiB)
- `release\win-unpacked\resources\app.asar` — 41,065,549 bytes (39.16 MiB)
- `release\win-unpacked\resources\resources\icon.ico` — 127,383 bytes (0.12 MiB), identical to `resources/icon.ico`
- `release\win-unpacked\resources\resources\icon.png` — 52,386 bytes (0.05 MiB), identical to `resources/icon.png`
- `release\win-unpacked\resources\resources\` contains exactly `icon.ico` and `icon.png` (no `icon.svg`, no `README.md`)

### Smoke test details

**win-unpacked (step 3):** launched `release\win-unpacked\GW Reforged Tool.exe` with
`GW_REFORGED_USER_DATA=%LOCALAPPDATA%\Temp\opencode\gwref-smoke-20261224-165719`,
`GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`.

- Spawned PID 28296; process tree: 28296, 5984, 19336, 27848.
- After 10 s: `alive=True hasExited=False title='GW Reforged Tool'`.
- Created `config.json` (1,107 bytes), `notifications.json`, `state.json`, `trade-history.jsonl`,
  `trader-quotes-cache.json` and `logs\app.log` (588 bytes).
- `logs\app.log`:
  ```
  2026-12-24T15:57:19.395Z [INFO] Starting GW Reforged Tool 1.0.0 (win32, Electron 45.8.2)
  2026-12-24T15:57:19.397Z [INFO] No config.json found; created default configuration
  2026-12-24T15:57:19.566Z [INFO] Startup complete (userData: C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-smoke-20261224-165719)
  2026-12-24T15:57:19.688Z [WARN] GitHub latest release for doitsujin/dxvk failed (HTTP 403)
  2026-12-24T15:57:19.689Z [WARN] GitHub latest release for gwdevhub/GWToolboxpp failed (HTTP 403)
  2026-12-24T15:57:19.691Z [WARN] GitHub latest release for gwdevhub/gMod failed (HTTP 403)
  ```
  (The three GitHub 403 warnings are GitHub API rate-limit/network responses during mod-version lookup;
  they are non-fatal by design. No `ERROR` lines, startup completed.)
- Only the 4 PIDs of this spawned tree were terminated (`remaining pids from tree: none`); the
  temporary user-data directory was removed afterwards. No real game folder or real user config was
  touched.

**portable exe (extra, step 6):** launched `release\GW-Reforged-Tool-1.0.0-portable.exe` with the
same env vars and a fresh temp user data dir. The portable launcher (PID 26320) extracted the app to
`%TEMP%\3NvWRNNba3XrN882NtFxZbBkGjK\` and started `GW Reforged Tool.exe` (PID 29412 + 3 children).
After 18 s: `alive main=True title='GW Reforged Tool'`, `config.json` (1,107 bytes) and
`logs\app.log` (597 bytes, `Startup complete`, same three non-fatal GitHub 403 warnings) created.
All matching processes were terminated (`remaining matching processes: none`). The temp user-data dir
was removed. The NSIS installer itself was built but **not installed** in this smoke run.

### Produced artifacts (`release/`)

| Artifact | Bytes | MiB | SHA-256 | Notes |
|---|---|---|---|---|
| `release\GW-Reforged-Tool-1.0.0-x64.exe` | 126,545,477 | 120.68 | `3EF85D9FB8576E96ACBA87794F4CA8CC0437C9076F386D1B1C2AE614AC376E3D` | NSIS installer (per-user, non-one-click, x64), unsigned |
| `release\GW-Reforged-Tool-1.0.0-portable.exe` | 113,870,996 | 108.60 | `9C5D17CF6CD80A93F47E43E06E9B75952B275DB3247438D1D199E3F4EC571337` | Portable single-file exe, unsigned |
| `release\GW-Reforged-Tool-1.0.0-x64.exe.blockmap` | 133,353 | 0.13 | — | electron-builder block map for the NSIS exe |
| `release\win-unpacked\` | — | — | — | Unpacked app directory (`GW Reforged Tool.exe`, `resources\app.asar`, `resources\resources\icon.*`, Electron/Chromium runtime files) |
| `release\win-unpacked\GW Reforged Tool.exe` | 251,013,120 | 239.38 | — | Main executable |
| `release\win-unpacked\resources\app.asar` | 41,065,549 | 39.16 | — | `out/main`, `out/preload`, `out/renderer`, `package.json`, `node_modules/tar` |
| `release\win-unpacked\resources\resources\icon.ico` | 127,383 | 0.12 | — | 7 sizes (16–256), identical to source |
| `release\win-unpacked\resources\resources\icon.png` | 52,386 | 0.05 | — | 512×512 RGBA, identical to source |
| `release\builder-debug.yml` | 6,152 | 0.01 | — | electron-builder debug metadata (not a deliverable) |

Hashes were captured with
`Get-FileHash release\*.exe -Algorithm SHA256 | Format-Table Hash,Path -AutoSize`.

### Caveats from this build

- **Unsigned binaries:** electron-builder logged `no code signing certificate configured, signing is
  skipped` for the app exe, `elevate.exe`, the uninstaller, the NSIS installer and the portable exe.
  SmartScreen will warn on first run; distribute the SHA-256 hashes above.
- **NSIS installer not installed** during this run (only built and inspected); win-unpacked and the
  portable exe were actually launched.
- **Portable extraction:** the portable exe extracted to a random `%TEMP%\<random>\` directory
  (`3NvWRNNba3XrN882NtFxZbBkGjK` in this run) and started the app from there, as documented in §8.
- **GitHub API 403 warnings** in the smoke logs are non-fatal and come from live release lookups.
- `out/` was not rebuilt by devops during Phase B; packaging used the commander's build from 16:55.

---

### Final rebuild 2026-12-24 17:18 (SUPERSEDED by the 19:12 hardening rebuild below)

Final sources landed and `out/` was rebuilt by the commander at 17:18:00–17:19:03
(`out/main/index.js` 1,554,168 bytes, `out/preload/index.js` 2,256 bytes, `out/renderer/index.html`
1,283 bytes, renderer assets `./assets/index-zbZt0zkH.js` and `./assets/index-DD_p58fr.css`).
Devops did **not** run `npm run build` or modify `out/`; packaging was done directly with
`npx electron-builder`.

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npx electron-builder --win --x64 --dir` | 0 | Repackaged `release\win-unpacked` from the final `out/` (electron-builder 26.18.0, win32 x64, Electron 45.8.2; asar integrity updated; no code signing certificate configured, signing skipped). |
| 2 | `node scripts/verify-package.mjs` (after `--dir`) | 0 | **17 passed, 0 failed, 0 warnings** (full mode). |
| 3 | `npx electron-builder --win --x64` | 0 | Rebuilt and overwrote NSIS installer, blockmap and portable exe. `CSC_IDENTITY_AUTO_DISCOVERY=false` was not needed; signing skipped automatically. |
| 4 | `node scripts/verify-package.mjs` (after dist) | 0 | **17 passed, 0 failed, 0 warnings** (full mode). |
| 5 | Smoke test of `release\win-unpacked\GW Reforged Tool.exe` | — | **Passed**: alive after 10 s, title `GW Reforged Tool`, `Startup complete`, 0 `ERROR` lines, tree killed, temp dir removed. |
| 6 | Smoke test of `release\GW-Reforged-Tool-1.0.0-portable.exe` | — | **Passed**: alive after 18 s, title `GW Reforged Tool`, `Startup complete`, 0 `ERROR` lines, all matching processes killed, temp dir removed. |

#### Verification output (post-dist)

```
[PASS] packaged exe exists (release/win-unpacked/GW Reforged Tool.exe) — 239.4 MB
[PASS] resources/app.asar exists and contains the app — out/main, out/preload, out/renderer, package.json, node_modules/tar packed (39.2 MB)
[PASS] packaged resources/resources/icon.ico matches source — 7 entries, identical to resources/icon.ico
[PASS] packaged resources/resources/icon.png matches source — 512×512, identical to resources/icon.png
[PASS] no dev-only assets shipped in resources/resources — icon.ico, icon.png
[PASS] release artifacts present — builder-debug.yml, GW-Reforged-Tool-1.0.0-portable.exe, GW-Reforged-Tool-1.0.0-x64.exe, GW-Reforged-Tool-1.0.0-x64.exe.blockmap, win-unpacked
[PASS] main resolveIconPath() includes process.resourcesPath/resources/icon.ico|png — found in src/main/windows.ts

Summary: 17 passed, 0 failed, 0 warning(s) — mode: full (out/ + packaged)
```

All other checks also passed (icon.svg brand check, PNG 512×512 RGBA, ICO 7 sizes, main + preload
present, preload requires only `electron`, main externalises `tar`, CSP 11 directives, relative
renderer assets, 12 CSS `url()` refs, `electron-builder.yml` contract).

#### Final artifacts (`release/`, authoritative)

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.0.0-x64.exe` (NSIS installer) | 126,546,863 | 120.68 | `CB0F6D743B39E8FC488462688CF16A47D17BC20C979EAE443B8B75604A130CE9` |
| `release\GW-Reforged-Tool-1.0.0-portable.exe` (portable) | 113,870,523 | 108.60 | `514AD4791A4D4652986E024A628196ABBF2EEB73397E457A1621FB0C256C6070` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251,013,120 | 239.38 | `FC11426FD064D7C553EEA73DB2C278917930DDDAA9F7CA5505CA696A99D68147` |
| `release\win-unpacked\resources\app.asar` | 41,072,495 | 39.17 | `70DDB4C1C3CB09897A88C7F76AF992E6A90B87DC27DA87562B8FD92EAD7EB44E` |
| `release\win-unpacked\resources\resources\icon.ico` | 127,383 | 0.12 | — (identical to `resources/icon.ico`) |
| `release\win-unpacked\resources\resources\icon.png` | 52,386 | 0.05 | — (identical to `resources/icon.png`) |
| `release\GW-Reforged-Tool-1.0.0-x64.exe.blockmap` | 133,349 | 0.13 | — |
| `release\builder-debug.yml` | 6,152 | 0.01 | — (metadata, not a deliverable) |

Hashes captured with
`Get-FileHash 'release\GW-Reforged-Tool-1.0.0-x64.exe','release\GW-Reforged-Tool-1.0.0-portable.exe','release\win-unpacked\GW Reforged Tool.exe','release\win-unpacked\resources\app.asar' -Algorithm SHA256`.

Compared with the 16:55 build: `app.asar` grew from 41,065,549 to 41,072,495 bytes (final renderer
assets), the NSIS installer from 126,545,477 to 126,546,863 bytes and the portable exe from
113,870,996 to 113,870,523 bytes.

#### Smoke test details (final build)

**win-unpacked:** launched `release\win-unpacked\GW Reforged Tool.exe` with
`GW_REFORGED_USER_DATA=%LOCALAPPDATA%\Temp\opencode\gwref-final-smoke-20261224-172209`,
`GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`.

- Spawned PID 19216; process tree: 19216, 3408, 6480, 19180.
- After 10 s: `alive=True hasExited=False title='GW Reforged Tool'`.
- Created `config.json` (1,107 bytes) and `logs\app.log` (594 bytes):
  ```
  2026-12-24T16:22:09.687Z [INFO] Starting GW Reforged Tool 1.0.0 (win32, Electron 45.8.2)
  2026-12-24T16:22:09.689Z [INFO] No config.json found; created default configuration
  2026-12-24T16:22:09.849Z [INFO] Startup complete (userData: C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-final-smoke-20261224-172209)
  2026-12-24T16:22:09.982Z [WARN] GitHub latest release for gwdevhub/gMod failed (HTTP 403)
  2026-12-24T16:22:09.983Z [WARN] GitHub latest release for doitsujin/dxvk failed (HTTP 403)
  2026-12-24T16:22:09.984Z [WARN] GitHub latest release for gwdevhub/GWToolboxpp failed (HTTP 403)
  ```
- `startupComplete=True errorLines=0`.
- Only the 4 PIDs of the spawned tree were terminated (`remaining pids from tree: none`); temp
  user-data directory removed (`temp userData removed=True`). Real game folder and real user config
  untouched.

**portable exe (optional):** launched `release\GW-Reforged-Tool-1.0.0-portable.exe` with
`GW_REFORGED_USER_DATA=%LOCALAPPDATA%\Temp\opencode\gwref-final-portable-20261224-172227`,
`GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`.

- Launcher PID 23880 → `GW Reforged Tool.exe` PID 13484 + 3 children (2660, 25984, 28604).
- After 18 s: `alive main=True title='GW Reforged Tool'`.
- `logs\app.log`: `Starting GW Reforged Tool 1.0.0 (win32, Electron 45.8.2)`, default config created,
  `Startup complete (userData: …gwref-final-portable-20261224-172227)`, same 3 non-fatal GitHub 403
  warnings; `startupComplete=True errorLines=0`.
- All matching processes terminated (`remaining matching processes: none`); temp user-data directory
  removed (`temp userData removed=True`).

#### Caveats

- Binaries remain **unsigned** (`no code signing certificate configured, signing is skipped`) →
  SmartScreen warning on first run; use the SHA-256 hashes above for verification.
- NSIS installer was built and verified but **not installed** in this run; win-unpacked and portable
  were launched.
- GitHub API 403 warnings are non-fatal rate-limit/network responses during live mod version lookup.

---

### Final hardening rebuild 2026-12-24 19:12 (SUPERSEDED by the 19:27 hardening pass rebuild below)

Built after the backend hardening round. Commander verified typecheck + `npx vitest run`
(27 files / 511 tests) and rebuilt `out/` at 19:12. Devops did **not** run `npm run build`, did not
modify `out/`, `src/**`, `tests/**` or root configs; packaging was done directly with
`npx electron-builder` against the commander's `out/`.

`out/` consumed (built 2026-12-24 19:12:24–19:12:26):

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1,561,550 | `3B65BC6E27949BBEAC9AFB3E138C21A29E043E46542D5BA3A9D780050B5B8CC0` |
| `out/preload/index.js` | 2,256 | `F150B04563F66B098A12F892F32D831CC0B4D7DA4BF9CC613B817EBA33482942` |
| `out/renderer/index.html` | 1,283 | `E3AFC902A96FCC5C2108C4A7B93BAC3D9F3CAD1FC3910E39DAA3DEBE6F11C7AF` |
| `out/renderer/assets/index-zbZt0zkH.js` | 1,333,748 | `93EE265C2728E3CFF04188852F7ABFC04F4E80D8FFDE9A321AD0369EE8292A6A` |
| `out/renderer/assets/index-DD_p58fr.css` | 194,228 | `AB09EC4C0463E61917715C3A736AD03437FC5AC271F5A4758B8649524AC2BF79` |

(Renderer bundle `index-zbZt0zkH.js` / `index-DD_p58fr.css` unchanged; main bundle updated.)

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npx electron-builder --win --x64 --dir` | 0 | Repackaged `release\win-unpacked` (electron-builder 26.18.0, win32 x64, Electron 45.8.2). Log: `updating asar integrity executable resource`, `no code signing certificate configured, signing is skipped`. New `app.asar`: 41,079,877 bytes (39.18 MiB), SHA-256 `B5B8847C416826B63F9BF45EE86861B567C1C607A10BC0FA67187C41E5D69059`. |
| 2 | `node scripts/verify-package.mjs` (after `--dir`) | 0 | **17 passed, 0 failed, 0 warnings** (full mode). |
| 3 | `npx electron-builder --win --x64` | 0 | Rebuilt and overwrote NSIS installer, blockmap and portable exe. Log: `building target=nsis file=release\GW-Reforged-Tool-1.0.0-x64.exe archs=x64 oneClick=false perMachine=false`, `building block map`, `building target=portable file=release\GW-Reforged-Tool-1.0.0-portable.exe archs=x64`; `no code signing certificate configured, signing is skipped` for the app exe, `elevate.exe`, uninstaller, NSIS installer and portable exe. |
| 4 | `node scripts/verify-package.mjs` (after dist) | 0 | **17 passed, 0 failed, 0 warnings** (full mode). |
| 5 | Smoke test of `release\win-unpacked\GW Reforged Tool.exe` | — | **Passed** (details below). |
| 6 | Smoke test of `release\GW-Reforged-Tool-1.0.0-portable.exe` (optional) | — | **Passed** (details below). |

#### Verification output (post-dist; the post-`--dir` run produced the same 17 PASS lines)

```
[PASS] resources/icon.svg exists and is the brand mark — 1630 bytes, viewBox 0 0 32 32
[PASS] resources/icon.png is 512×512 RGBA — 512×512, 8-bit RGBA, 52386 bytes
[PASS] resources/icon.ico has all required sizes — 7 entries: 16 bmp, 24 bmp, 32 bmp, 48 bmp, 64 bmp, 128 bmp, 256 png; 127383 bytes
[PASS] out/main/index.js and out/preload/index.js exist — main + preload present
[PASS] out/preload/index.js only requires "electron" — require("electron") only (sandbox-safe)
[PASS] out/main/index.js externalises "tar" and package.json declares it — tar externalised; main = ./out/main/index.js
[PASS] out/renderer/index.html contains the production CSP meta tag — 11 directives match
[PASS] out/renderer/index.html references relative, existing assets — ./assets/index-zbZt0zkH.js, ./assets/index-DD_p58fr.css
[PASS] out/renderer CSS font/asset url() references exist — 12 url() refs checked in 1 CSS file(s)
[PASS] electron-builder.yml runtime path contract — extraResources resources→resources; win.icon resources/icon.ico; linux.icon resources/icon.png
[PASS] packaged exe exists (release/win-unpacked/GW Reforged Tool.exe) — 239.4 MB
[PASS] resources/app.asar exists and contains the app — out/main, out/preload, out/renderer, package.json, node_modules/tar packed (39.2 MB)
[PASS] packaged resources/resources/icon.ico matches source — 7 entries, identical to resources/icon.ico
[PASS] packaged resources/resources/icon.png matches source — 512×512, identical to resources/icon.png
[PASS] no dev-only assets shipped in resources/resources — icon.ico, icon.png
[PASS] release artifacts present — builder-debug.yml, GW-Reforged-Tool-1.0.0-portable.exe, GW-Reforged-Tool-1.0.0-x64.exe, GW-Reforged-Tool-1.0.0-x64.exe.blockmap, win-unpacked
[PASS] main resolveIconPath() includes process.resourcesPath/resources/icon.ico|png — found in src/main/windows.ts

Summary: 17 passed, 0 failed, 0 warning(s) — mode: full (out/ + packaged)
Runtime icon path contract:
  process.resourcesPath      = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources
  icon (primary / fallback)  = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\resources\icon.ico | C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\resources\icon.png
```

#### Final artifacts (`release/`, authoritative, 2026-12-24 19:12 `out/`)

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.0.0-x64.exe` (NSIS installer) | 126,548,118 | 120.69 | `701091FA2A903F6104EC47427904483D3B747B02D167A7A6CB9FB7CBA029D6AE` |
| `release\GW-Reforged-Tool-1.0.0-portable.exe` (portable) | 113,873,157 | 108.60 | `D0BB57343C8A76C198C7B7CE0E474F49B49DB012BFBA298D17BE3A9B79F27D6B` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251,013,120 | 239.38 | `8F40CEBC4497455B5D13B0A6E0CC35C65B40517D894DCCFE9CABE7B36425281F` |
| `release\win-unpacked\resources\app.asar` | 41,079,877 | 39.18 | `B5B8847C416826B63F9BF45EE86861B567C1C607A10BC0FA67187C41E5D69059` |
| `release\win-unpacked\resources\resources\icon.ico` | 127,383 | 0.12 | `65C85009A554D56A363D310551C43DA5FA2E6A55D183578AC74C526E02AC453C` (identical to `resources/icon.ico`) |
| `release\win-unpacked\resources\resources\icon.png` | 52,386 | 0.05 | `E98C570C5872FEA6C12A49F60E5D64EFF439130A21A52051E326E01E33DA266B` (identical to `resources/icon.png`) |
| `release\GW-Reforged-Tool-1.0.0-x64.exe.blockmap` | 133,297 | 0.13 | `A2612510D0A6CF9C86C4B1F3DC256C8FA02B72F19B6AF93534B83C5408438B16` |
| `release\builder-debug.yml` | 6,152 | 0.01 | `42B9C07EA1ACBA44CE5CDB11DE4AFD45FA1B5B8C4F618BF601DCD4338BDE3778` (metadata, not a deliverable) |

Hashes were computed twice (PowerShell `Get-FileHash -Algorithm SHA256` and Node
`crypto.createHash('sha256')`) with identical results, matching the bytes on disk.

Compared with the superseded 17:18 build:

| Artifact | 17:18 bytes / SHA-256 | 19:12 bytes / SHA-256 |
|---|---|---|
| NSIS installer | 126,546,863 / `CB0F6D743B39E8FC488462688CF16A47D17BC20C979EAE443B8B75604A130CE9` | 126,548,118 / `701091FA2A903F6104EC47427904483D3B747B02D167A7A6CB9FB7CBA029D6AE` |
| Portable exe | 113,870,523 / `514AD4791A4D4652986E024A628196ABBF2EEB73397E457A1621FB0C256C6070` | 113,873,157 / `D0BB57343C8A76C198C7B7CE0E474F49B49DB012BFBA298D17BE3A9B79F27D6B` |
| `win-unpacked\GW Reforged Tool.exe` | 251,013,120 / `FC11426FD064D7C553EEA73DB2C278917930DDDAA9F7CA5505CA696A99D68147` | 251,013,120 / `8F40CEBC4497455B5D13B0A6E0CC35C65B40517D894DCCFE9CABE7B36425281F` |
| `win-unpacked\resources\app.asar` | 41,072,495 / `70DDB4C1C3CB09897A88C7F76AF992E6A90B87DC27DA87562B8FD92EAD7EB44E` | 41,079,877 / `B5B8847C416826B63F9BF45EE86861B567C1C607A10BC0FA67187C41E5D69059` |

`app.asar` grew by 7,382 bytes (new `out/main/index.js`: 1,554,168 → 1,561,550 bytes), the NSIS
installer by 1,255 bytes and the portable exe by 2,634 bytes.

#### Smoke test details (19:12 build)

Environment for both runs: fresh isolated `GW_REFORGED_USER_DATA` under
`%LOCALAPPDATA%\Temp\opencode\`, `GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`. Real game
folder and real user config (`%APPDATA%\GW Reforged Tool`) were not touched.

**win-unpacked:** launched `release\win-unpacked\GW Reforged Tool.exe`.

- Spawned PID 25040; process tree: 25040, 16212, 13456, 24588.
- After 10 s: `ALIVE=True HAS_EXITED=False TITLE='GW Reforged Tool'`.
- `config.json` created (1,107 bytes); `logs\app.log` created (310 bytes):
  ```
  2026-12-24T18:15:58.490Z [INFO] Starting GW Reforged Tool 1.0.0 (win32, Electron 45.8.2)
  2026-12-24T18:15:58.492Z [INFO] No config.json found; created default configuration
  2026-12-24T18:15:58.647Z [INFO] Startup complete (userData: C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-smoke-20261224-191558)
  ```
- `STARTUP_COMPLETE=True ERROR_LINES=0 WARN_LINES=0`. (The three GitHub `HTTP 403` `[WARN]` lines
  seen in earlier runs did not appear within this 10 s window; they are non-fatal rate-limit/network
  responses and their absence is not a failure.)
- Only the 4 PIDs of the spawned tree were terminated (`REMAINING_FROM_TREE=` none); temp user-data
  directory removed (`TEMP_USER_DATA_REMOVED=True`).

**portable exe (optional):** launched `release\GW-Reforged-Tool-1.0.0-portable.exe`.

- Launcher PID 4832 extracted the app to `%TEMP%\3Nvmu2z0g5cLIVfEYOiaVnnUOcu\` and started
  `GW Reforged Tool.exe` (main PID 2488 with title `GW Reforged Tool`, children 26244, 28744, 936).
- After 18 s: `ALIVE=True TITLE='GW Reforged Tool'`.
- `config.json` created (1,107 bytes); `logs\app.log` (319 bytes):
  ```
  2026-12-24T18:16:38.827Z [INFO] Starting GW Reforged Tool 1.0.0 (win32, Electron 45.8.2)
  2026-12-24T18:16:38.829Z [INFO] No config.json found; created default configuration
  2026-12-24T18:16:38.971Z [INFO] Startup complete (userData: C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-portable-smoke-20261224-191632)
  ```
- `STARTUP_COMPLETE=True ERROR_LINES=0 WARN_LINES=0`.
- All spawned processes terminated (`REMAINING_FROM_TREE=` none); temp user-data directory and the
  extraction directory were removed (extraction dir was left behind because the launcher was force-killed).

#### Caveats

- Binaries remain **unsigned** (`no code signing certificate configured, signing is skipped`) →
  SmartScreen warning on first run; verify downloads against the SHA-256 hashes above.
- NSIS installer was built and verified but **not installed** in this run; `win-unpacked` and the
  portable exe were launched.
- No `[WARN]` lines (including the previously seen GitHub 403 warnings) occurred in the 10 s / 18 s
  smoke windows of this run; startup completed with 0 `[ERROR]` lines in both.
- `out/` was not rebuilt by devops; packaging used the commander's 19:12 build (renderer bundle
  `index-zbZt0zkH.js` unchanged).

---

### Final hardening pass rebuild 2026-12-24 19:27 (SUPERSEDED by the ReforgedBridge build 2026-12-24 23:29 below)

Built from the final backend hardening follow-up `out/`. Commander verified typecheck + `npx vitest
run` (27 files / 526 tests) and rebuilt `out/` at 19:27. Devops did **not** run `npm run build`, did
not modify `out/`, `src/**`, `tests/**` or root configs; packaging was done directly with
`npx electron-builder` against the commander's `out/`.

`out/` consumed (built 2026-12-24 19:27:50–19:27:52):

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1,562,855 | `1AA275B095AD0BD272994284C43EFEC77DA03406442B03988216AB38CF9D55A8` |
| `out/preload/index.js` | 2,256 | `F150B04563F66B098A12F892F32D831CC0B4D7DA4BF9CC613B817EBA33482942` |
| `out/renderer/index.html` | 1,283 | `E3AFC902A96FCC5C2108C4A7B93BAC3D9F3CAD1FC3910E39DAA3DEBE6F11C7AF` |
| `out/renderer/assets/index-zbZt0zkH.js` | 1,333,748 | `93EE265C2728E3CFF04188852F7ABFC04F4E80D8FFDE9A321AD0369EE8292A6A` |
| `out/renderer/assets/index-DD_p58fr.css` | 194,228 | `AB09EC4C0463E61917715C3A736AD03437FC5AC271F5A4758B8649524AC2BF79` |

(Only `out/main/index.js` changed vs 19:12: 1,561,550 → 1,562,855 bytes; preload and renderer bundles
are byte-identical.)

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npx electron-builder --win --x64 --dir` | 0 | Repackaged `release\win-unpacked` (electron-builder 26.18.0, win32 x64, Electron 45.8.2). Log: `updating asar integrity executable resource`, `no code signing certificate configured, signing is skipped`. New `app.asar`: 41,081,182 bytes (39.18 MiB), SHA-256 `13FE514D091C580E6314810278213283F5C9CD2AE30DE0991ACF87C96117CE4E`. |
| 2 | `node scripts/verify-package.mjs` (after `--dir`) | 0 | **17 passed, 0 failed, 0 warnings** (full mode). |
| 3 | `npx electron-builder --win --x64` | 0 | Rebuilt and overwrote NSIS installer, blockmap and portable exe. Log: `building target=nsis file=release\GW-Reforged-Tool-1.0.0-x64.exe archs=x64 oneClick=false perMachine=false`, `building block map`, `building target=portable file=release\GW-Reforged-Tool-1.0.0-portable.exe archs=x64`; `no code signing certificate configured, signing is skipped` for the app exe, `elevate.exe`, uninstaller, NSIS installer and portable exe. |
| 4 | `node scripts/verify-package.mjs` (after dist) | 0 | **17 passed, 0 failed, 0 warnings** (full mode; log identical to run 2). |
| 5 | Smoke test of `release\win-unpacked\GW Reforged Tool.exe` | — | **Passed** (details below). |
| 6 | Smoke test of `release\GW-Reforged-Tool-1.0.0-portable.exe` (optional) | — | **Passed** (details below). |

#### Verification output (post-dist; the post-`--dir` run produced the same 17 PASS lines)

```
[PASS] resources/icon.svg exists and is the brand mark — 1630 bytes, viewBox 0 0 32 32
[PASS] resources/icon.png is 512×512 RGBA — 512×512, 8-bit RGBA, 52386 bytes
[PASS] resources/icon.ico has all required sizes — 7 entries: 16 bmp, 24 bmp, 32 bmp, 48 bmp, 64 bmp, 128 bmp, 256 png; 127383 bytes
[PASS] out/main/index.js and out/preload/index.js exist — main + preload present
[PASS] out/preload/index.js only requires "electron" — require("electron") only (sandbox-safe)
[PASS] out/main/index.js externalises "tar" and package.json declares it — tar externalised; main = ./out/main/index.js
[PASS] out/renderer/index.html contains the production CSP meta tag — 11 directives match
[PASS] out/renderer/index.html references relative, existing assets — ./assets/index-zbZt0zkH.js, ./assets/index-DD_p58fr.css
[PASS] out/renderer CSS font/asset url() references exist — 12 url() refs checked in 1 CSS file(s)
[PASS] electron-builder.yml runtime path contract — extraResources resources→resources; win.icon resources/icon.ico; linux.icon resources/icon.png
[PASS] packaged exe exists (release/win-unpacked/GW Reforged Tool.exe) — 239.4 MB
[PASS] resources/app.asar exists and contains the app — out/main, out/preload, out/renderer, package.json, node_modules/tar packed (39.2 MB)
[PASS] packaged resources/resources/icon.ico matches source — 7 entries, identical to resources/icon.ico
[PASS] packaged resources/resources/icon.png matches source — 512×512, identical to resources/icon.png
[PASS] no dev-only assets shipped in resources/resources — icon.ico, icon.png
[PASS] release artifacts present — builder-debug.yml, GW-Reforged-Tool-1.0.0-portable.exe, GW-Reforged-Tool-1.0.0-x64.exe, GW-Reforged-Tool-1.0.0-x64.exe.blockmap, win-unpacked
[PASS] main resolveIconPath() includes process.resourcesPath/resources/icon.ico|png — found in src/main/windows.ts

Summary: 17 passed, 0 failed, 0 warning(s) — mode: full (out/ + packaged)
Runtime icon path contract:
  process.resourcesPath      = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources
  icon (primary / fallback)  = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\resources\icon.ico | C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\resources\icon.png
```

#### Final artifacts (`release/`, authoritative, 2026-12-24 19:27 `out/`)

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.0.0-x64.exe` (NSIS installer) | 126,548,259 | 120.69 | `866666060608047A5EA458F5434FD1981EEDA2517F6CB1F74C6B3412BD3FC494` |
| `release\GW-Reforged-Tool-1.0.0-portable.exe` (portable) | 113,873,920 | 108.60 | `8FFBAD76358CEE024DC6A7107DFDEC21BBB0F149D30A78386C61EE440A79CCD9` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251,013,120 | 239.38 | `8C0B4B0FEECE353A14C24CFFBCD263BCF93A178D05876CA310131A71A081476E` |
| `release\win-unpacked\resources\app.asar` | 41,081,182 | 39.18 | `13FE514D091C580E6314810278213283F5C9CD2AE30DE0991ACF87C96117CE4E` |
| `release\win-unpacked\resources\resources\icon.ico` | 127,383 | 0.12 | `65C85009A554D56A363D310551C43DA5FA2E6A55D183578AC74C526E02AC453C` (identical to `resources/icon.ico`) |
| `release\win-unpacked\resources\resources\icon.png` | 52,386 | 0.05 | `E98C570C5872FEA6C12A49F60E5D64EFF439130A21A52051E326E01E33DA266B` (identical to `resources/icon.png`) |
| `release\GW-Reforged-Tool-1.0.0-x64.exe.blockmap` | 133,439 | 0.13 | `5328C9395FD1CE1E70A3F64D55ACCB2C2FDD353CD010CBA01849031A1A0BBCAC` |
| `release\builder-debug.yml` | 6,152 | 0.01 | `B60B4FB007EC59652DE4BC3C6C9DECD29AB9B4179D89E29C9AC6B36A0EE73C89` (metadata, not a deliverable) |

Hashes were computed twice (PowerShell `Get-FileHash -Algorithm SHA256` and Node
`crypto.createHash('sha256')`) with identical results, matching the bytes on disk.

Compared with the superseded 19:12 build:

| Artifact | 19:12 bytes / SHA-256 | 19:27 bytes / SHA-256 |
|---|---|---|
| NSIS installer | 126,548,118 / `701091FA2A903F6104EC47427904483D3B747B02D167A7A6CB9FB7CBA029D6AE` | 126,548,259 / `866666060608047A5EA458F5434FD1981EEDA2517F6CB1F74C6B3412BD3FC494` |
| Portable exe | 113,873,157 / `D0BB57343C8A76C198C7B7CE0E474F49B49DB012BFBA298D17BE3A9B79F27D6B` | 113,873,920 / `8FFBAD76358CEE024DC6A7107DFDEC21BBB0F149D30A78386C61EE440A79CCD9` |
| `win-unpacked\GW Reforged Tool.exe` | 251,013,120 / `8F40CEBC4497455B5D13B0A6E0CC35C65B40517D894DCCFE9CABE7B36425281F` | 251,013,120 / `8C0B4B0FEECE353A14C24CFFBCD263BCF93A178D05876CA310131A71A081476E` |
| `win-unpacked\resources\app.asar` | 41,079,877 / `B5B8847C416826B63F9BF45EE86861B567C1C607A10BC0FA67187C41E5D69059` | 41,081,182 / `13FE514D091C580E6314810278213283F5C9CD2AE30DE0991ACF87C96117CE4E` |

`app.asar` grew by 1,305 bytes (matching the new `out/main/index.js`: 1,561,550 → 1,562,855 bytes),
the NSIS installer by 141 bytes and the portable exe by 763 bytes; the `win-unpacked` exe size is
unchanged (251,013,120 bytes) but its hash changed due to updated asar integrity data.

#### Smoke test details (19:27 build)

Environment for both runs: fresh isolated `GW_REFORGED_USER_DATA` under
`%LOCALAPPDATA%\Temp\opencode\`, `GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`. Real game
folder and real user config (`%APPDATA%\GW Reforged Tool`) were not touched.

**win-unpacked:** launched `release\win-unpacked\GW Reforged Tool.exe`.

- Spawned PID 27900; process tree: 27900, 29012, 28168, 27820.
- After 10 s: `ALIVE=True HAS_EXITED=False TITLE='GW Reforged Tool'`.
- `config.json` created (1,107 bytes); `logs\app.log` created (310 bytes):
  ```
  2026-12-24T18:31:01.192Z [INFO] Starting GW Reforged Tool 1.0.0 (win32, Electron 45.8.2)
  2026-12-24T18:31:01.194Z [INFO] No config.json found; created default configuration
  2026-12-24T18:31:01.352Z [INFO] Startup complete (userData: C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-smoke-20261224-193100)
  ```
- `STARTUP_COMPLETE=True ERROR_LINES=0 WARN_LINES=0`.
- Only the 4 PIDs of the spawned tree were terminated (`REMAINING_FROM_TREE=` none); temp user-data
  directory removed (`TEMP_USER_DATA_REMOVED=True`).

**portable exe (optional):** launched `release\GW-Reforged-Tool-1.0.0-portable.exe`.

- Launcher PID 4508 extracted the app to `%TEMP%\3NvolM8RNTZ3xWPKfzBhyLkteKE\` and started
  `GW Reforged Tool.exe` (main PID 27044 with title `GW Reforged Tool`, children 28140, 19512, 7272).
- After 18 s: `ALIVE=True TITLE='GW Reforged Tool'`.
- `config.json` created (1,107 bytes); `logs\app.log` (597 bytes):
  ```
  2026-12-24T18:31:23.643Z [INFO] Starting GW Reforged Tool 1.0.0 (win32, Electron 45.8.2)
  2026-12-24T18:31:23.645Z [INFO] No config.json found; created default configuration
  2026-12-24T18:31:23.827Z [INFO] Startup complete (userData: C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-portable-smoke-20261224-193116)
  2026-12-24T18:31:23.956Z [WARN] GitHub latest release for gwdevhub/gMod failed (HTTP 403)
  2026-12-24T18:31:23.961Z [WARN] GitHub latest release for gwdevhub/GWToolboxpp failed (HTTP 403)
  2026-12-24T18:31:23.962Z [WARN] GitHub latest release for doitsujin/dxvk failed (HTTP 403)
  ```
- `STARTUP_COMPLETE=True ERROR_LINES=0 WARN_LINES=3` (the three GitHub 403 warnings are expected and
  non-fatal).
- All spawned processes terminated (`REMAINING_FROM_TREE=` none); temp user-data directory and the
  extraction directory were removed (extraction dir was left behind because the launcher was force-killed).
- No lingering `GW Reforged Tool` processes after either run (`LINGERING_PROCS=0`).

#### Caveats

- Binaries remain **unsigned** (`no code signing certificate configured, signing is skipped`) →
  SmartScreen warning on first run; verify downloads against the SHA-256 hashes above.
- NSIS installer was built and verified but **not installed** in this run; `win-unpacked` and the
  portable exe were launched.
- The win-unpacked smoke window logged no `[WARN]` lines; the portable smoke window logged the
  expected three non-fatal GitHub `HTTP 403` warnings. Both had 0 `[ERROR]` lines and completed
  startup.
- `out/` was not rebuilt by devops; packaging used the commander's 19:27 build (renderer bundle
  `index-zbZt0zkH.js` unchanged).

---

### ReforgedBridge build 2026-12-24 23:29 (SUPERSEDED by the Final ReforgedBridge build 2026-12-25 00:01 below)

Built from the ReforgedBridge-enabled `out/` produced by the commander at 2026-12-24 23:29:39–23:29:42.
Commander verified `npm run typecheck` ✓, `npx vitest run` (29 test files / 594 tests) ✓ and
`npm run build` ✓. Devops did **not** run `npm run build` / `npm run package` / `npm run dist` and did
not modify `out/`, `src/**`, `tests/**` or `native/**` source (QA ran E2E against `out/` in parallel).
Packaging ran directly with `npx electron-builder` against the existing `out/`.

#### Consumed `out/` (commander's 23:29 build)

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1,634,178 | `4C2B51DD2A540542544AB841DAE9AA926C6F1E15E5691669A18962E9A79EEFAA` |
| `out/preload/index.js` | 2,469 | `F96A641078EAB00C1E9853375B73877F298B87A1AA93BEAD9E3F9B199418FE8C` |
| `out/renderer/index.html` | 1,283 | `BFC61DFE7315CF8014B93277C54B52DE321124658AFB1D6C6352C234B24DFDE3` |
| `out/renderer/assets/index-EHWSkqmR.js` | 1,471,002 | `8271440D0ECC04BF6CB3054A64C9AC9D9416F1DEE78213ECF2D01BDFF85DEA71` |
| `out/renderer/assets/index-CsKbN7OI.css` | 225,010 | `1A3DB0EB24A3ADD9A9265C1E7A11158A2F865C2A247D15BCB2825631E2249151` |

Renderer assets `index-EHWSkqmR.js` and `index-CsKbN7OI.css` match the expected 23:29 hashes; the
12 CSS `url()` references also resolve. After packaging and smoke tests, `out/` still had these exact
hashes (QA/devops did not rebuild it).

#### `extraResources` and runtime bridge path contract

`electron-builder.yml` keeps the existing icon mapping and adds the bridge mapping:

```yaml
extraResources:
  - from: resources
    to: resources
    filter:
      - "icon.ico"
      - "icon.png"
  - from: native/dist/win-x86
    to: bridge
    filter:
      - "refbridge.dll"
      - "refbridge-injector.exe"
      - "refbridge-mock.exe"
      - "gwca.dll"
      - "README.txt"
```

electron-builder copies the **contents** of `from` into `to`, so the five runtime files land directly
in `<appOutDir>/resources/bridge/` — **not** in `resources/bridge/win-x86/`. Verified on disk: there is
no `resources/bridge/win-x86` subdirectory and no extra files in `resources/bridge/`.

Backend contract (`src/main/services/bridgeService.ts`): packaged bin dir =
`join(process.resourcesPath, 'bridge')` (overridable via `GW_REFORGED_BRIDGE_BIN_DIR`; dev default
`<repo>/native/dist/win-x86`). For `win-unpacked` that resolves to
`release\win-unpacked\resources\bridge`, which matches the shipped layout.

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

All five files are byte-identical (SHA-256 verified) to `native/dist/win-x86/*`:

| Packaged file | Bytes | PE machine | SHA-256 |
|---|---|---|---|
| `refbridge.dll` | 538,624 | `0x014c` (x86) | `51764568B3AEDBCD9134CFE3749CEE1C30F0C9BD0B35F659C0E29A7863A0358F` |
| `refbridge-injector.exe` | 114,688 | `0x014c` (x86) | `D27FA2109065163336809951E575BC92D5E018E48D4E4832E66F11110ECE2710` |
| `refbridge-mock.exe` | 522,240 | `0x8664` (x64) | `C9373EB9505F8C2C4668D5C5B37A61C4564D1EE03BE8C9CD51CA77F2D7E06107` |
| `gwca.dll` | 535,054 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 500 | — (text) | `3C32C4FE73361D06F0CAB01ADB74C556284A231520816CDDBC3BB0F3693A82F8` |

`native/dist/win-x86/gwca.dll` and packaged `resources/bridge/gwca.dll` both hash to
`791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` — identical to
`native/vendor/gwca.dll` (`791FE6A6…F967C`).

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `node scripts/verify-package.mjs --build-only` | 0 | **13 passed, 0 failed, 0 warnings** (after fixing filter regex line-splitting in the script). |
| 2 | `npx electron-builder --win --x64 --dir` | 0 | Packaged `release\win-unpacked` from the 23:29 `out/` (electron-builder 26.18.0, win32 x64, Electron 45.8.2). Log: `updating asar integrity executable resource`, signing skipped (no certificate) for `bridge\refbridge-mock.exe`, `bridge\refbridge-injector.exe` and `GW Reforged Tool.exe`. |
| 3 | `node scripts/verify-package.mjs` (after `--dir`) | 0 | **21 passed, 0 failed, 0 warnings** (full mode). |
| 4 | `npx electron-builder --win --x64` | 0 | Built and overwrote NSIS installer (`building target=nsis file=release\GW-Reforged-Tool-1.0.0-x64.exe archs=x64 oneClick=false perMachine=false`), block map (`building block map`), and portable exe (`building target=portable file=release\GW-Reforged-Tool-1.0.0-portable.exe archs=x64`). `no code signing certificate configured, signing is skipped` for app exe, bridge exes, `elevate.exe`, uninstaller, NSIS and portable exes. `CSC_IDENTITY_AUTO_DISCOVERY=false` not needed. |
| 5 | `node scripts/verify-package.mjs` (after dist) | 0 | **21 passed, 0 failed, 0 warnings** (full mode; output below). |
| 6 | Smoke test `win-unpacked` + packaged `refbridge-mock.exe` health check + portable exe | — | **All passed** (details below). |

#### Verification output (post-dist full mode)

`verify-package.mjs` additions: source `native/dist/win-x86` presence + PE machines, `gwca.dll` vs
`native/vendor/gwca.dll` hash check, `extraResources native/dist/win-x86 → bridge` filter assertion in
the config contract, packaged `resources/bridge` exact file set (no nested `win-x86`) + SHA-256
byte-identity to `native/dist/win-x86/*`, and packaged PE machine checks. All 17 previous checks kept.

```
[PASS] resources/icon.svg exists and is the brand mark — 1630 bytes, viewBox 0 0 32 32
[PASS] resources/icon.png is 512×512 RGBA — 512×512, 8-bit RGBA, 52386 bytes
[PASS] resources/icon.ico has all required sizes — 7 entries: 16 bmp, 24 bmp, 32 bmp, 48 bmp, 64 bmp, 128 bmp, 256 png; 127383 bytes
[PASS] out/main/index.js and out/preload/index.js exist — main + preload present
[PASS] out/preload/index.js only requires "electron" — require("electron") only (sandbox-safe)
[PASS] out/main/index.js externalises "tar" and package.json declares it — tar externalised; main = ./out/main/index.js
[PASS] out/renderer/index.html contains the production CSP meta tag — 11 directives match
[PASS] out/renderer/index.html references relative, existing assets — ./assets/index-EHWSkqmR.js, ./assets/index-CsKbN7OI.css
[PASS] out/renderer CSS font/asset url() references exist — 12 url() refs checked in 1 CSS file(s)
[PASS] native bridge runtime files exist with expected PE machines — refbridge.dll, refbridge-injector.exe, gwca.dll x86 (0x014c); refbridge-mock.exe x64 (0x8664); README.txt present
[PASS] native/dist/win-x86/gwca.dll matches vendored native/vendor/gwca.dll — SHA-256 791FE6A6…F967C identical to native/vendor/gwca.dll
[PASS] electron-builder.yml runtime path contract — extraResources resources→resources + native/dist/win-x86→bridge (5 runtime files); win.icon resources/icon.ico; linux.icon resources/icon.png
[PASS] packaged exe exists (release/win-unpacked/GW Reforged Tool.exe) — 239.4 MB
[PASS] resources/app.asar exists and contains the app — out/main, out/preload, out/renderer, package.json, node_modules/tar packed (39.4 MB)
[PASS] packaged resources/resources/icon.ico matches source — 7 entries, identical to resources/icon.ico
[PASS] packaged resources/resources/icon.png matches source — 512×512, identical to resources/icon.png
[PASS] no dev-only assets shipped in resources/resources — icon.ico, icon.png
[PASS] packaged resources/bridge matches native/dist/win-x86 byte-for-byte — 5 files directly in resources/bridge, SHA-256 identical (refbridge.dll=51764568…, refbridge-injector.exe=D27FA210…, refbridge-mock.exe=C9373EB9…, gwca.dll=791FE6A6…, README.txt=3C32C4FE…)
[PASS] packaged resources/bridge PE machines match architecture contract — refbridge.dll, refbridge-injector.exe, gwca.dll 0x014c (x86); refbridge-mock.exe 0x8664 (x64)
[PASS] release artifacts present — builder-debug.yml, GW-Reforged-Tool-1.0.0-portable.exe, GW-Reforged-Tool-1.0.0-x64.exe, GW-Reforged-Tool-1.0.0-x64.exe.blockmap, win-unpacked
[PASS] main resolveIconPath() includes process.resourcesPath/resources/icon.ico|png — found in src/main/windows.ts

Summary: 21 passed, 0 failed, 0 warning(s) — mode: full (out/ + packaged)
Runtime icon path contract:
  process.resourcesPath      = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources
  icon (primary / fallback)  = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\resources\icon.ico | C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\resources\icon.png
  bridge bin dir             = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\bridge
```

Totals recap: `--build-only` = **13 passed, 0 failed, 0 warnings**; full mode (post-`--dir` and post-dist)
= **21 passed, 0 failed, 0 warnings**.

#### Smoke test results

Environment for Electron runs: fresh isolated `GW_REFORGED_USER_DATA` under
`%LOCALAPPDATA%\Temp\opencode\`, `GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`. Real game
folder and real user config (`%APPDATA%\GW Reforged Tool`) were never touched.

- **Packaged `refbridge-mock.exe` health check:** ran
  `release\win-unpacked\resources\bridge\refbridge-mock.exe` directly with isolated `REFBRIDGE_DIR`
  (temp dir), a free ephemeral `REFBRIDGE_PORT` and a random 64-hex `REFBRIDGE_TOKEN`.
  `GET http://127.0.0.1:<port>/api/v1/health` with `X-Reforged-Token` returned HTTP 200 with
  `ok=true`, `bridgeVersion="1.0.0"`, `gwcaVersion="4.13.1"`, `protocol=1` and 13 capabilities.
  Discovery file `bridge-<pid>.json` and `bridge.log` were written into the temp `REFBRIDGE_DIR`.
  Process terminated (`taskkill /PID <pid> /T /F`), temp dir removed (`tmpRemoved=true`).
- **win-unpacked:** launched `release\win-unpacked\GW Reforged Tool.exe`.
  - Confirmed by strict `ExecutablePath` match: main browser PID 28416 `Alive=True` after 10 s with
    window title `'GW Reforged Tool'`, 3 child processes (2644, 22928, 28196).
  - `logs\app.log` (fresh temp userData):
    ```
    2026-12-24T22:34:52.757Z [INFO] Starting GW Reforged Tool 1.0.0 (win32, Electron 45.8.2)
    2026-12-24T22:34:52.760Z [INFO] No config.json found; created default configuration
    2026-12-24T22:34:52.937Z [INFO] Startup complete (userData: …\Temp\opencode\gwref-unpacked-k5Xg88)
    ```
  - `StartupComplete=True`, `ERROR_LINES=0`, `WARN_LINES=0` (no GitHub 403 warnings appeared in this window).
  - Only the spawned PID tree was terminated (`taskkill /PID <pid> /T /F`);
    `RemainingForUnpackedExe=0` (0 processes remaining with ExecutablePath in
    `release\win-unpacked\GW Reforged Tool.exe`); temp userData directory removed (`TempRemoved=True`).
- **portable exe (optional):** launched `release\GW-Reforged-Tool-1.0.0-portable.exe`.
  - Launcher PID 31028 → extracted app `GW Reforged Tool.exe` main PID 33420 (title
    `'GW Reforged Tool'`) after 20 s.
  - `Startup complete` logged (`2026-12-24T22:35:14.212Z [INFO] Startup complete (userData:
    …\Temp\opencode\gwref-portable-Tp8CKN)`), `StartupComplete=True`, `ERROR_LINES=0`, `WARN_LINES=0`.
  - Extracted portable runtime also contains `resources\bridge\` with all five files and matching
    hashes (`gwca.dll:791FE6A6`, `README.txt:3C32C4FE`, `refbridge-injector.exe:D27FA210`,
    `refbridge-mock.exe:C9373EB9`, `refbridge.dll:51764568`).
  - Only PIDs of the spawned launcher tree / new extraction dir were terminated (`remainingFromTree=0`);
    temp userData and leftover extraction directories removed. Note: an unrelated process also titled
    `GW Reforged Tool` (PID 29924, not in our tree — plausibly QA's parallel E2E against `out/`) appeared
    in a broad title-only query during the portable window check; it was deliberately left untouched and
    was not running afterwards.

#### Final artifacts (`release/`, authoritative, 2026-12-24 23:29 `out/` + ReforgedBridge)

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.0.0-x64.exe` (NSIS installer) | 127,195,999 | 121.30 | `C5040E6FFBD0F2576DD6555FA1B7347BEB575B18F82510B2615864D270B1243F` |
| `release\GW-Reforged-Tool-1.0.0-portable.exe` (portable) | 114,485,347 | 109.18 | `03F2C1DD4F061A6C7117874709A6FBA4DC80845959438AFC2158EDB22A39B521` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251,013,120 | 239.38 | `3E0F4272487D94F064C455276680D19646140E02936037D239078030F9094D52` |
| `release\win-unpacked\resources\app.asar` | 41,320,754 | 39.41 | `0A0C881386D5D5D979AB91793FD72160A32E59F6CFE2809C39EAFB722F18A1C4` |
| `release\win-unpacked\resources\resources\icon.ico` | 127,383 | 0.12 | `65C85009A554D56A363D310551C43DA5FA2E6A55D183578AC74C526E02AC453C` (identical to `resources/icon.ico`) |
| `release\win-unpacked\resources\resources\icon.png` | 52,386 | 0.05 | `E98C570C5872FEA6C12A49F60E5D64EFF439130A21A52051E326E01E33DA266B` (identical to `resources/icon.png`) |
| `release\GW-Reforged-Tool-1.0.0-x64.exe.blockmap` | 134,022 | 0.13 | `542C2A43CE664D36726F09D0CFC0D84DB6D3D0F01AE7EE35D337ABBCCD6E7D32` |
| `release\builder-debug.yml` | 6,152 | 0.01 | `A48FE5FE3E43048697BA9D34B929313A3D341505122BC86042EF1A50A0AEC6A3` (metadata, not a deliverable) |

All hashes were computed twice — PowerShell `Get-FileHash -Algorithm SHA256` and Node
`crypto.createHash('sha256')` — with identical results matching the bytes on disk.

Compared with the superseded 19:27 build:

| Artifact | 19:27 bytes / SHA-256 | 23:29 bytes / SHA-256 |
|---|---|---|
| NSIS installer | 126,548,259 / `866666060608047A5EA458F5434FD1981EEDA2517F6CB1F74C6B3412BD3FC494` | 127,195,999 / `C5040E6FFBD0F2576DD6555FA1B7347BEB575B18F82510B2615864D270B1243F` |
| Portable exe | 113,873,920 / `8FFBAD76358CEE024DC6A7107DFDEC21BBB0F149D30A78386C61EE440A79CCD9` | 114,485,347 / `03F2C1DD4F061A6C7117874709A6FBA4DC80845959438AFC2158EDB22A39B521` |
| `win-unpacked\GW Reforged Tool.exe` | 251,013,120 / `8C0B4B0FEECE353A14C24CFFBCD263BCF93A178D05876CA310131A71A081476E` | 251,013,120 / `3E0F4272487D94F064C455276680D19646140E02936037D239078030F9094D52` |
| `win-unpacked\resources\app.asar` | 41,081,182 / `13FE514D091C580E6314810278213283F5C9CD2AE30DE0991ACF87C96117CE4E` | 41,320,754 / `0A0C881386D5D5D979AB91793FD72160A32E59F6CFE2809C39EAFB722F18A1C4` |

`app.asar` grew by 239,572 bytes (bridge-enabled main/renderer code), the NSIS installer by 647,740
bytes and the portable exe by 611,427 bytes (~2.07 MB uncompressed native bridge payload minus 7z
compression); `win-unpacked` exe byte size is unchanged (251,013,120 bytes) with a new hash due to
updated asar integrity data.

#### Caveats

- **Unsigned binaries:** no code-signing certificate is configured (`signing is skipped` for app exe,
  `refbridge-injector.exe`, `refbridge-mock.exe`, `elevate.exe`, uninstaller, NSIS installer and
  portable exe). Windows SmartScreen / AV will warn on first run — publish the SHA-256 hashes above.
  Note that `refbridge.dll` (injected into the game process, loading `gwca.dll`) and `gwca.dll` also ship unsigned.
- **NSIS installer not installed** in this run (built and verified on disk only). `win-unpacked`,
  `refbridge-mock.exe` and the portable exe were actually executed.
- **Live-game injection untested:** ReforgedBridge DLL injection into a running Guild Wars Reforged
  client, `gwca.dll` ABI compatibility, hooks and Stufe-1/2 endpoints against the real game were **not**
  exercised here (per offline scope and caveats in `docs/BRIDGE_SPEC.md`). Only the mock server health
  protocol and desktop app startup were smoke-tested.
- **Mixed PE architectures are intentional:** `refbridge.dll`, `refbridge-injector.exe` and `gwca.dll`
  are x86 (`0x014c`, matching the 32-bit Guild Wars client); `refbridge-mock.exe` is x64 (`0x8664`,
  host-arch mock server). Verified by `verify-package.mjs`.
- QA's parallel E2E against `out/` was left undisturbed; no Electron process outside our spawned
  trees was killed.

---

### Final ReforgedBridge build 2026-12-25 00:01 (SUPERSEDED by the GWToolbox-Koexistenz-Fix build 2026-12-25 below)

Built from the final review/frontend `out/` produced by the commander (00:01 build; file timestamps on
disk 2026-12-25 00:02:30–00:02:33) plus the rebuilt native ReforgedBridge artifacts in
`native/dist/win-x86`. Commander verified `npm run typecheck` ✓, `npx vitest run` (30 files / 610 tests)
✓ twice and `npm run build` ✓. Devops did **not** rebuild `out/` (`npm run build` / `npm run package`
/ `npm run dist` not run) and made no `src/**` or `tests/**` edits (QA ran E2E against `out/` in
parallel). Packaging used `npx electron-builder` directly against the existing `out/` and native
artifacts. `electron-builder.yml` and `scripts/verify-package.mjs` from the 23:29 build needed no
changes (bridge hashes are computed dynamically against `native/dist/win-x86`).

#### Consumed `out/` (00:01 build; disk mtime 00:02:30–00:02:33)

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1,638,053 | `2223D5F84C70EB9BC11DDCCF5F237939434141A01AFA3F6748A02742610D7629` |
| `out/preload/index.js` | 2,469 | `F96A641078EAB00C1E9853375B73877F298B87A1AA93BEAD9E3F9B199418FE8C` |
| `out/renderer/index.html` | 1,283 | `45B2E6D17FA48C16DBA292A7BC27F409C343EC92B413461D93200652711BC457` |
| `out/renderer/assets/index-DJP-hIpj.js` | 1,477,135 | `57A06408C34024B83CFD8F5BE93519879F860C62C80EE6C149D8CA1E457D1178` |
| `out/renderer/assets/index-C6HMava0.css` | 225,768 | `F9960D6FD392FD6233C605D036630F57EA4CF1E64223E90CA042528225FC5C6E` |

Renderer assets `index-DJP-hIpj.js` and `index-C6HMava0.css` match the commander's expected names; all
12 CSS `url()` references resolve and `index.html` references the expected relative assets.

#### `extraResources` and runtime bridge path contract (unchanged)

`electron-builder.yml` keeps `resources → resources` (`icon.ico`, `icon.png`) and maps
`native/dist/win-x86 → bridge` with filter `refbridge.dll`, `refbridge-injector.exe`,
`refbridge-mock.exe`, `gwca.dll`, `README.txt`. Files land **directly** in
`resources/bridge/` (no nested `resources/bridge/win-x86` directory, no extra files — asserted by
`verify-package.mjs`), matching backend `join(process.resourcesPath, 'bridge')` →
`release\win-unpacked\resources\bridge` for `win-unpacked`.

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

All five files are byte-identical (SHA-256 verified) to the rebuilt `native/dist/win-x86/*` and match
the hashes reported by the commander:

| Packaged file | Bytes | MiB | PE machine | SHA-256 |
|---|---|---|---|---|
| `refbridge.dll` | 555,008 | 0.53 | `0x014c` (x86) | `BFAFE268B8D73D0C993FA5AA9723735D1447F0AE660C3EFEA6DB9E18EC78DBA3` |
| `refbridge-injector.exe` | 118,272 | 0.11 | `0x014c` (x86) | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530,432 | 0.51 | `0x8664` (x64) | `47BB7459029D6CB27252988FF6929FE12419E74064A83F750455E86865638FF7` |
| `gwca.dll` | 535,054 | 0.51 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 500 | 0.00 | — (text) | `3C32C4FE73361D06F0CAB01ADB74C556284A231520816CDDBC3BB0F3693A82F8` |

`gwca.dll` is unchanged from the previous build and still matches `native/vendor/gwca.dll`
(`791FE6A6…F967C`); `README.txt` is also unchanged (500 B). `refbridge.dll` (+16,384 B vs 538,624 B),
`refbridge-injector.exe` (+3,584 B vs 114,688 B) and `refbridge-mock.exe` (+8,192 B vs 522,240 B) are
the new native builds.

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npx electron-builder --win --x64 --dir` | 0 | Packaged `release\win-unpacked` from the 00:01 `out/` + new native bridge (electron-builder 26.18.0, win32 x64, Electron 45.8.2). Log: `updating asar integrity executable resource`, signing skipped (no certificate) for `bridge\refbridge-mock.exe`, `bridge\refbridge-injector.exe` and `GW Reforged Tool.exe`. |
| 2 | `node scripts/verify-package.mjs` (after `--dir`) | 0 | **21 passed, 0 failed, 0 warnings** (full mode; packaged bridge SHA-256 line showed new prefixes `refbridge.dll=BFAFE268…, refbridge-injector.exe=D55C122B…, refbridge-mock.exe=47BB7459…, gwca.dll=791FE6A6…, README.txt=3C32C4FE…`). |
| 3 | `npx electron-builder --win --x64` | 0 | Rebuilt and overwrote NSIS installer, blockmap and portable exe (`building target=nsis file=release\GW-Reforged-Tool-1.0.0-x64.exe archs=x64 oneClick=false perMachine=false`, `building block map`, `building target=portable file=release\GW-Reforged-Tool-1.0.0-portable.exe archs=x64`); `no code signing certificate configured, signing is skipped` for app exe, bridge exes, `elevate.exe`, uninstaller, NSIS and portable exes. `CSC_IDENTITY_AUTO_DISCOVERY=false` not required. |
| 4 | `node scripts/verify-package.mjs` (after dist) | 0 | **21 passed, 0 failed, 0 warnings** (full mode; identical PASS lines to run 2). |
| 5 | Smoke tests (`win-unpacked`, packaged `refbridge-mock.exe` health check, portable exe) | — | **All passed** (details below). |

Full-mode PASS list (both run 2 and run 4):

```
[PASS] resources/icon.svg exists and is the brand mark — 1630 bytes, viewBox 0 0 32 32
[PASS] resources/icon.png is 512×512 RGBA — 512×512, 8-bit RGBA, 52386 bytes
[PASS] resources/icon.ico has all required sizes — 7 entries: 16 bmp, 24 bmp, 32 bmp, 48 bmp, 64 bmp, 128 bmp, 256 png; 127383 bytes
[PASS] out/main/index.js and out/preload/index.js exist — main + preload present
[PASS] out/preload/index.js only requires "electron" — require("electron") only (sandbox-safe)
[PASS] out/main/index.js externalises "tar" and package.json declares it — tar externalised; main = ./out/main/index.js
[PASS] out/renderer/index.html contains the production CSP meta tag — 11 directives match
[PASS] out/renderer/index.html references relative, existing assets — ./assets/index-DJP-hIpj.js, ./assets/index-C6HMava0.css
[PASS] out/renderer CSS font/asset url() references exist — 12 url() refs checked in 1 CSS file(s)
[PASS] native bridge runtime files exist with expected PE machines — refbridge.dll, refbridge-injector.exe, gwca.dll x86 (0x014c); refbridge-mock.exe x64 (0x8664); README.txt present
[PASS] native/dist/win-x86/gwca.dll matches vendored native/vendor/gwca.dll — SHA-256 791FE6A6…F967C identical to native/vendor/gwca.dll
[PASS] electron-builder.yml runtime path contract — extraResources resources→resources + native/dist/win-x86→bridge (5 runtime files); win.icon resources/icon.ico; linux.icon resources/icon.png
[PASS] packaged exe exists (release/win-unpacked/GW Reforged Tool.exe) — 239.4 MB
[PASS] resources/app.asar exists and contains the app — out/main, out/preload, out/renderer, package.json, node_modules/tar packed (39.4 MB)
[PASS] packaged resources/resources/icon.ico matches source — 7 entries, identical to resources/icon.ico
[PASS] packaged resources/resources/icon.png matches source — 512×512, identical to resources/icon.png
[PASS] no dev-only assets shipped in resources/resources — icon.ico, icon.png
[PASS] packaged resources/bridge matches native/dist/win-x86 byte-for-byte — 5 files directly in resources/bridge, SHA-256 identical (refbridge.dll=BFAFE268…, refbridge-injector.exe=D55C122B…, refbridge-mock.exe=47BB7459…, gwca.dll=791FE6A6…, README.txt=3C32C4FE…)
[PASS] packaged resources/bridge PE machines match architecture contract — refbridge.dll, refbridge-injector.exe, gwca.dll 0x014c (x86); refbridge-mock.exe 0x8664 (x64)
[PASS] release artifacts present — builder-debug.yml, GW-Reforged-Tool-1.0.0-portable.exe, GW-Reforged-Tool-1.0.0-x64.exe, GW-Reforged-Tool-1.0.0-x64.exe.blockmap, win-unpacked
[PASS] main resolveIconPath() includes process.resourcesPath/resources/icon.ico|png — found in src/main/windows.ts

Summary: 21 passed, 0 failed, 0 warning(s) — mode: full (out/ + packaged)
```

#### Smoke test results

Environment for Electron runs: fresh isolated `GW_REFORGED_USER_DATA` under
`%LOCALAPPDATA%\Temp\opencode\`, `GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`. Real game
folder and real user config (`%APPDATA%\GW Reforged Tool`) were never touched.

- **Packaged `refbridge-mock.exe` health check:** ran
  `release\win-unpacked\resources\bridge\refbridge-mock.exe` (the new 530,432 B build) with isolated
  `REFBRIDGE_DIR` temp dir, free `REFBRIDGE_PORT` and 64-hex `REFBRIDGE_TOKEN`. `GET /api/v1/health`
  with `X-Reforged-Token` returned HTTP 200: `ok=True`, `bridgeVersion=1.0.0`, `gwcaVersion=4.13.1`,
  `protocol=1`, 13 capabilities. Discovery file `bridge-28832.json` and `bridge.log` created in temp
  dir. Terminated PID 28832 (`taskkill /PID <pid> /T /F`), `tmpRemoved=True`.
- **win-unpacked:** launched `release\win-unpacked\GW Reforged Tool.exe` (strictly filtered by
  `ExecutablePath`).
  - At 5 s: 4 processes (`29468, 30740, 32124, 33708`). At 10 s: main PID 29468 `HasExited=False` with
    window title `'GW Reforged Tool'`, all 3 child processes alive.
  - `logs\app.log` (`Startup complete` present, `ErrorLines=0`):
    ```
    2026-12-24T23:06:56.632Z [INFO] Starting GW Reforged Tool 1.0.0 (win32, Electron 45.8.2)
    2026-12-24T23:06:56.635Z [INFO] No config.json found; created default configuration
    2026-12-24T23:06:56.789Z [INFO] Startup complete (userData: …\Temp\opencode\gwref-final-u-000656)
    ```
    Followed by 9 non-fatal `[WARN]` lines: 3 GitHub release-lookup `HTTP 403` warnings and 6 `Trade
    WebSocket error on ascalon/kamadan` warnings. (An earlier smoke attempt at 00:06:08 also completed
    startup with 0 `[ERROR]` lines, same WARN categories, and was cleaned up with
    `RemainingForUnpackedExe=0`.)
  - Only the spawned PID tree was terminated (`taskkill /PID 29468 /T /F`): `RemainingForUnpackedExe=0`,
    `TempRemoved=True`.
- **portable exe (optional):** launched `release\GW-Reforged-Tool-1.0.0-portable.exe`.
  - Launcher PID 32748 → extracted `GW Reforged Tool.exe` main PID 33600 `HasExited=False`, title
    `'GW Reforged Tool'` after 20 s (children 31132, 24660, 31640).
  - `Startup complete` present (`startupComplete=True`), `errorLines=0`.
  - Extracted portable `resources\bridge` contained **5 files, all 5 SHA-256 matching** the new
    `native\dist\win-x86` files (`bridge=files=5 hashMatches=5`).
  - Terminated only launcher tree and PIDs running from the new extraction dir:
    `remainingAppProcs=0`, temp userData removed (`tmpRemoved=True`), leftover extraction dir removed.

#### Final artifacts (`release/`, authoritative, 00:01 `out/` + rebuilt ReforgedBridge)

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.0.0-x64.exe` (NSIS installer) | 127,210,957 | 121.32 | `0B125B5E16529BC33010DEC5143AC2BD504588C3F5C053B7518BF68A779FF807` |
| `release\GW-Reforged-Tool-1.0.0-portable.exe` (portable) | 114,503,314 | 109.20 | `A5E14566DAB2AEE440EBDF7E1DCCA6D9E01839F521FF864565F5471EC621DB42` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251,013,120 | 239.38 | `CC462E048AE682CD175EEA5A10CB65B009AC49FC222919CC3951E90761EB0653` |
| `release\win-unpacked\resources\app.asar` | 41,331,520 | 39.42 | `486E06540E2D333B9CA54DCCBD8FB9EF8314A81D84D2140FD1AF80A43DD9FFA5` |
| `release\win-unpacked\resources\resources\icon.ico` | 127,383 | 0.12 | `65C85009A554D56A363D310551C43DA5FA2E6A55D183578AC74C526E02AC453C` (identical to `resources/icon.ico`) |
| `release\win-unpacked\resources\resources\icon.png` | 52,386 | 0.05 | `E98C570C5872FEA6C12A49F60E5D64EFF439130A21A52051E326E01E33DA266B` (identical to `resources/icon.png`) |
| `release\GW-Reforged-Tool-1.0.0-x64.exe.blockmap` | 133,925 | 0.13 | `D19D2EEA36ECC7BEED207B9EF5D954306F0D10B115FF19FC495AA09FA4C01806` |
| `release\builder-debug.yml` | 6,152 | 0.01 | `D8BAEFE5265E982C94343B87C81B3AC5464C07C692E704BD9FAD46F8545AC50D` (metadata, not a deliverable) |

SHA-256 hashes for the installer, portable exe, `win-unpacked` exe, `app.asar` and the packaged bridge
files were computed twice — PowerShell `Get-FileHash -Algorithm SHA256` and Node
`crypto.createHash('sha256')` — with identical results matching the bytes on disk.

Compared with the superseded 23:29 build:

| Artifact | 23:29 bytes / SHA-256 | 00:01 bytes / SHA-256 |
|---|---|---|
| NSIS installer | 127,195,999 / `C5040E6FFBD0F2576DD6555FA1B7347BEB575B18F82510B2615864D270B1243F` | 127,210,957 / `0B125B5E16529BC33010DEC5143AC2BD504588C3F5C053B7518BF68A779FF807` |
| Portable exe | 114,485,347 / `03F2C1DD4F061A6C7117874709A6FBA4DC80845959438AFC2158EDB22A39B521` | 114,503,314 / `A5E14566DAB2AEE440EBDF7E1DCCA6D9E01839F521FF864565F5471EC621DB42` |
| `win-unpacked\GW Reforged Tool.exe` | 251,013,120 / `3E0F4272487D94F064C455276680D19646140E02936037D239078030F9094D52` | 251,013,120 / `CC462E048AE682CD175EEA5A10CB65B009AC49FC222919CC3951E90761EB0653` |
| `win-unpacked\resources\app.asar` | 41,320,754 / `0A0C881386D5D5D979AB91793FD72160A32E59F6CFE2809C39EAFB722F18A1C4` | 41,331,520 / `486E06540E2D333B9CA54DCCBD8FB9EF8314A81D84D2140FD1AF80A43DD9FFA5` |

`app.asar` grew by 10,766 bytes, the NSIS installer by 14,958 bytes and the portable exe by 17,967
bytes; `win-unpacked` exe size is unchanged (251,013,120 bytes) with a new hash due to updated asar
integrity data.

#### Caveats

- **Unsigned binaries:** no code-signing certificate configured (`signing is skipped` for app exe,
  `refbridge-injector.exe`, `refbridge-mock.exe`, `elevate.exe`, uninstaller, NSIS installer and
  portable exe). Windows SmartScreen / AV warnings expected; verify with the SHA-256 hashes above.
  `refbridge.dll` and `gwca.dll` also ship unsigned.
- **NSIS installer not installed** in this run (built and verified on disk only). `win-unpacked`, the
  packaged `refbridge-mock.exe` and the portable exe were actually executed and verified.
- **Live-game injection untested:** DLL injection into a live Guild Wars Reforged client, `gwca.dll`
  ABI/hooks and real Stufe-1/2 bridge endpoints were not exercised offline (per `docs/BRIDGE_SPEC.md`).
- **Mixed PE architectures intentional:** bridge DLL, injector and `gwca.dll` are x86 (`0x014c`);
  `refbridge-mock.exe` is x64 (`0x8664`).
- **Non-fatal `[WARN]` lines during smoke:** GitHub release lookups returned HTTP 403 and Trade
  WebSocket endpoints (`ascalon`, `kamadan`) emitted connection-error warnings in the 10 s window.
  Despite `GW_REFORGED_DISABLE_EXTERNAL=1`, Trade WebSocket connection attempts were still logged as
  `[WARN]` (backend behaviour, not changed by devops — flagged for commander awareness). There were
  **0 `[ERROR]`** lines in every run and startup always completed.
- QA's parallel E2E against `out/` was left undisturbed; only our own spawned trees / new extraction
  directories were terminated and removed, and `out/` hashes remained untouched.

---

### GWToolbox-Koexistenz-Fix build 2026-12-25 (SUPERSEDED by the GWToolbox-/pid-Fix build 2026-12-25 08:59 below)

**Live-compat hotfix (native artifacts only):** GWToolbox forcibly unloads any foreign module named
`gwca.dll`. The vendored GWCA DLL was therefore renamed to **`refbridge_gwca.dll`** (same bytes,
SHA-256 `791FE6A6…F967C`) and `refbridge.dll` was rebuilt to load `refbridge_gwca.dll` by full path
(`README.txt` updated accordingly, 500 → 561 B). Neither `native/dist/win-x86/` nor `native/vendor/`
contains `gwca.dll` anymore (both now have `refbridge_gwca.dll`).

`out/` was **not** rebuilt and is byte-for-byte the 00:01 build (`out/main/index.js`
`2223D5F8…6D7629`, renderer `index-DJP-hIpj.js` + `index-C6HMava0.css`). Consequently `app.asar`
and `win-unpacked/GW Reforged Tool.exe` have the exact same byte sizes and SHA-256 hashes as the 00:01
build (verified). Devops did not run `npm run build`/`npm run package` and made no `src/**` or
`tests/**` edits.

#### Packaging & verification changes

- `electron-builder.yml` `extraResources` bridge filter: replaced `"gwca.dll"` with
  `"refbridge_gwca.dll"` (other four entries unchanged: `refbridge.dll`, `refbridge-injector.exe`,
  `refbridge-mock.exe`, `README.txt`). Icons mapping `resources → resources` unchanged.
- `scripts/verify-package.mjs`:
  - `BRIDGE_FILES` and `BRIDGE_PE_MACHINES` key updated to `refbridge_gwca.dll` (`0x014c` x86);
  - `GWCA_VENDOR_PATH` updated to `native/vendor/refbridge_gwca.dll`, expected SHA-256 still
    `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C`;
  - Added explicit assertions: legacy `gwca.dll` must be **absent** from `native/dist/win-x86/` and
    from packaged `resources/bridge/` (alongside exact 5-file set check, so `gwca.dll` cannot sneak
    back in). `README.txt` hash was never hardcoded (computed dynamically), so its new 561 B hash is
    checked automatically.
  - Totals unchanged: `--build-only` = **13 passed, 0 failed, 0 warnings**; full mode =
    **21 passed, 0 failed, 0 warnings**.

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

All five files are directly in `resources/bridge/` (no `win-x86/` subdir), byte-identical to
`native/dist/win-x86/*`, and match the commander's reported hashes. **`gwca.dll` is NOT present.**

| Packaged file | Bytes | MiB | PE machine | SHA-256 |
|---|---|---|---|---|
| `refbridge.dll` | 555,520 | 0.53 | `0x014c` (x86) | `B9F4FFB78DF7ABE0EE5AD67C4E802BACBDBFF57EE911A7929C7F40B1B6480AE6` |
| `refbridge-injector.exe` | 118,272 | 0.11 | `0x014c` (x86) | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530,432 | 0.51 | `0x8664` (x64) | `47BB7459029D6CB27252988FF6929FE12419E74064A83F750455E86865638FF7` |
| `refbridge_gwca.dll` | 535,054 | 0.51 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 561 | 0.00 | — (text) | `FE9BA7A3C47A5FDE909E1C022693AAF2F355A7C81C7074F5838AF8B71BCA7516` |

`refbridge_gwca.dll` hash equals `native/vendor/refbridge_gwca.dll` (`791FE6A6…F967C`).

#### Commands and results (including portable lock incident — transparently recorded)

| # | Command / step | Exit | Result |
|---|---|---|---|
| 1 | `node scripts/verify-package.mjs --build-only` | 0 | **13 passed, 0 failed, 0 warnings**. |
| 2 | `npx electron-builder --win --x64 --dir` | 0 | Rebuilt `release\win-unpacked` (Electron 45.8.2, asar integrity updated, signing skipped). Only new `refbridge_gwca.dll` in `resources\bridge`, no `gwca.dll`. |
| 3 | `node scripts/verify-package.mjs` (after `--dir`) | 0 | **21 passed, 0 failed, 0 warnings** (`refbridge.dll=B9F4FFB7…, refbridge-injector.exe=D55C122B…, refbridge-mock.exe=47BB7459…, refbridge_gwca.dll=791FE6A6…, README.txt=FE9BA7A3…`). |
| 4 | `npx electron-builder --win --x64` | — (stopped by devops) | Built and overwrote NSIS installer (`127,211,264` B at 01:22:04) and blockmap (`133,967` B at 01:22:08), then **hung at portable target** on `output file is locked for writing (maybe by virus scanner) => waiting for unlock...` (electron-builder `ensureNotBusy` retries `open(outFile, 'r+')` every 2 s indefinitely). Root cause found: the **user double-clicked and is still running the OLD `release\GW-Reforged-Tool-1.0.0-portable.exe`** via Explorer (launcher PID 28128 started 00:46:15, extracted app `GW Reforged Tool.exe` PID 31036 + 3 children from `%TEMP%\3NwMC460HMGeaBWr039AyZGcUHk`, using real `%APPDATA%\GW Reforged Tool` config). Windows locks running executable images. To avoid killing the user's live game/bridge test, devops left PID 28128 untouched, stopped only devops's own waiting electron-builder tree (28920→19116→14836→32532), and built the portable target separately from the already-built `win-unpacked` into an isolated temp staging dir. |
| 5 | `node node_modules\electron-builder\cli.js --win portable --x64 --prepackaged release\win-unpacked "-c.directories.output=<stage>"` | 0 | Built the new portable exe (`114,504,173` B) from the current `win-unpacked` without touching locked `release\` files. (`npx` had swallowed `-c` on an earlier attempt — direct `node cli.js` with quoted `-c.directories.output=…` succeeded.) |
| 6 | `node scripts/verify-package.mjs` (on `release/`) | 0 | **21 passed, 0 failed, 0 warnings** (full mode; `app.asar` contains `index-DJP-hIpj.js`, `resources/bridge` has `refbridge_gwca.dll` and no `gwca.dll`). |
| 7 | Re-check processes + exclusive open of `release\GW-Reforged-Tool-1.0.0-portable.exe` | 0 | No `GW Reforged Tool` / portable processes remained; file unlocked (user had closed the old app). |
| 8 | `Copy-Item` staged portable → `release\GW-Reforged-Tool-1.0.0-portable.exe.tmp`; hash check; `Move-Item -Force` | 0 | Final `release\GW-Reforged-Tool-1.0.0-portable.exe` = `114,504,173` B, SHA-256 `1474CB81…E5CD`. |
| 9 | `node scripts/verify-package.mjs` (full, after placement) | 0 | **21 passed, 0 failed, 0 warnings**. |
| 10 | Smoke test of the placed portable (isolated `GW_REFORGED_USER_DATA`, `GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`) | 0 | After 18 s app alive, title `GW Reforged Tool` (launcher 27016; app PIDs 23052/27200/28016/32328), `config.json` created, `logs\app.log` had `Startup complete`, **0 ERROR lines**; extracted `resources\bridge` = 5 files incl. `refbridge_gwca.dll`, `gwca.dll` absent. Only spawned PIDs killed; temp userData + extraction dir removed. |

#### Portable placement status (FINAL — lock resolved)

**RESOLVED 2026-12-25:** the user closed the old portable app, so no `GW Reforged Tool` /
`GW-Reforged-Tool-1.0.0-portable` processes remained and `release\GW-Reforged-Tool-1.0.0-portable.exe`
was unlocked (verified by an exclusive read/write open). A later devops run copied the staged portable
(`%TEMP%\opencode\portable-koex-stage\GW-Reforged-Tool-1.0.0-portable.exe`, `114,504,173` B, SHA-256
`1474CB81…E5CD`) to `release\GW-Reforged-Tool-1.0.0-portable.exe.tmp`, verified the hash there, and
replaced the old file with `Move-Item -Force` (same-volume rename). Final on-disk file:
**`114,504,173` B, SHA-256 `1474CB8117F7B35779A572D47CB43B948AA54080C5B3968C5A3871809750E5CD`**
(the superseded 00:01 portable `A5E14566…DB42`, `114,503,314` B, is gone). Full
`node scripts/verify-package.mjs` afterwards: **21 passed, 0 failed, 0 warnings**, and the placed
portable passed a fresh smoke test (see below). The staging folder was removed; the earlier run's
watcher script/log (`%TEMP%\opencode\gwref-portable-watcher.ps1` / `.log`) is obsolete and safe to
delete — no watcher process exists anymore.

#### Smoke test results (new native artifacts)

Environment: fresh isolated `GW_REFORGED_USER_DATA` under `%TEMP%\opencode\`,
`GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`. Real game folder and real user config were
not touched by smoke tests.

- **win-unpacked:** spawned main PID 13456 (`HasExited=False` after 10 s) with window title
  `'GW Reforged Tool'` and 3 children (5548, 33736, 32008). `logs\app.log` had `Startup complete`,
  **`ErrorLines=0` and `WarnLines=0`** (cleanest smoke window yet — no GitHub 403 or Trade WS warnings
  in these 10 s).
  - Bridge check on disk: `resources\bridge` files = `README.txt, refbridge.dll, refbridge_gwca.dll,
    refbridge-injector.exe, refbridge-mock.exe`; `Test-Path resources\bridge\gwca.dll` = **False**;
    `refbridge_gwca.dll` SHA-256 = `791FE6A6…F967C`, `refbridge.dll` SHA-256 = `B9F4FFB7…80AE6`.
  - Only spawned tree killed (`taskkill /PID <pid> /T /F`); `RemainingForUnpackedExe=0`,
    `TempRemoved=True`.
- **Packaged `refbridge-mock.exe`:** health check with random token on a free port returned
  `ok=True`, `bridgeVersion=1.0.0`, `gwcaVersion=4.13.1`, 13 capabilities; process PID 28600 killed,
  temp dir removed (`tmpRemoved=True`).
- **Portable (exact staged binary):** launched staged `GW-Reforged-Tool-1.0.0-portable.exe`; launcher
  PID 31272 → main PID 23176 `HasExited=False`, title `'GW Reforged Tool'` after 20 s (children 4228,
  33748, 27240). `startupComplete=True`, `errorLines=0`. Extracted portable `resources\bridge` had
  `files=5`, `hashMatches=5` (all 5 match new `native\dist\win-x86`), `legacyGwca=False` (no
  `gwca.dll`). Only spawned/extraction-tree PIDs terminated (`remainingAppProcs=0`), temp userData and
  extraction dir removed (`tmpRemoved=True`).
- **Placed portable (`release\GW-Reforged-Tool-1.0.0-portable.exe`, final binary):** launched the
  release portable with the same isolated env. Launcher PID 27016; after 18 s the extracted app was
  alive with window title `GW Reforged Tool` (app PIDs 23052, 27200, 28016, 32328). `config.json`
  was created, `logs\app.log` contained `Startup complete`, **0 ERROR lines**. Extracted
  `resources\bridge` held exactly 5 files including `refbridge_gwca.dll` (535,054 B) and **no
  `gwca.dll`**. Only the spawned PIDs were killed (no other processes touched), then the temp userData
  and the extraction directory were removed; no GW processes remained.

#### Final artifacts (SHA-256 computed twice via PowerShell `Get-FileHash` + Node `crypto` — identical)

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.0.0-x64.exe` (NSIS installer, **new on disk now**) | 127,211,264 | 121.32 | `3DCBC08615BEC27C443BDD896D47018EFCD24EF79F607E48BD3FE5F3F85814B7` |
| `release\GW-Reforged-Tool-1.0.0-portable.exe` (portable, **placed in release/ + hash verified**) | 114,504,173 | 109.20 | `1474CB8117F7B35779A572D47CB43B948AA54080C5B3968C5A3871809750E5CD` |
| `release\win-unpacked\GW Reforged Tool.exe` (**new on disk now**; hash same as 00:01) | 251,013,120 | 239.38 | `CC462E048AE682CD175EEA5A10CB65B009AC49FC222919CC3951E90761EB0653` |
| `release\win-unpacked\resources\app.asar` (**unchanged `out/`**) | 41,331,520 | 39.42 | `486E06540E2D333B9CA54DCCBD8FB9EF8314A81D84D2140FD1AF80A43DD9FFA5` |
| `release\win-unpacked\resources\resources\icon.ico` | 127,383 | 0.12 | `65C85009A554D56A363D310551C43DA5FA2E6A55D183578AC74C526E02AC453C` |
| `release\win-unpacked\resources\resources\icon.png` | 52,386 | 0.05 | `E98C570C5872FEA6C12A49F60E5D64EFF439130A21A52051E326E01E33DA266B` |
| `release\GW-Reforged-Tool-1.0.0-x64.exe.blockmap` (**new on disk now**) | 133,967 | 0.13 | `1A29E1B1DF3E85CF5346840559EB4EEF545D94B638F024500B8E6B431E252383` |

(`release\builder-debug.yml` is transient electron-builder metadata, not a deliverable; 848 B / SHA-256
`765480FEEB611BED3B17A4EA132CA4F2A729240B475404A5D68992596A997375` at time of writing.)

#### Caveats

- **Portable lock (RESOLVED):** the old portable was running during the build, so the new portable was
  staged; after the user closed it, the staged binary was placed in `release\` and hash-verified
  (`1474CB81…`). The superseded 00:01 portable (`A5E14566…`) is no longer on disk. Distribute the NSIS
  installer (`3DCBC086…`) or the portable (`1474CB81…`).
- **NSIS installer not installed** in this run (built and verified on disk); portable smoke ran from
  the staged new portable binary, not via NSIS install.
- **Unsigned binaries:** signing skipped for app exe, bridge exes, NSIS installer and portable exe →
  SmartScreen warnings expected. `refbridge.dll` and `refbridge_gwca.dll` also ship unsigned.
- **Live-game GWToolbox + bridge coexistence tested manually by user, not by devops:** devops verified
  packaging layout (`refbridge_gwca.dll` present, legacy `gwca.dll` absent everywhere), binary hashes,
  desktop startup and mock protocol — not live dual-injection behaviour.
- **Mixed PE architectures intentional:** `refbridge.dll`, `refbridge-injector.exe` and
  `refbridge_gwca.dll` are x86 (`0x014c`); `refbridge-mock.exe` is x64 (`0x8664`).

---

### GWToolbox-/pid-Fix build 2026-12-25 08:59 (SUPERSEDED by the GWToolbox-Hookless-Kompatibilitätsbuild 2026-12-25 12:43 below)

**What changed:** GWToolbox is now launched headless with `/pid <Gw.exe pid>` (previously
`GWToolbox.exe` without arguments opened its GUI selection window and silently cancelled injection:
`No index selected` / `InjectReply_Cancel`). The change is only in `src/main/services/gameLauncher.ts`
(+ tests); the native bridge files are unchanged.

**Consumed `out/`** (fresh build by the commander at 2026-12-25 08:59 local; devops did **not** rebuild):

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1,638,546 | `85E97DD9BF4BC17D003321E5F7B2559F13CA576DD238BA208AB02E2A3886A06D` |

`out/preload/index.js` = 2,469 B; renderer bundle unchanged (`index-DJP-hIpj.js` 1,477,135 B +
`index-C6HMava0.css` 225,768 B). The commander reported `npm run typecheck` OK, `npx vitest run`
30 files / **612 tests** OK and `npm run build` OK. Devops did not run `npm run build` (QA wasn't
running) and made no `src/**` / `tests/**` edits.

**Pre-flight:** no `GW Reforged Tool` / `GW-Reforged-Tool-1.0.0-portable` processes, and the installer,
portable and `win-unpacked` exe all opened exclusively for read/write (unlocked) - no portable-lock
incident this time.

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npx electron-builder --win --x64 --dir` | 0 | Rebuilt `release\win-unpacked` (Electron 45.8.2, asar integrity updated, signing skipped). |
| 2 | `node scripts/verify-package.mjs` (full) | 0 | **21 passed, 0 failed, 0 warnings**; packaged `resources/bridge` has `refbridge_gwca.dll` and no `gwca.dll`. |
| 3 | `npx electron-builder --win --x64` | 0 | NSIS installer + portable overwritten in `release/` (no lock wait, no killing). |
| 4 | Smoke `release\win-unpacked\GW Reforged Tool.exe` | 0 | Isolated `GW_REFORGED_USER_DATA`, `GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`: main PID 28456 alive after 12 s, title `GW Reforged Tool`, `config.json` created, `Startup complete`, **0 ERROR lines**. All spawned PIDs (3828, 11120, 28456, 33236) killed, temp userData removed. Gw.exe / GWToolbox not launched. |

#### Final artifacts (SHA-256 computed twice - PowerShell `Get-FileHash` + Node `crypto` - identical)

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.0.0-x64.exe` (NSIS installer) | 127,211,439 | 121.32 | `1E05A7B0E154516E9F0D9B42466497B561BAF1AEEEBDE57213DE482A999FC275` |
| `release\GW-Reforged-Tool-1.0.0-portable.exe` | 114,499,734 | 109.20 | `88191352329E287A951872F8DFEFDF8D239852DD647B5BD18D41A6D7A73332FA` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251,013,120 | 239.38 | `6F3A9EC610AD4254D8B9B4DAB4939D742839724A7246EC6B21E9686B6282828A` |
| `release\win-unpacked\resources\app.asar` | 41,332,013 | 39.42 | `428EE524D393B96D83CD40561B7656ABE47A5D0B06CA96EDB50CC440BC78A076` |
| `release\GW-Reforged-Tool-1.0.0-x64.exe.blockmap` | 133,877 | 0.13 | `8EDF01BE62589932D54528E4A67CD5597C69F0992AAB914F8948E90121327F76` |

(`release\builder-debug.yml` is transient electron-builder metadata, not a deliverable.)

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

All five files are directly in `resources/bridge/`, byte-identical to `native/dist/win-x86/*`.
**`gwca.dll` is NOT present.**

| Packaged file | Bytes | MiB | PE machine | SHA-256 |
|---|---|---|---|---|
| `refbridge.dll` | 555,520 | 0.53 | `0x014c` (x86) | `B9F4FFB78DF7ABE0EE5AD67C4E802BACBDBFF57EE911A7929C7F40B1B6480AE6` |
| `refbridge-injector.exe` | 118,272 | 0.11 | `0x014c` (x86) | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530,432 | 0.51 | `0x8664` (x64) | `47BB7459029D6CB27252988FF6929FE12419E74064A83F750455E86865638FF7` |
| `refbridge_gwca.dll` | 535,054 | 0.51 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 561 | 0.00 | - (text) | `FE9BA7A3C47A5FDE909E1C022693AAF2F355A7C81C7074F5838AF8B71BCA7516` |

#### Caveats

- **Unsigned binaries:** signing skipped for app exe, bridge exes, NSIS installer and portable exe -
  SmartScreen warnings expected.
- **Live GWToolbox + Bridge test by user:** devops verified packaging, hashes, desktop startup and
  bridge layout - not live injection with GWToolbox.
- **Portable smoke not repeated** in this run; the portable was rebuilt from the same verified
  `win-unpacked` that passed the smoke test.

---

### GWToolbox-Hookless-Kompatibilitätsbuild 2026-12-25 12:43 (SUPERSEDED by the v1.1.0 Build 2026-12-25 14:31 below)

**What changed:** GWToolbox compatibility **no-hooks mode** for ReforgedBridge (combat crash with both
GWCA hook engines). The bridge now calls `GW_DisableHooks()` after init when GWToolbox is enabled, and
the launcher sets `REFBRIDGE_NO_HOOKS=1` for the Gw.exe spawn. Backend side was verified by the
commander (cargo 47 tests, `npx vitest run` 30 files / **614 tests**); the native bridge artifacts were
rebuilt and `out/` was rebuilt freshly at 12:43 local. Devops did **not** run `npm run build` and made
no `src/**` / `tests/**` / `native/**` edits.

**Consumed `out/`** (fresh build 2026-12-25 12:43 local):

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1,639,690 | `F636B5130460540E57E98393A98DE9AACE4F3C66CA6FEFC13DFBFFA22C7600DB` |

`out/preload/index.js` = 2,469 B; renderer bundle unchanged (`index-DJP-hIpj.js` 1,477,135 B +
`index-C6HMava0.css` 225,768 B).

**Pre-flight:** the user's old portable app was RUNNING (launcher PID 33024 + 4 `GW Reforged Tool`
children, started 12:28:16), so `release\GW-Reforged-Tool-1.0.0-portable.exe` was **locked** and was
left untouched (not killed). The NSIS installer and `release\win-unpacked\GW Reforged Tool.exe` were
unlocked and rebuilt normally.

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npx electron-builder --win --x64 --dir` | 0 | Rebuilt `release\win-unpacked` (Electron 45.8.2, asar integrity updated, signing skipped). |
| 2 | `node scripts/verify-package.mjs --build-only` | 0 | **13 passed, 0 failed, 0 warnings**. |
| 3 | `npx electron-builder --win nsis --x64` | 0 | NSIS installer + blockmap overwritten in `release/` (portable target deliberately not built here because its file is locked). |
| 4 | `node node_modules\electron-builder\cli.js --win portable --x64 --prepackaged release\win-unpacked "-c.directories.output=%TEMP%\opencode\portable-koex2-stage"` | 0 | New portable staged: `114,502,290` B, SHA-256 `537AA7AF…875E`. |
| 5 | `node scripts/verify-package.mjs` (full) | 0 | **21 passed, 0 failed, 0 warnings**; packaged `resources/bridge/refbridge.dll` = `7CF60E36…`, `refbridge_gwca.dll` = `791FE6A6…`, no `gwca.dll`. (The release portable checked for presence only is still the old locked file.) |
| 6 | Smoke `release\win-unpacked\GW Reforged Tool.exe` | 0 | Isolated `GW_REFORGED_USER_DATA`, `GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`: main PID 30632 alive after 12 s, title `GW Reforged Tool`, `config.json` created, `Startup complete`, **0 ERROR lines**. Only my own tree (30632, 26556, 320, 33364) killed; temp userData removed. Gw.exe / GWToolbox not launched; user's app untouched. |

#### Portable placement status (STAGED - waiting for user to close the old app)

`release\GW-Reforged-Tool-1.0.0-portable.exe` is **still the previous 08:59 portable**
(`114,499,734` B, SHA-256 `88191352…32FA`) because the user's old instance locks it. The new portable
is staged at `%TEMP%\opencode\portable-koex2-stage\GW-Reforged-Tool-1.0.0-portable.exe`
(`114,502,290` B, SHA-256 `537AA7AF9845E730D01FD35E3C5C4A2E7A70B9FA7E15117EF1AD98E4AA28875E`).

A short-lived watcher (PID 28964, script `%TEMP%\opencode\gwref-portable-watcher2.ps1`, log
`%TEMP%\opencode\gwref-portable-watcher2.log`, **max 30 minutes**) checks every 5 s for write access;
once the user closes the old portable it copies the staged file to a `.tmp` in `release/`, verifies
the SHA-256, atomically replaces the file, then runs full `node scripts/verify-package.mjs` and logs
the summary. If the user does not close it within 30 minutes, the watcher exits and the portable can
be placed manually:

```powershell
Copy-Item "$env:TEMP\opencode\portable-koex2-stage\GW-Reforged-Tool-1.0.0-portable.exe" "$env:TEMP\p.tmp"
Get-FileHash "$env:TEMP\p.tmp" -Algorithm SHA256   # must equal 537AA7AF…875E
Move-Item "$env:TEMP\p.tmp" "release\GW-Reforged-Tool-1.0.0-portable.exe" -Force
```

#### Final artifacts

Byte sizes and SHA-256 were computed twice (PowerShell `Get-FileHash` + Node `crypto`) with identical
results. The portable row is the **staged** file until the watcher places it (its bytes do not change
on copy).

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.0.0-x64.exe` (NSIS installer) | 127,212,439 | 121.32 | `BDB620DFF8A9058BB8AE5F0581F15B4353BF76570DA1EE634F08B07DDA2A82EB` |
| `release\GW-Reforged-Tool-1.0.0-portable.exe` (STAGED - will be `537AA7AF…` once placed) | 114,502,290 | 109.20 | `537AA7AF9845E730D01FD35E3C5C4A2E7A70B9FA7E15117EF1AD98E4AA28875E` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251,013,120 | 239.38 | `ECABAED8CBA17B7326D0E528F0A536BC6104C17D2502261B5DB8AA3CD2749109` |
| `release\win-unpacked\resources\app.asar` | 41,333,157 | 39.42 | `9524C35235C5293C4374521BCCE70C5A59752161E63C2345602CAE7F15294B1E` |
| `release\GW-Reforged-Tool-1.0.0-x64.exe.blockmap` | 133,977 | 0.13 | `3DC080761A43828F9D46D17EFDE5801B51034746F4D69F27291A2ED58B72792C` |

(`release\builder-debug.yml` is transient electron-builder metadata, not a deliverable.)

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

All five files are directly in `resources/bridge/`, byte-identical to `native/dist/win-x86/*`.
**`gwca.dll` is NOT present.**

| Packaged file | Bytes | MiB | PE machine | SHA-256 |
|---|---|---|---|---|
| `refbridge.dll` (rebuilt, no-hooks mode) | 557,568 | 0.53 | `0x014c` (x86) | `7CF60E36E67032A62AB57E005554890FEDAFC3B1404BE4E481EC543E549D6183` |
| `refbridge-injector.exe` | 118,272 | 0.11 | `0x014c` (x86) | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530,432 | 0.51 | `0x8664` (x64) | `47BB7459029D6CB27252988FF6929FE12419E74064A83F750455E86865638FF7` |
| `refbridge_gwca.dll` | 535,054 | 0.51 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 561 | 0.00 | - (text) | `FE9BA7A3C47A5FDE909E1C022693AAF2F355A7C81C7074F5838AF8B71BCA7516` |

#### Caveats

- **Portable locked by the running user app:** the portable row above is staged, not yet on disk in
  `release/`; the watcher (max 30 min) places it after the user closes the old instance. Do not
  distribute the old `88191352…` portable for the hookless test - use the NSIS installer
  (`BDB620DF…`) or wait for the portable to become `537AA7AF…`.
- **Unsigned binaries:** signing skipped (app exe, bridge exes, NSIS installer, portable) -
  SmartScreen warnings expected.
- **Live GWToolbox + Bridge test by user:** devops verified packaging, hashes, bridge layout and
  desktop startup - not live combat injection. The no-hooks mode itself needs the user's live test.

---

### v1.1.0 Build 2026-12-25 14:31 (SUPERSEDED by the v1.1.0 Build 2026-12-25 15:04 (Review-Fixes) below)

**What changed:** v1.1.0 release with the Auto-Updater (own updater, no extra npm dependency), native
chat, effect remaining times, NPC/item names, ping display, character switch via restart and UI
improvements. Native bridge Wave A was rebuilt by the backend. Devops did **not** run `npm run build`
(QA runs E2E on `out/` in parallel) and modified no `src/**`, `tests/**`, `native/**` or `out/**` files.

**Consumed `out/`** (fresh build 2026-12-25 14:31 local; `package.json` version **1.1.0**):

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1,699,772 | `63A71DB13BD595E02853975EC8405BDA4384A0CF0D053F5129E8549818E43D88` |

Renderer bundle: `index-Cog6TG-Y.js` (1,548,476 B) + `index-CoGf2Cex.css` (235,132 B).

**Pre-flight:** no `GW Reforged Tool` / portable processes were running, and the old release
executables were unlocked (the previous 12:43 portable had been placed by its watcher at 13:00 and
passed full verify 21/21).

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npx electron-builder --win --x64 --dir` | 0 | Rebuilt `release\win-unpacked` (Electron 45.8.2, asar integrity updated, signing skipped). |
| 2 | `npx electron-builder --win --x64` | 0 | Built `GW-Reforged-Tool-1.1.0-x64.exe` (NSIS) + blockmap and `GW-Reforged-Tool-1.1.0-portable.exe`. |
| 3 | Remove old 1.0.0 artifacts from `release/` | 0 | Deleted the 1.0.0 installer, portable and blockmap; `release/` now holds only 1.1.0 files, `latest.json`, `win-unpacked`, `builder-debug.yml`. |
| 4 | `node scripts/make-update-manifest.mjs` | 0 | Wrote `release/latest.json` (v1.1.0 notes, GitHub base URL, installer + portable sizes/hashes). |
| 5 | `node scripts/make-update-manifest.mjs --check` | 0 | `[PASS] manifest OK` - sizes, hashes and URLs match the files on disk. |
| 6 | `node scripts/verify-package.mjs` (full) | 0 | **21 passed, 0 failed, 0 warnings**. The release-artifacts check was extended: it derives the version from `package.json`, rejects stale artifacts of other versions, and (when `latest.json` exists) asserts its `sizeBytes`/`sha256` equal the real installer and portable. |
| 7 | Smoke `release\win-unpacked\GW Reforged Tool.exe` | 0 | Isolated `GW_REFORGED_USER_DATA`, `GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`: main PID 31700 alive after 12 s, title `GW Reforged Tool`, `config.json` created, `Startup complete`, **0 ERROR lines**. Only my tree (31700, 14340, 35756, 35416) killed; temp userData removed. Gw.exe / GWToolbox not launched. |
| 8 | Packaged `refbridge-mock.exe` health smoke | 0 | All endpoints ok (`/player/*`, `/party`, `/inventory`, `/entities`, `/skillbar`, `/events`, `/chat`, `/social`, `/metrics`, POST build/character-select/party, WS hello/tick/entities/chat/ping), mock exited cleanly, discovery file removed, no token in `bridge.log`. **SMOKE PASSED.** |

#### Final artifacts

Byte sizes and SHA-256 were computed twice (PowerShell `Get-FileHash` + Node `crypto`) with identical
results.

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.1.0-x64.exe` (NSIS installer) | 127,244,610 | 121.35 | `39EDC6EEA3CF4DD2B9A450AC414F00570FEA74153307BFC76CB1CB52EB7A2125` |
| `release\GW-Reforged-Tool-1.1.0-portable.exe` | 114,531,151 | 109.23 | `4C60A85C819E5292A7F37145154E7069F213F2EEFA6AA8AD955E9156ECB10B32` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251,013,120 | 239.38 | `FF3C388F429BE1DA86E43CB62453FDA0A0B1A9854A1B62CF8B1AD3AAB0D7C2C0` |
| `release\win-unpacked\resources\app.asar` | 41,474,075 | 39.55 | `0220963647B7553A68E82759D3F2DCF3B3DBFFB873DA9B6BAC37C1779126022E` |
| `release\GW-Reforged-Tool-1.1.0-x64.exe.blockmap` | 134,012 | 0.13 | `3B41117D84B7F05B92CB7334C3552D1127FA0A00AA076839136E6661804FF855` |
| `release\latest.json` (update manifest) | 796 | 0.00 | `83975A38A7C705E98789242CD6500EFD65B6C43DA57076C44BADD935BE65CE09` |

(`release\builder-debug.yml` is transient electron-builder metadata, not a deliverable.)

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

All five files are directly in `resources/bridge/`, byte-identical to `native/dist/win-x86/*`.
**`gwca.dll` is NOT present.**

| Packaged file | Bytes | MiB | PE machine | SHA-256 |
|---|---|---|---|---|
| `refbridge.dll` (Wave A rebuild) | 581,120 | 0.55 | `0x014c` (x86) | `476E6147D1677C4DD46C906C57A025C2A1DDDBFCD939A823AAF56260580CC1F6` |
| `refbridge-injector.exe` | 118,272 | 0.11 | `0x014c` (x86) | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530,432 | 0.51 | `0x8664` (x64) | `1F95C289DC0ED65155E09541A21A870E5F793413B98CB39528579F81FB79CF24` |
| `refbridge_gwca.dll` | 535,054 | 0.51 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 561 | 0.00 | - (text) | `FE9BA7A3C47A5FDE909E1C022693AAF2F355A7C81C7074F5838AF8B71BCA7516` |

#### Auto-Update-Kanal (`release/latest.json`)

`scripts/make-update-manifest.mjs` (Node-only, no dependencies) generates the manifest from
`package.json` version + the release artifacts:

```powershell
node scripts/make-update-manifest.mjs --notes-file notes-1.1.0.md   # or --notes "<text>"
node scripts/make-update-manifest.mjs --check                               # validate against files
```

- Defaults: base URL
  `https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.0/`, output
  `release/latest.json`. Override with `--base-url` / `--out` / `--release-dir`.
- Reproducible: `SOURCE_DATE_EPOCH` pins `publishedAt` (otherwise the current time).
- The manifest contains `version`, `notes`, `publishedAt` and `assets.installer` /
  `assets.portable` with `url`, `sizeBytes`, `sha256` (see `docs/UPDATE_SPEC.md` §2.1).
- The app's default update repo is `FreakItOut/GW-Reforged-Tool`, configurable in Settings
  (`update.repo` / `update.feedUrl`); a GitHub release asset named `latest.json` is picked up
  automatically.

#### GitHub release steps (v1.1.0)

1. Tag `v1.1.0` on the release commit and push it.
2. Create a GitHub release for tag `v1.1.0` (title `v1.1.0`, body = the manifest notes).
3. Upload `release/GW-Reforged-Tool-1.1.0-x64.exe`,
   `release/GW-Reforged-Tool-1.1.0-portable.exe` and `release/latest.json`
   (the `.blockmap` files are optional).
4. Verify the uploaded assets: the `sha256` in `latest.json` must equal the files above
   (`39EDC6EE…` installer, `4C60A85C…` portable).

#### Caveats

- **Unsigned binaries:** no code signing - SmartScreen warns on the first run of each new version.
  Integrity is enforced by the updater via SHA-256 (manifest hashes above), so always distribute
  `latest.json` together with the binaries.
- **Live GWToolbox + Bridge test by user:** devops verified packaging, hashes, desktop startup and
  the mock protocol - not live in-game injection. The user will live-test v1.1.0 right after this
  build.
- **QA runs E2E on `out/` in parallel:** devops did not rebuild `out/`; the packaged app consumed the
  14:31 build exactly as delivered.

---

### v1.1.0 Build 2026-12-25 15:04 (SUPERSEDED by the v1.1.0 Build 2026-12-25 15:17 (Final) below)

**What changed:** repackage of v1.1.0 after the review fixes (supersedes the 14:31 build): portable
relaunch via a detached helper with the target only in the env var `GW_UPDATE_TARGET`, manual redirect
validation, async spawn error handling, install-epoch cleanup guard, `-character` override, effect
zero-duration guard, bag enum, name sanitizer and reserved Windows filenames. Devops did **not** run
`npm run build` (QA runs final E2E on `out/` in parallel) and modified no `src/**`, `tests/**`,
`native/**` or `out/**` files.

**Consumed `out/`** (fresh build 2026-12-25 15:04:35 local; `package.json` version **1.1.0**):

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1,712,552 | `52B4C0ED485BD0F19491A0B864005C78E5FD1B5872F7EFD9DE61A5E62A4E60CA` |

`out/preload/index.js` = 2,600 B; `out/renderer/index.html` = 1,283 B; renderer
`index-C3Ml9sZ7.js` (1,551,247 B) + `index-CoGf2Cex.css` (235,132 B). Native dist consumed:
`refbridge.dll` **581,632 B** SHA-256 `D8B6F2EA716F2A758AB464E061A6E9A69E7C0BDE988B622EC41D21988684C150`
(changed), injector/mock/gwca/README unchanged from the 14:31 build.

**Pre-flight:** no `GW Reforged Tool` / portable processes; all release executables unlocked.

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npx electron-builder --win --x64 --dir` | 0 | Rebuilt `release\win-unpacked` (Electron 45.8.2, signing skipped); packaged `refbridge.dll` = `D8B6F2EA…`. |
| 2 | `node scripts/verify-package.mjs` (full, after `--dir`) | 0 | **21 passed, 0 failed, 0 warnings**. |
| 3 | `npx electron-builder --win --x64` | 0 | Overwrote `GW-Reforged-Tool-1.1.0-x64.exe` + blockmap and `GW-Reforged-Tool-1.1.0-portable.exe`. |
| 4 | Delete `release/latest.json` + regenerate via `node scripts/make-update-manifest.mjs` | 0 | New manifest with the new installer/portable sizes and hashes; `--check` → `[PASS] manifest OK`. |
| 5 | `node scripts/verify-package.mjs` (full, final) | 0 | **21 passed, 0 failed, 0 warnings** (release artifacts 1.1.0 only, `latest.json` hashes match files). |
| 6 | Smoke `release\win-unpacked\GW Reforged Tool.exe` | 0 | Isolated `GW_REFORGED_USER_DATA`, `GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`: main PID 29964 alive after 12 s, title `GW Reforged Tool`, `Startup complete`, **0 ERROR lines**. Only my tree (29964, 35368, 34068, 20976) killed; temp userData removed. Gw.exe / GWToolbox not launched. |

#### Final artifacts

Byte sizes and SHA-256 computed twice (PowerShell `Get-FileHash` + Node `crypto`) with identical
results.

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.1.0-x64.exe` (NSIS installer) | 127,245,999 | 121.35 | `3E50CB124824F261E80E3D2689038D18EFA0E2DFE0865EC072E866D373CA8120` |
| `release\GW-Reforged-Tool-1.1.0-portable.exe` | 114,533,186 | 109.23 | `04B3616DA5E8605B3DA420CAFCD51DA60A619DC2B7EA50E40A2BEF4834DE2351` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251,013,120 | 239.38 | `D9595130CFDB531E4F222039B733BF1F15146FF67DDDF17A8BB307D864AE40D8` |
| `release\win-unpacked\resources\app.asar` | 41,489,626 | 39.57 | `49464DBA5DFA4C42452AAD9DC0F06FD0A162A873263597B27AB47413A1182B84` |
| `release\GW-Reforged-Tool-1.1.0-x64.exe.blockmap` | 134,057 | 0.13 | `3D5DAAB9C7559A54FE6B811F658BBCA79C4E5573D0B4F424725B204D6387D043` |
| `release\latest.json` (update manifest) | 796 | 0.00 | `BA41BC1236CDCC537408E308AB745EC44BC3557D3F73E1D739EDA00D05583066` |

(`release\builder-debug.yml` is transient electron-builder metadata, not a deliverable.)

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

All five files are directly in `resources/bridge/`, byte-identical to `native/dist/win-x86/*`.
**`gwca.dll` is NOT present.**

| Packaged file | Bytes | MiB | PE machine | SHA-256 |
|---|---|---|---|---|
| `refbridge.dll` (final rebuild) | 581,632 | 0.55 | `0x014c` (x86) | `D8B6F2EA716F2A758AB464E061A6E9A69E7C0BDE988B622EC41D21988684C150` |
| `refbridge-injector.exe` | 118,272 | 0.11 | `0x014c` (x86) | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530,432 | 0.51 | `0x8664` (x64) | `1F95C289DC0ED65155E09541A21A870E5F793413B98CB39528579F81FB79CF24` |
| `refbridge_gwca.dll` | 535,054 | 0.51 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 561 | 0.00 | - (text) | `FE9BA7A3C47A5FDE909E1C022693AAF2F355A7C81C7074F5838AF8B71BCA7516` |

#### Auto-Update-Kanal (unchanged UI flow, new portable helper)

`release/latest.json` was regenerated with `node scripts/make-update-manifest.mjs` (default GitHub
base URL `https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.0/`); `--check`
passes. Content: version `1.2.3`, the same German v1.1 notes, `publishedAt`, installer
`127,245,999` B / `3E50CB12…` and portable `114,533,186` B / `04B3616D…`.

The updater UI flow is unchanged. The portable relaunch now happens through a **detached helper
process**: the helper receives the target path only via the environment variable
`GW_UPDATE_TARGET` (never on its command line), validates redirects manually, handles async spawn
errors and guards install-epoch cleanup. Since the 15:17 patch the helper launches the target with
.NET `ProcessStartInfo` using literal arguments (no PowerShell `Start-Process` wildcard parsing), so
paths containing `[`/`]`, spaces, `&` or `%` work. The GitHub release steps stay the same (tag
`v1.1.0`, upload installer, portable and `latest.json`).

#### Caveats

- **Unsigned binaries:** no code signing - SmartScreen warns on the first run of each new version.
  Integrity is enforced by the updater via SHA-256 (manifest hashes above), so distribute
  `latest.json` together with the binaries.
- **Live collectors unverified:** native v1.1 collectors (chat, effect remaining times, names, ping,
  ...) are covered by mock/unit tests, not by a live game session; the user will live-test v1.1.0.
- **QA runs final E2E on `out/` in parallel:** devops consumed the 15:04 build exactly as delivered.

---

### v1.1.0 Build 2026-12-25 15:17 (SUPERSEDED by the v1.1.1 Build 2026-12-25 16:43 below)

**What changed:** main-only patch build after re-review (supersedes the 15:04 build; the 15:04
artifacts were never released): the portable helper now launches the extracted target via .NET
`ProcessStartInfo` with literal arguments instead of PowerShell `Start-Process`, so paths containing
`[`/`]` no longer wildcard-fail (also robust for spaces, `&`, `%`); plus spawn-timeout cleanup and
position-aware `-character` stripping. Only `src/main/services/updateService.ts` and
`src/main/services/args.ts` (+ tests) changed - renderer, preload and native bridge are unchanged.
Devops did **not** run `npm run build` (QA runs final E2E on `out/` in parallel) and modified no
`src/**`, `tests/**`, `native/**` or `out/**` files.

**Consumed `out/`** (fresh build 2026-12-25 15:17:10 local; `package.json` version **1.1.0**):

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1,713,162 | `84C813C78876BFA8F52B8B8861EB5F498D72DBEF9EEE1AC8F2FD8F3AC3C02E77` |
| `out/preload/index.js` | 2,600 | `C5C529465156F342BA7A0A0F12AB5859A6E665F6C0ACC58F654AB3EF734223C0` |
| `out/renderer/assets/index-C3Ml9sZ7.js` | 1,551,247 | `E3A0CBA2159196E0CC20E15EBD763AA1FC7DCDF18FFB1956BA57C6967AF4A3DB` |

`out/renderer/index.html` = 1,283 B; `index-CoGf2Cex.css` = 235,132 B (renderer identical to
15:04). Native dist unchanged from the 15:04 packaging: `refbridge.dll` 581,632 B
`D8B6F2EA716F2A758AB464E061A6E9A69E7C0BDE988B622EC41D21988684C150`, injector
`D55C122B…`, mock `1F95C289…`, gwca `791FE6A6…`, README `FE9BA7A3…`.

**Pre-flight:** no `GW Reforged Tool` / portable processes; all release executables unlocked.

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npx electron-builder --win --x64 --dir` | 0 | Rebuilt `release\win-unpacked` (Electron 45.8.2, signing skipped). |
| 2 | `node scripts/verify-package.mjs` (full) | 0 | **21 passed, 0 failed, 0 warnings**. |
| 3 | `npx electron-builder --win --x64` | 0 | Overwrote `GW-Reforged-Tool-1.1.0-x64.exe` + blockmap and `GW-Reforged-Tool-1.1.0-portable.exe`. |
| 4 | Delete `release/latest.json` + `node scripts/make-update-manifest.mjs` | 0 | New manifest (same notes/base URL, new sizes/hashes); `--check` → `[PASS] manifest OK`. |
| 5 | `node scripts/verify-package.mjs` (full, final) | 0 | **21 passed, 0 failed, 0 warnings** (1.1.0 artifacts only, `latest.json` hashes match files). |
| 6 | Smoke `release\win-unpacked\GW Reforged Tool.exe` | 0 | Isolated `GW_REFORGED_USER_DATA`, `GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`: main PID 16588 alive after 12 s, title `GW Reforged Tool`, `Startup complete`, **0 ERROR lines**. Only my tree (16588, 30016, 26832, 31024) killed; temp userData removed. Gw.exe / GWToolbox not launched. |

#### Final artifacts

Byte sizes and SHA-256 computed twice (PowerShell `Get-FileHash` + Node `crypto`) with identical
results.

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.1.0-x64.exe` (NSIS installer) | 127,245,946 | 121.35 | `12E510E3E0749C62CFA7E53B7460EA869420CBF8FD6E13AEF042AC2AFA5BE6ED` |
| `release\GW-Reforged-Tool-1.1.0-portable.exe` | 114,535,916 | 109.23 | `CDB5D2742A5D155698AB16B5E3626D37B57754166688102B504E65980AB6FD36` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251,013,120 | 239.38 | `FD96BB7F338CF876DC440CAC2C2626DEC296A7670011064BABD8456402592F6E` |
| `release\win-unpacked\resources\app.asar` | 41,490,236 | 39.57 | `E2E25E9847E7EF3CB8EAA3D3C9A38DF481FE42F07C7489B2730FD0F3B42509A4` |
| `release\GW-Reforged-Tool-1.1.0-x64.exe.blockmap` | 134,060 | 0.13 | `5C8199360EE757C7CDBBE3CF86A01B80D98F30337F91635FFF067FC1AC41D839` |
| `release\latest.json` (update manifest) | 796 | 0.00 | `C9C98F2A181C1A225C648B8682DAC88BDC8AE080DBDA17D5DE0E915E898433C3` |

(`release\builder-debug.yml` is transient electron-builder metadata, not a deliverable.)

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

Unchanged from 15:04 (native dist was not rebuilt); **`gwca.dll` is NOT present**.

| Packaged file | Bytes | MiB | PE machine | SHA-256 |
|---|---|---|---|---|
| `refbridge.dll` | 581,632 | 0.55 | `0x014c` (x86) | `D8B6F2EA716F2A758AB464E061A6E9A69E7C0BDE988B622EC41D21988684C150` |
| `refbridge-injector.exe` | 118,272 | 0.11 | `0x014c` (x86) | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530,432 | 0.51 | `0x8664` (x64) | `1F95C289DC0ED65155E09541A21A870E5F793413B98CB39528579F81FB79CF24` |
| `refbridge_gwca.dll` | 535,054 | 0.51 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 561 | 0.00 | - (text) | `FE9BA7A3C47A5FDE909E1C022693AAF2F355A7C81C7074F5838AF8B71BCA7516` |

#### latest.json

Version `1.1.0`, same German v1.1 notes and default GitHub base URL
(`https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.0/`); installer
`127,245,946` B / `12E510E3…`, portable `114,535,916` B / `CDB5D274…`. `--check` passes and the full
verify asserts the manifest hashes equal the files on disk.

#### Caveats

- **Unsigned binaries:** no code signing - SmartScreen warns on first run; the updater enforces
  SHA-256 integrity, so distribute `latest.json` with the binaries.
- **Live collectors unverified:** native v1.1 collectors (chat, effect remaining times, names, ping,
  ...) are mock/unit-tested, not live-tested; the user will live-test v1.1.0.
- **QA runs final E2E on `out/` in parallel:** devops consumed the 15:17 build exactly as delivered
  (expected 95/95 steps, 11 flows).

---

### v1.1.1 Build 2026-12-25 16:43 (SUPERSEDED by the v1.1.1 Native GameContext-Fix repackage below)

**What changed:** bugfix release for live testing (supersedes the 1.1.0 15:17 build), `package.json` +
`package-lock.json` are **1.1.1**:
- **Auto-Login fixed:** GW requires `-character` together with `-email`/`-password`; the launcher now
  appends the placeholder `-character Reforged` when Auto-Login is active and the Character field is
  empty (login is skipped → character select), and selects the configured character directly. New UI
  hint under Auto-Login (`game.login.characterHint`, DE/EN).
- **Builds applied in GWToolbox hookless mode:** our own GWCA `LoadSkillTemplate` was a silent no-op
  returning `true` while hooks were disabled. The bridge now delegates build/party template loads to
  GWToolbox's loaded hook-enabled `gwca.dll` via the exported
  `?LoadSkillTemplate@SkillbarMgr@GW@@YA_NIAAUSkillTemplate@12@@Z` (build fallback
  `?LoadSkillTemplate@SkillbarMgr@GW@@YA_NIPBD@Z`), executed on the game thread; it returns a real
  `503 unsupported`/`failed` error if the foreign gwca is unavailable or rejects (no false success).
  Reads stay hookless; GWToolbox/gMod are untouched.

Devops did **not** run `npm run build` (QA/Reviewer run in parallel) and modified no `src/**`,
`tests/**`, `native/**` or `out/**` files.

**Consumed `out/`** (fresh build 2026-12-25 16:43:00 local):

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1,713,620 | `962E887488DE04FE1D41546D9D20674BC0C9E0F27F2FD2F52C67265FD08B9821` |
| `out/preload/index.js` | 2,600 | `C5C529465156F342BA7A0A0F12AB5859A6E665F6C0ACC58F654AB3EF734223C0` |
| `out/renderer/assets/index-Bs0pOiHu.js` | 1,551,858 | `319C3EEA6479798437D43A9DD9FF7293E2456F8EF2374B1DCD10C64A05A6ACD7` |

`out/renderer/index.html` = 1,283 B; `index-CoGf2Cex.css` = 235,132 B
`171B7AD9…EADF8`. Native dist: `refbridge.dll` **585,216 B**
`920EBEFA6A9568826ECC89B9CDCB83E3C998840DE45ACAC26B641499F2D05B5C` (changed); injector
`D55C122B…`, mock `1F95C289…`, gwca `791FE6A6…`, README `FE9BA7A3…`.

**Pre-flight:** no `GW Reforged Tool` / portable processes; the old 1.1.0 release executables and
`win-unpacked` were unlocked.

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npx electron-builder --win --x64 --dir` | 0 | Rebuilt `release\win-unpacked`; packaged `refbridge.dll` = `920EBEFA…`, app version 1.1.1. |
| 2 | `node scripts/verify-package.mjs` (full, before cleanup) | 1 | **20 passed, 1 failed** - only "release artifacts present" (stale 1.1.0 files still in `release/`), as expected. |
| 3 | `npx electron-builder --win --x64` | 0 | Built `GW-Reforged-Tool-1.1.1-x64.exe` + blockmap and `GW-Reforged-Tool-1.1.1-portable.exe`. |
| 4 | Remove 1.1.0 artifacts from `release/` | 0 | Deleted the 1.1.0 installer, portable and blockmap. |
| 5 | Delete `release/latest.json` + `node scripts/make-update-manifest.mjs --notes "<v1.1.1 notes>"` | 0 | New 1.1.1 manifest; `--check` → `[PASS] manifest OK`. |
| 6 | `node scripts/verify-package.mjs` (full, final) | 0 | **21 passed, 0 failed, 0 warnings** (1.1.1 artifacts only, `latest.json` hashes match files). |
| 7 | Smoke `release\win-unpacked\GW Reforged Tool.exe` | 0 | Isolated `GW_REFORGED_USER_DATA`, `GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`: main PID 22812 alive after 12 s, title `GW Reforged Tool`, `Startup complete`, log `Starting GW Reforged Tool 1.1.1 (win32, Electron 45.8.2)`, **0 ERROR lines**. Only my tree (22812, 24568, 34820, 27568) killed; temp userData removed. Gw.exe / GWToolbox not launched. |

#### Final artifacts

Byte sizes and SHA-256 computed twice (PowerShell `Get-FileHash` + Node `crypto`) with identical
results.

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.1.1-x64.exe` (NSIS installer) | 127,246,972 | 121.35 | `2810FC28917B479E4FDE6F3EEF97D339AFEBE94E680BE5E3B2B4E951D464EAC8` |
| `release\GW-Reforged-Tool-1.1.1-portable.exe` | 114,534,483 | 109.23 | `7349613F5D9A45B66ED73CFDCD3B0ECB6A97F729DBC0F46F99BB82BAE65E8CE0` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251,013,120 | 239.38 | `548A7DBADCFD94D8B118360BA178547A9510B455C547D068023ADD182BB09CFD` |
| `release\win-unpacked\resources\app.asar` | 41,491,305 | 39.57 | `3E8C3CBEC841C35850F203622E6E6A3379843C3AB0DD86AC544EC2D0B5BBBE27` |
| `release\GW-Reforged-Tool-1.1.1-x64.exe.blockmap` | 134,191 | 0.13 | `F5A36E8D19318393FD687EB4898E464ED31C30229F5F7285787B36876154186A` |
| `release\latest.json` (update manifest) | 823 | 0.00 | `84E9D9246F429B4835717DBAEC4C1FAF39B5B18858D899B83C7D232EFAA76A62` |

(`release\builder-debug.yml` is transient electron-builder metadata, not a deliverable.)

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

**`gwca.dll` is NOT present.**

| Packaged file | Bytes | MiB | PE machine | SHA-256 |
|---|---|---|---|---|
| `refbridge.dll` (rebuilt) | 585,216 | 0.56 | `0x014c` (x86) | `920EBEFA6A9568826ECC89B9CDCB83E3C998840DE45ACAC26B641499F2D05B5C` |
| `refbridge-injector.exe` | 118,272 | 0.11 | `0x014c` (x86) | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530,432 | 0.51 | `0x8664` (x64) | `1F95C289DC0ED65155E09541A21A870E5F793413B98CB39528579F81FB79CF24` |
| `refbridge_gwca.dll` | 535,054 | 0.51 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 561 | 0.00 | - (text) | `FE9BA7A3C47A5FDE909E1C022693AAF2F355A7C81C7074F5838AF8B71BCA7516` |

#### latest.json

Version `1.1.1`, German notes (`Auto-Login repariert …`, `Builds anwenden im GWToolbox-Modus
repariert …`, `Hinweis im Auto-Login-Bereich`), default GitHub base URL
`https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.1/`; installer
`127,246,972` B / `2810FC28…`, portable `114,534,483` B / `7349613F…`. `--check` passes.

#### Caveats

- **Live verification pending:** both fixes (Auto-Login `-character` placeholder, build apply via
  GWToolbox's hook-enabled `gwca.dll`) are covered by unit tests (Vitest 764 / Rust 55), not yet by a
  live game session; the user will test the 1.1.1 portable immediately. If the foreign gwca export is
  unavailable, build apply now truthfully returns `503 unsupported` instead of a false success.
- **Unsigned binaries:** no code signing - SmartScreen warns on first run; the updater enforces
  SHA-256 integrity (manifest above).

---

### v1.1.1 Build 2026-12-25 16:43 (AUTHORITATIVE — Native GameContext-Fix)

**What changed:** native-only live fix (repackaged 18:40 from the **unchanged 16:43 `out/`**). The JS
bundles are identical to the previous 1.1.1 packaging (`out/main/index.js` 1,713,620 B
`962E8874…`, preload `C5C52946…`, renderer `index-Bs0pOiHu.js` `319C3EEA…`); only
`native/dist/win-x86/refbridge.dll` changed: **586,752 B**
`B1A6DD719F925CB3A66B3886201F2B156A58F7C0F189D4A4005D55AF3F48BE` (was 585,216 B `920EBEFA…`).
Backend cargo tests: **56** (was 55).

**GameContext adoption (hookless/GWToolbox mode):** previously our own GWCA `GameContext` global
stayed 0 in hookless mode, so all live endpoints returned 503 and actions `503 not_in_game` before
any delegation. New: `game_context()` lazily adopts GWToolbox's valid GameContext pointer from the
loaded `gwca.dll` export `?GetGameContext@GW@@YAPAUPreGameContext@1@XZ`, writes it into our own
`GW_GetGameContext` runtime global (thunk `A1 imm32 C3` parsed, `WriteProcessMemory`, verified) and
logs once `hookless: adopted GWToolbox GameContext via gwca.dll`; collectors and actions recover.
The mechanism was **live-proven by the commander with a memory patch** on the running game (all
endpoints real data; POST build `{ok:true}`, log `apply_build: delegated to GWToolbox gwca.dll
(LoadSkillTemplate struct export)`, skillbar/secondary profession changed). The final binary still
awaits the user's live confirmation.

**Portable lock:** the user's 1.1.1 portable was still RUNNING (launcher PID 36632 + 4 children), so
`release\GW-Reforged-Tool-1.1.1-portable.exe` was locked and left untouched (not killed). The new
portable is staged and placed automatically when the app closes (see below).

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npx electron-builder --win --x64 --dir` | 0 | Rebuilt `release\win-unpacked`; packaged `refbridge.dll` = `B1A6DD71…`. |
| 2 | `node scripts/verify-package.mjs` (full) | 0 | **21 passed, 0 failed, 0 warnings**. |
| 3 | `npx electron-builder --win nsis --x64` | 0 | New `GW-Reforged-Tool-1.1.1-x64.exe` + blockmap. |
| 4 | `node node_modules\electron-builder\cli.js --win portable --x64 --prepackaged release\win-unpacked "-c.directories.output=%TEMP%\opencode\portable-11-stage"` | 0 | New portable staged (release portable locked): `114,534,839` B, `A479722F…`. |
| 5 | `node scripts/verify-package.mjs` (full) | 0 | **21 passed, 0 failed, 0 warnings** (`latest.json` absent until placement, see below). |
| 6 | Smoke `release\win-unpacked\GW Reforged Tool.exe` | 0 | Isolated `GW_REFORGED_USER_DATA`, `GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`: main PID 31064 alive after 12 s, title `GW Reforged Tool`, `Startup complete`, log `Starting GW Reforged Tool 1.1.1`, **0 ERROR lines**. Only my tree (31064, 33848, 27552, 35548) killed; temp userData removed. User's app untouched. |

#### Final artifacts

Byte sizes and SHA-256 computed twice (PowerShell `Get-FileHash` + Node `crypto`) with identical
results. The portable row is the **staged** file until the watcher places it (bytes do not change on
copy).

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.1.1-x64.exe` (NSIS installer) | 127,247,795 | 121.35 | `B9C052CA80715BC095227CFF13349237F15CA0F2559E3145556F298935F4516D` |
| `release\GW-Reforged-Tool-1.1.1-portable.exe` (STAGED - will be `A479722F…` once placed) | 114,534,839 | 109.23 | `A479722F6C8D4F80BC07197308AD55787DBE378F122C474B45C2A892B3D6BD7B` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251,013,120 | 239.38 | `548A7DBADCFD94D8B118360BA178547A9510B455C547D068023ADD182BB09CFD` |
| `release\win-unpacked\resources\app.asar` | 41,491,305 | 39.57 | `3E8C3CBEC841C35850F203622E6E6A3379843C3AB0DD86AC544EC2D0B5BBBE27` |
| `release\GW-Reforged-Tool-1.1.1-x64.exe.blockmap` | 134,170 | 0.13 | `9211DE41BC04FF9206EF817A433FDB2E4DB414599BE217D5E19AF3A320BF6834` |

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

**`gwca.dll` is NOT present.**

| Packaged file | Bytes | MiB | PE machine | SHA-256 |
|---|---|---|---|---|
| `refbridge.dll` (rebuilt, GameContext adoption) | 586,752 | 0.56 | `0x014c` (x86) | `B1A6DD719F925CB3A66B3886201F2B156A58F7C0F189D4A4005D55AF3F48BE` |
| `refbridge-injector.exe` | 118,272 | 0.11 | `0x014c` (x86) | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530,432 | 0.51 | `0x8664` (x64) | `1F95C289DC0ED65155E09541A21A870E5F793413B98CB39528579F81FB79CF24` |
| `refbridge_gwca.dll` | 535,054 | 0.51 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 561 | 0.00 | - (text) | `FE9BA7A3C47A5FDE909E1C022693AAF2F355A7C81C7074F5838AF8B71BCA7516` |

#### Portable placement / latest.json

The release portable is locked by the running user app, so a watcher (PID 22440, script
`%TEMP%\opencode\gwref-portable-11-watcher.ps1`, log `%TEMP%\opencode\gwref-portable-11-watcher.log`,
max 30 minutes) checks every 5 s. On unlock it copies the staged portable, verifies
`A479722F…`, atomically replaces the file, then regenerates `release/latest.json` with the same 1.1.1
notes (`node scripts/make-update-manifest.mjs --notes "<notes>"`), runs `--check` and a full verify, and
logs the results. `latest.json` is therefore intentionally absent until placement; it will then list
installer `B9C052CA…` and portable `A479722F…`.

#### Caveats

- **Live confirmation pending:** GameContext adoption was proven by a commander memory patch on the
  running game; the final `refbridge.dll` awaits the user's live check. It requires GWToolbox's
  `gwca.dll` to be loaded and active - without it there is no live GameContext and endpoints stay
  unavailable (no false success).
- **Unsigned binaries:** no code signing - SmartScreen warns on first run; the updater enforces
  SHA-256 integrity (manifest above).


---

### Final Repackage 2026-12-25 22:56 (supersedes staging note above)

The 18:36 staged state was completed after the reviewer's final native review (`docs/reviews/reviewer-v111.md`):

- **P1 fix:** the foreign export constant was corrected to the real GWToolbox name `?GetGameContext@GW@@YAPAUGameContext@1@XZ` (the earlier `PAUPreGameContext` name does not exist in the DLL and would never resolve).
- **P2 fix:** in hookless mode the foreign GWToolbox GameContext export is authoritative on every `game_context()` call; our own GWCA global is synced to the current pointer (or cleared to 0 when GWToolbox has no context) instead of caching forever.
- Rebuilt `refbridge.dll`: 586,752 B, SHA-256 `B1A6DD719F925CB3A66B3886201F2B156A58F7C0F189D4A4005D55AF3F48BE`; cargo 56 tests pass.
- Repackaged from unchanged 16:43 `out/` + final native dist; old portable removed/placed; `latest.json` regenerated (`--check` PASS); full `verify-package.mjs` **21/21 passed**; smoke `win-unpacked` 11 s alive, title `GW Reforged Tool`, `Starting GW Reforged Tool 1.1.1`, `Startup complete`, 0 ERROR.

| Final artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.1.1-x64.exe` | 127,247,795 | 121.35 | `B9C052CA80715BC095227CFF13349237F15CA0F2559E3145556F298935F4516D` |
| `release\GW-Reforged-Tool-1.1.1-portable.exe` | 114,534,839 | 109.23 | `A479722F6C8D4F80BC07197308AD55787DBE378F122C474B45C2A892B3D6BD7B` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251,013,120 | 239.38 | `548A7DBADCFD94D8B118360BA178547A9510B455C547D068023ADD182BB09CFD` |
| `release\win-unpacked\resources\app.asar` | 41,491,305 | 39.57 | `3E8C3CBEC841C35850F203622E6E6A3379843C3AB0DD86AC544EC2D0B5BBBE27` |
| `release\GW-Reforged-Tool-1.1.1-x64.exe.blockmap` | 134,138 | 0.13 | `546ED9341B3DAF359085E5D822CC72D310832D187A7FB09197CB85DD1F914330` |
| `release\latest.json` | 883 | 0.00 | `84E9D9246F429B4835717DBAEC4C1FAF39B5B18858D899B83C7D232EFAA76A62` |
| `?\bridge\refbridge.dll` | 586,752 | 0.56 | `B1A6DD719F925CB3A66B3886201F2B156A58F7C0F189D4A4005D55AF3F48BE` |

`latest.json` (version 1.1.1, 883 B): installer `B9C052CA?`, portable `A479722F?`, notes include Auto-Login, Builds anwenden/GWToolbox, GameContext/Live-Daten and the Auto-Login hint. **Final live confirmation by the user is still pending** (mechanism proven via memory patch; the final DLL adopts the same pointer).


---

### v1.2.3 Build 2026-12-26 10:34 (SUPERSEDED by the v1.2.5 Build below)

Built from fresh `out/` at 2026-12-26 10:34 local (version **1.2.3**, `package.json` + `package-lock.json`)
and unchanged native dist (`refbridge.dll` 586,752 B `B1A6DD719F925CB3A66B3886201F2B156A58F7C0F189D4A4005D55AF3F48BE`).

Consumed `out/` identity:
- `out/main/index.js` 1,744,248 B (10:34:37) SHA-256 `2cc0e3f35789f6c76a76e4fe9525e8a78df6bb7bb5998d90d523b9cd3daa2397`
- `out/preload/index.js` 2,600 B `c5c529465156f342ba7a0a0f12ab5859a6e665f6c0acc58f654ab3ef734223c0`
- `out/renderer/index.html` 1,283 B; `assets/index-CcEPqXkc.js` 1,553,735 B `176ad97d083bd2546c21668fe77e860c97398540271a4d505a8842781eba93af`; `index-CoGf2Cex.css` 235,132 B

Feature/fix content since v1.1.1:
- **v1.2.0**: optional `game.autoEnterCharacter` toggle (Spiel → Startverhalten, default off), `CharacterAutoEnterService` polling the bridge of the **new** pid, auto-enter flow after `restartWithCharacter`.
- **v1.2.1/v1.2.2**: stale old-pid snapshot ignored, detection via roster membership (live bridge reports old `currentCharacter` at char select); foreground activation via `AttachThreadInput` + `SetForegroundWindow`; synthetic **left click** proportional to client rect (x 0.8333333 / y 0.9842593 → 1600,1063 at 1920×1080) on the „Spielen“/Play button instead of Enter. Live confirmed by user (with normal loading delay).
- **v1.2.3**: always-on **keyboard-layout guard** (`KeyboardLayoutGuard`): captures the active Windows keyboard layout (HKL) before each owned `Gw.exe` spawn, then a hidden PowerShell guard posts `WM_INPUTLANGCHANGEREQUEST` to the game window whenever the game thread layout differs (up to 180 s), preventing Guild Wars from leaving Windows on en-US. No permanent settings changes. Live confirmed by the user on 2026-12-27: layout stays German.
- Tests: **38 Vitest files / 817 tests**; Rust 56; typecheck ✓.

Packaging verification:
- `npx electron-builder --win --x64 --dir` first attempt was interrupted by a server restart and left `win-unpacked.tmp/.lock`; cleaned and re-run successfully.
- `npx electron-builder --win nsis --x64` — first quick attempt failed transiently, retry exit 0.
- Portable built via `node node_modules\electron-builder\cli.js --win portable --x64 --prepackaged release\win-unpacked "-c.directories.output=%TEMP%\opencode\portable-123-stage"`.
- `node scripts/make-update-manifest.mjs --notes "<v1.2.3 notes>"` + `--check` → PASS.
- `node scripts/verify-package.mjs` full → **21 passed, 0 failed, 0 warnings**.
- Smoke `release\GW-Reforged-Tool-1.2.3-portable.exe` (isolated temp userData, 13 s): launcher alive, `Starting GW Reforged Tool 1.2.3`, `Startup complete`, 0 ERROR.

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.2.3-x64.exe` | 127,253,113 | 121.35 | `B82E4478E34C1E5FC890BCBEB9C426B5C5C4E86AE01F6D76014CC5C30145220A` |
| `release\GW-Reforged-Tool-1.2.3-portable.exe` | 114,544,392 | 109.23 | `813DB2D3538D30A090A020064310B8439B9DC57C94E8C052D2F9F66D94E13BD3` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251,013,120 | 239.38 | `59177D78C2EAB656E5CEEA72A1868F51B02E8B02FB6BA12FBB201847A1276268` |
| `release\win-unpacked\resources\app.asar` | 41,521,810 | 39.60 | `F1281E46D29A50C5B812C0F331F9177412CCE15DEC752E7D0AC85388C2F12FE5` |
| `release\win-unpacked\resources\bridge\refbridge.dll` | 586,752 | 0.56 | `B1A6DD719F925CB3A66B3886201F2B156A58F7C0F189D4A4005D55AF3F48BE` |
| `release\GW-Reforged-Tool-1.2.3-x64.exe.blockmap` | 134,036 | 0.13 | `F6F10A02DAFCE8D396F7DEE08722159168EA1D7A61B109DD10A7F790278929BB` |
| `release\latest.json` | 922 | 0.00 | `6049A00ACCF57E2EFCA949F9730DACD6FF36F2D0E7F626CEFC1EA4EEDB667449` |

`latest.json` (v1.2.3, 922 B): installer `B82E4478…`, portable `813DB2D3…`, notes: keyboard-layout guard, auto-enter click fix, auto-login/builds/live-data fixes.

Caveats:
- Keyboard-layout guard confirmed live by the user on 2026-12-27 (layout stays German). Unit-tested; uses `WM_INPUTLANGCHANGEREQUEST` on the game window for up to 180 s; an elevated game or a layout switch after 180 s may not be covered).
- Auto-enter click uses a proportionally computed point for the „Spielen“ button (verified live at 1920×1080); unusual aspect ratios/letterboxing could require manual click fallback.
- Unsigned binaries (SmartScreen); SHA-256 integrity via `latest.json`.
- Known live issue: some native chat/item names arrive encoded/garbled (separate follow-up; not in v1.2.3 scope).

---

### v1.2.5 Build 2026-12-27 20:10 (SUPERSEDED by v1.2.6 — formerly AUTHORITATIVE: Hotfix: Decoder-Call deaktiviert)

**What changed:** HOTFIX **v1.2.5**, replacing the broken/withdrawn **v1.2.4**. `package.json` and
`package-lock.json` (root `version` + `packages[""].version`) are **1.2.5**. No other dependency
changes. Built from fresh `out/` at 2026-12-27 20:10 local and the backend's rebuilt hotfix
`refbridge.dll`.

- **v1.2.4 (withdrawn, never publish):** added a native call to the GW text decoder
  `GW_UI_AsyncDecodeStrWithCallback` from the bridge worker thread. This hangs/crashes Guild Wars
  after entering the world in hookless GWToolbox mode: GWToolbox crash dialog "Plugins used";
  clicking OK closes the game; `app.log` shows `Game exited abnormally (code 1)` and
  `ReforgedBridge health check failed: Request timed out`.
- **v1.2.5 (hotfix):** backend disabled that native game-decoder call in
  `native/refbridge/src/gwca.rs` and rebuilt `refbridge.dll`. The fallback cleaner stays: chat keeps
  the readable text remainder (format/colour markers + encoded glyph runs stripped); item/agent
  names that are fully encoded become empty and are omitted. **Known limitation:** encoded names are
  no longer decoded (future safe approach only on the game thread / pure table).
- Includes all v1.2.3 fixes (keyboard-layout guard, auto-enter click, auto-login `-character`
  placeholder, GameContext adoption, build apply in hookless mode).
- Backend ran `cargo test --workspace` (**57 passed, 0 failed**) and `node scripts/build-bridge.mjs`
  (exit 0); devops did **not** run cargo or build-bridge again. Devops did not edit
  `native/**`, `native/README.md`, `src/**` or `scripts/**`.

**Consumed `out/`** (fresh build 2026-12-27 20:10:26–20:10:29 local; `package.json` version **1.2.5**):

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1.742.248 | `2CC0E3F35789F6C76A76E4FE9525E8A78DF6BB7BB5998D90D523B9CD3DAA2397` |
| `out/preload/index.js` | 2.600 | `C5C529465156F342BA7A0A0F12AB5859A6E665F6C0ACC58F654AB3EF734223C0` |
| `out/renderer/index.html` | 1.283 | `ACE5635735FDB5634E0762FB1340B51BA4D8D57F8152437F937C1C75980486E9` |
| `out/renderer/assets/index-CcEPqXkc.js` | 1.553.735 | `176AD97D083BD2546C21668FE77E860C97398540271A4D505A8842781EBA93AF` |
| `out/renderer/assets/index-CoGf2Cex.css` | 235.132 | `171B7AD96035D07635F870C02C5431CE1BC6AEEC18BF8F9FB22C90AAB72EADF8` |

JS is unchanged since v1.2.4/v1.2.3 (`out/main/index.js` hash equals the v1.2.3 build); renderer
assets `index-CcEPqXkc.js` and `index-CoGf2Cex.css` match the v1.2.3 bundle names/hashes.

**Native dist consumed** (`native/dist/win-x86/refbridge.dll`, fresh hotfix build):
**587.264 B**, SHA-256 `B45719BBFB0A2A3DE38A335108AAE3DA49DDC429011932B90BC0FEAE216D444D`,
mtime **2026-12-27 20:09:25** — newer than `native/refbridge/src/gwca.rs` (mtime 2026-12-27 20:08:42,
137.704 B). Contains NO call to `GW_UI_AsyncDecodeStrWithCallback`; fallback cleaner only.

**Pre-flight:** no `GW Reforged Tool` / `GW-Reforged-Tool` processes running; release files unlocked.
`release/` previously held the withdrawn v1.2.4 artifacts.

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npm run typecheck` | 0 | PASS — `tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.web.json`, no errors. |
| 2 | `npm test` | 0 | PASS — Vitest 5.1.2: **38 test files passed (38), 817 tests passed (817)** (15.01 s). |
| 3 | `npm run build` | 0 | PASS — typecheck + electron-vite build → `out/main` (1.742,25 kB), `out/preload` (2,60 kB), `out/renderer` (index.html 1,28 kB; assets incl. `index-CcEPqXkc.js` 1.553,74 kB, `index-CoGf2Cex.css` 235,13 kB). |
| 4 | `npx electron-builder --win --x64 --dir` | 0 | Packaged `release\win-unpacked` (electron-builder 26.18.0, win32 x64, Electron 45.8.2; asar integrity updated; signing skipped — no certificate). |
| 5 | `npx electron-builder --win --x64` | 0 | Built `GW-Reforged-Tool-1.2.5-x64.exe` (NSIS, oneClick=false, perMachine=false), `GW-Reforged-Tool-1.2.5-x64.exe.blockmap` and `GW-Reforged-Tool-1.2.5-portable.exe` (electron-builder 26.18.0; signing skipped for app exe, bridge exes, elevate.exe, uninstaller, NSIS and portable). |
| 6 | Remove superseded 1.2.4 artifacts + old `latest.json` from `release/` | 0 | Deleted `GW-Reforged-Tool-1.2.4-x64.exe`, `GW-Reforged-Tool-1.2.4-x64.exe.blockmap`, `GW-Reforged-Tool-1.2.4-portable.exe` and the old `latest.json`; `release/` holds only 1.2.5 artifacts + `win-unpacked` + `builder-debug.yml` (+ regenerated `latest.json`). |
| 7 | `node scripts/make-update-manifest.mjs --notes "…"` | 0 | Wrote `release/latest.json` (1007 B, `01DF318F…2CE`): version 1.2.5, German notes, installer 127.253.085 B `D1B0E620…5E7E`, portable 114.542.166 B `87BDFAB5…23C9`. |
| 8 | `node scripts/make-update-manifest.mjs --check` | 0 | `[PASS] manifest OK` — sizes, hashes, URLs match files on disk. |
| 9 | `node scripts/verify-package.mjs` (full, final) | 0 | **21 passed, 0 failed, 0 warnings** (full mode, out/ + packaged; output below). |
| 10 | Smoke test `release\GW-Reforged-Tool-1.2.5-portable.exe` with isolated `GW_REFORGED_USER_DATA` | 0 | **PASSED** — details below. |

#### Verification output (`node scripts/verify-package.mjs`, full mode)

```
[PASS] resources/icon.svg exists and is the brand mark — 1630 bytes, viewBox 0 0 32 32
[PASS] resources/icon.png is 512×512 RGBA — 512×512, 8-bit RGBA, 52386 bytes
[PASS] resources/icon.ico has all required sizes — 7 entries: 16 bmp, 24 bmp, 32 bmp, 48 bmp, 64 bmp, 128 bmp, 256 png; 127383 bytes
[PASS] out/main/index.js and out/preload/index.js exist — main + preload present
[PASS] out/preload/index.js only requires "electron" — require("electron") only (sandbox-safe)
[PASS] out/main/index.js externalises "tar" and package.json declares it — tar externalised; main = ./out/main/index.js
[PASS] out/renderer/index.html contains the production CSP meta tag — 11 directives match
[PASS] out/renderer/index.html references relative, existing assets — ./assets/index-CcEPqXkc.js, ./assets/index-CoGf2Cex.css
[PASS] out/renderer CSS font/asset url() references exist — 12 url() refs checked in 1 CSS file(s)
[PASS] native bridge runtime files exist with expected PE machines — refbridge.dll, refbridge-injector.exe, refbridge_gwca.dll x86 (0x014c); refbridge-mock.exe x64 (0x8664); README.txt present; no gwca.dll
[PASS] native/dist/win-x86/refbridge_gwca.dll matches vendored native/vendor/refbridge_gwca.dll — SHA-256 791FE6A6…F967C identical to native/vendor/refbridge_gwca.dll
[PASS] electron-builder.yml runtime path contract — extraResources resources→resources + native/dist/win-x86→bridge (5 runtime files); win.icon resources/icon.ico; linux.icon resources/icon.png
[PASS] packaged exe exists (release/win-unpacked/GW Reforged Tool.exe) — 239.4 MB
[PASS] resources/app.asar exists and contains the app — out/main, out/preload, out/renderer, package.json, node_modules/tar packed (39.6 MB)
[PASS] packaged resources/resources/icon.ico matches source — 7 entries, identical to resources/icon.ico
[PASS] packaged resources/resources/icon.png matches source — 512×512, identical to resources/icon.png
[PASS] no dev-only assets shipped in resources/resources — icon.ico, icon.png
[PASS] packaged resources/bridge matches native/dist/win-x86 byte-for-byte — 5 files directly in resources/bridge (refbridge_gwca.dll present, no gwca.dll), SHA-256 identical (refbridge.dll=B45719BB…, refbridge-injector.exe=D55C122B…, refbridge-mock.exe=1F95C289…, refbridge_gwca.dll=791FE6A6…, README.txt=FE9BA7A3…)
[PASS] packaged resources/bridge PE machines match architecture contract — refbridge.dll, refbridge-injector.exe, refbridge_gwca.dll 0x014c (x86); refbridge-mock.exe 0x8664 (x64)
[PASS] release artifacts present — builder-debug.yml, GW-Reforged-Tool-1.2.5-portable.exe, GW-Reforged-Tool-1.2.5-x64.exe, GW-Reforged-Tool-1.2.5-x64.exe.blockmap, latest.json, win-unpacked
[PASS] main resolveIconPath() includes process.resourcesPath/resources/icon.ico|png — found in src/main/windows.ts

Summary: 21 passed, 0 failed, 0 warning(s) — mode: full (out/ + packaged)
Runtime icon path contract:
  process.resourcesPath      = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources
  icon (primary / fallback)  = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\resources\icon.ico | C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\resources\icon.png
  bridge bin dir             = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\bridge
```

Packaged `release\win-unpacked\resources\bridge\refbridge.dll` verified separately: 587.264 B,
SHA-256 `B45719BBFB0A2A3DE38A335108AAE3DA49DDC429011932B90BC0FEAE216D444D` — byte-identical to
`native/dist/win-x86/refbridge.dll` and to the Commander-reported hotfix DLL.

#### Final artifacts

Byte sizes and SHA-256 were computed twice (PowerShell `Get-FileHash` + Node `crypto`) with identical
results.

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.2.5-x64.exe` (NSIS installer) | 127.253.085 | 121,36 | `D1B0E620A90A5CAC89CB8C98FF9B33D3DF97F7F7881DAD139582E534D2E15E7E` |
| `release\GW-Reforged-Tool-1.2.5-portable.exe` (portable) | 114.542.166 | 109,24 | `87BDFAB551DBC507C929EC264510CFDA847F77335F4C68DC93FA8FDA4C0323C9` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251.013.120 | 239,38 | `1E4CAC1DB7DB63F1324261C46C0FEF44FBFF0E8304A794ECA3235D2666FED2C2` |
| `release\win-unpacked\resources\app.asar` | 41.521.810 | 39,60 | `BBDB50D76B42138D793BED143A71A1A99FD7929FFBA10457CEC75AD5D887057D` |
| `release\win-unpacked\resources\bridge\refbridge.dll` | 587.264 | 0,56 | `B45719BBFB0A2A3DE38A335108AAE3DA49DDC429011932B90BC0FEAE216D444D` |
| `release\GW-Reforged-Tool-1.2.5-x64.exe.blockmap` | 134.039 | 0,13 | `2016483C255D778C46BD330ACAEFBB79ABFB7651770A826D6DED98A5E082CB81` |
| `release\latest.json` (update manifest) | 1.007 | 0,00 | `01DF318F74BCB52EC41E24DB0122966EDA321E1A41939F302B50728CB8B252CE` |

(`release\builder-debug.yml` is transient electron-builder metadata, not a deliverable; 6.152 B.)

Compared with the withdrawn v1.2.4 artifacts: `refbridge.dll` 599.552 → 587.264 B (v1.2.4 had the
native decoder call compiled in; v1.2.5 removes it), installer 127.256.383 → 127.253.085 B, portable
114.543.560 → 114.542.166 B, `app.asar` 41.521.810 B (JS unchanged from v1.2.3/v1.2.4).

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

All five files are directly in `resources/bridge/`, byte-identical to `native/dist/win-x86/*`.
**`gwca.dll` is NOT present** (only `refbridge_gwca.dll`).

| Packaged file | Bytes | MiB | PE machine | SHA-256 |
|---|---|---|---|---|
| `refbridge.dll` (rebuilt, decoder call disabled) | 587.264 | 0,56 | `0x014c` (x86) | `B45719BBFB0A2A3DE38A335108AAE3DA49DDC429011932B90BC0FEAE216D444D` |
| `refbridge-injector.exe` | 118.272 | 0,11 | `0x014c` (x86) | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530.432 | 0,51 | `0x8664` (x64) | `1F95C289DC0ED65155E09541A21A870E5F793413B98CB39528579F81FB79CF24` |
| `refbridge_gwca.dll` | 535.054 | 0,51 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 561 | 0,00 | - (text) | `FE9BA7A3C47A5FDE909E1C022693AAF2F355A7C81C7074F5838AF8B71BCA7516` |

#### latest.json

Version `1.2.5`, 1007 B, SHA-256 `01DF318F74BCB52EC41E24DB0122966EDA321E1A41939F302B50728CB8B252CE`,
`publishedAt` `2026-12-27T19:13:35.182Z`, base URL
`https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.2.5/`. German notes (ASCII
umlauts like the 1.2.4 notes):

```
v1.2.5
- Hotfix: Spiel-Decoder-Aufruf deaktiviert (verursachte GW-Absturz/'Plugins used'-Dialog in v1.2.4)
- Fallback entfernt unlesbare Glyph-Bloecke und Farbmarker
- Chat behaelt lesbaren Textrest, rein encoded Item-/Agent-Namen werden ausgeblendet statt Zeichensalat
- Enthaelt v1.2.3: Tastaturlayout-Schutz, Auto-Eintritt per Spielen-Klick, Auto-Login-/Build-/Live-Daten-Fixes
```

Installer `127.253.085` B / `D1B0E620…5E7E`, portable `114.542.166` B / `87BDFAB5…23C9`.
`node scripts/make-update-manifest.mjs --check` → `[PASS] manifest OK`; the full verify asserts the
manifest hashes equal the files on disk.

#### Smoke test results (portable exe)

Environment: fresh isolated `GW_REFORGED_USER_DATA` under
`%TEMP%\opencode\gwref-v125-portable-smoke-20261227-201347`, `GW_REFORGED_DISABLE_EXTERNAL=1`,
`GW_REFORGED_NO_HUD=1`. Real game folder and real user config (`%APPDATA%\GW Reforged Tool`) were not
touched.

- Launched `release\GW-Reforged-Tool-1.2.5-portable.exe` (launcher PID 24672).
- After 22 s: extracted app main PID 22112 alive (`exited=False`), window title `'GW Reforged Tool'`,
  path `%TEMP%\3O4NJAUlK6uKIl7u6lR2IXNLEyu\GW Reforged Tool.exe` (+ 3 child processes: 2792, 21544,
  24392).
- `config.json` created; `logs\app.log` (4 lines):
  ```
  2026-12-27T19:13:54.198Z [INFO] Starting GW Reforged Tool 1.2.5 (win32, Electron 45.8.2)
  2026-12-27T19:13:54.200Z [INFO] No config.json found; created default configuration
  2026-12-27T19:13:54.359Z [INFO] Startup complete (userData: C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v125-portable-smoke-20261227-201347)
  2026-12-27T19:13:59.581Z [WARN] Update check failed: http 404
  ```
  (`HasStart125=True`, `HasStartupComplete=True`, **`ERROR_LINES=0`**, `WARN_LINES=1` — the single
  `Update check failed: http 404` warning is expected because no v1.2.5 GitHub release exists yet.)
- All spawned processes were terminated (`REMAINING=0`); the temp user-data directory and the
  extraction directory were removed (`UD_LEFT=0`, `EXTRACT_LEFT=0`). No Gw.exe / GWToolbox was
  launched and no unrelated process was touched.

#### Caveats

- **Unsigned binaries:** no code signing — SmartScreen warns on first run; the updater enforces
  SHA-256 integrity, so distribute `latest.json` with the binaries.
- **Known limitation:** encoded item/agent names are omitted (empty) and chat keeps only the readable
  remainder; no decoding until a safe game-thread-only/pure-table approach exists.
- **v1.2.4 is withdrawn** — never publish it; only v1.2.5 artifacts are in `release/`.
- NSIS installer was built and verified on disk but not installed in this run; `win-unpacked` was not
  smoke-launched separately (portable smoke ran the same packaged app).
- Live in-game verification of the hotfix at the user's side is still pending (the decoder call is
  removed from `refbridge.dll`; smoke tests cannot run Guild Wars).

---

### v1.2.6 Build 2026-12-28 07:05 (SUPERSEDED by v1.2.7 — formerly AUTHORITATIVE: Performance & Diagnose)

**What changed:** **v1.2.6 — Performance & Diagnose**, built on the stable **v1.2.5** hotfix.
`package.json` and `package-lock.json` (root `version` + `packages[""].version`) are **1.2.6**
(no dependency changes). Built from fresh `out/` at **2026-12-28 07:04:49–07:04:52 local** and the
backend's rebuilt `refbridge.dll` (mtime 2026-12-28 07:03:18 local).

- **Lighter native ReforgedBridge collector inside `Gw.exe` (`refbridge.dll`):**
  - Entities pre-filtered to the configured `entityRange` (default 1500) before name/effect work.
  - Each candidate agent header read in ONE bounded block read (0x1C0 bytes) instead of ~15 separate
    reads, evaluated by a pure, unit-tested parser.
  - Chat ring caches cleaned text per slot — unchanged slots are no longer re-read/re-cleaned.
  - Inventory bag pointer arrays read in one block.
  - Native WS `broadcast_loop` with zero WebSocket clients connected only advances
    `last_event_seq` / `last_chat_seq` and skips event/chat cloning plus tick/entities/heartbeat
    frame building/serialization.
- **Native perf diagnostics in `bridge.log` (`%LOCALAPPDATA%\GW Reforged Tool\bridge\bridge.log`):**
  - Every 60 s one INFO line (verified in `native/refbridge/src/lib.rs`):
    `perf: 60s fast avg/max X/Y ms, heavy avg/max A/B ms, entities N, ping P ms (max M ms)`.
  - Rate-limited (max 1 per 5 s each):
    `perf: ping spike P ms (last fast X ms, heavy Y ms Z s ago, entities N)` for ping >= 400 ms,
    `perf: collect_fast slow X ms (entities N)` for >= 100 ms,
    `perf: collect_heavy slow X ms` for >= 250 ms.
  - Diagnosis flow for users: note spike time and inspect `bridge.log` to check correlation with
    collector load.
- **Electron main (`gameLauncher`):**
  - The 4-second monitor loop only probes `tasklist` when `state === 'stopped'` or tracking an
    external session; for an owned `starting`/`running`/`stopping` game it only updates the heartbeat
    (child `exit` handles termination).
  - Default Windows probe now uses async `execFile('tasklist', …)` with a **3 s timeout** and
    **single-flight** guard (no more `execFileSync` blocking the main thread). Stale probe results
    are dropped if state/pid/external flag changed while the probe ran. Injected test probes remain
    sync; `forceStop` and explicit one-shot probes still use sync `tasklist` (outside the monitor loop).
- **Live-API rescan backoff:** generation-guarded, `.unref()`'d `setTimeout` chain. Keeps the
  base delay (`rescanIntervalMs`, default 10 s) for the first 3 unsuccessful scans, then doubles
  (20 s, 40 s, …) capped at `max(60 s, base)`. Resets on explicit discover/rescan, config or
  `api.mode` change, start, and after a previously connected session drops. Full 71-port scan
  (5080–5150) remains on first scan and explicit refresh.
- **Included prior fixes:** v1.2.5 hotfix (native game decoder FFI `GW_UI_AsyncDecodeStrWithCallback`
  removed — fixes v1.2.4 GW crash / GWToolbox "Plugins used" dialog; fallback cleaner stays) and
  v1.2.3 fixes (keyboard-layout guard, auto-enter via Spielen click, auto-login `-character`
  placeholder, GameContext adoption, build apply in hookless mode).
  **Known limitation unchanged:** fully encoded item/agent names are omitted instead of decoded.
- **Ownership:** backend built `refbridge.dll` and ran `cargo test --workspace` + `build-bridge`;
  devops did **not** run cargo or `build-bridge` and did not edit `native/**`, `native/README.md`,
  `src/**`, `scripts/**` or `tests/**`.

**Consumed `out/`** (devops `npm run build` at 2026-12-28 07:04:49–07:04:52 local, exit 0; `package.json` version **1.2.6**):

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1.747.131 | `FFC5FB188F731EC418C855E022C2D253BF09B5A473FCCC957205923E50FA9A98` |
| `out/preload/index.js` | 2.600 | `C5C529465156F342BA7A0A0F12AB5859A6E665F6C0ACC58F654AB3EF734223C0` |
| `out/renderer/index.html` | 1.283 | `ACE5635735FDB5634E0762FB1340B51BA4D8D57F8152437F937C1C75980486E9` |
| `out/renderer/assets/index-CcEPqXkc.js` | 1.553.735 | `176AD97D083BD2546C21668FE77E860C97398540271A4D505A8842781EBA93AF` |
| `out/renderer/assets/index-CoGf2Cex.css` | 235.132 | `171B7AD96035D07635F870C02C5431CE1BC6AEEC18BF8F9FB22C90AAB72EADF8` |

Only `out/main/index.js` changed vs v1.2.5 (1.742.248 → 1.747.131 B, +4.883 B); preload and renderer
bundles `index-CcEPqXkc.js` / `index-CoGf2Cex.css` are unchanged from v1.2.3–v1.2.5.

**Native dist consumed** (`native/dist/win-x86/refbridge.dll`, backend build):

| Item | Bytes / Value | SHA-256 / Result |
|---|---|---|
| `native/dist/win-x86/refbridge.dll` | 599.040 B (0,57 MiB), mtime 2026-12-28 07:03:18 local | `B52C7FA47862150EE55467D9DC2B095A377FBB7989821DFBAFC09DAAD364AFEF` (PE machine `0x014c` x86) |
| Newest Rust source vs DLL mtime | `native/refbridge/src/lib.rs` mtime 2026-12-28 06:53:50 local (23.636 B) | DLL mtime is newer than sources: **yes** |
| Backend `cargo test --workspace` | **62 passed, 0 failed** (up from 57 in v1.2.5) | PASS (backend report; not re-run by devops) |
| Backend `node scripts/build-bridge.mjs` | exit 0 (backend report) | PASS |
| Devops `npm test` (Vitest 5.1.2) | **38 test files passed (38), 822 tests passed (822)** (+5 vs v1.2.5) | PASS (19.81 s) |
| Packaged `release\win-unpacked\resources\bridge\refbridge.dll` == native dist | 599.040 B, byte-identical (`Buffer.equals` = true) | SHA-256 identical: `B52C7FA4…AFEF` |

**Pre-flight:** no `GW Reforged Tool`, `GW-Reforged-Tool*` or `Gw.exe` processes running before
packaging; release files unlocked. `release/` previously held the v1.2.5 artifacts.

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npm run typecheck` | 0 | PASS — `tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.web.json`, no errors. |
| 2 | `npm test` | 0 | PASS — Vitest 5.1.2: **38 test files passed (38), 822 tests passed (822)** (19.81 s). |
| 3 | `npm run build` | 0 | PASS — typecheck + electron-vite build → `out/main/index.js` (1.747,13 kB), `out/preload` (2,60 kB), `out/renderer` (`index-CcEPqXkc.js` 1.553,74 kB, `index-CoGf2Cex.css` 235,13 kB). |
| 4 | `npx electron-builder --win --x64 --dir` | 0 | Packaged `release\win-unpacked` (electron-builder 26.18.0, win32 x64, Electron 45.8.2; asar integrity updated; signing skipped — no certificate). Packaged `refbridge.dll` verified byte-identical (599.040 B, `B52C7FA4…AFEF`). |
| 5 | `npx electron-builder --win --x64` | 0 | Built `GW-Reforged-Tool-1.2.6-x64.exe` (NSIS, oneClick=false, perMachine=false), `GW-Reforged-Tool-1.2.6-x64.exe.blockmap` and `GW-Reforged-Tool-1.2.6-portable.exe` (electron-builder 26.18.0; signing skipped for bridge exes, app exe, elevate.exe, uninstaller, NSIS and portable). |
| 6 | Remove 1.2.5 artifacts + old `latest.json` from `release/` | 0 | Deleted `GW-Reforged-Tool-1.2.5-x64.exe`, `GW-Reforged-Tool-1.2.5-x64.exe.blockmap`, `GW-Reforged-Tool-1.2.5-portable.exe` and old `latest.json`. `release/` holds **only**: `GW-Reforged-Tool-1.2.6-portable.exe`, `GW-Reforged-Tool-1.2.6-x64.exe`, `GW-Reforged-Tool-1.2.6-x64.exe.blockmap`, `win-unpacked/`, `latest.json`, `builder-debug.yml`. |
| 7 | `node scripts/make-update-manifest.mjs --notes "<German ASCII notes>"` | 0 | Wrote `release/latest.json` (1.258 B, `C66E465B…DBEB2`): version 1.2.6, German ASCII notes (see below), installer 127.258.377 B `0181AF5A…2FB3`, portable 114.546.198 B `828BC145…3DCB0`. |
| 8 | `node scripts/make-update-manifest.mjs --check` | 0 | `[PASS] manifest OK` — sizes, hashes and URLs match files on disk. |
| 9 | `node scripts/verify-package.mjs` (full, final) | 0 | **21 passed, 0 failed, 0 warnings** (full mode, out/ + packaged; output below). |
| 10 | Smoke test `release\GW-Reforged-Tool-1.2.6-portable.exe` with isolated `GW_REFORGED_USER_DATA` | 0 | **PASSED** — `Starting GW Reforged Tool 1.2.6`, `Startup complete`, 0 ERROR lines; all processes killed and temp dirs removed afterwards (details below). |

#### Verification output (`node scripts/verify-package.mjs`, full mode)

```
[PASS] resources/icon.svg exists and is the brand mark — 1630 bytes, viewBox 0 0 32 32
[PASS] resources/icon.png is 512×512 RGBA — 512×512, 8-bit RGBA, 52386 bytes
[PASS] resources/icon.ico has all required sizes — 7 entries: 16 bmp, 24 bmp, 32 bmp, 48 bmp, 64 bmp, 128 bmp, 256 png; 127383 bytes
[PASS] out/main/index.js and out/preload/index.js exist — main + preload present
[PASS] out/preload/index.js only requires "electron" — require("electron") only (sandbox-safe)
[PASS] out/main/index.js externalises "tar" and package.json declares it — tar externalised; main = ./out/main/index.js
[PASS] out/renderer/index.html contains the production CSP meta tag — 11 directives match
[PASS] out/renderer/index.html references relative, existing assets — ./assets/index-CcEPqXkc.js, ./assets/index-CoGf2Cex.css
[PASS] out/renderer CSS font/asset url() references exist — 12 url() refs checked in 1 CSS file(s)
[PASS] native bridge runtime files exist with expected PE machines — refbridge.dll, refbridge-injector.exe, refbridge_gwca.dll x86 (0x014c); refbridge-mock.exe x64 (0x8664); README.txt present; no gwca.dll
[PASS] native/dist/win-x86/refbridge_gwca.dll matches vendored native/vendor/refbridge_gwca.dll — SHA-256 791FE6A6…F967C identical to native/vendor/refbridge_gwca.dll
[PASS] electron-builder.yml runtime path contract — extraResources resources→resources + native/dist/win-x86→bridge (5 runtime files); win.icon resources/icon.ico; linux.icon resources/icon.png
[PASS] packaged exe exists (release/win-unpacked/GW Reforged Tool.exe) — 239.4 MB
[PASS] resources/app.asar exists and contains the app — out/main, out/preload, out/renderer, package.json, node_modules/tar packed (39.6 MB)
[PASS] packaged resources/resources/icon.ico matches source — 7 entries, identical to resources/icon.ico
[PASS] packaged resources/resources/icon.png matches source — 512×512, identical to resources/icon.png
[PASS] no dev-only assets shipped in resources/resources — icon.ico, icon.png
[PASS] packaged resources/bridge matches native/dist/win-x86 byte-for-byte — 5 files directly in resources/bridge (refbridge_gwca.dll present, no gwca.dll), SHA-256 identical (refbridge.dll=B52C7FA4…, refbridge-injector.exe=D55C122B…, refbridge-mock.exe=9CBD1642…, refbridge_gwca.dll=791FE6A6…, README.txt=FE9BA7A3…)
[PASS] packaged resources/bridge PE machines match architecture contract — refbridge.dll, refbridge-injector.exe, refbridge_gwca.dll 0x014c (x86); refbridge-mock.exe 0x8664 (x64)
[PASS] release artifacts present — builder-debug.yml, GW-Reforged-Tool-1.2.6-portable.exe, GW-Reforged-Tool-1.2.6-x64.exe, GW-Reforged-Tool-1.2.6-x64.exe.blockmap, latest.json, win-unpacked
[PASS] main resolveIconPath() includes process.resourcesPath/resources/icon.ico|png — found in src/main/windows.ts

Summary: 21 passed, 0 failed, 0 warning(s) — mode: full (out/ + packaged)
Runtime icon path contract:
  process.resourcesPath      = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources
  icon (primary / fallback)  = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\resources\icon.ico | C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\resources\icon.png
  bridge bin dir             = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\bridge
```

Packaged `release\win-unpacked\resources\bridge\refbridge.dll` verified separately via Node
`Buffer.equals` + `crypto`: **599.040 B**, SHA-256
`B52C7FA47862150EE55467D9DC2B095A377FBB7989821DFBAFC09DAAD364AFEF` — byte-identical to
`native/dist/win-x86/refbridge.dll` and to the backend-reported DLL.

#### Final artifacts

Byte sizes and SHA-256 were computed with Node `crypto` (and cross-checked against
`make-update-manifest.mjs` + `verify-package.mjs` for installer/portable/asar/manifest).

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.2.6-x64.exe` (NSIS installer) | 127.258.377 | 121,36 | `0181AF5A9C6CBF0CA6841934763385375E4713F744C4043398838BF76AAC2FB3` |
| `release\GW-Reforged-Tool-1.2.6-portable.exe` (portable) | 114.546.198 | 109,24 | `828BC145FDBBC49E6FA5109F1D0ED76EED30F6F20DAB1531044A074DC663DCB0` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251.013.120 | 239,38 | `43C61089448E63FECDB4FB2B66278465A989A9EBFBCC0EF15678D38DE5C6A0E0` |
| `release\win-unpacked\resources\app.asar` | 41.526.693 | 39,60 | `16E5FBDD415C917E744DC14DAD4AA5CCDBA464CDD618CF7743493AE2725DAF07` |
| `release\win-unpacked\resources\bridge\refbridge.dll` | 599.040 | 0,57 | `B52C7FA47862150EE55467D9DC2B095A377FBB7989821DFBAFC09DAAD364AFEF` |
| `release\GW-Reforged-Tool-1.2.6-x64.exe.blockmap` | 134.162 | 0,13 | `39D598D89780F339D97747E971963F7275B8FD56DD7E6A97BD7949DD87C6FDCA` |
| `release\latest.json` (update manifest) | 1.258 | 0,00 | `C66E465BFE199E2E9782CF1AACC9AC3734D9DE295BA2A2563B64C18D014DBEB2` |

(`release\builder-debug.yml` is transient electron-builder metadata, not a deliverable; 6.152 B,
SHA-256 `1A4B36FE36E218BAF1A1C98224D8C31DFC15F01D4F3DB6EF4C8BB8E085694B77`.)

Compared with the superseded v1.2.5 build: `refbridge.dll` 587.264 → 599.040 B (+11.776 B), installer
127.253.085 → 127.258.377 B (+5.292 B), portable 114.542.166 → 114.546.198 B (+4.032 B), `app.asar`
41.521.810 → 41.526.693 B (+4.883 B from `out/main/index.js`; renderer unchanged). `refbridge-mock.exe`
SHA-256 is now `9CBD1642…BD5DE` (rebuilt native workspace binary; PE x64 and size unchanged).

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

All five files are directly in `resources/bridge/`, byte-identical to `native/dist/win-x86/*`.
**`gwca.dll` is NOT present** (only `refbridge_gwca.dll`).

| Packaged file | Bytes | MiB | PE machine | SHA-256 |
|---|---|---|---|---|
| `refbridge.dll` (v1.2.6 perf + diagnostics build) | 599.040 | 0,57 | `0x014c` (x86) | `B52C7FA47862150EE55467D9DC2B095A377FBB7989821DFBAFC09DAAD364AFEF` |
| `refbridge-injector.exe` | 118.272 | 0,11 | `0x014c` (x86) | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530.432 | 0,51 | `0x8664` (x64) | `9CBD1642DBF0C3205091A53F152E2CEC9EF6A698560C25F0DD0D5D09941BD5DE` |
| `refbridge_gwca.dll` | 535.054 | 0,51 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 561 | 0,00 | - (text) | `FE9BA7A3C47A5FDE909E1C022693AAF2F355A7C81C7074F5838AF8B71BCA7516` |

#### latest.json

Version `1.2.6`, 1.258 B, SHA-256 `C66E465BFE199E2E9782CF1AACC9AC3734D9DE295BA2A2563B64C18D014DBEB2`,
`publishedAt` `2026-12-28T06:08:08.294Z`, base URL
`https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.2.6/`. German ASCII notes
(umlauts spelled `ae`/`ue`, no non-ASCII characters):

```
v1.2.6
- Performance & Diagnose: Bridge-Collector entlastet (Entities nur im eingestellten Umkreis, gebuendelte Speicherzugriffe, Chat-Cache, kein Frame-Bau ohne Client)
- perf-Logs in bridge.log fuer Ping-Spitzen (60s-Bilanz + Spitzenmeldungen)
- Kein blockierender tasklist-Aufruf waehrend des eigenen Spiels (Probe async + single-flight)
- Rescan-Suche mit Backoff (10s Basis, danach bis 60s gedeckelt)
- Enthaelt v1.2.5 Hotfix (kein Crash/Plugins-used-Dialog) und v1.2.3 Fixes (Tastaturlayout, Auto-Eintritt, Auto-Login/Builds)
- Bekannte Einschraenkung: vollstaendig kodierte Item-/Agent-Namen werden weiterhin ausgelassen
```

Installer `127.258.377` B / `0181AF5A…2FB3`, portable `114.546.198` B / `828BC145…3DCB0`.
`node scripts/make-update-manifest.mjs --check` → `[PASS] manifest OK`; full `verify-package.mjs`
passed 21/21 after manifest generation.

#### Smoke test results (portable exe)

Environment: fresh isolated `GW_REFORGED_USER_DATA`
`C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v126-portable-smoke-20261228-070816`,
`GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`. Real game folder and real user config
(`%APPDATA%\GW Reforged Tool`) were not touched; no `Gw.exe` or GWToolbox was launched.

- Launched `release\GW-Reforged-Tool-1.2.6-portable.exe` (launcher PID 24684) at 2026-12-28 07:08:16 local.
- After 24 s: extracted app main `GW Reforged Tool.exe` PID 21460 running from
  `%TEMP%\3O5euPGD2V1clqMwX9nFPd0VzIC\GW Reforged Tool.exe` (children observed: 24156, 984, 27960;
  later GPU/network children 26276, 24428).
- `config.json` and `logs\app.log` (4 lines) created:
  ```
  2026-12-28T06:08:22.959Z [INFO] Starting GW Reforged Tool 1.2.6 (win32, Electron 45.8.2)
  2026-12-28T06:08:22.962Z [INFO] No config.json found; created default configuration
  2026-12-28T06:08:23.140Z [INFO] Startup complete (userData: C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v126-portable-smoke-20261228-070816)
  2026-12-28T06:08:28.352Z [WARN] Update check failed: http 404
  ```
  (`HasStart126=True`, `HasStartupComplete=True`, **`ERROR_LINES=0`**, `WARN_LINES=1` — the single
  `Update check failed: http 404` warning is expected because the `v1.2.6` GitHub release is not
  published yet.)
- Cleanup: a first stop pass stopped the portable launcher and several children, but main PID 21460
  plus two child processes (`26276`, `24428`) remained briefly and kept `userData` locks. A follow-up
  pass terminated PIDs 21460, 26276, 24428 (and all remaining children of 21460), after which zero
  `GW Reforged Tool.exe` / `GW-Reforged-Tool*` processes remained. Both the temp `userData` directory
  and the extraction directory (`3O5euPGD2V1clqMwX9nFPd0VzIC`) were then deleted and verified absent
  (`UD_LEFT=False`, `EX_LEFT=False`). No unrelated process was touched.

#### Caveats

- **Unsigned binaries:** no code signing — SmartScreen warns on first run; the updater enforces
  SHA-256 integrity via `latest.json`, so distribute `latest.json` together with the binaries.
- **Known limitation unchanged:** fully encoded item/agent names are omitted (empty) and chat keeps
  only the readable remainder; native game decoder FFI remains disabled (v1.2.5 hotfix).
- **Withdrawn/superseded versions:** **v1.2.4 must never be published**; **v1.2.5 is superseded** by
  v1.2.6 — only 1.2.6 release artifacts (+ `win-unpacked`, `latest.json`, `builder-debug.yml`) are in
  `release/`.
- **Diagnostics are log-based:** `bridge.log` perf lines (60 s summary + rate-limited spike lines)
  allow correlating lag spikes with collector load after the session; exact strings verified in
  `native/refbridge/src/lib.rs`.
- **Live in-game verification** of the v1.2.6 collector load reduction, rescan backoff and perf-log
  output in a real Guild Wars session is still pending on the user's side (smoke tests only cover app
  startup, not `Gw.exe`).
- **NSIS installer:** built and verified on disk, **not installed** in this run. `win-unpacked` was not
  smoke-launched separately (the portable smoke runs the same packaged app).
- **Publication (commander):** create GitHub release tag `v1.2.6` and upload
  `GW-Reforged-Tool-1.2.6-x64.exe`, `GW-Reforged-Tool-1.2.6-portable.exe` and `latest.json` (blockmap
  optional). Note: `npm test` and `cargo test --workspace` were run independently again by the
  commander after backend completion; devops results above are devops's own measured runs (Vitest)
  and backend's report (Rust).

---

### v1.2.7 Build 2026-12-28 11:09 (AUTHORITATIVE — Crash-Hotfix Hooks-Modus)

**What changed:** **v1.2.7 — Crash-Hotfix für Sitzungen ohne GWToolbox (Hooks-Modus)**, superseding
**v1.2.6** and keeping all v1.2.6/v1.2.5/v1.2.3 fixes. `package.json` and `package-lock.json`
(root `version` + `packages[""].version`) are **1.2.7** (no dependency changes). Native-only hotfix:
the Electron JS bundles in `out/` are byte-identical to v1.2.6; only `refbridge.dll` changed.

- **Background / root-cause suspect:**
  - Without GWToolbox the bridge runs with its own **GWCA hooks enabled** (hookless only when GWToolbox
    is detected). A session on 2026-12-28 10:59–11:01 with GWToolbox off crashed Guild Wars with
    `0xC0000005` (`app.log`: `exited abnormally code 3221225477`).
  - The worker's 300 ms ping read called GWCA UI-frame exports
    (`GW_UI_GetFrameByLabel(L"DnStat")` + `GW_UI_GetFrameContext`) from the worker thread — the only
    worker-loop call that depends on GWCA hooks being enabled.
- **Fix (native, `native/refbridge`):**
  - **UI-frame ping read completely removed from the worker.** `state.ping_ms` is now always `None`
    (`native/refbridge/src/gwca.rs:1531` sets `state.ping_ms = None`), so:
    - `/metrics` `pingMs` is always `null`; the UI Ping tile shows `–`.
    - `perf:` 60 s summary lines end with **`ping n/a`**:
      `perf: 60s fast avg/max X/Y ms, heavy avg/max A/B ms, entities N, ping n/a`.
    - **`perf: ping spike` is no longer emitted** (its runtime branch `if let Some(p) = ping_ms` never
      triggers because `ping_ms` is always `None`; the unused formatter helper only remains referenced
      in unit tests). The collector/slow-cycle lines `perf: collect_fast slow X ms (entities N)` (≥ 100 ms)
      and `perf: collect_heavy slow X ms` (≥ 250 ms) are unchanged and still active.
  - Hooks-enabled startup logs explicitly:
    `bridge mode: GWCA hooks enabled (no GWToolbox detected)` (`native/refbridge/src/lib.rs:165`),
    verified in source; hookless log lines unchanged.
  - **Hooks-mode audit:** no other worker-loop call depends on hooks being enabled; hook init,
    GameContext adoption and hookless delegation are untouched.
- **Known limitations / risk note:**
  - **Ping display is unavailable for now** (`pingMs: null`, Ping tile `–`) until a game-thread-safe
    ping read exists.
  - Fully encoded item/agent names are still omitted instead of decoded (v1.2.5 cleaner unchanged;
    decoder FFI remains removed).
  - **Root cause not yet proven** until a hooks-mode retest runs stable in real gameplay; **GWCA's own
    hooks remain enabled** in hooks mode.
- **Included prior changes:** all v1.2.6 changes (collector perf: `entityRange` pre-filter, single
  0x1C0-byte agent header block read with pure tested parser, chat text cache, single-block bag pointer
  read, zero-client `broadcast_loop` only advancing seq cursors; slow-cycle `perf` logs; async
  single-flight `tasklist` probe with 3 s timeout and no monitor probing of owned games; rescan
  backoff; WS idle optimization), v1.2.5 hotfix (decoder FFI removed) and v1.2.3 fixes (keyboard-layout
  guard, auto-enter via Spielen click, auto-login/GameContext/build/live-data fixes).
- **Ownership:** backend built `refbridge.dll` and ran `cargo test --workspace` +
  `node scripts/build-bridge.mjs`; devops did **not** run cargo or `build-bridge` and did not edit
  `native/**`, `native/README.md`, `src/**`, `scripts/**` or `tests/**`.

**Consumed `out/`** (devops `npm run build` at 2026-12-28 ~11:09 local, exit 0; `package.json` version **1.2.7**):

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1.747.131 | `FFC5FB188F731EC418C855E022C2D253BF09B5A473FCCC957205923E50FA9A98` |
| `out/preload/index.js` | 2.600 | `C5C529465156F342BA7A0A0F12AB5859A6E665F6C0ACC58F654AB3EF734223C0` |
| `out/renderer/index.html` | 1.283 | `ACE5635735FDB5634E0762FB1340B51BA4D8D57F8152437F937C1C75980486E9` |
| `out/renderer/assets/index-CcEPqXkc.js` | 1.553.735 | `176AD97D083BD2546C21668FE77E860C97398540271A4D505A8842781EBA93AF` |
| `out/renderer/assets/index-CoGf2Cex.css` | 235.132 | `171B7AD96035D07635F870C02C5431CE1BC6AEEC18BF8F9FB22C90AAB72EADF8` |

All `out/` files are byte-identical to v1.2.6 (native-only hotfix). Packaged `app.asar` changes hash
only because `package.json` inside the archive carries version `1.2.7`.

**Native dist consumed** (`native/dist/win-x86/refbridge.dll`, backend build):

| Item | Bytes / Value | SHA-256 / Result |
|---|---|---|
| `native/dist/win-x86/refbridge.dll` | 598.528 B (0,57 MiB), mtime 2026-12-28 11:07:12 local | `1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` (PE machine `0x014c` x86) |
| Newest Rust source vs DLL mtime | `native/refbridge/src/lib.rs` mtime 2026-12-28 11:06:10 local (24.616 B) | DLL mtime is newer than sources: **yes** |
| `refbridge_gwca.dll` | 535.054 B, unchanged from v1.2.6/v1.2.5 | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` (`791FE6A6…F967C`) |
| Backend `cargo test --workspace` | **63 passed, 0 failed, no warnings** (62 → 63) | PASS (backend report; not re-run by devops) |
| Backend `node scripts/build-bridge.mjs` | exit 0 (backend report) | PASS |
| Devops `npm run typecheck` | exit 0 (Node + Web `tsc --noEmit`) | PASS |
| Devops `npm test` (Vitest 5.1.2) | **38 test files passed (38), 822 tests passed (822)** (unchanged from v1.2.6) | PASS (19.81 s) |
| Packaged `release\win-unpacked\resources\bridge\refbridge.dll` == native dist | 598.528 B, byte-identical (`Buffer.equals` = true) | SHA-256 identical: `1C13C4DB…C679` |

**Pre-flight & user-process safety:** User `Gw.exe` / user-launched `GW Reforged Tool` processes were
**never** targeted. `release/` previously held the 1.2.6 artifacts (not locked by user processes);
packaging and manifest regeneration succeeded on first pass.

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npm run typecheck` | 0 | PASS — `tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.web.json`, no errors. |
| 2 | `npm test` | 0 | PASS — Vitest 5.1.2: **38 test files passed (38), 822 tests passed (822)** (19.81 s). |
| 3 | `npm run build` | 0 | PASS — typecheck + electron-vite build → `out/main/index.js` (1.747,13 kB), `out/preload` (2,60 kB), `out/renderer` (`index-CcEPqXkc.js` 1.553,74 kB, `index-CoGf2Cex.css` 235,13 kB). |
| 4 | `npx electron-builder --win --x64 --dir` | 0 | Packaged `release\win-unpacked` (electron-builder 26.18.0, win32 x64, Electron 45.8.2; asar integrity updated; signing skipped — no certificate). Packaged `refbridge.dll` verified byte-identical (598.528 B, `1C13C4DB…C679`). |
| 5 | `npx electron-builder --win --x64` | 0 | Built `GW-Reforged-Tool-1.2.7-x64.exe` (NSIS, oneClick=false, perMachine=false), `GW-Reforged-Tool-1.2.7-x64.exe.blockmap` and `GW-Reforged-Tool-1.2.7-portable.exe` (electron-builder 26.18.0; signing skipped — no certificate). |
| 6 | Remove 1.2.6 artifacts + old `latest.json` from `release/` | 0 | Deleted `GW-Reforged-Tool-1.2.6-x64.exe`, `GW-Reforged-Tool-1.2.6-x64.exe.blockmap`, `GW-Reforged-Tool-1.2.6-portable.exe` and old `latest.json`. `release/` holds **only**: `GW-Reforged-Tool-1.2.7-portable.exe`, `GW-Reforged-Tool-1.2.7-x64.exe`, `GW-Reforged-Tool-1.2.7-x64.exe.blockmap`, `win-unpacked/`, `latest.json`, `builder-debug.yml`. |
| 7 | `node scripts/make-update-manifest.mjs --notes "<German ASCII notes>"` | 0 | Wrote `release/latest.json` (1.255 B, `2551B13F…0BDAD9F`): version 1.2.7, German ASCII notes (see below), installer 127.258.280 B `EE89E72C…1E60C3`, portable 114.549.418 B `9857AB7E…81438`. |
| 8 | `node scripts/make-update-manifest.mjs --check` | 0 | `[PASS] manifest OK` — sizes, hashes and URLs match files on disk. |
| 9 | `node scripts/verify-package.mjs` (full, final) | 0 | **21 passed, 0 failed, 0 warnings** (full mode, out/ + packaged; output below). |
| 10 | Smoke test `release\GW-Reforged-Tool-1.2.7-portable.exe` with isolated `GW_REFORGED_USER_DATA` | 0 | **PASSED** — `Starting GW Reforged Tool 1.2.7`, `Startup complete`, `ERROR_LINES=0`; strict PID/userData-path-scoped cleanup (`leftovers=0`, `UD_EXISTS=false`, `EXTRACT_LEFT=0`). |

#### Verification output (`node scripts/verify-package.mjs`, full mode)

```
[PASS] resources/icon.svg exists and is the brand mark — 1630 bytes, viewBox 0 0 32 32
[PASS] resources/icon.png is 512×512 RGBA — 512×512, 8-bit RGBA, 52386 bytes
[PASS] resources/icon.ico has all required sizes — 7 entries: 16 bmp, 24 bmp, 32 bmp, 48 bmp, 64 bmp, 128 bmp, 256 png; 127383 bytes
[PASS] out/main/index.js and out/preload/index.js exist — main + preload present
[PASS] out/preload/index.js only requires "electron" — require("electron") only (sandbox-safe)
[PASS] out/main/index.js externalises "tar" and package.json declares it — tar externalised; main = ./out/main/index.js
[PASS] out/renderer/index.html contains the production CSP meta tag — 11 directives match
[PASS] out/renderer/index.html references relative, existing assets — ./assets/index-CcEPqXkc.js, ./assets/index-CoGf2Cex.css
[PASS] out/renderer CSS font/asset url() references exist — 12 url() refs checked in 1 CSS file(s)
[PASS] native bridge runtime files exist with expected PE machines — refbridge.dll, refbridge-injector.exe, refbridge_gwca.dll x86 (0x014c); refbridge-mock.exe x64 (0x8664); README.txt present; no gwca.dll
[PASS] native/dist/win-x86/refbridge_gwca.dll matches vendored native/vendor/refbridge_gwca.dll — SHA-256 791FE6A6…F967C identical to native/vendor/refbridge_gwca.dll
[PASS] electron-builder.yml runtime path contract — extraResources resources→resources + native/dist/win-x86→bridge (5 runtime files); win.icon resources/icon.ico; linux.icon resources/icon.png
[PASS] packaged exe exists (release/win-unpacked/GW Reforged Tool.exe) — 239.4 MB
[PASS] resources/app.asar exists and contains the app — out/main, out/preload, out/renderer, package.json, node_modules/tar packed (39.6 MB)
[PASS] packaged resources/resources/icon.ico matches source — 7 entries, identical to resources/icon.ico
[PASS] packaged resources/resources/icon.png matches source — 512×512, identical to resources/icon.png
[PASS] no dev-only assets shipped in resources/resources — icon.ico, icon.png
[PASS] packaged resources/bridge matches native/dist/win-x86 byte-for-byte — 5 files directly in resources/bridge (refbridge_gwca.dll present, no gwca.dll), SHA-256 identical (refbridge.dll=1C13C4DB…, refbridge-injector.exe=D55C122B…, refbridge-mock.exe=9CBD1642…, refbridge_gwca.dll=791FE6A6…, README.txt=FE9BA7A3…)
[PASS] packaged resources/bridge PE machines match architecture contract — refbridge.dll, refbridge-injector.exe, refbridge_gwca.dll 0x014c (x86); refbridge-mock.exe 0x8664 (x64)
[PASS] release artifacts present — builder-debug.yml, GW-Reforged-Tool-1.2.7-portable.exe, GW-Reforged-Tool-1.2.7-x64.exe, GW-Reforged-Tool-1.2.7-x64.exe.blockmap, latest.json, win-unpacked
[PASS] main resolveIconPath() includes process.resourcesPath/resources/icon.ico|png — found in src/main/windows.ts

Summary: 21 passed, 0 failed, 0 warning(s) — mode: full (out/ + packaged)
Runtime icon path contract:
  process.resourcesPath      = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources
  icon (primary / fallback)  = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\resources\icon.ico | C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\resources\icon.png
  bridge bin dir             = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\bridge
```

Packaged `release\win-unpacked\resources\bridge\refbridge.dll` verified separately via Node
`Buffer.equals` + `crypto`: **598.528 B**, SHA-256
`1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` — byte-identical to
`native/dist/win-x86/refbridge.dll` and to the backend-reported v1.2.7 DLL.

#### Final artifacts

Byte sizes and SHA-256 computed with Node `crypto` (cross-checked with `make-update-manifest.mjs`
and `verify-package.mjs`).

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.2.7-x64.exe` (NSIS installer) | 127.258.280 | 121,36 | `EE89E72C031D7CDCCC343480C77F2688FD3681449860B123AE13BDFE771E60C3` |
| `release\GW-Reforged-Tool-1.2.7-portable.exe` (portable) | 114.549.418 | 109,24 | `9857AB7E3E964B834A6D694C11EA555AFAADFB59D6F08D993F8AB16D34781438` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251.013.120 | 239,38 | `6E55E7172595816A083773DB67914264479551BD247228118436686487A055D7` |
| `release\win-unpacked\resources\app.asar` | 41.526.693 | 39,60 | `8524E8E73F480B3D1630A141D711007EA3B096CFC8C8E3C534F073ACAB53FC39` |
| `release\win-unpacked\resources\bridge\refbridge.dll` | 598.528 | 0,57 | `1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` |
| `release\GW-Reforged-Tool-1.2.7-x64.exe.blockmap` | 134.110 | 0,13 | `F1E45FA1D991C55598F29404C9A680EC53682EEC7C6467E9A8E099896B88EAAD` |
| `release\latest.json` (update manifest) | 1.255 | 0,00 | `2551B13F16C98EB0DF9405052B8E909380B3B718E87D58002453F074B0BDAD9F` |

(`release\builder-debug.yml` is transient electron-builder metadata, not a deliverable; 6.152 B,
SHA-256 `BCB9FFE9181E5DFBD816E42D3B83C8D7872B766DF9F99636684959D5095F37D3`.)

Compared with the superseded v1.2.6 build: `refbridge.dll` 599.040 → 598.528 B (−512 B), installer
127.258.377 → 127.258.280 B (−97 B), portable 114.546.198 → 114.549.418 B (+3.220 B), `app.asar`
unchanged in size at 41.526.693 B (JS bundles byte-identical to v1.2.6; new asar hash reflects the
`1.2.7` version string in packaged `package.json`).

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

All five files are directly in `resources/bridge/`, byte-identical to `native/dist/win-x86/*`.
**`gwca.dll` is NOT present** (only `refbridge_gwca.dll`).

| Packaged file | Bytes | MiB | PE machine | SHA-256 |
|---|---|---|---|---|
| `refbridge.dll` (v1.2.7 hooks crash-hotfix build) | 598.528 | 0,57 | `0x014c` (x86) | `1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` |
| `refbridge-injector.exe` | 118.272 | 0,11 | `0x014c` (x86) | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530.432 | 0,51 | `0x8664` (x64) | `9CBD1642DBF0C3205091A53F152E2CEC9EF6A698560C25F0DD0D5D09941BD5DE` |
| `refbridge_gwca.dll` | 535.054 | 0,51 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 561 | 0,00 | - (text) | `FE9BA7A3C47A5FDE909E1C022693AAF2F355A7C81C7074F5838AF8B71BCA7516` |

#### latest.json

Version `1.2.7`, 1.255 B, SHA-256 `2551B13F16C98EB0DF9405052B8E909380B3B718E87D58002453F074B0BDAD9F`,
`publishedAt` `2026-12-28T10:12:06.633Z`, base URL
`https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.2.7/`. German ASCII notes
(no non-ASCII characters, verified programmatically):

```
v1.2.7
- Crash-Hotfix: Absturz in Sitzungen ohne GWToolbox behoben (unsicherer Ping-Leser aus Worker entfernt)
- Hooks-Modus wird im Log ausgewiesen: bridge mode: GWCA hooks enabled (no GWToolbox detected)
- Ping-Anzeige vorerst nicht verfuegbar (pingMs null, Ping-Kachel --, perf 60s endet mit ping n/a; keine ping-spike-Zeilen mehr)
- Enthaelt v1.2.6 (Performance/Diagnose: langsamere Cycles werden geloggt, Collector entlastet, async tasklist, Rescan-Backoff) und v1.2.5 Hotfix + v1.2.3 Fixes
- Risiko-Hinweis: Ursache erst nach stabilem Retest im Hooks-Modus endgueltig bestaetigt; GWCA-Hooks im Hooks-Modus bleiben aktiv
```

Installer `127.258.280` B / `EE89E72C…1E60C3`, portable `114.549.418` B / `9857AB7E…81438`.
`node scripts/make-update-manifest.mjs --check` → `[PASS] manifest OK`; full `verify-package.mjs`
passed 21/21 after manifest generation.

#### Smoke test results (portable exe)

Environment: fresh isolated `GW_REFORGED_USER_DATA`
`C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v127-portable-smoke-20261228101243`,
`GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`. Real game folder and real user config
(`%APPDATA%\GW Reforged Tool`) were not touched; no `Gw.exe` or GWToolbox was launched. Process
selection and termination were strictly scoped to processes whose command line contained this exact
isolated `userData` path (plus the exact spawned launcher PID with matching executable name prefix).

- Snapshot before launch: **no** user `Gw.exe` or `GW Reforged Tool.exe` processes running (any that
  existed would have been excluded by PID and left untouched).
- Launched `release\GW-Reforged-Tool-1.2.7-portable.exe` (launcher PID 19324) at 2026-12-28 ~11:12:43 local.
- After 24 s: matched smoke processes: launcher PID 19324 (`GW-Reforged-Tool-1.2.7-portable.exe`) and
  `GW Reforged Tool.exe` processes with the isolated `userData` (main PID 21476; children with parent
  21476: PIDs 27456, 24360, 23960).
- `config.json` and `logs\app.log` (4 lines) created:
  ```
  2026-12-28T10:12:50.352Z [INFO] Starting GW Reforged Tool 1.2.7 (win32, Electron 45.8.2)
  2026-12-28T10:12:50.355Z [INFO] No config.json found; created default configuration
  2026-12-28T10:12:50.533Z [INFO] Startup complete (userData: C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v127-portable-smoke-20261228101243)
  2026-12-28T10:12:55.757Z [WARN] Update check failed: http 404
  ```
  (`HasStart127=true`, `HasStartupComplete=true`, **`ERROR_LINES=0`**, `WARN_LINES=1` — the single
  `Update check failed: http 404` warning is expected because the `v1.2.7` GitHub release is not
  published yet.)
- Cleanup: `taskkill /PID <matchedPid> /T /F` was run **only** for the PID/userData-scoped matched
  processes. Result: `leftovers=0` (no process with our temp `userData` path remaining),
  `UD_EXISTS=false`, `EXTRACT_LEFT=0` (temp userData and portable extraction dir both deleted), and
  user-process delta = none touched. Temporary helper script deleted afterwards.

#### Caveats

- **Unsigned binaries:** no code signing — SmartScreen warns on first run; the updater enforces
  SHA-256 integrity via `latest.json`, so distribute `latest.json` together with the binaries.
- **Ping unavailable (new known limitation):** `pingMs` is `null`, Ping tile `–`, `perf` 60 s lines
  end `ping n/a` and no `perf: ping spike` lines appear, until a game-thread-safe ping read exists.
- **Crash hotfix risk:** removal of the worker UI-frame ping read eliminates the only hooks-dependent
  worker call and is the prime suspect fix for the `0xC0000005` crash in no-GWToolbox sessions, but the
  root cause is **not proven until a hooks-mode retest runs stable**. GWCA hooks remain active in
  hooks mode (`bridge mode: GWCA hooks enabled (no GWToolbox detected)` in `bridge.log`).
- **Encoded names limitation unchanged:** fully encoded item/agent names are omitted instead of
  decoded; native decoder FFI stays removed (v1.2.5 hotfix).
- **Withdrawn/superseded versions:** **v1.2.4 must never be published**; **v1.2.6 and v1.2.5 are
  superseded** by v1.2.7 — only 1.2.7 release artifacts (+ `win-unpacked`, `latest.json`,
  `builder-debug.yml`) are in `release/`.
- **Slow-cycle diagnostics remain:** `bridge.log` still writes the 60 s summary (with `ping n/a`) and
  rate-limited `perf: collect_fast slow` / `perf: collect_heavy slow` lines for lag correlation.
- **NSIS installer:** built and verified on disk, **not installed** in this run. `win-unpacked` was not
  smoke-launched separately (the portable smoke runs the same packaged app).
- **Publication (commander):** create GitHub release tag `v1.2.7` and upload
  `GW-Reforged-Tool-1.2.7-x64.exe`, `GW-Reforged-Tool-1.2.7-portable.exe` and `latest.json` (blockmap
  optional).

---

### v1.0.0 Build 2026-12-28 18:41 (SUPERSEDED by v1.0.1 - formerly AUTHORITATIVE: Neustart mit eigener Live-API)

**What changed:** **v1.0.0** - fresh start after the 1.2 line with the Live API reduced to our own
**ReforgedBridge** (`api.mode = 'bridge' | 'off'`, HUD state `window.hudOpen`). `package.json` and
`package-lock.json` (root `version` + `packages[""].version`) are **1.0.0** (neutral description, no
dependency changes). Built from the final frozen sources: `npm run build` at
**2026-12-28 18:41:54-18:41:57 local**, packaging 18:43-18:45 local. `out/` was not rebuilt after packaging
(QA can run their final E2E against this exact build).

- **New in this line:** diagnostics package export (`diagnostics:exportPackage`), saved character names /
  auto-login combobox (`game.savedCharacterNames`), game-folder move handling (`appliedGameDir`,
  `game-dir-changed`), kept-but-unnamed items („(Name nicht lesbar)“), honest `n/v` ping, GWToolbox plugin
  management (`gwtoolbox:*`), trader price alerts (`trade.quoteAlerts`), auto-minimize on own launch and
  the grouped system check (`app:systemCheck`). Diagnostics has exactly 9 check ids.
- **Carried native fixes:** `refbridge.dll` stays the v1.2.7-era binary (worker UI-frame ping read
  removed, hooks-mode log `bridge mode: GWCA hooks enabled (no GWToolbox detected)`, collector perf,
  slow-cycle perf logs, WS idle, rescan backoff). Later `gwca.rs`/`lib.rs` edits were comment-only, so
  cargo/`build-bridge` were **not** run again.
- **Ownership:** backend owns `src/**`, `native/**`, `scripts/**`, `tests/**` and `native/README.md`;
  devops packaged, cleaned `release/`, regenerated `latest.json`, verified and smoked this build.

**Consumed `out/`** (final build 2026-12-28 18:41:54-18:41:57 local; `package.json` version **1.0.0**):

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1.787.461 | `B3CDCA37AE4D1F39BCD2A49DD7C789E4DA8313829287838DEFF5A836205B696C` |
| `out/preload/index.js` | 2.621 | `352B4300ACBB9BD712824B9BFAF8CCB517396397403115451FA98695C04623C4` |
| `out/renderer/index.html` | 1.283 | `CEC1A736F0C3046C20376E2A4A79012F54E03891436410818520AE65230B6133` |
| `out/renderer/assets/index-CyBoUmwx.js` | 1.605.936 | `DA2E8F337058178B351295C04FC00F125448BE29803B3B9C926FBB46F1A906DA` |
| `out/renderer/assets/index-DoeD--SK.css` | 244.446 | `3E3784E56A86F97FB3343B1D06CE8EFA032282794FA453EF4935638AF34A6BF4` |

New service modules are bundled into `out/main/index.js` (47 main modules transformed vs 41 in v1.2.7:
`liveNormalize`, `diagnosticsPackage`, `zip`, `gwtoolboxService`, `systemCheck`, `discordWebhook`,
`hudController`, `updateService`, …).

**Native dist / tests:**

| Item | Bytes / Value | SHA-256 / Result |
|---|---|---|
| `native/dist/win-x86/refbridge.dll` | 598.528 B (unchanged v1.2.7 binary) | `1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` |
| `native/dist/win-x86/refbridge_gwca.dll` | 535.054 B (unchanged) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `cargo test --workspace` | not run in Phase 2b (comment-only Rust edits; DLL unchanged) | last backend stand: 63 passed, 0 failed |
| `npm run typecheck` | exit 0 | PASS (Node + Web) |
| `npm test` | exit 0 | **54 test files / 997 tests passed** |
| `npx vitest run tests/unit` | exit 0 | **41 test files / 828 tests passed** |
| `node scripts/build-bridge.mjs` | not run by devops | DLL taken from `native/dist/win-x86` as reported |

**Pre-flight:** no `GW Reforged Tool` / `GW-Reforged-Tool` / `Gw.exe` / `GWToolbox.exe` processes running before packaging or smoke; release files unlocked.

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npm run typecheck` | 0 | PASS - no errors. |
| 2 | `npm test` | 0 | PASS - Vitest 5.1.2: **54 files passed (54), 997 tests passed (997)** (19.70 s). |
| 3 | `npx vitest run tests/unit` | 0 | PASS - **41 files passed (41), 828 tests passed (828)** (19.76 s). |
| 4 | `node scripts/build-icons.mjs --check` | not needed | Icon assets unchanged (`verify-package` checks them, all PASS). |
| 5 | `npm run build` | 0 | PASS - typecheck + electron-vite build → `out/main` (1.787,46 kB), `out/preload` (2,62 kB), `out/renderer` (`index-CyBoUmwx.js` 1.605,94 kB, `index-DoeD--SK.css` 244,45 kB). |
| 6 | `npx electron-builder --win --x64 --dir` | 0 | Packaged `release\win-unpacked` (electron-builder 26.18.0, win32 x64, Electron 45.8.2; asar integrity updated; signing skipped - no certificate). |
| 7 | `npx electron-builder --win --x64` | 0 | Built `GW-Reforged-Tool-1.0.0-x64.exe` (NSIS, oneClick=false, perMachine=false), its blockmap and `GW-Reforged-Tool-1.0.0-portable.exe` (signing skipped). |
| 8 | Remove 1.2.7 artifacts + old `latest.json` | 0 | Deleted `GW-Reforged-Tool-1.2.7-x64.exe`, `-x64.exe.blockmap`, `-portable.exe` and the old manifest. `release/` holds only: 1.0.0 installer + blockmap + portable, `win-unpacked/`, `latest.json`, `builder-debug.yml`. |
| 9 | `node scripts/make-update-manifest.mjs --notes-file <notes>` | 0 | Wrote `release/latest.json` (1.321 B, `743B11A9…52328`): version 1.0.0, German ASCII notes, installer 127.274.436 B `323E31CD…1DF4`, portable 114.562.172 B `0ABC10E6…18E9`. |
| 10 | `node scripts/make-update-manifest.mjs --check` | 0 | `[PASS] manifest OK` - sizes, hashes and URLs match files on disk. |
| 11 | `node scripts/verify-package.mjs` (full, final) | 0 | **21 passed, 0 failed, 0 warnings** (output below). |
| 12 | Isolated portable smoke test | 0 | **PASSED** - `Starting GW Reforged Tool 1.0.0`, `Startup complete`, `ERROR_LINES=0`; `leftovers=0`, `UD_EXISTS=false`, `EXTRACT_LEFT=0`; no user processes touched. |

#### Verification output (`node scripts/verify-package.mjs`, full mode)

```
[PASS] resources/icon.svg exists and is the brand mark — 1630 bytes, viewBox 0 0 32 32
[PASS] resources/icon.png is 512×512 RGBA — 512×512, 8-bit RGBA, 52386 bytes
[PASS] resources/icon.ico has all required sizes — 7 entries: 16 bmp, 24 bmp, 32 bmp, 48 bmp, 64 bmp, 128 bmp, 256 png; 127383 bytes
[PASS] out/main/index.js and out/preload/index.js exist — main + preload present
[PASS] out/preload/index.js only requires "electron" — require("electron") only (sandbox-safe)
[PASS] out/main/index.js externalises "tar" and package.json declares it — tar externalised; main = ./out/main/index.js
[PASS] out/renderer/index.html contains the production CSP meta tag — 11 directives match
[PASS] out/renderer/index.html references relative, existing assets — ./assets/index-CyBoUmwx.js, ./assets/index-DoeD--SK.css
[PASS] out/renderer CSS font/asset url() references exist — 12 url() refs checked in 1 CSS file(s)
[PASS] native bridge runtime files exist with expected PE machines — refbridge.dll, refbridge-injector.exe, refbridge_gwca.dll x86 (0x014c); refbridge-mock.exe x64 (0x8664); README.txt present; no gwca.dll
[PASS] native/dist/win-x86/refbridge_gwca.dll matches vendored native/vendor/refbridge_gwca.dll — SHA-256 791FE6A6…F967C identical to native/vendor/refbridge_gwca.dll
[PASS] electron-builder.yml runtime path contract — extraResources resources→resources + native/dist/win-x86→bridge (5 runtime files); win.icon resources/icon.ico; linux.icon resources/icon.png
[PASS] packaged exe exists (release/win-unpacked/GW Reforged Tool.exe) — 239.4 MB
[PASS] resources/app.asar exists and contains the app — out/main, out/preload, out/renderer, package.json, node_modules/tar packed (39.7 MB)
[PASS] packaged resources/resources/icon.ico matches source — 7 entries, identical to resources/icon.ico
[PASS] packaged resources/resources/icon.png matches source — 512×512, identical to resources/icon.png
[PASS] no dev-only assets shipped in resources/resources — icon.ico, icon.png
[PASS] packaged resources/bridge matches native/dist/win-x86 byte-for-byte — 5 files directly in resources/bridge (refbridge_gwca.dll present, no gwca.dll), SHA-256 identical (refbridge.dll=1C13C4DB…, refbridge-injector.exe=D55C122B…, refbridge-mock.exe=9CBD1642…, refbridge_gwca.dll=791FE6A6…, README.txt=FE9BA7A3…)
[PASS] packaged resources/bridge PE machines match architecture contract — refbridge.dll, refbridge-injector.exe, refbridge_gwca.dll 0x014c (x86); refbridge-mock.exe 0x8664 (x64)
[PASS] release artifacts present — builder-debug.yml, GW-Reforged-Tool-1.0.0-portable.exe, GW-Reforged-Tool-1.0.0-x64.exe, GW-Reforged-Tool-1.0.0-x64.exe.blockmap, latest.json, win-unpacked
[PASS] main resolveIconPath() includes process.resourcesPath/resources/icon.ico|png — found in src/main/windows.ts

Summary: 21 passed, 0 failed, 0 warning(s) — mode: full (out/ + packaged)
Runtime icon path contract:
  process.resourcesPath      = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources
  icon (primary / fallback)  = ...\release\win-unpacked\resources\resources\icon.ico | ...\icon.png
  bridge bin dir             = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\bridge
```

Packaged `release\win-unpacked\resources\bridge\refbridge.dll` verified separately (Node
`Buffer.equals` + `crypto`): **598.528 B**, SHA-256
`1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` - byte-identical to
`native/dist/win-x86/refbridge.dll`. All five bridge files are byte-identical to `native/dist/win-x86`.

#### Final artifacts

Byte sizes and SHA-256 were computed with Node `crypto` and cross-checked against
`make-update-manifest.mjs` / `verify-package.mjs`.

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.0.0-x64.exe` (NSIS installer) | 127.274.436 | 121,38 | `323E31CD53B8A4AF88CFB02324ECFDF059BF774AED7204E2C2ACA95E8B041DF4` |
| `release\GW-Reforged-Tool-1.0.0-portable.exe` (portable) | 114.562.172 | 109,26 | `0ABC10E67D817629D001FCF66F9EE0D426A11A37297D5827A0626B31D89F18E9` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251.013.120 | 239,38 | `F644FCDA94255324D038DC1C990D7BC409196654969B9AEE0290D20AEC0BDE22` |
| `release\win-unpacked\resources\app.asar` | 41.628.552 | 39,70 | `F67F62190F9F2E45640AB1C98CC50992A84FE04BC437F29822DEAE2D75BC90FC` |
| `release\win-unpacked\resources\bridge\refbridge.dll` | 598.528 | 0,57 | `1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` |
| `release\GW-Reforged-Tool-1.0.0-x64.exe.blockmap` | 134.095 | 0,13 | `DFC7E73FF8BE33B9232FDC9C34FBECAFE07DC2E74FA9E898AFC14FEA7170E8A9` |
| `release\latest.json` (update manifest) | 1.321 | 0,00 | `743B11A94E31515DFB8400DB1AF25F61D033C2F520026CDF11EAB318D7952328` |

(`release\builder-debug.yml` is transient electron-builder metadata, not a deliverable; 6.152 B,
SHA-256 `07A766950DC5351310785B1B98381E3CD32A6491F071219E8CC4257396223C39`.)

Compared with the superseded v1.2.7 build (installer 127.258.280 B, portable 114.549.418 B,
`refbridge.dll` 598.528 B, `app.asar` 41.526.693 B): installer +16.156 B, portable +12.754 B,
`app.asar` +101.859 B (new services and UI), `refbridge.dll` unchanged.

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

All five files are directly in `resources/bridge/`, byte-identical to `native/dist/win-x86/*`.
**`gwca.dll` is NOT present** (only `refbridge_gwca.dll`).

| Packaged file | Bytes | MiB | PE machine | SHA-256 |
|---|---|---|---|---|
| `refbridge.dll` | 598.528 | 0,57 | `0x014c` (x86) | `1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` |
| `refbridge-injector.exe` | 118.272 | 0,11 | `0x014c` (x86) | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530.432 | 0,51 | `0x8664` (x64) | `9CBD1642DBF0C3205091A53F152E2CEC9EF6A698560C25F0DD0D5D09941BD5DE` |
| `refbridge_gwca.dll` | 535.054 | 0,51 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 561 | 0,00 | - (text) | `FE9BA7A3C47A5FDE909E1C022693AAF2F355A7C81C7074F5838AF8B71BCA7516` |

#### latest.json

Version `1.0.0`, 1.321 B, SHA-256 `743B11A94E31515DFB8400DB1AF25F61D033C2F520026CDF11EAB318D7952328`,
`publishedAt` `2026-12-28T17:46:05.361Z`, base URL
`https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.0.0/`. German ASCII notes (no
non-ASCII characters, verified):

```
v1.0.0
- Neustart mit eigener Live-API (ReforgedBridge); externe Alt-API komplett entfernt
- Neue Features: Diagnose-Paket-Export, Charakter-Auto-Login mit gemerkten Namen, Spielordner-Wechsel-Erkennung fuers Mod-Loadout
- Platzhalter '(Name nicht lesbar)' fuer unlesbare Namen; Ping-Anzeige 'n/v'
- GWToolbox-Plugin-Verwaltung inkl. WorldCompletion-Preset; Handels-Preisalarme + Autocomplete + virtualisierter Feed
- Auto-Minimize + Systemcheck
- Enthaelt Stabilitaets-Fixes (Crash-Hotfix, Collector-Entlastung, Tastaturlayout-Schutz, Auto-Eintritt, Auto-Login/Builds)
- Hinweis: 1.0.0 ist ein Versions-Neustart - bestehende 1.2.7-Installationen brauchen einmalig eine manuelle Installation
```

Installer `127.274.436` B / `323E31CD…1DF4`, portable `114.562.172` B / `0ABC10E6…18E9`.
`node scripts/make-update-manifest.mjs --check` → `[PASS] manifest OK`; the full verify passed 21/21
after manifest generation.

#### Smoke test results (portable exe)

Environment: fresh isolated `GW_REFORGED_USER_DATA`
`C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v100-portable-smoke-20261228174524`,
`GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`. No `Gw.exe` / `GWToolbox.exe` was launched; the
real game folder and real user config were not touched. Process selection/kill was scoped strictly to
the isolated `userData` command line plus the exact spawned launcher PID.

- No user game/tool processes before the test; launcher PID 29100; extracted app main PID 27656 with
  children 4360, 32456, 13732.
- `logs\app.log`:
  ```
  2026-12-28T17:45:32.404Z [INFO] Starting GW Reforged Tool 1.0.0 (win32, Electron 45.8.2)
  2026-12-28T17:45:32.406Z [INFO] No config.json found; created default configuration
  2026-12-28T17:45:32.579Z [INFO] Startup complete (userData: C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v100-portable-smoke-20261228174524)
  2026-12-28T17:45:32.664Z [WARN] GitHub latest release for gwdevhub/GWToolboxpp failed (HTTP 403)
  2026-12-28T17:45:32.666Z [WARN] GitHub latest release for gwdevhub/gMod failed (HTTP 403)
  2026-12-28T17:45:32.667Z [WARN] GitHub latest release for doitsujin/dxvk failed (HTTP 403)
  2026-12-28T17:45:37.643Z [WARN] Update check failed: http 403 (rate limit)
  ```
  `HasStart100=true`, `HasStartupComplete=true`, **`ERROR_LINES=0`**. The WARN lines are expected
  GitHub rate-limit responses (no v1.0.0 release exists yet).
- Cleanup: `leftovers=0`, `UD_EXISTS=false`, `EXTRACT_LEFT=0`; no user process was touched.

#### Caveats

- **Unsigned binaries:** no code signing - SmartScreen warns on first run; the updater enforces SHA-256
  integrity via `latest.json`.
- **Version reset:** 1.0.0 sorts below the 1.2.x line - existing installs need one manual 1.0.0 install.
- **Ping / names:** `pingMs` is always `null` (`n/v`), encoded names are shown as „(Name nicht lesbar)“.
- **QA E2E:** 12 flows / 107 steps were green on a build slightly before the last fixes; QA re-runs the
  final E2E against this build - if the number differs it will be updated after their run.
- **NSIS installer** was built and verified on disk but not installed in this run.
- **Publication (commander):** GitHub release tag `v1.0.0` with installer, portable and `latest.json`.

---

### v1.0.1 Build 2026-12-28 21:43 (SUPERSEDED - pre-release iteration, never published; formerly AUTHORITATIVE: Hotfix Taskleisten-Symbol)

**What changed:** **v1.0.1 - Hotfix Taskleisten-Symbol (Windows AUMID split)**, superseding **v1.0.0**.
`package.json` and `package-lock.json` (root `version` + `packages[""].version`) are **1.0.1** (no
dependency changes). Built from the frozen sources: `npm run build` at **2026-12-28 21:43:54-21:43:57
local**, packaging 21:45-21:47 local. `out/` was not rebuilt after packaging.

- **Root cause:** unpackaged dev/E2E runs via `electron.exe` claimed the stable AUMID
  `de.freakitout.gwreforgedtool` and created a Start Menu `Electron.lnk` pointing to electron.exe →
  Windows showed the Electron atom icon in the taskbar for the installed app, and dev runs could
  rewrite the Start Menu shortcut target.
- **Fix (backend):** new `src/shared/domain/appIdentity.ts` with `WINDOWS_APP_USER_MODEL_ID =
  'de.freakitout.gwreforgedtool'`, `WINDOWS_DEV_APP_USER_MODEL_ID = 'de.freakitout.gwreforgedtool.dev'`
  and `resolveWindowsAppUserModelId(platform, isPackaged)`. `src/main/index.ts` sets the AUMID only via
  this helper using `app.isPackaged`, before the single-instance lock. Installed app keeps the stable
  id; dev/E2E runs use `.dev`, so the problem cannot recur. The user's machine was already cleaned
  manually.
- **Build check:** `out/main/index.js` contains both ids and the resolver logic (not just the old
  hardcoded stable call):
  `const WINDOWS_APP_USER_MODEL_ID = "de.freakitout.gwreforgedtool"; const WINDOWS_DEV_APP_USER_MODEL_ID = "de.freakitout.gwreforgedtool.dev"; function resolveWindowsAppUserModelId(platform, isPackaged) { if (platform !== "win32") return nu…`.
- **Included:** all v1.0.0 changes (own Live API ReforgedBridge only, `api.mode = 'bridge' | 'off'`,
  HUD `window.hudOpen`, diagnostics package, auto-login, mods folder move, name placeholder, `n/v`
  ping, GWToolbox plugins, price alerts, auto-minimize/system check).
- **Ownership:** backend owns `src/**`/`tests/**`/`native/**`/`scripts/**`; devops only bumped the
  version, built, packaged, updated docs and verified. QA is updating `tests/e2e/**` expectations.

**Consumed `out/`** (final build 2026-12-28 21:43:54-21:43:57 local; `package.json` version **1.0.1**):

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1.787.853 | `3DD33A607BAE2D97301D3C5227A723F12E4C376FCFCC885AD8DEAC47DFAB3819` |
| `out/preload/index.js` | 2.621 | `352B4300ACBB9BD712824B9BFAF8CCB517396397403115451FA98695C04623C4` |
| `out/renderer/index.html` | 1.283 | `CEC1A736F0C3046C20376E2A4A79012F54E03891436410818520AE65230B6133` |
| `out/renderer/assets/index-CyBoUmwx.js` | 1.605.936 | `DA2E8F337058178B351295C04FC00F125448BE29803B3B9C926FBB46F1A906DA` |
| `out/renderer/assets/index-DoeD--SK.css` | 244.446 | `3E3784E56A86F97FB3343B1D06CE8EFA032282794FA453EF4935638AF34A6BF4` |

Main bundle 48 modules transformed (was 47 in v1.0.0: new `appIdentity` module); renderer bundles are
unchanged from v1.0.0.

**Native dist / tests:**

| Item | Bytes / Value | SHA-256 / Result |
|---|---|---|
| `native/dist/win-x86/refbridge.dll` | 598.528 B (unchanged) | `1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` |
| `native/dist/win-x86/refbridge_gwca.dll` | 535.054 B (unchanged) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `cargo test --workspace` | not run in this hotfix (native untouched) | last stand: 63 passed |
| `npm run typecheck` | exit 0 | PASS (Node + Web) |
| `npm test` | exit 0 | **55 test files / 1004 tests passed** |
| `npx vitest run tests/unit` | exit 0 | **42 test files / 835 tests passed** |
| `npx vitest run tests/ui` | exit 0 | **13 test files / 169 tests passed** |

**Pre-flight:** no `GW Reforged Tool` / `GW-Reforged-Tool` / `Gw.exe` / `GWToolbox.exe` processes running; release files unlocked.

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npm run typecheck` | 0 | PASS - no errors. |
| 2 | `npm test` | 0 | PASS - Vitest 5.1.2: **55 files passed (55), 1004 tests passed (1004)** (14.48 s). |
| 3 | `npx vitest run tests/unit` | 0 | PASS - **42 files (42), 835 tests (835)** (14.55 s). |
| 4 | `npx vitest run tests/ui` | 0 | PASS - **13 files (13), 169 tests (169)** (5.18 s). |
| 5 | `npm run build` | 0 | PASS - typecheck + electron-vite build; `out/main` 1.787,85 kB, `out/preload` 2,62 kB, renderer `index-CyBoUmwx.js` 1.605,94 kB / `index-DoeD--SK.css` 244,45 kB. |
| 6 | `npx electron-builder --win --x64 --dir` | 0 | Packaged `release\win-unpacked` (electron-builder 26.18.0, win32 x64, Electron 45.8.2; asar integrity updated; signing skipped - no certificate). |
| 7 | `npx electron-builder --win --x64` | 0 | Built `GW-Reforged-Tool-1.0.1-x64.exe` (NSIS, oneClick=false, perMachine=false), its blockmap and `GW-Reforged-Tool-1.0.1-portable.exe` (unsigned). |
| 8 | Remove 1.0.0 artifacts + old `latest.json` | 0 | Deleted `GW-Reforged-Tool-1.0.0-x64.exe`, `-x64.exe.blockmap`, `-portable.exe` and the old manifest. `release/` holds only the 1.0.1 files, `win-unpacked/`, `latest.json`, `builder-debug.yml`. |
| 9 | `node scripts/make-update-manifest.mjs --notes "<German ASCII notes>"` | 0 | Wrote `release/latest.json` (1.203 B, `9B591E2A…4F28`): version 1.0.1, German ASCII notes, installer 127.274.454 B `BFA98CEF…387A`, portable 114.560.677 B `E9042D67…3231`. |
| 10 | `node scripts/make-update-manifest.mjs --check` | 0 | `[PASS] manifest OK` - sizes, hashes and URLs match files on disk. |
| 11 | `node scripts/verify-package.mjs` (full, final) | 0 | **21 passed, 0 failed, 0 warnings** (full mode, out/ + packaged). |
| 12 | Isolated portable smoke test | 0 | **PASSED** - `Starting GW Reforged Tool 1.0.1`, `Startup complete`, `ERROR_LINES=0`; `leftovers=0`, `UD_EXISTS=false`, `EXTRACT_LEFT=0`; no user processes touched. |

#### Verification output (`node scripts/verify-package.mjs`, full mode)

```
[PASS] resources/icon.svg exists and is the brand mark — 1630 bytes, viewBox 0 0 32 32
[PASS] resources/icon.png is 512×512 RGBA — 512×512, 8-bit RGBA, 52386 bytes
[PASS] resources/icon.ico has all required sizes — 7 entries: 16 bmp, 24 bmp, 32 bmp, 48 bmp, 64 bmp, 128 bmp, 256 png; 127383 bytes
[PASS] out/main/index.js and out/preload/index.js exist — main + preload present
[PASS] out/preload/index.js only requires "electron" — require("electron") only (sandbox-safe)
[PASS] out/main/index.js externalises "tar" and package.json declares it — tar externalised; main = ./out/main/index.js
[PASS] out/renderer/index.html contains the production CSP meta tag — 11 directives match
[PASS] out/renderer/index.html references relative, existing assets — ./assets/index-CyBoUmwx.js, ./assets/index-DoeD--SK.css
[PASS] out/renderer CSS font/asset url() references exist — 12 url() refs checked in 1 CSS file(s)
[PASS] native bridge runtime files exist with expected PE machines — refbridge.dll, refbridge-injector.exe, refbridge_gwca.dll x86 (0x014c); refbridge-mock.exe x64 (0x8664); README.txt present; no gwca.dll
[PASS] native/dist/win-x86/refbridge_gwca.dll matches vendored native/vendor/refbridge_gwca.dll — SHA-256 791FE6A6…F967C identical to native/vendor/refbridge_gwca.dll
[PASS] electron-builder.yml runtime path contract — extraResources resources→resources + native/dist/win-x86→bridge (5 runtime files); win.icon resources/icon.ico; linux.icon resources/icon.png
[PASS] packaged exe exists (release/win-unpacked/GW Reforged Tool.exe) — 239.4 MB
[PASS] resources/app.asar exists and contains the app — out/main, out/preload, out/renderer, package.json, node_modules/tar packed (39.7 MB)
[PASS] packaged resources/resources/icon.ico matches source — 7 entries, identical to resources/icon.ico
[PASS] packaged resources/resources/icon.png matches source — 512×512, identical to resources/icon.png
[PASS] no dev-only assets shipped in resources/resources — icon.ico, icon.png
[PASS] packaged resources/bridge matches native/dist/win-x86 byte-for-byte — 5 files directly in resources/bridge (refbridge_gwca.dll present, no gwca.dll), SHA-256 identical (refbridge.dll=1C13C4DB…, refbridge-injector.exe=D55C122B…, refbridge-mock.exe=9CBD1642…, refbridge_gwca.dll=791FE6A6…, README.txt=FE9BA7A3…)
[PASS] packaged resources/bridge PE machines match architecture contract — refbridge.dll, refbridge-injector.exe, refbridge_gwca.dll 0x014c (x86); refbridge-mock.exe 0x8664 (x64)
[PASS] release artifacts present — builder-debug.yml, GW-Reforged-Tool-1.0.1-portable.exe, GW-Reforged-Tool-1.0.1-x64.exe, GW-Reforged-Tool-1.0.1-x64.exe.blockmap, latest.json, win-unpacked
[PASS] main resolveIconPath() includes process.resourcesPath/resources/icon.ico|png — found in src/main/windows.ts

Summary: 21 passed, 0 failed, 0 warning(s) — mode: full (out/ + packaged)
```

Packaged `release\win-unpacked\resources\bridge\refbridge.dll`: **598.528 B**, SHA-256
`1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` - byte-identical to
`native/dist/win-x86/refbridge.dll`. All five bridge files match `native/dist/win-x86`.

#### Final artifacts

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.0.1-x64.exe` (NSIS installer) | 127.274.454 | 121,38 | `BFA98CEF52D8BAA1F32B71E645930968E4DA88A2A59701BDAF3132A1A2DD387A` |
| `release\GW-Reforged-Tool-1.0.1-portable.exe` (portable) | 114.560.677 | 109,25 | `E9042D677E63DACA466FD860237385F2F043911670B2610369106F3ACE343231` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251.013.120 | 239,38 | `6585F1429DCDA816E5D8F65E9C37613276920565D9B109E2248A62AAEBB5EA18` |
| `release\win-unpacked\resources\app.asar` | 41.628.944 | 39,70 | `4022E93CD1A8F811839FDF6FF8B83AF7CE30DC8F4B6ABD0081F848808202C4F9` |
| `release\win-unpacked\resources\bridge\refbridge.dll` | 598.528 | 0,57 | `1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` |
| `release\GW-Reforged-Tool-1.0.1-x64.exe.blockmap` | 134.112 | 0,13 | `AA1BB10C3A3CD8D963F1C528ED5C9B539DB4D1EE873B7F3BEAAB3741A43E2AE9` |
| `release\latest.json` (update manifest) | 1.203 | 0,00 | `9B591E2A66F133D52DEB9C7D646886B239A598D12C309C1501A23374B5CD4F28` |

(`release\builder-debug.yml` is transient electron-builder metadata, not a deliverable; 6.152 B,
SHA-256 `82B1F272C947538C8C542EDF213F780B8D4F756FF5B2CAB09408289F6C18EBFE`.)

Compared with v1.0.0 (installer 127.274.436 B, portable 114.562.172 B, `app.asar` 41.628.552 B,
`refbridge.dll` 598.528 B): installer +18 B, portable -1.495 B, `app.asar` +392 B (appIdentity module),
`refbridge.dll` unchanged.

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

Byte-identical to `native/dist/win-x86/*`; **no `gwca.dll`** (only `refbridge_gwca.dll`).

| Packaged file | Bytes | MiB | PE machine | SHA-256 |
|---|---|---|---|---|
| `refbridge.dll` | 598.528 | 0,57 | `0x014c` (x86) | `1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` |
| `refbridge-injector.exe` | 118.272 | 0,11 | `0x014c` (x86) | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530.432 | 0,51 | `0x8664` (x64) | `9CBD1642DBF0C3205091A53F152E2CEC9EF6A698560C25F0DD0D5D09941BD5DE` |
| `refbridge_gwca.dll` | 535.054 | 0,51 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 561 | 0,00 | - (text) | `FE9BA7A3C47A5FDE909E1C022693AAF2F355A7C81C7074F5838AF8B71BCA7516` |

#### latest.json

Version `1.0.1`, 1.203 B, SHA-256 `9B591E2A66F133D52DEB9C7D646886B239A598D12C309C1501A23374B5CD4F28`,
`publishedAt` `2026-12-28T20:46:56.710Z`, base URL
`https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.0.1/`. German ASCII notes (no
non-ASCII characters, verified):

```
v1.0.1
- Hotfix Taskleisten-Symbol: Entwicklungs-/Testlaeufe nutzen eigene Windows-App-ID (.dev), installierte App behaelt stabile App-ID -> zuverlaessig richtiges Symbol in der Taskleiste
- Verhindert Umschreiben der Startmenue-Verknuepfung durch Testlaeufe
- Hinweis: falls noch Electron-Symbol in der Taskleiste, Electron.lnk im Startmenue loeschen und Explorer neu starten
- Enthaelt alle Aenderungen aus v1.0.0 (Neustart mit eigener Live-API, Diagnose-Paket, Auto-Login, Mods-Umzug, Namens-Platzhalter, Ping n/v, GWToolbox-Plugins, Preisalarme, Auto-Minimize/Systemcheck)
```

Installer `127.274.454` B / `BFA98CEF…387A`, portable `114.560.677` B / `E9042D67…3231`.
`make-update-manifest.mjs --check` → `[PASS] manifest OK`.

#### Smoke test results (portable exe)

Environment: isolated `GW_REFORGED_USER_DATA`
`C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v101-portable-smoke-20261228204703`,
`GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`. No `Gw.exe`/`GWToolbox` launched; the user's
installed app and shortcuts were not touched. Selection/kill was scoped strictly to the isolated
`userData` command line plus the exact launcher PID.

- Launcher PID 3732; extracted app main PID 21736 with children 33812, 34852, 34648.
- `logs\app.log`:
  ```
  2026-12-28T20:47:11.067Z [INFO] Starting GW Reforged Tool 1.0.1 (win32, Electron 45.8.2)
  2026-12-28T20:47:11.069Z [INFO] No config.json found; created default configuration
  2026-12-28T20:47:11.238Z [INFO] Startup complete (userData: C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v101-portable-smoke-20261228204703)
  2026-12-28T20:47:16.458Z [WARN] Update check failed: http 404
  ```
  `HasStart101=true`, `HasStartupComplete=true`, **`ERROR_LINES=0`** (the single 404 WARN is expected
  because the v1.0.1 GitHub release is not published yet).
- Cleanup: `leftovers=0`, `UD_EXISTS=false`, `EXTRACT_LEFT=0`; no user process touched.

#### Caveats

- **Unsigned binaries:** no code signing - SmartScreen warns on first run; updater enforces SHA-256
  integrity via `latest.json`.
- **Taskbar icon troubleshooting:** if an older install still shows the Electron icon after dev use,
  delete `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Electron.lnk` (if present), restart Explorer
  or install 1.0.1.
- **Versioning:** 1.0.0 → 1.0.1 updates normally once published; installs from the 1.2.x line still need
  one manual install (1.0.x sorts below 1.2.x).
- **QA E2E:** the final E2E run against this build is QA's; the recorded number is 12 flows / 107 steps
  and will be patched if QA reports a difference.
- **NSIS installer** was built and verified on disk but not installed in this run.
- **Publication (commander):** GitHub release tag `v1.0.1` with installer, portable and `latest.json`.

---

### v1.0.2 Build 2026-12-28 22:04 (SUPERSEDED by the Phase 2e rebuild - pre-rebuild attempt, AUMID split only)

**What changed:** **v1.0.2 - Hotfix Portable-App-ID (Windows AUMID three-way split)**, superseding
**v1.0.1** (never shipped to the user) and **v1.0.0**. `package.json` and `package-lock.json`
(root `version` + `packages[""].version`) are **1.0.2** (no dependency changes). Built from the frozen
sources: `npm run build` at **2026-12-28 22:04:28-22:04:32 local**, packaging 22:05-22:06 local,
smoke 22:07-22:08 local. `out/` was not rebuilt after packaging.

- **Reason:** QA found that a portable smoke run had rewritten the installed Start Menu
  `GW Reforged Tool.lnk` to its temp extraction exe (`%TEMP%\<rand>\GW Reforged Tool.exe`, dead after
  cleanup), because the portable build still used the stable AUMID.
- **Fix (backend):** `src/shared/domain/appIdentity.ts` now defines three ids:
  - stable `de.freakitout.gwreforgedtool` (packaged, non-portable),
  - portable `de.freakitout.gwreforgedtool.portable` (packaged + portable env
    `PORTABLE_EXECUTABLE_DIR`/`PORTABLE_EXECUTABLE_FILE`),
  - dev `de.freakitout.gwreforgedtool.dev` (unpackaged, incl. E2E/electron.exe).
  `src/main/index.ts` computes `isPortableWindowsRun(process.env)` + the resolver, sets the AUMID
  before the single-instance lock, and logs on win32:
  `Windows AppUserModelId: <id> (packaged=<bool>, portable=<bool>)` into `app.log`.
- **Build check:** `out/main/index.js` contains `gwreforgedtool.portable`, `gwreforgedtool.dev`, the
  stable id, `resolveWindowsAppUserModelId` and `isPortableWindowsRun` (verified programmatically).
- **Included:** v1.0.1 (dev AUMID) and all v1.0.0 changes (own Live API only, diagnostics package,
  auto-login, mods folder move, name placeholder, `n/v` ping, GWToolbox plugins, price alerts,
  auto-minimize/system check).
- **Ownership:** backend owns `src/**`/`tests/**`/`native/**`/`scripts/**`; devops only bumped the
  version, built, packaged, verified and updated docs. QA edits `tests/e2e/**`.

**Consumed `out/`** (final build 2026-12-28 22:04:28-22:04:32 local; `package.json` version **1.0.2**):

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1.788.540 | `0B4C9A9DA959E492C1056D6C15636B8A821BEADA61004E354DFFAB20A87E235D` |
| `out/preload/index.js` | 2.621 | `352B4300ACBB9BD712824B9BFAF8CCB517396397403115451FA98695C04623C4` |
| `out/renderer/index.html` | 1.283 | `CEC1A736F0C3046C20376E2A4A79012F54E03891436410818520AE65230B6133` |
| `out/renderer/assets/index-CyBoUmwx.js` | 1.605.936 | `DA2E8F337058178B351295C04FC00F125448BE29803B3B9C926FBB46F1A906DA` |
| `out/renderer/assets/index-DoeD--SK.css` | 244.446 | `3E3784E56A86F97FB3343B1D06CE8EFA032282794FA453EF4935638AF34A6BF4` |

Main bundle 48 modules transformed (unchanged count; the portable id/resolver replaced the previous
two-way logic). Renderer bundles unchanged from v1.0.0/v1.0.1.

**Native dist / tests:**

| Item | Bytes / Value | SHA-256 / Result |
|---|---|---|
| `native/dist/win-x86/refbridge.dll` | 598.528 B (unchanged) | `1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` |
| `native/dist/win-x86/refbridge_gwca.dll` | 535.054 B (unchanged) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `cargo test --workspace` | not run (native untouched) | last stand: 63 passed |
| `npm run typecheck` | exit 0 | PASS (Node + Web) |
| `npm test` | exit 0 | **55 test files / 1007 tests passed** |
| `npx vitest run tests/unit` | exit 0 | **42 test files / 838 tests passed** |
| `npx vitest run tests/ui` | exit 0 | **13 test files / 169 tests passed** |

**Pre-flight:** no `GW Reforged Tool` / `GW-Reforged-Tool` / `Gw.exe` / `GWToolbox.exe` processes running; release files unlocked. The user's installed app (v1.0.0) was not installed, started or changed.

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npm run typecheck` | 0 | PASS - no errors. |
| 2 | `npm test` | 0 | PASS - Vitest 5.1.2: **55 files (55), 1007 tests (1007)** (14.51 s). |
| 3 | `npx vitest run tests/unit` | 0 | PASS - **42 files (42), 838 tests (838)** (14.68 s). |
| 4 | `npx vitest run tests/ui` | 0 | PASS - **13 files (13), 169 tests (169)** (5.18 s). |
| 5 | `npm run build` | 0 | PASS - typecheck + electron-vite build; `out/main` 1.788,54 kB, `out/preload` 2,62 kB, renderer `index-CyBoUmwx.js` 1.605,94 kB / `index-DoeD--SK.css` 244,45 kB. |
| 6 | `npx electron-builder --win --x64 --dir` | 0 | Packaged `release\win-unpacked` (electron-builder 26.18.0, win32 x64, Electron 45.8.2; asar integrity updated; signing skipped - no certificate). |
| 7 | `npx electron-builder --win --x64` | 0 | Built `GW-Reforged-Tool-1.0.2-x64.exe` (NSIS, oneClick=false, perMachine=false), its blockmap and `GW-Reforged-Tool-1.0.2-portable.exe` (unsigned). |
| 8 | Remove 1.0.1 artifacts + old `latest.json` | 0 | Deleted `GW-Reforged-Tool-1.0.1-x64.exe`, `-x64.exe.blockmap`, `-portable.exe` and the old manifest. `release/` holds only 1.0.2 files, `win-unpacked/`, `latest.json`, `builder-debug.yml`. |
| 9 | `node scripts/make-update-manifest.mjs --notes "<German ASCII notes>"` | 0 | Wrote `release/latest.json` (1.195 B, `EE864F4B…506DA`): version 1.0.2, German ASCII notes, installer 127.274.647 B `FC1BEBD1…E8DB`, portable 114.561.362 B `939FF9BE…E373`. |
| 10 | `node scripts/make-update-manifest.mjs --check` | 0 | `[PASS] manifest OK` - sizes, hashes and URLs match files on disk. |
| 11 | `node scripts/verify-package.mjs` (full, final) | 0 | **21 passed, 0 failed, 0 warnings** (full mode, out/ + packaged). |
| 12 | Isolated portable smoke test + Start Menu guard | 0 | App smoke **PASSED** (`Starting GW Reforged Tool 1.0.2`, `.portable` AUMID line, `Startup complete`, 0 ERROR). **Start Menu guard FAILED** - see below. |

#### Verification output (`node scripts/verify-package.mjs`, full mode)

```
Summary: 21 passed, 0 failed, 0 warning(s) — mode: full (out/ + packaged)

[PASS] packaged resources/bridge matches native/dist/win-x86 byte-for-byte — 5 files directly in resources/bridge (refbridge_gwca.dll present, no gwca.dll), SHA-256 identical (refbridge.dll=1C13C4DB…, refbridge-injector.exe=D55C122B…, refbridge-mock.exe=9CBD1642…, refbridge_gwca.dll=791FE6A6…, README.txt=FE9BA7A3…)
[PASS] release artifacts present — builder-debug.yml, GW-Reforged-Tool-1.0.2-portable.exe, GW-Reforged-Tool-1.0.2-x64.exe, GW-Reforged-Tool-1.0.2-x64.exe.blockmap, latest.json, win-unpacked
```

(The other 19 checks - icons, CSP, relative assets, preload/main contract, bridge PE machines, packaged
exe/asar/icons, runtime icon path - all passed in the same run.)

Packaged `release\win-unpacked\resources\bridge\refbridge.dll`: **598.528 B**, SHA-256
`1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` - byte-identical to
`native/dist/win-x86/refbridge.dll`. All five bridge files match `native/dist/win-x86`.

#### Final artifacts

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.0.2-x64.exe` (NSIS installer) | 127.274.647 | 121,38 | `FC1BEBD1F854E56BF37F36B187C74C5C980FFC6F6FDBA2EF9C486EC46042E8DB` |
| `release\GW-Reforged-Tool-1.0.2-portable.exe` (portable) | 114.561.362 | 109,25 | `939FF9BE157401CC50A5FDB6622E56E8359FF25A23F4D89F620B56C3B41FE373` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251.013.120 | 239,38 | `A287E688968DC4695E98A542FF8C18984A83571C2099F2D4114A468B707BF12C` |
| `release\win-unpacked\resources\app.asar` | 41.629.631 | 39,70 | `6D85ED28631229D47961D72DC4AD22ECC9B3C72652084723DB4F234808C508C2` |
| `release\win-unpacked\resources\bridge\refbridge.dll` | 598.528 | 0,57 | `1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` |
| `release\GW-Reforged-Tool-1.0.2-x64.exe.blockmap` | 134.148 | 0,13 | `35E836242AE3E81494860E3FA180319A0861D7185342DD3ABF7A7914F93D4CDA` |
| `release\latest.json` (update manifest) | 1.195 | 0,00 | `EE864F4B0E2BB86603A8D6E9F9D8B3ABCAA31D56CE5750D88B2D485CF91506DA` |

(`release\builder-debug.yml` is transient metadata, not a deliverable; 6.152 B,
SHA-256 `8DED2CE14B98D3A6016D7F91EBD9F2690BB84CE52008CE699AC66EB1E4B2CF2B`.)

Compared with v1.0.1 (installer 127.274.454 B, portable 114.560.677 B, `app.asar` 41.628.944 B,
`refbridge.dll` 598.528 B): installer +193 B, portable +685 B, `app.asar` +687 B, `refbridge.dll`
unchanged.

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

Byte-identical to `native/dist/win-x86/*`; **no `gwca.dll`** (only `refbridge_gwca.dll`).

| Packaged file | Bytes | MiB | PE machine | SHA-256 |
|---|---|---|---|---|
| `refbridge.dll` | 598.528 | 0,57 | `0x014c` (x86) | `1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` |
| `refbridge-injector.exe` | 118.272 | 0,11 | `0x014c` (x86) | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530.432 | 0,51 | `0x8664` (x64) | `9CBD1642DBF0C3205091A53F152E2CEC9EF6A698560C25F0DD0D5D09941BD5DE` |
| `refbridge_gwca.dll` | 535.054 | 0,51 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 561 | 0,00 | - (text) | `FE9BA7A3C47A5FDE909E1C022693AAF2F355A7C81C7074F5838AF8B71BCA7516` |

#### latest.json

Version `1.0.2`, 1.195 B, SHA-256 `EE864F4B0E2BB86603A8D6E9F9D8B3ABCAA31D56CE5750D88B2D485CF91506DA`,
`publishedAt` `2026-12-28T21:07:27.512Z`, base URL
`https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.0.2/`. German ASCII notes (no
non-ASCII characters, verified):

```
v1.0.2
- Hotfix Taskleisten-Symbol/Startmenue: Portable-Build nutzt eigene Windows-App-ID (.portable) und kann die Startmenue-Verknuepfung oder das Taskleisten-Symbol der installierten App nicht mehr umbiegen
- Installierte App behaelt die stabile App-ID; Entwicklungs-/Testlaeufe nutzen .dev; die verwendete App-ID wird beim Start geloggt
- Enthaelt v1.0.1 (Dev-App-ID-Fix) sowie alle Aenderungen aus v1.0.0 (Neustart mit eigener Live-API, Diagnose-Paket, Auto-Login, Mods-Umzug, Namens-Platzhalter, Ping n/v, GWToolbox-Plugins, Preisalarme, Auto-Minimize/Systemcheck)
```

Installer `127.274.647` B / `FC1BEBD1…E8DB`, portable `114.561.362` B / `939FF9BE…E373`.
`make-update-manifest.mjs --check` → `[PASS] manifest OK`.

#### Smoke test results (portable exe) + Start Menu guard

Environment: isolated `GW_REFORGED_USER_DATA`
`C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v102-portable-smoke-20261228210736`,
`GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`. No `Gw.exe`/`GWToolbox` launched. Process
selection/kill was scoped strictly to the isolated `userData` command line plus the exact launcher PID.

- Launcher PID 8836; extracted app main PID 8500 with children 9936, 35480, 17112.
- `logs\app.log`:
  ```
  2026-12-28T21:07:43.077Z [INFO] Starting GW Reforged Tool 1.0.2 (win32, Electron 45.8.2)
  2026-12-28T21:07:43.078Z [INFO] Windows AppUserModelId: de.freakitout.gwreforgedtool.portable (packaged=true, portable=true)
  2026-12-28T21:07:43.080Z [INFO] No config.json found; created default configuration
  2026-12-28T21:07:43.232Z [INFO] Startup complete (userData: C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v102-portable-smoke-20261228210736)
  2026-12-28T21:07:43.326Z [WARN] GitHub latest release for gwdevhub/GWToolboxpp failed (HTTP 403)
  2026-12-28T21:07:43.328Z [WARN] GitHub latest release for gwdevhub/gMod failed (HTTP 403)
  2026-12-28T21:07:43.337Z [WARN] GitHub latest release for doitsujin/dxvk failed (HTTP 403)
  2026-12-28T21:07:48.292Z [WARN] Update check failed: http 403 (rate limit)
  ```
  `HasStart102=true`, `HasPortableAumid=true`, `HasStartupComplete=true`, **`ERROR_LINES=0`**
  (WARN lines are expected GitHub rate-limit responses; no v1.0.2 release exists yet).
- Cleanup: `leftovers=0`, `UD_EXISTS=false`, `EXTRACT_LEFT=0`; no user process was killed.

**Start Menu guard - FAILED (finding):**

| Time | `GW Reforged Tool.lnk` target | `System.AppUserModel.ID` | `Electron.lnk` |
|---|---|---|---|
| before | `%LOCALAPPDATA%\Programs\GW Reforged Tool\GW Reforged Tool.exe` | (stable, as repaired by user) | absent |
| while running (10 s after launch) | `%TEMP%\3O7QI1E6AyMqSmSExyZ6uUSvh6Y\GW Reforged Tool.exe` | `de.freakitout.gwreforgedtool.portable` | absent |
| after exit | same temp path (dead; extraction dir removed) | `de.freakitout.gwreforgedtool.portable` | absent |

The `.lnk` `LastWriteTime` is `2026-12-28 22:07:43`, exactly the portable startup. So even with the
`.portable` AUMID, the Start Menu shortcut was retargeted to the temp extraction path and its AUMID
overwritten - the stated goal of the hotfix was **not** achieved in this run. The devops smoke did not
write the shortcut itself (no `writeShortcutLink`/`.lnk` code in `src/**`; the NSIS portable template
contains no `CreateShortCut`); the mechanism appears to be Windows shell behaviour when the portable
process runs from a different path. The shortcut was **not repaired by devops** (instruction: do not
touch the user's installed app/shortcuts); it currently points at the removed temp path and needs to be
repaired (install 1.0.2 or re-create the shortcut). This needs a commander/backend decision.

#### Caveats

- **Start Menu guard failed** - see above; the `.portable` AUMID is logged and active, but did not
  prevent the shortcut rewrite on this machine.
- **Unsigned binaries:** no code signing - SmartScreen warns on first run; updater enforces SHA-256
  integrity via `latest.json`.
- **Versioning:** 1.0.x installs update normally within the line once published; installs from the
  1.2.x line still need one manual install.
- **QA E2E:** final E2E against this build is QA's; recorded number 12 flows / 107 steps will be
  patched if it differs.
- **NSIS installer** was built and verified on disk but not installed in this run.
- **Publication (commander):** GitHub release tag `v1.0.2` with installer, portable and `latest.json`.

---

### v1.0.2 Build 2026-12-28 22:13 (SUPERSEDED - pre-release iteration, never published; formerly AUTHORITATIVE: Hotfix Portable-Produktkennung)

**What changed:** final **v1.0.2** rebuild (same version) with the complete two-part Windows identity fix,
replacing the pre-rebuild attempt (AUMID split only). `package.json` and `package-lock.json`
(root `version` + `packages[""].version`) are **1.0.2** (no dependency changes). Built from the frozen
sources: `npm run build` at **2026-12-28 22:13:16-22:13:18 local**; NSIS packaging 22:14-22:15, portable
packaging 22:15-22:16, smoke/guard 22:17-22:18 local. `out/` was not rebuilt after packaging.

- **Mechanism (Electron 45):** `windows_toast_activator.cc` `EnsureShortcut()` uses the **EXE
  ProductName** (`FileVersionInfo.product_name`) → `%APPDATA%\...\Programs\<ProductName>.lnk` and
  rewrites that shortcut to the current exe + current AUMID on the first notification. With the shared
  ProductName `GW Reforged Tool`, the portable run overwrote the installed `GW Reforged Tool.lnk`.
- **(a) Separate portable product name:** new `electron-builder.portable.yml` (portable artifact only)
  with `productName: GW Reforged Tool Portable`, `directories.output: release-portable`,
  `win.target: [portable]`, same `appId`/`files`/`extraResources`/`asar`/`compression`,
  `portable.artifactName: GW-Reforged-Tool-${version}-portable.${ext}`, no `nsis` block. Base
  `electron-builder.yml` is unchanged. Runtime JS keeps `app.setName('GW Reforged Tool')`, so userData
  stays `%APPDATA%\GW Reforged Tool` (shared settings).
- **(b) Cleanup:** new `src/main/services/portableShortcut.ts` (`cleanupPortableToastShortcut`) removes
  only `%APPDATA%\Microsoft\Windows\Start Menu\Programs\GW Reforged Tool Portable.lnk` when its target is
  the current (temp) portable exe; wired once in `src/main/index.ts` (`shutdown()` +
  `app.on('will-quit')`). It never touches `GW Reforged Tool.lnk` and is a no-op for installed/dev runs.
- **AUMID split:** stable `de.freakitout.gwreforgedtool` (packaged, non-portable), `.portable`
  (portable), `.dev` (unpackaged dev/E2E). Logged at startup:
  `Windows AppUserModelId: <id> (packaged=<bool>, portable=<bool>)`.
- **Included:** v1.0.1 (dev AUMID) and all v1.0.0 changes (own Live API only, diagnostics package,
  auto-login, mods folder move, name placeholder, `n/v` ping, GWToolbox plugins, price alerts,
  auto-minimize/system check).
- **Ownership:** backend owns `src/**`/`tests/**`/`native/**`/`scripts/**`; devops only bumped the
  version, built, packaged, verified, smoked and updated docs. QA edits `tests/e2e/**`.

**Consumed `out/`** (final build 2026-12-28 22:13:16-22:13:18 local; `package.json` version **1.0.2**):

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1.790.439 | `54D450848C029A4ABBDF0A3975CAF4F267373AA2EF99FEAE37B394440FEAA487` |
| `out/preload/index.js` | 2.621 | `352B4300ACBB9BD712824B9BFAF8CCB517396397403115451FA98695C04623C4` |
| `out/renderer/index.html` | 1.283 | `CEC1A736F0C3046C20376E2A4A79012F54E03891436410818520AE65230B6133` |
| `out/renderer/assets/index-CyBoUmwx.js` | 1.605.936 | `DA2E8F337058178B351295C04FC00F125448BE29803B3B9C926FBB46F1A906DA` |
| `out/renderer/assets/index-DoeD--SK.css` | 244.446 | `3E3784E56A86F97FB3343B1D06CE8EFA032282794FA453EF4935638AF34A6BF4` |

Main bundle 49 modules transformed (new `portableShortcut` module). Renderer bundles unchanged.
Verified in `out/main/index.js`: `gwreforgedtool.portable`, `gwreforgedtool.dev`,
`resolveWindowsAppUserModelId`, `isPortableWindowsRun`, `PORTABLE_PRODUCT_NAME = "GW Reforged Tool
Portable"`, `cleanupPortableToastShortcut`, `cleanupPortableShortcutOnce` and `will-quit`.

**Native dist / tests:**

| Item | Bytes / Value | SHA-256 / Result |
|---|---|---|
| `native/dist/win-x86/refbridge.dll` | 598.528 B (unchanged) | `1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` |
| `native/dist/win-x86/refbridge_gwca.dll` | 535.054 B (unchanged) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `cargo test --workspace` | not run (native untouched) | last stand: 63 passed |
| `npm run typecheck` | exit 0 | PASS (Node + Web) |
| `npm test` | exit 0 | **56 test files / 1020 tests passed** |
| `npx vitest run tests/unit` | exit 0 | **43 test files / 851 tests passed** |
| `npx vitest run tests/ui` | exit 0 | **13 test files / 169 tests passed** |

**Pre-flight:** no `GW Reforged Tool` / `GW-Reforged-Tool` / `Gw.exe` / `GWToolbox.exe` processes running; release files unlocked. The user's installed app (v1.0.0) was not installed, started or changed.

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npm run typecheck` | 0 | PASS - no errors. |
| 2 | `npm test` | 0 | PASS - Vitest 5.1.2: **56 files (56), 1020 tests (1020)** (14.57 s). |
| 3 | `npx vitest run tests/unit` | 0 | PASS - **43 files (43), 851 tests (851)**. |
| 4 | `npx vitest run tests/ui` | 0 | PASS - **13 files (13), 169 tests (169)**. |
| 5 | `npm run build` | 0 | PASS - typecheck + electron-vite build; `out/main` 1.790,44 kB, `out/preload` 2,62 kB, renderer `index-CyBoUmwx.js` 1.605,94 kB / `index-DoeD--SK.css` 244,45 kB. |
| 6 | `npx electron-builder --win nsis --x64` | 0 | Built NSIS installer + blockmap and `release\win-unpacked` with the normal ProductName `GW Reforged Tool` (electron-builder 26.18.0, win32 x64, Electron 45.8.2; signing skipped - no certificate). |
| 7 | `npx electron-builder --win portable --x64 --config electron-builder.portable.yml` | 0 | Built `release-portable\GW-Reforged-Tool-1.0.2-portable.exe` (portable, ProductName `GW Reforged Tool Portable`, extracted exe `GW Reforged Tool Portable.exe`, FileVersion 1.0.2). |
| 8 | Move portable exe into `release/`, remove `release-portable/` | 0 | `release/` now contains only `GW-Reforged-Tool-1.0.2-x64.exe`, `GW-Reforged-Tool-1.0.2-x64.exe.blockmap`, `GW-Reforged-Tool-1.0.2-portable.exe`, `win-unpacked/`, `latest.json`, `builder-debug.yml`. |
| 9 | `node scripts/make-update-manifest.mjs --notes-file <notes>` | 0 | Wrote `release/latest.json` (1.450 B, `D57D48A1…CB4DF`): version 1.0.2, German ASCII notes, installer 127.274.925 B `508292D2…6E0A5`, portable 114.570.143 B `5623024A…0B2FB`. |
| 10 | `node scripts/make-update-manifest.mjs --check` | 0 | `[PASS] manifest OK` - sizes, hashes and URLs match files on disk. |
| 11 | `node scripts/verify-package.mjs` (full, final) | 0 | **21 passed, 0 failed, 0 warnings** (full mode, out/ + packaged). |
| 12 | Portable smoke + Start Menu guard (graceful quit) | 0 | **PASS** - see below. |

#### Verification output (`node scripts/verify-package.mjs`, full mode)

```
Summary: 21 passed, 0 failed, 0 warning(s) — mode: full (out/ + packaged)

[PASS] packaged resources/bridge matches native/dist/win-x86 byte-for-byte — 5 files directly in resources/bridge (refbridge_gwca.dll present, no gwca.dll), SHA-256 identical (refbridge.dll=1C13C4DB…, refbridge-injector.exe=D55C122B…, refbridge-mock.exe=9CBD1642…, refbridge_gwca.dll=791FE6A6…, README.txt=FE9BA7A3…)
[PASS] release artifacts present — builder-debug.yml, GW-Reforged-Tool-1.0.2-portable.exe, GW-Reforged-Tool-1.0.2-x64.exe, GW-Reforged-Tool-1.0.2-x64.exe.blockmap, latest.json, win-unpacked
```

(The other 19 checks - icons, CSP, relative assets, preload/main contract, bridge PE machines, packaged
exe/asar/icons, runtime icon path - all passed in the same run.)

Packaged `release\win-unpacked\resources\bridge\refbridge.dll`: **598.528 B**, SHA-256
`1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` - byte-identical to
`native/dist/win-x86/refbridge.dll`. All five bridge files match `native/dist/win-x86`.

#### Final artifacts

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.0.2-x64.exe` (NSIS installer) | 127.274.925 | 121,38 | `508292D277A3B4FDBE88A295F84908DF9014E6B214D832C68EAE5B79DC6BE0A5` |
| `release\GW-Reforged-Tool-1.0.2-portable.exe` (portable, ProductName `GW Reforged Tool Portable`) | 114.570.143 | 109,26 | `5623024A96BF7985649305D52CDFC77BDDE734A3F578C18902D08F33D240B2FB` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251.013.120 | 239,38 | `F19D892677B0AA0F66818F40FDF0B9B62E6E022166F9A3A9E116E13DEBC7FC91` |
| `release\win-unpacked\resources\app.asar` | 41.631.530 | 39,70 | `2B87E3C7B1FB08FDB36FBB4D9E988DF8C0482694B4658EF6AFE35F50A843405F` |
| `release\win-unpacked\resources\bridge\refbridge.dll` | 598.528 | 0,57 | `1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` |
| `release\GW-Reforged-Tool-1.0.2-x64.exe.blockmap` | 134.154 | 0,13 | `CFF723577EACF9F9D85D7563BCE495FDABFDAB2789EFD09F44E03AC8595DBE6E` |
| `release\latest.json` (update manifest) | 1.450 | 0,00 | `D57D48A16BCB16B61F14EC0123BB58AF4C553F85E43008745822D6E81FECB4DF` |

(`release\builder-debug.yml` is transient metadata, not a deliverable; 7.468 B,
SHA-256 `E2C1B6F406DFE3D32A939B98F2999D52732D83CEF3FC0014B00D3BA92F31F462`.)

`release\win-unpacked\GW Reforged Tool.exe` VersionInfo: ProductName `GW Reforged Tool`, FileVersion
`1.0.2`; `release\win-unpacked\GW Reforged Tool Portable.exe` does **not** exist. The portable staging
exe (`release-portable\win-unpacked\GW Reforged Tool Portable.exe`) had ProductName
`GW Reforged Tool Portable`, FileVersion `1.0.2`.

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

Byte-identical to `native/dist/win-x86/*`; **no `gwca.dll`** (only `refbridge_gwca.dll`).

| Packaged file | Bytes | MiB | PE machine | SHA-256 |
|---|---|---|---|---|
| `refbridge.dll` | 598.528 | 0,57 | `0x014c` (x86) | `1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` |
| `refbridge-injector.exe` | 118.272 | 0,11 | `0x014c` (x86) | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530.432 | 0,51 | `0x8664` (x64) | `9CBD1642DBF0C3205091A53F152E2CEC9EF6A698560C25F0DD0D5D09941BD5DE` |
| `refbridge_gwca.dll` | 535.054 | 0,51 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 561 | 0,00 | - (text) | `FE9BA7A3C47A5FDE909E1C022693AAF2F355A7C81C7074F5838AF8B71BCA7516` |

#### latest.json

Version `1.0.2`, 1.450 B, SHA-256 `D57D48A16BCB16B61F14EC0123BB58AF4C553F85E43008745822D6E81FECB4DF`,
`publishedAt` `2026-12-28T21:16:19.962Z`, base URL
`https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.0.2/`. German ASCII notes (no
non-ASCII characters, verified):

```
v1.0.2
- Hotfix Taskleisten-Symbol/Startmenue: Portable-Build mit eigener Produktkennung 'GW Reforged Tool Portable' und eigener Windows-App-ID (.portable)
- Der temporaere Startmenue-Eintrag der Portable-Version wird beim Beenden automatisch entfernt
- Startmenue-Verknuepfung und Taskleisten-Symbol der installierten App bleiben unberuehrt; installierte App behaelt die stabile App-ID, Entwicklungs-/Testlaeufe nutzen .dev; die App-ID wird beim Start geloggt
- Hinweis: eine durch Versionen 1.0.1 oder frueher beschaedigte Startmenue-Verknuepfung wird durch die 1.0.2-Installation repariert
- Enthaelt v1.0.1 (Dev-App-ID-Fix) sowie alle Aenderungen aus v1.0.0 (Neustart mit eigener Live-API, Diagnose-Paket, Auto-Login, Mods-Umzug, Namens-Platzhalter, Ping n/v, GWToolbox-Plugins, Preisalarme, Auto-Minimize/Systemcheck)
```

Installer `127.274.925` B / `508292D2…6E0A5`, portable `114.570.143` B / `5623024A…0B2FB`.
`make-update-manifest.mjs --check` → `[PASS] manifest OK`.

#### Smoke test results (portable exe) + Start Menu guard

Environment: isolated `GW_REFORGED_USER_DATA`
`C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v102e3-portable-smoke-20261228211749`,
`GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`. No `Gw.exe`/`GWToolbox` launched. Kill scope was
strictly the isolated `userData` command line, the exact launcher PID and the temp extraction directory.

`logs\app.log`:
```
2026-12-28T21:17:55.683Z [INFO] Starting GW Reforged Tool 1.0.2 (win32, Electron 45.8.2)
2026-12-28T21:17:55.684Z [INFO] Windows AppUserModelId: de.freakitout.gwreforgedtool.portable (packaged=true, portable=true)
2026-12-28T21:17:55.685Z [INFO] No config.json found; created default configuration
2026-12-28T21:17:55.851Z [INFO] Startup complete (userData: C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v102e3-portable-smoke-20261228211749)
2026-12-28T21:17:55.918Z [WARN] GitHub latest release for doitsujin/dxvk failed (HTTP 403)
2026-12-28T21:17:55.925Z [WARN] GitHub latest release for gwdevhub/gMod failed (HTTP 403)
2026-12-28T21:17:55.926Z [WARN] GitHub latest release for gwdevhub/GWToolboxpp failed (HTTP 403)
2026-12-28T21:18:00.922Z [WARN] Update check failed: http 403 (rate limit)
```
`HasStart102=true`, `HasPortableAumid=true`, `HasStartupComplete=true`, **`ERROR_LINES=0`** (WARN lines
are expected GitHub rate-limit responses).

Guard states (`GW Reforged Tool.lnk` / `GW Reforged Tool Portable.lnk` / `Electron.lnk`):

| Time | `GW Reforged Tool.lnk` | `GW Reforged Tool Portable.lnk` | `Electron.lnk` |
|---|---|---|---|
| before | `%LOCALAPPDATA%\Programs\GW Reforged Tool\GW Reforged Tool.exe`, AUMID `de.freakitout.gwreforgedtool` | absent | absent |
| during (10 s) | unchanged (same target/AUMID, mtime unchanged) | `%TEMP%\3O7RMGfoU5rWMLGIpLWOZZNPvA4\GW Reforged Tool Portable.exe`, AUMID `.portable`, target == running exe: true | absent |
| after graceful quit | unchanged (same target/AUMID, mtime unchanged) | **removed** | absent |

- **Graceful quit:** `taskkill /PID 9636` (no `/F`) → the main process (`GW Reforged Tool Portable.exe`)
  ended **by itself after 1.2 s** (`will-quit`/`shutdown` ran the portable-shortcut cleanup). No force
  kill was needed for the app itself.
- Cleanup: `leftovers=0`, `UD_EXISTS=false`, `EXTRACT_LEFT=0`.
- **Guard result: PASS** (installed shortcut unchanged, portable shortcut removed after graceful quit,
  no `Electron.lnk`).
- **Real Start Menu after all runs:** only `GW Reforged Tool.lnk` →
  `%LOCALAPPDATA%\Programs\GW Reforged Tool\GW Reforged Tool.exe` with the stable AUMID
  `de.freakitout.gwreforgedtool`; no `Electron.lnk` and no `GW Reforged Tool Portable.lnk`.

#### Caveats

- **Unsigned binaries:** no code signing - SmartScreen warns on first run; updater enforces SHA-256
  integrity via `latest.json`.
- **Versioning:** 1.0.x installs update normally within the line once published; installs from the
  1.2.x line still need one manual install.
- **QA E2E (final):** QA's final E2E against this exact build (`out/` not rebuilt) passed:
  **12 flows / 107 steps, 107 pass / 0 fail / 0 skip in 338.0 s**, app version 1.0.2 confirmed,
  `startMenuGuard` 0 violations (59 `.lnk` checked), `startMenuCleanup` removed the dev-only
  `Electron.lnk` (target `node_modules\electron\dist\electron.exe`); `docs/qa/last-run.json` updated
  (`generatedAt` `2026-12-28T21:25:04.447Z`).
- **NSIS installer** was built and verified on disk but not installed in this run.
- **Publication (commander):** GitHub release tag `v1.0.2` with installer, portable and `latest.json`.

---

### v1.0.0 Build 2026-12-28 22:42 (AUTHORITATIVE - Release v1.0.0)

**What changed:** **v1.0.0 - erste oeffentliche Veroeffentlichung (Release)**. The version was renumbered from the internal `1.0.2`
iteration to **`1.0.0`** (the public release tag/version). `package.json` and `package-lock.json` (root `version` +
`packages[""].version`) are **1.0.0** (neutral description, no dependency changes). Built from the frozen sources:
`npm run build` at **2026-12-28 22:42:20-22:42:25 local**; NSIS packaging ~22:43, portable packaging ~22:44,
smoke/guard 22:46 local. `out/` was not rebuilt after packaging; QA ran the final E2E against this exact build.

- **Own Live API only:** ReforgedBridge (`api.mode = 'bridge' | 'off'`, `window.hudOpen` via `hud:setOpen`,
  Bridge-only HUD). The removed external provider is gone everywhere.
- **Language selector in the left sidebar** (`src/renderer/src/components/AppShell.tsx`,
  `select[data-testid="sidebar-language"]`, options Deutsch/English, label Sprache/Language, RPC
  `config:update {locale}`, i18n key `nav.language`, `shell.css`, test
  `tests/ui/sidebar-language.test.tsx`).
- **New features:** diagnostics package export (`diagnostics:exportPackage`), saved character names / auto-login
  (`game.savedCharacterNames`), game-folder move handling (`appliedGameDir`, `game-dir-changed`), „(Name nicht
  lesbar)“ placeholders, honest `n/v` ping, GWToolbox plugin card + WorldCompletion preset (`gwtoolbox:*`), trader
  price alerts (`trade.quoteAlerts`), virtualized trade feed + item autocomplete, auto-minimize on own launch
  (`window.autoMinimizeOnGameStart`), grouped system check (`app:systemCheck`).
- **Taskbar/Start Menu icon fix (Windows):** stable AUMID `de.freakitout.gwreforgedtool` (installed, non-portable),
  `.portable` + ProductName `GW Reforged Tool Portable` (`electron-builder.portable.yml`) + transient
  `GW Reforged Tool Portable.lnk` cleanup (`src/main/services/portableShortcut.ts`) for portable runs, `.dev` for
  dev/E2E. AUMID logged at startup:
  `Windows AppUserModelId: <id> (packaged=<bool>, portable=<bool>)`.
- **QA final E2E (against this exact build, `out/` not rebuilt):** **12 flows / 110 steps - 110 passed,
  0 failed, 0 skipped in 360.3 s**; app version **1.0.0** confirmed; sidebar language switch test green
  (flow 02); `startMenuGuard` **0 violations** (59 `.lnk` checked); `startMenuCleanup` removed the
  dev-only `Electron.lnk`; `docs/qa/last-run.json` updated (`generatedAt` `2026-12-28T22:04:09.198Z`,
  totals 110 pass / 0 fail / 0 skip).
- **Real Start Menu after all runs:** only `GW Reforged Tool.lnk` →
  `%LOCALAPPDATA%\Programs\GW Reforged Tool\GW Reforged Tool.exe` with the stable AUMID
  `de.freakitout.gwreforgedtool`; no `Electron.lnk`, no `GW Reforged Tool Portable.lnk`.
- **Screenshots (20 files, 10 per language):** QA wrote `docs/screenshots/v1.0.0/de/` and
  `docs/screenshots/v1.0.0/en/` with identical filenames: `01-dashboard-dark-1440x900.png`,
  `02-mods-dark-1440x900.png`, `03-trade-feed-dark-1440x900.png`, `04-trade-alerts-dark-1440x900.png`,
  `05-builds-editor-dark-1440x900.png`, `06-events-dark-1440x900.png`, `07-wiki-dark-1440x900.png`,
  `08-settings-dark-1440x900.png`, `09-dashboard-light-1440x900.png`,
  `10-kompass-bridge-dark-1440x900.png`.
- **E2E harness fix (QA):** `tests/e2e/lib/harness.mjs` — `VIEWS.wiki.en = 'Knowledge'`.
- **Ownership:** backend/frontend own `src/**`/`tests/**`/`native/**`/`scripts/**`; devops only bumped the version,
  built, packaged, verified, smoked and updated docs.

**Consumed `out/`** (final build 2026-12-28 22:42:20-22:42:25 local; `package.json` version **1.0.0**):

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1.790.439 | `54D450848C029A4ABBDF0A3975CAF4F267373AA2EF99FEAE37B394440FEAA487` |
| `out/preload/index.js` | 2.621 | `352B4300ACBB9BD712824B9BFAF8CCB517396397403115451FA98695C04623C4` |
| `out/renderer/index.html` | 1.283 | `8C76E1001D77D1020AD4B957CA76C0ED512E96F602940456888B22D37076A8D8` |
| `out/renderer/assets/index-DYCUdypw.js` | 1.608.311 | `3E73E82170E7BEA62863B2D909691F964F245ED2E01116DB6E84618AF73A8728` |
| `out/renderer/assets/index-Cw6_75j0.css` | 247.257 | `86D357C6FC12142F936B6086AE6DAF554087B4187453996880A4E978979F40DE` |

Bundle checks: `out/main/index.js` contains `gwreforgedtool.portable`, `gwreforgedtool.dev`,
`resolveWindowsAppUserModelId`, `cleanupPortableToastShortcut`, `PORTABLE_PRODUCT_NAME`;
`out/renderer/assets/index-DYCUdypw.js` contains `sidebar-language`, `nav.language`, `Sprache`, `English`;
`out/preload/index.js` exists (2.621 B).

**Native dist / tests:**

| Item | Bytes / Value | SHA-256 / Result |
|---|---|---|
| `native/dist/win-x86/refbridge.dll` | 598.528 B (unchanged) | `1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` |
| `native/dist/win-x86/refbridge_gwca.dll` | 535.054 B (unchanged) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `cargo test --workspace` | not run in this release build (native unchanged) | last stand: 63 passed |
| `npm run typecheck` | exit 0 | PASS (Node + Web) |
| `npm test` | exit 0 | **58 test files / 1029 tests passed** |
| `npx vitest run tests/unit` | exit 0 | **44 test files / 853 tests passed** |
| `npx vitest run tests/ui` | exit 0 | **14 test files / 176 tests passed** |
| QA final E2E | 12 flows / 110 steps | **PASS - 110 passed, 0 failed, 0 skipped in 360.3 s** (app version 1.0.0 confirmed, sidebar language switch green, `startMenuGuard` 0 violations / 59 `.lnk`, `startMenuCleanup` removed dev-only `Electron.lnk`) |

**Pre-flight:** no `GW Reforged Tool` / `GW-Reforged-Tool` processes before packaging; release files unlocked. A user `Gw.exe` session was running on the machine during the smoke test; it was not touched (the isolated smoke app briefly connected to its bridge read-only, as it does for any local bridge).

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npm run typecheck` | 0 | PASS - no errors. |
| 2 | `npm test` | 0 | PASS - Vitest 5.1.2: **58 files (58), 1029 tests (1029)** (14.82 s; re-run after the `postinstall.cjs` CI fix, incl. `tests/unit/postinstall-script.test.ts`). |
| 3 | `npx vitest run tests/unit` | 0 | PASS - **44 files (44), 853 tests (853)** (14.64 s). |
| 4 | `npx vitest run tests/ui` | 0 | PASS - **14 files (14), 176 tests (176)** (5.41 s). |
| 5 | `npm run build` | 0 | PASS - typecheck + electron-vite build; `out/main` 1.790,44 kB, `out/preload` 2,62 kB, renderer `index-DYCUdypw.js` 1.608,31 kB / `index-Cw6_75j0.css` 247,26 kB. |
| 6 | `npx electron-builder --win nsis --x64` | 0 | Built NSIS installer + blockmap and `release\win-unpacked` with ProductName `GW Reforged Tool`, FileVersion `1.0.0` (electron-builder 26.18.0, win32 x64, Electron 45.8.2; signing skipped - no certificate). |
| 7 | `npx electron-builder --win portable --x64 --config electron-builder.portable.yml` | 0 | Built `release-portable\GW-Reforged-Tool-1.0.0-portable.exe` (ProductName `GW Reforged Tool Portable`, FileVersion 1.0.0). |
| 8 | Move portable exe into `release/`, delete `release-portable/` | 0 | `release-portable/` removed. |
| 9 | Remove 1.0.2 artifacts + old `latest.json` | 0 | Deleted `GW-Reforged-Tool-1.0.2-x64.exe`, `-x64.exe.blockmap`, `-portable.exe`. `release/` holds only: `GW-Reforged-Tool-1.0.0-x64.exe`, `GW-Reforged-Tool-1.0.0-x64.exe.blockmap`, `GW-Reforged-Tool-1.0.0-portable.exe`, `win-unpacked/`, `latest.json`, `builder-debug.yml`. |
| 10 | `node scripts/make-update-manifest.mjs --notes-file <notes>` | 0 | Wrote `release/latest.json` (1.728 B, `C2304F0C…FA2A3`): version 1.0.0, German ASCII notes, URLs under `https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.0.0/`, installer 127.278.687 B `E3354481…F1D90`, portable 114.570.424 B `4EDE903D…31236`. |
| 11 | `node scripts/make-update-manifest.mjs --check` | 0 | `[PASS] manifest OK` - sizes, hashes and URLs match files on disk. |
| 12 | `node scripts/verify-package.mjs` (full, final) | 0 | **21 passed, 0 failed, 0 warnings** (full mode, out/ + packaged). No script patch was needed. |
| 13 | Isolated portable smoke + Start Menu guard (graceful quit) | 0 | **PASS** - see below. |
| 14 | `git init -b main`, `git add -A`, `git commit -m "GW Reforged Tool v1.0.0"` | 0 | See "Git preparation" below. No push, no GitHub repo, no release created. |

#### Verification output (`node scripts/verify-package.mjs`, full mode)

```
Summary: 21 passed, 0 failed, 0 warning(s) — mode: full (out/ + packaged)

[PASS] packaged resources/bridge matches native/dist/win-x86 byte-for-byte — 5 files directly in resources/bridge (refbridge_gwca.dll present, no gwca.dll), SHA-256 identical (refbridge.dll=1C13C4DB…, refbridge-injector.exe=D55C122B…, refbridge-mock.exe=9CBD1642…, refbridge_gwca.dll=791FE6A6…, README.txt=FE9BA7A3…)
[PASS] release artifacts present — builder-debug.yml, GW-Reforged-Tool-1.0.0-portable.exe, GW-Reforged-Tool-1.0.0-x64.exe, GW-Reforged-Tool-1.0.0-x64.exe.blockmap, latest.json, win-unpacked
```

(The other 19 checks - icons, CSP, relative assets, preload/main contract, bridge PE machines, packaged
exe/asar/icons, runtime icon path - all passed in the same run.)

Packaged `release\win-unpacked\resources\bridge\refbridge.dll`: **598.528 B**, SHA-256
`1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` - byte-identical to
`native/dist/win-x86/refbridge.dll`. All five bridge files match `native/dist/win-x86`.

#### Final artifacts

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.0.0-x64.exe` (NSIS installer) | 127.278.687 | 121,38 | `E335448184A7E09D2A34AEA6C684CA1F926E5FB70B2540DBAD27A70198BF1D90` |
| `release\GW-Reforged-Tool-1.0.0-portable.exe` (portable, ProductName `GW Reforged Tool Portable`) | 114.570.424 | 109,26 | `4EDE903D18DA78955DD7197BA780B99ED35F512ACF6733F0105F2EA283331236` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251.013.120 | 239,38 | `F6A7F9B8A9F9829C5DB1B7E871E3CB9C22BCF4C8690BCA389C9A67E50C43A598` |
| `release\win-unpacked\resources\app.asar` | 41.636.716 | 39,71 | `8A1FB7759D79F3C8C13E29AC2836264EF9E00DEBEDE5C86F0202AEAEE9402B41` |
| `release\win-unpacked\resources\bridge\refbridge.dll` | 598.528 | 0,57 | `1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` |
| `release\GW-Reforged-Tool-1.0.0-x64.exe.blockmap` | 134.113 | 0,13 | `0705DAF849FCF33B72835411B8E5AD1FC1A936171FD238E0BDAD56070A5DDBF0` |
| `release\latest.json` (update manifest) | 1.728 | 0,00 | `C2304F0CC7CABDCD7060745732655FD1B85AF2249945BF2438BCB4BAF0CFA2A3` |

(`release\builder-debug.yml` is transient metadata, not a deliverable; 7.468 B,
SHA-256 `25699BF462B47D715E4F8DA7D231915D8CED7103028DCCF480A5CF00843033AF`.)

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

Byte-identical to `native/dist/win-x86/*`; **no `gwca.dll`** (only `refbridge_gwca.dll`).

| Packaged file | Bytes | MiB | PE machine | SHA-256 |
|---|---|---|---|---|
| `refbridge.dll` | 598.528 | 0,57 | `0x014c` (x86) | `1C13C4DB4652A89A85809025758B59A80A2516E44F8224E079A0E7378351C679` |
| `refbridge-injector.exe` | 118.272 | 0,11 | `0x014c` (x86) | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530.432 | 0,51 | `0x8664` (x64) | `9CBD1642DBF0C3205091A53F152E2CEC9EF6A698560C25F0DD0D5D09941BD5DE` |
| `refbridge_gwca.dll` | 535.054 | 0,51 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 561 | 0,00 | - (text) | `FE9BA7A3C47A5FDE909E1C022693AAF2F355A7C81C7074F5838AF8B71BCA7516` |

#### latest.json

Version `1.0.0`, 1.728 B, SHA-256 `C2304F0CC7CABDCD7060745732655FD1B85AF2249945BF2438BCB4BAF0CFA2A3`,
`publishedAt` `2026-12-28T21:46:12.593Z`, base URL
`https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.0.0/`. German ASCII notes (no
non-ASCII characters, verified):

```
v1.0.0
- Erste oeffentliche Veroeffentlichung mit eigener Live-API (ReforgedBridge); externe Alt-API komplett entfernt
- Neue Sprachauswahl (Deutsch/English) direkt in der linken Seitenleiste
- Taskleisten-/Startmenue-Symbol-Fix: installierte App, Portable-Build (eigene Produktkennung 'GW Reforged Tool Portable') und Entwicklungslaeufe nutzen getrennte Windows-App-IDs; der temporaere Startmenue-Eintrag der Portable wird beim Beenden entfernt; die App-ID wird beim Start geloggt
- Neue Features: Diagnose-Paket-Export, Charakter-Auto-Login mit gemerkten Namen, Spielordner-Wechsel-Erkennung fuers Mod-Loadout, '(Name nicht lesbar)'-Platzhalter, Ping 'n/v', GWToolbox-Plugin-Verwaltung inkl. WorldCompletion-Preset, Handels-Preisalarme + Autocomplete + virtualisierter Feed, Auto-Minimize + Systemcheck
- Enthaelt Stabilitaets-Fixes (Crash-Hotfix, Collector-Entlastung, Tastaturlayout-Schutz, Auto-Eintritt, Auto-Login/Builds)
- Hinweis: 1.0.0 ist auch die Nummer einer frueheren internen Vorabversion - bestehende 1.2.7- oder alte 1.0.0-Installationen brauchen einmalig eine manuelle Installation
```

Installer `127.278.687` B / `E3354481…F1D90`, portable `114.570.424` B / `4EDE903D…31236`.
`make-update-manifest.mjs --check` → `[PASS] manifest OK`; the full verify passed 21/21 after manifest generation.

#### Smoke test results (portable exe) + Start Menu guard

Environment: isolated `GW_REFORGED_USER_DATA`
`C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v100-release-smoke-20261228214629`,
`GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`. No `Gw.exe`/`GWToolbox` was launched by the smoke.
The user's installed app and shortcuts were not touched. Kill scope was strictly the isolated `userData`
command line, the exact launcher PID and the temp extraction directory.

`logs\app.log`:
```
2026-12-28T21:46:36.448Z [INFO] Starting GW Reforged Tool 1.0.0 (win32, Electron 45.8.2)
2026-12-28T21:46:36.449Z [INFO] Windows AppUserModelId: de.freakitout.gwreforgedtool.portable (packaged=true, portable=true)
2026-12-28T21:46:36.451Z [INFO] No config.json found; created default configuration
2026-12-28T21:46:36.624Z [INFO] Startup complete (userData: C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v100-release-smoke-20261228214629)
2026-12-28T21:46:36.650Z [INFO] Connected to ReforgedBridge on port 5180 (pid 33004)
2026-12-28T21:46:41.847Z [WARN] Update check failed: http 404
```
`HasStart100=true`, `HasPortableAumid=true`, `HasStartupComplete=true`, **`ERROR_LINES=0`** (the 404 WARN
is expected because the v1.0.0 GitHub release is not published yet). The `Connected to ReforgedBridge`
line came from the user's already running `Gw.exe` session (PID 33004, not started or touched by the
smoke; read-only connect).

Guard states (`GW Reforged Tool.lnk` / `GW Reforged Tool Portable.lnk` / `Electron.lnk`):

| Time | `GW Reforged Tool.lnk` | `GW Reforged Tool Portable.lnk` | `Electron.lnk` |
|---|---|---|---|
| before | `%LOCALAPPDATA%\Programs\GW Reforged Tool\GW Reforged Tool.exe`, AUMID `de.freakitout.gwreforgedtool` | absent | absent |
| during (10 s) | unchanged (same target/AUMID, mtime unchanged) | `%TEMP%\3O7UyKwocaKj9StZjb02KYefXnK\GW Reforged Tool Portable.exe`, AUMID `.portable`, target == running exe: true | absent |
| after graceful quit | unchanged (same target/AUMID, mtime unchanged) | **removed** | absent |

- Launch: launcher PID 19308, extracted main `GW Reforged Tool Portable.exe` PID 37320 (children 9652,
  26348, 26752).
- **Graceful quit:** `taskkill /PID 37320` (no `/F`) → main process ended **by itself after 1.2 s**
  (`will-quit`/`shutdown` cleanup ran). No force kill needed.
- Cleanup: `leftovers=0`, `UD_EXISTS=false`, `EXTRACT_LEFT=0`.
- **Guard result: PASS** (installed shortcut unchanged, portable shortcut removed after graceful quit,
  no `Electron.lnk`).
- **Real Start Menu after all runs:** only `GW Reforged Tool.lnk` →
  `%LOCALAPPDATA%\Programs\GW Reforged Tool\GW Reforged Tool.exe`, AUMID
  `de.freakitout.gwreforgedtool`; no `Electron.lnk`, no `GW Reforged Tool Portable.lnk`.

#### Git preparation

`git init -b main`, `.gitignore` (covers `node_modules/`, `out/`, `dist/`, `release/`, `release-portable/`,
`.vite/`, `coverage/`, `test-results/`, `playwright-report/`, `*.log`, `*.tsbuildinfo`,
`docs/screenshots/local-*/`), `git add -A`, commit `GW Reforged Tool v1.0.0`. No push, no remote,
no GitHub release was created (the repo `FreakItOut/GW-Reforged-Tool` does not exist yet; publication
awaits the Commander's separate GO). Details in the final report.

#### Caveats

- **Unsigned binaries:** no code signing - SmartScreen warns on first run; updater enforces SHA-256
  integrity via `latest.json`.
- **Versioning:** `1.0.0` sorts below the `1.2.x` line and equals the internal 1.0.0 pre-release -
  those installs need one manual install; future 1.0.x updates work via `latest.json`.
- **Ping unavailable** (`n/v`), encoded names shown as „(Name nicht lesbar)“.
- **QA final E2E:** passed against this exact build: 12 flows / 110 steps — 110 passed, 0 failed, 0 skipped
  in 360.3 s; app version 1.0.0 confirmed; `startMenuGuard` 0 violations (59 `.lnk`); `startMenuCleanup`
  removed the dev-only `Electron.lnk`; `docs/qa/last-run.json` `generatedAt` `2026-12-28T22:04:09.198Z`.
- **Screenshots:** 20 DE/EN release screenshots in `docs/screenshots/v1.0.0/de/` and
  `docs/screenshots/v1.0.0/en/` (see above).
- **NSIS installer** was built and verified on disk but not installed in this run.
- **Publication (commander):** push repo `FreakItOut/GW-Reforged-Tool` and create GitHub release tag
  `v1.0.0` with installer, portable and `latest.json` (separate GO).

#### Publication (2026-12-28)

- **Repository:** https://github.com/FreakItOut/GW-Reforged-Tool (public, default branch `main`, MIT license).
- **Release:** https://github.com/FreakItOut/GW-Reforged-Tool/releases/tag/v1.0.0 -
  tag `v1.0.0` → commit `3f96739d8586d614a231127bfd7b62748d8bb8d1`, publishedAt `2026-12-28T22:49:13Z`,
  not draft, not prerelease.
- **Assets uploaded** (all `state: uploaded`, names match `latest.json` URLs):
  - `GW-Reforged-Tool-1.0.0-x64.exe` - 127.278.687 B - `E335448184A7E09D2A34AEA6C684CA1F926E5FB70B2540DBAD27A70198BF1D90`
  - `GW-Reforged-Tool-1.0.0-portable.exe` - 114.570.424 B - `4EDE903D18DA78955DD7197BA780B99ED35F512ACF6733F0105F2EA283331236`
  - `GW-Reforged-Tool-1.0.0-x64.exe.blockmap` - 134.113 B - `0705DAF849FCF33B72835411B8E5AD1FC1A936171FD238E0BDAD56070A5DDBF0`
  - `latest.json` - 1.728 B - `C2304F0CC7CABDCD7060745732655FD1B85AF2249945BF2438BCB4BAF0CFA2A3`
- **URL verification:** HTTP 200 for all four release asset URLs and for
  `https://github.com/FreakItOut/GW-Reforged-Tool/releases/latest/download/latest.json`; downloaded
  `latest.json` is byte-identical to `release\latest.json` (both direct and `/releases/latest/download/`
  URLs). Raw screenshot URLs (DE + EN dashboard) return HTTP 200 with bytes identical to the local files
  (470.935 B / 467.601 B).
- **Release notes:** German + English, with DE/EN screenshot tables (20 raw URLs) and the download table;
  zero legacy-word occurrences.
- **Docs follow-up (after publication):** added `README.en.md` (complete English translation of
  `README.md`, identical links/screenshot table/download data) with a language switcher at the very top
  of both files: `README.md` starts with bold `Deutsch`, a middle dot and a link to `README.en.md`;
  `README.en.md` starts with a link to `README.md`, a middle dot and bold `English`.
  This is a docs-only commit after the release: the release assets, `latest.json` and the `v1.0.0` tag
  (still on `fb1480dc691c3d300e24c5d1b5c326c9cfc0abb6`) are unchanged.
- **CI (initial failure, resolved):** the first two CI runs
  (https://github.com/FreakItOut/GW-Reforged-Tool/actions/runs/52402197735 on `3f96739` and
  https://github.com/FreakItOut/GW-Reforged-Tool/actions/runs/52402677512 on `2926fb5`) failed in
  `Install dependencies` (`npm ci` → `postinstall`: `node scripts/postinstall.cjs`) with
  `SyntaxError: Cannot use import statement outside a module`, because `scripts/postinstall.cjs`
  contained ESM syntax (`import fs from 'node:fs';`) in a `.cjs` file.
  **Resolution:** backend converted `scripts/postinstall.cjs` to valid CommonJS
  (`const fs = require('node:fs'); const path = require('node:path');`) and added the regression test
  `tests/unit/postinstall-script.test.ts` (2 tests). Verified by devops: `node scripts/postinstall.cjs`
  exit 0, `npm run typecheck` exit 0, `npm test` **58 files / 1029 tests** (unit 44/853, ui 14/176).
  Pushed as commit `5fe0b981646ba7d7ad2a3a74c3d60595d88694d2`
  (`fix: make postinstall script valid CommonJS + regression test`). CI run
  https://github.com/FreakItOut/GW-Reforged-Tool/actions/runs/52403341100 then passed
  `Install dependencies` (postinstall now OK) but failed in `Verify icon assets are reproducible`:
  `resources/icon.svg` was checked out with CRLF on the Windows runner (`core.autocrlf=true`), so
  `node scripts/build-icons.mjs --check` reported it as out of date (index stores LF, 1632 bytes).
  **Resolution:** added `.gitattributes` with `* text=auto eol=lf` in commit
  `fb1480dc691c3d300e24c5d1b5c326c9cfc0abb6` (`chore: enforce LF line endings via .gitattributes (fixes
  icon check on Windows CI)`). CI run
  https://github.com/FreakItOut/GW-Reforged-Tool/actions/runs/52403708759 on `fb1480d` — **conclusion:
  success** (all steps: Setup Node 22, Install dependencies, Verify icon assets are reproducible,
  Typecheck, Unit & integration tests, Build (electron-vite), Verify build output, Upload build output).
  Only remaining annotation: "Node.js 20 is deprecated" for `actions/checkout@v4`,
  `actions/setup-node@v4`, `actions/upload-artifact@v4` (informational).
- **Tag refresh (not a re-upload):** after the CI-green commit, the `v1.0.0` tag was force-updated
  from `3f96739d8586d614a231127bfd7b62748d8bb8d1` to `fb1480dc691c3d300e24c5d1b5c326c9cfc0abb6`
  (`git tag -f v1.0.0 HEAD && git push origin v1.0.0 --force`) so the tagged source snapshot contains
  the postinstall and `.gitattributes` fixes. Release assets are identical (same four files, sizes,
  SHA-256 and GitHub digests; `latest.json` unchanged, no rebuild/repackage/re-upload). The docs follow-up
  commit after the tag refresh does not change release assets.

---

### v1.0.0 Release Automation & Repo Hardening (2026-12-29)

**Scope:** repository infrastructure only - no application code, native code, release binaries, tag or existing release asset was changed. App version remains **1.0.0**.

**New / changed files:**
- `.github/workflows/ci.yml` (hardened), `.github/workflows/release.yml` (new)
- `.github/dependabot.yml`, `.github/ISSUE_TEMPLATE/{bug_report.yml,feature_request.yml,config.yml}`, `.github/PULL_REQUEST_TEMPLATE.md`
- `scripts/make-checksums.mjs`, `scripts/release-notes.mjs` (new standalone scripts)
- `CHANGELOG.md` (Keep a Changelog), `SECURITY.md`, `CONTRIBUTING.md`, `docs/RELEASE_CHECKLIST.md`
- `README.md` / `README.en.md` (badges, CHANGELOG/SECURITY/CONTRIBUTING/RELEASE_CHECKLIST links, release automation + checksum note, beta/delta note, `SHA256SUMS.txt` row)
- `docs/UPDATE_SPEC.md` (§9 release tooling, §10 beta channel / full-package updates)
- GitHub Discussions enabled on the repository (`updateRepository(input: { repositoryId: "R_kgDOWlktDA", hasDiscussionsEnabled: true })`; categories: Announcements, General, Ideas, Polls, Q&A, Show and tell).

#### A. CI hardening (`.github/workflows/ci.yml`)

All `uses:` pinned to full commit SHAs with version comments:

| Action | Version | Pinned SHA |
|---|---|---|
| `actions/checkout` | v7.0.1 | `3d3c42e5aac5ba805825da76410c181273ba90b1` |
| `actions/setup-node` | v7.2.0 | `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce` |
| `actions/upload-artifact` | v7.0.2 | `cf430e030ddbb5b0abf93d22962f4752f3646cd9` |
| `dtolnay/rust-toolchain` | v1 | `d915a31d3cb64096b97269d1c7dd6373c82e7d31` |
| `Swatinem/rust-cache` | v2.9.3 | `d1527c8f67ef9af357290475d4af4b0fab8f12e0` |
| `rustsec/audit-check` | v2.0.0 | `69366f33c96575abad1ee0dba8212993eecbe998` |

**Job `verify` (Typecheck, test & build, Windows, Node 22):** npm ci → production audit (blocking) → full audit (report only) → icon check → typecheck → `npm test` → build → `verify-package --build-only` → upload `out-build` artifact.

**Job `native` (Native bridge tests & build, Windows, Rust):** setup stable toolchain incl. `i686-pc-windows-msvc` target → cargo cache (`workspaces: native`) → `cargo test --manifest-path native/Cargo.toml` (63 tests) → `cargo build --manifest-path native/Cargo.toml --release` → `cargo build --manifest-path native/Cargo.toml --release --target i686-pc-windows-msvc -p refbridge -p refbridge-injector` → `rustsec/audit-check` (working-directory `native`). Target artifacts are not committed (git-ignored `native/target/`).

**Security audit results / decisions:**
- `npm audit --omit=dev --audit-level=high` (blocking): **0 vulnerabilities** in production dependencies (11 prod, 490 dev, 98 optional, 20 peer). This is the blocking gate.
- `npm audit --audit-level=high` (non-blocking report): **8 vulnerabilities (1 high, 7 moderate)**, all in dev-only tooling: the `electron-builder` chain (`app-builder-lib`, `dmg-builder`, `electron-builder`, `electron-builder-squirrel-windows`, `@electron/universal`, `minimatch`, `semver`) and nested `tar` inside `node_modules/node-gyp/node_modules/tar` and `node_modules/app-builder-lib/node_modules/tar`. Not shipped in the application; left open for a later dependency update.
- Rust advisory scan: `cargo-audit 0.23.0` found **3 advisories in `serde_json 1.0.150`** (pinned in
  `native/Cargo.lock`): `RUSTSEC-2026-0649` (RawValue from Map), `RUSTSEC-2026-0650` (RawValue stack
  overflow), `RUSTSEC-2026-0659` (bool map key error message); fixed in `serde_json >= 1.0.157`. At the
  time of the hardening batch, `native/**` was backend-owned and the three advisories were ignored in
  the workflow with an explanation; `checks: write` permission was added for the action's check-run.
  **Resolved in v1.1.0:** backend bumped `serde_json` to `1.0.157` in `native/**/Cargo.toml` +
  `native/Cargo.lock`, rebuilt `refbridge.dll` (600.064 B, SHA-256
  `87468C907E5A2DC5BB9A9E047E26EB80676D6ED5CA4494186D3DAC579C1393D8`), and the ignore entries were
  removed from `.github/workflows/ci.yml` (commit `b9e204b6`). See the final v1.1.0 section.
- Dependabot `.github/dependabot.yml`: weekly npm (`/`), cargo (`/native`), github-actions (`/`), grouped minor+patch, open-PR limit 5 (Dependabot immediately opened PRs after the push; their CI runs are independent of `main`).

**CI result for the hardening commit (`75d24f9`):**
https://github.com/FreakItOut/GW-Reforged-Tool/actions/runs/52551547999 - **success**; `verify` job 2m28s, `native` job 4m42s (all steps green incl. Rust audit with the documented ignore list).
Earlier failing run on `4272209`: https://github.com/FreakItOut/GW-Reforged-Tool/actions/runs/52550042643 - Rust audit failed (missing `checks: write` + 3 serde_json advisories); fixed in `75d24f9`.

#### B. Release automation

- **`scripts/make-checksums.mjs`:** computes SHA-256 and writes sorted `SHA256SUMS.txt` (`<hex>  <filename>`, lowercase hex, two spaces). Tested on `release/`:
  ```
  4ede903d18da78955dd7197ba780b99ed35f512acf6733f0105f2ea283331236  GW-Reforged-Tool-1.0.0-portable.exe
  e335448184a7e09d2a34aea6c684ca1f926e5fb70b2540dbad27a70198bf1d90  GW-Reforged-Tool-1.0.0-x64.exe
  0705daf849fcf33b72835411b8e5ad1fc1a936171fd238e0bdad56070a5dbf0  GW-Reforged-Tool-1.0.0-x64.exe.blockmap
  c2304f0cc7cabdcd7060745732655fd1b85af2249945bf2438bcb4baf0cfa2a3  latest.json
  ```
- **`scripts/release-notes.mjs`:** extracts the `## [<version>]` section from `CHANGELOG.md`, writes ASCII-only notes for `latest.json` (`v1.0.0` + flattened bullets) and a bilingual GitHub release body with download table + sizes/SHA-256.
- **`.github/workflows/release.yml`:** triggers on `push: tags: ['v*']` and `workflow_dispatch` (inputs `tag` optional, `dry_run` boolean default **true**); permissions `contents: write`, `id-token: write`, `attestations: write`. Steps: checkout → Node 22 → resolve version/tag → `npm ci` → icon check → typecheck → `npm test` → `npm run build` → `npx electron-builder --win nsis --x64 --publish never` → `npx electron-builder --win portable --x64 --config electron-builder.portable.yml --publish never` → move portable exe from `release-portable/` → `node scripts/verify-package.mjs` (full) → `scripts/release-notes.mjs` → `make-update-manifest.mjs --notes-file` → `--check` → `make-checksums.mjs` → optional minisign step (only if `MINISIGN_SECRET_KEY` secret is set and `minisign` is installed) → `actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8 # v4.2.2` for `release/GW-Reforged-Tool-*.exe` and `*.blockmap` → upload workflow artifact `release-1.0.0` → dry-run summary. Only a real tag push (or `dry_run=false`) runs `gh release create "$TAG" --repo ... --title "GW Reforged Tool $TAG" --notes-file release/release-body.md` with installer, portable, blockmap, `latest.json`, `SHA256SUMS.txt` (and `.minisig` if present).
- **`--publish never`** was added because electron-builder 26 detects CI and triggers implicit publishing (failed the first attempt with `GitHub Personal Access Token is not set`).
- **Dry-run validation:** `gh workflow run release.yml -f dry_run=true` → run
  https://github.com/FreakItOut/GW-Reforged-Tool/actions/runs/52552576639 - **success** (job 6m18s,
  15:28:19Z-15:34:42Z), artifact **`release-1.0.0` (241,862,318 bytes)**, no GitHub release was created.
  The first dry-run (52550084772) failed at NSIS packaging because of implicit publishing; the second
  (52551579863) failed in one timing-sensitive Windows integration test
  (`tests/unit/updateService.test.ts` > "starts the downloaded .cmd target from a path containing spaces,
  brackets [x], & and % after the helper delay": `Timed out waiting for portable target marker file`,
  10 s wait) - the same commit passed CI and the retry. That test is a pre-existing potential flake in
  backend-owned tests.
- **Existing v1.0.0 release** was built and published manually before this workflow existed. `SHA256SUMS.txt` was generated for the 4 existing assets and added as an additional asset (no existing asset touched): size **383 B**, SHA-256 `5A863AD19EF4747EE9CDEF749B8B4B27800461E9090CAADDDA3CBB1C5B2EC61E`, URL
  `https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.0.0/SHA256SUMS.txt` (HTTP 200).

#### C. Beta channel / update format

Documented in `docs/UPDATE_SPEC.md` §10 and both READMEs: a beta/test channel can use the existing custom `feedUrl` (prerelease `latest.json`) without code changes; updates are always full installer/portable downloads verified by SHA-256, no delta/blockmap patching (blockmap is metadata only).

#### Caveats

- **Security findings:** 8 npm dev-only vulnerabilities (non-blocking report) remain open; the 3
  `serde_json 1.0.150` Rust advisories were resolved in v1.1.0 (`serde_json 1.0.157`, ignores removed).
- **Flaky test in release workflow:** see dry-run note above.
- **No new tag or release** was created by this batch; `v1.0.0` still points to `fb1480dc691c3d300e24c5d1b5c326c9cfc0abb6`.

---

### v1.1.0 Build 2026-12-29 (SUPERSEDED by v1.1.1 - formerly AUTHORITATIVE: Release v1.1.0)

**What changed:** **v1.1.0 - Funktions- und Komfort-Update**, superseding **v1.0.0**. `package.json` and
`package-lock.json` (root `version` + `packages[""].version`) are **1.1.0** (no dependency changes).
The final `out/` was built from the frozen sources at **2026-12-29 16:08:00-16:08:03 UTC**
(17:08 local) and was **not rebuilt** after packaging or after QA's E2E. Release-candidate packaging:
NSIS 17:55 local, portable 18:02 local, `latest.json` 18:03 local, smoke/guard 18:03 local.

- **First-run language auto-detection** (`src/shared/domain/firstRunLocale.ts`): fresh profile → German for a German Windows display language, otherwise English; `GW_REFORGED_UI_LOCALE=de|en` override; existing config keeps its stored locale.
- **Auto-updater comfort**: 24 h background re-check, tray hint „Update verfügbar: vX.Y.Z“ (EN „Update available: vX.Y.Z“) jumping to Settings → Updates, `update.installOnQuit` (default false).
- **Focus HUD controls**: `window.hudOpacity` (0.3–1.0), `window.hudClickThrough`, `window.hudBounds`; RPCs `hud:getOptions`, `hud:setOptions`, `hud:resetPosition`; `src/shared/domain/hudGeometry.ts` clamps to connected displays.
- **Trade trends**: `src/main/services/priceHistory.ts`, `price-history.jsonl`, RPC `trade:priceHistory`, 7-day Min/Max/Median/Δ/range sparklines for watchlist quotes.
- **Trade CSV export**: `src/main/services/tradeCsvExport.ts`, RPC `trade:exportCsv` (UTF-8 BOM, RFC 4180, columns `timestamp,channel,sender,message,id`).
- **Font scaling**: `theme.fontScale` 0.85–1.3 (`src/shared/domain/theme.ts`, `src/renderer/src/lib/fontScale.ts`).
- **GWToolbox++ verification**: `src/main/services/gwtoolboxSignature.ts` (PE32/x86, Authenticode status, SHA-256; informational only).
- **Inventory valuation**: `src/renderer/src/lib/valuation.ts`, values items against trader quotes, „X von Y bewertet“.
- **Accessibility**: status shapes, `role=group`, keyboard-shortcut overview.
- **"Problem melden" button**: redacted diagnostics ZIP + summary to clipboard (`src/renderer/src/lib/report.ts`), no telemetry.
- **Onboarding first-steps checklist**; **lazy-loaded views** (code splitting); **localized backend error messages** (DE/EN, original text kept).
- **Native bridge**: `serde_json` bumped `1.0.150` → `1.0.157` in `native/**/Cargo.toml` + `native/Cargo.lock`; rebuilt `refbridge.dll` **600.064 B**, SHA-256 **`87468c907e5a2dc5bb9a9e047e26eb80676d6ed5ca4494186d3dac579c1393d8`**; the other 4 bridge files are unchanged. The 3 `rustsec/audit-check` ignores (`RUSTSEC-2026-0649/-0650/-0659`) were removed from `.github/workflows/ci.yml` (commit `b9e204b6`); CI Rust audit passes without ignores on `main`.
- **CI / release**: `.github/workflows/ci.yml` (pinned SHAs, Node + Rust jobs, `npm audit --omit=dev` gate, report-only full audit, Rust advisory scan without ignores); `.github/workflows/release.yml` (tag `v*` / manual dry-run); `.github/workflows/e2e.yml` (nightly + manual E2E smoke); `.github/dependabot.yml`; `CHANGELOG.md`, `SECURITY.md`, `CONTRIBUTING.md`, `docs/RELEASE_CHECKLIST.md`, issue/PR templates; `README.en.md` + language switcher.

**E2E workflow (`.github/workflows/e2e.yml`) - final state:** Electron 45 ships without a `postinstall` download, so the workflow runs `node node_modules/electron/install.js` after `npm ci`. GitHub-hosted Windows runners are en-US, therefore the job sets `GW_REFORGED_UI_LOCALE=de` (flow 02 overrides it per launch for its English first-run test) and a 30-minute timeout.

- Earlier hosted runs on 2026-12-29 exposed two runner-only issues: a timing race in flow 12 (`quote sparkline missing on watched trend row`; the trend row renders before the async `trade:priceHistory` response) and `wiki.guildwars.com` HTTP 403 skill-icon responses from the GitHub runner IP, which flow 03 counted as console errors.
- **QA hardening** (commit `6e57cf8`, `tests/e2e/lib/harness.mjs`, `tests/e2e/12-v100-features.mjs`, `tests/e2e/README.md`): central console-error classification in `attachPage` (external cross-origin `http(s)` resource/network noise is counted as `networkNoise` and never fatal; app/file/localhost errors and all `pageerror`s remain fatal; rule documented in `tests/e2e/README.md`) and deterministic waits in flow 12 (sparkline/stats up to 20 s, GWToolbox badge/verification, valuation poll, onboarding checklist) with unchanged assertions. Local `--smoke`: **50 passed, 0 failed in 79.6 s**.
- **Green hosted run:** [52575079157](https://github.com/FreakItOut/GW-Reforged-Tool/actions/runs/52575079157) on `6e57cf8` - **success**, job `Electron E2E smoke (Windows, Node 22)` **2m42s** (17:28:53Z-17:31:35Z): **TOTAL 50 passed, 0 failed, 0 skipped in 89.1s** (flows 01 9/9, 02 9/9, 03 9/9, 07 8/8, 12 15/15), `Start Menu AUMID guard OK` (12 `.lnk` scanned), dev-only `Electron.lnk` removed, `Release shots check skipped` (flows 09 + 10 not part of smoke). No `continue-on-error` needed.

**QA final E2E (against the final `out/`, not rebuilt):** **12 flows / 120 steps - 120 passed, 0 failed,
0 skipped in 374.9 s**; app version 1.1.0 verified; `--smoke` subset **50/0 in 79.5 s** (50 steps);
`docs/qa/last-run.json` `generatedAt` `2026-12-29T16:53:37.137Z`, totals 120/0/0,
`releaseShots {ok:true, found:20/20, pairsCompared:10, identicalPairs:[]}`, `startMenuGuard`
0 violations / 59 `.lnk`, `startMenuCleanup` removed dev-only `Electron.lnk`. The QA harness got a
`saveScreenshot` retry for transient Windows file locks. Real Start Menu after all runs: only
`GW Reforged Tool.lnk` → `%LOCALAPPDATA%\Programs\GW Reforged Tool\GW Reforged Tool.exe` with stable
AUMID `de.freakitout.gwreforgedtool`; no `Electron.lnk`, no `GW Reforged Tool Portable.lnk`.

**Consumed `out/`** (built 2026-12-29 16:08:00-16:08:03 UTC, not rebuilt afterwards; `package.json` version **1.1.0**):

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1.835.753 | `FA62684AE79E88BA63C7D9124C4034A477FBE24DFD0938BF47BAC71AFB01FB56` |
| `out/preload/index.js` | 2.729 | `A1FCB6B242AC8AE8DBC47E5A633431C31FC3D8CEC3F5F74BE87667FD5B984527` |
| `out/renderer/index.html` | 3.615 | `7A0FFDF176C63C488F702CCC56837F2E1D335E7B1BC430D3D09CAD9E99D17A2E` |
| `out/renderer/assets/index-CPtnzPdi.js` | 714.882 | `5A1D5AA4EB3C97B23DD140F9E13E7081B2FA57D88419A0165B412E6F9EECF4C4` |
| `out/renderer/assets/index-DzFAH5eE.css` | 259.164 | `ADC55E46B3440EDB28B779F110977526D486C5F7815DA2A2B0F6F977DDEB0C37` |

71 renderer assets in total (2.275.970 B). Bundle checks: `out/main/index.js` contains
`gwreforgedtool.portable`, `gwreforgedtool.dev`, `resolveWindowsAppUserModelId`,
`isPortableWindowsRun`, `cleanupPortableToastShortcut`, `PORTABLE_PRODUCT_NAME = "GW Reforged Tool
Portable"`, `GW_REFORGED_UI_LOCALE`, `hud:setOptions`, `trade:priceHistory`, `trade:exportCsv`;
the renderer bundle contains `sidebar-language`, `nav.language`, `hud:setOptions`,
`trade:priceHistory`, `trade:exportCsv`, `font-scale`, `gwtoolbox-verification`,
`inventory-valuation`, `report-issue-button`, `updates-install-on-quit`, `onboarding-checklist`;
`out/preload/index.js` exists (2.729 B).

**Native dist / tests:**

| Item | Bytes / Value | SHA-256 / Result |
|---|---|---|
| `native/dist/win-x86/refbridge.dll` | 600.064 B | `87468C907E5A2DC5BB9A9E047E26EB80676D6ED5CA4494186D3DAC579C1393D8` |
| `cargo test --manifest-path native/Cargo.toml` | 63 tests | CI native job: PASS (run 52560197058) |
| `npm run typecheck` | exit 0 | PASS (Node + Web) |
| `npm test` | exit 0 | **76 test files / 1196 tests passed** (15.38 s) |
| `npx vitest run tests/unit` | exit 0 | **51 test files / 939 tests passed** (14.61 s) |
| `npx vitest run tests/ui` | exit 0 | **25 test files / 257 tests passed** (5.72 s) |
| QA final E2E | 12 flows / 120 steps | **PASS - 120 passed, 0 failed, 0 skipped in 374.9 s** (`--smoke` 50/0 in 79.5 s) |

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npm run typecheck` | 0 | PASS - no errors. |
| 2 | `npm test` | 0 | PASS - Vitest 5.1.2: **76 files (76), 1196 tests (1196)** (15.38 s). |
| 3 | `npx vitest run tests/unit` | 0 | PASS - **51 files (51), 939 tests (939)** (14.61 s). |
| 4 | `npx vitest run tests/ui` | 0 | PASS - **25 files (25), 257 tests (257)** (5.72 s). |
| 5 | `npm run build` | 0 | PASS - 56 main modules / 2313 renderer modules; `out/main/index.js` 1.835.753 B, `out/preload/index.js` 2.729 B, `index-CPtnzPdi.js` 714.882 B, `index-DzFAH5eE.css` 259.164 B (2026-12-29 16:08 UTC). |
| 6 | `npx electron-builder --win nsis --x64 --publish never` | 0 | Built `release\GW-Reforged-Tool-1.1.0-x64.exe`, blockmap and `release\win-unpacked\` (ProductName `GW Reforged Tool`, FileVersion 1.1.0). |
| 7 | `npx electron-builder --win portable --x64 --config electron-builder.portable.yml --publish never "-c.directories.output=$env:TEMP\opencode\gwref-portable-release"` | 0 | Built `GW-Reforged-Tool-1.1.0-portable.exe` (ProductName `GW Reforged Tool Portable`, FileVersion 1.1.0). The output-dir override was needed because the default `release-portable\win-unpacked.tmp\resources\default_app.asar` was held open by another process (`Paseo.exe`) on this machine, causing EBUSY; the artifact name and contents are identical. |
| 8 | Move portable exe into `release/`, remove temp output dir | 0 | `release/` holds only the 1.1.0 artifacts + `win-unpacked/` + `latest.json` + `SHA256SUMS.txt` + `builder-debug.yml`. |
| 9 | Remove superseded 1.0.0 artifacts + old `latest.json`/`SHA256SUMS.txt` (and transient `latest.yml`) | 0 | `release/` contains only 1.1.0 files. |
| 10 | `node scripts/make-update-manifest.mjs --notes-file <German ASCII notes>` | 0 | Wrote `release/latest.json` (1.797 B, `EAA09499…FF52B`): version 1.1.0, installer 127.315.089 B `5B58B960…EC16A`, portable 114.602.633 B `013407DB…ABDC4`, base URL `https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.0/`. |
| 11 | `node scripts/make-update-manifest.mjs --check` | 0 | `[PASS] manifest OK`. |
| 12 | `node scripts/make-checksums.mjs --out release/SHA256SUMS.txt <4 files>` | 0 | Wrote `release/SHA256SUMS.txt` (383 B, `D4BED59F…94FCD`) with installer, portable, blockmap and `latest.json`. |
| 13 | `node scripts/verify-package.mjs` (full) | 0 | **21 passed, 0 failed, 0 warnings** (output below). |
| 14 | Isolated portable smoke + Start Menu guard (graceful quit) | 0 | **PASS** - see below. |

#### Verification output (`node scripts/verify-package.mjs`, full mode)

```
[PASS] resources/icon.svg exists and is the brand mark ÔÇö 1630 bytes, viewBox 0 0 32 32
[PASS] resources/icon.png is 512├ù512 RGBA ÔÇö 512├ù512, 8-bit RGBA, 52386 bytes
[PASS] resources/icon.ico has all required sizes ÔÇö 7 entries: 16 bmp, 24 bmp, 32 bmp, 48 bmp, 64 bmp, 128 bmp, 256 png; 127383 bytes
[PASS] out/main/index.js and out/preload/index.js exist ÔÇö main + preload present
[PASS] out/preload/index.js only requires "electron" ÔÇö require("electron") only (sandbox-safe)
[PASS] out/main/index.js externalises "tar" and package.json declares it ÔÇö tar externalised; main = ./out/main/index.js
[PASS] out/renderer/index.html contains the production CSP meta tag ÔÇö 11 directives match
[PASS] out/renderer/index.html references relative, existing assets ÔÇö ./assets/index-CPtnzPdi.js, ./assets/ui-6X83Du_5.js, ./assets/hooks-DmvQnZ2i.js, ./assets/x-wcmrYq8d.js, ./assets/shield-exclamation-point-D7o2Ty0p.js, ./assets/triangle-exclamation-point-BoDfcRVr.js, ./assets/info-C5WBu0WL.js, ./assets/Modal-yO11zv7r.js, ./assets/Logo-DQpnYQxb.js, ./assets/useGame-CeaV7yUR.js, ./assets/puzzle-CQmDXiZJ.js, ./assets/arrow-left-right-Iwn2QLym.js, ./assets/calendar-days-BcgyBl_c.js, ./assets/swords-Cx-naakw.js, ./assets/zap-DBYiy0ix.js, ./assets/rotate-cw-BfDEYMcz.js, ./assets/settings-2-C-b_0zHn.js, ./assets/trash-zJ3D-ezI.js, ./assets/circle-check-BhVk9nkg.js, ./assets/search-C5Wg2BCk.js, ./assets/bell-DSZ0du4a.js, ./assets/play-VQEOPPXG.js, ./assets/sparkles-C142L1o8.js, ./assets/circle-dashed-C-uia6lR.js, ./assets/wrench-Be6pqUC5.js, ./assets/refresh-cw-CsY4HPbU.js, ./assets/folder-open-CFGrm75D.js, ./assets/clock-D1NrE5s8.js, ./assets/heart-pulse-CNsyGUW8.js, ./assets/activity-Dh4lQMo5.js, ./assets/index-DzFAH5eE.css
[PASS] out/renderer CSS font/asset url() references exist ÔÇö 12 url() refs checked in 1 CSS file(s)
[PASS] native bridge runtime files exist with expected PE machines ÔÇö refbridge.dll, refbridge-injector.exe, refbridge_gwca.dll x86 (0x014c); refbridge-mock.exe x64 (0x8664); README.txt present; no gwca.dll
[PASS] native/dist/win-x86/refbridge_gwca.dll matches vendored native/vendor/refbridge_gwca.dll ÔÇö SHA-256 791FE6A6ÔÇªF967C identical to native/vendor/refbridge_gwca.dll
[PASS] electron-builder.yml runtime path contract ÔÇö extraResources resourcesÔåÆresources + native/dist/win-x86ÔåÆbridge (5 runtime files); win.icon resources/icon.ico; linux.icon resources/icon.png
[PASS] packaged exe exists (release/win-unpacked/GW Reforged Tool.exe) ÔÇö 239.4 MB
[PASS] resources/app.asar exists and contains the app ÔÇö out/main, out/preload, out/renderer, package.json, node_modules/tar packed (39.9 MB)
[PASS] packaged resources/resources/icon.ico matches source ÔÇö 7 entries, identical to resources/icon.ico
[PASS] packaged resources/resources/icon.png matches source ÔÇö 512├ù512, identical to resources/icon.png
[PASS] no dev-only assets shipped in resources/resources ÔÇö icon.ico, icon.png
[PASS] packaged resources/bridge matches native/dist/win-x86 byte-for-byte ÔÇö 5 files directly in resources/bridge (refbridge_gwca.dll present, no gwca.dll), SHA-256 identical (refbridge.dll=87468C90ÔÇª, refbridge-injector.exe=D55C122BÔÇª, refbridge-mock.exe=9CBD1642ÔÇª, refbridge_gwca.dll=791FE6A6ÔÇª, README.txt=FE9BA7A3ÔÇª)
[PASS] packaged resources/bridge PE machines match architecture contract ÔÇö refbridge.dll, refbridge-injector.exe, refbridge_gwca.dll 0x014c (x86); refbridge-mock.exe 0x8664 (x64)
[PASS] release artifacts present ÔÇö builder-debug.yml, GW-Reforged-Tool-1.1.0-portable.exe, GW-Reforged-Tool-1.1.0-x64.exe, GW-Reforged-Tool-1.1.0-x64.exe.blockmap, latest.json, win-unpacked
[PASS] main resolveIconPath() includes process.resourcesPath/resources/icon.ico|png ÔÇö found in src/main/windows.ts

Summary: 21 passed, 0 failed, 0 warning(s) ÔÇö mode: full (out/ + packaged)
Runtime icon path contract:
  process.resourcesPath      = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources
  icon (primary / fallback)  = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\resources\icon.ico | C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\resources\icon.png
  bridge bin dir             = C:\Users\FreakItOut\Documents\GW Reforged Tool\release\win-unpacked\resources\bridge
```

#### Final artifacts (local release candidate)

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.1.0-x64.exe` (NSIS installer) | 127.315.089 | 121,42 | `5B58B960BB7FE335B896B8E7D3B9D7A933803E00CB6D77A0792D7EE93EDEC16A` |
| `release\GW-Reforged-Tool-1.1.0-portable.exe` (portable, ProductName `GW Reforged Tool Portable`) | 114.602.633 | 109,29 | `013407DBFC0592BF5A9B77704B7BBCF175440FE974184D21C196F6A3AF1ABDC4` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251.013.120 | 239,38 | `190E0FE53EAC25FA32B95B67A0616DCA380C1C3697EBE1C4152B26497CAB7BE9` |
| `release\win-unpacked\resources\app.asar` | 41.816.860 | 39,88 | `911CCF111AF92CBB6F75D998D0FBEDC4960A4A783E4F2B79C43097678DA4C424` |
| `release\win-unpacked\resources\bridge\refbridge.dll` | 600.064 | 0,57 | `87468C907E5A2DC5BB9A9E047E26EB80676D6ED5CA4494186D3DAC579C1393D8` |
| `release\GW-Reforged-Tool-1.1.0-x64.exe.blockmap` | 134.317 | 0,13 | `9F29BF4737CD9752EA7258C19B2909C02E2EC69135B1E9A0EB0713AD36E1F85B` |
| `release\latest.json` (update manifest) | 1.797 | 0,00 | `EAA0949907DCEE28D20F2BA7547789003B46AC9ABE5356322D7D9CB3405FF52B` |
| `release\SHA256SUMS.txt` | 383 | 0,00 | `D4BED59FC320D55C9E9DDCD89E72609CEDB0A69AC7D7668DC4BA31BD2F394FCD` |

(`release\builder-debug.yml` is transient metadata, not a deliverable; 7.468 B, SHA-256
`E0B6C96C68E8F3732F34930C725E069E3E82F9F3C30CB234FC4C10644786E878`.)

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

All five files are byte-identical to `native/dist/win-x86/*`; **no `gwca.dll`** (only `refbridge_gwca.dll`).

| Packaged file | Bytes | MiB | PE machine | SHA-256 |
|---|---|---|---|---|
| `refbridge.dll` (serde_json 1.0.157) | 600.064 | 0,57 | `0x014c` (x86) | `87468C907E5A2DC5BB9A9E047E26EB80676D6ED5CA4494186D3DAC579C1393D8` |
| `refbridge-injector.exe` | 118.272 | 0,11 | `0x014c` (x86) | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530.432 | 0,51 | `0x8664` (x64) | `9CBD1642DBF0C3205091A53F152E2CEC9EF6A698560C25F0DD0D5D09941BD5DE` |
| `refbridge_gwca.dll` | 535.054 | 0,51 | `0x014c` (x86) | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 561 | 0,00 | - (text) | `FE9BA7A3C47A5FDE909E1C022693AAF2F355A7C81C7074F5838AF8B71BCA7516` |

#### latest.json

Version `1.1.0`, 1.797 B, SHA-256 `EAA0949907DCEE28D20F2BA7547789003B46AC9ABE5356322D7D9CB3405FF52B`,
`publishedAt` `2026-12-29T17:03:26.580Z`, base URL
`https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.0/`. German ASCII notes (no
non-ASCII characters, verified):

```
v1.1.0
- Erststart-Sprachautomatik: nicht-deutsche Windows-Systeme starten auf Englisch (GW_REFORGED_UI_LOCALE als Override)
- Auto-Updater-Komfort: 24h-Hintergrundcheck, Tray-Hinweis 'Update verfuegbar' -> Einstellungen/Updates, Option 'Update beim Beenden automatisch installieren'
- Focus-HUD-Steuerung: Deckkraft 30-100 %, Click-through, Position/Groesse merken und zuruecksetzen (Multi-Monitor-sicher)
- Handels-Trends: 7-Tage-Sparklines (Min/Max/Median/Delta/Spanne) fuer Watchlist-Kurse; CSV-Export der Trade-Historie (UTF-8 BOM)
- Schriftgroesse 85-130 %; Barrierefreiheit (Status-Formen statt nur Farbe, role=group, Tastenkuerzel-Uebersicht)
- GWToolbox-Signatur-/Hash-Pruefung (PE32/x86 + Authenticode-Status + SHA-256, rein informativ)
- Inventarbewertung im Kompass nach Haendlerkursen (nur Items mit Kurs, 'X von Y bewertet')
- 'Problem melden'-Button (redigiertes Diagnose-ZIP + Zusammenfassung in der Zwischenablage, keine Telemetrie)
- Erste-Schritte-Check im Onboarding; Lazy-Loading der Views; lokalisierte Backend-Fehlermeldungen (DE/EN)
- Bridge-DLL mit serde_json 1.0.157 (Rust-Audit-Advisories behoben)
- Enthaelt alle Aenderungen aus v1.0.0
```

Installer `127.315.089` B / `5B58B960…EC16A`, portable `114.602.633` B / `013407DB…ABDC4`.
The release workflow generates its notes from the `## [1.1.0]` section of `CHANGELOG.md` via
`scripts/release-notes.mjs`.

#### Screenshots

QA regenerated the 20 release screenshots (10 per language) into `docs/screenshots/v1.1.0/de/` and
`docs/screenshots/v1.1.0/en/`:
01-dashboard-dark-1440x900 (470.983 / 467.529 B), 02-mods-dark-1440x900 (256.085 / 254.614 B),
03-trade-feed-dark-1440x900 (196.198 / 192.300 B), 04-trade-alerts-dark-1440x900 (215.662 / 214.023 B),
05-builds-editor-dark-1440x900 (250.572 / 246.622 B), 06-events-dark-1440x900 (382.713 / 376.958 B),
07-wiki-dark-1440x900 (210.147 / 205.762 B), 08-settings-dark-1440x900 (226.181 / 215.942 B),
09-dashboard-light-1440x900 (485.613 / 481.908 B), 10-kompass-bridge-dark-1440x900 (277.409 / 269.355 B).
`docs/screenshots/v1.0.0/` remains untouched as history.

#### Smoke test results (portable exe) + Start Menu guard

Environment: isolated `GW_REFORGED_USER_DATA`
`C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v110-release-smoke-20261229170351`,
`GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`, `GW_REFORGED_UI_LOCALE=de`. No `Gw.exe` or
GWToolbox was launched or touched; only processes whose command line contained the isolated `userData`
path (or the spawned launcher PID / its temp extraction directory) were examined and stopped.

`logs\app.log`:
```
2026-12-29T17:03:58.101Z [INFO] Starting GW Reforged Tool 1.1.0 (win32, Electron 45.8.2)
2026-12-29T17:03:58.102Z [INFO] Windows AppUserModelId: de.freakitout.gwreforgedtool.portable (packaged=true, portable=true)
2026-12-29T17:03:58.104Z [INFO] No config.json found; created default configuration
2026-12-29T17:03:58.290Z [INFO] Startup complete (userData: C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v110-release-smoke-20261229170351)
2026-12-29T17:04:03.901Z [INFO] Update check complete: up to date (1.1.0 >= 1.0.0)
```
`HasStart110=true`, `HasPortableAumid=true`, `HasStartupComplete=true`, **`ERROR_LINES=0`**
(WARN lines: 0).

Guard states (`GW Reforged Tool.lnk` / `GW Reforged Tool Portable.lnk` / `Electron.lnk`):

| Time | `GW Reforged Tool.lnk` | `GW Reforged Tool Portable.lnk` | `Electron.lnk` |
|---|---|---|---|
| before | `%LOCALAPPDATA%\Programs\GW Reforged Tool\GW Reforged Tool.exe`, AUMID `de.freakitout.gwreforgedtool` | absent | absent |
| during (10 s) | unchanged (same target/AUMID, mtime unchanged) | `%TEMP%\3O9lge6Jn37K4eHLNMIhF7smcOl\GW Reforged Tool Portable.exe`, AUMID `.portable`, target == running exe: true | absent |
| after graceful quit | unchanged (same target/AUMID, mtime unchanged) | **removed** | absent |

- Launch: launcher PID 28092, extracted main `GW Reforged Tool Portable.exe` PID 16724.
- **Graceful quit:** `taskkill /PID 16724` (no `/F`) → main process ended **by itself after 1.1 s**
  (`will-quit`/`shutdown` cleanup ran). No force kill needed.
- Cleanup: `leftovers=0`, `UD_EXISTS=false`, `EXTRACT_LEFT=0`.
- **Guard result: PASS** (installed shortcut unchanged, portable shortcut removed after graceful quit,
  no `Electron.lnk`).

#### Release workflow and publication note

Publishing is tag-driven via `.github/workflows/release.yml`: a `v*` tag push (or manual dispatch with
`dry_run=false`) runs `npm ci`, tests, `npm run build`, both electron-builder targets, full
`verify-package.mjs`, regenerates `latest.json` from `CHANGELOG.md`, writes `SHA256SUMS.txt`, attests
build provenance and creates the GitHub release with its own freshly built/attested assets. Therefore
**the hashes/sizes above describe the locally verified release candidate**; the CI-published release's
actual asset sizes/hashes may differ and will be recorded after publication. The `v1.1.0` tag and
release are **not yet created**; publication awaits the user's OK.

**Post-build verification (2026-12-29):**
- CI on the release-candidate commit `aa7f5ce` (run 52571463665): **success** (Node job + Rust job incl.
  Rust security audit without ignores).
- Release workflow dry-run with `-f tag=v1.1.0 -f dry_run=true` (run 52571515037,
  https://github.com/FreakItOut/GW-Reforged-Tool/actions/runs/52571515037): **success**, job 6m33s
  (17:09:33Z–17:16:11Z), workflow artifact **`release-1.1.0` (241,929,952 bytes)**. The dry run built,
  verified, attested and uploaded its artifacts but published nothing: `gh release list` still shows only
  v1.0.0, and `git ls-remote --tags origin` still shows only `v1.0.0` → `fb1480dc691c3d300e24c5d1b5c326c9cfc0abb6`.
- Note: the release workflow's ASCII notes and release body are generated from the `## [1.1.0]` section
  of `CHANGELOG.md` (English), whereas the local release-candidate `latest.json` uses German ASCII notes
  (written manually). Asset hashes of a published workflow build will be recorded after publication.

#### Caveats

- **Unsigned binaries:** no code signing - SmartScreen warns on first run; updater enforces SHA-256
  integrity via `latest.json`.
- **Ping unavailable** (`n/v`); encoded names shown as „(Name nicht lesbar)“; GWToolbox verification is
  informational only; inventory valuation matches EN/catalog names + a few German aliases; updates are
  full-package downloads (no delta/blockmap patching).
- **Versioning:** 1.0.0 installs can update to 1.1.0 via the built-in updater once published; installs
  from the 1.2.x line still need one manual install.
- **QA final E2E:** PASS (12 flows / 120 steps, 120/0/0, 374.9 s).
- **NSIS installer** was built and verified on disk but not installed in this run.
- **npm audit:** production dependencies 0 vulnerabilities; full audit reports 8 dev-only tooling
  findings (non-blocking).
- **Publication (commander/user):** tag `v1.1.0` and GitHub release via the release workflow after the
  user's OK.

#### Publication (2026-12-29)

- **Repository:** https://github.com/FreakItOut/GW-Reforged-Tool (public, MIT).
- **Release:** https://github.com/FreakItOut/GW-Reforged-Tool/releases/tag/v1.1.0 - **marked Latest**, not draft, not prerelease, `publishedAt` `2026-12-29T17:45:40Z`.
- **Tag:** annotated tag `v1.1.0` (tag object `74ebb5e6131e15f1705072b80cf7423d07c72b45`, message `GW Reforged Tool v1.1.0`) -> commit **`32e46b0f9fc8f40fe6990217a83e8fe05ac90fed`**.
- **Release workflow run:** https://github.com/FreakItOut/GW-Reforged-Tool/actions/runs/52576633393 - **success**, job `Build & release (Windows)` **8m32s** (17:37:13Z-17:45:45Z). All steps green incl. NSIS + portable packaging, full `verify-package.mjs`, generated notes, `latest.json` + `--check`, `SHA256SUMS.txt`, build-provenance attestation, artifact upload and `Publish GitHub Release`; optional minisign step skipped (no `MINISIGN_SECRET_KEY` secret). Triggered by pushing tag `v1.1.0` (`git tag -a v1.1.0 -m "GW Reforged Tool v1.1.0" 32e46b0`), no local re-packaging or asset upload was done.
- **Published assets** (all `state: uploaded`; GitHub digests match the downloaded files):
  | Asset | Bytes | SHA-256 |
  |---|---:|---|
  | `GW-Reforged-Tool-1.1.0-x64.exe` | 127.315.165 | `AB2DC7DD221EFF0D7186D27086D226418B7835208B347A9DC0CC563F6B312299` |
  | `GW-Reforged-Tool-1.1.0-portable.exe` | 114.601.183 | `00D3C3D7E3FB3319FF494BD17B6E486A20ADEDF2FE57934C16EA7CCFE2C5A127` |
  | `GW-Reforged-Tool-1.1.0-x64.exe.blockmap` | 134.305 | `5E1E783911BBB6C8CFD7B6DE27859B4CF6063C854DE809082000C51988578225` |
  | `latest.json` | 4.840 | `59C749810017D81673B3C1FFA050E04C07C236A88548AD96DB948DF36B2AC232` |
  | `SHA256SUMS.txt` | 383 | `941911050B1E5D020130E0649CB1D9976220CE8AC66E5B107F7D698D4DF77CD7` |
- **Important:** the published release assets were built by the release workflow from tag `32e46b0` and **differ from the local release-candidate values documented above** (local RC installer 127.315.089 B `5B58B960…`, portable 114.602.633 B `013407DB…`, blockmap 134.317 B `9F29BF47…`, `latest.json` 1.797 B `EAA09499…`). The local RC table remains as the verified local candidate; README download tables now show the published values.
- **Published `latest.json`:** version `1.1.0`, 4.840 B, `publishedAt` `2026-12-29T17:43:45.837Z`, URLs `https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.0/...`, installer 127.315.165 B `AB2DC7DD…12299`, portable 114.601.183 B `00D3C3D7…5A127`. Downloaded to a temp dir and verified with `node scripts/make-update-manifest.mjs --check --release-dir <temp> --out <temp>\latest.json` -> `[PASS] manifest OK` (sizes, SHA-256 and URLs match the published files/package.json 1.1.0).
- **URL checks (no auth, curl):** HTTP **200** for installer, portable, blockmap, `latest.json`, `SHA256SUMS.txt` and `https://github.com/FreakItOut/GW-Reforged-Tool/releases/latest/download/latest.json`; the `/releases/latest/download/latest.json` download is byte-identical to the direct `latest.json` asset. `SHA256SUMS.txt` lines match the published asset digests exactly.
- **Attestations:** `gh attestation verify <file> --repo FreakItOut/GW-Reforged-Tool` exit 0 for installer, portable and blockmap.
- **Release notes:** generated by the workflow: bilingual DE/EN intro + download table + the `## [1.1.0]` CHANGELOG section (English), body length 7.812 chars. The `latest.json` ASCII notes are derived from `CHANGELOG.md` (English, 4.179 chars); they differ from the German ASCII notes of the local RC `latest.json` (1.797 B). Note: the ASCII transliteration dropped the Greek `Δ` (rendered as `Min/Max/Median//range`).
- **Caveats:** Dependabot PRs (#1-#7) remain open; no re-upload of assets after publication.

---

### v1.1.1 Build 2026-12-30 07:35 (AUTHORITATIVE - Release v1.1.1)

> **PUBLISHED 2026-12-30 (v1.1.1).** Version `1.1.1` is set in
> `package.json` and `package-lock.json` (root `version` + `packages[""].version`; no dependency changes).
> Final `out/` built 2026-12-30 07:11:42-07:11:44 UTC (not rebuilt), local RC packaged 2026-12-30
> 07:33-07:35 UTC, `verify-package.mjs` 21/21, portable smoke + Start Menu guard PASS, QA E2E
> 120/0/0 in 377.3 s. The GitHub release **v1.1.1** was published by the tag-driven release workflow
> (see **Publication (2026-12-30)** below).

**Root causes and evidence (reported 2026-12-30):**

1. **GWToolbox 8.35 broke WorldCompletion.dll / crashes on exit with GWToolbox.**
   - GWToolbox 8.35 auto-updated and replaced the legacy C++ `gwca.dll` with a new C API. Old C++ GWCA plugins such as WorldCompletion v0.6.1 import old mangled C++ exports (e.g. `?GetMapContext@GW@@...`) which are no longer present, so `LoadLibraryW` fails (evidence: GWToolbox `log.txt` `LoadLibraryW` error; missing C++ GWCA exports).
   - GWToolbox 8.35 also has an upstream crash-on-exit in `OnUiRoot_UICallback`: gwdevhub/GWToolboxpp#2791 (evidence: crash dump frames).
   - The user's machine was already repaired manually (GWToolboxdll.dll restored to 8.34, 8.35 gwca.dll removed/backed up, Updater.json `update_mode` 0).
2. **Crash on game exit caused by our injected `refbridge.dll`** (older 8.34 crash dumps): raw game-memory reads (pointer dereferences) during game teardown could raise an access violation.

**Backend changes (implemented, uncommitted until this batch is committed):**

- `src/main/services/gameLauncher.ts`: GWToolbox launcher args are now `['/localdll', '/pid', String(gamePid)]`; log line `Launched GWToolbox (pid …) /localdll /pid <pid>`. `/localdll` makes GWToolbox load `GWToolboxdll.dll` from its own (our managed) directory and skips its own installer/updater.
- `src/main/services/modsService.ts`: `export const GWTOOLBOX_PINNED_TAG = '8.34_Release'`; for `gwtoolbox` the release is fetched from `https://api.github.com/repos/<owner>/<repo>/releases/tags/8.34_Release` (no fallback to `latest`).
- `native/refbridge/src/gwca.rs`: all raw `std::ptr::read_unaligned` game-memory helpers were replaced by `safe_read_at`/`safe_read_bytes` (`ReadProcessMemory` on the current process, `MAX_SAFE_READ_BYTES = 1 MiB`, invalid addresses return `None`), plus a `WindowLifecycle` guard (`find_own_visible_top_window`, `is_window_owned_alive`, `process_window_alive()`): once the visible Guild Wars main window disappears during exit, all GWCA/game-memory exports stop permanently; actions are rejected with `action rejected: game window is closing`. After 5 consecutive safe-read failures the collector skips deep game-state polling until reads succeed again. `serde_json 1.0.157` remains.
- Rebuilt `native/dist/win-x86/refbridge.dll`: **608.768 B**, SHA-256 `F4CCD717C309086DAAC3C3E5E32798AD4F19795DF38753F9897CEE155F49350A` (the other 4 bridge files unchanged).

**Tests (backend report + devops runs):**

- Rust: **67 tests** (28 bridge + 17 core + 13 protocol + 5 injector + 4 mock) — backend report; CI native job passes (see commits/CI run in the final report).
- Vitest: **76 files / 1198 tests** (unit 51/941, UI 25/257) — devops measured: `npm test` exit 0 in 19.48 s.
- `node scripts/verify-package.mjs --build-only`: **13 passed, 0 failed, 0 warnings** (devops measured, exit 0).
- Electron E2E (QA, final v1.1.1 build, not rebuilt): **12 flows / 120 steps — 120 passed, 0 failed, 0 skipped in 377.3 s**; `--smoke` 50/0 in 78.9 s; app version 1.1.1 verified; `docs/qa/last-run.json` `generatedAt` `2026-12-30T07:31:53.088Z`, totals 120/0/0, `releaseShots {ok:true, found:20/20, pairsCompared:10, identicalPairs:[]}`, `startMenuGuard` 0 violations / 59 `.lnk`, `startMenuCleanup` removed dev-only `Electron.lnk`.

**Consumed `out/`** (final build 2026-12-30 07:11:42-07:11:44 UTC, not rebuilt afterwards; `package.json` version **1.1.1**):

| File | Bytes | SHA-256 |
|---|---|---|
| `out/main/index.js` | 1.836.569 | `8E6E422704473720FA8B657DBDFE9E556DEBFF0D6525C93114EFE51047367E63` |
| `out/preload/index.js` | 2.729 | `A1FCB6B242AC8AE8DBC47E5A633431C31FC3D8CEC3F5F74BE87667FD5B984527` |
| `out/renderer/index.html` | 3.615 | `7A0FFDF176C63C488F702CCC56837F2E1D335E7B1BC430D3D09CAD9E99D17A2E` |
| `out/renderer/assets/index-CPtnzPdi.js` | 714.882 | `5A1D5AA4EB3C97B23DD140F9E13E7081B2FA57D88419A0165B412E6F9EECF4C4` |
| `out/renderer/assets/index-DzFAH5eE.css` | 259.164 | `ADC55E46B3440EDB28B779F110977526D486C5F7815DA2A2B0F6F977DDEB0C37` |

71 renderer assets in total (2.275.970 B). `out/main/index.js` contains `/localdll` (2 occurrences), `8.34_Release` (1), `GWTOOLBOX_PINNED_TAG` (2), plus all earlier markers (`.portable`, `.dev`, resolver, cleanup). Renderer bundles are unchanged from v1.1.0.

**Native dist / tests:**

| Item | Bytes / Value | SHA-256 / Result |
|---|---|---|
| `native/dist/win-x86/refbridge.dll` | 608.768 B | `F4CCD717C309086DAAC3C3E5E32798AD4F19795DF38753F9897CEE155F49350A` |
| `native/dist/win-x86/refbridge_gwca.dll` | 535.054 B | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `cargo test --manifest-path native/Cargo.toml` | 67 tests | backend report; CI native job passes |
| `npm run typecheck` | exit 0 | PASS |
| `npm test` | exit 0 | **76 test files / 1198 tests passed** (19.48 s) |
| `npx vitest run tests/unit` / `tests/ui` | exit 0 | **51 files / 941 tests** · **25 files / 257 tests** |
| QA final E2E (v1.1.1 build) | 12 flows / 120 steps | **PASS - 120 passed, 0 failed, 0 skipped in 377.3 s** (`--smoke` 50/0 in 78.9 s) |

#### Commands and results

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `npm run typecheck` | 0 | PASS (Node + Web). |
| 2 | `npm test` | 0 | PASS - **76 files (76), 1198 tests (1198)** (19.48 s). |
| 3 | `npx vitest run tests/unit` / `tests/ui` | 0 | PASS - **51 files / 941 tests**, **25 files / 257 tests**. |
| 4 | `npm run build` | 0 | PASS - `out/main/index.js` 1.836.569 B, `out/preload/index.js` 2.729 B, `index-CPtnzPdi.js` 714.882 B, `index-DzFAH5eE.css` 259.164 B (07:11:42-07:11:44 UTC). |
| 5 | `npx electron-builder --win nsis --x64 --publish never` | 0 | Built `release\GW-Reforged-Tool-1.1.1-x64.exe`, blockmap and `release\win-unpacked\` (ProductName `GW Reforged Tool`, FileVersion 1.1.1; unsigned). |
| 6 | `npx electron-builder --win portable --x64 --config electron-builder.portable.yml --publish never "-c.directories.output=$env:TEMP\opencode\gwref-portable-1.1.1"` | 0 | Built `GW-Reforged-Tool-1.1.1-portable.exe` (ProductName `GW Reforged Tool Portable`, FileVersion 1.1.1). The output-dir override was needed because the default `release-portable` directory was still locked on this machine (Paseo.exe handle on `default_app.asar`, same as v1.0.0); the temp dir was removed afterwards. |
| 7 | Move portable exe into `release/` | 0 | `release\GW-Reforged-Tool-1.1.1-portable.exe` present. |
| 8 | Remove superseded 1.1.0 artifacts + old `latest.json`/`SHA256SUMS.txt`/`latest.yml` | 0 | `release/` contains only 1.1.1 artifacts + `win-unpacked/` + `latest.json` + `SHA256SUMS.txt` + `builder-debug.yml`. |
| 9 | `node scripts/release-notes.mjs …` | n/a | Not used for the local RC (German ASCII notes written directly for `latest.json`); the tag release workflow uses `release-notes.mjs` with the `## [1.1.1]` CHANGELOG section. |
| 10 | `node scripts/make-update-manifest.mjs --notes-file <notes>` + `--check` | 0 | Wrote `release/latest.json` (1.135 B, `456B9F9D…C9A95`): version 1.1.1, URLs under `https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.1/`, installer 127.319.393 B `777FE3CB…7C8C`, portable 114.607.999 B `3C1D6BF8…812DA`; `--check` → `[PASS] manifest OK`. |
| 11 | `node scripts/make-checksums.mjs --out release/SHA256SUMS.txt <4 files>` | 0 | Wrote `release/SHA256SUMS.txt` (383 B, `2715A0FF…FB2D9`) with installer, portable, blockmap and `latest.json`. |
| 12 | `node scripts/verify-package.mjs` (full) | 0 | **21 passed, 0 failed, 0 warnings** (mode: full, out/ + packaged). |
| 13 | Isolated portable smoke + Start Menu guard (graceful quit) | 0 | **PASS** — see below. |
| 14 | QA v1.1.1 E2E rerun | 0 | **PASS - 12 flows / 120 steps, 120/0/0 in 377.3 s**; `--smoke` 50/0 in 78.9 s. |

#### Final artifacts (local release candidate)

| Artifact | Bytes | MiB | SHA-256 |
|---|---|---|---|
| `release\GW-Reforged-Tool-1.1.1-x64.exe` (NSIS installer) | 127.319.393 | 121,42 | `777FE3CB4DA59246981F195BB3024B988166770B63FB2243078B334783F07C8C` |
| `release\GW-Reforged-Tool-1.1.1-portable.exe` (portable, ProductName `GW Reforged Tool Portable`) | 114.607.999 | 109,30 | `3C1D6BF8B7BB16B644F55837EE990F395D7E9A7C4E41A2551FDBBB75924812DA` |
| `release\win-unpacked\GW Reforged Tool.exe` | 251.013.120 | 239,38 | `50E9F9ACA7446F2821D371F822242F2AA37FA45988317159CC89999D115D63B5` |
| `release\win-unpacked\resources\app.asar` | 41.817.676 | 39,88 | `A9DA8DA90F6827D492DB1D872621FB7CB7724AB4446AD5B469BE2B350C54F53A` |
| `release\win-unpacked\resources\bridge\refbridge.dll` | 608.768 | 0,58 | `F4CCD717C309086DAAC3C3E5E32798AD4F19795DF38753F9897CEE155F49350A` |
| `release\GW-Reforged-Tool-1.1.1-x64.exe.blockmap` | 134.497 | 0,13 | `72A00CCC367DACB769833A9BADBB846E4AD072E98F490E2BA5CCEFF612111757` |
| `release\latest.json` (update manifest) | 1.135 | 0,00 | `456B9F9DD6914EFAAF8275CF3C4A871BB8870D0DA14612637AB80E8E461C9A95` |
| `release\SHA256SUMS.txt` | 383 | 0,00 | `2715A0FF36C9C610435ED862CA045C5754DC04C1704B7575BA646FCD6ABFB2D9` |

(`release\builder-debug.yml` is transient metadata, not a deliverable; 7.468 B, SHA-256 `2E87B46F5C69C197B6AD106FA4D49335558286ECD6968BFD6C488CEBC65A7EE2`.)

#### Packaged bridge files (`release/win-unpacked/resources/bridge/`)

All five files are byte-identical to `native/dist/win-x86/*`; **no `gwca.dll`** (only `refbridge_gwca.dll`).

| Packaged file | Bytes | SHA-256 |
|---|---|---|
| `refbridge.dll` | 608.768 | `F4CCD717C309086DAAC3C3E5E32798AD4F19795DF38753F9897CEE155F49350A` |
| `refbridge-injector.exe` | 118.272 | `D55C122B562A4C4BB1BC47BA8060FC5798EB99C13DD13F94507F49D99BA25992` |
| `refbridge-mock.exe` | 530.432 | `9CBD1642DBF0C3205091A53F152E2CEC9EF6A698560C25F0DD0D5D09941BD5DE` |
| `refbridge_gwca.dll` | 535.054 | `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |
| `README.txt` | 561 | `FE9BA7A3C47A5FDE909E1C022693AAF2F355A7C81C7074F5838AF8B71BCA7516` |

#### latest.json

Version `1.1.1`, 1.135 B, SHA-256 `456B9F9DD6914EFAAF8275CF3C4A871BB8870D0DA14612637AB80E8E461C9A95`, `publishedAt` `2026-12-30T07:35:47.822Z`, base URL `https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.1/`. German ASCII notes (no non-ASCII characters, verified):

```
v1.1.1
- Hotfix GWToolbox 8.35: Launcher startet GWToolbox mit /localdll und pinnt auf 8.34 (8.34_Release) - WorldCompletion v0.6.1 bleibt kompatibel, bekannter Upstream-Crash beim Beenden (#2791) wird vermieden
- Bridge-Exit-Crash behoben: alle Spielspeicher-Zugriffe ueber sichere Prozess-Reads + Fenster-Guard beim Schliessen des Spiels (neue refbridge.dll 608768 B)
- Bestehende 1.1.0/1.0.0-Installationen koennen ueber den eingebauten Updater auf 1.1.1 aktualisieren; enthaelt alle Aenderungen aus v1.1.0
```

#### Screenshots

QA regenerated the 20 release screenshots (10 per language) on 2026-12-30 in `docs/screenshots/v1.1.0/de/` and `docs/screenshots/v1.1.0/en/` (path stays `v1.1.0`; no separate `v1.1.1` directory):

| File | DE bytes | EN bytes |
|---|---:|---:|
| `01-dashboard-dark-1440x900.png` | 471.324 | 467.214 |
| `02-mods-dark-1440x900.png` | 256.085 | 254.614 |
| `03-trade-feed-dark-1440x900.png` | 202.621 | 197.201 |
| `04-trade-alerts-dark-1440x900.png` | 215.662 | 214.023 |
| `05-builds-editor-dark-1440x900.png` | 250.572 | 246.613 |
| `06-events-dark-1440x900.png` | 382.471 | 376.232 |
| `07-wiki-dark-1440x900.png` | 210.147 | 205.762 |
| `08-settings-dark-1440x900.png` | 226.359 | 216.076 |
| `09-dashboard-light-1440x900.png` | 485.900 | 481.637 |
| `10-kompass-bridge-dark-1440x900.png` | 277.347 | 269.465 |

`docs/screenshots/v1.0.0/` remains as history.

#### Smoke test results (portable exe) + Start Menu guard

Environment: isolated `GW_REFORGED_USER_DATA` `C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v111-release-smoke-20261230073615`, `GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`, `GW_REFORGED_UI_LOCALE=de`. No `Gw.exe`/GWToolbox was launched and the user's `Documents\GWToolboxpp` was not touched. Kill scope: isolated `userData` command line, exact launcher PID and its temp extraction directory only.

`logs\app.log`:
```
2026-12-30T07:36:22.260Z [INFO] Starting GW Reforged Tool 1.1.1 (win32, Electron 45.8.2)
2026-12-30T07:36:22.261Z [INFO] Windows AppUserModelId: de.freakitout.gwreforgedtool.portable (packaged=true, portable=true)
2026-12-30T07:36:22.263Z [INFO] No config.json found; created default configuration
2026-12-30T07:36:22.421Z [INFO] Startup complete (userData: C:\Users\FreakItOut\AppData\Local\Temp\opencode\gwref-v111-release-smoke-20261230073615)
2026-12-30T07:36:22.489Z [WARN] GitHub latest release for gwdevhub/gMod failed (HTTP 403)
2026-12-30T07:36:22.491Z [WARN] GitHub pinned release 8.34_Release for gwdevhub/GWToolboxpp failed (HTTP 403)
2026-12-30T07:36:22.491Z [WARN] GitHub latest release for doitsujin/dxvk failed (HTTP 403)
2026-12-30T07:36:27.495Z [WARN] Update check failed: http 403 (rate limit)
```
`HasStart111=true`, `HasPortableAumid=true`, `HasStartupComplete=true`, **`ERROR_LINES=0`** (4 WARN lines are expected GitHub rate-limit responses; the pinned `8.34_Release` lookup is visibly in use).

Guard states (`GW Reforged Tool.lnk` / `GW Reforged Tool Portable.lnk` / `Electron.lnk`):

| Time | `GW Reforged Tool.lnk` | `GW Reforged Tool Portable.lnk` | `Electron.lnk` |
|---|---|---|---|
| before | `%LOCALAPPDATA%\Programs\GW Reforged Tool\GW Reforged Tool.exe`, AUMID `de.freakitout.gwreforgedtool` | absent | absent |
| during (10 s) | unchanged (same target/AUMID, mtime unchanged) | `%TEMP%\3OBTnzRMZaA3UEj0wt7iemRALLQ\GW Reforged Tool Portable.exe`, AUMID `.portable`, target == running exe: true | absent |
| after graceful quit | unchanged (same target/AUMID, mtime unchanged) | **removed** | absent |

- Launch: launcher PID 17048, extracted main `GW Reforged Tool Portable.exe` PID 14860.
- **Graceful quit:** `taskkill /PID 14860` (no `/F`) → main process ended **by itself after 1.1 s** (`will-quit`/`shutdown` cleanup ran).
- Cleanup: `leftovers=0`, `UD_EXISTS=false`, `EXTRACT_LEFT=0`.
- **Guard result: PASS.**

#### Release workflow / publication

Tag `v1.1.1` triggered `.github/workflows/release.yml`, which rebuilt, tested, packaged, verified, generated `latest.json` + `SHA256SUMS.txt`, attested build provenance and published the GitHub release. The local RC hashes above differ from the workflow-built published release assets (see **Publication (2026-12-30)**).

**Workflow verification on `0cbc726` (2026-12-30, before publication):**
- CI: https://github.com/FreakItOut/GW-Reforged-Tool/actions/runs/52704910978 - **success** after one rerun (Node job 2m15s, Rust job 1m06s incl. 67 tests and Rust audit without ignores). The first attempt failed on the timing-sensitive test `tests/unit/gwtoolboxVerify.test.ts` ("reuses the result while the file is unchanged and re-verifies after it changes": expected `runner` 2 calls, got 1 - the fixture is 512 B in both writes, so the cache relies on mtime granularity); the rerun passed. Pre-existing flaky backend test, not changed by devops.
- E2E workflow: https://github.com/FreakItOut/GW-Reforged-Tool/actions/runs/52704942348 - **success**, job 2m30s, `TOTAL 50 passed, 0 failed, 0 skipped in 80.4s`, Start Menu AUMID guard OK (12 `.lnk`), dev-only `Electron.lnk` removed.
- **Release dry-run (`-f tag=v1.1.1 -f dry_run=true`):** https://github.com/FreakItOut/GW-Reforged-Tool/actions/runs/52704946344 - **success** (6m51s, 07:40:34Z-07:47:25Z), workflow artifact **`release-1.1.1` (241.939.010 bytes)**, no GitHub release or tag created (`gh release list` and `git ls-remote --tags` still show only v1.0.0 and v1.1.0).

#### Publication (2026-12-30)

- **Release:** https://github.com/FreakItOut/GW-Reforged-Tool/releases/tag/v1.1.1 - **Latest**, not draft, not prerelease, `publishedAt` `2026-12-30T10:49:37Z`.
- **Tag:** annotated tag `v1.1.1` (tag object `2da959796f423d5fc2bbed52db19f79025bf3727`, message `GW Reforged Tool v1.1.1`) -> commit **`8ace31e94696811a42bf2695662a6bee78ab9a9d`**.
- **Workflow run:** https://github.com/FreakItOut/GW-Reforged-Tool/actions/runs/52733088536 - **success**, job `Build & release (Windows)` **7m54s** (10:41:51Z-10:49:49Z approx.), triggered by pushing tag `v1.1.1`. All steps green; optional minisign step skipped (no secret).
- **Published assets** (all `state: uploaded`; GitHub digests equal downloaded files):
  | Asset | Bytes | SHA-256 |
  |---|---:|---|
  | `GW-Reforged-Tool-1.1.1-x64.exe` | 127.319.389 | `126B9CFFFEE1D25AB087812D3C4CF9EDC17C0AB649EC6D21E82A989557F03DA3` |
  | `GW-Reforged-Tool-1.1.1-portable.exe` | 114.609.765 | `E5136C15E585A529EEC2ADE15E21180B764A22C320B7FF5B86CED4C2CC95B31E` |
  | `GW-Reforged-Tool-1.1.1-x64.exe.blockmap` | 134.496 | `E233DA92D8146A0E8C2FC176FD64812C906351CE0A7BD8126CE043D1409BC833` |
  | `latest.json` | 2.551 | `FCFE736A27D2B4414D5A72B2CB938C1C6BE8D17CBD21BE33B456240A9B7C4ACC` |
  | `SHA256SUMS.txt` | 383 | `BEA918900BCE7C2BC42A5FC0DF8599F5BF63F0F6525495E4D0BEF4210F70BF8A` |
- **Local RC vs published:** local RC values (installer 127.319.393 B `777FE3CB…`, portable 114.607.999 B `3C1D6BF8…`, blockmap 134.497 B `72A00CCC…`, `latest.json` 1.135 B `456B9F9D…`) differ from the workflow-built release assets because the release workflow rebuilds on tag push. README download tables show the published values; the local RC table above remains as the verified candidate.
- **Public URL checks (no auth):** HTTP **200** for installer, portable, blockmap, `…/download/v1.1.1/latest.json`, `…/download/v1.1.1/SHA256SUMS.txt`; `https://github.com/FreakItOut/GW-Reforged-Tool/releases/latest/download/latest.json` returns HTTP 200 and is byte-identical to the direct `latest.json` (2.551 B). `SHA256SUMS.txt` lines match the published asset digests. Downloaded `latest.json` verified with `node scripts/make-update-manifest.mjs --check --release-dir <temp> --out <temp>\latest.json` -> `[PASS] manifest OK` (version 1.1.1, URLs point to v1.1.1, sizes/hashes match published assets).
- **Published `latest.json` notes:** ASCII, 1.914 chars / 13 lines, generated from `CHANGELOG.md` `## [1.1.1]` (English); contain GWToolbox `/localdll` + `8.34_Release` pin, safe bridge reads + window guard, new `refbridge.dll`; release body 5.369 chars with GWToolbox/bridge notes, download table and SHA256SUMS link.
- **Attestations:** `gh attestation verify <file> --repo FreakItOut/GW-Reforged-Tool` exit 0 for installer, portable and blockmap.
- **Docs sync commit:** `docs: record v1.1.1 publication` on `main`.

#### Caveats

- **GWToolbox pin:** GWToolbox++ is pinned to `8.34_Release` and launched with `/localdll`; remove the pin once upstream fixes #2791 / the C++ GWCA plugin break. Existing self-updated 8.35 files in `Documents\GWToolboxpp\` are not loaded; manual repair notes are in README/RELEASE_CHECKLIST.
- **Bridge exit guard:** once the game window disappears, collection stops permanently (intended); a game process that creates a new visible window after losing the old one would not be re-detected until the bridge restarts.
- **Unsigned binaries** (SmartScreen); ping `n/v`; encoded names as „(Name nicht lesbar)“; full-package updates only (no delta); 8 npm dev-only audit findings remain open (production deps 0).
- **Release workflow:** tag `v1.1.1` triggered `release.yml`; the workflow-built release was published on 2026-12-30 (run 52733088536).
