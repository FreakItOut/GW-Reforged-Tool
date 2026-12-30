// Visual/release screenshot validator (pure Node builtins, no new dependencies).
// Verifies the curated v1.1.x release sets under docs/screenshots/v1.1.0/{de,en}:
// - all 20 expected PNGs exist (10 identical filenames per locale)
// - valid PNG signature + IHDR dimensions exactly 1440x900
// - sane file size bounds (> 50 KB, < 2 MB)
// - DE and EN pairs are not byte-identical
// Used post-run by run-all.mjs (recorded in docs/qa/last-run.json as `releaseShots`) and runnable standalone:
//   node tests/e2e/check-shots.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RELEASE_SHOT_DIR } from './lib/harness.mjs';

export const RELEASE_SHOT_FILES = Object.freeze([
  '01-dashboard-dark-1440x900.png',
  '02-mods-dark-1440x900.png',
  '03-trade-feed-dark-1440x900.png',
  '04-trade-alerts-dark-1440x900.png',
  '05-builds-editor-dark-1440x900.png',
  '06-events-dark-1440x900.png',
  '07-wiki-dark-1440x900.png',
  '08-settings-dark-1440x900.png',
  '09-dashboard-light-1440x900.png',
  '10-kompass-bridge-dark-1440x900.png',
]);
export const RELEASE_SHOT_LOCALES = Object.freeze(['de', 'en']);
export const RELEASE_SHOT_WIDTH = 1440;
export const RELEASE_SHOT_HEIGHT = 900;
export const RELEASE_SHOT_MIN_BYTES = 50 * 1024;
export const RELEASE_SHOT_MAX_BYTES = 2 * 1024 * 1024;

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Parse PNG signature + IHDR dimensions (width at byte 16, height at byte 20, big-endian). */
export function readPngInfo(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return { valid: false, error: 'too small for PNG header' };
  if (!buffer.subarray(0, 8).equals(PNG_SIG)) return { valid: false, error: 'invalid PNG signature' };
  const chunkType = buffer.subarray(12, 16).toString('ascii');
  if (chunkType !== 'IHDR') return { valid: false, error: `first PNG chunk is "${chunkType}", expected IHDR` };
  return { valid: true, width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/**
 * Validate the 20 curated release PNGs. Never throws; returns a structured result for last-run.json.
 */
export function checkReleaseShots(rootDir = RELEASE_SHOT_DIR) {
  const errors = [];
  const files = [];
  const buffers = new Map();
  const expected = RELEASE_SHOT_FILES.length * RELEASE_SHOT_LOCALES.length;
  for (const locale of RELEASE_SHOT_LOCALES) {
    for (const name of RELEASE_SHOT_FILES) {
      const rel = `${locale}/${name}`;
      const filePath = path.join(rootDir, locale, name);
      let stat = null;
      try {
        stat = fs.statSync(filePath);
      } catch {
        errors.push(`${rel}: missing`);
        continue;
      }
      if (!stat.isFile()) {
        errors.push(`${rel}: not a file`);
        continue;
      }
      const bytes = stat.size;
      let buf;
      try {
        buf = fs.readFileSync(filePath);
      } catch (err) {
        errors.push(`${rel}: unreadable (${err instanceof Error ? err.message : String(err)})`);
        continue;
      }
      buffers.set(rel, buf);
      const png = readPngInfo(buf);
      if (!png.valid) errors.push(`${rel}: ${png.error}`);
      else if (png.width !== RELEASE_SHOT_WIDTH || png.height !== RELEASE_SHOT_HEIGHT) {
        errors.push(`${rel}: dimensions ${png.width}x${png.height}, expected ${RELEASE_SHOT_WIDTH}x${RELEASE_SHOT_HEIGHT}`);
      }
      if (bytes <= RELEASE_SHOT_MIN_BYTES) errors.push(`${rel}: ${bytes} B is not > ${RELEASE_SHOT_MIN_BYTES} B (50 KB)`);
      if (bytes >= RELEASE_SHOT_MAX_BYTES) errors.push(`${rel}: ${bytes} B is not < ${RELEASE_SHOT_MAX_BYTES} B (2 MB)`);
      files.push({ locale, name, bytes, width: png.valid ? png.width : null, height: png.valid ? png.height : null, valid: png.valid });
    }
  }
  // Extra files are tolerated (not an error), but DE/EN pairs must not be byte-identical.
  const identicalPairs = [];
  const pairsCompared = [];
  for (const name of RELEASE_SHOT_FILES) {
    const de = buffers.get(`de/${name}`);
    const en = buffers.get(`en/${name}`);
    if (!de || !en) continue;
    pairsCompared.push(name);
    if (de.equals(en)) {
      identicalPairs.push(name);
      errors.push(`${name}: DE and EN files are byte-identical (locale-specific UI missing)`);
    }
  }
  return {
    ok: errors.length === 0,
    root: rootDir,
    expected,
    found: files.length,
    pairsCompared: pairsCompared.length,
    identicalPairs,
    files,
    errors,
  };
}

if (process.argv[1] && process.argv[1].endsWith('check-shots.mjs')) {
  const res = checkReleaseShots();
  if (res.ok) {
    console.log(`releaseShots OK: ${res.found}/${res.expected} PNGs (1440x900, 50 KB-2 MB), ${res.pairsCompared} DE/EN pairs differ`);
  } else {
    console.error(`releaseShots FAILED (${res.errors.length} error(s)):`);
    for (const e of res.errors) console.error(`  - ${e}`);
  }
  process.exit(res.ok ? 0 : 1);
}
