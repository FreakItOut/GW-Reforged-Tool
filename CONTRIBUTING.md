# Mitwirken / Contributing

Danke für dein Interesse an **GW Reforged Tool**! / Thanks for your interest in **GW Reforged Tool**!

Dies ist ein deutschsprachiges Fan-Projekt mit vollständiger englischer Übersetzung.
This is a German-first fan project with a complete English translation.
Beiträge, Issues und Pull Requests sind in **Deutsch oder Englisch** willkommen.
Contributions, issues and pull requests are welcome in **German or English**.

## Voraussetzungen / Prerequisites

- Windows 10/11 x64 (building and packaging is supported on Windows only)
- Node.js ≥ 22 (package.json `engines.node: ">=22"`; Node 22 LTS is used in CI)
- Optional for native bridge work: Rust 1.100+ with the `i686-pc-windows-msvc` target
  (`rustup target add i686-pc-windows-msvc`)

## Erste Schritte / Getting started

```powershell
npm ci
npm run dev              # Electron app with HMR
npm run dev:renderer    # renderer only in the browser (demo bridge, http://localhost:5174)
npm run typecheck       # tsc for node + web
npm test                 # Vitest (unit + UI)
npm run build           # typecheck + electron-vite build → out/
```

Wichtige Befehle / Useful commands:

```powershell
npm run test:e2e                          # Playwright Electron E2E suite (requires `npm run build` and QA harness)
npm run package                           # electron-builder --dir → release/win-unpacked
npm run dist                              # NSIS installer + portable
node scripts/verify-package.mjs           # verify out/ and release/win-unpacked
node scripts/make-update-manifest.mjs     # release/latest.json from release/ artifacts
node scripts/make-checksums.mjs --dir release   # release/SHA256SUMS.txt
cargo test --manifest-path native/Cargo.toml    # Rust tests (63)
node scripts/build-bridge.mjs             # native bridge DLL + injector + mock → native/dist/win-x86/
```

Test-Selektoren / Test selectors: `npx vitest run tests/unit`, `npx vitest run tests/ui`,
`npx vitest run tests/e2e` (see `tests/e2e/run-all.mjs`).

Nützliche Umgebungsvariablen / Useful environment variables:
`GW_REFORGED_USER_DATA`, `GW_REFORGED_DISABLE_EXTERNAL=1`, `GW_REFORGED_NO_HUD=1`,
`GW_REFORGED_GWTOOLBOX_PROFILE`, `GW_REFORGED_BRIDGE_DIR`, `GW_REFORGED_BRIDGE_BIN_DIR`,
`GW_REFORGED_DISABLE_BRIDGE=1`.

## Architektur & Dokumentation / Architecture & documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) – process model, services, persistence
- [`docs/IPC_CONTRACT.md`](docs/IPC_CONTRACT.md) – normative IPC contract
- [`docs/BRIDGE_SPEC.md`](docs/BRIDGE_SPEC.md) – ReforgedBridge protocol
- [`native/README.md`](native/README.md) – Rust bridge internals + live test checklist
- [`docs/DESIGN_SYSTEM.md`](docs/DESIGN_SYSTEM.md) – "Obsidian & Aurum" design system
- [`docs/RELEASE_CHECKLIST.md`](docs/RELEASE_CHECKLIST.md) – manual release checks
- [`docs/DEVOPS.md`](docs/DEVOPS.md) – build/package/release process
- [`docs/THIRD_PARTY_NOTICES.md`](docs/THIRD_PARTY_NOTICES.md) – credits & licenses

## Stil / Style

- TypeScript strict; keep shared domain logic pure and unit-tested (`src/shared/domain/**`).
- Renderer strings go through i18n (`src/renderer/src/i18n/de.ts` and `en.ts`) — German is the default,
  English must be mirrored.
- Main process owns all network/file access; IPC channels are allow-listed in preload and main.
- No secrets in config, logs, snapshots, error messages or tests.
- UI changes should keep the design tokens in `src/renderer/src/styles/tokens.css`; avoid hardcoded colors.
- The former external live-API provider was removed in v1.0.0; do not reintroduce its name or code.

## Tests vor dem Pull Request / Tests before a pull request

- `npm run typecheck`
- `npm test` (all Vitest unit + UI tests)
- `cargo test --manifest-path native/Cargo.toml` if `native/**` changed
- `npm run build` if main/preload/renderer changed
- `node scripts/verify-package.mjs --build-only`

## Pull Requests

- Beschreibe kurz, was geändert wurde und warum (DE oder EN).
  Describe briefly what changed and why (DE or EN).
- Halte Pull Requests klein und fokussiert; ein Feature/Fix pro PR.
  Keep pull requests small and focused; one feature/fix per PR.
- Verlinke passende Issues und füge Screenshots bei UI-Änderungen hinzu.
  Link related issues and add screenshots for UI changes.
- Commite keine Build-Artefakte (`out/`, `release/`, `release-portable/`, `native/target/`,
  `node_modules/`).

## Lizenz / License

Mit dem Einreichen eines Pull Requests erklärst du dich damit einverstanden, dass dein Beitrag unter der
**MIT-Lizenz** dieses Projekts veröffentlicht wird.
By submitting a pull request you agree that your contribution is licensed under this project's **MIT License**.

GW Reforged Tool ist ein Fan-Projekt und steht in keiner Verbindung zu ArenaNet oder NCSoft.
GW Reforged Tool is a fan project and is not affiliated with ArenaNet or NCSoft.
