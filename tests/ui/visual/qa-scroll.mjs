// Scroll-to-bottom screenshots for tall views (checks content below the fold).
import { chromium } from 'playwright-core';
import path from 'node:path';

const EXE = 'C:/Users/FreakItOut/AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe';
const URL = 'http://localhost:5174/';
const OUT = 'C:/Users/FreakItOut/Documents/GW Reforged Tool/docs/screenshots/ui';

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('[pageerror]', e.message));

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
  await page.waitForTimeout(600);
};
const scrollBottom = async () => {
  await page.evaluate(() => {
    const c = document.querySelector('.app-content');
    if (c) c.scrollTop = c.scrollHeight;
  });
  await page.waitForTimeout(450);
};
const scrollBy = async (y) => {
  await page.evaluate((yy) => {
    const c = document.querySelector('.app-content');
    if (c) c.scrollTop = yy;
  }, y);
  await page.waitForTimeout(400);
};

await page.goto(URL, { waitUntil: 'load' });
await page.waitForSelector('.dash-grid', { timeout: 20000 });
await page.waitForTimeout(1200);

await scrollBy(430);
await shot('dashboard-dark-1440-scroll');

await nav('Spiel');
await scrollBottom();
await shot('game-dark-1440-bottom');

await nav('Mods');
await scrollBottom();
await shot('mods-dark-1440-bottom');

await nav('Ereignisse');
await scrollBottom();
await shot('events-dark-1440-bottom');

await nav('Builds');
await page.waitForTimeout(500);
await scrollBottom();
await shot('builds-dark-1440-bottom');

await nav('Kompass');
await page.waitForTimeout(500);
await scrollBottom();
await shot('kompass-dark-1440-bottom');
await scrollBy(700);
await shot('kompass-dark-1440-mid');

await nav('Einstellungen');
await page.locator('.settings-nav-item').filter({ hasText: /Daten/ }).first().click();
await page.waitForTimeout(700);
await scrollBottom();
await shot('settings-data-dark-1440-bottom');

await browser.close();
