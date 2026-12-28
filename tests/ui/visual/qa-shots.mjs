// Visual QA helper (browser demo bridge). Usage: node tests/ui/visual/qa-shots.mjs [dark|light|sizes|hud]
// Requires the Vite renderer preview on http://localhost:5174 (npm run dev:renderer).
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const EXE = 'C:/Users/FreakItOut/AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe';
const URL = 'http://localhost:5174/';
const ROOT = 'C:/Users/FreakItOut/Documents/GW Reforged Tool';
const OUT = path.join(ROOT, 'docs/screenshots/ui');
fs.mkdirSync(OUT, { recursive: true });

const stage = process.argv[2] ?? 'dark';

const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--force-device-scale-factor=1'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: 'dark' });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));

const shot = async (name) => {
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  console.log('shot', name);
};
const nav = async (label) => {
  await page
    .locator('.sidebar .nav-item')
    .filter({ has: page.locator('.nav-label', { hasText: new RegExp(`^${label}$`) }) })
    .first()
    .click();
  await page.waitForTimeout(700);
};
const tradeTab = async (index) => {
  await page.locator('.trade-tab').nth(index).click();
  await page.waitForTimeout(650);
};
const settingsNav = async (index) => {
  await page.locator('.settings-nav-item').nth(index).click();
  await page.waitForTimeout(800);
};
const overflowCheck = async (name) => {
  const info = await page.evaluate(() => {
    const content = document.querySelector('.app-content');
    const bad = [];
    const contentRect = content ? content.getBoundingClientRect() : null;
    if (contentRect) {
      for (const el of Array.from(document.querySelectorAll('.view-root *'))) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (el.closest('.event-card, .event-hero, .hero-card')) continue;
        if (r.right > contentRect.right + 1 && getComputedStyle(el).position !== 'fixed') {
          const cls = el.className && typeof el.className === 'string' ? el.className.split(' ').slice(0, 2).join('.') : el.tagName;
          bad.push(`${el.tagName}.${cls} right=${Math.round(r.right)} > ${Math.round(contentRect.right)}`);
          if (bad.length > 6) break;
        }
      }
    }
    return {
      viewport: window.innerWidth,
      contentScrollW: content ? content.scrollWidth : 0,
      contentClientW: content ? content.clientWidth : 0,
      bad,
    };
  });
  const hScroll = info.contentScrollW > info.contentClientW + 1;
  console.log(`[measure ${name}] viewport=${info.viewport} contentScroll=${info.contentScrollW}/${info.contentClientW} hScroll=${hScroll}${info.bad.length ? ' BAD: ' + info.bad.join(' | ') : ''}`);
};

await page.goto(URL, { waitUntil: 'load' });
await page.waitForSelector('.dash-grid', { timeout: 20000 });
await page.waitForTimeout(1600);

if (stage === 'dark') {
  await shot('dashboard-dark-1440');
  await overflowCheck('dashboard-dark-1440');

  await nav('Spiel');
  await page.waitForTimeout(600);
  await shot('game-dark-1440');
  await overflowCheck('game-dark-1440');

  await nav('Mods');
  await page.waitForTimeout(500);
  await shot('mods-dark-1440');
  await overflowCheck('mods-dark-1440');

  await nav('Handel');
  await page.waitForTimeout(500);
  await shot('trade-feed-dark-1440');
  await overflowCheck('trade-feed-dark-1440');
  await tradeTab(1);
  await shot('trade-alerts-dark-1440');
  await tradeTab(2);
  await shot('trade-quotes-dark-1440');
  await overflowCheck('trade-quotes-dark-1440');

  await nav('Ereignisse');
  await shot('events-dark-1440');
  await overflowCheck('events-dark-1440');

  await nav('Builds');
  await page.waitForTimeout(700);
  await shot('builds-dark-1440');
  await overflowCheck('builds-dark-1440');
  const slot = page.locator('.skill-slot-main').first();
  if (await slot.count()) {
    await slot.click();
    await page.waitForTimeout(700);
    await shot('builds-picker-dark-1440');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
  }

  await nav('Kompass');
  await page.waitForTimeout(700);
  await shot('kompass-dark-1440');
  await overflowCheck('kompass-dark-1440');

  await nav('Wissen');
  await page.waitForTimeout(400);
  await shot('wiki-dark-1440');
  await overflowCheck('wiki-dark-1440');

  await nav('Einstellungen');
  await page.waitForTimeout(400);
  await shot('settings-dark-1440');
  await overflowCheck('settings-dark-1440');

  await page.locator('.topbar-icon-btn').click();
  await page.waitForTimeout(400);
  await shot('notifications-dark-1440');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);

  await page.keyboard.press('Control+k');
  await page.waitForTimeout(450);
  await shot('palette-dark-1440');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);

  await nav('Übersicht');
  await page.locator('.nav-collapse').click();
  await page.waitForTimeout(700);
  await shot('dashboard-collapsed-dark-1440');
  await page.locator('.nav-collapse').click();
  await page.waitForTimeout(500);
}

if (stage === 'light') {
  await nav('Einstellungen');
  await page.getByRole('button', { name: 'Hell', exact: true }).click();
  await page.waitForTimeout(700);
  await shot('settings-light-1440');
  await overflowCheck('settings-light-1440');
  // Section order: 0 Darstellung, 1 Benachrichtigungen, 2 Autostart, 3 Eigene API, 4 System, 5 Updates, 6 Daten & Sicherung, 7 Über.
  for (const [idx, file] of [
    [1, 'settings-notifications-light-1440'],
    [2, 'settings-autostart-light-1440'],
    [3, 'settings-api-light-1440'],
    [4, 'settings-system-light-1440'],
    [5, 'settings-updates-light-1440'],
    [6, 'settings-data-light-1440'],
    [7, 'settings-about-light-1440'],
  ]) {
    await settingsNav(idx);
    await shot(file);
  }

  await nav('Übersicht');
  await page.waitForTimeout(500);
  await shot('dashboard-light-1440');
  await overflowCheck('dashboard-light-1440');

  await nav('Spiel');
  await shot('game-light-1440');

  await nav('Mods');
  await page.waitForTimeout(400);
  await shot('mods-light-1440');
  await overflowCheck('mods-light-1440');

  await nav('Handel');
  await page.waitForTimeout(400);
  await shot('trade-feed-light-1440');
  await tradeTab(2);
  await shot('trade-quotes-light-1440');
  await tradeTab(1);
  await page.locator('.alerts-card .btn-primary').filter({ hasText: 'Neuer Alert' }).first().click();
  await page.waitForTimeout(450);
  await shot('trade-alerts-light-1440');

  await nav('Ereignisse');
  await shot('events-light-1440');

  await nav('Builds');
  await page.waitForTimeout(600);
  await shot('builds-light-1440');
  await overflowCheck('builds-light-1440');

  await nav('Kompass');
  await page.waitForTimeout(600);
  await shot('kompass-light-1440');
  await overflowCheck('kompass-light-1440');

  await nav('Wissen');
  await shot('wiki-light-1440');
}

if (stage === 'sizes') {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(500);
  await shot('dashboard-dark-1280');
  await overflowCheck('dashboard-dark-1280');
  await nav('Mods');
  await page.waitForTimeout(400);
  await shot('mods-dark-1280');
  await overflowCheck('mods-dark-1280');
  await nav('Handel');
  await page.waitForTimeout(400);
  await shot('trade-feed-dark-1280');
  await overflowCheck('trade-feed-dark-1280');
  await tradeTab(2);
  await shot('trade-quotes-dark-1280');
  await overflowCheck('trade-quotes-dark-1280');
  await tradeTab(1);
  await shot('trade-alerts-dark-1280');
  await overflowCheck('trade-alerts-dark-1280');
  await nav('Ereignisse');
  await shot('events-dark-1280');
  await overflowCheck('events-dark-1280');
  await nav('Builds');
  await page.waitForTimeout(600);
  await shot('builds-dark-1280');
  await overflowCheck('builds-dark-1280');
  await nav('Kompass');
  await page.waitForTimeout(600);
  await shot('kompass-dark-1280');
  await overflowCheck('kompass-dark-1280');
  await nav('Einstellungen');
  await page.waitForTimeout(400);
  await shot('settings-dark-1280');
  await overflowCheck('settings-dark-1280');

  // Alternate accent (violet / Mesmer) at 1280
  await page.locator('.accent-card').nth(1).click();
  await page.waitForTimeout(600);
  await shot('settings-violet-1280');
  await nav('Übersicht');
  await page.waitForTimeout(600);
  await shot('dashboard-violet-1280');

  // 1120x720 overflow checks (violet, collapsed sidebar for one shot)
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.waitForTimeout(600);
  await shot('dashboard-violet-1120');
  await overflowCheck('dashboard-violet-1120');
  await nav('Mods');
  await page.waitForTimeout(400);
  await shot('mods-violet-1120');
  await overflowCheck('mods-violet-1120');
  await nav('Handel');
  await page.waitForTimeout(400);
  await shot('trade-feed-violet-1120');
  await overflowCheck('trade-feed-violet-1120');
  await tradeTab(2);
  await shot('trade-quotes-violet-1120');
  await overflowCheck('trade-quotes-violet-1120');
  await tradeTab(1);
  await shot('trade-alerts-violet-1120');
  await overflowCheck('trade-alerts-violet-1120');
  await nav('Builds');
  await page.waitForTimeout(600);
  await shot('builds-violet-1120');
  await overflowCheck('builds-violet-1120');
  await nav('Kompass');
  await page.waitForTimeout(600);
  await shot('kompass-violet-1120');
  await overflowCheck('kompass-violet-1120');
  await nav('Ereignisse');
  await shot('events-violet-1120');
  await overflowCheck('events-violet-1120');
  await nav('Einstellungen');
  await page.waitForTimeout(400);
  await shot('settings-violet-1120');
  await overflowCheck('settings-violet-1120');
  await nav('Spiel');
  await shot('game-violet-1120');
  await overflowCheck('game-violet-1120');
}

if (stage === 'en') {
  await page.setViewportSize({ width: 1280, height: 800 });
  await nav('Einstellungen');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await page.waitForTimeout(600);
  await nav('Overview');
  await page.waitForTimeout(400);
  await shot('dashboard-en-1280');
  await overflowCheck('dashboard-en-1280');
  await nav('Mods');
  await page.waitForTimeout(300);
  await shot('mods-en-1280');
  await overflowCheck('mods-en-1280');
  await nav('Trade');
  await page.locator('.trade-tab').nth(1).click();
  await page.waitForTimeout(500);
  await page.locator('.editor-card .btn-primary').first().click();
  await page.waitForTimeout(400);
  await shot('trade-alerts-en-1280');
  await overflowCheck('trade-alerts-en-1280');
  await nav('Builds');
  await page.waitForTimeout(500);
  await shot('builds-en-1280');
  await overflowCheck('builds-en-1280');
  await nav('Compass');
  await page.waitForTimeout(500);
  await shot('kompass-en-1280');
  await overflowCheck('kompass-en-1280');
  await nav('Events');
  await shot('events-en-1280');
  await overflowCheck('events-en-1280');
  await nav('Knowledge');
  await page.waitForTimeout(400);
  await shot('wiki-en-1280');
  await overflowCheck('wiki-en-1280');
  await nav('Game');
  await shot('game-en-1280');
  await overflowCheck('game-en-1280');
}

if (stage === 'hud') {
  const hudCtx = await browser.newContext({ viewport: { width: 420, height: 212 }, deviceScaleFactor: 1, colorScheme: 'dark' });
  const hud = await hudCtx.newPage();
  hud.on('pageerror', (e) => errors.push(`[hud pageerror] ${e.message}`));
  await hud.goto(URL + '#hud', { waitUntil: 'load' });
  await hud.waitForSelector('.hud-card', { timeout: 15000 });
  await hud.waitForTimeout(1200);
  await hud.screenshot({ path: path.join(OUT, 'hud-dark.png') });
  console.log('shot hud-dark');
  await hudCtx.close();
}

console.log('--- console/page errors ---');
if (errors.length === 0) console.log('none');
else for (const e of errors.slice(0, 40)) console.log(e);

await browser.close();
