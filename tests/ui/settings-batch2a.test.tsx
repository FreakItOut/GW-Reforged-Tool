// @vitest-environment jsdom
/**
 * Backend Batch 1 (Addendum E) — renderer consumption:
 * - Settings → Updates: "Update beim Beenden automatisch installieren" / "Install update on quit"
 *   toggle (`[data-testid="updates-install-on-quit"]`) bound to config.update.installOnQuit via
 *   config:update (keeps existing fields, reflects config, error toast on failure)
 * - Tray update hint deep-link: main broadcasts navigate('settings') → App/store
 *   `navigateFromMain('settings')` opens Settings directly on the Updates sub-section, while normal
 *   sidebar navigation (`navigate('settings')`) still starts at the default Appearance section.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { AppConfig, BootstrapPayload, GwBridge, UpdateConfig, UpdateStatus } from '@shared/contracts';
import { translate } from '@renderer/i18n';
import { createEmptyBridgeSnapshot } from '@renderer/lib/live';
import { createEmptyUpdateStatus } from '@renderer/lib/update';
import { useAppStore } from '@renderer/store';

const tDe = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('de', key, vars);
const tEn = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);

type Listener = (payload: unknown) => void;
const listeners = new Map<string, Set<Listener>>();
const emitEvent = (event: string, payload: unknown) => {
  for (const fn of Array.from(listeners.get(event) ?? [])) fn(payload);
};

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

const REPO = 'FreakItOut/GW-Reforged-Tool';

function updateStatus(over: Partial<UpdateStatus> = {}): UpdateStatus {
  return { ...createEmptyUpdateStatus({ currentVersion: '1.0.1' }), installKind: 'installer', ...over };
}

function bridgePayload() {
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

function appPayload(update: UpdateConfig, lastView: 'settings' | 'dashboard' = 'settings'): BootstrapPayload {
  return {
    info: { name: 'GW Reforged Tool', version: '1.0.1', electron: '45.8.2', chrome: '144.0.0.0', node: '22.20.0', platform: 'win32', isPackaged: false, locale: 'de-DE' },
    paths: {},
    config: {
      version: 1,
      locale: 'de',
      theme: { mode: 'dark', accent: 'gold', density: 'comfortable' },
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
      api: {
        mode: 'bridge',
        bridge: { enabled: true, injectOnLaunch: true, pollIntervalMs: 1000, entityRange: 1500, maxEntities: 200 },
      },
      update: { ...update },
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
    bridge: bridgePayload(),
    updateStatus: updateStatus(),
    events: { events: [], config: { enabled: true, notifyOnStart: true, notifyMinutesBefore: 15 }, now: '2026-12-29T10:00:00.000Z' },
    builds: { builds: [], catalog: { professions: [], attributes: [], skills: [] } as unknown as BootstrapPayload['builds']['catalog'], maxPoints: 200 },
    notifications: [],
  } as unknown as BootstrapPayload;
}

function bootstrapStore(update: UpdateConfig, section = 'updates') {
  const payload = appPayload(update);
  useAppStore.setState({ toasts: [], modal: null, settingsSection: section, activeView: 'settings', updateStatus: updateStatus() });
  useAppStore.getState().bootstrap(payload, 'demo');
}

interface RpcHarness {
  updatePatches: UpdateConfig[];
  failNextUpdate: (err: Error) => void;
}

function installRpc(opts: { status?: UpdateStatus; failConfigUpdate?: Error } = {}): RpcHarness {
  const updatePatches: UpdateConfig[] = [];
  let failUpdate: Error | null = opts.failConfigUpdate ?? null;
  let statusValue = opts.status ?? updateStatus();
  invokeImpl = async (channel, arg) => {
    if (channel === 'config:update') {
      const patch = arg as { update?: UpdateConfig };
      if (patch.update) {
        updatePatches.push(patch.update);
        if (failUpdate) {
          const err = failUpdate;
          failUpdate = null;
          throw err;
        }
      }
      const prev = useAppStore.getState().config as AppConfig;
      const next: AppConfig = { ...prev, update: patch.update ? { ...prev.update, ...patch.update } : prev.update };
      useAppStore.getState().setConfig(next);
      return next;
    }
    if (channel === 'update:getStatus') return statusValue;
    if (channel === 'app:logs') return [];
    if (channel === 'app:diagnostics') return { generatedAt: '2026-12-29T10:00:00.000Z', checks: [], paths: {} };
    throw new Error(`unexpected rpc: ${channel}`);
  };
  return {
    updatePatches,
    failNextUpdate: (err) => {
      failUpdate = err;
    },
  };
}

const toasts = () => useAppStore.getState().toasts;

beforeEach(() => {
  invokeSpy.mockClear();
  listeners.clear();
});

afterEach(() => {
  cleanup();
});

/* ───────────────────────────── Updates: install on quit ───────────────────────────── */

describe('Settings → Updates: install update on quit', () => {
  const baseUpdate = (over: Partial<UpdateConfig> = {}): UpdateConfig => ({ autoCheck: true, feedUrl: '', repo: REPO, installOnQuit: false, ...over });

  it('renders the toggle with DE label/description and data-testid, off by default', async () => {
    installRpc();
    bootstrapStore(baseUpdate());
    const { getByTestId, getByText, getAllByRole } = render(<SettingsView />);
    const toggle = getByTestId('updates-install-on-quit');
    expect(toggle.tagName).toBe('BUTTON');
    expect(toggle.getAttribute('role')).toBe('switch');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe(tDe('settings.updates.installOnQuitTitle'));
    expect(tDe('settings.updates.installOnQuitTitle')).toBe('Update beim Beenden automatisch installieren');
    expect(tDe('settings.updates.installOnQuitText')).toBe(
      'Nur wirksam, wenn ein heruntergeladenes, per SHA-256 geprüftes Update bereitliegt – andernfalls beendet sich die App normal.',
    );
    expect(getByText(tDe('settings.updates.installOnQuitTitle'))).not.toBeNull();
    expect(getByText(tDe('settings.updates.installOnQuitText'))).not.toBeNull();
    // Existing updates controls stay intact (auto-check toggle, repo/feed fields, check button).
    expect(getAllByRole('switch').length).toBeGreaterThanOrEqual(2);
    expect((getByTestId('updates-install-on-quit') as HTMLElement).closest('.setting-row')?.textContent).toContain('SHA-256');

    // English parity.
    expect(tEn('settings.updates.installOnQuitTitle')).toBe('Install update on quit');
    expect(tEn('settings.updates.installOnQuitText')).toBe(
      'Only takes effect when a downloaded, SHA-256-verified update is ready – otherwise the app quits normally.',
    );
  });

  it('reflects a persisted installOnQuit: true from config on mount', async () => {
    installRpc({ status: updateStatus({ installOnQuit: true }) });
    bootstrapStore(baseUpdate({ installOnQuit: true }));
    const { getByTestId } = render(<SettingsView />);
    const toggle = getByTestId('updates-install-on-quit');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
  });

  it('toggling on sends config:update with the full update subtree incl. installOnQuit: true and syncs the store', async () => {
    const rpc = installRpc();
    bootstrapStore(baseUpdate({ autoCheck: false, feedUrl: 'https://example.com/latest.json', repo: 'Some/Repo' }));
    const { getByTestId, getByText } = render(<SettingsView />);
    const toggle = getByTestId('updates-install-on-quit');
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    expect(rpc.updatePatches).toEqual([{ autoCheck: false, feedUrl: 'https://example.com/latest.json', repo: 'Some/Repo', installOnQuit: true }]);
    expect(useAppStore.getState().config?.update).toEqual({
      autoCheck: false,
      feedUrl: 'https://example.com/latest.json',
      repo: 'Some/Repo',
      installOnQuit: true,
    });
    expect(invokeSpy).toHaveBeenCalledWith('config:update', {
      update: { autoCheck: false, feedUrl: 'https://example.com/latest.json', repo: 'Some/Repo', installOnQuit: true },
    });
    // Toggling back off preserves the other fields.
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(rpc.updatePatches[1]).toEqual({ autoCheck: false, feedUrl: 'https://example.com/latest.json', repo: 'Some/Repo', installOnQuit: false });
    expect(useAppStore.getState().config?.update.installOnQuit).toBe(false);
    // Existing auto-check toggle keeps working alongside.
    const switches = Array.from(document.querySelectorAll<HTMLButtonElement>('.updates-config-card [role="switch"]'));
    expect(switches).toHaveLength(2);
    expect(switches[0].id).toBe('update-auto-check');
    expect(getByText(tDe('settings.updates.autoTitle'))).not.toBeNull();
  });

  it('keeps the old value and shows an error toast when saving fails', async () => {
    const rpc = installRpc({ failConfigUpdate: new Error('Invalid config: update.installOnQuit must be a boolean') });
    bootstrapStore(baseUpdate());
    const { getByTestId } = render(<SettingsView />);
    const toggle = getByTestId('updates-install-on-quit');
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(
        toasts().some(
          (x) => x.kind === 'error' && x.title === tDe('settings.error.saveFailed') && /update\.installOnQuit/.test(x.message ?? ''),
        ),
      ).toBe(true);
    });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(useAppStore.getState().config?.update.installOnQuit).toBe(false);
    expect(rpc.updatePatches).toHaveLength(1);
  });
});

/* ───────────────────────────── Tray deep-link to Settings → Updates ───────────────────────────── */

describe('Tray update hint deep-link (navigate "settings" → Settings → Updates)', () => {
  const baseUpdate = (): UpdateConfig => ({ autoCheck: true, feedUrl: '', repo: REPO, installOnQuit: false });

  it('store: navigateFromMain("settings") opens the Updates section; normal navigate("settings") keeps the default section', () => {
    bootstrapStore(baseUpdate(), 'appearance');
    const st = () => useAppStore.getState();
    expect(st().activeView).toBe('settings');
    expect(st().settingsSection).toBe('appearance');

    // Normal navigation (sidebar / command palette) must not switch the settings section.
    st().navigate('dashboard');
    st().navigate('settings');
    expect(st().activeView).toBe('settings');
    expect(st().settingsSection).toBe('appearance');

    // Main-process navigate event (tray update hint) lands on Settings → Updates.
    st().navigateFromMain('settings');
    expect(st().activeView).toBe('settings');
    expect(st().settingsSection).toBe('updates');

    // Other targets keep their view and leave the settings section untouched.
    st().setSettingsSection('appearance');
    st().navigateFromMain('game');
    expect(st().activeView).toBe('game');
    expect(st().settingsSection).toBe('appearance');
    // Invalid payloads are ignored.
    st().navigateFromMain('nope' as never);
    expect(st().activeView).toBe('game');
  });

  it('SettingsView renders the Updates section after navigateFromMain("settings") and Appearance on normal navigation', () => {
    installRpc();
    bootstrapStore(baseUpdate(), 'appearance');
    const { container } = render(<SettingsView />);
    const navLabels = () => Array.from(container.querySelectorAll('.settings-nav-item')).map((b) => b.textContent?.trim());
    const activeNav = () => container.querySelector('.settings-nav-item.is-active')?.textContent?.trim();

    expect(navLabels()).toHaveLength(8);
    expect(activeNav()).toBe(tDe('settings.nav.appearance'));
    expect(container.querySelector('.shortcuts-card')).not.toBeNull();
    expect(container.querySelector('.updates-config-card')).toBeNull();

    act(() => {
      useAppStore.getState().navigateFromMain('settings');
    });
    expect(activeNav()).toBe(tDe('settings.nav.updates'));
    expect(container.querySelector('.updates-config-card')).not.toBeNull();
    expect(container.querySelector('[data-testid="updates-install-on-quit"]')).not.toBeNull();
    expect(container.querySelector('.shortcuts-card')).toBeNull();

    // Leaving and coming back through the normal sidebar path keeps the last section (existing behavior).
    act(() => {
      useAppStore.getState().navigate('dashboard');
      useAppStore.getState().navigate('settings');
    });
    expect(activeNav()).toBe(tDe('settings.nav.updates'));
  });

  it('App: a navigate("settings") event from the main process opens Settings → Updates directly', async () => {
    // jsdom has no matchMedia; App uses it for the system theme listener.
    window.matchMedia = vi.fn().mockImplementation(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia;
    const update = baseUpdate();
    const payload = appPayload(update, 'settings');
    invokeImpl = async (channel, arg) => {
      if (channel === 'app:bootstrap') return payload;
      if (channel === 'game:getStatus') return payload.gameStatus;
      if (channel === 'bridge:getSnapshot') return payload.bridge;
      if (channel === 'notifications:list') return [];
      if (channel === 'game:sessions') return [];
      if (channel === 'update:getStatus') return updateStatus();
      if (channel === 'config:update') {
        const patch = arg as { window?: Partial<AppConfig['window']> };
        const prev = useAppStore.getState().config as AppConfig;
        const next: AppConfig = { ...prev, window: { ...prev.window, ...(patch.window ?? {}) } };
        useAppStore.getState().setConfig(next);
        return next;
      }
      throw new Error(`unexpected rpc: ${channel}`);
    };
    useAppStore.setState({ ready: false, config: null, modal: null, toasts: [], settingsSection: 'appearance', activeView: 'dashboard', paletteOpen: false });
    render(<App />);

    // Initial view: Settings with the default Appearance section (no auto-jump to Updates).
    await waitFor(() => expect(document.querySelector('.shortcuts-card')).not.toBeNull(), { timeout: 4000 });
    expect(document.querySelector('.updates-config-card')).toBeNull();
    expect(document.querySelector('.settings-nav-item.is-active')?.textContent?.trim()).toBe(tDe('settings.nav.appearance'));

    // Tray update hint → main broadcasts navigate('settings').
    act(() => {
      emitEvent('navigate', 'settings');
    });
    await waitFor(() => expect(document.querySelector('.updates-config-card')).not.toBeNull(), { timeout: 4000 });
    expect(document.querySelector('.settings-nav-item.is-active')?.textContent?.trim()).toBe(tDe('settings.nav.updates'));
    expect(document.querySelector('[data-testid="updates-install-on-quit"]')).not.toBeNull();
    expect(document.querySelector('.shortcuts-card')).toBeNull();
    expect(useAppStore.getState().activeView).toBe('settings');
  });
});
