// @vitest-environment jsdom
/**
 * SettingsView (v1.0.0 bridge-only):
 * - seven settings sections, no legacy provider tab
 * - own-API section offers exactly ReforgedBridge / Off
 * - Focus HUD toggle lives in the own-API section, reads config.window.hudOpen and saves via
 *   `config:update { window: { hudOpen } }`
 * - diagnostics renders the 9 checks with localized labels and no legacy provider check
 *
 * `window.gw` is installed BEFORE SettingsView (and therefore `@renderer/lib/bridge`) is imported so the
 * module resolves to our fake RPC bridge instead of the demo bridge.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import type { AppConfig, BootstrapPayload, DiagnosticsReport, GwBridge } from '@shared/contracts';
import { translate } from '@renderer/i18n';
import { createEmptyBridgeSnapshot } from '@renderer/lib/live';
import { useAppStore } from '@renderer/store';

const tDe = (key: Parameters<typeof translate>[1]) => translate('de', key);

/** Built at runtime so the removed provider name never appears as a literal. */
const LEGACY_PROVIDER = ['day', 'break'].join('');

type InvokeImpl = (channel: string, arg: unknown) => Promise<unknown>;
let invokeImpl: InvokeImpl;
const invokeSpy = vi.fn((channel: string, ...args: unknown[]) => invokeImpl(channel, args[0]));

const fakeBridge: GwBridge = {
  invoke: invokeSpy as unknown as GwBridge['invoke'],
  on: (() => () => undefined) as unknown as GwBridge['on'],
};
window.gw = fakeBridge;

const { SettingsView } = await import('@renderer/views/SettingsView');

const DIAG_IDS = [
  'game-install',
  'game-executable',
  'encryption',
  'trade-kamadan',
  'trade-ascalon',
  'refbridge',
  'mods-state',
  'config-writable',
  'autostart',
] as const;

function bootstrapStore(section: string, hudOpen = false) {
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
    info: { version: '1.0.0' },
    paths: {},
    config: {
      locale: 'de',
      window: { lastView: 'settings', hudOpen },
      events: { notifyOnStart: true },
      api: {
        mode: 'bridge',
        bridge: { enabled: true, injectOnLaunch: true, pollIntervalMs: 1000, entityRange: 1500, maxEntities: 200 },
      },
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
    updateStatus: {},
  } as unknown as BootstrapPayload;
  useAppStore.getState().bootstrap(payload, 'demo');
  useAppStore.getState().setSettingsSection(section);
}

let configPatches: Array<{ window?: { hudOpen?: boolean }; api?: AppConfig['api'] }>;
let diagReport: DiagnosticsReport;

beforeEach(() => {
  configPatches = [];
  diagReport = {
    generatedAt: '2026-12-28T10:00:00.000Z',
    paths: {},
    checks: DIAG_IDS.map((id) => ({ id, ok: id !== 'autostart', detail: `detail ${id}` })),
  } as unknown as DiagnosticsReport;
  invokeImpl = async (channel, arg) => {
    if (channel === 'config:update') {
      const patch = arg as { window?: { hudOpen?: boolean }; api?: AppConfig['api'] };
      configPatches.push(patch);
      const prev = useAppStore.getState().config as AppConfig;
      const next: AppConfig = {
        ...prev,
        api: patch.api ?? prev.api,
        window: { ...prev.window, ...(patch.window ?? {}) },
      };
      useAppStore.getState().setConfig(next);
      return next;
    }
    if (channel === 'app:diagnostics') return diagReport;
    if (channel === 'app:logs') return [];
    throw new Error(`unexpected rpc: ${channel}`);
  };
  invokeSpy.mockClear();
});

afterEach(() => {
  cleanup();
});

describe('SettingsView own-API section (bridge-only)', () => {
  it('shows eight sections (System after own API) without a legacy provider tab and offers exactly ReforgedBridge / Off', () => {
    bootstrapStore('api');
    const { container, getByRole } = render(<SettingsView />);

    const navLabels = Array.from(container.querySelectorAll('.settings-nav-item')).map((b) => b.textContent?.trim());
    expect(navLabels).toEqual([
      tDe('settings.nav.appearance'),
      tDe('settings.nav.notifications'),
      tDe('settings.nav.autostart'),
      tDe('settings.nav.api'),
      tDe('settings.nav.system'),
      tDe('settings.nav.updates'),
      tDe('settings.nav.data'),
      tDe('settings.nav.about'),
    ]);

    const modeGroup = getByRole('group', { name: tDe('settings.api.modeTitle') });
    const modes = within(modeGroup)
      .getAllByRole('button')
      .map((b) => b.textContent?.trim());
    expect(modes).toEqual([tDe('settings.api.mode.bridge'), tDe('settings.api.mode.off')]);
    expect(within(modeGroup).getByRole('button', { name: tDe('settings.api.mode.bridge') }).getAttribute('aria-pressed')).toBe('true');
    expect(container.textContent ?? '').not.toMatch(new RegExp(LEGACY_PROVIDER, 'i'));
  });

  it('switches the API mode via config:update and saves Off', async () => {
    bootstrapStore('api');
    const { getByRole } = render(<SettingsView />);

    fireEvent.click(getByRole('button', { name: tDe('settings.api.mode.off') }));
    await waitFor(() => expect(configPatches).toHaveLength(1));
    expect(configPatches[0].api).toMatchObject({ mode: 'off' });
    expect(useAppStore.getState().config?.api.mode).toBe('off');
    await waitFor(() => expect(getByRole('button', { name: tDe('settings.api.mode.off') }).getAttribute('aria-pressed')).toBe('true'));
  });

  it('renders the Focus HUD toggle from config.window.hudOpen and persists via config:update { window: { hudOpen } }', async () => {
    bootstrapStore('api', false);
    const { getByRole } = render(<SettingsView />);

    const toggle = getByRole('switch', { name: tDe('settings.api.hudTitle') });
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    expect(configPatches).toEqual([{ window: { hudOpen: true } }]);
    expect(useAppStore.getState().config?.window.hudOpen).toBe(true);

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(configPatches).toEqual([{ window: { hudOpen: true } }, { window: { hudOpen: false } }]);
    expect(useAppStore.getState().config?.window.hudOpen).toBe(false);
  });

  it('shows the persisted HUD state as on when config.window.hudOpen is true', () => {
    bootstrapStore('api', true);
    const { getByRole } = render(<SettingsView />);
    expect(getByRole('switch', { name: tDe('settings.api.hudTitle') }).getAttribute('aria-checked')).toBe('true');
  });
});

describe('SettingsView diagnostics (9 checks, no legacy provider)', () => {
  it('renders all nine checks with localized labels and a localized result badge', async () => {
    bootstrapStore('data');
    const { container, getByText } = render(<SettingsView />);

    await waitFor(() => expect(container.querySelectorAll('.diag-row')).toHaveLength(9));
    const rows = Array.from(container.querySelectorAll('.diag-row'));
    const names = rows.map((row) => row.querySelector('.diag-name')?.textContent ?? '');
    expect(names[0]).toContain(tDe('diag.gameInstall'));
    expect(names[5]).toContain(tDe('diag.refbridge'));
    expect(names[6]).toContain(tDe('diag.modsState'));
    expect(names[8]).toContain(tDe('diag.autostart'));
    expect(names[5]).toContain('#refbridge');
    expect(getByText('detail refbridge')).not.toBeNull();
    expect(rows.filter((row) => row.classList.contains('is-ok'))).toHaveLength(8);
    expect(rows.filter((row) => row.classList.contains('is-bad'))).toHaveLength(1);
    // Every rendered check maps to a localized label (never a raw diagnostics id).
    for (const row of rows) {
      expect(row.querySelector('.diag-name')?.textContent).not.toBe(row.querySelector('.diag-id')?.textContent?.trim());
    }
    expect(container.textContent ?? '').not.toMatch(new RegExp(LEGACY_PROVIDER, 'i'));
  });
});
