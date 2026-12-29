// @vitest-environment jsdom
/**
 * Frontend Batch 2b — Trade view:
 * - 7-day trend: `trade:priceHistory` { keys, days: 7 } for watched quote keys (bounded, or visible
 *   rows when nothing is watched), inline SVG sparkline `[data-testid="quote-sparkline"][data-key]`,
 *   min/max/median/delta% stats + current spread, subtle "Noch keine Verlaufsdaten" otherwise,
 *   silent error tolerance (no error toast)
 * - CSV export button `[data-testid="trade-export-csv"]`: success toast with path/rows/skipped,
 *   cancel silent, error toast with localized message + raw text
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import type {
  AppConfig,
  BootstrapPayload,
  GwBridge,
  TradePriceHistory,
  TradePriceHistoryRequest,
  TradeState,
} from '@shared/contracts';
import { translate } from '@renderer/i18n';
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

const { TradeView } = await import('@renderer/views/TradeView');

const ECTO_KEY = '0b03a2';
const RUNE_KEY = 'rune-minor-vigor';

function quoteEntry(key: string, name: string, buy: number | null, sell: number | null) {
  return { key, name, group: 'material' as const, buy, sell, updatedAt: 1_800_000_000_000 };
}

function tradeState(over: Partial<TradeState> = {}): TradeState {
  return {
    status: {
      channels: {
        kamadan: { channel: 'kamadan', state: 'connected', lastMessageAt: null, connectedAt: null, error: null },
        ascalon: { channel: 'ascalon', state: 'connected', lastMessageAt: null, connectedAt: null, error: null },
      },
      updatedAt: '2026-12-29T12:00:00.000Z',
    },
    messages: [],
    quotes: {
      updatedAt: '2026-12-29T12:00:00.000Z',
      source: 'live',
      error: null,
      entries: [quoteEntry(ECTO_KEY, 'Glob of Ectoplasm', 4900, 5000), quoteEntry(RUNE_KEY, 'Rune of Minor Vigor', 1000, 1200)],
    },
    alertHits: [],
    historyCount: 0,
    ...over,
  };
}

function bootstrapStore(opts: { trade?: TradeState; quoteWatchlist?: string[] } = {}) {
  const trade = opts.trade ?? tradeState();
  const payload = {
    info: { version: '1.0.0' },
    paths: {},
    config: {
      locale: 'de',
      theme: { mode: 'dark', accent: 'gold', density: 'comfortable', fontScale: 1 },
      window: { lastView: 'trade' },
      notifications: { desktop: true, sound: true, quietHoursEnabled: false, quietFrom: '22:00', quietTo: '08:00' },
      discord: { enabled: false, hasWebhook: false },
      trade: {
        autoConnect: true,
        kamadan: true,
        ascalon: true,
        historyLimit: 5000,
        traderRefreshSeconds: 30,
        alerts: [],
        quoteWatchlist: opts.quoteWatchlist ?? [],
        quoteAlerts: [],
      },
      events: { enabled: true, notifyOnStart: true, notifyMinutesBefore: 15 },
    },
    secrets: { gamePassword: false, discordWebhook: false, encryptionAvailable: true },
    gameStatus: { state: 'stopped' },
    gameInstall: { found: false, source: 'none', warnings: [], candidates: [] },
    mods: {},
    trade,
    bridge: null,
    events: {},
    builds: {},
    notifications: [],
    updateStatus: {},
  } as unknown as BootstrapPayload;
  useAppStore.setState({ toasts: [], tradePaused: false, tradeBuffer: [], quoteAlertHits: [] });
  useAppStore.getState().bootstrap(payload, 'demo');
}

interface Harness {
  historyCalls: Array<TradePriceHistoryRequest | undefined>;
  setHistoryImpl: (impl: (req: TradePriceHistoryRequest | undefined) => Promise<TradePriceHistory>) => void;
  exportCalls: () => number;
  setExportImpl: (impl: () => Promise<unknown>) => void;
  patches: Array<{ trade?: Partial<AppConfig['trade']> }>;
}

function history(series: TradePriceHistory['series'], days = 7): TradePriceHistory {
  return { generatedAt: 1_800_000_100_000, days, series };
}

function installRpc(): Harness {
  const historyCalls: Array<TradePriceHistoryRequest | undefined> = [];
  let historyImpl: (req: TradePriceHistoryRequest | undefined) => Promise<TradePriceHistory> = async () => history({});
  let exportCount = 0;
  let exportImpl: () => Promise<unknown> = async () => ({ canceled: true });
  const patches: Array<{ trade?: Partial<AppConfig['trade']> }> = [];
  invokeImpl = async (channel, arg) => {
    if (channel === 'trade:priceHistory') {
      historyCalls.push(arg as TradePriceHistoryRequest | undefined);
      return historyImpl(arg as TradePriceHistoryRequest | undefined);
    }
    if (channel === 'trade:exportCsv') {
      exportCount += 1;
      return exportImpl();
    }
    if (channel === 'config:update') {
      const patch = arg as { trade?: Partial<AppConfig['trade']> };
      patches.push(patch);
      const prev = useAppStore.getState().config as AppConfig;
      const next: AppConfig = { ...prev, trade: { ...prev.trade, ...(patch.trade ?? {}) } };
      useAppStore.getState().setConfig(next);
      return next;
    }
    throw new Error(`unexpected rpc: ${channel}`);
  };
  return {
    historyCalls,
    setHistoryImpl: (impl) => {
      historyImpl = impl;
    },
    exportCalls: () => exportCount,
    setExportImpl: (impl) => {
      exportImpl = impl;
    },
    patches,
  };
}

const toasts = () => useAppStore.getState().toasts;

function openQuotesTab(container: HTMLElement) {
  fireEvent.click(within(container).getByRole('tab', { name: new RegExp(tDe('trade.tab.quotes')) }));
}

beforeEach(() => {
  invokeSpy.mockClear();
});

afterEach(() => cleanup());

/* ───────────────────────────── 7-day trend ───────────────────────────── */

describe('TradeView → Quotes: 7-day trend sparklines and stats', () => {
  it('loads trade:priceHistory for watched keys and renders sparkline + min/max/median/delta + spread', async () => {
    const rpc = installRpc();
    const series = {
      [ECTO_KEY]: [
        { t: 1_800_000_000_000, price: 4200 },
        { t: 1_800_100_000_000, price: 5000 },
        { t: 1_800_200_000_000, price: 5600 },
      ],
    };
    rpc.setHistoryImpl(async () => history(series));
    bootstrapStore({ quoteWatchlist: [ECTO_KEY] });
    const { container } = render(<TradeView />);
    openQuotesTab(container);

    await waitFor(() => expect(rpc.historyCalls).toHaveLength(1));
    expect(rpc.historyCalls[0]).toEqual({ keys: [ECTO_KEY], days: 7 });

    await waitFor(() => expect(container.querySelectorAll('[data-testid="quote-sparkline"]')).toHaveLength(1));
    const spark = container.querySelector<HTMLElement>('[data-testid="quote-sparkline"]')!;
    expect(spark.getAttribute('data-key')).toBe(ECTO_KEY);
    expect(spark.getAttribute('role')).toBe('img');
    expect(spark.getAttribute('aria-label')).toBe('Preisverlauf der letzten 7 Tage für Glob of Ectoplasm');
    expect(spark.getAttribute('title')).toBe('3 Messpunkte · Min 4.2k · Max 5.6k');

    // Inline SVG path (no new deps) exists with a polyline path and a closing area path.
    const svg = spark.querySelector('svg')!;
    expect(svg).not.toBeNull();
    expect(svg.querySelector('.quote-sparkline-line')?.getAttribute('d')).toMatch(/^M[\d.]+ [\d.]+ L/);
    expect(svg.querySelector('.quote-sparkline-area')?.getAttribute('d')).toMatch(/Z$/);

    // Stats row: min / max / median / delta % first→last / current spread (sell − buy).
    const trend = container.querySelector<HTMLElement>('[data-testid="quote-trend"]')!;
    expect(trend.getAttribute('data-key')).toBe(ECTO_KEY);
    expect(trend.classList.contains('is-pinned')).toBe(true);
    const stats = trend.querySelector('.quote-trend-stats')!;
    const text = stats.textContent ?? '';
    expect(text).toContain('Min');
    expect(text).toContain('Max');
    expect(text).toContain('Median');
    expect(text).toContain('Δ 7 T.');
    expect(text).toContain('Spanne');
    expect(text).toContain('4.2k');
    expect(text).toContain('5.6k');
    expect(text).toContain('5k');
    expect(text).toContain('+33,3 %');
    expect(text).toContain('+100g');
    const delta = trend.querySelector('.quote-trend-delta')!;
    expect(delta.classList.contains('is-positive')).toBe(true);
    // Only watched rows get a trend row when a watchlist exists (the unwatched rune row has none).
    expect(container.querySelectorAll('[data-testid="quote-trend"]')).toHaveLength(1);
    expect(container.querySelector('[data-testid="quote-trend"][data-key="rune-minor-vigor"]')).toBeNull();

    // English i18n parity for the new texts.
    expect(tEn('trade.trend.noHistory')).toBe('No history yet');
    expect(tEn('trade.trend.sparklineLabel', { name: 'Glob of Ectoplasm' })).toBe('7-day price trend for Glob of Ectoplasm');
    expect(tEn('trade.trend.delta')).toBe('Δ 7d');
    expect(tEn('trade.trend.spread')).toBe('Spread');
  });

  it('shows the subtle "Noch keine Verlaufsdaten" text when the watched item has fewer than 2 points', async () => {
    const rpc = installRpc();
    rpc.setHistoryImpl(async () => history({ [ECTO_KEY]: [{ t: 1, price: 5000 }] }));
    bootstrapStore({ quoteWatchlist: [ECTO_KEY] });
    const { container } = render(<TradeView />);
    openQuotesTab(container);

    await waitFor(() => expect(rpc.historyCalls).toHaveLength(1));
    await waitFor(() => expect(container.querySelector('[data-testid="quote-trend"]')).not.toBeNull());
    const trend = container.querySelector<HTMLElement>('[data-testid="quote-trend"]')!;
    expect(trend.getAttribute('data-key')).toBe(ECTO_KEY);
    expect(trend.textContent).toContain('Noch keine Verlaufsdaten');
    expect(container.querySelector('[data-testid="quote-sparkline"]')).toBeNull();
    expect(toasts().filter((x) => x.kind === 'error')).toHaveLength(0);
  });

  it('tolerates history failures silently (no error toast, no crash)', async () => {
    const rpc = installRpc();
    rpc.setHistoryImpl(async () => {
      throw new Error('history store offline');
    });
    bootstrapStore({ quoteWatchlist: [ECTO_KEY] });
    const { container } = render(<TradeView />);
    openQuotesTab(container);

    await waitFor(() => expect(rpc.historyCalls).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(container.querySelector('[data-testid="quote-sparkline"]')).toBeNull();
    expect(container.querySelector('[data-testid="quote-trend"]')?.textContent).toContain('Noch keine Verlaufsdaten');
    expect(toasts()).toEqual([]);
  });

  it('without a watchlist fetches visible keys (max 50) and shows sparklines for visible rows with history', async () => {
    const rpc = installRpc();
    const entries = Array.from({ length: 55 }, (_, i) => {
      const n = String(i).padStart(2, '0');
      return quoteEntry(`k${n}`, `Item ${n}`, 100, 110);
    });
    const series = {
      k00: [
        { t: 1, price: 100 },
        { t: 2, price: 120 },
      ],
      k01: [
        { t: 1, price: 200 },
        { t: 2, price: 180 },
      ],
    };
    rpc.setHistoryImpl(async () => history(series));
    bootstrapStore({ trade: tradeState({ quotes: { updatedAt: '2026-12-29T12:00:00.000Z', source: 'live', error: null, entries } }) });
    const { container } = render(<TradeView />);
    openQuotesTab(container);

    await waitFor(() => expect(rpc.historyCalls).toHaveLength(1));
    const req = rpc.historyCalls[0]!;
    expect(req.days).toBe(7);
    expect(req.keys).toHaveLength(50);
    expect(req.keys?.[0]).toBe('k00');
    expect(req.keys).toContain('k49');
    expect(req.keys).not.toContain('k50');

    await waitFor(() => expect(container.querySelectorAll('[data-testid="quote-sparkline"]')).toHaveLength(2));
    const keys = Array.from(container.querySelectorAll('[data-testid="quote-sparkline"]')).map((el) => el.getAttribute('data-key'));
    expect(keys.sort()).toEqual(['k00', 'k01']);
    // Falling series gets the negative delta tone and no spread issue (both sides present → +10g).
    const row1 = container.querySelector<HTMLElement>('[data-testid="quote-trend"][data-key="k01"]')!;
    expect(row1.querySelector('.quote-trend-delta')?.classList.contains('is-negative')).toBe(true);
    expect(row1.textContent).toContain('-10,0 %');
  });
});

/* ───────────────────────────── CSV export ───────────────────────────── */

describe('TradeView feed: CSV export', () => {
  it('exports via trade:exportCsv and shows a success toast with path, row count and skipped count', async () => {
    const rpc = installRpc();
    const path = 'C:\\Users\\Demo\\Documents\\gw-reforged-trade-history-2026-12-29.csv';
    rpc.setExportImpl(async () => ({ canceled: false, path, rows: 3, skipped: 1 }));
    bootstrapStore();
    const { container, getByTestId } = render(<TradeView />);
    const button = getByTestId('trade-export-csv');
    expect(button.textContent).toContain('CSV exportieren');
    expect(button.textContent).toBe(tDe('trade.feed.exportCsv'));
    expect(tEn('trade.feed.exportCsv')).toBe('Export CSV');

    fireEvent.click(button);
    await waitFor(() => expect(rpc.exportCalls()).toBe(1));
    await waitFor(() => expect(toasts().some((x) => x.kind === 'success' && x.title === 'CSV exportiert')).toBe(true));
    const toast = toasts().find((x) => x.title === 'CSV exportiert')!;
    expect(toast.message).toContain(path);
    expect(toast.message).toContain('3 Zeilen');
    expect(toast.message).toContain('1 fehlerhafte Zeilen übersprungen');
    expect(container.querySelector('[data-testid="trade-export-csv"]')).not.toBeNull();

    // Without skipped lines no skipped hint is appended.
    useAppStore.setState({ toasts: [] });
    rpc.setExportImpl(async () => ({ canceled: false, path, rows: 0, skipped: 0 }));
    fireEvent.click(button);
    await waitFor(() => expect(rpc.exportCalls()).toBe(2));
    await waitFor(() => expect(toasts()).toHaveLength(1));
    expect(toasts()[0].message).toContain('0 Zeilen');
    expect(toasts()[0].message).not.toContain('übersprungen');

    // English title parity.
    expect(tEn('trade.csv.exported')).toBe('CSV exported');
    expect(tEn('trade.csv.rows', { rows: 3 })).toBe('3 rows');
    expect(tEn('trade.csv.skipped', { count: 1 })).toBe('1 corrupt lines skipped');
  });

  it('stays silent when the save dialog is canceled', async () => {
    const rpc = installRpc();
    rpc.setExportImpl(async () => ({ canceled: true }));
    bootstrapStore();
    const { getByTestId } = render(<TradeView />);
    fireEvent.click(getByTestId('trade-export-csv'));
    await waitFor(() => expect(rpc.exportCalls()).toBe(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(toasts()).toEqual([]);
  });

  it('shows an error toast on failure: known backend messages are localized (raw kept), unknown stay raw', async () => {
    const rpc = installRpc();
    rpc.setExportImpl(async () => {
      throw new Error('Could not open save dialog: boom');
    });
    bootstrapStore();
    const { getByTestId } = render(<TradeView />);
    const button = getByTestId('trade-export-csv');

    fireEvent.click(button);
    await waitFor(() => expect(toasts().some((x) => x.kind === 'error' && x.title === 'CSV-Export fehlgeschlagen')).toBe(true));
    const err = toasts().find((x) => x.kind === 'error')!;
    expect(err.message).toContain('Der Speichern-Dialog konnte nicht geöffnet werden.');
    expect(err.message).toContain('(Could not open save dialog: boom)');
    expect(tEn('trade.csv.failed')).toBe('CSV export failed');

    useAppStore.setState({ toasts: [] });
    rpc.setExportImpl(async () => {
      throw new Error('unexpected disk gremlin');
    });
    fireEvent.click(button);
    await waitFor(() => expect(rpc.exportCalls()).toBe(2));
    await waitFor(() => expect(toasts()).toHaveLength(1));
    expect(toasts()[0].title).toBe('CSV-Export fehlgeschlagen');
    expect(toasts()[0].message).toBe('unexpected disk gremlin');
  });
});
