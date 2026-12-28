# UI v1.1 — screenshots & browser QA (Updates, bridge character switch, inventory items, effect times)

Generated against the **browser demo bridge** (`npm run dev:renderer`, Vite on `:5174`, demo data only — never
shipped in Electron) with the cached Playwright Chromium, headless, device scale factor 1.

Regenerate everything and re-run the functional checks:

```powershell
npm run dev:renderer            # terminal 1 (http://localhost:5174)
node tests/ui/visual/qa-v11.mjs # terminal 2 → 71 checks, screenshots into this folder
# optional stage filters: node tests/ui/visual/qa-v11.mjs settings | kompass
```

## Settings → Updates (`updates-*`)

Demo state switch: `?demoUpdate=<mode>` (default `available`).

| State / variant | Files |
|---|---|
| Config card (version, auto-check, repo, manifest URL) | `updates-config-{dark-1440x900,dark-1280x800,dark-1120x720,light-1440x900,en-1280x800}.png` |
| Config validation + subtle save status | `updates-config-errors-dark-1440x900.png`, `updates-config-saved-dark-1440x900.png`, `updates-config-custom-feed-dark-1440x900.png` |
| `available` (v1.1.0, notes, installer asset) | `updates-available-{dark-1440x900,dark-1280x800,dark-1120x720,light-1440x900,en-1280x800}.png` |
| `downloading` (progress bar, % + bytes, check disabled) | `updates-downloading-{dark-1440x900,light-1440x900,en-1280x800}.png` |
| `downloaded` — installer runtime (canInstall, „Installer starten & App beenden“) | `updates-downloaded-{dark-1440x900,dark-1280x800,dark-1120x720,light-1440x900,en-1280x800}.png` |
| `downloaded` — portable runtime (canInstall, „Update installieren & neu starten“) | `updates-downloaded-portable-dark-1440x900.png` |
| `downloaded` — dev runtime (disabled, „In der Entwicklungsversion nicht installierbar“) | `updates-downloaded-dev-dark-1440x900.png` |
| `downloaded` — installer asset on portable runtime (manual hint) | `updates-downloaded-manual-installer-dark-1440x900.png` |
| `downloaded` — portable asset on installer runtime (manual hint) | `updates-downloaded-manual-portable-dark-1440x900.png` |
| Confirm dialog (installer vs. portable wording) | `updates-install-confirm-{dark-1440x900,light-1440x900,portable-dark-1440x900}.png` |
| `installing` (spinner, actions disabled) | `updates-installing-dark-1440x900.png` |
| `checking` (spinner + indeterminate bar) | `updates-checking-dark-1440x900.png` |
| `up_to_date` | `updates-up-to-date-dark-1440x900.png` |
| `idle` | `updates-idle-dark-1440x900.png` |
| `unsupported` (dev / unpackaged hint) | `updates-unsupported-dark-1440x900.png` |
| `error` — `no_release`, `network: …`, `checksum_mismatch` (+ affected package) | `updates-error-dark-1440x900.png`, `updates-error-network-dark-1440x900.png`, `updates-error-checksum-dark-1440x900.png`, `updates-error-light-1440x900.png` |
| Security hints (unsigned builds / SmartScreen, SHA-256, docs reference) | `updates-hints-dark-1440x900.png` |

## Kompass (`kompass-*`)

| Feature | Files |
|---|---|
| Bridge character roster with „Wechseln“ buttons + launcher hint | `kompass-switch-{dark-1440x900,dark-1280x800,dark-1120x720,light-1440x900,en-1280x800}.png` |
| Confirm dialog („Spiel wird beendet und mit … neu gestartet …“, auto-login hint) | `kompass-switch-confirm-{dark-1440x900,dark-1120x720,light-1440x900,en-1280x800}.png` |
| Busy spinner on the chosen row while `game:restartWithCharacter` runs | `kompass-switch-busy-dark-1440x900.png`, `kompass-switch-busy-running-en-1280x800.png` |
| Success toast + switched character | `kompass-switch-success-{dark-1440x900,en-1280x800}.png` |
| Inventory card with named items (first 8 + „Alle anzeigen (14)“) | `kompass-inventory-items-{dark-1440x900,dark-1280x800,dark-1120x720,light-1440x900}.png` |
| Inventory expanded (all 14, scrollable) | `kompass-inventory-expanded-dark-1440x900.png` |
| Entity effects with remaining seconds (`Watch Yourself! 2,4 s`, …) | `kompass-entities-effects-{dark-1440x900,dark-1280x800,light-1440x900}.png` |
| Native capability subset (`?demoCaps=native`): chat card renders, skillbar/social/metrics hidden | `kompass-native-chat-dark-1440x900.png` |

## Demo-only QA switches (browser preview)

| Param | Effect |
|---|---|
| `?demoUpdate=available` (default) | v1.1.0 available, installer asset, runtime kind `installer` |
| `?demoUpdate=downloading` / `downloaded` / `installing` | Frozen states for screenshots (progress 42 %, downloaded installer, installing) |
| `?demoUpdate=portable` / `dev` / `portable-installer` / `installer-portable` | Downloaded variants for install labels, disabled install and manual hints |
| `?demoUpdate=error` | `no_release`; retry #1 fails with a network error, retry #2 recovers to `available` |
| `?demoUpdate=error-download` | `checksum_mismatch` with the affected package shown |
| `?demoUpdate=up_to_date` / `idle` / `unsupported` | Remaining status states |
| `?demoInventory=off` | `inventoryItems: null` → named items block hidden |
| `?demoCaps=native` | v1.1 native bridge subset (10 caps incl. `chat`, without skillbar/social/metrics) |
| `?demoGame=running` / `?demoBridge=off` | Game already running / bridge disconnected |

Checks run by `qa-v11.mjs`: state labels/panels, action enable/disable rules, confirm dialog texts (DE/EN),
download progress, error mapping, config validation/save/reset, inventory preview/expand, effect remaining
times, native chat card, horizontal overflow at 1440×900, 1280×800 and 1120×720,
console/page errors.
