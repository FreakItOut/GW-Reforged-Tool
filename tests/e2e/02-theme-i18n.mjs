// Flow 2 — Theme / accent / language (including the sidebar language dropdown) + restart persistence (real Electron)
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
  shot,
  until,
  sleep,
  assert,
} from './lib/harness.mjs';

const rootState = (page) =>
  page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return {
      theme: document.documentElement.dataset.theme,
      accent: document.documentElement.dataset.accent,
      density: document.documentElement.dataset.density,
      lang: document.documentElement.lang,
      accentVar: cs.getPropertyValue('--accent').trim(),
      bgVar: cs.getPropertyValue('--bg-canvas').trim(),
      navText: (document.querySelector('aside.sidebar .nav-group-items .nav-item')?.textContent ?? '').trim(),
      topbar: (document.querySelector('.topbar-view')?.textContent ?? '').trim(),
    };
  });

export async function run() {
  const log = createLogger('02-theme-i18n');
  // Deterministic German first run for the theme/accent/language baseline (German Windows or not).
  let ctx = await launchApp({ tag: 'theme', env: { GW_REFORGED_UI_LOCALE: 'de' } });
  try {
    let page = ctx.page;
    await waitReady(page);
    await dismissOnboardingIfPresent(page);

    await log.step('defaults: dark / gold / de', async () => {
      const s = await rootState(page);
      assert.equal(s.theme, 'dark');
      assert.equal(s.accent, 'gold');
      assert.equal(s.lang, 'de');
      assert.equal(s.navText, 'Übersicht');
      return JSON.stringify(s);
    });

    await log.step('first-run locale auto-detection: GW_REFORGED_UI_LOCALE=en seeds a fresh profile as EN; existing config keeps stored locale (override ignored)', async () => {
      let enCtx = await launchApp({ tag: 'firstrun-en', env: { GW_REFORGED_UI_LOCALE: 'en' } });
      try {
        let enPage = enCtx.page;
        await waitReady(enPage);
        await dismissOnboardingIfPresent(enPage);
        const s = await rootState(enPage);
        assert.equal(s.lang, 'en', 'fresh profile with GW_REFORGED_UI_LOCALE=en should start in English');
        assert.equal(s.navText, 'Overview');
        const langSel = enPage.locator('aside.sidebar select[data-testid="sidebar-language"]');
        assert.equal(await langSel.inputValue(), 'en');
        const sidebar = await enPage.locator('aside.sidebar').innerText();
        assert.match(sidebar, /Language/);
        assert.match(sidebar, /Overview/);
        assert.doesNotMatch(sidebar, /Übersicht/);
        const cfg = readConfig(enCtx.userData);
        assert.equal(cfg.locale, 'en', 'fresh config.json should persist locale en');
        assert.equal((await rpc(enPage, 'app:bootstrap')).config.locale, 'en');
        // existing configs keep their stored locale: relaunch the same profile even with override=de
        const old = enCtx;
        enCtx = await relaunch(enCtx, { env: { GW_REFORGED_UI_LOCALE: 'de' } });
        carryErrors(old, enCtx);
        enPage = enCtx.page;
        await waitReady(enPage);
        const s2 = await rootState(enPage);
        assert.equal(s2.lang, 'en', 'existing config must keep stored locale en (env override only applies to fresh profiles)');
        assert.equal(s2.navText, 'Overview');
        assert.equal(readConfig(enCtx.userData).locale, 'en');
        return `env=en fresh → lang=${s.lang} nav=${s.navText} config=en; relaunch with env=de kept lang=${s2.lang}`;
      } finally {
        await closeApp(enCtx);
      }
    });

    await log.step('sidebar language dropdown: visible without Settings, de default, selects EN immediately + persists, survives collapse, switches back to DE', async () => {
      const langSelect = page.locator('aside.sidebar select[data-testid="sidebar-language"]');
      assert.equal(await langSelect.count(), 1, 'sidebar language select[data-testid="sidebar-language"] missing');
      assert.equal(await langSelect.isVisible(), true, 'sidebar language dropdown not visible');
      const options = await langSelect.locator('option').evaluateAll((els) => els.map((e) => ({ value: e.value, label: (e.textContent ?? '').trim() })));
      assert.deepEqual(options, [{ value: 'de', label: 'Deutsch' }, { value: 'en', label: 'English' }]);
      assert.equal(await langSelect.inputValue(), 'de', 'fresh profile should select Deutsch');
      // visible label + German UI before switching (we are on the dashboard, no Settings visit needed)
      const sidebarDe = await page.locator('aside.sidebar').innerText();
      assert.match(sidebarDe, /Sprache/, 'sidebar should show the visible label "Sprache" in DE');
      assert.doesNotMatch(sidebarDe, /Language/);
      assert.equal((await rootState(page)).navText, 'Übersicht');
      // select EN → immediate whole-UI switch + persisted config
      await langSelect.selectOption('en');
      await page.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 5000 });
      const sEn = await rootState(page);
      assert.equal(sEn.lang, 'en');
      assert.equal(sEn.navText, 'Overview');
      const sidebarEn = await page.locator('aside.sidebar').innerText();
      for (const enLabel of ['Overview', 'Trade', 'Settings', 'Language']) assert.ok(sidebarEn.includes(enLabel), `EN sidebar missing "${enLabel}"`);
      for (const deLabel of ['Übersicht', 'Einstellungen', 'Sprache']) assert.equal(sidebarEn.includes(deLabel), false, `EN sidebar still contains "${deLabel}"`);
      await until(() => readConfig(ctx.userData).locale === 'en', { timeout: 5000, label: 'config.locale=en persisted via sidebar dropdown' });
      assert.equal((await rpc(page, 'app:bootstrap')).config.locale, 'en', 'bootstrap config.locale should be en');
      assert.equal(await langSelect.inputValue(), 'en');
      // still present in collapsed sidebar
      await page.locator('button.nav-collapse').click();
      await sleep(350);
      const collapsedCount = await page.locator('aside.sidebar select[data-testid="sidebar-language"]').count();
      assert.equal(collapsedCount, 1, 'sidebar language dropdown must still exist in collapsed sidebar');
      const collapsedVisible = await page.locator('aside.sidebar select[data-testid="sidebar-language"]').isVisible();
      await page.locator('button.nav-collapse').click();
      await sleep(350);
      // switch back to DE → German labels return + persisted
      await page.locator('aside.sidebar select[data-testid="sidebar-language"]').selectOption('de');
      await page.waitForFunction(() => document.documentElement.lang === 'de', null, { timeout: 5000 });
      const sDe = await rootState(page);
      assert.equal(sDe.lang, 'de');
      assert.equal(sDe.navText, 'Übersicht');
      const sidebarBack = await page.locator('aside.sidebar').innerText();
      assert.match(sidebarBack, /Sprache/);
      assert.match(sidebarBack, /Einstellungen/);
      assert.doesNotMatch(sidebarBack, /Language/);
      await until(() => readConfig(ctx.userData).locale === 'de', { timeout: 5000, label: 'config.locale=de persisted via sidebar dropdown' });
      assert.equal((await rpc(page, 'app:bootstrap')).config.locale, 'de', 'bootstrap config.locale should be de');
      return `sidebar dropdown [${options.map((o) => `${o.value}=${o.label}`).join(', ')}] default de; select en → Overview/Trade/Settings + label Language, config persisted en; collapsed count=${collapsedCount} visible=${collapsedVisible}; back to de → Übersicht/Sprache persisted`;
    });

    await log.step('font scale (Settings → Darstellung): 115% sets html data-font-scale + CSS zoom + config.theme.fontScale; 100% resets (attribute 1, no zoom)', async () => {
      await navTo(page, 'settings');
      await settingsSection(page, 'Darstellung');
      const group = page.locator('[data-testid="font-scale"]');
      await group.waitFor({ state: 'visible', timeout: 5000 });
      const values = await group.locator('button[data-value]').evaluateAll((els) => els.map((e) => e.getAttribute('data-value')));
      assert.deepEqual(values, ['0.85', '1', '1.15', '1.3'], `font-scale values: ${values.join(', ')}`);
      const groupText = (await group.innerText()).replace(/\s+/g, ' ');
      for (const label of [/85\s*%/, /Standard/, /Groß/, /Sehr groß/]) assert.match(groupText, label, `font-scale labels missing ${label}: ${groupText}`);
      assert.equal(await group.locator('button[data-value="1"]').getAttribute('aria-pressed'), 'true', 'default font scale should be 100 %');
      assert.equal(await page.evaluate(() => document.documentElement.dataset.fontScale), '1', 'fresh profile should have data-font-scale="1"');
      await group.locator('button[data-value="1.15"]').click();
      await page.waitForFunction(() => document.documentElement.dataset.fontScale === '1.15', null, { timeout: 5000 });
      const zoom115 = await page.evaluate(() => getComputedStyle(document.documentElement).zoom);
      assert.ok(Math.abs(Number(zoom115) - 1.15) < 0.01, `expected CSS zoom ~1.15 at 115 %, got ${zoom115}`);
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--font-scale').trim()), '1.15');
      await until(() => readConfig(ctx.userData).theme.fontScale === 1.15, { timeout: 5000, label: 'config.theme.fontScale=1.15 persisted' });
      assert.equal(await group.locator('button[data-value="1.15"]').getAttribute('aria-pressed'), 'true');
      await group.locator('button[data-value="1"]').click();
      await page.waitForFunction(() => document.documentElement.dataset.fontScale === '1', null, { timeout: 5000 });
      const zoom100 = await page.evaluate(() => getComputedStyle(document.documentElement).zoom);
      assert.ok(String(zoom100) === '1' || String(zoom100) === 'normal', `fontScale 1 must not apply zoom, got ${zoom100}`);
      await until(() => readConfig(ctx.userData).theme.fontScale === 1, { timeout: 5000, label: 'config.theme.fontScale=1 persisted' });
      assert.equal(await group.locator('button[data-value="1"]').getAttribute('aria-pressed'), 'true');
      return `values [${values.join(', ')}]; 1.15 → data-font-scale=1.15 zoom=${zoom115} config.theme.fontScale=1.15; back to 1 → data-font-scale=1 zoom=${zoom100}`;
    });

    await log.step('Settings → Hell/Dunkel toggles data-theme (screenshots both)', async () => {
      await navTo(page, 'settings');
      const modeGroup = page.locator('.segmented[aria-label="Design-Modus"]');
      await modeGroup.locator('button', { hasText: 'Hell' }).click();
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 5000 });
      assert.equal(await modeGroup.locator('button', { hasText: 'Hell' }).getAttribute('aria-pressed'), 'true');
      await navTo(page, 'dashboard');
      const light = await rootState(page);
      assert.equal(light.theme, 'light');
      const fLight = await shot(page, 'extra-theme-light-dashboard');
      await navTo(page, 'settings');
      await page.locator('.segmented[aria-label="Design-Modus"] button', { hasText: 'Dunkel' }).click();
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, { timeout: 5000 });
      await navTo(page, 'dashboard');
      const dark = await rootState(page);
      assert.equal(dark.theme, 'dark');
      const fDark = await shot(page, 'extra-theme-dark-dashboard');
      assert.notEqual(light.bgVar, dark.bgVar, 'background CSS variable did not change between themes');
      return `bg light=${light.bgVar} dark=${dark.bgVar}; shots ${fLight.split(/[\\/]/).pop()}, ${fDark.split(/[\\/]/).pop()}`;
    });

    await log.step('accent switch changes accent CSS variable + data-accent', async () => {
      await navTo(page, 'settings');
      const before = await rootState(page);
      const violet = page.locator('.accent-card.swatch-violet');
      assert.equal(await violet.count(), 1);
      await violet.click();
      await page.waitForFunction(() => document.documentElement.dataset.accent === 'violet', null, { timeout: 5000 });
      await sleep(200);
      const after = await rootState(page);
      assert.equal(after.accent, 'violet');
      assert.notEqual(after.accentVar, before.accentVar, '--accent did not change');
      assert.equal(after.accentVar.toLowerCase(), '#ab8cff');
      assert.equal(await violet.getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('.accent-card.swatch-gold').getAttribute('aria-pressed'), 'false');
      await navTo(page, 'dashboard');
      const f = await shot(page, 'extra-accent-violet-dashboard');
      return `--accent ${before.accentVar} → ${after.accentVar}; shot ${f.split(/[\\/]/).pop()}`;
    });

    await log.step('language switches DE↔EN instantly', async () => {
      await navTo(page, 'settings');
      const langGroup = page.locator('.segmented[aria-label="Sprache"]');
      await langGroup.locator('button', { hasText: 'English' }).click();
      await page.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 5000 });
      const en = await rootState(page);
      assert.equal(en.lang, 'en');
      assert.equal(en.topbar, 'Settings');
      const enHeading = (await page.locator('.page-title').innerText()).trim();
      assert.equal(enHeading, 'Settings');
      const enNav = await page.locator('aside.sidebar').innerText();
      assert.match(enNav, /Overview/);
      assert.match(enNav, /Trade/);
      assert.doesNotMatch(enNav, /Übersicht/);
      // English segmented group is labelled "Language" now
      await page.locator('.segmented[aria-label="Language"] button', { hasText: 'Deutsch' }).click();
      await page.waitForFunction(() => document.documentElement.lang === 'de', null, { timeout: 5000 });
      const de = await rootState(page);
      assert.equal(de.topbar, 'Einstellungen');
      assert.equal((await page.locator('.page-title').innerText()).trim(), 'Einstellungen');
      return `DE "${de.topbar}" ↔ EN "${en.topbar}" (nav + heading translated instantly)`;
    });

    await log.step('persisted across app restart (same userData, no onboarding)', async () => {
      await navTo(page, 'settings');
      await page.locator('.segmented[aria-label="Sprache"] button', { hasText: 'English' }).click();
      await page.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 5000 });
      // theme is dark + violet right now; switch to light so all three dimensions are non-default
      await page.locator('.segmented[aria-label="Theme mode"] button', { hasText: 'Light' }).click();
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 5000 });
      await sleep(300);
      const cfg = readConfig(ctx.userData);
      assert.equal(cfg.theme.mode, 'light');
      assert.equal(cfg.theme.accent, 'violet');
      assert.equal(cfg.locale, 'en');
      const old = ctx;
      ctx = await relaunch(ctx);
      carryErrors(old, ctx);
      page = ctx.page;
      await waitReady(page);
      assert.equal(await page.locator('#onboarding-title').count(), 0, 'onboarding re-appeared for a configured profile');
      const s = await rootState(page);
      assert.equal(s.theme, 'light');
      assert.equal(s.accent, 'violet');
      assert.equal(s.lang, 'en');
      // light theme uses the contrast-safe violet (#6845cf), dark uses #ab8cff
      const expectedAccent = s.theme === 'light' ? '#6845cf' : '#ab8cff';
      assert.equal(s.accentVar.toLowerCase(), expectedAccent, `light/dark accent token mismatch (theme=${s.theme})`);
      assert.ok(['Overview', 'Settings'].includes(s.topbar), `unexpected view after restart: ${s.topbar}`);
      await navTo(page, 'settings');
      assert.equal(await page.locator('.segmented[aria-label="Theme mode"] button', { hasText: 'Light' }).getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('.accent-card.swatch-violet').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('.segmented[aria-label="Language"] button', { hasText: 'English' }).getAttribute('aria-pressed'), 'true');
      return `theme=${s.theme} accent=${s.accent} lang=${s.lang} onboarding=skipped`;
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

if (process.argv[1] && process.argv[1].endsWith('02-theme-i18n.mjs')) {
  const s = await run();
  console.log(`\n${s.name}: ${s.pass} passed, ${s.fail} failed`);
  process.exit(s.fail ? 1 : 0);
}
