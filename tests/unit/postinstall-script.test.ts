import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..', '..');
const scriptPath = join(root, 'scripts', 'postinstall.cjs');

describe('scripts/postinstall.cjs', () => {
  it('uses CommonJS syntax only (no ESM import/export statements)', () => {
    const source = readFileSync(scriptPath, 'utf8');
    // Strip line and block comments so prose in comments cannot trip the check.
    const code = source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split(/\r?\n/)
      .map((line) => line.replace(/\/\/.*$/, ''))
      .join('\n');
    expect(code).not.toMatch(/^\s*import\s/m);
    expect(code).not.toMatch(/^\s*export\s/m);
    expect(code).toMatch(/require\(['"]node:fs['"]\)/);
    expect(code).toMatch(/require\(['"]node:path['"]\)/);
  });

  it('runs successfully under Node as a CommonJS script', () => {
    const result = spawnSync(process.execPath, [scriptPath], {
      cwd: root,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
  });
});
