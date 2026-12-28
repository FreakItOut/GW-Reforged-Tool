#!/usr/bin/env node
/**
 * Reproducible native build for ReforgedBridge (wave N1).
 *
 * Builds:
 *  - native/refbridge        (cdylib, target i686-pc-windows-msvc) -> refbridge.dll
 *  - native/refbridge-injector (bin, target i686-pc-windows-msvc) -> refbridge-injector.exe
 *  - native/refbridge-mock   (bin, host arch)                     -> refbridge-mock.exe
 * Runs host workspace tests unless --skip-tests is passed.
 * Copies artifacts + native/vendor/refbridge_gwca.dll into native/dist/win-x86/.
 *
 * Usage: node scripts/build-bridge.mjs [--skip-tests] [--offline]
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, '..');
const nativeDir = join(rootDir, 'native');
const distDir = join(nativeDir, 'dist', 'win-x86');
// Unique module base name (not `gwca.dll`) so GWToolbox's collision check never matches our copy.
const vendorGwca = join(nativeDir, 'vendor', 'refbridge_gwca.dll');
const args = new Set(process.argv.slice(2));
const skipTests = args.has('--skip-tests');
const offline = args.has('--offline');

function log(message) {
  console.log(`[build-bridge] ${message}`);
}

function fail(message) {
  console.error(`[build-bridge] ERROR: ${message}`);
  process.exit(1);
}

function runCargo(cargoArgs, label) {
  log(`${label}: cargo ${cargoArgs.join(' ')}`);
  const result = spawnSync('cargo', cargoArgs, {
    cwd: nativeDir,
    stdio: 'inherit',
    env: { ...process.env, CARGO_TERM_COLOR: 'never' },
    windowsHide: true,
  });
  if (result.error) fail(`${label}: failed to start cargo: ${result.error.message}`);
  if (result.status !== 0) fail(`${label}: cargo exited with code ${result.status}`);
}

function sha256(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function peMachine(filePath) {
  try {
    const buf = readFileSync(filePath);
    if (buf.length < 0x40 || buf[0] !== 0x4d || buf[1] !== 0x5a) return null;
    const peOffset = buf.readUInt32LE(0x3c);
    if (peOffset + 6 > buf.length) return null;
    if (buf.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0') return null;
    return buf.readUInt16LE(peOffset + 4);
  } catch {
    return null;
  }
}

function copyArtifact(from, toName, expectedMachine) {
  if (!existsSync(from)) fail(`expected build artifact missing: ${from}`);
  const dest = join(distDir, toName);
  copyFileSync(from, dest);
  const machine = peMachine(dest);
  if (machine === null) fail(`${toName} is not a valid PE file`);
  if (machine !== expectedMachine) {
    fail(`${toName} has PE machine 0x${machine.toString(16)}, expected 0x${expectedMachine.toString(16)}`);
  }
  return { name: toName, dest, size: statSync(dest).size, sha256: sha256(dest), machine };
}

if (!existsSync(join(nativeDir, 'Cargo.toml'))) fail(`workspace not found at ${nativeDir}`);
if (!existsSync(vendorGwca)) fail(`vendored refbridge_gwca.dll missing at ${vendorGwca}`);

const commonOffline = offline ? ['--offline'] : [];

if (!skipTests) {
  runCargo(['test', '--workspace', ...commonOffline], 'host tests');
}

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

// Cross-build x86 bridge DLL + injector.
runCargo(
  ['build', '--release', '--target', 'i686-pc-windows-msvc', '-p', 'refbridge', '-p', 'refbridge-injector', ...commonOffline],
  'x86 release build',
);
// Host build for the mock server (x86_64 is fine; standalone dev/E2E tool).
runCargo(['build', '--release', '-p', 'refbridge-mock', ...commonOffline], 'mock release build');

const targetRoot = join(nativeDir, 'target');
const x86Release = join(targetRoot, 'i686-pc-windows-msvc', 'release');
const hostRelease = join(targetRoot, 'release');

const artifacts = [];
artifacts.push(copyArtifact(join(x86Release, 'refbridge.dll'), 'refbridge.dll', 0x014c));
artifacts.push(copyArtifact(join(x86Release, 'refbridge-injector.exe'), 'refbridge-injector.exe', 0x014c));
const hostMachine = process.arch === 'ia32' ? 0x014c : 0x8664;
artifacts.push(copyArtifact(join(hostRelease, 'refbridge-mock.exe'), 'refbridge-mock.exe', hostMachine));

const gwcaDest = join(distDir, 'refbridge_gwca.dll');
copyFileSync(vendorGwca, gwcaDest);
const gwcaMachine = peMachine(gwcaDest);
if (gwcaMachine !== 0x014c) fail(`vendored refbridge_gwca.dll has PE machine 0x${gwcaMachine?.toString(16)}, expected 0x014c (x86)`);
const gwcaInfo = { name: 'refbridge_gwca.dll', dest: gwcaDest, size: statSync(gwcaDest).size, sha256: sha256(gwcaDest), machine: gwcaMachine };

writeFileSync(
  join(distDir, 'README.txt'),
  [
    'ReforgedBridge native artifacts (wave N1)',
    '',
    'refbridge.dll          x86 injected bridge (loads refbridge_gwca.dll from this directory by full path)',
    'refbridge_gwca.dll     vendored GWCA C-ABI library (MIT, from GWToolboxpp; unique module name so GWToolbox coexistence works)',
    'refbridge-injector.exe x86 injector: refbridge-injector.exe <pid> <dllPath>',
    'refbridge-mock.exe     host mock server for local protocol/E2E testing',
    '',
    'Runtime discovery dir: %LOCALAPPDATA%\\GW Reforged Tool\\bridge (override REFBRIDGE_DIR).',
    'Docs: docs/BRIDGE_SPEC.md, native/README.md',
    '',
  ].join('\r\n'),
  'utf8',
);

log('build succeeded. Artifacts in native/dist/win-x86/:');
for (const a of [...artifacts, gwcaInfo]) {
  console.log(
    `  ${a.name.padEnd(24)} ${String(a.size).padStart(9)} bytes  PE=0x${a.machine.toString(16).padStart(4, '0')}  sha256=${a.sha256}`,
  );
}
