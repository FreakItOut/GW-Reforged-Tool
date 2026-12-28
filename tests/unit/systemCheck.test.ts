import { describe, expect, it } from 'vitest';
import type { BridgeStatus, GWToolboxPluginsState, TradeStatus } from '@shared/contracts';
import {
  GAME_DRIVE_WARN_FREE_BYTES,
  driveRootOf,
  formatBytes,
  parseBridgeModeFromLog,
  runSystemCheck,
  type SystemCheckContext,
} from '../../src/main/services/systemCheck';

const GIB = 1024 * 1024 * 1024;

function bridgeStatus(overrides: Partial<BridgeStatus> = {}): BridgeStatus {
  return {
    state: 'connected',
    baseUrl: 'http://127.0.0.1:5180',
    port: 5180,
    pid: 4242,
    protocol: 1,
    bridgeVersion: '1.3.0',
    gwcaVersion: '4.13.1',
    capabilities: ['state', 'entities'],
    lastCheckedAt: null,
    error: null,
    ...overrides,
  };
}

function tradeStatus(): TradeStatus {
  return {
    channels: {
      kamadan: { channel: 'kamadan', state: 'connected', lastMessageAt: 1, connectedAt: 1, error: null },
      ascalon: { channel: 'ascalon', state: 'error', lastMessageAt: null, connectedAt: null, error: 'boom' },
    },
    updatedAt: '2026-12-24T12:00:00.000Z',
  };
}

const gwtState: GWToolboxPluginsState = {
  available: true,
  profileDir: 'C:\\Users\\Tester\\Documents\\GWToolboxpp\\host',
  pluginsDir: 'C:\\Users\\Tester\\Documents\\GWToolboxpp\\host\\plugins',
  configPath: 'C:\\Users\\Tester\\Documents\\GWToolboxpp\\host\\configs\\default\\modules\\Plugins.json',
  running: false,
  plugins: [
    { fileName: 'A.dll', sizeBytes: 10, modifiedAt: null, enabled: true, hasConfig: false },
    { fileName: 'B.dll', sizeBytes: 10, modifiedAt: null, enabled: false, hasConfig: false },
    { fileName: 'C.dll', sizeBytes: 10, modifiedAt: null, enabled: false, hasConfig: false },
  ],
  worldCompletion: null,
  error: null,
};

function baseContext(overrides: Partial<SystemCheckContext> = {}): SystemCheckContext {
  return {
    now: () => new Date('2026-12-24T12:00:00.000Z'),
    appVersion: '1.0.0',
    versions: { electron: '45.0.0', chrome: '140.0.0', node: '22.0.0' },
    platform: 'win32',
    arch: 'x64',
    osRelease: () => '10.0.26100',
    cpus: () => [{ model: 'Test CPU @ 3.5GHz' }, { model: 'Test CPU @ 3.5GHz' }, { model: 'Test CPU @ 3.5GHz' }, { model: 'Test CPU @ 3.5GHz' }],
    memory: () => ({ totalBytes: 16 * GIB, freeBytes: 8 * GIB }),
    gpu: () => ({ devices: [{ name: 'Test GPU', vendor: 'TestVendor' }] }),
    gameDir: 'C:\\Games\\Guild Wars',
    install: {
      found: true,
      directory: 'C:\\Games\\Guild Wars',
      executablePath: 'C:\\Games\\Guild Wars\\Gw.exe',
      source: 'config',
      version: null,
      datSizeBytes: 100,
      datModifiedAt: null,
      executableModifiedAt: null,
      warnings: [],
    },
    statfs: () => ({ totalBytes: 100 * GIB, freeBytes: 20 * GIB }),
    exeExists: () => true,
    exeSizeBytes: 4.8 * 1024 * 1024,
    mods: { conflicts: [], needsApply: false, appliedAt: '2026-12-24T11:00:00.000Z', appliedGameDir: 'c:\\games\\guild wars' },
    bridge: { status: bridgeStatus(), mode: 'bridge', enabled: true },
    bridgeLogText: '2026-12-24T11:00:00Z bridge mode: GWCA hooks enabled (no GWToolbox detected)\n',
    gwtoolbox: gwtState,
    trade: tradeStatus(),
    ...overrides,
  };
}

function checksById(report: Awaited<ReturnType<typeof runSystemCheck>>) {
  return Object.fromEntries(report.groups.flatMap((g) => g.checks).map((c) => [c.id, c]));
}

describe('systemCheck helpers', () => {
  it('formats byte sizes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatBytes(2.5 * GIB)).toBe('2.5 GB');
    expect(formatBytes(-1)).toBe('unknown');
    expect(formatBytes(Number.NaN)).toBe('unknown');
  });

  it('extracts drive roots from Windows, extended-length and POSIX paths (UNC stays null)', () => {
    expect(driveRootOf('C:\\Games\\Guild Wars')).toBe('C:\\');
    expect(driveRootOf('d:/games/gw')).toBe('D:\\');
    expect(driveRootOf('\\\\?\\C:\\Games\\Guild Wars')).toBe('C:\\');
    expect(driveRootOf('\\\\?\\d:\\Games')).toBe('D:\\');
    expect(driveRootOf('/home/hero/gw')).toBe('/');
    expect(driveRootOf('\\\\server\\share\\Guild Wars')).toBeNull();
    expect(driveRootOf('\\\\?\\UNC\\server\\share\\GW')).toBeNull();
    expect(driveRootOf('relative/path')).toBeNull();
    expect(driveRootOf('')).toBeNull();
  });

  it('parses the bridge run mode only from the definitive lifecycle lines (last one wins)', () => {
    const HOOKS = '2026-12-24T11:00:00Z bridge mode: GWCA hooks enabled (no GWToolbox detected)';
    const HOOKLESS = '2026-12-24T11:00:00Z GWCA hooks disabled for GWToolbox compatibility (direct-memory mode)';
    expect(parseBridgeModeFromLog(HOOKS)).toBe('hooks');
    expect(parseBridgeModeFromLog(HOOKLESS)).toBe('hookless');
    expect(parseBridgeModeFromLog(`${HOOKS}\n${HOOKLESS}`)).toBe('hookless');
    expect(parseBridgeModeFromLog(`${HOOKLESS}\n${HOOKS}`)).toBe('hooks');
    // Non-definitive lines never claim hookless: a failed/partial disable leaves the mode unknown
    // or keeps the last definitive line.
    expect(parseBridgeModeFromLog('initialising GWCA without hooks')).toBe('unknown');
    expect(parseBridgeModeFromLog('GWCA hooks disabled (direct-memory mode)')).toBe('unknown');
    expect(parseBridgeModeFromLog('hooks enabled\nhooks disabled (direct-memory mode)')).toBe('unknown');
    expect(parseBridgeModeFromLog(`${HOOKS}\nGWCA hooks disabled for GWToolbox compatibility failed: timeout`)).toBe('hooks');
    expect(parseBridgeModeFromLog('nothing relevant here')).toBe('unknown');
    expect(parseBridgeModeFromLog('')).toBe('unknown');
    expect(parseBridgeModeFromLog(null)).toBe('unknown');
  });
});

describe('runSystemCheck', () => {
  it('returns the documented groups and check ids', async () => {
    const report = await runSystemCheck(baseContext());
    expect(report.generatedAt).toBe('2026-12-24T12:00:00.000Z');
    expect(report.groups.map((g) => g.id)).toEqual(['app', 'system', 'gpu', 'storage', 'game', 'mods', 'bridge', 'gwtoolbox', 'trade']);
    const ids = report.groups.flatMap((g) => g.checks.map((c) => c.id));
    expect(ids).toEqual([
      'app-version',
      'app-runtime',
      'system-os',
      'system-cpu',
      'system-memory',
      'gpu-devices',
      'storage-game-drive',
      'game-install',
      'game-executable',
      'mods-state',
      'mods-applied-dir',
      'bridge-status',
      'bridge-capabilities',
      'bridge-hooks',
      'gwtoolbox-profile',
      'gwtoolbox-plugins',
      'trade-kamadan',
      'trade-ascalon',
    ]);
  });

  it('fills the report from the injected providers', async () => {
    const byId = checksById(await runSystemCheck(baseContext()));
    expect(byId['app-version']).toEqual({ id: 'app-version', label: 'App version', status: 'info', value: '1.0.0' });
    expect(byId['app-runtime'].value).toBe('Electron 45.0.0 · Chrome 140.0.0 · Node 22.0.0');
    expect(byId['system-os']).toEqual({ id: 'system-os', label: 'Operating system', status: 'info', value: 'win32 10.0.26100 (x64)' });
    expect(byId['system-cpu'].value).toBe('Test CPU @ 3.5GHz · 4 cores');
    expect(byId['system-memory']).toMatchObject({ status: 'ok', value: '8.0 GB free of 16.0 GB' });
    expect(byId['gpu-devices']).toMatchObject({ status: 'ok', value: 'Test GPU (TestVendor)' });
    expect(byId['storage-game-drive']).toMatchObject({
      label: 'Game drive (C:\\)',
      status: 'ok',
      value: '20.0 GB free of 100.0 GB',
    });
    expect(byId['game-install']).toMatchObject({ status: 'ok', value: 'C:\\Games\\Guild Wars', detail: 'Detected via config' });
    expect(byId['game-executable']).toMatchObject({ status: 'ok' });
    expect(byId['game-executable'].value).toBe('C:\\Games\\Guild Wars\\Gw.exe (4.8 MB)');
    expect(byId['mods-state']).toEqual({ id: 'mods-state', label: 'Loadout', status: 'ok', value: 'Applied' });
    expect(byId['mods-applied-dir'].value).toBe('c:\\games\\guild wars');
    expect(byId['bridge-status']).toMatchObject({ status: 'ok' });
    expect(byId['bridge-status'].value).toBe('connected · mode bridge');
    expect(byId['bridge-capabilities'].value).toBe('state, entities');
    expect(byId['bridge-hooks']).toMatchObject({ status: 'info', value: 'Hooks enabled' });
    expect(byId['gwtoolbox-profile']).toMatchObject({ status: 'ok', value: gwtState.profileDir });
    expect(byId['gwtoolbox-plugins'].value).toBe('3 installed · 1 enabled');
    expect(byId['trade-kamadan']).toMatchObject({ status: 'ok', value: 'connected' });
    expect(byId['trade-ascalon']).toMatchObject({ status: 'warn', value: 'error', detail: 'boom' });
  });

  it('warns when free space on the game drive is below 5 GB', async () => {
    const byId = checksById(
      await runSystemCheck(
        baseContext({
          gameDir: 'd:\\Games\\GW',
          install: { found: true, directory: 'd:\\Games\\GW', executablePath: 'd:\\Games\\GW\\Gw.exe', source: 'config', version: null, datSizeBytes: null, datModifiedAt: null, executableModifiedAt: null, warnings: [] },
          statfs: () => ({ totalBytes: 100 * GIB, freeBytes: GAME_DRIVE_WARN_FREE_BYTES - 1 }),
        }),
      ),
    );
    expect(byId['storage-game-drive'].label).toBe('Game drive (D:\\)');
    expect(byId['storage-game-drive'].status).toBe('warn');
    expect(byId['storage-game-drive'].detail).toMatch(/5 GB/);
  });

  it('degrades cleanly when optional providers are missing or fail', async () => {
    const byId = checksById(
      await runSystemCheck({
        appVersion: '',
        gpu: () => {
          throw new Error('GPU exploded');
        },
        statfs: () => null,
        install: null,
        gameDir: null,
        exeExists: () => false,
        mods: {
          needsApply: true,
          appliedAt: null,
          appliedGameDir: null,
          conflicts: [{ severity: 'error', kind: 'missing-install', mods: [], message: 'Missing tool' }],
        },
        bridge: { status: bridgeStatus({ state: 'unavailable', capabilities: [], error: 'not running' }), mode: 'off', enabled: true },
        bridgeLogText: null,
        gwtoolbox: null,
        trade: null,
      }),
    );
    expect(byId['app-version'].value).toBe('unknown');
    expect(byId['gpu-devices']).toMatchObject({ status: 'warn', value: 'Not detected', detail: 'GPU exploded' });
    expect(byId['storage-game-drive']).toMatchObject({ status: 'info', value: 'No game folder detected' });
    expect(byId['game-install']).toMatchObject({ status: 'error', value: 'Game folder not found' });
    expect(byId['game-executable']).toMatchObject({ status: 'error', value: 'Path unknown' });
    expect(byId['mods-state']).toMatchObject({ status: 'error', value: '1 error(s)', detail: 'Missing tool' });
    expect(byId['mods-applied-dir'].value).toBe('Not applied yet');
    expect(byId['bridge-status']).toMatchObject({ status: 'info', value: 'unavailable · mode off', detail: 'not running' });
    expect(byId['bridge-capabilities'].value).toBe('None reported');
    expect(byId['bridge-hooks']).toMatchObject({ status: 'info', value: 'Not available in bridge.log' });
    expect(byId['gwtoolbox-profile']).toMatchObject({ status: 'info', value: 'Not found' });
    expect(byId['trade-kamadan']).toMatchObject({ status: 'info', value: 'not connected' });

    const noGpu = checksById(await runSystemCheck(baseContext({ gpu: undefined, bridge: null, gwtoolbox: undefined, trade: null, mods: null })));
    expect(noGpu['gpu-devices'].status).toBe('warn');
    expect(noGpu['gpu-devices'].detail).toMatch(/not configured/);
    expect(noGpu['bridge-status']).toMatchObject({ status: 'info', value: 'Bridge status not provided' });
    expect(noGpu['mods-state']).toMatchObject({ status: 'info', value: 'Mods service state not provided' });
  });

  it('reports missing executable, hookless bridge mode and disabled bridge flag', async () => {
    const byId = checksById(
      await runSystemCheck(
        baseContext({
          exeExists: () => false,
          bridge: { status: bridgeStatus(), mode: 'bridge', enabled: false },
          bridgeLogText: 'GWCA hooks disabled for GWToolbox compatibility (direct-memory mode)\n',
          mods: { conflicts: [], needsApply: true, appliedAt: null, appliedGameDir: null },
        }),
      ),
    );
    expect(byId['game-executable']).toMatchObject({ status: 'error', value: 'Missing: C:\\Games\\Guild Wars\\Gw.exe' });
    expect(byId['bridge-hooks'].value).toBe('Hookless (direct memory)');
    expect(byId['bridge-status'].value).toBe('connected · mode bridge (disabled in settings)');
    expect(byId['mods-state']).toMatchObject({ status: 'warn', value: 'Changes pending apply' });
  });
});

describe('runSystemCheck – storage targets and rotated bridge logs (P3)', () => {
  it('probes UNC game folders directly instead of reporting "No game folder detected"', async () => {
    const targets: string[] = [];
    const unc = '\\\\server\\share\\Guild Wars';
    const byId = checksById(
      await runSystemCheck(
        baseContext({
          gameDir: unc,
          install: {
            found: true,
            directory: unc,
            executablePath: `${unc}\\Gw.exe`,
            source: 'config',
            version: null,
            datSizeBytes: null,
            datModifiedAt: null,
            executableModifiedAt: null,
            warnings: [],
          },
          statfs: async (target) => {
            targets.push(target);
            return { totalBytes: 100 * GIB, freeBytes: 20 * GIB };
          },
        }),
      ),
    );
    expect(targets).toEqual([unc]);
    expect(byId['storage-game-drive']).toMatchObject({ label: 'Game drive', status: 'ok', value: '20.0 GB free of 100.0 GB' });
  });

  it('resolves extended-length drive paths to their drive root and awaits async statfs', async () => {
    const targets: string[] = [];
    const extended = '\\\\?\\E:\\Games\\Guild Wars';
    const byId = checksById(
      await runSystemCheck(
        baseContext({
          gameDir: extended,
          install: {
            found: true,
            directory: extended,
            executablePath: `${extended}\\Gw.exe`,
            source: 'config',
            version: null,
            datSizeBytes: null,
            datModifiedAt: null,
            executableModifiedAt: null,
            warnings: [],
          },
          statfs: async (target) => {
            targets.push(target);
            return { totalBytes: 100 * GIB, freeBytes: 1 * GIB };
          },
        }),
      ),
    );
    expect(targets).toEqual(['E:\\']);
    expect(byId['storage-game-drive']).toMatchObject({ label: 'Game drive (E:\\)', status: 'warn' });
  });

  it('reports the drive label with unknown free space when statfs returns null or throws', async () => {
    const providers: Array<() => null> = [() => null, (() => { throw new Error('device not ready'); }) as unknown as () => null];
    for (const statfs of providers) {
      const byId = checksById(await runSystemCheck(baseContext({ statfs })));
      expect(byId['storage-game-drive']).toMatchObject({ label: 'Game drive (C:\\)', status: 'info', value: 'C: · free space unknown' });
    }
  });
});
