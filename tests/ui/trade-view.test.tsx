// @vitest-environment jsdom
/**
 * TradeView v1.0.0:
 * - virtualized live feed (1200 loaded messages): only a small window is in the DOM, scrolling moves it,
 *   search/filter resets the scroll position
 * - QuotesTab price alarms: bell action per quote row (prominent for watchlist rows), inline form with
 *   direction/price/actions, config:update { trade: { quoteAlerts } }, validation + duplicate handling,
 *   alert list with toggle/delete and condition text
 * - AlertsTab: "contains" pattern field suggests item names via <datalist> (quotes + watchlist + catalogue),
 *   regex mode keeps the textarea, preview shows match count + sample, price-alert hits card renders
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import type {
  AppConfig,
  BootstrapPayload,
  GwBridge,
  TradeAlert,
  TradeMessage,
  TradeQuoteAlert,
  TradeQuoteAlertEvent,
  TradeState,
} from '@shared/contracts';
import traderItemsJson from '@shared/data/trader-items.json';
import { translate } from '@renderer/i18n';
import { useAppStore } from '@renderer/store';

const tDe = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('de', key, vars);

type InvokeImpl = (channel: string, arg: unknown) => Promise<unknown>;
let invokeImpl: InvokeImpl;
const invokeSpy = vi.fn((channel: string, ...args: unknown[]) => invokeImpl(channel, args[0]));

const fakeBridge: GwBridge = {
  invoke: invokeSpy as unknown as GwBridge['invoke'],
  on: (() => () => undefined) as unknown as GwBridge['on'],
};
window.gw = fakeBridge;

const { TradeView } = await import('@renderer/views/TradeView');

const traderNames = traderItemsJson as Record<string, string>;
const ECTO_KEY = Object.keys(traderNames).find((k) => traderNames[k] === 'Glob of Ectoplasm') ?? '0b03a2';

function makeMessages(count: number): TradeMessage[] {
  const base = 1_800_000_000_000;
  return Array.from({ length: count }, (_, i) => ({
    id: `m-${i}`,
    channel: i % 2 === 0 ? 'kamadan' : 'ascalon',
    sender: `Händler ${i}`,
    message: `WTS Item ${i} 5k`,
    timestamp: base - i * 1000,
  }));
}

function tradeState(over: Partial<TradeState> = {}): TradeState {
  return {
    status: {
      channels: {
        kamadan: { channel: 'kamadan', state: 'connected', lastMessageAt: null, connectedAt: null, error: null },
        ascalon: { channel: 'ascalon', state: 'connected', lastMessageAt: null, connectedAt: null, error: null },
      },
      updatedAt: '2026-12-28T12:00:00.000Z',
    },
    messages: [],
    quotes: {
      updatedAt: '2026-12-28T12:00:00.000Z',
      source: 'live',
      error: null,
      entries: [
        { key: ECTO_KEY, name: 'Glob of Ectoplasm', group: 'material', buy: 4900, sell: 5000, updatedAt: Date.now() - 5000 },
        { key: 'rune-minor-vigor', name: 'Rune of Minor Vigor', group: 'rune', buy: 1000, sell: 1200, updatedAt: Date.now() - 5000 },
      ],
    },
    alertHits: [],
    historyCount: 0,
    ...over,
  };
}

interface StoreOpts {
  trade?: TradeState;
  quoteWatchlist?: string[];
  quoteAlerts?: TradeQuoteAlert[];
  alerts?: TradeAlert[];
  messages?: TradeMessage[];
}

function bootstrapStore(opts: StoreOpts = {}) {
  const messages = opts.messages ?? [];
  const trade = opts.trade ?? tradeState({ messages, historyCount: messages.length });
  const payload = {
    info: { version: '1.0.0' },
    paths: {},
    config: {
      locale: 'de',
      window: { lastView: 'trade' },
      notifications: { desktop: true, sound: true, quietHoursEnabled: false, quietFrom: '22:00', quietTo: '08:00' },
      discord: { enabled: false, hasWebhook: false },
      trade: {
        autoConnect: true,
        kamadan: true,
        ascalon: true,
        historyLimit: 5000,
        traderRefreshSeconds: 30,
        alerts: opts.alerts ?? [],
        quoteWatchlist: opts.quoteWatchlist ?? [],
        quoteAlerts: opts.quoteAlerts ?? [],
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
  patches: Array<{ trade?: Partial<AppConfig['trade']> }>;
}

function installRpc(): Harness {
  const patches: Array<{ trade?: Partial<AppConfig['trade']> }> = [];
  invokeImpl = async (channel, arg) => {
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
  return { patches };
}

const toasts = () => useAppStore.getState().toasts;

beforeEach(() => {
  invokeSpy.mockClear();
});

afterEach(() => cleanup());

/* ───────────────────────────── Virtualized feed ───────────────────────────── */

describe('TradeView virtualized feed', () => {
  it('renders only a small window of the 1200 loaded messages and moves it on scroll', async () => {
    installRpc();
    const messages = makeMessages(1200);
    bootstrapStore({ messages, trade: tradeState({ messages, historyCount: 1200 }) });
    const { container, getByText } = render(<TradeView />);

    const rows = () => Array.from(container.querySelectorAll<HTMLElement>('[data-trade-row]'));
    const list = container.querySelector<HTMLElement>('.trade-virtual')!;
    expect(list).not.toBeNull();
    expect(rows().length).toBeLessThan(30);
    expect(rows()[0].getAttribute('data-trade-row')).toBe('0');
    expect(rows()[0].textContent).toContain('Händler 0');
    expect(rows()[rows().length - 1].getAttribute('data-trade-row')).toBe('11');
    expect(getByText(/1200 von 1200 Nachrichten/)).not.toBeNull();
    // Bottom spacer reserves the remaining rows: 1200 × 120px total scroll height.
    const spacers = list.querySelectorAll<HTMLElement>('.trade-virtual-spacer');
    expect(spacers).toHaveLength(1);
    expect(spacers[0].style.height).toBe(`${(1200 - 12) * 120}px`);
    // No "load older" button: history is complete.
    expect(within(list).queryByRole('button', { name: tDe('trade.feed.loadOlder') })).toBeNull();

    // Scroll down to row 100 → window is 94..111 (visible rows 100..105 + 6 overscan each side).
    list.scrollTop = 100 * 120;
    fireEvent.scroll(list);
    await waitFor(() => expect(rows()[0].getAttribute('data-trade-row')).toBe('94'));
    expect(rows()[rows().length - 1].getAttribute('data-trade-row')).toBe('111');
    expect(rows()[6].textContent).toContain('Händler 100');
    expect(list.querySelector<HTMLElement>('.trade-virtual-spacer')!.style.height).toBe(`${94 * 120}px`);
  });

  it('resets the scroll window to the newest message when the search changes and renders the single match', async () => {
    installRpc();
    const messages = makeMessages(400);
    bootstrapStore({ messages, trade: tradeState({ messages, historyCount: 400 }) });
    const { container, getByPlaceholderText, getByText } = render(<TradeView />);
    const list = container.querySelector<HTMLElement>('.trade-virtual')!;
    list.scrollTop = 60 * 120;
    fireEvent.scroll(list);
    expect(container.querySelector<HTMLElement>('[data-trade-row]')?.getAttribute('data-trade-row')).toBe('54');

    fireEvent.change(getByPlaceholderText(tDe('trade.feed.searchPlaceholder')), { target: { value: 'Item 42 5k' } });
    await waitFor(() => expect(container.querySelectorAll('[data-trade-row]')).toHaveLength(1));
    expect(container.querySelector<HTMLElement>('[data-trade-row]')?.getAttribute('data-trade-row')).toBe('0');
    expect(container.querySelector('[data-trade-row]')?.textContent).toContain('Händler 42');
    expect(getByText(/1 von 1 Nachrichten/)).not.toBeNull();
    expect(getByText(new RegExp(tDe('trade.feed.filteredFrom', { total: 400 }).replace(/[()]/g, '\\$&')))).not.toBeNull();
    expect(list.scrollTop).toBe(0);
  });

  it('shows the empty state when no message matches the filters', () => {
    installRpc();
    const messages = makeMessages(5);
    bootstrapStore({ messages, trade: tradeState({ messages, historyCount: 5 }) });
    const { container, getByPlaceholderText, getByText } = render(<TradeView />);
    fireEvent.change(getByPlaceholderText(tDe('trade.feed.searchPlaceholder')), { target: { value: 'zzz-no-match' } });
    expect(container.querySelector('[data-trade-row]')).toBeNull();
    expect(getByText(tDe('trade.feed.noMatchTitle'))).not.toBeNull();
  });
});

/* ───────────────────────────── Quote price alarms ───────────────────────────── */

describe('QuotesTab price alerts', () => {
  const quotesTrade = () => tradeState();

  function openQuotesTab(container: HTMLElement) {
    fireEvent.click(within(container).getByRole('tab', { name: new RegExp(tDe('trade.tab.quotes')) }));
  }

  it('creates a price alert from the inline bell form via config:update and shows it in the alert list', async () => {
    const rpc = installRpc();
    bootstrapStore({ trade: quotesTrade(), quoteWatchlist: [ECTO_KEY], quoteAlerts: [] });
    const { container, getByRole } = render(<TradeView />);
    openQuotesTab(container);

    // Empty state + prominent (watchlist) bell button on the pinned row.
    expect(container.textContent).toContain(tDe('trade.quoteAlerts.emptyTitle'));
    const bell = getByRole('button', { name: tDe('trade.quoteAlerts.openFor', { name: 'Glob of Ectoplasm' }) });
    expect(bell.className).toContain('is-pinned');
    const runeBell = getByRole('button', { name: tDe('trade.quoteAlerts.openFor', { name: 'Rune of Minor Vigor' }) });
    expect(runeBell.className).not.toContain('is-pinned');
    expect(container.querySelectorAll('.quote-alarm-btn')).toHaveLength(2);

    fireEvent.click(bell);
    const form = getByRole('group', { name: tDe('trade.quoteAlerts.formTitle', { name: 'Glob of Ectoplasm' }) });
    const save = within(form).getByRole('button', { name: tDe('trade.quoteAlerts.save') }) as HTMLButtonElement;
    expect(save.disabled).toBe(true); // empty price
    const priceInput = within(form).getByLabelText(tDe('trade.quoteAlerts.priceLabel')) as HTMLInputElement;
    // Desktop + sound are checked by default, Discord is disabled without a webhook.
    expect((within(form).getByLabelText(tDe('trade.quoteAlerts.actionDesktop')) as HTMLInputElement).checked).toBe(true);
    expect((within(form).getByLabelText(tDe('trade.quoteAlerts.actionSound')) as HTMLInputElement).checked).toBe(true);
    expect((within(form).getByLabelText(tDe('trade.quoteAlerts.actionDiscord')) as HTMLInputElement).disabled).toBe(true);

    // Invalid threshold is rejected client-side with inline error + warning toast.
    fireEvent.change(priceInput, { target: { value: '0' } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(rpc.patches).toHaveLength(0);
    expect(within(form).getByRole('alert').textContent).toContain(tDe('trade.quoteAlerts.errPrice'));
    expect(toasts().some((x) => x.kind === 'warning' && x.title === tDe('trade.quoteAlerts.saveFailed'))).toBe(true);

    useAppStore.setState({ toasts: [] });
    fireEvent.change(priceInput, { target: { value: '6000' } });
    fireEvent.click(save);

    await waitFor(() => expect(rpc.patches).toHaveLength(1));
    const patch = rpc.patches[0];
    expect(Object.keys(patch)).toEqual(['trade']);
    expect(Object.keys(patch.trade ?? {})).toEqual(['quoteAlerts']);
    const alerts = patch.trade?.quoteAlerts ?? [];
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      id: expect.stringMatching(/^qa-/),
      key: ECTO_KEY,
      name: 'Glob of Ectoplasm',
      enabled: true,
      direction: 'above',
      price: 6000,
      actions: { desktop: true, sound: true, discord: false },
    });
    expect(Number.isNaN(Date.parse(alerts[0].createdAt))).toBe(false);
    expect(useAppStore.getState().config?.trade.quoteAlerts).toEqual(alerts);
    expect(toasts().some((x) => x.kind === 'success' && x.title === tDe('trade.quoteAlerts.created'))).toBe(true);

    // Form closes, alert is listed with condition text and toggle, bell now marked as has-alert.
    await waitFor(() => expect(container.querySelector('.quote-alarm-form')).toBeNull());
    const list = container.querySelector('.quote-alert-list')!;
    expect(list).not.toBeNull();
    expect(list.textContent).toContain('Glob of Ectoplasm');
    expect(list.textContent).toContain(tDe('trade.quoteAlerts.condAbove', { price: '6.000' }));
    expect(list.textContent).toContain('ab 6.000 g');
    const toggle = within(list as HTMLElement).getByRole('switch', { name: tDe('trade.quoteAlerts.toggleLabel', { name: 'Glob of Ectoplasm' }) });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(container.querySelector('.quote-alarm-btn.has-alert')).not.toBeNull();
  });

  it('supports "below" alerts, duplicate rejection, enable toggle and delete', async () => {
    const rpc = installRpc();
    const existing: TradeQuoteAlert = {
      id: 'qa-existing',
      key: ECTO_KEY,
      name: 'Glob of Ectoplasm',
      enabled: true,
      direction: 'above',
      price: 6000,
      actions: { desktop: true, sound: false, discord: false },
      createdAt: '2026-12-27T10:00:00.000Z',
    };
    bootstrapStore({ trade: quotesTrade(), quoteWatchlist: [], quoteAlerts: [existing] });
    const { container, getByRole } = render(<TradeView />);
    openQuotesTab(container);

    // Existing alert row + toggle off.
    const list = container.querySelector('.quote-alert-list') as HTMLElement;
    expect(list.textContent).toContain(tDe('trade.quoteAlerts.condAbove', { price: '6.000' }));
    fireEvent.click(within(list).getByRole('switch', { name: tDe('trade.quoteAlerts.toggleLabel', { name: 'Glob of Ectoplasm' }) }));
    await waitFor(() => expect(rpc.patches).toHaveLength(1));
    expect(rpc.patches[0]).toEqual({ trade: { quoteAlerts: [{ ...existing, enabled: false }] } });
    await waitFor(() => expect(within(list).getByRole('switch').getAttribute('aria-checked')).toBe('false'));

    // Duplicate (same key + direction + price) is rejected before any RPC.
    fireEvent.click(getByRole('button', { name: tDe('trade.quoteAlerts.openFor', { name: 'Glob of Ectoplasm' }) }));
    let form = getByRole('group', { name: tDe('trade.quoteAlerts.formTitle', { name: 'Glob of Ectoplasm' }) });
    fireEvent.change(within(form).getByLabelText(tDe('trade.quoteAlerts.priceLabel')), { target: { value: '6000' } });
    fireEvent.click(within(form).getByRole('button', { name: tDe('trade.quoteAlerts.save') }));
    expect(within(form).getByRole('alert').textContent).toContain(tDe('trade.quoteAlerts.errDuplicate'));
    expect(rpc.patches).toHaveLength(1);
    // Close the form via the header cancel icon.
    fireEvent.click(within(form).getAllByRole('button', { name: tDe('trade.quoteAlerts.cancel') })[0]);
    expect(container.querySelector('.quote-alarm-form')).toBeNull();

    // New "below" alert on the other item.
    fireEvent.click(getByRole('button', { name: tDe('trade.quoteAlerts.openFor', { name: 'Rune of Minor Vigor' }) }));
    form = getByRole('group', { name: tDe('trade.quoteAlerts.formTitle', { name: 'Rune of Minor Vigor' }) });
    fireEvent.click(within(form).getByRole('button', { name: tDe('trade.quoteAlerts.dirBelow') }));
    fireEvent.change(within(form).getByLabelText(tDe('trade.quoteAlerts.priceLabel')), { target: { value: '50' } });
    fireEvent.click(within(form).getByLabelText(tDe('trade.quoteAlerts.actionSound'))); // sound off
    fireEvent.click(within(form).getByRole('button', { name: tDe('trade.quoteAlerts.save') }));
    await waitFor(() => expect(rpc.patches).toHaveLength(2));
    const added = rpc.patches[1].trade?.quoteAlerts ?? [];
    expect(added).toHaveLength(2);
    expect(added[0]).toEqual({ ...existing, enabled: false });
    expect(added[1]).toMatchObject({
      key: 'rune-minor-vigor',
      name: 'Rune of Minor Vigor',
      enabled: true,
      direction: 'below',
      price: 50,
      actions: { desktop: true, sound: false, discord: false },
    });
    await waitFor(() => expect(container.querySelector('.quote-alert-list')?.textContent).toContain('unter 50 g'));

    // Delete the existing alert → remaining list contains only the new alert.
    useAppStore.setState({ toasts: [] });
    fireEvent.click(getByRole('button', { name: tDe('trade.quoteAlerts.delete', { name: 'Glob of Ectoplasm' }) }));
    await waitFor(() => expect(rpc.patches).toHaveLength(3));
    expect(rpc.patches[2].trade?.quoteAlerts).toHaveLength(1);
    expect(rpc.patches[2].trade?.quoteAlerts?.[0].key).toBe('rune-minor-vigor');
    expect(toasts().some((x) => x.kind === 'success' && x.title === tDe('trade.quoteAlerts.deleted'))).toBe(true);
    await waitFor(() => expect(container.querySelectorAll('.quote-alert-row')).toHaveLength(1));
  });
});

/* ───────────────────────────── Alerts tab: autocomplete, test preview, hits ───────────────────────────── */

describe('AlertsTab suggestions, rule preview and price-alert hits', () => {
  const messages: TradeMessage[] = [
    { id: 'a', channel: 'kamadan', sender: 'Buyer', message: 'WTB Ectos 5k each', timestamp: 1_800_000_000_000 },
    { id: 'b', channel: 'kamadan', sender: 'Seller', message: 'WTS Chaos Axe 15k', timestamp: 1_799_999_999_000 },
  ];

  it('suggests item names in the contains pattern field, keeps the textarea for regex and shows count + sample', () => {
    installRpc();
    const watchOnlyKey = Object.keys(traderNames).find((k) => traderNames[k] === 'Obsidian Shard') ?? '';
    const watchOnlyName = traderNames[watchOnlyKey];
    bootstrapStore({
      messages,
      trade: tradeState({ messages, historyCount: messages.length, quotes: { ...tradeState().quotes, entries: [] } }),
      quoteWatchlist: [watchOnlyKey],
    });
    const { container, getByRole, getAllByRole } = render(<TradeView />);
    fireEvent.click(getByRole('tab', { name: new RegExp(tDe('trade.tab.alerts')) }));

    fireEvent.click(getAllByRole('button', { name: tDe('trade.alerts.new') })[0]);
    const pattern = container.querySelector<HTMLInputElement>('#alert-pattern')!;
    expect(pattern.tagName).toBe('INPUT');
    expect(pattern.getAttribute('list')).toBe('alert-pattern-items');
    const options = Array.from(container.querySelectorAll('#alert-pattern-items option')).map((o) => (o as HTMLOptionElement).value);
    // Catalogue + quotes + watchlist entries (deduped).
    expect(options).toContain('Glob of Ectoplasm');
    expect(options).toContain('Obsidian Shard');
    expect(options).toContain(watchOnlyName);
    expect(options.length).toBeGreaterThan(50);
    expect(new Set(options.map((o) => o.toLowerCase())).size).toBe(options.length);

    // Rule test preview: count + sample of the first matching message.
    fireEvent.change(pattern, { target: { value: 'ecto' } });
    const preview = container.querySelector('.alert-preview')!;
    expect(preview.textContent).toContain(tDe('trade.alerts.previewMatches', { count: 1, total: 2 }));
    expect(preview.textContent).toContain(tDe('trade.alerts.previewSample', { sample: 'Buyer: WTB Ectos 5k each' }));
    expect(container.querySelector('.alert-preview-sample')?.getAttribute('title')).toBe('Buyer: WTB Ectos 5k each');

    // No match → no sample, "no matches" text only.
    fireEvent.change(pattern, { target: { value: 'zzz' } });
    expect(container.querySelector('.alert-preview')?.textContent).toContain(tDe('trade.alerts.previewNoMatches', { total: 2 }));
    expect(container.querySelector('.alert-preview-sample')).toBeNull();

    // Regex mode keeps the textarea and removes the datalist.
    fireEvent.click(getByRole('button', { name: tDe('trade.alerts.modeRegex') }));
    expect(container.querySelector('#alert-pattern')?.tagName).toBe('TEXTAREA');
    expect(container.querySelector('#alert-pattern-items')).toBeNull();
  });

  it('shows recent price-alert hits (newest first) in the Alerts tab with condition and price', () => {
    installRpc();
    bootstrapStore({ messages, trade: tradeState({ messages, historyCount: messages.length }) });
    const hit: TradeQuoteAlertEvent = {
      alert: {
        id: 'qa-1',
        key: ECTO_KEY,
        name: 'Glob of Ectoplasm',
        enabled: true,
        direction: 'above',
        price: 5000,
        actions: { desktop: true, sound: true, discord: false },
        createdAt: '2026-12-28T11:00:00.000Z',
      },
      entry: { key: ECTO_KEY, name: 'Glob of Ectoplasm', group: 'material', buy: 5000, sell: 5100, updatedAt: 1_800_000_000_000 },
      price: 5100,
      at: '2026-12-28T12:00:00.000Z',
    };
    useAppStore.getState().receiveQuoteAlert(hit);

    const { container, getByRole } = render(<TradeView />);
    fireEvent.click(getByRole('tab', { name: new RegExp(tDe('trade.tab.alerts')) }));

    const card = container.querySelector('.quote-hits-card')!;
    expect(card).not.toBeNull();
    expect(card.textContent).toContain(tDe('trade.quoteAlerts.hitsTitle'));
    expect(card.textContent).toContain(tDe('trade.quoteAlerts.hitsSub', { count: 1 }));
    expect(card.textContent).toContain('Glob of Ectoplasm');
    expect(card.textContent).toContain(tDe('trade.quoteAlerts.condAbove', { price: '5.000' }));
    expect(card.textContent).toContain(tDe('trade.quoteAlerts.hitPrice', { price: '5.100' }));
    expect(card.textContent).toContain('Kurs: 5.100 g');
  });
});
