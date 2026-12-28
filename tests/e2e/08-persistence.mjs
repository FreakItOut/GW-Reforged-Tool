// Flow 8 — Persistence across restart (config / alerts / builds / theme / language / sidebar) + fresh-profile onboarding
import {
  launchApp,
  closeApp,
  relaunch,
  carryErrors,
  waitReady,
  dismissOnboardingIfPresent,
  navTo,
  settingsSection,
  rpc,
  createLogger,
  readConfig,
  readUserFile,
  sleep,
  assert,
} from './lib/harness.mjs';

async function openTab(page, id) {
  await page.locator(`#trade-tab-${id}`).click();
  await page.locator(`#trade-panel-${id}`).waitFor({ state: 'visible', timeout: 4000 });
  await sleep(300);
}

export async function run() {
  const log = createLogger('08-persistence');

  // ───────── Profile A: seed through the UI, restart, verify ─────────
  let ctx = await launchApp({ tag: 'persist' });
  try {
    let page = ctx.page;
    await waitReady(page);
    let shown = await dismissOnboardingIfPresent(page);
    assert.equal(shown, true, 'fresh profile A should show onboarding');

    await log.step('seed via UI: alert + build + theme (light/jade) + language EN + collapsed sidebar', async () => {
      // alert
      await navTo(page, 'trade');
      await openTab(page, 'alerts');
      await page.locator('#trade-panel-alerts button').filter({ hasText: 'Neuer Alert' }).first().click();
      await page.locator('#alert-name').waitFor({ state: 'visible', timeout: 4000 });
      await page.locator('#alert-name').fill('QA Jade Alert');
      await page.locator('#alert-pattern').fill('jade');
      await page.locator('.alert-editor-foot button.btn-primary').click();
      await page.locator('.alert-rule .alert-rule-name').filter({ hasText: 'QA Jade Alert' }).waitFor({ state: 'visible', timeout: 5000 });
      // build
      await navTo(page, 'builds');
      await page.locator('.page-actions button').filter({ hasText: 'Neuer Build' }).first().click();
      await page.locator('.editor-name').waitFor({ state: 'visible', timeout: 4000 });
      await page.locator('.editor-name').fill('QA Persist Build');
      await page.locator('.skill-slot-empty').nth(0).click();
      await page.locator('#skill-picker-title').waitFor({ state: 'visible', timeout: 4000 });
      await page.locator('.skill-picker-modal input[aria-label="Skills durchsuchen"]').fill('Fireball');
      await sleep(350);
      const row = page.locator('.skill-picker-modal .picker-row').first();
      assert.match((await row.locator('.picker-row-name .truncate').innerText()).trim(), /Fireball/);
      await row.click();
      await sleep(300);
      await page.locator('.skill-picker-modal button[aria-label="Schließen"]').click();
      await page.locator('#skill-picker-title').waitFor({ state: 'hidden', timeout: 3000 });
      await page.locator('.editor-actions button').filter({ hasText: 'Speichern' }).click();
      await page.locator('.library-item .library-item-name').filter({ hasText: 'QA Persist Build' }).waitFor({ state: 'visible', timeout: 6000 });
      // theme + language + sidebar
      await navTo(page, 'settings');
      await page.locator('.segmented[aria-label="Design-Modus"] button').filter({ hasText: 'Hell' }).click();
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 5000 });
      await page.locator('.accent-card.swatch-jade').click();
      await page.waitForFunction(() => document.documentElement.dataset.accent === 'jade', null, { timeout: 5000 });
      await page.locator('.segmented[aria-label="Sprache"] button').filter({ hasText: 'English' }).click();
      await page.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 5000 });
      await page.locator('button.nav-collapse').click();
      await page.waitForSelector('.app-shell.sidebar-collapsed', { timeout: 5000 });
      await sleep(900); // lastView debounce (500 ms) + config writes
      const cfg = readConfig(ctx.userData);
      assert.equal(cfg.theme.mode, 'light');
      assert.equal(cfg.theme.accent, 'jade');
      assert.equal(cfg.locale, 'en');
      assert.equal(cfg.window.sidebarCollapsed, true);
      assert.equal(cfg.window.onboardingDone, true);
      assert.equal(cfg.trade.alerts.length, 1);
      assert.equal(cfg.trade.alerts[0].name, 'QA Jade Alert');
      assert.equal(cfg.trade.alerts[0].pattern, 'jade');
      assert.equal(JSON.parse(readUserFile(ctx.userData, 'builds.json')).length, 1);
      return `config.json seeded: theme=light/jade, locale=en, sidebarCollapsed=true, alerts=1, builds=1, lastView=${cfg.window.lastView}`;
    });

    await log.step('restart same userData → no onboarding; config/alerts/builds/theme survive', async () => {
      const old = ctx;
      ctx = await relaunch(ctx);
      carryErrors(old, ctx);
      page = ctx.page;
      await waitReady(page);
      await sleep(500);
      assert.equal(await page.locator('#onboarding-title').count(), 0, 'onboarding shown again on configured profile');
      const state = await page.evaluate(() => ({
        theme: document.documentElement.dataset.theme,
        accent: document.documentElement.dataset.accent,
        lang: document.documentElement.lang,
        accentVar: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
        collapsed: !!document.querySelector('.app-shell.sidebar-collapsed'),
        topbar: (document.querySelector('.topbar-view')?.textContent ?? '').trim(),
      }));
      assert.equal(state.theme, 'light');
      assert.equal(state.accent, 'jade');
      assert.equal(state.lang, 'en');
      assert.equal(state.accentVar.toLowerCase(), '#0d856d');
      assert.equal(state.collapsed, true, 'collapsed sidebar not restored');
      // alerts
      await navTo(page, 'trade');
      await openTab(page, 'alerts');
      const rules = (await page.locator('.alert-rule .alert-rule-name').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(rules, ['QA Jade Alert']);
      // builds
      await navTo(page, 'builds');
      await page.waitForSelector('.library-item', { timeout: 5000 });
      const builds = (await page.locator('.library-item .library-item-name').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(builds, ['QA Persist Build']);
      const code = (await page.locator('.template-code').innerText()).trim();
      assert.match(code, /^[A-Za-z0-9+/=]{10,}$/);
      const saved = JSON.parse(readUserFile(ctx.userData, 'builds.json'))[0];
      assert.equal(code, saved.code);
      // second restart still clean
      const old2 = ctx;
      ctx = await relaunch(ctx);
      carryErrors(old2, ctx);
      page = ctx.page;
      await waitReady(page);
      assert.equal(await page.locator('#onboarding-title').count(), 0, 'onboarding re-appeared after second restart');
      assert.equal(readConfig(ctx.userData).window.onboardingDone, true);
      return `after restart: theme=${state.theme}/${state.accent} (${state.accentVar}), lang=${state.lang}, collapsed=${state.collapsed}, alert="${rules[0]}", build="${builds[0]}" code=${code}; second restart clean`;
    });

    await log.step('no console errors / page errors (profile A)', async () => {
      await sleep(300);
      assert.deepEqual(ctx.pageErrors, []);
      assert.deepEqual(ctx.consoleErrors, []);
      return `consoleErrors=0 pageErrors=0 networkNoise=${ctx.networkErrors.length}`;
    });
  } finally {
    await closeApp(ctx);
  }

  // ───────── Profile B: fresh userData shows first-run onboarding again ─────────
  let ctxB = await launchApp({ tag: 'persist-fresh' });
  try {
    const page = ctxB.page;
    await waitReady(page);
    await log.step('fresh userData → onboarding shown again, defaults, empty data', async () => {
      const title = page.locator('#onboarding-title');
      await title.waitFor({ state: 'visible', timeout: 5000 });
      const text = (await page.locator('.onboarding-modal').innerText()).replace(/\s+/g, ' ');
      assert.match(text, /Los geht/);
      const before = readConfig(ctxB.userData);
      assert.equal(before.window.onboardingDone, false, 'fresh config should have onboardingDone=false');
      assert.equal(before.theme.mode, 'dark');
      assert.equal(before.theme.accent, 'gold');
      assert.equal(before.locale, 'de');
      assert.equal(before.window.sidebarCollapsed, false);
      assert.equal(before.trade.alerts.length, 0);
      assert.equal(readUserFile(ctxB.userData, 'builds.json') === null ? 0 : JSON.parse(readUserFile(ctxB.userData, 'builds.json')).length, 0);
      assert.equal(await page.locator('.app-shell.sidebar-collapsed').count(), 0);
      // dismiss persists
      await page.locator('.onboarding-actions button').last().click();
      await title.waitFor({ state: 'hidden', timeout: 5000 });
      await sleep(400);
      assert.equal(readConfig(ctxB.userData).window.onboardingDone, true);
      return `onboarding re-shown on fresh profile (${text.slice(0, 48)}…), defaults dark/gold/de, no alerts/builds, dismissal persisted`;
    });

    await log.step('no console errors / page errors (profile B)', async () => {
      await sleep(300);
      assert.deepEqual(ctxB.pageErrors, []);
      assert.deepEqual(ctxB.consoleErrors, []);
      return `consoleErrors=0 pageErrors=0`;
    });
  } finally {
    await closeApp(ctxB);
  }

  return log.summary();
}

if (process.argv[1] && process.argv[1].endsWith('08-persistence.mjs')) {
  const s = await run();
  console.log(`\n${s.name}: ${s.pass} passed, ${s.fail} failed`);
  process.exit(s.fail ? 1 : 0);
}
