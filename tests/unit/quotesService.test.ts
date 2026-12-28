import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig, TradeQuoteAlert, TradeQuoteAlertEvent, TraderQuotesSnapshot } from '@shared/contracts';
import { createDefaultConfig } from '../../src/main/services/configValidation';
import type { NotifyInput } from '../../src/main/services/notificationService';
import { QuotesService, parseTraderQuotes, quoteAlertCondition, quoteAlertPrice } from '../../src/main/services/quotesService';
import { captureEmit, fakeLogger, fixedClock, makeTempDir, removeTempDir } from './helpers';

let dir: string;

beforeEach(() => {
  dir = makeTempDir('gwrt-quotes-');
});

afterEach(() => {
  vi.useRealTimers();
  removeTempDir(dir);
});

const NAMES: Record<string, string> = {
  keyRune: 'Rune of Minor Vigor',
  keyDye: 'Vial of Dye [Red]',
  keyDyeWord: 'Black Dye',
  keyMat: 'Bolt of Cloth',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function samplePayload(): unknown {
  return {
    buy: {
      keyMat: { t: 1798121868, p: 600, m: 'keyMat' },
      keyRune: { t: 1798121800, p: 5000, m: 'keyRune' },
      onlyBuy: { t: 1798121000, p: 1234, m: 'onlyBuy' },
    },
    sell: {
      keyMat: { t: 1798121900, p: 750, m: 'keyMat' },
      keyRune: { t: 1798121700, p: 5250, m: 'keyRune' },
      keyDye: { t: 1798121111, p: 2500, m: 'keyDye' },
    },
  };
}

describe('parseTraderQuotes', () => {
  it('merges buy/sell by key, converts t seconds → ms, keeps unknown keys, sorts by name', () => {
    const parsed = parseTraderQuotes(samplePayload(), NAMES);
    expect(parsed).not.toBeNull();
    const entries = parsed!.entries;
    // UpdatedAt: max of buy/sell t per key, in milliseconds.
    const byKey = Object.fromEntries(entries.map((e) => [e.key, e]));
    expect(byKey.keyMat).toEqual({ key: 'keyMat', name: 'Bolt of Cloth', group: 'material', buy: 600, sell: 750, updatedAt: 1798121900 * 1000 });
    expect(byKey.keyRune).toEqual({ key: 'keyRune', name: 'Rune of Minor Vigor', group: 'rune', buy: 5000, sell: 5250, updatedAt: 1798121800 * 1000 });
    expect(byKey.keyDye).toEqual({ key: 'keyDye', name: 'Vial of Dye [Red]', group: 'dye', buy: null, sell: 2500, updatedAt: 1798121111 * 1000 });
    expect(byKey.onlyBuy).toEqual({ key: 'onlyBuy', name: 'onlyBuy', group: 'other', buy: 1234, sell: null, updatedAt: 1798121000 * 1000 });
    // Snapshot timestamp = max t across all records (seconds → ms).
    expect(parsed!.updatedAtMs).toBe(1798121900 * 1000);
    // Sorted by display name.
    const names = entries.map((e) => e.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'en')));
  });

  it('classifies groups: Rune → rune, Dye/Vial → dye, mapped others → material, unknown → other', () => {
    const parsed = parseTraderQuotes(
      {
        buy: {
          a: { t: 1, p: 1 },
          b: { t: 1, p: 1 },
          c: { t: 1, p: 1 },
          d: { t: 1, p: 1 },
          e: { t: 1, p: 1 },
        },
      },
      { a: 'Rune of Attunement', b: 'Vial of Dye [Blue]', c: 'Black Dye', d: 'Bolt of Damask' },
    );
    const groups = Object.fromEntries(parsed!.entries.map((e) => [e.key, e.group]));
    expect(groups).toEqual({ a: 'rune', b: 'dye', c: 'dye', d: 'material', e: 'other' });
    expect(parsed!.entries.find((e) => e.key === 'e')?.name).toBe('e');
  });

  it('resolves bundled item names (230 keys) and handles missing sides', () => {
    const parsed = parseTraderQuotes({
      buy: { '08038225300423': { t: 100, p: 4000, m: 'ignored' } },
      sell: { '0a009224d00201': { t: 200, p: 1500, m: 'ignored' } },
    });
    expect(parsed!.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: '08038225300423', name: 'Rune of Attunement', group: 'rune', buy: 4000, sell: null, updatedAt: 100_000 }),
        expect.objectContaining({ key: '0a009224d00201', name: 'Vial of Dye [Blue]', group: 'dye', buy: null, sell: 1500, updatedAt: 200_000 }),
      ]),
    );
  });

  it('returns null when updatedAtMs has no usable t and tolerates missing buy/sell maps', () => {
    const parsed = parseTraderQuotes({ sell: { x: { p: 10 } } }, {});
    expect(parsed).not.toBeNull();
    expect(parsed!.updatedAtMs).toBeNull();
    expect(parsed!.entries).toEqual([{ key: 'x', name: 'x', group: 'other', buy: null, sell: 10, updatedAt: null }]);
    expect(parseTraderQuotes({}, {})).toBeNull();
    expect(parseTraderQuotes(null)).toBeNull();
    expect(parseTraderQuotes({ buy: [], sell: 'nope' })).toBeNull();
    expect(parseTraderQuotes('garbage')).toBeNull();
  });
});

interface HarnessOptions {
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  traderRefreshSeconds?: number;
  nowIso?: string;
  timeoutMs?: number;
  presetCache?: { updatedAt: string; entries: unknown[] };
  quoteAlerts?: TradeQuoteAlert[];
  discordEnabled?: boolean;
  webhook?: string | null;
  discordMinIntervalMs?: number;
}

function harness(options: HarnessOptions = {}) {
  const config: AppConfig = createDefaultConfig();
  config.trade.traderRefreshSeconds = options.traderRefreshSeconds ?? 30;
  config.trade.quoteAlerts = options.quoteAlerts ?? [];
  config.discord.enabled = options.discordEnabled ?? false;
  const log = fakeLogger();
  const { events, emit } = captureEmit();
  const clock = fixedClock(options.nowIso ?? '2026-12-24T12:00:00.000Z');
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const posts: Array<{ url: string; body: string }> = [];
  const notifyCalls: NotifyInput[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    if ((init?.method ?? 'GET').toUpperCase() === 'POST') {
      posts.push({ url, body: typeof init?.body === 'string' ? init.body : '' });
      return new Response(null, { status: 204 });
    }
    if (options.fetchImpl) return options.fetchImpl(url, init);
    return jsonResponse(samplePayload());
  }) as unknown as typeof fetch;
  if (options.presetCache) {
    writeFileSync(join(dir, 'trader-quotes-cache.json'), JSON.stringify(options.presetCache), 'utf8');
  }
  const service = new QuotesService({
    userDataPath: dir,
    getConfig: () => config,
    emit,
    logger: log,
    fetchFn,
    now: clock.now,
    traderItems: NAMES,
    timeoutMs: options.timeoutMs,
    notificationService: { notify: (input) => notifyCalls.push(input) },
    getDiscordWebhook: () => options.webhook ?? null,
    discordMinIntervalMs: options.discordMinIntervalMs ?? 0,
  });
  service.init();
  return {
    service,
    config,
    clock,
    calls,
    posts,
    notifyCalls,
    events,
    log,
    quotesEvents(): TraderQuotesSnapshot[] {
      return events.filter((e) => e.event === 'trade:quotes').map((e) => e.payload as TraderQuotesSnapshot);
    },
    alertEvents(): TradeQuoteAlertEvent[] {
      return events.filter((e) => e.event === 'trade:quoteAlert').map((e) => e.payload as TradeQuoteAlertEvent);
    },
  };
}

function quoteAlert(overrides: Partial<TradeQuoteAlert> = {}): TradeQuoteAlert {
  return {
    id: 'qa-1',
    key: 'keyRune',
    name: '',
    enabled: true,
    direction: 'above',
    price: 5000,
    actions: { desktop: false, sound: false, discord: false },
    createdAt: '2026-12-24T00:00:00.000Z',
    ...overrides,
  };
}

/** Payload with a configurable sell price for the `keyRune` item (sell-only override). */
function runePayload(sellPrice: number | null, buyPrice: number | null = 4000): unknown {
  const payload: { buy: Record<string, unknown>; sell: Record<string, unknown> } = { buy: {}, sell: {} };
  if (buyPrice !== null) payload.buy.keyRune = { t: 1798121800, p: buyPrice, m: 'keyRune' };
  if (sellPrice !== null) payload.sell.keyRune = { t: 1798121800, p: sellPrice, m: 'keyRune' };
  return payload;
}

describe('QuotesService – cache & refresh', () => {
  it('loads the cached snapshot during init (bootstrap) and tolerates corrupt caches', () => {
    const h = harness({
      presetCache: {
        updatedAt: '2026-12-24T11:00:00.000Z',
        entries: [{ key: 'k', name: 'Cached Item', group: 'material', buy: 10, sell: 20, updatedAt: 1000 }],
      },
    });
    const snap = h.service.getSnapshot();
    expect(snap.source).toBe('cache');
    expect(snap.updatedAt).toBe('2026-12-24T11:00:00.000Z');
    expect(snap.entries).toHaveLength(1);
    expect(snap.entries[0]).toMatchObject({ key: 'k', name: 'Cached Item', buy: 10, sell: 20 });
    expect(snap.error).toBeNull();

    writeFileSync(join(dir, 'trader-quotes-cache.json'), '{ broken', 'utf8');
    const h2 = harness();
    const empty = h2.service.getSnapshot();
    expect(empty.source).toBe('none');
    expect(empty.entries).toEqual([]);
  });

  it('refresh() fetches trader_quotes, emits, writes the cache and only rewrites when content changed', async () => {
    const h = harness();
    const snapshot = await h.service.refresh();
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].url).toBe('https://kamadan.gwtoolbox.com/trader_quotes');
    expect(h.calls[0].headers['User-Agent']).toBe('GW-Reforged-Tool/1.0');
    expect(snapshot.source).toBe('live');
    expect(snapshot.error).toBeNull();
    expect(snapshot.updatedAt).toBe(new Date(1798121900 * 1000).toISOString());
    expect(snapshot.entries).toHaveLength(4);
    expect(h.quotesEvents()).toHaveLength(1);
    expect(h.quotesEvents()[0]).toEqual(snapshot);

    const cachePath = join(dir, 'trader-quotes-cache.json');
    expect(existsSync(cachePath)).toBe(true);
    const cache1 = JSON.parse(readFileSync(cachePath, 'utf8')) as { updatedAt: string; entries: unknown[] };
    expect(cache1.updatedAt).toBe(snapshot.updatedAt);
    expect(cache1.entries).toHaveLength(4);

    // Same live response again (updatedAt & entries unchanged) → cache file is not rewritten.
    writeFileSync(cachePath, JSON.stringify({ sentinel: true }), 'utf8');
    const second = await h.service.refresh();
    expect(second.updatedAt).toBe(snapshot.updatedAt);
    expect(JSON.parse(readFileSync(cachePath, 'utf8'))).toEqual({ sentinel: true });
  });

  it('keeps the last cache + error on failure and never throws', async () => {
    let mode: 'ok' | 'http' | 'network' | 'invalid' = 'ok';
    const h = harness({
      fetchImpl: async () => {
        if (mode === 'ok') return jsonResponse(samplePayload());
        if (mode === 'http') return new Response('nope', { status: 503 });
        if (mode === 'network') throw new TypeError('fetch failed');
        return jsonResponse({ unexpected: true });
      },
    });
    const live = await h.service.refresh();
    expect(live.source).toBe('live');

    mode = 'http';
    const failedHttp = await h.service.refresh();
    expect(failedHttp.source).toBe('cache');
    expect(failedHttp.entries).toHaveLength(4);
    expect(failedHttp.updatedAt).toBe(live.updatedAt);
    expect(failedHttp.error).toContain('HTTP 503');

    mode = 'network';
    const failedNet = await h.service.refresh();
    expect(failedNet.error).toContain('fetch failed');
    expect(failedNet.entries).toHaveLength(4);

    mode = 'invalid';
    const failedInvalid = await h.service.refresh();
    expect(failedInvalid.error).toContain('Unexpected trader quotes payload');
    expect(failedInvalid.source).toBe('cache');
    expect(h.quotesEvents().length).toBe(4);
  });

  it('reports an empty none-source snapshot with error when the first refresh fails', async () => {
    const h = harness({
      fetchImpl: async () => new Response('down', { status: 500 }),
      nowIso: '2026-12-24T12:00:00.000Z',
    });
    const snap = await h.service.refresh();
    expect(snap).toMatchObject({ source: 'none', entries: [], error: 'HTTP 500', updatedAt: '2026-12-24T12:00:00.000Z' });
    expect(existsSync(join(dir, 'trader-quotes-cache.json'))).toBe(false);
  });

  it('times out requests via AbortSignal', async () => {
    const h = harness({
      timeoutMs: 20,
      fetchImpl: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    });
    const snap = await h.service.refresh();
    expect(snap.error).toBe('Trader quotes request timed out');
    expect(snap.entries).toEqual([]);
  });

  it('returns clones so callers cannot mutate the cached snapshot', async () => {
    const h = harness();
    await h.service.refresh();
    const snapshot = h.service.getSnapshot();
    snapshot.entries[0].buy = 999999;
    snapshot.entries.length = 0;
    const again = h.service.getSnapshot();
    expect(again.entries).toHaveLength(4);
    expect(again.entries[0].buy).not.toBe(999999);
  });

  it('is single-flight for concurrent refresh calls', async () => {
    let resolveFetch!: (res: Response) => void;
    let calls = 0;
    const h = harness({
      fetchImpl: () => {
        calls += 1;
        return new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        });
      },
    });
    const p1 = h.service.refresh();
    const p2 = h.service.refresh();
    expect(calls).toBe(1);
    resolveFetch(jsonResponse(samplePayload()));
    const [a, b] = await Promise.all([p1, p2]);
    expect(a).toEqual(b);
    expect(a.source).toBe('live');
  });
});

describe('QuotesService – timers & backoff', () => {
  it('start() refreshes immediately and schedules periodic refreshes from config', async () => {
    vi.useFakeTimers();
    const h = harness({ traderRefreshSeconds: 30 });
    h.service.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.calls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(29_999);
    expect(h.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.calls).toHaveLength(2);

    // Changing the interval applies to the next scheduled tick.
    h.config.trade.traderRefreshSeconds = 60;
    h.service.onConfigChanged();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(h.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.calls).toHaveLength(3);
    h.service.dispose();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.calls).toHaveLength(3);
  });

  it('clamps the configured interval to 10..3600 seconds', async () => {
    vi.useFakeTimers();
    const h = harness({ traderRefreshSeconds: 1 }); // clamped to 10 s
    h.service.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(h.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.calls).toHaveLength(2);
    h.service.dispose();
  });

  it('backs off on consecutive failures: 30 → 60 → 120 s (capped) and resets on success', async () => {
    vi.useFakeTimers();
    let fail = true;
    const h = harness({
      traderRefreshSeconds: 10,
      fetchImpl: async () => {
        if (fail) return new Response('down', { status: 503 });
        return jsonResponse(samplePayload());
      },
    });
    h.service.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.calls).toHaveLength(1); // failure 1 → next in 30 s (not 10 s)

    await vi.advanceTimersByTimeAsync(29_999);
    expect(h.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.calls).toHaveLength(2); // failure 2 → next in 60 s

    await vi.advanceTimersByTimeAsync(59_999);
    expect(h.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.calls).toHaveLength(3); // failure 3 → next in 120 s

    await vi.advanceTimersByTimeAsync(119_999);
    expect(h.calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.calls).toHaveLength(4); // failure 4 → still capped at 120 s

    await vi.advanceTimersByTimeAsync(119_999);
    expect(h.calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.calls).toHaveLength(5);

    // Recovery: success resets backoff → next refresh uses the configured 10 s interval.
    fail = false;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.calls).toHaveLength(6);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.calls).toHaveLength(7);
    h.service.dispose();
  });

  it('explicit refresh() contacts the API even while a backoff timer is pending and reschedules', async () => {
    vi.useFakeTimers();
    let fail = true;
    const h = harness({
      traderRefreshSeconds: 10,
      fetchImpl: async () => (fail ? new Response('x', { status: 500 }) : jsonResponse(samplePayload())),
    });
    h.service.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.calls).toHaveLength(1);
    fail = false;
    await h.service.refresh(); // explicit, bypasses backoff
    expect(h.calls).toHaveLength(2);
    expect(h.service.getSnapshot().source).toBe('live');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.calls).toHaveLength(3);
    h.service.dispose();
  });

  it('stop()/dispose() cancel the timer and abort in-flight requests', async () => {
    vi.useFakeTimers();
    let aborted = false;
    const h = harness({
      fetchImpl: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    });
    h.service.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.calls).toHaveLength(1);
    h.service.dispose();
    expect(aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(100_000);
    expect(h.calls).toHaveLength(1);
  });
});

describe('QuotesService – P2-5 change-only emission & dispose safety', () => {
  it('emits trade:quotes only when the snapshot changed (unchanged live refresh emits nothing)', async () => {
    let body = samplePayload() as { buy: Record<string, { t: number; p: number }>; sell: Record<string, unknown> };
    const h = harness({ fetchImpl: async () => jsonResponse(body) });
    const first = await h.service.refresh();
    expect(first.source).toBe('live');
    expect(h.quotesEvents()).toHaveLength(1);

    // Identical payload (same entries & updatedAt) → snapshot unchanged → no event.
    const second = await h.service.refresh();
    expect(second).toEqual(first);
    expect(h.quotesEvents()).toHaveLength(1);

    // Changed content (new buy price + newer timestamp) → snapshot changes → one event.
    body = JSON.parse(JSON.stringify(samplePayload())) as typeof body;
    body.buy.keyMat.p = 650;
    body.buy.keyMat.t = 1798121999;
    const third = await h.service.refresh();
    expect(third.entries.find((e) => e.key === 'keyMat')?.buy).toBe(650);
    expect(third.updatedAt).toBe(new Date(1798121999 * 1000).toISOString());
    expect(h.quotesEvents()).toHaveLength(2);
    expect(h.quotesEvents()[1].entries.find((e) => e.key === 'keyMat')?.buy).toBe(650);
  });

  it('dispose() aborts an in-flight refresh without mutating the snapshot, emitting or logging a failure', async () => {
    let aborted = false;
    let rejectFetch!: (err: Error) => void;
    const h = harness({
      presetCache: {
        updatedAt: '2026-12-24T11:00:00.000Z',
        entries: [{ key: 'k', name: 'Cached Item', group: 'material', buy: 10, sell: 20, updatedAt: 1000 }],
      },
      fetchImpl: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          rejectFetch = reject;
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    });
    const before = h.service.getSnapshot();
    expect(before).toMatchObject({ source: 'cache', error: null });
    const pending = h.service.refresh();
    await Promise.resolve();
    expect(h.calls).toHaveLength(1);
    h.service.dispose();
    const settled = await pending;
    expect(aborted).toBe(true);
    void rejectFetch;
    expect(settled).toEqual(before);
    expect(h.service.getSnapshot()).toEqual(before);
    expect(h.service.getSnapshot().error).toBeNull();
    expect(h.quotesEvents()).toHaveLength(0);
    expect(h.log.warns).toEqual([]);
    // A refresh() after dispose does not hit the network or emit.
    const afterDispose = await h.service.refresh();
    expect(afterDispose).toEqual(before);
    expect(h.calls).toHaveLength(1);
    expect(h.quotesEvents()).toHaveLength(0);
  });

  it('dispose() while a successful response is still pending leaves the snapshot untouched and emits nothing', async () => {
    let resolveFetch!: (res: Response) => void;
    const h = harness({
      fetchImpl: () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    });
    const before = h.service.getSnapshot();
    const pending = h.service.refresh();
    await Promise.resolve();
    h.service.dispose();
    resolveFetch(jsonResponse(samplePayload()));
    const settled = await pending;
    expect(settled).toEqual(before);
    expect(h.service.getSnapshot()).toEqual(before);
    expect(h.quotesEvents()).toHaveLength(0);
    expect(h.log.warns).toEqual([]);
  });
});

describe('QuotesService – quote alerts', () => {
  it('computes the alert price as sell ?? buy and the threshold condition inclusively', () => {
    expect(quoteAlertPrice({ buy: 10, sell: 20 })).toBe(20);
    expect(quoteAlertPrice({ buy: 10, sell: null })).toBe(10);
    expect(quoteAlertPrice({ buy: null, sell: null })).toBeNull();
    expect(quoteAlertCondition({ direction: 'above', price: 100 }, 100)).toBe(true);
    expect(quoteAlertCondition({ direction: 'above', price: 100 }, 99.99)).toBe(false);
    expect(quoteAlertCondition({ direction: 'below', price: 100 }, 100)).toBe(true);
    expect(quoteAlertCondition({ direction: 'below', price: 100 }, 100.01)).toBe(false);
    expect(quoteAlertCondition({ direction: 'above', price: 100 }, null)).toBe(false);
  });

  it('fires above/below alerts on a fresh live snapshot and emits the trade:quoteAlert payload', async () => {
    const h = harness({
      quoteAlerts: [
        quoteAlert({ id: 'rune-above', key: 'keyRune', direction: 'above', price: 5250 }),
        quoteAlert({ id: 'rune-below', key: 'keyRune', direction: 'below', price: 5250, name: '  Custom Name  ' }),
        quoteAlert({ id: 'mat-above', key: 'keyMat', direction: 'above', price: 750 }),
        quoteAlert({ id: 'mat-below-buy', key: 'keyMat', direction: 'below', price: 600 }), // sell 750 is used, not buy 600
        quoteAlert({ id: 'buy-only-below', key: 'onlyBuy', direction: 'below', price: 1234 }), // no sell → buy 1234
        quoteAlert({ id: 'dye-above', key: 'keyDye', direction: 'above', price: 2500 }),
      ],
    });
    await h.service.refresh();
    const events = h.alertEvents();
    expect(events.map((e) => e.alert.id)).toEqual(['rune-above', 'rune-below', 'mat-above', 'buy-only-below', 'dye-above']);
    for (const ev of events) {
      expect(ev.at).toBe('2026-12-24T12:00:00.000Z');
      expect(ev.price).toBe(ev.entry.sell ?? ev.entry.buy);
      expect(ev.alert.actions).not.toBe(undefined);
    }
    const runeAbove = events[0];
    expect(runeAbove.price).toBe(5250);
    expect(runeAbove.entry).toMatchObject({ key: 'keyRune', name: 'Rune of Minor Vigor', sell: 5250 });
    expect(events[1].alert.name).toBe('Custom Name');
    expect(events[2].price).toBe(750);
    expect(events[3].price).toBe(1234);
    expect(events[4].price).toBe(2500);
    // Nothing fired for the buy-side threshold (sell 750 > 600).
    expect(events.some((e) => e.alert.id === 'mat-below-buy')).toBe(false);
  });

  it('does not fire on cache/none snapshots; only fresh live refreshes evaluate alerts', async () => {
    let fail = true;
    const h = harness({
      quoteAlerts: [quoteAlert({ direction: 'above', price: 5000, actions: { desktop: true, sound: false, discord: false } })],
      presetCache: {
        updatedAt: '2026-12-24T11:00:00.000Z',
        entries: [{ key: 'keyRune', name: 'Rune of Minor Vigor', group: 'rune', buy: 4000, sell: 5250, updatedAt: 1000 }],
      },
      fetchImpl: async () => (fail ? new Response('down', { status: 503 }) : jsonResponse(samplePayload())),
    });
    expect(h.service.getSnapshot().source).toBe('cache');
    expect(h.alertEvents()).toHaveLength(0);
    // Failed live refresh keeps the cached snapshot → still no evaluation.
    await h.service.refresh();
    expect(h.service.getSnapshot().source).toBe('cache');
    expect(h.alertEvents()).toHaveLength(0);
    expect(h.notifyCalls).toHaveLength(0);
    // First successful live refresh fires once.
    fail = false;
    await h.service.refresh();
    expect(h.alertEvents()).toHaveLength(1);
    expect(h.notifyCalls).toHaveLength(1);
  });

  it('is edge-triggered: fires once while the condition stays true, re-arms after false, fires on the next crossing', async () => {
    let sell: number | null = 5250;
    const h = harness({
      fetchImpl: async () => jsonResponse(runePayload(sell)),
      quoteAlerts: [quoteAlert({ key: 'keyRune', direction: 'above', price: 5200 })],
      nowIso: '2026-12-24T12:00:00.000Z',
    });
    await h.service.refresh(); // true (first crossing)
    expect(h.alertEvents()).toHaveLength(1);
    await h.service.refresh(); // still true → no repeat
    expect(h.alertEvents()).toHaveLength(1);
    h.clock.advanceMs(5000);
    sell = 5150;
    await h.service.refresh(); // false → re-arms
    expect(h.alertEvents()).toHaveLength(1);
    sell = 5300;
    await h.service.refresh(); // false → true crossing
    expect(h.alertEvents()).toHaveLength(2);
    expect(h.alertEvents()[1].at).toBe('2026-12-24T12:00:05.000Z');
    await h.service.refresh(); // still true
    expect(h.alertEvents()).toHaveLength(2);
    sell = 5200; // exactly at threshold still true for "above"
    await h.service.refresh();
    expect(h.alertEvents()).toHaveLength(2);
    sell = null; // price missing → condition false → re-arms
    await h.service.refresh();
    expect(h.alertEvents()).toHaveLength(2);
    sell = 6000;
    await h.service.refresh();
    expect(h.alertEvents()).toHaveLength(3);
  });

  it('re-arms below alerts when the price rises above the threshold again', async () => {
    let sell: number | null = 4500;
    const h = harness({
      fetchImpl: async () => jsonResponse(runePayload(sell)),
      quoteAlerts: [quoteAlert({ key: 'keyRune', direction: 'below', price: 5000 })],
    });
    await h.service.refresh(); // 4500 <= 5000 → fires
    expect(h.alertEvents()).toHaveLength(1);
    sell = 4000;
    await h.service.refresh(); // still true → no repeat
    expect(h.alertEvents()).toHaveLength(1);
    sell = 5500;
    await h.service.refresh(); // false → re-arms
    expect(h.alertEvents()).toHaveLength(1);
    sell = 5000; // inclusive threshold → fires again
    await h.service.refresh();
    expect(h.alertEvents()).toHaveLength(2);
  });

  it('ignores disabled alerts and alerts for unknown keys; enabling a matching alert lets it fire', async () => {
    const h = harness({
      quoteAlerts: [
        quoteAlert({ id: 'disabled', enabled: false, direction: 'above', price: 1 }),
        quoteAlert({ id: 'unknown-key', key: 'notInPayload', direction: 'above', price: 1 }),
        quoteAlert({ id: 'secret', key: 'keyMat', direction: 'below', price: 100 }),
      ],
    });
    await h.service.refresh();
    expect(h.alertEvents()).toHaveLength(0);

    h.config.trade.quoteAlerts = [quoteAlert({ id: 'disabled', enabled: true, direction: 'above', price: 5250 })];
    await h.service.refresh();
    expect(h.alertEvents().map((e) => e.alert.id)).toEqual(['disabled']);
    // Removing the alert from the config drops its state; re-adding it starts un-armed.
    h.config.trade.quoteAlerts = [];
    await h.service.refresh();
    h.config.trade.quoteAlerts = [quoteAlert({ id: 'disabled', enabled: true, direction: 'above', price: 5250 })];
    await h.service.refresh();
    expect(h.alertEvents().map((e) => e.alert.id)).toEqual(['disabled', 'disabled']);
  });

  it('performs desktop notification + Discord webhook actions on trigger', async () => {
    const webhookUrl = 'https://discord.com/api/webhooks/123456/secret-token';
    const h = harness({
      discordEnabled: true,
      webhook: webhookUrl,
      quoteAlerts: [
        quoteAlert({
          key: 'keyRune',
          name: '',
          direction: 'above',
          price: 5000,
          actions: { desktop: true, sound: false, discord: true },
        }),
      ],
    });
    await h.service.refresh();
    await h.service.whenIdle();

    expect(h.notifyCalls).toHaveLength(1);
    expect(h.notifyCalls[0]).toMatchObject({ kind: 'trade', view: 'trade', desktop: true });
    expect(h.notifyCalls[0].title).toBe('Price alert: Rune of Minor Vigor');
    expect(h.notifyCalls[0].body).toContain('Rune of Minor Vigor');
    expect(h.notifyCalls[0].body).toContain('5250');
    expect(h.notifyCalls[0].body).toContain('5000');

    expect(h.posts).toHaveLength(1);
    expect(h.posts[0].url).toBe(webhookUrl);
    const body = JSON.parse(h.posts[0].body) as { embeds: Array<Record<string, unknown>> };
    expect(body.embeds).toHaveLength(1);
    expect(body.embeds[0]).toMatchObject({
      title: 'Price alert: Rune of Minor Vigor',
      fields: [
        { name: 'Item', value: 'Rune of Minor Vigor', inline: true },
        { name: 'Price', value: '5250 gold', inline: true },
        { name: 'Threshold', value: '≥ 5000 gold', inline: true },
      ],
      color: 0xe2b25c,
    });
    expect(h.log.all.join('\n')).not.toContain('secret-token');
  });

  it('creates a notification-center entry with desktop=false when only the event/center record is wanted and skips Discord when not requested or disabled', async () => {
    const webhookUrl = 'https://discord.com/api/webhooks/123456/secret-token';
    const noActions = harness({
      discordEnabled: true,
      webhook: webhookUrl,
      quoteAlerts: [quoteAlert({ actions: { desktop: false, sound: false, discord: false } })],
    });
    await noActions.service.refresh();
    await noActions.service.whenIdle();
    expect(noActions.notifyCalls).toHaveLength(1);
    expect(noActions.notifyCalls[0].desktop).toBe(false);
    expect(noActions.posts).toHaveLength(0);

    const discordOff = harness({
      discordEnabled: false,
      webhook: webhookUrl,
      quoteAlerts: [quoteAlert({ actions: { desktop: false, sound: false, discord: true } })],
    });
    await discordOff.service.refresh();
    await discordOff.service.whenIdle();
    expect(discordOff.posts).toHaveLength(0);

    const noWebhook = harness({
      discordEnabled: true,
      webhook: null,
      quoteAlerts: [quoteAlert({ actions: { desktop: false, sound: false, discord: true } })],
    });
    await noWebhook.service.refresh();
    await noWebhook.service.whenIdle();
    expect(noWebhook.posts).toHaveLength(0);

    const badWebhook = harness({
      discordEnabled: true,
      webhook: 'https://evil.example/api/webhooks/1/token',
      quoteAlerts: [quoteAlert({ actions: { desktop: false, sound: false, discord: true } })],
    });
    await badWebhook.service.refresh();
    await badWebhook.service.whenIdle();
    expect(badWebhook.posts).toHaveLength(0);
    expect(badWebhook.log.warns.some((w) => /not allowed/i.test(w))).toBe(true);
    expect(badWebhook.log.all.join('\n')).not.toContain('evil.example');
  });

  it('respects dispose(): an in-flight live response that resolves after dispose triggers no alert, notification or webhook', async () => {
    let resolveFetch!: (res: Response) => void;
    const h = harness({
      discordEnabled: true,
      webhook: 'https://discord.com/api/webhooks/1/token-abc',
      quoteAlerts: [quoteAlert({ actions: { desktop: true, sound: false, discord: true } })],
      fetchImpl: () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    });
    const pending = h.service.refresh();
    await Promise.resolve();
    h.service.dispose();
    resolveFetch(jsonResponse(samplePayload()));
    await pending;
    await h.service.whenIdle();
    expect(h.alertEvents()).toHaveLength(0);
    expect(h.notifyCalls).toHaveLength(0);
    expect(h.posts).toHaveLength(0);
  });
});

describe('QuotesService – quote alert definition changes (P2-2)', () => {
  it('fires again when a same-id alert definition changes while both old and new conditions are true', async () => {
    const h = harness({
      quoteAlerts: [quoteAlert({ id: 'qa', key: 'keyRune', direction: 'above', price: 5000 })],
    });
    await h.service.refresh(); // 5250 >= 5000 → fires
    expect(h.alertEvents()).toHaveLength(1);
    await h.service.refresh(); // unchanged definition, still true → no repeat
    expect(h.alertEvents()).toHaveLength(1);

    // Same id, new threshold — both old and new conditions are true.
    h.config.trade.quoteAlerts = [quoteAlert({ id: 'qa', key: 'keyRune', direction: 'above', price: 5200 })];
    h.service.onConfigChanged();
    await h.service.refresh();
    expect(h.alertEvents()).toHaveLength(2);
    expect(h.alertEvents()[1].alert.price).toBe(5200);

    // Even without onConfigChanged the fingerprint change starts a fresh edge.
    h.config.trade.quoteAlerts = [quoteAlert({ id: 'qa', key: 'keyRune', direction: 'above', price: 5000 })];
    await h.service.refresh();
    expect(h.alertEvents()).toHaveLength(3);

    // Direction change likewise fires when the new condition is already true.
    h.config.trade.quoteAlerts = [quoteAlert({ id: 'qa', key: 'keyRune', direction: 'below', price: 6000 })];
    h.service.onConfigChanged();
    await h.service.refresh();
    expect(h.alertEvents()).toHaveLength(4);
    expect(h.alertEvents()[3].alert.direction).toBe('below');

    // Key change to another item whose condition is true also fires.
    h.config.trade.quoteAlerts = [quoteAlert({ id: 'qa', key: 'keyMat', direction: 'above', price: 700 })];
    h.service.onConfigChanged();
    await h.service.refresh();
    expect(h.alertEvents()).toHaveLength(5);
    expect(h.alertEvents()[4].entry.key).toBe('keyMat');

    // Identical definition again → no further fire while the condition stays true.
    await h.service.refresh();
    expect(h.alertEvents()).toHaveLength(5);
  });

  it('disable → re-enable while the condition stays true fires again (edge-triggered)', async () => {
    const h = harness({ quoteAlerts: [quoteAlert({ id: 'qa', direction: 'above', price: 5000 })] });
    await h.service.refresh();
    expect(h.alertEvents()).toHaveLength(1);
    await h.service.refresh();
    expect(h.alertEvents()).toHaveLength(1);

    // Disabled and re-enabled between two polls (config change hooks fire each time).
    h.config.trade.quoteAlerts = [quoteAlert({ id: 'qa', direction: 'above', price: 5000, enabled: false })];
    h.service.onConfigChanged();
    h.config.trade.quoteAlerts = [quoteAlert({ id: 'qa', direction: 'above', price: 5000, enabled: true })];
    h.service.onConfigChanged();
    await h.service.refresh();
    expect(h.alertEvents()).toHaveLength(2);

    // Still true afterwards → no repeat.
    await h.service.refresh();
    expect(h.alertEvents()).toHaveLength(2);
  });

  it('a disabled alert observed during a live evaluation re-arms too', async () => {
    const h = harness({ quoteAlerts: [quoteAlert({ id: 'qa', direction: 'above', price: 5000 })] });
    await h.service.refresh();
    expect(h.alertEvents()).toHaveLength(1);
    h.config.trade.quoteAlerts = [quoteAlert({ id: 'qa', direction: 'above', price: 5000, enabled: false })];
    await h.service.refresh(); // disabled → re-armed, no fire
    expect(h.alertEvents()).toHaveLength(1);
    h.config.trade.quoteAlerts = [quoteAlert({ id: 'qa', direction: 'above', price: 5000, enabled: true })];
    await h.service.refresh();
    expect(h.alertEvents()).toHaveLength(2);
  });

  it('a newly added alert that is already true fires on the next fresh live snapshot', async () => {
    const h = harness({ quoteAlerts: [] });
    await h.service.refresh();
    expect(h.alertEvents()).toHaveLength(0);
    h.config.trade.quoteAlerts = [quoteAlert({ id: 'new', key: 'keyMat', direction: 'above', price: 100 })];
    h.service.onConfigChanged();
    await h.service.refresh();
    expect(h.alertEvents().map((e) => e.alert.id)).toEqual(['new']);
  });
});
