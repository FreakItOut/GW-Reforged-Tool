// @vitest-environment jsdom
/**
 * Component-level regression tests for reviewer finding P3-7 (UpdatesSection state edges):
 * - unmount (section switch / view change) flushes pending valid debounced repo/feed edits exactly once
 * - invalid drafts are never saved on unmount
 * - a mount-time `update:getStatus` response cannot overwrite a newer `update:status` event
 * - a `getStatus` response still applies when nothing newer arrived (and when an RPC action invalidates it)
 *
 * `window.gw` is installed BEFORE SettingsView (and therefore `@renderer/lib/bridge`) is imported so the
 * module resolves to our fake RPC bridge instead of the demo bridge.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { AppConfig, BootstrapPayload, GwBridge, UpdateConfig, UpdateStatus } from '@shared/contracts';
import { translate } from '@renderer/i18n';
import { createEmptyBridgeSnapshot } from '@renderer/lib/live';
import { createEmptyUpdateStatus, normalizeUpdateConfig } from '@renderer/lib/update';
import { useAppStore } from '@renderer/store';

const tDe = (key: Parameters<typeof translate>[1]) => translate('de', key);

function status(overrides: Partial<UpdateStatus> = {}): UpdateStatus {
  return { ...createEmptyUpdateStatus({ currentVersion: '1.1.0' }), installKind: 'installer', ...overrides };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type InvokeImpl = (channel: string, arg: unknown) => Promise<unknown>;
let invokeImpl: InvokeImpl;
const invokeSpy = vi.fn((channel: string, ...args: unknown[]) => invokeImpl(channel, args[0]));

const fakeBridge: GwBridge = {
  invoke: invokeSpy as unknown as GwBridge['invoke'],
  on: (() => () => undefined) as unknown as GwBridge['on'],
};
window.gw = fakeBridge;

const { SettingsView } = await import('@renderer/views/SettingsView');

function bootstrapStore(updateStatus: UpdateStatus = status({ state: 'idle' })) {
  const base = createEmptyBridgeSnapshot({
    state: 'connected',
    baseUrl: 'http://127.0.0.1:5181',
    port: 5181,
    pid: 4321,
    protocol: 1,
    bridgeVersion: '1.0.0',
    gwcaVersion: null,
    capabilities: ['inventory'],
    lastCheckedAt: null,
    error: null,
  });
  const payload = {
    info: { version: '1.1.0' },
    paths: {},
    config: {
      window: { lastView: 'settings' },
      events: { notifyOnStart: true },
      api: { mode: 'bridge', bridge: { enabled: true, injectOnLaunch: true, pollIntervalMs: 1000, entityRange: 1500, maxEntities: 200 } },
      update: { autoCheck: true, feedUrl: '', repo: 'FreakItOut/GW-Reforged-Tool' },
    },
    secrets: {},
    gameStatus: {},
    gameInstall: {},
    mods: {},
    trade: {},
    bridge: base,
    events: {},
    builds: {},
    notifications: [],
    updateStatus,
  } as unknown as BootstrapPayload;
  useAppStore.getState().bootstrap(payload, 'demo');
  useAppStore.getState().setSettingsSection('updates');
}

interface Harness {
  configUpdates: UpdateConfig[];
  getStatusCalls: () => number;
}

/** Installs a fake RPC layer: config:update mirrors and persists into the store, getStatus uses `onGetStatus`. */
function installRpc(onGetStatus: () => Promise<UpdateStatus>): Harness {
  const configUpdates: UpdateConfig[] = [];
  let getStatusCalls = 0;
  invokeImpl = async (channel, arg) => {
    if (channel === 'update:getStatus') {
      getStatusCalls += 1;
      return onGetStatus();
    }
    if (channel === 'config:update') {
      const patch = (arg as { update: UpdateConfig }).update;
      configUpdates.push(patch);
      const prev = useAppStore.getState().config as AppConfig;
      const next = { ...prev, update: { ...normalizeUpdateConfig(prev.update), ...patch } };
      useAppStore.getState().setConfig(next);
      return next;
    }
    if (channel === 'update:check') return status({ state: 'available', latestVersion: '1.2.0' });
    throw new Error(`unexpected rpc: ${channel}`);
  };
  return { configUpdates, getStatusCalls: () => getStatusCalls };
}

beforeEach(() => {
  invokeSpy.mockClear();
  bootstrapStore();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('UpdatesSection (P3-7) unmount flush', () => {
  it('commits pending valid repo + feed edits once when the section unmounts', async () => {
    const rpc = installRpc(async () => status({ state: 'idle' }));
    const { container, unmount } = render(<SettingsView />);
    await waitFor(() => expect(rpc.getStatusCalls()).toBe(1));

    const repoInput = container.querySelector<HTMLInputElement>('#update-repo')!;
    const feedInput = container.querySelector<HTMLInputElement>('#update-manifest-url')!;
    fireEvent.change(repoInput, { target: { value: '  NewOwner/NewRepo  ' } });
    fireEvent.change(feedInput, { target: { value: 'https://example.com/latest.json' } });

    // Still inside the 650 ms debounce window: nothing persisted yet.
    expect(rpc.configUpdates).toHaveLength(0);

    unmount();

    await waitFor(() => expect(rpc.configUpdates).toHaveLength(1));
    expect(rpc.configUpdates[0]).toEqual({
      autoCheck: true,
      repo: 'NewOwner/NewRepo',
      feedUrl: 'https://example.com/latest.json',
      installOnQuit: false,
    });
    // Persisted through the normal serialized config path.
    expect(useAppStore.getState().config?.update).toEqual({
      autoCheck: true,
      repo: 'NewOwner/NewRepo',
      feedUrl: 'https://example.com/latest.json',
      installOnQuit: false,
    });
    // Give a late debounce timer a chance to fire: the flush must not be duplicated.
    await new Promise((r) => setTimeout(r, 720));
    expect(rpc.configUpdates).toHaveLength(1);
  });

  it('never saves an invalid draft on unmount and keeps the inline error while mounted', async () => {
    const rpc = installRpc(async () => status({ state: 'idle' }));
    const { container, unmount, queryByText } = render(<SettingsView />);
    await waitFor(() => expect(rpc.getStatusCalls()).toBe(1));

    const repoInput = container.querySelector<HTMLInputElement>('#update-repo')!;
    fireEvent.change(repoInput, { target: { value: 'not a repo' } });
    // Inline validation error is still rendered (and no timer/debounce save was scheduled).
    expect(queryByText(tDe('settings.updates.repoInvalid'))).not.toBeNull();
    expect(rpc.configUpdates).toHaveLength(0);

    unmount();
    await new Promise((r) => setTimeout(r, 720));
    expect(rpc.configUpdates).toHaveLength(0);
    expect(useAppStore.getState().config?.update?.repo).toBe('FreakItOut/GW-Reforged-Tool');
  });

  it('does not save again when the edit was already committed on blur before unmount', async () => {
    const rpc = installRpc(async () => status({ state: 'idle' }));
    const { container, unmount } = render(<SettingsView />);
    await waitFor(() => expect(rpc.getStatusCalls()).toBe(1));

    const repoInput = container.querySelector<HTMLInputElement>('#update-repo')!;
    fireEvent.change(repoInput, { target: { value: 'Owner/Repo' } });
    fireEvent.blur(repoInput);
    await waitFor(() => expect(rpc.configUpdates).toHaveLength(1));
    expect(rpc.configUpdates[0].repo).toBe('Owner/Repo');

    unmount();
    await new Promise((r) => setTimeout(r, 720));
    expect(rpc.configUpdates).toHaveLength(1);
  });

  it('flushes a pending valid feed clear (empty = GitHub Releases) on unmount', async () => {
    useAppStore.getState().setConfig({
      ...(useAppStore.getState().config as AppConfig),
      update: { autoCheck: true, repo: 'FreakItOut/GW-Reforged-Tool', feedUrl: 'https://example.com/latest.json' },
    });
    const rpc = installRpc(async () => status({ state: 'idle' }));
    const { container, unmount } = render(<SettingsView />);
    await waitFor(() => expect(rpc.getStatusCalls()).toBe(1));

    const feedInput = container.querySelector<HTMLInputElement>('#update-manifest-url')!;
    fireEvent.change(feedInput, { target: { value: '' } });
    expect(rpc.configUpdates).toHaveLength(0);

    unmount();
    await waitFor(() => expect(rpc.configUpdates).toHaveLength(1));
    expect(rpc.configUpdates[0].feedUrl).toBe('');
  });
});

describe('UpdatesSection (P3-7) stale getStatus response guard', () => {
  it('ignores a mount getStatus response when a newer update:status event arrived first', async () => {
    const pending = deferred<UpdateStatus>();
    const rpc = installRpc(() => pending.promise);
    const { container } = render(<SettingsView />);
    await waitFor(() => expect(rpc.getStatusCalls()).toBe(1));

    // Newer event (delivered through App.tsx → store.receiveUpdateStatus) while getStatus is still in flight.
    act(() => {
      useAppStore.getState().receiveUpdateStatus(status({ state: 'available', latestVersion: '1.2.0' }));
    });
    expect(container.querySelector('[data-update-state]')?.getAttribute('data-update-state')).toBe('available');

    // The older snapshot (checking) resolves afterwards and must be ignored.
    await act(async () => {
      pending.resolve(status({ state: 'checking' }));
      await pending.promise;
    });
    expect(useAppStore.getState().updateStatus.state).toBe('available');
    expect(useAppStore.getState().updateStatus.latestVersion).toBe('1.2.0');
    expect(container.querySelector('[data-update-state]')?.getAttribute('data-update-state')).toBe('available');
  });

  it('applies the getStatus response when no newer status arrived while it was in flight', async () => {
    const pending = deferred<UpdateStatus>();
    const rpc = installRpc(() => pending.promise);
    const { container } = render(<SettingsView />);
    await waitFor(() => expect(rpc.getStatusCalls()).toBe(1));

    await act(async () => {
      pending.resolve(status({ state: 'up_to_date', latestVersion: '1.1.0', lastCheckedAt: '2026-12-25T10:00:00.000Z' }));
      await pending.promise;
    });
    expect(useAppStore.getState().updateStatus.state).toBe('up_to_date');
    expect(container.querySelector('[data-update-state]')?.getAttribute('data-update-state')).toBe('up_to_date');
  });

  it('ignores a getStatus response captured before an update action started', async () => {
    const getStatus = deferred<UpdateStatus>();
    const check = deferred<UpdateStatus>();
    const configUpdates: UpdateConfig[] = [];
    invokeImpl = async (channel, arg) => {
      if (channel === 'update:getStatus') return getStatus.promise;
      if (channel === 'update:check') return check.promise;
      if (channel === 'config:update') {
        const patch = (arg as { update: UpdateConfig }).update;
        configUpdates.push(patch);
        return useAppStore.getState().config;
      }
      throw new Error(`unexpected rpc: ${channel}`);
    };
    const { container, getByText } = render(<SettingsView />);
    await waitFor(() => expect(invokeSpy).toHaveBeenCalledWith('update:getStatus'));

    // Start "check" while the mount getStatus is still pending → revision advances.
    fireEvent.click(getByText(tDe('settings.updates.check')));
    await waitFor(() => expect(invokeSpy).toHaveBeenCalledWith('update:check'));

    // The older idle snapshot resolves now and must not overwrite the in-flight check.
    await act(async () => {
      getStatus.resolve(status({ state: 'idle' }));
      await getStatus.promise;
    });
    expect(useAppStore.getState().updateStatus.state).toBe('idle');
    // UI still shows the in-flight check (actionBusy) — not overwritten by stale data.
    expect(container.querySelector('[data-update-state]')?.getAttribute('data-update-state')).toBe('checking');

    // The RPC result is the latest action result and applies.
    await act(async () => {
      check.resolve(status({ state: 'available', latestVersion: '1.2.0' }));
      await check.promise;
    });
    expect(useAppStore.getState().updateStatus.state).toBe('available');
    expect(container.querySelector('[data-update-state]')?.getAttribute('data-update-state')).toBe('available');
    expect(configUpdates).toHaveLength(0);
  });
});
