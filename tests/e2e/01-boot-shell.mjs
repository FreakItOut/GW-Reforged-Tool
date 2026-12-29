// Flow 1 — Boot & shell (real Electron)
import { launchApp, closeApp, waitReady, dismissOnboardingIfPresent, navTo, inspectView, createLogger, readConfig, VIEWS, sleep, assert } from './lib/harness.mjs';

export async function run() {
  const log = createLogger('01-boot-shell');
  const ctx = await launchApp({ tag: 'boot' });
  try {
    const page = ctx.page;
    await waitReady(page);

    await log.step('window visible with brand + title', async () => {
      const title = await page.title();
      assert.equal(title, 'GW Reforged Tool');
      const info = await ctx.electronApp.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows()[0];
        return { visible: w.isVisible(), count: BrowserWindow.getAllWindows().length, bounds: w.getBounds() };
      });
      assert.equal(info.visible, true);
      assert.equal(info.count, 1);
      const brand = (await page.locator('.sidebar-brand').innerText()).trim();
      assert.match(brand, /REFORGED/i);
      assert.equal(await page.locator('.fatal-screen').count(), 0);
      // real Electron bridge, not the browser demo bridge
      const bridgeOk = await page.evaluate(() => !!window.gw && typeof window.gw.invoke === 'function');
      assert.equal(bridgeOk, true, 'window.gw bridge missing');
      const demoPill = await page.locator('.demo-pill').count();
      assert.equal(demoPill, 0, 'demo bridge pill must not show in Electron');
      return `visible=${info.visible} ${info.bounds.width}x${info.bounds.height} brand="${brand.replace(/\s+/g, ' ')}"`;
    });

    await log.step('status cluster a11y (role=group) + status-dot[data-shape] values', async () => {
      const cluster = page.locator('aside.sidebar .status-cluster');
      assert.equal(await cluster.count(), 1, 'sidebar .status-cluster missing');
      assert.equal(await cluster.getAttribute('role'), 'group', '.status-cluster must expose role=group');
      assert.ok(((await cluster.getAttribute('aria-label')) ?? '').length > 0, '.status-cluster needs an aria-label');
      const dots = await cluster.locator('.status-dot[data-shape]').evaluateAll((els) =>
        els.map((e) => ({ shape: e.getAttribute('data-shape'), cls: e.className })),
      );
      assert.ok(dots.length >= 3, `expected >=3 status-dot[data-shape] dots, got ${dots.length}`);
      const allowed = ['online', 'activity', 'warning', 'error', 'idle', 'accent'];
      for (const d of dots) assert.ok(allowed.includes(d.shape), `invalid status-dot data-shape "${d.shape}" (${d.cls})`);
      const rows = await cluster.locator('.status-row').count();
      assert.equal(rows, 3, `expected 3 status rows (game/api/trade), got ${rows}`);
      return `role=group aria-label="${await cluster.getAttribute('aria-label')}", ${dots.length} dots shapes=[${dots.map((d) => d.shape).join(', ')}]`;
    });

    await log.step('onboarding shown on fresh profile (checklist items + statuses) and dismissal persists', async () => {
      const title = page.locator('#onboarding-title');
      await title.waitFor({ state: 'visible', timeout: 5000 });
      // Onboarding checklist: 3 items (game / gwtoolbox / bridge) with data-status ok|warn|neutral
      const checklist = page.locator('[data-testid="onboarding-checklist"]');
      await checklist.waitFor({ state: 'visible', timeout: 4000 });
      assert.match((await checklist.innerText()).replace(/\s+/g, ' '), /\d+ von 3 bereit/);
      const checks = await checklist.locator('[data-check]').evaluateAll((els) =>
        els.map((e) => ({ id: e.getAttribute('data-check'), status: e.getAttribute('data-status'), text: (e.textContent ?? '').trim() })),
      );
      assert.deepEqual(checks.map((c) => c.id).sort(), ['bridge', 'game', 'gwtoolbox'], `checklist ids: ${checks.map((c) => c.id).join(',')}`);
      for (const c of checks) {
        assert.ok(['ok', 'warn', 'neutral'].includes(c.status), `checklist item ${c.id} has invalid data-status "${c.status}"`);
        assert.ok(c.text.length > 5, `checklist item ${c.id} has no text`);
      }
      assert.ok(['ok', 'warn'].includes(checks.find((c) => c.id === 'game').status), 'game checklist item must be ok or warn on a fresh profile');
      const shown = await dismissOnboardingIfPresent(page);
      assert.equal(shown, true, 'first-run onboarding was not shown on a fresh userData dir');
      const cfg = readConfig(ctx.userData);
      assert.equal(cfg.window.onboardingDone, true);
      assert.equal(await page.locator('#onboarding-title').count(), 0);
      return `checklist [${checks.map((c) => `${c.id}:${c.status}`).join(', ')}], onboardingDone=${cfg.window.onboardingDone}`;
    });

    await log.step('every nav item opens its view without error boundary / blank content', async () => {
      const report = [];
      for (const v of VIEWS) {
        await navTo(page, v.id);
        const info = await inspectView(page);
        assert.equal(info.fatal, false, `${v.id}: fatal screen shown`);
        assert.ok(info.textLen > 150, `${v.id}: view looks blank (textLen=${info.textLen})`);
        assert.ok(info.headings.length >= 1, `${v.id}: no heading rendered`);
        assert.equal(info.overflowX, 0, `${v.id}: horizontal overflow ${info.overflowX}px`);
        const active = await page.locator(`.topbar-view`).innerText();
        assert.equal(active.trim(), v.de, `${v.id}: topbar title mismatch`);
        const activeNav = await page.locator('aside.sidebar button.nav-item[aria-current="page"]').count();
        assert.equal(activeNav, 1, `${v.id}: expected exactly one active nav item`);
        report.push(`${v.id}(${info.textLen}c)`);
      }
      return report.join(' ');
    });

    await log.step('sidebar collapse persists (config + reload)', async () => {
      await navTo(page, 'dashboard');
      await page.locator('button.nav-collapse').click();
      await page.waitForSelector('.app-shell.sidebar-collapsed', { timeout: 5000 });
      assert.equal(await page.locator('aside.sidebar.is-collapsed').count(), 1);
      await sleep(300);
      assert.equal(readConfig(ctx.userData).window.sidebarCollapsed, true);
      // collapsed rail still navigates via aria-labels
      await navTo(page, 'mods');
      const top = (await page.locator('.topbar-view').innerText()).trim();
      assert.equal(top, 'Mods');
      await page.reload();
      await waitReady(page);
      assert.equal(await page.locator('.app-shell.sidebar-collapsed').count(), 1, 'collapse not restored after reload');
      await page.locator('button.nav-collapse').click();
      await page.waitForFunction(() => !document.querySelector('.app-shell.sidebar-collapsed'), null, { timeout: 5000 });
      await sleep(300);
      assert.equal(readConfig(ctx.userData).window.sidebarCollapsed, false);
      assert.equal(await page.locator('aside.sidebar.is-collapsed').count(), 0);
      return 'collapsed → reload → still collapsed → expanded';
    });

    await log.step('command palette (Ctrl+K → search → Enter navigates)', async () => {
      await navTo(page, 'dashboard');
      await page.keyboard.press('Control+K');
      await page.waitForSelector('.palette', { timeout: 4000 });
      const input = page.locator('.palette-input');
      assert.equal(await input.count(), 1);
      await input.fill('Einstellungen');
      await sleep(250);
      const first = page.locator('.palette-item').first();
      const firstText = (await first.innerText()).replace(/\s+/g, ' ');
      assert.match(firstText, /Einstellungen/);
      // Press Enter on the palette input itself (focus is re-asserted; page.keyboard could race a late focus restore under load).
      await input.press('Enter');
      await page.waitForSelector('.palette', { state: 'detached', timeout: 4000 });
      await page.waitForFunction(() => (document.querySelector('.topbar-view')?.textContent ?? '').trim() === 'Einstellungen', null, { timeout: 5000 });
      // Esc closes
      await page.keyboard.press('Control+K');
      await page.waitForSelector('.palette', { timeout: 4000 });
      await page.keyboard.press('Escape');
      await page.waitForSelector('.palette', { state: 'detached', timeout: 4000 });
      // quick action: search for theme command and run it? Keep read-only: search "Builds" navigates via arrow/Enter
      await page.keyboard.press('Control+K');
      await page.waitForSelector('.palette', { timeout: 4000 });
      await page.locator('.palette-input').fill('Kompass');
      await sleep(250);
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => (document.querySelector('.topbar-view')?.textContent ?? '').trim() === 'Kompass', null, { timeout: 5000 });
      return `firstResult="${firstText.slice(0, 40)}…" navigated to Einstellungen, Esc closed, second search → Kompass`;
    });

    await log.step('notification bell opens popover', async () => {
      const bell = page.locator('.topbar-actions .notif-wrap > button.topbar-icon-btn');
      assert.equal(await bell.count(), 1);
      await bell.click();
      await page.waitForSelector('.notif-popover', { timeout: 4000 });
      const role = await page.locator('.notif-popover').getAttribute('role');
      assert.equal(role, 'dialog');
      const head = (await page.locator('.notif-popover .notif-head').innerText()).trim();
      assert.ok(head.length > 0);
      await bell.click();
      await page.waitForSelector('.notif-popover', { state: 'detached', timeout: 4000 });
      return `popover title "${head.replace(/\s+/g, ' ')}"`;
    });

    await log.step('quick launch button present (not clicked)', async () => {
      const quick = page.locator('.topbar-actions .quick-btn');
      assert.equal(await quick.count(), 1);
      const text = (await quick.innerText()).trim();
      assert.match(text, /Spielen/);
      assert.equal(await quick.isEnabled(), true);
      return `button "${text}" present, enabled, left untouched`;
    });

    await log.step('no console errors / unhandled page errors during shell flow', async () => {
      await sleep(500);
      assert.deepEqual(ctx.pageErrors, [], `pageErrors: ${JSON.stringify(ctx.pageErrors)}`);
      assert.deepEqual(ctx.consoleErrors, [], `consoleErrors: ${JSON.stringify(ctx.consoleErrors)}`);
      return `consoleErrors=0 pageErrors=0 networkNoise=${ctx.networkErrors.length}`;
    });
  } finally {
    await closeApp(ctx);
  }
  return log.summary();
}

if (process.argv[1] && process.argv[1].endsWith('01-boot-shell.mjs')) {
  const s = await run();
  console.log(`\n${s.name}: ${s.pass} passed, ${s.fail} failed`);
  process.exit(s.fail ? 1 : 0);
}
