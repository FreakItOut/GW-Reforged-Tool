import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  AppConfig,
  ChannelStatus,
  TraderQuotesSnapshot,
  TradeAlert,
  TradeAlertHit,
  TradeChannel,
  TradeMessage,
  TradePriceHistory,
  TradeState,
  TradeStatus,
} from '@shared/contracts';
import { matchesAlertRule, TRADE_CHANNEL_LABELS } from '@shared/domain/trade';
import { clampInt, errorMessage, isPlainObject } from '@shared/domain/util';
import type { EmitFn, LoggerLike } from './common';
import { noopEmit, SerialQueue, shortError } from './common';
import type { NotifyInput } from './notificationService';
import { writeFileSyncAtomic } from './fsUtil';
import { DISCORD_USER_AGENT as USER_AGENT, DiscordWebhookQueue } from './discordWebhook';

export { isAllowedWebhookUrl } from './discordWebhook';

export const TRADE_CHANNELS: readonly TradeChannel[] = Object.freeze(['kamadan', 'ascalon']);
const HISTORY_FETCH_TIMEOUT_MS = 10_000;
const RECENT_MESSAGES_CAP = 400;
const ALERT_HITS_CAP = 50;

/** Minimal WebSocket surface used by the service (global WebSocket or a test fake). */
export interface WebSocketLike {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  close(code?: number, reason?: string): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export interface RawTradePayload {
  /** Epoch milliseconds. */
  t: number;
  s: string;
  m: string;
  /** Retract/replace pointer: epoch ms of the message being replaced, or null. */
  r: number | null;
}

/** Deterministic message id: `<channel>:<sha1(channel|t|s|m).slice(0,16)>`. */
export function tradeMessageId(channel: TradeChannel, t: number, s: string, m: string): string {
  const digest = createHash('sha1').update(`${channel}|${t}|${s}|${m}`).digest('hex').slice(0, 16);
  return `${channel}:${digest}`;
}

/** Validate and normalize a raw `{t,s,m,r?}` trade payload. Returns null for invalid payloads. */
export function parseRawTradePayload(raw: unknown): RawTradePayload | null {
  if (!isPlainObject(raw)) return null;
  const tRaw = raw.t;
  let t: number;
  if (typeof tRaw === 'number') t = tRaw;
  else if (typeof tRaw === 'string' && tRaw.trim() !== '') t = Number(tRaw);
  else return null;
  if (!Number.isFinite(t) || t <= 0) return null;
  const s = raw.s;
  const m = raw.m;
  if (typeof s !== 'string' || s.length === 0) return null;
  if (typeof m !== 'string' || m.length === 0) return null;
  let r: number | null = null;
  const rRaw = raw.r;
  if (typeof rRaw === 'number' && Number.isFinite(rRaw) && rRaw > 0) r = rRaw;
  else if (typeof rRaw === 'string' && rRaw.trim() !== '' && Number.isFinite(Number(rRaw)) && Number(rRaw) > 0) r = Number(rRaw);
  return { t, s, m, r };
}

function sanitizeStoredMessage(raw: unknown): TradeMessage | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== 'string' || raw.id.length === 0) return null;
  if (raw.channel !== 'kamadan' && raw.channel !== 'ascalon') return null;
  if (typeof raw.sender !== 'string' || raw.sender.length === 0) return null;
  if (typeof raw.message !== 'string' || raw.message.length === 0) return null;
  if (typeof raw.timestamp !== 'number' || !Number.isFinite(raw.timestamp) || raw.timestamp <= 0) return null;
  return { id: raw.id, channel: raw.channel, sender: raw.sender, message: raw.message, timestamp: raw.timestamp };
}

interface ChannelRuntime {
  channel: TradeChannel;
  /** Ascending by timestamp (oldest first). */
  messages: TradeMessage[];
  dedupe: Set<string>;
  status: ChannelStatus;
  ws: WebSocketLike | null;
  wsToken: number;
  closedByApp: boolean;
  reconnectTimer: NodeJS.Timeout | null;
  backoffMs: number;
  queue: SerialQueue;
}

export interface TradeServiceOptions {
  userDataPath: string;
  getConfig: () => AppConfig;
  getQuotes: () => TraderQuotesSnapshot;
  refreshQuotesFn: () => Promise<TraderQuotesSnapshot>;
  /** Reads the 7–14 day trader price history from the quotes service. */
  getPriceHistory?: (payload: unknown) => TradePriceHistory;
  getDiscordWebhook?: () => string | null;
  notificationService?: { notify(input: NotifyInput): unknown };
  emit?: EmitFn;
  logger?: LoggerLike;
  fetchFn?: typeof fetch;
  webSocketFactory?: WebSocketFactory;
  now?: () => Date;
  statusThrottleMs?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  discordMinIntervalMs?: number;
  webhookTimeoutMs?: number;
  historyFetchTimeoutMs?: number;
}

function defaultWebSocketFactory(url: string): WebSocketLike {
  const Ctor = (globalThis as { WebSocket?: new (target: string) => unknown }).WebSocket;
  if (!Ctor) throw new Error('WebSocket is not available in this runtime');
  return new Ctor(url) as WebSocketLike;
}

function initialStatus(channel: TradeChannel): ChannelStatus {
  return { channel, state: 'disabled', lastMessageAt: null, connectedAt: null, error: null };
}

/**
 * Trade chat service: per-channel WebSocket clients (Kamadan/Ascalon), REST history backfill,
 * JSONL persistence + compaction, deterministic dedupe, live-only alert evaluation (notification
 * center + desktop toast + Discord webhook) and `r` retraction handling.
 */
export class TradeService {
  readonly historyPath: string;
  private readonly options: TradeServiceOptions;
  private readonly emit: EmitFn;
  private readonly logger?: LoggerLike;
  private readonly fetchFn: typeof fetch;
  private readonly wsFactory: WebSocketFactory;
  private readonly now: () => Date;
  private readonly channels: Record<TradeChannel, ChannelRuntime>;
  private readonly alertHits: TradeAlertHit[] = [];
  private initialized = false;
  private started = false;
  private disposed = false;
  private linesOnDisk = 0;
  private statusThrottleTimer: NodeJS.Timeout | null = null;
  private lastStatusEmitAt = -Infinity;
  private readonly webhookQueue: DiscordWebhookQueue;
  private inFlightRequests = new Set<AbortController>();

  constructor(options: TradeServiceOptions) {
    this.options = options;
    this.emit = options.emit ?? noopEmit;
    this.logger = options.logger;
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.wsFactory = options.webSocketFactory ?? defaultWebSocketFactory;
    this.now = options.now ?? (() => new Date());
    this.historyPath = join(options.userDataPath, 'trade-history.jsonl');
    this.webhookQueue = new DiscordWebhookQueue({
      getConfig: options.getConfig,
      getDiscordWebhook: options.getDiscordWebhook,
      fetchFn: this.fetchFn,
      logger: this.logger,
      now: this.now,
      isDisposed: () => this.disposed,
      minIntervalMs: options.discordMinIntervalMs ?? 1000,
      timeoutMs: options.webhookTimeoutMs ?? 8000,
      notAllowedWarning: 'Discord webhook URL is not allowed; skipping trade alert post',
    });
    this.channels = {
      kamadan: this.createChannel('kamadan'),
      ascalon: this.createChannel('ascalon'),
    };
  }

  private createChannel(channel: TradeChannel): ChannelRuntime {
    return {
      channel,
      messages: [],
      dedupe: new Set<string>(),
      status: initialStatus(channel),
      ws: null,
      wsToken: 0,
      closedByApp: false,
      reconnectTimer: null,
      backoffMs: this.options.reconnectBaseMs ?? 1000,
      queue: new SerialQueue(),
    };
  }

  private get baseBackoffMs(): number {
    return this.options.reconnectBaseMs ?? 1000;
  }

  private get maxBackoffMs(): number {
    return this.options.reconnectMaxMs ?? 30_000;
  }

  // ── lifecycle ────────────────────────────────────────────────────────────

  /** Hydrate persisted history before any network activity (bootstrap-safe, synchronous). */
  init(): void {
    if (this.initialized) return;
    this.initialized = true;
    this.loadHistoryFromDisk();
  }

  /** Connect channels according to config (idempotent). */
  start(): void {
    if (this.disposed) return;
    if (!this.initialized) this.init();
    this.started = true;
    this.applyConfig();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.started = false;
    for (const ch of Object.values(this.channels)) {
      ch.closedByApp = true;
      this.clearReconnect(ch);
      this.closeSocket(ch, 'Application shutting down');
    }
    if (this.statusThrottleTimer) {
      clearTimeout(this.statusThrottleTimer);
      this.statusThrottleTimer = null;
    }
    for (const controller of this.inFlightRequests) {
      try {
        controller.abort();
      } catch {
        /* ignore */
      }
    }
    this.inFlightRequests.clear();
  }

  /** Apply config changes: reconnect/disconnect only affected channels, trim history limits. */
  onConfigChanged(): void {
    if (this.disposed) return;
    this.applyConfig();
  }

  private isDesired(channel: TradeChannel): boolean {
    if (!this.started || this.disposed) return false;
    try {
      const trade = this.options.getConfig().trade;
      return trade.autoConnect === true && trade[channel] === true;
    } catch {
      return false;
    }
  }

  private historyLimit(): number {
    try {
      return clampInt(this.options.getConfig().trade.historyLimit, 500, 20000, 5000);
    } catch {
      return 5000;
    }
  }

  private applyConfig(): void {
    const limit = this.historyLimit();
    for (const ch of Object.values(this.channels)) {
      // Enforce a lowered history limit in memory.
      while (ch.messages.length > limit) {
        const removed = ch.messages.shift();
        if (removed) ch.dedupe.delete(removed.id);
      }
      const desired = this.isDesired(ch.channel);
      if (desired) {
        if (ch.ws || ch.reconnectTimer) continue; // already connected / connecting / waiting to retry
        if (ch.status.state === 'connected' || ch.status.state === 'connecting') continue;
        ch.backoffMs = this.baseBackoffMs;
        this.connectChannel(ch);
      } else if (ch.ws || ch.reconnectTimer || ch.status.state !== 'disabled') {
        ch.closedByApp = true;
        this.clearReconnect(ch);
        this.closeSocket(ch, 'Channel disabled');
        ch.status = { channel: ch.channel, state: 'disabled', lastMessageAt: ch.status.lastMessageAt, connectedAt: null, error: null };
        this.emitStatus(true);
      } else if (!ch.closedByApp) {
        ch.closedByApp = true; // stays disabled
      }
    }
  }

  // ── connections ──────────────────────────────────────────────────────────

  private connectChannel(ch: ChannelRuntime): void {
    if (this.disposed) return;
    ch.closedByApp = false;
    ch.status = {
      channel: ch.channel,
      state: 'connecting',
      lastMessageAt: ch.status.lastMessageAt,
      connectedAt: null,
      error: null,
    };
    this.emitStatus(true);
    let ws: WebSocketLike;
    try {
      ws = this.wsFactory(`wss://${ch.channel}.gwtoolbox.com/`);
    } catch (err) {
      ch.status = {
        channel: ch.channel,
        state: 'reconnecting',
        lastMessageAt: ch.status.lastMessageAt,
        connectedAt: null,
        error: `Connection failed: ${errorMessage(err)}`,
      };
      this.emitStatus(true);
      this.scheduleReconnect(ch);
      return;
    }
    ch.ws = ws;
    ch.wsToken += 1;
    const token = ch.wsToken;
    ws.onopen = () => {
      if (this.disposed || ch.ws !== ws || ch.wsToken !== token) return;
      void this.handleOpen(ch, ws, token);
    };
    ws.onmessage = (event) => {
      if (this.disposed || ch.ws !== ws || ch.wsToken !== token) return;
      let parsed: unknown;
      try {
        const data = event?.data;
        parsed = JSON.parse(typeof data === 'string' ? data : String(data));
      } catch {
        return;
      }
      void this.ingest(ch.channel, parsed, { live: true });
    };
    ws.onerror = () => {
      if (this.disposed || ch.ws !== ws || ch.wsToken !== token) return;
      this.logger?.warn(`Trade WebSocket error on ${ch.channel}`);
    };
    ws.onclose = (event) => {
      if (this.disposed || ch.ws !== ws || ch.wsToken !== token) return;
      this.handleClose(ch, ws, token, event);
    };
  }

  private async handleOpen(ch: ChannelRuntime, ws: WebSocketLike, token: number): Promise<void> {
    ch.backoffMs = this.baseBackoffMs;
    try {
      await this.fetchHistory(ch);
    } catch (err) {
      this.logger?.warn(`Trade history fetch failed for ${ch.channel}: ${shortError(err)}`);
    }
    if (this.disposed || ch.ws !== ws || ch.wsToken !== token) return;
    if (ch.closedByApp || !this.isDesired(ch.channel)) return;
    ch.status = {
      channel: ch.channel,
      state: 'connected',
      lastMessageAt: ch.status.lastMessageAt,
      connectedAt: this.now().getTime(),
      error: null,
    };
    this.emitStatus(true);
  }

  private handleClose(ch: ChannelRuntime, _ws: WebSocketLike, _token: number, event: unknown): void {
    ch.ws = null;
    if (this.disposed) return;
    if (ch.closedByApp || !this.isDesired(ch.channel)) {
      ch.status = { channel: ch.channel, state: 'disabled', lastMessageAt: ch.status.lastMessageAt, connectedAt: null, error: null };
      this.emitStatus(true);
      return;
    }
    const code = isPlainObject(event) && typeof event.code === 'number' ? event.code : 0;
    ch.status = {
      channel: ch.channel,
      state: 'reconnecting',
      lastMessageAt: ch.status.lastMessageAt,
      connectedAt: null,
      error: code ? `Connection closed (${code})` : 'Connection closed',
    };
    this.emitStatus(true);
    this.scheduleReconnect(ch);
  }

  private scheduleReconnect(ch: ChannelRuntime): void {
    if (this.disposed || ch.reconnectTimer || !this.isDesired(ch.channel)) return;
    const delay = ch.backoffMs;
    ch.backoffMs = Math.min(this.maxBackoffMs, Math.max(1, ch.backoffMs * 2));
    ch.reconnectTimer = setTimeout(() => {
      ch.reconnectTimer = null;
      if (this.disposed || !this.isDesired(ch.channel)) return;
      this.connectChannel(ch);
    }, delay);
    ch.reconnectTimer.unref?.();
  }

  private clearReconnect(ch: ChannelRuntime): void {
    if (ch.reconnectTimer) {
      clearTimeout(ch.reconnectTimer);
      ch.reconnectTimer = null;
    }
  }

  private closeSocket(ch: ChannelRuntime, reason: string): void {
    ch.wsToken += 1;
    const ws = ch.ws;
    ch.ws = null;
    if (!ws) return;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      ws.close(1000, reason);
    } catch {
      /* ignore close errors */
    }
  }

  private async fetchHistory(ch: ChannelRuntime): Promise<void> {
    const controller = new AbortController();
    this.inFlightRequests.add(controller);
    const timeoutMs = this.options.historyFetchTimeoutMs ?? HISTORY_FETCH_TIMEOUT_MS;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      const res = await this.fetchFn(`https://${ch.channel}.gwtoolbox.com/m`, {
        method: 'GET',
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as unknown;
      if (!Array.isArray(json)) throw new Error('Unexpected history payload');
      const limit = this.historyLimit();
      // Merge the newest part of the history (oldest first), never triggering alerts.
      for (const raw of json.slice(-limit)) {
        if (this.disposed) break;
        if (!isPlainObject(raw)) continue;
        await this.ingest(ch.channel, raw, { live: false });
      }
    } finally {
      clearTimeout(timer);
      this.inFlightRequests.delete(controller);
    }
  }

  // ── ingest ───────────────────────────────────────────────────────────────

  /** Normalized ingest entry point; processing per channel is serialized via a queue. */
  async ingest(channel: TradeChannel, raw: unknown, opts: { live: boolean }): Promise<void> {
    if (channel !== 'kamadan' && channel !== 'ascalon') return;
    const ch = this.channels[channel];
    return ch.queue.run(async () => this.ingestNow(ch, raw, opts.live));
  }

  private ingestNow(ch: ChannelRuntime, raw: unknown, live: boolean): void {
    if (this.disposed) return;
    const payload = parseRawTradePayload(raw);
    if (!payload) return;

    // `r` retracts/replaces an earlier message by timestamp before ingesting the new payload.
    if (payload.r !== null) {
      this.applyRetract(ch, payload.r);
    }

    const id = tradeMessageId(ch.channel, payload.t, payload.s, payload.m);
    if (ch.dedupe.has(id)) return;

    const message: TradeMessage = {
      id,
      channel: ch.channel,
      sender: payload.s,
      message: payload.m,
      timestamp: payload.t,
    };
    // Insert chronologically (stable for equal timestamps).
    let index = ch.messages.length;
    while (index > 0 && ch.messages[index - 1].timestamp > message.timestamp) index -= 1;
    ch.messages.splice(index, 0, message);
    ch.dedupe.add(id);

    const limit = this.historyLimit();
    while (ch.messages.length > limit) {
      const shifted = ch.messages.shift();
      if (shifted) ch.dedupe.delete(shifted.id);
    }

    this.appendMessageToDisk(message);
    if (ch.status.lastMessageAt === null || payload.t > ch.status.lastMessageAt) {
      ch.status.lastMessageAt = payload.t;
    }
    this.emit('trade:message', { ...message });
    this.maybeCompact();
    this.emitStatus(false);
    if (live) this.evaluateAlerts(message);
  }

  private applyRetract(ch: ChannelRuntime, timestampMs: number): void {
    const removed = ch.messages.filter((m) => m.timestamp === timestampMs);
    if (removed.length > 0) {
      ch.messages = ch.messages.filter((m) => m.timestamp !== timestampMs);
      for (const msg of removed) ch.dedupe.delete(msg.id);
      this.compactNow();
    }
    this.emit('trade:remove', { channel: ch.channel, timestamp: timestampMs });
  }

  // ── alerts / notifications / Discord ────────────────────────────────────

  private evaluateAlerts(message: TradeMessage): void {
    let config: AppConfig;
    try {
      config = this.options.getConfig();
    } catch {
      return;
    }
    const alerts: TradeAlert[] = Array.isArray(config.trade?.alerts) ? config.trade.alerts : [];
    for (const alert of alerts) {
      let matched = false;
      try {
        matched = matchesAlertRule(alert, message);
      } catch {
        matched = false;
      }
      if (!matched) continue;
      const hit: TradeAlertHit = {
        id: randomUUID(),
        alertId: alert.id,
        alertName: alert.name,
        message: { ...message },
        matchedAt: this.now().toISOString(),
        actions: { ...alert.actions },
      };
      this.alertHits.unshift(hit);
      if (this.alertHits.length > ALERT_HITS_CAP) this.alertHits.length = ALERT_HITS_CAP;
      this.emit('trade:alert', { ...hit, message: { ...hit.message }, actions: { ...hit.actions } });
      try {
        this.options.notificationService?.notify({
          kind: 'trade',
          title: `${alert.name} · ${TRADE_CHANNEL_LABELS[message.channel]}`,
          body: `${message.sender}: ${message.message}`,
          view: 'trade',
          desktop: alert.actions.desktop === true,
        });
      } catch (err) {
        this.logger?.warn('Trade alert notification failed', shortError(err));
      }
      if (alert.actions.discord === true) this.enqueueDiscord(alert, message);
    }
  }

  private enqueueDiscord(alert: TradeAlert, message: TradeMessage): void {
    const payload = {
      embeds: [
        {
          title: `Trade alert: ${alert.name}`,
          description: message.message.slice(0, 2000),
          fields: [
            { name: 'Sender', value: message.sender.slice(0, 256) || '-', inline: true },
            { name: 'Channel', value: TRADE_CHANNEL_LABELS[message.channel], inline: true },
          ],
          timestamp: new Date(message.timestamp).toISOString(),
          color: 0xe2b25c,
        },
      ],
    };
    this.webhookQueue.enqueue(payload);
  }

  /** Resolves when all queued Discord webhook posts settled (tests / shutdown). */
  whenIdle(): Promise<void> {
    return this.webhookQueue.whenIdle();
  }

  // ── persistence ──────────────────────────────────────────────────────────

  private loadHistoryFromDisk(): void {
    if (!existsSync(this.historyPath)) {
      this.linesOnDisk = 0;
      return;
    }
    let raw: string;
    try {
      raw = readFileSync(this.historyPath, 'utf8');
    } catch (err) {
      this.logger?.warn(`Unable to read trade history: ${shortError(err)}`);
      return;
    }
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const limit = this.historyLimit();
    let invalid = 0;
    let dropped = 0;
    const byChannel: Record<TradeChannel, TradeMessage[]> = { kamadan: [], ascalon: [] };
    const seenIds = new Set<string>();
    for (const line of lines) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        invalid += 1;
        continue;
      }
      const msg = sanitizeStoredMessage(parsed);
      if (!msg || seenIds.has(msg.id)) {
        invalid += 1;
        continue;
      }
      seenIds.add(msg.id);
      byChannel[msg.channel].push(msg);
    }
    for (const channel of TRADE_CHANNELS) {
      const ch = this.channels[channel];
      const sorted = byChannel[channel].sort((a, b) => a.timestamp - b.timestamp);
      const kept = sorted.slice(-limit);
      dropped += sorted.length - kept.length;
      ch.messages = kept;
      ch.dedupe = new Set(kept.map((m) => m.id));
      ch.status.lastMessageAt = kept.length > 0 ? kept[kept.length - 1].timestamp : null;
    }
    this.linesOnDisk = lines.length;
    if (invalid > 0 || dropped > 0) this.compactNow();
  }

  private appendMessageToDisk(message: TradeMessage): void {
    try {
      mkdirSync(dirname(this.historyPath), { recursive: true });
      appendFileSync(this.historyPath, `${JSON.stringify(message)}\n`, 'utf8');
      this.linesOnDisk += 1;
    } catch (err) {
      this.logger?.warn(`Failed to append to trade history: ${shortError(err)}`);
    }
  }

  private maybeCompact(): void {
    const limit = this.historyLimit();
    // Compact when the file grows beyond ~1.5× the allowed history for both channels.
    const threshold = Math.floor(limit * 2 * 1.5);
    if (this.linesOnDisk > threshold) this.compactNow();
  }

  /** Rewrite the JSONL file with the current in-memory history (newest limited per channel). */
  private compactNow(): void {
    const all: TradeMessage[] = [];
    for (const channel of TRADE_CHANNELS) all.push(...this.channels[channel].messages);
    all.sort((a, b) => a.timestamp - b.timestamp);
    const text = all.length > 0 ? `${all.map((m) => JSON.stringify(m)).join('\n')}\n` : '';
    try {
      writeFileSyncAtomic(this.historyPath, text);
      this.linesOnDisk = all.length;
    } catch (err) {
      this.logger?.warn(`Failed to compact trade history: ${shortError(err)}`);
    }
  }

  // ── RPC surface ──────────────────────────────────────────────────────────

  private buildStatus(): TradeStatus {
    return {
      channels: {
        kamadan: { ...this.channels.kamadan.status },
        ascalon: { ...this.channels.ascalon.status },
      },
      updatedAt: this.now().toISOString(),
    };
  }

  private emitStatus(force: boolean): void {
    if (this.disposed) return;
    const nowMs = this.now().getTime();
    const throttleMs = this.options.statusThrottleMs ?? 1000;
    if (force) {
      if (this.statusThrottleTimer) {
        clearTimeout(this.statusThrottleTimer);
        this.statusThrottleTimer = null;
      }
      this.lastStatusEmitAt = nowMs;
      this.emit('trade:status', this.buildStatus());
      return;
    }
    if (nowMs - this.lastStatusEmitAt >= throttleMs) {
      this.lastStatusEmitAt = nowMs;
      this.emit('trade:status', this.buildStatus());
      return;
    }
    if (!this.statusThrottleTimer) {
      const delay = Math.max(1, throttleMs - (nowMs - this.lastStatusEmitAt));
      this.statusThrottleTimer = setTimeout(() => {
        this.statusThrottleTimer = null;
        if (this.disposed) return;
        this.lastStatusEmitAt = this.now().getTime();
        this.emit('trade:status', this.buildStatus());
      }, delay);
      this.statusThrottleTimer.unref?.();
    }
  }

  getState(): TradeState {
    if (!this.initialized) this.init();
    const messages: TradeMessage[] = [];
    for (const channel of TRADE_CHANNELS) messages.push(...this.channels[channel].messages);
    messages.sort((a, b) => b.timestamp - a.timestamp);
    const historyCount = messages.length;
    return {
      status: this.buildStatus(),
      messages: messages.slice(0, RECENT_MESSAGES_CAP).map((m) => ({ ...m })),
      quotes: this.options.getQuotes(),
      alertHits: this.alertHits.slice(0, ALERT_HITS_CAP).map((h) => ({ ...h, message: { ...h.message }, actions: { ...h.actions } })),
      historyCount,
    };
  }

  /** Search persisted+in-memory messages. Newest first; limit default 200 (clamp 1..1000). */
  history(payload: unknown): TradeMessage[] {
    if (!this.initialized) this.init();
    const req = isPlainObject(payload) ? payload : {};
    const channel: TradeChannel | 'all' = req.channel === 'kamadan' || req.channel === 'ascalon' ? req.channel : 'all';
    const limit = clampInt(req.limit, 1, 1000, 200);
    const query = typeof req.query === 'string' ? req.query.trim().toLowerCase() : '';
    let all: TradeMessage[] = [];
    for (const name of TRADE_CHANNELS) {
      if (channel === 'all' || channel === name) all.push(...this.channels[name].messages);
    }
    if (query.length > 0) {
      all = all.filter((m) => m.sender.toLowerCase().includes(query) || m.message.toLowerCase().includes(query));
    }
    all.sort((a, b) => b.timestamp - a.timestamp);
    return all.slice(0, limit).map((m) => ({ ...m }));
  }

  refreshQuotes(): Promise<TraderQuotesSnapshot> {
    return this.options.refreshQuotesFn();
  }

  /** Persisted trader price history (`trade:priceHistory`); empty series when unavailable. */
  priceHistory(payload: unknown): TradePriceHistory {
    if (this.options.getPriceHistory) return this.options.getPriceHistory(payload);
    return { generatedAt: this.now().getTime(), days: 7, series: {} };
  }

  /** Clear in-memory messages + the persisted JSONL file (channels stay connected). */
  async clearHistory(): Promise<TradeState> {
    if (!this.initialized) this.init();
    await Promise.all(
      TRADE_CHANNELS.map((name) =>
        this.channels[name].queue.run(async () => {
          const ch = this.channels[name];
          ch.messages = [];
          ch.dedupe.clear();
          ch.status = { ...ch.status, lastMessageAt: null };
        }),
      ),
    );
    this.compactNow();
    this.emitStatus(true);
    return this.getState();
  }
}
