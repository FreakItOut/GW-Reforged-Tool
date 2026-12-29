// @vitest-environment jsdom
/**
 * Frontend Batch 2b — font scaling (config.theme.fontScale 0.85–1.3, Addendum F.4):
 * - Settings → Darstellung: "Schriftgröße" / "Text size" segmented control
 *   `[data-testid="font-scale"]` with buttons `[data-value="0.85|1|1.15|1.3"]`
 * - click → config:update { theme: { fontScale } } + store sync + applied global style
 * - error → error toast (localized) and state stays unchanged
 * - App applies the scale via document root `data-font-scale` + `--font-scale` (CSS zoom rule only
 *   matches when != 1, so default 1.0 rendering is untouched)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { AppConfig, BootstrapPayload, GwBridge } from '@shared/contracts';
import { translate } from '@renderer/i18n';
import { createEmptyBridgeSnapshot } from '@renderer/lib/live';
import { applyFontScale, FONT_SCALE_VALUES, normalizeFontScale } from '@renderer/lib/fontScale';
import { useAppStore } from '@renderer/store';

const tDe = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('de', key, vars);
const tEn = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);

type Listener = (payload: unknown) => void;
const listeners = new Map<string, Set<Listener>>();

type InvokeImpl = (channel: string, arg: unknown) => Promise<unknown>;
let invokeImpl: InvokeImpl;
const invokeSpy = vi.fn((channel: string, ...args: unknown[]) => invokeImpl(channel, args[0]));

const fakeBridge: GwBridge = {
  invoke: invokeSpy as unknown as GwBridge['invoke'],
  on: ((event: string, listener: Listener) => {
    let set = listeners.get(event);
    if (!set) {
      set = new Set();
      listeners.set(event, set);
    }
    set.add(listener);
    return () => set!.delete(listener);
  }) as unknown as GwBridge['on'],
};
window.gw = fakeBridge;

const { SettingsView } = await import('@renderer/views/SettingsView');
const { default: App } = await import('@renderer/App');

function emptyBridge() {
  return createEmptyBridgeSnapshot({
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
}

function payload(fontScale: number | undefined, lastView: 'settings' | 'dashboard' = 'settings'): BootstrapPayload {
  const theme: AppConfig['theme'] = { mode: 'dark', accent: 'gold', density: 'comfortable' };
  if (fontScale !== undefined) theme.fontScale = fontScale;
  return {
    info: { name: 'GW Reforged Tool', version: '1.0.1', electron: '45.8.2', chrome: '144.0.0.0', node: '22.20.0', platform: 'win32', isPackaged: false, locale: 'de-DE' },
    paths: {},
    config: {
      version: 1,
      locale: 'de',
      theme,
      notifications: { desktop: true, sound: true, quietHoursEnabled: false, quietFrom: '22:00', quietTo: '08:00' },
      discord: { enabled: false, hasWebhook: false },
      game: {
        executablePath: '',
        extraArgs: '',
        presets: [],
        activePresetId: null,
        autoLogin: false,
        email: '',
        characterName: '',
        autoRestartOnCrash: false,
        maxAutoRestarts: 2,
        detectPatches: true,
        autoEnterCharacter: false,
        savedCharacterNames: [],
      },
      trade: {
        autoConnect: true,
        kamadan: true,
        ascalon: true,
        historyLimit: 5000,
        traderRefreshSeconds: 30,
        alerts: [],
        quoteWatchlist: [],
        quoteAlerts: [],
      },
      events: { enabled: true, notifyOnStart: true, notifyMinutesBefore: 15 },
      api: { mode: 'bridge', bridge: { enabled: true, injectOnLaunch: true, pollIntervalMs: 1000, entityRange: 1500, maxEntities: 200 } },
      update: { autoCheck: true, feedUrl: '', repo: 'FreakItOut/GW-Reforged-Tool', installOnQuit: false },
      window: {
        sidebarCollapsed: false,
        onboardingDone: true,
        lastView,
        hudOpen: false,
        autoMinimizeOnGameStart: false,
        hudOpacity: 1,
        hudClickThrough: false,
        hudBounds: null,
      },
    },
    secrets: { gamePassword: false, discordWebhook: false, encryptionAvailable: true },
    gameStatus: { state: 'stopped', pid: null, executablePath: null, startedAt: null, external: false, characterName: null, autoRestarts: 0 },
    gameInstall: { found: false, executablePath: null, version: null, source: 'none', warnings: [], candidates: [] } as unknown as BootstrapPayload['gameInstall'],
    mods: { gameDir: null, tools: [], tpfMods: [], conflicts: [], needsApply: false, appliedAt: null, appliedGameDir: null, backups: [] },
    trade: {
      status: {
        channels: {
          kamadan: { channel: 'kamadan', state: 'disabled', lastMessageAt: null, connectedAt: null, error: null },
          ascalon: { channel: 'ascalon', state: 'disabled', lastMessageAt: null, connectedAt: null, error: null },
        },
        updatedAt: '2026-12-29T10:00:00.000Z',
      },
      messages: [],
      quotes: { updatedAt: '2026-12-29T10:00:00.000Z', entries: [], source: 'none' },
      alertHits: [],
      historyCount: 0,
    },
    bridge: emptyBridge(),
    updateStatus: { state: 'idle', currentVersion: '1.0.1' } as unknown as BootstrapPayload['updateStatus'],
    events: { events: [], config: { enabled: true, notifyOnStart: true, notifyMinutesBefore: 15 }, now: '2026-12-29T10:00:00.000Z' },
    builds: { builds: [], catalog: { professions: [], attributes: [], skills: [] } as unknown as BootstrapPayload['builds']['catalog'], maxPoints: 200 },
    notifications: [],
  } as unknown as BootstrapPayload;
}

function bootstrapStore(fontScale: number | undefined) {
  useAppStore.setState({ toasts: [], modal: null, settingsSection: 'appearance', activeView: 'settings' });
  useAppStore.getState().bootstrap(payload(fontScale), 'demo');
  useAppStore.getState().setSettingsSection('appearance');
}

interface Harness {
  themeCalls: Array<Partial<AppConfig['theme']>>;
  failNext: (err: Error | null) => void;
}

function installRpc(opts: { failTheme?: Error } = {}): Harness {
  const themeCalls: Array<Partial<AppConfig['theme']>> = [];
  let failTheme: Error | null = opts.failTheme ?? null;
  invokeImpl = async (channel, arg) => {
    if (channel === 'config:update') {
      const patch = arg as { theme?: Partial<AppConfig['theme']> };
      if (patch.theme) {
        themeCalls.push(patch.theme);
        if (failTheme) {
          const err = failTheme;
          failTheme = null;
          throw err;
        }
      }
      const prev = useAppStore.getState().config as AppConfig;
      const next: AppConfig = { ...prev, theme: { ...prev.theme, ...(patch.theme ?? {}) } };
      useAppStore.getState().setConfig(next);
      return next;
    }
    if (channel === 'app:systemCheck') return { generatedAt: '2026-12-29T10:15:00.000Z', groups: [] };
    if (channel === 'app:logs') return [];
    throw new Error(`unexpected rpc: ${channel}`);
  };
  return {
    themeCalls,
    failNext: (err) => {
      failTheme = err;
    },
  };
}

const toasts = () => useAppStore.getState().toasts;
const scaleButtons = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLButtonElement>('[data-testid="font-scale"] [data-value]'));

function resetRootFontScale() {
  delete document.documentElement.dataset.fontScale;
  document.documentElement.style.removeProperty('--font-scale');
}

beforeEach(() => {
  invokeSpy.mockClear();
  listeners.clear();
  resetRootFontScale();
});

afterEach(() => {
  cleanup();
  resetRootFontScale();
});

/* ───────────────────────────── Settings → Darstellung ───────────────────────────── */

describe('Settings → Darstellung: font size segmented control', () => {
  it('renders the 4 presets with DE labels inside the existing Appearance section (still 8 nav entries)', () => {
    installRpc();
    bootstrapStore(undefined);
    const { container, getByText } = render(<SettingsView />);

    const group = container.querySelector('[data-testid="font-scale"]')!;
    expect(group).not.toBeNull();
    expect(group.getAttribute('role')).toBe('group');
    expect(group.getAttribute('aria-label')).toBe('Schriftgröße');
    expect(container.querySelectorAll('.settings-nav-item')).toHaveLength(8);

    expect(getByText('Schriftgröße')).not.toBeNull();
    expect(getByText(tDe('settings.appearance.fontScaleText'))).not.toBeNull();
    expect(tDe('settings.appearance.fontScaleText')).toBe('Skaliert die gesamte Oberfläche sofort – 100 % entspricht der Standardgröße.');

    const buttons = scaleButtons(container);
    expect(buttons.map((b) => b.getAttribute('data-value'))).toEqual(['0.85', '1', '1.15', '1.3']);
    expect(buttons.map((b) => b.textContent)).toEqual(['85 % · Klein', '100 % · Standard', '115 % · Groß', '130 % · Sehr groß']);
    // Missing fontScale (older config / tests) behaves like the default 1.0.
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false', 'false']);

    // English parity.
    expect(tEn('settings.appearance.fontScaleTitle')).toBe('Text size');
    expect(tEn('settings.appearance.fontScaleText')).toBe('Scales the entire interface immediately – 100% is the standard size.');
    expect(tEn('settings.appearance.fontScaleSmall')).toBe('85% · Small');
    expect(tEn('settings.appearance.fontScaleDefault')).toBe('100% · Default');
    expect(tEn('settings.appearance.fontScaleLarge')).toBe('115% · Large');
    expect(tEn('settings.appearance.fontScaleXl')).toBe('130% · Extra large');
  });

  it('clicking a preset sends config:update { theme: { fontScale } } and updates the active state', async () => {
    const rpc = installRpc();
    bootstrapStore(1);
    const { container } = render(<SettingsView />);
    expect(scaleButtons(container)[1].getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(scaleButtons(container)[2]);
    await waitFor(() => expect(rpc.themeCalls).toEqual([{ fontScale: 1.15 }]));
    await waitFor(() => expect(scaleButtons(container)[2].getAttribute('aria-pressed')).toBe('true'));
    expect(scaleButtons(container)[1].getAttribute('aria-pressed')).toBe('false');
    expect(useAppStore.getState().config?.theme.fontScale).toBe(1.15);
    expect(invokeSpy).toHaveBeenCalledWith('config:update', { theme: { fontScale: 1.15 } });

    // A persisted non-1 value is reflected on mount; clicking another preset sends its number value.
    fireEvent.click(scaleButtons(container)[3]);
    await waitFor(() => expect(rpc.themeCalls[1]).toEqual({ fontScale: 1.3 }));
    await waitFor(() => expect(scaleButtons(container)[3].getAttribute('aria-pressed')).toBe('true'));
    fireEvent.click(scaleButtons(container)[0]);
    await waitFor(() => expect(rpc.themeCalls[2]).toEqual({ fontScale: 0.85 }));
    await waitFor(() => expect(useAppStore.getState().config?.theme.fontScale).toBe(0.85));
  });

  it('shows an error toast and keeps the previous scale when saving fails', async () => {
    const rpc = installRpc({ failTheme: new Error('Invalid config: theme.fontScale must be a number') });
    bootstrapStore(1);
    const { container } = render(<SettingsView />);

    fireEvent.click(scaleButtons(container)[2]);
    await waitFor(() =>
      expect(
        toasts().some(
          (x) =>
            x.kind === 'error' &&
            x.title === tDe('settings.error.saveFailed') &&
            (x.message ?? '').includes('Ungültige Konfiguration') &&
            (x.message ?? '').includes('(Invalid config: theme.fontScale must be a number)'),
        ),
      ).toBe(true),
    );
    expect(scaleButtons(container)[1].getAttribute('aria-pressed')).toBe('true');
    expect(scaleButtons(container)[2].getAttribute('aria-pressed')).toBe('false');
    expect(useAppStore.getState().config?.theme.fontScale).toBe(1);
    expect(rpc.themeCalls).toEqual([{ fontScale: 1.15 }]);
  });
});

/* ───────────────────────────── Global application ───────────────────────────── */

describe('Font scale application (App root style + helper)', () => {
  it('normalizes and clamps font scale values like the backend', () => {
    expect(FONT_SCALE_VALUES).toEqual([0.85, 1, 1.15, 1.3]);
    expect(normalizeFontScale(undefined)).toBe(1);
    expect(normalizeFontScale(1.15)).toBe(1.15);
    expect(normalizeFontScale(2)).toBe(1.3);
    expect(normalizeFontScale(0.1)).toBe(0.85);
    expect(normalizeFontScale('1.152')).toBe(1.15);
    expect(normalizeFontScale('abc')).toBe(1);
    expect(normalizeFontScale(Number.NaN)).toBe(1);

    const el = document.createElement('div');
    expect(applyFontScale(1.15, el)).toBe(1.15);
    expect(el.dataset.fontScale).toBe('1.15');
    expect(el.style.getPropertyValue('--font-scale')).toBe('1.15');
    expect(applyFontScale(5, el)).toBe(1.3);
    expect(el.dataset.fontScale).toBe('1.3');
  });

  it('App applies config.theme.fontScale via root data attribute/CSS variable and updates immediately on click', async () => {
    window.matchMedia = vi.fn().mockImplementation(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia;

    let boot = payload(1, 'settings');
    const themeCalls: Array<Partial<AppConfig['theme']>> = [];
    invokeImpl = async (channel, arg) => {
      if (channel === 'app:bootstrap') return boot;
      if (channel === 'game:getStatus') return boot.gameStatus;
      if (channel === 'bridge:getSnapshot') return boot.bridge;
      if (channel === 'notifications:list') return [];
      if (channel === 'game:sessions') return [];
      if (channel === 'update:getStatus') return boot.updateStatus;
      if (channel === 'app:systemCheck') return { generatedAt: '2026-12-29T10:15:00.000Z', groups: [] };
      if (channel === 'app:logs') return [];
      if (channel === 'config:update') {
        const patch = arg as { theme?: Partial<AppConfig['theme']> };
        if (patch.theme) themeCalls.push(patch.theme);
        const prev = useAppStore.getState().config as AppConfig;
        const next: AppConfig = { ...prev, theme: { ...prev.theme, ...(patch.theme ?? {}) } };
        useAppStore.getState().setConfig(next);
        return next;
      }
      throw new Error(`unexpected rpc: ${channel}`);
    };
    useAppStore.setState({
      ready: false,
      config: null,
      modal: null,
      toasts: [],
      settingsSection: 'appearance',
      activeView: 'settings',
      paletteOpen: false,
    });
    render(<App />);

    await waitFor(() => expect(document.querySelector('[data-testid="font-scale"]')).not.toBeNull(), { timeout: 4000 });
    // Default 1.0: values present but the CSS zoom rule (`:not([data-font-scale='1'])`) does not match.
    expect(document.documentElement.dataset.fontScale).toBe('1');
    expect(document.documentElement.style.getPropertyValue('--font-scale')).toBe('1');

    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="font-scale"] [data-value]'));
    expect(buttons).toHaveLength(4);
    fireEvent.click(buttons[2]);
    await waitFor(() => expect(themeCalls).toEqual([{ fontScale: 1.15 }]));
    await waitFor(() => expect(document.documentElement.dataset.fontScale).toBe('1.15'));
    expect(document.documentElement.style.getPropertyValue('--font-scale')).toBe('1.15');
    expect(buttons[2].getAttribute('aria-pressed')).toBe('true');

    // Back to 100 % removes the zoom match again.
    fireEvent.click(buttons[1]);
    await waitFor(() => expect(document.documentElement.dataset.fontScale).toBe('1'));
    expect(document.documentElement.style.getPropertyValue('--font-scale')).toBe('1');
    void boot;
  });
});
