// @vitest-environment jsdom
/**
 * Settings → Eigene API: Focus-HUD options card (Backend Batch 1 / Addendum E.3):
 * - loads via hud:getOptions on mount
 * - opacity slider [data-testid="hud-opacity"] (0.3–1, step 0.05) with % value, commits via
 *   hud:setOptions({ opacity }) after a short debounce, clamps and reverts on error (error toast)
 * - click-through switch [data-testid="hud-clickthrough"] → hud:setOptions({ clickThrough })
 * - reset position button [data-testid="hud-reset-position"] → hud:resetPosition()
 * - keeps store config window.hudOpacity / hudClickThrough / hudBounds in sync; error/retry states
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { AppConfig, BootstrapPayload, GwBridge, HudOptionsPatch, HudOptionsState } from '@shared/contracts';
import { translate } from '@renderer/i18n';
import { createEmptyBridgeSnapshot } from '@renderer/lib/live';
import { useAppStore } from '@renderer/store';

const tDe = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('de', key, vars);
const tEn = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);

type InvokeImpl = (channel: string, arg: unknown) => Promise<unknown>;
let invokeImpl: InvokeImpl;
const invokeSpy = vi.fn((channel: string, ...args: unknown[]) => invokeImpl(channel, args[0]));

const fakeBridge: GwBridge = {
  invoke: invokeSpy as unknown as GwBridge['invoke'],
  on: (() => () => undefined) as unknown as GwBridge['on'],
};
window.gw = fakeBridge;

const { SettingsView } = await import('@renderer/views/SettingsView');

const INITIAL_HUD: HudOptionsState = {
  open: false,
  opacity: 0.8,
  clickThrough: false,
  bounds: { x: 10, y: 20, width: 420, height: 212 },
};

function bootstrapStore() {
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
    info: { version: '1.0.1' },
    paths: {},
    config: {
      locale: 'de',
      theme: { mode: 'dark', accent: 'gold', density: 'comfortable' },
      window: {
        sidebarCollapsed: false,
        lastView: 'settings',
        onboardingDone: true,
        hudOpen: false,
        autoMinimizeOnGameStart: false,
        hudOpacity: 1,
        hudClickThrough: false,
        hudBounds: null,
      },
      notifications: { desktop: true, sound: true, quietHoursEnabled: false, quietFrom: '22:00', quietTo: '08:00' },
      events: { notifyOnStart: true },
      api: {
        mode: 'bridge',
        bridge: { enabled: true, injectOnLaunch: true, pollIntervalMs: 1000, entityRange: 1500, maxEntities: 200 },
      },
    },
    secrets: { gamePassword: false, discordWebhook: false, encryptionAvailable: true },
    gameStatus: { state: 'stopped' },
    gameInstall: {},
    mods: {},
    trade: { alertHits: [] },
    bridge: base,
    events: {},
    builds: {},
    notifications: [],
    updateStatus: {},
  } as unknown as BootstrapPayload;
  useAppStore.setState({ toasts: [], modal: null });
  useAppStore.getState().bootstrap(payload, 'demo');
  useAppStore.getState().setSettingsSection('api');
}

function clamp(value: number): number {
  return Math.round(Math.min(1, Math.max(0.3, value)) * 100) / 100;
}

interface Harness {
  getCalls: () => number;
  setCalls: HudOptionsPatch[];
  resetCalls: () => number;
  state: () => HudOptionsState;
  failNextSet: (err: Error | null) => void;
  failNextReset: (err: Error | null) => void;
  failGet: (err: Error | null) => void;
  setGetImpl: (impl: (() => Promise<HudOptionsState>) | null) => void;
}

function installRpc(initial: HudOptionsState = INITIAL_HUD): Harness {
  let getCount = 0;
  let resetCount = 0;
  let state: HudOptionsState = { ...initial, bounds: initial.bounds ? { ...initial.bounds } : null };
  const setCalls: HudOptionsPatch[] = [];
  let nextSetError: Error | null = null;
  let nextResetError: Error | null = null;
  let getError: Error | null = null;
  let getOverride: (() => Promise<HudOptionsState>) | null = null;
  invokeImpl = async (channel, arg) => {
    if (channel === 'hud:getOptions') {
      getCount += 1;
      if (getOverride) return getOverride();
      if (getError) throw getError;
      return { ...state, bounds: state.bounds ? { ...state.bounds } : null };
    }
    if (channel === 'hud:setOptions') {
      const patch = arg as HudOptionsPatch;
      setCalls.push(patch);
      if (nextSetError) {
        const err = nextSetError;
        nextSetError = null;
        throw err;
      }
      const next: HudOptionsState = { ...state, bounds: state.bounds ? { ...state.bounds } : null };
      if (patch.opacity !== undefined) next.opacity = clamp(patch.opacity);
      if (patch.clickThrough !== undefined) next.clickThrough = patch.clickThrough;
      state = next;
      return { ...state, bounds: state.bounds ? { ...state.bounds } : null };
    }
    if (channel === 'hud:resetPosition') {
      resetCount += 1;
      if (nextResetError) {
        const err = nextResetError;
        nextResetError = null;
        throw err;
      }
      state = { ...state, bounds: null };
      return { ...state };
    }
    if (channel === 'config:update') {
      const prev = useAppStore.getState().config as AppConfig;
      return prev;
    }
    throw new Error(`unexpected rpc: ${channel}`);
  };
  return {
    getCalls: () => getCount,
    setCalls,
    resetCalls: () => resetCount,
    state: () => state,
    failNextSet: (err) => {
      nextSetError = err;
    },
    failNextReset: (err) => {
      nextResetError = err;
    },
    failGet: (err) => {
      getError = err;
    },
    setGetImpl: (impl) => {
      getOverride = impl;
    },
  };
}

const toasts = () => useAppStore.getState().toasts;
const storeWindow = () => (useAppStore.getState().config as AppConfig | null)?.window;
const slider = () => document.querySelector<HTMLInputElement>('[data-testid="hud-opacity"]')!;
const ctlToggle = () => document.querySelector<HTMLButtonElement>('[data-testid="hud-clickthrough"]')!;
const resetBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="hud-reset-position"]')!;
const card = () => document.querySelector<HTMLElement>('.hud-options-card')!;

beforeEach(() => {
  invokeSpy.mockClear();
});

afterEach(() => cleanup());

describe('Settings → Eigene API: Focus-HUD options card', () => {
  it('loads via hud:getOptions on mount and renders slider, click-through switch, position and synced store config', async () => {
    const rpc = installRpc();
    bootstrapStore();
    render(<SettingsView />);
    await waitFor(() => expect(card()).not.toBeNull());
    await waitFor(() => expect(slider()).not.toBeNull());
    expect(rpc.getCalls()).toBe(1);

    expect(card().querySelector('.section-title, .section-header')?.textContent ?? card().textContent).toContain('Focus-HUD');
    expect(card().textContent).toContain(tDe('settings.hud.sub'));
    expect(card().textContent).toContain(tDe('settings.hud.stateClosed'));

    const s = slider();
    expect(s.type).toBe('range');
    expect(s.min).toBe('0.3');
    expect(s.max).toBe('1');
    expect(s.step).toBe('0.05');
    expect(s.value).toBe('0.8');
    expect(s.getAttribute('aria-label')).toBe('Deckkraft');
    expect(card().querySelector('[data-testid="hud-opacity-value"]')?.textContent).toBe('80 %');
    expect(card().textContent).toContain('30 % bis 100 % – wirkt sofort auf das HUD.');

    // Click-through switch + hint text.
    const sw = ctlToggle();
    expect(sw.getAttribute('role')).toBe('switch');
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(sw.getAttribute('aria-label')).toBe(tDe('settings.hud.clickThroughTitle'));
    expect(card().textContent).toContain(tDe('settings.hud.clickThroughTitle'));
    expect(card().textContent).toContain(tDe('settings.hud.clickThroughText'));
    expect(tDe('settings.hud.clickThroughText')).toBe(
      'Wenn aktiv, ignoriert das HUD Mausklicks – Optionen hier im Hauptfenster ändern; das HUD selbst hat keine Bedienelemente.',
    );

    // Position text + reset button.
    expect(card().textContent).toContain('Gespeichert: 420 × 212 bei (10, 20)');
    expect(resetBtn().textContent).toContain('HUD-Position zurücksetzen');
    expect(resetBtn().tagName).toBe('BUTTON');

    // Store config mirrors the loaded HUD options (window.hudOpacity / hudClickThrough / hudBounds).
    expect(storeWindow()).toMatchObject({
      hudOpacity: 0.8,
      hudClickThrough: false,
      hudBounds: { x: 10, y: 20, width: 420, height: 212 },
    });

    // English parity for the new keys.
    expect(tEn('settings.hud.title')).toBe('Focus HUD');
    expect(tEn('settings.hud.clickThroughText')).toBe(
      'When active, the HUD ignores mouse input – change options here in the main window; the HUD window itself has no controls.',
    );
    expect(tEn('settings.hud.resetPosition')).toBe('Reset HUD position');
    expect(tEn('settings.hud.opacityTitle')).toBe('Opacity');
  });

  it('shows the open badge when the HUD is open and the auto-centre text when no bounds are stored', async () => {
    installRpc({ open: true, opacity: 1, clickThrough: true, bounds: null });
    bootstrapStore();
    render(<SettingsView />);
    await waitFor(() => expect(slider()).not.toBeNull());
    expect(card().textContent).toContain(tDe('settings.hud.stateOpen'));
    expect(card().textContent).toContain(tDe('settings.hud.positionAuto'));
    expect(slider().value).toBe('1');
    expect(card().querySelector('[data-testid="hud-opacity-value"]')?.textContent).toBe('100 %');
    expect(ctlToggle().getAttribute('aria-checked')).toBe('true');
  });

  it('shows a loading placeholder until hud:getOptions resolves', async () => {
    const rpc = installRpc();
    let resolveGet!: (state: HudOptionsState) => void;
    rpc.setGetImpl(() => new Promise<HudOptionsState>((resolve) => (resolveGet = resolve)));
    bootstrapStore();
    render(<SettingsView />);
    await waitFor(() => expect(card()).not.toBeNull());
    expect(card().textContent).toContain(tDe('common.loading'));
    expect(slider()).toBeNull();
    resolveGet(INITIAL_HUD);
    await waitFor(() => expect(slider()).not.toBeNull());
    expect(slider().value).toBe('0.8');
  });

  it('slider commits { opacity } via hud:setOptions (debounced), clamps to 0.3–1 and syncs the store', async () => {
    const rpc = installRpc();
    bootstrapStore();
    render(<SettingsView />);
    await waitFor(() => expect(slider()).not.toBeNull());

    fireEvent.change(slider(), { target: { value: '0.65' } });
    // Optimistic display updates immediately.
    expect(card().querySelector('[data-testid="hud-opacity-value"]')?.textContent).toBe('65 %');
    await waitFor(() => expect(rpc.setCalls).toEqual([{ opacity: 0.65 }]), { timeout: 2000 });
    await waitFor(() => expect(storeWindow()?.hudOpacity).toBe(0.65));
    expect(card().querySelector('[data-testid="hud-opacity-value"]')?.textContent).toBe('65 %');

    // Below-min input is clamped client-side before the RPC; the server-clamped value is adopted.
    fireEvent.change(slider(), { target: { value: '0.1' } });
    expect(card().querySelector('[data-testid="hud-opacity-value"]')?.textContent).toBe('30 %');
    await waitFor(() => expect(rpc.setCalls).toEqual([{ opacity: 0.65 }, { opacity: 0.3 }]), { timeout: 2000 });
    await waitFor(() => expect(storeWindow()?.hudOpacity).toBe(0.3));
    expect(slider().value).toBe('0.3');
    expect(card().querySelector('[data-testid="hud-opacity-value"]')?.textContent).toBe('30 %');
  });

  it('click-through switch sends hud:setOptions { clickThrough } and keeps the store config in sync', async () => {
    const rpc = installRpc();
    bootstrapStore();
    render(<SettingsView />);
    await waitFor(() => expect(ctlToggle()).not.toBeNull());
    expect(ctlToggle().getAttribute('aria-checked')).toBe('false');

    fireEvent.click(ctlToggle());
    await waitFor(() => expect(ctlToggle().getAttribute('aria-checked')).toBe('true'));
    expect(rpc.setCalls).toEqual([{ clickThrough: true }]);
    expect(storeWindow()?.hudClickThrough).toBe(true);
    // Other fields are untouched by the toggle-only patch.
    expect(rpc.state()).toMatchObject({ opacity: 0.8, clickThrough: true });

    fireEvent.click(ctlToggle());
    await waitFor(() => expect(ctlToggle().getAttribute('aria-checked')).toBe('false'));
    expect(rpc.setCalls).toEqual([{ clickThrough: true }, { clickThrough: false }]);
    expect(storeWindow()?.hudClickThrough).toBe(false);
  });

  it('reset button calls hud:resetPosition, clears bounds, syncs config and shows a success toast', async () => {
    const rpc = installRpc();
    bootstrapStore();
    render(<SettingsView />);
    await waitFor(() => expect(resetBtn()).not.toBeNull());
    expect(card().textContent).toContain('Gespeichert: 420 × 212 bei (10, 20)');

    fireEvent.click(resetBtn());
    await waitFor(() => expect(rpc.resetCalls()).toBe(1));
    await waitFor(() => expect(card().textContent).toContain(tDe('settings.hud.positionAuto')));
    expect(card().textContent).not.toContain('Gespeichert:');
    expect(storeWindow()?.hudBounds).toBeNull();
    expect(rpc.setCalls).toEqual([]);
    expect(toasts().some((x) => x.kind === 'success' && x.title === 'HUD-Position zurückgesetzt')).toBe(true);
  });

  it('opacity error: shows an error toast and reverts the slider to the last known value', async () => {
    const rpc = installRpc();
    rpc.failNextSet(new Error('hud set failed'));
    bootstrapStore();
    render(<SettingsView />);
    await waitFor(() => expect(slider()).not.toBeNull());
    expect(slider().value).toBe('0.8');

    fireEvent.change(slider(), { target: { value: '0.5' } });
    expect(card().querySelector('[data-testid="hud-opacity-value"]')?.textContent).toBe('50 %');
    await waitFor(() =>
      expect(toasts().some((x) => x.kind === 'error' && x.title === tDe('settings.hud.saveFailed') && x.message === 'hud set failed')).toBe(true),
    );
    // Reverted to the last known server state.
    await waitFor(() => expect(slider().value).toBe('0.8'));
    expect(card().querySelector('[data-testid="hud-opacity-value"]')?.textContent).toBe('80 %');
    expect(storeWindow()?.hudOpacity).toBe(0.8);
    expect(rpc.setCalls).toEqual([{ opacity: 0.5 }]);
  });

  it('click-through and reset errors: error toast, state stays unchanged', async () => {
    const rpc = installRpc();
    rpc.failNextSet(new Error('click-through denied'));
    rpc.failNextReset(new Error('reset denied'));
    bootstrapStore();
    render(<SettingsView />);
    await waitFor(() => expect(ctlToggle()).not.toBeNull());

    fireEvent.click(ctlToggle());
    await waitFor(() =>
      expect(toasts().some((x) => x.kind === 'error' && x.title === tDe('settings.hud.saveFailed') && x.message === 'click-through denied')).toBe(true),
    );
    expect(ctlToggle().getAttribute('aria-checked')).toBe('false');
    expect(storeWindow()?.hudClickThrough).toBe(false);
    expect(rpc.setCalls).toEqual([{ clickThrough: true }]);

    fireEvent.click(resetBtn());
    await waitFor(() =>
      expect(
        toasts().some((x) => x.kind === 'error' && x.title === tDe('settings.hud.resetFailed') && x.message === 'reset denied'),
      ).toBe(true),
    );
    expect(rpc.resetCalls()).toBe(1);
    expect(card().textContent).toContain('Gespeichert: 420 × 212 bei (10, 20)');
    expect(storeWindow()?.hudBounds).toEqual({ x: 10, y: 20, width: 420, height: 212 });
  });

  it('initial load failure renders an inline error with retry (no crash)', async () => {
    const rpc = installRpc();
    rpc.failGet(new Error('IPC hud unavailable'));
    bootstrapStore();
    render(<SettingsView />);
    await waitFor(() => expect(card().querySelector('.hud-options-error')).not.toBeNull());
    expect(card().textContent).toContain(tDe('settings.hud.loadFailed'));
    expect(card().textContent).toContain('IPC hud unavailable');
    expect(slider()).toBeNull();
    expect(rpc.getCalls()).toBe(1);

    rpc.failGet(null);
    const retry = Array.from(card().querySelectorAll('button')).find((b) => b.textContent?.includes(tDe('settings.hud.retry')))!;
    fireEvent.click(retry);
    await waitFor(() => expect(slider()).not.toBeNull());
    expect(rpc.getCalls()).toBe(2);
    expect(card().querySelector('.hud-options-error')).toBeNull();
    expect(slider().value).toBe('0.8');
  });
});
