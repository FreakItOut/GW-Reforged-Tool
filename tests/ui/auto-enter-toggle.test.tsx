// @vitest-environment jsdom
/**
 * GameView behaviour card: opt-in "Nach Charakterwechsel automatisch eintreten" toggle
 * (`GameConfig.autoEnterCharacter`, default false). Covers:
 * - off when the config says false and when an older payload omits the field
 * - on when the config enables it
 * - click commits `config:update { game: { autoEnterCharacter: next } }` and adopts the returned config
 * - failed save keeps the old state and pushes an error toast
 *
 * `window.gw` is installed BEFORE GameView (and therefore `@renderer/lib/bridge`) is imported so the
 * module resolves to our fake RPC bridge instead of the demo bridge.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { AppConfig, BootstrapPayload, GameConfig, GwBridge } from '@shared/contracts';
import { translate } from '@renderer/i18n';
import { createEmptyBridgeSnapshot } from '@renderer/lib/live';
import { useAppStore } from '@renderer/store';

const tDe = (key: Parameters<typeof translate>[1]) => translate('de', key);

type InvokeImpl = (channel: string, arg: unknown) => Promise<unknown>;
let invokeImpl: InvokeImpl;
const invokeSpy = vi.fn((channel: string, ...args: unknown[]) => invokeImpl(channel, args[0]));

const fakeBridge: GwBridge = {
  invoke: invokeSpy as unknown as GwBridge['invoke'],
  on: (() => () => undefined) as unknown as GwBridge['on'],
};
window.gw = fakeBridge;

const { GameView } = await import('@renderer/views/GameView');

const TOGGLE_NAME = tDe('game.behaviour.autoEnterTitle');

function gameConfig(autoEnterCharacter: boolean): GameConfig {
  return {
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
    autoEnterCharacter,
    savedCharacterNames: [],
  };
}

/** Boots the store for GameView; `autoEnterCharacter: null` simulates a payload without the field. */
function bootstrapStore(autoEnterCharacter: boolean | null) {
  const { autoEnterCharacter: _omit, ...legacy } = gameConfig(false);
  const base = createEmptyBridgeSnapshot({
    state: 'connected',
    baseUrl: 'http://127.0.0.1:5181',
    port: 5181,
    pid: 4321,
    protocol: 1,
    bridgeVersion: '1.0.0',
    gwcaVersion: null,
    capabilities: [],
    lastCheckedAt: null,
    error: null,
  });
  const payload = {
    info: { version: '1.2.0' },
    paths: {},
    config: {
      locale: 'de',
      window: { lastView: 'game' },
      secrets: { gamePassword: false, discordWebhook: false, encryptionAvailable: true },
      game: autoEnterCharacter === null ? legacy : gameConfig(autoEnterCharacter),
    },
    secrets: { gamePassword: false, discordWebhook: false, encryptionAvailable: true },
    gameStatus: { state: 'stopped' },
    gameInstall: { found: false, source: 'none', warnings: [], candidates: [] },
    mods: {},
    trade: {},
    bridge: base,
    events: {},
    builds: {},
    notifications: [],
    updateStatus: {},
  } as unknown as BootstrapPayload;
  useAppStore.setState({ toasts: [] });
  useAppStore.getState().bootstrap(payload, 'demo');
}

interface Harness {
  gamePatches: Partial<GameConfig>[];
  failNextUpdate: (error: Error) => void;
}

/** Fake RPC layer for GameView: sessions/args validation are stubbed, config:update merges the game patch. */
function installRpc(): Harness {
  const gamePatches: Partial<GameConfig>[] = [];
  let nextError: Error | null = null;
  invokeImpl = async (channel, arg) => {
    if (channel === 'game:sessions') return [];
    if (channel === 'game:validateArgs') return { ok: true, warnings: [], normalized: '' };
    if (channel === 'config:update') {
      const patch = (arg as { game: Partial<GameConfig> }).game;
      gamePatches.push(patch);
      if (nextError) {
        const err = nextError;
        nextError = null;
        throw err;
      }
      const prev = useAppStore.getState().config as AppConfig;
      const next: AppConfig = { ...prev, game: { ...prev.game, ...patch } };
      return next;
    }
    throw new Error(`unexpected rpc: ${channel}`);
  };
  return {
    gamePatches,
    failNextUpdate: (error) => {
      nextError = error;
    },
  };
}

const storeAutoEnter = () =>
  (useAppStore.getState().config as AppConfig | null)?.game.autoEnterCharacter;

beforeEach(() => {
  invokeSpy.mockClear();
});

afterEach(() => {
  cleanup();
});

describe('GameView behaviour card: auto-enter after character switch', () => {
  it('is off by default, shows the DE label/hint and saves true via config:update', async () => {
    const rpc = installRpc();
    bootstrapStore(false);
    const { getByRole, getByText } = render(<GameView />);

    const toggle = getByRole('switch', { name: TOGGLE_NAME });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(getByText(tDe('game.behaviour.autoEnterText'))).not.toBeNull();

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));

    expect(rpc.gamePatches).toEqual([{ autoEnterCharacter: true }]);
    expect(storeAutoEnter()).toBe(true);
    // Inspection: the RPC payload is exactly the game patch handed to config:update.
    expect(invokeSpy).toHaveBeenCalledWith('config:update', { game: { autoEnterCharacter: true } });
    // Neighbouring behaviour toggles are untouched.
    expect(useAppStore.getState().config?.game.detectPatches).toBe(true);
    expect(useAppStore.getState().config?.game.autoRestartOnCrash).toBe(false);
  });

  it('treats an older config payload without autoEnterCharacter as off and can enable it', async () => {
    const rpc = installRpc();
    bootstrapStore(null);
    const { getByRole } = render(<GameView />);

    const toggle = getByRole('switch', { name: TOGGLE_NAME });
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    expect(rpc.gamePatches).toEqual([{ autoEnterCharacter: true }]);
    expect(storeAutoEnter()).toBe(true);
  });

  it('renders on when enabled and commits false when switched off', async () => {
    const rpc = installRpc();
    bootstrapStore(true);
    const { getByRole } = render(<GameView />);

    const toggle = getByRole('switch', { name: TOGGLE_NAME });
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(rpc.gamePatches).toEqual([{ autoEnterCharacter: false }]);
    expect(storeAutoEnter()).toBe(false);
  });

  it('keeps the previous state and pushes an error toast when config:update fails', async () => {
    const rpc = installRpc();
    rpc.failNextUpdate(new Error('config write failed'));
    bootstrapStore(false);
    const { getByRole } = render(<GameView />);

    const toggle = getByRole('switch', { name: TOGGLE_NAME });
    fireEvent.click(toggle);

    await waitFor(() => {
      const toasts = useAppStore.getState().toasts;
      expect(toasts.some((toast) => toast.kind === 'error' && /config write failed/.test(toast.message ?? ''))).toBe(true);
    });
    expect(rpc.gamePatches).toEqual([{ autoEnterCharacter: true }]);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(storeAutoEnter()).toBe(false);
  });
});
