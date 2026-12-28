// @vitest-environment jsdom
/**
 * ModsView v1.0.0:
 * - GWToolbox plugins card (between TPF and backups): plugin list, toggles, World Completion form,
 *   running lock, unavailable/error states, returned state always applied
 * - game-folder-changed banner (conflict kind / appliedGameDir mismatch) with one-click apply and
 *   blocked-while-running behavior
 * - backups from another game folder get a badge and a disabled restore button
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import type {
  AppConfig,
  BootstrapPayload,
  GWToolboxMutationResult,
  GWToolboxPluginsState,
  GwBridge,
  ModsState,
  WorldCompletionSettings,
} from '@shared/contracts';
import { translate } from '@renderer/i18n';
import { createEmptyBridgeSnapshot } from '@renderer/lib/live';
import { useAppStore } from '@renderer/store';

const tDe = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('de', key, vars);

type InvokeImpl = (channel: string, arg: unknown) => Promise<unknown>;
let invokeImpl: InvokeImpl;
const invokeSpy = vi.fn((channel: string, ...args: unknown[]) => invokeImpl(channel, args[0]));

const fakeBridge: GwBridge = {
  invoke: invokeSpy as unknown as GwBridge['invoke'],
  on: (() => () => undefined) as unknown as GwBridge['on'],
};
window.gw = fakeBridge;

const { ModsView } = await import('@renderer/views/ModsView');

function modsFixture(over: Partial<ModsState> = {}): ModsState {
  return {
    gameDir: 'C:\\Games\\GW',
    tools: [
      {
        id: 'gmod',
        name: 'gMod',
        tagline: 'Textur-Mod-Loader',
        description: 'desc',
        installMode: 'auto',
        kind: 'proxy',
        proxyTarget: 'd3d9.dll',
        installed: true,
        version: '1.0.0',
        latestVersion: null,
        updateAvailable: false,
        installPath: 'C:\\Tools\\gmod',
        sourceUrl: 'https://example.com',
        enabled: true,
        applied: true,
        error: null,
        notes: [],
      },
    ],
    tpfMods: [],
    conflicts: [],
    needsApply: false,
    appliedAt: '2026-12-28T09:00:00.000Z',
    appliedGameDir: 'C:\\Games\\GW',
    backups: [],
    ...over,
  };
}

function gwtFixture(over: Partial<GWToolboxPluginsState> = {}): GWToolboxPluginsState {
  return {
    available: true,
    profileDir: 'C:\\Users\\Demo\\Documents\\GWToolboxpp\\host',
    pluginsDir: 'C:\\Users\\Demo\\Documents\\GWToolboxpp\\host\\plugins',
    configPath: 'C:\\Users\\Demo\\Documents\\GWToolboxpp\\host\\configs\\default\\modules\\Plugins.json',
    running: false,
    plugins: [
      { fileName: 'WorldCompletion.dll', sizeBytes: 184320, modifiedAt: null, enabled: true, hasConfig: true },
      { fileName: 'Travel.dll', sizeBytes: 148480, modifiedAt: null, enabled: false, hasConfig: false },
    ],
    worldCompletion: { optimizationQuality: 1, randomizedRestarts: 12, relaxationPasses: 8 },
    error: null,
    ...over,
  };
}

function bootstrapStore(mods: ModsState | null, gameState: 'stopped' | 'running' = 'stopped') {
  const base = createEmptyBridgeSnapshot({
    state: 'unavailable',
    baseUrl: null,
    port: null,
    pid: null,
    protocol: null,
    bridgeVersion: null,
    gwcaVersion: null,
    capabilities: [],
    lastCheckedAt: null,
    error: null,
  });
  const payload = {
    info: { version: '1.0.0' },
    paths: {},
    config: { locale: 'de', window: { lastView: 'mods' }, events: { notifyOnStart: true } },
    secrets: { gamePassword: false, discordWebhook: false, encryptionAvailable: true },
    gameStatus: { state: gameState },
    gameInstall: { found: true, source: 'config', warnings: [], candidates: [] },
    mods,
    trade: null,
    bridge: base,
    events: {},
    builds: {},
    notifications: [],
    updateStatus: {},
  } as unknown as BootstrapPayload;
  useAppStore.setState({ toasts: [], modProgress: {}, modJobs: {} });
  useAppStore.getState().bootstrap(payload, 'demo');
}

interface Harness {
  applyCalls: () => number;
  gwtGetCalls: () => number;
  pluginCalls: Array<{ fileName: string; enabled: boolean }>;
  wcCalls: WorldCompletionSettings[];
  setGwt: (next: GWToolboxPluginsState) => void;
  setPluginResult: (result: GWToolboxMutationResult | null) => void;
  setWcResult: (result: GWToolboxMutationResult | null) => void;
  setGwtError: (err: Error | null) => void;
  setApplyError: (err: Error | null) => void;
}

function installRpc(initialMods: ModsState | null, initialGwt: GWToolboxPluginsState): Harness {
  let mods = initialMods;
  let gwt = initialGwt;
  let applyCount = 0;
  let gwtGetCount = 0;
  let pluginResult: GWToolboxMutationResult | null = null;
  let wcResult: GWToolboxMutationResult | null = null;
  let gwtError: Error | null = null;
  let applyError: Error | null = null;
  const pluginCalls: Array<{ fileName: string; enabled: boolean }> = [];
  const wcCalls: WorldCompletionSettings[] = [];
  invokeImpl = async (channel, arg) => {
    if (channel === 'mods:getState' && mods) return mods;
    if (channel === 'mods:applyLoadout') {
      applyCount += 1;
      if (applyError) {
        const err = applyError;
        applyError = null;
        throw err;
      }
      if (mods) mods = { ...mods, needsApply: false, conflicts: mods.conflicts.filter((c) => c.kind !== 'game-dir-changed'), appliedGameDir: mods.gameDir, appliedAt: '2026-12-28T10:00:00.000Z' };
      return { ok: true };
    }
    if (channel === 'gwtoolbox:getState') {
      gwtGetCount += 1;
      if (gwtError) throw gwtError;
      return gwt;
    }
    if (channel === 'gwtoolbox:setPluginEnabled') {
      const payload = arg as { fileName: string; enabled: boolean };
      pluginCalls.push(payload);
      if (pluginResult) {
        const res = pluginResult;
        pluginResult = null;
        gwt = res.state;
        return res;
      }
      gwt = { ...gwt, plugins: gwt.plugins.map((p) => (p.fileName === payload.fileName ? { ...p, enabled: payload.enabled } : p)) };
      return { ok: true, state: gwt };
    }
    if (channel === 'gwtoolbox:setWorldCompletionSettings') {
      const payload = arg as WorldCompletionSettings;
      wcCalls.push(payload);
      if (wcResult) {
        const res = wcResult;
        wcResult = null;
        gwt = res.state;
        return res;
      }
      gwt = { ...gwt, worldCompletion: { ...payload } };
      return { ok: true, state: gwt };
    }
    if (channel === 'mods:restoreBackup') return { ok: false, error: 'game_dir_mismatch: this backup was created for a different game folder' };
    throw new Error(`unexpected rpc: ${channel}`);
  };
  return {
    applyCalls: () => applyCount,
    gwtGetCalls: () => gwtGetCount,
    pluginCalls,
    wcCalls,
    setGwt: (next) => {
      gwt = next;
    },
    setPluginResult: (res) => {
      pluginResult = res;
    },
    setWcResult: (res) => {
      wcResult = res;
    },
    setGwtError: (err) => {
      gwtError = err;
    },
    setApplyError: (err) => {
      applyError = err;
    },
  };
}

const toasts = () => useAppStore.getState().toasts;

beforeEach(() => {
  invokeSpy.mockClear();
});

afterEach(() => cleanup());

describe('ModsView GWToolbox plugins card', () => {
  it('renders between TPF and backups with profile path, plugins, sizes, config badge and the World Completion form', async () => {
    installRpc(modsFixture(), gwtFixture());
    bootstrapStore(modsFixture());
    const { container, getByText, getByRole } = render(<ModsView />);

    await waitFor(() => expect(container.querySelectorAll('.gwtoolbox-plugin-row')).toHaveLength(2));
    const order = Array.from(container.querySelectorAll('.tpf-card, .gwtoolbox-card, .backup-card')).map((el) =>
      el.classList.contains('gwtoolbox-card') ? 'gw' : el.classList.contains('tpf-card') ? 'tpf' : 'backup',
    );
    expect(order).toEqual(['tpf', 'gw', 'backup']);

    expect(getByText('C:\\Users\\Demo\\Documents\\GWToolboxpp\\host')).not.toBeNull();
    expect(getByText('WorldCompletion.dll')).not.toBeNull();
    expect(getByText('Travel.dll')).not.toBeNull();
    expect(getByText('180 KB')).not.toBeNull();
    expect(getByText(tDe('mods.gwtoolbox.hasConfig'))).not.toBeNull();

    const wcToggle = getByRole('switch', { name: tDe('mods.gwtoolbox.toggleLabel', { name: 'WorldCompletion.dll' }) });
    const travelToggle = getByRole('switch', { name: tDe('mods.gwtoolbox.toggleLabel', { name: 'Travel.dll' }) });
    expect(wcToggle.getAttribute('aria-checked')).toBe('true');
    expect(travelToggle.getAttribute('aria-checked')).toBe('false');

    // World Completion form is prefilled from state.
    const quality = getByRole('group', { name: tDe('mods.gwtoolbox.wcQualityTitle') });
    expect(within(quality).getByRole('button', { name: tDe('mods.gwtoolbox.wcQuality1') }).getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector<HTMLInputElement>('#wc-restarts')!.value).toBe('12');
    expect(container.querySelector<HTMLInputElement>('#wc-passes')!.value).toBe('8');
    expect(getByText(tDe('mods.gwtoolbox.wcRestartNote'))).not.toBeNull();
    // No defaults note while a config exists.
    expect(container.querySelector('.gwtoolbox-wc-defaults')).toBeNull();
  });

  it('toggles a plugin via gwtoolbox:setPluginEnabled and adopts the returned state', async () => {
    const rpc = installRpc(modsFixture(), gwtFixture());
    bootstrapStore(modsFixture());
    const { getByRole } = render(<ModsView />);
    const travelToggle = await waitFor(() => getByRole('switch', { name: tDe('mods.gwtoolbox.toggleLabel', { name: 'Travel.dll' }) }));

    fireEvent.click(travelToggle);
    await waitFor(() => expect(travelToggle.getAttribute('aria-checked')).toBe('true'));
    expect(rpc.pluginCalls).toEqual([{ fileName: 'Travel.dll', enabled: true }]);
    expect(toasts().some((x) => x.kind === 'success' && x.title === tDe('mods.gwtoolbox.enabledToast', { name: 'Travel.dll' }))).toBe(true);
  });

  it('uses the returned state and shows an error toast when the mutation fails (ok:false)', async () => {
    const rpc = installRpc(modsFixture(), gwtFixture());
    const returned = gwtFixture({ plugins: gwtFixture().plugins.map((p) => (p.fileName === 'Travel.dll' ? { ...p, enabled: true } : p)) });
    rpc.setPluginResult({ ok: false, error: 'GWToolbox/Spiel läuft – bitte schließen', state: returned });
    bootstrapStore(modsFixture());
    const { getByRole } = render(<ModsView />);
    const travelToggle = await waitFor(() => getByRole('switch', { name: tDe('mods.gwtoolbox.toggleLabel', { name: 'Travel.dll' }) }));

    fireEvent.click(travelToggle);
    await waitFor(() => expect(travelToggle.getAttribute('aria-checked')).toBe('true'));
    expect(toasts().some((x) => x.kind === 'error' && x.title === tDe('mods.gwtoolbox.toggleFailed') && x.message === tDe('mods.gwtoolbox.runningWarning'))).toBe(true);
  });

  it('saves valid World Completion settings and sends the exact payload', async () => {
    const rpc = installRpc(modsFixture(), gwtFixture());
    bootstrapStore(modsFixture());
    const { container, getByRole } = render(<ModsView />);
    await waitFor(() => expect(container.querySelector('#wc-restarts')).not.toBeNull());

    fireEvent.click(getByRole('button', { name: tDe('mods.gwtoolbox.wcQuality2') }));
    fireEvent.change(container.querySelector('#wc-restarts')!, { target: { value: '20' } });
    fireEvent.change(container.querySelector('#wc-passes')!, { target: { value: '4' } });
    fireEvent.click(getByRole('button', { name: tDe('mods.gwtoolbox.wcSave') }));

    await waitFor(() => expect(rpc.wcCalls).toEqual([{ optimizationQuality: 2, randomizedRestarts: 20, relaxationPasses: 4 }]));
    expect(toasts().some((x) => x.kind === 'success' && x.title === tDe('mods.gwtoolbox.wcSaved'))).toBe(true);
    expect(getByRole('button', { name: tDe('mods.gwtoolbox.wcQuality2') }).getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector<HTMLInputElement>('#wc-restarts')!.value).toBe('20');
  });

  it('validates World Completion integers/ranges client-side before calling the backend', async () => {
    const rpc = installRpc(modsFixture(), gwtFixture());
    bootstrapStore(modsFixture());
    const { container, getByRole, getByText } = render(<ModsView />);
    await waitFor(() => expect(container.querySelector('#wc-restarts')).not.toBeNull());

    fireEvent.change(container.querySelector('#wc-restarts')!, { target: { value: '65' } });
    fireEvent.change(container.querySelector('#wc-passes')!, { target: { value: '3,5' } });
    fireEvent.click(getByRole('button', { name: tDe('mods.gwtoolbox.wcSave') }));

    expect(rpc.wcCalls).toEqual([]);
    expect(getByText(tDe('mods.gwtoolbox.wcErrRestarts', { max: 64 }))).not.toBeNull();
    expect(toasts().some((x) => x.kind === 'error' && x.title === tDe('mods.gwtoolbox.wcInvalidTitle'))).toBe(true);
    // Passes error is reported as well (inline shows the first error; fix it to see the second).
    fireEvent.change(container.querySelector('#wc-restarts')!, { target: { value: '10' } });
    fireEvent.click(getByRole('button', { name: tDe('mods.gwtoolbox.wcSave') }));
    expect(rpc.wcCalls).toEqual([]);
    expect(getByText(tDe('mods.gwtoolbox.wcErrPasses', { max: 32 }))).not.toBeNull();
  });

  it('shows fallback defaults (1/12/8) with a note when worldCompletion is null, and saves them', async () => {
    const rpc = installRpc(modsFixture(), gwtFixture({ worldCompletion: null }));
    bootstrapStore(modsFixture());
    const { container, getByRole, getByText } = render(<ModsView />);
    await waitFor(() => expect(container.querySelector('.gwtoolbox-wc-defaults')).not.toBeNull());

    expect(getByText(tDe('mods.gwtoolbox.wcDefaultsNote'))).not.toBeNull();
    expect(container.querySelector<HTMLInputElement>('#wc-restarts')!.value).toBe('12');
    expect(container.querySelector<HTMLInputElement>('#wc-passes')!.value).toBe('8');
    expect(getByRole('button', { name: tDe('mods.gwtoolbox.wcQuality1') }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(getByRole('button', { name: tDe('mods.gwtoolbox.wcSave') }));
    await waitFor(() => expect(rpc.wcCalls).toEqual([{ optimizationQuality: 1, randomizedRestarts: 12, relaxationPasses: 8 }]));
  });

  it('hides the World Completion block when neither the plugin nor its config exists', async () => {
    installRpc(
      modsFixture(),
      gwtFixture({
        plugins: [{ fileName: 'Travel.dll', sizeBytes: 148480, modifiedAt: null, enabled: false, hasConfig: false }],
        worldCompletion: null,
      }),
    );
    bootstrapStore(modsFixture());
    const { container } = render(<ModsView />);
    await waitFor(() => expect(container.querySelectorAll('.gwtoolbox-plugin-row')).toHaveLength(1));
    expect(container.querySelector('.gwtoolbox-wc')).toBeNull();
  });

  it('locks toggles, inputs and save while GWToolbox/game is running and shows the warning', async () => {
    installRpc(modsFixture(), gwtFixture({ running: true }));
    bootstrapStore(modsFixture(), 'running');
    const { container, getByText, getByRole } = render(<ModsView />);
    await waitFor(() => expect(container.querySelector('.gwtoolbox-running')).not.toBeNull());

    expect(getByText(tDe('mods.gwtoolbox.runningWarning'))).not.toBeNull();
    expect((getByRole('switch', { name: tDe('mods.gwtoolbox.toggleLabel', { name: 'Travel.dll' }) }) as HTMLButtonElement).disabled).toBe(true);
    expect(container.querySelector<HTMLInputElement>('#wc-restarts')!.disabled).toBe(true);
    expect(container.querySelector<HTMLInputElement>('#wc-passes')!.disabled).toBe(true);
    expect((getByRole('button', { name: tDe('mods.gwtoolbox.wcSave') }) as HTMLButtonElement).disabled).toBe(true);
    const quality = getByRole('group', { name: tDe('mods.gwtoolbox.wcQualityTitle') });
    expect((within(quality).getByRole('button', { name: tDe('mods.gwtoolbox.wcQuality0') }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the unavailable hint when no GWToolbox profile exists', async () => {
    installRpc(modsFixture(), gwtFixture({ available: false, profileDir: null, plugins: [], worldCompletion: null, error: 'GWToolbox profile folder not found' }));
    bootstrapStore(modsFixture());
    const { container, getByText } = render(<ModsView />);
    await waitFor(() => expect(container.querySelector('.gwtoolbox-unavailable')).not.toBeNull());
    expect(getByText(tDe('mods.gwtoolbox.unavailableTitle'))).not.toBeNull();
    expect(getByText(tDe('mods.gwtoolbox.unavailableHint'))).not.toBeNull();
    expect(getByText('GWToolbox profile folder not found')).not.toBeNull();
    expect(container.querySelector('.gwtoolbox-plugin-row')).toBeNull();
  });

  it('shows a load error with toast when gwtoolbox:getState fails', async () => {
    const rpc = installRpc(modsFixture(), gwtFixture());
    rpc.setGwtError(new Error('IPC failed'));
    bootstrapStore(modsFixture());
    const { container, getByText } = render(<ModsView />);
    await waitFor(() => expect(container.querySelector('.gwtoolbox-load-error')).not.toBeNull());
    expect(getByText('IPC failed')).not.toBeNull();
    expect(toasts().some((x) => x.kind === 'error' && x.title === tDe('mods.gwtoolbox.loadFailed'))).toBe(true);
  });
});

describe('ModsView game-folder-changed banner and backups', () => {
  const movedMods = () =>
    modsFixture({
      gameDir: 'C:\\Games\\GW Neu',
      appliedGameDir: 'D:\\Alt\\GW',
      needsApply: true,
      conflicts: [
        {
          severity: 'warning',
          kind: 'game-dir-changed',
          mods: [],
          message: 'Mods were applied to a different game folder (applied: D:\\Alt\\GW; current: C:\\Games\\GW Neu). Apply the loadout again.',
        },
      ],
    });

  it('shows the callout with old → new folder, localized conflict text and applies in one click', async () => {
    const rpc = installRpc(movedMods(), gwtFixture());
    bootstrapStore(movedMods());
    const { container, getAllByText, getByText } = render(<ModsView />);
    await waitFor(() => expect(container.querySelector('.mods-banner-gamedir')).not.toBeNull());

    const banner = container.querySelector('.mods-banner-gamedir')!;
    expect(banner.textContent).toContain(tDe('mods.gameDirChanged.title'));
    expect(banner.textContent).toContain('D:\\Alt\\GW');
    expect(banner.textContent).toContain('C:\\Games\\GW Neu');
    // The raw English backend message is replaced by the localized conflict text.
    expect(getByText(tDe('conflicts.game-dir-changed'))).not.toBeNull();
    expect(container.textContent).not.toContain('Mods were applied to a different game folder');
    expect(getAllByText(tDe('mods.gameDirChanged.apply')).length).toBeGreaterThanOrEqual(1);

    fireEvent.click(within(banner as HTMLElement).getByRole('button'));
    await waitFor(() => expect(rpc.applyCalls()).toBe(1));
    await waitFor(() => expect(container.querySelector('.mods-banner-gamedir')).toBeNull());
    expect(toasts().some((x) => x.kind === 'success' && x.title === tDe('mods.applied'))).toBe(true);
    expect(useAppStore.getState().mods?.appliedGameDir).toBe('C:\\Games\\GW Neu');
  });

  it('disables the banner action while the game is running (blocked-while-running)', async () => {
    const rpc = installRpc(movedMods(), gwtFixture({ running: true }));
    bootstrapStore(movedMods(), 'running');
    const { container } = render(<ModsView />);
    await waitFor(() => expect(container.querySelector('.mods-banner-gamedir')).not.toBeNull());
    const button = within(container.querySelector('.mods-banner-gamedir') as HTMLElement).getByRole('button') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.closest('span')?.getAttribute('title')).toBe(tDe('mods.blockedHint'));
    fireEvent.click(button);
    expect(rpc.applyCalls()).toBe(0);
  });

  it('flags only backups from another game folder and disables their restore button', async () => {
    const mods = modsFixture({
      backups: [
        { id: 'b-same', createdAt: '2026-12-27T10:00:00.000Z', description: 'Loadout', files: ['d3d9.dll'], gameDir: 'c:/games/gw/' },
        { id: 'b-other', createdAt: '2026-12-26T10:00:00.000Z', description: 'Loadout', files: ['d3d9.dll'], gameDir: 'D:\\Old\\GW' },
        { id: 'b-legacy', createdAt: '2026-12-25T10:00:00.000Z', description: 'Original', files: ['dsound.dll'] },
      ],
    });
    installRpc(mods, gwtFixture());
    bootstrapStore(mods);
    const { container } = render(<ModsView />);
    await waitFor(() => expect(container.querySelectorAll('.backup-row')).toHaveLength(3));

    const rows = Array.from(container.querySelectorAll('.backup-row'));
    const [same, other, legacy] = rows;
    expect(same.querySelectorAll('.badge')).toHaveLength(0);
    expect((same.querySelector('button') as HTMLButtonElement).disabled).toBe(false);

    expect(other.querySelectorAll('.badge')).toHaveLength(1);
    expect(other.querySelector('.badge')?.textContent).toBe(tDe('mods.backup.otherFolder'));
    expect(other.querySelector('.badge')?.getAttribute('title')).toContain(tDe('mods.backup.otherFolderHint'));
    expect(other.querySelector('.badge')?.getAttribute('title')).toContain('D:\\Old\\GW');
    const otherBtn = other.querySelector('button') as HTMLButtonElement;
    expect(otherBtn.disabled).toBe(true);
    expect(otherBtn.closest('span')?.getAttribute('title')).toContain(tDe('mods.backup.otherFolderHint'));

    // Legacy backups without gameDir stay compatible.
    expect(legacy.querySelectorAll('.badge')).toHaveLength(0);
    expect((legacy.querySelector('button') as HTMLButtonElement).disabled).toBe(false);
  });
});
