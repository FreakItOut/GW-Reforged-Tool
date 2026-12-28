// Visual + light functional QA for the "Eigene API" (ReforgedBridge) UI, using the browser demo bridge.
// Usage: node tests/ui/visual/qa-bridge.mjs [all|dark|light|sizes|en|hud|states]
// Requires the Vite renderer preview on http://localhost:5174 (npm run dev:renderer).
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const EXE = 'C:/Users/FreakItOut/AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe';
const BASE = 'http://localhost:5174/';
const ROOT = 'C:/Users/FreakItOut/Documents/GW Reforged Tool';
const OUT = path.join(ROOT, 'docs/screenshots/ui-bridge');
fs.mkdirSync(OUT, { recursive: true });

const stage = process.argv[2] ?? 'all';
const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--force-device-scale-factor=1'] });
const allErrors = [];
const checks = [];

function attach(page, tag) {
  page.on('console', (m) => {
    if (m.type() === 'error') allErrors.push(`[${tag}][console.error] ${m.text()}`);
  });
  page.on('pageerror', (e) => allErrors.push(`[${tag}][pageerror] ${e.message}`));
}

async function openStage({ width = 1440, height = 900, colorScheme = 'dark', query = '' } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, colorScheme });
  const page = await ctx.newPage();
  attach(page, `${width}x${height}-${colorScheme}-${query || 'default'}`);
  await page.goto(BASE + query, { waitUntil: 'load' });
  await page.waitForSelector('.app-shell', { timeout: 20000 });
  await page.waitForTimeout(1300);
  return { ctx, page };
}

const shot = async (page, name) => {
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  console.log('shot', name);
};

const nav = async (page, label) => {
  await page
    .locator('.sidebar .nav-item')
    .filter({ has: page.locator('.nav-label', { hasText: new RegExp(`^${label}$`) }) })
    .first()
    .click();
  await page.waitForTimeout(900);
};

const settingsNav = async (page, label) => {
  await page.locator('.settings-nav-item').filter({ hasText: label }).first().click();
  await page.waitForTimeout(700);
};

const scrollContent = async (page, y) => {
  await page.evaluate((top) => {
    const c = document.querySelector('.app-content');
    if (c) c.scrollTo({ top, behavior: 'instant' });
  }, y);
  await page.waitForTimeout(450);
};

/** Tall capture of the whole scrollable view (grows the viewport so the shell shows everything). */
const fullShot = async (page, name) => {
  const m = await page.evaluate(() => {
    const c = document.querySelector('.app-content');
    const top = c ? c.getBoundingClientRect().top : 0;
    return { scrollH: c ? c.scrollHeight : 0, top };
  });
  const needed = Math.ceil(m.top + m.scrollH + 10);
  const vp = page.viewportSize();
  if (needed > vp.height) {
    await page.setViewportSize({ width: vp.width, height: Math.min(needed, 8000) });
    await page.waitForTimeout(650);
  }
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  console.log('shot', name, `(height ${Math.min(needed, 8000)})`);
  if (needed > vp.height) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.waitForTimeout(450);
  }
};

const overflowCheck = async (page, name) => {
  const info = await page.evaluate(() => {
    const content = document.querySelector('.app-content');
    const bad = [];
    const contentRect = content ? content.getBoundingClientRect() : null;
    if (contentRect) {
      for (const el of Array.from(document.querySelectorAll('.view-root *'))) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (el.closest('.event-card, .event-hero, .hero-card, .live-radar, .skillbar-cd')) continue;
        if (getComputedStyle(el).position === 'fixed') continue;
        // Ignore elements clipped inside a scroll container (e.g. lists with their own overflow).
        let p = el.parentElement;
        let clipped = false;
        while (p && p !== content) {
          const cs = getComputedStyle(p);
          if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
            const pr = p.getBoundingClientRect();
            if (r.right <= pr.right + 1) clipped = true;
            break;
          }
          p = p.parentElement;
        }
        if (clipped) continue;
        if (r.right > contentRect.right + 1) {
          const cls = el.className && typeof el.className === 'string' ? el.className.split(' ').slice(0, 2).join('.') : el.tagName;
          bad.push(`${el.tagName}.${cls} right=${Math.round(r.right)} > ${Math.round(contentRect.right)}`);
          if (bad.length > 6) break;
        }
      }
    }
    const root = document.querySelector('.view-root');
    const textClipped = [];
    for (const el of Array.from(document.querySelectorAll('.view-root .truncate, .view-root .eyebrow, .view-root .nearby-name, .view-root .skillbar-name, .view-root .chat-feed-msg, .view-root .event-feed-text, .view-root .metric-value, .view-root .metric-sub'))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (el.scrollWidth > el.clientWidth + 2 && !el.classList.contains('truncate') && !String(el.className).includes('skillbar-name')) {
        textClipped.push(`${el.className}:${el.textContent?.slice(0, 24)}`);
      }
    }
    return {
      viewport: window.innerWidth,
      contentScrollW: content ? content.scrollWidth : 0,
      contentClientW: content ? content.clientWidth : 0,
      rootW: root ? Math.round(root.getBoundingClientRect().width) : 0,
      bad,
      textClipped: textClipped.slice(0, 5),
    };
  });
  const hScroll = info.contentScrollW > info.contentClientW + 1;
  console.log(
    `[measure ${name}] viewport=${info.viewport} contentScroll=${info.contentScrollW}/${info.contentClientW} hScroll=${hScroll}${info.bad.length ? ' BAD: ' + info.bad.join(' | ') : ''}${info.textClipped.length ? ' CLIPPED: ' + info.textClipped.join(' | ') : ''}`,
  );
};

const check = async (name, cond, detail = '') => {
  checks.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' – ' + detail : ''}`);
};

/** P2-2: live stats must be whole numbers (no raw floats) and the view must not scroll horizontally. */
const floatChecks = async (page, tag) => {
  const info = await page.evaluate(() => {
    const content = document.querySelector('.app-content');
    const pick = (sel) => Array.from(document.querySelectorAll(sel)).map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim());
    const vitals = [...pick('.vital-num'), ...pick('.vital-big-num'), ...pick('.hud-vital-num')];
    // A fraction with 3+ decimals in a vital readout means a raw float leaked through.
    const longFraction = vitals.filter((s) => /\d[.,]\d{3,}/.test(s));
    return {
      vitals,
      longFraction,
      extras: pick('.bridge-extra-item'),
      overflowX: content ? content.scrollWidth - content.clientWidth : 0,
    };
  });
  await check(
    `${tag}: live vitals rounded (no raw floats)`,
    info.vitals.length > 0 && info.longFraction.length === 0,
    info.vitals.length ? info.vitals.join(' | ') : info.extras.join(' | '),
  );
  await check(`${tag}: no horizontal overflow (overflowX=0)`, info.overflowX === 0, `overflowX=${info.overflowX}`);
};

const kompassChecks = async (page, tag) => {
  const info = await page.evaluate(() => ({
    badge: document.querySelector('.page-actions .badge')?.textContent?.trim() ?? '',
    caps: document.querySelectorAll('.live-provider-caps .cap-chip').length,
    slots: document.querySelectorAll('.skillbar-slot').length,
    cooling: document.querySelectorAll('.skillbar-slot.is-cooling').length,
    rows: document.querySelectorAll('.nearby-row').length,
    target: document.querySelectorAll('.nearby-row.is-target').length,
    targetName: document.querySelector('.nearby-row.is-target .nearby-name')?.textContent?.trim() ?? '',
    chips: Array.from(document.querySelectorAll('.nearby-chip')).map((c) => c.textContent?.replace(/\s+/g, ' ').trim()),
    events: document.querySelectorAll('.event-feed-row').length,
    chat: document.querySelectorAll('.chat-feed-row').length,
    social: document.querySelectorAll('.social-row').length,
    metrics: Array.from(document.querySelectorAll('.metric-value')).map((e) => e.textContent?.trim()),
    section: document.querySelector('.live-section-title')?.textContent?.trim() ?? '',
  }));
  console.log(`[${tag}]`, JSON.stringify(info));
  await check(`${tag}: provider badge is own API`, /Eigene API|Own API/.test(info.badge), info.badge);
  await check(`${tag}: capability chips shown`, info.caps === 13, String(info.caps));
  await check(`${tag}: 8 skill slots`, info.slots === 8, String(info.slots));
  await check(`${tag}: cooldown overlay present`, info.cooling >= 1, String(info.cooling));
  await check(`${tag}: entities rendered`, info.rows >= 10 && info.rows <= 80, String(info.rows));
  await check(`${tag}: target row highlighted`, info.target === 1, info.targetName);
  await check(`${tag}: events feed filled`, info.events >= 5, String(info.events));
  await check(`${tag}: chat filled`, info.chat >= 5, String(info.chat));
  await check(`${tag}: social rows`, info.social >= 10, String(info.social));
  await check(`${tag}: metrics values`, info.metrics.length === 3, info.metrics.join(' | '));
  const sw = await page.evaluate(() => ({
    buttons: document.querySelectorAll('.char-card .char-switch button.btn').length,
    hint: document.querySelector('.char-card .char-switch-hint')?.textContent?.trim() ?? '',
  }));
  // v1.1: the bridge provider offers launcher-based character switching ("Wechseln" → confirm → game:restartWithCharacter).
  const swButtons = await page.evaluate(() => Array.from(document.querySelectorAll('.char-card .char-switch button.btn')).map((b) => b.textContent?.trim() ?? ''));
  await check(`${tag}: bridge roster offers "Wechseln" buttons + launcher hint`, sw.buttons === 2 && swButtons.every((b) => /Wechseln/.test(b)) && sw.hint.length > 0, `${sw.buttons} buttons | ${sw.hint}`);
  return info;
};

/* ───────────────────────────── dark 1440×900 ───────────────────────────── */
if (stage === 'all' || stage === 'dark') {
  const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark' });
  await shot(page, 'dashboard-bridge-dark-1440x900');
  await overflowCheck(page, 'dashboard-bridge-dark-1440x900');
  await floatChecks(page, 'dashboard-dark-1440');

  await nav(page, 'Kompass');
  await page.waitForTimeout(1400);
  await kompassChecks(page, 'kompass-dark-1440');
  await floatChecks(page, 'kompass-dark-1440');
  await shot(page, 'kompass-bridge-dark-1440x900');
  await overflowCheck(page, 'kompass-bridge-dark-1440x900');
  // P3-2: party behaviors are localized; raw "Undefined" must not appear.
  const partyBadges = await page.locator('.party-card .badge').allInnerTexts();
  await check(
    'kompass: party behavior localized (no raw "Undefined")',
    partyBadges.length >= 4 && partyBadges.every((b) => !/undefined/i.test(b)) && partyBadges.some((b) => /Unbekannt/.test(b)),
    partyBadges.map((b) => b.trim()).join(' | '),
  );
  // P3-4: API status capability rows use localized labels, wrap instead of clipping, and are not cut off.
  const healthInfo = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.health-card .health-row'));
    const clipped = Array.from(document.querySelectorAll('.health-card .health-desc')).filter((el) => el.scrollWidth > el.clientWidth + 1).length;
    return {
      wrap: rows.filter((r) => r.classList.contains('is-wrap')).length,
      clipped,
      text: rows.map((r) => (r.textContent ?? '').replace(/\s+/g, ' ').trim()),
    };
  });
  const healthText = healthInfo.text.join(' || ');
  await check(
    'kompass: API-Status capability rows localized + fully wrapped (not clipped)',
    healthInfo.wrap === 2 && healthInfo.clipped === 0 && !/character-select|skillbar|inventory/.test(healthText) && /Charakterwahl/.test(healthText) && /Skillleiste/.test(healthText),
    `wrap=${healthInfo.wrap} clipped=${healthInfo.clipped}`,
  );
  await scrollContent(page, 640);
  await shot(page, 'kompass-bridge-dark-1440x900-mid');
  await scrollContent(page, 1600);
  await shot(page, 'kompass-bridge-dark-1440x900-lower');
  await scrollContent(page, 99999);
  await shot(page, 'kompass-bridge-dark-1440x900-bottom');
  await scrollContent(page, 0);
  await fullShot(page, 'kompass-bridge-dark-1440x900-full');

  // Interaction: type filter chips + search + reset.
  await page.locator('.nearby-chip').filter({ hasText: /Gegner/ }).first().click();
  await page.waitForTimeout(350);
  const enemies = await page.locator('.nearby-row').count();
  await check('kompass: enemy filter shows 4 rows', enemies === 4, String(enemies));
  await page.locator('.nearby-toolbar input').first().fill('guard');
  await page.waitForTimeout(350);
  const filtered = await page.locator('.nearby-row').count();
  await check('kompass: search narrows enemies', filtered >= 1 && filtered < enemies, String(filtered));
  await shot(page, 'kompass-bridge-dark-1440x900-filtered');
  await page.locator('.nearby-search-clear').click();
  await page.waitForTimeout(200);
  await page.locator('.nearby-chip').filter({ hasText: /Alle/ }).first().click();
  await page.waitForTimeout(250);

  // Builds view: apply button is bound to the unified provider (Eigene API).
  await nav(page, 'Builds');
  await page.waitForTimeout(700);
  const buildsBadge = await page.locator('.page-actions .badge').first().innerText();
  await check('builds: header badge shows ReforgedBridge', /ReforgedBridge/.test(buildsBadge), buildsBadge);
  const buildsSubtitle = (await page.locator('.page-sub').first().innerText()).replace(/\s+/g, ' ');
  await check(
    'builds: subtitle names ReforgedBridge while bridge is active',
    /ReforgedBridge/.test(buildsSubtitle),
    buildsSubtitle,
  );
  await shot(page, 'builds-bridge-dark-1440x900');

  await nav(page, 'Einstellungen');
  await settingsNav(page, 'Eigene API');
  await shot(page, 'settings-api-dark-1440x900');
  await overflowCheck(page, 'settings-api-dark-1440x900');
  await scrollContent(page, 99999);
  await shot(page, 'settings-api-dark-1440x900-bottom');
  await scrollContent(page, 0);
  const settingsLabels = await page.locator('.settings-nav-item').allTextContents();
  console.log('[settings nav]', settingsLabels.map((s) => s.trim()).join(' | '));
  await ctx.close();
}

/* ───────────────────────────── light 1440×900 ───────────────────────────── */
if (stage === 'all' || stage === 'light') {
  const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'light' });
  await nav(page, 'Einstellungen');
  await page.getByRole('button', { name: 'Hell', exact: true }).click();
  await page.waitForTimeout(700);
  await settingsNav(page, 'Eigene API');
  await shot(page, 'settings-api-light-1440x900');
  await overflowCheck(page, 'settings-api-light-1440x900');
  await scrollContent(page, 99999);
  await shot(page, 'settings-api-light-1440x900-bottom');
  await scrollContent(page, 0);

  await nav(page, 'Übersicht');
  await page.waitForTimeout(500);
  await shot(page, 'dashboard-bridge-light-1440x900');
  await overflowCheck(page, 'dashboard-bridge-light-1440x900');
  await floatChecks(page, 'dashboard-light-1440');

  await nav(page, 'Kompass');
  await page.waitForTimeout(1400);
  await shot(page, 'kompass-bridge-light-1440x900');
  await overflowCheck(page, 'kompass-bridge-light-1440x900');
  await floatChecks(page, 'kompass-light-1440');
  await scrollContent(page, 700);
  await shot(page, 'kompass-bridge-light-1440x900-mid');
  await scrollContent(page, 0);
  await fullShot(page, 'kompass-bridge-light-1440x900-full');
  await ctx.close();
}

/* ───────────────────────────── 1280×800 dark ───────────────────────────── */
if (stage === 'all' || stage === 'sizes') {
  const { ctx, page } = await openStage({ width: 1280, height: 800, colorScheme: 'dark' });
  await shot(page, 'dashboard-bridge-dark-1280x800');
  await overflowCheck(page, 'dashboard-bridge-dark-1280x800');
  await floatChecks(page, 'dashboard-dark-1280');
  await nav(page, 'Kompass');
  await page.waitForTimeout(1400);
  await shot(page, 'kompass-bridge-dark-1280x800');
  await overflowCheck(page, 'kompass-bridge-dark-1280x800');
  const health1280 = await page.evaluate(() => ({
    clipped: Array.from(document.querySelectorAll('.health-card .health-desc')).filter((el) => el.scrollWidth > el.clientWidth + 1).length,
    overflowX: (() => { const c = document.querySelector('.app-content'); return c ? c.scrollWidth - c.clientWidth : 0; })(),
  }));
  await check('kompass-dark-1280: API-Status descriptions not clipped', health1280.clipped === 0 && health1280.overflowX === 0, JSON.stringify(health1280));
  await scrollContent(page, 650);
  await shot(page, 'kompass-bridge-dark-1280x800-mid');
  await scrollContent(page, 0);
  await fullShot(page, 'kompass-bridge-dark-1280x800-full');

  await nav(page, 'Einstellungen');
  await settingsNav(page, 'Eigene API');
  await shot(page, 'settings-api-dark-1280x800');
  await overflowCheck(page, 'settings-api-dark-1280x800');
  await scrollContent(page, 99999);
  await shot(page, 'settings-api-dark-1280x800-bottom');
  await ctx.close();
}

/* ───────────────────────────── 1120×720 dark + light ───────────────────────────── */
if (stage === 'all' || stage === 'narrow') {
  for (const scheme of ['dark', 'light']) {
    const { ctx, page } = await openStage({ width: 1120, height: 720, colorScheme: scheme });
    if (scheme === 'light') {
      await nav(page, 'Einstellungen');
      await page.getByRole('button', { name: 'Hell', exact: true }).click();
      await page.waitForTimeout(600);
      await nav(page, 'Übersicht');
      await page.waitForTimeout(500);
    }
    await shot(page, `dashboard-bridge-${scheme}-1120x720`);
    await overflowCheck(page, `dashboard-bridge-${scheme}-1120x720`);
    await floatChecks(page, `dashboard-${scheme}-1120`);
    await nav(page, 'Kompass');
    await page.waitForTimeout(1400);
    await shot(page, `kompass-bridge-${scheme}-1120x720`);
    await overflowCheck(page, `kompass-bridge-${scheme}-1120x720`);
    await floatChecks(page, `kompass-${scheme}-1120`);
    await scrollContent(page, 99999);
    await shot(page, `kompass-bridge-${scheme}-1120x720-bottom`);
    await overflowCheck(page, `kompass-bridge-${scheme}-1120x720-bottom`);
    await ctx.close();
  }
}

/* ───────────────────────────── EN 1280×800 ───────────────────────────── */
if (stage === 'all' || stage === 'en') {
  const { ctx, page } = await openStage({ width: 1280, height: 800, colorScheme: 'dark' });
  await nav(page, 'Einstellungen');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await page.waitForTimeout(700);
  await settingsNav(page, 'Own API');
  await shot(page, 'settings-api-en-1280x800');
  await nav(page, 'Compass');
  await page.waitForTimeout(1400);
  await shot(page, 'kompass-bridge-en-1280x800');
  await overflowCheck(page, 'kompass-bridge-en-1280x800');
  await scrollContent(page, 650);
  await shot(page, 'kompass-bridge-en-1280x800-mid');
  await ctx.close();
}

/* ───────────────────────────── HUD ───────────────────────────── */
if (stage === 'all' || stage === 'hud') {
  const ctx = await browser.newContext({ viewport: { width: 420, height: 212 }, deviceScaleFactor: 1, colorScheme: 'dark' });
  const hud = await ctx.newPage();
  attach(hud, 'hud');
  await hud.goto(BASE + '#hud', { waitUntil: 'load' });
  await hud.waitForSelector('.hud-card', { timeout: 15000 });
  await hud.waitForTimeout(1300);
  await hud.screenshot({ path: path.join(OUT, 'hud-bridge-dark.png') });
  console.log('shot hud-bridge-dark');
  const hudText = await hud.locator('.hud-card').innerText();
  await check('hud: character shown from bridge snapshot', /Mira Sternenlied/.test(hudText), hudText.replace(/\s+/g, ' ').slice(0, 80));
  const hudVitals = await hud.locator('.hud-vital-num').allInnerTexts();
  await check('hud: vitals rounded (no raw floats)', hudVitals.length === 2 && hudVitals.every((s) => /^\d+\/\d+$/.test(s.trim())), hudVitals.join(' | '));
  await ctx.close();

  // HUD offline with a bridge-focused setup.
  const offCtx = await browser.newContext({ viewport: { width: 420, height: 212 }, deviceScaleFactor: 1, colorScheme: 'dark' });
  const offHud = await offCtx.newPage();
  attach(offHud, 'hud-offline');
  await offHud.goto(BASE + '?demoBridge=off#hud', { waitUntil: 'load' });
  await offHud.waitForSelector('.hud-card', { timeout: 15000 });
  await offHud.waitForTimeout(1200);
  await offHud.screenshot({ path: path.join(OUT, 'hud-bridge-offline-dark.png') });
  console.log('shot hud-bridge-offline-dark');
  const offText = await offHud.locator('.hud-card').innerText();
  await check('hud offline: bridge-aware text', /ReforgedBridge offline/.test(offText) && /über das Tool/.test(offText), offText.replace(/\s+/g, ' ').slice(0, 90));
  await offCtx.close();
}

/* ───────────────────────────── Disconnected / off states ───────────────────────────── */
if (stage === 'all' || stage === 'states') {
  // Bridge offline → ReforgedBridge setup (no legacy provider fallback).
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark', query: '?demoBridge=off' });
    await nav(page, 'Kompass');
    await page.waitForTimeout(900);
    await shot(page, 'kompass-bridge-disconnected-dark-1440x900');
    await overflowCheck(page, 'kompass-bridge-disconnected-dark-1440x900');
    const title = await page.locator('.live-setup-title').first().innerText();
    await check('setup: bridge setup title', /ReforgedBridge/.test(title), title);
    const setupText = await page.locator('.live-setup').first().innerText();
    await check(
      'setup: no legacy provider fallback section',
      !/Fallback/i.test(setupText) && !/Setup anzeigen/i.test(setupText),
      setupText.replace(/\s+/g, ' ').slice(0, 120),
    );
    await ctx.close();
  }

  // Bridge offline, game running → inject button enabled; click inject → connects.
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark', query: '?demoBridge=off&demoGame=running' });
    await nav(page, 'Kompass');
    await page.waitForTimeout(800);
    await shot(page, 'kompass-bridge-ready-to-inject-dark-1440x900');
    const hint = await page.locator('.live-setup-gamehint').innerText();
    await check('setup: game-running hint', /PID/.test(hint), hint.trim());
    await page.getByRole('button', { name: /Bridge jetzt injizieren/ }).click();
    await page.waitForTimeout(2200);
    await shot(page, 'kompass-bridge-after-inject-dark-1440x900');
    const badge = await page.locator('.page-actions .badge').first().innerText();
    await check('setup: inject connects bridge', /Eigene API/.test(badge), badge);
    await ctx.close();
  }

  // Bridge offline, game stopped → inject shows an error toast.
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark', query: '?demoBridge=off' });
    await nav(page, 'Kompass');
    await page.waitForTimeout(700);
    await page.getByRole('button', { name: /Bridge jetzt injizieren/ }).click();
    await page.waitForTimeout(600);
    const toast = await page.locator('.toast, [role="alert"]').allInnerTexts();
    console.log('[inject-no-game toast]', toast.join(' || ').replace(/\s+/g, ' ').slice(0, 200));
    await shot(page, 'kompass-bridge-inject-error-dark-1440x900');
    await ctx.close();
  }

  // Bridge offline → dashboard card shows the own-API offline state (no fallback provider).
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark', query: '?demoBridge=off' });
    await nav(page, 'Übersicht');
    await page.waitForTimeout(700);
    const dashTitle = (await page.locator('#bridge-card-title').innerText()).trim();
    const dashCard = (await page.locator('.bridge-card').innerText()).replace(/\s+/g, ' ');
    await check(
      'bridge offline: dashboard shows own-API offline card',
      /Eigene API/.test(dashTitle) && /ReforgedBridge nicht erkannt/.test(dashCard),
      `${dashTitle} | ${dashCard.slice(0, 100)}`,
    );
    await shot(page, 'dashboard-bridge-offline-dark-1440x900');
    await ctx.close();
  }

  // Mode "Aus" → Kompass disabled state + neutral dashboard title.
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark' });
    await nav(page, 'Einstellungen');
    await settingsNav(page, 'Eigene API');
    const modes = (await page.locator('.segmented-item').allInnerTexts()).map((s) => s.trim());
    await check('settings: exactly two API modes (ReforgedBridge / Aus)', modes.length === 2 && /ReforgedBridge/.test(modes[0]) && /Aus/.test(modes[1]), modes.join(' | '));
    await page.locator('.segmented-item').filter({ hasText: /^Aus$/ }).click();
    await page.waitForTimeout(700);
    await shot(page, 'settings-api-mode-off-dark-1440x900');
    const statusText = await page.locator('.settings-content').innerText();
    await check('mode off: disabled note in settings', /deaktiviert/.test(statusText));
    await nav(page, 'Kompass');
    await page.waitForTimeout(900);
    await shot(page, 'kompass-api-off-dark-1440x900');
    const title = await page.locator('.live-setup-title').first().innerText();
    await check('mode off: Kompass shows disabled state', /deaktiviert/.test(title), title);
    await nav(page, 'Übersicht');
    await page.waitForTimeout(700);
    const offTitle = (await page.locator('#bridge-card-title').innerText()).trim();
    const offCard = (await page.locator('.bridge-card').innerText()).replace(/\s+/g, ' ');
    await check('mode off: dashboard card titled neutrally (Live-API)', offTitle === 'Live-API' && /Live-API deaktiviert/.test(offCard), `${offTitle} | ${offCard.slice(0, 80)}`);
    await shot(page, 'dashboard-api-off-dark-1440x900');
    await ctx.close();
  }

  // Capability gating: v1.1 native subset includes chat (native) but lacks skillbar/social/metrics → those cards are hidden and noted.
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark', query: '?demoCaps=native' });
    await nav(page, 'Kompass');
    await page.waitForTimeout(1300);
    await shot(page, 'kompass-bridge-gated-dark-1440x900');
    await overflowCheck(page, 'kompass-bridge-gated-dark-1440x900');
    const g = await page.evaluate(() => ({
      cards: document.querySelectorAll('.live-card').length,
      chat: !!document.querySelector('.chat-card'),
      skillbar: !!document.querySelector('.skillbar-card'),
      social: !!document.querySelector('.social-card'),
      metrics: !!document.querySelector('.metrics-card'),
      nearby: !!document.querySelector('.nearby-card'),
      events: !!document.querySelector('.events-card'),
      missing: document.querySelector('.live-section-missing')?.textContent?.trim() ?? '',
      caps: document.querySelectorAll('.live-provider-caps .cap-chip').length,
      healthTier2: Array.from(document.querySelectorAll('.health-row')).map((r) => r.textContent?.replace(/\s+/g, ' ').trim() ?? ''),
    }));
    console.log('[gated]', JSON.stringify(g));
    await check('gated: chat card renders with native chat; skillbar/social/metrics cards hidden', g.chat && !g.skillbar && !g.social && !g.metrics && g.nearby && g.events, `cards=${g.cards}`);
    await check('gated: only advertised capability chips (10)', g.caps === 10, String(g.caps));
    await check('gated: missing cards are named (without Chat)', /Skillleiste/.test(g.missing) && /Metriken/.test(g.missing) && !/Chat/.test(g.missing), g.missing);
    await ctx.close();
  }

  // Bridge toggle off (enabled:false) in bridge mode → Settings shows "Deaktiviert" without stale data; Kompass/dashboard show the disabled bridge.
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark' });
    await nav(page, 'Einstellungen');
    await settingsNav(page, 'Eigene API');
    await page.locator('.setting-row').filter({ hasText: 'Bridge aktivieren' }).locator('.toggle').click();
    await page.waitForTimeout(1200);
    const statusCard = await page.locator('.settings-content > .card').nth(2).innerText();
    const staleFree = !/Verbunden/.test(statusCard) && !/5181/.test(statusCard) && !/18432/.test(statusCard);
    await check(
      'bridge disabled: settings status shows Deaktiviert, no stale connected data',
      /Deaktiviert/.test(statusCard) && staleFree && /Bridge aktivieren/.test(statusCard),
      statusCard.replace(/\s+/g, ' ').slice(0, 120),
    );
    await scrollContent(page, 99999);
    await shot(page, 'settings-api-bridge-disabled-dark-1440x900');
    await scrollContent(page, 0);
    await nav(page, 'Kompass');
    await page.waitForTimeout(1300);
    const badge = await page.locator('.page-actions .badge').first().innerText();
    await check('bridge disabled: Kompass badge names the disabled bridge', /ReforgedBridge deaktiviert/.test(badge), badge);
    await shot(page, 'kompass-bridge-disabled-dark-1440x900');
    const setupTitle = await page.locator('.live-setup-title').first().innerText();
    await check('bridge disabled: Kompass shows bridge setup with disabled notice', /ReforgedBridge/.test(setupTitle), setupTitle);
    await nav(page, 'Übersicht');
    await page.waitForTimeout(600);
    await shot(page, 'dashboard-bridge-disabled-dark-1440x900');
    const dashTitle = (await page.locator('#bridge-card-title').innerText()).trim();
    const dashCard = (await page.locator('.bridge-card').innerText()).replace(/\s+/g, ' ');
    await check(
      'bridge disabled: dashboard shows bridge-off card',
      /Eigene API/.test(dashTitle) && /ReforgedBridge ist deaktiviert/.test(dashCard),
      `${dashTitle} | ${dashCard.slice(0, 90)}`,
    );
    await ctx.close();
  }
}

console.log('--- checks ---');
for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? ' – ' + c.detail : ''}`);
console.log(`--- summary: ${checks.filter((c) => c.ok).length}/${checks.length} checks passed ---`);
console.log('--- console/page errors ---');
if (allErrors.length === 0) console.log('none');
else for (const e of allErrors.slice(0, 40)) console.log(e);

await browser.close();
process.exit(checks.some((c) => !c.ok) ? 1 : 0);
