import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IpcContext } from '../../src/main/ipc';
import type { AppConfig } from '@shared/contracts';
import { BridgeService } from '../../src/main/services/bridgeService';
import { createDefaultConfig } from '../../src/main/services/configValidation';
import { captureEmit, fakeLogger, makeTempDir, removeTempDir } from './helpers';

type IpcListener = (event: unknown, channel: unknown, payload: unknown) => Promise<unknown>;

const mockState = vi.hoisted(() => ({
  handlers: new Map<string, IpcListener>(),
}));

vi.mock('electron', () => ({
  app: {
    getVersion: () => '0.0.0-test',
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

const sampleLoadout = {
  entries: [
    {
      heroId: 1,
      heroBehavior: 'Fight',
      build: {
        primary: 1,
        secondary: 2,
        attributes: [{ id: 17, basePoints: 10, totalPoints: 12 }],
        skills: [1, 2, 3, 4, 5, 6, 7, 8],
      },
    },
  ],
};

describe('bridge IPC RPC behavior with api.bridge.enabled=false', () => {
  it('fails all bridge RPCs cleanly, returns disabled snapshot and neutral diagnostics', async () => {
    const userDataPath = makeTempDir('gwrt-bridge-ipc-');
    const config: AppConfig = createDefaultConfig();
    config.api.mode = 'bridge';
    config.api.bridge.enabled = false;
    const service = new BridgeService({
      getConfig: () => config,
      emit: captureEmit().emit,
      logger: fakeLogger(),
      discoveryDir: join(userDataPath, 'bridge'),
      env: { ...process.env },
      WebSocketImpl: null,
    });
    service.init();
    service.start();
    cleanups.push(() => {
      service.dispose();
      removeTempDir(userDataPath);
    });

    const ctx = {
      userDataPath,
      logger: fakeLogger(),
      configService: { getConfig: () => config, loadOk: true },
      secretsService: { isEncryptionAvailable: () => true },
      notificationService: {},
      gameDetect: { getCached: () => null, detectInstall: () => ({ found: false, directory: null, executablePath: null, source: 'none' }) },
      gameLauncher: {},
      eventsService: {},
      buildsService: {},
      wikiService: {},
      backupService: {},
      mods: { getState: () => ({ conflicts: [], needsApply: false }) },
      trade: { getState: () => ({ status: null }) },
      bridge: service,
      hud: { setOpen: () => ({ open: false }) },
      showMain: () => {},
      quit: () => {},
    } as unknown as IpcContext;

    const removeIpc = registerIpc(ctx);
    cleanups.push(removeIpc);
    const listener = mockState.handlers.get('gw:invoke');
    expect(listener).toBeTypeOf('function');
    const invoke = <T>(channel: string, payload?: unknown): Promise<T> => listener!(null, channel, payload) as Promise<T>;

    const snap = await invoke<{ status: { state: string; error: string | null }; playerState: unknown }>('bridge:getSnapshot');
    expect(snap.status).toMatchObject({ state: 'unavailable', error: null });
    expect(snap.playerState).toBeNull();

    for (const [channel, payload] of [
      ['bridge:inject', undefined],
      ['bridge:applyBuild', { code: 'OgNDwcb/OkEtY9YmcXl+1CaB' }],
      ['bridge:setCharacter', { identifier: 'Hero' }],
      ['bridge:setPartyLoadout', { loadout: sampleLoadout }],
    ] as const) {
      expect(await invoke(channel, payload), channel).toEqual({ ok: false, error: 'ReforgedBridge is disabled' });
    }

    const rescan = await invoke<{ status: { state: string; error: string | null } }>('bridge:rescan');
    expect(rescan.status).toMatchObject({ state: 'unavailable', error: null });

    const report = await invoke<{ checks: Array<{ id: string; ok: boolean | null; detail: string }> }>('app:diagnostics');
    expect(report.checks.find((c) => c.id === 'refbridge')).toEqual({
      id: 'refbridge',
      ok: null,
      detail: 'ReforgedBridge disabled',
    });
    expect(report.checks.map((c) => c.id)).toHaveLength(9);
  });
});

describe('HUD IPC (hud:setOpen)', () => {
  it('forwards hud:setOpen to the HUD controller, validates the payload and keeps only the new RPC', async () => {
    const userDataPath = makeTempDir('gwrt-hud-ipc-');
    const calls: boolean[] = [];
    const ctx = {
      userDataPath,
      logger: fakeLogger(),
      configService: { getConfig: () => createDefaultConfig(), loadOk: true },
      secretsService: { isEncryptionAvailable: () => true },
      notificationService: {},
      gameDetect: {
        getCached: () => null,
        detectInstall: () => ({ found: false, directory: null, executablePath: null, source: 'none' }),
      },
      gameLauncher: {},
      eventsService: {},
      buildsService: {},
      wikiService: {},
      backupService: {},
      mods: { getState: () => ({ conflicts: [], needsApply: false }) },
      trade: { getState: () => ({ status: null }) },
      bridge: { getSnapshot: () => ({ status: { state: 'unavailable', error: null }, health: null }) },
      hud: {
        setOpen: (open: boolean) => {
          calls.push(open);
          return { open };
        },
      },
      showMain: () => {},
      quit: () => {},
    } as unknown as IpcContext;

    const removeIpc = registerIpc(ctx);
    cleanups.push(async () => {
      removeIpc();
      removeTempDir(userDataPath);
    });
    const listener = mockState.handlers.get('gw:invoke');
    expect(listener).toBeTypeOf('function');
    const invoke = (channel: string, payload?: unknown): Promise<unknown> =>
      listener!(null, channel, payload) as Promise<unknown>;

    expect(await invoke('hud:setOpen', { open: true })).toEqual({ open: true });
    expect(await invoke('hud:setOpen', { open: false })).toEqual({ open: false });
    expect(calls).toEqual([true, false]);

    for (const bad of ['yes', 1, null, undefined, {}, { open: 'yes' }]) {
      await expect(invoke('hud:setOpen', bad)).rejects.toThrow('Invalid HUD state');
    }
    expect(calls).toEqual([true, false]);

    // The old HUD channel and the removed connector namespace are not routed.
    const legacyPrefix = ['day', 'break'].join('') + ':';
    await expect(invoke('hud:setHudOpen', { open: true })).rejects.toThrow(/Unknown RPC channel/);
    await expect(invoke(`${legacyPrefix}setHudOpen`, { open: true })).rejects.toThrow(/Unknown RPC channel/);

    expect(IPC_CHANNELS).toContain('hud:setOpen');
    expect(IPC_CHANNELS.filter((c) => c.startsWith(legacyPrefix))).toEqual([]);
    expect(IPC_CHANNELS.filter((c) => c.startsWith('day'))).toEqual([]);
  });
});
