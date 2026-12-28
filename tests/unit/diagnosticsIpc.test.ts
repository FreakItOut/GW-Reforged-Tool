import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig, DiagnosticsExportResult, GWToolboxPluginsState, SystemCheckReport } from '@shared/contracts';
import { captureEmit, fakeLogger, makeTempDir, removeTempDir } from './helpers';

type IpcListener = (event: unknown, channel: unknown, payload: unknown) => Promise<unknown>;

const mockState = vi.hoisted(() => ({
  handlers: new Map<string, IpcListener>(),
  saveResult: { canceled: true, filePath: undefined as string | undefined },
  saveOptions: null as Record<string, unknown> | null,
  documentsDir: '',
  gpuInfo: { gpuDevice: [{ deviceString: 'Mock GPU 1000', driverVendor: 'MockVendor' }] } as unknown,
}));

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.0.0-test',
    isPackaged: false,
    getLocale: () => 'en',
    getLoginItemSettings: () => ({ openAtLogin: false }),
    quit: () => {},
    getPath: (name: string) => (name === 'documents' ? mockState.documentsDir : mockState.documentsDir),
    getGPUInfo: async () => mockState.gpuInfo,
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async (...args: unknown[]) => {
      const last = args[args.length - 1];
      mockState.saveOptions = last as Record<string, unknown>;
      return mockState.saveResult;
    },
  },
  ipcMain: {
    removeHandler: (channel: string) => {
      mockState.handlers.delete(channel);
    },
    handle: (channel: string, listener: IpcListener) => {
      mockState.handlers.set(channel, listener);
    },
  },
  shell: { openExternal: async () => {}, openPath: async () => '' },
  BrowserWindow: {
    getAllWindows: () => [],
    getFocusedWindow: () => null,
  },
}));

import { IPC_CHANNELS, registerIpc } from '../../src/main/ipc';
import { createDefaultConfig } from '../../src/main/services/configValidation';
import { GWToolboxService } from '../../src/main/services/gwtoolboxService';
import { readZipEntries } from '../../src/main/services/zip';

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
  mockState.handlers.clear();
  mockState.saveOptions = null;
  mockState.saveResult = { canceled: true, filePath: undefined };
  mockState.gpuInfo = { gpuDevice: [{ deviceString: 'Mock GPU 1000', driverVendor: 'MockVendor' }] };
});

function createHarness(options: { gwtoolboxOverride?: unknown } = {}) {
  const root = makeTempDir('gwrt-diag-ipc-');
  const userDataPath = join(root, 'userData');
  const logsDir = join(userDataPath, 'logs');
  const bridgeDir = join(userDataPath, 'bridge');
  const docsDir = join(root, 'docs');
  const profileDir = join(root, 'gwt-profile');
  mkdirSync(logsDir, { recursive: true });
  mkdirSync(bridgeDir, { recursive: true });
  mkdirSync(docsDir, { recursive: true });
  mkdirSync(join(profileDir, 'plugins'), { recursive: true });
  mkdirSync(join(profileDir, 'configs', 'default', 'modules'), { recursive: true });
  writeFileSync(join(profileDir, 'plugins', 'World Completion.dll'), Buffer.alloc(32, 1));
  writeFileSync(
    join(profileDir, 'configs', 'default', 'modules', 'Plugins.json'),
    JSON.stringify({ enabled_plugins: [] }),
    'utf8',
  );
  mockState.documentsDir = docsDir;
  const previousBridgeDir = process.env.GW_REFORGED_BRIDGE_DIR;
  process.env.GW_REFORGED_BRIDGE_DIR = bridgeDir;
  cleanups.push(() => {
    if (previousBridgeDir === undefined) delete process.env.GW_REFORGED_BRIDGE_DIR;
    else process.env.GW_REFORGED_BRIDGE_DIR = previousBridgeDir;
  });

  const config: AppConfig = createDefaultConfig();
  config.game.email = 'tester@example.com';
  config.game.characterName = 'Tester';
  const log = fakeLogger();
  const { emit } = captureEmit();
  const gwtoolbox = new GWToolboxService({ profileDir, env: {}, hostname: 'testhost' });
  const bridgeSnapshot = {
    status: {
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
    },
    health: null,
  };
  const ctx = {
    userDataPath,
    logger: log,
    configService: { getConfig: () => config, loadOk: true, update: () => config },
    secretsService: { isEncryptionAvailable: () => true, getStatus: () => ({ gamePassword: false, discordWebhook: false, encryptionAvailable: true }) },
    notificationService: { list: () => [] },
    gameDetect: {
      getCached: () => ({ found: true, directory: join(root, 'game'), executablePath: join(root, 'game', 'Gw.exe'), source: 'config', version: null, datSizeBytes: null, datModifiedAt: null, executableModifiedAt: null, warnings: [] }),
      detectInstall: () => ({ found: true, directory: join(root, 'game'), executablePath: join(root, 'game', 'Gw.exe'), source: 'config', version: null, datSizeBytes: null, datModifiedAt: null, executableModifiedAt: null, warnings: [] }),
    },
    gameLauncher: { getStatus: () => ({ state: 'stopped', pid: null }) },
    eventsService: {},
    buildsService: {},
    wikiService: {},
    backupService: {},
    mods: {
      getState: () => ({
        gameDir: join(root, 'game'),
        tools: [],
        tpfMods: [],
        conflicts: [],
        needsApply: false,
        appliedAt: null,
        appliedGameDir: null,
        backups: [],
      }),
    },
    gwtoolbox: options.gwtoolboxOverride ?? gwtoolbox,
    trade: { getState: () => ({ status: { channels: { kamadan: { channel: 'kamadan', state: 'disabled', lastMessageAt: null, connectedAt: null, error: null }, ascalon: { channel: 'ascalon', state: 'disabled', lastMessageAt: null, connectedAt: null, error: null } }, updatedAt: '2026-12-24T12:00:00.000Z' }, messages: [], quotes: { updatedAt: '', entries: [], source: 'none', error: null }, alertHits: [], historyCount: 0 }) },
    bridge: { getSnapshot: () => bridgeSnapshot },
    updateService: { getStatus: () => ({}) },
    hud: { setOpen: () => ({ open: false }) },
    showMain: () => {},
    quit: () => {},
  };
  const removeIpc = registerIpc(ctx as never);
  cleanups.push(() => {
    removeIpc();
    removeTempDir(root);
  });
  const listener = mockState.handlers.get('gw:invoke')!;
  const invoke = <T>(channel: string, payload?: unknown): Promise<T> =>
    listener(null, channel, payload) as Promise<T>;
  return { root, userDataPath, logsDir, bridgeDir, docsDir, profileDir, gwtoolbox, config, invoke, log };
}

describe('diagnostics:exportPackage', () => {
  it('returns canceled without writing when the save dialog is dismissed', async () => {
    const h = createHarness();
    const res = await h.invoke<DiagnosticsExportResult>('diagnostics:exportPackage');
    expect(res).toEqual({ ok: false, canceled: true });
    expect(mockState.saveOptions).toMatchObject({
      title: 'Export diagnostics package',
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
    });
    const defaultPath = String(mockState.saveOptions?.defaultPath ?? '');
    expect(defaultPath.startsWith(h.docsDir)).toBe(true);
    expect(defaultPath).toMatch(/GW-Reforged-Tool-Diagnose-\d{8}-\d{6}\.zip$/);
  });

  it('writes a redacted ZIP to the chosen path and reports bytes + entries', async () => {
    const h = createHarness();
    mockState.saveResult = { canceled: false, filePath: join(h.root, 'chosen', 'package.zip') };
    writeFileSync(
      join(h.logsDir, 'app.log'),
      'boot -email tester@example.com -password hunter2 -character "Müller"\nAuthorization: Bearer tok-123\n',
      'utf8',
    );
    writeFileSync(
      join(h.bridgeDir, 'bridge-4242.json'),
      JSON.stringify({ pid: 4242, port: 5180, token: 'discovery-token-xyz', protocol: 1, bridgeVersion: '1.3.0', gwcaVersion: '4.13.1', startedAt: '2026-12-24T11:59:00.000Z' }),
      'utf8',
    );
    writeFileSync(join(h.bridgeDir, 'bridge.log'), 'bridge mode: GWCA hooks enabled (no GWToolbox detected)\n', 'utf8');
    writeFileSync(join(h.userDataPath, 'state.json'), JSON.stringify({ version: 1, eventNotifications: {}, mods: { token: 'state-tok', needsApply: false } }), 'utf8');

    const res = await h.invoke<DiagnosticsExportResult>('diagnostics:exportPackage');
    expect(res.ok).toBe(true);
    expect(res.canceled).toBeUndefined();
    expect(res.path).toBe(join(h.root, 'chosen', 'package.zip'));
    const file = readFileSync(res.path as string);
    expect(res.bytes).toBe(file.length);
    expect(res.entries).toEqual([
      'manifest.json',
      'diagnostics.json',
      'system-check.json',
      'config.redacted.json',
      'state.redacted.json',
      'app.log.txt',
      'bridge.log.txt',
      'bridge-discovery.json',
      'gwtoolbox.json',
    ]);
    const files = Object.fromEntries(readZipEntries(file).map((e) => [e.name, e.data.toString('utf8')]));
    const everything = Object.values(files).join('\n');
    for (const secret of ['hunter2', 'tester@example.com', 'tok-123', 'discovery-token-xyz', 'state-tok']) {
      expect(everything, secret).not.toContain(secret);
    }
    expect(JSON.parse(files['config.redacted.json']).game.email).toBe('');
    expect(files['app.log.txt']).toContain('-character "Müller"');
    expect(files['bridge.log.txt']).toContain('GWCA hooks enabled');
    const discovery = JSON.parse(files['bridge-discovery.json']) as { files: Array<Record<string, unknown>> };
    expect(discovery.files[0]).toMatchObject({ pid: 4242, port: 5180 });
    expect(discovery.files[0]).not.toHaveProperty('token');
    const manifest = JSON.parse(files['manifest.json']) as { appVersion: string; entries: string[] };
    expect(manifest.appVersion).toBe('1.0.0-test');
    expect(manifest.entries).toEqual(res.entries);
    const gwt = JSON.parse(files['gwtoolbox.json']) as GWToolboxPluginsState;
    expect(gwt.available).toBe(true);
    expect(gwt.plugins.map((p) => p.fileName)).toEqual(['World Completion.dll']);
  });

  it('returns an error result when the target path cannot be written', async () => {
    const h = createHarness();
    const directoryPath = join(h.root, 'is-a-directory');
    mkdirSync(directoryPath, { recursive: true });
    mockState.saveResult = { canceled: false, filePath: directoryPath };
    const res = await h.invoke<DiagnosticsExportResult>('diagnostics:exportPackage');
    expect(res.ok).toBe(false);
    expect(res.canceled).toBeUndefined();
    expect(typeof res.error).toBe('string');
    expect(res.error?.length).toBeGreaterThan(0);
  });
});

describe('app:systemCheck', () => {
  it('returns the typed system report with injected runtime data', async () => {
    const h = createHarness();
    const report = await h.invoke<SystemCheckReport>('app:systemCheck');
    expect(report.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(report.groups.map((g) => g.id)).toEqual(['app', 'system', 'gpu', 'storage', 'game', 'mods', 'bridge', 'gwtoolbox', 'trade']);
    const byId = Object.fromEntries(report.groups.flatMap((g) => g.checks).map((c) => [c.id, c]));
    expect(byId['app-version']).toMatchObject({ status: 'info', value: '1.0.0-test' });
    expect(byId['gpu-devices']).toMatchObject({ status: 'ok' });
    expect(byId['gpu-devices'].value).toContain('Mock GPU 1000');
    expect(byId['bridge-status'].value).toContain('connected');
    expect(byId['gwtoolbox-plugins'].value).toContain('1 installed · 0 enabled');
    for (const check of report.groups.flatMap((g) => g.checks)) {
      expect(['ok', 'warn', 'error', 'info']).toContain(check.status);
      expect(typeof check.value).toBe('string');
      expect(check.label.length).toBeGreaterThan(0);
    }
  });
});

describe('gwtoolbox IPC', () => {
  it('routes getState / setPluginEnabled / setWorldCompletionSettings to the service', async () => {
    const h = createHarness();
    const initial = await h.invoke<GWToolboxPluginsState>('gwtoolbox:getState');
    expect(initial.available).toBe(true);
    expect(initial.plugins[0]).toMatchObject({ fileName: 'World Completion.dll', enabled: false });

    const enabled = await h.invoke<{ ok: boolean; state: GWToolboxPluginsState }>('gwtoolbox:setPluginEnabled', {
      fileName: 'World Completion.dll',
      enabled: true,
    });
    expect(enabled.ok).toBe(true);
    expect(enabled.state.plugins[0].enabled).toBe(true);

    const invalid = await h.invoke<{ ok: boolean; error?: string; state: GWToolboxPluginsState }>(
      'gwtoolbox:setPluginEnabled',
      { fileName: '../evil.dll', enabled: true },
    );
    expect(invalid.ok).toBe(false);
    expect(invalid.error).toMatch(/Invalid plugin file name/);

    const wc = await h.invoke<{ ok: boolean; state: GWToolboxPluginsState }>('gwtoolbox:setWorldCompletionSettings', {
      optimizationQuality: 1,
      randomizedRestarts: 4,
      relaxationPasses: 2,
    });
    expect(wc.ok).toBe(true);
    expect(wc.state.worldCompletion).toEqual({ optimizationQuality: 1, randomizedRestarts: 4, relaxationPasses: 2 });
    const persisted = JSON.parse(readFileSync(join(h.profileDir, 'plugins', 'World Completion.json'), 'utf8')) as Record<string, unknown>;
    expect(persisted['World Completion']).toEqual({
      optimization_quality: 1,
      randomized_restarts: 4,
      relaxation_passes: 2,
    });
  });

  it('gwtoolbox:getState awaits the async probe variant instead of calling the sync probe', async () => {
    const runningState: GWToolboxPluginsState = {
      available: true,
      profileDir: 'C:\\profile',
      pluginsDir: 'C:\\profile\\plugins',
      configPath: 'C:\\profile\\configs\\default\\modules\\Plugins.json',
      running: true,
      plugins: [],
      worldCompletion: null,
      error: null,
    };
    const calls: string[] = [];
    const h = createHarness({
      gwtoolboxOverride: {
        getState: () => {
          calls.push('sync');
          throw new Error('sync getState must not be used by IPC');
        },
        getStateAsync: async () => {
          calls.push('async');
          return runningState;
        },
        setPluginEnabled: async () => {
          calls.push('setPluginEnabled');
          return { ok: false, error: 'GWToolbox/Spiel läuft – bitte schließen', state: runningState };
        },
      },
    });
    expect(await h.invoke<GWToolboxPluginsState>('gwtoolbox:getState')).toEqual(runningState);
    const mutation = await h.invoke<{ ok: boolean; error?: string; state: GWToolboxPluginsState }>('gwtoolbox:setPluginEnabled', {
      fileName: 'A.dll',
      enabled: true,
    });
    expect(mutation.ok).toBe(false);
    expect(mutation.error).toBe('GWToolbox/Spiel läuft – bitte schließen');
    expect(mutation.state.running).toBe(true);
    expect(calls).toEqual(['async', 'setPluginEnabled']);

    // app:systemCheck and diagnostics:exportPackage degrade to a null GWToolbox section when the
    // async state probe throws.
    const broken = createHarness({
      gwtoolboxOverride: {
        getState: () => runningState,
        getStateAsync: async () => {
          throw new Error('probe exploded');
        },
      },
    });
    const report = await broken.invoke<SystemCheckReport>('app:systemCheck');
    const gwt = report.groups.find((g) => g.id === 'gwtoolbox');
    expect(gwt?.checks[0]).toMatchObject({ id: 'gwtoolbox-profile', status: 'info', value: 'Not found' });
    mockState.saveResult = { canceled: true, filePath: undefined };
    expect(await broken.invoke<DiagnosticsExportResult>('diagnostics:exportPackage')).toEqual({ ok: false, canceled: true });
  });

  it('exposes the new RPC channels in IPC_CHANNELS', () => {
    for (const channel of [
      'app:systemCheck',
      'diagnostics:exportPackage',
      'gwtoolbox:getState',
      'gwtoolbox:setPluginEnabled',
      'gwtoolbox:setWorldCompletionSettings',
    ]) {
      expect(IPC_CHANNELS).toContain(channel);
    }
  });
});

describe('app:systemCheck – rotated bridge logs (P3)', () => {
  it('parses bridge.log.1 then bridge.log and only trusts definitive hook mode lines', async () => {
    const h = createHarness();
    const HOOKS = '2026-12-24T11:00:00Z bridge mode: GWCA hooks enabled (no GWToolbox detected)\n';
    const HOOKLESS = '2026-12-24T11:00:00Z GWCA hooks disabled for GWToolbox compatibility (direct-memory mode)\n';
    const modeValue = async (): Promise<string> => {
      const report = await h.invoke<SystemCheckReport>('app:systemCheck');
      const byId = Object.fromEntries(report.groups.flatMap((g) => g.checks).map((c) => [c.id, c]));
      return byId['bridge-hooks'].value;
    };
    expect(await modeValue()).toBe('Not available in bridge.log');

    // Latest session's definitive hooks line is in the rotated file; the new log has only non-definitive text.
    writeFileSync(join(h.bridgeDir, 'bridge.log.1'), HOOKS, 'utf8');
    writeFileSync(join(h.bridgeDir, 'bridge.log'), 'starting bridge...\ninitialising GWCA without hooks\n', 'utf8');
    expect(await modeValue()).toBe('Hooks enabled');

    // Rotated logs: hookless session wrote the definitive line into the current log.
    writeFileSync(join(h.bridgeDir, 'bridge.log'), HOOKLESS, 'utf8');
    expect(await modeValue()).toBe('Hookless (direct memory)');

    // Current session is hooks mode again; a failed/partial "hooks disabled" line never reports hookless.
    writeFileSync(join(h.bridgeDir, 'bridge.log.1'), HOOKLESS, 'utf8');
    writeFileSync(join(h.bridgeDir, 'bridge.log'), `${HOOKS}GWCA hooks disabled for GWToolbox compatibility failed: timeout\n`, 'utf8');
    expect(await modeValue()).toBe('Hooks enabled');
  });
});
