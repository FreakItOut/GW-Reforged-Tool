// @vitest-environment jsdom
/**
 * Onboarding: guided "Erste Schritte" checklist (traffic light + shape icons, never color alone):
 * (a) game path detected/configured — warn when missing, action → Game view
 * (b) GWToolbox++ active from mods state — ok installed+enabled, warn installed+disabled, neutral unknown/not installed
 * (c) ReforgedBridge connected/reachable — ok connected, warn error, neutral scanning/offline/disabled
 * Checklist actions persist onboardingDone, close onboarding and navigate; existing onboarding
 * controls (features, "Spiel erkennen", "Los geht's", Esc dismissal) stay intact.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { AppConfig, BootstrapPayload, BridgeSnapshot, GwBridge, ModToolInfo, ModsState } from '@shared/contracts';
import { translate } from '@renderer/i18n';
import { createEmptyBridgeSnapshot } from '@renderer/lib/live';
import { useAppStore } from '@renderer/store';
import { Onboarding } from '@renderer/components/Onboarding';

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

interface Harness {
  patches: Array<Record<string, unknown>>;
  detectCalls: () => number;
}

function gwtoolboxTool(over: Partial<ModToolInfo> = {}): ModToolInfo {
  return {
    id: 'gwtoolbox',
    name: 'GWToolbox++',
    tagline: 'Quest-Tracker',
    description: 'desc',
    installMode: 'auto',
    kind: 'loader',
    proxyTarget: null,
    installed: true,
    version: '1.0.0',
    latestVersion: '1.0.0',
    updateAvailable: false,
    installPath: 'C:\\Tools\\gwtoolbox',
    sourceUrl: 'https://example.com',
    enabled: true,
    applied: true,
    error: null,
    notes: [],
    ...over,
  };
}

function modsWith(gwtoolbox: ModToolInfo | null): ModsState {
  return {
    gameDir: 'C:\\Games\\GW',
    tools: gwtoolbox ? [gwtoolbox] : [],
    tpfMods: [],
    conflicts: [],
    needsApply: false,
    appliedAt: null,
    appliedGameDir: null,
    backups: [],
  };
}

function bridgeSnap(state: BridgeSnapshot['status']['state'], baseUrl: string | null = null): BridgeSnapshot {
  const base = createEmptyBridgeSnapshot({
    state,
    baseUrl,
    port: baseUrl ? 5181 : null,
    pid: state === 'connected' ? 4321 : null,
    protocol: state === 'connected' ? 1 : null,
    bridgeVersion: state === 'connected' ? '1.0.0' : null,
    gwcaVersion: null,
    capabilities: [],
    lastCheckedAt: null,
    error: state === 'error' ? 'boom' : null,
  });
  return { ...base, updatedAt: '2026-12-29T10:00:00.000Z' };
}

interface StoreOpts {
  locale?: 'de' | 'en';
  exePath?: string;
  installFound?: boolean;
  gwtoolbox?: ModToolInfo | null | 'no-mods';
  bridgeState?: BridgeSnapshot['status']['state'];
  bridgeBaseUrl?: string | null;
  apiMode?: 'bridge' | 'off';
  bridgeEnabled?: boolean;
}

function bootstrapStore(opts: StoreOpts = {}) {
  const exePath = opts.exePath ?? 'C:\\Games\\GW\\Gw.exe';
  const installFound = opts.installFound ?? true;
  const gwt = opts.gwtoolbox === undefined ? gwtoolboxTool() : opts.gwtoolbox;
  const bridgeState = opts.bridgeState ?? 'connected';
  const bridgeBaseUrl = opts.bridgeBaseUrl === undefined ? (bridgeState === 'connected' ? 'http://127.0.0.1:5181' : null) : opts.bridgeBaseUrl;
  const payload = {
    info: { version: '1.0.0' },
    paths: {},
    config: {
      locale: opts.locale ?? 'de',
      theme: { mode: 'dark', accent: 'gold', density: 'comfortable' },
      window: { sidebarCollapsed: false, lastView: 'dashboard', onboardingDone: false },
      events: { notifyOnStart: true },
      game: {
        executablePath: exePath,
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
      api: {
        mode: opts.apiMode ?? 'bridge',
        bridge: { enabled: opts.bridgeEnabled ?? true, injectOnLaunch: true, pollIntervalMs: 1000, entityRange: 1500, maxEntities: 200 },
      },
    },
    secrets: { gamePassword: false, discordWebhook: false, encryptionAvailable: true },
    gameStatus: { state: 'stopped' },
    gameInstall: {
      found: installFound,
      executablePath: installFound ? exePath : null,
      source: installFound ? 'config' : 'none',
      warnings: [],
      candidates: [],
    },
    mods: gwt === 'no-mods' ? null : modsWith(gwt),
    trade: { alertHits: [] },
    bridge: bridgeSnap(bridgeState, bridgeBaseUrl),
    events: {},
    builds: {},
    notifications: [],
    updateStatus: {},
  } as unknown as BootstrapPayload;
  useAppStore.setState({ toasts: [], modal: null, activeView: 'dashboard' });
  useAppStore.getState().bootstrap(payload, 'demo');
}

function installRpc(): Harness {
  const patches: Array<Record<string, unknown>> = [];
  let detectCount = 0;
  invokeImpl = async (channel, arg) => {
    if (channel === 'config:update') {
      const patch = arg as Record<string, unknown>;
      patches.push(patch);
      const prev = useAppStore.getState().config as AppConfig;
      const next: AppConfig = {
        ...prev,
        locale: (patch.locale as AppConfig['locale']) ?? prev.locale,
        window: { ...prev.window, ...((patch.window as Partial<AppConfig['window']>) ?? {}) },
      };
      useAppStore.getState().setConfig(next);
      return next;
    }
    if (channel === 'game:detectInstall') {
      detectCount += 1;
      return {
        found: true,
        executablePath: 'C:\\Games\\GW\\Gw.exe',
        source: 'steam',
        warnings: [],
        candidates: [],
      };
    }
    throw new Error(`unexpected rpc: ${channel}`);
  };
  return { patches, detectCalls: () => detectCount };
}

function openOnboardingWith(opts: StoreOpts = {}) {
  bootstrapStore(opts);
  useAppStore.getState().openOnboarding();
  return render(<Onboarding />);
}

function checkEls() {
  const list = document.body.querySelector('[data-testid="onboarding-checklist"]') as HTMLElement;
  return {
    list,
    game: list?.querySelector<HTMLElement>('[data-check="game"]') ?? null,
    gwt: list?.querySelector<HTMLElement>('[data-check="gwtoolbox"]') ?? null,
    bridge: list?.querySelector<HTMLElement>('[data-check="bridge"]') ?? null,
  };
}

const detailOf = (el: Element | null) => el?.querySelector('.onboarding-check-detail')?.textContent ?? '';
const actionOf = (el: Element | null) => (el?.querySelector('.onboarding-check-action') as HTMLButtonElement | null) ?? null;

beforeEach(() => {
  invokeSpy.mockClear();
});

afterEach(() => cleanup());

describe('Onboarding "Erste Schritte" checklist', () => {
  it('shows all three items as OK when game path, GWToolbox++ and bridge are ready (DE)', () => {
    installRpc();
    openOnboardingWith();
    const { list, game, gwt, bridge } = checkEls();
    expect(list).not.toBeNull();
    expect(list.getAttribute('aria-label')).toBe('Erste Schritte');
    expect(list.textContent).toContain('Erste Schritte');
    expect(list.textContent).toContain('3 von 3 bereit');
    expect(list.querySelector('.onboarding-checklist-count')?.textContent).toBe(tDe('onboarding.checklist.count', { ok: 3, total: 3 }));

    expect(game?.getAttribute('data-status')).toBe('ok');
    expect(gwt?.getAttribute('data-status')).toBe('ok');
    expect(bridge?.getAttribute('data-status')).toBe('ok');

    // Titles (DE) and details from live store data.
    expect(game?.textContent).toContain('Spielpfad erkannt');
    expect(detailOf(game)).toBe('C:\\Games\\GW\\Gw.exe');
    expect(gwt?.textContent).toContain('GWToolbox++ aktiv');
    expect(detailOf(gwt)).toBe('Installiert (v1.0.0) und aktiviert');
    expect(bridge?.textContent).toContain('ReforgedBridge (Eigene API)');
    expect(detailOf(bridge)).toBe('Verbunden unter http://127.0.0.1:5181');

    // Actions.
    expect(actionOf(game)?.textContent).toBe('Zum Spiel');
    expect(actionOf(gwt)?.textContent).toBe('Zu Mods');
    expect(actionOf(bridge)?.textContent).toBe('Zum Kompass');

    // Non-color cue: status icon + visually hidden status text per item.
    for (const el of [game, gwt, bridge]) {
      expect(el?.querySelector('.onboarding-check-status svg')).not.toBeNull();
      expect(el?.querySelector('.sr-only')?.textContent).toBe(tDe('onboarding.check.status.ok'));
    }
    // Each row has an item icon tile + status class.
    expect(list.querySelectorAll('.onboarding-check-item svg')).toHaveLength(3);

    // Existing onboarding content and controls remain unchanged.
    expect(document.body.querySelectorAll('.onboarding-feature')).toHaveLength(3);
    const actions = Array.from(document.body.querySelectorAll('.onboarding-actions button')).map((b) => b.textContent?.trim());
    expect(actions).toEqual([tDe('onboarding.detect'), tDe('onboarding.start')]);
    expect(document.body.querySelector('#onboarding-title')?.textContent).toBe(tDe('onboarding.title'));
  });

  it('shows warn/neutral states with hints when data is missing (no game path, no mods, bridge error)', () => {
    installRpc();
    openOnboardingWith({ exePath: '', installFound: false, gwtoolbox: 'no-mods', bridgeState: 'error' });
    const { list, game, gwt, bridge } = checkEls();
    expect(list.textContent).toContain('0 von 3 bereit');
    expect(game?.getAttribute('data-status')).toBe('warn');
    expect(detailOf(game)).toBe(tDe('onboarding.check.gameMissing'));
    expect(game?.querySelector('.sr-only')?.textContent).toBe(tDe('onboarding.check.status.warn'));
    expect(gwt?.getAttribute('data-status')).toBe('neutral');
    expect(detailOf(gwt)).toBe('Status unbekannt – Mods-Ansicht prüfen.');
    expect(bridge?.getAttribute('data-status')).toBe('warn');
    expect(detailOf(bridge)).toBe('Bridge meldet einen Fehler');
  });

  it('distinguishes GWToolbox installed-but-disabled (warn) and not installed (neutral)', () => {
    installRpc();
    openOnboardingWith({ gwtoolbox: gwtoolboxTool({ enabled: false, version: '2.1.0' }) });
    let c = checkEls();
    expect(c.gwt?.getAttribute('data-status')).toBe('warn');
    expect(detailOf(c.gwt)).toBe('Installiert, aber im Loadout deaktiviert');
    expect(c.list.textContent).toContain('2 von 3 bereit');
    cleanup();

    openOnboardingWith({ gwtoolbox: gwtoolboxTool({ installed: false }) });
    c = checkEls();
    expect(c.gwt?.getAttribute('data-status')).toBe('neutral');
    expect(detailOf(c.gwt)).toBe('Nicht installiert');
    expect(c.list.textContent).toContain('2 von 3 bereit');
  });

  it('maps bridge states: scanning/offline/disabled = neutral, connected without URL = OK plain', () => {
    installRpc();
    openOnboardingWith({ bridgeState: 'scanning' });
    let c = checkEls();
    expect(c.bridge?.getAttribute('data-status')).toBe('neutral');
    expect(detailOf(c.bridge)).toBe('Bridge wird gesucht …');
    cleanup();

    openOnboardingWith({ bridgeState: 'unavailable' });
    c = checkEls();
    expect(c.bridge?.getAttribute('data-status')).toBe('neutral');
    expect(detailOf(c.bridge)).toBe('Nicht erkannt – Guild Wars über das Tool starten oder Bridge injizieren.');
    cleanup();

    openOnboardingWith({ bridgeState: 'connected', apiMode: 'off' });
    c = checkEls();
    expect(c.bridge?.getAttribute('data-status')).toBe('neutral');
    expect(detailOf(c.bridge)).toBe('Live-API ist deaktiviert (Einstellungen → Eigene API).');
    cleanup();

    openOnboardingWith({ bridgeState: 'connected', bridgeEnabled: false });
    c = checkEls();
    expect(c.bridge?.getAttribute('data-status')).toBe('neutral');
    expect(detailOf(c.bridge)).toBe('Live-API ist deaktiviert (Einstellungen → Eigene API).');
    cleanup();

    openOnboardingWith({ bridgeState: 'connected', bridgeBaseUrl: null });
    c = checkEls();
    expect(c.bridge?.getAttribute('data-status')).toBe('ok');
    expect(detailOf(c.bridge)).toBe('Verbunden');
  });

  it('uses English texts when the app locale is English', () => {
    installRpc();
    openOnboardingWith({ locale: 'en' });
    const { list, game, gwt, bridge } = checkEls();
    expect(list.getAttribute('aria-label')).toBe('Getting started');
    expect(list.textContent).toContain(tEn('onboarding.checklist.count', { ok: 3, total: 3 }));
    expect(list.textContent).toContain('Getting started');
    expect(game?.textContent).toContain('Game path detected');
    expect(actionOf(game)?.textContent).toBe('Open game');
    expect(actionOf(gwt)?.textContent).toBe('Open mods');
    expect(actionOf(bridge)?.textContent).toBe('Open compass');
    expect(gwt?.querySelector('.sr-only')?.textContent).toBe('OK');
    expect(tEn('onboarding.check.status.warn')).toBe('Action needed');
  });
});

describe('Onboarding checklist actions & existing dismissal', () => {
  it('"Zum Spiel" persists onboardingDone, closes onboarding and navigates to the Game view', async () => {
    const rpc = installRpc();
    openOnboardingWith();
    fireEvent.click(actionOf(checkEls().game)!);
    await waitFor(() => expect(useAppStore.getState().modal).toBeNull());
    expect(rpc.patches).toContainEqual({ window: { onboardingDone: true } });
    expect(useAppStore.getState().config?.window.onboardingDone).toBe(true);
    expect(useAppStore.getState().activeView).toBe('game');
    expect(document.body.querySelector('[data-testid="onboarding-checklist"]')).toBeNull();
  });

  it('"Zu Mods" and "Zum Kompass" navigate to the matching views', async () => {
    const rpc = installRpc();
    openOnboardingWith();
    fireEvent.click(actionOf(checkEls().gwt)!);
    await waitFor(() => expect(useAppStore.getState().modal).toBeNull());
    expect(useAppStore.getState().activeView).toBe('mods');
    expect(rpc.patches).toContainEqual({ window: { onboardingDone: true } });

    act(() => {
      useAppStore.getState().openOnboarding();
    });
    await waitFor(() => expect(checkEls().bridge).not.toBeNull());
    fireEvent.click(actionOf(checkEls().bridge)!);
    await waitFor(() => expect(useAppStore.getState().modal).toBeNull());
    expect(useAppStore.getState().activeView).toBe('live');
    expect(rpc.patches.filter((p) => JSON.stringify(p) === JSON.stringify({ window: { onboardingDone: true } }))).toHaveLength(2);
  });

  it('keeps the classic controls: "Los geht\'s" persists and closes without navigating, Esc dismisses', async () => {
    const rpc = installRpc();
    openOnboardingWith();
    const startBtn = Array.from(document.body.querySelectorAll('.onboarding-actions button')).find((b) => b.textContent?.trim() === tDe('onboarding.start'))!;
    fireEvent.click(startBtn);
    await waitFor(() => expect(useAppStore.getState().modal).toBeNull());
    expect(rpc.patches).toContainEqual({ window: { onboardingDone: true } });
    expect(useAppStore.getState().activeView).toBe('dashboard');

    // Esc still dismisses the onboarding (checklist does not block dismissal).
    act(() => {
      useAppStore.getState().openOnboarding();
    });
    await waitFor(() => expect(checkEls().list).not.toBeNull());
    act(() => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    await waitFor(() => expect(useAppStore.getState().modal).toBeNull());
    expect(useAppStore.getState().config?.window.onboardingDone).toBe(true);
    expect(rpc.patches.filter((p) => JSON.stringify(p) === JSON.stringify({ window: { onboardingDone: true } }))).toHaveLength(2);
  });

  it('"Spiel erkennen" still runs game detection and navigates to the Game view', async () => {
    const rpc = installRpc();
    openOnboardingWith();
    const detectBtn = Array.from(document.body.querySelectorAll('.onboarding-actions button')).find((b) => b.textContent?.trim() === tDe('onboarding.detect'))!;
    fireEvent.click(detectBtn);
    await waitFor(() => expect(rpc.detectCalls()).toBe(1));
    await waitFor(() => expect(useAppStore.getState().modal).toBeNull());
    expect(useAppStore.getState().activeView).toBe('game');
    expect(useAppStore.getState().gameInstall?.source).toBe('steam');
    expect(rpc.patches).toContainEqual({ window: { onboardingDone: true } });
  });
});
