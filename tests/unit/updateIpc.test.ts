import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IpcContext } from '../../src/main/ipc';
import type { AppConfig, UpdateStatus } from '@shared/contracts';
import { createDefaultConfig } from '../../src/main/services/configValidation';
import { captureEmit, fakeLogger, makeTempDir, removeTempDir } from './helpers';

type IpcListener = (event: unknown, channel: unknown, payload: unknown) => Promise<unknown>;

const mockState = vi.hoisted(() => ({
  handlers: new Map<string, IpcListener>(),
}));

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.1.0',
    isPackaged: false,
    getLocale: () => 'en',
    getLoginItemSettings: () => ({ openAtLogin: false }),
    quit: () => {},
  },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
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

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      await fn();
    } catch {
      /* ignore */
    }
  }
  mockState.handlers.clear();
});

function idleStatus(overrides: Partial<UpdateStatus> = {}): UpdateStatus {
  return {
    state: 'idle',
    currentVersion: '1.1.0',
    latestVersion: null,
    notes: null,
    publishedAt: null,
    asset: null,
    download: null,
    downloadedPath: null,
    lastCheckedAt: null,
    error: null,
    source: 'none',
    canInstall: false,
    installKind: 'dev',
    ...overrides,
  };
}

function createIpcHarness() {
  const userDataPath = makeTempDir('gwrt-update-ipc-');
  cleanups.push(() => removeTempDir(userDataPath));
  const config: AppConfig = createDefaultConfig();
  const { events, emit } = captureEmit();
  const log = fakeLogger();

  let currentStatus = idleStatus();
  const updateService = {
    getStatus: vi.fn(() => currentStatus),
    check: vi.fn(async () => {
      currentStatus = idleStatus({ state: 'up_to_date', latestVersion: '1.1.0', source: 'custom', lastCheckedAt: '2026-12-25T12:00:00.000Z' });
      return currentStatus;
    }),
    download: vi.fn(async () => {
      currentStatus = idleStatus({ state: 'downloaded', latestVersion: '1.2.0', downloadedPath: join(userDataPath, 'updates', 'app.exe') });
      return currentStatus;
    }),
    install: vi.fn(async () => ({ ok: true as const })),
  };

  const gameLauncher = {
    getStatus: vi.fn(() => ({ state: 'stopped', pid: null })),
    restartWithCharacter: vi.fn(async (payload: unknown) => {
      const name = (payload as { characterName?: string } | null)?.characterName;
      if (name === 'Alt') return { ok: true, pid: 4321 };
      return { ok: false, error: 'Invalid character name' };
    }),
    stop: vi.fn(() => ({ ok: true })),
    launch: vi.fn(async () => ({ ok: true, pid: 1 })),
    getSessions: vi.fn(() => []),
  };

  const ctx = {
    userDataPath,
    logger: log,
    configService: { getConfig: () => config, loadOk: true },
    secretsService: { getStatus: () => ({ gamePassword: false, discordWebhook: false, encryptionAvailable: true }), isEncryptionAvailable: () => true },
    notificationService: { list: () => [] },
    gameDetect: {
      getCached: () => ({ found: false, directory: null, executablePath: null, source: 'none' }),
      detectInstall: () => ({ found: false, directory: null, executablePath: null, source: 'none' }),
    },
    gameLauncher,
    eventsService: { getState: () => ({}) },
    buildsService: { getState: () => ({ builds: [] }) },
    wikiService: {},
    backupService: {},
    mods: { getState: () => ({ conflicts: [], needsApply: false }) },
    trade: { getState: () => ({}) },
    bridge: { getSnapshot: () => ({ status: { state: 'unavailable', error: null }, health: null }) },
    updateService,
    hud: { setOpen: () => ({ open: false }) },
    showMain: () => {},
    quit: () => {},
  } as unknown as IpcContext;

  const removeIpc = registerIpc(ctx);
  cleanups.push(removeIpc);
  const listener = mockState.handlers.get('gw:invoke');
  expect(listener).toBeTypeOf('function');
  const invoke = <T>(channel: string, payload?: unknown): Promise<T> => listener!(null, channel, payload) as Promise<T>;
  return {
    invoke,
    config,
    events,
    emit,
    log,
    updateService,
    gameLauncher,
    setStatus: (next: UpdateStatus) => {
      currentStatus = next;
    },
  };
}

const UPDATE_CHANNELS = ['update:getStatus', 'update:check', 'update:download', 'update:install'] as const;

describe('v1.1 IPC: updater + character restart', () => {
  it('exposes all update RPCs in IPC_CHANNELS', () => {
    for (const channel of UPDATE_CHANNELS) {
      expect(IPC_CHANNELS).toContain(channel);
    }
    expect(IPC_CHANNELS).toContain('game:restartWithCharacter');
  });

  it('update:getStatus / check / download / install forward to the UpdateService port', async () => {
    const h = createIpcHarness();

    expect(await h.invoke<UpdateStatus>('update:getStatus')).toEqual(h.updateService.getStatus());

    const checked = await h.invoke<UpdateStatus>('update:check');
    expect(h.updateService.check).toHaveBeenCalledTimes(1);
    expect(checked.state).toBe('up_to_date');
    expect(checked.source).toBe('custom');
    expect(checked.lastCheckedAt).toBe('2026-12-25T12:00:00.000Z');

    const downloaded = await h.invoke<UpdateStatus>('update:download');
    expect(h.updateService.download).toHaveBeenCalledTimes(1);
    expect(downloaded.state).toBe('downloaded');
    expect(downloaded.downloadedPath).toMatch(/updates[\\/]app\.exe$/);

    const installed = await h.invoke<{ ok: boolean }>('update:install');
    expect(h.updateService.install).toHaveBeenCalledTimes(1);
    expect(installed).toEqual({ ok: true });

    expect(await h.invoke<UpdateStatus>('update:getStatus')).toMatchObject({ state: 'downloaded' });
  });

  it('app:bootstrap includes the current updateStatus', async () => {
    const h = createIpcHarness();
    const status = idleStatus({ state: 'available', latestVersion: '1.2.0', source: 'github' });
    h.setStatus(status);
    const bootstrap = await h.invoke<{ updateStatus: UpdateStatus }>('app:bootstrap');
    expect(bootstrap.updateStatus).toEqual(status);
    expect(h.updateService.getStatus).toHaveBeenCalled();
  });

  it('game:restartWithCharacter validates/forwards the payload and returns the launcher result', async () => {
    const h = createIpcHarness();
    expect(await h.invoke('game:restartWithCharacter', { characterName: 'Alt' })).toEqual({ ok: true, pid: 4321 });
    expect(h.gameLauncher.restartWithCharacter).toHaveBeenLastCalledWith({ characterName: 'Alt' });
    expect(await h.invoke('game:restartWithCharacter', { characterName: '' })).toEqual({
      ok: false,
      error: 'Invalid character name',
    });
    expect(h.gameLauncher.restartWithCharacter).toHaveBeenLastCalledWith({ characterName: '' });
    expect(await h.invoke('game:restartWithCharacter', undefined)).toEqual({
      ok: false,
      error: 'Invalid character name',
    });
  });

  it('surfaces RPC failures as short errors and logs them', async () => {
    const h = createIpcHarness();
    h.updateService.install.mockRejectedValueOnce(new Error('install exploded'));
    await expect(h.invoke('update:install')).rejects.toThrow('install exploded');
    expect(h.log.errors.some((e) => e.includes('RPC update:install failed: install exploded'))).toBe(true);
  });
});
