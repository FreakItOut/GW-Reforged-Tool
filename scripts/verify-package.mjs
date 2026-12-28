#!/usr/bin/env node
/**
 * verify-package.mjs — post-build / post-package verification for GW Reforged Tool.
 *
 * Checks (read-only, no dependencies):
 *   A. Brand assets in resources/ (icon.svg / icon.png 512×512 / icon.ico 7 sizes)
 *   B. Build output in out/ (main, preload, renderer CSP + relative assets + fonts)
 *   C. electron-builder.yml runtime path contract (extraResources → resources/resources/icon.* and native/dist/win-x86 → bridge)
 *   D. Packaged output release/win-unpacked (skipped with --build-only):
 *      - "GW Reforged Tool.exe" exists
 *      - resources/app.asar contains out/main, out/preload, out/renderer, package.json, node_modules/tar
 *      - resources/resources/icon.ico + icon.png match source assets byte-for-byte
 *      - resources/bridge/{refbridge.dll,refbridge-injector.exe,refbridge-mock.exe,refbridge_gwca.dll,README.txt}
 *        match native/dist/win-x86 byte-for-byte with expected PE machines (x86 bridge/injector/gwca, x64 mock),
 *        and no legacy gwca.dll (renamed for GWToolbox coexistence)
 *
 * Usage:
 *   node scripts/verify-package.mjs                  # full check (requires `npm run package` first)
 *   node scripts/verify-package.mjs --build-only     # assets + out/ + config only (no packaging)
 *   node scripts/verify-package.mjs --release <dir>  # verify another unpacked dir
 */
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ICO_SIZES, PNG_SIZE, parseIco, readPngSize } from './build-icons.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const buildOnly = args.includes('--build-only') || args.includes('--skip-packaged');
const releaseArgIndex = args.indexOf('--release');
const RELEASE_DIR = releaseArgIndex >= 0 && args[releaseArgIndex + 1] ? resolve(args[releaseArgIndex + 1]) : join(ROOT, 'release', 'win-unpacked');

const EXPECTED_CSP = {
  'default-src': "'self'",
  'script-src': "'self'",
  'style-src': "'self' 'unsafe-inline'",
  'img-src': "'self' data: https:",
  'font-src': "'self' data:",
  'connect-src': "'self'",
  'media-src': "'self' data: blob:",
  'object-src': "'none'",
  'base-uri': "'none'",
  'form-action': "'none'",
  'frame-src': "'none'",
};

const results = [];
function check(name, fn) {
  try {
    const detail = fn();
    results.push({ level: 'PASS', name, detail: typeof detail === 'string' ? detail : '' });
  } catch (err) {
    results.push({ level: 'FAIL', name, detail: err instanceof Error ? err.message : String(err) });
  }
}
function assert(cond, message) {
  if (!cond) throw new Error(message);
}
function rel(p) {
  return p.startsWith(ROOT) ? p.slice(ROOT.length + 1).replace(/\\/g, '/') : p.replace(/\\/g, '/');
}
function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex').toUpperCase();
}
function readPeMachine(filePath) {
  const fd = openSync(filePath, 'r');
  try {
    const dos = Buffer.alloc(64);
    if (readSync(fd, dos, 0, 64, 0) !== 64 || dos.toString('ascii', 0, 2) !== 'MZ') {
      throw new Error(`${rel(filePath)} is not a PE binary (missing MZ header)`);
    }
    const peOffset = dos.readUInt32LE(0x3c);
    const pe = Buffer.alloc(6);
    if (readSync(fd, pe, 0, 6, peOffset) !== 6 || pe.toString('ascii', 0, 4) !== 'PE\0\0') {
      throw new Error(`${rel(filePath)} has an invalid PE signature`);
    }
    return pe.readUInt16LE(4);
  } finally {
    closeSync(fd);
  }
}

const BRIDGE_SOURCE_DIR = join(ROOT, 'native', 'dist', 'win-x86');
const GWCA_VENDOR_PATH = join(ROOT, 'native', 'vendor', 'refbridge_gwca.dll');
const GWCA_EXPECTED_SHA256 = '791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C';
const BRIDGE_FILES = ['refbridge.dll', 'refbridge-injector.exe', 'refbridge-mock.exe', 'refbridge_gwca.dll', 'README.txt'];
const BRIDGE_PE_MACHINES = {
  'refbridge.dll': 0x014c,
  'refbridge-injector.exe': 0x014c,
  'refbridge_gwca.dll': 0x014c,
  'refbridge-mock.exe': 0x8664,
};

// ───────────────────────────── A. resources/ ─────────────────────────────
const SVG_PATH = join(ROOT, 'resources', 'icon.svg');
const PNG_PATH = join(ROOT, 'resources', 'icon.png');
const ICO_PATH = join(ROOT, 'resources', 'icon.ico');

check('resources/icon.svg exists and is the brand mark', () => {
  assert(existsSync(SVG_PATH), `missing ${rel(SVG_PATH)}`);
  const svg = readFileSync(SVG_PATH, 'utf8');
  assert(svg.includes('viewBox="0 0 32 32"'), 'viewBox is not "0 0 32 32"');
  for (const token of ['#f7dda4', '#e4b45e', '#a8742a', '#221706', '#f3cf8a']) {
    assert(svg.includes(token), `missing brand colour ${token}`);
  }
  for (const d of ['M16 5.4 L26.2 16 L16 26.6 L5.8 16 Z', 'M16 8.6 C18.7 11.7', 'M16 14.6 C17.3 16.2']) {
    assert(svg.includes(d), `missing path "${d}…"`);
  }
  return `${svg.length} bytes, viewBox 0 0 32 32`;
});

check(`resources/icon.png is ${PNG_SIZE}×${PNG_SIZE} RGBA`, () => {
  assert(existsSync(PNG_PATH), `missing ${rel(PNG_PATH)}`);
  const info = readPngSize(readFileSync(PNG_PATH));
  assert(info.width === PNG_SIZE && info.height === PNG_SIZE, `expected ${PNG_SIZE}×${PNG_SIZE}, got ${info.width}×${info.height}`);
  assert(info.bitDepth === 8 && info.colorType === 6, `expected 8-bit RGBA (colour type 6), got ${info.bitDepth}-bit type ${info.colorType}`);
  return `${info.width}×${info.height}, ${info.bitDepth}-bit RGBA, ${statSync(PNG_PATH).size} bytes`;
});

check('resources/icon.ico has all required sizes', () => {
  assert(existsSync(ICO_PATH), `missing ${rel(ICO_PATH)}`);
  const buf = readFileSync(ICO_PATH);
  const entries = parseIco(buf);
  const sizes = entries.map((e) => e.width);
  assert(JSON.stringify(sizes) === JSON.stringify(ICO_SIZES), `expected sizes [${ICO_SIZES.join(',')}], got [${sizes.join(',')}]`);
  for (const e of entries) {
    assert(e.width === e.height, `non-square entry ${e.width}×${e.height}`);
    assert(e.bitCount === 32, `${e.width}px entry is ${e.bitCount}bpp, expected 32bpp`);
  }
  const big = entries.find((e) => e.width === 256);
  assert(big.encoding === 'png', '256px entry should be PNG-encoded');
  const bigPng = readPngSize(buf.subarray(big.offset, big.offset + big.bytes));
  assert(bigPng.width === 256 && bigPng.height === 256, `embedded 256 PNG reports ${bigPng.width}×${bigPng.height}`);
  return `${entries.length} entries: ${entries.map((e) => `${e.width} ${e.encoding}`).join(', ')}; ${buf.length} bytes`;
});

// ───────────────────────────── B. out/ build output ─────────────────────────────
const OUT = join(ROOT, 'out');

check('out/main/index.js and out/preload/index.js exist', () => {
  for (const file of ['out/main/index.js', 'out/preload/index.js']) {
    const p = join(ROOT, file);
    assert(existsSync(p), `missing ${file}`);
    assert(statSync(p).size > 1000, `${file} is unexpectedly small (${statSync(p).size} bytes)`);
  }
  return 'main + preload present';
});

check('out/preload/index.js only requires "electron"', () => {
  const p = join(OUT, 'preload', 'index.js');
  assert(existsSync(p), 'missing out/preload/index.js');
  const requires = [...readFileSync(p, 'utf8').matchAll(/require\(["']([^"']+)["']\)/g)].map((m) => m[1]);
  const unique = [...new Set(requires)];
  assert(unique.length === 1 && unique[0] === 'electron', `unexpected requires: ${unique.join(', ')}`);
  return 'require("electron") only (sandbox-safe)';
});

check('out/main/index.js externalises "tar" and package.json declares it', () => {
  const p = join(OUT, 'main', 'index.js');
  assert(existsSync(p), 'missing out/main/index.js');
  assert(readFileSync(p, 'utf8').includes('require("tar")'), 'out/main/index.js does not require("tar")');
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert(pkg.dependencies && pkg.dependencies.tar, 'package.json dependencies.tar missing');
  assert(pkg.main === './out/main/index.js', `package.json main is ${pkg.main}`);
  return 'tar externalised; main = ./out/main/index.js';
});

check('out/renderer/index.html contains the production CSP meta tag', () => {
  const htmlPath = join(OUT, 'renderer', 'index.html');
  assert(existsSync(htmlPath), 'missing out/renderer/index.html');
  const html = readFileSync(htmlPath, 'utf8');
  const match =
    html.match(/<meta[^>]*http-equiv=["']Content-Security-Policy["'][^>]*content="([^"]+)"/i) ||
    html.match(/<meta[^>]*http-equiv=["']Content-Security-Policy["'][^>]*content='([^']+)'/i);
  assert(match, 'no Content-Security-Policy meta tag found');
  const directives = {};
  for (const part of match[1].split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [name, ...rest] = trimmed.split(/\s+/);
    directives[name] = rest.join(' ');
  }
  for (const [name, value] of Object.entries(EXPECTED_CSP)) {
    assert(directives[name] === value, `${name}: expected "${value}", got "${directives[name] ?? '(missing)'}"`);
  }
  assert(!/\bunsafe-eval\b/.test(match[1]), 'CSP must not allow unsafe-eval');
  assert(!/script-src[^;]*unsafe-inline/.test(match[1]), 'script-src must not allow unsafe-inline');
  return Object.keys(directives).length + ' directives match';
});

check('out/renderer/index.html references relative, existing assets', () => {
  const htmlPath = join(OUT, 'renderer', 'index.html');
  assert(existsSync(htmlPath), 'missing out/renderer/index.html');
  const html = readFileSync(htmlPath, 'utf8');
  const refs = [...html.matchAll(/(?:src|href)=["']([^"']+)["']/g)].map((m) => m[1]);
  const local = refs.filter((r) => !r.startsWith('data:'));
  assert(local.length >= 2, `expected at least a script and a stylesheet, found ${local.length} local refs`);
  for (const ref of local) {
    assert(ref.startsWith('./'), `asset reference must be relative (./…), got "${ref}"`);
    const target = join(OUT, 'renderer', ref.slice(2));
    assert(existsSync(target), `referenced asset missing: ${ref}`);
  }
  return local.join(', ');
});

check('out/renderer CSS font/asset url() references exist', () => {
  const assetsDir = join(OUT, 'renderer', 'assets');
  assert(existsSync(assetsDir), 'missing out/renderer/assets');
  const cssFiles = readdirSync(assetsDir).filter((f) => f.endsWith('.css'));
  assert(cssFiles.length > 0, 'no built CSS file found');
  let checked = 0;
  for (const file of cssFiles) {
    const css = readFileSync(join(assetsDir, file), 'utf8');
    for (const m of css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) {
      const ref = m[1].trim();
      if (ref.startsWith('data:') || ref.startsWith('#')) continue;
      assert(!ref.startsWith('/'), `CSS url() must be relative, got "${ref}"`);
      const target = ref.startsWith('./') ? join(assetsDir, ref.slice(2)) : join(assetsDir, ref);
      assert(existsSync(target), `${file}: missing url() target "${ref}"`);
      checked++;
    }
  }
  return `${checked} url() refs checked in ${cssFiles.length} CSS file(s)`;
});

// ───────────────────────────── B2. native bridge source artifacts ─────────────────────────────
check('native bridge runtime files exist with expected PE machines', () => {
  for (const file of BRIDGE_FILES) {
    const p = join(BRIDGE_SOURCE_DIR, file);
    assert(existsSync(p), `missing ${rel(p)}`);
    assert(statSync(p).size > 0, `${file} is empty`);
  }
  for (const [file, machine] of Object.entries(BRIDGE_PE_MACHINES)) {
    const got = readPeMachine(join(BRIDGE_SOURCE_DIR, file));
    assert(got === machine, `${file}: expected PE machine 0x${machine.toString(16).padStart(4, '0')}, got 0x${got.toString(16).padStart(4, '0')}`);
  }
  assert(!existsSync(join(BRIDGE_SOURCE_DIR, 'gwca.dll')), 'legacy gwca.dll still present in native/dist/win-x86 (must be refbridge_gwca.dll)');
  return 'refbridge.dll, refbridge-injector.exe, refbridge_gwca.dll x86 (0x014c); refbridge-mock.exe x64 (0x8664); README.txt present; no gwca.dll';
});

check('native/dist/win-x86/refbridge_gwca.dll matches vendored native/vendor/refbridge_gwca.dll', () => {
  assert(existsSync(GWCA_VENDOR_PATH), `missing ${rel(GWCA_VENDOR_PATH)}`);
  const distHash = sha256(readFileSync(join(BRIDGE_SOURCE_DIR, 'refbridge_gwca.dll')));
  const vendorHash = sha256(readFileSync(GWCA_VENDOR_PATH));
  assert(distHash === vendorHash, `dist refbridge_gwca.dll SHA-256 ${distHash} != vendor ${vendorHash}`);
  assert(distHash === GWCA_EXPECTED_SHA256, `refbridge_gwca.dll SHA-256 ${distHash} != expected ${GWCA_EXPECTED_SHA256}`);
  return `SHA-256 ${distHash.slice(0, 8)}…${distHash.slice(-5)} identical to native/vendor/refbridge_gwca.dll`;
});

// ───────────────────────────── C. electron-builder.yml contract ─────────────────────────────
check('electron-builder.yml runtime path contract', () => {
  const ymlPath = join(ROOT, 'electron-builder.yml');
  assert(existsSync(ymlPath), 'missing electron-builder.yml');
  const yml = readFileSync(ymlPath, 'utf8');
  assert(/appId:\s*de\.freakitout\.gwreforgedtool\b/.test(yml), 'appId should be de.freakitout.gwreforgedtool');
  assert(/productName:\s*GW Reforged Tool\b/.test(yml), 'productName should be "GW Reforged Tool"');
  assert(/extraResources:\s*\r?\n(?:\s+#.*\r?\n)*\s+- from:\s*resources\s*\r?\n\s+to:\s*resources\b/.test(yml), 'extraResources must map resources → resources');
  const bridgeExtra = yml.match(/-[ \t]+from:[ \t]*native\/dist\/win-x86[ \t]*\r?\n[ \t]+to:[ \t]*bridge[ \t]*\r?\n[ \t]+filter:[ \t]*\r?\n((?:[ \t]+-[ \t]*["'][^"']+["'][ \t]*(?:\r?\n|$))+)/);
  assert(bridgeExtra, 'extraResources must map native/dist/win-x86 → bridge with a filter');
  const filters = [...bridgeExtra[1].matchAll(/-\s*["']([^"']+)["']/g)].map((m) => m[1]).sort();
  assert(JSON.stringify(filters) === JSON.stringify([...BRIDGE_FILES].sort()), `bridge filter mismatch: [${filters.join(', ')}]`);
  assert(/^win:\s*\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+icon:\s*resources\/icon\.ico/m.test(yml), 'win.icon must be resources/icon.ico');
  assert(/^linux:\s*\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+icon:\s*resources\/icon\.png/m.test(yml), 'linux.icon must be resources/icon.png');
  assert(/artifactName:\s*GW-Reforged-Tool-\$\{version\}-\$\{arch\}\.\$\{ext\}/.test(yml), 'win.artifactName changed');
  assert(/portable:\s*\r?\n\s+artifactName:\s*GW-Reforged-Tool-\$\{version\}-portable\.\$\{ext\}/.test(yml), 'portable.artifactName changed');
  return 'extraResources resources→resources + native/dist/win-x86→bridge (5 runtime files); win.icon resources/icon.ico; linux.icon resources/icon.png';
});

// ───────────────────────────── D. packaged output ─────────────────────────────
function readAsarHeader(archivePath) {
  const fd = openSync(archivePath, 'r');
  try {
    const sizeBuf = Buffer.alloc(8);
    if (readSync(fd, sizeBuf, 0, 8, 0) !== 8) throw new Error('cannot read asar header size');
    const headerSize = sizeBuf.readUInt32LE(4);
    const headerBuf = Buffer.alloc(headerSize);
    if (readSync(fd, headerBuf, 0, headerSize, 8) !== headerSize) throw new Error('cannot read asar header');
    const strLen = headerBuf.readUInt32LE(4);
    return JSON.parse(headerBuf.toString('utf8', 8, 8 + strLen));
  } finally {
    closeSync(fd);
  }
}
function asarLookup(header, path) {
  let node = header;
  for (const part of path.split('/')) {
    if (!node || !node.files || !(part in node.files)) return null;
    node = node.files[part];
  }
  return node;
}

if (!buildOnly) {
  const exePath = join(RELEASE_DIR, 'GW Reforged Tool.exe');

  check(`packaged exe exists (${rel(exePath)})`, () => {
    assert(existsSync(exePath), `missing ${rel(exePath)} — run "npm run package" first`);
    const size = statSync(exePath).size;
    assert(size > 0, 'exe is empty');
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  });

  check('resources/app.asar exists and contains the app', () => {
    const asarPath = join(RELEASE_DIR, 'resources', 'app.asar');
    assert(existsSync(asarPath), `missing ${rel(asarPath)}`);
    const header = readAsarHeader(asarPath);
    for (const required of ['package.json', 'out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html', 'node_modules/tar/package.json']) {
      const node = asarLookup(header, required);
      assert(node && !node.files, `app.asar is missing ${required}`);
    }
    return `out/main, out/preload, out/renderer, package.json, node_modules/tar packed (${(statSync(asarPath).size / (1024 * 1024)).toFixed(1)} MB)`;
  });

  check('packaged resources/resources/icon.ico matches source', () => {
    const packaged = join(RELEASE_DIR, 'resources', 'resources', 'icon.ico');
    assert(existsSync(packaged), `missing ${rel(packaged)}`);
    const a = readFileSync(packaged);
    const b = readFileSync(ICO_PATH);
    assert(a.equals(b), 'packaged icon.ico differs from resources/icon.ico');
    const entries = parseIco(a);
    assert(entries.length === ICO_SIZES.length, `expected ${ICO_SIZES.length} entries, got ${entries.length}`);
    return `${entries.length} entries, identical to resources/icon.ico`;
  });

  check('packaged resources/resources/icon.png matches source', () => {
    const packaged = join(RELEASE_DIR, 'resources', 'resources', 'icon.png');
    assert(existsSync(packaged), `missing ${rel(packaged)}`);
    const a = readFileSync(packaged);
    const b = readFileSync(PNG_PATH);
    assert(a.equals(b), 'packaged icon.png differs from resources/icon.png');
    const info = readPngSize(a);
    assert(info.width === PNG_SIZE && info.height === PNG_SIZE, `expected ${PNG_SIZE}×${PNG_SIZE}, got ${info.width}×${info.height}`);
    return `${info.width}×${info.height}, identical to resources/icon.png`;
  });

  check('no dev-only assets shipped in resources/resources', () => {
    const dir = join(RELEASE_DIR, 'resources', 'resources');
    assert(existsSync(dir), `missing ${rel(dir)}`);
    const files = readdirSync(dir).sort();
    assert(!files.includes('icon.svg'), 'icon.svg should not be shipped (excluded by electron-builder.yml)');
    return files.join(', ');
  });

  check('packaged resources/bridge matches native/dist/win-x86 byte-for-byte', () => {
    const bridgeDir = join(RELEASE_DIR, 'resources', 'bridge');
    assert(existsSync(bridgeDir), `missing ${rel(bridgeDir)}`);
    assert(!existsSync(join(bridgeDir, 'win-x86')), 'unexpected nested resources/bridge/win-x86 directory');
    const files = readdirSync(bridgeDir).sort();
    assert(!files.includes('gwca.dll') && !existsSync(join(bridgeDir, 'gwca.dll')), 'legacy gwca.dll must not be shipped in resources/bridge (use refbridge_gwca.dll for GWToolbox coexistence)');
    assert(JSON.stringify(files) === JSON.stringify([...BRIDGE_FILES].sort()), `expected [${BRIDGE_FILES.join(', ')}] directly in resources/bridge, got [${files.join(', ')}]`);
    const hashes = [];
    for (const file of BRIDGE_FILES) {
      const packagedHash = sha256(readFileSync(join(bridgeDir, file)));
      const sourceHash = sha256(readFileSync(join(BRIDGE_SOURCE_DIR, file)));
      assert(packagedHash === sourceHash, `packaged ${file} SHA-256 ${packagedHash} != source ${sourceHash}`);
      hashes.push(`${file}=${packagedHash.slice(0, 8)}…`);
    }
    return `5 files directly in resources/bridge (refbridge_gwca.dll present, no gwca.dll), SHA-256 identical (${hashes.join(', ')})`;
  });

  check('packaged resources/bridge PE machines match architecture contract', () => {
    for (const [file, machine] of Object.entries(BRIDGE_PE_MACHINES)) {
      const got = readPeMachine(join(RELEASE_DIR, 'resources', 'bridge', file));
      assert(got === machine, `packaged ${file}: expected 0x${machine.toString(16).padStart(4, '0')}, got 0x${got.toString(16).padStart(4, '0')}`);
    }
    return 'refbridge.dll, refbridge-injector.exe, refbridge_gwca.dll 0x014c (x86); refbridge-mock.exe 0x8664 (x64)';
  });

  check('release artifacts present', () => {
    const releaseRoot = join(ROOT, 'release');
    if (!existsSync(releaseRoot)) return 'no release/ root (custom --release dir)';
    const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
    const expected = [`GW-Reforged-Tool-${version}-x64.exe`, `GW-Reforged-Tool-${version}-portable.exe`];
    const entries = readdirSync(releaseRoot).filter((f) => /\.(exe|blockmap|yml|json)$/i.test(f) || f === 'win-unpacked');
    for (const artifact of expected) {
      if (existsSync(join(releaseRoot, artifact))) {
        assert(statSync(join(releaseRoot, artifact)).size > 0, `${artifact} is empty`);
      }
    }
    const stale = readdirSync(releaseRoot).filter(
      (f) => /^GW-Reforged-Tool-\d+\.\d+\.\d+-(x64|portable)\.exe(\.blockmap)?$/i.test(f) && !f.includes(`-${version}-`) && !f.includes(`-${version}.`),
    );
    assert(stale.length === 0, `stale release artifacts from other versions: ${stale.join(', ')}`);
    const manifestPath = join(releaseRoot, 'latest.json');
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      assert(manifest.version === version, `latest.json version ${manifest.version} != ${version}`);
      for (const [kind, name] of [['installer', expected[0]], ['portable', expected[1]]]) {
        const asset = manifest.assets?.[kind];
        assert(asset, `latest.json assets.${kind} missing`);
        const file = join(releaseRoot, name);
        assert(existsSync(file), `latest.json lists ${kind} but ${name} is missing`);
        assert(asset.sizeBytes === statSync(file).size, `latest.json ${kind} sizeBytes != ${name} size`);
        const hash = createHash('sha256').update(readFileSync(file)).digest('hex').toUpperCase();
        assert(String(asset.sha256).toUpperCase() === hash, `latest.json ${kind} sha256 != ${name} hash`);
      }
    }
    return entries.join(', ') || '(none)';
  });
}

// ───────────────────────────── backend icon candidate (soft check) ─────────────────────────────
// Until the backend P1-2 fix lands a missing candidate is a warning, not a packaging failure.
try {
  const p = join(ROOT, 'src', 'main', 'windows.ts');
  if (!existsSync(p)) throw new Error('src/main/windows.ts not found');
  const src = readFileSync(p, 'utf8');
  const hasCandidate = /resourcesPath,\s*['"]resources['"],\s*['"]icon\.ico['"]/.test(src) && /resourcesPath,\s*['"]resources['"],\s*['"]icon\.png['"]/.test(src);
  if (!hasCandidate) throw new Error('not found yet in src/main/windows.ts (backend P1-2 fix pending)');
  results.push({ level: 'PASS', name: 'main resolveIconPath() includes process.resourcesPath/resources/icon.ico|png', detail: 'found in src/main/windows.ts' });
} catch (err) {
  results.push({
    level: 'WARN',
    name: 'main resolveIconPath() includes process.resourcesPath/resources/icon.ico|png',
    detail: err instanceof Error ? err.message : String(err),
  });
}

// ───────────────────────────── report ─────────────────────────────
for (const r of results) {
  console.log(`[${r.level}] ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
}
const fails = results.filter((r) => r.level === 'FAIL');
const warns = results.filter((r) => r.level === 'WARN');
console.log('');
console.log(
  `Summary: ${results.filter((r) => r.level === 'PASS').length} passed, ${fails.length} failed, ${warns.length} warning(s) — mode: ${buildOnly ? 'build-only' : 'full (out/ + packaged)'}`,
);
console.log('Runtime icon path contract:');
if (buildOnly) {
  console.log('  process.resourcesPath      = <release>/win-unpacked/resources   (not checked in --build-only mode)');
  console.log('  icon (primary / fallback)  = <process.resourcesPath>/resources/icon.ico | icon.png');
  console.log('  bridge bin dir             = <process.resourcesPath>/bridge');
} else {
  console.log(`  process.resourcesPath      = ${join(RELEASE_DIR, 'resources')}`);
  console.log(`  icon (primary / fallback)  = ${join(RELEASE_DIR, 'resources', 'resources', 'icon.ico')} | ${join(RELEASE_DIR, 'resources', 'resources', 'icon.png')}`);
  console.log(`  bridge bin dir             = ${join(RELEASE_DIR, 'resources', 'bridge')}`);
}
if (fails.length > 0) process.exit(1);
