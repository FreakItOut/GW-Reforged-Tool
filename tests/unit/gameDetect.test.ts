import { mkdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig, GameInstallInfo } from '@shared/contracts';
import { createDefaultConfig } from '../../src/main/services/configValidation';
import { StateStore } from '../../src/main/services/stateStore';
import {
  GameDetectService,
  formatBytes,
  parseAppManifestInstalldir,
  parseLibraryFoldersVdf,
  parseRegQueryValues,
  type GameDetectOptions,
} from '../../src/main/services/gameDetect';
import { captureEmit, fakeLogger, makeTempDir, removeTempDir } from './helpers';

let root: string;
let userData: string;
let gameDir: string;
let exePath: string;
let datPath: string;

beforeEach(() => {
  root = makeTempDir('gwrt-detect-');
  userData = join(root, 'userData');
  gameDir = join(root, 'game');
  mkdirSync(userData, { recursive: true });
  mkdirSync(gameDir, { recursive: true });
  exePath = join(gameDir, 'Gw.exe');
  datPath = join(gameDir, 'Gw.dat');
  writeFileSync(exePath, 'MZ fake exe', 'utf8');
  writeFileSync(datPath, 'dat-content-v1', 'utf8');
});

afterEach(() => {
  removeTempDir(root);
});

interface NotifyCall {
  kind: string;
  title: string;
  body: string;
  view?: string | null;
  desktop?: boolean;
}

function setup(overrides: {
  config?: Partial<AppConfig['game']>;
  locale?: AppConfig['locale'];
  detectOptions?: Partial<GameDetectOptions>;
} = {}) {
  const config = createDefaultConfig();
  config.game.executablePath = '';
  config.game.detectPatches = true;
  Object.assign(config.game, overrides.config ?? {});
  if (overrides.locale) config.locale = overrides.locale;
  const log = fakeLogger();
  const { events, emit } = captureEmit();
  const notifications: NotifyCall[] = [];
  const stateStore = new StateStore({ userDataPath: userData, logger: log });
  stateStore.init();
  const service = new GameDetectService({
    userDataPath: userData,
    getConfig: () => config,
    stateStore,
    emit,
    logger: log,
    notify: (input) => {
      notifications.push(input as NotifyCall);
    },
    platform: 'win32',
    env: { APPDATA: join(root, 'appdata'), USERPROFILE: join(root, 'profile') },
    exec: () => null,
    steamRoots: [],
    commonPaths: [],
    ...overrides.detectOptions,
  });
  return { service, config, stateStore, events, notifications, log };
}

describe('pure parsers', () => {
  it('parseLibraryFoldersVdf extracts and unescapes library paths', () => {
    const vdf = `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"C:\\\\Program Files (x86)\\\\Steam"\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"D:\\\\SteamLibrary"\n\t}\n\t"2"\n\t{\n\t\t"path"\t\t"D:\\\\SteamLibrary"\n\t}\n}`;
    expect(parseLibraryFoldersVdf(vdf)).toEqual(['C:\\Program Files (x86)\\Steam', 'D:\\SteamLibrary']);
    expect(parseLibraryFoldersVdf('')).toEqual([]);
  });

  it('parseAppManifestInstalldir reads the installdir value', () => {
    expect(parseAppManifestInstalldir('"AppState"\n{\n\t"appid"\t\t"29720"\n\t"installdir"\t\t"Guild Wars Reforged"\n}')).toBe(
      'Guild Wars Reforged',
    );
    expect(parseAppManifestInstalldir('nothing')).toBeNull();
  });

  it('parseRegQueryValues extracts REG_SZ and REG_EXPAND_SZ values', () => {
    const output = [
      'HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\ArenaNet\\Guild Wars',
      '    Path    REG_SZ    E:\\Guild Wars',
      '    InstallPath    REG_EXPAND_SZ    %ProgramFiles%\\Guild Wars',
      '    (Default)    REG_SZ    ',
      '',
    ].join('\r\n');
    expect(parseRegQueryValues(output)).toEqual([
      { name: 'Path', value: 'E:\\Guild Wars' },
      { name: 'InstallPath', value: '%ProgramFiles%\\Guild Wars' },
    ]);
  });

  it('formatBytes renders human readable sizes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatBytes(3 * 1024 ** 3)).toBe('3.00 GB');
    expect(formatBytes(Number.NaN)).toBe('0 B');
  });
});

describe('GameDetectService – detection order', () => {
  it('uses the configured executable path first (source config)', () => {
    const { service, notifications } = setup({ config: { executablePath: exePath } });
    const info = service.detectInstall();
    expect(info.found).toBe(true);
    expect(info.source).toBe('config');
    expect(info.executablePath).toBe(exePath);
    expect(info.directory).toBe(gameDir);
    expect(info.datSizeBytes).toBe(Buffer.byteLength('dat-content-v1'));
    expect(info.datModifiedAt).toBe(new Date(statSync(datPath).mtimeMs).toISOString());
    expect(info.executableModifiedAt).toBe(new Date(statSync(exePath).mtimeMs).toISOString());
    expect(info.warnings).toEqual([]);
    expect(info.version).toBeNull();
    expect(notifications).toEqual([]);
  });

  it('accepts a directory or a quoted path in config, and resolves case-insensitively', () => {
    const dirCase = setup({ config: { executablePath: gameDir } });
    expect(dirCase.service.detectInstall()).toMatchObject({ found: true, source: 'config', executablePath: exePath });

    // Alternate casing of gw.exe on a case-insensitive filesystem.
    mkdirSync(join(root, 'game2'));
    const lowerExe = join(root, 'game2', 'gw.exe');
    writeFileSync(lowerExe, 'exe', 'utf8');
    writeFileSync(join(root, 'game2', 'Gw.dat'), 'd', 'utf8');
    const quoted = setup({ config: { executablePath: `"${join(root, 'game2', 'gw.exe')}"` } });
    const info = quoted.service.detectInstall();
    expect(info.found).toBe(true);
    expect(info.source).toBe('config');
    expect(info.executablePath?.toLowerCase()).toBe(lowerExe.toLowerCase());
  });

  it('rejects a config path pointing to a non-Gw.exe file and falls through', () => {
    const otherExe = join(root, 'Other.exe');
    writeFileSync(otherExe, 'x', 'utf8');
    const fallback = join(root, 'common', 'Gw.exe');
    mkdirSync(dirname(fallback), { recursive: true });
    writeFileSync(fallback, 'x', 'utf8');
    writeFileSync(join(dirname(fallback), 'Gw.dat'), 'd', 'utf8');
    const { service } = setup({ config: { executablePath: otherExe }, detectOptions: { commonPaths: [fallback] } });
    const info = service.detectInstall();
    expect(info.found).toBe(true);
    expect(info.source).toBe('common');
    expect(info.executablePath).toBe(fallback);
    expect(info.warnings.some((w) => /Configured game path was not found/.test(w))).toBe(true);
  });

  it('falls back to common paths when config is empty', () => {
    const { service } = setup({ detectOptions: { commonPaths: [join(root, 'missing', 'Gw.exe'), exePath] } });
    const info = service.detectInstall();
    expect(info.source).toBe('common');
    expect(info.executablePath).toBe(exePath);
  });

  it('returns found:false with source none when nothing exists', () => {
    const { service } = setup({ detectOptions: { commonPaths: [join(root, 'nope', 'Gw.exe')] } });
    const info = service.detectInstall();
    expect(info).toEqual({
      found: false,
      executablePath: null,
      directory: null,
      source: 'none',
      version: null,
      datSizeBytes: null,
      datModifiedAt: null,
      executableModifiedAt: null,
      warnings: [],
    });
  });

  it('detects a Steam library via libraryfolders.vdf and manifest/named/generic layouts', () => {
    const steamRoot = join(root, 'steam');
    const libA = join(root, 'libA');
    const libB = join(root, 'libB');
    const libC = join(root, 'libC');
    mkdirSync(join(steamRoot, 'steamapps'), { recursive: true });
    mkdirSync(join(libA, 'steamapps', 'common'), { recursive: true });
    writeFileSync(
      join(steamRoot, 'steamapps', 'libraryfolders.vdf'),
      `"libraryfolders"\n{\n"1" { "path" "${libA.replace(/\\/g, '\\\\')}" }\n"2" { "path" "${libB.replace(/\\/g, '\\\\')}" }\n"3" { "path" "${libC.replace(/\\/g, '\\\\')}" }\n}`,
      'utf8',
    );
    // libA: named layout "Guild Wars Reforged"
    const exeA = join(libA, 'steamapps', 'common', 'Guild Wars Reforged', 'Gw.exe');
    mkdirSync(dirname(exeA), { recursive: true });
    writeFileSync(exeA, 'exe', 'utf8');
    writeFileSync(join(dirname(exeA), 'Gw.dat'), 'dat', 'utf8');

    const a = setup({ detectOptions: { steamRoots: [steamRoot] } });
    expect(a.service.detectInstall()).toMatchObject({ found: true, source: 'steam', executablePath: exeA });

    // Remove libA → libB manifest layout "Custom GW Dir"
    removeTempDir(libA);
    const dirB = join(libB, 'steamapps', 'common', 'Custom GW Dir');
    mkdirSync(dirB, { recursive: true });
    writeFileSync(join(libB, 'steamapps', 'appmanifest_29720.acf'), '"AppState" { "installdir" "Custom GW Dir" }', 'utf8');
    const exeB = join(dirB, 'Gw.exe');
    writeFileSync(exeB, 'exe', 'utf8');
    const b = setup({ detectOptions: { steamRoots: [steamRoot] } });
    expect(b.service.detectInstall()).toMatchObject({ found: true, source: 'steam', executablePath: exeB });

    // Remove libB → libC generic `common/*/Gw.exe` scan
    removeTempDir(libB);
    const exeC = join(libC, 'steamapps', 'common', 'Whatever Folder', 'Gw.exe');
    mkdirSync(dirname(exeC), { recursive: true });
    writeFileSync(exeC, 'exe', 'utf8');
    const c = setup({ detectOptions: { steamRoots: [steamRoot] } });
    expect(c.service.detectInstall()).toMatchObject({ found: true, source: 'steam', executablePath: exeC });
  });

  it('detects via the Windows registry (reg query) after Steam', () => {
    const regOutput = `HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\ArenaNet\\Guild Wars\r\n    InstallPath    REG_SZ    ${gameDir}\r\n`;
    const execCalls: string[][] = [];
    const { service } = setup({
      detectOptions: {
        steamRoots: [],
        commonPaths: [],
        exec: (command, args) => {
          execCalls.push([command, ...args]);
          if (command === 'reg' && args[1] === 'HKLM\\SOFTWARE\\WOW6432Node\\ArenaNet\\Guild Wars') return regOutput;
          return null;
        },
      },
    });
    const info = service.detectInstall();
    expect(info.found).toBe(true);
    expect(info.source).toBe('registry');
    expect(info.executablePath).toBe(exePath);
    expect(execCalls.some((c) => c[0] === 'reg' && c.includes('query'))).toBe(true);
  });
});

describe('GameDetectService – Gw.dat and warnings', () => {
  it('warns when Gw.dat is missing and reads the APPDATA fallback when present', () => {
    const dir2 = join(root, 'game2');
    mkdirSync(dir2);
    const exe2 = join(dir2, 'Gw.exe');
    writeFileSync(exe2, 'exe', 'utf8');
    const { service } = setup({ config: { executablePath: dir2 } });
    const missing = service.detectInstall();
    expect(missing.datSizeBytes).toBeNull();
    expect(missing.datModifiedAt).toBeNull();
    expect(missing.warnings).toContain('Gw.dat was not found next to Gw.exe');

    // Fallback in %APPDATA%\Guild Wars\Gw.dat
    const appDat = join(root, 'appdata', 'Guild Wars', 'Gw.dat');
    mkdirSync(dirname(appDat), { recursive: true });
    writeFileSync(appDat, 'appdata-dat', 'utf8');
    const info = service.detectInstall();
    expect(info.datSizeBytes).toBe(Buffer.byteLength('appdata-dat'));
    expect(info.warnings).not.toContain('Gw.dat was not found next to Gw.exe');
  });

  it('warns when the game folder is not writable', () => {
    const { service } = setup({
      config: { executablePath: exePath },
      detectOptions: { isWritableDir: () => false },
    });
    const info = service.detectInstall();
    expect(info.warnings.some((w) => /not be writable/i.test(w))).toBe(true);
  });

  it('caches the result and returns copies', () => {
    const { service } = setup({ config: { executablePath: exePath } });
    const first = service.detectInstall();
    first.warnings.push('mutated');
    const cached = service.getCached();
    expect(cached?.warnings).toEqual([]);
    expect(service.getCached()).not.toBe(cached);
  });
});

describe('GameDetectService – patch baseline detection', () => {
  it('notifies once when Gw.dat changes and emits game:install', () => {
    const { service, stateStore, events, notifications } = setup({ config: { executablePath: exePath } });
    service.detectInstall();
    const baseline = stateStore.get().gameBaseline;
    expect(baseline).toEqual({
      exePath,
      datModifiedAt: new Date(statSync(datPath).mtimeMs).toISOString(),
      datSizeBytes: Buffer.byteLength('dat-content-v1'),
    });
    expect(events).toHaveLength(0);

    // No change → no events.
    service.detectInstall();
    expect(events).toHaveLength(0);
    expect(notifications).toHaveLength(0);

    // Simulate a game patch: new size and newer mtime.
    writeFileSync(datPath, 'dat-content-version-two-longer', 'utf8');
    const future = new Date(Date.now() + 60_000);
    utimesSync(datPath, future, future);
    const info = service.detectInstall();
    expect(events.map((e) => e.event)).toEqual(['game:install']);
    expect((events[0].payload as GameInstallInfo).datSizeBytes).toBe(Buffer.byteLength('dat-content-version-two-longer'));
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ kind: 'info', title: 'Spiel aktualisiert', view: 'game', desktop: true });
    expect(notifications[0].body).toContain('Gw.dat');
    expect(notifications[0].body).toContain(formatBytes(Buffer.byteLength('dat-content-version-two-longer')));
    expect(notifications[0].body).toContain(info.datModifiedAt as string);
    expect(stateStore.get().gameBaseline?.datSizeBytes).toBe(Buffer.byteLength('dat-content-version-two-longer'));

    // Baseline refreshed → no duplicate notification.
    service.detectInstall();
    expect(notifications).toHaveLength(1);
    expect(events).toHaveLength(1);
  });

  it('uses English notification text when locale is en', () => {
    const { service, notifications } = setup({ config: { executablePath: exePath }, locale: 'en' });
    service.detectInstall();
    writeFileSync(datPath, 'changed to a new size', 'utf8');
    service.detectInstall();
    expect(notifications).toHaveLength(1);
    expect(notifications[0].title).toBe('Game updated');
    expect(notifications[0].body).toMatch(/^Gw\.dat was updated/);
  });

  it('does not notify when detectPatches is disabled but still refreshes the baseline', () => {
    const { service, stateStore, notifications } = setup({
      config: { executablePath: exePath, detectPatches: false },
    });
    service.detectInstall();
    writeFileSync(datPath, 'another much longer dat file content', 'utf8');
    service.detectInstall();
    expect(notifications).toHaveLength(0);
    expect(stateStore.get().gameBaseline?.datSizeBytes).toBe(Buffer.byteLength('another much longer dat file content'));
  });

  it('emits game:install when the executable path changes without a patch notification', () => {
    const dir2 = join(root, 'game2');
    mkdirSync(dir2);
    const exe2 = join(dir2, 'Gw.exe');
    writeFileSync(exe2, 'exe2', 'utf8');
    writeFileSync(join(dir2, 'Gw.dat'), 'other dat', 'utf8');
    const { service, config, events, notifications } = setup({ config: { executablePath: exePath } });
    service.detectInstall();
    config.game.executablePath = dir2;
    const info = service.detectInstall();
    expect(info.executablePath).toBe(exe2);
    expect(events.map((e) => e.event)).toEqual(['game:install']);
    expect(notifications).toHaveLength(0);
  });

  it('recheck() uses the cached install without changing detection source', () => {
    const { service, events, notifications, detectDebug } = setupWithRecheck();
    void detectDebug;
    service.detectInstall();
    expect(events).toHaveLength(0);
    writeFileSync(datPath, 'recheck changed the file', 'utf8');
    const info = service.recheck();
    expect(info.found).toBe(true);
    expect(info.source).toBe('config');
    expect(events.map((e) => e.event)).toEqual(['game:install']);
    expect(notifications).toHaveLength(1);
    expect(notifications[0].title).toBe('Spiel aktualisiert');
  });
});

function setupWithRecheck() {
  const base = setup({ config: { executablePath: exePath } });
  return { ...base, detectDebug: true };
}
