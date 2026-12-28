# Visual QA helpers (browser demo bridge)

These scripts drive the renderer in the Vite browser preview (`npm run dev:renderer`, port 5174)
against the demo bridge in `src/renderer/src/lib/demoBridge.ts`. They are developer/QA helpers only —
they are not part of the test suite (`*.test.ts`) and never run inside Electron.

Prerequisites:

- `npm run dev:renderer` running on `http://localhost:5174`
- Playwright Chromium available (paths are pinned at the top of each script; adjust `EXE`/`URL` if needed)

Scripts:

- `node tests/ui/visual/qa-shots.mjs dark|light|sizes|en|hud` — screenshots into `docs/screenshots/ui/`
  and horizontal-overflow measurements for the main views.
- `node tests/ui/visual/qa-flow.mjs` — end-to-end UI smoke flow in the demo (launch/stop, mod install,
  apply loadout + proxy swap, trade pause/resume, alert CRUD + regex validation, build import/save/
  duplicate/delete, skill picker, HUD toggle + character switch, wiki search, i18n/density/test
  notification, mark-all-read, command palette, onboarding).
- `node tests/ui/visual/qa-scroll.mjs` — below-the-fold screenshots (sessions, TPF/backups, party,
  quests, inventory, logs, ...).
- `node tests/ui/visual/qa-prod-fatal.mjs` — serves `out/renderer` without `window.gw` and verifies the
  production fatal screen (no demo data leaks into production).
- `node tests/ui/visual/qa-v11.mjs [all|settings|kompass]` — v1.1 visual + light functional QA into
  `docs/screenshots/ui-v11/`: Settings → Updates in every `UpdateStatus` state (driven by `?demoUpdate=…`),
  confirm/busy/toast flow of the bridge character switch, named inventory items, effect remaining times
  and the native chat capability. Demo QA switches are documented in
  `docs/screenshots/ui-v11/README.md`.
