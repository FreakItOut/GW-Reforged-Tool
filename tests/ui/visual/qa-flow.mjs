// Functional smoke flow against the browser demo bridge (Vite preview on :5174).
import { chromium } from 'playwright-core';
import path from 'node:path';

const EXE = 'C:/Users/FreakItOut/AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe';
const URL = 'http://localhost:5174/';
const OUT = 'C:/Users/FreakItOut/Documents/GW Reforged Tool/docs/screenshots/ui';

const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--force-device-scale-factor=1'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'dark' });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error' && !m.text().includes('404')) errors.push(`[console.error] ${m.text()}`);
});
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));

const shot = async (name) => page.screenshot({ path: path.join(OUT, `${name}.png`) });
const nav = async (label) => {
  await page
    .locator('.sidebar .nav-item')
    .filter({ has: page.locator('.nav-label', { hasText: new RegExp(`^${label}$`) }) })
    .first()
    .click();
  await page.waitForTimeout(500);
};
const step = async (name, fn) => {
  try {
    await fn();
    console.log('PASS', name);
  } catch (e) {
    console.log('FAIL', name, '->', String(e.message).split('\n')[0]);
    await shot(`flow-fail-${name.replace(/[^a-z0-9]+/gi, '-')}`);
  }
};

await page.goto(URL, { waitUntil: 'load' });
await page.waitForSelector('.dash-grid', { timeout: 20000 });
await page.waitForTimeout(1200);

await step('launch game from hero', async () => {
  await page.locator('.hero-play-btn').click();
  await page.waitForTimeout(500);
  await page.waitForFunction(() => document.querySelector('.hero-card.is-running'), null, { timeout: 6000 });
  await page.waitForTimeout(1600);
  const timer = await page.locator('.hero-timer').innerText();
  if (!/^00:00:0\d$/.test(timer)) throw new Error('unexpected timer ' + timer);
  const top = await page.locator('.topbar .quick-stop').innerText();
  if (!top.includes('Stoppen')) throw new Error('topbar stop missing: ' + top);
  await shot('flow-dashboard-running-1440');
});

await step('stop game from topbar', async () => {
  await page.locator('.topbar .quick-stop').click();
  await page.waitForTimeout(400);
  await page.waitForFunction(() => !document.querySelector('.hero-card.is-running') && document.querySelector('.quick-btn .btn-label')?.textContent?.includes('Spielen'), null, { timeout: 6000 });
  const total = await page.locator('.stat-tile').nth(1).locator('.stat-value').innerText();
  if (total.trim() !== '23') throw new Error('expected 23 sessions after stop, got ' + total);
});

await step('mods: refresh, update GWToolbox, apply loadout', async () => {
  await nav('Mods');
  await page.waitForTimeout(400);
  // update GWToolbox (first card)
  await page.locator('.mod-card').first().getByRole('button', { name: 'Aktualisieren' }).click();
  await page.waitForTimeout(700);
  await shot('flow-mod-progress-1440');
  await page.waitForFunction(() => document.querySelector('.mod-card .version-chip')?.textContent?.includes('8.36'), null, { timeout: 9000 });
  const upd = await page.locator('.mod-card').first().innerText();
  if (/Update verfügbar/.test(upd)) throw new Error('update badge still shown');
  // apply loadout
  await page.locator('.page-actions .btn-primary').click();
  await page.waitForTimeout(1700);
  const chip = await page.locator('.mods-status-chip').innerText();
  if (!/Angewendet/.test(chip)) throw new Error('status chip: ' + chip);
  const applied = await page.locator('.mod-flag.is-applied').count();
  if (applied < 2) throw new Error('expected applied flags, got ' + applied);
  await shot('flow-mods-applied-1440');
});

await step('mods: activate DXVK swaps gMod and shows info', async () => {
  await page.locator('.mod-card').filter({ hasText: 'DXVK' }).getByRole('button', { name: 'Installieren' }).click();
  await page.waitForFunction(
    () => {
      const card = Array.from(document.querySelectorAll('.mod-card')).find((c) => c.textContent.includes('DXVK'));
      return !!card && !!card.querySelector('.toggle') && /v3\.0\.1/.test(card.textContent);
    },
    null,
    { timeout: 9000 },
  );
  const dxvk = page.locator('.mod-card').filter({ hasText: 'DXVK' });
  const toggle = dxvk.locator('.toggle').first();
  await toggle.click();
  await page.waitForSelector('.mods-swap-info', { timeout: 4000 });
  await page.waitForTimeout(400);
  const info = await page.locator('.mods-swap-info').innerText();
  if (!/DXVK aktiviert/.test(info) || !/gMod/.test(info)) throw new Error('swap info: ' + info);
  await shot('flow-mods-swap-1440');
  // switch gMod back on, disable dxvk afterwards to restore
  await page.locator('.mod-card').filter({ hasText: 'gMod' }).locator('.toggle').first().click();
  await page.waitForTimeout(500);
});

await step('trade: pause buffers incoming message and resume', async () => {
  await nav('Handel');
  await page.waitForTimeout(400);
  const rowsBefore = await page.locator('.trade-virtual-row').count();
  const firstBefore = (await page.locator('.trade-virtual-row .trade-msg').first().innerText()).replace(/\s+/g, ' ');
  await page.getByRole('button', { name: 'Feed pausieren' }).click();
  await page.waitForTimeout(400);
  const banner = await page.locator('.trade-paused-banner').innerText();
  if (!/Feed pausiert/.test(banner)) throw new Error('no paused banner');
  await page.waitForFunction(() => /Fortsetzen · [1-9]/.test(document.body.innerText), null, { timeout: 14000 });
  await shot('flow-trade-paused-1440');
  const whilePaused = await page.locator('.trade-virtual-row').count();
  if (whilePaused !== rowsBefore) throw new Error(`feed window changed while paused: ${rowsBefore} -> ${whilePaused}`);
  await page.locator('.trade-toolbar .btn').last().click();
  await page.waitForTimeout(800);
  const firstAfter = (await page.locator('.trade-virtual-row .trade-msg').first().innerText()).replace(/\s+/g, ' ');
  if (firstAfter === firstBefore) throw new Error('buffer not flushed: newest message did not change');
  const windowRows = await page.locator('.trade-virtual-row').count();
  if (windowRows >= 60) throw new Error(`feed is not virtualized: ${windowRows} rows in DOM`);
});

await step('trade: create alert with live preview', async () => {
  await page.locator('.trade-tab').nth(1).click();
  await page.waitForTimeout(400);
  await page.locator('.editor-card .btn-primary').first().click();
  await page.waitForTimeout(300);
  await page.locator('#alert-name').fill('Test Ankauf');
  await page.locator('#alert-pattern').fill('WTB');
  await page.waitForTimeout(300);
  const preview = await page.locator('.alert-preview').innerText();
  if (!/Trifft auf \d+ von \d+/.test(preview)) throw new Error('preview: ' + preview);
  await shot('flow-trade-alert-editor-1440');
  await page.locator('.alert-editor-foot .btn-primary').click();
  await page.waitForTimeout(700);
  const rules = await page.locator('.alert-rules .alert-rule').count();
  if (rules !== 4) throw new Error('rules count ' + rules);
  // invalid regex validation
  await page.locator('.editor-card .btn-primary').first().click();
  await page.locator('#alert-name').fill('Bad Regex');
  await page.locator('.alert-editor .segmented').nth(1).locator('.segmented-item').nth(1).click();
  await page.locator('#alert-pattern').fill('([a-z');
  await page.waitForTimeout(300);
  const disabled = await page.locator('.alert-editor-foot .btn-primary').isDisabled();
  if (!disabled) throw new Error('save should be disabled for invalid regex');
  await page.locator('.alert-editor .section-header .icon-btn').click();
});

await step('builds: import template into new build, save, duplicate, delete', async () => {
  await nav('Builds');
  await page.waitForTimeout(600);
  await page.locator('.page-actions .btn-primary').click();
  await page.waitForTimeout(400);
  await page.locator('#build-notes').waitFor({ timeout: 3000 });
  // editor is open for new draft; import template
  const imp = page.locator('.template-import-row input');
  await imp.fill('OwFj0xfzITOMMMHMie4O0kxZ6PA');
  await page.locator('.template-import-row .btn').click();
  await page.waitForTimeout(400);
  await page.locator('.editor-name').fill('Test Build Import');
  await page.waitForTimeout(300);
  const code = await page.locator('.template-code').innerText();
  if (code.trim().length < 10) throw new Error('empty live code');
  await page.locator('.editor-actions .btn-primary').click();
  await page.waitForTimeout(700);
  const libCount = await page.locator('.library-item').count();
  if (libCount !== 4) throw new Error('library count ' + libCount);
  const nameVal = await page.locator('.editor-name').inputValue();
  if (nameVal !== 'Test Build Import') throw new Error('name after save: ' + nameVal);
  // duplicate → new unsaved draft
  await page.locator('.editor-actions .icon-btn').first().click();
  await page.waitForTimeout(400);
  const dupName = await page.locator('.editor-name').inputValue();
  if (!/Kopie/.test(dupName)) throw new Error('dup name ' + dupName);
  await shot('flow-builds-duplicate-1440');
  // switch back to the saved build (draft stashed), then delete it
  await page.locator('.library-item').filter({ hasText: 'Test Build Import' }).first().click();
  await page.waitForTimeout(300);
  await page.locator('.editor-actions .icon-btn').nth(1).click();
  await page.waitForTimeout(300);
  await page.locator('.confirm-actions .btn-danger').click();
  await page.waitForTimeout(700);
  const after = await page.locator('.library-item').count();
  if (after !== 3) throw new Error('library count after delete ' + after);
});

await step('builds: skill picker select fills slot', async () => {
  await page.locator('.library-item').first().click();
  await page.waitForTimeout(300);
  await page.locator('.skill-slot-filled .skill-slot-main').first().click();
  await page.waitForSelector('.skill-picker-modal');
  const firstRow = await page.locator('.picker-row .picker-row-name').first().innerText();
  await page.locator('.picker-row').first().click();
  await page.waitForTimeout(300);
  // picker advances to next empty slot (there is none in a full build) → closes
  const modalCount = await page.locator('.skill-picker-modal').count();
  if (modalCount !== 0) throw new Error('picker should close after last empty slot is filled');
  console.log('  picked skill:', firstRow);
});

await step('kompass: HUD toggle + character switch', async () => {
  await nav('Kompass');
  await page.waitForTimeout(600);
  await page.locator('.page-actions .btn').nth(1).click();
  await page.waitForTimeout(500);
  const label = await page.locator('.page-actions .btn').nth(1).innerText();
  if (!/Fokus-HUD aktiv/.test(label)) throw new Error('hud button label: ' + label);
  const before = await page.locator('.char-name').innerText();
  await page.locator('.char-switch .btn').first().click();
  // v1.1: the bridge provider asks for confirmation and restarts the game with `-character <name>`.
  await page.waitForSelector('.modal .confirm-actions .btn-primary', { timeout: 3000 });
  await page.waitForTimeout(250);
  await shot('flow-kompass-switch-confirm-1440');
  await page.locator('.modal .confirm-actions .btn-primary').click();
  await page.waitForFunction((prev) => (document.querySelector('.char-name')?.textContent?.trim() ?? '') !== prev, before, { timeout: 8000 });
  await page.waitForTimeout(500);
  const afterName = await page.locator('.char-name').innerText();
  if (afterName === before) throw new Error('character did not switch');
  await shot('flow-kompass-switched-1440');
});

await step('wiki: search via popular chip', async () => {
  await nav('Wissen');
  await page.locator('.wiki-popular-chip').nth(1).click();
  await page.waitForSelector('.wiki-result', { timeout: 5000 });
  const n = await page.locator('.wiki-result').count();
  if (n < 1) throw new Error('no results');
  await page.waitForTimeout(300);
  await shot('flow-wiki-results-1440');
});

await step('events: zero active shows next upcoming (simulated in store)', async () => {
  await nav('Ereignisse');
  await page.waitForTimeout(400);
  const heroTitle = await page.locator('.event-hero-title').innerText();
  if (!heroTitle) throw new Error('no hero title');
});

await step('settings: language switch EN and back, density compact, test notif', async () => {
  await nav('Einstellungen');
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await page.waitForTimeout(600);
  const title = await page.locator('.page-title').innerText();
  if (title !== 'Settings') throw new Error('EN title: ' + title);
  const navText = await page.locator('.sidebar .nav-label').first().innerText();
  if (navText !== 'Overview') throw new Error('EN nav: ' + navText);
  await shot('flow-settings-en-1440');
  await page.getByRole('button', { name: 'Deutsch', exact: true }).click();
  await page.waitForTimeout(600);
  // density compact
  await page.getByRole('button', { name: 'Kompakt', exact: true }).click();
  await page.waitForTimeout(500);
  const density = await page.evaluate(() => document.documentElement.dataset.density);
  if (density !== 'compact') throw new Error('density ' + density);
  await nav('Übersicht');
  await page.waitForTimeout(500);
  await shot('flow-dashboard-compact-1440');
  // reset density
  await nav('Einstellungen');
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: 'Komfortabel', exact: true }).click();
  await page.waitForTimeout(400);
  // notifications test
  await page.locator('.settings-nav-item').nth(1).click();
  await page.waitForTimeout(400);
  await page.locator('.settings-test-row .btn').click();
  await page.waitForTimeout(600);
  const unread = await page.locator('.notif-badge').innerText();
  if (!/\d/.test(unread)) throw new Error('no notif badge after test: ' + unread);
});

await step('notifications: mark all read', async () => {
  await page.locator('.topbar-icon-btn').click();
  await page.waitForSelector('.notif-popover');
  await page.locator('.notif-action-btn').first().click();
  await page.waitForTimeout(600);
  const badge = await page.locator('.notif-badge').count();
  if (badge !== 0) throw new Error('unread badge still present');
  await page.keyboard.press('Escape');
});

await step('command palette: navigate to Mods', async () => {
  await page.keyboard.press('Control+k');
  await page.waitForSelector('.palette');
  await page.keyboard.type('mods');
  await page.waitForTimeout(300);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  const label = await page.locator('.topbar-view').innerText();
  if (label !== 'Mods') throw new Error('palette nav: ' + label);
});

await step('onboarding modal on fresh context', async () => {
  const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const p2 = await ctx2.newPage();
  await p2.goto(URL + '?onboarding=1', { waitUntil: 'load' });
  await p2.waitForSelector('.onboarding-modal', { timeout: 15000 });
  await p2.waitForTimeout(500);
  await p2.screenshot({ path: path.join(OUT, 'onboarding-dark-1440.png') });
  await p2.locator('.onboarding-actions .btn-primary').click();
  await p2.waitForTimeout(600);
  const still = await p2.locator('.onboarding-modal').count();
  if (still !== 0) throw new Error('onboarding did not close');
  await ctx2.close();
});

console.log('--- errors ---');
if (errors.length === 0) console.log('none');
else for (const e of errors.slice(0, 30)) console.log(e);
await browser.close();
