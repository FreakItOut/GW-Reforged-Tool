#!/usr/bin/env node
/**
 * make-update-manifest.mjs - generate the auto-updater manifest (release/latest.json).
 *
 * Reads the app version from package.json and the Windows release artifacts
 * (release/GW-Reforged-Tool-<version>-x64.exe and -portable.exe), computes their
 * byte size + SHA-256 and emits the manifest schema of docs/UPDATE_SPEC.md §2.1:
 *
 *   {
 *     "version": "1.1.0",
 *     "notes": "...",
 *     "publishedAt": "<ISO>",
 *     "assets": {
 *       "installer": { "url": "...", "sizeBytes": N, "sha256": "HEX64" },
 *       "portable":  { "url": "...", "sizeBytes": N, "sha256": "HEX64" }
 *     }
 *   }
 *
 * Reproducible: set SOURCE_DATE_EPOCH to pin publishedAt (otherwise "now").
 *
 * Usage:
 *   node scripts/make-update-manifest.mjs [--notes "<text>" | --notes-file <path>]
 *        [--base-url <url>] [--out <path>] [--release-dir <dir>] [--check]
 *
 *   --base-url   Download base URL for the assets (default:
 *                https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v<version>/)
 *   --out        Manifest output path (default: release/latest.json)
 *   --release-dir Directory with the release artifacts (default: release)
 *   --check      Validate the existing manifest against the files on disk; writes nothing.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const DEFAULT_NOTES = [
  'v1.1.0',
  '- Auto-Updater mit SHA-256-Prüfung',
  '- Nativer Chat',
  '- Effekt-Restzeiten',
  '- NPC- und Item-Namen',
  '- Ping-Anzeige',
  '- Charakterwechsel per Neustart',
  '- UI-Verbesserungen',
].join('\n');

function fail(message) {
  console.error(`[FAIL] ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const opts = { notes: null, notesFile: null, baseUrl: null, out: null, releaseDir: null, check: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) fail(`${arg} requires a value`);
      return v;
    };
    if (arg === '--notes') opts.notes = next();
    else if (arg === '--notes-file') opts.notesFile = next();
    else if (arg === '--base-url') opts.baseUrl = next();
    else if (arg === '--out') opts.out = next();
    else if (arg === '--release-dir') opts.releaseDir = next();
    else if (arg === '--check') opts.check = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/make-update-manifest.mjs [--notes <text>|--notes-file <path>] [--base-url <url>] [--out <path>] [--release-dir <dir>] [--check]');
      process.exit(0);
    } else fail(`unknown argument: ${arg}`);
  }
  return opts;
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex').toUpperCase();
}

const opts = parseArgs(process.argv.slice(2));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;
if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) fail(`invalid package.json version: ${version}`);

const releaseDir = opts.releaseDir ? resolve(opts.releaseDir) : join(ROOT, 'release');
const outPath = opts.out ? resolve(opts.out) : join(ROOT, 'release', 'latest.json');
const baseUrl = (opts.baseUrl ?? `https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v${version}/`).replace(/\/+$/, '') + '/';

let notes = DEFAULT_NOTES;
if (opts.notesFile) {
  const notesPath = resolve(opts.notesFile);
  if (!existsSync(notesPath)) fail(`notes file not found: ${notesPath}`);
  notes = readFileSync(notesPath, 'utf8').trim();
} else if (opts.notes !== null) {
  notes = opts.notes.trim();
}
if (!notes) fail('notes must not be empty');

const assetFiles = {
  installer: `GW-Reforged-Tool-${version}-x64.exe`,
  portable: `GW-Reforged-Tool-${version}-portable.exe`,
};

const assets = {};
for (const [kind, name] of Object.entries(assetFiles)) {
  const path = join(releaseDir, name);
  if (!existsSync(path)) fail(`missing ${kind} artifact: ${path}`);
  const sizeBytes = statSync(path).size;
  if (sizeBytes <= 0) fail(`${kind} artifact is empty: ${path}`);
  const sha256 = sha256File(path);
  if (!/^[0-9A-F]{64}$/.test(sha256)) fail(`${kind} artifact hash invalid: ${sha256}`);
  assets[kind] = { url: new URL(name, baseUrl).toString(), sizeBytes, sha256 };
}

if (opts.check) {
  if (!existsSync(outPath)) fail(`manifest not found: ${outPath}`);
  const manifest = JSON.parse(readFileSync(outPath, 'utf8'));
  const problems = [];
  if (manifest.version !== version) problems.push(`version ${manifest.version} != ${version}`);
  if (typeof manifest.notes !== 'string' || !manifest.notes.trim()) problems.push('notes missing');
  if (Number.isNaN(Date.parse(manifest.publishedAt))) problems.push(`publishedAt invalid: ${manifest.publishedAt}`);
  for (const kind of Object.keys(assets)) {
    const m = manifest.assets?.[kind];
    if (!m) { problems.push(`assets.${kind} missing`); continue; }
    if (m.sizeBytes !== assets[kind].sizeBytes) problems.push(`assets.${kind}.sizeBytes ${m.sizeBytes} != ${assets[kind].sizeBytes}`);
    if (String(m.sha256).toUpperCase() !== assets[kind].sha256) problems.push(`assets.${kind}.sha256 ${m.sha256} != ${assets[kind].sha256}`);
    if (m.url !== assets[kind].url) problems.push(`assets.${kind}.url ${m.url} != ${assets[kind].url}`);
  }
  if (problems.length) fail(`manifest check failed:\n  - ${problems.join('\n  - ')}`);
  console.log(`[PASS] manifest OK: ${outPath}`);
  process.exit(0);
}

const publishedAt = process.env.SOURCE_DATE_EPOCH
  ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000).toISOString()
  : new Date().toISOString();
if (Number.isNaN(Date.parse(publishedAt))) fail(`invalid SOURCE_DATE_EPOCH: ${process.env.SOURCE_DATE_EPOCH}`);

const manifest = { version, notes, publishedAt, assets };
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(`[OK] wrote ${outPath}`);
for (const [kind, a] of Object.entries(assets)) console.log(`  ${kind}: ${a.sizeBytes} B  ${a.sha256}  ${a.url}`);
