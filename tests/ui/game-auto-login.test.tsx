// @vitest-environment jsdom
/**
 * GameView → Auto-Login character combobox (v1.0.0):
 * - datalist suggestions from saved characters + connected bridge roster (deduped, saved first)
 * - choosing a suggestion commits game.characterName and appends new names to game.savedCharacterNames
 * - saved chips: click uses the name, × removes it from the saved list
 * - free text commits on blur (only valid names <= 32 chars are saved, max 20 with warning toast)
 * - hint switches between placeholder ("Reforged" → character selection) and direct login text
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { AppConfig, BootstrapPayload, BridgeSnapshot, GameConfig, GwBridge } from '@shared/contracts';
import { translate } from '@renderer/i18n';
import { createEmptyBridgeSnapshot } from '@renderer/lib/live';
import { useAppStore } from '@renderer/store';

const tDe = (key: Parameters<typeof translate>[1]) => translate('de', key);

type InvokeImpl = (channel: string, arg: unknown) => Promise<unknown>;
let invokeImpl: InvokeImpl;
const invokeSpy = vi.fn((channel: string, ...args: unknown[]) => invokeImpl(channel, args[0]));
let failNextUpdate: Error | null = null;

const fakeBridge: GwBridge = {
  invoke: invokeSpy as unknown as GwBridge['invoke'],
  on: (() => () => undefined) as unknown as GwBridge['on'],
};
window.gw = fakeBridge;

const { GameView } = await import('@renderer/views/GameView');

interface Harness {
  gamePatches: Array<Partial<GameConfig>>;
}

function bridgeSnapshot(names: string[], current: string | null): BridgeSnapshot {
  const base = createEmptyBridgeSnapshot({
    state: 'connected',
    baseUrl: 'http://127.0.0.1:5181',
    port: 5181,
    pid: 4321,
    protocol: 1,
    bridgeVersion: '1.0.0',
    gwcaVersion: null,
    capabilities: ['state', 'character-select'],
    lastCheckedAt: null,
    error: null,
  });
  const chars = names.map((name, i) => ({
    uuid: `char-${i}`,
    name,
    primary: 6,
    secondary: 3,
    campaign: 'Nightfall',
    mapId: 439,
    level: 20,
    pvp: false,
  }));
  return {
    ...base,
    characters: chars,
    currentCharacter: current ? (chars.find((c) => c.name === current) ?? null) : null,
  };
}

function bootstrapStore(opts: { saved?: string[]; characterName?: string; bridge?: BridgeSnapshot | null } = {}) {
  const payload = {
    info: { version: '1.0.0' },
    paths: {},
    config: {
      locale: 'de',
      window: { lastView: 'game' },
      secrets: { gamePassword: false, discordWebhook: false, encryptionAvailable: true },
      game: {
        executablePath: '',
        extraArgs: '',
        presets: [],
        activePresetId: null,
        autoLogin: true,
        email: '',
        characterName: opts.characterName ?? '',
        autoRestartOnCrash: false,
        maxAutoRestarts: 2,
        detectPatches: true,
        autoEnterCharacter: false,
        savedCharacterNames: opts.saved ?? [],
      },
    },
    secrets: { gamePassword: false, discordWebhook: false, encryptionAvailable: true },
    gameStatus: { state: 'stopped' },
    gameInstall: { found: false, source: 'none', warnings: [], candidates: [] },
    mods: null,
    trade: {},
    bridge: opts.bridge ?? null,
    events: {},
    builds: {},
    notifications: [],
    updateStatus: {},
  } as unknown as BootstrapPayload;
  useAppStore.setState({ toasts: [] });
  useAppStore.getState().bootstrap(payload, 'demo');
}

function installRpc(): Harness {
  const gamePatches: Array<Partial<GameConfig>> = [];
  invokeImpl = async (channel, arg) => {
    if (channel === 'game:sessions') return [];
    if (channel === 'game:validateArgs') return { ok: true, warnings: [], normalized: '' };
    if (channel === 'config:update') {
      const patch = (arg as { game?: Partial<GameConfig> }).game;
      if (!patch) throw new Error('unexpected config patch');
      gamePatches.push(patch);
      if (failNextUpdate) {
        const err = failNextUpdate;
        failNextUpdate = null;
        throw err;
      }
      const prev = useAppStore.getState().config as AppConfig;
      const next: AppConfig = { ...prev, game: { ...prev.game, ...patch } };
      return next;
    }
    throw new Error(`unexpected rpc: ${channel}`);
  };
  return { gamePatches };
}

const savedChars = () => useAppStore.getState().config?.game.savedCharacterNames ?? [];
const charName = () => useAppStore.getState().config?.game.characterName ?? '';

beforeEach(() => {
  invokeSpy.mockClear();
  failNextUpdate = null;
});

afterEach(() => cleanup());

describe('AutoLoginCard: character suggestions and saved characters', () => {
  it('offers saved names first then the connected bridge roster, and shows the empty hint', () => {
    installRpc();
    bootstrapStore({
      saved: ['Mira Sternenlied', 'Kael Schattenklinge'],
      bridge: bridgeSnapshot(['Kael Schattenklinge', 'Bruna Funkenhut', 'Mira Sternenlied'], 'Mira Sternenlied'),
    });
    const { container, getByText } = render(<GameView />);

    const options = Array.from(container.querySelectorAll('#game-character-suggestions option')).map((o) => (o as HTMLOptionElement).value);
    expect(options).toEqual(['Mira Sternenlied', 'Kael Schattenklinge', 'Bruna Funkenhut']);
    const input = container.querySelector<HTMLInputElement>('#game-character')!;
    expect(input.getAttribute('list')).toBe('game-character-suggestions');
    expect(getByText(tDe('game.login.characterHintEmpty'))).not.toBeNull();
    // Saved chips are listed with use + remove buttons.
    expect(getByText(tDe('game.login.savedTitle'))).not.toBeNull();
    expect(container.querySelectorAll('.game-saved-chip')).toHaveLength(2);
    // Roster names are suggestions only, not auto-saved chips.
    expect(Array.from(container.querySelectorAll('.game-saved-use')).map((b) => b.textContent)).toEqual([
      'Mira Sternenlied',
      'Kael Schattenklinge',
    ]);
  });

  it('ignores bridge roster suggestions while the bridge is offline/absent', () => {
    installRpc();
    bootstrapStore({
      saved: ['Mira Sternenlied'],
      bridge: { ...bridgeSnapshot(['Bruna Funkenhut'], null), status: { ...bridgeSnapshot([], null).status, state: 'unavailable', capabilities: [] } },
    });
    const { container } = render(<GameView />);
    const options = Array.from(container.querySelectorAll('#game-character-suggestions option')).map((o) => (o as HTMLOptionElement).value);
    expect(options).toEqual(['Mira Sternenlied']);
  });

  it('choosing a roster suggestion commits the name and appends it to savedCharacterNames', async () => {
    const rpc = installRpc();
    bootstrapStore({
      saved: ['Mira Sternenlied'],
      bridge: bridgeSnapshot(['Bruna Funkenhut'], 'Bruna Funkenhut'),
    });
    const { container, getByText } = render(<GameView />);
    const input = container.querySelector<HTMLInputElement>('#game-character')!;

    fireEvent.change(input, { target: { value: 'Bruna Funkenhut' } });
    await waitFor(() => expect(charName()).toBe('Bruna Funkenhut'));
    expect(rpc.gamePatches).toEqual([{ characterName: 'Bruna Funkenhut', savedCharacterNames: ['Mira Sternenlied', 'Bruna Funkenhut'] }]);
    expect(savedChars()).toEqual(['Mira Sternenlied', 'Bruna Funkenhut']);
    await waitFor(() => expect(container.querySelectorAll('.game-saved-chip')).toHaveLength(2));
    expect(getByText(tDe('game.login.characterHintChosen'))).not.toBeNull();
    // Store round-trip keeps the chosen chip highlighted.
    expect(container.querySelector('.game-saved-chip.is-active')?.textContent).toContain('Bruna Funkenhut');
  });

  it('selecting an already saved name only updates characterName (no duplicate, no saved patch)', async () => {
    const rpc = installRpc();
    bootstrapStore({
      saved: ['Mira Sternenlied', 'Kael Schattenklinge'],
      characterName: 'Mira Sternenlied',
      bridge: bridgeSnapshot([], null),
    });
    const { container } = render(<GameView />);
    const useButtons = container.querySelectorAll<HTMLButtonElement>('.game-saved-use');
    fireEvent.click(useButtons[1]);
    await waitFor(() => expect(charName()).toBe('Kael Schattenklinge'));
    expect(rpc.gamePatches).toEqual([{ characterName: 'Kael Schattenklinge' }]);
    expect(savedChars()).toEqual(['Mira Sternenlied', 'Kael Schattenklinge']);
    expect(container.querySelector<HTMLInputElement>('#game-character')!.value).toBe('Kael Schattenklinge');
  });

  it('removing a saved chip updates only savedCharacterNames (case-insensitive)', async () => {
    const rpc = installRpc();
    bootstrapStore({ saved: ['Mira Sternenlied', 'Kael Schattenklinge'], characterName: 'Mira Sternenlied' });
    const { getByRole, container } = render(<GameView />);
    fireEvent.click(getByRole('button', { name: tDe('game.login.savedRemove').replace('{name}', 'Mira Sternenlied') }));
    await waitFor(() => expect(savedChars()).toEqual(['Kael Schattenklinge']));
    expect(rpc.gamePatches).toEqual([{ savedCharacterNames: ['Kael Schattenklinge'] }]);
    // characterName stays untouched; chips update.
    expect(charName()).toBe('Mira Sternenlied');
    await waitFor(() => expect(container.querySelectorAll('.game-saved-chip')).toHaveLength(1));
  });

  it('commits free text on blur and saves it; names longer than 32 chars are only used for login', async () => {
    const rpc = installRpc();
    bootstrapStore({ saved: [] });
    const { container } = render(<GameView />);
    const input = container.querySelector<HTMLInputElement>('#game-character')!;

    fireEvent.change(input, { target: { value: '  Neue Heldin  ' } });
    fireEvent.blur(input);
    await waitFor(() => expect(savedChars()).toEqual(['Neue Heldin']));
    expect(charName()).toBe('Neue Heldin');
    expect(rpc.gamePatches[0]).toEqual({ characterName: 'Neue Heldin', savedCharacterNames: ['Neue Heldin'] });

    const longName = 'X'.repeat(40);
    fireEvent.change(input, { target: { value: longName } });
    fireEvent.blur(input);
    await waitFor(() => expect(charName()).toBe(longName));
    expect(rpc.gamePatches[1]).toEqual({ characterName: longName });
    expect(savedChars()).toEqual(['Neue Heldin']);
  });

  it('does not save a new name when 20 characters are already saved and shows a warning toast', async () => {
    const rpc = installRpc();
    const full = Array.from({ length: 20 }, (_, i) => `Held ${i + 1}`);
    bootstrapStore({ saved: full });
    const { container } = render(<GameView />);
    const input = container.querySelector<HTMLInputElement>('#game-character')!;
    fireEvent.change(input, { target: { value: 'Einundzwanzig' } });
    fireEvent.blur(input);
    await waitFor(() => expect(charName()).toBe('Einundzwanzig'));
    expect(rpc.gamePatches).toEqual([{ characterName: 'Einundzwanzig' }]);
    expect(savedChars()).toEqual(full);
    expect(useAppStore.getState().toasts.some((toast) => toast.kind === 'warning' && toast.title === tDe('game.login.savedLimit'))).toBe(true);
  });

  it('surfaces config:update failures (e.g. invalid savedCharacterNames) as an error toast', async () => {
    installRpc();
    failNextUpdate = new Error('Invalid config: game.savedCharacterNames[0] must be at most 32 characters');
    bootstrapStore({ saved: [] });
    const { container } = render(<GameView />);
    const input = container.querySelector<HTMLInputElement>('#game-character')!;
    fireEvent.change(input, { target: { value: 'Mira' } });
    fireEvent.blur(input);
    await waitFor(() => {
      const toasts = useAppStore.getState().toasts;
      expect(toasts.some((toast) => toast.kind === 'error' && /Invalid config: game\.savedCharacterNames/.test(toast.message ?? ''))).toBe(true);
    });
    expect(charName()).toBe('');
    expect(savedChars()).toEqual([]);
  });
});
