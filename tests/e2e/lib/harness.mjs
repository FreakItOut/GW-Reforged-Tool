// Shared helpers for the real-Electron E2E suite (playwright-core _electron + node:assert).
// No extra dependencies. Every run uses fresh temp userData dirs and never touches the real
// game install or the real user profile.
import { _electron as electron } from 'playwright-core';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..', '..', '..');
export const ELECTRON_EXE = path.join(ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
export const SHOT_DIR = path.join(ROOT, 'docs', 'screenshots', 'electron');
export const BRIDGE_SHOT_DIR = path.join(ROOT, 'docs', 'screenshots', 'electron-bridge');
export const V10_SHOT_DIR = path.join(ROOT, 'docs', 'screenshots', 'electron-v10');
/** Curated public release screenshots (v1.1.0 set, also used by the v1.1.1 hotfix): <dir>/de and <dir>/en with identical filenames. */
export const RELEASE_SHOT_DIR = path.join(ROOT, 'docs', 'screenshots', 'v1.1.0');
export const MAIN_ENTRY = path.join(ROOT, 'out', 'main', 'index.js');

export const VIEWS = [
  { id: 'dashboard', de: 'Übersicht', en: 'Overview' },
  { id: 'game', de: 'Spiel', en: 'Game' },
  { id: 'mods', de: 'Mods', en: 'Mods' },
  { id: 'trade', de: 'Handel', en: 'Trade' },
  { id: 'events', de: 'Ereignisse', en: 'Events' },
  { id: 'builds', de: 'Builds', en: 'Builds' },
  { id: 'live', de: 'Kompass', en: 'Compass' },
  { id: 'wiki', de: 'Wissen', en: 'Knowledge' },
  { id: 'settings', de: 'Einstellungen', en: 'Settings' },
];

export function assertBuildExists() {
  for (const f of ['out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html']) {
    if (!fs.existsSync(path.join(ROOT, f))) {
      throw new Error(`Built app missing ${f}. Run "npm run build" first.`);
    }
  }
}

/** Fresh isolated user-data dir. Returns { base, userData } where base is the temp root. */
export async function makeUserData(tag = 'run') {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), `gwrt-e2e-${tag}-`));
  const userData = path.join(base, 'userData');
  await fsp.mkdir(userData, { recursive: true });
  return { base, userData };
}

export async function cleanupUserData(dir) {
  if (!dir) return;
  // Windows can hold locks briefly after Electron exits.
  for (let i = 0; i < 10; i++) {
    try {
      await fsp.rm(dir, { recursive: true, force: true });
      return;
    } catch {
      await sleep(300);
    }
  }
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Launch the built Electron app against an isolated userData dir.
 * opts: { userData?, base?, tag?, noHud? (default true), disableExternal? (default true), extraArgs? }
 */
export async function launchApp(opts = {}) {
  assertBuildExists();
  let { base, userData } = opts;
  if (!userData) {
    const made = await makeUserData(opts.tag ?? 'app');
    base = made.base;
    userData = made.userData;
  }
  const env = {
    ...process.env,
    GW_REFORGED_USER_DATA: userData,
    ELECTRON_RUN_AS_NODE: undefined,
    ...(opts.env ?? {}),
  };
  if (opts.noHud !== false) env.GW_REFORGED_NO_HUD = '1';
  else delete env.GW_REFORGED_NO_HUD;
  if (opts.disableExternal !== false) env.GW_REFORGED_DISABLE_EXTERNAL = '1';
  else delete env.GW_REFORGED_DISABLE_EXTERNAL;
  // Isolate ReforgedBridge discovery from the real %LOCALAPPDATA% bridge dir unless the flow
  // supplies its own GW_REFORGED_BRIDGE_DIR (flow 10 points it at the mock's temp dir).
  if (!(opts.env && 'GW_REFORGED_DISABLE_BRIDGE' in opts.env)) delete env.GW_REFORGED_DISABLE_BRIDGE;
  if (!env.GW_REFORGED_BRIDGE_DIR) {
    const isolatedBridgeDir = path.join(base ?? path.dirname(userData), 'bridge');
    await fsp.mkdir(isolatedBridgeDir, { recursive: true });
    env.GW_REFORGED_BRIDGE_DIR = isolatedBridgeDir;
  }
  // Isolate GWToolbox profile discovery from the real Documents/GWToolboxpp profile unless the flow
  // supplies its own seeded profile (flow 12 sets GW_REFORGED_GWTOOLBOX_PROFILE explicitly).
  if (!env.GW_REFORGED_GWTOOLBOX_PROFILE) {
    env.GW_REFORGED_GWTOOLBOX_PROFILE = path.join(base ?? path.dirname(userData), 'gwtoolbox-profile');
  }
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];

  const electronApp = await electron.launch({
    executablePath: ELECTRON_EXE,
    args: ['.', ...(opts.extraArgs ?? [])],
    cwd: ROOT,
    env,
    timeout: 60_000,
  });

  const ctx = {
    electronApp,
    userData,
    base,
    tag: opts.tag ?? 'app',
    noHud: opts.noHud !== false,
    disableExternal: opts.disableExternal !== false,
    consoleErrors: [],
    pageErrors: [],
    networkErrors: [],
    pageErrorsByUrl: [],
    mainWindow: null,
    page: null,
  };

  electronApp.on('window', (page) => {
    attachPage(ctx, page);
  });

  const page = await electronApp.firstWindow({ timeout: 45_000 });
  ctx.mainWindow = page;
  ctx.page = page;
  attachPage(ctx, page);
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  return ctx;
}

function attachPage(ctx, page) {
  if (page.__gwrtAttached) return;
  page.__gwrtAttached = true;
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    let sourceUrl = '';
    try {
      sourceUrl = msg.location?.()?.url ?? '';
    } catch {
      sourceUrl = '';
    }
    const url = safeUrl(page);
    // External network failures (trade WS / wiki / GitHub / quotes, cross-origin resource load
    // errors such as wiki.guildwars.com 403 on a CI runner) are recorded separately from app-level
    // console errors; they are environment noise, not app defects.
    if (isExternalNoise(text, sourceUrl)) ctx.networkErrors.push({ url, sourceUrl, text });
    else ctx.consoleErrors.push({ url, sourceUrl, text });
  });
  page.on('pageerror', (err) => {
    ctx.pageErrors.push({ url: safeUrl(page), text: String(err && err.stack ? err.stack : err) });
  });
}

function safeUrl(page) {
  try {
    return page.url();
  } catch {
    return '(closed)';
  }
}

/**
 * True for http(s) URLs on a non-local host. App/renderer resources are `file:`, `data:`, `blob:`
 * or local dev hosts (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`, `0.0.0.0`) — anything else
 * on http(s) is an external internet resource (wiki, GitHub API, trade data, CDNs).
 */
export function isExternalUrl(raw) {
  if (typeof raw !== 'string' || !raw) return false;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return false;
  if (host === '::1' || host === '0.0.0.0' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return false;
  return true;
}

// Real JS exceptions in app code always stay fatal, even if a location URL looks external.
const JS_RUNTIME_ERROR = /\b(?:Uncaught|TypeError|ReferenceError|SyntaxError|RangeError)\b/;
// Browser resource-load failure messages (failed request, HTTP 4xx/5xx, blocked/mixed content).
const RESOURCE_LOAD_ERROR = /Failed to load resource|net::ERR_|Load failed|status of \d{3}\b|blocked by CORS|Mixed Content/i;

/**
 * Classify a renderer console error as external/environmental noise (vs. a fatal app error).
 * Rules, in order:
 *  1. Any error whose reporting location URL (`ConsoleMessage.location().url`) is an http(s) URL on a
 *     non-local host is external — e.g. `Failed to load resource: the server responded with a status
 *     of 403 (Forbidden)` for `https://wiki.guildwars.com/...` icons on a hosted CI runner. `file:`,
 *     `localhost`, `127.0.0.1`/`127.x`, `::1` locations are app-local and stay fatal.
 *  2. Resource-load failures whose message text itself contains an external http(s) URL.
 *  3. Known external-service noise without URL text (`net::ERR_*`, `WebSocket connection`, `wss://`,
 *     wiki/GitHub/reshade/discord resource loads, trade quote/wiki RPC noise).
 * Uncaught/TypeError/ReferenceError/SyntaxError/RangeError never match (always fatal).
 */
export function isExternalNoise(text, sourceUrl = '') {
  const t = String(text ?? '');
  if (JS_RUNTIME_ERROR.test(t)) return false;
  if (isExternalUrl(sourceUrl)) return true;
  if (RESOURCE_LOAD_ERROR.test(t)) {
    const urls = t.match(/https?:\/\/[^\s"'()<>]+/gi) ?? [];
    if (urls.some((u) => isExternalUrl(u))) return true;
  }
  return /net::ERR_|WebSocket connection|wss?:\/\/|Failed to load resource.*(gwtoolbox|wiki\.guildwars|api\.github|reshade|discord)|\/trader_quotes|trade:quotes|wiki:search/i.test(
    t,
  );
}

/** Close an app context. Keeps temp data when keepData is true (for relaunch). */
export async function closeApp(ctx, { keepData = false } = {}) {
  if (!ctx) return;
  try {
    await ctx.electronApp.close();
  } catch {
    await sleep(400);
    try {
      await ctx.electronApp.close();
    } catch {
      /* ignore: process may already be gone */
    }
  }
  await sleep(250);
  if (!keepData) await cleanupUserData(ctx.base);
}

/** Close the app and start a new one on the SAME temp userData (restart / persistence tests). */
export async function relaunch(ctx, opts = {}) {
  await ctx.electronApp.close().catch(() => {});
  await sleep(500);
  return launchApp({
    userData: ctx.userData,
    base: ctx.base,
    tag: ctx.tag,
    noHud: opts.noHud ?? ctx.noHud,
    disableExternal: opts.disableExternal ?? ctx.disableExternal,
    ...(opts.env ? { env: opts.env } : {}),
  });
}

/** Merge console/page errors of a relaunched context into the original for final checks. */
export function carryErrors(from, to) {
  to.consoleErrors.push(...from.consoleErrors);
  to.pageErrors.push(...from.pageErrors);
  to.networkErrors.push(...from.networkErrors);
}

/** Read config.json from the temp userData dir. */
export function readConfig(userData) {
  const p = path.join(userData, 'config.json');
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}
export function readUserFile(userData, name) {
  const p = path.join(userData, name);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
}

/** Wait until fn returns truthy. */
export async function until(fn, { timeout = 10_000, interval = 150, label = 'condition' } = {}) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(interval);
  }
  throw new Error(`Timed out after ${timeout} ms waiting for ${label}`);
}

/** Wait until React finished bootstrap: the app shell with nav is present. */
export async function waitReady(page, timeout = 30_000) {
  await page.waitForSelector('.app-shell', { timeout });
  await page.waitForFunction(() => !!document.querySelector('.nav-item'), null, { timeout });
  await sleep(300);
}

/** Dismiss the first-run onboarding if shown (fresh userData). Returns true if it was shown. */
export async function dismissOnboardingIfPresent(page) {
  const title = page.locator('#onboarding-title');
  try {
    await title.waitFor({ state: 'visible', timeout: 5000 });
  } catch {
    return false;
  }
  await page.locator('.onboarding-actions button').last().click();
  await title.waitFor({ state: 'hidden', timeout: 5000 });
  await sleep(250);
  return true;
}

export function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Click a sidebar nav item by its German/English label (works also when collapsed). */
export async function navTo(page, viewId) {
  const label = VIEWS.find((v) => v.id === viewId);
  // Match the .nav-label text only: the Trade item may carry an unread alert badge ("Handel 3")
  // appended after the label.
  const byLabel = page
    .locator('aside.sidebar button.nav-item')
    .filter({ has: page.locator('.nav-label', { hasText: new RegExp(`^\\s*(${escapeRe(label.de)}|${escapeRe(label.en)})\\s*$`) }) });
  if ((await byLabel.count()) > 0 && (await byLabel.first().isVisible())) {
    await byLabel.first().click();
  } else {
    const byAria = page.locator(`aside.sidebar button.nav-item[aria-label="${label.de}"], aside.sidebar button.nav-item[aria-label="${label.en}"]`);
    await byAria.first().click();
  }
  await page.waitForFunction(
    (lbls) => {
      const el = document.querySelector('.topbar-view');
      const t = (el?.textContent ?? '').trim();
      return lbls.includes(t);
    },
    [label.de, label.en],
    { timeout: 8000 },
  );
  await sleep(350);
}

/** Click a settings section by its German label. */
export async function settingsSection(page, label) {
  await page.locator('.settings-nav .settings-nav-item').filter({ hasText: label }).first().click();
  await sleep(350);
}

/** Call an RPC through the real preload bridge. */
export async function rpc(page, channel, arg) {
  return page.evaluate(
    ({ channel, arg }) => {
      if (!window.gw) throw new Error('window.gw missing');
      return arg === undefined ? window.gw.invoke(channel) : window.gw.invoke(channel, arg);
    },
    { channel, arg },
  );
}

/** Collect a snapshot of visible layout issues for the current page. */
export async function inspectView(page) {
  return page.evaluate(() => {
    const main = document.querySelector('.app-content');
    const root = document.querySelector('.view-root');
    const text = (root?.innerText ?? '').trim();
    const headings = [...document.querySelectorAll('.view-root h1,.view-root h2,.view-root h3')]
      .map((h) => (h.textContent || '').trim())
      .filter(Boolean)
      .slice(0, 14);
    const fatal = !!document.querySelector('.fatal-screen');
    const overflowX = main ? main.scrollWidth - main.clientWidth : 0;
    const clipped = [];
    for (const el of document.querySelectorAll('.view-root *')) {
      if (el.children.length > 0) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      if ((cs.overflow === 'hidden' || cs.textOverflow === 'ellipsis' || cs.overflowX === 'hidden') && el.scrollWidth > el.clientWidth + 2 && (el.textContent || '').trim().length > 0) {
        clipped.push({
          cls: typeof el.className === 'string' ? el.className.slice(0, 70) : '',
          text: (el.textContent || '').trim().slice(0, 70),
          sw: el.scrollWidth,
          cw: el.clientWidth,
        });
      }
    }
    const mainRect = main?.getBoundingClientRect();
    const offscreen = [];
    if (mainRect) {
      for (const el of document.querySelectorAll('.view-root *')) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const cs = getComputedStyle(el);
        if (cs.position === 'fixed') continue;
        if (r.right > mainRect.right + 2 || r.left < mainRect.left - 2) {
          let p = el.parentElement;
          let inScroller = false;
          while (p && p !== main) {
            const pcs = getComputedStyle(p);
            if ((pcs.overflowX === 'auto' || pcs.overflowX === 'scroll' || pcs.overflow === 'auto' || pcs.overflow === 'scroll') && p.scrollWidth > p.clientWidth) {
              inScroller = true;
              break;
            }
            p = p.parentElement;
          }
          if (!inScroller) {
            offscreen.push({
              tag: el.tagName.toLowerCase(),
              cls: typeof el.className === 'string' ? el.className.slice(0, 70) : '',
              text: (el.textContent || '').trim().slice(0, 50),
              left: Math.round(r.left),
              right: Math.round(r.right),
            });
          }
        }
      }
    }
    return {
      fatal,
      textLen: text.length,
      textSample: text.slice(0, 260).replace(/\s+/g, ' '),
      headings,
      overflowX,
      clipped: clipped.slice(0, 12),
      offscreen: offscreen.slice(0, 8),
      mainRect: mainRect ? { left: Math.round(mainRect.left), right: Math.round(mainRect.right), width: Math.round(mainRect.width) } : null,
    };
  });
}

/**
 * Save a Playwright screenshot with retries for transient Windows file-lock errors
 * (e.g. "UNKNOWN: unknown error, open '…png'" while antivirus/indexer briefly holds a freshly written file).
 */
export async function saveScreenshot(page, filePath, options = {}) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const opts = { animations: 'disabled', ...options, path: filePath };
  let lastErr = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await page.screenshot(opts);
      return filePath;
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      // Only retry transient file-system/write glitches; genuine Playwright errors (closed page etc.) fail fast.
      if (!/UNKNOWN|EPERM|EBUSY|EACCES|ENOENT|EIO|open '/i.test(msg)) throw err;
      await sleep(250 * (attempt + 1));
    }
  }
  throw lastErr;
}

/** Screenshot into docs/screenshots/electron/<name>.png (or an explicit dir) (real Electron content). */
export async function shot(page, name, dir = SHOT_DIR) {
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, name.endsWith('.png') ? name : `${name}.png`);
  await sleep(350);
  await saveScreenshot(page, file);
  return file;
}

/** Resize the main window (content size) via Electron main. */
export async function resizeMain(ctx, width, height) {
  await ctx.electronApp.evaluate(
    ({ BrowserWindow }, { width, height }) => {
      const wins = BrowserWindow.getAllWindows().filter((w) => !w.webContents.getURL().includes('#hud'));
      const target = wins[0];
      if (!target) return;
      target.setSize(width, height);
      target.center();
    },
    { width, height },
  );
  await sleep(600);
}

/** List BrowserWindows from main (url, bounds, visible). */
export async function listWindows(ctx) {
  return ctx.electronApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((w) => ({
      id: w.id,
      url: w.webContents.getURL(),
      visible: w.isVisible(),
      bounds: w.getBounds(),
      contentBounds: w.getContentBounds(),
      alwaysOnTop: w.isAlwaysOnTop(),
      resizable: w.isResizable(),
      title: w.getTitle(),
    })),
  );
}

/** Simple test-runner state used by run-all.mjs and individual flow scripts. */
export function createLogger(name) {
  const lines = [];
  const results = [];
  const log = (...a) => {
    const s = a.join(' ');
    lines.push(s);
    console.log(s);
  };
  return {
    name,
    lines,
    results,
    log,
    pass(step, detail = '') {
      results.push({ step, status: 'pass', detail });
      log(`  PASS ${step}${detail ? ' — ' + detail : ''}`);
    },
    skip(step, detail = '') {
      results.push({ step, status: 'skip', detail });
      log(`  SKIP ${step}${detail ? ' — ' + detail : ''}`);
    },
    async step(step, fn) {
      try {
        const detail = await fn();
        results.push({ step, status: 'pass', detail: typeof detail === 'string' ? detail : '' });
        log(`  PASS ${step}${typeof detail === 'string' && detail ? ' — ' + detail : ''}`);
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        results.push({ step, status: 'fail', detail: msg });
        log(`  FAIL ${step} — ${msg}`);
        return false;
      }
    },
    note(text) {
      results.push({ step: 'note', status: 'note', detail: text });
      log(`  NOTE ${text}`);
    },
    summary() {
      const pass = results.filter((r) => r.status === 'pass').length;
      const fail = results.filter((r) => r.status === 'fail').length;
      const skip = results.filter((r) => r.status === 'skip').length;
      return { name, pass, fail, skip, results };
    },
  };
}

/**
 * Anti-regression guard (v1.1.1 taskbar-icon hotfix, pure Node builtins, read-only):
 * Unpackaged/dev runs (electron.exe, i.e. every E2E launch) must use the `.dev` AUMID and never
 * leave a Start Menu shortcut that carries the STABLE packaged AUMID
 * (`de.freakitout.gwreforgedtool`, not `.dev`) while pointing at electron.exe.
 * `.lnk` files store AppUserModelID / target as UTF-16LE (sometimes ANSI); scanning the raw bytes
 * is enough to detect the regression without COM/PowerShell dependencies.
 */
export function inspectStartMenuForStableAumid() {
  if (process.platform !== 'win32') {
    return { skipped: true, reason: 'non-windows', dir: null, lnkCount: 0, violations: [] };
  }
  const programs = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  const stableAumidRe = /de\.freakitout\.gwreforgedtool(?!\.dev)(?![\w.-])/i;
  const violations = [];
  let lnkCount = 0;
  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.lnk$/i.test(entry.name)) continue;
      lnkCount += 1;
      let raw;
      try {
        raw = fs.readFileSync(full);
      } catch {
        continue;
      }
      const utf16 = raw.toString('utf16le');
      const ansi = raw.toString('latin1');
      const carriesStable = stableAumidRe.test(utf16) || stableAumidRe.test(ansi);
      if (!carriesStable) continue;
      const lowered = `${utf16}\n${ansi}`.toLowerCase();
      const pointsAtElectron = lowered.includes('electron.exe') && (lowered.includes('node_modules') || lowered.includes('electron\\dist') || lowered.includes('electron/dist'));
      if (pointsAtElectron) violations.push(full);
    }
  };
  walk(programs);
  return { skipped: false, dir: programs, lnkCount, violations };
}

/**
 * v1.1.1 cleanup helper (Windows, Node builtins): remove the dev-only Start Menu shortcut
 * `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Electron.lnk` ONLY when its target is this
 * repository's `node_modules\electron\dist\electron.exe`. Unrelated Electron.lnk shortcuts from
 * other projects are left untouched.
 */
export function cleanupDevElectronStartMenuShortcut(repoRoot = ROOT) {
  if (process.platform !== 'win32') {
    return { skipped: true, reason: 'non-windows', lnkPath: null, existed: false, removed: false, target: null };
  }
  const programs = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  const lnkPath = path.join(programs, 'Electron.lnk');
  if (!fs.existsSync(lnkPath)) {
    return { skipped: false, lnkPath, existed: false, removed: false, target: null, reason: 'not present' };
  }
  const expected = path.resolve(repoRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
  const expectedLower = expected.toLowerCase().replace(/\//g, '\\');
  let raw;
  try {
    raw = fs.readFileSync(lnkPath);
  } catch (err) {
    return { skipped: false, lnkPath, existed: true, removed: false, target: null, reason: `unreadable: ${err instanceof Error ? err.message : String(err)}` };
  }
  const utf16 = raw.toString('utf16le');
  const ansi = raw.toString('latin1');
  const hay = `${utf16}\n${ansi}`.toLowerCase().replace(/\//g, '\\');
  let pointsAtRepoElectron = hay.includes(expectedLower);
  if (!pointsAtRepoElectron) {
    // Fallback: link-info paths may be split/encoded; require repo folder name + electron dist fragments.
    const repoName = path.basename(path.resolve(repoRoot)).toLowerCase();
    pointsAtRepoElectron = hay.includes(repoName) && hay.includes('node_modules') && hay.includes('electron.exe') && hay.includes('dist');
  }
  // Prefer the authoritative target from the shell link (best effort; raw-byte check covers failures).
  let target = null;
  try {
    const ps = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${lnkPath.replace(/'/g, "''")}'); [Console]::Out.Write($s.TargetPath)`,
      ],
      { encoding: 'utf8', timeout: 8000, windowsHide: true },
    );
    if (ps.status === 0 && typeof ps.stdout === 'string' && ps.stdout.trim()) target = ps.stdout.trim();
  } catch {
    /* raw-byte detection remains authoritative */
  }
  if (target) {
    pointsAtRepoElectron = path.resolve(target).toLowerCase() === path.resolve(expected).toLowerCase();
  }
  if (!pointsAtRepoElectron) {
    return { skipped: false, lnkPath, existed: true, removed: false, target, reason: 'target is not this repo electron.exe (left untouched)' };
  }
  try {
    fs.unlinkSync(lnkPath);
    return { skipped: false, lnkPath, existed: true, removed: true, target: target ?? expected, reason: 'removed dev-only Electron.lnk' };
  } catch (err) {
    return { skipped: false, lnkPath, existed: true, removed: false, target, reason: `delete failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

// Convenience re-exports
export { assert };
