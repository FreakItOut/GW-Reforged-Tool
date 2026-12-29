import type {
  Locale,
  TradeMessage,
  TradePricePoint,
  TradeQuoteAlert,
  TradeQuoteAlertDirection,
  TradeQuoteAlertEvent,
  TraderQuoteEntry,
} from '@shared/contracts';
import type { TranslationKey } from '@renderer/i18n';
import traderItemsJson from '@shared/data/trader-items.json';
import { formatNumber } from './format';

/* ───────────────────────────── Virtualized trade feed ───────────────────────────── */

/** Fixed row height (px) of one trade message card in the virtualized feed (keep in sync with views.css). */
export const TRADE_ROW_HEIGHT = 120;
/** Extra rows rendered above and below the visible viewport. */
export const TRADE_OVERSCAN = 6;
/** Fallback viewport height when layout measurement is unavailable (e.g. jsdom / first paint). */
export const TRADE_FALLBACK_VIEWPORT = 640;

export interface VirtualWindow {
  /** First rendered row index (inclusive). */
  start: number;
  /** Last rendered row index (exclusive). */
  end: number;
  topPad: number;
  bottomPad: number;
  totalHeight: number;
}

/**
 * Computes the visible slice of a fixed-row-height list for the given scroll offset and viewport.
 * Pure function: clamps invalid input, renders `overscan` extra rows above/below and returns spacer
 * heights so the scrollbar reflects the full list length.
 */
export function virtualWindow(
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  count: number,
  overscan: number = TRADE_OVERSCAN,
): VirtualWindow {
  const rowH = Number.isFinite(rowHeight) && rowHeight > 0 ? rowHeight : TRADE_ROW_HEIGHT;
  const total = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
  if (total === 0) return { start: 0, end: 0, topPad: 0, bottomPad: 0, totalHeight: 0 };
  const over = Math.max(0, Math.floor(Number.isFinite(overscan) ? overscan : 0));
  const top = Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0);
  const vh = Math.max(0, Number.isFinite(viewportHeight) ? viewportHeight : 0);
  const first = Math.min(total - 1, Math.floor(top / rowH));
  const visible = Math.max(1, Math.ceil(vh / rowH));
  const start = Math.max(0, first - over);
  const end = Math.min(total, first + visible + over);
  return {
    start,
    end,
    topPad: start * rowH,
    bottomPad: Math.max(0, (total - end) * rowH),
    totalHeight: total * rowH,
  };
}

/**
 * Keeps the viewport anchored on the same message when newer messages are prepended at the top
 * (newest-first list) while the user is scrolled down. Returns the adjusted scrollTop.
 */
export function anchorScrollOnPrepend(
  scrollTop: number,
  previouslyFirstIndex: number,
  addedAtTop: number,
  rowHeight: number = TRADE_ROW_HEIGHT,
): number {
  if (!Number.isFinite(scrollTop) || scrollTop <= 0) return Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0);
  if (addedAtTop <= 0) return scrollTop;
  return Math.max(0, scrollTop + addedAtTop * rowHeight);
}

/* ───────────────────────────── Quote price alerts ───────────────────────────── */

export const MAX_QUOTE_ALERTS = 100;
export const QUOTE_ALERT_PRICE_MAX = 1_000_000_000;

export interface QuoteAlarmDraft {
  key: string;
  name: string;
  direction: TradeQuoteAlertDirection;
  /** Raw text from the price input (validated on save). */
  price: string;
  actions: { desktop: boolean; sound: boolean; discord: boolean };
}

/** Default inline form state for a quote row: "ab" (>=) threshold, desktop + sound on. */
export function newQuoteAlarmDraft(entry: Pick<TraderQuoteEntry, 'key' | 'name'>): QuoteAlarmDraft {
  return {
    key: entry.key,
    name: entry.name,
    direction: 'above',
    price: '',
    actions: { desktop: true, sound: true, discord: false },
  };
}

/**
 * Parses a price threshold in gold: finite number > 0 and <= 1e9. Accepts digits with an optional
 * decimal comma/point (no signs, exponents, thousands separators or units). Returns null if invalid.
 */
export function parseQuoteAlertPrice(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 && raw <= QUOTE_ALERT_PRICE_MAX ? raw : null;
  }
  const text = (raw ?? '').trim().replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0 || value > QUOTE_ALERT_PRICE_MAX) return null;
  return value;
}

export type QuoteAlertBuildResult =
  | { ok: true; alert: TradeQuoteAlert }
  | { ok: false; reason: 'price' | 'limit' };

/** Generates a unique quote alert id (<= 64 chars): `qa-<time36>-<random>`. */
export function newQuoteAlertId(now: number = Date.now(), random: () => number = Math.random): string {
  return `qa-${Math.max(0, Math.floor(now)).toString(36)}-${random().toString(36).slice(2, 8)}${random().toString(36).slice(2, 6)}`.slice(0, 64);
}

/**
 * Builds a new enabled `TradeQuoteAlert` from the inline draft. Enforces price range and the
 * 100-alert config limit (mirrors backend validation so the user gets a clear message first).
 */
export function buildQuoteAlert(
  draft: QuoteAlarmDraft,
  existingCount: number,
  now: Date = new Date(),
  random: () => number = Math.random,
): QuoteAlertBuildResult {
  const price = parseQuoteAlertPrice(draft.price);
  if (price === null) return { ok: false, reason: 'price' };
  if (existingCount >= MAX_QUOTE_ALERTS) return { ok: false, reason: 'limit' };
  return {
    ok: true,
    alert: {
      id: newQuoteAlertId(now.getTime(), random),
      key: draft.key,
      name: (draft.name ?? '').trim().slice(0, 80),
      enabled: true,
      direction: draft.direction === 'below' ? 'below' : 'above',
      price,
      actions: { desktop: !!draft.actions.desktop, sound: !!draft.actions.sound, discord: !!draft.actions.discord },
      createdAt: now.toISOString(),
    },
  };
}

/** True when the alert already exists for the same item + direction + threshold. */
export function hasDuplicateQuoteAlert(existing: readonly TradeQuoteAlert[], alert: Pick<TradeQuoteAlert, 'key' | 'direction' | 'price'>): boolean {
  return existing.some((a) => a.key === alert.key && a.direction === alert.direction && a.price === alert.price);
}

/** True when a quote-alert hit should play the chime: alert sound action on and notification sounds enabled. */
export function shouldPlayQuoteAlertSound(hit: Pick<TradeQuoteAlertEvent, 'alert'>, soundEnabled: boolean | null | undefined): boolean {
  return hit.alert.actions.sound === true && soundEnabled === true;
}

export interface QuoteAlertToast {
  kind: 'info';
  title: string;
  message: string;
}

type QuoteAlertTranslate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

/**
 * In-app toast for an incoming `trade:quoteAlert` event (always shown, independent of the alert's
 * sound/desktop actions): title "Preisalarm: {item}", body "{price} g · ab/unter {threshold} g".
 */
export function quoteAlertToast(
  hit: Pick<TradeQuoteAlertEvent, 'alert' | 'entry' | 'price'>,
  t: QuoteAlertTranslate,
  locale: Locale,
): QuoteAlertToast {
  const name = (hit.alert.name || hit.entry.name || hit.alert.key || '').trim() || hit.alert.key;
  const price = formatNumber(hit.price, locale);
  const threshold = formatNumber(hit.alert.price, locale);
  const condition =
    hit.alert.direction === 'above'
      ? t('trade.quoteAlerts.condAbove', { price: threshold })
      : t('trade.quoteAlerts.condBelow', { price: threshold });
  return {
    kind: 'info',
    title: t('trade.quoteAlerts.toastTitle', { name }),
    message: t('trade.quoteAlerts.toastBody', { price, condition }),
  };
}

export interface QuoteAlertEventEffects {
  toast: QuoteAlertToast;
  playSound: boolean;
}

/** All renderer side effects for one `trade:quoteAlert` event (toast + optional chime). */
export function quoteAlertEventEffects(
  hit: Pick<TradeQuoteAlertEvent, 'alert' | 'entry' | 'price'>,
  opts: { t: QuoteAlertTranslate; locale: Locale; notificationsSound: boolean | null | undefined },
): QuoteAlertEventEffects {
  return {
    toast: quoteAlertToast(hit, opts.t, opts.locale),
    playSound: shouldPlayQuoteAlertSound(hit, opts.notificationsSound),
  };
}

/**
 * Keeps only the most recent in-memory quote-alert hits (max 20, newest first) for the Alerts tab.
 */
export const MAX_QUOTE_ALERT_HITS = 20;

/** Prepends a quote-alert hit to the in-memory recent list (max 20, newest first). */
export function pushQuoteAlertHit<T>(existing: readonly T[], hit: T, cap: number = MAX_QUOTE_ALERT_HITS): T[] {
  return [hit, ...existing].slice(0, cap);
}

/* ───────────────────────────── Alert-editor item autocomplete ───────────────────────────── */

const traderNames = traderItemsJson as Record<string, string>;

/**
 * Item-name suggestions for the "contains" pattern field: live quote entries first, then watchlist
 * items resolved via the bundled trader catalogue, then the whole bundled item catalogue. Deduped
 * case-insensitively and sorted alphabetically.
 */
export function patternSuggestions(
  entries: readonly Pick<TraderQuoteEntry, 'key' | 'name'>[] | null | undefined,
  watchlist: readonly string[] | null | undefined,
): string[] {
  const names: string[] = [];
  for (const e of entries ?? []) if (typeof e?.name === 'string' && e.name.trim()) names.push(e.name);
  for (const key of watchlist ?? []) {
    const n = traderNames[key];
    if (typeof n === 'string' && n.trim()) names.push(n);
  }
  for (const n of Object.values(traderNames)) if (typeof n === 'string' && n.trim()) names.push(n);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const name = raw.trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out.sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
}

/** First message matching the alert rule (for the "Regel testen" preview sample), sliced to 90 chars. */
export function firstMatchingMessage(
  messages: readonly TradeMessage[] | null | undefined,
  matches: (msg: TradeMessage) => boolean,
  limit = 90,
): string | null {
  for (const m of messages ?? []) {
    if (!matches(m)) continue;
    const sender = (m.sender ?? '').trim();
    const text = (m.message ?? '').trim();
    if (!text) continue;
    const line = sender ? `${sender}: ${text}` : text;
    return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
  }
  return null;
}

/* ───────────────────────────── 7-day price trend (trade:priceHistory) ───────────────────────────── */

/** History window requested from `trade:priceHistory` (backend allows 1–14 days, default 7). */
export const PRICE_HISTORY_DAYS = 7;
/** Upper bound of quote keys requested in one `trade:priceHistory` call (keeps requests bounded). */
export const MAX_TREND_KEYS = 50;
/** Background refresh cadence for trend data (history samples are recorded at most every 15 min). */
export const PRICE_HISTORY_REFRESH_MS = 180_000;

export interface PriceSeriesStats {
  count: number;
  first: number;
  last: number;
  min: number;
  max: number;
  median: number;
  /** Percentage change first → last (null when the first price is not usable). */
  deltaPct: number | null;
}

export interface SparklineGeometry {
  /** SVG path for the price line ("M x y L x y …"). */
  line: string;
  /** Closed path under the line for a subtle area fill. */
  area: string;
  width: number;
  height: number;
  first: { x: number; y: number };
  last: { x: number; y: number };
}

/** Keeps finite points with positive prices, ascending by time. */
function validPricePoints(points: readonly TradePricePoint[] | null | undefined): TradePricePoint[] {
  if (!Array.isArray(points)) return [];
  const out: TradePricePoint[] = [];
  for (const p of points) {
    if (!p || typeof p !== 'object') continue;
    const t = Number(p.t);
    const price = Number(p.price);
    if (!Number.isFinite(t) || !Number.isFinite(price) || price <= 0) continue;
    out.push({ t, price });
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

/**
 * 7-day statistics for a price series: min / max / median, first → last delta in percent.
 * Returns `null` when fewer than 2 valid points exist (the UI then shows "no history yet").
 */
export function priceSeriesStats(points: readonly TradePricePoint[] | null | undefined): PriceSeriesStats | null {
  const pts = validPricePoints(points);
  if (pts.length < 2) return null;
  const prices = pts.map((p) => p.price).sort((a, b) => a - b);
  const mid = Math.floor(prices.length / 2);
  const median = prices.length % 2 === 1 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2;
  const first = pts[0].price;
  const last = pts[pts.length - 1].price;
  const deltaPct = first > 0 ? ((last - first) / first) * 100 : null;
  return {
    count: pts.length,
    first,
    last,
    min: prices[0],
    max: prices[prices.length - 1],
    median,
    deltaPct,
  };
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

/**
 * SVG geometry for a small inline sparkline (viewBox `0 0 width height`). Time-proportional on X
 * when timestamps span > 0 (falls back to even spacing); price scaled to the series min/max
 * (flat series renders as a centered horizontal line). Returns `null` for fewer than 2 points.
 */
export function sparklineGeometry(
  points: readonly TradePricePoint[] | null | undefined,
  width = 120,
  height = 32,
  padding = 3,
): SparklineGeometry | null {
  const pts = validPricePoints(points);
  if (pts.length < 2) return null;
  const w = Number.isFinite(width) && width > 0 ? width : 120;
  const h = Number.isFinite(height) && height > 0 ? height : 32;
  const pad = Math.max(0, Math.min(Number.isFinite(padding) ? padding : 3, Math.min(w, h) / 2));
  const innerW = w - pad * 2;
  const innerH = h - pad * 2;
  const prices = pts.map((p) => p.price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const t0 = pts[0].t;
  const tSpan = pts[pts.length - 1].t - t0;
  const coords = pts.map((p, i) => {
    const x = tSpan > 0 ? pad + ((p.t - t0) / tSpan) * innerW : pad + (i / (pts.length - 1)) * innerW;
    const y = max === min ? pad + innerH / 2 : pad + (1 - (p.price - min) / (max - min)) * innerH;
    return { x: round2(x), y: round2(y) };
  });
  const line = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x} ${c.y}`).join(' ');
  const bottom = round2(h - pad);
  const area = `${line} L${coords[coords.length - 1].x} ${bottom} L${coords[0].x} ${bottom} Z`;
  return { line, area, width: w, height: h, first: coords[0], last: coords[coords.length - 1] };
}

/**
 * Quote keys whose 7-day history is requested: watched keys present in the quote list (bounded to
 * `limit`), or — when nothing is watched — the visible quote rows (bounded). Deduped, stable order.
 */
export function trendHistoryKeys(
  watchlist: readonly string[] | null | undefined,
  entryKeys: readonly string[] | null | undefined,
  visibleKeys: readonly string[] | null | undefined,
  limit: number = MAX_TREND_KEYS,
): string[] {
  const max = Math.max(0, Math.floor(Number.isFinite(limit) ? limit : MAX_TREND_KEYS));
  if (max === 0) return [];
  const present = new Set(entryKeys ?? []);
  const watched = Array.from(new Set(watchlist ?? [])).filter((k) => present.has(k));
  const source = watched.length > 0 ? watched : Array.from(new Set(visibleKeys ?? []));
  return source.slice(0, max);
}

/** Formats a percentage delta with sign and locale number format ("+2,5 %", "−1,0 %" / "+2.5%"). */
export function formatDeltaPct(deltaPct: number | null | undefined, locale: Locale): string {
  if (deltaPct === null || deltaPct === undefined || !Number.isFinite(deltaPct)) return '–';
  const sign = deltaPct > 0 ? '+' : deltaPct < 0 ? '-' : '';
  const rounded = Math.round(Math.abs(deltaPct) * 10) / 10;
  const num = formatNumber(rounded, locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return locale === 'de' ? `${sign}${num} %` : `${sign}${num}%`;
}
