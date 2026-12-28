// @vitest-environment jsdom
/**
 * Sidebar language selector (DE/EN):
 * - native <select data-testid="sidebar-language"> in the left sidebar, visible on app start
 * - options de → "Deutsch", en → "English" (labels stay in their own language)
 * - aria-label/title from nav.language ("Sprache" / "Language"), visible label row with Languages icon
 * - changing persists via config:update { locale } → store setConfig → whole UI switches immediately
 * - failure pushes an error toast, keeps/restores the old value
 * - collapsed rail mode still renders the select (compact, with title)
 * - external config changes (e.g. Settings language) keep the sidebar select in sync
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { AppConfig, BootstrapPayload, GwBridge } from '@shared/contracts';
import { translate } from '@renderer/i18n';
import { createEmptyBridgeSnapshot } from '@renderer/lib/live';
import { useAppStore } from '@renderer/store';

const tDe = (key: Parameters<typeof translate>[1]) => translate('de', key);
const tEn = (key: Parameters<typeof translate>[1]) => translate('en', key);

type InvokeImpl = (channel: string, arg: unknown) => Promise<unknown>;
let invokeImpl: InvokeImpl;
const invokeSpy = vi.fn((channel: string, ...args: unknown[]) => invokeImpl(channel, args[0]));

const fakeBridge: GwBridge = {
  invoke: invokeSpy as unknown as GwBridge['invoke'],
  on: (() => () => undefined) as unknown as GwBridge['on'],
};
window.gw = fakeBridge;

const { AppShell } = await import('@renderer/components/AppShell');

function bootstrapStore(opts: { locale?: 'de' | 'en'; collapsed?: boolean } = {}) {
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
    config: {
      locale: opts.locale ?? 'de',
      theme: { mode: 'dark', accent: 'gold', density: 'comfortable' },
      window: { sidebarCollapsed: opts.collapsed ?? false, lastView: 'dashboard', onboardingDone: true },
      notifications: { desktop: true, sound: true, quietHoursEnabled: false, quietFrom: '22:00', quietTo: '08:00' },
      events: { notifyOnStart: true },
      api: {
        mode: 'bridge',
        bridge: { enabled: true, injectOnLaunch: true, pollIntervalMs: 1000, entityRange: 1500, maxEntities: 200 },
      },
    },
    secrets: { gamePassword: false, discordWebhook: false, encryptionAvailable: true },
    gameStatus: { state: 'stopped' },
    gameInstall: { found: false, source: 'none', warnings: [], candidates: [] },
    mods: {},
    trade: { alertHits: [] },
    bridge: base,
    events: {},
    builds: {},
    notifications: [],
    updateStatus: {},
  } as unknown as BootstrapPayload;
  useAppStore.setState({ toasts: [], paletteOpen: false, notifOpen: false, activeView: 'dashboard' });
  useAppStore.getState().bootstrap(payload, 'demo');
}

interface Harness {
  patches: Array<Record<string, unknown>>;
}

function installRpc(): Harness {
  const patches: Array<Record<string, unknown>> = [];
  invokeImpl = async (channel, arg) => {
    if (channel === 'config:update') {
      const patch = arg as { locale?: 'de' | 'en'; window?: { sidebarCollapsed?: boolean } };
      patches.push(patch);
      const prev = useAppStore.getState().config as AppConfig;
      const next: AppConfig = {
        ...prev,
        locale: patch.locale ?? prev.locale,
        window: { ...prev.window, ...(patch.window ?? {}) },
      };
      useAppStore.getState().setConfig(next);
      return next;
    }
    throw new Error(`unexpected rpc: ${channel}`);
  };
  return { patches };
}

const toasts = () => useAppStore.getState().toasts;
const localeInStore = () => useAppStore.getState().config?.locale;
const select = (container: HTMLElement) => container.querySelector<HTMLSelectElement>('[data-testid="sidebar-language"]');

beforeEach(() => {
  invokeSpy.mockClear();
});

afterEach(() => cleanup());

describe('Sidebar language selector', () => {
  it('renders a native select in the sidebar with Deutsch/English options, current value and DE label', () => {
    installRpc();
    bootstrapStore({ locale: 'de', collapsed: false });
    const { container, getByTestId } = render(
      <AppShell>
        <div>content</div>
      </AppShell>,
    );
    const el = getByTestId('sidebar-language') as HTMLSelectElement;
    expect(el).toBe(select(container));
    expect(el.tagName).toBe('SELECT');
    expect(el.value).toBe('de');
    expect(Array.from(el.options).map((o) => [o.value, o.textContent])).toEqual([
      ['de', 'Deutsch'],
      ['en', 'English'],
    ]);
    expect(el.getAttribute('aria-label')).toBe('Sprache');
    expect(el.getAttribute('aria-label')).toBe(tDe('nav.language'));
    expect(el.getAttribute('title')).toBeNull();

    // Visible label row with the Languages icon, inside the sidebar bottom block above the status cluster.
    const sidebar = container.querySelector('.sidebar')!;
    const wrap = sidebar.querySelector('.sidebar-language')!;
    expect(wrap).not.toBeNull();
    expect(wrap.classList.contains('is-collapsed')).toBe(false);
    const label = wrap.querySelector('.sidebar-language-label')!;
    expect(label.textContent).toBe('Sprache');
    expect(label.querySelector('svg')).not.toBeNull();
    expect(wrap.querySelector('.sidebar-language-chevron')).not.toBeNull();
    // DOM order inside sidebar-bottom: language selector, then status cluster, then settings/collapse nav.
    const bottom = sidebar.querySelector('.sidebar-bottom')!;
    const children = Array.from(bottom.children).map((c) => c.className);
    expect(children[0]).toContain('sidebar-language');
    expect(children[1]).toContain('status-cluster');
    expect(children[2]).toContain('sidebar-bottom-nav');
  });

  it('switches to English: calls config:update { locale: "en" }, updates the store and relabels immediately', async () => {
    const rpc = installRpc();
    bootstrapStore({ locale: 'de' });
    const { container, getByTestId } = render(
      <AppShell>
        <div>content</div>
      </AppShell>,
    );
    const el = getByTestId('sidebar-language') as HTMLSelectElement;

    fireEvent.change(el, { target: { value: 'en' } });
    await waitFor(() => expect(localeInStore()).toBe('en'));
    expect(rpc.patches).toEqual([{ locale: 'en' }]);
    expect(invokeSpy).toHaveBeenCalledWith('config:update', { locale: 'en' });
    expect(el.value).toBe('en');
    // Whole UI switches: label + aria-label now English, option labels stay in their own language.
    await waitFor(() => expect(container.querySelector('.sidebar-language-label')?.textContent).toBe('Language'));
    expect(el.getAttribute('aria-label')).toBe('Language');
    expect(Array.from(el.options).map((o) => o.textContent)).toEqual(['Deutsch', 'English']);
    expect(tEn('nav.language')).toBe('Language');
  });

  it('shows the English label when the app starts in English', () => {
    installRpc();
    bootstrapStore({ locale: 'en' });
    const { container, getByTestId } = render(
      <AppShell>
        <div>content</div>
      </AppShell>,
    );
    const el = getByTestId('sidebar-language') as HTMLSelectElement;
    expect(el.value).toBe('en');
    expect(el.getAttribute('aria-label')).toBe('Language');
    expect(container.querySelector('.sidebar-language-label')?.textContent).toBe('Language');
    expect(Array.from(el.options).map((o) => [o.value, o.textContent])).toEqual([
      ['de', 'Deutsch'],
      ['en', 'English'],
    ]);
  });

  it('does not call config:update when the same language is selected again', () => {
    const rpc = installRpc();
    bootstrapStore({ locale: 'de' });
    const { getByTestId } = render(
      <AppShell>
        <div>content</div>
      </AppShell>,
    );
    fireEvent.change(getByTestId('sidebar-language'), { target: { value: 'de' } });
    expect(rpc.patches).toEqual([]);
    expect(localeInStore()).toBe('de');
  });

  it('keeps the select present and usable in collapsed rail mode (compact, with title)', async () => {
    const rpc = installRpc();
    bootstrapStore({ locale: 'de', collapsed: true });
    const { container, getByTestId } = render(
      <AppShell>
        <div>content</div>
      </AppShell>,
    );
    const sidebar = container.querySelector('.sidebar')!;
    expect(sidebar.classList.contains('is-collapsed')).toBe(true);
    const el = getByTestId('sidebar-language') as HTMLSelectElement;
    expect(el).toBe(select(container));
    expect(el.value).toBe('de');
    expect(el.getAttribute('aria-label')).toBe('Sprache');
    expect(el.getAttribute('title')).toBe('Sprache');
    expect(container.querySelector('.sidebar-language')?.classList.contains('is-collapsed')).toBe(true);
    // Collapsed: no visible text label row (icon only), the select stays inside sidebar-bottom with the other rail controls.
    expect(container.querySelector('.sidebar-language-label span')).toBeNull();
    expect(container.querySelector('.sidebar-language-label svg')).not.toBeNull();
    expect(container.querySelector('.sidebar-bottom-nav .nav-collapse')).not.toBeNull();
    expect(container.querySelector('.status-cluster-rail')).not.toBeNull();

    fireEvent.change(el, { target: { value: 'en' } });
    await waitFor(() => expect(localeInStore()).toBe('en'));
    expect(rpc.patches).toEqual([{ locale: 'en' }]);
    expect(el.value).toBe('en');
    expect(el.getAttribute('title')).toBe('Language');
  });

  it('shows an error toast and keeps the old value when config:update fails', async () => {
    installRpc();
    invokeImpl = async (channel) => {
      if (channel === 'config:update') throw new Error('config write failed');
      throw new Error(`unexpected rpc: ${channel}`);
    };
    bootstrapStore({ locale: 'de' });
    const { container, getByTestId } = render(
      <AppShell>
        <div>content</div>
      </AppShell>,
    );
    const el = getByTestId('sidebar-language') as HTMLSelectElement;

    fireEvent.change(el, { target: { value: 'en' } });
    await waitFor(() => {
      const list = toasts();
      expect(list.some((x) => x.kind === 'error' && x.title === tDe('common.error') && x.message === 'config write failed')).toBe(true);
    });
    // Old value is kept in the store and the native select snaps back to it.
    expect(localeInStore()).toBe('de');
    await waitFor(() => expect(el.value).toBe('de'));
    expect(el.getAttribute('aria-label')).toBe('Sprache');
    expect(container.querySelector('.sidebar-language-label')?.textContent).toBe('Sprache');
    // UI still works afterwards (no crash): a successful retry switches the language.
    installRpc();
    fireEvent.change(el, { target: { value: 'en' } });
    await waitFor(() => expect(localeInStore()).toBe('en'));
    expect(el.value).toBe('en');
  });

  it('stays in sync with external locale changes (e.g. Settings) through store config', async () => {
    installRpc();
    bootstrapStore({ locale: 'de' });
    const { container, getByTestId } = render(
      <AppShell>
        <div>content</div>
      </AppShell>,
    );
    const el = getByTestId('sidebar-language') as HTMLSelectElement;
    expect(el.value).toBe('de');

    act(() => {
      const prev = useAppStore.getState().config as AppConfig;
      useAppStore.getState().setConfig({ ...prev, locale: 'en' });
    });
    await waitFor(() => expect(el.value).toBe('en'));
    expect(container.querySelector('.sidebar-language-label')?.textContent).toBe('Language');
    expect(el.getAttribute('aria-label')).toBe('Language');
  });
});
