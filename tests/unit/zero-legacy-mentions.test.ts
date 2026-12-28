import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * v1.0.0 policy: the removed third-party connector must not be mentioned anywhere in the
 * backend / shared / preload / native sources or the unit tests. Legacy identifiers are built
 * at runtime here too, so this test file itself stays clean.
 */
const LEGACY = ['day', 'break'].join('');
const LEGACY_RE = new RegExp(LEGACY, 'i');

const root = join(__dirname, '..', '..');
const SCAN_DIRS = ['src/main', 'src/shared', 'src/preload', 'native', 'tests/unit'];
const SKIP_DIRS = new Set(['node_modules', 'target', 'vendor', 'dist', '.git', 'out', 'coverage']);
const TEXT_EXT = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.txt',
  '.rs',
  '.toml',
  '.yml',
  '.yaml',
  '.css',
  '.html',
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walk(full, out);
    } else if (TEXT_EXT.has(entry.slice(entry.lastIndexOf('.')).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

describe('zero-legacy-mention policy', () => {
  it('no text source in main/shared/preload/native or tests/unit mentions the removed connector', () => {
    const hits: string[] = [];
    for (const rel of SCAN_DIRS) {
      const dir = join(root, rel);
      if (!existsSync(dir)) continue;
      for (const file of walk(dir)) {
        const text = readFileSync(file, 'utf8');
        if (!LEGACY_RE.test(text)) continue;
        const lines = text.split(/\r?\n/);
        lines.forEach((line, i) => {
          if (LEGACY_RE.test(line)) hits.push(`${relative(root, file)}:${i + 1}`);
        });
      }
    }
    expect(hits).toEqual([]);
  });

  it('the removed connector service and its unit test are gone', () => {
    expect(existsSync(join(root, 'src/main/services', `${LEGACY}Service.ts`))).toBe(false);
    expect(existsSync(join(root, 'tests/unit', `${LEGACY}Service.test.ts`))).toBe(false);
    // The neutral replacement module exists instead.
    expect(existsSync(join(root, 'src/main/services/liveNormalize.ts'))).toBe(true);
  });

  it('shared contracts expose the neutral live-state types and no legacy namespace', () => {
    const contracts = readFileSync(join(root, 'src/shared/contracts.ts'), 'utf8');
    const preload = readFileSync(join(root, 'src/preload/index.ts'), 'utf8');
    const legacyPrefix = `${LEGACY}:`;
    expect(contracts).not.toContain(legacyPrefix);
    expect(preload).not.toContain(legacyPrefix);
    for (const typeName of [
      'LiveCharacterInfo',
      'LiveCharacterState',
      'LivePartyLoadout',
      'LiveInventoryInfo',
      'LiveBuildEntry',
      'LivePartyMember',
      'LiveInstanceInfo',
      'LiveTitleInfo',
      'LiveBuildContext',
      'LiveQuestLog',
      'LiveHealth',
      'LivePlayerInformation',
    ]) {
      expect(contracts, typeName).toContain(`export interface ${typeName}`);
    }
    expect(contracts).toContain("export type ApiMode = 'bridge' | 'off';");
    expect(contracts).toContain("'hud:setOpen': { req: { open: boolean }; res: { open: boolean } };");
    expect(contracts).toMatch(/window:\s*WindowConfig/);
  });

  it('the bundled skill catalog uses our own neutral metadata and keeps all entries', () => {
    const catalog = JSON.parse(readFileSync(join(root, 'src/shared/data/skills.json'), 'utf8')) as {
      source: string;
      professions: unknown[];
      attributes: unknown[];
      skills: unknown[];
    };
    expect(LEGACY_RE.test(catalog.source)).toBe(false);
    expect(catalog.source).toBe('GW Reforged Tool skill catalog');
    expect(catalog.professions).toHaveLength(10);
    expect(catalog.attributes).toHaveLength(42);
    expect(catalog.skills).toHaveLength(2100);
  });

  it('native attribution points only at GWCA / GWToolbox++ (MIT)', () => {
    const readme = readFileSync(join(root, 'native/README.md'), 'utf8');
    expect(readme).toContain('GWCA');
    expect(readme).toContain('GWToolbox++');
    expect(readme).toContain('MIT');
  });
});
