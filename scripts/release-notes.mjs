#!/usr/bin/env node
/**
 * release-notes.mjs - derive release notes from CHANGELOG.md for the auto-updater and GitHub Releases.
 *
 * Usage:
 *   node scripts/release-notes.mjs --version 1.0.0
 *        [--changelog CHANGELOG.md] [--release-dir release] [--repo FreakItOut/GW-Reforged-Tool]
 *        [--tag v1.0.0] [--ascii-out release/latest-notes.txt] [--body-out release/release-body.md]
 *
 * Outputs:
 *   --ascii-out  one line "v<version>" followed by ASCII-only bullet lines extracted from the
 *                 `## [<version>]` section of CHANGELOG.md (fallback: a short generated line).
 *                 Suitable for `scripts/make-update-manifest.mjs --notes-file`.
 *   --body-out   bilingual (German + English) GitHub release body: changelog section as Markdown,
 *                 download table (sizes + SHA-256 from --release-dir when present), checksum file and
 *                 auto-update manifest links, plus the standard unsigned-build / version notes.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

function fail(message) {
  console.error(`[FAIL] ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const opts = {
    version: null,
    changelog: 'CHANGELOG.md',
    releaseDir: 'release',
    repo: 'FreakItOut/GW-Reforged-Tool',
    tag: null,
    asciiOut: null,
    bodyOut: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) fail(`${arg} requires a value`);
      return v;
    };
    if (arg === '--version') opts.version = next();
    else if (arg === '--changelog') opts.changelog = next();
    else if (arg === '--release-dir') opts.releaseDir = next();
    else if (arg === '--repo') opts.repo = next();
    else if (arg === '--tag') opts.tag = next();
    else if (arg === '--ascii-out') opts.asciiOut = next();
    else if (arg === '--body-out') opts.bodyOut = next();
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/release-notes.mjs --version <x.y.z> [--ascii-out <file>] [--body-out <file>]');
      process.exit(0);
    } else fail(`unknown argument: ${arg}`);
  }
  if (!opts.version) fail('--version is required');
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(opts.version)) fail(`invalid version: ${opts.version}`);
  if (!opts.tag) opts.tag = `v${opts.version}`;
  return opts;
}

const UMLAUTS = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss' };

function toAscii(input) {
  return String(input)
    .replace(/[äöüÄÖÜß]/g, (c) => UMLAUTS[c] ?? c)
    .replace(/[–—]/g, '-')
    .replace(/[„“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/…/g, '...')
    .replace(/→/g, '->')
    .replace(/≥/g, '>=')
    .replace(/≤/g, '<=')
    .replace(/×/g, 'x')
    .replace(/·/g, '-')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripMarkdown(text) {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[-*]\s+/, '')
    .replace(/^\s*#{1,6}\s+/, '')
    .trim();
}

function extractSection(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const heading = new RegExp(`^##\\s+\\[?${version.replace(/\./g, '\\.')}\\]?(?:\\s|$)`);
  const start = lines.findIndex((l) => heading.test(l));
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return { heading: lines[start], body: lines.slice(start + 1, end).join('\n').trim() };
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex').toUpperCase();
}

function fmtBytes(n) {
  return `${n.toLocaleString('en-US')} B (${(n / 1048576).toFixed(2)} MiB)`;
}

const opts = parseArgs(process.argv.slice(2));
const changelogPath = resolve(opts.changelog);
if (!existsSync(changelogPath)) fail(`changelog not found: ${changelogPath}`);
const changelog = readFileSync(changelogPath, 'utf8');
const section = extractSection(changelog, opts.version);

const bullets = [];
if (section) {
  for (const raw of section.body.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!/^[-*]\s+/.test(trimmed)) continue;
    const clean = toAscii(stripMarkdown(trimmed));
    if (clean) bullets.push(clean.length > 300 ? `${clean.slice(0, 297)}...` : clean);
  }
}

const asciiLines = [`v${opts.version}`];
if (bullets.length) {
  asciiLines.push(...bullets.map((b) => `- ${b}`));
} else {
  asciiLines.push(`- Release ${opts.version}: see CHANGELOG.md for details`);
}
const asciiNotes = `${asciiLines.join('\n')}\n`;
if (/[^\x00-\x7F]/.test(asciiNotes)) fail('ASCII notes contain non-ASCII characters');

if (opts.asciiOut) {
  writeFileSync(resolve(opts.asciiOut), asciiNotes, 'utf8');
  console.log(`[OK] wrote ASCII notes: ${resolve(opts.asciiOut)} (${asciiLines.length} lines)`);
}

if (opts.bodyOut) {
  const baseUrl = `https://github.com/${opts.repo}/releases/download/${opts.tag}/`;
  const releaseDir = resolve(opts.releaseDir);
  const assets = [
    [`GW-Reforged-Tool-${opts.version}-x64.exe`, 'Installer (empfohlen / recommended)', true],
    [`GW-Reforged-Tool-${opts.version}-portable.exe`, 'Portable (nicht fuer Autostart / not for autostart)', true],
    [`GW-Reforged-Tool-${opts.version}-x64.exe.blockmap`, 'Blockmap (optional / metadata)', false],
    ['latest.json', 'Auto-Update-Manifest / manifest', false],
  ];
  const rows = assets.map(([name, desc, isExe]) => {
    const file = join(releaseDir, name);
    const exists = existsSync(file) && statSync(file).isFile();
    const size = exists ? fmtBytes(statSync(file).size) : 'n/a';
    const hash = exists ? `\`${sha256(file)}\`` : 'n/a';
    return `| [${name}](${baseUrl}${name}) | ${desc} | ${size} | ${hash} |`;
  });

  const body = [
    `# GW Reforged Tool ${opts.tag}`,
    '',
    `**Deutsch:** GW Reforged Tool ist ein moderner Desktop-Companion fuer Guild Wars Reforged mit eigener injizierter Live-API **ReforgedBridge**, Mod-Verwaltung, Live-Handel, Builds, Events, Wiki, Fokus-HUD und Auto-Updater im Designsystem „Obsidian & Aurum“ (Deutsch / English, Sprachauswahl direkt in der linken Seitenleiste).`,
    '',
    `**English:** GW Reforged Tool is a modern desktop companion for Guild Wars Reforged with our own injected live API **ReforgedBridge**, mod management, live trade, builds, events, wiki, focus HUD and auto-updater in the "Obsidian & Aurum" design system (German / English, language selector directly in the left sidebar).`,
    '',
    `**Repository / Documentation:** https://github.com/${opts.repo} · [README (Deutsch)](https://github.com/${opts.repo}/blob/main/README.md) · [README (English)](https://github.com/${opts.repo}/blob/main/README.en.md) · [CHANGELOG](https://github.com/${opts.repo}/blob/main/CHANGELOG.md)`,
    '',
    '## Aenderungen / Changes',
    '',
    section ? section.body : `- Release ${opts.version}: see CHANGELOG.md`,
    '',
    '## Download',
    '',
    '| Datei / File | Beschreibung / Description | Groesse / Size | SHA-256 |',
    '|---|---|---|---|',
    ...rows,
    '',
    `Checksums: [SHA256SUMS.txt](${baseUrl}SHA256SUMS.txt) · Auto-Update manifest: [latest.json](${baseUrl}latest.json)`,
    '',
    '**Voraussetzungen / Requirements:** Windows 10/11 x64, Guild Wars (Reforged) installiert - Node.js wird nicht benoetigt / Node.js is not required.',
    '',
    '**Hinweise / Notes:**',
    '- Die Binaries sind unsigniert (kein Code-Signing-Zertifikat) - Windows SmartScreen kann warnen: „Weitere Informationen“ → „Trotzdem ausführen“. / The binaries are unsigned - SmartScreen may warn: "More info" → "Run anyway".',
    ...(opts.version === '1.0.0'
      ? [
          '- 1.0.0 ist ein Versions-Neustart: bestehende 1.2.x- oder alte interne 1.0.0-Installationen benoetigen einmalig eine manuelle Installation; danach laufen 1.0.x-Updates ueber den eingebauten Updater (`latest.json`). / 1.0.0 is a version reset: existing 1.2.x or old internal 1.0.0 installs need one manual installation; afterwards 1.0.x updates work via the built-in updater (`latest.json`).',
        ]
      : []),
    '- Die Portable-Version entpackt nach `%TEMP%` und ist nicht fuer Autostart geeignet. / The portable build extracts to `%TEMP%` and is not suitable for autostart.',
    '- Credits: GWCA via GWToolbox++ (gwdevhub/GWToolboxpp, MIT); GWToolbox++, DXVK, ReShade, DSOAL as managed tools. License: MIT. / Fan project - not affiliated with ArenaNet or NCSoft.',
    '',
  ].join('\n');

  writeFileSync(resolve(opts.bodyOut), body, 'utf8');
  console.log(`[OK] wrote release body: ${resolve(opts.bodyOut)}`);
}
