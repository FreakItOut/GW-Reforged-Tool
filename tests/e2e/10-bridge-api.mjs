// Flow 10 — ReforgedBridge ("Eigene API", bridge-only in v1.1.1) end-to-end with the real native mock
// (refbridge-mock.exe): auto-discovery, Stufe-1/2 cards, live WS updates, Settings, mode switching
// (ReforgedBridge/Aus only), actions, screenshots, legacy-config migration.
// Real Electron app (out/), real discovery/HTTP/WS protocol, fresh temp userData + temp bridge dir.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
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
  readUserFile,
  until,
  sleep,
  shot,
  saveScreenshot,
  BRIDGE_SHOT_DIR,
  V10_SHOT_DIR,
  RELEASE_SHOT_DIR,
  ROOT,
  assert,
} from './lib/harness.mjs';

const MOCK_EXE = path.join(ROOT, 'native', 'dist', 'win-x86', 'refbridge-mock.exe');
const REF_CODE = 'OwFj0xfzITOMMMHMie4O0kxZ6PA';
const PORT = Number(process.env.REFBRIDGE_PORT || 5291);
const TOKEN = process.env.REFBRIDGE_TOKEN || crypto.randomBytes(32).toString('hex');
const EXPECTED_CAPS = ['state', 'character-select', 'build', 'party', 'inventory', 'entities', 'target', 'skillbar', 'events', 'chat', 'social', 'metrics', 'actions'];
const EXPECTED_CAP_LABELS = ['Status', 'Charakterwahl', 'Builds', 'Party', 'Inventar', 'Entities', 'Ziel', 'Skillleiste', 'Ereignisse', 'Chat', 'Gilde & Freunde', 'Metriken', 'Aktionen'];
const MOCK_CHAT_LINES = [
  'WTS unidentified dyes 5k each',
  'Anyone up for a mission run?',
  'Guild event starts in 10 minutes!',
  'Ready when you are.',
  'WTB Charr hides, paying well',
  'Mock bridge chat stream active.',
];
const DEFAULT_API = { mode: 'bridge', bridge: { enabled: true, injectOnLaunch: true, pollIntervalMs: 1000, entityRange: 1500, maxEntities: 200 } };
// The removed provider's name must never appear in v1.1.1 code/UI; runtime-built regex for negative checks.
const REMOVED_PROVIDER_RE = new RegExp('day' + 'break', 'i');
// Runtime-built legacy identifiers so this test file itself has zero literal occurrences.
const LEGACY_SERVICE_KEY = 'day' + 'break';

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function killTree(pid) {
  if (!pid || !isAlive(pid)) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* ignore */
    }
  }
}

async function removeTree(dir) {
  if (!dir) return;
  for (let i = 0; i < 12; i++) {
    try {
      await fsp.rm(dir, { recursive: true, force: true });
      return;
    } catch {
      await sleep(300);
    }
  }
}

/** Spawn refbridge-mock.exe in bridgeDir and wait for its discovery file + healthy HTTP endpoint. */
async function startMock(bridgeDir, log) {
  for (const name of await fsp.readdir(bridgeDir).catch(() => [])) {
    if (/^bridge-\d+\.json$/.test(name)) await fsp.rm(path.join(bridgeDir, name), { force: true }).catch(() => {});
  }
  const child = spawn(MOCK_EXE, [], {
    env: { ...process.env, REFBRIDGE_DIR: bridgeDir, REFBRIDGE_PORT: String(PORT), REFBRIDGE_TOKEN: TOKEN, REFBRIDGE_MOCK: 'ok' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const output = [];
  child.stdout.on('data', (d) => output.push(String(d)));
  child.stderr.on('data', (d) => output.push(String(d)));
  const pid = child.pid;
  const file = path.join(bridgeDir, `bridge-${pid}.json`);
  await until(
    async () => {
      try {
        await fsp.access(file);
        return true;
      } catch {
        return false;
      }
    },
    { timeout: 10000, interval: 100, label: `discovery file bridge-${pid}.json` },
  );
  const info = JSON.parse(await fsp.readFile(file, 'utf8'));
  const base = `http://127.0.0.1:${info.port}`;
  let health = null;
  await until(
    async () => {
      try {
        const res = await fetch(`${base}/api/v1/health`, { headers: { 'X-Reforged-Token': TOKEN } });
        if (res.status !== 200) return false;
        const json = await res.json();
        if (!json || json.ok !== true) return false;
        health = json;
        return true;
      } catch {
        return false;
      }
    },
    { timeout: 8000, interval: 150, label: 'mock health 200' },
  );
  log.note(`mock started: pid=${pid} port=${info.port} (preferred ${PORT}) bridgeVersion=${info.bridgeVersion} gwcaVersion=${info.gwcaVersion} protocol=${info.protocol}`);
  return { child, info, pid, base, file, output, health };
}

/** Health probe with short retries (a busy local machine can briefly fail a single localhost fetch). */
async function probeMockHealth(mock, timeoutMs = 5000) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    if (mock.child && mock.child.exitCode !== null) {
      return { ok: false, error: `mock process exited with code ${mock.child.exitCode}: ${mock.output.join('').slice(-300)}` };
    }
    try {
      const res = await fetch(`${mock.base}/api/v1/health`, { headers: { 'X-Reforged-Token': TOKEN } });
      if (res.status === 200) {
        const json = await res.json();
        if (json && json.ok === true) return { ok: true, status: 200, json };
        lastErr = `health ok=${json && json.ok}`;
      } else {
        lastErr = `HTTP ${res.status}`;
      }
    } catch (err) {
      lastErr = err && err.message ? err.message : String(err);
    }
    await sleep(250);
  }
  return { ok: false, error: `health probe failed after ${timeoutMs} ms: ${lastErr} (child exitCode=${mock.child ? mock.child.exitCode : 'n/a'}; output=${mock.output.join('').slice(-200)})` };
}

async function stopMock(mock, log) {
  if (!mock) return;
  const { pid, child } = mock;
  if (isAlive(pid)) {
    killTree(pid);
    try {
      await until(() => !isAlive(pid), { timeout: 5000, interval: 100, label: 'mock exit' });
    } catch (err) {
      log.note(`WARN mock pid ${pid} still alive after taskkill: ${err.message}`);
    }
  }
  try {
    child.kill();
  } catch {
    /* ignore */
  }
}

async function clearToasts(page) {
  for (let i = 0; i < 10; i++) {
    const closer = page.locator('.toast-viewport .toast .toast-close').first();
    if ((await closer.count()) === 0) break;
    await closer.click({ timeout: 800 }).catch(() => {});
    await sleep(120);
  }
  await page.waitForFunction(() => document.querySelectorAll('.toast-viewport .toast').length === 0, null, { timeout: 3000 }).catch(() => {});
  await sleep(120);
}

async function scrollTop(page) {
  await page.evaluate(() => {
    const m = document.querySelector('.app-content');
    if (m) m.scrollTop = 0;
  });
  await sleep(250);
}

async function scrollToSelector(page, selector, offset = 8) {
  await page.evaluate(
    ({ selector, offset }) => {
      const m = document.querySelector('.app-content');
      const el = document.querySelector(selector);
      if (!m || !el) return;
      const r = el.getBoundingClientRect();
      const mr = m.getBoundingClientRect();
      m.scrollTop += r.top - mr.top - offset;
    },
    { selector, offset },
  );
  await sleep(300);
}

async function scrollBottom(page) {
  await page.evaluate(() => {
    const m = document.querySelector('.app-content');
    if (m) m.scrollTop = m.scrollHeight;
  });
  await sleep(300);
}

/** Capture a bridge screenshot into docs/screenshots/electron-bridge and log layout-swep data. */
async function capture(page, log, name, { clear = true } = {}) {
  if (clear) await clearToasts(page);
  await sleep(300);
  const info = await inspectView(page);
  const file = await shot(page, name, BRIDGE_SHOT_DIR);
  log.note(
    `shot ${name}.png — overflowX=${info.overflowX} offscreen=${info.offscreen.length} clipped=${info.clipped.length}` +
      (info.offscreen.length ? ` OFFSCREEN:${JSON.stringify(info.offscreen.slice(0, 3))}` : '') +
      (info.clipped.length ? ` CLIPPED:${JSON.stringify(info.clipped.slice(0, 4))}` : ''),
  );
  return { name, file, info };
}

/** Capture a v1.0 evidence screenshot into docs/screenshots/electron-v10 and log layout-sweep data. */
async function captureV10(page, log, name, { clear = true } = {}) {
  if (clear) await clearToasts(page);
  await sleep(300);
  const info = await inspectView(page);
  const file = await shot(page, name, V10_SHOT_DIR);
  log.note(
    `v10 shot ${name}.png — overflowX=${info.overflowX} offscreen=${info.offscreen.length} clipped=${info.clipped.length}` +
      (info.offscreen.length ? ` OFFSCREEN:${JSON.stringify(info.offscreen.slice(0, 3))}` : '') +
      (info.clipped.length ? ` CLIPPED:${JSON.stringify(info.clipped.slice(0, 4))}` : ''),
  );
  return { name, file, info };
}

/** Open the bridge character-switch confirm dialog from the Kompass roster (never confirms). */
async function openSwitchDialog(page) {
  const btn = page.locator('.lc-char .char-switch button[aria-label="Wechseln – Mesmer Alt"]');
  await btn.waitFor({ state: 'visible', timeout: 6000 });
  await btn.click();
  await page.locator('#confirm-dialog-title').waitFor({ state: 'visible', timeout: 4000 });
  await sleep(250);
}

/** Cancel the open confirm dialog (never clicks the confirm button — it would launch the real Gw.exe). */
async function cancelSwitchDialog(page) {
  const dialog = page.locator('.modal[role="dialog"]');
  await dialog.locator('.confirm-actions button').filter({ hasText: 'Abbrechen' }).click();
  await dialog.waitFor({ state: 'detached', timeout: 4000 });
  await sleep(250);
}

async function readApiConfig(userData) {
  return readConfig(userData).api;
}

export async function run() {
  const log = createLogger('10-bridge-api');
  await fsp.mkdir(BRIDGE_SHOT_DIR, { recursive: true });

  // ── Temp dirs: discovery dir for mock + fresh userData for Electron ──
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'gwrt-e2e-bridge-'));
  const bridgeDir = path.join(tempRoot, 'bridge');
  const userData = path.join(tempRoot, 'userData');
  await fsp.mkdir(bridgeDir, { recursive: true });
  await fsp.mkdir(userData, { recursive: true });

  let mock = null;
  let ctx = null;
  const results = [];

  try {
    await log.step('start refbridge-mock.exe: discovery file, health 200 with token, 401 without token, auth header', async () => {
      assert.ok((await fsp.stat(MOCK_EXE).catch(() => null))?.isFile(), `mock binary missing: ${MOCK_EXE}`);
      mock = await startMock(bridgeDir, log);
      const info = mock.info;
      // discovery file shape (BRIDGE_SPEC §2)
      assert.equal(info.pid, mock.pid);
      assert.ok(Number.isInteger(info.port) && info.port > 0);
      assert.equal(info.token, TOKEN);
      assert.equal(info.protocol, 1);
      assert.equal(info.bridgeVersion, '1.0.0');
      assert.equal(info.gwcaVersion, '4.13.1');
      assert.ok(typeof info.startedAt === 'string' && !Number.isNaN(Date.parse(info.startedAt)));
      // health with token → 200 shape
      const h = mock.health;
      assert.equal(h.ok, true);
      assert.equal(h.processId, mock.pid);
      assert.equal(h.protocol, 1);
      assert.deepEqual(h.capabilities.slice().sort(), EXPECTED_CAPS.slice().sort());
      assert.equal(h.error, null);
      // contract headers
      const raw = await fetch(`${mock.base}/api/v1/health`, { headers: { 'X-Reforged-Token': TOKEN } });
      assert.equal(raw.status, 200);
      assert.match(raw.headers.get('content-type') ?? '', /application\/json;\s*charset=utf-8/i);
      assert.equal(raw.headers.get('cache-control'), 'no-store');
      // missing / wrong token → 401 unauthorized
      const noAuth = await fetch(`${mock.base}/api/v1/health`);
      assert.equal(noAuth.status, 401);
      assert.deepEqual(await noAuth.json(), { ok: false, error: 'unauthorized' });
      const badAuth = await fetch(`${mock.base}/api/v1/health`, { headers: { 'X-Reforged-Token': 'f'.repeat(64) } });
      assert.equal(badAuth.status, 401);
      // unknown path → 404 not_found
      const nf = await fetch(`${mock.base}/api/v1/does-not-exist`, { headers: { 'X-Reforged-Token': TOKEN } });
      assert.equal(nf.status, 404);
      assert.deepEqual(await nf.json(), { ok: false, error: 'not_found' });
      return `pid=${mock.pid} port=${info.port} discovery=bridge-${mock.pid}.json shape ok; health 200 ok:true protocol:1 bridgeVersion=${h.bridgeVersion} gwcaVersion=${h.gwcaVersion} caps=${h.capabilities.length}; no/wrong token → 401 unauthorized; unknown path → 404 not_found`;
    });

    await log.step('launch Electron with GW_REFORGED_BRIDGE_DIR (+fresh userData, DISABLE_EXTERNAL, NO_HUD) → auto-discovery connects', async () => {
      ctx = await launchApp({
        userData,
        base: tempRoot,
        tag: 'bridge',
        noHud: true,
        disableExternal: true,
        env: {
          GW_REFORGED_BRIDGE_DIR: bridgeDir,
          GW_REFORGED_DISABLE_BRIDGE: undefined, // must NOT be set for this flow
        },
      });
      const page = ctx.page;
      await waitReady(page);
      await dismissOnboardingIfPresent(page);
      const snap = await until(
        async () => {
          const s = await rpc(page, 'bridge:getSnapshot');
          return s.status.state === 'connected' ? s : null;
        },
        { timeout: 15000, interval: 200, label: 'bridge auto-discovery connect' },
      );
      assert.equal(snap.status.baseUrl, mock.base);
      assert.equal(snap.status.port, mock.info.port);
      assert.equal(snap.status.pid, mock.pid);
      assert.equal(snap.status.protocol, 1);
      assert.equal(snap.status.bridgeVersion, '1.0.0');
      assert.equal(snap.status.gwcaVersion, '4.13.1');
      assert.equal(snap.status.error, null);
      assert.deepEqual(snap.status.capabilities.slice().sort(), EXPECTED_CAPS.slice().sort());
      // wait for Stufe-1 + Stufe-2 data (WS frames / REST poll)
      const full = await until(
        async () => {
          const s = await rpc(page, 'bridge:getSnapshot');
          return s.login && s.login.email && s.playerState && s.currentCharacter && s.instance && s.title && s.party && s.questLog && s.inventory && s.info && s.entities && s.skillbar && s.social && s.metrics && s.events.length >= 1 && s.chat.length >= 1
            ? s
            : null;
        },
        { timeout: 20000, interval: 300, label: 'bridge snapshot data populated' },
      );
      // token must never leak into the snapshot/IPC payload
      assert.equal(JSON.stringify(full).includes(TOKEN), false, 'bridge token leaked into bridge:getSnapshot');
      assert.equal(JSON.stringify(snap).includes(TOKEN), false, 'bridge token leaked into bridge:getSnapshot');
      // diagnostics: refbridge ok true while connected
      const diag = await rpc(page, 'app:diagnostics');
      const rb = diag.checks.find((c) => c.id === 'refbridge');
      assert.equal(rb?.ok, true, `diagnostics refbridge expected ok:true, got ${JSON.stringify(rb)}`);
      return `connected base=${snap.status.baseUrl} pid=${snap.status.pid} caps=${snap.status.capabilities.length}; snapshot data complete (events=${full.events.length}, chat=${full.chat.length}); token absent from snapshot; diagnostics refbridge=ok`;
    });

    const page = ctx.page;

    await log.step('Kompass: provider strip + capability chips + Stufe-1 cards (character, vitals, map, title, party, quests, inventory, account, health)', async () => {
      await navTo(page, 'live');
      await page.waitForSelector('.live-provider-strip.is-bridge', { timeout: 8000 });
      const badge = (await page.locator('.page-actions .badge').first().innerText()).trim();
      assert.equal(badge, 'Eigene API · ReforgedBridge');
      const strip = (await page.locator('.live-provider-strip.is-bridge').innerText()).replace(/\s+/g, ' ');
      assert.match(strip, new RegExp(`ReforgedBridge verbunden unter http://127\\.0\\.0\\.1:${mock.info.port}`));
      for (const chip of [`Port ${mock.info.port}`, 'Bridge v1.0.0', 'GWCA v4.13.1', `PID ${mock.pid}`]) {
        assert.ok(strip.includes(chip), `provider strip missing "${chip}": ${strip.slice(0, 200)}`);
      }
      const capChips = (await page.locator('.live-provider-caps .cap-chip').allInnerTexts()).map((s) => s.trim());
      assert.equal(capChips.length, 13, `expected 13 capability chips, got ${capChips.length}: ${capChips.join(', ')}`);
      for (const label of EXPECTED_CAP_LABELS) assert.ok(capChips.includes(label), `capability chip "${label}" missing (${capChips.join(', ')})`);
      assert.match(strip, /Fähigkeiten/i); // eyebrow is CSS-uppercased (innerText → "FÄHIGKEITEN")

      // Stufe 1 — character
      const charCard = page.locator('.lc-char');
      assert.equal((await charCard.locator('.char-name').innerText()).trim(), 'Mock Hero');
      const charSub = (await charCard.locator('.char-sub').innerText()).trim();
      assert.match(charSub, /Lv\. 20/);
      const charBadges = (await charCard.locator('.char-badges').innerText()).replace(/\s+/g, ' ');
      assert.match(charBadges, /Prophecies/);
      const charMeta = (await charCard.locator('.char-meta').innerText()).replace(/\s+/g, ' ');
      assert.match(charMeta, /Mock Account/);
      assert.match(charMeta, /hero@example\.com/);
      assert.match(charMeta, /11111111-1111-4111-8111-111111111111/);
      const others = (await charCard.locator('.char-switch li .char-switch-name').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(others, ['Mesmer Alt', 'Pvp Test']);

      // Stufe 1 — vitals
      const vitals = page.locator('.lc-vitals');
      const vitalBlocks = await vitals.locator('.vital-big').allInnerTexts();
      assert.match(vitalBlocks[0].replace(/\s+/g, ' '), /Leben.*\/ 600/);
      assert.match(vitalBlocks[1].replace(/\s+/g, ' '), /Energie.*\/ 42/);
      const vitalsMeta = (await vitals.locator('.vitals-meta').innerText()).replace(/\s+/g, ' ');
      assert.match(vitalsMeta, /Level\s*20/);
      assert.match(vitalsMeta, /123[.,]456/);

      // Stufe 1 — map / instance
      const mapCard = page.locator('.lc-map');
      assert.equal((await mapCard.locator('.map-region').innerText()).trim(), 'Kryta');
      assert.equal((await mapCard.locator('.map-id-chip').innerText()).trim(), '#140');
      const mapText = (await mapCard.innerText()).replace(/\s+/g, ' ');
      for (const part of ['Explorable', 'Normal', 'Bezirk 2', 'America', '5 / 10', 'Prophecies', 'Tyria', 'English']) {
        assert.ok(mapText.includes(part), `map card missing "${part}": ${mapText.slice(0, 240)}`);
      }

      // Stufe 1 — title
      const titleCard = page.locator('.lc-title');
      assert.equal((await titleCard.locator('.title-name').innerText()).trim(), 'Titel #7');
      assert.match((await titleCard.locator('.title-tier-value').innerText()).replace(/\s+/g, ' '), /2\s*\/\s*5/);
      assert.match((await titleCard.locator('.badge').first().innerText()).trim(), /Prozentbasiert/);
      assert.match((await titleCard.locator('.title-points').innerText()).replace(/\s+/g, ' '), /100/);

      // Stufe 1 — currencies
      const cur = page.locator('.lc-currency');
      assert.equal(await cur.locator('.currency-tile').count(), 4);
      assert.match((await cur.innerText()).replace(/\s+/g, ' '), /1\.000\s*\/\s*10\.000/);

      // Stufe 1 — party
      const party = page.locator('.lc-party');
      assert.equal(await party.locator('.party-row').count(), 3);
      const partyText = (await party.innerText()).replace(/\s+/g, ' ');
      assert.match(partyText, /Held 0/);
      assert.match(partyText, /Held 1/);
      assert.match(partyText, /Held 2/);
      assert.match(partyText, /3 Helden in der Gruppe/);
      // P3-2 fixed: hero 0 "Undefined" is localized to "Unbekannt" (was raw English "Undefined"); no English leak at all
      assert.equal((await party.locator('.party-row').first().locator('.badge').innerText()).trim(), 'Unbekannt', 'Held 0 behavior must read "Unbekannt"');
      assert.doesNotMatch(partyText, /Undefined/i, 'party card must not leak raw "Undefined"');

      // Stufe 1 — quest log
      const quest = page.locator('.lc-quest');
      assert.equal(await quest.locator('.quest-row').count(), 2);
      assert.match((await quest.innerText()).replace(/\s+/g, ' '), /Aktiv #42/);

      // Stufe 1 — inventory summary (2 bags / 3 items) + named items from the mock bridge
      const inv = page.locator('.lc-inventory');
      assert.equal(await inv.locator('.bag-row').count(), 2);
      const invText = (await inv.innerText()).replace(/\s+/g, ' ');
      assert.match(invText, /2 Taschen/);
      assert.match(invText, /3 Items/);
      assert.match(invText, /Inventory\s*2/);
      assert.match(invText, /Belt\s*1/);
      const invUsers = inv.locator('.inv-item-row');
      assert.equal(await invUsers.count(), 3, 'inventory card must list the 3 named mock items');
      const invNamed = await invUsers.evaluateAll((els) =>
        els.map((e) => ({
          name: e.querySelector('.inv-item-name')?.textContent?.trim() ?? '',
          qty: e.querySelector('.inv-item-qty')?.textContent?.trim() ?? '',
          title: e.getAttribute('title') ?? '',
        })),
      );
      assert.deepEqual(invNamed.map((i) => i.name), ['Mock Sword', 'Mock Dye', 'Mock Tonic'], 'named inventory items (order + names) from mock /inventory');
      assert.deepEqual(invNamed.map((i) => i.qty), ['×1', '×3', '×2'], 'inventory item quantities');
      assert.deepEqual(invNamed.map((i) => i.title), ['Mock Sword ×1', 'Mock Dye ×3', 'Mock Tonic ×2']);
      assert.equal((await inv.locator('.inv-items-head .eyebrow').innerText()).trim().toLowerCase(), 'gegenstände');
      assert.equal((await inv.locator('.inv-items-count').innerText()).trim(), '3');
      assert.equal(await inv.locator('.inv-items-toggle').count(), 0, '3 named items fit the preview (no "Alle anzeigen" toggle)');
      const snapWithItems = await rpc(page, 'bridge:getSnapshot');
      assert.deepEqual(
        snapWithItems.inventoryItems,
        [
          { name: 'Mock Sword', quantity: 1 },
          { name: 'Mock Dye', quantity: 3 },
          { name: 'Mock Tonic', quantity: 2 },
        ],
        'BridgeSnapshot.inventoryItems must expose the named mock items',
      );

      // Stufe 1 — account + bridge health
      const account = page.locator('.lc-account');
      assert.equal(await account.locator('.account-stat').count(), 7);
      assert.match((await account.innerText()).replace(/\s+/g, ' '), /Erfolge und PvP-Werte deines Kontos/);
      const health = page.locator('.lc-health');
      assert.equal(await health.locator('.health-row').count(), 5);
      const healthText = (await health.innerText()).replace(/\s+/g, ' ');
      assert.match(healthText, /Verbunden/);
      assert.match(healthText, /GWCA-Bibliothek/);
      assert.match(healthText, /Version 4\.13\.1/);
      assert.match(healthText, /Stufe 1.*6 \/ 6/);
      assert.match(healthText, /Stufe 2.*7 \/ 7/);
      // P3-4 fixed: localized capability labels, wrapped (is-wrap) instead of truncated, no raw English ids
      assert.match(healthText, /Status · Charakterwahl · Builds · Party · Inventar · Aktionen/, 'tier 1 caps must be localized');
      assert.match(healthText, /Entities · Ziel · Skillleiste · Ereignisse · Chat · Gilde & Freunde · Metriken/, 'tier 2 caps must be localized');
      // the capability rows use the wrapping class (the 3 short bridge/version rows keep their truncate class but never overflow)
      assert.equal(await health.locator('.health-desc.is-wrap').count(), 2, 'two wrapped capability rows expected');
      const tierDescs = await health.locator('.health-row').filter({ hasText: /Stufe [12]/ }).locator('.health-desc').evaluateAll((els) => els.map((e) => ({ cls: e.className, sw: e.scrollWidth, cw: e.clientWidth })));
      assert.equal(tierDescs.length, 2, 'tier 1 + tier 2 health rows expected');
      for (const d of tierDescs) {
        assert.match(d.cls, /is-wrap/, `capability row must wrap (P3-4): ${JSON.stringify(d)}`);
        assert.doesNotMatch(d.cls, /\btruncate\b/, `capability row must not use truncate (P3-4): ${JSON.stringify(d)}`);
        assert.ok(d.sw <= d.cw + 1, `wrapped capability row must not overflow (P3-4): ${JSON.stringify(d)}`);
      }
      assert.doesNotMatch(healthText, /character-select|skillbar · events/, 'raw English capability ids must not be shown');

      return `badge "${badge}"; strip chips + 13 capability chips (incl. Chat); Char "Mock Hero" (Lv. 20, Prophecies, 2 alts); Vitals /600 & /42; Map Kryta #140; Titel #7 2/5; Party 3 (Held 0 "Unbekannt"); Quests 2; Inventar 2 Taschen/3 Items + named [${invNamed.map((i) => `${i.name}${i.qty}`).join(', ')}]; Konto 7 Werte; Health 5 Zeilen (6/6, 7/7, lokalisierte Wrap-Caps)`;
    });

    await log.step('Kompass Stufe-2 cards: In der Nähe (8 entities, target highlight, filters/search), Skillleiste (8 slots + cooldowns), Ereignis-Feed, Chat (read-only), Gilde & Freunde, Metriken', async () => {
      await page.waitForFunction(() => document.querySelectorAll('.skillbar-slot').length === 8 && document.querySelectorAll('.nearby-row').length > 0, null, { timeout: 8000 });
      // Section header
      const sectionTitle = (await page.locator('.live-section-title').innerText()).replace(/\s+/g, ' ');
      assert.match(sectionTitle, /Live aus dem Spiel/i); // eyebrow is CSS-uppercased
      assert.match(sectionTitle, /ReforgedBridge · Stufe 2/);

      // a) Nearby
      const nearby = page.locator('.lc-nearby');
      await until(async () => (await nearby.locator('.nearby-row').count()) === 8, { timeout: 8000, label: '8 nearby rows in 1500 m' });
      const nearbyHeadText = (await nearby.innerText()).replace(/\s+/g, ' ');
      assert.match(nearbyHeadText, /8 im Umkreis von 1\.500 m/, `nearby subtitle missing: ${nearbyHeadText.slice(0, 160)}`);
      const target = nearby.locator('.nearby-row.is-target');
      assert.equal(await target.count(), 1, 'exactly one target row must be highlighted');
      assert.equal((await target.locator('.nearby-target-tag').innerText()).trim(), 'Ziel');
      const targetName = (await target.locator('.nearby-name').innerText()).trim();
      assert.ok(['Charr Axe Fiend', 'Charr Hunter'].includes(targetName), `unexpected target row: ${targetName}`);
      // v1.1.1: unnamed entity (gadget #9, name null) renders the localized „(Name nicht lesbar)“ placeholder + #id secondary chip
      const placeholderRow = nearby.locator('.nearby-row').filter({ hasText: '#9' }).first();
      assert.equal((await placeholderRow.locator('.nearby-name').innerText()).trim(), '(Name nicht lesbar)', 'unnamed entity must render the unreadable-name placeholder');
      assert.match((await placeholderRow.locator('.nearby-name').getAttribute('class')) ?? '', /\bis-placeholder\b/, 'placeholder name should carry is-placeholder');
      assert.equal((await placeholderRow.locator('.nearby-id').innerText()).trim(), '#9');
      // type chips with counts (filters: all, player, ally, enemy, npc, item)
      const chips = (await nearby.locator('.nearby-chip').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim());
      const chipMap = Object.fromEntries(chips.map((c) => [c.replace(/\s*\d+$/, '').trim(), Number((c.match(/(\d+)$/) || [])[1])]));
      assert.equal(chipMap.Alle, 8, `chip counts: ${chips.join(' | ')}`);
      assert.equal(chipMap.Spieler, 1);
      assert.equal(chipMap.Verbündete, 1);
      assert.equal(chipMap.Gegner, 3);
      assert.equal(chipMap.NPCs, 1);
      assert.equal(chipMap.Items, 1);
      // effects chips present (mock attaches effects to entities 2 & 3) + remaining time chips ("2,3 s")
      assert.ok((await nearby.locator('.effect-chip').count()) >= 1, 'expected effect chips in nearby rows');
      const effectTimes = (await nearby.locator('.effect-chip-time').allInnerTexts()).map((s) => s.trim());
      assert.ok(effectTimes.length >= 2, `expected remaining-time chips for mock effects on entities 2 & 3, got ${effectTimes.length}: ${effectTimes.join(' | ')}`);
      for (const tm of effectTimes) assert.match(tm, /^\d+(?:,\d)? s$/, `effect remaining time format (de): "${tm}"`);
      const effectTitles = await nearby.locator('.effect-chip').evaluateAll((els) => els.map((e) => e.getAttribute('title') ?? ''));
      for (const title of effectTitles) assert.match(title, /^.+ · \d+(?:,\d)? s$/, `effect chip tooltip should include remaining time: "${title}"`);
      // filter → Gegner (3 rows), search narrows to 1, no-match empty state + reset
      await nearby.locator('.nearby-chip').filter({ hasText: /Gegner/ }).click();
      await sleep(300);
      assert.equal(await nearby.locator('.nearby-row').count(), 3, 'Gegner filter should show 3 enemies');
      assert.equal(await nearby.locator('.nearby-row.ent-enemy').count(), 3);
      const search = nearby.locator('.nearby-toolbar input').first();
      await search.fill('Hunter');
      await sleep(300);
      assert.equal(await nearby.locator('.nearby-row').count(), 1, 'search "Hunter" within Gegner should show 1 row');
      assert.match((await nearby.locator('.nearby-name').first().innerText()).trim(), /Charr Hunter/);
      await search.fill('zzzz');
      await sleep(300);
      assert.equal(await nearby.locator('.nearby-row').count(), 0);
      assert.match((await nearby.locator('.empty-title').innerText()).trim(), /Keine Treffer/);
      await nearby.locator('button').filter({ hasText: 'Filter zurücksetzen' }).click();
      await sleep(300);
      assert.equal(await nearby.locator('.nearby-row').count(), 8, 'reset should restore all 8 rows');
      assert.equal(await search.inputValue(), '');

      // b) Skillbar
      const skillbar = page.locator('.lc-skillbar');
      assert.equal(await skillbar.locator('.skillbar-slot').count(), 8);
      assert.equal(await skillbar.locator('.skillbar-slot.is-empty').count(), 0);
      assert.ok((await skillbar.locator('.skillbar-slot.is-cooling').count()) >= 1, 'expected at least one cooling skill slot');
      assert.match((await skillbar.innerText()).replace(/\s+/g, ' '), /8 Slots · Abklingzeiten live/);
      const slotLabels = await skillbar.locator('.skillbar-slot').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') || ''));
      for (let i = 0; i < 8; i++) assert.match(slotLabels[i], new RegExp(`^Slot ${i + 1}: `), `slot ${i + 1} aria-label: ${slotLabels[i]}`);

      // c) Events feed
      const evCard = page.locator('.lc-events');
      await until(async () => (await evCard.locator('.event-feed-row').count()) >= 3, { timeout: 8000, label: 'event feed rows' });
      const evTexts = (await evCard.locator('.event-feed-text').allInnerTexts()).map((s) => s.trim());
      assert.ok(evTexts.some((t) => /Ziel gewechselt|gewirkt|Spieler gestorben|Spieler wiederbelebt|Levelaufstieg/.test(t)), `no localized event text found: ${evTexts.slice(0, 5).join(' | ')}`);
      assert.match(evTexts.join(' | '), /Ziel gewechselt: Charr (Axe Fiend|Hunter)|auf Charr (Axe Fiend|Hunter) gewirkt|Fertigkeit gewirkt|Skill #\d+ gewirkt/);

      // d) Chat (read-only)
      const chat = page.locator('.lc-chat');
      await until(async () => (await chat.locator('.chat-feed-row').count()) >= 3, { timeout: 8000, label: 'chat rows' });
      assert.equal((await chat.locator('.badge').first().innerText()).replace(/\s+/g, ' ').trim(), 'Nur Lesen');
      assert.equal(await chat.locator('input, textarea, [contenteditable="true"]').count(), 0, 'chat card must be read-only (no input)');
      const chatMsgs = (await chat.locator('.chat-feed-msg').allInnerTexts()).map((s) => s.trim());
      assert.ok(chatMsgs.some((m) => MOCK_CHAT_LINES.includes(m)), `no mock chat line rendered: ${chatMsgs.slice(0, 5).join(' | ')}`);
      const chatChannels = (await chat.locator('.chat-ch-chip').allInnerTexts()).map((s) => s.trim());
      assert.ok(chatChannels.length >= 3 && chatChannels.every((c) => c.length > 0), 'chat channel chips missing');

      // e) Guild & friends
      const social = page.locator('.lc-social');
      assert.match((await social.locator('.social-guild-name').innerText()).trim(), /Reforged Demo/);
      assert.equal((await social.locator('.social-guild-tag').innerText()).trim(), '[RFD]');
      assert.match((await social.innerText()).replace(/\s+/g, ' '), /2 von 3 online/);
      assert.equal(await social.locator('.social-row').count(), 5, '3 guild members + 2 friends');
      assert.equal(await social.locator('.social-row.is-online').count(), 3, '2 members + 1 friend online');
      const socialText = (await social.innerText()).replace(/\s+/g, ' ');
      for (const n of ['Mock Hero', 'Mesmer Alt', 'Guild Leader', 'Friend One', 'Friend Two']) assert.ok(socialText.includes(n), `social list missing ${n}`);

      // f) Metrics
      const metrics = page.locator('.lc-metrics');
      assert.equal(await metrics.locator('.metric-tile').count(), 3);
      const mValues = (await metrics.locator('.metric-value').allInnerTexts()).map((s) => s.trim());
      assert.match(mValues[0], /^\d+ ms$/, `ping value: ${mValues[0]}`);
      assert.match(mValues[1], /^\d+([.,]\d+)? Hz$/, `Hz value: ${mValues[1]}`);
      assert.match(mValues[2], /^\d{2}:\d{2}:\d{2}$/, `uptime value: ${mValues[2]}`);
      const mText = (await metrics.innerText()).replace(/\s+/g, ' ');
      assert.match(mText, /Ping/i); // eyebrow labels are CSS-uppercased in innerText
      assert.match(mText, /Game-Thread/i);
      assert.match(mText, /Uptime/i);
      assert.match(mText, /Bridge-Laufzeit/i);

      return `Nearby 8 rows (Ziel=${targetName}, chips ${chips.join('/')}, filter Gegner→3, search Hunter→1, no-match→reset); Skillleiste 8/8 Slots, ${await skillbar.locator('.skillbar-slot.is-cooling').count()} cooling; Events ${evTexts.length} rows; Chat ${chatMsgs.length} rows read-only; Social 5 rows (3 online) Guild Reforged Demo [RFD]; Metriken ${mValues.join(' / ')}`;
    });

    await log.step('live updates from mock over WebSocket/REST: events + chat increase, HP/tick changes, target highlight alternates (within a few seconds)', async () => {
      const before = await rpc(page, 'bridge:getSnapshot');
      const evBefore = before.events.length;
      const chatBefore = before.chat.length;
      const hpBefore = before.playerState.currentHp;
      const pingBefore = before.metrics.pingMs;
      const evMaxBefore = Math.max(...before.events.map((e) => e.seq));
      const chatMaxBefore = Math.max(...before.chat.map((c) => c.seq));
      // WS pushes: wait for both rings to grow (mock: target every 2.4 s, skill every 1.8 s, chat every 1.6 s, tick 500 ms)
      const after = await until(
        async () => {
          const s = await rpc(page, 'bridge:getSnapshot');
          return s.events.length > evBefore && s.chat.length > chatBefore && s.events.some((e) => e.seq > evMaxBefore) && s.chat.some((c) => c.seq > chatMaxBefore) ? s : null;
        },
        { timeout: 7000, interval: 200, label: 'new event + chat via bridge' },
      );
      assert.ok(after.events.some((e) => ['target_changed', 'skill_used', 'player_died', 'player_respawned', 'level_up'].includes(e.type)));
      const newChat = after.chat.filter((c) => c.seq > chatMaxBefore);
      assert.ok(newChat.length >= 1);
      assert.ok(newChat.some((c) => MOCK_CHAT_LINES.includes(c.message)), `new chat not from mock stream: ${newChat.map((c) => c.message).join(' | ')}`);
      assert.ok(newChat.every((c) => typeof c.sender === 'string' && c.sender.length > 0 && typeof c.timestampMs === 'number'));
      // UI received them: event/chat rows grew or newest row changed
      await until(
        async () => {
          const evRows = await page.locator('.lc-events .event-feed-row').count();
          const chatRows = await page.locator('.lc-chat .chat-feed-row').count();
          return evRows > 0 && chatRows > Math.min(chatBefore, 29);
        },
        { timeout: 6000, interval: 200, label: 'DOM event/chat rows updated' },
      );
      const chatFirst = (await page.locator('.lc-chat .chat-feed-msg').first().innerText()).trim();
      assert.ok(MOCK_CHAT_LINES.includes(chatFirst), `newest chat row not a mock line: ${chatFirst}`);
      // tick: HP changes over time (mock varies HP every 250 ms) and ping varies
      const tickAfter = await until(
        async () => {
          const s = await rpc(page, 'bridge:getSnapshot');
          return s.playerState && s.playerState.currentHp !== hpBefore && s.metrics && s.metrics.pingMs !== pingBefore ? s : null;
        },
        { timeout: 6000, interval: 250, label: 'playerState/metrics tick change' },
      );
      assert.notEqual(tickAfter.playerState.currentHp, hpBefore);
      assert.notEqual(tickAfter.metrics.pingMs, pingBefore);
      // DOM vitals reflect tick (HP number in vitals card changes)
      const hpTextNow = (await page.locator('.lc-vitals .vital-big-num').first().innerText()).replace(/\s+/g, ' ').trim();
      assert.match(hpTextNow, /\/ 600/);
      // target highlight alternates between entity 3 (Charr Axe Fiend) and 4 (Charr Hunter) every ~2.4 s
      const firstTarget = (await page.locator('.lc-nearby .nearby-row.is-target .nearby-name').innerText()).trim();
      const otherTarget = await until(
        async () => {
          const n = (await page.locator('.lc-nearby .nearby-row.is-target .nearby-name').innerText()).trim();
          return n !== firstTarget ? n : null;
        },
        { timeout: 7000, interval: 250, label: 'target highlight alternates' },
      );
      assert.ok(['Charr Axe Fiend', 'Charr Hunter'].includes(otherTarget));
      assert.equal(await page.locator('.lc-nearby .nearby-row.is-target').count(), 1);
      return `events ${evBefore}→${after.events.length} (+${after.events.length - evBefore}), chat ${chatBefore}→${after.chat.length} (+${after.chat.length - chatBefore}), newest chat "${newChat[newChat.length - 1].sender}: ${newChat[newChat.length - 1].message}"; HP ${Math.round(hpBefore)}→${Math.round(tickAfter.playerState.currentHp)}, ping ${pingBefore}→${tickAfter.metrics.pingMs}; target highlight ${firstTarget} → ${otherTarget}`;
    });

    await log.step('sidebar status row "Eigene API / Online" + Dashboard live card shows Eigene API with data', async () => {
      const row = page.locator('aside.sidebar .status-cluster .status-row').nth(1);
      assert.equal((await row.locator('.status-row-label').innerText()).trim(), 'Eigene API');
      assert.equal((await row.locator('.status-row-value').innerText()).trim(), 'Online');
      assert.match((await row.locator('.status-dot-wrap').getAttribute('class')) ?? '', /tone-success/);
      assert.equal(await row.locator('.status-dot').getAttribute('data-shape'), 'online', 'connected API dot should use data-shape="online"');
      assert.equal(await row.getAttribute('title'), 'ReforgedBridge Online');
      await navTo(page, 'dashboard');
      const card = page.locator('.bridge-card');
      await card.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal((await card.locator('#bridge-card-title').innerText()).trim(), 'Eigene API');
      const cardText = (await card.innerText()).replace(/\s+/g, ' ');
      assert.match(cardText, /Verbunden/);
      assert.match(cardText, /Mock Hero/);
      assert.match(cardText, /Kryta/);
      assert.match(cardText, /#140/);
      const extra = (await card.locator('.bridge-extra').innerText()).replace(/\s+/g, ' ');
      assert.match(extra, /\d+ ms/, `dashboard live card ping missing: ${extra}`);
      assert.match(extra, /\d+ Entities/, `dashboard live card entities count missing: ${extra}`);
      assert.match(extra, /\d+([.,]\d+)? Hz/, `dashboard live card Hz missing: ${extra}`);
      assert.equal(await card.locator('.bridge-offline').count(), 0);
      const vitalNums = (await card.locator('.vital-num').allInnerTexts()).map((s) => s.trim());
      // P2-2 fixed: bridge live card shows whole numbers only (no raw float tail) and no horizontal overflow at 1440×900
      assert.equal(vitalNums.length, 2, `expected HP + energy vital values, got ${vitalNums.join(' | ')}`);
      for (const v of vitalNums) {
        assert.match(v, /^\d+\/\d+$/, `dashboard vitals must be whole numbers "cur/max" (P2-2), got "${v}"`);
        assert.doesNotMatch(v, /[.,]\d/, `dashboard vitals must not contain fractional digits (P2-2), got "${v}"`);
      }
      const overflow = await page.evaluate(() => {
        const m = document.querySelector('.app-content');
        return m ? m.scrollWidth - m.clientWidth : 0;
      });
      assert.equal(overflow, 0, `dashboard live card must not overflow horizontally at 1440×900 (P2-2), overflowX=${overflow}px`);
      const vitalBox = await card.locator('.vital-num').evaluateAll((els) => els.map((el) => ({ text: el.textContent, sw: el.scrollWidth, cw: el.clientWidth, right: Math.round(el.getBoundingClientRect().right) })));
      for (const b of vitalBox) assert.ok(b.sw <= b.cw + 1, `vital value must fit its box (P2-2): ${JSON.stringify(b)}`);
      return `sidebar "Eigene API / Online" tone-success; dashboard "#bridge-card-title"=Eigene API, Mock Hero · Kryta #140, extras "${extra}", vitals ${vitalNums.join(' | ')} (whole numbers, overflowX=0)`;
    });

    // ───────────────────────── Screenshots (dark 1440×900) ─────────────────────────
    await log.step('release v1.1.1 shot: Kompass bridge connected DE + EN into docs/screenshots/v1.1.0/{de,en}/10-kompass-bridge-dark-1440x900.png (sidebar language dropdown)', async () => {
      await resizeMain(ctx, 1440, 900);
      const langSel = page.locator('aside.sidebar select[data-testid="sidebar-language"]');
      assert.equal(await langSel.count(), 1, 'sidebar language dropdown missing in bridge flow');
      await rpc(page, 'config:update', { theme: { mode: 'dark', accent: 'gold' } });
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark' && document.documentElement.dataset.accent === 'gold', null, { timeout: 5000 });
      const captureBridgeRelease = async (locale) => {
        await clearToasts(page);
        await scrollTop(page);
        await sleep(650);
        const info = await inspectView(page);
        assert.equal(info.fatal, false, `${locale} bridge release shot: fatal screen`);
        assert.equal(info.overflowX, 0, `${locale} bridge release shot: overflowX=${info.overflowX}`);
        assert.equal(info.offscreen.length, 0, `${locale} bridge release shot: offscreen=${JSON.stringify(info.offscreen.slice(0, 3))}`);
        assert.equal(await langSel.isVisible(), true, 'sidebar language dropdown must be visible in release screenshot');
        assert.equal(await page.evaluate(() => document.documentElement.dataset.fontScale), '1', `${locale} bridge release shot: fontScale must be 1.0`);
        const dir = path.join(RELEASE_SHOT_DIR, locale);
        await fsp.mkdir(dir, { recursive: true });
        const file = path.join(dir, '10-kompass-bridge-dark-1440x900.png');
        await saveScreenshot(page, file);
        const size = (await fsp.stat(file)).size;
        assert.ok(size > 5000, `${locale} bridge release screenshot too small (${size} B)`);
        log.note(`release shot ${locale}/10-kompass-bridge-dark-1440x900.png — ${size} bytes, overflowX=0 offscreen=0 clipped=${info.clipped.length}`);
        return { locale, file, size };
      };
      // DE (fresh profile default de → ReforgedBridge connected via mock)
      if ((await page.evaluate(() => document.documentElement.lang)) !== 'de') {
        await langSel.selectOption('de');
        await page.waitForFunction(() => document.documentElement.lang === 'de', null, { timeout: 5000 });
      }
      await navTo(page, 'live');
      await page.waitForSelector('.live-provider-strip.is-bridge', { timeout: 8000 });
      const de = await captureBridgeRelease('de');
      // EN via sidebar dropdown → Compass connected view
      let en = null;
      try {
        await langSel.selectOption('en');
        await page.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 5000 });
        await navTo(page, 'live');
        await page.waitForSelector('.live-provider-strip.is-bridge', { timeout: 8000 });
        en = await captureBridgeRelease('en');
      } finally {
        // restore DE for all following German-text assertions
        await page.locator('aside.sidebar select[data-testid="sidebar-language"]').selectOption('de').catch(() => {});
        await page.waitForFunction(() => document.documentElement.lang === 'de', null, { timeout: 5000 }).catch(() => {});
        await navTo(page, 'live').catch(() => {});
        await page.waitForSelector('.live-provider-strip.is-bridge', { timeout: 8000 }).catch(() => {});
      }
      assert.ok(en, 'EN bridge release shot missing');
      return `DE ${de.size} B + EN ${en.size} B saved to docs/screenshots/v1.1.0/{de,en}/10-kompass-bridge-dark-1440x900.png; locale restored de`;
    });

    // ───────────────────────── Screenshots (dark 1440×900) ─────────────────────────
    await log.step('screenshots dark 1440×900: Kompass top/mid/bottom, Settings Eigene API, Dashboard live card', async () => {
      await resizeMain(ctx, 1440, 900);
      const vp = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
      log.note(`window/resize 1440×900 → renderer viewport ${vp.w}×${vp.h}`);
      const shots = [];
      await navTo(page, 'live');
      await page.waitForSelector('.lc-nearby .nearby-row', { timeout: 8000 });
      await sleep(500);

      await scrollTop(page);
      shots.push(await capture(page, log, '01-kompass-bridge-dark-1440x900-top'));
      // v1.0 Kompass evidence: char-switch buttons, named inventory items, confirm dialog (cancel only)
      const v10Shots = [];
      await page.waitForSelector('.lc-char .char-switch li button', { timeout: 6000 });
      v10Shots.push(await captureV10(page, log, 'kompass-v10-char-switch-dark-1440x900'));
      await scrollToSelector(page, '.lc-inventory');
      await page.waitForSelector('.lc-inventory .inv-item-row', { timeout: 5000 });
      v10Shots.push(await captureV10(page, log, 'kompass-v10-inventory-named-dark-1440x900'));
      await scrollTop(page);
      await openSwitchDialog(page);
      v10Shots.push(await captureV10(page, log, 'kompass-v10-char-switch-confirm-dark-1440x900', { clear: false }));
      await cancelSwitchDialog(page);
      for (const s of v10Shots) {
        assert.equal(s.info.overflowX, 0, `${s.name}: horizontal overflow ${s.info.overflowX}px`);
        assert.equal(s.info.offscreen.length, 0, `${s.name}: offscreen elements ${JSON.stringify(s.info.offscreen)}`);
        assert.equal(s.info.clipped.length, 0, `${s.name}: clipped elements ${JSON.stringify(s.info.clipped)}`);
      }
      await scrollTop(page);
      await scrollToSelector(page, '.lc-skillbar');
      shots.push(await capture(page, log, '02-kompass-bridge-dark-1440x900-mid-skillbar-metrics'));
      await scrollToSelector(page, '.lc-nearby');
      shots.push(await capture(page, log, '03-kompass-bridge-dark-1440x900-mid-entities'));
      await scrollToSelector(page, '.lc-events');
      shots.push(await capture(page, log, '04-kompass-bridge-dark-1440x900-mid-events-chat'));
      await scrollToSelector(page, '.lc-social');
      shots.push(await capture(page, log, '05-kompass-bridge-dark-1440x900-mid-social'));
      await scrollBottom(page);
      shots.push(await capture(page, log, '06-kompass-bridge-dark-1440x900-bottom'));
      await scrollTop(page);
      // P3-4 fixed: wrapped capability rows must no longer clip at 1440×900 (was clipped=2 in every Kompass capture)
      for (const s of shots) {
        assert.equal(s.info.overflowX, 0, `${s.name}: horizontal overflow ${s.info.overflowX}px`);
        assert.equal(s.info.offscreen.length, 0, `${s.name}: offscreen elements ${JSON.stringify(s.info.offscreen)}`);
        assert.equal(s.info.clipped.length, 0, `${s.name}: clipped elements (expected 0 after P3-4 wrap) ${JSON.stringify(s.info.clipped)}`);
      }

      // Settings → Eigene API (dark, defaults)
      await navTo(page, 'settings');
      await settingsSection(page, 'Eigene API');
      await page.waitForSelector('.api-status-grid', { timeout: 5000 });
      await sleep(400);
      shots.push(await capture(page, log, '07-settings-api-dark-1440x900'));
      // The settings reader scrolls inside .app-content (not .settings-content itself): bring the status card into view.
      await scrollToSelector(page, '.api-status-grid', 150);
      await sleep(350);
      shots.push(await capture(page, log, '08-settings-api-dark-1440x900-bottom'));
      await scrollTop(page);
      for (const s of shots.filter((x) => x.name.includes('settings'))) {
        assert.equal(s.info.overflowX, 0, `${s.name}: horizontal overflow ${s.info.overflowX}px`);
        assert.equal(s.info.offscreen.length, 0, `${s.name}: offscreen elements`);
        assert.equal(s.info.clipped.length, 0, `${s.name}: clipped elements ${JSON.stringify(s.info.clipped)}`);
      }

      // Dashboard live card scrolled into view
      await navTo(page, 'dashboard');
      await page.locator('.bridge-card').scrollIntoViewIfNeeded();
      await sleep(700);
      const dashShot = await capture(page, log, '09-dashboard-bridge-dark-1440x900');
      shots.push(dashShot);
      assert.equal(dashShot.info.overflowX, 0, `09-dashboard-bridge-dark: horizontal overflow ${dashShot.info.overflowX}px (P2-2)`);
      await scrollTop(page);
      return `${shots.length + v10Shots.length} screenshots captured (Kompass 6 + v10 3 incl. char-switch buttons, named inventory + confirm dialog, clipped=0; Settings 2, clipped=0; Dashboard 1, overflowX=0)`;
    });

    // ───────────────────────── Light theme 1440×900 ─────────────────────────
    await log.step('screenshots light 1440×900: Kompass top/mid/bottom + Settings Eigene API + Dashboard live card', async () => {
      await navTo(page, 'settings');
      await settingsSection(page, 'Darstellung');
      await page.locator('.segmented[aria-label="Design-Modus"] button').filter({ hasText: 'Hell' }).click();
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 5000 });
      await sleep(400);
      const shots = [];
      await navTo(page, 'settings');
      await settingsSection(page, 'Eigene API');
      await page.waitForSelector('.api-status-grid', { timeout: 5000 });
      await sleep(350);
      shots.push(await capture(page, log, '10-settings-api-light-1440x900'));

      await navTo(page, 'live');
      await page.waitForSelector('.lc-nearby .nearby-row', { timeout: 8000 });
      await scrollTop(page);
      shots.push(await capture(page, log, '11-kompass-bridge-light-1440x900-top'));
      // v1.0 Kompass evidence in light theme (char-switch buttons, named inventory items, confirm dialog)
      const lightV10 = [];
      await page.waitForSelector('.lc-char .char-switch li button', { timeout: 6000 });
      lightV10.push(await captureV10(page, log, 'kompass-v10-char-switch-light-1440x900'));
      await scrollToSelector(page, '.lc-inventory');
      await page.waitForSelector('.lc-inventory .inv-item-row', { timeout: 5000 });
      lightV10.push(await captureV10(page, log, 'kompass-v10-inventory-named-light-1440x900'));
      await scrollTop(page);
      await openSwitchDialog(page);
      lightV10.push(await captureV10(page, log, 'kompass-v10-char-switch-confirm-light-1440x900', { clear: false }));
      await cancelSwitchDialog(page);
      for (const s of lightV10) {
        assert.equal(s.info.overflowX, 0, `${s.name}: horizontal overflow ${s.info.overflowX}px`);
        assert.equal(s.info.offscreen.length, 0, `${s.name}: offscreen elements ${JSON.stringify(s.info.offscreen)}`);
        assert.equal(s.info.clipped.length, 0, `${s.name}: clipped elements ${JSON.stringify(s.info.clipped)}`);
      }
      await scrollToSelector(page, '.lc-skillbar');
      shots.push(await capture(page, log, '12-kompass-bridge-light-1440x900-mid-skillbar-metrics'));
      await scrollToSelector(page, '.lc-events');
      shots.push(await capture(page, log, '13-kompass-bridge-light-1440x900-mid-events-chat'));
      await scrollToSelector(page, '.lc-social');
      shots.push(await capture(page, log, '14-kompass-bridge-light-1440x900-bottom-social'));

      await navTo(page, 'dashboard');
      await page.locator('.bridge-card').scrollIntoViewIfNeeded();
      await sleep(700);
      shots.push(await capture(page, log, '15-dashboard-bridge-light-1440x900'));
      await scrollTop(page);
      for (const s of shots) {
        assert.equal(s.info.overflowX, 0, `${s.name}: horizontal overflow ${s.info.overflowX}px`);
        if (s.name.includes('kompass') || s.name.includes('settings')) {
          assert.equal(s.info.offscreen.length, 0, `${s.name}: offscreen elements`);
          assert.equal(s.info.clipped.length, 0, `${s.name}: clipped elements ${JSON.stringify(s.info.clipped)}`);
        }
      }

      // back to dark/gold defaults
      await navTo(page, 'settings');
      await settingsSection(page, 'Darstellung');
      await page.locator('.segmented[aria-label="Design-Modus"] button').filter({ hasText: 'Dunkel' }).click();
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, { timeout: 5000 });
      await sleep(300);
      return `${shots.length + lightV10.length} light screenshots captured (all overflowX=0; Kompass/Settings/v10 clipped=0 incl. confirm dialog); theme restored to dark`;
    });

    // ───────────────────────── 1280×800 dark ─────────────────────────
    await log.step('screenshots dark 1280×800: Kompass top/mid/bottom (overflow/clipping sweep logged)', async () => {
      await resizeMain(ctx, 1280, 800);
      const vp = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
      log.note(`resize 1280×800 → renderer viewport ${vp.w}×${vp.h}`);
      await navTo(page, 'live');
      await page.waitForSelector('.lc-nearby .nearby-row', { timeout: 8000 });
      await sleep(500);
      const shots = [];
      await scrollTop(page);
      shots.push(await capture(page, log, '16-kompass-bridge-dark-1280x800-top'));
      // v1.0 Kompass evidence at 1280×800 (char-switch buttons, named inventory items, confirm dialog)
      const v10Small = [];
      await page.waitForSelector('.lc-char .char-switch li button', { timeout: 6000 });
      v10Small.push(await captureV10(page, log, 'kompass-v10-char-switch-dark-1280x800'));
      await scrollToSelector(page, '.lc-inventory');
      await page.waitForSelector('.lc-inventory .inv-item-row', { timeout: 5000 });
      v10Small.push(await captureV10(page, log, 'kompass-v10-inventory-named-dark-1280x800'));
      await scrollTop(page);
      await openSwitchDialog(page);
      v10Small.push(await captureV10(page, log, 'kompass-v10-char-switch-confirm-dark-1280x800', { clear: false }));
      await cancelSwitchDialog(page);
      for (const s of v10Small) {
        assert.equal(s.info.overflowX, 0, `${s.name}: horizontal overflow ${s.info.overflowX}px`);
        assert.equal(s.info.offscreen.length, 0, `${s.name}: offscreen elements ${JSON.stringify(s.info.offscreen)}`);
        assert.equal(s.info.clipped.length, 0, `${s.name}: clipped elements ${JSON.stringify(s.info.clipped)}`);
      }
      await scrollToSelector(page, '.lc-events');
      shots.push(await capture(page, log, '17-kompass-bridge-dark-1280x800-mid-events-chat'));
      await scrollToSelector(page, '.lc-social');
      shots.push(await capture(page, log, '18-kompass-bridge-dark-1280x800-mid-social'));
      await scrollBottom(page);
      shots.push(await capture(page, log, '19-kompass-bridge-dark-1280x800-bottom'));
      for (const s of shots) {
        assert.equal(s.info.overflowX, 0, `${s.name}: horizontal overflow ${s.info.overflowX}px`);
        assert.equal(s.info.offscreen.length, 0, `${s.name}: offscreen elements`);
        assert.equal(s.info.clipped.length, 0, `${s.name}: clipped elements ${JSON.stringify(s.info.clipped)}`);
      }
      // settings Eigene API at 1280 (layout sweep only, no screenshot index entry)
      await navTo(page, 'settings');
      await settingsSection(page, 'Eigene API');
      await sleep(350);
      const info = await inspectView(page);
      log.note(`1280×800 settings/Eigene API: overflowX=${info.overflowX} offscreen=${info.offscreen.length} clipped=${info.clipped.length}`);
      assert.equal(info.overflowX, 0, '1280×800 settings/Eigene API overflowX must be 0');
      assert.equal(info.offscreen.length, 0, `1280×800 settings/Eigene API offscreen: ${JSON.stringify(info.offscreen)}`);
      assert.equal(info.clipped.length, 0, `1280×800 settings/Eigene API clipped: ${JSON.stringify(info.clipped)}`);
      await resizeMain(ctx, 1440, 900);
      return `${shots.length + v10Small.length} screenshots captured at 1280×800 (overflowX=0, clipped=0, offscreen=0; incl. 3 v10 Kompass shots; settings/Eigene API clean); viewport restored 1440×900`;
    });

    // ── Builds: import/save valid build + "Im Spiel anwenden" via bridge ──
    await log.step('Builds: "Im Spiel anwenden" is provider-aware (ReforgedBridge) and applies via mock POST → success toast', async () => {
      await navTo(page, 'builds');
      await page.waitForSelector('.builds-view', { timeout: 5000 });
      const headerBadge = (await page.locator('.page-actions .badge').first().innerText()).trim();
      assert.equal(headerBadge, 'ReforgedBridge verbunden');
      const buildsSubtitle = (await page.locator('.page-sub').first().innerText().catch(() => '')).trim();
      // v1.1.1: Builds is bridge-only; subtitle names ReforgedBridge and never the removed provider
      assert.equal(buildsSubtitle, 'Skill-Templates erstellen, Attribute punktgenau verteilen und Builds direkt an ReforgedBridge senden.');
      assert.doesNotMatch(buildsSubtitle, REMOVED_PROVIDER_RE, 'Builds subtitle must not mention the removed provider');
      await page.locator('#empty-import-code').fill(REF_CODE);
      await page.locator('.editor-empty-import button').filter({ hasText: 'Übernehmen' }).click();
      await page.locator('.editor-name').waitFor({ state: 'visible', timeout: 5000 });
      await page.locator('.editor-name').fill('QA Bridge Build');
      await sleep(300);
      await page.locator('.editor-actions button').filter({ hasText: 'Speichern' }).click();
      await page.locator('.library-item .library-item-name').filter({ hasText: 'QA Bridge Build' }).waitFor({ state: 'visible', timeout: 6000 });
      const applyBtn = page.locator('.editor-actions button').filter({ hasText: 'Im Spiel anwenden' });
      assert.equal(await applyBtn.count(), 1);
      const applyTitle = await applyBtn.evaluate((el) => el.parentElement?.getAttribute('title') ?? '');
      assert.match(applyTitle, /ReforgedBridge/, `apply button hint should mention ReforgedBridge, got "${applyTitle}"`);
      assert.equal(await applyBtn.isDisabled(), false, 'Im Spiel anwenden should be enabled while ReforgedBridge is connected');
      await applyBtn.click();
      const toast = page.locator('.toast.toast-success').filter({ hasText: 'Build im Spiel angewendet' });
      await toast.first().waitFor({ state: 'visible', timeout: 6000 });
      const toastText = (await toast.first().innerText()).replace(/\s+/g, ' ');
      assert.match(toastText, /QA Bridge Build/);
      await sleep(200);
      await shot(page, '20-builds-apply-success-dark-1440x900', BRIDGE_SHOT_DIR);
      log.note('shot 20-builds-apply-success-dark-1440x900.png — Builds editor with success toast "Build im Spiel angewendet · QA Bridge Build"');
      // RPC-level checks against the mock action endpoints (same path the UI uses)
      const okRes = await rpc(page, 'bridge:applyBuild', { code: REF_CODE });
      assert.deepEqual(okRes, { ok: true }, `bridge:applyBuild expected {ok:true} from mock 200, got ${JSON.stringify(okRes)}`);
      const badRes = await rpc(page, 'bridge:applyBuild', { code: '' });
      assert.equal(badRes.ok, false, 'empty template code must be rejected');
      assert.match(String(badRes.error ?? ''), /Invalid build template code/i);
      await clearToasts(page);
      return `badge "${headerBadge}"; hint "${applyTitle.slice(0, 70)}…"; click → toast "${toastText}"; RPC applyBuild {ok:true} (mock POST /player/build 200); empty code rejected (${badRes.error})`;
    });

    // ── Character roster on Kompass (bridge offers "Wechseln" buttons → confirm dialog → game:restartWithCharacter; NEVER confirmed in E2E) ──
    await log.step('Kompass bridge roster: "Weitere Charaktere" with "Wechseln" buttons → confirm dialog (restart warning + login hint, autoLogin off) → Cancel leaves game stopped / no switch / no toast; invalid restartWithCharacter names rejected; bridge:setCharacter RPC known 200 / unknown 404 / empty rejected', async () => {
      await navTo(page, 'live');
      await page.waitForSelector('.lc-char .char-switch li', { timeout: 6000 });
      const roster = page.locator('.lc-char .char-switch');
      assert.equal((await roster.locator('.eyebrow').innerText()).trim(), 'WEITERE CHARAKTERE');
      const names = (await roster.locator('li .char-switch-name').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(names, ['Mesmer Alt', 'Pvp Test']);
      const switchButtons = roster.locator('li button');
      assert.equal(await switchButtons.count(), 2, 'each non-current bridge character must offer a "Wechseln" button');
      assert.deepEqual((await switchButtons.allInnerTexts()).map((s) => s.trim()), ['Wechseln', 'Wechseln']);
      assert.deepEqual(await switchButtons.evaluateAll((els) => els.map((e) => e.getAttribute('aria-label'))), ['Wechseln – Mesmer Alt', 'Wechseln – Pvp Test']);
      assert.equal(await switchButtons.evaluateAll((els) => els.every((e) => !e.disabled)), true, 'all Wechseln buttons enabled');
      const hint = (await roster.locator('.char-switch-hint').innerText()).replace(/\s+/g, ' ').trim();
      assert.equal(hint, 'Beendet ein laufendes Spiel und startet es mit dem gewählten Charakter neu.');
      assert.doesNotMatch(hint, /im Spiel vornehmen/, 'old info-only hint must be replaced by the launcher-switch hint');

      // Preconditions: fresh profile → auto-login off; no game running.
      assert.equal(readConfig(userData).game.autoLogin, false, 'fresh profile must default to autoLogin=false');
      const gameBefore = await rpc(page, 'game:getStatus');
      assert.equal(gameBefore.state, 'stopped', 'no game may run before the character-switch check');
      assert.equal(gameBefore.pid, null);
      assert.equal((await rpc(page, 'bridge:getSnapshot')).currentCharacter?.name, 'Mock Hero');

      const dialog = page.locator('.modal[role="dialog"]');
      const openSwitchDialog = async (label) => {
        await roster.locator(`button[aria-label="${label}"]`).click();
        await page.locator('#confirm-dialog-title').waitFor({ state: 'visible', timeout: 4000 });
        await sleep(200);
      };
      const cancelDialog = async () => {
        await dialog.locator('.confirm-actions button').filter({ hasText: 'Abbrechen' }).click();
        await dialog.waitFor({ state: 'detached', timeout: 4000 });
        await sleep(500);
      };

      // 1) Mesmer Alt → confirm dialog content (restart warning + autoLogin-off hint) → CANCEL (confirm would launch the real Gw.exe).
      await openSwitchDialog('Wechseln – Mesmer Alt');
      assert.equal((await page.locator('#confirm-dialog-title').innerText()).trim(), 'Charakter wechseln?');
      assert.equal((await dialog.locator('.confirm-text').innerText()).replace(/\s+/g, ' ').trim(), 'Spiel wird beendet und mit Mesmer Alt neu gestartet. Nicht gespeicherten Fortschritt beachten.');
      const note = dialog.locator('.confirm-note');
      assert.equal(await note.count(), 1, 'autoLogin=false must add the login hint to the confirm dialog');
      assert.equal((await note.innerText()).replace(/\s+/g, ' ').trim(), 'Auto-Login ist ausgeschaltet – die Anmeldung ist eventuell manuell nötig.');
      const confirmBtns = dialog.locator('.confirm-actions button');
      assert.equal(await confirmBtns.count(), 2);
      assert.equal((await confirmBtns.first().innerText()).trim(), 'Abbrechen');
      assert.equal((await confirmBtns.last().innerText()).trim(), 'Wechseln & neu starten');
      assert.equal(await confirmBtns.last().isDisabled(), false);
      await cancelDialog();
      const gameAfterCancel = await rpc(page, 'game:getStatus');
      assert.equal(gameAfterCancel.state, 'stopped', 'Cancel must not start the game');
      assert.equal(gameAfterCancel.pid, null, 'Cancel must not spawn a game process');
      assert.equal(gameAfterCancel.autoRestarts, 0);
      const snapAfterCancel = await rpc(page, 'bridge:getSnapshot');
      assert.equal(snapAfterCancel.currentCharacter?.name, 'Mock Hero', 'Cancel must not switch the bridge character');
      assert.equal(snapAfterCancel.login?.characterName, 'Mock Hero');
      assert.equal((await page.locator('.lc-char .char-name').innerText()).trim(), 'Mock Hero');
      assert.equal(await page.locator('.toast-viewport .toast').count(), 0, 'Cancel must not emit a toast');
      assert.equal(await roster.locator('button .spin, button.spin').count(), 0, 'no busy spinner after cancel');
      assert.equal(await roster.locator('li button:disabled').count(), 0, 'all Wechseln buttons enabled again after cancel');

      // 2) Pvp Test → same dialog flow with its own name → CANCEL again.
      await openSwitchDialog('Wechseln – Pvp Test');
      assert.equal((await page.locator('#confirm-dialog-title').innerText()).trim(), 'Charakter wechseln?');
      assert.equal((await dialog.locator('.confirm-text').innerText()).replace(/\s+/g, ' ').trim(), 'Spiel wird beendet und mit Pvp Test neu gestartet. Nicht gespeicherten Fortschritt beachten.');
      await cancelDialog();
      assert.equal((await rpc(page, 'game:getStatus')).state, 'stopped', 'Cancel (Pvp Test) must not start the game');
      assert.equal((await rpc(page, 'bridge:getSnapshot')).currentCharacter?.name, 'Mock Hero');
      assert.equal(await page.locator('.toast-viewport .toast').count(), 0);

      // 3) game:restartWithCharacter input validation only (invalid names are rejected before any stop/launch) — no valid name is ever sent.
      for (const [label, arg] of [
        ['empty', { characterName: '' }],
        ['whitespace', { characterName: '   ' }],
        ['too long (65 chars)', { characterName: 'A'.repeat(65) }],
        ['control char', { characterName: 'Bad\u0001Name' }],
        ['missing field', {}],
      ]) {
        const res = await rpc(page, 'game:restartWithCharacter', arg);
        assert.deepEqual(res, { ok: false, error: 'Invalid character name' }, `restartWithCharacter ${label} must be rejected: ${JSON.stringify(res)}`);
      }
      const gameAfterInvalid = await rpc(page, 'game:getStatus');
      assert.equal(gameAfterInvalid.state, 'stopped', 'rejected restartWithCharacter calls must not launch');
      assert.equal(gameAfterInvalid.pid, null);
      assert.equal(await page.locator('.fatal-screen').count(), 0);

      // 4) Protocol path against the mock (POST /character-select/{id}) — the UI switch uses game:restartWithCharacter instead.
      const ok = await rpc(page, 'bridge:setCharacter', { identifier: '22222222-2222-4222-8222-222222222222' });
      assert.deepEqual(ok, { ok: true }, `bridge:setCharacter known id expected {ok:true} from mock 200, got ${JSON.stringify(ok)}`);
      await until(
        async () => {
          const s = await rpc(page, 'bridge:getSnapshot');
          return s.currentCharacter?.name === 'Mesmer Alt' && s.login?.characterName === 'Mesmer Alt' ? s : null;
        },
        { timeout: 12000, interval: 250, label: 'mock character switched to Mesmer Alt (slow poll)' },
      );
      await page.waitForFunction(() => (document.querySelector('.lc-char .char-name')?.textContent ?? '').trim() === 'Mesmer Alt', null, { timeout: 5000 });
      const back = await rpc(page, 'bridge:setCharacter', { identifier: '11111111-1111-4111-8111-111111111111' });
      assert.deepEqual(back, { ok: true }, `bridge:setCharacter back to Mock Hero expected {ok:true}, got ${JSON.stringify(back)}`);
      await until(
        async () => {
          const s = await rpc(page, 'bridge:getSnapshot');
          return s.currentCharacter?.name === 'Mock Hero' ? s : null;
        },
        { timeout: 12000, interval: 250, label: 'mock character switched back to Mock Hero (slow poll)' },
      );
      await page.waitForFunction(() => (document.querySelector('.lc-char .char-name')?.textContent ?? '').trim() === 'Mock Hero', null, { timeout: 5000 });
      // unknown identifier → mock 404 not_found surfaced as structured error; empty id rejected before any request
      const bad = await rpc(page, 'bridge:setCharacter', { identifier: '00000000-0000-4000-8000-000000000000' });
      assert.equal(bad.ok, false);
      assert.match(String(bad.error ?? ''), /404|not_found/, `unexpected error for unknown character: ${JSON.stringify(bad)}`);
      const empty = await rpc(page, 'bridge:setCharacter', { identifier: '' });
      assert.equal(empty.ok, false);
      assert.match(String(empty.error ?? ''), /Invalid character identifier/i);
      assert.equal(await page.locator('.toast.toast-error').count(), 0, 'no error toast from successful known-character RPC calls');
      log.note('bridge Kompass roster offers "Wechseln" buttons → confirm dialog (restart warning + "Auto-Login ist ausgeschaltet …") → Cancel only: game stayed stopped (pid null), no switch RPC side effect, no toast. Confirm button never clicked (would stop/launch the real Gw.exe); game:restartWithCharacter happy path + real restart remain unit-test only.');
      return `roster: "WEITERE CHARAKTERE" [${names.join(', ')}] with 2 "Wechseln" buttons, launcher hint; dialog "Charakter wechseln?" + restart warning + login hint (autoLogin=false); Cancel → game stopped/pid null/char Mock Hero/no toast; restartWithCharacter invalid inputs (5) rejected; bridge:setCharacter RPC known id → {ok:true}, Mock Hero → Mesmer Alt → back; unknown → 404 not_found; empty rejected`;
    });

    // ── Settings → Eigene API ──
    await log.step('Settings → Eigene API: sections/controls render (mode segmented, toggles, poll interval, entity range/max entities, status grid, caps, buttons)', async () => {
      await navTo(page, 'settings');
      const navItems = (await page.locator('.settings-nav .settings-nav-item').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(navItems, ['Darstellung', 'Benachrichtigungen', 'Autostart', 'Eigene API', 'System', 'Updates', 'Daten & Sicherung', 'Über']);
      await settingsSection(page, 'Eigene API');
      const content = page.locator('.settings-content');
      await content.locator('.api-status-grid').waitFor({ state: 'visible', timeout: 5000 });
      const txt = (await content.innerText()).replace(/\s+/g, ' ');
      assert.match(txt, /Eigene API/);
      assert.match(txt, /Live-API-Modus/);
      assert.match(txt, /ReforgedBridge ist aktiv: Live-Daten kommen aus der injizierten Bridge/);
      assert.doesNotMatch(txt, REMOVED_PROVIDER_RE, 'Settings → Eigene API must not mention the removed provider');
      // v1.1.1: bridge-only mode segmented (ReforgedBridge / Aus)
      const seg = page.locator('.segmented[aria-label="Live-API-Modus"]');
      const modes = (await seg.locator('button').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(modes, ['ReforgedBridge', 'Aus']);
      assert.equal(await seg.locator('button', { hasText: 'ReforgedBridge' }).getAttribute('aria-pressed'), 'true');
      // Focus-HUD toggle lives in the own-API mode card (first card) and reads closed
      const hudToggle = content.locator('.card').first().locator('button[role="switch"][aria-label="Fokus-HUD"]');
      assert.equal(await hudToggle.count(), 1, 'Fokus-HUD toggle missing in own-API mode card');
      assert.equal(await hudToggle.getAttribute('aria-checked'), 'false');
      // bridge card + badge
      const bridgeActiveBadge = (await content.locator('.card').nth(1).locator('.badge').first().innerText()).trim();
      assert.equal(bridgeActiveBadge, 'Aktiv');
      const enabledToggle = content.locator('button[role="switch"][aria-label="Bridge aktivieren"]');
      const injectToggle = content.locator('button[role="switch"][aria-label="Beim Spielstart injizieren"]');
      assert.equal(await enabledToggle.getAttribute('aria-checked'), 'true');
      assert.equal(await injectToggle.getAttribute('aria-checked'), 'true');
      assert.equal(await injectToggle.isDisabled(), false);
      // poll interval select
      const pollSel = content.locator('select[aria-label="Aktualisierungsintervall"]');
      assert.equal(await pollSel.inputValue(), '1000');
      const pollOpts = (await pollSel.locator('option').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(pollOpts, ['Alle 1 Sekunden', 'Alle 2 Sekunden', 'Alle 3 Sekunden', 'Alle 5 Sekunden']);
      // numeric inputs
      assert.equal(await content.locator('#api-entity-range').inputValue(), '1500');
      assert.equal(await content.locator('#api-max-entities').inputValue(), '200');
      assert.match(txt, /Entity-Radius/);
      assert.match(txt, /Max\. Entities/);
      // status card
      const statusGrid = content.locator('.api-status-grid');
      const grid = {};
      for (const row of await statusGrid.locator('> div').all()) {
        grid[(await row.locator('dt').innerText()).trim()] = (await row.locator('dd').innerText()).trim();
      }
      assert.equal(grid.Port, String(mock.info.port));
      assert.equal(grid['Bridge-Version'], '1.0.0');
      assert.equal(grid['GWCA-Version'], '4.13.1');
      assert.equal(grid['Prozess-ID'], String(mock.info.pid));
      assert.equal(grid.Protokoll, 'v1');
      assert.ok(grid['Zuletzt geprüft'].length > 0);
      const statusCard = content.locator('.card').nth(2);
      assert.equal((await statusCard.locator('.badge').first().innerText()).trim(), 'Verbunden');
      const statusCaps = (await statusCard.locator('.cap-chip').allInnerTexts()).map((s) => s.trim());
      assert.equal(statusCaps.length, 13);
      assert.match(txt, /Spiel läuft nicht/);
      const statusButtons = (await statusCard.locator('.api-status-actions button').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(statusButtons, ['Jetzt injizieren', 'Neu suchen']);
      assert.equal(await statusCard.locator('.api-status-actions button').filter({ hasText: 'Jetzt injizieren' }).isDisabled(), false);
      return `8 settings sections (incl. System + Updates); mode segmented [${modes.join(' | ')}] active=ReforgedBridge; HUD toggle present (closed); badge Aktiv; toggles enabled/inject true; poll 4 options (1s/2s/3s/5s); range 1500 m / max 200; status Verbunden port=${grid.Port} v1.0.0 GWCA 4.13.1 pid=${grid['Prozess-ID']} protocol=v1, 13 caps; buttons [${statusButtons.join(' | ')}]`;
    });

    await log.step('Settings persist + clamp: poll interval → 2000 ms, entity range → 2000 (clamp 5000) + max entities → 42 (clamp 10), inject toggle off/on; snapshot entities follow range/limit', async () => {
      const content = page.locator('.settings-content');
      const pollSel = content.locator('select[aria-label="Aktualisierungsintervall"]');
      await pollSel.selectOption('2000');
      await until(async () => (await readApiConfig(userData)).bridge.pollIntervalMs === 2000, { timeout: 5000, label: 'pollIntervalMs persisted 2000' });
      // entity range: in-range debounce/Enter commit + upper clamp
      const rangeInput = content.locator('#api-entity-range');
      await rangeInput.fill('2000');
      await rangeInput.press('Enter');
      const maxInput = content.locator('#api-max-entities');
      await maxInput.fill('42');
      await maxInput.press('Enter');
      await until(async () => {
        const api = await readApiConfig(userData);
        return api.bridge.entityRange === 2000 && api.bridge.maxEntities === 42;
      }, { timeout: 6000, label: 'entityRange 2000 + maxEntities 42 persisted' });
      // out-of-range values clamp on blur/Enter
      await rangeInput.fill('9999');
      await rangeInput.press('Enter');
      await until(async () => (await readApiConfig(userData)).bridge.entityRange === 5000, { timeout: 5000, label: 'entityRange clamped to 5000' });
      assert.equal(await rangeInput.inputValue(), '5000');
      await maxInput.fill('5');
      await maxInput.press('Enter');
      await until(async () => (await readApiConfig(userData)).bridge.maxEntities === 10, { timeout: 5000, label: 'maxEntities clamped to 10' });
      assert.equal(await maxInput.inputValue(), '10');
      // back to 2000 / 42 for the entity-range verification
      await rangeInput.fill('2000');
      await rangeInput.press('Enter');
      await maxInput.fill('42');
      await maxInput.press('Enter');
      await until(async () => {
        const api = await readApiConfig(userData);
        return api.bridge.entityRange === 2000 && api.bridge.maxEntities === 42;
      }, { timeout: 6000, label: 'entityRange 2000 + maxEntities 42 re-applied' });
      // snapshot entities follow the new range: entity 7 (NPC Town Crier, ~1949 m) enters the 2000 m radius → 9 rows
      const withNewRange = await until(
        async () => {
          const s = await rpc(page, 'bridge:getSnapshot');
          return s.entities && s.entities.range === 2000 && s.entities.totalCount === 9 ? s : null;
        },
        { timeout: 8000, interval: 250, label: 'entities range 2000 / 9 in range' },
      );
      assert.equal(withNewRange.entities.entities.length, 9);
      // injectOnLaunch toggle off/on persists
      const injectToggle = content.locator('button[role="switch"][aria-label="Beim Spielstart injizieren"]');
      await injectToggle.click();
      await until(async () => (await readApiConfig(userData)).bridge.injectOnLaunch === false, { timeout: 5000, label: 'injectOnLaunch=false persisted' });
      assert.equal(await injectToggle.getAttribute('aria-checked'), 'false');
      await injectToggle.click();
      await until(async () => (await readApiConfig(userData)).bridge.injectOnLaunch === true, { timeout: 5000, label: 'injectOnLaunch=true persisted' });
      // restore defaults: poll 1000, range 1500, max 200
      await pollSel.selectOption('1000');
      await rangeInput.fill('1500');
      await rangeInput.press('Enter');
      await maxInput.fill('200');
      await maxInput.press('Enter');
      await until(async () => {
        const api = await readApiConfig(userData);
        return api.bridge.pollIntervalMs === 1000 && api.bridge.entityRange === 1500 && api.bridge.maxEntities === 200;
      }, { timeout: 6000, label: 'settings restored to defaults' });
      await until(async () => {
        const s = await rpc(page, 'bridge:getSnapshot');
        return s.entities && s.entities.range === 1500 && s.entities.totalCount === 8 ? s : null;
      }, { timeout: 8000, interval: 250, label: 'entities back to range 1500 / 8' });
      return `poll 1000→2000→1000; range 1500→2000 (entities 8→9 in range)→clamp 9999→5000→1500; max 200→42→clamp 5→10→200; injectOnLaunch true→false→true; all persisted in config.json api.bridge`;
    });

    await log.step('"Bridge aktivieren" off → bridge service stops (unavailable, data reset, actions rejected), Settings/Kompass/Dashboard show disabled state (bridge-only, no fallback provider); on → reconnects', async () => {
      const content = page.locator('.settings-content');
      const enabledToggle = content.locator('button[role="switch"][aria-label="Bridge aktivieren"]');
      // baseline: active + connected
      assert.equal((await content.locator('.card').nth(1).locator('.badge').first().innerText()).trim(), 'Aktiv');
      await enabledToggle.click();
      await until(async () => (await readApiConfig(userData)).bridge.enabled === false, { timeout: 5000, label: 'bridge.enabled=false persisted' });
      assert.equal(await enabledToggle.getAttribute('aria-checked'), 'false');
      // enabling=false fully stops discovery/WS/REST polling and resets data
      const off = await until(async () => {
        const s = await rpc(page, 'bridge:getSnapshot');
        return s.status.state === 'unavailable' ? s : null;
      }, { timeout: 6000, interval: 200, label: 'bridge unavailable after enabled=false' });
      assert.deepEqual(off.status.capabilities, []);
      assert.equal(off.status.port, null);
      assert.equal(off.status.baseUrl, null);
      assert.equal(off.playerState, null, 'player state must be reset when bridge is disabled');
      assert.equal(off.currentCharacter, null);
      assert.equal(off.entities, null);
      assert.equal(off.skillbar, null);
      assert.equal(off.social, null);
      assert.equal(off.metrics, null);
      assert.equal(off.events.length, 0);
      assert.equal(off.chat.length, 0);
      await sleep(1400);
      const stillOff = await rpc(page, 'bridge:getSnapshot');
      assert.equal(stillOff.status.state, 'unavailable', 'bridge must stay disconnected while enabled=false (no rescan/polling)');
      assert.equal(stillOff.status.port, null);
      assert.equal(stillOff.events.length, 0);
      // actions are rejected while disabled and a manual rescan does not reconnect
      const applyOff = await rpc(page, 'bridge:applyBuild', { code: REF_CODE });
      assert.equal(applyOff.ok, false, 'applyBuild must be rejected while bridge disabled');
      assert.match(String(applyOff.error ?? ''), /disabled/i, `applyBuild error: ${JSON.stringify(applyOff)}`);
      const charOff = await rpc(page, 'bridge:setCharacter', { identifier: 'Mesmer Alt' });
      assert.equal(charOff.ok, false);
      assert.match(String(charOff.error ?? ''), /disabled/i);
      const injectOff = await rpc(page, 'bridge:inject');
      assert.equal(injectOff.ok, false);
      assert.match(String(injectOff.error ?? ''), /disabled/i);
      const rescanOff = await rpc(page, 'bridge:rescan');
      assert.equal(rescanOff.status.state, 'unavailable', 'rescan while disabled must not reconnect');
      // Settings UI: bridge badge Deaktiviert, status badge Deaktiviert (disabled state), disabled note, inject/rescan disabled, port –
      assert.equal((await content.locator('.card').nth(1).locator('.badge').first().innerText()).trim(), 'Deaktiviert');
      const statusCard = content.locator('.card').nth(2);
      assert.equal((await statusCard.locator('.badge').first().innerText()).trim(), 'Deaktiviert', 'status card badge reflects the switched-off bridge');
      const disabledNote = (await content.locator('.api-disabled-note').innerText()).replace(/\s+/g, ' ');
      assert.match(disabledNote, /ReforgedBridge ist über .Bridge aktivieren. ausgeschaltet/, `disabled note: ${disabledNote}`);
      const capsOff = (await content.locator('.api-caps').innerText()).replace(/\s+/g, ' ').trim();
      assert.match(capsOff, /Fähigkeiten\s*–/i, `capabilities should show a placeholder while disabled, got "${capsOff}"`);
      assert.equal(await content.locator('.api-status-actions button').filter({ hasText: 'Jetzt injizieren' }).isDisabled(), true);
      assert.equal(await content.locator('.api-status-actions button').filter({ hasText: 'Neu suchen' }).isDisabled(), true);
      const gridOff = {};
      for (const rowEl of await content.locator('.api-status-grid > div').all()) {
        gridOff[(await rowEl.locator('dt').innerText()).trim()] = (await rowEl.locator('dd').innerText()).trim();
      }
      assert.equal(gridOff.Port, '–');
      // diagnostics: neutral "disabled" while bridge is switched off
      const diag = await rpc(page, 'app:diagnostics');
      const rb = diag.checks.find((c) => c.id === 'refbridge');
      assert.equal(rb?.ok, null, `diagnostics refbridge expected neutral (null) when disabled, got ${JSON.stringify(rb)}`);
      assert.match(String(rb?.detail ?? ''), /disabled/i);
      // Dashboard: card stays "Eigene API" with disabled copy (not connected data)
      await navTo(page, 'dashboard');
      const card = page.locator('.bridge-card');
      assert.equal((await card.locator('#bridge-card-title').innerText()).trim(), 'Eigene API');
      assert.equal((await card.locator('.badge').first().innerText()).trim(), 'Deaktiviert');
      const dashOffText = (await card.innerText()).replace(/\s+/g, ' ');
      assert.match(dashOffText, /ReforgedBridge ist deaktiviert/);
      assert.match(dashOffText, /Aktiviere die Bridge in den Einstellungen unter .Eigene API./);
      assert.doesNotMatch(dashOffText, REMOVED_PROVIDER_RE, 'dashboard must not mention the removed provider');
      assert.equal(await card.locator('.bridge-offline').count(), 1);
      assert.equal(await card.locator('.bridge-live').count(), 0, 'no connected live data while bridge disabled');
      // Kompass: disabled bridge setup (bridge-only, no fallback), sidebar neutral offline
      await navTo(page, 'live');
      await page.waitForSelector('.live-setup-title', { timeout: 6000 });
      assert.equal((await page.locator('.live-setup-title').innerText()).trim(), 'ReforgedBridge nicht verbunden');
      assert.equal((await page.locator('.live-setup .badge').first().innerText()).trim(), 'Live-API deaktiviert');
      assert.equal((await page.locator('.page-actions .badge').first().innerText()).trim(), 'ReforgedBridge deaktiviert', 'header badge reflects the switched-off bridge');
      assert.equal(await page.locator('.live-provider-strip').count(), 0);
      const callout = (await page.locator('.live-setup .live-callout.is-warning').innerText()).replace(/\s+/g, ' ');
      assert.match(callout, /Aktiviere die Bridge und wähle den Modus .ReforgedBridge. in den Einstellungen unter .Eigene API./, `disabled callout: ${callout}`);
      assert.match(callout, /Einstellungen öffnen/);
      const disabledActions = page.locator('.live-setup-actions button');
      assert.equal(await disabledActions.filter({ hasText: 'Bridge jetzt injizieren' }).isDisabled(), true, 'inject must be disabled while bridge disabled');
      assert.equal(await disabledActions.filter({ hasText: 'Erneut suchen' }).isDisabled(), true, 'rescan must be disabled while bridge disabled');
      assert.equal(await disabledActions.filter({ hasText: 'GWCA-Dokumentation' }).isDisabled(), false);
      assert.equal(await page.locator('.live-setup-fallback').count(), 0, 'no fallback provider card in disabled state');
      assert.equal(await page.locator('.live-setup input').count(), 0, 'no manual URL input in disabled state');
      assert.doesNotMatch(await page.locator('.view-root').innerText(), REMOVED_PROVIDER_RE, 'Kompass must not mention the removed provider');
      const rowOff = page.locator('aside.sidebar .status-cluster .status-row').nth(1);
      assert.equal((await rowOff.locator('.status-row-label').innerText()).trim(), 'Eigene API');
      assert.equal((await rowOff.locator('.status-row-value').innerText()).trim(), 'Deaktiviert');
      assert.match((await rowOff.locator('.status-dot-wrap').getAttribute('class')) ?? '', /tone-neutral/);
      // Re-enable → service reconnects and repopulates
      await navTo(page, 'settings');
      await settingsSection(page, 'Eigene API');
      const enabledToggle2 = page.locator('.settings-content button[role="switch"][aria-label="Bridge aktivieren"]');
      await enabledToggle2.click();
      await until(async () => (await readApiConfig(userData)).bridge.enabled === true, { timeout: 5000, label: 'bridge.enabled=true persisted' });
      assert.equal(await enabledToggle2.getAttribute('aria-checked'), 'true');
      const after = await until(async () => {
        const s = await rpc(page, 'bridge:getSnapshot');
        return s.status.state === 'connected' && s.playerState && s.entities && s.skillbar && s.events.length >= 1 && s.chat.length >= 1 ? s : null;
      }, { timeout: 10000, interval: 250, label: 'bridge reconnects + data returns after re-enable' });
      assert.equal(after.status.pid, mock.pid);
      assert.equal(after.status.port, mock.info.port);
      assert.equal((await page.locator('.settings-content .card').nth(1).locator('.badge').first().innerText()).trim(), 'Aktiv');
      await navTo(page, 'live');
      await page.waitForSelector('.live-provider-strip.is-bridge', { timeout: 8000 });
      assert.equal(await page.locator('.live-setup-title').count(), 0);
      return `enabled=false persisted → bridge unavailable (caps 0, data reset, port null, stays off after 1.4 s, rescan no-op); actions rejected (applyBuild/setCharacter/inject "disabled"); Settings badge Deaktiviert, status badge Deaktiviert, note + disabled buttons; diagnostics refbridge neutral; Dashboard "Eigene API / Deaktiviert / ReforgedBridge ist deaktiviert"; Kompass disabled setup + warning callout (no fallback card); enabled=true → connected pid=${after.status.pid}, data restored, Kompass connected`;
    });

    await log.step('bridge-only mode "ReforgedBridge": reconnects; stops mock → disconnected setup without fallback card + diagnostics refbridge=false; restart mock + rescan → reconnects', async () => {
      await navTo(page, 'settings');
      await settingsSection(page, 'Eigene API');
      const seg = page.locator('.segmented[aria-label="Live-API-Modus"]');
      const modeButtons = (await seg.locator('button').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(modeButtons, ['ReforgedBridge', 'Aus'], 'only bridge/off modes may exist');
      await seg.locator('button').filter({ hasText: /^ReforgedBridge$/ }).click();
      await until(async () => (await readApiConfig(userData)).mode === 'bridge', { timeout: 5000, label: 'api.mode=bridge persisted' });
      assert.match(
        (await page.locator('.settings-content .api-mode-desc').innerText()).replace(/\s+/g, ' '),
        /ReforgedBridge ist aktiv: Live-Daten kommen aus der injizierten Bridge/,
      );
      const reconnected = await until(async () => {
        const s = await rpc(page, 'bridge:getSnapshot');
        return s.status.state === 'connected' ? s : null;
      }, { timeout: 10000, interval: 250, label: 'bridge reconnects in bridge mode' });
      assert.equal(reconnected.status.pid, mock.pid);
      // sidebar reflects Eigene API online
      const row = page.locator('aside.sidebar .status-cluster .status-row').nth(1);
      assert.equal((await row.locator('.status-row-label').innerText()).trim(), 'Eigene API');
      assert.equal((await row.locator('.status-row-value').innerText()).trim(), 'Online');

      // Stop the mock → bridge disconnects (2 health failures at poll interval 1 s → up to ~12 s)
      await stopMock(mock, log);
      mock = null;
      const down = await until(async () => {
        const s = await rpc(page, 'bridge:getSnapshot');
        return s.status.state !== 'connected' && s.status.state !== 'scanning' ? s : null;
      }, { timeout: 22000, interval: 300, label: 'bridge disconnect after mock stop' });
      assert.equal(down.status.state, 'unavailable', `expected unavailable after mock stop, got ${down.status.state} (${down.status.error})`);
      assert.deepEqual(down.status.capabilities, []);
      // diagnostics: refbridge is false in bridge-only mode when not running
      const diag = await rpc(page, 'app:diagnostics');
      const rb = diag.checks.find((c) => c.id === 'refbridge');
      assert.equal(rb?.ok, false, `diagnostics refbridge expected ok:false in bridge mode disconnected, got ${JSON.stringify(rb)}`);
      // Kompass disconnected in bridge-only mode: bridge setup only, NO fallback UI/URL field
      await navTo(page, 'live');
      await page.waitForSelector('.live-setup-title', { timeout: 6000 });
      assert.equal((await page.locator('.live-setup-title').innerText()).trim(), 'ReforgedBridge nicht verbunden');
      assert.equal(await page.locator('.live-setup-fallback').count(), 0, 'bridge-only mode must not render a fallback provider card');
      assert.equal(await page.locator('.live-setup input').count(), 0, 'no manual URL input in bridge-only mode');
      assert.equal(await page.locator('.live-callout.is-warning').count(), 0, 'no disabled warning while mode allows bridge');
      assert.doesNotMatch(await page.locator('.view-root').innerText(), REMOVED_PROVIDER_RE, 'Kompass must not mention the removed provider');
      const setupButtons = (await page.locator('.live-setup-actions button').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(setupButtons, ['Bridge jetzt injizieren', 'Erneut suchen', 'GWCA-Dokumentation']);
      assert.equal(await page.locator('.live-setup-actions button').first().isDisabled(), false, 'inject button should be enabled in bridge mode');
      const rowOff = page.locator('aside.sidebar .status-cluster .status-row').nth(1);
      assert.equal((await rowOff.locator('.status-row-label').innerText()).trim(), 'Eigene API');
      assert.equal((await rowOff.locator('.status-row-value').innerText()).trim(), 'Offline');
      assert.match((await rowOff.locator('.status-dot-wrap').getAttribute('class')) ?? '', /tone-neutral/);

      // Restart mock (same temp dir/port/token) → new pid discovery file; explicit rescan reconnects
      mock = await startMock(bridgeDir, log);
      assert.notEqual(mock.pid, reconnected.status.pid, 'restarted mock should have a new pid');
      const rescanBtn = page.locator('.live-setup-actions button').filter({ hasText: 'Erneut suchen' });
      await rescanBtn.click();
      const back = await until(async () => {
        const s = await rpc(page, 'bridge:getSnapshot');
        return s.status.state === 'connected' ? s : null;
      }, { timeout: 12000, interval: 250, label: 'bridge reconnects after mock restart + rescan' });
      assert.equal(back.status.pid, mock.pid);
      assert.equal(back.status.port, mock.info.port);
      await page.waitForSelector('.live-provider-strip.is-bridge', { timeout: 8000 });
      assert.equal(await page.locator('.live-setup-title').count(), 0);
      const capCount = await page.locator('.live-provider-caps .cap-chip').count();
      assert.equal(capCount, 13);
      return `bridge mode (2 modes [${modeButtons.join(' | ')}]): connected pid=${reconnected.status.pid}; mock stopped → state=${down.status.state} (error="${down.status.error}"), diagnostics refbridge=ok:false; live setup without fallback card/URL input, 3 bridge actions enabled; mock restarted pid=${mock.pid} + "Erneut suchen" → connected pid=${back.status.pid}, 13 caps`;
    });

    await log.step('mode "Aus": API-off state on Kompass, sidebar "Live-API / Deaktiviert", dashboard "Live-API" disabled copy; back to ReforgedBridge reconnects', async () => {
      await navTo(page, 'settings');
      await settingsSection(page, 'Eigene API');
      const seg = page.locator('.segmented[aria-label="Live-API-Modus"]');
      await seg.locator('button').filter({ hasText: /^Aus$/ }).click();
      await until(async () => (await readApiConfig(userData)).mode === 'off', { timeout: 5000, label: 'api.mode=off persisted' });
      assert.match(
        (await page.locator('.settings-content .api-mode-desc').innerText()).replace(/\s+/g, ' '),
        /Live-API ist deaktiviert\. Es werden weder Daten abgefragt noch DLLs injiziert\./,
      );
      const off = await until(async () => {
        const s = await rpc(page, 'bridge:getSnapshot');
        return s.status.state === 'unavailable' ? s : null;
      }, { timeout: 6000, interval: 200, label: 'bridge unavailable in off mode' });
      assert.deepEqual(off.status.capabilities, []);
      assert.equal(off.playerState, null);
      // Settings badge + disabled buttons state (off mode: neutral disabled badge + mode note)
      const content = page.locator('.settings-content');
      const statusCard = content.locator('.card').nth(2);
      assert.equal((await statusCard.locator('.badge').first().innerText()).trim(), 'Deaktiviert');
      assert.match((await content.innerText()).replace(/\s+/g, ' '), /ReforgedBridge ist im aktuellen Modus deaktiviert/);
      assert.equal(await content.locator('.api-status-actions button').filter({ hasText: 'Jetzt injizieren' }).isDisabled(), true);
      assert.equal(await content.locator('.api-status-actions button').filter({ hasText: 'Neu suchen' }).isDisabled(), true);
      // sidebar
      const row = page.locator('aside.sidebar .status-cluster .status-row').nth(1);
      assert.equal((await row.locator('.status-row-label').innerText()).trim(), 'Live-API');
      assert.equal((await row.locator('.status-row-value').innerText()).trim(), 'Deaktiviert');
      assert.match((await row.locator('.status-dot-wrap').getAttribute('class')) ?? '', /tone-neutral/);
      // Kompass off state
      await navTo(page, 'live');
      await page.waitForSelector('.live-setup-off', { timeout: 6000 });
      assert.equal((await page.locator('.live-setup-title').innerText()).trim(), 'Live-API ist deaktiviert');
      assert.equal((await page.locator('.page-actions .badge').first().innerText()).trim(), 'Live-API deaktiviert');
      assert.equal((await page.locator('.live-setup-off .badge').first().innerText()).trim(), 'Live-API deaktiviert');
      const offText = (await page.locator('.live-setup-off').innerText()).replace(/\s+/g, ' ');
      assert.match(offText, /ReforgedBridge ist ausgeschaltet/);
      assert.match(offText, /Einstellungen unter .Eigene API. den Modus .ReforgedBridge./);
      assert.doesNotMatch(offText, REMOVED_PROVIDER_RE, 'Kompass off state must not mention the removed provider');
      const offButtons = (await page.locator('.live-setup-actions button').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(offButtons, ['Einstellungen öffnen']);
      assert.equal(await page.locator('.live-provider-strip').count(), 0);
      // dashboard live card in off mode
      await navTo(page, 'dashboard');
      const card = page.locator('.bridge-card');
      const cardTitle = (await card.locator('#bridge-card-title').innerText()).trim();
      const cardText = (await card.innerText()).replace(/\s+/g, ' ');
      assert.match(cardText, /Live-API deaktiviert/);
      assert.match(cardText, /Aktiviere ReforgedBridge in den Einstellungen unter .Eigene API./);
      assert.match((await card.locator('.badge').first().innerText()).trim(), /Deaktiviert/);
      assert.equal(cardTitle, 'Live-API', `dashboard off card title must be "Live-API", got "${cardTitle}"`);
      assert.doesNotMatch(cardText, REMOVED_PROVIDER_RE, 'dashboard must not mention the removed provider');
      assert.equal(await card.locator('.bridge-live').count(), 0);
      // back to ReforgedBridge → reconnects (mock is running)
      await navTo(page, 'settings');
      await settingsSection(page, 'Eigene API');
      await seg.locator('button').filter({ hasText: /^ReforgedBridge$/ }).click();
      await until(async () => (await readApiConfig(userData)).mode === 'bridge', { timeout: 5000, label: 'api.mode=bridge persisted' });
      const back = await until(async () => {
        const s = await rpc(page, 'bridge:getSnapshot');
        return s.status.state === 'connected' ? s : null;
      }, { timeout: 12000, interval: 250, label: 'bridge reconnects in bridge mode' });
      assert.equal(back.status.pid, mock.pid);
      assert.equal((await row.locator('.status-row-label').innerText()).trim(), 'Eigene API');
      assert.equal((await row.locator('.status-row-value').innerText()).trim(), 'Online');
      return `off: bridge unavailable, Kompass "Live-API ist deaktiviert" / badge "Live-API deaktiviert" / "Einstellungen öffnen", sidebar "Live-API / Deaktiviert", dashboard title="${cardTitle}" + "Live-API deaktiviert"; ReforgedBridge → connected pid=${back.status.pid}, sidebar "Eigene API / Online"`;
    });

    await log.step('Settings "Jetzt injizieren" with no game running → graceful error toast (no crash, no Gw.exe, bridge stays connected)', async () => {
      const content = page.locator('.settings-content');
      const injectBtn = content.locator('.api-status-actions button').filter({ hasText: 'Jetzt injizieren' });
      await injectBtn.click();
      const toast = page.locator('.toast.toast-error').filter({ hasText: 'Injektion fehlgeschlagen' });
      await toast.first().waitFor({ state: 'visible', timeout: 8000 });
      const toastText = (await toast.first().innerText()).replace(/\s+/g, ' ');
      assert.match(toastText, /Kein laufendes Gw\.exe gefunden – starte das Spiel zuerst\./);
      assert.equal(await page.locator('.fatal-screen').count(), 0);
      assert.equal(await page.locator('.fatal-screen').count(), 0);
      const snap = await rpc(page, 'bridge:getSnapshot');
      assert.equal(snap.status.state, 'connected');
      assert.equal(snap.status.pid, mock.pid);
      // rescan button on connected bridge: no crash, stays connected
      await content.locator('.api-status-actions button').filter({ hasText: 'Neu suchen' }).click();
      await sleep(700);
      assert.equal((await rpc(page, 'bridge:getSnapshot')).status.state, 'connected');
      await clearToasts(page);
      // nothing launched: game status still stopped
      const game = await rpc(page, 'game:getStatus');
      assert.equal(game.state, 'stopped');
      return `toast "Injektion fehlgeschlagen · Kein laufendes Gw.exe gefunden – starte das Spiel zuerst."; game state stopped; bridge still connected pid=${snap.status.pid}; "Neu suchen" no-op safe`;
    });

    await log.step('final config api subtree equals defaults + token hygiene (config/app.log/bridge.log/snapshot) + diagnostics', async () => {
      const cfg = readConfig(userData);
      assert.deepEqual(cfg.api, DEFAULT_API, `config.api mismatch: ${JSON.stringify(cfg.api)}`);
      // v1.1.1 config shape: new defaults present, config version stamped by backend
      assert.equal(cfg.version, 1, `config.version expected 1 (CONFIG_VERSION), got ${cfg.version}`);
      assert.equal(cfg.window.hudOpen, false, 'window.hudOpen default false');
      assert.equal(cfg.window.autoMinimizeOnGameStart, false, 'window.autoMinimizeOnGameStart default false');
      assert.deepEqual(cfg.game.savedCharacterNames, [], 'game.savedCharacterNames default []');
      assert.deepEqual(cfg.trade.quoteAlerts, [], 'trade.quoteAlerts default []');
      assert.equal(Object.prototype.hasOwnProperty.call(cfg, LEGACY_SERVICE_KEY), false, 'legacy config block must not be persisted');
      const cfgRaw = JSON.stringify(cfg);
      assert.equal(cfgRaw.includes(TOKEN), false, 'bridge token leaked into config.json');
      const appLog = readUserFile(userData, 'logs/app.log') ?? '';
      assert.equal(appLog.includes(TOKEN), false, 'bridge token leaked into app.log');
      const bridgeLog = await fsp.readFile(path.join(bridgeDir, 'bridge.log'), 'utf8').catch(() => '');
      assert.equal(bridgeLog.includes(TOKEN), false, 'bridge token leaked into bridge.log');
      const snap = await rpc(page, 'bridge:getSnapshot');
      assert.equal(JSON.stringify(snap).includes(TOKEN), false, 'bridge token leaked into snapshot');
      assert.equal(JSON.stringify(snap).includes('token'), false, 'snapshot must not contain a token field');
      const diag = await rpc(page, 'app:diagnostics');
      const rb = diag.checks.find((c) => c.id === 'refbridge');
      assert.equal(rb?.ok, true, `diagnostics refbridge expected ok:true at end, got ${JSON.stringify(rb)}`);
      // discovery file still carries the mock identity, mock log has no token
      const disc = JSON.parse(await fsp.readFile(mock.file, 'utf8'));
      assert.equal(disc.pid, mock.pid);
      assert.equal(disc.port, mock.info.port);
      return `config.api=${JSON.stringify(cfg.api)}; config.version=${cfg.version}; defaults hudOpen=false autoMinimize=false savedCharacterNames=[] quoteAlerts=[]; token absent from config.json, logs/app.log, bridge.log, bridge:getSnapshot; diagnostics refbridge=ok; discovery ${path.basename(mock.file)} pid=${disc.pid} port=${disc.port}`;
    });

    await log.step('legacy config migration: old "auto" API mode → bridge + legacy HUD flag → window.hudOpen (legacy block stripped); old removed-provider mode → off; legacy settings section gone', async () => {
      // Runtime-built identifiers keep this file free of any literal legacy-provider occurrence.
      const LEGACY_AUTO_MODE = 'auto';
      const migBase = await fsp.mkdtemp(path.join(os.tmpdir(), 'gwrt-e2e-migrate-'));
      const autoUserData = path.join(migBase, 'auto', 'userData');
      await fsp.mkdir(autoUserData, { recursive: true });
      await fsp.writeFile(
        path.join(autoUserData, 'config.json'),
        JSON.stringify(
          {
            version: 1,
            locale: 'de',
            api: { mode: LEGACY_AUTO_MODE },
            window: { onboardingDone: true }, // hudOpen absent → migrated from legacy block
            [LEGACY_SERVICE_KEY]: { hudOpen: true, manualUrl: 'http://localhost:5099' },
          },
          null,
          2,
        ),
        'utf8',
      );
      let mctx = null;
      try {
        mctx = await launchApp({ userData: autoUserData, base: path.dirname(autoUserData), tag: 'migrate-auto', noHud: true });
        let mpage = mctx.page;
        await waitReady(mpage);
        await dismissOnboardingIfPresent(mpage);
        const cfgAuto = await until(
          () => {
            const c = readConfig(autoUserData);
            return c.api?.mode === 'bridge' && c.window?.hudOpen === true ? c : null;
          },
          { timeout: 8000, label: 'legacy auto-mode config migrated to disk' },
        );
        assert.equal(cfgAuto.api.mode, 'bridge', 'legacy auto mode must migrate to bridge');
        assert.equal(cfgAuto.window.hudOpen, true, 'legacy HUD flag must migrate to window.hudOpen');
        assert.equal(cfgAuto.window.autoMinimizeOnGameStart, false);
        assert.deepEqual(cfgAuto.api.bridge, DEFAULT_API.bridge, 'bridge defaults must be filled during migration');
        assert.equal(Object.prototype.hasOwnProperty.call(cfgAuto, LEGACY_SERVICE_KEY), false, 'legacy block must be stripped from config.json');
        assert.equal(JSON.stringify(cfgAuto).toLowerCase().includes(LEGACY_SERVICE_KEY), false, 'migrated config.json must not contain the removed provider name');
        // Settings: 8 sections (no legacy section), bridge-only modes
        await navTo(mpage, 'settings');
        const navItems = (await mpage.locator('.settings-nav .settings-nav-item').allInnerTexts()).map((s) => s.trim());
        assert.deepEqual(navItems, ['Darstellung', 'Benachrichtigungen', 'Autostart', 'Eigene API', 'System', 'Updates', 'Daten & Sicherung', 'Über']);
        await settingsSection(mpage, 'Eigene API');
        const modes = (await mpage.locator('.segmented[aria-label="Live-API-Modus"] button').allInnerTexts()).map((s) => s.trim());
        assert.deepEqual(modes, ['ReforgedBridge', 'Aus']);
        assert.equal(await mpage.locator('.segmented[aria-label="Live-API-Modus"] button', { hasText: 'ReforgedBridge' }).getAttribute('aria-pressed'), 'true');
        assert.doesNotMatch(await mpage.locator('.view-root').innerText(), REMOVED_PROVIDER_RE, 'migrated Settings must not mention the removed provider');
        await closeApp(mctx, { keepData: true });
        mctx = null;

        // Second profile: legacy mode value naming the removed provider → mode "off", no legacy block
        const offUserData = path.join(migBase, 'off', 'userData');
        await fsp.mkdir(offUserData, { recursive: true });
        await fsp.writeFile(
          path.join(offUserData, 'config.json'),
          JSON.stringify({ version: 1, locale: 'de', api: { mode: LEGACY_SERVICE_KEY }, window: { onboardingDone: true } }, null, 2),
          'utf8',
        );
        mctx = await launchApp({ userData: offUserData, base: path.dirname(offUserData), tag: 'migrate-off', noHud: true });
        mpage = mctx.page;
        await waitReady(mpage);
        await dismissOnboardingIfPresent(mpage);
        const cfgOff = await until(
          () => {
            const c = readConfig(offUserData);
            return c.api?.mode === 'off' ? c : null;
          },
          { timeout: 8000, label: 'legacy removed-provider mode migrated to off on disk' },
        );
        assert.equal(cfgOff.api.mode, 'off', 'legacy removed-provider mode must migrate to off');
        assert.equal(cfgOff.window.hudOpen, false, 'window.hudOpen defaults false when no legacy HUD flag exists');
        assert.equal(Object.prototype.hasOwnProperty.call(cfgOff, LEGACY_SERVICE_KEY), false, 'legacy block must be stripped from config.json');
        assert.equal(JSON.stringify(cfgOff).toLowerCase().includes(LEGACY_SERVICE_KEY), false, 'migrated config.json must not contain the removed provider name');
        const row = mpage.locator('aside.sidebar .status-cluster .status-row').nth(1);
        assert.equal((await row.locator('.status-row-label').innerText()).trim(), 'Live-API');
        assert.equal((await row.locator('.status-row-value').innerText()).trim(), 'Deaktiviert');
        return `auto→bridge + legacy hudOpen=true→window.hudOpen=true (legacy block stripped, bridge defaults filled, 8 sections, modes [${modes.join(' | ')}]); removed-provider mode→off, hudOpen default false, sidebar "Live-API / Deaktiviert"`;
      } finally {
        if (mctx) await closeApp(mctx);
        await removeTree(migBase);
      }
    });

    await log.step('no console errors / page errors during bridge flows', async () => {
      await sleep(400);
      assert.deepEqual(ctx.pageErrors, [], `pageErrors: ${JSON.stringify(ctx.pageErrors)}`);
      assert.deepEqual(ctx.consoleErrors, [], `consoleErrors: ${JSON.stringify(ctx.consoleErrors)}`);
      return `consoleErrors=0 pageErrors=0 externalNetworkNoise=${ctx.networkErrors.length}`;
    });
  } catch (err) {
    // Surface caught errors as a failed step so the flow summary is always written.
    log.results.push({ step: 'flow aborted', status: 'fail', detail: String(err && err.stack ? err.stack : err) });
    console.error('Flow 10 error:', err);
  } finally {
    if (ctx) await closeApp(ctx);
    if (mock) await stopMock(mock, log);
    await removeTree(tempRoot);
  }
  return log.summary();
}

if (process.argv[1] && process.argv[1].endsWith('10-bridge-api.mjs')) {
  const s = await run();
  console.log(`\n${s.name}: ${s.pass} passed, ${s.fail} failed`);
  process.exit(s.fail ? 1 : 0);
}
