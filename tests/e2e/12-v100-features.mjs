// Flow 12 — v1.1.0 feature acceptance (real Electron + real backend, seeded temp fixtures only):
// System section (app:systemCheck 9 groups, auto-minimize persistence, Diagnose-Paket button),
// character auto-login saved names, mods game-dir-changed callouts + backup folder badges/disabled
// restore, GWToolbox plugins card (toggle, World Completion validation + save, unavailable state),
// trade price alarms (QuotesTab create/toggle/delete + config validation + trade:quoteAlert handling),
// unreadable-name placeholders and ping n/v (renderer snapshot handling).
//
// All selectors/labels are aligned with the finished v1.1.0 renderer (Phase 2 i18n keys
// settings.system.*, trade.quoteAlerts.*, mods.gwtoolbox.*, game.login.saved*). Never click
// native-dialog buttons, Gw.exe actions or "Loadout anwenden"/"Wiederherstellen".
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  launchApp,
  closeApp,
  waitReady,
  dismissOnboardingIfPresent,
  navTo,
  settingsSection,
  rpc,
  createLogger,
  readConfig,
  until,
  sleep,
  assert,
} from './lib/harness.mjs';

const SEED_TRADER_KEY = '0a009224d00a01';
const SEED_TRADER_NAME = 'Vial of Dye [Black]';

const SYSTEM_GROUPS = ['app', 'system', 'gpu', 'storage', 'game', 'mods', 'bridge', 'gwtoolbox', 'trade'];
const ALL_CAPS = ['state', 'character-select', 'build', 'party', 'inventory', 'entities', 'target', 'skillbar', 'events', 'chat', 'social', 'metrics', 'actions'];
const DIAGNOSTIC_IDS = ['game-install', 'game-executable', 'encryption', 'trade-kamadan', 'trade-ascalon', 'refbridge', 'mods-state', 'config-writable', 'autostart'];

async function writeJson(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(value, null, 2), 'utf8');
}
async function readJson(file) {
  return JSON.parse(await fsp.readFile(file, 'utf8'));
}

/** Deliver a main → renderer `gw:event:<name>` event (same channel the app's broadcast() uses). */
async function sendMainEvent(ctx, eventName, payload) {
  await ctx.electronApp.evaluate(
    ({ BrowserWindow }, { eventName: name, payload: data }) => {
      for (const w of BrowserWindow.getAllWindows()) {
        try {
          if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send(`gw:event:${name}`, data);
        } catch {
          /* ignore closed windows */
        }
      }
    },
    { eventName, payload },
  );
}

function makeSyntheticSnapshot(nowIso) {
  return {
    status: {
      state: 'connected',
      baseUrl: 'http://127.0.0.1:5999',
      port: 5999,
      pid: 4242,
      protocol: 1,
      bridgeVersion: '1.0.0',
      gwcaVersion: '4.13.1',
      capabilities: ALL_CAPS,
      lastCheckedAt: nowIso,
      error: null,
    },
    health: { processId: 4242, protocol: 1, bridgeVersion: '1.0.0', gwcaVersion: '4.13.1', capabilities: ALL_CAPS, startedAt: nowIso },
    login: { email: 'qa@example.com', characterName: 'QA Tester' },
    currentCharacter: { uuid: 'qa-uuid-1', name: 'QA Tester', primary: 1, secondary: 3, campaign: 'Prophecies', mapId: 140, level: 20, pvp: false },
    characters: [{ uuid: 'qa-uuid-1', name: 'QA Tester', primary: 1, secondary: 3, campaign: 'Prophecies', mapId: 140, level: 20, pvp: false }],
    playerState: {
      currentExperience: 1000,
      level: 20,
      currentLuxon: 0,
      currentKurzick: 0,
      currentImperial: 0,
      currentBalthazar: 0,
      maxLuxon: 10000,
      maxKurzick: 10000,
      maxImperial: 10000,
      maxBalthazar: 10000,
      totalLuxon: 0,
      totalKurzick: 0,
      totalImperial: 0,
      totalBalthazar: 0,
      currentHp: 500,
      maxHp: 600,
      currentEnergy: 30,
      maxEnergy: 42,
      primaryProfession: 1,
      secondaryProfession: 3,
      posX: 0,
      posY: 0,
    },
    info: null,
    instance: {
      mapId: 140,
      districtNumber: 1,
      foesKilled: 0,
      foesToKill: 0,
      type: 'Explorable',
      districtRegion: 'Europe',
      language: 'German',
      campaign: 'Prophecies',
      continent: 'Tyria',
      region: 'Kryta',
      difficulty: 'Normal',
    },
    title: null,
    buildContext: null,
    questLog: null,
    party: null,
    inventory: { bagCount: 1, itemCount: 1, bags: [{ type: 'Inventory', itemCount: 1 }] },
    inventoryItems: [{ name: null, quantity: 3 }],
    entities: {
      targetId: null,
      entities: [
        { id: 77, type: 'gadget', name: null, primary: null, secondary: null, level: null, hp: null, maxHp: null, x: 10, y: 20, distance: 42, alive: true, effects: [] },
      ],
      totalCount: 1,
      range: 1500,
      updatedAt: nowIso,
    },
    skillbar: { slots: [], updatedAt: nowIso },
    events: [],
    chat: [],
    social: null,
    metrics: { pingMs: null, gameThreadHz: 60, uptimeSeconds: 12, updatedAt: nowIso },
    updatedAt: nowIso,
  };
}

export async function run() {
  const log = createLogger('12-v100-features');
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'gwrt-e2e-v100-'));
  const userData = path.join(tempRoot, 'userData');
  const fakeGameDir = path.join(tempRoot, 'fake-game');
  const fakeGameExe = path.join(fakeGameDir, 'Gw.exe');
  const profileDir = path.join(tempRoot, 'gwtoolbox-profile');
  const pluginsJsonPath = path.join(profileDir, 'configs', 'default', 'modules', 'Plugins.json');
  const wcJsonPath = path.join(profileDir, 'plugins', 'World Completion.json');
  const worldCompletionFile = wcJsonPath;
  await fsp.mkdir(userData, { recursive: true });

  // ── Fixtures (all inside the temp root; never touches real game/profile) ──
  await fsp.mkdir(fakeGameDir, { recursive: true });
  await fsp.writeFile(fakeGameExe, Buffer.from('MZ-qa-fake-game-exe'), 'utf8');

  // GWToolbox profile fixture
  await fsp.mkdir(path.join(profileDir, 'plugins'), { recursive: true });
  await fsp.writeFile(path.join(profileDir, 'plugins', 'GWToolbox.dll'), Buffer.from('qa-dll-1'));
  await fsp.writeFile(path.join(profileDir, 'plugins', 'World Completion.dll'), Buffer.from('qa-dll-2'));
  await fsp.writeFile(path.join(profileDir, 'plugins', 'Inventory.dll'), Buffer.from('qa-dll-3'));
  await writeJson(pluginsJsonPath, { enabled_plugins: ['GWToolbox', 'World Completion'], qa_keep: 'keep-me' });
  await writeJson(wcJsonPath, {
    'World Completion': { optimization_quality: 1, randomized_restarts: 12, relaxation_passes: 8, qa_custom: true },
    qa_keep_top: 'keep-top',
  });

  // Config fixture: fake game install (deterministic gameDir), onboarding done, watched quote key (trend row)
  await writeJson(path.join(userData, 'config.json'), {
    version: 1,
    locale: 'de',
    game: { executablePath: fakeGameExe },
    trade: { quoteWatchlist: [SEED_TRADER_KEY] },
    window: { onboardingDone: true, lastView: 'dashboard' },
  });

  // Mods state fixture: last loadout was applied to a DIFFERENT folder → game-dir-changed
  await writeJson(path.join(userData, 'state.json'), {
    version: 1,
    eventNotifications: {},
    mods: {
      enabled: {},
      tpfMods: [],
      appliedAt: '2026-12-02T10:00:00.000Z',
      needsApply: false,
      appliedGameDir: 'C:\\GWRT-Applied-Game',
      appliedHashes: {},
      modlistHash: null,
      appliedHistory: {},
    },
  });

  // Backup fixtures: one from another folder (mismatch → badge + disabled restore), one from the current folder
  await writeJson(path.join(userData, 'backups', 'mods', 'qa-old-dir', 'manifest.json'), {
    id: 'qa-old-dir',
    createdAt: '2026-12-01T10:00:00.000Z',
    files: ['d3d9.dll', 'dsound.dll'],
    existed: { 'd3d9.dll': false, 'dsound.dll': false },
    gameDir: 'C:\\GWRT-Other-Game',
  });
  await writeJson(path.join(userData, 'backups', 'mods', 'qa-current-dir', 'manifest.json'), {
    id: 'qa-current-dir',
    createdAt: '2026-12-02T10:00:00.000Z',
    files: ['d3d9.dll'],
    existed: { 'd3d9.dll': false },
    gameDir: fakeGameDir,
  });

  // GWToolbox++ installed tool fixture (verification badge: dummy non-PE exe → signatureStatus "unknown", SHA-256 prefix)
  await writeJson(path.join(userData, 'tools', 'gwtoolbox', 'version.json'), { version: '8.34', installedAt: '2026-12-01T10:00:00.000Z' });
  await fsp.writeFile(path.join(userData, 'tools', 'gwtoolbox', 'GWToolbox.exe'), Buffer.from('MZ-qa-gwtoolbox-exe-not-a-valid-pe32-file'), 'utf8');

  // Price history fixture: 3 samples across the last 3 days for the watched trader key (15-min throttle / 14-day retention)
  const nowMs = Date.now();
  const DAY_MS = 24 * 60 * 60 * 1000;
  const historySamples = [
    { t: nowMs - 3 * DAY_MS, prices: { [SEED_TRADER_KEY]: 4000 } },
    { t: nowMs - 2 * DAY_MS, prices: { [SEED_TRADER_KEY]: 4200 } },
    { t: nowMs - 1 * DAY_MS, prices: { [SEED_TRADER_KEY]: 4400 } },
  ];
  await fsp.writeFile(path.join(userData, 'price-history.jsonl'), historySamples.map((s) => JSON.stringify(s)).join('\n') + '\n', 'utf8');

  // Trader quotes cache fixture (guarantees QuotesTab rows even offline)
  await writeJson(path.join(userData, 'trader-quotes-cache.json'), {
    updatedAt: '2026-12-28T10:00:00.000Z',
    entries: [
      { key: SEED_TRADER_KEY, name: SEED_TRADER_NAME, group: 'dye', buy: 4000, sell: 4500, updatedAt: Date.now() - 60_000 },
      { key: '0a009224d00c01', name: 'Vial of Dye [White]', group: 'dye', buy: 9000, sell: 9500, updatedAt: Date.now() - 60_000 },
    ],
  });

  let ctx = null;
  try {
    ctx = await launchApp({
      userData,
      base: tempRoot,
      tag: 'v100',
      noHud: true,
      env: { GW_REFORGED_GWTOOLBOX_PROFILE: profileDir },
    });
    let page = ctx.page;
    await waitReady(page);
    await dismissOnboardingIfPresent(page);

    // ── 1) System section: systemCheck groups, auto-minimize toggle, Diagnose-Paket ──
    await log.step('Settings → System: app:systemCheck 9 groups rendered (app,system,gpu,storage,game,mods,bridge,gwtoolbox,trade); diagnostics 9 checks; auto-minimize persists; Diagnose-Paket button enabled (not clicked)', async () => {
      await navTo(page, 'settings');
      await settingsSection(page, 'System');
      const content = page.locator('.settings-content');
      await content.waitFor({ state: 'visible', timeout: 5000 });
      const diag = await rpc(page, 'app:diagnostics');
      assert.deepEqual(diag.checks.map((c) => c.id), DIAGNOSTIC_IDS, 'diagnostics must report exactly the 9 v1.1.0 checks');
      await page.waitForFunction(() => document.querySelectorAll('.settings-content .system-check-group').length === 9, null, { timeout: 10000 });
      const report = await rpc(page, 'app:systemCheck');
      assert.deepEqual(report.groups.map((g) => g.id), SYSTEM_GROUPS, `systemCheck group ids: ${report.groups.map((g) => g.id).join(',')}`);
      const flatChecks = report.groups.flatMap((g) => g.checks);
      for (const g of report.groups) {
        assert.ok(g.title && g.checks.length > 0, `group ${g.id} empty`);
        for (const c of g.checks) assert.ok(['ok', 'warn', 'error', 'info'].includes(c.status), `bad status ${c.status}`);
      }
      const dom = await content.locator('.system-check-group').evaluateAll((els) =>
        els.map((sec) => ({
          title: (sec.querySelector('.system-check-group-head .eyebrow')?.textContent ?? '').trim(),
          rows: [...sec.querySelectorAll('.system-check-row')].map((row) => ({
            label: (row.querySelector('.system-check-label')?.textContent ?? '').trim(),
            value: (row.querySelector('.system-check-value')?.textContent ?? '').trim(),
            status: (row.className.match(/\bis-(\w+)\b/) ?? [])[1] ?? '',
          })),
        })),
      );
      assert.deepEqual(dom.map((g) => g.title), report.groups.map((g) => g.title), 'rendered System groups must equal app:systemCheck');
      for (let i = 0; i < report.groups.length; i++) {
        assert.equal(dom[i].rows.length, report.groups[i].checks.length, `group ${report.groups[i].id} row count mismatch`);
        // Labels/order are stable; volatile values (free memory/disk) may tick between UI run and RPC call.
        assert.deepEqual(dom[i].rows.map((r) => r.label), report.groups[i].checks.map((c) => c.label), `group ${report.groups[i].id} labels mismatch`);
        for (const row of dom[i].rows) {
          assert.ok(row.value.length > 0, `group ${report.groups[i].id} row "${row.label}" empty value`);
          assert.ok(['ok', 'warn', 'error', 'info'].includes(row.status), `group ${report.groups[i].id} invalid status "${row.status}"`);
        }
      }
      assert.equal(dom.reduce((n, g) => n + g.rows.length, 0), flatChecks.length, 'rendered check rows must equal report checks');
      // Rerun button: label is „System prüfen“ before first report and „Erneut prüfen“ afterwards
      const checkBtn = content.locator('button').filter({ hasText: /System prüfen|Erneut prüfen/i }).first();
      assert.equal(await checkBtn.count(), 1, '„System prüfen“/„Erneut prüfen“ button missing in System section');
      assert.equal(await checkBtn.isDisabled(), false);
      await checkBtn.click();
      await until(async () => !(await checkBtn.isDisabled()) && (await content.locator('.system-check-group').count()) === 9, {
        timeout: 10000,
        interval: 200,
        label: 'systemCheck rerun finished',
      });
      const appVersionRow = dom.find((g) => g.title === 'App')?.rows.find((r) => r.label === 'App version');
      assert.equal(appVersionRow?.value, '1.1.0', `App version check row expected 1.1.0, got ${JSON.stringify(appVersionRow)}`);
      // Auto-minimize toggle (exact aria-label "Tool beim Spielstart minimieren")
      const toggle = content.locator('button[role="switch"][aria-label="Tool beim Spielstart minimieren"]');
      assert.equal(await toggle.count(), 1, 'auto-minimize toggle missing in System section');
      assert.equal(await toggle.getAttribute('aria-checked'), 'false');
      await toggle.click();
      await until(async () => readConfig(userData).window.autoMinimizeOnGameStart === true, { timeout: 5000, label: 'window.autoMinimizeOnGameStart persisted true' });
      await until(async () => (await toggle.getAttribute('aria-checked')) === 'true', { timeout: 4000, label: 'auto-minimize toggle checked' });
      // leave true for the relaunch persistence check below
      // Diagnose-Paket exportieren: present + enabled; NEVER clicked (native save dialog)
      const exportBtn = content.locator('.settings-button-row button').filter({ hasText: /Diagnose-Paket exportieren/i });
      await exportBtn.waitFor({ state: 'visible', timeout: 4000 });
      assert.equal(await exportBtn.count(), 1);
      assert.equal(await exportBtn.isDisabled(), false, 'Diagnose-Paket button should be enabled');
      return `groups [${report.groups.map((g) => g.id).join(', ')}] / ${flatChecks.length} DOM rows match app:systemCheck; App version 1.1.0; rerun ok; auto-minimize=true persisted in config.window; Diagnose-Paket button enabled (not clicked)`;
    });
    // ── 2) Character auto-login saved names ──
    await log.step('GameView AutoLoginCard: saved character names chips/combobox persist via config:update, select + remove work', async () => {
      await navTo(page, 'game');
      await page.locator('#game-character').waitFor({ state: 'visible', timeout: 6000 });
      assert.equal(await page.locator('.game-saved-chip').count(), 0, 'fresh profile should have no saved character chips');
      assert.equal(await page.locator('.game-saved-empty').count(), 1, 'empty hint missing for saved characters');
      const charInput = page.locator('#game-character');
      await charInput.fill('QA Hero');
      await charInput.press('Enter');
      await until(
        () => {
          const g = readConfig(userData).game;
          return g.characterName === 'QA Hero' && (g.savedCharacterNames ?? []).includes('QA Hero');
        },
        { timeout: 5000, label: 'saved character QA Hero persisted' },
      );
      await charInput.fill('QA Alt');
      await charInput.press('Enter');
      await until(() => (readConfig(userData).game.savedCharacterNames ?? []).length === 2, { timeout: 5000, label: 'second saved character persisted' });
      assert.deepEqual(readConfig(userData).game.savedCharacterNames, ['QA Hero', 'QA Alt']);
      // chips + combobox datalist
      const chips = (await page.locator('.game-saved-chip .game-saved-use').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(chips, ['QA Hero', 'QA Alt']);
      const options = await page.locator('#game-character-suggestions option').evaluateAll((els) => els.map((e) => e.getAttribute('value')));
      for (const n of ['QA Hero', 'QA Alt']) assert.ok(options.includes(n), `datalist option "${n}" missing (${options.join(', ')})`);
      // select chip → characterName switches
      await page.locator('.game-saved-chip .game-saved-use').filter({ hasText: 'QA Hero' }).click();
      await until(() => readConfig(userData).game.characterName === 'QA Hero', { timeout: 5000, label: 'chip click sets characterName=QA Hero' });
      // remove chip → savedCharacterNames updated
      const altChip = page.locator('.game-saved-chip').filter({ hasText: 'QA Alt' }).first();
      await altChip.locator('.game-saved-remove').click();
      await until(() => {
        const list = readConfig(userData).game.savedCharacterNames ?? [];
        return list.length === 1 && list[0] === 'QA Hero';
      }, { timeout: 5000, label: 'saved character QA Alt removed' });
      assert.equal(await page.locator('.game-saved-chip').count(), 1);
      // Add a third via RPC (case-insensitive dedupe check on save path)
      const cfgDup = await rpc(page, 'config:update', { game: { savedCharacterNames: ['QA Hero', 'qa hero'] } });
      assert.deepEqual(cfgDup.game.savedCharacterNames, ['QA Hero'], 'backend must dedupe savedCharacterNames case-insensitively');
      return `savedCharacterNames ['QA Hero','QA Alt'] persisted, chips + datalist options match, select→characterName, remove→['QA Hero'], case-insensitive dedupe ok`;
    });

    // ── 3) Mods game-dir-changed callout + backups ──
    await log.step('mods game-dir-changed: ModsView banner + Dashboard/GameView callouts, backup gameDir badge + disabled restore on folder mismatch', async () => {
      const modsState = await rpc(page, 'mods:getState');
      assert.ok(modsState.conflicts.some((c) => c.kind === 'game-dir-changed'), `mods:getState conflicts: ${JSON.stringify(modsState.conflicts)}`);
      assert.equal(modsState.gameDir?.toLowerCase(), path.resolve(fakeGameDir).toLowerCase(), 'gameDir should resolve to the seeded fake install');
      assert.notEqual(modsState.appliedGameDir, modsState.gameDir);
      await navTo(page, 'mods');
      const banner = page.locator('.mods-banner-gamedir');
      await banner.waitFor({ state: 'visible', timeout: 6000 });
      const bannerRaw = await banner.innerText();
      const bannerSub = (await banner.locator('.mods-banner-sub').innerText()).toLowerCase();
      const bannerText = bannerRaw.toLowerCase();
      assert.ok(bannerText.includes('anderer spielordner'), 'banner title missing');
      assert.ok(bannerSub.includes('gwrt-applied-game'), `banner should mention applied folder: ${JSON.stringify(bannerRaw)}`);
      assert.ok(bannerSub.includes(path.resolve(fakeGameDir).toLowerCase()), `banner should mention current folder: ${JSON.stringify(bannerRaw)}`);
      assert.match((await banner.locator('.mods-banner-title').innerText()).trim(), /^Anderer Spielordner$/);
      assert.equal((await banner.locator('button').innerText()).trim(), 'Jetzt anwenden');
      const applyBtn = banner.locator('button').first();
      assert.equal(await applyBtn.count(), 1, 'one-click apply button missing in game-dir-changed banner');
      assert.equal(await applyBtn.isDisabled(), false, 'apply button should be enabled while game stopped (not clicked)');
      // backups: mismatch row gets warning badge + disabled restore; current-dir row stays enabled
      const oldRow = page.locator('.backup-row').filter({ hasText: 'qa-old-dir' }).first();
      await oldRow.waitFor({ state: 'visible', timeout: 5000 });
      assert.match((await oldRow.getAttribute('class')) ?? '', /\bis-other-dir\b/, 'mismatched backup row should carry is-other-dir');
      assert.equal(await oldRow.locator('.badge').count(), 1, 'mismatched backup should show a gameDir badge');
      assert.equal((await oldRow.locator('.badge').innerText()).trim().length > 0, true);
      assert.equal(await oldRow.locator('button').filter({ hasText: 'Wiederherstellen' }).isDisabled(), true, 'restore must be disabled for a backup from another game folder');
      const curRow = page.locator('.backup-row').filter({ hasText: 'qa-current-dir' }).first();
      assert.equal(await curRow.count(), 1);
      assert.doesNotMatch((await curRow.getAttribute('class')) ?? '', /\bis-other-dir\b/);
      assert.equal(await curRow.locator('.badge').count(), 0, 'matching backup should not show the other-folder badge');
      assert.equal(await curRow.locator('button').filter({ hasText: 'Wiederherstellen' }).isDisabled(), false, 'matching backup restore should be enabled (not clicked)');
      // Dashboard ModLoadoutCard callout
      await navTo(page, 'dashboard');
      const dashCallout = page.locator('.mods-dir-change');
      await dashCallout.waitFor({ state: 'visible', timeout: 6000 });
      assert.match((await dashCallout.innerText()).toLowerCase(), /gwrt-applied-game/);
      assert.equal(await dashCallout.locator('button').count(), 1, 'dashboard callout should offer one-click apply (not clicked)');
      await page.locator('.mods-card').scrollIntoViewIfNeeded();
      // GameView callout
      await navTo(page, 'game');
      const gameCallout = page.locator('.game-gamedir');
      await gameCallout.waitFor({ state: 'visible', timeout: 6000 });
      assert.match((await gameCallout.innerText()).toLowerCase(), /gwrt-applied-game/);
      assert.equal(await gameCallout.locator('button').count(), 1, 'GameView callout should offer one-click apply (not clicked)');
      return `mods:getState game-dir-changed (gameDir=${modsState.gameDir}, applied=${modsState.appliedGameDir}); ModsView banner + Dashboard .mods-dir-change + GameView .game-gamedir (apply not clicked); backup qa-old-dir badge+disabled restore, qa-current-dir enabled`;
    });

    // ── 4) GWToolbox plugins card ──
    await log.step('ModsView GWToolbox tool card verification badge (data-testid=gwtoolbox-verification, data-status, SHA-256 prefix)', async () => {
      await navTo(page, 'mods');
      const state = await rpc(page, 'mods:getState');
      const gwt = state.tools.find((t) => t.id === 'gwtoolbox');
      assert.equal(gwt?.installed, true, 'GWToolbox tool fixture should be installed');
      const allowed = ['valid', 'unsigned', 'invalid', 'unknown'];
      assert.ok(allowed.includes(gwt.signatureStatus), `unexpected signatureStatus ${JSON.stringify(gwt.signatureStatus)}`);
      assert.match(String(gwt.sha256 ?? ''), /^[0-9a-f]{64}$/, 'GWToolbox sha256 missing');
      const gwtCard = page
        .locator('.mods-grid article.mod-card')
        .filter({ has: page.locator('.mod-name', { hasText: /^GWToolbox\+\+$/ }) })
        .first();
      // ModsView loads mods:getState asynchronously on mount (and again on rescan) → wait generously for
      // the card, the verification block and the badge instead of assuming they exist with the card.
      await gwtCard.waitFor({ state: 'visible', timeout: 15000 });
      await gwtCard.locator('.mod-verify').waitFor({ state: 'visible', timeout: 15000 });
      const badge = gwtCard.locator('[data-testid="gwtoolbox-verification"]');
      await badge.waitFor({ state: 'visible', timeout: 15000 });
      await until(async () => (await badge.getAttribute('data-status')) === gwt.signatureStatus, {
        timeout: 10000,
        interval: 150,
        label: `verification badge data-status equals backend signatureStatus (${gwt.signatureStatus})`,
      });
      const status = await badge.getAttribute('data-status');
      assert.equal(status, gwt.signatureStatus, 'badge data-status must equal backend signatureStatus');
      assert.ok(allowed.includes(status), `invalid badge data-status "${status}"`);
      assert.ok((await badge.innerText()).trim().length > 0, 'verification badge has no label');
      const verifyText = (await gwtCard.locator('.mod-verify').innerText()).replace(/\s+/g, ' ');
      assert.match(verifyText, /SHA-256: [0-9a-f]{12}/, `verification SHA-256 prefix missing: ${verifyText}`);
      assert.ok(verifyText.includes(`SHA-256: ${gwt.sha256.slice(0, 12)}`), 'verification prefix must match backend sha256');
      assert.match(verifyText, /Rein informativ/, 'informational hint missing');
      assert.match((await badge.getAttribute('title')) ?? '', /Rein informativ/);
      return `status=${status} label="${(await badge.innerText()).trim()}" sha256 prefix=${gwt.sha256.slice(0, 12)}. (dummy non-PE exe → informational only)`;
    });

    await log.step('ModsView GWToolbox card: profile, plugin toggles persist in Plugins.json (unknown keys kept), World Completion preset validation + save persist fields', async () => {
      await navTo(page, 'mods');
      const card = page.locator('.gwtoolbox-card');
      await card.waitFor({ state: 'visible', timeout: 6000 });
      await card.scrollIntoViewIfNeeded();
      await page.waitForSelector('.gwtoolbox-card .gwtoolbox-plugin-row', { timeout: 8000 });
      const state = await rpc(page, 'gwtoolbox:getState');
      assert.equal(state.available, true, `GWToolbox profile fixture should be available: ${state.error}`);
      assert.equal(state.running, false);
      assert.deepEqual(state.plugins.map((p) => p.fileName), ['GWToolbox.dll', 'Inventory.dll', 'World Completion.dll']);
      assert.deepEqual(state.plugins.map((p) => p.enabled), [true, false, true]);
      assert.deepEqual(state.worldCompletion, { optimizationQuality: 1, randomizedRestarts: 12, relaxationPasses: 8 });
      const profileText = (await card.locator('.gwtoolbox-path').innerText()).trim();
      assert.equal(profileText, profileDir);
      assert.equal(await card.locator('.gwtoolbox-plugin-row').count(), 3);
      // toggle Inventory plugin on → Plugins.json updated, unknown key kept → off again
      const invRow = card.locator('.gwtoolbox-plugin-row').filter({ hasText: 'Inventory.dll' }).first();
      const invToggle = invRow.locator('button[role="switch"]');
      assert.equal(await invToggle.getAttribute('aria-checked'), 'false');
      await invToggle.click();
      await until(async () => {
        const doc = await readJson(pluginsJsonPath);
        return Array.isArray(doc.enabled_plugins) && doc.enabled_plugins.includes('Inventory');
      }, { timeout: 6000, label: 'Plugins.json got Inventory enabled' });
      const afterOn = await readJson(pluginsJsonPath);
      assert.equal(afterOn.qa_keep, 'keep-me', `unknown Plugins.json keys must be preserved: ${JSON.stringify(afterOn)}`);
      await until(async () => (await rpc(page, 'gwtoolbox:getState')).plugins.find((p) => p.fileName === 'Inventory.dll')?.enabled === true, { timeout: 5000, label: 'gwtoolbox state reflects enabled Inventory' });
      assert.equal(await invToggle.getAttribute('aria-checked'), 'true');
      await invToggle.click();
      await until(async () => {
        const doc = await readJson(pluginsJsonPath);
        return !doc.enabled_plugins.includes('Inventory');
      }, { timeout: 6000, label: 'Plugins.json removed Inventory' });
      assert.equal((await readJson(pluginsJsonPath)).qa_keep, 'keep-me', 'unknown Plugins.json keys must be preserved after off');
      await until(async () => (await rpc(page, 'gwtoolbox:getState')).plugins.find((p) => p.fileName === 'Inventory.dll')?.enabled === false, { timeout: 5000, label: 'gwtoolbox state reflects disabled Inventory' });

      // World Completion settings form
      const wc = card.locator('.gwtoolbox-wc');
      await wc.waitFor({ state: 'visible', timeout: 5000 });
      const restarts = page.locator('#wc-restarts');
      const passes = page.locator('#wc-passes');
      assert.equal(await restarts.inputValue(), '12');
      assert.equal(await passes.inputValue(), '8');
      assert.equal(await wc.locator('.segmented button').count(), 3, 'quality segmented should have 3 options (Fast/Balanced/Thorough = 0/1/2)');
      // Quality segmented: aria-label "Optimierungsqualität"; labels Schnell / Ausgewogen / Gründlich (0/1/2)
      assert.equal(await wc.locator('.segmented[aria-label="Optimierungsqualität"] button').count(), 3, 'quality segmented aria-label missing');
      assert.deepEqual((await wc.locator('.segmented[aria-label="Optimierungsqualität"] button').allInnerTexts()).map((s) => s.trim()), ['Schnell', 'Ausgewogen', 'Gründlich']);
      const saveBtn = wc.locator('.gwtoolbox-wc-actions button').last();
      const beforeWc = await readJson(wcJsonPath);
      // invalid: restarts 65 (>64) → inline error, file untouched
      await restarts.fill('65');
      await saveBtn.click();
      await wc.locator('.inline-error').waitFor({ state: 'visible', timeout: 3000 });
      assert.match((await wc.locator('.inline-error').innerText()).trim(), /64/);
      assert.deepEqual(await readJson(wcJsonPath), beforeWc, 'invalid restarts must not write World Completion.json');
      // invalid: negative / decimal / passes > 32
      for (const [r, p] of [['-1', '8'], ['1.5', '8'], ['12', '33']]) {
        await restarts.fill(r);
        await passes.fill(p);
        await saveBtn.click();
        await wc.locator('.inline-error').waitFor({ state: 'visible', timeout: 3000 });
        assert.deepEqual(await readJson(wcJsonPath), beforeWc, `invalid WC input (${r}/${p}) must not write the file`);
      }
      // valid: quality 2 (Thorough), restarts 24, passes 16 → saved + toast + preserved unknown keys
      await restarts.fill('24');
      await passes.fill('16');
      await wc.locator('.segmented[aria-label="Optimierungsqualität"] button').filter({ hasText: /^Gründlich$/ }).click();
      await saveBtn.click();
      await until(async () => {
        const doc = await readJson(wcJsonPath);
        const s = doc['World Completion'] ?? {};
        return s.optimization_quality === 2 && s.randomized_restarts === 24 && s.relaxation_passes === 16;
      }, { timeout: 6000, label: 'World Completion.json saved' });
      const savedWc = await readJson(wcJsonPath);
      assert.equal(savedWc['World Completion'].qa_custom, true, 'unknown World Completion section keys must be preserved');
      assert.equal(savedWc.qa_keep_top, 'keep-top', 'unknown top-level keys in World Completion.json must be preserved');
      assert.deepEqual((await rpc(page, 'gwtoolbox:getState')).worldCompletion, { optimizationQuality: 2, randomizedRestarts: 24, relaxationPasses: 16 });
      await until(async () => (await wc.locator('.inline-error').count()) === 0, { timeout: 3000, label: 'inline error cleared after valid save' });
      const toast = page.locator('.toast-viewport .toast').filter({ hasText: /World Completion|gespeichert/i }).first();
      assert.ok((await toast.count()) >= 1, 'expected success toast after World Completion save');
      return `GWToolbox profile ${profileDir}: 3 plugins ([on,off,on]), Inventory toggle on/off persisted w/ qa_keep preserved; WC validation rejected 65, -1, 1.5, 33 without writing; saved quality=2 restarts=24 passes=16 w/ unknown keys preserved`;
    });

    // ── 5) Trade price alarms ──
    await log.step('QuotesTab price alarms: invalid config rejected by backend; create/toggle/delete via QuotesTab row bell persists trade.quoteAlerts', async () => {
      // deterministic contract check first: config:update validates quoteAlerts strictly
      const invalidRes = await rpc(page, 'config:update', {
        trade: {
          quoteAlerts: [
            { id: 'qa-bad', key: SEED_TRADER_KEY, name: 'Bad', enabled: true, direction: 'above', price: 0, actions: { desktop: true, sound: true, discord: false }, createdAt: new Date().toISOString() },
          ],
        },
      }).then(() => null, (err) => err);
      assert.ok(invalidRes, 'config:update must reject a quote alert with price 0');
      assert.match(String(invalidRes.message ?? invalidRes), /Invalid config/i);
      assert.deepEqual(readConfig(userData).trade.quoteAlerts, [], 'invalid quote alert must not persist');
      // guaranteed quotes for the QuotesTab rows (renderer event `trade:quotes`)
      const quotesSnap = {
        updatedAt: new Date().toISOString(),
        entries: [
          { key: SEED_TRADER_KEY, name: SEED_TRADER_NAME, group: 'dye', buy: 4000, sell: 4500, updatedAt: Date.now() - 60_000 },
          { key: '0a009224d00c01', name: 'Vial of Dye [White]', group: 'dye', buy: 9000, sell: 9500, updatedAt: Date.now() - 60_000 },
        ],
        source: 'cache',
        error: null,
      };
      await navTo(page, 'trade');
      await sendMainEvent(ctx, 'trade:quotes', quotesSnap);
      await page.locator('#trade-tab-quotes').click();
      await page.locator('#trade-panel-quotes').waitFor({ state: 'visible', timeout: 5000 });
      const row = page.locator('.quote-row').filter({ hasText: SEED_TRADER_NAME }).first();
      await row.waitFor({ state: 'visible', timeout: 8000 });
      // Bell button per quote row (class .quote-alarm-btn, aria-label "Preisalarm für <item> anlegen")
      const bell = row.locator('.quote-alarm-btn');
      assert.equal(await bell.count(), 1, 'quote-alarm bell button (.quote-alarm-btn) missing on quote row');
      assert.equal(await bell.getAttribute('aria-label'), `Preisalarm für ${SEED_TRADER_NAME} anlegen`);
      assert.equal(await bell.getAttribute('aria-pressed'), 'false');
      await bell.click();
      // Inline form (role=group, aria-label "Preisalarm – <item>")
      const form = page.locator('.quote-alarm-form');
      await form.waitFor({ state: 'visible', timeout: 4000 });
      assert.equal(await form.getAttribute('role'), 'group');
      assert.match(await form.getAttribute('aria-label'), /^Preisalarm .{1,3} Vial of Dye \[Black\]$/);
      const dirSeg = form.locator('.segmented[aria-label="Richtung"]');
      assert.equal(await dirSeg.locator('button').filter({ hasText: 'über' }).getAttribute('aria-pressed'), 'true');
      assert.equal(await form.locator('input[type="checkbox"]').count(), 3, 'desktop/sound/discord checkboxes expected');
      const priceInput = form.locator('input[aria-label="Schwelle in Gold"]');
      assert.equal(await priceInput.count(), 1);
      assert.equal(await priceInput.inputValue(), '');
      const submitBtn = form.locator('button').filter({ hasText: 'Alarm speichern' });
      assert.equal(await submitBtn.isDisabled(), true, 'submit must be disabled with empty price');
      // UI validation: invalid price "0" → inline error + warning toast, config untouched
      await priceInput.fill('0');
      await submitBtn.click();
      await form.locator('.inline-error').waitFor({ state: 'visible', timeout: 3000 });
      assert.match((await form.locator('.inline-error').innerText()).replace(/\s+/g, ' '), /Schwelle größer 0/);
      assert.deepEqual(readConfig(userData).trade.quoteAlerts, [], 'invalid UI price must not persist');
      // valid price 5000 → alert created, persisted, listed with condition "ab 5.000 g"
      await priceInput.fill('5000');
      await submitBtn.click();
      await until(() => {
        const list = readConfig(userData).trade.quoteAlerts ?? [];
        return list.length === 1 && list[0].key === SEED_TRADER_KEY && list[0].price === 5000 && list[0].direction === 'above' && list[0].enabled === true;
      }, { timeout: 6000, label: 'quote alert created + persisted in config.trade.quoteAlerts' });
      const created = readConfig(userData).trade.quoteAlerts[0];
      assert.ok(created.id && created.id.length <= 64, 'quote alert id missing/invalid');
      assert.equal(created.name, SEED_TRADER_NAME);
      assert.deepEqual(created.actions, { desktop: true, sound: true, discord: false });
      assert.equal(await form.count(), 0, 'form should close after save');
      // Alert list card (.quote-alerts-card > .quote-alert-list > .quote-alert-row)
      const item = page.locator('.quote-alert-row').filter({ hasText: SEED_TRADER_NAME }).first();
      await item.waitFor({ state: 'visible', timeout: 4000 });
      assert.match((await item.innerText()).replace(/\s+/g, ' '), /ab 5\.000 g/);
      const itemToggle = item.locator('button[role="switch"]');
      assert.equal(await itemToggle.getAttribute('aria-label'), `Preisalarm ${SEED_TRADER_NAME} aktivieren`);
      assert.equal(await itemToggle.getAttribute('aria-checked'), 'true');
      await itemToggle.click();
      await until(() => readConfig(userData).trade.quoteAlerts[0]?.enabled === false, { timeout: 5000, label: 'quote alert disabled' });
      await until(async () => (await itemToggle.getAttribute('aria-checked')) === 'false', { timeout: 4000, label: 'alert row switch off' });
      await itemToggle.click();
      await until(() => readConfig(userData).trade.quoteAlerts[0]?.enabled === true, { timeout: 5000, label: 'quote alert re-enabled' });
      const delBtn = item.locator(`button[aria-label="Preisalarm ${SEED_TRADER_NAME} löschen"]`);
      assert.equal(await delBtn.count(), 1, 'quote alert delete button missing');
      await delBtn.click();
      await until(() => (readConfig(userData).trade.quoteAlerts ?? []).length === 0, { timeout: 5000, label: 'quote alert deleted' });
      await until(async () => (await page.locator('.quote-alert-row').count()) === 0, { timeout: 4000, label: 'alert row removed from list' });
      const toastDeleted = page.locator('.toast-viewport .toast').filter({ hasText: 'Preisalarm gelöscht' }).first();
      assert.ok((await toastDeleted.count()) >= 1, 'expected "Preisalarm gelöscht" toast');
      return `invalid price 0 rejected (Invalid config + UI inline error, not persisted); bell → .quote-alarm-form → price 5000 above → alert "${created.name}" persisted + listed "ab 5.000 g"; toggle off/on; delete → list empty + toast`;
    });

    await log.step('Trade trends/stats + CSV export: seeded price-history.jsonl → pinned row .quote-trend-row/.quote-sparkline + Min/Max/Median/Δ 7 T./Spanne; feed toolbar [data-testid="trade-export-csv"] visible+enabled (not clicked)', async () => {
      const hist = await rpc(page, 'trade:priceHistory', { keys: [SEED_TRADER_KEY], days: 7 });
      assert.equal(hist.days, 7);
      const series = hist.series?.[SEED_TRADER_KEY] ?? [];
      assert.ok(series.length >= 3, `expected >=3 price-history points, got ${series.length}`);
      for (let i = 1; i < series.length; i++) assert.ok(series[i].t >= series[i - 1].t, 'price history series must be ascending by t');
      for (const sample of historySamples) {
        assert.ok(
          series.some((p) => p.t === sample.t && p.price === sample.prices[SEED_TRADER_KEY]),
          `seeded sample missing in trade:priceHistory: ${JSON.stringify(sample)}`,
        );
      }
      // Feed toolbar CSV export button: native save dialog cannot be driven by Playwright → assert visible+enabled only, never click.
      await navTo(page, 'trade');
      await page.locator('#trade-tab-feed').click();
      await page.locator('#trade-panel-feed').waitFor({ state: 'visible', timeout: 5000 });
      const exportBtn = page.locator('button[data-testid="trade-export-csv"]');
      await exportBtn.waitFor({ state: 'visible', timeout: 8000 });
      assert.equal(await exportBtn.count(), 1, 'trade-export-csv button missing');
      assert.equal((await exportBtn.innerText()).trim(), 'CSV exportieren');
      assert.equal(await exportBtn.isVisible(), true);
      assert.equal(await exportBtn.isEnabled(), true);
      log.note('trade-export-csv button asserted visible+enabled; NOT clicked (native save dialog via trade:exportCsv); CSV format (UTF-8 BOM, columns timestamp,channel,sender,message,id) is backend/unit-covered');
      // QuotesTab: pinned watched row shows trend row + sparkline + stats
      await sendMainEvent(ctx, 'trade:quotes', {
        updatedAt: new Date().toISOString(),
        entries: [
          { key: SEED_TRADER_KEY, name: SEED_TRADER_NAME, group: 'dye', buy: 4000, sell: 4500, updatedAt: Date.now() - 60_000 },
          { key: '0a009224d00c01', name: 'Vial of Dye [White]', group: 'dye', buy: 9000, sell: 9500, updatedAt: Date.now() - 60_000 },
        ],
        source: 'cache',
        error: null,
      });
      await page.locator('#trade-tab-quotes').click();
      await page.locator('#trade-panel-quotes').waitFor({ state: 'visible', timeout: 5000 });
      const trend = page.locator(`.quote-trend-row[data-testid="quote-trend"][data-key="${SEED_TRADER_KEY}"]`);
      await trend.waitFor({ state: 'visible', timeout: 10000 });
      // The pinned trend row renders immediately with a "no history" placeholder; the sparkline + stats
      // appear only after the async trade:priceHistory RPC resolves. On slow/loaded CI runners that can
      // lag behind the row → wait for the sparkline itself (20 s) and for all 5 stats before asserting.
      await page.waitForSelector(`[data-testid="quote-sparkline"][data-key="${SEED_TRADER_KEY}"]`, { state: 'visible', timeout: 20000 });
      await until(async () => (await trend.locator('.quote-trend-stats .quote-trend-stat').count()) === 5, {
        timeout: 10000,
        interval: 150,
        label: '5 trend stats rendered (Min/Max/Median/Δ 7 T./Spanne)',
      });
      await page.waitForFunction(
        (key) => {
          const row = document.querySelector(`.quote-trend-row[data-testid="quote-trend"][data-key="${key}"]`);
          if (!row) return false;
          const line = row.querySelector('[data-testid="quote-sparkline"] svg path.quote-sparkline-line');
          return !!line && (line.getAttribute('d') ?? '').trim().length > 0;
        },
        SEED_TRADER_KEY,
        { timeout: 10000 },
      );
      const spark = trend.locator('[data-testid="quote-sparkline"]');
      assert.equal(await spark.count(), 1, 'quote sparkline missing on watched trend row');
      assert.ok((await spark.locator('svg path.quote-sparkline-line').count()) >= 1, 'sparkline line path missing');
      assert.match((await spark.getAttribute('aria-label')) ?? '', /Preisverlauf der letzten 7 Tage/);
      const stats = await trend.locator('.quote-trend-stats .quote-trend-stat').allInnerTexts();
      assert.equal(stats.length, 5, `expected 5 trend stats (Min/Max/Median/Δ/Spanne), got ${stats.length}`);
      const trendText = (await trend.innerText()).replace(/\s+/g, ' ');
      const trendLower = trendText.toLowerCase(); // labels are CSS-uppercased (eyebrow style)
      for (const label of ['min', 'max', 'median', 'spanne']) {
        assert.ok(trendLower.includes(label), `trend stats missing "${label}": ${trendText}`);
      }
      assert.match(trendLower, /7 t\./, `trend stats missing "Δ 7 T." label: ${trendText}`);
      for (const stat of stats) assert.ok(stat.replace(/\s+/g, ' ').trim().length > 3, `empty trend stat: ${stat}`);
      assert.match(trendText, /\d+(?:[.,]\d+)?k|\d+g/, 'trend stat values missing');
      // Non-watched row has no trend row while the watchlist is non-empty
      assert.equal(await page.locator('.quote-trend-row[data-key="0a009224d00c01"]').count(), 0, 'unwatched row must not show a trend row');
      return `trade:priceHistory ${series.length} points (seeded 3 present, ascending); CSV button visible+enabled "CSV exportieren" (not clicked); .quote-trend-row[${SEED_TRADER_KEY}] sparkline + 5 stats [${stats.map((s) => s.replace(/\s+/g, ' ').trim()).join(' | ')}]`;
    });

    await log.step('trade:quoteAlert main→renderer event handling: in-app toast (Preisalarm: name / price · condition), recent hit in „Preisalarm-Treffer“ card (AlertsTab), sound path runs without errors', async () => {
      const nowIso = new Date().toISOString();
      const payload = {
        alert: {
          id: 'qa-alert-1',
          key: SEED_TRADER_KEY,
          name: 'QA Preisalarm',
          enabled: true,
          direction: 'above',
          price: 5000,
          actions: { desktop: true, sound: true, discord: false },
          createdAt: nowIso,
        },
        entry: { key: SEED_TRADER_KEY, name: SEED_TRADER_NAME, group: 'dye', buy: 4000, sell: 5500, updatedAt: Date.now() },
        price: 5500,
        at: nowIso,
      };
      await navTo(page, 'trade');
      await sendMainEvent(ctx, 'trade:quoteAlert', payload);
      // In-app toast pushed by App.tsx listener (always, independent of sound/desktop): kind "info"
      const toast = page.locator('.toast-viewport .toast.toast-info').filter({ hasText: 'Preisalarm: QA Preisalarm' }).first();
      await toast.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal((await toast.locator('.toast-title').innerText()).trim(), 'Preisalarm: QA Preisalarm');
      assert.equal((await toast.locator('.toast-message').innerText()).trim(), '5.500 g · ab 5.000 g');
      await page.locator('#trade-tab-alerts').click();
      await page.locator('#trade-panel-alerts').waitFor({ state: 'visible', timeout: 5000 });
      const card = page.locator('.quote-hits-card');
      await card.waitFor({ state: 'visible', timeout: 5000 });
      await until(async () => (await card.locator('.alert-hit').count()) === 1, { timeout: 5000, interval: 200, label: 'quote alert hit rendered in Preisalarm-Treffer card' });
      const hitText = (await card.innerText()).replace(/\s+/g, ' ');
      assert.match(hitText, /Preisalarm-Treffer/);
      assert.match(hitText, /1 von maximal 20 Treffern/);
      assert.match(hitText, /QA Preisalarm/);
      assert.match(hitText, /ab 5\.000 g/);
      assert.match(hitText, /Kurs: 5\.500 g/);
      assert.equal(await page.locator('.fatal-screen').count(), 0);
      // NOTE: the renderer handles trade:quoteAlert via store.receiveQuoteAlert, quoteAlertEventEffects → always-on
      // in-app toast (kind info) + playChime (sound when enabled), and the AlertsTab "Preisalarm-Treffer" card.
      return `trade:quoteAlert event → toast (info) "Preisalarm: QA Preisalarm" / "5.500 g · ab 5.000 g"; .quote-hits-card shows 1 hit "QA Preisalarm · ab 5.000 g · Kurs: 5.500 g"; sound path executed (no crash)`;
    });
    // ── 6) Unreadable-name placeholders + ping n/v (synthetic bridge:snapshot event) ──
    await log.step('bridge:snapshot with null names/null ping: inventory + Nearby show „(Name nicht lesbar)“, MetricsCard shows „n/v“ + „Nicht verfügbar“', async () => {
      const snap = makeSyntheticSnapshot(new Date().toISOString());
      await sendMainEvent(ctx, 'bridge:snapshot', snap);
      await navTo(page, 'live');
      await page.waitForSelector('.live-provider-strip.is-bridge', { timeout: 6000 });
      // inventory item with name: null → localized placeholder
      await page.waitForSelector('.lc-inventory .inv-item-row', { timeout: 6000 });
      const invRow = page.locator('.lc-inventory .inv-item-row').first();
      const invName = (await invRow.locator('.inv-item-name').innerText()).trim();
      assert.equal(invName, '(Name nicht lesbar)', `unnamed inventory item placeholder, got "${invName}"`);
      assert.equal((await invRow.locator('.inv-item-qty').innerText()).trim(), '×3');
      // Nearby entity with name: null → placeholder + #id chip
      await page.waitForSelector('.lc-nearby .nearby-row', { timeout: 6000 });
      const entRow = page.locator('.lc-nearby .nearby-row').first();
      assert.equal((await entRow.locator('.nearby-name').innerText()).trim(), '(Name nicht lesbar)', 'unnamed entity placeholder');
      assert.equal((await entRow.locator('.nearby-id').innerText()).trim(), '#77');
      // MetricsCard ping null → "n/v" + "Nicht verfügbar" (tile is-na)
      const metrics = page.locator('.lc-metrics');
      await metrics.waitFor({ state: 'visible', timeout: 5000 });
      const pingTile = metrics.locator('.metric-tile').first();
      assert.match((await pingTile.getAttribute('class')) ?? '', /\bis-na\b/, 'ping tile should be marked is-na when pingMs is null');
      assert.equal((await pingTile.locator('.metric-value').innerText()).trim(), 'n/v', 'ping value should be "n/v" when pingMs is null');
      assert.equal((await pingTile.locator('.metric-sub').innerText()).trim(), 'Nicht verfügbar');
      return `inventory item "${invName}" ×3; Nearby entity "${(await entRow.locator('.nearby-name').innerText()).trim()}" #77; Ping tile is-na "n/v" / "Nicht verfügbar"`;
    });

    // ── 7) Relaunch persistence ──
    await log.step('Inventory valuation: [data-testid="inventory-valuation"] empty state without matching quote and valued state (data-valued/data-total, total, count, note) with quotes', async () => {
      await navTo(page, 'live');
      const quotesSnap = {
        updatedAt: new Date().toISOString(),
        entries: [
          { key: SEED_TRADER_KEY, name: SEED_TRADER_NAME, group: 'dye', buy: 4000, sell: 4500, updatedAt: Date.now() - 60_000 },
          { key: '0a009224d00c01', name: 'Vial of Dye [White]', group: 'dye', buy: 9000, sell: 9500, updatedAt: Date.now() - 60_000 },
        ],
        source: 'cache',
        error: null,
      };
      await sendMainEvent(ctx, 'trade:quotes', quotesSnap);
      // (a) item without any matching quote → 0 valued, empty placeholder "Keine Kurse für diese Items"
      let snap = makeSyntheticSnapshot(new Date().toISOString());
      snap.inventory = { bagCount: 1, itemCount: 2, bags: [{ type: 'Inventory', itemCount: 2 }] };
      snap.inventoryItems = [{ name: 'QA Unpriced Item', quantity: 2 }];
      await sendMainEvent(ctx, 'bridge:snapshot', snap);
      // trade:quotes + bridge:snapshot are delivered asynchronously through the preload event bridge; the
      // snapshot render (data-total) and the quote store update (data-valued) can land in separate React
      // renders → poll the data attributes with generous timeouts instead of reading once.
      const block = page.locator('.lc-inventory [data-testid="inventory-valuation"]');
      await block.waitFor({ state: 'visible', timeout: 10000 });
      await until(
        async () => (await block.getAttribute('data-valued')) === '0' && (await block.getAttribute('data-total')) === '2',
        { timeout: 15000, interval: 200, label: 'inventory valuation empty state data-valued=0 data-total=2' },
      );
      assert.equal((await block.locator('.inv-valuation-empty').innerText()).trim(), 'Keine Kurse für diese Items');
      assert.equal(await block.locator('.inv-valuation-total').count(), 0);
      assert.match((await block.locator('.inv-valuation-count').innerText()).replace(/\s+/g, ' '), /0 von 2 Items bewertet/);
      // (b) named items with quotes: black 2×4500 + white 1×9500 = 18500 ("18.5k"), 3 of 4 units (incl. unnamed slot)
      snap = makeSyntheticSnapshot(new Date().toISOString());
      snap.inventory = { bagCount: 1, itemCount: 4, bags: [{ type: 'Inventory', itemCount: 4 }] };
      snap.inventoryItems = [
        { name: SEED_TRADER_NAME, quantity: 2 },
        { name: 'Vial of Dye [White]', quantity: 1 },
        { name: null, quantity: 1 },
      ];
      await sendMainEvent(ctx, 'bridge:snapshot', snap);
      // Poll until BOTH the new snapshot and the quotes have been applied (data-valued flips 0→3 only once the
      // quote entries reached the store, so this single wait covers both async events).
      await until(
        async () => (await block.getAttribute('data-valued')) === '3' && (await block.getAttribute('data-total')) === '4',
        { timeout: 15000, interval: 200, label: 'inventory valuation valued state data-valued=3 data-total=4' },
      );
      await block.locator('.inv-valuation-total').waitFor({ state: 'visible', timeout: 5000 });
      assert.equal((await block.locator('.inv-valuation-total').innerText()).trim(), '18.5k');
      assert.match((await block.locator('.inv-valuation-count').innerText()).replace(/\s+/g, ' '), /3 von 4 Items bewertet/);
      assert.match((await block.locator('.inv-valuation-note').innerText()).replace(/\s+/g, ' '), /Händlerkursen/);
      assert.equal(await block.locator('.inv-valuation-empty').count(), 0);
      return `empty: data-valued=0 data-total=2 "Keine Kurse für diese Items"; valued: data-valued=3 data-total=4 total=18.5k "3 von 4 Items bewertet" + note`;
    });

    await log.step('relaunch on same userData: auto-minimize=true, savedCharacterNames, GWToolbox edits persist; toggle auto-minimize back off', async () => {
      await closeApp(ctx, { keepData: true });
      ctx = await launchApp({ userData, base: tempRoot, tag: 'v100', noHud: true, env: { GW_REFORGED_GWTOOLBOX_PROFILE: profileDir } });
      page = ctx.page;
      await waitReady(page);
      await dismissOnboardingIfPresent(page);
      const cfg = readConfig(userData);
      assert.equal(cfg.window.autoMinimizeOnGameStart, true, 'auto-minimize must survive relaunch');
      assert.deepEqual(cfg.game.savedCharacterNames, ['QA Hero'], 'savedCharacterNames must survive relaunch');
      assert.deepEqual(cfg.trade.quoteAlerts, [], 'deleted quote alert stays gone after relaunch');
      const wc = await readJson(worldCompletionFile);
      assert.deepEqual(
        { q: wc['World Completion'].optimization_quality, r: wc['World Completion'].randomized_restarts, p: wc['World Completion'].relaxation_passes },
        { q: 2, r: 24, p: 16 },
        'World Completion settings must persist across relaunch',
      );
      const pluginsDoc = await readJson(pluginsJsonPath);
      assert.deepEqual(pluginsDoc.enabled_plugins.slice().sort(), ['GWToolbox', 'World Completion'], 'plugin toggles persisted (Inventory off)');
      // UI reflects persisted auto-minimize toggle; turn it off again
      await navTo(page, 'settings');
      await settingsSection(page, 'System');
      const content = page.locator('.settings-content');
      const labels = await content.locator('button[role="switch"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') || ''));
      const idx = labels.findIndex((l) => /minimier/i.test(l));
      assert.ok(idx >= 0, 'auto-minimize toggle missing after relaunch (TODO Phase B)');
      const toggle = content.locator('button[role="switch"]').nth(idx);
      assert.equal(await toggle.getAttribute('aria-checked'), 'true', 'auto-minimize toggle should read persisted true after relaunch');
      await toggle.click();
      await until(() => readConfig(userData).window.autoMinimizeOnGameStart === false, { timeout: 5000, label: 'auto-minimize toggled back off' });
      return `after relaunch: window.autoMinimizeOnGameStart=true (toggle restored, set back false), savedCharacterNames=['QA Hero'], quoteAlerts=[], World Completion 2/24/16, plugins [GWToolbox, World Completion]`;
    });

    await log.step('no console errors / page errors (main v1.1.0 feature pass)', async () => {
      await sleep(300);
      assert.deepEqual(ctx.pageErrors, [], `pageErrors: ${JSON.stringify(ctx.pageErrors)}`);
      assert.deepEqual(ctx.consoleErrors, [], `consoleErrors: ${JSON.stringify(ctx.consoleErrors)}`);
      return `consoleErrors=0 pageErrors=0 networkNoise=${ctx.networkErrors.length}`;
    });
  } finally {
    if (ctx) await closeApp(ctx);
  }

  // ── 8) GWToolbox card unavailable state (isolated profile dir does not exist) ──
  let ctx2 = null;
  try {
    ctx2 = await launchApp({ tag: 'v100-gwto-missing', noHud: true });
    const page2 = ctx2.page;
    await waitReady(page2);
    await dismissOnboardingIfPresent(page2);
    await log.step('ModsView GWToolbox card unavailable state: missing profile shows callout, no plugin list/World Completion form', async () => {
      await navTo(page2, 'mods');
      const card = page2.locator('.gwtoolbox-card');
      await card.waitFor({ state: 'visible', timeout: 6000 });
      await card.locator('.gwtoolbox-unavailable').waitFor({ state: 'visible', timeout: 8000 });
      const state = await rpc(page2, 'gwtoolbox:getState');
      assert.equal(state.available, false, 'missing profile must report available=false');
      assert.equal(await card.locator('.gwtoolbox-plugin-row').count(), 0);
      assert.equal(await card.locator('.gwtoolbox-wc').count(), 0);
      const txt = (await card.locator('.gwtoolbox-unavailable').innerText()).replace(/\s+/g, ' ').trim();
      assert.ok(txt.length > 10, 'unavailable callout text missing');
      return `unavailable card: "${txt.slice(0, 80)}…", no plugin rows / WC form`;
    });
    await log.step('no console errors / page errors (GWToolbox unavailable pass)', async () => {
      await sleep(250);
      assert.deepEqual(ctx2.pageErrors, []);
      assert.deepEqual(ctx2.consoleErrors, []);
      return `consoleErrors=0 pageErrors=0 networkNoise=${ctx2.networkErrors.length}`;
    });
  } finally {
    if (ctx2) await closeApp(ctx2);
    await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }

  // ── 9) Onboarding checklist with seeded game path (game item ok) ──
  let onboardCtx = null;
  const onboardRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'gwrt-e2e-onboard-'));
  try {
    const onboardUserData = path.join(onboardRoot, 'userData');
    const onboardGameDir = path.join(onboardRoot, 'fake-game');
    await fsp.mkdir(onboardGameDir, { recursive: true });
    const onboardExe = path.join(onboardGameDir, 'Gw.exe');
    await fsp.writeFile(onboardExe, Buffer.from('MZ-qa-fake-game-exe'), 'utf8');
    await writeJson(path.join(onboardUserData, 'config.json'), {
      version: 1,
      locale: 'de',
      game: { executablePath: onboardExe },
      window: { onboardingDone: false },
    });
    onboardCtx = await launchApp({
      userData: onboardUserData,
      base: onboardRoot,
      tag: 'v100-onboard',
      noHud: true,
      env: { GW_REFORGED_UI_LOCALE: 'de' },
    });
    const opage = onboardCtx.page;
    await waitReady(opage);
    await log.step('Onboarding checklist with seeded game path: [data-testid="onboarding-checklist"] visible, game item data-status="ok", gwtoolbox/bridge allowed statuses, dismissal persists', async () => {
      await opage.locator('#onboarding-title').waitFor({ state: 'visible', timeout: 10000 });
      const checklist = opage.locator('[data-testid="onboarding-checklist"]');
      await checklist.waitFor({ state: 'visible', timeout: 10000 });
      // Checklist states derive from store slices (config/mods/bridge) that bootstrap asynchronously after
      // the modal opens → wait until all 3 items exist and the seeded game item reported "ok".
      await opage.waitForFunction(
        () => {
          const items = Array.from(document.querySelectorAll('[data-testid="onboarding-checklist"] [data-check]'));
          if (items.length !== 3) return false;
          const game = items.find((e) => e.getAttribute('data-check') === 'game');
          const allAllowed = items.every((e) => ['ok', 'warn', 'neutral'].includes(e.getAttribute('data-status') || ''));
          return !!game && game.getAttribute('data-status') === 'ok' && allAllowed;
        },
        null,
        { timeout: 15000 },
      );
      const items = await checklist.locator('[data-check]').evaluateAll((els) =>
        els.map((e) => ({ id: e.getAttribute('data-check'), status: e.getAttribute('data-status') })),
      );
      assert.deepEqual(items.map((i) => i.id).sort(), ['bridge', 'game', 'gwtoolbox'], `checklist items: ${JSON.stringify(items)}`);
      const game = items.find((i) => i.id === 'game');
      assert.equal(game?.status, 'ok', `seeded game path must make the game checklist item ok, got ${JSON.stringify(items)}`);
      for (const id of ['gwtoolbox', 'bridge']) {
        const it = items.find((i) => i.id === id);
        assert.ok(['ok', 'warn', 'neutral'].includes(it?.status), `${id} checklist item invalid status ${JSON.stringify(it)}`);
      }
      assert.match((await checklist.innerText()).replace(/\s+/g, ' '), /1 von 3 bereit/);
      const dismissed = await dismissOnboardingIfPresent(opage);
      assert.equal(dismissed, true, 'onboarding dismiss failed');
      await until(() => readConfig(onboardUserData).window.onboardingDone === true, { timeout: 5000, label: 'seeded onboarding dismissal persisted' });
      await sleep(250);
      assert.deepEqual(onboardCtx.pageErrors, []);
      assert.deepEqual(onboardCtx.consoleErrors, []);
      return `checklist [${items.map((i) => `${i.id}:${i.status}`).join(', ')}], "1 von 3 bereit", dismissal persisted, no console/page errors`;
    });
  } finally {
    if (onboardCtx) await closeApp(onboardCtx);
    await fsp.rm(onboardRoot, { recursive: true, force: true }).catch(() => {});
  }

  return log.summary();
}

if (process.argv[1] && process.argv[1].endsWith('12-v100-features.mjs')) {
  const s = await run();
  console.log(`\n${s.name}: ${s.pass} passed, ${s.fail} failed`);
  process.exit(s.fail ? 1 : 0);
}
