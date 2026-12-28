// Flow 5 — Mods view, READ-ONLY: 5 tool cards, states, conflict/status area, TPF empty state
// NOTE: never triggers install/update/uninstall/enable/apply/restore/import/openFolder on the real system.
import {
  launchApp,
  closeApp,
  waitReady,
  dismissOnboardingIfPresent,
  navTo,
  rpc,
  createLogger,
  inspectView,
  sleep,
  assert,
} from './lib/harness.mjs';

export async function run() {
  const log = createLogger('05-mods-readonly');
  const ctx = await launchApp({ tag: 'mods' });
  try {
    const page = ctx.page;
    await waitReady(page);
    await dismissOnboardingIfPresent(page);
    await navTo(page, 'mods');

    let state;
    await log.step('mods:getState reports 5 tools, clean profile (nothing installed/staged)', async () => {
      state = await rpc(page, 'mods:getState');
      assert.equal(state.tools.length, 5);
      const ids = state.tools.map((t) => t.id).sort();
      assert.deepEqual(ids, ['dsoal', 'dxvk', 'gmod', 'gwtoolbox', 'reshade']);
      // isolated userData: tools/tpf/backups live under the temp dir, so all must be pristine
      for (const t of state.tools) {
        assert.equal(t.installed, false, `${t.id} unexpectedly installed in temp profile`);
        assert.equal(t.enabled, false, `${t.id} unexpectedly enabled`);
        assert.equal(t.applied, false, `${t.id} unexpectedly applied`);
      }
      assert.equal(state.tpfMods.length, 0);
      assert.equal(state.backups.length, 0);
      assert.equal(state.needsApply, false);
      assert.equal(state.appliedAt, null);
      return `gameDir=${state.gameDir} conflicts=${JSON.stringify(state.conflicts.map((c) => c.kind))} tools=${state.tools.map((t) => `${t.id}:${t.installed ? 'installed' : 'not-installed'}/${t.enabled ? 'on' : 'off'}`).join(' ')}`;
    });

    await log.step('5 tool cards render with expected names, states, targets, sources', async () => {
      const cards = page.locator('.mods-grid article.mod-card');
      const count = await cards.count();
      assert.equal(count, 5, `expected 5 mod cards, got ${count}`);
      const expectedNames = { gwtoolbox: 'GWToolbox++', gmod: 'gMod', dxvk: 'DXVK', reshade: 'ReShade', dsoal: 'DSOAL' };
      // card order matches the backend tool order
      for (let i = 0; i < 5; i++) {
        const tool = state.tools[i];
        const card = cards.nth(i);
        const name = (await card.locator('.mod-name').innerText()).trim();
        assert.equal(name, expectedNames[tool.id], `card ${i} name mismatch`);
        const badge = (await card.locator('.mod-head .badge').first().innerText()).trim();
        const expectedBadge = tool.error && !tool.installed ? 'Fehler' : !tool.installed ? 'Nicht installiert' : tool.updateAvailable ? 'Update verfügbar' : 'Installiert';
        assert.equal(badge, expectedBadge, `${tool.id} badge`);
        assert.equal(badge, 'Nicht installiert');
        // type + target + source meta
        const meta = (await card.locator('.mod-meta').innerText()).replace(/\s+/g, ' ');
        const expectedTarget = tool.proxyTarget ?? '–';
        assert.ok(meta.includes(expectedTarget), `${tool.id} meta missing target ${expectedTarget}: ${meta}`);
        assert.ok(meta.includes(tool.installMode === 'manual' ? 'Manueller Import' : 'Automatisch'), `${tool.id} meta source mismatch: ${meta}`);
        assert.ok(meta.includes(tool.kind === 'loader' ? 'Loader' : 'D3D9-Proxy') || tool.id === 'dsoal', `${tool.id} meta kind: ${meta}`);
        // primary action label (not clicked)
        const primary = (await card.locator('.mod-actions .btn').first().innerText()).trim();
        const expectedAction = tool.installMode === 'manual' ? 'DLL importieren' : 'Installieren';
        assert.equal(primary, expectedAction, `${tool.id} primary action label`);
        // source link icon button present
        assert.equal(await card.locator('.mod-actions .icon-btn').count(), 1, `${tool.id} source link missing`);
        // no enable toggle is shown for a non-installed tool
        assert.equal(await card.locator('.mod-actions .toggle').count(), 0, `${tool.id} toggle shown while not installed`);
        // tagline exposes the full text as tooltip when ellipsized (narrow windows)
        const tagline = card.locator('.mod-tagline');
        const tagText = (await tagline.innerText()).trim();
        assert.ok(tagText.length > 0, `${tool.id} tagline empty`);
        assert.equal(await tagline.getAttribute('title'), tagText, `${tool.id} tagline tooltip missing/mismatched`);
        // description tooltip
        const descText = (await card.locator('.mod-desc').innerText()).trim();
        assert.equal(await card.locator('.mod-desc').getAttribute('title'), descText, `${tool.id} description tooltip missing/mismatched`);
      }
      return `cards: ${(await cards.locator('.mod-name').allInnerTexts()).map((s) => s.trim()).join(', ')} — all "Nicht installiert"`;
    });

    await log.step('conflict / status area + "Loadout anwenden" state', async () => {
      const chip = page.locator('.mods-status-chip');
      assert.equal(await chip.count(), 1);
      const chipText = (await chip.innerText()).replace(/\s+/g, ' ').trim();
      assert.equal(chipText, 'Kein Loadout angewendet', 'clean profile (never applied) should show the neutral no-loadout state');
      assert.ok(await chip.evaluate((el) => el.classList.contains('is-neutral')), 'status chip should use neutral tone when appliedAt is null');
      const applyWrap = page.locator('.page-actions span[title]');
      const applyTitle = await applyWrap.first().getAttribute('title');
      const applyBtn = page.locator('.page-actions button').filter({ hasText: 'Loadout anwenden' });
      assert.equal(await applyBtn.count(), 1);
      assert.equal(await applyBtn.isDisabled(), true, 'apply must be disabled when nothing is staged');
      assert.equal(applyTitle, 'Aktiviere zuerst mindestens ein Tool oder einen Texturmod.');
      // conflicts from state must be reflected: on a clean profile with nothing staged there are none
      assert.equal(state.conflicts.length, 0, `unexpected conflicts: ${JSON.stringify(state.conflicts)}`);
      assert.equal(await page.locator('.callout-danger, .conflict-banner').count(), 0, 'conflict banner rendered without conflicts');
      // safety explanation is visible and mentions the explicit apply step
      const safety = (await page.locator('.mods-safety').innerText()).replace(/\s+/g, ' ');
      assert.match(safety, /Loadout anwenden/);
      assert.match(safety, /gesichert|Originale/i);
      return `chip "${chipText}", apply disabled with hint "${applyTitle}", conflicts=0, safety callout present`;
    });

    await log.step('TPF library + backups sections show empty states', async () => {
      const tpf = page.locator('.tpf-card');
      assert.equal(await tpf.count(), 1);
      assert.equal((await tpf.locator('.empty-title').innerText()).trim(), 'Noch keine Textur-Mods');
      assert.equal(await tpf.locator('button').filter({ hasText: 'TPF importieren' }).count(), 2);
      assert.equal(await tpf.locator('input[aria-label="Texturmods durchsuchen …"]').count(), 1);
      const backup = page.locator('.backup-card');
      assert.equal(await backup.count(), 1);
      assert.equal((await backup.locator('.empty-title').innerText()).trim(), 'Noch keine Snapshots');
      const sub = (await backup.locator('.section-actions .badge').innerText()).trim();
      assert.equal(sub, '0 Snapshots');
      return 'TPF "Noch keine Textur-Mods" + Sicherung "Noch keine Snapshots" (0 Snapshots)';
    });

    await log.step('dashboard ModLoadoutCard shows the neutral "never applied" state', async () => {
      await navTo(page, 'dashboard');
      const state = page.locator('.mods-card .mods-state');
      await state.waitFor({ state: 'visible', timeout: 5000 });
      const cls = await state.getAttribute('class');
      assert.match(cls, /\bis-neutral\b/, `expected neutral state class, got "${cls}"`);
      const title = (await state.locator('.mods-state-title').innerText()).trim();
      assert.equal(title, 'Kein Loadout angewendet');
      const sub = (await state.locator('.mods-state-sub').innerText()).trim();
      assert.equal(sub, 'Noch nie angewendet');
      assert.equal(await state.locator('button').count(), 0, 'neutral state must not offer an apply button');
      const rows = (await page.locator('.mods-card .mods-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
      assert.equal(rows.length, 3);
      assert.ok(rows[0].includes('Kein Proxy') && rows[1].includes('Kein Proxy'), `proxy rows: ${rows.join(' | ')}`);
      await navTo(page, 'mods');
      return `is-neutral: "${title}" / "${sub}", no apply CTA, rows: ${rows.join(' · ')}`;
    });

    await log.step('view has no horizontal overflow / offscreen elements', async () => {
      const info = await inspectView(page);
      assert.equal(info.fatal, false);
      assert.equal(info.overflowX, 0);
      assert.deepEqual(info.offscreen, []);
      return `overflowX=0 offscreen=0 headings=${info.headings.length}`;
    });

    await log.step('no console errors / page errors (read-only session, no action triggered)', async () => {
      await sleep(400);
      assert.deepEqual(ctx.pageErrors, []);
      assert.deepEqual(ctx.consoleErrors, []);
      return `consoleErrors=0 pageErrors=0 networkNoise=${ctx.networkErrors.length}`;
    });
  } finally {
    await closeApp(ctx);
  }
  return log.summary();
}

if (process.argv[1] && process.argv[1].endsWith('05-mods-readonly.mjs')) {
  const s = await run();
  console.log(`\n${s.name}: ${s.pass} passed, ${s.fail} failed`);
  process.exit(s.fail ? 1 : 0);
}
