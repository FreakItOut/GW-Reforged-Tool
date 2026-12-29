import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '@shared/contracts';
import {
  PRICE_HISTORY_MIN_INTERVAL_MS,
  PRICE_HISTORY_RETENTION_MS,
  PriceHistory,
  primaryQuotePrice,
} from '../../src/main/services/priceHistory';
import { createDefaultConfig } from '../../src/main/services/configValidation';
import { QuotesService } from '../../src/main/services/quotesService';
import { captureEmit, fakeLogger, fixedClock, makeTempDir, removeTempDir } from './helpers';

let dir: string;

beforeEach(() => {
  dir = makeTempDir('gwrt-price-history-');
});

afterEach(() => {
  removeTempDir(dir);
});

const T0 = Date.parse('2026-12-28T12:00:00.000Z');
const MIN = 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

function makeHistory(options: Partial<ConstructorParameters<typeof PriceHistory>[0]> = {}) {
  const log = fakeLogger();
  let nowMs = T0;
  const history = new PriceHistory({
    filePath: join(dir, 'price-history.jsonl'),
    logger: log,
    now: () => new Date(nowMs),
    ...options,
  });
  return {
    history,
    log,
    nowMs: () => nowMs,
    setNow: (ms: number) => {
      nowMs = ms;
    },
  };
}

function entry(key: string, buy: number | null, sell: number | null) {
  return { key, buy, sell };
}

describe('PriceHistory store', () => {
  it('uses sell ?? buy as primary price', () => {
    expect(primaryQuotePrice({ buy: 600, sell: 750 })).toBe(750);
    expect(primaryQuotePrice({ buy: 1234, sell: null })).toBe(1234);
    expect(primaryQuotePrice({ buy: null, sell: null })).toBeNull();
  });

  it('records compact snapshot lines with only finite positive primary prices', () => {
    const { history } = makeHistory();
    history.init();
    expect(history.count()).toBe(0);
    const wrote = history.record(
      [
        entry('a', 600, 750),
        entry('onlyBuy', 1234, null),
        entry('noPrice', null, null),
        entry('zero', 0, null),
        entry('negativeSell', 500, -1),
        entry('nan', Number.NaN, Number.NaN),
        entry('', 10, 20),
      ],
      T0,
    );
    expect(wrote).toBe(true);
    expect(history.count()).toBe(1);
    const lines = readFileSync(history.filePath, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({
      t: T0,
      prices: { a: 750, onlyBuy: 1234 },
    });
  });

  it('drops zero/negative/NaN prices and skips snapshots with no valid price', () => {
    const { history } = makeHistory();
    history.init();
    history.record([entry('a', 0, null)], T0);
    history.record([entry('b', 10, -5)], T0 + MIN);
    history.record([entry('c', Number.NaN, Number.POSITIVE_INFINITY)], T0 + 2 * MIN);
    expect(history.count()).toBe(0);
    expect(existsSync(history.filePath)).toBe(false);
    expect(history.record([entry('d', 0, 8)], T0 + 3 * MIN)).toBe(true);
    expect(JSON.parse(readFileSync(history.filePath, 'utf8').trim())).toEqual({ t: T0 + 3 * MIN, prices: { d: 8 } });
  });

  it('throttles samples to at most one per 15 minutes', () => {
    const { history } = makeHistory();
    history.init();
    expect(history.record([entry('a', null, 100)], T0)).toBe(true);
    expect(history.record([entry('a', null, 110)], T0 + 5 * MIN)).toBe(false);
    expect(history.record([entry('a', null, 120)], T0 + 14 * MIN)).toBe(false);
    expect(history.record([entry('a', null, 130)], T0 + PRICE_HISTORY_MIN_INTERVAL_MS)).toBe(true);
    expect(history.record([entry('a', null, 140)], T0 + PRICE_HISTORY_MIN_INTERVAL_MS - 1000)).toBe(false); // backwards clock
    expect(history.count()).toBe(2);
    const lines = readFileSync(history.filePath, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1])).toEqual({ t: T0 + PRICE_HISTORY_MIN_INTERVAL_MS, prices: { a: 130 } });
  });

  it('reloads persisted samples from disk', () => {
    const a = makeHistory();
    a.history.init();
    a.history.record([entry('a', null, 100)], T0);
    a.setNow(T0 + 20 * MIN);
    a.history.record([entry('a', null, 200), entry('b', 50, null)], T0 + 20 * MIN);

    const b = makeHistory();
    b.history.init();
    expect(b.history.count()).toBe(2);
    const res = b.history.getSeries({}, T0 + 20 * MIN);
    expect(res).toEqual({
      generatedAt: T0 + 20 * MIN,
      days: 7,
      series: {
        a: [
          { t: T0, price: 100 },
          { t: T0 + 20 * MIN, price: 200 },
        ],
        b: [{ t: T0 + 20 * MIN, price: 50 }],
      },
    });
  });

  it('skips and cleans corrupt/partial lines on load', () => {
    const file = join(dir, 'price-history.jsonl');
    const valid1 = JSON.stringify({ t: T0, prices: { a: 100 } });
    const valid2 = JSON.stringify({ t: T0 + 20 * MIN, prices: { a: 120 } });
    const outOfOrder = JSON.stringify({ t: T0 + 10 * MIN, prices: { a: 110 } }); // before valid2? placed after valid2
    writeFileSync(
      file,
      [
        valid1,
        '{"t": broken',
        '{"t":123,"prices":{"a":5',
        JSON.stringify({ t: T0 + 5 * MIN, prices: { a: -5 } }),
        'not json at all',
        valid2,
        outOfOrder,
      ].join('\n'), // no trailing newline: partial trailing line handled
      'utf8',
    );
    const { history, log } = makeHistory();
    history.init();
    expect(history.count()).toBe(2);
    expect(history.getSeries({}, T0 + 20 * MIN).series.a).toEqual([
      { t: T0, price: 100 },
      { t: T0 + 20 * MIN, price: 120 },
    ]);
    const cleaned = readFileSync(file, 'utf8').trim().split('\n');
    expect(cleaned.map((l) => JSON.parse(l).t)).toEqual([T0, T0 + 20 * MIN]);
    expect(log.warns.some((w) => w.includes('invalid line'))).toBe(true);
    // after cleanup, recording continues normally
    expect(history.record([{ key: 'a', buy: null, sell: 130 }], T0 + 40 * MIN)).toBe(true);
    expect(history.count()).toBe(3);
  });

  it('prunes samples older than 14 days on load and on append', () => {
    const { history, setNow } = makeHistory();
    history.init();
    history.record([entry('a', null, 100)], T0);
    setNow(T0 + 13 * DAY);
    expect(history.record([entry('a', null, 200)], T0 + 13 * DAY)).toBe(true);
    setNow(T0 + 15 * DAY);
    expect(history.record([entry('a', null, 300)], T0 + 15 * DAY)).toBe(true);
    // T0 is now 15 days old (> 14 d) and was pruned with an atomic rewrite.
    expect(history.count()).toBe(2);
    const lines = readFileSync(history.filePath, 'utf8').trim().split('\n');
    expect(lines.map((l) => JSON.parse(l).t)).toEqual([T0 + 13 * DAY, T0 + 15 * DAY]);

    // A reload at +25 days prunes the 13-day-old sample too (T0+13d is 12 days old at +25d → kept? compute)
    // At T0+28d: T0+13d is 15 days old → pruned, T0+15d is 13 days old → kept.
    const reload = new PriceHistory({
      filePath: history.filePath,
      now: () => new Date(T0 + 16 * DAY),
    });
    reload.init();
    expect(reload.count()).toBe(2);
    const old = new PriceHistory({
      filePath: history.filePath,
      now: () => new Date(T0 + 28 * DAY),
    });
    old.init();
    expect(old.count()).toBe(1);
    expect(JSON.parse(readFileSync(history.filePath, 'utf8').trim()).t).toBe(T0 + 15 * DAY);
    expect(PRICE_HISTORY_RETENTION_MS).toBe(14 * DAY);
  });

  it('caps stored snapshots at maxSnapshots (keeps newest)', () => {
    const { history } = makeHistory({ maxSnapshots: 3 });
    history.init();
    for (let i = 0; i < 5; i += 1) {
      expect(history.record([entry('a', null, 100 + i)], T0 + i * 15 * MIN)).toBe(true);
    }
    expect(history.count()).toBe(3);
    const lines = readFileSync(history.filePath, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines.map((l) => JSON.parse(l).prices.a)).toEqual([102, 103, 104]);
  });

  it('queries with days clamp (1–14, default 7), window filtering and optional key subset', () => {
    const { history } = makeHistory();
    history.init();
    const times = [0, 2, 5, 9, 13].map((d) => T0 + d * DAY);
    times.forEach((t, i) => {
      expect(history.record([entry('a', null, 100 + i), entry('b', 50, null)], t)).toBe(true);
    });
    const now = T0 + 13 * DAY;
    const all = history.getSeries(undefined, now);
    expect(all.days).toBe(7);
    expect(all.generatedAt).toBe(now);
    // window = [now-7d, now] → points at +9d and +13d (and +5d is exactly 8d old → out)
    expect(all.series.a).toEqual([
      { t: T0 + 9 * DAY, price: 103 },
      { t: T0 + 13 * DAY, price: 104 },
    ]);
    expect(all.series.b).toEqual([
      { t: T0 + 9 * DAY, price: 50 },
      { t: T0 + 13 * DAY, price: 50 },
    ]);

    expect(history.getSeries({ days: 0 }, now).days).toBe(1);
    expect(history.getSeries({ days: -5 }, now).days).toBe(1);
    expect(history.getSeries({ days: 999 }, now).days).toBe(14);
    expect(history.getSeries({ days: 'nope' }, now).days).toBe(7);
    const max = history.getSeries({ days: 14 }, now);
    expect(max.series.a.map((p) => p.price)).toEqual([100, 101, 102, 103, 104]);

    expect(history.getSeries({ keys: ['b', 'unknown', 'b', '  ', 5 as unknown as string] }, now).series).toEqual({
      b: [
        { t: T0 + 9 * DAY, price: 50 },
        { t: T0 + 13 * DAY, price: 50 },
      ],
    });
    // empty keys array / invalid payload → all keys
    expect(Object.keys(history.getSeries({ keys: [] }, now).series).sort()).toEqual(['a', 'b']);
    expect(Object.keys(history.getSeries('garbage', now).series).sort()).toEqual(['a', 'b']);
  });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function quotesPayload(a: { buy: number | null; sell: number | null }, extra: Record<string, unknown> = {}) {
  const buy: Record<string, unknown> = {};
  const sell: Record<string, unknown> = {};
  if (a.buy !== null) buy.A = { t: 1798468800, p: a.buy };
  if (a.sell !== null) sell.A = { t: 1798468800, p: a.sell };
  return { buy: { ...buy, ...extra }, sell };
}

describe('QuotesService price history integration', () => {
  it('records fresh live fetches only, throttled to 15 minutes, and serves trade:priceHistory shape', async () => {
    const config: AppConfig = createDefaultConfig();
    const clock = fixedClock('2026-12-28T12:00:00.000Z');
    const log = fakeLogger();
    const { emit } = captureEmit();
    let payload: unknown = quotesPayload({ buy: 600, sell: 750 });
    let fail = false;
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      if (fail) return jsonResponse({ error: 'down' }, 500);
      return jsonResponse(payload);
    }) as unknown as typeof fetch;
    const service = new QuotesService({
      userDataPath: dir,
      getConfig: () => config,
      emit,
      logger: log,
      fetchFn,
      now: clock.now,
      traderItems: { A: 'Item A' },
    });
    service.init();
    const historyFile = join(dir, 'price-history.jsonl');
    expect(existsSync(historyFile)).toBe(false);

    await service.refresh();
    expect(calls).toBe(1);
    let lines = readFileSync(historyFile, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({ t: clock.now().getTime(), prices: { A: 750 } });

    // Within 15 minutes: fresh fetch happens, price history is throttled.
    clock.advanceMs(5 * MIN);
    payload = quotesPayload({ buy: 600, sell: 800 });
    await service.refresh();
    expect(calls).toBe(2);
    expect(readFileSync(historyFile, 'utf8').trim().split('\n')).toHaveLength(1);

    // Failed fetch never records.
    clock.advanceMs(20 * MIN);
    fail = true;
    await service.refresh();
    expect(readFileSync(historyFile, 'utf8').trim().split('\n')).toHaveLength(1);
    fail = false;

    // After 15+ minutes: second sample with the new primary price.
    clock.advanceMs(20 * MIN);
    payload = quotesPayload({ buy: 610, sell: null });
    await service.refresh();
    lines = readFileSync(historyFile, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1])).toEqual({ t: clock.now().getTime(), prices: { A: 610 } });

    const result = service.getPriceHistory({ days: 7 });
    expect(result).toEqual({
      generatedAt: clock.now().getTime(),
      days: 7,
      series: {
        A: [
          { t: Date.parse('2026-12-28T12:00:00.000Z'), price: 750 },
          { t: clock.now().getTime(), price: 610 },
        ],
      },
    });
    expect(service.getPriceHistory({ keys: ['A'], days: 1 }).days).toBe(1);
    expect(service.getPriceHistory({ keys: ['OTHER'] }).series).toEqual({});
    service.dispose();

    // Reload from cache without a refresh: no new sample is written.
    const clock2 = fixedClock('2026-12-28T13:00:00.000Z');
    const reloaded = new QuotesService({
      userDataPath: dir,
      getConfig: () => config,
      emit,
      logger: log,
      fetchFn,
      now: clock2.now,
      traderItems: { A: 'Item A' },
    });
    reloaded.init();
    expect(reloaded.getSnapshot().source).toBe('cache');
    expect(readFileSync(historyFile, 'utf8').trim().split('\n')).toHaveLength(2);
    reloaded.dispose();
  });
});
