import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  WINDOWS_APP_USER_MODEL_ID,
  WINDOWS_DEV_APP_USER_MODEL_ID,
  WINDOWS_PORTABLE_APP_USER_MODEL_ID,
  isPortableWindowsRun,
  resolveWindowsAppUserModelId,
} from '@shared/domain/appIdentity';

const root = join(__dirname, '..', '..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      sourceFiles(full, out);
    } else if (/\.(ts|tsx|js|mjs|cjs)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

describe('Windows AppUserModelID identity', () => {
  it('uses the stable id only for the installed packaged Windows build', () => {
    expect(resolveWindowsAppUserModelId('win32', true)).toBe(WINDOWS_APP_USER_MODEL_ID);
    expect(resolveWindowsAppUserModelId('win32', true, false)).toBe(WINDOWS_APP_USER_MODEL_ID);
    expect(WINDOWS_APP_USER_MODEL_ID).toBe('de.freakitout.gwreforgedtool');
  });

  it('uses the dedicated .portable id for packaged portable Windows runs', () => {
    expect(resolveWindowsAppUserModelId('win32', true, true)).toBe(WINDOWS_PORTABLE_APP_USER_MODEL_ID);
    expect(WINDOWS_PORTABLE_APP_USER_MODEL_ID).toBe('de.freakitout.gwreforgedtool.portable');
    expect(resolveWindowsAppUserModelId('win32', true, true)).not.toBe(WINDOWS_APP_USER_MODEL_ID);
  });

  it('uses the dedicated .dev id for unpackaged Windows runs, even with the portable marker', () => {
    expect(resolveWindowsAppUserModelId('win32', false)).toBe(WINDOWS_DEV_APP_USER_MODEL_ID);
    expect(resolveWindowsAppUserModelId('win32', false, false)).toBe(WINDOWS_DEV_APP_USER_MODEL_ID);
    expect(resolveWindowsAppUserModelId('win32', false, true)).toBe(WINDOWS_DEV_APP_USER_MODEL_ID);
    expect(WINDOWS_DEV_APP_USER_MODEL_ID).toBe('de.freakitout.gwreforgedtool.dev');
    expect(resolveWindowsAppUserModelId('win32', false, true)).not.toBe(WINDOWS_APP_USER_MODEL_ID);
    expect(resolveWindowsAppUserModelId('win32', false, true)).not.toBe(WINDOWS_PORTABLE_APP_USER_MODEL_ID);
  });

  it('returns null on non-Windows platforms', () => {
    expect(resolveWindowsAppUserModelId('linux', true)).toBeNull();
    expect(resolveWindowsAppUserModelId('linux', false)).toBeNull();
    expect(resolveWindowsAppUserModelId('linux', true, true)).toBeNull();
    expect(resolveWindowsAppUserModelId('darwin', true)).toBeNull();
    expect(resolveWindowsAppUserModelId('darwin', false)).toBeNull();
    expect(resolveWindowsAppUserModelId('darwin', true, true)).toBeNull();
  });

  it('keeps all three ids distinct and non-default', () => {
    const ids = [
      WINDOWS_APP_USER_MODEL_ID,
      WINDOWS_DEV_APP_USER_MODEL_ID,
      WINDOWS_PORTABLE_APP_USER_MODEL_ID,
    ];
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) {
      expect(id).not.toBe('com.squirrel.electron.electron');
      expect(id).not.toBe('electron.app.Electron');
    }
  });

  it('stable id matches appId in electron-builder.yml', () => {
    const yml = readFileSync(join(root, 'electron-builder.yml'), 'utf8');
    const match = /^appId:\s*([^\s#]+)\s*$/m.exec(yml);
    expect(match?.[1]).toBe(WINDOWS_APP_USER_MODEL_ID);
  });

  it('detects the electron-builder portable environment marker', () => {
    expect(isPortableWindowsRun({ PORTABLE_EXECUTABLE_DIR: 'C:\\Users\\x\\Downloads' })).toBe(true);
    expect(isPortableWindowsRun({ PORTABLE_EXECUTABLE_DIR: '  C:\\tmp  ' })).toBe(true);
    expect(isPortableWindowsRun({ PORTABLE_EXECUTABLE_DIR: '' })).toBe(false);
    expect(isPortableWindowsRun({ PORTABLE_EXECUTABLE_DIR: '   ' })).toBe(false);
    expect(isPortableWindowsRun({ PORTABLE_EXECUTABLE_DIR: undefined })).toBe(false);
    // Fallback marker when DIR is missing or blank.
    expect(isPortableWindowsRun({ PORTABLE_EXECUTABLE_FILE: 'C:\\tmp\\app.exe' })).toBe(true);
    expect(isPortableWindowsRun({ PORTABLE_EXECUTABLE_DIR: '  ', PORTABLE_EXECUTABLE_FILE: 'C:\\a.exe' })).toBe(true);
    expect(isPortableWindowsRun({ PORTABLE_EXECUTABLE_FILE: '' })).toBe(false);
    expect(isPortableWindowsRun({ PORTABLE_EXECUTABLE_FILE: ' \t ' })).toBe(false);
    expect(isPortableWindowsRun({})).toBe(false);
    // The portable launcher's third marker alone is not used as a detection signal.
    expect(isPortableWindowsRun({ PORTABLE_EXECUTABLE_APP_FILENAME: 'GW Reforged Tool.exe' })).toBe(false);
  });

  it('only the shared identity module and the main entry reference setAppUserModelId', () => {
    const offenders: string[] = [];
    const ids = [
      WINDOWS_APP_USER_MODEL_ID,
      WINDOWS_DEV_APP_USER_MODEL_ID,
      WINDOWS_PORTABLE_APP_USER_MODEL_ID,
    ];
    for (const file of sourceFiles(join(root, 'src'))) {
      const rel = relative(root, file).replace(/\\/g, '/');
      if (rel === 'src/shared/domain/appIdentity.ts' || rel === 'src/main/index.ts') continue;
      const text = readFileSync(file, 'utf8');
      if (/setAppUserModelId\s*\(\s*['"`]/.test(text)) offenders.push(rel);
      if (ids.some((id) => text.includes(`'${id}'`) || text.includes(`"${id}"`))) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  it('main entry uses the resolver with app.isPackaged and the portable env marker', () => {
    const main = readFileSync(join(root, 'src/main/index.ts'), 'utf8');
    expect(main).toContain('const isPortable = isPortableWindowsRun(process.env);');
    expect(main).toContain(
      'const appUserModelId = resolveWindowsAppUserModelId(process.platform, app.isPackaged, isPortable);',
    );
    expect(main).not.toContain(`setAppUserModelId('${WINDOWS_APP_USER_MODEL_ID}')`);
    expect(main).not.toContain(`setAppUserModelId("${WINDOWS_APP_USER_MODEL_ID}")`);
    const aumidIndex = main.indexOf('app.setAppUserModelId(appUserModelId)');
    const lockIndex = main.indexOf('app.requestSingleInstanceLock()');
    expect(aumidIndex).toBeGreaterThan(-1);
    expect(lockIndex).toBeGreaterThan(aumidIndex);
    // Both values are computed at module scope before the lock is requested.
    expect(main.indexOf('const isPortable = isPortableWindowsRun(process.env);')).toBeLessThan(lockIndex);
    expect(main.indexOf('resolveWindowsAppUserModelId(process.platform, app.isPackaged, isPortable)')).toBeLessThan(lockIndex);
  });

  it('main entry logs the effective AppUserModelId on Windows after the startup line', () => {
    const main = readFileSync(join(root, 'src/main/index.ts'), 'utf8');
    const startLine = main.indexOf('logger.info(`Starting GW Reforged Tool ${app.getVersion()}');
    const aumidLog = main.indexOf('`Windows AppUserModelId: ${appUserModelId} (packaged=${app.isPackaged}, portable=${isPortable})`');
    expect(startLine).toBeGreaterThan(-1);
    expect(aumidLog).toBeGreaterThan(startLine);
    expect(main).toContain("if (process.platform === 'win32' && appUserModelId)");
  });
});
