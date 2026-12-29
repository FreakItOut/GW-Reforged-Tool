#!/usr/bin/env node
/**
 * make-checksums.mjs - compute SHA-256 checksums for release assets and write SHA256SUMS.txt.
 *
 * Usage:
 *   node scripts/make-checksums.mjs [--out <path>] <file> [<file> ...]
 *   node scripts/make-checksums.mjs --dir release [--out release/SHA256SUMS.txt]
 *
 * - Files are listed by base name, sorted alphabetically (case-insensitive, stable).
 * - Each line uses the standard sha256sum format: "<hex>  <filename>" (lowercase hex, two spaces).
 * - Default output: SHA256SUMS.txt in the directory of the first input file.
 * - Binary assets (installer, portable, blockmap) and latest.json are included;
 *   the checksum file itself and transient metadata (builder-debug.yml, release body/notes) are not.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

function fail(message) {
  console.error(`[FAIL] ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const opts = { out: null, dir: null, files: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out') {
      opts.out = argv[++i];
      if (!opts.out) fail('--out requires a value');
    } else if (arg === '--dir') {
      opts.dir = argv[++i];
      if (!opts.dir) fail('--dir requires a value');
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/make-checksums.mjs [--out <path>] [--dir <dir>] [<file> ...]');
      process.exit(0);
    } else if (arg.startsWith('--')) {
      fail(`unknown argument: ${arg}`);
    } else {
      opts.files.push(arg);
    }
  }
  return opts;
}

function isReleaseAsset(name) {
  return /^(GW-Reforged-Tool-.*\.exe|GW-Reforged-Tool-.*\.exe\.blockmap|latest\.json)$/i.test(name);
}

function sha256(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

const opts = parseArgs(process.argv.slice(2));
let inputs = opts.files.map((f) => resolve(f));

if (opts.dir) {
  const dir = resolve(opts.dir);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) fail(`--dir is not a directory: ${dir}`);
  const fromDir = readdirSync(dir)
    .filter((name) => isReleaseAsset(name))
    .map((name) => join(dir, name));
  inputs = inputs.concat(fromDir);
}

if (inputs.length === 0) fail('no input files given (pass files or --dir <release dir>)');

const seen = new Map();
for (const file of inputs) {
  if (!existsSync(file) || !statSync(file).isFile()) fail(`file not found: ${file}`);
  const name = basename(file);
  if (seen.has(name)) fail(`duplicate file name in inputs: ${name}`);
  seen.set(name, file);
}

const names = [...seen.keys()].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b));
const lines = names.map((name) => `${sha256(seen.get(name))}  ${name}`);

const outPath = opts.out
  ? resolve(opts.out)
  : join(dirname(seen.get(names[0])), 'SHA256SUMS.txt');
writeFileSync(outPath, `${lines.join('\n')}\n`, 'utf8');

console.log(`[OK] wrote ${outPath} (${names.length} file(s))`);
for (const line of lines) console.log(`  ${line}`);
