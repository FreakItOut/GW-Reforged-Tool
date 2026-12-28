// Flow 4 — Trade tabs, alert CRUD/persistence, live network checks (tolerant)
import {
  launchApp,
  closeApp,
  relaunch,
  carryErrors,
  waitReady,
  dismissOnboardingIfPresent,
  navTo,
  rpc,
  createLogger,
  readConfig,
  sleep,
  assert,
} from './lib/harness.mjs';

async function openTab(page, id) {
  await page.locator(`#trade-tab-${id}`).click();
  await page.locator(`#trade-panel-${id}`).waitFor({ state: 'visible', timeout: 4000 });
  await sleep(300);
}

async function openNewAlert(page) {
  const btn = page.locator('#trade-panel-alerts button').filter({ hasText: 'Neuer Alert' }).first();
  await btn.click();
  await page.locator('#alert-name').waitFor({ state: 'visible', timeout: 4000 });
}

async function createAlert(page, { name, pattern, mode = 'Enthält' }) {
  await openNewAlert(page);
  await page.locator('#alert-name').fill(name);
  const modeGroup = page.locator('.alert-editor .segmented[aria-label="Vergleich"]');
  const modeBtn = modeGroup.locator('button').filter({ hasText: new RegExp(`^\\s*${mode}\\s*$`) });
  if ((await modeBtn.getAttribute('aria-pressed')) !== 'true') await modeBtn.click();
  await page.locator('#alert-pattern').fill(pattern);
  await sleep(200);
  const create = page.locator('.alert-editor-foot button.btn-primary');
  assert.equal(await create.isEnabled(), true, 'create button disabled for valid alert');
  await create.click();
  await page.locator('.alert-rule .alert-rule-name').filter({ hasText: name }).first().waitFor({ state: 'visible', timeout: 5000 });
  await sleep(250);
}

async function deleteAlert(page, name) {
  const rule = page.locator('.alert-rule').filter({ hasText: name }).first();
  await rule.locator('button[aria-label="Alert löschen"]').click();
  const dialog = page.locator('#confirm-dialog-title');
  await dialog.waitFor({ state: 'visible', timeout: 3000 });
  assert.match(await dialog.innerText(), /Alert löschen/);
  await page.locator('.confirm-actions button').last().click();
  await dialog.waitFor({ state: 'hidden', timeout: 5000 });
  await sleep(350);
}

export async function run() {
  const log = createLogger('04-trade-alerts');
  let ctx = await launchApp({ tag: 'trade' });
  const netNotes = [];
  try {
    let page = ctx.page;
    await waitReady(page);
    await dismissOnboardingIfPresent(page);
    await navTo(page, 'trade');

    await log.step('three sub-tabs render: Live-Feed / Alerts / Händlerkurse', async () => {
      const tabs = await page.locator('.trade-tabs .trade-tab').allInnerTexts();
      const cleaned = tabs.map((t) => t.replace(/\s+/g, ' ').trim());
      assert.ok(cleaned.some((t) => /Live-Feed/.test(t)), `tabs: ${cleaned}`);
      assert.ok(cleaned.some((t) => /Alerts/.test(t)));
      assert.ok(cleaned.some((t) => /Händlerkurse/.test(t)));
      await openTab(page, 'feed');
      assert.equal(await page.locator('.trade-feed-tab').count(), 1);
      assert.equal(await page.locator('.trade-feed-tab input[aria-label="Nachrichten durchsuchen"]').count(), 1);
      assert.equal(await page.locator('.trade-feed-tab input[aria-label="Nachrichten durchsuchen"]').isVisible(), true);
      await openTab(page, 'alerts');
      assert.equal(await page.locator('.alerts-layout').count(), 1);
      await openTab(page, 'quotes');
      assert.equal(await page.locator('.quotes-tab').count(), 1);
      assert.equal(await page.locator('.quotes-tab .quotes-toolbar').count(), 1);
      return `tabs: ${cleaned.join(' | ')}`;
    });

    await log.step('live feed / quotes status pills render (network-tolerant)', async () => {
      const st = await rpc(page, 'trade:getState');
      const ch = st.status.channels;
      await openTab(page, 'feed');
      const pills = (await page.locator('.channel-pills .channel-pill').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
      assert.equal(pills.length, 2, `expected 2 channel pills, got ${JSON.stringify(pills)}`);
      const rows = await page.locator('.trade-feed-tab article.trade-msg').count();
      const anyConnected = ch.kamadan.state === 'connected' || ch.ascalon.state === 'connected';
      const summary = `kamadan=${ch.kamadan.state}, ascalon=${ch.ascalon.state}, messages=${st.messages.length}, rows=${rows}, quotes=${st.quotes.source}/${st.quotes.entries.length}`;
      if (st.messages.length > 0) {
        assert.ok(rows > 0, 'state has messages but no feed rows rendered');
        const firstText = (await page.locator('article.trade-msg .trade-text').first().innerText()).trim();
        assert.ok(firstText.length > 0);
        const copyBtn = page.locator('article.trade-msg button[aria-label="Nachricht kopieren"]').first();
        assert.equal(await copyBtn.count(), 1);
      } else {
        // offline/empty: an explicit empty/connecting state must render instead of a blank list
        const empty = await page.locator('.trade-empty-card').count();
        assert.ok(empty > 0, 'no messages and no empty/connecting state rendered');
      }
      netNotes.push(`feed: ${summary}${anyConnected ? ' (connected)' : ' (not connected at check time)'}`);
      // pause / resume toggle
      const pause = page.locator('.trade-feed-tab .trade-toolbar button').filter({ hasText: /Feed pausieren|Fortsetzen/ }).first();
      await pause.click();
      await sleep(250);
      assert.equal(await pause.getAttribute('aria-pressed'), 'true', 'pause toggle did not engage');
      const pausedLabel = (await pause.innerText()).trim();
      assert.match(pausedLabel, /Fortsetzen/);
      await pause.click();
      await sleep(250);
      assert.equal(await pause.getAttribute('aria-pressed'), 'false');
      // quotes tab
      await openTab(page, 'quotes');
      const qRows = await page.locator('.quotes-table .quote-row:not(.quote-head)').count();
      if (st.quotes.entries.length > 0) {
        assert.ok(qRows > 0, 'quotes entries exist but table has no rows');
        assert.ok((await page.locator('.quotes-table').count()) === 1);
      } else {
        assert.ok((await page.locator('.quotes-tab .empty-title').count()) >= 1, 'no quotes and no empty state');
      }
      netNotes.push(`quotes: source=${st.quotes.source} entries=${st.quotes.entries.length} rows=${qRows}${st.quotes.error ? ` error=${st.quotes.error}` : ''}`);
      return `pills=[${pills.join(' / ')}]; ${netNotes.join(' | ')}`;
    });

    await log.step('alert editor: invalid regex rejected in UI, valid regex accepted', async () => {
      await openTab(page, 'alerts');
      const emptyTitle = await page.locator('#trade-panel-alerts .alerts-card .empty-title').first().innerText();
      assert.match(emptyTitle, /Keine Alerts/);
      await openNewAlert(page);
      await page.locator('#alert-name').fill('QA Regex Alert');
      await page.locator('.alert-editor .segmented[aria-label="Vergleich"] button').filter({ hasText: /^\s*Regex\s*$/ }).click();
      await page.locator('#alert-pattern').fill('(');
      await sleep(250);
      const err = page.locator('.alert-inline-error[role="alert"]');
      await err.waitFor({ state: 'visible', timeout: 3000 });
      const errText = (await err.innerText()).trim();
      assert.match(errText, /Ungültiger regulärer Ausdruck/);
      const createBtn = page.locator('.alert-editor-foot button.btn-primary');
      assert.equal(await createBtn.isDisabled(), true, 'create must be disabled for an invalid regex');
      assert.ok(await page.locator('#alert-pattern').evaluate((el) => el.classList.contains('is-invalid')), 'pattern textarea should get invalid styling');
      await page.locator('#alert-pattern').fill('ecto|chaos');
      await sleep(250);
      assert.equal(await err.count(), 0, 'regex error still shown for valid pattern');
      assert.equal(await createBtn.isEnabled(), true);
      await createBtn.click();
      await page.locator('.alert-rule .alert-rule-name').filter({ hasText: 'QA Regex Alert' }).first().waitFor({ state: 'visible', timeout: 5000 });
      await sleep(300);
      let alerts = readConfig(ctx.userData).trade.alerts;
      assert.equal(alerts.length, 1);
      assert.equal(alerts[0].name, 'QA Regex Alert');
      assert.equal(alerts[0].mode, 'regex');
      assert.equal(alerts[0].pattern, 'ecto|chaos');
      assert.equal(alerts[0].enabled, true);
      const meta = (await page.locator('.alert-rule .alert-pattern-preview').first().innerText()).trim();
      assert.equal(meta, '/ecto|chaos/i');
      return `invalid "(" → "${errText}" + create disabled; valid → rule "${alerts[0].name}" (${meta})`;
    });

    await log.step('create contains alert → appears + persisted to config.json', async () => {
      await createAlert(page, { name: 'QA Ecto Alert', pattern: 'ecto' });
      const alerts = readConfig(ctx.userData).trade.alerts;
      assert.equal(alerts.length, 2);
      const a = alerts.find((x) => x.name === 'QA Ecto Alert');
      assert.ok(a, 'contains alert missing in config');
      assert.equal(a.mode, 'contains');
      assert.equal(a.pattern, 'ecto');
      assert.equal(a.enabled, true);
      const names = (await page.locator('.alert-rule .alert-rule-name').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(names.sort(), ['QA Ecto Alert', 'QA Regex Alert']);
      const sub = (await page.locator('#trade-tab-alerts').innerText()).replace(/\s+/g, ' ').trim();
      assert.match(sub, /Alerts\s*2/);
      return `2 rules listed (${names.join(', ')}), tab count badge = 2`;
    });

    await log.step('alerts + rules survive app restart', async () => {
      const old = ctx;
      ctx = await relaunch(ctx);
      carryErrors(old, ctx);
      page = ctx.page;
      await waitReady(page);
      await navTo(page, 'trade');
      await openTab(page, 'alerts');
      const names = (await page.locator('.alert-rule .alert-rule-name').allInnerTexts()).map((s) => s.trim()).sort();
      assert.deepEqual(names, ['QA Ecto Alert', 'QA Regex Alert']);
      const alerts = readConfig(ctx.userData).trade.alerts;
      assert.equal(alerts.length, 2);
      return `after restart: ${names.join(', ')}`;
    });

    await log.step('delete alerts with confirm → removed from UI + config.json', async () => {
      await deleteAlert(page, 'QA Ecto Alert');
      let alerts = readConfig(ctx.userData).trade.alerts;
      assert.deepEqual(alerts.map((a) => a.name), ['QA Regex Alert']);
      await deleteAlert(page, 'QA Regex Alert');
      alerts = readConfig(ctx.userData).trade.alerts;
      assert.equal(alerts.length, 0);
      await sleep(300);
      const empty = (await page.locator('#trade-panel-alerts .alerts-card .empty-title').first().innerText()).trim();
      assert.match(empty, /Keine Alerts/);
      return 'both rules deleted with confirmation, empty state restored';
    });

    await log.step('no console errors / page errors during feed + reconnect wait', async () => {
      // give WS reconnect a moment; any errors logged here would be captured
      await sleep(1200);
      assert.deepEqual(ctx.pageErrors, []);
      assert.deepEqual(ctx.consoleErrors, []);
      return `consoleErrors=0 pageErrors=0 externalNetworkNoise=${ctx.networkErrors.length}`;
    });

    for (const n of netNotes) log.note(n);
    if (ctx.networkErrors.length) log.note(`external network console noise (tolerated): ${ctx.networkErrors.slice(0, 3).map((e) => e.text.slice(0, 120)).join(' || ')}`);
  } finally {
    await closeApp(ctx);
  }
  return log.summary();
}

if (process.argv[1] && process.argv[1].endsWith('04-trade-alerts.mjs')) {
  const s = await run();
  console.log(`\n${s.name}: ${s.pass} passed, ${s.fail} failed`);
  process.exit(s.fail ? 1 : 0);
}
