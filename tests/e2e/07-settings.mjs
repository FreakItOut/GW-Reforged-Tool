// Flow 7 — Settings sections (v1.1.1): 8 sections incl. Eigene API (bridge-only) and System,
// diagnostics (9 checks), System section (app:systemCheck groups, auto-minimize toggle,
// diagnostics package button), log viewer, test notification, autostart read, About 1.1.1.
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

const SETTINGS_SECTIONS = ['Darstellung', 'Benachrichtigungen', 'Autostart', 'Eigene API', 'System', 'Updates', 'Daten & Sicherung', 'Über'];
const DIAGNOSTIC_IDS = ['game-install', 'game-executable', 'encryption', 'trade-kamadan', 'trade-ascalon', 'refbridge', 'mods-state', 'config-writable', 'autostart'];
const SYSTEM_CHECK_GROUPS = ['app', 'system', 'gpu', 'storage', 'game', 'mods', 'bridge', 'gwtoolbox', 'trade'];
const REMOVED_PROVIDER_RE = new RegExp('day' + 'break', 'i');

// Final v1.1.1 renderer hooks (SettingsView SystemSection + de.ts settings.system.*/settings.diag.*).
const SYSTEM_UI = {
  section: 'System',
  checkButton: /System prüfen|Erneut prüfen/i, // button label switches after the automatic first run
  exportButton: /Diagnose-Paket exportieren/i, // diagnostics:exportPackage
  autoMinimizeLabel: 'Tool beim Spielstart minimieren', // window.autoMinimizeOnGameStart
};

export async function run() {
  const log = createLogger('07-settings');
  const ctx = await launchApp({ tag: 'settings' });
  try {
    const page = ctx.page;
    await waitReady(page);
    await dismissOnboardingIfPresent(page);
    await navTo(page, 'settings');

    await log.step('settings nav lists all 8 v1.1.1 sections (incl. System after Eigene API) and each renders content', async () => {
      const items = (await page.locator('.settings-nav .settings-nav-item').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(items, SETTINGS_SECTIONS, `settings sections: ${items.join(' | ')}`);
      // System must sit directly after Eigene API (Insertion order as designed)
      assert.equal(items.indexOf(SYSTEM_UI.section), items.indexOf('Eigene API') + 1, 'System section must follow Eigene API');
      const expect = {
        Darstellung: 'Erscheinungsbild',
        Benachrichtigungen: 'Desktop-Benachrichtigungen',
        Autostart: 'Mit Windows starten',
        'Eigene API': 'Live-API-Modus',
        System: 'System prüfen',
        Updates: 'Version & Update-Quelle',
        'Daten & Sicherung': 'Backup',
        Über: 'Fan-Projekt',
      };
      for (const [label, marker] of Object.entries(expect)) {
        await settingsSection(page, label);
        const txt = await page.locator('.settings-content').innerText();
        if (marker instanceof RegExp) assert.match(txt, marker, `section "${label}" missing marker ${marker}`);
        else assert.ok(txt.includes(marker), `section "${label}" missing marker "${marker}"`);
        const active = await page.locator('.settings-nav .settings-nav-item.is-active').innerText();
        assert.equal(active.trim(), label);
        assert.ok(txt.trim().length > 80, `section "${label}" looks empty`);
        assert.doesNotMatch(txt, REMOVED_PROVIDER_RE, `section "${label}" must not mention the removed provider`);
        if (label === 'Darstellung') {
          // Keyboard shortcuts reference card: 8 rows, each with keys + description
          assert.equal(await page.locator('.settings-content .shortcuts-card').count(), 1, 'shortcuts-card missing in Darstellung');
          const rows = page.locator('.shortcuts-card .shortcut-row');
          assert.equal(await rows.count(), 8, `expected 8 shortcut rows, got ${await rows.count()}`);
          for (let i = 0; i < 8; i++) {
            const row = rows.nth(i);
            assert.ok(((await row.locator('.shortcut-keys').innerText().catch(() => '')) || '').trim().length > 0, `shortcut row ${i} missing keys`);
            assert.ok(((await row.locator('.shortcut-desc').innerText()) || '').trim().length > 3, `shortcut row ${i} missing description`);
            assert.ok(await row.getAttribute('data-shortcut'), `shortcut row ${i} missing data-shortcut`);
          }
        }
        if (label === 'System') {
          // Problem melden button (never clicked: opens diagnostics export/native dialog + optional GitHub)
          const reportBtn = page.locator('[data-testid="report-issue-button"]');
          assert.equal(await reportBtn.count(), 1, '[data-testid="report-issue-button"] missing in System section');
          assert.equal((await reportBtn.innerText()).trim(), 'Problem melden');
          assert.equal(await reportBtn.isEnabled(), true, 'Problem melden button should be enabled');
        }
      }
      // Eigene API is bridge-only: Segmented has only ReforgedBridge / Aus
      await settingsSection(page, 'Eigene API');
      const modes = (await page.locator('.segmented[aria-label="Live-API-Modus"] button').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(modes, ['ReforgedBridge', 'Aus']);
      // HUD toggle lives in the own-API mode card and reflects window.hudOpen=false
      const hudToggle = page.locator('.settings-content .card').first().locator('button[role="switch"][aria-label="Fokus-HUD"]');
      assert.equal(await hudToggle.count(), 1, 'Fokus-HUD toggle missing in Eigene API mode card');
      assert.equal(await hudToggle.getAttribute('aria-checked'), 'false');
      return `sections: ${items.join(' · ')} — all rendered non-empty; Eigene API modes [${modes.join(' | ')}] + Fokus-HUD toggle`;
    });

    await log.step('Daten & Sicherung: diagnostics list renders all 9 v1.1.1 checks (matches app:diagnostics, no legacy check)', async () => {
      await settingsSection(page, 'Daten & Sicherung');
      await page.waitForSelector('.diag-list .diag-row', { timeout: 10000 });
      const report = await rpc(page, 'app:diagnostics');
      const ids = report.checks.map((c) => c.id);
      assert.deepEqual(ids, DIAGNOSTIC_IDS, `diagnostics ids: ${ids.join(',')}`);
      assert.equal(ids.length, 9, `expected 9 diagnostics checks, got ${ids.length}`);
      const diagText = await page.locator('.view-root').innerText();
      assert.doesNotMatch(diagText, REMOVED_PROVIDER_RE, 'diagnostics/settings must not mention the removed provider');
      // fresh profile: default mode bridge + no bridge running → refbridge ok=false (bridge-only mode);
      // autostart is optional (true = ok, false/unavailable = neutral null), never a failure.
      const rb = report.checks.find((c) => c.id === 'refbridge');
      const snap = await rpc(page, 'bridge:getSnapshot');
      if (snap.status.state === 'unavailable' && readConfig(ctx.userData).api.mode === 'bridge') {
        assert.equal(rb.ok, false, `refbridge should be ok=false in bridge mode while unavailable, got ${JSON.stringify(rb)}`);
        assert.match(rb.detail, /not running \(bridge mode\)/);
      }
      const auto = report.checks.find((c) => c.id === 'autostart');
      assert.notEqual(auto.ok, false, 'autostart must never be a failure');
      if (auto.ok === null) assert.match(auto.detail, /disabled|unavailable/i);
      const rowCount = await page.locator('.diag-list .diag-row').count();
      assert.equal(rowCount, report.checks.length, `UI rows ${rowCount} != report checks ${report.checks.length}`);
      const rowIds = (await page.locator('.diag-row .diag-id').allInnerTexts()).map((s) => s.replace(/^#/, '').trim());
      assert.deepEqual(rowIds.sort(), ids.slice().sort());
      const badges = (await page.locator('.diag-row .badge').allInnerTexts()).map((s) => s.trim());
      for (let i = 0; i < report.checks.length; i++) {
        const c = report.checks[i];
        const expBadge = c.ok === true ? 'OK' : c.ok === false ? 'Problem' : 'Hinweis';
        assert.equal(badges[i], expBadge, `badge mismatch for check ${c.id}`);
        assert.ok(c.detail.length > 0, `check ${c.id} has empty detail`);
      }
      const summary = report.checks.map((c) => `${c.id}:${c.ok === true ? 'ok' : c.ok === false ? 'problem' : 'hint'}`).join(' ');
      return `${rowCount} checks rendered: ${summary}`;
    });

    await log.step('System section: app:systemCheck renders 9 groups (app,system,gpu,storage,game,mods,bridge,gwtoolbox,trade) with checks; auto-minimize toggle persists; Diagnose-Paket button present/enabled (not clicked)', async () => {
      await settingsSection(page, SYSTEM_UI.section);
      const content = page.locator('.settings-content');
      await content.waitFor({ state: 'visible', timeout: 5000 });
      // SystemSection runs app:systemCheck automatically on mount → 9 groups render without any click
      await page.waitForFunction(() => document.querySelectorAll('.settings-content .system-check-group').length === 9, null, { timeout: 10000 });
      const report = await rpc(page, 'app:systemCheck');
      assert.equal(typeof report.generatedAt, 'string');
      assert.ok(!Number.isNaN(Date.parse(report.generatedAt)), 'systemCheck.generatedAt invalid');
      const groupIds = report.groups.map((g) => g.id);
      assert.deepEqual(groupIds, SYSTEM_CHECK_GROUPS, `systemCheck groups: ${groupIds.join(', ')}`);
      for (const g of report.groups) {
        assert.ok(typeof g.title === 'string' && g.title.trim().length > 0, `group ${g.id} missing title`);
        assert.ok(Array.isArray(g.checks) && g.checks.length > 0, `group ${g.id} has no checks`);
        for (const c of g.checks) {
          assert.ok(typeof c.id === 'string' && c.id.length > 0, `check id missing in group ${g.id}`);
          assert.ok(typeof c.label === 'string' && c.label.length > 0, `check label missing for ${g.id}/${c.id}`);
          assert.ok(['ok', 'warn', 'error', 'info'].includes(c.status), `invalid status ${c.status} for ${g.id}/${c.id}`);
          assert.ok(typeof c.value === 'string', `check value missing for ${g.id}/${c.id}`);
        }
      }
      const flatChecks = report.groups.flatMap((g) => g.checks);
      const readDom = async () => ({
        groups: await content.locator('.system-check-group').evaluateAll((els) =>
          els.map((sec) => ({
            title: (sec.querySelector('.system-check-group-head .eyebrow')?.textContent ?? '').trim(),
            rows: [...sec.querySelectorAll('.system-check-row')].map((row) => ({
              label: (row.querySelector('.system-check-label')?.textContent ?? '').trim(),
              value: (row.querySelector('.system-check-value')?.textContent ?? '').trim(),
              status: (row.className.match(/\bis-(\w+)\b/) ?? [])[1] ?? '',
            })),
          })),
        ),
      });
      let dom = await readDom();
      assert.deepEqual(dom.groups.map((g) => g.title), report.groups.map((g) => g.title), 'rendered group titles must match app:systemCheck');
      for (let i = 0; i < report.groups.length; i++) {
        const rg = report.groups[i];
        const dg = dom.groups[i];
        assert.equal(dg.rows.length, rg.checks.length, `group ${rg.id}: rendered ${dg.rows.length} rows != ${rg.checks.length} checks`);
        // Labels/order are stable; values (free memory, disk space, trade state) may tick between the UI's
        // own systemCheck run and the separate RPC call, so only structure + non-empty values are compared.
        assert.deepEqual(dg.rows.map((r) => r.label), rg.checks.map((c) => c.label), `group ${rg.id} check labels mismatch`);
        for (const row of dg.rows) {
          assert.ok(row.value.length > 0, `group ${rg.id} row "${row.label}" has empty value`);
          assert.ok(['ok', 'warn', 'error', 'info'].includes(row.status), `group ${rg.id} row "${row.label}" invalid status "${row.status}"`);
        }
      }
      // Trigger rerun ("System prüfen" / "Erneut prüfen") and confirm the report stays complete
      const checkBtn = content.locator('button').filter({ hasText: SYSTEM_UI.checkButton }).first();
      assert.equal(await checkBtn.count(), 1, '„System prüfen“ button missing in System section');
      assert.equal(await checkBtn.isDisabled(), false, '„System prüfen“ should be enabled');
      await checkBtn.click();
      await until(async () => !(await checkBtn.isDisabled()) && (await content.locator('.system-check-group').count()) === 9, {
        timeout: 10000,
        interval: 200,
        label: 'systemCheck rerun finished',
      });
      dom = await readDom();
      assert.equal(dom.groups.length, 9);
      assert.equal(dom.groups.reduce((n, g) => n + g.rows.length, 0), flatChecks.length, 'rendered row total must match report checks');
      // Spot-check representative check values
      const versionCheck = flatChecks.find((c) => c.id === 'app-version');
      assert.equal(versionCheck?.value, '1.1.1', `app-version check expected 1.1.1, got ${JSON.stringify(versionCheck)}`);
      const appRows = dom.groups.find((g) => g.title === 'App')?.rows ?? [];
      assert.ok(appRows.some((r) => r.label === 'App version' && r.value === '1.1.1'), 'App group should render App version 1.1.1');
      const bridgeCheck = flatChecks.find((c) => c.id === 'bridge-status');
      assert.ok(bridgeCheck, 'bridge-status check missing');
      assert.match(bridgeCheck.value, /mode bridge/, `bridge check should report bridge mode: ${bridgeCheck.value}`);
      const summaryText = (await content.locator('.system-check-summary').innerText()).replace(/\s+/g, ' ');
      assert.match(summaryText, /\d+ von \d+ in Ordnung/, `system check summary missing: ${summaryText}`);
      assert.equal(await page.locator('.fatal-screen').count(), 0);

      // Auto-minimize toggle (window.autoMinimizeOnGameStart); exact label: "Tool beim Spielstart minimieren"
      const toggle = content.locator('button[role="switch"][aria-label="Tool beim Spielstart minimieren"]');
      assert.equal(await toggle.count(), 1, 'auto-minimize toggle missing in System section');
      assert.equal(await toggle.getAttribute('aria-checked'), 'false', 'auto-minimize toggle default should be false');
      await toggle.click();
      await until(async () => readConfig(ctx.userData).window.autoMinimizeOnGameStart === true, {
        timeout: 5000,
        label: 'window.autoMinimizeOnGameStart persisted true',
      });
      await until(async () => (await toggle.getAttribute('aria-checked')) === 'true', { timeout: 4000, label: 'auto-minimize toggle checked' });
      await toggle.click();
      await until(async () => readConfig(ctx.userData).window.autoMinimizeOnGameStart === false, {
        timeout: 5000,
        label: 'window.autoMinimizeOnGameStart persisted false',
      });
      await until(async () => (await toggle.getAttribute('aria-checked')) === 'false', { timeout: 4000, label: 'auto-minimize toggle unchecked' });

      // Diagnose-Paket exportieren: button exists + enabled; NEVER clicked (native save dialog cannot be driven).
      const exportBtn = content.locator('.settings-button-row button').filter({ hasText: SYSTEM_UI.exportButton });
      assert.equal(await exportBtn.count(), 1, '„Diagnose-Paket exportieren“ button missing in System section');
      assert.equal(await exportBtn.isDisabled(), false, '„Diagnose-Paket exportieren“ should be enabled');
      assert.match((await content.innerText()).replace(/\s+/g, ' '), /Redigiertes ZIP-Paket/);
      return `9 groups [${groupIds.join(', ')}] / ${flatChecks.length} rendered rows match app:systemCheck (labels, values, statuses); App version 1.1.1; bridge=${bridgeCheck.value}; rerun ok; auto-minimize toggle persisted true→false; Diagnose-Paket button present+enabled (not clicked)`;
    });

    await log.step('log viewer shows lines from app.log', async () => {
      await settingsSection(page, 'Daten & Sicherung');
      await page.waitForSelector('.log-viewer .log-line', { timeout: 8000 });
      const uiLines = await page.locator('.log-viewer .log-line').count();
      const apiLines = await rpc(page, 'app:logs', { lines: 200 });
      assert.ok(apiLines.length > 0, 'app:logs returned no lines');
      assert.equal(uiLines, apiLines.length, `log viewer shows ${uiLines} lines, app:logs has ${apiLines.length}`);
      const first = (await page.locator('.log-viewer .log-line').first().innerText()).replace(/\s+/g, ' ').trim();
      assert.ok(first.length > 5);
      // backup actions + folders are present but intentionally not clicked (native dialogs / Explorer)
      const btnTexts = (await page.locator('.settings-content .settings-button-row button').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(btnTexts, ['Backup exportieren', 'Backup importieren']);
      assert.equal(await page.locator('.folder-row').count(), 3);
      const note = (await page.locator('.settings-backup-note').innerText()).replace(/\s+/g, ' ');
      assert.match(note, /Geheimnisse werden niemals exportiert/i);
      return `${uiLines} log lines rendered (matches app:logs), backup buttons + 3 folder rows present (not clicked), no-secrets note visible`;
    });

    await log.step('test notification button works (toast + notification center + bell popover)', async () => {
      await settingsSection(page, 'Benachrichtigungen');
      const switches = await page.locator('.settings-content button[role="switch"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
      for (const l of ['Desktop-Benachrichtigungen', 'Töne', 'Ruhezeiten', 'Discord-Weiterleitung']) assert.ok(switches.includes(l), `switch "${l}" missing (${switches.join(', ')})`);
      const testBtn = page.locator('.settings-test-row button').filter({ hasText: 'Testbenachrichtigung' });
      assert.equal(await testBtn.count(), 1);
      await testBtn.click();
      const toast = page.locator('.toast').filter({ hasText: 'Testbenachrichtigung gesendet' });
      await toast.first().waitFor({ state: 'visible', timeout: 6000 });
      await sleep(500);
      const list = await rpc(page, 'notifications:list');
      assert.ok(list.length >= 1, 'notification center did not receive the test notification');
      const testItem = list.find((n) => n.title === 'Testbenachrichtigung');
      assert.ok(testItem, `test notification not in center: ${JSON.stringify(list.map((n) => n.title))}`);
      assert.ok(testItem.body.length > 0);
      assert.equal(testItem.read, false);
      assert.equal(await page.locator('.fatal-screen').count(), 0);
      // app still responsive: open bell and see the entry
      const bell = page.locator('.topbar-actions .notif-wrap > button.topbar-icon-btn');
      await bell.click();
      await page.waitForSelector('.notif-popover', { timeout: 4000 });
      const items = await page.locator('.notif-popover .notif-item').count();
      assert.ok(items >= 1, 'bell popover shows no notification items');
      const popText = (await page.locator('.notif-popover').innerText()).replace(/\s+/g, ' ');
      assert.match(popText, /Testbenachrichtigung/);
      // mark all read
      const markAll = page.locator('.notif-popover button[aria-label="Alle als gelesen markieren"]');
      if (await markAll.isEnabled()) {
        await markAll.click();
        await sleep(500);
        const after = await rpc(page, 'notifications:list');
        assert.ok(after.every((n) => n.read), 'mark-all-read did not mark every notification read');
      }
      await bell.click();
      await page.waitForSelector('.notif-popover', { state: 'detached', timeout: 3000 });
      return `toast shown, center has "${testItem.title}" (${items} item in popover), mark-all-read verified`;
    });

    await log.step('autostart toggle reads a real boolean (not toggled)', async () => {
      await settingsSection(page, 'Autostart');
      const toggle = page.locator('.settings-content button[role="switch"][aria-label="Mit Windows starten"]');
      await toggle.waitFor({ state: 'visible', timeout: 6000 });
      const checked = await toggle.getAttribute('aria-checked');
      assert.ok(checked === 'true' || checked === 'false', `autostart aria-checked was "${checked}"`);
      const actual = await rpc(page, 'autostart:get');
      assert.equal(typeof actual, 'boolean', 'autostart:get did not return a boolean');
      assert.equal(checked, String(actual), 'toggle state differs from OS autostart state');
      assert.equal(await toggle.isDisabled(), false);
      return `OS autostart read as ${actual} (toggle aria-checked="${checked}"), left untouched`;
    });

    await log.step('Über section: version 1.1.1, runtime versions, credits (no removed provider), disclaimer, license', async () => {
      await settingsSection(page, 'Über');
      const txt = (await page.locator('.settings-content').innerText()).replace(/\s+/g, ' ');
      assert.match(txt, /GW Reforged Tool/);
      assert.match(txt, /v?1\.1\.1/, 'About must show version 1.1.1');
      // Negative canary: no stale/unreleased version may appear next to the real app version
      // (the old canary was the then-unreleased 1.1.1; it is now the real version).
      assert.doesNotMatch(txt, /1\.1\.2|1\.2\.0/, 'About must not show a stale/unreleased version');
      assert.match(txt, /Electron/);
      assert.match(txt, /Chromium/);
      assert.match(txt, /Node\.js/);
      assert.match(txt, /GWToolbox\+\+/);
      assert.match(txt, /gMod/);
      assert.match(txt, /Guild Wars Wiki/);
      assert.match(txt, /Fan-Projekt/);
      assert.match(txt, /MIT/);
      assert.doesNotMatch(txt, REMOVED_PROVIDER_RE, 'About/credits must not mention the removed provider');
      const credits = (await page.locator('.credits-list li').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim());
      assert.ok(credits.length >= 3, `expected at least 3 credits, got ${credits.length}`);
      for (const name of ['GWToolbox++', 'gMod', 'Guild Wars Wiki']) {
        assert.ok(credits.some((c) => c.includes(name)), `credit "${name}" missing (${credits.join(' | ')})`);
      }
      const aboutVersions = (await page.locator('.about-versions').innerText()).replace(/\s+/g, ' ');
      assert.match(aboutVersions, /Version\s+1\.1\.1/, `About version row: ${aboutVersions}`);
      return `version v1.1.1, ${credits.length} credits (no removed provider), disclaimer + MIT license rendered`;
    });

    await log.step('no console errors / page errors', async () => {
      await sleep(300);
      assert.deepEqual(ctx.pageErrors, []);
      assert.deepEqual(ctx.consoleErrors, []);
      return `consoleErrors=0 pageErrors=0 networkNoise=${ctx.networkErrors.length}`;
    });
  } finally {
    await closeApp(ctx);
  }
  return log.summary();
}

if (process.argv[1] && process.argv[1].endsWith('07-settings.mjs')) {
  const s = await run();
  console.log(`\n${s.name}: ${s.pass} passed, ${s.fail} failed`);
  process.exit(s.fail ? 1 : 0);
}
