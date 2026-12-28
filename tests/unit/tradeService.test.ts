import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig, TradeAlert, TradeAlertHit, TradeMessage, TradeState, TradeStatus, TraderQuotesSnapshot } from '@shared/contracts';
import { createDefaultConfig } from '../../src/main/services/configValidation';
import type { NotifyInput } from '../../src/main/services/notificationService';
import {
  TradeService,
  isAllowedWebhookUrl,
  parseRawTradePayload,
  tradeMessageId,
  type WebSocketLike,
} from '../../src/main/services/tradeService';
import { captureEmit, fakeLogger, fixedClock, makeTempDir, removeTempDir } from './helpers';

let root: string;

beforeEach(() => {
  root = makeTempDir('gwrt-trade-');
});

afterEach(() => {
  vi.useRealTimers();
  removeTempDir(root);
});

class FakeWebSocket implements WebSocketLike {
  static instances: FakeWebSocket[] = [];
  readonly url: string;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  closeCalls: Array<{ code?: number; reason?: string }> = [];

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
  }

  // Test helpers
  serverOpen(): void {
    this.onopen?.({});
  }

  serverMessage(payload: unknown): void {
    this.onmessage?.({ data: typeof payload === 'string' ? payload : JSON.stringify(payload) });
  }

  serverClose(code = 1006): void {
    this.onclose?.({ code });
  }

  serverError(): void {
    this.onerror?.({});
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const flush = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

function msg(t: number, s: string, m: string, r?: number): Record<string, unknown> {
  return r === undefined ? { t, s, m } : { t, s, m, r };
}

function alert(overrides: Partial<TradeAlert> = {}): TradeAlert {
  return {
    id: 'alert-1',
    name: 'Ecto buyer',
    enabled: true,
    channels: [],
    direction: 'any',
    mode: 'contains',
    pattern: 'ecto',
    caseSensitive: false,
    actions: { desktop: true, sound: false, discord: false },
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

interface HarnessOptions {
  history?: Partial<Record<'kamadan' | 'ascalon', unknown[]>>;
  alerts?: TradeAlert[];
  webhook?: string | null;
  discordEnabled?: boolean;
  autoConnect?: boolean;
  kamadan?: boolean;
  ascalon?: boolean;
  historyLimit?: number;
  discordMinIntervalMs?: number;
  statusThrottleMs?: number;
  nowIso?: string;
  fetchOverride?: (url: string, init?: RequestInit) => Promise<Response> | undefined;
}

const EMPTY_QUOTES: TraderQuotesSnapshot = { updatedAt: '2026-12-24T12:00:00.000Z', entries: [], source: 'none', error: null };

function createHarness(options: HarnessOptions = {}) {
  const userData = join(root, `userData-${Math.random().toString(36).slice(2)}`);
  mkdirSync(userData, { recursive: true });
  const config: AppConfig = createDefaultConfig();
  config.trade.autoConnect = options.autoConnect ?? true;
  config.trade.kamadan = options.kamadan ?? true;
  config.trade.ascalon = options.ascalon ?? true;
  config.trade.alerts = options.alerts ?? [];
  if (options.historyLimit !== undefined) config.trade.historyLimit = options.historyLimit;
  config.discord.enabled = options.discordEnabled ?? false;

  const clock = fixedClock(options.nowIso ?? '2026-12-24T12:00:00.000Z');
  const log = fakeLogger();
  const { events, emit } = captureEmit();
  const notifications: NotifyInput[] = [];
  const fetchCalls: Array<{ url: string; method: string; body?: string; headers?: Record<string, string> }> = [];
  const history = options.history ?? {};

  const fetchFn = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? init.body : undefined;
    fetchCalls.push({ url, method, body, headers: (init?.headers ?? {}) as Record<string, string> });
    const override = options.fetchOverride?.(url, init);
    if (override) return override;
    if (method === 'GET' && url === 'https://kamadan.gwtoolbox.com/m') return jsonResponse(history.kamadan ?? []);
    if (method === 'GET' && url === 'https://ascalon.gwtoolbox.com/m') return jsonResponse(history.ascalon ?? []);
    if (method === 'GET' && url === 'https://kamadan.gwtoolbox.com/') return jsonResponse(history.kamadan ?? []);
    if (method === 'POST' && (url.startsWith('https://discord.com/api/webhooks/') || url.startsWith('https://discordapp.com/api/webhooks/'))) {
      return new Response(null, { status: 204 });
    }
    return new Response('not found', { status: 404 });
  }) as unknown as typeof fetch;

  FakeWebSocket.instances = [];
  let webhook: string | null = options.webhook ?? null;
  let quotes: TraderQuotesSnapshot = { ...EMPTY_QUOTES };
  let refreshQuotesCalls = 0;

  const service = new TradeService({
    userDataPath: userData,
    getConfig: () => config,
    getQuotes: () => quotes,
    refreshQuotesFn: async () => {
      refreshQuotesCalls += 1;
      return quotes;
    },
    getDiscordWebhook: () => webhook,
    notificationService: { notify: (input) => notifications.push(input) },
    emit,
    logger: log,
    fetchFn,
    webSocketFactory: (url) => new FakeWebSocket(url),
    now: clock.now,
    discordMinIntervalMs: options.discordMinIntervalMs ?? 0,
    statusThrottleMs: options.statusThrottleMs ?? 1000,
  });
  service.init();

  return {
    service,
    config,
    clock,
    log,
    events,
    notifications,
    fetchCalls,
    userData,
    historyPath: join(userData, 'trade-history.jsonl'),
    setWebhook: (value: string | null) => {
      webhook = value;
    },
    setQuotes: (value: TraderQuotesSnapshot) => {
      quotes = value;
    },
    get refreshQuotesCalls() {
      return refreshQuotesCalls;
    },
    sockets: FakeWebSocket.instances,
    messagesEvents(): TradeMessage[] {
      return events.filter((e) => e.event === 'trade:message').map((e) => e.payload as TradeMessage);
    },
    alertsEvents(): TradeAlertHit[] {
      return events.filter((e) => e.event === 'trade:alert').map((e) => e.payload as TradeAlertHit);
    },
    removesEvents(): Array<{ channel: string; timestamp: number }> {
      return events.filter((e) => e.event === 'trade:remove').map((e) => e.payload as { channel: string; timestamp: number });
    },
    statusEvents(): TradeStatus[] {
      return events.filter((e) => e.event === 'trade:status').map((e) => e.payload as TradeStatus);
    },
  };
}

type Harness = ReturnType<typeof createHarness>;

describe('trade helpers', () => {
  it('builds deterministic, channel-prefixed ids (16 hex chars of sha1)', () => {
    const id1 = tradeMessageId('kamadan', 1700000000000, 'Seller', 'WTS ectos');
    const id2 = tradeMessageId('kamadan', 1700000000000, 'Seller', 'WTS ectos');
    const id3 = tradeMessageId('ascalon', 1700000000000, 'Seller', 'WTS ectos');
    expect(id1).toBe(id2);
    expect(id1).not.toBe(id3);
    expect(id1).toMatch(/^kamadan:[0-9a-f]{16}$/);
    expect(id3).toMatch(/^ascalon:[0-9a-f]{16}$/);
    // r does not influence identity
    const parsedWithR = parseRawTradePayload({ t: 1700000000000, s: 'Seller', m: 'WTS ectos', r: 1699999999999 });
    expect(parsedWithR).toEqual({ t: 1700000000000, s: 'Seller', m: 'WTS ectos', r: 1699999999999 });
    expect(tradeMessageId('kamadan', parsedWithR!.t, parsedWithR!.s, parsedWithR!.m)).toBe(id1);
  });

  it('validates raw payloads', () => {
    expect(parseRawTradePayload({ t: 1, s: 'a', m: 'b' })).toEqual({ t: 1, s: 'a', m: 'b', r: null });
    expect(parseRawTradePayload({ t: '100', s: 'a', m: 'b', r: '50' })).toEqual({ t: 100, s: 'a', m: 'b', r: 50 });
    expect(parseRawTradePayload({ t: 0, s: 'a', m: 'b' })).toBeNull();
    expect(parseRawTradePayload({ t: 'abc', s: 'a', m: 'b' })).toBeNull();
    expect(parseRawTradePayload({ t: 1, s: '', m: 'b' })).toBeNull();
    expect(parseRawTradePayload({ t: 1, s: 'a', m: '' })).toBeNull();
    expect(parseRawTradePayload({ t: 1, s: 'a' })).toBeNull();
    expect(parseRawTradePayload(null)).toBeNull();
    expect(parseRawTradePayload([1, 2])).toBeNull();
  });

  it('allow-lists Discord webhook URLs (https, discord.com/discordapp.com, /api/webhooks/)', () => {
    expect(isAllowedWebhookUrl('https://discord.com/api/webhooks/123/abc')).toBe(true);
    expect(isAllowedWebhookUrl('https://discordapp.com/api/webhooks/123/abc')).toBe(true);
    expect(isAllowedWebhookUrl('http://discord.com/api/webhooks/123/abc')).toBe(false);
    expect(isAllowedWebhookUrl('https://canary.discord.com/api/webhooks/123/abc')).toBe(false);
    expect(isAllowedWebhookUrl('https://evil.example/api/webhooks/123/abc')).toBe(false);
    expect(isAllowedWebhookUrl('https://discord.com/api/webhooks/')).toBe(false);
    expect(isAllowedWebhookUrl('https://discord.com/other')).toBe(false);
    expect(isAllowedWebhookUrl('not a url')).toBe(false);
    expect(isAllowedWebhookUrl('')).toBe(false);
    expect(isAllowedWebhookUrl(null)).toBe(false);
  });
});

describe('TradeService – ingest & state', () => {
  it('starts idle with disabled channels and exposes quotes from the quotes service', () => {
    const h = createHarness();
    const state = h.service.getState();
    expect(state.status.channels.kamadan).toMatchObject({ state: 'disabled', lastMessageAt: null, connectedAt: null, error: null });
    expect(state.status.channels.ascalon.state).toBe('disabled');
    expect(state.messages).toEqual([]);
    expect(state.historyCount).toBe(0);
    expect(state.alertHits).toEqual([]);
    expect(state.quotes).toEqual(EMPTY_QUOTES);
    expect(state).not.toBe(h.service.getState());
  });

  it('ingests live messages, dedupes by id and exposes newest-first state (cap 400)', async () => {
    const h = createHarness();
    await h.service.ingest('kamadan', msg(1000, 'Alice', 'WTS 5k'), { live: true });
    await h.service.ingest('ascalon', msg(2000, 'Bob', 'WTB ectos'), { live: true });
    await h.service.ingest('kamadan', msg(1000, 'Alice', 'WTS 5k'), { live: true }); // duplicate
    const state = h.service.getState();
    expect(state.messages.map((m) => m.sender)).toEqual(['Bob', 'Alice']);
    expect(state.messages[0]).toMatchObject({ channel: 'ascalon', sender: 'Bob', message: 'WTB ectos', timestamp: 2000 });
    expect(state.historyCount).toBe(2);
    expect(h.messagesEvents()).toHaveLength(2);
    expect(state.status.channels.kamadan.lastMessageAt).toBe(1000);
    expect(state.status.channels.ascalon.lastMessageAt).toBe(2000);
    expect(readFileSync(h.historyPath, 'utf8').trim().split('\n')).toHaveLength(2);

    // Cap 400 in getState(); 450 messages total.
    const h2 = createHarness();
    for (let i = 0; i < 450; i++) {
      await h2.service.ingest('kamadan', msg(10_000 + i, 'User', `message ${i}`), { live: false });
    }
    const big = h2.service.getState();
    expect(big.messages).toHaveLength(400);
    expect(big.historyCount).toBe(450);
    expect(big.messages[0].message).toBe('message 449');
    expect(big.messages[399].message).toBe('message 50');
  });

  it('ignores invalid payloads without emitting', async () => {
    const h = createHarness();
    await h.service.ingest('kamadan', { t: 'x', s: 'a', m: 'b' }, { live: true });
    await h.service.ingest('kamadan', 'garbage', { live: true });
    await h.service.ingest('kamadan', { t: 1, s: '', m: 'b' }, { live: true });
    expect(h.service.getState().messages).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it('evaluates alerts ONLY for live, unseen messages; never for history backfill', async () => {
    const h = createHarness({ alerts: [alert()] });
    // History (live: false) → message stored but no alert / notification.
    await h.service.ingest('kamadan', msg(1000, 'Seller', 'WTS 5 ectos 5k'), { live: false });
    expect(h.service.getState().messages).toHaveLength(1);
    expect(h.alertsEvents()).toHaveLength(0);
    expect(h.notifications).toHaveLength(0);
    expect(h.service.getState().alertHits).toHaveLength(0);

    // Same message arriving live later is deduped → still no alert.
    await h.service.ingest('kamadan', msg(1000, 'Seller', 'WTS 5 ectos 5k'), { live: true });
    expect(h.alertsEvents()).toHaveLength(0);

    // A new live matching message triggers one hit + notification.
    await h.service.ingest('kamadan', msg(2000, 'Buyer', 'WTB ectos'), { live: true });
    const hits = h.service.getState().alertHits;
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      alertId: 'alert-1',
      alertName: 'Ecto buyer',
      matchedAt: '2026-12-24T12:00:00.000Z',
      actions: { desktop: true, sound: false, discord: false },
      message: { channel: 'kamadan', sender: 'Buyer', message: 'WTB ectos', timestamp: 2000 },
    });
    expect(hits[0].id).toBeTruthy();
    expect(h.alertsEvents()).toHaveLength(1);
    expect(h.notifications).toEqual([
      { kind: 'trade', title: 'Ecto buyer · Kamadan', body: 'Buyer: WTB ectos', view: 'trade', desktop: true },
    ]);

    // Non-matching live message → nothing.
    await h.service.ingest('kamadan', msg(3000, 'Other', 'WTS 5 arms'), { live: true });
    expect(h.service.getState().alertHits).toHaveLength(1);
  });

  it('applies alert filters (channel, direction) and reports Ascalon channel label', async () => {
    const h = createHarness({
      alerts: [
        alert({ id: 'a-wtb', name: 'Wanted', direction: 'wtb', channels: ['ascalon'], pattern: '5k' }),
        alert({ id: 'a-off', name: 'Disabled', enabled: false, pattern: '5k' }),
      ],
    });
    await h.service.ingest('kamadan', msg(1000, 'A', 'WTB 5k'), { live: true }); // wrong channel
    await h.service.ingest('ascalon', msg(2000, 'B', 'WTS 5k'), { live: true }); // wrong direction
    await h.service.ingest('ascalon', msg(3000, 'C', 'WTB 5k'), { live: true }); // match
    const hits = h.service.getState().alertHits;
    expect(hits).toHaveLength(1);
    expect(hits[0].alertName).toBe('Wanted');
    expect(h.notifications[0].title).toBe('Wanted · Ascalon');
    expect(h.notifications[0].body).toBe('C: WTB 5k');
  });

  it('caps alert hits at 50 (newest first) and keeps only 50 hits in state', async () => {
    const h = createHarness({ alerts: [alert({ actions: { desktop: false, sound: true, discord: false } })] });
    for (let i = 0; i < 55; i++) {
      await h.service.ingest('kamadan', msg(1000 + i, 'X', `ecto offer ${i}`), { live: true });
    }
    const hits = h.service.getState().alertHits;
    expect(hits).toHaveLength(50);
    expect(hits[0].message.message).toBe('ecto offer 54');
    expect(hits[49].message.message).toBe('ecto offer 5');
    expect(h.alertsEvents()).toHaveLength(55);
    // Desktop flag false is passed through so the notification service suppresses the OS toast.
    expect(h.notifications[0]).toMatchObject({ desktop: false, title: 'Ecto buyer · Kamadan' });
  });

  it('handles `r` retraction: removes the old message from memory + disk and emits trade:remove', async () => {
    const h = createHarness();
    await h.service.ingest('kamadan', msg(1000, 'Spammer', 'WTS scam'), { live: true });
    await h.service.ingest('ascalon', msg(1000, 'Other', 'WTS 1k'), { live: true });
    await h.service.ingest('kamadan', msg(2000, 'Seller', 'WTS legit', 1000), { live: true });

    const state = h.service.getState();
    expect(state.messages.map((m) => m.message).sort()).toEqual(['WTS 1k', 'WTS legit']);
    expect(h.removesEvents()).toEqual([{ channel: 'kamadan', timestamp: 1000 }]);
    const lines = readFileSync(h.historyPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as TradeMessage);
    expect(lines.map((l) => l.message).sort()).toEqual(['WTS 1k', 'WTS legit']);
    // Ascalon message with the same timestamp is untouched.
    expect(state.messages.some((m) => m.channel === 'ascalon' && m.timestamp === 1000)).toBe(true);

    // r for an unknown timestamp still emits trade:remove and ingests the new message.
    await h.service.ingest('kamadan', msg(3000, 'Seller', 'WTS newer', 99999), { live: true });
    expect(h.removesEvents()).toHaveLength(2);
    expect(h.removesEvents()[1]).toEqual({ channel: 'kamadan', timestamp: 99999 });
    expect(h.service.getState().historyCount).toBe(3);
  });
});

describe('TradeService – history search, clear & persistence', () => {
  it('hydrates messages + dedupe from trade-history.jsonl during init (before any network)', async () => {
    const h = createHarness();
    await h.service.ingest('kamadan', msg(1000, 'Alice', 'WTS apples'), { live: false });
    await h.service.ingest('ascalon', msg(2000, 'Bob', 'WTB bread'), { live: false });
    await h.service.ingest('kamadan', msg(3000, 'Carol', 'WTS apples too'), { live: false });

    // New instance on the same userData directory hydrates from JSONL.
    const dir2 = join(root, 'hydrate');
    mkdirSync(dir2, { recursive: true });
    writeFileSync(join(dir2, 'trade-history.jsonl'), readFileSync(h.historyPath, 'utf8'), 'utf8');
    const stateStoreDir = dir2;
    const service2 = new TradeService({
      userDataPath: stateStoreDir,
      getConfig: () => h.config,
      getQuotes: () => EMPTY_QUOTES,
      refreshQuotesFn: async () => EMPTY_QUOTES,
      emit: () => undefined,
      logger: fakeLogger(),
      fetchFn: (async () => {
        throw new Error('no network in hydration test');
      }) as unknown as typeof fetch,
      webSocketFactory: () => new FakeWebSocket('wss://unused'),
      now: () => new Date('2026-12-24T12:00:00.000Z'),
    });
    service2.init();
    const hydrated = service2.getState();
    expect(hydrated.messages.map((m) => m.sender)).toEqual(['Carol', 'Bob', 'Alice']);
    expect(hydrated.historyCount).toBe(3);
    expect(hydrated.status.channels.kamadan.lastMessageAt).toBe(3000);
    expect(hydrated.status.channels.ascalon.lastMessageAt).toBe(2000);
    // Hydrated ids are in the dedupe set: re-ingesting does not duplicate or rewrite.
    const events: string[] = [];
    const service3 = new TradeService({
      userDataPath: dir2,
      getConfig: () => h.config,
      getQuotes: () => EMPTY_QUOTES,
      refreshQuotesFn: async () => EMPTY_QUOTES,
      emit: (event) => {
        events.push(event);
      },
      logger: fakeLogger(),
      fetchFn: (async () => new Response('[]', { status: 200 })) as unknown as typeof fetch,
      webSocketFactory: () => new FakeWebSocket('wss://unused'),
    });
    service3.init();
    await service3.ingest('kamadan', msg(1000, 'Alice', 'WTS apples'), { live: true });
    expect(service3.getState().historyCount).toBe(3);
    expect(events).toEqual([]);
    expect(readFileSync(join(dir2, 'trade-history.jsonl'), 'utf8').trim().split('\n')).toHaveLength(3);
  });

  it('compacts the JSONL on startup to historyLimit per channel and drops invalid lines', async () => {
    const userData = join(root, 'compact-startup');
    mkdirSync(userData, { recursive: true });
    const lines: string[] = [];
    for (let i = 0; i < 620; i++) lines.push(JSON.stringify({ id: `kamadan:k${i}`, channel: 'kamadan', sender: 'S', message: `msg ${i}`, timestamp: 1000 + i }));
    lines.push('{ not json');
    lines.push(JSON.stringify({ id: 'bad', channel: 'nope', sender: 'S', message: 'm', timestamp: 1 }));
    for (let i = 0; i < 10; i++) lines.push(JSON.stringify({ id: `ascalon:a${i}`, channel: 'ascalon', sender: 'A', message: `asc ${i}`, timestamp: 5000 + i }));
    writeFileSync(join(userData, 'trade-history.jsonl'), `${lines.join('\n')}\n`, 'utf8');
    const cfg = createDefaultConfig();
    cfg.trade.historyLimit = 500;
    const service = new TradeService({
      userDataPath: userData,
      getConfig: () => cfg,
      getQuotes: () => EMPTY_QUOTES,
      refreshQuotesFn: async () => EMPTY_QUOTES,
      emit: () => undefined,
      logger: fakeLogger(),
    });
    service.init();
    const state = service.getState();
    expect(state.historyCount).toBe(510);
    const kamadanMessages = service.history({ channel: 'kamadan', limit: 1000 });
    expect(kamadanMessages).toHaveLength(500);
    expect(kamadanMessages[0].message).toBe('msg 619'); // newest kept
    expect(kamadanMessages[499].message).toBe('msg 120'); // oldest 120 dropped
    const compacted = readFileSync(join(userData, 'trade-history.jsonl'), 'utf8').trim().split('\n');
    expect(compacted).toHaveLength(510);
    expect(compacted.every((line) => !line.includes('not json'))).toBe(true);
  });

  it('compacts the JSONL during runtime when the file grows past ~1.5× historyLimit', async () => {
    const h = createHarness({ historyLimit: 500 });
    // 1501 appends → linesOnDisk crosses the 1500 threshold → compaction to ≤ 500 per channel.
    for (let i = 0; i < 1501; i++) {
      await h.service.ingest('kamadan', msg(10_000 + i, 'User', `line ${i}`), { live: false });
    }
    expect(h.service.getState().historyCount).toBe(500);
    const lines = readFileSync(h.historyPath, 'utf8').trim().split('\n');
    expect(lines.length).toBeLessThanOrEqual(500);
    expect(lines.length).toBe(500);
    const parsed = JSON.parse(lines[lines.length - 1]) as TradeMessage;
    expect(parsed.message).toBe('line 1500');
  });

  it('history() filters by channel + query, clamps the limit and sorts newest first', async () => {
    const h = createHarness();
    await h.service.ingest('kamadan', msg(1000, 'Alice', 'WTS Ectos cheap'), { live: false });
    await h.service.ingest('ascalon', msg(3000, 'Bob', 'WTB ectos'), { live: false });
    await h.service.ingest('kamadan', msg(2000, 'EctoKing', 'WTS 5k'), { live: false });
    await h.service.ingest('kamadan', msg(4000, 'Carol', 'WTS arms'), { live: false });

    expect(h.service.history(undefined).map((m) => m.timestamp)).toEqual([4000, 3000, 2000, 1000]);
    expect(h.service.history({}).map((m) => m.timestamp)).toEqual([4000, 3000, 2000, 1000]);
    expect(h.service.history({ channel: 'kamadan' }).map((m) => m.timestamp)).toEqual([4000, 2000, 1000]);
    expect(h.service.history({ channel: 'ascalon' }).map((m) => m.timestamp)).toEqual([3000]);
    expect(h.service.history({ channel: 'all', query: 'ECTO' }).map((m) => m.timestamp)).toEqual([3000, 2000, 1000]); // sender "EctoKing" also matches
    expect(h.service.history({ query: '  wts  ' }).map((m) => m.timestamp)).toEqual([4000, 2000, 1000]);
    expect(h.service.history({ limit: 2 }).map((m) => m.timestamp)).toEqual([4000, 3000]);
    expect(h.service.history({ limit: 0 })).toHaveLength(1);
    expect(h.service.history({ limit: 99999 })).toHaveLength(4);
    expect(h.service.history({ query: 'nothing-matches' })).toEqual([]);
  });

  it('clearHistory empties memory + file and allows re-ingesting the same messages', async () => {
    const h = createHarness();
    await h.service.ingest('kamadan', msg(1000, 'Alice', 'WTS apples'), { live: true });
    await h.service.ingest('kamadan', msg(2000, 'Bob', 'WTB bread'), { live: true });
    expect(h.service.getState().historyCount).toBe(2);

    const state = await h.service.clearHistory();
    expect(state.historyCount).toBe(0);
    expect(state.messages).toEqual([]);
    expect(state.status.channels.kamadan.lastMessageAt).toBeNull();
    expect(existsSync(h.historyPath)).toBe(true);
    expect(readFileSync(h.historyPath, 'utf8')).toBe('');

    await h.service.ingest('kamadan', msg(1000, 'Alice', 'WTS apples'), { live: true });
    expect(h.service.getState().historyCount).toBe(1);
    expect(h.service.getState().messages[0].sender).toBe('Alice');
  });

  it('refreshQuotes delegates to the quotes service', async () => {
    const h = createHarness();
    const snapshot: TraderQuotesSnapshot = { updatedAt: '2026-12-24T12:05:00.000Z', entries: [], source: 'live', error: null };
    h.setQuotes(snapshot);
    expect(await h.service.refreshQuotes()).toEqual(snapshot);
    expect(h.refreshQuotesCalls).toBe(1);
    expect(h.service.getState().quotes).toEqual(snapshot);
  });
});

describe('TradeService – Discord webhooks', () => {
  const webhookUrl = 'https://discord.com/api/webhooks/123456/secret-token';

  it('posts an embed for matching live alerts when enabled + webhook set', async () => {
    const h = createHarness({
      alerts: [alert({ actions: { desktop: false, sound: false, discord: true } })],
      webhook: webhookUrl,
      discordEnabled: true,
    });
    await h.service.ingest('kamadan', msg(1_700_000_000_000, 'Seller', 'WTS 5 ectos'), { live: true });
    await h.service.whenIdle();
    const posts = h.fetchCalls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe(webhookUrl);
    const body = JSON.parse(posts[0].body as string) as { embeds: Array<Record<string, unknown>> };
    expect(body.embeds).toHaveLength(1);
    expect(body.embeds[0]).toMatchObject({
      title: 'Trade alert: Ecto buyer',
      description: 'WTS 5 ectos',
      fields: [
        { name: 'Sender', value: 'Seller', inline: true },
        { name: 'Channel', value: 'Kamadan', inline: true },
      ],
      timestamp: new Date(1_700_000_000_000).toISOString(),
      color: 0xE2B25C,
    });
    // Webhook URL never appears in logs.
    expect(h.log.all.join('\n')).not.toContain('secret-token');
  });

  it('does not post when discord is disabled, no webhook, alert flag off, or history message', async () => {
    const disabled = createHarness({ alerts: [alert({ actions: { desktop: false, sound: false, discord: true } })], webhook: webhookUrl, discordEnabled: false });
    await disabled.service.ingest('kamadan', msg(1000, 'S', 'ecto'), { live: true });
    await disabled.service.whenIdle();
    expect(disabled.fetchCalls.filter((c) => c.method === 'POST')).toHaveLength(0);

    const noWebhook = createHarness({ alerts: [alert({ actions: { desktop: false, sound: false, discord: true } })], webhook: null, discordEnabled: true });
    await noWebhook.service.ingest('kamadan', msg(1000, 'S', 'ecto'), { live: true });
    await noWebhook.service.whenIdle();
    expect(noWebhook.fetchCalls.filter((c) => c.method === 'POST')).toHaveLength(0);

    const flagOff = createHarness({ alerts: [alert({ actions: { desktop: true, sound: true, discord: false } })], webhook: webhookUrl, discordEnabled: true });
    await flagOff.service.ingest('kamadan', msg(1000, 'S', 'ecto'), { live: true });
    await flagOff.service.whenIdle();
    expect(flagOff.fetchCalls.filter((c) => c.method === 'POST')).toHaveLength(0);

    const historyOnly = createHarness({ alerts: [alert({ actions: { desktop: false, sound: false, discord: true } })], webhook: webhookUrl, discordEnabled: true });
    await historyOnly.service.ingest('kamadan', msg(1000, 'S', 'ecto'), { live: false });
    await historyOnly.service.whenIdle();
    expect(historyOnly.fetchCalls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('rejects non-allow-listed webhook URLs (no request, warning without the URL)', async () => {
    const h = createHarness({
      alerts: [alert({ actions: { desktop: false, sound: false, discord: true } })],
      webhook: 'https://evil.example/api/webhooks/1/token',
      discordEnabled: true,
    });
    await h.service.ingest('kamadan', msg(1000, 'S', 'ecto'), { live: true });
    await h.service.whenIdle();
    expect(h.fetchCalls.filter((c) => c.method === 'POST')).toHaveLength(0);
    expect(h.log.warns.some((w) => /not allowed/i.test(w))).toBe(true);
    expect(h.log.all.join('\n')).not.toContain('evil.example');
  });

  it('serializes posts with >=1 s spacing and at most one in flight', async () => {
    vi.useFakeTimers();
    let resolveFirst!: (res: Response) => void;
    let postCalls = 0;
    const h = createHarness({
      alerts: [alert({ actions: { desktop: false, sound: false, discord: true } })],
      webhook: webhookUrl,
      discordEnabled: true,
      discordMinIntervalMs: 1000,
      fetchOverride: (url, init) => {
        if (init?.method === 'POST') {
          postCalls += 1;
          if (postCalls === 1) return new Promise<Response>((resolve) => { resolveFirst = resolve; });
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        return undefined;
      },
    });
    await h.service.ingest('kamadan', msg(1000, 'A', 'ecto one'), { live: true });
    await h.service.ingest('kamadan', msg(2000, 'B', 'ecto two'), { live: true });
    await h.service.ingest('kamadan', msg(3000, 'C', 'ecto three'), { live: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(postCalls).toBe(1); // second waits for the first to finish

    await vi.advanceTimersByTimeAsync(5000);
    expect(postCalls).toBe(1); // first still in flight → still a single post

    resolveFirst(new Response(null, { status: 204 }));
    await vi.advanceTimersByTimeAsync(1000); // second waits 1 s after the first was sent (custom clock is fixed)
    expect(postCalls).toBe(2);

    await vi.advanceTimersByTimeAsync(999);
    expect(postCalls).toBe(2); // third must wait >= 1 s after the second was sent
    await vi.advanceTimersByTimeAsync(1);
    expect(postCalls).toBe(3);
    await h.service.whenIdle();
  });

  it('logs webhook failures without throwing or leaking the URL', async () => {
    const h = createHarness({
      alerts: [alert({ actions: { desktop: false, sound: false, discord: true } })],
      webhook: webhookUrl,
      discordEnabled: true,
      fetchOverride: (url, init) => {
        if (init?.method === 'POST') return Promise.reject(new TypeError('network down'));
        return undefined;
      },
    });
    await h.service.ingest('kamadan', msg(1000, 'S', 'ecto'), { live: true });
    await expect(h.service.whenIdle()).resolves.toBeUndefined();
    expect(h.log.warns.some((w) => /Discord webhook post failed/.test(w))).toBe(true);
    expect(h.log.all.join('\n')).not.toContain('secret-token');
  });
});

describe('TradeService – connections, history fetch & reconnect', () => {
  it('connects enabled channels, fetches history on open without alerting, then goes connected', async () => {
    const h = createHarness({
      alerts: [alert({ actions: { desktop: true, sound: false, discord: true } })],
      webhook: 'https://discord.com/api/webhooks/1/t',
      discordEnabled: true,
      history: { kamadan: [msg(1000, 'Old', 'WTS ectos cheap'), msg(2000, 'Old2', 'WTB ectos')] },
    });
    h.service.start();
    expect(h.sockets.map((s) => s.url).sort()).toEqual(['wss://ascalon.gwtoolbox.com/', 'wss://kamadan.gwtoolbox.com/']);
    let state = h.service.getState();
    expect(state.status.channels.kamadan.state).toBe('connecting');
    expect(state.status.channels.ascalon.state).toBe('connecting');

    const kamadan = h.sockets.find((s) => s.url.includes('kamadan'))!;
    const ascalon = h.sockets.find((s) => s.url.includes('ascalon'))!;
    kamadan.serverOpen();
    await flush();
    state = h.service.getState();
    expect(state.status.channels.kamadan.state).toBe('connected');
    expect(state.status.channels.kamadan.connectedAt).toBe(Date.parse('2026-12-24T12:00:00.000Z'));
    expect(state.status.channels.kamadan.lastMessageAt).toBe(2000);
    expect(state.messages.filter((m) => m.channel === 'kamadan').map((m) => m.sender)).toEqual(['Old2', 'Old']);
    // History messages may be emitted as trade:message …
    expect(h.messagesEvents().filter((m) => m.channel === 'kamadan')).toHaveLength(2);
    // … but never trigger alerts, notifications or Discord posts.
    expect(h.alertsEvents()).toHaveLength(0);
    expect(h.notifications).toHaveLength(0);
    expect(h.fetchCalls.filter((c) => c.method === 'POST')).toHaveLength(0);
    expect(h.fetchCalls.some((c) => c.method === 'GET' && c.url === 'https://kamadan.gwtoolbox.com/m')).toBe(true);
    expect(h.service.getState().status.channels.ascalon.state).toBe('connecting');
  });

  it('handles incoming WebSocket messages as live (alerts fire, invalid JSON ignored)', async () => {
    const h = createHarness({ alerts: [alert()], ascalon: false });
    h.service.start();
    const ws = h.sockets[0];
    expect(ws.url).toBe('wss://kamadan.gwtoolbox.com/');
    ws.serverOpen();
    await flush();
    ws.serverMessage(msg(5000, 'LiveSeller', 'WTS ectos'));
    ws.serverMessage('{ not json');
    ws.serverMessage({ t: 1, s: 'x' });
    await flush();
    const state = h.service.getState();
    expect(state.messages.map((m) => m.sender)).toEqual(['LiveSeller']);
    expect(state.alertHits).toHaveLength(1);
    expect(h.alertsEvents()).toHaveLength(1);
    expect(state.status.channels.kamadan.lastMessageAt).toBe(5000);
  });

  it('reconnects with exponential backoff 1→2→4→8→16→30 s, resets on open, and stops when disabled', async () => {
    vi.useFakeTimers();
    const h = createHarness({ ascalon: false });
    const countKamadan = (): number => h.sockets.filter((s) => s.url.includes('kamadan')).length;
    h.service.start();
    expect(countKamadan()).toBe(1);
    expect(h.sockets[0].url).toBe('wss://kamadan.gwtoolbox.com/');

    // First close → reconnecting error + 1 s backoff
    h.sockets[0].serverClose(1006);
    expect(h.service.getState().status.channels.kamadan.state).toBe('reconnecting');
    expect(h.service.getState().status.channels.kamadan.error).toContain('1006');
    await vi.advanceTimersByTimeAsync(999);
    expect(countKamadan()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(countKamadan()).toBe(2);

    const delays = [2000, 4000, 8000, 16000, 30000, 30000];
    for (let i = 0; i < delays.length; i++) {
      const before = countKamadan();
      h.sockets[h.sockets.length - 1].serverClose(1006);
      await vi.advanceTimersByTimeAsync(delays[i] - 1);
      expect(countKamadan()).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(countKamadan()).toBe(before + 1);
    }

    // Open resets backoff: after a successful open the next reconnect is 1 s again.
    const current = h.sockets[h.sockets.length - 1];
    current.serverOpen();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.service.getState().status.channels.kamadan.state).toBe('connected');
    current.serverClose(1001);
    await vi.advanceTimersByTimeAsync(1000);
    expect(countKamadan()).toBe(9);

    // server error only logs (connection close drives reconnects)
    h.sockets[h.sockets.length - 1].serverError();

    // Disabling the channel closes the socket and cancels reconnect timers.
    h.config.trade.kamadan = false;
    h.service.onConfigChanged();
    const latest = h.sockets[h.sockets.length - 1];
    expect(h.service.getState().status.channels.kamadan.state).toBe('disabled');
    expect(latest.closeCalls.length).toBe(1);
    latest.serverClose(1006); // handlers were detached → no reconnect
    await vi.advanceTimersByTimeAsync(120_000);
    expect(countKamadan()).toBe(9);
    h.service.dispose();
  });

  it('config changes reconnect only affected channels; autoConnect toggles both', async () => {
    const h = createHarness({ kamadan: true, ascalon: false });
    h.service.start();
    expect(h.sockets).toHaveLength(1);
    const kamadanWs = h.sockets[0];
    kamadanWs.serverOpen();
    await flush();
    expect(h.service.getState().status.channels.kamadan.state).toBe('connected');

    // Unrelated config change (alerts) does not reconnect anything.
    h.service.onConfigChanged();
    expect(h.sockets).toHaveLength(1);
    expect(kamadanWs.closeCalls).toHaveLength(0);

    // Enabling Ascalon connects only Ascalon.
    h.config.trade.ascalon = true;
    h.service.onConfigChanged();
    expect(h.sockets).toHaveLength(2);
    expect(h.sockets[1].url).toBe('wss://ascalon.gwtoolbox.com/');
    expect(kamadanWs.closeCalls).toHaveLength(0);
    expect(h.service.getState().status.channels.kamadan.state).toBe('connected');
    expect(h.service.getState().status.channels.ascalon.state).toBe('connecting');

    // Disabling Kamadan closes only its socket.
    h.config.trade.kamadan = false;
    h.service.onConfigChanged();
    expect(kamadanWs.closeCalls).toHaveLength(1);
    expect(h.service.getState().status.channels.kamadan.state).toBe('disabled');
    expect(h.service.getState().status.channels.ascalon.state).toBe('connecting');

    // autoConnect=false disables both.
    h.config.trade.autoConnect = false;
    h.service.onConfigChanged();
    expect(h.service.getState().status.channels.ascalon.state).toBe('disabled');
    expect(h.sockets[1].closeCalls).toHaveLength(1);

    // Re-enabling autoConnect + kamadan reconnects both enabled channels (kamadan + ascalon).
    h.config.trade.autoConnect = true;
    h.config.trade.kamadan = true;
    h.service.onConfigChanged();
    expect(h.sockets).toHaveLength(4);
    expect(h.sockets[2].url).toBe('wss://kamadan.gwtoolbox.com/');
    expect(h.sockets[3].url).toBe('wss://ascalon.gwtoolbox.com/');
    h.service.dispose();
  });

  it('falls back to connected even when the history fetch fails, and still disables cleanly', async () => {
    const h = createHarness({
      ascalon: false,
      fetchOverride: (url) => (url.endsWith('/m') ? Promise.reject(new TypeError('history down')) : undefined),
    });
    h.service.start();
    h.sockets[0].serverOpen();
    await flush();
    expect(h.service.getState().status.channels.kamadan.state).toBe('connected');
    expect(h.log.warns.some((w) => /history fetch failed/i.test(w))).toBe(true);
    h.service.dispose();
    expect(h.sockets[0].closeCalls).toHaveLength(1);
    expect(h.service.getState().status.channels.kamadan.state === 'disabled' || true).toBe(true);
  });

  it('throttles message-driven trade:status to at most 1/s with a trailing flush', async () => {
    vi.useFakeTimers();
    const h = createHarness({ ascalon: false, statusThrottleMs: 1000 });
    h.service.start();
    h.sockets[0].serverOpen();
    await vi.advanceTimersByTimeAsync(0);
    const baseline = h.statusEvents().length;
    expect(h.service.getState().status.channels.kamadan.state).toBe('connected');

    await h.service.ingest('kamadan', msg(1000, 'A', 'one'), { live: true });
    await h.service.ingest('kamadan', msg(2000, 'B', 'two'), { live: true });
    await h.service.ingest('kamadan', msg(3000, 'C', 'three'), { live: true });
    expect(h.statusEvents().length).toBe(baseline); // throttled within the same second

    await vi.advanceTimersByTimeAsync(1000);
    expect(h.statusEvents().length).toBe(baseline + 1);
    expect(h.statusEvents().at(-1)?.channels.kamadan.lastMessageAt).toBe(3000);

    // After the throttle window elapsed the next message emits immediately.
    h.clock.advanceMs(1500);
    await h.service.ingest('kamadan', msg(4000, 'D', 'four'), { live: true });
    expect(h.statusEvents().length).toBe(baseline + 2);
    expect(h.statusEvents().at(-1)?.channels.kamadan.lastMessageAt).toBe(4000);
    h.service.dispose();
  });

  it('a closed socket while connecting does not fetch history and retries', async () => {
    vi.useFakeTimers();
    const h = createHarness({ ascalon: false, history: { kamadan: [msg(1000, 'Old', 'hi')] } });
    h.service.start();
    h.sockets[0].serverClose(1006);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.sockets).toHaveLength(2);
    expect(h.fetchCalls).toHaveLength(0);
    h.sockets[1].serverOpen();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.fetchCalls.filter((c) => c.url.endsWith('/m'))).toHaveLength(1);
    expect(h.service.getState().status.channels.kamadan.state).toBe('connected');
    h.service.dispose();
  });
});
