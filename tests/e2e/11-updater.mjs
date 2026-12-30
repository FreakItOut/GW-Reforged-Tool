// Flow 11 — Auto-Updater end-to-end (v1.1.1) against a local Node HTTP mock update server (127.0.0.1, random port).
// Real Electron app (out/, dev/unpackaged → installKind "dev"), fresh temp userData; covers custom manifest
// feed: available v1.2.0 (notes + asset + relative URLs), save persistence (config.json update.feedUrl),
// download progress (+1.5 s streaming hold for a real "downloading" capture), SHA-256 verify → downloaded,
// dev install guard (disabled install button + hint, canInstall:false), checksum_mismatch (v1.2.1 → error,
// no final file, .part removed), up_to_date (v1.1.1), invalid manifest URL validation in UI, feed reset,
// optional informational default GitHub check. The install button is NEVER clicked; no Gw.exe is launched.
import http from 'node:http';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import {
  launchApp,
  closeApp,
  waitReady,
  dismissOnboardingIfPresent,
  navTo,
  settingsSection,
  rpc,
  resizeMain,
  inspectView,
  createLogger,
  readConfig,
  until,
  sleep,
  shot,
  saveScreenshot,
  V10_SHOT_DIR,
  assert,
} from './lib/harness.mjs';

const APP_VERSION = '1.1.1';
const PAYLOAD_SIZE = 65536; // 64 KiB dummy .exe payload
const FILE_120 = 'GW-Reforged-Tool-1.2.0-x64.exe';
const FILE_121 = 'GW-Reforged-Tool-1.2.1-x64.exe';
const NOTES_120 = [
  'Neue Funktionen in 1.2.0:',
  '• Chat-Overlay mit Kanal-Filtern',
  '• Inventar-Gegenstände mit Namen',
  '• Auto-Updater mit SHA-256-Prüfung',
  '',
  'Fehlerbehebungen:',
  '• Kompass-Karten kompakter',
].join('\n');
const NOTES_121 = 'Wartungsupdate 1.2.1 – behebt ein Problem mit der Chat-Anzeige.';
const NOTES_111 = 'Aktuelle Version 1.1.1 – ReforgedBridge, Auto-Updater, Chat und Inventar-Namen.';
const PUBLISHED_120 = '2026-12-25T12:00:00.000Z';
const PUBLISHED_121 = '2026-12-25T13:00:00.000Z';

function makePayload(seed) {
  const buf = Buffer.alloc(PAYLOAD_SIZE);
  for (let i = 0; i < buf.length; i++) buf[i] = (i * seed + 7) & 0xff;
  return buf;
}
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** Local mock update server: manifests with relative asset URLs + 64 KiB payloads. */
async function startUpdateServer() {
  const payloadOk = makePayload(31);
  const payloadBad = makePayload(17);
  const shaOk = sha256(payloadOk);
  const shaBadServed = sha256(payloadBad);
  const shaDecoy = sha256(Buffer.from('decoy checksum that does not match the served 1.2.1 payload'));

  const manifests = {
    '/feeds/available.json': {
      version: '1.2.0',
      notes: NOTES_120,
      publishedAt: PUBLISHED_120,
      assets: {
        installer: { url: `/assets/${FILE_120}`, sizeBytes: PAYLOAD_SIZE, sha256: shaOk },
        portable: { url: '/assets/GW-Reforged-Tool-1.2.0-portable.exe', sizeBytes: PAYLOAD_SIZE, sha256: shaOk },
      },
    },
    '/feeds/mismatch.json': {
      version: '1.2.1',
      notes: NOTES_121,
      publishedAt: PUBLISHED_121,
      assets: {
        installer: { url: `/assets/${FILE_121}`, sizeBytes: PAYLOAD_SIZE, sha256: shaDecoy },
      },
    },
    '/feeds/up-to-date.json': {
      version: '1.1.1',
      notes: NOTES_111,
      publishedAt: PUBLISHED_120,
      assets: {
        installer: { url: '/assets/GW-Reforged-Tool-1.1.1-x64.exe', sizeBytes: PAYLOAD_SIZE, sha256: shaOk },
      },
    },
  };

  const requests = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = url.pathname;
    if (req.method === 'GET') {
      requests.push({ path: pathname, accept: String(req.headers.accept ?? ''), ua: String(req.headers['user-agent'] ?? '') });
    }
    const json = (status, body) => {
      const buf = Buffer.from(JSON.stringify(body), 'utf8');
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(buf.length), 'Cache-Control': 'no-store' });
      res.end(buf);
    };
    if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' });
    if (manifest_has(pathname)) return json(200, manifests[pathname]);
    if (pathname === `/assets/${FILE_120}`) {
      // Throttled stream: first 8 KiB immediately, then a 1.5 s pause, then 4 KiB chunks (~2.3 s total)
      // so the "downloading" state + progress can be observed and captured reliably.
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(payloadOk.length),
        'Cache-Control': 'no-store',
      });
      res.on('error', () => {});
      res.write(payloadOk.subarray(0, 8192));
      await sleep(1500);
      for (let off = 8192; off < payloadOk.length; off += 4096) {
        if (res.destroyed) return;
        res.write(payloadOk.subarray(off, Math.min(off + 4096, payloadOk.length)));
        await sleep(55);
      }
      if (!res.destroyed) res.end();
      return;
    }
    if (pathname === `/assets/${FILE_121}`) {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(payloadBad.length),
        'Cache-Control': 'no-store',
      });
      res.end(payloadBad);
      return;
    }
    if (pathname === '/assets/GW-Reforged-Tool-1.2.0-portable.exe' || pathname === '/assets/GW-Reforged-Tool-1.1.1-x64.exe') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(payloadOk.length), 'Cache-Control': 'no-store' });
      res.end(payloadOk);
      return;
    }
    json(404, { error: 'not_found' });
  });

  function manifest_has(pathname) {
    return Object.prototype.hasOwnProperty.call(manifests, pathname);
  }

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  return {
    server,
    port,
    base,
    payloadOk,
    payloadBad,
    shaOk,
    shaBadServed,
    shaDecoy,
    requests,
    urls: {
      available: `${base}/feeds/available.json`,
      mismatch: `${base}/feeds/mismatch.json`,
      upToDate: `${base}/feeds/up-to-date.json`,
    },
    expected: {
      file120: FILE_120,
      file121: FILE_121,
      assetUrl120: `${base}/assets/${FILE_120}`,
      assetUrl121: `${base}/assets/${FILE_121}`,
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

async function statSafe(p) {
  try {
    return await fsp.stat(p);
  } catch {
    return null;
  }
}

async function listUpdatesDir(userData) {
  const dir = path.join(userData, 'updates');
  try {
    return (await fsp.readdir(dir)).sort();
  } catch {
    return [];
  }
}

async function openUpdates(page) {
  await navTo(page, 'settings');
  await settingsSection(page, 'Updates');
  await page.waitForSelector('.updates-status-card', { timeout: 6000 });
  await sleep(250);
}

async function setTheme(page, theme) {
  await navTo(page, 'settings');
  await settingsSection(page, 'Darstellung');
  const label = theme === 'light' ? 'Hell' : 'Dunkel';
  await page.locator('.segmented[aria-label="Design-Modus"] button').filter({ hasText: label }).click();
  await page.waitForFunction((t) => document.documentElement.dataset.theme === t, theme, { timeout: 5000 });
  await sleep(350);
}

async function scrollUpdateTo(page, selector, offset = 8) {
  await page.evaluate(
    ({ selector, offset }) => {
      const main = document.querySelector('.app-content');
      const el = document.querySelector(selector);
      if (!main || !el) return;
      main.scrollTop = 0;
      const r = el.getBoundingClientRect();
      const mr = main.getBoundingClientRect();
      main.scrollTop += r.top - mr.top - offset;
    },
    { selector, offset },
  );
  await sleep(300);
}

async function clearToasts(page) {
  for (let i = 0; i < 8; i++) {
    const closer = page.locator('.toast-viewport .toast .toast-close').first();
    if ((await closer.count()) === 0) break;
    await closer.click({ timeout: 700 }).catch(() => {});
    await sleep(100);
  }
  await sleep(100);
}

/** Capture a Settings → Updates screenshot into docs/screenshots/electron-v10 and assert layout. */
async function captureUpdates(page, log, name, { scrollTo = '.updates-status-card', offset = 8, allowClipped = false } = {}) {
  await clearToasts(page);
  if (scrollTo) await scrollUpdateTo(page, scrollTo, offset);
  else await scrollUpdateTo(page, '.settings-content', 0);
  await sleep(250);
  const info = await inspectView(page);
  const file = await shot(page, name, V10_SHOT_DIR);
  log.note(
    `v10 shot ${name}.png — overflowX=${info.overflowX} offscreen=${info.offscreen.length} clipped=${info.clipped.length}` +
      (info.offscreen.length ? ` OFFSCREEN:${JSON.stringify(info.offscreen.slice(0, 3))}` : '') +
      (info.clipped.length ? ` CLIPPED:${JSON.stringify(info.clipped.slice(0, 4))}` : ''),
  );
  assert.equal(info.fatal, false, `${name}: fatal screen present`);
  assert.equal(info.overflowX, 0, `${name}: horizontal overflow ${info.overflowX}px`);
  assert.equal(info.offscreen.length, 0, `${name}: offscreen elements ${JSON.stringify(info.offscreen)}`);
  if (!allowClipped) assert.equal(info.clipped.length, 0, `${name}: clipped elements ${JSON.stringify(info.clipped)}`);
  return { name, file, info };
}

/** Set the custom manifest URL through the UI input (debounced save via blur/Enter) and wait for config.json. */
async function setFeedUrl(page, userData, url) {
  const input = page.locator('#update-manifest-url');
  await input.click();
  await input.fill(url);
  await input.press('Enter'); // blurs → onFeedBlur → commitFeed → config:update
  await until(() => readConfig(userData).update.feedUrl === url, { timeout: 6000, interval: 120, label: `config.update.feedUrl === ${JSON.stringify(url)}` });
  await sleep(250);
}

async function waitState(page, state, timeout = 10000) {
  await page.waitForFunction((s) => document.querySelector('.updates-panel')?.getAttribute('data-update-state') === s, state, { timeout });
  await sleep(200);
}

export async function run() {
  const log = createLogger('11-updater');
  await fsp.mkdir(V10_SHOT_DIR, { recursive: true });

  const mock = await startUpdateServer();
  let ctx = null;
  try {
    // ───────────────────────── Mock server self-check ─────────────────────────
    await log.step('start local mock update server (127.0.0.1, random port): manifests + 64 KiB payloads with valid sha256', async () => {
      const res = await fetch(mock.urls.available);
      assert.equal(res.status, 200);
      assert.match(String(res.headers.get('content-type') ?? ''), /application\/json/);
      const manifest = await res.json();
      assert.equal(manifest.version, '1.2.0');
      assert.equal(manifest.assets.installer.url, `/assets/${FILE_120}`, 'manifest must use a relative asset URL');
      assert.equal(manifest.assets.installer.sizeBytes, PAYLOAD_SIZE);
      assert.equal(manifest.assets.installer.sha256, mock.shaOk);
      const info = { port: mock.port, base: mock.base, payloadSha256: mock.shaOk, decoySha256: mock.shaDecoy, badServedSha256: mock.shaBadServed };
      assert.notEqual(mock.shaDecoy, mock.shaBadServed, 'decoy checksum must differ from the served 1.2.1 payload');
      assert.equal(mock.payloadOk.length, PAYLOAD_SIZE);
      mock.requests.length = 0; // only app traffic from here on
      return `port=${mock.port}; feeds: available v1.2.0 (relative assets, sha256 ${mock.shaOk.slice(0, 16)}…), mismatch v1.2.1 (decoy sha256 ${mock.shaDecoy.slice(0, 16)}…), up-to-date v1.1.1; payload ${PAYLOAD_SIZE} B`;
    });

    // ───────────────────────── Launch Electron ─────────────────────────
    await log.step('launch Electron (fresh temp userData, dev/unpackaged) → Settings → Updates initial state (idle, v1.1.1 dev, defaults)', async () => {
      ctx = await launchApp({ tag: 'updater' });
      const page = ctx.page;
      await waitReady(page);
      await dismissOnboardingIfPresent(page);
      await resizeMain(ctx, 1440, 900);
      const vp = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
      assert.equal(vp.w, 1440);
      assert.equal(vp.h, 900);

      // normal sidebar Settings click opens the default Appearance section (not forced to Updates)
      await navTo(page, 'settings');
      assert.equal(
        (await page.locator('.settings-nav .settings-nav-item.is-active').innerText()).trim(),
        'Darstellung',
        'normal sidebar Settings click should open the default section',
      );
      await openUpdates(page);
      const navItems = (await page.locator('.settings-nav .settings-nav-item').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(navItems, ['Darstellung', 'Benachrichtigungen', 'Autostart', 'Eigene API', 'System', 'Updates', 'Daten & Sicherung', 'Über']);
      assert.equal((await page.locator('.settings-nav .settings-nav-item.is-active').innerText()).trim(), 'Updates');

      assert.equal(await page.locator('.updates-panel').getAttribute('data-update-state'), 'idle');
      const statusCard = page.locator('.updates-status-card');
      assert.equal((await statusCard.locator('.updates-state-title').innerText()).trim(), 'Noch nicht geprüft');
      assert.match((await statusCard.locator('.updates-state-desc').innerText()).replace(/\s+/g, ' '), /Mit „Jetzt prüfen“ suchst du nach einer neuen Version/);
      const badges = (await statusCard.locator('.badge').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(badges, ['Bereit'], `status badge(s) on idle: ${badges.join(' | ')}`);

      // Version row + development kind badge
      assert.equal((await page.locator('.updates-version-num').innerText()).trim(), 'v1.1.1');
      assert.equal((await page.locator('.updates-version .badge').innerText()).trim(), 'Entwicklungsversion');

      // Config defaults (auto-check on, default repo, empty feed) + controls
      const cfg = readConfig(ctx.userData);
      assert.deepEqual(cfg.update, { autoCheck: true, feedUrl: '', repo: 'FreakItOut/GW-Reforged-Tool', installOnQuit: false });
      const auto = page.locator('#update-auto-check');
      assert.equal(await auto.getAttribute('role'), 'switch');
      assert.equal(await auto.getAttribute('aria-checked'), 'true');
      assert.equal(await auto.getAttribute('aria-label'), 'Automatisch nach Updates suchen');
      assert.equal(await page.locator('#update-repo').inputValue(), 'FreakItOut/GW-Reforged-Tool');
      assert.equal(await page.locator('#update-manifest-url').inputValue(), '');
      const checkBtn = page.locator('#update-check-btn');
      assert.equal((await checkBtn.innerText()).trim(), 'Jetzt prüfen');
      assert.equal(await checkBtn.isDisabled(), false);

      // Safety hints card (unsigned/SmartScreen + SHA-256)
      const hintsText = (await page.locator('.updates-hints-card').innerText()).replace(/\s+/g, ' ');
      assert.match(hintsText, /Nicht code-signierte Builds/);
      assert.match(hintsText, /SmartScreen/);
      assert.match(hintsText, /Integritätsprüfung per SHA-256/);
      assert.match(hintsText, /docs\/UPDATE_SPEC\.md/);

      // RPC status initial
      const st = await rpc(page, 'update:getStatus');
      assert.equal(st.state, 'idle');
      assert.equal(st.currentVersion, APP_VERSION);
      assert.equal(st.installKind, 'dev');
      assert.equal(st.canInstall, false);
      assert.equal(st.source, 'none');
      assert.equal(st.latestVersion, null);
      assert.equal(st.error, null);
      assert.equal(st.lastCheckedAt, null);
      assert.equal(st.installOnQuit, false, 'update:status must mirror config.update.installOnQuit (default false)');
      // installOnQuit toggle present, default off
      const installQuitToggle = page.locator('button[role="switch"][data-testid="updates-install-on-quit"]');
      assert.equal(await installQuitToggle.count(), 1, 'updates-install-on-quit switch missing');
      assert.equal(await installQuitToggle.getAttribute('aria-label'), 'Update beim Beenden automatisch installieren');
      assert.equal(await installQuitToggle.getAttribute('aria-checked'), 'false');
      // bootstrap included updateStatus (store already filled from app:bootstrap)
      const boot = await rpc(page, 'app:bootstrap');
      assert.equal(boot.updateStatus?.state, 'idle', 'app:bootstrap must include updateStatus');
      assert.equal(boot.updateStatus?.currentVersion, APP_VERSION);
      assert.equal(boot.updateStatus?.installKind, 'dev');
      assert.equal(boot.updateStatus?.installOnQuit, false, 'bootstrap updateStatus must mirror installOnQuit');

      await captureUpdates(page, log, 'updates-01-idle-dark-1440x900', { scrollTo: null });
      return `viewport ${vp.w}×${vp.h}; nav 8 sections incl. System (Updates active); idle "Noch nicht geprüft" badge "Bereit"; version v1.1.1 · Entwicklungsversion; autoCheck on; repo default; feedUrl ""; config.update defaults; bootstrap.updateStatus idle/dev`;
    });

    // ───────────────────────── Invalid manifest URL validation ─────────────────────────
    await log.step('Updates comfort: installOnQuit toggle (default off) → config.update.installOnQuit=true + update:status mirror → survives page reload → toggle off again', async () => {
      const page = ctx.page;
      await openUpdates(page);
      const toggle = page.locator('button[role="switch"][data-testid="updates-install-on-quit"]');
      assert.equal(await toggle.count(), 1, 'updates-install-on-quit toggle missing');
      assert.equal(await toggle.getAttribute('aria-label'), 'Update beim Beenden automatisch installieren');
      assert.equal(await toggle.getAttribute('aria-checked'), 'false', 'installOnQuit must default to off');
      assert.equal(readConfig(ctx.userData).update.installOnQuit, false);
      await toggle.click();
      await until(() => readConfig(ctx.userData).update.installOnQuit === true, { timeout: 5000, label: 'config.update.installOnQuit=true persisted' });
      await until(async () => (await toggle.getAttribute('aria-checked')) === 'true', { timeout: 4000, label: 'installOnQuit toggle checked' });
      // other update fields stay intact
      assert.deepEqual(readConfig(ctx.userData).update, {
        autoCheck: true,
        feedUrl: '',
        repo: 'FreakItOut/GW-Reforged-Tool',
        installOnQuit: true,
      });
      await until(async () => (await rpc(page, 'update:getStatus')).installOnQuit === true, { timeout: 5000, label: 'update:getStatus mirror installOnQuit=true' });
      // page reload → still checked + persisted
      await page.reload();
      await waitReady(page);
      await openUpdates(page);
      const toggleAfter = page.locator('button[role="switch"][data-testid="updates-install-on-quit"]');
      await toggleAfter.waitFor({ state: 'visible', timeout: 6000 });
      assert.equal(await toggleAfter.getAttribute('aria-checked'), 'true', 'installOnQuit toggle must be checked after reload');
      assert.equal(readConfig(ctx.userData).update.installOnQuit, true);
      assert.equal((await rpc(page, 'update:getStatus')).installOnQuit, true);
      // toggle back off (default) for the exact-default assertions in later steps
      await toggleAfter.click();
      await until(() => readConfig(ctx.userData).update.installOnQuit === false, { timeout: 5000, label: 'config.update.installOnQuit=false persisted' });
      await until(async () => (await toggleAfter.getAttribute('aria-checked')) === 'false', { timeout: 4000, label: 'installOnQuit toggle unchecked' });
      assert.equal((await rpc(page, 'update:getStatus')).installOnQuit, false);
      return 'default off; toggle on → config.update.installOnQuit=true (other fields intact) + update:status.installOnQuit=true; survived reload; toggled back off';
    });

    await log.step('Tray update-hint deep-link: main navigate("settings") opens Settings → Updates directly; normal sidebar Settings click keeps the last/default section', async () => {
      const page = ctx.page;
      await openUpdates(page);
      await settingsSection(page, 'Darstellung');
      assert.equal((await page.locator('.settings-nav .settings-nav-item.is-active').innerText()).trim(), 'Darstellung');
      await navTo(page, 'dashboard');
      // main broadcast('navigate', 'settings') → channel gw:event:navigate payload 'settings'
      await ctx.electronApp.evaluate(({ BrowserWindow }) => {
        const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && !w.webContents.isDestroyed());
        const win = wins.find((w) => !w.webContents.getURL().includes('#hud')) ?? wins[0];
        win.webContents.send('gw:event:navigate', 'settings');
      });
      await page.waitForFunction(() => (document.querySelector('.topbar-view')?.textContent ?? '').trim() === 'Einstellungen', null, { timeout: 5000 });
      await page.waitForSelector('.updates-panel', { timeout: 6000 });
      assert.equal(
        (await page.locator('.settings-nav .settings-nav-item.is-active').innerText()).trim(),
        'Updates',
        'navigate("settings") from main/tray must open Settings → Updates directly',
      );
      // normal sidebar navigation must NOT force Updates: pick Darstellung, leave, come back via sidebar
      await settingsSection(page, 'Darstellung');
      await navTo(page, 'dashboard');
      await navTo(page, 'settings');
      const activeNormal = (await page.locator('.settings-nav .settings-nav-item.is-active').innerText()).trim();
      assert.equal(activeNormal, 'Darstellung', `normal sidebar Settings click must keep the last section, got "${activeNormal}"`);
      assert.equal(await page.locator('.updates-panel').count(), 0, 'normal sidebar click must not force the Updates panel');
      // return to Updates for the following manifest-validation step
      await settingsSection(page, 'Updates');
      await page.waitForSelector('.updates-panel', { timeout: 5000 });
      return 'tray/deep-link navigate("settings") → topbar Einstellungen + active section Updates + .updates-panel; normal sidebar Settings click kept Darstellung (not forced to Updates)';
    });

    await log.step('invalid manifest URL validation in UI (ftp scheme / garbage / >500 chars): inline error, invalid input styling, never persisted; valid-looking URL keeps hint', async () => {
      const page = ctx.page;
      const feedField = page.locator('.updates-source-grid .field').nth(1);
      const input = page.locator('#update-manifest-url');
      const err = feedField.locator('.updates-field-error');

      // 1) non-http(s) scheme
      await input.click();
      await input.fill('ftp://example.com/latest.json');
      await err.waitFor({ state: 'visible', timeout: 3000 });
      assert.equal((await err.innerText()).replace(/\s+/g, ' ').trim(), 'Bitte eine gültige http(s)-URL angeben (z. B. https://example.com/latest.json).');
      assert.equal(await page.locator('#update-manifest-url').evaluate((el) => el.closest('.input-wrap')?.classList.contains('is-invalid')), true, 'input wrap must get is-invalid');
      await captureUpdates(page, log, 'updates-02-invalid-url-dark-1440x900', { scrollTo: '.updates-config-card', offset: 8 });
      await input.press('Enter');
      await sleep(1100);
      assert.equal(readConfig(ctx.userData).update.feedUrl, '', 'invalid feedUrl must not be persisted');

      // 2) garbage text
      await input.fill('not a url');
      assert.match((await err.innerText()).replace(/\s+/g, ' '), /Bitte eine gültige http\(s\)-URL angeben/);
      await input.press('Enter');
      await sleep(1000);
      assert.equal(readConfig(ctx.userData).update.feedUrl, '', 'garbage feedUrl must not be persisted');

      // 3) too long (>500 chars; input allows up to 600)
      const longUrl = `https://example.com/${'a'.repeat(500)}`;
      await input.fill(longUrl);
      await err.waitFor({ state: 'visible', timeout: 3000 });
      assert.equal((await err.innerText()).replace(/\s+/g, ' ').trim(), 'Höchstens 500 Zeichen.');
      await input.press('Enter');
      await sleep(1100);
      assert.equal(readConfig(ctx.userData).update.feedUrl, '', 'too-long feedUrl must not be persisted');

      // 4) JS URL (scheme rejected) + empty clears error and hint returns
      await input.fill('javascript:alert(1)');
      assert.match((await err.innerText()).replace(/\s+/g, ' '), /Bitte eine gültige http\(s\)-URL angeben/);
      await input.fill('');
      await err.waitFor({ state: 'detached', timeout: 3000 });
      assert.equal(await input.evaluate((el) => el.closest('.input-wrap')?.classList.contains('is-invalid')), false);
      assert.match((await feedField.locator('.field-hint').innerText()).replace(/\s+/g, ' '), /Leer = GitHub-Release/);
      await input.press('Enter');
      await sleep(900);
      assert.deepEqual(readConfig(ctx.userData).update, { autoCheck: true, feedUrl: '', repo: 'FreakItOut/GW-Reforged-Tool', installOnQuit: false });
      assert.equal(await page.locator('.updates-panel').getAttribute('data-update-state'), 'idle');
      return `ftp:// → "Bitte eine gültige http(s)-URL …" + is-invalid; "not a url" → same; 500+ chars → "Höchstens 500 Zeichen."; javascript: → invalid; empty → hint restored; config.update.feedUrl stayed "" through all; screenshot updates-02-invalid-url`;
    });

    // ───────────────────────── v1.2.0 available ─────────────────────────
    await log.step('custom manifest v1.2.0 via UI: feedUrl persists in config.json → "Jetzt prüfen" → available (1.2.0, notes, installer asset 64 KB, sha256, relative URL resolved, source custom)', async () => {
      const page = ctx.page;
      await openUpdates(page);
      await setFeedUrl(page, ctx.userData, mock.urls.available);
      assert.match((await page.locator('.updates-save-state').innerText()).trim(), /Gespeichert|Speichern/, 'save indicator should show saved/saving');
      assert.deepEqual(readConfig(ctx.userData).update, { autoCheck: true, feedUrl: mock.urls.available, repo: 'FreakItOut/GW-Reforged-Tool', installOnQuit: false });
      assert.equal(await page.locator('#update-manifest-url').inputValue(), mock.urls.available);
      await sleep(300);
      // changing the feed resets the previous result (still idle here) and schedules the auto-check; the manual click consumes it
      assert.equal(await page.locator('.updates-panel').getAttribute('data-update-state'), 'idle');

      const reqBefore = mock.requests.length;
      await page.locator('#update-check-btn').click();
      await waitState(page, 'available', 10000);

      const st = await rpc(page, 'update:getStatus');
      assert.equal(st.state, 'available');
      assert.equal(st.source, 'custom');
      assert.equal(st.currentVersion, APP_VERSION);
      assert.equal(st.latestVersion, '1.2.0');
      assert.equal(st.notes, NOTES_120);
      assert.equal(st.publishedAt, PUBLISHED_120);
      assert.equal(st.error, null);
      assert.equal(st.installKind, 'dev');
      assert.equal(st.canInstall, false);
      assert.equal(st.download, null);
      assert.equal(st.downloadedPath, null);
      assert.ok(st.lastCheckedAt && !Number.isNaN(Date.parse(st.lastCheckedAt)), `lastCheckedAt invalid: ${st.lastCheckedAt}`);
      assert.deepEqual(st.asset, {
        kind: 'installer',
        fileName: FILE_120,
        url: mock.expected.assetUrl120,
        sizeBytes: PAYLOAD_SIZE,
        sha256: mock.shaOk,
      });

      // server saw the manifest request from the app with the expected headers and fetched no asset yet
      const feedReqs = mock.requests.slice(reqBefore).filter((r) => r.path === '/feeds/available.json');
      assert.equal(feedReqs.length, 1, `expected exactly one manifest fetch, got ${JSON.stringify(mock.requests.slice(reqBefore))}`);
      assert.match(feedReqs[0].accept, /application\/json/);
      assert.equal(feedReqs[0].ua, `GW-Reforged-Tool/${APP_VERSION}`);
      assert.equal(mock.requests.slice(reqBefore).some((r) => r.path.startsWith('/assets/')), false, 'check must not download the asset');

      // UI — available panel
      const statusCard = page.locator('.updates-status-card');
      assert.deepEqual((await statusCard.locator('.badge').allInnerTexts()).map((s) => s.trim()), ['Update verfügbar', 'Installer'], 'status + asset badges');
      assert.equal((await statusCard.locator('.updates-state-title').innerText()).trim(), 'Update verfügbar');
      assert.equal((await statusCard.locator('.updates-version-pill').innerText()).trim(), 'v1.2.0');
      assert.equal((await statusCard.locator('.updates-versions-desc').innerText()).replace(/\s+/g, ' ').trim(), 'Installiert ist derzeit v1.1.1.');
      assert.match((await statusCard.locator('.updates-published').innerText()).replace(/\s+/g, ' '), /Veröffentlicht: 25\. Dezember 2026/);
      const notesText = await statusCard.locator('.updates-notes-body').innerText();
      for (const line of ['Neue Funktionen in 1.2.0:', 'Chat-Overlay mit Kanal-Filtern', 'Inventar-Gegenstände mit Namen', 'Auto-Updater mit SHA-256-Prüfung', 'Fehlerbehebungen:', 'Kompass-Karten kompakter']) {
        assert.ok(notesText.includes(line), `notes missing "${line}": ${notesText.slice(0, 200)}`);
      }
      assert.equal((await statusCard.locator('.updates-notes .eyebrow').innerText()).trim(), 'ÄNDERUNGEN');
      const asset = statusCard.locator('.updates-asset');
      assert.equal((await asset.locator('.badge').innerText()).trim(), 'Installer');
      assert.equal((await asset.locator('.updates-asset-file').innerText()).trim(), FILE_120);
      assert.equal((await asset.locator('.updates-asset-file').getAttribute('title')).trim(), FILE_120);
      assert.equal((await asset.locator('.updates-asset-size').innerText()).trim(), '64 KB');
      assert.equal((await asset.locator('.updates-asset-sha').innerText()).trim(), `SHA-256 ${mock.shaOk.slice(0, 16)}…`);
      assert.equal(await asset.locator('.updates-asset-sha').getAttribute('title'), `SHA-256: ${mock.shaOk}`);
      assert.equal(await asset.locator('.updates-asset-mismatch').count(), 0, 'installer asset on dev runtime is not flagged as wrong kind');
      const dlBtn = page.locator('#update-download-btn');
      assert.equal((await dlBtn.innerText()).trim(), 'Update herunterladen');
      assert.equal(await dlBtn.isDisabled(), false);
      assert.equal(await page.locator('#update-install-btn').count(), 0);
      const metaRow = (await statusCard.locator('.updates-meta-row').innerText()).replace(/\s+/g, ' ');
      assert.match(metaRow, /Zuletzt geprüft: (gerade eben|vor \d+ (Sek|Min)\.)/, `last checked meta: ${metaRow}`);
      assert.match(metaRow, /Quelle: eigenes Manifest/);
      assert.equal((await page.locator('#update-check-btn').innerText()).trim(), 'Jetzt prüfen');
      assert.equal(await page.locator('#update-check-btn').isDisabled(), false);

      await captureUpdates(page, log, 'updates-03-available-dark-1440x900');
      // light 1440×900
      await setTheme(page, 'light');
      await openUpdates(page);
      assert.equal(await page.locator('.updates-panel').getAttribute('data-update-state'), 'available', 'theme switch must not reset the update status');
      await captureUpdates(page, log, 'updates-04-available-light-1440x900');
      await setTheme(page, 'dark');
      // 1280×800
      await resizeMain(ctx, 1280, 800);
      await openUpdates(page);
      assert.equal(await page.locator('.updates-panel').getAttribute('data-update-state'), 'available');
      await captureUpdates(page, log, 'updates-05-available-dark-1280x800');
      await resizeMain(ctx, 1440, 900);
      await openUpdates(page);
      return `feedUrl persisted; check → available: latest 1.2.0, notes (${NOTES_120.split('\n').length} lines), asset installer ${FILE_120} 64 KB sha256 ${mock.shaOk.slice(0, 16)}… url ${mock.expected.assetUrl120} (relative URL resolved); source custom; manifest fetched once (Accept application/json, UA GW-Reforged-Tool/1.1.1); no asset fetched; captured dark/light 1440 + dark 1280`;
    });

    // ───────────────────────── Download → progress → downloaded (dev) ─────────────────────────
    await log.step('download v1.2.0: click "Update herunterladen" → downloading progress (percent/bytes) → downloaded; file exists in temp userData/updates with matching SHA-256; dev runtime → install disabled + hint, canInstall:false; update:install dev guard returns error', async () => {
      const page = ctx.page;
      const updatesDir = path.join(ctx.userData, 'updates');
      const expectedPath = path.join(updatesDir, FILE_120);

      mock.requests.length = 0;
      await page.locator('#update-download-btn').click();
      await waitState(page, 'downloading', 5000);
      // Progress snapshot while streaming (server holds the first 8 KiB for 1.5 s)
      const statusCard = page.locator('.updates-status-card');
      const downloading = await rpc(page, 'update:getStatus');
      assert.equal(downloading.state, 'downloading');
      assert.equal(downloading.download?.totalBytes, PAYLOAD_SIZE);
      assert.ok(downloading.download?.receivedBytes > 0 && downloading.download.receivedBytes < PAYLOAD_SIZE, `progress bytes mid-download: ${JSON.stringify(downloading.download)}`);
      assert.ok(downloading.download.percent >= 1 && downloading.download.percent < 100, `progress percent mid-download: ${JSON.stringify(downloading.download)}`);
      const dlTitle = (await statusCard.locator('.updates-state-title').innerText()).trim();
      assert.equal(dlTitle, 'Update wird heruntergeladen …');
      const dlPct = (await statusCard.locator('.updates-progress-pct').innerText()).trim();
      assert.match(dlPct, /^\d+ %$/, `progress percent format: "${dlPct}"`);
      const dlBytes = (await statusCard.locator('.updates-progress-bytes').innerText()).trim();
      assert.match(dlBytes, /^\d+(?:,\d)? KB \/ 64 KB$/, `progress bytes format: "${dlBytes}"`);
      assert.ok((await statusCard.locator('.progress, [role="progressbar"], .progress-bar, .progress-track').count()) >= 1, 'progress bar not rendered');
      // part file exists while downloading (written to <final>.part)
      const partNamesDuring = await listUpdatesDir(ctx.userData);
      assert.deepEqual(partNamesDuring, [`${FILE_120}.part`], `updates dir during download: ${JSON.stringify(partNamesDuring)}`);
      assert.equal(await page.locator('#update-download-btn').count(), 0, 'download button hidden while downloading');
      // screenshot of the live progress state (fast path: no 350 ms pre-sleep)
      const dlInfo = await inspectView(page);
      const dlFile = path.join(V10_SHOT_DIR, 'updates-06-downloading-dark-1440x900.png');
      await saveScreenshot(page, dlFile);
      log.note(`v10 shot updates-06-downloading-dark-1440x900.png — state=downloading pct="${dlPct}" bytes="${dlBytes}" overflowX=${dlInfo.overflowX} offscreen=${dlInfo.offscreen.length} clipped=${dlInfo.clipped.length}`);
      assert.equal(dlInfo.overflowX, 0);
      assert.equal(dlInfo.offscreen.length, 0);

      await waitState(page, 'downloaded', 15000);
      await sleep(300);

      // RPC status
      const st = await rpc(page, 'update:getStatus');
      assert.equal(st.state, 'downloaded');
      assert.equal(st.installKind, 'dev');
      assert.equal(st.canInstall, false, 'dev runtime must never allow installing (canInstall:false)');
      assert.equal(st.error, null);
      assert.deepEqual(st.download, { receivedBytes: PAYLOAD_SIZE, totalBytes: PAYLOAD_SIZE, percent: 100 });
      assert.equal(st.downloadedPath, expectedPath, 'downloads must land in <temp userData>/updates/<fileName>');
      assert.equal(st.latestVersion, '1.2.0');
      assert.equal(st.asset.fileName, FILE_120);
      assert.equal(st.asset.sha256, mock.shaOk);

      // File system: final file exists, exact size + sha256, no .part left
      const dirNames = await listUpdatesDir(ctx.userData);
      assert.deepEqual(dirNames, [FILE_120], `updates dir after download: ${JSON.stringify(dirNames)}`);
      const stat = await statSafe(expectedPath);
      assert.ok(stat?.isFile(), `downloaded file missing: ${expectedPath}`);
      assert.equal(stat.size, PAYLOAD_SIZE);
      const hash = sha256(await fsp.readFile(expectedPath));
      assert.equal(hash, mock.shaOk, 'downloaded file sha256 must equal the manifest checksum');
      assert.equal(hash, sha256(mock.payloadOk));
      assert.equal(await statSafe(`${expectedPath}.part`), null, '.part file must be gone after rename');

      // UI — downloaded panel with dev hint + disabled install button
      assert.deepEqual((await statusCard.locator('.badge').allInnerTexts()).map((s) => s.trim()), ['Heruntergeladen', 'Installer'], 'status + asset badges');
      assert.equal((await statusCard.locator('.updates-state-title').innerText()).trim(), 'Update heruntergeladen und geprüft.');
      assert.equal((await statusCard.locator('.updates-state-desc').innerText()).replace(/\s+/g, ' ').trim(), 'Version 1.2.0 liegt bereit und wurde per SHA-256 verifiziert.');
      assert.equal((await statusCard.locator('.updates-asset .updates-asset-file').innerText()).trim(), FILE_120);
      assert.equal((await statusCard.locator('.updates-asset .updates-asset-size').innerText()).trim(), '64 KB');
      const installBtn = page.locator('#update-install-btn');
      assert.equal((await installBtn.innerText()).trim(), 'Update installieren & neu starten');
      assert.equal(await installBtn.isDisabled(), true, 'dev runtime: install button must be disabled');
      const installHint = statusCard.locator('.updates-install-hint');
      assert.match((await installHint.getAttribute('class')) ?? '', /is-warning/, 'dev install hint must use warning styling');
      assert.equal((await installHint.innerText()).replace(/\s+/g, ' ').trim(), 'In der Entwicklungsversion nicht installierbar – Updates lassen sich nur in der installierten oder portablen Version installieren.');
      assert.equal(await page.locator('#update-download-btn').count(), 0, 'download button hidden once downloaded');
      // server served exactly the 1.2.0 installer asset (no portable asset request on dev)
      const assetReqs = mock.requests.filter((r) => r.path.startsWith('/assets/'));
      assert.deepEqual(assetReqs.map((r) => r.path), [`/assets/${FILE_120}`], `asset requests: ${JSON.stringify(mock.requests)}`);
      assert.equal(assetReqs[0].ua, `GW-Reforged-Tool/${APP_VERSION}`);

      // Dev install guard through the RPC (not the button): no spawn, no quit, state stays downloaded.
      const installRes = await rpc(page, 'update:install');
      assert.deepEqual(installRes, { ok: false, error: 'Updates cannot be installed in development mode' }, `update:install dev guard: ${JSON.stringify(installRes)}`);
      assert.equal(ctx.electronApp.windows().length >= 1, true, 'app must still be running after the rejected dev install');
      assert.equal((await rpc(page, 'update:getStatus')).state, 'downloaded', 'rejected dev install must not change the downloaded state');
      assert.ok((await statSafe(expectedPath))?.isFile(), 'rejected dev install must not delete the verified download');
      assert.equal(await page.locator('.updates-panel').getAttribute('data-update-state'), 'downloaded');

      await captureUpdates(page, log, 'updates-07-downloaded-dev-dark-1440x900');
      await setTheme(page, 'light');
      await openUpdates(page);
      assert.equal(await page.locator('.updates-panel').getAttribute('data-update-state'), 'downloaded');
      assert.equal(await page.locator('#update-install-btn').isDisabled(), true);
      await captureUpdates(page, log, 'updates-08-downloaded-dev-light-1440x900');
      await setTheme(page, 'dark');
      await resizeMain(ctx, 1280, 800);
      await openUpdates(page);
      assert.equal(await page.locator('.updates-panel').getAttribute('data-update-state'), 'downloaded');
      await captureUpdates(page, log, 'updates-09-downloaded-dev-dark-1280x800');
      await resizeMain(ctx, 1440, 900);
      await openUpdates(page);
      return `progress mid-download ${downloading.download.receivedBytes} B / ${PAYLOAD_SIZE} B (${downloading.download.percent}% → UI "${dlPct}" "${dlBytes}"); downloaded → ${dirNames.join(', ')} (${stat.size} B, sha256 ${hash.slice(0, 16)}… == manifest); installKind dev, canInstall false, install button disabled + dev hint; RPC update:install → {ok:false,error:"Updates cannot be installed in development mode"}; app alive, file kept; captured dark/light 1440 + dark 1280`;
    });

    // ───────────────────────── Checksum mismatch (v1.2.1) ─────────────────────────
    await log.step('checksum mismatch (manifest v1.2.1 with wrong sha256): feed switch resets + cleans old download → check available 1.2.1 → download → error checksum_mismatch (localized + code), no final file, .part removed', async () => {
      const page = ctx.page;
      const statusCard = page.locator('.updates-status-card');

      await setFeedUrl(page, ctx.userData, mock.urls.mismatch);
      // feed change resets the previous downloaded result and cleans stale downloads
      await waitState(page, 'idle', 5000);
      assert.deepEqual(readConfig(ctx.userData).update, { autoCheck: true, feedUrl: mock.urls.mismatch, repo: 'FreakItOut/GW-Reforged-Tool', installOnQuit: false });
      assert.deepEqual(await listUpdatesDir(ctx.userData), [], 'previous verified download must be cleaned when the feed changes');
      assert.equal(await page.locator('#update-manifest-url').inputValue(), mock.urls.mismatch);

      mock.requests.length = 0;
      await page.locator('#update-check-btn').click();
      await waitState(page, 'available', 10000);
      const avail = await rpc(page, 'update:getStatus');
      assert.equal(avail.state, 'available');
      assert.equal(avail.latestVersion, '1.2.1');
      assert.equal(avail.asset.kind, 'installer');
      assert.equal(avail.asset.fileName, FILE_121);
      assert.equal(avail.asset.url, mock.expected.assetUrl121);
      assert.equal(avail.asset.sizeBytes, PAYLOAD_SIZE);
      assert.equal(avail.asset.sha256, mock.shaDecoy);
      assert.equal(avail.notes, NOTES_121);
      assert.equal(await page.locator('#update-download-btn').isDisabled(), false);

      await page.locator('#update-download-btn').click();
      await waitState(page, 'error', 12000);
      await sleep(350);

      const st = await rpc(page, 'update:getStatus');
      assert.equal(st.state, 'error');
      assert.equal(st.error, 'checksum_mismatch');
      assert.equal(st.latestVersion, '1.2.1');
      assert.equal(st.download, null);
      assert.equal(st.downloadedPath, null);
      assert.equal(st.canInstall, false);
      assert.equal(st.installKind, 'dev');
      assert.equal(st.asset?.fileName, FILE_121, 'asset reference stays available for retry');
      assert.equal(st.source, 'custom');
      assert.ok(st.lastCheckedAt, 'lastCheckedAt should be kept from the successful check');

      // UI — error panel (localized message + raw code + asset line + retry button)
      assert.deepEqual((await statusCard.locator('.badge').allInnerTexts()).map((s) => s.trim()), ['Fehler']);
      const errBox = statusCard.locator('.updates-error[role="alert"]');
      assert.equal((await errBox.locator('.updates-state-title').innerText()).trim(), 'Update fehlgeschlagen');
      assert.equal((await errBox.locator('.updates-error-msg').innerText()).replace(/\s+/g, ' ').trim(), 'SHA-256-Prüfsumme stimmt nicht überein – die Datei wurde verworfen. Bitte erneut prüfen und herunterladen.');
      assert.equal((await errBox.locator('.updates-error-code').innerText()).trim(), 'Code: checksum_mismatch');
      const errAsset = (await errBox.locator('.updates-error-asset').innerText()).replace(/\s+/g, ' ').trim();
      assert.match(errAsset, new RegExp(`${FILE_121.replace(/\./g, '\\.')}.*Installer`), `error asset line: ${errAsset}`);
      const retryBtn = errBox.locator('#update-retry-btn');
      assert.equal((await retryBtn.innerText()).trim(), 'Erneut prüfen');
      assert.equal(await retryBtn.isDisabled(), false);
      assert.equal(await page.locator('#update-install-btn').count(), 0, 'no install button in error state');
      assert.equal(await page.locator('#update-download-btn').count(), 0, 'no download button in error state (retry via "Erneut prüfen")');
      assert.equal((await page.locator('.updates-panel').getAttribute('data-update-state')), 'error');

      // FS: nothing left in updates/ — no final file, no .part
      const leftovers = await listUpdatesDir(ctx.userData);
      assert.deepEqual(leftovers, [], `updates dir must be empty after checksum mismatch, got ${JSON.stringify(leftovers)}`);
      assert.equal(fs.existsSync(path.join(ctx.userData, 'updates', FILE_121)), false);
      assert.equal(fs.existsSync(path.join(ctx.userData, 'updates', `${FILE_121}.part`)), false);
      // server: mismatch payload was fetched once, final file never renamed
      const assetReqs = mock.requests.filter((r) => r.path.startsWith('/assets/'));
      assert.deepEqual(assetReqs.map((r) => r.path), [`/assets/${FILE_121}`], `asset requests during mismatch: ${JSON.stringify(mock.requests)}`);
      assert.equal(mock.requests.filter((r) => r.path === '/feeds/mismatch.json').length, 1);
      // audit log line (non-fatal WARN)
      const appLog = fs.existsSync(path.join(ctx.userData, 'logs', 'app.log')) ? await fsp.readFile(path.join(ctx.userData, 'logs', 'app.log'), 'utf8') : '';
      assert.match(appLog, /checksum_mismatch/, 'app.log should record the checksum mismatch warning');
      assert.equal(appLog.includes(mock.shaDecoy), false, 'checksums/URLs with secrets are not required in the log');

      await captureUpdates(page, log, 'updates-10-error-checksum-dark-1440x900');
      await setTheme(page, 'light');
      await openUpdates(page);
      assert.equal(await page.locator('.updates-panel').getAttribute('data-update-state'), 'error');
      await captureUpdates(page, log, 'updates-11-error-checksum-light-1440x900');
      await setTheme(page, 'dark');
      await resizeMain(ctx, 1280, 800);
      await openUpdates(page);
      assert.equal(await page.locator('.updates-panel').getAttribute('data-update-state'), 'error');
      await captureUpdates(page, log, 'updates-12-error-checksum-dark-1280x800');
      await resizeMain(ctx, 1440, 900);
      await openUpdates(page);
      return `feed switch reset + cleaned old download; check → available 1.2.1 (sha256 decoy ${mock.shaDecoy.slice(0, 12)}…); download served payload sha256 ${mock.shaBadServed.slice(0, 12)}… → error checksum_mismatch; UI "SHA-256-Prüfsumme stimmt nicht überein – die Datei wurde verworfen…" + "Code: checksum_mismatch" + "Erneut prüfen"; updates/ empty (no final file, no .part); app.log records warning; captured dark/light 1440 + dark 1280`;
    });

    // ───────────────────────── Up to date (v1.1.1) ─────────────────────────
    await log.step('up-to-date manifest v1.1.1: feed switch → check → up_to_date (no asset, no download button, "Du bist auf dem neuesten Stand.")', async () => {
      const page = ctx.page;
      const statusCard = page.locator('.updates-status-card');
      await setFeedUrl(page, ctx.userData, mock.urls.upToDate);
      await waitState(page, 'idle', 5000);
      assert.equal(await page.locator('.updates-status-card .updates-state-title').innerText(), 'Noch nicht geprüft');

      mock.requests.length = 0;
      await page.locator('#update-check-btn').click();
      await waitState(page, 'up_to_date', 10000);

      const st = await rpc(page, 'update:getStatus');
      assert.equal(st.state, 'up_to_date');
      assert.equal(st.latestVersion, '1.1.1');
      assert.equal(st.currentVersion, APP_VERSION);
      assert.equal(st.source, 'custom');
      assert.equal(st.asset, null);
      assert.equal(st.error, null);
      assert.equal(st.download, null);
      assert.equal(st.downloadedPath, null);
      assert.equal(st.canInstall, false);
      assert.equal(st.installKind, 'dev');

      assert.deepEqual((await statusCard.locator('.badge').allInnerTexts()).map((s) => s.trim()), ['Aktuell']);
      assert.equal((await statusCard.locator('.updates-state-title').innerText()).trim(), 'Du bist auf dem neuesten Stand.');
      assert.equal((await statusCard.locator('.updates-state-desc').innerText()).replace(/\s+/g, ' ').trim(), 'Version 1.1.1 ist die neueste verfügbare Version.');
      assert.equal(await page.locator('#update-download-btn').count(), 0, 'no download button when up to date');
      assert.equal(await page.locator('#update-install-btn').count(), 0, 'no install button when up to date');
      assert.equal(await statusCard.locator('.updates-notes').count(), 0, 'no notes/asset panel when up to date');
      const metaRow = (await statusCard.locator('.updates-meta-row').innerText()).replace(/\s+/g, ' ');
      assert.match(metaRow, /Quelle: eigenes Manifest/);
      assert.equal(mock.requests.filter((r) => r.path.startsWith('/assets/')).length, 0, 'up-to-date check must not download anything');
      assert.deepEqual(await listUpdatesDir(ctx.userData), [], 'updates dir stays empty');

      await captureUpdates(page, log, 'updates-13-up-to-date-dark-1440x900');
      await setTheme(page, 'light');
      await openUpdates(page);
      assert.equal(await page.locator('.updates-panel').getAttribute('data-update-state'), 'up_to_date');
      await captureUpdates(page, log, 'updates-14-up-to-date-light-1440x900');
      await setTheme(page, 'dark');
      await resizeMain(ctx, 1280, 800);
      await openUpdates(page);
      assert.equal(await page.locator('.updates-panel').getAttribute('data-update-state'), 'up_to_date');
      await captureUpdates(page, log, 'updates-15-up-to-date-dark-1280x800');
      await resizeMain(ctx, 1440, 900);
      await openUpdates(page);
      return `check → up_to_date: latest 1.1.1 == current 1.1.1; badge "Aktuell", "Du bist auf dem neuesten Stand." / "Version 1.1.1 ist die neueste verfügbare Version."; asset null, no download/install button, updates/ empty; captured dark/light 1440 + dark 1280`;
    });

    // ───────────────────────── Restore feedUrl + informational GitHub check ─────────────────────────
    await log.step('restore custom manifest URL to empty via UI → config.json update.feedUrl="" + status reset to idle; informational default GitHub check (tolerant, no download)', async () => {
      const page = ctx.page;
      await setFeedUrl(page, ctx.userData, '');
      await waitState(page, 'idle', 5000);
      assert.equal(await page.locator('#update-manifest-url').inputValue(), '');
      assert.deepEqual(readConfig(ctx.userData).update, { autoCheck: true, feedUrl: '', repo: 'FreakItOut/GW-Reforged-Tool', installOnQuit: false });
      assert.equal((await page.locator('.updates-status-card .updates-state-title').innerText()).trim(), 'Noch nicht geprüft');
      assert.equal(await page.locator('#update-manifest-url').evaluate((el) => el.closest('.input-wrap')?.classList.contains('is-invalid')), false);
      assert.equal(await page.locator('.updates-meta-row').count(), 0, 'meta row (source/last checked) hidden after feed reset');
      await captureUpdates(page, log, 'updates-16-feed-restored-idle-dark-1440x900', { scrollTo: null });

      // Informational only: default GitHub repo (no custom feed). Tolerant of 404/403/network/timeout; nothing is downloaded.
      mock.requests.length = 0;
      await page.locator('#update-check-btn').click();
      let gh = 'no terminal state within 16 s (treated as environmental)';
      try {
        await page.waitForFunction(
          () => ['up_to_date', 'available', 'error'].includes(document.querySelector('.updates-panel')?.getAttribute('data-update-state') ?? ''),
          null,
          { timeout: 16000 },
        );
        const st = await rpc(page, 'update:getStatus');
        gh = `state=${st.state}${st.latestVersion ? ` latest=${st.latestVersion}` : ''}${st.error ? ` error=${JSON.stringify(st.error)}` : ''} source=${st.source} asset=${st.asset ? `${st.asset.kind}:${st.asset.fileName}` : 'none'}`;
        assert.equal(st.source, 'github', 'empty feedUrl must query the GitHub source');
        assert.equal(st.currentVersion, APP_VERSION);
        assert.equal(await page.locator('.fatal-screen').count(), 0);
        // graceful: UI reflects whatever state the service reported (error panel for 404/403/network)
        const uiState = await page.locator('.updates-panel').getAttribute('data-update-state');
        assert.equal(uiState, st.state, `UI state ${uiState} must match service state ${st.state}`);
        if (st.state === 'error') {
          const errText = (await page.locator('.updates-error-msg').innerText()).replace(/\s+/g, ' ').trim();
          assert.ok(errText.length > 5, 'error state must show a readable message');
          gh += ` ui="${errText.slice(0, 90)}"`;
        }
      } catch (err) {
        if (err && /Timed out|timeout/i.test(String(err.message))) {
          gh = `informational GitHub check did not finish within 16 s (${String(err.message).slice(0, 80)})`;
        } else {
          throw err;
        }
      }
      log.note(`informational default GitHub check: ${gh} (no download/install clicked, no GitHub asset fetched)`);
      assert.equal(mock.requests.filter((r) => r.path.startsWith('/feeds/') || r.path.startsWith('/assets/')).length, 0, 'GitHub check must not hit the local mock server');
      assert.deepEqual(await listUpdatesDir(ctx.userData), [], 'no files downloaded from the informational GitHub check');
      assert.equal(await page.locator('.fatal-screen').count(), 0);
      return `feedUrl cleared via UI → config.update.feedUrl="" (defaults restored), status reset to idle, meta row hidden, screenshot updates-16; informational GitHub check (tolerant): ${gh}`;
    });

    // ───────────────────────── Console / page errors ─────────────────────────
    await log.step('no console errors / page errors across the updater flow', async () => {
      await sleep(400);
      assert.deepEqual(ctx.pageErrors, [], `pageErrors: ${JSON.stringify(ctx.pageErrors)}`);
      assert.deepEqual(ctx.consoleErrors, [], `consoleErrors: ${JSON.stringify(ctx.consoleErrors)}`);
      assert.equal(await ctx.page.locator('.fatal-screen').count(), 0);
      return `consoleErrors=0 pageErrors=0 externalNetworkNoise=${ctx.networkErrors.length}; fatal=0; 16 v10 screenshots in docs/screenshots/electron-v10`;
    });
  } catch (err) {
    log.results.push({ step: 'flow aborted', status: 'fail', detail: String(err && err.stack ? err.stack : err) });
    console.error('Flow 11 error:', err);
  } finally {
    if (ctx) await closeApp(ctx);
    await mock.close();
  }
  return log.summary();
}

if (process.argv[1] && process.argv[1].endsWith('11-updater.mjs')) {
  const s = await run();
  console.log(`\n${s.name}: ${s.passed ?? s.pass} passed, ${s.fail} failed`);
  process.exit(s.fail ? 1 : 0);
}
