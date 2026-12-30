// Flow 9 — Acceptance screenshots (real Electron) into docs/screenshots/electron + layout checks (1440×900, 1280×800)
// plus the curated public release sets (v1.1.0): docs/screenshots/v1.1.0/{de,en}/01..09 (flow 10 adds 10-kompass-bridge).
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  launchApp,
  closeApp,
  waitReady,
  dismissOnboardingIfPresent,
  navTo,
  settingsSection,
  resizeMain,
  inspectView,
  createLogger,
  shot,
  saveScreenshot,
  rpc,
  SHOT_DIR,
  RELEASE_SHOT_DIR,
  sleep,
  VIEWS,
  assert,
} from './lib/harness.mjs';

const REF_CODE = 'OwFj0xfzITOMMMHMie4O0kxZ6PA';

async function scrollTop(page) {
  await page.evaluate(() => {
    const m = document.querySelector('.app-content');
    if (m) m.scrollTop = 0;
  });
}

async function clearToasts(page) {
  // Dismiss action-feedback toasts so acceptance screenshots show the resting UI.
  for (let i = 0; i < 12; i++) {
    const closer = page.locator('.toast-viewport .toast .toast-close').first();
    if ((await closer.count()) === 0) break;
    await closer.click({ timeout: 800 }).catch(() => {});
    await sleep(120);
  }
  await page.waitForFunction(() => document.querySelectorAll('.toast-viewport .toast').length === 0, null, { timeout: 3000 }).catch(() => {});
  await sleep(150);
}

async function capture(page, log, name, { wait = 450 } = {}) {
  await scrollTop(page);
  await clearToasts(page);
  await sleep(wait);
  const info = await inspectView(page);
  const file = await shot(page, name);
  log.note(
    `shot ${name}.png — headings=${info.headings.length} overflowX=${info.overflowX} offscreen=${info.offscreen.length} clipped=${info.clipped.length}` +
      (info.offscreen.length ? ` OFFSCREEN:${JSON.stringify(info.offscreen.slice(0, 3))}` : '') +
      (info.clipped.length ? ` CLIPPED:${JSON.stringify(info.clipped.slice(0, 4))}` : ''),
  );
  return { name, file, info };
}

/** Curated release screenshot into docs/screenshots/v1.1.0/<locale>/<name> (strict layout: no overflow/offscreen/fatal). */
async function captureRelease(page, log, locale, name, { wait = 500 } = {}) {
  await scrollTop(page);
  await clearToasts(page);
  await sleep(wait);
  const info = await inspectView(page);
  assert.equal(info.fatal, false, `${locale}/${name}: fatal screen present`);
  assert.equal(info.overflowX, 0, `${locale}/${name}: horizontal overflow ${info.overflowX}px`);
  assert.equal(info.offscreen.length, 0, `${locale}/${name}: offscreen elements ${JSON.stringify(info.offscreen.slice(0, 3))}`);
  const langSel = page.locator('aside.sidebar select[data-testid="sidebar-language"]');
  assert.equal(await langSel.count(), 1, `${locale}/${name}: sidebar language dropdown missing`);
  assert.equal(await langSel.isVisible(), true, `${locale}/${name}: sidebar language dropdown not visible (sidebar must be visible)`);
  // Release screenshots must be taken at default font scale 1.0 (no CSS zoom)
  assert.equal(await page.evaluate(() => document.documentElement.dataset.fontScale), '1', `${locale}/${name}: fontScale must be 1.0 for release screenshots`);
  const dir = path.join(RELEASE_SHOT_DIR, locale);
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  await saveScreenshot(page, file);
  const size = (await fsp.stat(file)).size;
  assert.ok(size > 5000, `${locale}/${name}: suspiciously small screenshot (${size} bytes)`);
  log.note(`release shot ${locale}/${name} — ${size} bytes, overflowX=0 offscreen=0 clipped=${info.clipped.length}`);
  return { locale, name, file, size };
}

export async function run() {
  const log = createLogger('09-screenshots');
  const shots = [];
  await fsp.mkdir(SHOT_DIR, { recursive: true });
  const ctx = await launchApp({ tag: 'shots', noHud: true });
  try {
    const page = ctx.page;
    await waitReady(page);
    await resizeMain(ctx, 1440, 900);
    // onboarding is shown on this fresh profile — capture it before dismissing
    await page.waitForSelector('#onboarding-title', { timeout: 5000 }).catch(() => {});
    await sleep(450);
    await shot(page, '00-onboarding-dark-1440x900');
    log.note('shot 00-onboarding-dark-1440x900.png — first-run onboarding modal');
    await dismissOnboardingIfPresent(page);
    const bounds = await ctx.electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
    const viewport = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
    log.note(`window bounds ${bounds.width}x${bounds.height}, renderer viewport ${viewport.w}x${viewport.h}`);

    // ── Seed content through the UI ────────────────────────────────
    await log.step('seed: import reference build (saved), create trade alert', async () => {
      await navTo(page, 'builds');
      await page.locator('#empty-import-code').fill(REF_CODE);
      await page.locator('.editor-empty-import button').filter({ hasText: 'Übernehmen' }).click();
      await page.locator('.editor-name').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('.editor-name').fill('QA Referenz-Build');
      await sleep(300);
      await page.locator('.editor-actions button').filter({ hasText: 'Speichern' }).click();
      await page.locator('.library-item .library-item-name').filter({ hasText: 'QA Referenz-Build' }).waitFor({ state: 'visible', timeout: 6000 });
      await navTo(page, 'trade');
      await page.locator('#trade-tab-alerts').click();
      await page.locator('#trade-panel-alerts').waitFor({ state: 'visible', timeout: 4000 });
      await page.locator('#trade-panel-alerts button').filter({ hasText: 'Neuer Alert' }).first().click();
      await page.locator('#alert-name').waitFor({ state: 'visible', timeout: 4000 });
      await page.locator('#alert-name').fill('Ecto-Ankauf');
      await page.locator('#alert-pattern').fill('ecto');
      await sleep(250);
      await page.locator('.alert-editor-foot button.btn-primary').click();
      await page.locator('.alert-rule .alert-rule-name').filter({ hasText: 'Ecto-Ankauf' }).waitFor({ state: 'visible', timeout: 5000 });
      await sleep(400);
      return 'saved build "QA Referenz-Build" + alert "Ecto-Ankauf"';
    });

    // ── Dark / Gold, 1440×900 ──────────────────────────────────────
    await log.step('capture dashboard/game/mods/trade/events/builds/kompass/wiki/settings (dark, gold, 1440×900)', async () => {
      await navTo(page, 'dashboard');
      await sleep(1200); // let ticker / live data settle
      shots.push(await capture(page, log, '01-dashboard-dark-1440x900'));
      // ModLoadoutCard lives below the fold: verify + capture its neutral "never applied" state
      const modCard = page.locator('.mods-card');
      await modCard.scrollIntoViewIfNeeded();
      await sleep(400);
      const modState = modCard.locator('.mods-state');
      assert.match((await modState.getAttribute('class')) ?? '', /\bis-neutral\b/, 'dashboard ModLoadoutCard should be neutral on a fresh profile');
      assert.equal((await modState.locator('.mods-state-title').innerText()).trim(), 'Kein Loadout angewendet');
      await clearToasts(page);
      await shot(page, '01b-dashboard-mod-loadout-dark-1440x900');
      log.note('shot 01b-dashboard-mod-loadout-dark-1440x900.png — dashboard ModLoadoutCard scrolled into view (neutral "Kein Loadout angewendet")');
      await scrollTop(page);
      await sleep(300);

      // command palette open (dark)
      await page.keyboard.press('Control+K');
      await page.waitForSelector('.palette', { timeout: 4000 });
      await page.locator('.palette-input').fill('Mods');
      await sleep(350);
      shots.push(await capture(page, log, '19-command-palette-dark-1440x900', { wait: 200 }));
      await page.keyboard.press('Escape');
      await page.waitForSelector('.palette', { state: 'detached', timeout: 3000 });

      await navTo(page, 'game');
      shots.push(await capture(page, log, '04-game-dark-1440x900'));

      await navTo(page, 'mods');
      shots.push(await capture(page, log, '05-mods-dark-1440x900'));

      await navTo(page, 'trade');
      await page.locator('#trade-tab-feed').click();
      await page.locator('#trade-panel-feed').waitFor({ state: 'visible', timeout: 4000 });
      await sleep(500);
      shots.push(await capture(page, log, '06-trade-feed-dark-1440x900'));

      await page.locator('#trade-tab-alerts').click();
      await page.locator('#trade-panel-alerts').waitFor({ state: 'visible', timeout: 4000 });
      shots.push(await capture(page, log, '07-trade-alerts-dark-1440x900'));

      await page.locator('#trade-tab-quotes').click();
      await page.locator('#trade-panel-quotes').waitFor({ state: 'visible', timeout: 4000 });
      await sleep(500);
      shots.push(await capture(page, log, '08-trade-quotes-dark-1440x900'));

      await navTo(page, 'events');
      shots.push(await capture(page, log, '09-events-dark-1440x900'));

      await navTo(page, 'builds');
      await page.waitForSelector('.editor-name', { timeout: 5000 });
      shots.push(await capture(page, log, '10-builds-editor-dark-1440x900'));

      // scroll to the bottom of the editor (notes, tags, template code)
      await page.locator('.editor-template').scrollIntoViewIfNeeded();
      await sleep(500);
      await clearToasts(page);
      await shot(page, '11-builds-editor-bottom-dark-1440x900');
      log.note('shot 11-builds-editor-bottom-dark-1440x900.png — editor scrolled to notes/tags/template code');

      // skill picker modal
      await scrollTop(page);
      await page.locator('.skill-slot-filled .skill-slot-main').first().click();
      await page.locator('#skill-picker-title').waitFor({ state: 'visible', timeout: 4000 });
      await sleep(400);
      await clearToasts(page);
      await shot(page, '12-builds-skill-picker-dark-1440x900');
      log.note('shot 12-builds-skill-picker-dark-1440x900.png — skill picker modal');
      await page.locator('.skill-picker-modal button[aria-label="Schließen"]').click();
      await page.locator('#skill-picker-title').waitFor({ state: 'hidden', timeout: 3000 });
      await scrollTop(page);

      await navTo(page, 'live');
      shots.push(await capture(page, log, '13-kompass-disconnected-dark-1440x900'));

      await navTo(page, 'wiki');
      shots.push(await capture(page, log, '14-wiki-dark-1440x900'));

      await navTo(page, 'settings');
      shots.push(await capture(page, log, '16-settings-dark-1440x900'));

      await settingsSection(page, 'Daten & Sicherung');
      await page.waitForSelector('.diag-list .diag-row', { timeout: 8000 }).catch(() => {});
      shots.push(await capture(page, log, '17-settings-data-dark-1440x900'));
      // diagnostics list lower down (all 9 checks incl. the non-OK ones)
      await page.locator('.diag-list .diag-row').last().scrollIntoViewIfNeeded();
      await sleep(450);
      await shot(page, '17b-settings-diagnostics-dark-1440x900');
      log.note('shot 17b-settings-diagnostics-dark-1440x900.png — diagnostics (9 checks) + log viewer');
      // v1.1.1: new System section (auto-runs app:systemCheck; button reads „System prüfen“ then „Erneut prüfen“)
      await settingsSection(page, 'System');
      await page.waitForSelector('.system-check-group', { timeout: 10000 }).catch(() => {});
      const sysCheckBtn = page.locator('.settings-content button').filter({ hasText: /System prüfen|Erneut prüfen/i }).first();
      if ((await sysCheckBtn.count()) > 0) {
        await sysCheckBtn.click().catch(() => {});
        await sleep(900);
      }
      shots.push(await capture(page, log, '17c-settings-system-dark-1440x900'));
      return `${shots.length} screenshots captured`;
    });

    // ── Light + violet variant ─────────────────────────────────────
    await log.step('capture light theme + violet accent (1440×900)', async () => {
      await navTo(page, 'settings');
      await settingsSection(page, 'Darstellung');
      await page.locator('.segmented[aria-label="Design-Modus"] button').filter({ hasText: 'Hell' }).click();
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 5000 });
      await sleep(300);
      await clearToasts(page);
      await shot(page, '18-settings-light-1440x900');
      await navTo(page, 'dashboard');
      await sleep(900);
      shots.push(await capture(page, log, '02-dashboard-light-1440x900'));
      // accent variant
      await navTo(page, 'settings');
      await page.locator('.accent-card.swatch-violet').click();
      await page.waitForFunction(() => document.documentElement.dataset.accent === 'violet', null, { timeout: 5000 });
      await navTo(page, 'dashboard');
      await sleep(700);
      shots.push(await capture(page, log, '03-dashboard-light-violet-1440x900'));
      // back to dark/gold
      await navTo(page, 'settings');
      await page.locator('.accent-card.swatch-gold').click();
      await page.locator('.segmented[aria-label="Design-Modus"] button').filter({ hasText: 'Dunkel' }).click();
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark' && document.documentElement.dataset.accent === 'gold', null, { timeout: 5000 });
      return 'light dashboard, light settings, light+violet dashboard captured';
    });

    // ── Wiki search (network tolerant) ─────────────────────────────
    await log.step('wiki search "Wintersday" (network tolerant screenshot)', async () => {
      await navTo(page, 'wiki');
      await page.locator('.wiki-search-input').fill('Wintersday');
      await page.locator('.wiki-search-input').press('Enter');
      await sleep(400);
      let state = 'pending';
      try {
        await page.waitForFunction(
          () => document.querySelectorAll('.wiki-result').length > 0 || !!document.querySelector('.wiki-state-card .empty-title') || !!document.querySelector('.wiki-error-detail'),
          null,
          { timeout: 15000 },
        );
        const rows = await page.locator('.wiki-result').count();
        const err = await page.locator('.wiki-error-detail').count();
        state = rows > 0 ? `results=${rows}` : err > 0 ? 'network-error-state' : 'empty-state';
      } catch {
        state = 'timeout (still loading)';
      }
      await sleep(300);
      await clearToasts(page);
      await shot(page, '15-wiki-search-dark-1440x900');
      log.note(`shot 15-wiki-search-dark-1440x900.png — state: ${state}`);
      return `wiki search state: ${state}`;
    });

    // ── Curated public release sets (docs/screenshots/v1.1.0/{de,en}) ──
    await log.step('curated release shots v1.1.0: DE set (9 copied from verified dark/light captures) + EN set (9 live captures after sidebar dropdown → English)', async () => {
      await resizeMain(ctx, 1440, 900);
      const deDir = path.join(RELEASE_SHOT_DIR, 'de');
      const enDir = path.join(RELEASE_SHOT_DIR, 'en');
      await fsp.mkdir(deDir, { recursive: true });
      await fsp.mkdir(enDir, { recursive: true });
      // DE set: identical filenames; sources are the already captured 1440×900 dark/gold (unless noted light) shots.
      const deMap = [
        ['01-dashboard-dark-1440x900.png', '01-dashboard-dark-1440x900.png'],
        ['02-mods-dark-1440x900.png', '05-mods-dark-1440x900.png'],
        ['03-trade-feed-dark-1440x900.png', '06-trade-feed-dark-1440x900.png'],
        ['04-trade-alerts-dark-1440x900.png', '07-trade-alerts-dark-1440x900.png'],
        ['05-builds-editor-dark-1440x900.png', '10-builds-editor-dark-1440x900.png'],
        ['06-events-dark-1440x900.png', '09-events-dark-1440x900.png'],
        ['07-wiki-dark-1440x900.png', '14-wiki-dark-1440x900.png'],
        ['08-settings-dark-1440x900.png', '16-settings-dark-1440x900.png'],
        ['09-dashboard-light-1440x900.png', '02-dashboard-light-1440x900.png'],
      ];
      const deSizes = [];
      for (const [dest, src] of deMap) {
        const srcFile = path.join(SHOT_DIR, src);
        const st = await fsp.stat(srcFile).catch(() => null);
        assert.ok(st && st.size > 5000, `DE release source missing/too small: ${srcFile}`);
        const destFile = path.join(deDir, dest);
        await fsp.copyFile(srcFile, destFile);
        const size = (await fsp.stat(destFile)).size;
        deSizes.push(`${dest}=${size}`);
      }
      log.note(`release DE set (9): ${deSizes.join(', ')}`);

      // EN set: switch via the sidebar language dropdown (also validates the dropdown outside Settings),
      // capture every view live in English with dark/gold (dashboard light for 09), then restore dark/gold + DE.
      const langSel = page.locator('aside.sidebar select[data-testid="sidebar-language"]');
      assert.equal(await langSel.count(), 1, 'sidebar language dropdown missing before EN release captures');
      await rpc(page, 'config:update', { theme: { mode: 'dark', accent: 'gold' } });
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark' && document.documentElement.dataset.accent === 'gold', null, { timeout: 5000 });
      const enShots = [];
      await langSel.selectOption('en');
      await page.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 5000 });
      try {
        await navTo(page, 'dashboard');
        await sleep(1000);
        enShots.push(await captureRelease(page, log, 'en', '01-dashboard-dark-1440x900.png'));

        await navTo(page, 'mods');
        enShots.push(await captureRelease(page, log, 'en', '02-mods-dark-1440x900.png'));

        await navTo(page, 'trade');
        await page.locator('#trade-tab-feed').click();
        await page.locator('#trade-panel-feed').waitFor({ state: 'visible', timeout: 4000 });
        await sleep(450);
        enShots.push(await captureRelease(page, log, 'en', '03-trade-feed-dark-1440x900.png'));

        await page.locator('#trade-tab-alerts').click();
        await page.locator('#trade-panel-alerts').waitFor({ state: 'visible', timeout: 4000 });
        enShots.push(await captureRelease(page, log, 'en', '04-trade-alerts-dark-1440x900.png'));

        await navTo(page, 'builds');
        await page.waitForSelector('.editor-name', { timeout: 5000 });
        enShots.push(await captureRelease(page, log, 'en', '05-builds-editor-dark-1440x900.png'));

        await navTo(page, 'events');
        enShots.push(await captureRelease(page, log, 'en', '06-events-dark-1440x900.png'));

        await navTo(page, 'wiki');
        enShots.push(await captureRelease(page, log, 'en', '07-wiki-dark-1440x900.png'));

        await navTo(page, 'settings');
        // Appearance is always the first settings section (label is localized; click by position)
        await page.locator('.settings-nav .settings-nav-item').first().click();
        await sleep(400);
        enShots.push(await captureRelease(page, log, 'en', '08-settings-dark-1440x900.png'));

        // 09 light dashboard (gold accent), still EN
        await rpc(page, 'config:update', { theme: { mode: 'light', accent: 'gold' } });
        await page.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 5000 });
        await navTo(page, 'dashboard');
        await sleep(900);
        enShots.push(await captureRelease(page, log, 'en', '09-dashboard-light-1440x900.png'));
      } finally {
        await rpc(page, 'config:update', { theme: { mode: 'dark', accent: 'gold' } }).catch(() => {});
        await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, { timeout: 5000 }).catch(() => {});
        await page.locator('aside.sidebar select[data-testid="sidebar-language"]').selectOption('de').catch(() => {});
        await page.waitForFunction(() => document.documentElement.lang === 'de', null, { timeout: 5000 }).catch(() => {});
        await navTo(page, 'dashboard');
      }
      // verify all 9 EN files exist with identical filenames to DE
      for (const [dest] of deMap) {
        const st = await fsp.stat(path.join(enDir, dest)).catch(() => null);
        assert.ok(st && st.size > 5000, `EN release screenshot missing: ${dest}`);
      }
      return `DE 9 files (${deSizes.map((s) => s.split('=')[0]).join(', ')}); EN 9 live files (${enShots.map((s) => `${s.name}=${s.size}`).join(', ')}); theme dark/gold + locale de restored`;
    });

    // ── 1280×800 overflow sweep ────────────────────────────────────
    await log.step('1280×800: dashboard screenshot + layout sweep over all 9 views', async () => {
      await resizeMain(ctx, 1280, 800);
      await navTo(page, 'dashboard');
      await sleep(900);
      shots.push(await capture(page, log, '20-dashboard-dark-1280x800'));
      await navTo(page, 'mods');
      shots.push(await capture(page, log, '21-mods-dark-1280x800'));
      const sweep = [];
      for (const v of VIEWS) {
        await navTo(page, v.id);
        await sleep(450);
        const info = await inspectView(page);
        const issues = [];
        if (info.fatal) issues.push('fatal');
        if (info.overflowX !== 0) issues.push(`overflowX=${info.overflowX}`);
        if (info.offscreen.length) issues.push(`offscreen=${info.offscreen.length}:${JSON.stringify(info.offscreen.slice(0, 2))}`);
        if (info.clipped.length) issues.push(`clipped=${info.clipped.length}:${JSON.stringify(info.clipped.slice(0, 3))}`);
        sweep.push(`${v.id}:${issues.length ? issues.join(' ') : 'clean'}`);
      }
      // also settings sub-sections at 1280 (v1.1.1: 7 sub-sections besides Darstellung, incl. System + Updates)
      await navTo(page, 'settings');
      for (const sec of ['Benachrichtigungen', 'Autostart', 'Eigene API', 'System', 'Updates', 'Daten & Sicherung', 'Über']) {
        await settingsSection(page, sec);
        await sleep(350);
        const info = await inspectView(page);
        const issues = [];
        if (info.overflowX !== 0) issues.push(`overflowX=${info.overflowX}`);
        if (info.offscreen.length) issues.push(`offscreen=${info.offscreen.length}:${JSON.stringify(info.offscreen.slice(0, 2))}`);
        sweep.push(`settings/${sec}:${issues.length ? issues.join(' ') : 'clean'}`);
      }
      log.note('1280×800 sweep → ' + sweep.join(' | '));
      return `${sweep.length} checks; issues flagged: ${sweep.filter((s) => !s.endsWith(':clean')).length}`;
    });

    await log.step('1440×900 view sweep (overflow/clipping data for report)', async () => {
      await resizeMain(ctx, 1440, 900);
      const sweep = [];
      for (const v of VIEWS) {
        await navTo(page, v.id);
        await sleep(450);
        const info = await inspectView(page);
        const issues = [];
        if (info.fatal) issues.push('fatal');
        if (info.overflowX !== 0) issues.push(`overflowX=${info.overflowX}`);
        if (info.offscreen.length) issues.push(`offscreen=${info.offscreen.length}:${JSON.stringify(info.offscreen.slice(0, 2))}`);
        if (info.clipped.length) issues.push(`clipped=${info.clipped.length}:${JSON.stringify(info.clipped.slice(0, 3))}`);
        sweep.push(`${v.id}:${issues.length ? issues.join(' ') : 'clean'}`);
      }
      log.note('1440×900 sweep → ' + sweep.join(' | '));
      return `${sweep.length} checks; issues flagged: ${sweep.filter((s) => !s.endsWith(':clean')).length}`;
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

if (process.argv[1] && process.argv[1].endsWith('09-screenshots.mjs')) {
  const s = await run();
  console.log(`\n${s.name}: ${s.pass} passed, ${s.fail} failed`);
  process.exit(s.fail ? 1 : 0);
}
