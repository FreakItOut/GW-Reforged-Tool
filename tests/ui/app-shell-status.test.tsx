// @vitest-environment jsdom
/**
 * Accessibility: status is never conveyed by color alone.
 * - StatusFooter dots carry a semantic `data-shape` per state (online = filled circle + check,
 *   activity = ring for starting/stopping/scanning/connecting, warning = triangle + !, error = octagon + ×,
 *   idle = hollow circle) in expanded rows AND the collapsed rail.
 * - Existing tone-* classes, labels, aria-labels and the status-dot-wrap contract stay intact.
 * - Status clusters are grouped (role="group"); HUD status dots get matching shapes; CSS defines
 *   distinct silhouettes keyed by data-shape.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { AppConfig, BootstrapPayload, BridgeSnapshot, ChannelState, GameState, GwBridge, TradeState } from '@shared/contracts';
import { createEmptyBridgeSnapshot } from '@renderer/lib/live';
import { apiStatusShape, gameStatusShape, tradeStatusShape } from '@renderer/lib/status';
import { useAppStore } from '@renderer/store';
// @ts-expect-error node builtin (tsconfig.web has no @types/node); runtime is Node inside vitest
import { readFileSync } from 'node:fs';

const shellCss = readFileSync('src/renderer/src/styles/shell.css', 'utf8') as string;
const hudCss = readFileSync('src/renderer/src/styles/hud.css', 'utf8') as string;

const fakeBridge: GwBridge = {
  invoke: (async (channel: string) => {
    throw new Error(`unexpected rpc: ${channel}`);
  }) as unknown as GwBridge['invoke'],
  on: (() => () => undefined) as unknown as GwBridge['on'],
};
window.gw = fakeBridge;

const { AppShell } = await import('@renderer/components/AppShell');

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

function tradeState(kamadan: ChannelState, ascalon: ChannelState): TradeState {
  const ch = (channel: 'kamadan' | 'ascalon', state: ChannelState) => ({ channel, state, lastMessageAt: null, connectedAt: null, error: null });
  return {
    status: { channels: { kamadan: ch('kamadan', kamadan), ascalon: ch('ascalon', ascalon) }, updatedAt: '2026-12-29T10:00:00.000Z' },
    messages: [],
    quotes: { updatedAt: '2026-12-29T10:00:00.000Z', entries: [], source: 'none' },
    alertHits: [],
    historyCount: 0,
  };
}

interface ShellOpts {
  gameState?: GameState;
  bridgeState?: BridgeSnapshot['status']['state'];
  apiMode?: 'bridge' | 'off';
  bridgeEnabled?: boolean;
  trade?: TradeState | null;
  collapsed?: boolean;
}

function bootstrapShell(opts: ShellOpts = {}) {
  const gameState = opts.gameState ?? 'stopped';
  const bridgeState = opts.bridgeState ?? 'unavailable';
  const bridge = bridgeSnap(bridgeState, bridgeState === 'connected' ? 'http://127.0.0.1:5181' : null);
  const payload = {
    info: { version: '1.0.0' },
    paths: {},
    config: {
      locale: 'de',
      theme: { mode: 'dark', accent: 'gold', density: 'comfortable' },
      window: { sidebarCollapsed: opts.collapsed ?? false, lastView: 'dashboard', onboardingDone: true },
      notifications: { desktop: true, sound: true, quietHoursEnabled: false, quietFrom: '22:00', quietTo: '08:00' },
      events: { notifyOnStart: true },
      api: {
        mode: opts.apiMode ?? 'bridge',
        bridge: { enabled: opts.bridgeEnabled ?? true, injectOnLaunch: true, pollIntervalMs: 1000, entityRange: 1500, maxEntities: 200 },
      },
    },
    secrets: { gamePassword: false, discordWebhook: false, encryptionAvailable: true },
    gameStatus: {
      state: gameState,
      pid: gameState === 'stopped' ? null : 1234,
      executablePath: null,
      startedAt: gameState === 'running' ? '2026-12-29T09:58:00.000Z' : null,
      external: false,
      characterName: null,
      autoRestarts: 0,
    },
    gameInstall: { found: false, source: 'none', warnings: [], candidates: [] },
    mods: {},
    trade: opts.trade === undefined ? tradeState('disabled', 'disabled') : opts.trade,
    bridge,
    events: {},
    builds: {},
    notifications: [],
    updateStatus: {},
  } as unknown as BootstrapPayload;
  useAppStore.setState({ toasts: [], activeView: 'dashboard', paletteOpen: false, notifOpen: false });
  useAppStore.getState().bootstrap(payload, 'demo');
}

function renderShell() {
  return render(
    <AppShell>
      <div>content</div>
    </AppShell>,
  );
}

interface DotView {
  wrap: Element;
  dot: Element;
  wrapClass: string;
  shape: string | null;
  rowLabel: string;
  rowValue: string;
}

function expandedRows(container: HTMLElement): DotView[] {
  return Array.from(container.querySelectorAll('.status-cluster .status-row')).map((row) => ({
    wrap: row.querySelector('.status-dot-wrap')!,
    dot: row.querySelector('.status-dot')!,
    wrapClass: row.querySelector('.status-dot-wrap')!.getAttribute('class') ?? '',
    shape: row.querySelector('.status-dot')!.getAttribute('data-shape'),
    rowLabel: row.querySelector('.status-row-label')?.textContent ?? '',
    rowValue: row.querySelector('.status-row-value')?.textContent ?? '',
  }));
}

beforeEach(() => {
  useAppStore.setState({ config: null });
});

afterEach(() => cleanup());

describe('status shape helpers', () => {
  it('maps game states to distinct shapes', () => {
    expect(gameStatusShape('running')).toBe('online');
    expect(gameStatusShape('starting')).toBe('activity');
    expect(gameStatusShape('stopping')).toBe('activity');
    expect(gameStatusShape('stopped')).toBe('idle');
  });

  it('maps trade aggregates to distinct shapes', () => {
    expect(tradeStatusShape('connected')).toBe('online');
    expect(tradeStatusShape('partial')).toBe('warning');
    expect(tradeStatusShape('connecting')).toBe('activity');
    expect(tradeStatusShape('error')).toBe('error');
    expect(tradeStatusShape('disabled')).toBe('idle');
  });

  it('maps own-API states to distinct shapes', () => {
    expect(apiStatusShape('online')).toBe('online');
    expect(apiStatusShape('scanning')).toBe('activity');
    expect(apiStatusShape('error')).toBe('error');
    expect(apiStatusShape('offline')).toBe('idle');
    expect(apiStatusShape('disabled')).toBe('idle');
  });

  it('CSS defines distinct silhouettes per data-shape plus tone fallbacks and HUD shapes', () => {
    for (const shape of ['online', 'activity', 'warning', 'error', 'idle']) {
      expect(shellCss, `shell.css data-shape=${shape}`).toContain(`[data-shape='${shape}']`);
    }
    expect(shellCss).toContain('clip-path: polygon('); // triangle + octagon silhouettes
    expect(shellCss).toMatch(/\[data-shape='online'\][^{]*::before/); // check mark
    expect(shellCss).toMatch(/\[data-shape='error'\][^{]*::before/); // cross
    expect(shellCss).toContain('.tone-neutral .status-dot');
    expect(shellCss).toContain('.is-pulsing .status-dot');

    expect(hudCss).toContain(".hud-api-dot[data-shape='online']");
    expect(hudCss).toContain(".hud-api-dot[data-shape='idle']");
    expect(hudCss).toMatch(/hud-api-dot\[data-shape='online'\][^{]*::before/);
    expect(hudCss).toContain('border: 1.8px solid');
  });
});

describe('StatusFooter shapes, tones and labels', () => {
  it('all online: filled-check shape on all three rows, tone-success kept, labels/aria intact, group role', () => {
    bootstrapShell({ gameState: 'running', bridgeState: 'connected', trade: tradeState('connected', 'connected') });
    const { container } = renderShell();
    const cluster = container.querySelector('.status-cluster')!;
    expect(cluster.getAttribute('role')).toBe('group');
    expect(cluster.getAttribute('aria-label')).toBe('Live-Status');
    const rows = expandedRows(container);
    expect(rows).toHaveLength(3);

    // Game row: running → online check + pulse, existing tone-success wrapper class.
    expect(rows[0].shape).toBe('online');
    expect(rows[0].wrapClass).toContain('tone-success');
    expect(rows[0].wrapClass).toContain('is-pulsing');
    expect(rows[0].rowLabel).toBe('Spiel läuft');
    expect(rows[0].wrap.querySelector('.status-dot')).toBe(rows[0].dot);

    // API row: connected → online check.
    expect(rows[1].shape).toBe('online');
    expect(rows[1].wrapClass).toContain('tone-success');
    expect(rows[1].wrapClass).not.toContain('is-pulsing');
    expect(rows[1].rowLabel).toBe('Eigene API');
    expect(rows[1].rowValue).toBe('Online');

    // Trade row: connected → online check.
    expect(rows[2].shape).toBe('online');
    expect(rows[2].wrapClass).toContain('tone-success');
    expect(rows[2].rowValue).toBe('Online');
    // Dots are decorative for assistive tech; text labels carry the meaning.
    for (const r of rows) expect(r.dot.getAttribute('aria-hidden')).toBe('true');
  });

  it('stopped/offline/disabled: hollow-circle shape (idle) with tone-neutral wrappers and text labels', () => {
    bootstrapShell({ gameState: 'stopped', bridgeState: 'unavailable', trade: tradeState('disabled', 'disabled') });
    renderShell();
    const rows = expandedRows(document.body);
    expect(rows.map((r) => r.shape)).toEqual(['idle', 'idle', 'idle']);
    for (const r of rows) expect(r.wrapClass).toContain('tone-neutral');
    expect(rows[0].wrapClass).not.toContain('is-pulsing');
    expect(rows[0].rowValue).toBe('Bereit');
    expect(rows[1].rowValue).toBe('Offline');
    expect(rows[2].rowValue).toBe('Offline');
  });

  it('starting game: ring shape (activity) + pulse on a warning-tone row', () => {
    bootstrapShell({ gameState: 'starting' });
    renderShell();
    const game = expandedRows(document.body)[0];
    expect(game.shape).toBe('activity');
    expect(game.wrapClass).toContain('tone-warning');
    expect(game.wrapClass).toContain('is-pulsing');
    expect(game.rowValue).toBe('Startet …');
  });

  it('stopping game: ring shape (activity) + pulse', () => {
    bootstrapShell({ gameState: 'stopping' });
    renderShell();
    const game = expandedRows(document.body)[0];
    expect(game.shape).toBe('activity');
    expect(game.wrapClass).toContain('tone-warning');
    expect(game.wrapClass).toContain('is-pulsing');
    expect(game.rowValue).toBe('Wird beendet …');
  });

  it('scanning bridge: activity ring + pulse and warning tone; error bridge: octagon error shape + danger tone', () => {
    bootstrapShell({ bridgeState: 'scanning' });
    const first = renderShell();
    let api = expandedRows(first.container)[1];
    expect(api.shape).toBe('activity');
    expect(api.wrapClass).toContain('tone-warning');
    expect(api.wrapClass).toContain('is-pulsing');
    expect(api.rowValue).toBe('Suche …');
    first.unmount();

    bootstrapShell({ bridgeState: 'error' });
    const second = renderShell();
    api = expandedRows(second.container)[1];
    expect(api.shape).toBe('error');
    expect(api.wrapClass).toContain('tone-danger');
    expect(api.wrapClass).not.toContain('is-pulsing');
    expect(api.rowValue).toBe('Fehler');
    // Non-color cue: the dot itself carries the error shape, not just a red tone.
    expect(api.dot.getAttribute('data-shape')).toBe('error');
  });

  it('bridge disabled by toggle or mode off → idle hollow shape with neutral tone and "Deaktiviert"', () => {
    bootstrapShell({ bridgeState: 'connected', bridgeEnabled: false });
    const first = renderShell();
    let api = expandedRows(first.container)[1];
    expect(api.shape).toBe('idle');
    expect(api.wrapClass).toContain('tone-neutral');
    expect(api.rowValue).toBe('Deaktiviert');
    first.unmount();

    bootstrapShell({ bridgeState: 'connected', apiMode: 'off' });
    const second = renderShell();
    api = expandedRows(second.container)[1];
    expect(api.shape).toBe('idle');
    expect(api.wrapClass).toContain('tone-neutral');
    expect(api.rowValue).toBe('Deaktiviert');
    expect(api.rowLabel).toBe('Live-API');
  });

  it('trade states: connecting = ring (pulses), partial = triangle warning, error = octagon error', () => {
    bootstrapShell({ trade: tradeState('connecting', 'disabled') });
    const a = renderShell();
    let trade = expandedRows(a.container)[2];
    expect(trade.shape).toBe('activity');
    expect(trade.wrapClass).toContain('tone-warning');
    expect(trade.wrapClass).toContain('is-pulsing');
    a.unmount();

    bootstrapShell({ trade: tradeState('connected', 'disabled') });
    const b = renderShell();
    trade = expandedRows(b.container)[2];
    expect(trade.shape).toBe('warning');
    expect(trade.wrapClass).toContain('tone-warning');
    expect(trade.wrapClass).not.toContain('is-pulsing');
    expect(trade.rowValue).toBe('Verbindet …');
    b.unmount();

    bootstrapShell({ trade: tradeState('error', 'disabled') });
    const c = renderShell();
    trade = expandedRows(c.container)[2];
    expect(trade.shape).toBe('error');
    expect(trade.wrapClass).toContain('tone-danger');
    expect(trade.rowValue).toBe('Offline');
  });

  it('collapsed rail keeps aria-labels and shows shaped dots on each status button', () => {
    bootstrapShell({ collapsed: true, gameState: 'starting', bridgeState: 'connected', trade: tradeState('error', 'disabled') });
    const { container } = renderShell();
    const rail = container.querySelector('.status-cluster-rail')!;
    expect(rail.getAttribute('role')).toBe('group');
    expect(rail.getAttribute('aria-label')).toBe('Live-Status');
    const buttons = Array.from(rail.querySelectorAll('.status-dot-btn'));
    expect(buttons).toHaveLength(3);
    expect(buttons.map((b) => b.querySelector('.status-dot')?.getAttribute('data-shape'))).toEqual(['activity', 'online', 'error']);
    expect(buttons[0].getAttribute('aria-label')).toBe('Spiel: Startet …');
    expect(buttons[0].getAttribute('class')).toContain('tone-warning');
    expect(buttons[0].getAttribute('class')).toContain('is-pulsing');
    expect(buttons[1].getAttribute('aria-label')).toBe('ReforgedBridge Online');
    expect(buttons[1].getAttribute('class')).toContain('tone-success');
    expect(buttons[2].getAttribute('aria-label')).toBe('Handel: Handel offline');
    expect(buttons[2].getAttribute('class')).toContain('tone-danger');
    // Existing rail structure stays intact: language select, status rail, settings and collapse buttons remain.
    expect(container.querySelector('select[data-testid="sidebar-language"]')).not.toBeNull();
    expect(rail.nextElementSibling?.className).toContain('nav-separator');
    expect(container.querySelector('.sidebar-bottom-nav .nav-collapse')).not.toBeNull();
    // Sanity: config type used in test helper is assignable.
    const cfg = useAppStore.getState().config as AppConfig;
    expect(cfg.window.sidebarCollapsed).toBe(true);
  });
});
