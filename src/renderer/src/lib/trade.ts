import type {
  Locale,
  TradeMessage,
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
