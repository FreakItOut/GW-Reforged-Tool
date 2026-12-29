import { join } from 'node:path';
import traderItemsJson from '@shared/data/trader-items.json';
import type {
  AppConfig,
  TradeQuoteAlert,
  TradeQuoteAlertEvent,
  TraderQuoteEntry,
  TraderQuoteGroup,
  TraderQuotesSnapshot,
  TradePriceHistory,
} from '@shared/contracts';
import { isPlainObject, errorMessage } from '@shared/domain/util';
import type { EmitFn, LoggerLike } from './common';
import { noopEmit, shortError } from './common';
import type { NotifyInput } from './notificationService';
import { DiscordWebhookQueue } from './discordWebhook';
import { readJsonFile, writeJsonAtomic } from './fsUtil';
import { PriceHistory } from './priceHistory';

const TRADER_ITEMS = traderItemsJson as unknown as Record<string, string>;

export const QUOTES_URL = 'https://kamadan.gwtoolbox.com/trader_quotes';
const USER_AGENT = 'GW-Reforged-Tool/1.0';
const DEFAULT_TIMEOUT_MS = 10_000;
/** Backoff delays (seconds) after consecutive failures: 30 → 60 → 120 (capped). */
const FAILURE_BACKOFF_SECONDS = [30, 60, 120] as const;

export interface ParsedQuotesPayload {
  entries: TraderQuoteEntry[];
  /** Max quote timestamp in epoch milliseconds, or null when the payload had no usable `t`. */
  updatedAtMs: number | null;
}

function classifyGroup(key: string, mappedName: string | null): TraderQuoteGroup {
  if (mappedName === null) return 'other';
  if (/\brune\b/i.test(mappedName)) return 'rune';
  if (/dye|vial/i.test(mappedName)) return 'dye';
  return 'material';
}

function readSide(map: unknown, key: string): { price: number | null; t: number | null } {
  if (!isPlainObject(map)) return { price: null, t: null };
  const rec = map[key];
  if (!isPlainObject(rec)) return { price: null, t: null };
  const p = rec.p;
  const t = rec.t;
  const price = typeof p === 'number' && Number.isFinite(p) ? p : typeof p === 'string' && p.trim() !== '' && Number.isFinite(Number(p)) ? Number(p) : null;
  const tNum = typeof t === 'number' && Number.isFinite(t) ? t : typeof t === 'string' && t.trim() !== '' && Number.isFinite(Number(t)) ? Number(t) : null;
  return { price, t: tNum !== null && tNum > 0 ? tNum : null };
}

/**
 * Parse the raw `trader_quotes` payload (`{ buy: {key: {t,p,m}}, sell: {...} }`).
 * - API `t` is Unix **seconds** → `updatedAt` (per entry) = max(t) * 1000 ms.
 * - Missing side → null price.
 * - Names resolved from the bundled trader item map; unknown keys are kept
 *   (`name = key`, `group = 'other'`).
 * - Entries sorted by name.
 */
export function parseTraderQuotes(raw: unknown, names: Record<string, string> = TRADER_ITEMS): ParsedQuotesPayload | null {
  if (!isPlainObject(raw)) return null;
  const buy = raw.buy;
  const sell = raw.sell;
  const buyIsMap = isPlainObject(buy);
  const sellIsMap = isPlainObject(sell);
  if (!buyIsMap && !sellIsMap) return null;

  const keys = new Set<string>();
  if (buyIsMap) for (const key of Object.keys(buy)) keys.add(key);
  if (sellIsMap) for (const key of Object.keys(sell)) keys.add(key);

  const entries: TraderQuoteEntry[] = [];
  let maxTSeconds: number | null = null;
  for (const key of keys) {
    if (key.length === 0) continue;
    const buySide = readSide(buy, key);
    const sellSide = readSide(sell, key);
    const tValues = [buySide.t, sellSide.t].filter((v): v is number => v !== null);
    const t = tValues.length > 0 ? Math.max(...tValues) : null;
    if (t !== null && (maxTSeconds === null || t > maxTSeconds)) maxTSeconds = t;
    const mapped = Object.prototype.hasOwnProperty.call(names, key) ? names[key] : null;
    entries.push({
      key,
      name: mapped ?? key,
      group: classifyGroup(key, mapped),
      buy: buySide.price,
      sell: sellSide.price,
      updatedAt: t !== null ? t * 1000 : null,
    });
  }
  entries.sort((a, b) => a.name.localeCompare(b.name, 'en') || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { entries, updatedAtMs: maxTSeconds !== null ? maxTSeconds * 1000 : null };
}

export interface QuotesServiceOptions {
  userDataPath: string;
  getConfig: () => AppConfig;
  emit?: EmitFn;
  logger?: LoggerLike;
  fetchFn?: typeof fetch;
  now?: () => Date;
  traderItems?: Record<string, string>;
  timeoutMs?: number;
  /** Override failure backoff delays in seconds (tests). */
  backoffSeconds?: readonly number[];
  /** Notification center / desktop toasts for triggered quote alerts. */
  notificationService?: { notify(input: NotifyInput): unknown };
  getDiscordWebhook?: () => string | null;
  discordMinIntervalMs?: number;
  webhookTimeoutMs?: number;
}

/** Price used for quote alerts: the sell side when available, otherwise the buy side. */
export function quoteAlertPrice(entry: Pick<TraderQuoteEntry, 'buy' | 'sell'>): number | null {
  return entry.sell ?? entry.buy ?? null;
}

/** Threshold check: `above` fires on `price >= threshold`, `below` on `price <= threshold`. */
export function quoteAlertCondition(alert: Pick<TradeQuoteAlert, 'direction' | 'price'>, price: number | null): boolean {
  if (price === null || !Number.isFinite(price)) return false;
  return alert.direction === 'above' ? price >= alert.price : price <= alert.price;
}

/**
 * Trader quote poller: fetches `trader_quotes`, merges buy/sell, keeps a disk cache
 * (`trader-quotes-cache.json`), emits `trade:quotes` and backs off on failures while keeping the
 * last good snapshot with an `error` message. Single-flight refresh; timer scheduled after settle.
 */
export class QuotesService {
  readonly cachePath: string;
  /** Persistent 7–14 day price history (`price-history.jsonl` next to the quote cache). */
  readonly priceHistory: PriceHistory;
  private readonly options: QuotesServiceOptions;
  private readonly emit: EmitFn;
  private readonly logger?: LoggerLike;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => Date;
  private readonly names: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly backoffSeconds: readonly number[];
  private snapshot: TraderQuotesSnapshot;
  private consecutiveFailures = 0;
  private inFlight: Promise<TraderQuotesSnapshot> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private started = false;
  private disposed = false;
  private lastWrittenCacheJson: string | null = null;
  private currentAbort: AbortController | null = null;
  /**
   * Edge-trigger state per quote alert id: the condition of the last live evaluation together
   * with the definition fingerprint (key / direction / price) it was evaluated for.
   */
  private readonly alertStates = new Map<string, { fingerprint: string; condition: boolean }>();
  private readonly webhookQueue: DiscordWebhookQueue;

  constructor(options: QuotesServiceOptions) {
    this.options = options;
    this.emit = options.emit ?? noopEmit;
    this.logger = options.logger;
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.now = options.now ?? (() => new Date());
    this.names = options.traderItems ?? TRADER_ITEMS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.backoffSeconds = options.backoffSeconds ?? FAILURE_BACKOFF_SECONDS;
    this.cachePath = join(options.userDataPath, 'trader-quotes-cache.json');
    this.priceHistory = new PriceHistory({
      filePath: join(options.userDataPath, 'price-history.jsonl'),
      logger: this.logger,
      now: this.now,
    });
    this.snapshot = { updatedAt: this.now().toISOString(), entries: [], source: 'none', error: null };
    this.webhookQueue = new DiscordWebhookQueue({
      getConfig: options.getConfig,
      getDiscordWebhook: options.getDiscordWebhook,
      fetchFn: this.fetchFn,
      logger: this.logger,
      now: this.now,
      isDisposed: () => this.disposed,
      minIntervalMs: options.discordMinIntervalMs ?? 1000,
      timeoutMs: options.webhookTimeoutMs ?? 8000,
      notAllowedWarning: 'Discord webhook URL is not allowed; skipping quote alert post',
    });
  }

  /** Resolves when all queued Discord webhook posts settled (tests / shutdown). */
  whenIdle(): Promise<void> {
    return this.webhookQueue.whenIdle();
  }

  /** Load the cached snapshot and price history from disk (bootstrap-safe, no network). */
  init(): void {
    this.priceHistory.init();
    const parsed = readJsonFile<unknown>(this.cachePath);
    if (!parsed.ok) {
      if (parsed.reason === 'corrupt') this.logger?.warn('trader-quotes-cache.json is corrupt and was ignored');
      return;
    }
    const value = parsed.value;
    if (!isPlainObject(value) || !Array.isArray(value.entries)) return;
    const entries: TraderQuoteEntry[] = [];
    for (const raw of value.entries) {
      if (!isPlainObject(raw)) continue;
      if (typeof raw.key !== 'string' || typeof raw.name !== 'string') continue;
      const group: TraderQuoteGroup =
        raw.group === 'material' || raw.group === 'rune' || raw.group === 'dye' || raw.group === 'other' ? raw.group : 'other';
      entries.push({
        key: raw.key,
        name: raw.name,
        group,
        buy: typeof raw.buy === 'number' && Number.isFinite(raw.buy) ? raw.buy : null,
        sell: typeof raw.sell === 'number' && Number.isFinite(raw.sell) ? raw.sell : null,
        updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : null,
      });
    }
    const updatedAt = typeof value.updatedAt === 'string' ? value.updatedAt : this.now().toISOString();
    if (entries.length > 0) {
      this.snapshot = { updatedAt, entries, source: 'cache', error: null };
    }
  }

  getSnapshot(): TraderQuotesSnapshot {
    return { ...this.snapshot, entries: this.snapshot.entries.map((e) => ({ ...e })) };
  }

  /** Price history series (`trade:priceHistory`): clamped days 1–14 (default 7), optional keys. */
  getPriceHistory(payload: unknown): TradePriceHistory {
    return this.priceHistory.getSeries(payload, this.now().getTime());
  }

  /** Start the periodic refresh (immediate refresh is kicked off non-blocking). */
  start(): void {
    if (this.started) return;
    this.started = true;
    void this.refresh().catch(() => undefined);
  }

  stop(): void {
    this.started = false;
    this.clearTimer();
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
    try {
      this.currentAbort?.abort();
    } catch {
      /* ignore */
    }
  }

  /**
   * Config changes: reconcile quote-alert edge state (disabled, removed or edited alerts start
   * fresh so they can fire again on the next fresh live evaluation) and apply a new refresh
   * interval at the next scheduled tick.
   */
  onConfigChanged(): void {
    if (this.disposed) return;
    this.reconcileQuoteAlertState();
    if (!this.started) return;
    if (!this.inFlight) this.scheduleNext();
  }

  private alertFingerprint(alert: Pick<TradeQuoteAlert, 'key' | 'direction' | 'price'>): string {
    return `${alert.key}\u0000${alert.direction}\u0000${alert.price}`;
  }

  /**
   * Drop/reset alert state for alerts that are disabled, removed or whose definition changed.
   * A disable → re-enable cycle (even between two polls) therefore re-arms the alert so an
   * already-true condition fires once on the next fresh live snapshot.
   */
  private reconcileQuoteAlertState(): void {
    let alerts: TradeQuoteAlert[];
    try {
      const config = this.options.getConfig();
      alerts = Array.isArray(config.trade?.quoteAlerts) ? config.trade.quoteAlerts : [];
    } catch {
      return;
    }
    const seen = new Set<string>();
    for (const alert of alerts) {
      if (!alert || typeof alert.id !== 'string' || alert.id.length === 0) continue;
      seen.add(alert.id);
      if (alert.enabled !== true) {
        this.alertStates.delete(alert.id);
        continue;
      }
      const previous = this.alertStates.get(alert.id);
      if (previous && previous.fingerprint !== this.alertFingerprint(alert)) {
        this.alertStates.delete(alert.id);
      }
    }
    for (const id of [...this.alertStates.keys()]) {
      if (!seen.has(id)) this.alertStates.delete(id);
    }
  }

  private intervalMs(): number {
    const raw = this.options.getConfig().trade.traderRefreshSeconds;
    const seconds = Math.min(3600, Math.max(10, Number.isFinite(raw) ? Math.round(raw) : 30));
    return seconds * 1000;
  }

  private failureDelayMs(): number {
    const list = this.backoffSeconds.length > 0 ? this.backoffSeconds : FAILURE_BACKOFF_SECONDS;
    const index = Math.min(list.length - 1, Math.max(0, this.consecutiveFailures - 1));
    return list[index] * 1000;
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private scheduleNext(): void {
    this.clearTimer();
    if (!this.started || this.disposed) return;
    const delay = this.consecutiveFailures > 0 ? this.failureDelayMs() : this.intervalMs();
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.disposed) return;
      void this.refresh().catch(() => undefined);
    }, delay);
    this.timer.unref?.();
  }

  /** Fetch fresh quotes (single-flight). Explicit calls always hit the network. */
  refresh(): Promise<TraderQuotesSnapshot> {
    if (this.inFlight) return this.inFlight;
    const promise = this.doRefresh().finally(() => {
      this.inFlight = null;
      this.scheduleNext();
    });
    this.inFlight = promise;
    return promise;
  }

  private async doRefresh(): Promise<TraderQuotesSnapshot> {
    if (this.disposed) return this.getSnapshot();
    const controller = new AbortController();
    this.currentAbort = controller;
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    try {
      const res = await this.fetchFn(QUOTES_URL, {
        method: 'GET',
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as unknown;
      const parsed = parseTraderQuotes(json, this.names);
      if (!parsed) throw new Error('Unexpected trader quotes payload');
      // Disposed while the request was in flight: leave the snapshot untouched and emit nothing.
      if (this.disposed) return this.getSnapshot();
      const nowIso = this.now().toISOString();
      const updatedAt = parsed.updatedAtMs !== null ? new Date(parsed.updatedAtMs).toISOString() : nowIso;
      const next: TraderQuotesSnapshot = { updatedAt, entries: parsed.entries, source: 'live', error: null };
      const changed =
        this.snapshot.source !== 'live' ||
        this.snapshot.updatedAt !== next.updatedAt ||
        this.snapshot.error !== null ||
        JSON.stringify(this.snapshot.entries) !== JSON.stringify(next.entries);
      this.snapshot = next;
      this.consecutiveFailures = 0;
      this.writeCacheIfChanged(next);
      // Price history: fresh live fetches only (never cache loads/errors), throttled to one
      // sample per item every 15 minutes (primary price = sell ?? buy).
      try {
        this.priceHistory.record(parsed.entries, this.now().getTime());
      } catch (err) {
        this.logger?.warn(`Failed to record price history: ${shortError(err)}`);
      }
      // Emit only when the snapshot actually changed (P2-5).
      if (changed) this.emit('trade:quotes', this.getSnapshot());
      // Price alerts are edge-triggered on fresh live snapshots only (never on cache/none loads).
      this.evaluateQuoteAlerts(next.entries);
      return this.getSnapshot();
    } catch (err) {
      // A fetch aborted by dispose() is not a failure: do not mutate the snapshot, log or emit.
      if (this.disposed) return this.getSnapshot();
      const isAbort = err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
      const message = isAbort ? 'Trader quotes request timed out' : errorMessage(err);
      this.consecutiveFailures += 1;
      const previous = this.snapshot;
      const hasEntries = previous.entries.length > 0;
      this.snapshot = {
        updatedAt: hasEntries ? previous.updatedAt : this.now().toISOString(),
        entries: previous.entries,
        source: hasEntries ? 'cache' : 'none',
        error: message,
      };
      this.logger?.warn(`Trader quotes refresh failed (${this.consecutiveFailures}x): ${message}`);
      this.emit('trade:quotes', this.getSnapshot());
      return this.getSnapshot();
    } finally {
      clearTimeout(timer);
      if (this.currentAbort === controller) this.currentAbort = null;
    }
  }

  /**
   * Evaluate configured quote alerts against a fresh live snapshot. Each alert fires only on the
   * false → true edge of its condition (`price >= threshold` for `above`, `price <= threshold`
   * for `below`; `price = entry.sell ?? entry.buy`). A condition that becomes false again (or an
   * alert that is disabled / has no price) re-arms it for the next upward crossing. A changed
   * definition (`key` / `direction` / `price`) starts a fresh edge state, so a same-id edit
   * whose new condition is already true fires on the next fresh live snapshot.
   */
  private evaluateQuoteAlerts(entries: readonly TraderQuoteEntry[]): void {
    if (this.disposed) return;
    let alerts: TradeQuoteAlert[];
    try {
      const config = this.options.getConfig();
      alerts = Array.isArray(config.trade?.quoteAlerts) ? config.trade.quoteAlerts : [];
    } catch {
      return;
    }
    const seen = new Set<string>();
    for (const alert of alerts) {
      if (!alert || typeof alert.id !== 'string' || alert.id.length === 0) continue;
      seen.add(alert.id);
      const entry = entries.find((e) => e.key === alert.key) ?? null;
      const price = entry ? quoteAlertPrice(entry) : null;
      const condition = alert.enabled === true && entry !== null && quoteAlertCondition(alert, price);
      const fingerprint = this.alertFingerprint(alert);
      const previousEntry = this.alertStates.get(alert.id);
      // A different definition (or newly seen id) has no prior evaluation → treated as false.
      const previous = previousEntry && previousEntry.fingerprint === fingerprint ? previousEntry.condition : false;
      this.alertStates.set(alert.id, { fingerprint, condition });
      if (!condition || previous || entry === null || price === null) continue;
      this.fireQuoteAlert(alert, entry, price);
    }
    // Drop state for alerts that were removed from the config.
    for (const id of [...this.alertStates.keys()]) {
      if (!seen.has(id)) this.alertStates.delete(id);
    }
  }

  private fireQuoteAlert(alert: TradeQuoteAlert, entry: TraderQuoteEntry, price: number): void {
    const at = this.now().toISOString();
    const name = (alert.name && alert.name.trim().length > 0 ? alert.name.trim() : entry.name) || alert.key;
    const threshold = alert.price;
    const comparator = alert.direction === 'above' ? '≥' : '≤';
    const event: TradeQuoteAlertEvent = {
      // `name` is resolved (trimmed alert name, falling back to the trader item name).
      alert: { ...alert, name, actions: { ...alert.actions } },
      entry: { ...entry },
      price,
      at,
    };
    this.emit('trade:quoteAlert', event);
    try {
      this.options.notificationService?.notify({
        kind: 'trade',
        title: `Price alert: ${name}`,
        body: `${name}: ${price} gold (threshold ${comparator} ${threshold} gold).`,
        view: 'trade',
        desktop: alert.actions.desktop === true,
      });
    } catch (err) {
      this.logger?.warn('Quote alert notification failed', shortError(err));
    }
    if (alert.actions.discord === true) {
      const payload = {
        embeds: [
          {
            title: `Price alert: ${name}`,
            description: `${name} is now ${price} gold (${alert.direction} ${threshold} gold).`,
            fields: [
              { name: 'Item', value: (name || alert.key).slice(0, 256), inline: true },
              { name: 'Price', value: `${price} gold`, inline: true },
              { name: 'Threshold', value: `${comparator} ${threshold} gold`, inline: true },
            ],
            timestamp: at,
            color: 0xe2b25c,
          },
        ],
      };
      this.webhookQueue.enqueue(payload);
    }
  }

  private writeCacheIfChanged(snapshot: TraderQuotesSnapshot): void {
    try {
      const payload = JSON.stringify({ updatedAt: snapshot.updatedAt, entries: snapshot.entries }, null, 2);
      if (this.lastWrittenCacheJson === payload) return;
      writeJsonAtomic(this.cachePath, { updatedAt: snapshot.updatedAt, entries: snapshot.entries });
      this.lastWrittenCacheJson = payload;
    } catch (err) {
      this.logger?.warn(`Failed to write trader quotes cache: ${shortError(err)}`);
    }
  }
}
