// Visual + light functional QA for the v1.1 UI, using the browser demo bridge.
// Covers: Settings → Updates (all states), Kompass character switch (confirm dialog, busy row, toast),
// named inventory items, entity effect remaining times and native chat capability.
//
// Usage: node tests/ui/visual/qa-v11.mjs [all|settings|kompass]
// Requires the Vite renderer preview on http://localhost:5174 (npm run dev:renderer).
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const EXE = 'C:/Users/FreakItOut/AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe';
const BASE = 'http://localhost:5174/';
const ROOT = 'C:/Users/FreakItOut/Documents/GW Reforged Tool';
const OUT = path.join(ROOT, 'docs/screenshots/ui-v11');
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
  await page.waitForTimeout(1250);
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
  await page.waitForTimeout(800);
};

const settingsNav = async (page, label) => {
  await page.locator('.settings-nav-item').filter({ hasText: label }).first().click();
  await page.waitForTimeout(650);
};

const scrollToSel = async (page, sel, offset = 14) => {
  await page.evaluate(
    ({ sel, offset }) => {
      const el = document.querySelector(sel);
      const c = document.querySelector('.app-content');
      if (el && c) {
        const r = el.getBoundingClientRect();
        const cr = c.getBoundingClientRect();
        c.scrollTo({ top: Math.max(0, c.scrollTop + (r.top - cr.top) - offset), behavior: 'instant' });
      }
    },
    { sel, offset },
  );
  await page.waitForTimeout(380);
};

const check = async (name, cond, detail = '') => {
  checks.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' – ' + detail : ''}`);
};

const overflowCheck = async (page, name) => {
  const info = await page.evaluate(() => {
    const content = document.querySelector('.app-content');
    const bad = [];
    const cRect = content ? content.getBoundingClientRect() : null;
    if (cRect) {
      for (const el of Array.from(document.querySelectorAll('.view-root *'))) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const cs = getComputedStyle(el);
        if (cs.position === 'fixed' || el.closest('.modal-backdrop, .toast-viewport, .live-radar, .skillbar-cd')) continue;
        let p = el.parentElement;
        let clipped = false;
        while (p && p !== content) {
          const pcs = getComputedStyle(p);
          if (pcs.overflowX !== 'visible' || pcs.overflowY !== 'visible') {
            const pr = p.getBoundingClientRect();
            if (r.right <= pr.right + 1) clipped = true;
            break;
          }
          p = p.parentElement;
        }
        if (clipped) continue;
        if (r.right > cRect.right + 1) {
          const cls = typeof el.className === 'string' ? el.className.split(' ').slice(0, 2).join('.') : el.tagName;
          bad.push(`${el.tagName}.${cls} right=${Math.round(r.right)} > ${Math.round(cRect.right)}`);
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
  await check(`${name}: no horizontal overflow`, !hScroll && info.bad.length === 0, `scroll=${info.contentScrollW}/${info.contentClientW}${info.bad.length ? ' BAD: ' + info.bad.join(' | ') : ''}`);
  return info;
};

/** Switch theme through the real UI (Settings → Darstellung → Hell/Dunkel). */
const setTheme = async (page, label) => {
  await nav(page, 'Einstellungen');
  await settingsNav(page, 'Darstellung');
  await page.getByRole('button', { name: label, exact: true }).click();
  await page.waitForTimeout(550);
};

const openUpdates = async (page) => {
  await nav(page, 'Einstellungen');
  await settingsNav(page, 'Updates');
};

const panelState = async (page) => {
  return page.evaluate(() => ({
    state: document.querySelector('.updates-panel')?.getAttribute('data-update-state') ?? '',
    badge: document.querySelector('.updates-status-card .section-actions .badge')?.textContent?.trim() ?? '',
    panel: (document.querySelector('.updates-panel')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    checkDisabled: document.querySelector('#update-check-btn')?.disabled ?? null,
    installDisabled: document.querySelector('#update-install-btn')?.disabled ?? null,
    installLabel: document.querySelector('#update-install-btn')?.textContent?.trim() ?? '',
    saveState: document.querySelector('.updates-save-state')?.textContent?.trim() ?? '',
  }));
};

const waitState = async (page, state, timeout = 8000) => {
  await page.waitForFunction((s) => document.querySelector('.updates-panel')?.getAttribute('data-update-state') === s, state, { timeout });
  await page.waitForTimeout(220);
};

/* ═════════════════════════════════ Settings → Updates ═════════════════════════════════ */

if (stage === 'all' || stage === 'settings') {
  // ── 1) Default (available) → interactive download → downloaded → confirm → installing (dark 1440×900)
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark' });
    await openUpdates(page);
    await page.waitForTimeout(500);
    await shot(page, 'updates-config-dark-1440x900');
    let s = await panelState(page);
    await check('updates: default demo state is available', s.state === 'available' && /Update verfügbar/.test(s.badge), `${s.state} / ${s.badge}`);
    await check('updates: available shows version, notes, asset', /v1\.1\.0/.test(s.panel) && /Update verfügbar/.test(s.panel) && /GW-Reforged-Tool-1\.1\.0-x64\.exe/.test(s.panel) && /Installer/.test(s.panel) && /Änderungen/.test(s.panel), s.panel.slice(0, 160));
    await check('updates: available shows published date + source + last checked', /Veröffentlicht:/.test(s.panel) && /Quelle: GitHub-Releases/.test(await page.locator('.updates-status-card').innerText()) && /Zuletzt geprüft:/.test(await page.locator('.updates-status-card').innerText()), '');
    await check('updates: nav entry exists', (await page.locator('.settings-nav-item').filter({ hasText: 'Updates' }).count()) === 1, '');
    await scrollToSel(page, '.updates-status-card');
    await shot(page, 'updates-available-dark-1440x900');
    await overflowCheck(page, 'updates-available-dark-1440');
    await scrollToSel(page, '.updates-hints-card');
    await shot(page, 'updates-hints-dark-1440x900');
    await scrollToSel(page, '.updates-status-card');

    // download → progress
    await page.locator('#update-download-btn').click();
    await page.waitForFunction(() => document.querySelector('.updates-panel')?.getAttribute('data-update-state') === 'downloading', null, { timeout: 4000 });
    await page.waitForTimeout(650);
    const dl = await page.evaluate(() => ({
      pct: document.querySelector('.updates-progress-pct')?.textContent?.trim() ?? '',
      bytes: document.querySelector('.updates-progress-bytes')?.textContent?.trim() ?? '',
      checkDisabled: document.querySelector('#update-check-btn')?.disabled ?? null,
      bar: document.querySelector('.updates-panel .progress')?.getAttribute('aria-valuenow') ?? null,
    }));
    await check('updates: downloading shows progress bar, percent and bytes; check disabled', /^\d+ %$/.test(dl.pct) && /MB|KB|GB/.test(dl.bytes) && dl.checkDisabled === true && dl.bar !== null, JSON.stringify(dl));
    await shot(page, 'updates-downloading-dark-1440x900');
    await waitState(page, 'downloaded', 8000);
    s = await panelState(page);
    await check('updates: download finishes in downloaded (installer, canInstall)', /heruntergeladen und geprüft/i.test(s.panel) && /SHA-256/.test(s.panel) && s.installDisabled === false && /Installer starten & App beenden/.test(s.installLabel), `${s.installLabel} disabled=${s.installDisabled}`);
    await shot(page, 'updates-downloaded-dark-1440x900');

    // install → confirm dialog (installer behavior)
    await page.locator('#update-install-btn').click();
    await page.waitForSelector('.modal .confirm-title', { timeout: 3000 });
    const modal = await page.evaluate(() => ({
      title: document.querySelector('.modal .confirm-title')?.textContent?.trim() ?? '',
      body: document.querySelector('.modal .confirm-text')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      confirm: document.querySelector('.modal .confirm-actions .btn-primary')?.textContent?.trim() ?? '',
    }));
    await check('updates: installer confirm dialog explains installer + quit', /Update installieren\?/.test(modal.title) && /Installer/.test(modal.body) && /beendet/.test(modal.body) && /GW-Reforged-Tool-1\.1\.0-x64\.exe/.test(modal.body) && /Installer starten & App beenden/.test(modal.confirm), `${modal.title} | ${modal.confirm}`);
    await page.waitForTimeout(250);
    await shot(page, 'updates-install-confirm-dark-1440x900');
    await page.locator('.modal .confirm-actions .btn-primary').click();
    await waitState(page, 'installing', 4000);
    s = await panelState(page);
    await check('updates: confirm → installing, all actions disabled', /Wird installiert/.test(s.badge) && s.checkDisabled === true, `${s.badge} checkDisabled=${s.checkDisabled}`);
    await shot(page, 'updates-installing-dark-1440x900');
    await ctx.close();
  }

  // ── 2) Error state + retry (checking → error → available)
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark', query: '?demoUpdate=error' });
    await openUpdates(page);
    await waitState(page, 'error', 3000);
    let s = await panelState(page);
    await check('updates: error state inline message + retry', /Fehler/.test(s.badge) && /Kein veröffentlichtes Release gefunden/.test(s.panel) && /Code: no_release/.test(s.panel), s.panel.slice(0, 140));
    await scrollToSel(page, '.updates-status-card');
    await shot(page, 'updates-error-dark-1440x900');
    await overflowCheck(page, 'updates-error-dark-1440');
    // retry #1 → checking → error again
    await page.locator('#update-retry-btn').click();
    await page.waitForTimeout(260);
    s = await panelState(page);
    await check('updates: retry shows checking spinner state', s.state === 'checking' && /Prüfe …/.test(s.badge), `${s.state} / ${s.badge}`);
    await shot(page, 'updates-checking-dark-1440x900');
    await waitState(page, 'error', 4000);
    s = await panelState(page);
    await check('updates: second error maps network message + code', /Netzwerkfehler/.test(s.panel) && /ENOTFOUND/.test(s.panel), s.panel.slice(0, 140));
    await shot(page, 'updates-error-network-dark-1440x900');
    // retry #2 → recovers to available
    await page.locator('#update-retry-btn').click();
    await waitState(page, 'available', 5000);
    s = await panelState(page);
    await check('updates: retry after recovery reaches available', s.state === 'available' && /Update herunterladen/.test(s.panel), s.panel.slice(0, 100));
    await ctx.close();
  }

  // ── 3) Up-to-date, idle → check, unsupported
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark', query: '?demoUpdate=up_to_date' });
    await openUpdates(page);
    await waitState(page, 'up_to_date', 3000);
    let s = await panelState(page);
    await check('updates: up_to_date shows latest-checked hint', /Aktuell/.test(s.badge) && /neuesten Stand/.test(s.panel) && /1\.0\.0/.test(s.panel), s.panel.slice(0, 120));
    await scrollToSel(page, '.updates-status-card');
    await shot(page, 'updates-up-to-date-dark-1440x900');
    await ctx.close();
  }
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark', query: '?demoUpdate=idle' });
    await openUpdates(page);
    await waitState(page, 'idle', 3000);
    let s = await panelState(page);
    await check('updates: idle explains how to check', /Bereit/.test(s.badge) && /Noch nicht geprüft/.test(s.panel), s.panel.slice(0, 120));
    await scrollToSel(page, '.updates-status-card');
    await shot(page, 'updates-idle-dark-1440x900');
    await page.locator('#update-check-btn').click();
    await waitState(page, 'available', 6000);
    s = await panelState(page);
    await check('updates: "Jetzt prüfen" from idle reaches available', s.state === 'available', s.state);
    await ctx.close();
  }
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark', query: '?demoUpdate=unsupported' });
    await openUpdates(page);
    await waitState(page, 'unsupported', 3000);
    const s = await panelState(page);
    await check('updates: unsupported hints development/unpackaged build', /Nicht unterstützt/.test(s.badge) && /Entwicklungsversion/.test(s.panel) && /unverpackt/.test(s.panel), s.panel.slice(0, 150));
    await scrollToSel(page, '.updates-status-card');
    await shot(page, 'updates-unsupported-dark-1440x900');
    await ctx.close();
  }

  // ── 4) Downloaded variants: dev, portable (confirm body), manual hints
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark', query: '?demoUpdate=dev' });
    await openUpdates(page);
    await waitState(page, 'downloaded', 3000);
    let s = await panelState(page);
    await check('updates: dev build → install disabled + "In der Entwicklungsversion nicht installierbar"', s.installDisabled === true && /In der Entwicklungsversion nicht installierbar/.test(s.panel), `disabled=${s.installDisabled}`);
    await scrollToSel(page, '.updates-status-card');
    await shot(page, 'updates-downloaded-dev-dark-1440x900');
    await ctx.close();
  }
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark', query: '?demoUpdate=portable' });
    await openUpdates(page);
    await waitState(page, 'downloaded', 3000);
    let s = await panelState(page);
    await check('updates: portable downloaded → label "Update installieren & neu starten", enabled', s.installDisabled === false && /Update installieren & neu starten/.test(s.installLabel) && /portable Version/.test(s.panel), `${s.installLabel} disabled=${s.installDisabled}`);
    await scrollToSel(page, '.updates-status-card');
    await shot(page, 'updates-downloaded-portable-dark-1440x900');
    await page.locator('#update-install-btn').click();
    await page.waitForSelector('.modal .confirm-title', { timeout: 3000 });
    const modal = await page.evaluate(() => ({
      body: document.querySelector('.modal .confirm-text')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      confirm: document.querySelector('.modal .confirm-actions .btn-primary')?.textContent?.trim() ?? '',
    }));
    await check('updates: portable confirm dialog explains portable swap', /portable Version/.test(modal.body) && /ersetzt/.test(modal.body) && /Update installieren & neu starten/.test(modal.confirm), modal.confirm);
    await page.waitForTimeout(250);
    await shot(page, 'updates-install-confirm-portable-dark-1440x900');
    await ctx.close();
  }
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark', query: '?demoUpdate=portable-installer' });
    await openUpdates(page);
    await waitState(page, 'downloaded', 3000);
    const s = await panelState(page);
    await check('updates: installer asset on portable build → manual hint with file', s.installDisabled === true && /nur ein Installer gefunden/.test(s.panel) && /GW-Reforged-Tool-1\.1\.0-x64\.exe/.test(s.panel), `disabled=${s.installDisabled}`);
    await scrollToSel(page, '.updates-status-card');
    await shot(page, 'updates-downloaded-manual-installer-dark-1440x900');
    await ctx.close();
  }
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark', query: '?demoUpdate=installer-portable' });
    await openUpdates(page);
    await waitState(page, 'downloaded', 3000);
    const s = await panelState(page);
    await check('updates: portable asset on installed build → manual hint with file', s.installDisabled === true && /kein Installer gefunden/.test(s.panel) && /GW-Reforged-Tool-1\.1\.0-portable\.exe/.test(s.panel), `disabled=${s.installDisabled}`);
    await scrollToSel(page, '.updates-status-card');
    await shot(page, 'updates-downloaded-manual-portable-dark-1440x900');
    await ctx.close();
  }
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark', query: '?demoUpdate=error-download' });
    await openUpdates(page);
    await waitState(page, 'error', 3000);
    const s = await panelState(page);
    await check('updates: checksum_mismatch error mapped with affected package shown', /SHA-256-Prüfsumme stimmt nicht/.test(s.panel) && /Betroffenes Paket: GW-Reforged-Tool-1\.1\.0-x64\.exe/.test(s.panel), s.panel.slice(0, 200));
    await scrollToSel(page, '.updates-status-card');
    await shot(page, 'updates-error-checksum-dark-1440x900');
    await ctx.close();
  }

  // ── 5) Config editing: validation, debounce/blur save, subtle save status, reset on feed/repo change
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark' });
    await openUpdates(page);
    const repo = page.locator('#update-repo');
    const feed = page.locator('#update-manifest-url');

    // invalid repo → inline error, nothing saved
    await repo.fill('bad repo');
    await page.waitForTimeout(250);
    await repo.blur();
    await page.waitForTimeout(300);
    let err = await page.locator('.updates-field-error').allInnerTexts();
    await check('updates config: invalid repo shows inline error', err.some((e) => /Format: owner\/name/.test(e)), err.join(' | '));
    await shot(page, 'updates-config-errors-dark-1440x900');
    // empty repo on blur → restored to persisted value
    await repo.fill('');
    await repo.blur();
    await page.waitForTimeout(300);
    await check('updates config: empty repo restores persisted value', (await repo.inputValue()) === 'FreakItOut/GW-Reforged-Tool' && (await page.locator('.updates-field-error').count()) === 0, await repo.inputValue());

    // valid repo → debounce save → subtle "Gespeichert" status; feed/repo change resets status to idle
    await repo.fill('some-org/some-repo');
    await page.waitForFunction(() => /Gespeichert/.test(document.querySelector('.updates-save-state')?.textContent ?? ''), null, { timeout: 4000 });
    await page.waitForTimeout(350);
    let s = await panelState(page);
    await check('updates config: valid repo saved (debounced) with subtle status + status reset to idle', /Gespeichert/.test(s.saveState) && s.state === 'idle', `save="${s.saveState}" state=${s.state}`);
    await shot(page, 'updates-config-saved-dark-1440x900');

    // invalid feed URL → inline error
    await feed.fill('ftp://example.com/latest.json');
    await page.waitForTimeout(200);
    await feed.blur();
    await page.waitForTimeout(250);
    err = await page.locator('.updates-field-error').allInnerTexts();
    await check('updates config: non-http feed URL rejected inline', err.some((e) => /gültige http\(s\)-URL/.test(e)), err.join(' | '));

    // valid feed URL → saved on blur
    await feed.fill('https://updates.example.com/latest.json');
    await feed.blur();
    await page.waitForFunction(() => /Gespeichert/.test(document.querySelector('.updates-save-state')?.textContent ?? ''), null, { timeout: 4000 });
    await page.waitForTimeout(250);
    // auto-check toggle saves immediately
    await page.locator('#update-auto-check').click();
    await page.waitForFunction(() => /Gespeichert/.test(document.querySelector('.updates-save-state')?.textContent ?? ''), null, { timeout: 4000 });
    await page.waitForTimeout(250);
    const toggled = await page.locator('#update-auto-check').getAttribute('aria-checked');
    await check('updates config: auto-check toggle saves', toggled === 'false', `aria-checked=${toggled}`);
    // manual check with custom feed → source custom
    await page.locator('#update-check-btn').click();
    await waitState(page, 'available', 6000);
    const statusText = (await page.locator('.updates-status-card').innerText()).replace(/\s+/g, ' ');
    await check('updates config: custom feed check reports custom manifest source', /Quelle: eigenes Manifest/.test(statusText), statusText.slice(-120));
    await scrollToSel(page, '.updates-config-card');
    await shot(page, 'updates-config-custom-feed-dark-1440x900');
    await ctx.close();
  }

  // ── 6) Light 1440×900: available, downloaded, confirm, error
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark' });
    await setTheme(page, 'Hell');
    await settingsNav(page, 'Updates');
    await page.waitForTimeout(500);
    await shot(page, 'updates-config-light-1440x900');
    await scrollToSel(page, '.updates-status-card');
    await shot(page, 'updates-available-light-1440x900');
    await page.locator('#update-download-btn').click();
    await page.waitForTimeout(700);
    await shot(page, 'updates-downloading-light-1440x900');
    await waitState(page, 'downloaded', 8000);
    await shot(page, 'updates-downloaded-light-1440x900');
    await page.locator('#update-install-btn').click();
    await page.waitForSelector('.modal .confirm-title', { timeout: 3000 });
    await page.waitForTimeout(250);
    await shot(page, 'updates-install-confirm-light-1440x900');
    await overflowCheck(page, 'updates-light-1440');
    await ctx.close();
  }
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark', query: '?demoUpdate=error' });
    await setTheme(page, 'Hell');
    await settingsNav(page, 'Updates');
    await waitState(page, 'error', 3000);
    await scrollToSel(page, '.updates-status-card');
    await shot(page, 'updates-error-light-1440x900');
    await ctx.close();
  }

  // ── 7) 1280×800 dark + EN
  {
    const { ctx, page } = await openStage({ width: 1280, height: 800, colorScheme: 'dark' });
    await openUpdates(page);
    await page.waitForTimeout(400);
    await shot(page, 'updates-config-dark-1280x800');
    await overflowCheck(page, 'updates-config-dark-1280');
    await scrollToSel(page, '.updates-status-card');
    await shot(page, 'updates-available-dark-1280x800');
    await overflowCheck(page, 'updates-available-dark-1280');
    await waitState(page, 'available', 3000);
    await page.locator('#update-download-btn').click();
    await waitState(page, 'downloaded', 8000);
    await shot(page, 'updates-downloaded-dark-1280x800');
    await ctx.close();
  }
  {
    const { ctx, page } = await openStage({ width: 1280, height: 800, colorScheme: 'dark' });
    await nav(page, 'Einstellungen');
    await settingsNav(page, 'Darstellung');
    await page.getByRole('button', { name: 'English', exact: true }).click();
    await page.waitForTimeout(600);
    await settingsNav(page, 'Updates');
    await page.waitForTimeout(500);
    await shot(page, 'updates-config-en-1280x800');
    await scrollToSel(page, '.updates-status-card');
    await shot(page, 'updates-available-en-1280x800');
    const en = await page.evaluate(() => (document.querySelector('.settings-content')?.textContent ?? '').replace(/\s+/g, ' '));
    await check('updates EN: all key labels translated', /Version & update source/.test(en) && /Check now/.test(en) && /Update available/.test(en) && /Download update/.test(en) && /Security & notes/.test(en) && !/Aktuelle Version|Jetzt prüfen|Update verfügbar|Sicherheit/.test(en), en.slice(0, 120));
    await page.locator('#update-download-btn').click();
    await page.waitForTimeout(700);
    await scrollToSel(page, '.updates-status-card');
    await shot(page, 'updates-downloading-en-1280x800');
    await waitState(page, 'downloaded', 8000);
    await page.waitForTimeout(250);
    await shot(page, 'updates-downloaded-en-1280x800');
    await overflowCheck(page, 'updates-en-1280');
    await ctx.close();
  }

  // ── 8) 1120×720 dark (minimum window width): single-column source fields, no horizontal overflow
  {
    const { ctx, page } = await openStage({ width: 1120, height: 720, colorScheme: 'dark' });
    await openUpdates(page);
    await page.waitForTimeout(450);
    const cols = await page.evaluate(() => getComputedStyle(document.querySelector('.updates-source-grid')).gridTemplateColumns.split(' ').length);
    await check('updates 1120: source fields stack into one column', cols === 1, `columns=${cols}`);
    await shot(page, 'updates-config-dark-1120x720');
    await overflowCheck(page, 'updates-config-dark-1120');
    await scrollToSel(page, '.updates-status-card');
    await shot(page, 'updates-available-dark-1120x720');
    await overflowCheck(page, 'updates-available-dark-1120');
    await page.locator('#update-download-btn').click();
    await waitState(page, 'downloaded', 8000);
    await shot(page, 'updates-downloaded-dark-1120x720');
    await ctx.close();
  }
}

/* ═════════════════════════════════ Kompass: switch, inventory, effects ═════════════════════════════════ */

const kompassChecks = async (page, tag) => {
  const info = await page.evaluate(() => ({
    name: document.querySelector('.char-card .char-name')?.textContent?.trim() ?? '',
    heading: document.querySelector('.char-card .char-switch .eyebrow')?.textContent?.trim() ?? '',
    buttons: Array.from(document.querySelectorAll('.char-card .char-switch li')).map((li) => ({
      name: li.querySelector('.char-switch-name')?.textContent?.trim() ?? '',
      btn: li.querySelector('button.btn')?.textContent?.trim() ?? '',
      hasSpinner: !!li.querySelector('button.btn svg.spin'),
      disabled: li.querySelector('button.btn')?.disabled ?? null,
    })),
    hint: document.querySelector('.char-card .char-switch-hint')?.textContent?.trim() ?? '',
  }));
  await check(
    `${tag}: bridge roster shows "Wechseln" buttons for non-current characters`,
    info.buttons.length === 2 && info.buttons.every((b) => /Wechseln/.test(b.btn)) && info.buttons.some((b) => b.name === 'Kael Schattenklinge'),
    JSON.stringify(info.buttons),
  );
  await check(`${tag}: roster heading + launcher hint`, /Weitere Charaktere|Other characters/.test(info.heading) && /startet es mit dem gewählten Charakter neu|restarts it with the selected character/.test(info.hint), `${info.heading} | ${info.hint}`);
  return info;
};

const inventoryChecks = async (page, tag) => {
  const inv = await page.evaluate(() => {
    const card = document.querySelector('.inventory-card');
    return {
      rows: Array.from(document.querySelectorAll('.inventory-card .inv-item-row')).map((r) => r.textContent?.replace(/\s+/g, ' ').trim()),
      title: document.querySelector('.inventory-card .inv-items-head .eyebrow')?.textContent?.trim() ?? '',
      toggle: document.querySelector('.inventory-card .inv-items-toggle')?.textContent?.trim() ?? '',
      bags: document.querySelectorAll('.inventory-card .bag-row').length,
      summary: document.querySelector('.inventory-card .inv-summary')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    };
  });
  await check(`${tag}: inventory shows named items with quantities (preview + toggle)`, inv.rows.length === 8 && inv.rows.some((r) => /Glob of Ectoplasm\s*×12/.test(r ?? '')) && inv.rows.some((r) => /Vial of Dye \[Black\]\s*×2/.test(r ?? '')) && /Alle anzeigen \(14\)|Show all \(14\)/.test(inv.toggle) && inv.bags === 5, `${inv.rows.length} rows | ${inv.toggle} | ${inv.rows.slice(0, 2).join(', ')}`);
  return inv;
};

const effectChecks = async (page, tag) => {
  const fx = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.nearby-row'));
    const chips = Array.from(document.querySelectorAll('.nearby-row .effect-chip')).map((c) => ({
      text: c.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      time: c.querySelector('.effect-chip-time')?.textContent?.trim() ?? null,
      title: c.getAttribute('title') ?? '',
    }));
    return { chips, rows: rows.length };
  });
  const timed = fx.chips.filter((c) => c.time);
  const watch = fx.chips.find((c) => /Watch Yourself!/.test(c.text));
  await check(
    `${tag}: effect chips show remaining seconds when remainingMs != null`,
    timed.length >= 3 && timed.every((c) => /^\d+(,\d)? s$/.test(c.time ?? '')) && !!watch && /^\d+(,\d)? s$/.test(watch?.time ?? '') && /Watch Yourself!/.test(watch?.title ?? ''),
    `timed=${timed.length}/${fx.chips.length} watch="${watch?.text ?? ''}" samples=${timed.slice(0, 4).map((c) => c.text).join(' | ')}`,
  );
  // Effect without remainingMs (Mending on Tahlkora, skill 290) renders the name without a fake time.
  const mending = fx.chips.find((c) => /Mending/.test(c.text));
  await check(`${tag}: effect without remainingMs shows no fake time`, !!mending && mending.time === null, mending?.text ?? 'missing');
  return fx;
};

if (stage === 'all' || stage === 'kompass') {
  // ── 1) Dark 1440×900: roster buttons → confirm → busy row → success toast, inventory, effects
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark' });
    await nav(page, 'Kompass');
    await page.waitForTimeout(1400);
    await kompassChecks(page, 'kompass-dark-1440');
    await overflowCheck(page, 'kompass-dark-1440-top');
    await shot(page, 'kompass-switch-dark-1440x900');

    // click "Wechseln" on Kael → confirm dialog
    await page.locator('.char-card .char-switch li', { hasText: 'Kael Schattenklinge' }).locator('button.btn').click();
    await page.waitForSelector('.modal .confirm-title', { timeout: 3000 });
    const modal = await page.evaluate(() => ({
      title: document.querySelector('.modal .confirm-title')?.textContent?.trim() ?? '',
      body: document.querySelector('.modal .confirm-text')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      note: document.querySelector('.modal .confirm-note')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      confirm: document.querySelector('.modal .confirm-actions .btn-primary')?.textContent?.trim() ?? '',
      cancel: document.querySelector('.modal .confirm-actions .btn-ghost')?.textContent?.trim() ?? '',
    }));
    await check(
      'kompass: confirm dialog text (name, unsaved progress, auto-login hint, confirm label)',
      modal.title === 'Charakter wechseln?' &&
        modal.body === 'Spiel wird beendet und mit Kael Schattenklinge neu gestartet. Nicht gespeicherten Fortschritt beachten.' &&
        /Auto-Login/.test(modal.note) &&
        /manuell/.test(modal.note) &&
        /Wechseln & neu starten/.test(modal.confirm) &&
        /Abbrechen/.test(modal.cancel),
      `${modal.title} | ${modal.body} | note=${modal.note} | ${modal.confirm}`,
    );
    await page.waitForTimeout(300);
    await shot(page, 'kompass-switch-confirm-dark-1440x900');

    // cancel first: nothing changes, no spinner, game stays stopped
    await page.locator('.modal .confirm-actions .btn-ghost').click();
    await page.waitForTimeout(450);
    const afterCancel = await page.evaluate(() => ({
      modal: !!document.querySelector('.modal'),
      name: document.querySelector('.char-card .char-name')?.textContent?.trim() ?? '',
      spinners: document.querySelectorAll('.char-card .char-switch button.btn svg.spin').length,
    }));
    await check('kompass: cancel closes dialog without switching', !afterCancel.modal && afterCancel.name === 'Mira Sternenlied' && afterCancel.spinners === 0, JSON.stringify(afterCancel));

    // confirm → busy spinner on the row
    await page.locator('.char-card .char-switch li', { hasText: 'Kael Schattenklinge' }).locator('button.btn').click();
    await page.waitForSelector('.modal .confirm-title', { timeout: 3000 });
    await page.locator('.modal .confirm-actions .btn-primary').click();
    await page.waitForTimeout(280);
    const busy = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.char-card .char-switch li'));
      return {
        modal: !!document.querySelector('.modal'),
        rows: rows.map((li) => ({
          name: li.querySelector('.char-switch-name')?.textContent?.trim() ?? '',
          spinner: !!li.querySelector('button.btn svg.spin'),
          disabled: li.querySelector('button.btn')?.disabled ?? null,
          switching: li.classList.contains('is-switching'),
        })),
      };
    });
    const kaelRow = busy.rows.find((r) => r.name === 'Kael Schattenklinge');
    const aldricRow = busy.rows.find((r) => r.name === 'Bruder Aldric');
    await check('kompass: confirmed switch closes dialog and shows busy spinner on the chosen row', !busy.modal && kaelRow?.spinner === true && kaelRow?.disabled === true && aldricRow?.disabled === true && kaelRow?.switching === true, JSON.stringify(busy.rows));
    await shot(page, 'kompass-switch-busy-dark-1440x900');

    // success: toast + character switched
    await page.waitForSelector('.toast-success', { timeout: 8000 });
    const toast = await page.locator('.toast-success').last().innerText();
    await page.waitForFunction(() => /Kael Schattenklinge/.test(document.querySelector('.char-card .char-name')?.textContent ?? ''), null, { timeout: 9000 });
    await page.waitForTimeout(500);
    const after = await page.evaluate(() => ({
      name: document.querySelector('.char-card .char-name')?.textContent?.trim() ?? '',
      spinners: document.querySelectorAll('.char-card .char-switch button.btn svg.spin').length,
      rows: Array.from(document.querySelectorAll('.char-card .char-switch li')).map((li) => li.querySelector('.char-switch-name')?.textContent?.trim()),
    }));
    // Game was not running here → the RPC launches it with -character; the toast says "gestartet" (not "neu gestartet").
    await check('kompass: success toast + character view switched to Kael, busy reset', /Spiel mit Kael Schattenklinge gestartet/.test(toast.replace(/\s+/g, ' ')) && after.name === 'Kael Schattenklinge' && after.spinners === 0 && after.rows.includes('Mira Sternenlied'), `${toast.replace(/\s+/g, ' ')} | ${after.name} | rows=${after.rows.join(', ')}`);
    await shot(page, 'kompass-switch-success-dark-1440x900');

    // Inventory named items
    await scrollToSel(page, '.inventory-card', 90);
    await inventoryChecks(page, 'kompass-dark-1440');
    await overflowCheck(page, 'kompass-dark-1440-inventory');
    await shot(page, 'kompass-inventory-items-dark-1440x900');
    await page.locator('.inventory-card .inv-items-toggle').click();
    await page.waitForTimeout(350);
    const expanded = await page.evaluate(() => ({
      rows: document.querySelectorAll('.inventory-card .inv-item-row').length,
      toggle: document.querySelector('.inventory-card .inv-items-toggle')?.textContent?.trim() ?? '',
      scrollable: document.querySelector('.inventory-card .inv-item-list')?.classList.contains('is-expanded') ?? false,
    }));
    await check('kompass: "Alle anzeigen" expands to all 14 named items', expanded.rows === 14 && /Weniger anzeigen/.test(expanded.toggle) && expanded.scrollable, JSON.stringify(expanded));
    await shot(page, 'kompass-inventory-expanded-dark-1440x900');
    await page.locator('.inventory-card .inv-items-toggle').click();
    await page.waitForTimeout(250);

    // Effects with remaining seconds
    await scrollToSel(page, '.nearby-card', 90);
    await effectChecks(page, 'kompass-dark-1440');
    await overflowCheck(page, 'kompass-dark-1440-nearby');
    await shot(page, 'kompass-entities-effects-dark-1440x900');
    await ctx.close();
  }

  // ── 2) 1280×800 dark: layout checks for inventory + effects
  {
    const { ctx, page } = await openStage({ width: 1280, height: 800, colorScheme: 'dark' });
    await nav(page, 'Kompass');
    await page.waitForTimeout(1400);
    await shot(page, 'kompass-switch-dark-1280x800');
    await overflowCheck(page, 'kompass-dark-1280-top');
    await scrollToSel(page, '.inventory-card', 90);
    await inventoryChecks(page, 'kompass-dark-1280');
    await overflowCheck(page, 'kompass-dark-1280-inventory');
    await shot(page, 'kompass-inventory-items-dark-1280x800');
    await scrollToSel(page, '.nearby-card', 90);
    await effectChecks(page, 'kompass-dark-1280');
    await overflowCheck(page, 'kompass-dark-1280-nearby');
    await shot(page, 'kompass-entities-effects-dark-1280x800');
    await ctx.close();
  }

  // ── 3) Light 1440×900: switch + confirm + inventory + effects
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark' });
    await setTheme(page, 'Hell');
    await nav(page, 'Kompass');
    await page.waitForTimeout(1400);
    await shot(page, 'kompass-switch-light-1440x900');
    await page.locator('.char-card .char-switch li', { hasText: 'Bruder Aldric' }).locator('button.btn').click();
    await page.waitForSelector('.modal .confirm-title', { timeout: 3000 });
    await page.waitForTimeout(300);
    await shot(page, 'kompass-switch-confirm-light-1440x900');
    await page.locator('.modal .confirm-actions .btn-ghost').click();
    await page.waitForTimeout(350);
    await scrollToSel(page, '.inventory-card', 90);
    await shot(page, 'kompass-inventory-items-light-1440x900');
    await overflowCheck(page, 'kompass-light-1440-inventory');
    await scrollToSel(page, '.nearby-card', 90);
    await shot(page, 'kompass-entities-effects-light-1440x900');
    await overflowCheck(page, 'kompass-light-1440-nearby');
    await ctx.close();
  }

  // ── 4) EN 1280×800 + game running (restart path) + autoLogin hint hidden? (demo autoLogin=false)
  {
    const { ctx, page } = await openStage({ width: 1280, height: 800, colorScheme: 'dark', query: '?demoGame=running' });
    await nav(page, 'Einstellungen');
    await settingsNav(page, 'Darstellung');
    await page.getByRole('button', { name: 'English', exact: true }).click();
    await page.waitForTimeout(600);
    await nav(page, 'Compass');
    await page.waitForTimeout(1500);
    await shot(page, 'kompass-switch-en-1280x800');
    await page.locator('.char-card .char-switch li', { hasText: 'Kael Schattenklinge' }).locator('button.btn').click();
    await page.waitForSelector('.modal .confirm-title', { timeout: 3000 });
    const modal = await page.evaluate(() => ({
      title: document.querySelector('.modal .confirm-title')?.textContent?.trim() ?? '',
      body: document.querySelector('.modal .confirm-text')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      note: document.querySelector('.modal .confirm-note')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      confirm: document.querySelector('.modal .confirm-actions .btn-primary')?.textContent?.trim() ?? '',
    }));
    await check('kompass EN: confirm dialog translated', modal.title === 'Switch character?' && modal.body === 'The game will be closed and restarted with Kael Schattenklinge. Mind any unsaved progress.' && /log in manually/.test(modal.note) && /Switch & restart/.test(modal.confirm), JSON.stringify(modal));
    await page.waitForTimeout(300);
    await shot(page, 'kompass-switch-confirm-en-1280x800');
    await page.locator('.modal .confirm-actions .btn-primary').click();
    await page.waitForTimeout(260);
    await shot(page, 'kompass-switch-busy-running-en-1280x800');
    await page.waitForSelector('.toast-success', { timeout: 9000 });
    const toast = (await page.locator('.toast-success').last().innerText()).replace(/\s+/g, ' ');
    await page.waitForFunction(() => /Kael Schattenklinge/.test(document.querySelector('.char-card .char-name')?.textContent ?? ''), null, { timeout: 9000 });
    await page.waitForTimeout(400);
    await check('kompass EN: running game restart success toast', /Game restarted with Kael Schattenklinge/.test(toast), toast);
    await shot(page, 'kompass-switch-success-en-1280x800');
    await overflowCheck(page, 'kompass-en-1280-top');
    await ctx.close();
  }

  // ── 4b) 1120×720 dark (minimum window width): single-column card layout, no overflow
  {
    const { ctx, page } = await openStage({ width: 1120, height: 720, colorScheme: 'dark' });
    await nav(page, 'Kompass');
    await page.waitForTimeout(1400);
    await kompassChecks(page, 'kompass-dark-1120');
    await overflowCheck(page, 'kompass-dark-1120-top');
    await shot(page, 'kompass-switch-dark-1120x720');
    await page.locator('.char-card .char-switch li', { hasText: 'Kael Schattenklinge' }).locator('button.btn').click();
    await page.waitForSelector('.modal .confirm-title', { timeout: 3000 });
    await page.waitForTimeout(300);
    await shot(page, 'kompass-switch-confirm-dark-1120x720');
    await page.locator('.modal .confirm-actions .btn-ghost').click();
    await page.waitForTimeout(300);
    await scrollToSel(page, '.inventory-card', 90);
    await inventoryChecks(page, 'kompass-dark-1120');
    await overflowCheck(page, 'kompass-dark-1120-inventory');
    await shot(page, 'kompass-inventory-items-dark-1120x720');
    await ctx.close();
  }

  // ── 5) QA switches: inventory off, native bridge caps (chat native)
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark', query: '?demoInventory=off' });
    await nav(page, 'Kompass');
    await page.waitForTimeout(1400);
    const inv = await page.evaluate(() => ({
      items: document.querySelectorAll('.inventory-card .inv-items').length,
      rows: document.querySelectorAll('.inventory-card .bag-row').length,
      summary: document.querySelector('.inventory-card .inv-summary')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    }));
    await check('inventory: named items hidden when inventoryItems is null/empty', inv.items === 0 && inv.rows === 5 && inv.summary.length > 0, JSON.stringify(inv));
    await ctx.close();
  }
  {
    const { ctx, page } = await openStage({ width: 1440, height: 900, colorScheme: 'dark', query: '?demoCaps=native' });
    await nav(page, 'Kompass');
    await page.waitForTimeout(1400);
    const g = await page.evaluate(() => ({
      caps: document.querySelectorAll('.live-provider-caps .cap-chip').length,
      chat: document.querySelectorAll('.chat-card .chat-feed-row').length,
      chatCard: !!document.querySelector('.chat-card'),
      skillbar: !!document.querySelector('.skillbar-card'),
      social: !!document.querySelector('.social-card'),
      metrics: !!document.querySelector('.metrics-card'),
      nearby: !!document.querySelector('.nearby-card'),
      missing: document.querySelector('.live-section-missing')?.textContent?.trim() ?? '',
      chatText: (document.querySelector('.chat-card')?.textContent ?? '').replace(/\s+/g, ' ').slice(0, 140),
    }));
    await check('native caps: chat capability renders the chat card; skillbar/social/metrics stay hidden', g.caps === 10 && g.chatCard && g.chat >= 5 && !g.skillbar && !g.social && !g.metrics && g.nearby, JSON.stringify(g));
    await check('native caps: missing cards note no longer lists Chat', /Skillleiste|Skill bar/.test(g.missing) && !/Chat/.test(g.missing.replace(/Chat-Nachrichten/g, '')), g.missing);
    await scrollToSel(page, '.chat-card', 90);
    await page.waitForTimeout(300);
    await shot(page, 'kompass-native-chat-dark-1440x900');
    await ctx.close();
  }
}

/* ═════════════════════════════════ Summary ═════════════════════════════════ */

await browser.close();
const failed = checks.filter((c) => !c.ok);
console.log(`\n[qa-v11] ${checks.length - failed.length}/${checks.length} checks passed`);
if (failed.length) console.log('FAILED:\n' + failed.map((f) => ` - ${f.name}${f.detail ? ' :: ' + f.detail : ''}`).join('\n'));
if (allErrors.length) console.log('CONSOLE/PAGE ERRORS:\n' + allErrors.join('\n'));
else console.log('No console/page errors.');
process.exitCode = failed.length || allErrors.length ? 1 : 0;
