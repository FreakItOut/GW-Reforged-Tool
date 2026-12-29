// Runs all real-Electron E2E flows sequentially and writes docs/qa/last-run.json.
// Usage: node tests/e2e/run-all.mjs [--only=01,03] [--skip=09] [--smoke]
//   --smoke  fast GUI-safe CI subset (flows 01, 02, 03, 07, 12; ~2 min, no screenshot/updater/mock-bridge flows)
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertBuildExists, cleanupDevElectronStartMenuShortcut, inspectStartMenuForStableAumid, ROOT } from './lib/harness.mjs';
import { checkReleaseShots } from './check-shots.mjs';

const electronVersion = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
  } catch {
    return null;
  }
})();

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const FLOWS = [
  ['01', 'boot-shell', './01-boot-shell.mjs'],
  ['02', 'theme-i18n', './02-theme-i18n.mjs'],
  ['03', 'builds', './03-builds.mjs'],
  ['04', 'trade-alerts', './04-trade-alerts.mjs'],
  ['05', 'mods-readonly', './05-mods-readonly.mjs'],
  ['06', 'kompass-hud', './06-kompass-hud.mjs'],
  ['07', 'settings', './07-settings.mjs'],
  ['08', 'persistence', './08-persistence.mjs'],
  ['09', 'screenshots', './09-screenshots.mjs'],
  ['10', 'bridge-api', './10-bridge-api.mjs'],
  ['11', 'updater', './11-updater.mjs'],
  ['12', 'v100-features', './12-v100-features.mjs'],
];

// Fast, GUI-safe CI subset for nightly/manual GitHub Actions (Windows): no screenshot flow, no mock
// bridge/native binary, no local update server; network calls are tolerant/offline-safe.
const SMOKE_FLOWS = ['01', '02', '03', '07', '12'];

const args = process.argv.slice(2);
const smoke = args.includes('--smoke');
const onlyArg = (args.find((a) => a.startsWith('--only=')) ?? '').replace('--only=', '').split(',').filter(Boolean);
const only = onlyArg.length > 0 ? onlyArg : smoke ? SMOKE_FLOWS : [];
const skip = (args.find((a) => a.startsWith('--skip=')) ?? '').replace('--skip=', '').split(',').filter(Boolean);

assertBuildExists();
if (smoke) console.log(`Smoke subset: flows ${only.join(', ')}`);

const summaries = [];
const startedAll = Date.now();
for (const [id, name, file] of FLOWS) {
  if (only.length && !only.includes(id)) continue;
  if (skip.includes(id)) {
    console.log(`\n━━━ Flow ${id} ${name} — skipped ━━━`);
    continue;
  }
  console.log(`\n━━━ Flow ${id} ${name} ━━━`);
  const t0 = Date.now();
  try {
    const mod = await import(file);
    const summary = await mod.run();
    summaries.push({ ...summary, id, durationMs: Date.now() - t0 });
  } catch (err) {
    console.error(`Flow ${id} crashed:`, err && err.stack ? err.stack : err);
    summaries.push({
      id,
      name,
      pass: 0,
      fail: 1,
      skip: 0,
      durationMs: Date.now() - t0,
      results: [{ step: 'flow crashed', status: 'fail', detail: String(err && err.message ? err.message : err) }],
    });
  }
}

// v1.1.0 Start Menu cleanup: E2E/dev launches may leave a dev-only `Electron.lnk` pointing at this
// repo's electron.exe. Delete ONLY that shortcut (unrelated Electron.lnk shortcuts stay untouched).
const startMenuCleanup = cleanupDevElectronStartMenuShortcut(ROOT);
if (startMenuCleanup.skipped) {
  console.log(`\nStart Menu cleanup skipped: ${startMenuCleanup.reason}`);
} else if (startMenuCleanup.removed) {
  console.log(`\nNOTE Start Menu cleanup: removed dev-only Electron.lnk (${startMenuCleanup.lnkPath}, target ${startMenuCleanup.target})`);
} else if (startMenuCleanup.existed) {
  console.log(`\nNOTE Start Menu cleanup: left Electron.lnk untouched (${startMenuCleanup.reason}; target=${startMenuCleanup.target ?? 'unknown'})`);
} else {
  console.log('\nStart Menu cleanup: no dev-only Electron.lnk present');
}

// Anti-regression guard (v1.1.0 taskbar icon): unpackaged E2E launches must not leave a Start Menu
// shortcut carrying the stable packaged AUMID that points at node_modules\electron\dist\electron.exe.
const startMenuGuard = inspectStartMenuForStableAumid();
if (startMenuGuard.skipped) {
  console.log(`\nStart Menu AUMID guard skipped: ${startMenuGuard.reason}`);
} else if (startMenuGuard.violations.length > 0) {
  console.error(`\nStart Menu AUMID guard FAILED: stable AUMID on electron.exe shortcut(s): ${startMenuGuard.violations.join(', ')}`);
} else {
  console.log(`\nStart Menu AUMID guard OK: scanned ${startMenuGuard.lnkCount} .lnk file(s) in "${startMenuGuard.dir}" — no shortcut carries the stable AUMID on electron.exe`);
}

// Curated release screenshot check (docs/screenshots/v1.1.0/{de,en}): only meaningful when both the
// screenshot flow (09) and the bridge flow (10) ran in this invocation (e.g. skipped for --smoke/--only).
const ranIds = new Set(summaries.map((s) => s.id));
let releaseShots;
if (ranIds.has('09') && ranIds.has('10')) {
  releaseShots = checkReleaseShots();
  if (releaseShots.ok) {
    console.log(`Release shots check OK: ${releaseShots.found}/${releaseShots.expected} PNGs (1440x900, 50 KB-2 MB), ${releaseShots.pairsCompared} DE/EN pairs differ`);
  } else {
    console.error(`Release shots check FAILED (${releaseShots.errors.length} error(s)): ${releaseShots.errors.join('; ')}`);
  }
} else {
  releaseShots = { skipped: true, reason: 'flows 09 + 10 did not both run in this invocation', expected: 20, found: 0, errors: [] };
  console.log(`Release shots check skipped: ${releaseShots.reason}`);
}

const totals = summaries.reduce(
  (acc, s) => {
    acc.pass += s.pass;
    acc.fail += s.fail;
    acc.skip += s.skip;
    return acc;
  },
  { pass: 0, fail: 0, skip: 0 },
);

console.log('\n════════════════════════════════════════════');
for (const s of summaries) {
  console.log(`${s.id ?? '  '} ${s.name.padEnd(16)} ${String(s.pass).padStart(2)} passed, ${String(s.fail).padStart(2)} failed, ${s.skip} skipped  (${(s.durationMs / 1000).toFixed(1)}s)`);
}
console.log(`TOTAL ${totals.pass} passed, ${totals.fail} failed, ${totals.skip} skipped in ${((Date.now() - startedAll) / 1000).toFixed(1)}s`);

const outDir = path.join(ROOT, 'docs', 'qa');
await fsp.mkdir(outDir, { recursive: true });
const report = {
  generatedAt: new Date().toISOString(),
  electron: electronVersion,
  node: process.versions.node,
  totals,
  smoke,
  releaseShots,
  startMenuCleanup,
  startMenuGuard,
  flows: summaries.map((s) => ({
    id: s.id,
    name: s.name,
    pass: s.pass,
    fail: s.fail,
    skip: s.skip,
    durationMs: s.durationMs,
    results: s.results,
  })),
};
await fsp.writeFile(path.join(outDir, 'last-run.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(`summary written to docs/qa/last-run.json`);
process.exit(
  totals.fail > 0 || (!startMenuGuard.skipped && startMenuGuard.violations.length > 0) || (!releaseShots.skipped && !releaseShots.ok)
    ? 1
    : 0,
);
