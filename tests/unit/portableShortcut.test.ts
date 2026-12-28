import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  PORTABLE_PRODUCT_NAME,
  cleanupPortableToastShortcut,
  type PortableShortcutCleanupOptions,
} from '../../src/main/services/portableShortcut';

const root = join(__dirname, '..', '..');
const APP_DATA = 'C:\\Users\\tester\\AppData\\Roaming';
const EXEC_PATH = 'C:\\Users\\tester\\AppData\\Local\\Temp\\3O7Nn\\GW Reforged Tool Portable.exe';
const LNK_PATH = join(
  APP_DATA,
  'Microsoft',
  'Windows',
  'Start Menu',
  'Programs',
  `${PORTABLE_PRODUCT_NAME}.lnk`,
);

function baseOpts(overrides: Partial<PortableShortcutCleanupOptions> = {}): PortableShortcutCleanupOptions {
  return {
    env: { PORTABLE_EXECUTABLE_DIR: 'C:\\Users\\tester\\Downloads' },
    platform: 'win32',
    appDataDir: APP_DATA,
    execPath: EXEC_PATH,
    readShortcut: () => ({ target: EXEC_PATH }),
    unlink: vi.fn(),
    exists: () => true,
    ...overrides,
  };
}

describe('cleanupPortableToastShortcut', () => {
  it('uses an own portable product name distinct from the installed app', () => {
    expect(PORTABLE_PRODUCT_NAME).toBe('GW Reforged Tool Portable');
    expect(PORTABLE_PRODUCT_NAME).not.toBe('GW Reforged Tool');
  });

  it('derives the shortcut path from appDataDir and the portable product name', () => {
    const readShortcut = vi.fn(() => ({ target: EXEC_PATH }));
    const unlink = vi.fn();
    const opts = baseOpts({ readShortcut, unlink });
    expect(cleanupPortableToastShortcut(opts)).toBe(true);
    expect(readShortcut).toHaveBeenCalledWith(LNK_PATH);
    expect(unlink).toHaveBeenCalledWith(LNK_PATH);
    expect(LNK_PATH.endsWith('\\Microsoft\\Windows\\Start Menu\\Programs\\GW Reforged Tool Portable.lnk')).toBe(true);
    expect(LNK_PATH).not.toContain('GW Reforged Tool.lnk');
  });

  it('does nothing on non-Windows platforms even with the portable marker', () => {
    for (const platform of ['linux', 'darwin']) {
      const readShortcut = vi.fn(() => ({ target: EXEC_PATH }));
      const unlink = vi.fn();
      expect(
        cleanupPortableToastShortcut(baseOpts({ platform, readShortcut, unlink })),
      ).toBe(false);
      expect(readShortcut).not.toHaveBeenCalled();
      expect(unlink).not.toHaveBeenCalled();
    }
  });

  it('does nothing when the portable environment marker is absent or blank', () => {
    for (const env of [
      {},
      { PORTABLE_EXECUTABLE_DIR: '' },
      { PORTABLE_EXECUTABLE_DIR: '   ' },
      { PORTABLE_EXECUTABLE_FILE: '' },
    ]) {
      const readShortcut = vi.fn(() => ({ target: EXEC_PATH }));
      const unlink = vi.fn();
      expect(cleanupPortableToastShortcut(baseOpts({ env, readShortcut, unlink }))).toBe(false);
      expect(readShortcut).not.toHaveBeenCalled();
      expect(unlink).not.toHaveBeenCalled();
    }
  });

  it('accepts the PORTABLE_EXECUTABLE_FILE fallback marker', () => {
    const unlink = vi.fn();
    const env = { PORTABLE_EXECUTABLE_FILE: 'C:\\Users\\tester\\Downloads\\GW Reforged Tool Portable.exe' };
    expect(cleanupPortableToastShortcut(baseOpts({ env, unlink }))).toBe(true);
    expect(unlink).toHaveBeenCalledWith(LNK_PATH);
  });

  it('returns false when the shortcut does not exist', () => {
    const readShortcut = vi.fn(() => ({ target: EXEC_PATH }));
    const unlink = vi.fn();
    expect(
      cleanupPortableToastShortcut(baseOpts({ exists: () => false, readShortcut, unlink })),
    ).toBe(false);
    expect(readShortcut).not.toHaveBeenCalled();
    expect(unlink).not.toHaveBeenCalled();
  });

  it('returns false when readShortcut reports a missing shortcut (throws) or the exists probe is omitted', () => {
    const unlink = vi.fn();
    const readShortcut = vi.fn(() => {
      throw new Error('ENOENT');
    });
    expect(cleanupPortableToastShortcut(baseOpts({ readShortcut, unlink }))).toBe(false);
    expect(cleanupPortableToastShortcut(baseOpts({ exists: undefined, readShortcut, unlink }))).toBe(false);
    expect(unlink).not.toHaveBeenCalled();
  });

  it('matches the execPath target case-insensitively, with quotes, \\\\?\\ prefix and forward slashes', () => {
    const variants = [
      EXEC_PATH.toUpperCase(),
      EXEC_PATH.toLowerCase(),
      `"${EXEC_PATH}"`,
      `  "${EXEC_PATH}"  `,
      `\\\\?\\${EXEC_PATH}`,
      `\\\\?\\${EXEC_PATH.replace(/\\/g, '/')}`,
      EXEC_PATH.replace(/\\/g, '/'),
      `'${EXEC_PATH}'`,
    ];
    for (const target of variants) {
      const unlink = vi.fn();
      expect(
        cleanupPortableToastShortcut(baseOpts({ readShortcut: () => ({ target }), unlink })),
        target,
      ).toBe(true);
      expect(unlink).toHaveBeenCalledWith(LNK_PATH);
    }
  });

  it('normalizes the execPath side too', () => {
    const unlink = vi.fn();
    const opts = baseOpts({
      execPath: `"\\\\?\\${EXEC_PATH.toUpperCase().replace(/\\/g, '/')}"`,
      readShortcut: () => ({ target: EXEC_PATH }),
      unlink,
    });
    expect(cleanupPortableToastShortcut(opts)).toBe(true);
    expect(unlink).toHaveBeenCalledWith(LNK_PATH);
  });

  it('keeps the shortcut when its target is the installed exe or any other binary', () => {
    const targets = [
      'C:\\Program Files\\GW Reforged Tool\\GW Reforged Tool.exe',
      'C:\\Users\\tester\\AppData\\Local\\Programs\\GW Reforged Tool\\GW Reforged Tool.exe',
      'C:\\Windows\\System32\\cmd.exe',
      `${EXEC_PATH}.bak`,
      '',
      '   ',
    ];
    for (const target of targets) {
      const unlink = vi.fn();
      expect(
        cleanupPortableToastShortcut(baseOpts({ readShortcut: () => ({ target }), unlink })),
        target,
      ).toBe(false);
      expect(unlink).not.toHaveBeenCalled();
    }
    const unlink = vi.fn();
    expect(
      cleanupPortableToastShortcut(baseOpts({ readShortcut: () => ({}), unlink })),
    ).toBe(false);
    expect(unlink).not.toHaveBeenCalled();
  });

  it('swallows unlink errors and returns false', () => {
    const unlink = vi.fn(() => {
      throw new Error('EPERM');
    });
    expect(cleanupPortableToastShortcut(baseOpts({ unlink }))).toBe(false);
    expect(unlink).toHaveBeenCalledTimes(1);
  });

  const portableYml = join(root, 'electron-builder.portable.yml');
  it.skipIf(!existsSync(portableYml))('PORTABLE_PRODUCT_NAME matches productName in electron-builder.portable.yml', () => {
    const yml = readFileSync(portableYml, 'utf8');
    const match = /^productName:\s*(.+?)\s*$/m.exec(yml);
    expect(match?.[1]?.replace(/^['"]|['"]$/g, '')).toBe(PORTABLE_PRODUCT_NAME);
  });

  it('main entry wires cleanup into shutdown and will-quit with the real Electron/fs primitives', () => {
    const main = readFileSync(join(root, 'src/main/index.ts'), 'utf8');
    expect(main).toContain('cleanupPortableToastShortcut({');
    expect(main).toContain('readShortcut: (p) => shell.readShortcutLink(p)');
    expect(main).toContain('unlink: unlinkSync');
    expect(main).toContain('exists: existsSync');
    expect(main).toContain('appDataDir = app.getPath(');
    expect(main).toContain("'appData'");
    expect(main).toContain('execPath: process.execPath');
    expect(main).toContain("if (process.platform !== 'win32' || !isPortableWindowsRun(process.env)) return;");
    expect(main).toContain('let portableShortcutCleanupDone = false;');
    expect(main).toContain('if (portableShortcutCleanupDone) return;');
    // Called from the atomic shutdown (tray quit, ipc quit, before-quit) and from will-quit.
    const shutdownBody = main.slice(main.indexOf('const shutdown = (): void => {'), main.indexOf('shutdownApp = shutdown;'));
    expect(shutdownBody).toContain('cleanupPortableShortcutOnce();');
    expect(main).toContain("app.on('will-quit', () => {\n  cleanupPortableShortcutOnce();\n});");
  });
});
