/**
 * Trade domain helpers (shared, pure): intent detection, price hints, gold formatting,
 * alert rule matching, quiet-hours calculation and wiki HTML cleanup.
 */
import type {
  NotificationConfig,
  TradeAlert,
  TradeChannel,
  TradeMessage,
} from '../contracts';

// ─────────────────────────────────────────────────────────────────────────────
// Intent detection
// ─────────────────────────────────────────────────────────────────────────────

export type TradeIntent = 'wts' | 'wtb' | 'other';

const WTS_PATTERN = /\bwts\b|\bselling\b|\bs\s*>/;
const WTB_PATTERN = /\bwtb\b|\bbuying\b|\bb\s*>/;

/**
 * Classify a trade message as selling (`wts`), buying (`wtb`) or other.
 * Explicit WTS/SELL/S> vs. WTB/BUY/B> tokens are compared by first occurrence; WTT or no token → other.
 */
export function parseTradeIntent(text: string): TradeIntent {
  if (typeof text !== 'string' || text.length === 0) return 'other';
  const lower = text.toLowerCase();
  const wts = WTS_PATTERN.exec(lower);
  const wtb = WTB_PATTERN.exec(lower);
  if (wts && wtb) return wts.index <= wtb.index ? 'wts' : 'wtb';
  if (wts) return 'wts';
  if (wtb) return 'wtb';
  return 'other';
}

// ─────────────────────────────────────────────────────────────────────────────
// Price hints & gold formatting
// ─────────────────────────────────────────────────────────────────────────────

export type PriceUnit = 'ecto' | 'plat' | 'gold' | 'arms' | 'k' | 'zkeys' | 'unknown';

export interface PriceHint {
  raw: string;
  amount: number;
  unit: PriceUnit;
  goldEstimate?: number;
}

// Number must not be glued to a preceding word/digit/decimal separator; unit must end at a word boundary.
const PRICE_HINT_PATTERN =
  /(?<![A-Za-z0-9.,])(\d+(?:[.,]\d+)?)\s*(ectos?|arms?|plat(?:inum)?|zkeys?|e|k|g|z)\b/gi;

function classifyPriceUnit(unitText: string): PriceUnit {
  const u = unitText.toLowerCase();
  if (u.startsWith('ecto')) return 'ecto';
  if (u.startsWith('arm')) return 'arms';
  if (u.startsWith('plat')) return 'plat';
  if (u.startsWith('zkey') || u === 'z') return 'zkeys';
  if (u === 'e') return 'ecto';
  if (u === 'k') return 'k';
  if (u === 'g') return 'gold';
  return 'unknown';
}

/**
 * Extract price-like tokens such as `1e`, `20 ectos`, `5k`, `750g`, `5 arms`, `2 plat`, `1z`.
 * `goldEstimate` is only provided for known conversions (1k = 1 plat = 1000g, 1g = 1g);
 * ecto/arm/zkey values are deliberately left without a gold estimate.
 */
export function parsePriceHints(text: string): PriceHint[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const hints: PriceHint[] = [];
  PRICE_HINT_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PRICE_HINT_PATTERN.exec(text)) !== null) {
    if (match[0].length === 0) {
      PRICE_HINT_PATTERN.lastIndex++;
      continue;
    }
    const amount = Number(match[1].replace(',', '.'));
    if (!Number.isFinite(amount)) continue;
    const unit = classifyPriceUnit(match[2]);
    const hint: PriceHint = { raw: match[0].trim(), amount, unit };
    if (unit === 'k' || unit === 'plat') {
      hint.goldEstimate = Math.round(amount * 1000 * 100) / 100;
    } else if (unit === 'gold') {
      hint.goldEstimate = amount;
    }
    hints.push(hint);
  }
  return hints;
}

function trimDecimal(value: string): string {
  return value.includes('.') ? value.replace(/\.?0+$/, '') : value;
}

/**
 * Compact gold display: `< 1000` → `600g`, `>= 1000` → `1k`, `5.25k`.
 */
export function formatGold(price: number): string {
  if (typeof price !== 'number' || !Number.isFinite(price)) return '0g';
  if (price >= 1000) {
    return `${trimDecimal((price / 1000).toFixed(2))}k`;
  }
  return `${Math.round(price)}g`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Alert rules
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Evaluate a trade alert rule against a message.
 * - disabled rules never match
 * - empty `channels` matches both channels
 * - direction `wts`/`wtb` uses `parseTradeIntent` on the message body
 * - `contains` looks at the message body only; invalid regex rules never match (and never throw)
 */
export function matchesAlertRule(alert: TradeAlert, message: TradeMessage): boolean {
  if (!alert || !message) return false;
  if (alert.enabled !== true) return false;
  if (Array.isArray(alert.channels) && alert.channels.length > 0 && !alert.channels.includes(message.channel)) {
    return false;
  }
  if (alert.direction === 'wts' || alert.direction === 'wtb') {
    if (parseTradeIntent(typeof message.message === 'string' ? message.message : '') !== alert.direction) {
      return false;
    }
  }
  const pattern = typeof alert.pattern === 'string' ? alert.pattern : '';
  if (pattern.length === 0) return false;
  const body = typeof message.message === 'string' ? message.message : '';
  if (alert.mode === 'regex') {
    try {
      const re = new RegExp(pattern, alert.caseSensitive ? '' : 'i');
      return re.test(body);
    } catch {
      return false;
    }
  }
  return alert.caseSensitive ? body.includes(pattern) : body.toLowerCase().includes(pattern.toLowerCase());
}

/** Alias kept for callers/tests that use the singular name from an earlier draft. */
export const matchAlertRule = matchesAlertRule;

// ─────────────────────────────────────────────────────────────────────────────
// Quiet hours
// ─────────────────────────────────────────────────────────────────────────────

function parseHm(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * True when `nowLocal` falls inside the configured quiet hours (local time).
 * Handles ranges wrapping midnight (`from > to`). Equal from/to = no quiet window.
 */
export function isQuietHours(config: Pick<NotificationConfig, 'quietHoursEnabled' | 'quietFrom' | 'quietTo'>, nowLocal: Date = new Date()): boolean {
  if (!config || config.quietHoursEnabled !== true) return false;
  const from = parseHm(config.quietFrom);
  const to = parseHm(config.quietTo);
  if (from === null || to === null || from === to) return false;
  const current = nowLocal.getHours() * 60 + nowLocal.getMinutes();
  if (from < to) return current >= from && current < to;
  return current >= from || current < to;
}

// ─────────────────────────────────────────────────────────────────────────────
// Misc shared helpers
// ─────────────────────────────────────────────────────────────────────────────

export const TRADE_CHANNEL_LABELS: Record<TradeChannel, string> = {
  kamadan: 'Kamadan',
  ascalon: 'Ascalon',
};

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
};

/** Strip HTML tags, decode basic/numeric entities and collapse whitespace. */
export function stripWikiHtml(html: string): string {
  if (typeof html !== 'string' || html.length === 0) return '';
  let text = html.replace(/<[^>]*>/g, ' ');
  text = text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named ?? whole;
  });
  return text.replace(/\s+/g, ' ').trim();
}
