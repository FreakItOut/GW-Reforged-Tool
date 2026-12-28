# Team Ownership & Working Agreement (this build round)

**Commander (main session)** owns requirements, contracts, docs, root config, review, dispatch, reporting.
**No role edits another role's files.** Report contract gaps to the commander immediately instead of
breaking the contract.

| Path | Owner | Notes |
|---|---|---|
| `docs/*.md` (specs, contracts, reports index) | commander | roles write only their own report files |
| `docs/reference/**` | commander | read-only research copies |
| `src/shared/contracts.ts`, `src/shared/data/**` | commander (backend may extend additively) | never break existing types |
| `src/shared/domain/**`, `src/shared/*.ts` (non-contract) | backend | pure TS, unit-tested |
| `src/main/**` | backend | Electron main services |
| `src/preload/**` | backend | contextBridge `window.gw` |
| `src/renderer/**` | frontend | React app |
| `tests/unit/**`, `tests/integration/**` | backend (QA may add) | Vitest |
| `tests/ui/**` | frontend (QA may add) | jsdom + Testing Library |
| `tests/e2e/**`, `docs/qa/**`, `docs/screenshots/**` | QA | Playwright Electron, acceptance screenshots |
| `scripts/**` (except `scripts/postinstall.js` initially), `resources/**` icons, CI | devops | packaging, icons, release |
| `native/refbridge-core/**`, `native/refbridge/**`, `native/refbridge-injector/**`, `native/refbridge-mock/**`, `scripts/build-bridge.mjs`, `native/dist/**` | backend | ReforgedBridge native artifacts |
| `native/vendor/**`, `docs/BRIDGE_SPEC.md` | commander | vendored GWCA binary + spec |
| `docs/reviews/**` | reviewer | read-only findings |

Rules:
- Never modify the real game install (`E:\GUILD WARS`) from code, tests or scripts. Tests use temp dirs.
- Never install/upgrade npm dependencies without commander; package.json is frozen for this round.
- No manual edits to `package-lock.json`; `npm install` was already run by commander.
- Both agents must run `npm run typecheck` and their tests before reporting done. Frontend also runs
  `npm run build` (requires backend main/preload to exist) or, until then, `vite build`/screenshots via
  the demo bridge. If a blocking dependency on the other side exists, report it and continue with what
  is possible; never stub files owned by the other side.
- Keep the app honest: no fake/mock data in the real Electron path. Demo data is allowed only in the
  browser preview bridge guarded by `import.meta.env.DEV` / absence of `window.gw`, and must never be
  used in E2E or Electron.
- Line endings: LF. Encoding: UTF-8 (no BOM).
- Communication: concise report to commander at completion: files added/changed, commands run + results,
  known limitations, anything the other side must know.
