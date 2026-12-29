# Security Policy

## Supported versions

| Version | Supported |
|---|---|
| 1.0.x (latest 1.0.x) | ✅ |
| Older / internal pre-release builds (≤ 1.2.7, internal 1.0.1/1.0.2) | ❌ |

## Reporting a vulnerability

**Bitte keine Sicherheitslücken als öffentliches Issue melden.**
**Please do not report security vulnerabilities through public GitHub issues.**

Use GitHub's **private vulnerability reporting**:
https://github.com/FreakItOut/GW-Reforged-Tool/security/advisories/new
(the "Report a vulnerability" button on the repository's **Security** tab).

Please include:
- the affected version (Settings → About),
- a clear description and the impact,
- steps to reproduce or a proof of concept,
- any relevant (redacted) log excerpts.

The app's built-in diagnostics package (Settings → System → "Diagnose-Paket exportieren") is the best
way to share context: it excludes `secrets.json`, trade history and backups and redacts passwords, tokens,
webhooks and e-mail addresses. Still remove anything you consider sensitive before attaching it.

We aim to acknowledge reports as soon as possible (this is a hobby/fan project, so there is no strict SLA)
and will credit reporters if desired.

## Notes on the binaries (unsigniert / unsigned)

- Releases are **unsigned** (no code-signing certificate). Windows SmartScreen may show a warning on first
  start – this is expected.
- Verify the downloaded files against the release's `SHA256SUMS.txt` (and `latest.json`):
  ```powershell
  Get-FileHash release\GW-Reforged-Tool-1.0.0-x64.exe -Algorithm SHA256
  ```
- The auto-updater verifies downloads against the SHA-256 in `latest.json`. It only accepts HTTPS (except
  `http://localhost`/`http://127.0.0.1` for tests) and follows redirects with the same rule.
- Passwords and the Discord webhook are stored encrypted via Electron `safeStorage` (`secrets.json`) and
  never logged. The bridge only listens on `127.0.0.1` with token authentication; the token stays in the
  main process.

## Scope

**In scope:** the Electron application (`src/**`), the native bridge (`native/**`,
`refbridge.dll`, `refbridge-injector.exe`), the release/packaging scripts.

**Out of scope:** vulnerabilities in Guild Wars / Guild Wars Reforged or ArenaNet/NCSoft services,
GWToolbox++, gMod, DXVK, ReShade, DSOAL, GitHub-hosted trade feeds (Kamadan/Ascalon), or the response
time of free/hobby development.

Never include passwords, tokens, webhooks or other secrets in a report or issue.
