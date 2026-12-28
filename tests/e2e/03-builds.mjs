// Flow 3 — Builds: create, attributes, skill picker, save, copy template, reference import, delete, persistence
import {
  launchApp,
  closeApp,
  relaunch,
  carryErrors,
  waitReady,
  dismissOnboardingIfPresent,
  navTo,
  createLogger,
  readUserFile,
  sleep,
  assert,
} from './lib/harness.mjs';

const REF_CODE = 'OwFj0xfzITOMMMHMie4O0kxZ6PA';

function readBuilds(userData) {
  const raw = readUserFile(userData, 'builds.json');
  return raw ? JSON.parse(raw) : [];
}

async function pickProfession(page, kindLabel, optionName) {
  await page.locator(`.prof-picker button.prof-picker-btn[aria-label="${kindLabel}"]`).click();
  const menu = page.locator('.prof-menu[role="listbox"]');
  await menu.waitFor({ state: 'visible', timeout: 3000 });
  const opt = menu.locator('button.prof-option').filter({ has: page.locator('.prof-option-name', { hasText: new RegExp(`^${optionName}$`) }) });
  await opt.first().click();
  await page.waitForFunction((n) => !document.querySelector('.prof-menu'), optionName, { timeout: 3000 }).catch(() => {});
  await sleep(200);
}

async function pickSkill(page, searchTerm, expectName) {
  const input = page.locator('.skill-picker-modal input[aria-label="Skills durchsuchen"]');
  await input.fill(searchTerm);
  await sleep(300);
  const first = page.locator('.skill-picker-modal .picker-row').first();
  await first.waitFor({ state: 'visible', timeout: 4000 });
  const name = (await first.locator('.picker-row-name .truncate').innerText()).trim();
  assert.match(name, new RegExp(expectName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), `skill search "${searchTerm}" first result was "${name}"`);
  await first.click();
  await sleep(300);
  return name;
}

async function saveVisibleBuild(page, expectedName) {
  const save = page.locator('.editor-actions button').filter({ hasText: 'Speichern' }).first();
  await save.waitFor({ state: 'visible', timeout: 4000 });
  await page.waitForFunction(() => {
    const btns = [...document.querySelectorAll('.editor-actions button')];
    const b = btns.find((x) => /Speichern/.test(x.textContent || ''));
    return b && !b.disabled;
  }, null, { timeout: 4000 });
  await save.click();
  await page.waitForFunction(
    (n) => {
      const items = [...document.querySelectorAll('.library-item .library-item-name')];
      return items.some((el) => (el.textContent || '').trim() === n);
    },
    expectedName,
    { timeout: 6000 },
  );
  await sleep(250);
}

async function deleteVisibleBuild(page) {
  await page.locator('.editor-actions button[aria-label="Build löschen"]').click();
  const dialog = page.locator('#confirm-dialog-title');
  await dialog.waitFor({ state: 'visible', timeout: 3000 });
  assert.match(await dialog.innerText(), /Build löschen/);
  await page.locator('.confirm-actions button').filter({ hasText: 'Endgültig löschen' }).click();
  await dialog.waitFor({ state: 'hidden', timeout: 5000 });
  await sleep(350);
}

export async function run() {
  const log = createLogger('03-builds');
  let ctx = await launchApp({ tag: 'builds' });
  try {
    let page = ctx.page;
    await waitReady(page);
    await dismissOnboardingIfPresent(page);
    await navTo(page, 'builds');

    await log.step('empty library + empty editor import field present', async () => {
      const emptyTitle = (await page.locator('.builds-library .empty-title').innerText()).trim();
      assert.equal(emptyTitle, 'Noch keine Builds');
      assert.equal(await page.locator('#empty-import-code').count(), 1);
      const countText = (await page.locator('.library-count').innerText()).trim();
      assert.equal(countText, '0 gespeicherte Builds');
      return `library empty ("${countText}"), import field visible in empty editor`;
    });

    await log.step(`reference template ${REF_CODE} imports into a new build`, async () => {
      await page.locator('#empty-import-code').fill(REF_CODE);
      await page.locator('.editor-empty-import button').filter({ hasText: 'Übernehmen' }).click();
      await page.locator('.editor-name').waitFor({ state: 'visible', timeout: 5000 });
      await sleep(400);
      const code = (await page.locator('.template-code').innerText()).trim();
      assert.match(code, /^[A-Za-z0-9+/=]{10,}$/);
      assert.equal(code, REF_CODE, 're-encoded template differs from imported reference');
      const filled = await page.locator('.skill-slot-filled').count();
      assert.equal(filled, 8, `expected 8 filled skills after import, got ${filled}`);
      const skillsText = await page.locator('.editor-validation').innerText();
      assert.match(skillsText, /8 von 8 Skills belegt/);
      const importedName = await page.locator('.editor-name').inputValue();
      assert.equal(importedName, 'Importierter Build');
      await page.locator('.editor-name').fill('QA Referenz-Build');
      await saveVisibleBuild(page, 'QA Referenz-Build');
      const builds = readBuilds(ctx.userData);
      assert.equal(builds.length, 1);
      assert.equal(builds[0].name, 'QA Referenz-Build');
      assert.equal(builds[0].code, REF_CODE, 'saved code differs from reference');
      assert.equal(builds[0].skills.filter((s) => s > 0).length, 8);
      assert.ok(builds[0].attributes.length >= 1, 'reference build should carry attributes');
      return `decoded → ${filled} skills, ${builds[0].usedPoints} attribute points, professions ${builds[0].primary}/${builds[0].secondary}, saved code identical`;
    });

    await log.step('create new build: name, professions, attribute steppers update budget', async () => {
      await page.locator('.library-head button').filter({ hasText: 'Neu' }).click();
      await page.locator('.editor-name').waitFor({ state: 'visible', timeout: 4000 });
      const before = (await page.locator('.budget-value').innerText()).replace(/\s+/g, ' ').trim();
      assert.equal(before, '0 / 200');
      await page.locator('.editor-name').fill('QA Prüfbuild');
      await pickProfession(page, 'Hauptprofession', 'Elementalist');
      await pickProfession(page, 'Zweitprofession', 'Mesmer');
      // primary: Fire Magic 4 ranks = 1+2+3+4 = 10 points
      const fireUp = page.locator('button[aria-label="Fire Magic erhöhen"]');
      assert.equal(await fireUp.count(), 1);
      for (let i = 0; i < 4; i++) {
        await fireUp.click();
        await sleep(80);
      }
      let budget = (await page.locator('.budget-value').innerText()).replace(/\s+/g, ' ').trim();
      assert.equal(budget, '10 / 200');
      // secondary: Domination Magic 2 ranks = 1+2 = 3 points → 13
      const domUp = page.locator('button[aria-label="Domination Magic erhöhen"]');
      assert.equal(await domUp.count(), 1);
      for (let i = 0; i < 2; i++) {
        await domUp.click();
        await sleep(80);
      }
      budget = (await page.locator('.budget-value').innerText()).replace(/\s+/g, ' ').trim();
      assert.equal(budget, '13 / 200');
      // decrement works
      await page.locator('button[aria-label="Domination Magic verringern"]').click();
      await sleep(120);
      budget = (await page.locator('.budget-value').innerText()).replace(/\s+/g, ' ').trim();
      assert.equal(budget, '11 / 200');
      await domUp.click();
      await sleep(120);
      budget = (await page.locator('.budget-value').innerText()).replace(/\s+/g, ' ').trim();
      assert.equal(budget, '13 / 200');
      const unsaved = await page.locator('.editor-dirty').count();
      assert.equal(unsaved, 1, 'unsaved badge missing');
      return `Elementalist/Mesmer, Fire Magic 4 + Domination Magic 2 → budget ${budget} (steppers live)`;
    });

    await log.step('skill picker: pick 4 skills via search, list shows them', async () => {
      await page.locator('.skill-slot-empty').first().click();
      await page.locator('#skill-picker-title').waitFor({ state: 'visible', timeout: 4000 });
      const picked = [];
      picked.push(await pickSkill(page, 'Fireball', 'Fireball'));
      picked.push(await pickSkill(page, 'Fire Attunement', 'Fire Attunement'));
      picked.push(await pickSkill(page, 'Empathy', 'Empathy'));
      picked.push(await pickSkill(page, 'Chaos Storm', 'Chaos Storm'));
      await sleep(300);
      const filled = await page.locator('.skill-slot-filled').count();
      assert.equal(filled, 4, `expected 4 filled slots, got ${filled}`);
      // close picker
      await page.locator('.skill-picker-modal button[aria-label="Schließen"]').click();
      await page.locator('#skill-picker-title').waitFor({ state: 'hidden', timeout: 3000 });
      const names = await page.locator('.skill-slot-filled .skill-slot-name').allInnerTexts();
      const joined = names.join(' | ');
      for (const n of ['Fireball', 'Fire Attunement', 'Empathy', 'Chaos Storm']) assert.match(joined, new RegExp(n));
      assert.match(await page.locator('.editor-validation').innerText(), /4 von 8 Skills belegt/);
      return `picked: ${picked.join(', ')}`;
    });

    await log.step('save build → card appears in library, builds.json persisted', async () => {
      // add a tag + notes to exercise those fields too
      await page.locator('.editor-tags input, .editor-notes-grid input[aria-label], textarea.editor-notes').first().waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
      const notes = page.locator('textarea.editor-notes');
      if (await notes.count()) await notes.first().fill('QA-Notiz: Feuer + Dominanz.');
      await saveVisibleBuild(page, 'QA Prüfbuild');
      const builds = readBuilds(ctx.userData);
      const b = builds.find((x) => x.name === 'QA Prüfbuild');
      assert.ok(b, 'build not found in builds.json');
      assert.equal(b.primary, 6, 'primary should be Elementalist (6)');
      assert.equal(b.secondary, 5, 'secondary should be Mesmer (5)');
      assert.equal(b.skills.filter((s) => s > 0).length, 4);
      assert.deepEqual(b.skills.slice(0, 4), [186, 184, 26, 77]);
      assert.equal(b.usedPoints, 13);
      const attrs = Object.fromEntries(b.attributes.map((a) => [a.attributeId, a.rank]));
      assert.equal(attrs[10], 4, 'Fire Magic rank');
      assert.equal(attrs[2], 2, 'Domination Magic rank');
      assert.equal(builds.length, 2);
      const libCount = (await page.locator('.library-count').innerText()).trim();
      assert.equal(libCount, '2 gespeicherte Builds');
      return `saved "${b.name}" id=${b.id.slice(0, 8)}… code=${b.code} usedPoints=${b.usedPoints}`;
    });

    await log.step('copy template code → clipboard matches valid template format', async () => {
      const code = (await page.locator('.template-code').innerText()).trim();
      assert.match(code, /^[A-Za-z0-9+/=]{10,}$/);
      await page.locator('.template-bar button[aria-label="Template-Code kopieren"]').click();
      await sleep(500);
      const clip = await ctx.electronApp.evaluate(({ clipboard }) => clipboard.readText());
      assert.equal(clip, code, 'clipboard content differs from displayed template code');
      assert.match(clip, /^[A-Za-z0-9+/=]{10,}$/);
      const copiedBtn = await page.locator('.template-bar button[aria-label="Kopiert"]').count();
      return `code ${code} (${code.length} chars) copied; clipboard read back identical; copied-state=${copiedBtn > 0}`;
    });

    await log.step('delete build with confirm → library + builds.json updated', async () => {
      // The saved draft is still selected; delete it.
      const title = await page.locator('.editor-name').inputValue();
      assert.equal(title, 'QA Prüfbuild');
      await deleteVisibleBuild(page);
      const builds = readBuilds(ctx.userData);
      assert.deepEqual(builds.map((b) => b.name), ['QA Referenz-Build']);
      const items = await page.locator('.library-item .library-item-name').allInnerTexts();
      assert.deepEqual(items.map((s) => s.trim()), ['QA Referenz-Build']);
      return `after confirm: ${builds.length} build left (${builds[0].name})`;
    });

    await log.step('restart → build persists; delete remaining → restart → gone', async () => {
      const old = ctx;
      ctx = await relaunch(ctx);
      carryErrors(old, ctx);
      page = ctx.page;
      await waitReady(page);
      assert.equal(await page.locator('#onboarding-title').count(), 0, 'onboarding shown again after build saved');
      await navTo(page, 'builds');
      await page.waitForSelector('.library-item', { timeout: 5000 });
      let items = (await page.locator('.library-item .library-item-name').allInnerTexts()).map((s) => s.trim());
      assert.deepEqual(items, ['QA Referenz-Build']);
      // library auto-selects the build; template code matches reference
      const code = (await page.locator('.template-code').innerText()).trim();
      assert.equal(code, REF_CODE);
      await deleteVisibleBuild(page);
      assert.equal(readBuilds(ctx.userData).length, 0);
      const old2 = ctx;
      ctx = await relaunch(ctx);
      carryErrors(old2, ctx);
      page = ctx.page;
      await waitReady(page);
      await navTo(page, 'builds');
      await sleep(400);
      const empty = (await page.locator('.builds-library .empty-title').innerText()).trim();
      assert.equal(empty, 'Noch keine Builds');
      assert.equal(readBuilds(ctx.userData).length, 0);
      return 'persisted after restart, deleted, gone after second restart';
    });

    await log.step('no console errors / page errors', async () => {
      await sleep(300);
      assert.deepEqual(ctx.pageErrors, []);
      assert.deepEqual(ctx.consoleErrors, []);
      return `consoleErrors=0 pageErrors=0 networkNoise=${ctx.networkErrors.length}`;
    });
  } finally {
    await closeApp(ctx);
  }
  return log.summary();
}

if (process.argv[1] && process.argv[1].endsWith('03-builds.mjs')) {
  const s = await run();
  console.log(`\n${s.name}: ${s.pass} passed, ${s.fail} failed`);
  process.exit(s.fail ? 1 : 0);
}
