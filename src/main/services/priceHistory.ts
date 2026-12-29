import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { TradePriceHistory, TradePricePoint, TraderQuoteEntry } from '@shared/contracts';
import { clampInt, isPlainObject } from '@shared/domain/util';
import type { LoggerLike } from './common';
import { shortError } from './common';
import { writeFileSyncAtomic } from './fsUtil';

/** At most one price sample per item every 15 minutes. */
export const PRICE_HISTORY_MIN_INTERVAL_MS = 15 * 60 * 1000;
/** Samples older than 14 days are pruned (queries support 1–14 days; default 7). */
export const PRICE_HISTORY_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
export const PRICE_HISTORY_DEFAULT_DAYS = 7;
export const PRICE_HISTORY_MAX_DAYS = 14;
export const PRICE_HISTORY_MAX_SNAPSHOTS = 2000;
export const PRICE_HISTORY_MAX_QUERY_KEYS = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface PriceHistorySnapshot {
  /** Sample time (epoch milliseconds). */
  t: number;
  /** Trader quote key → primary price in gold (only finite positive values). */
  prices: Record<string, number>;
}

export interface PriceHistoryOptions {
  filePath: string;
  logger?: LoggerLike;
  now?: () => Date;
  minIntervalMs?: number;
  retentionMs?: number;
  maxSnapshots?: number;
}

/** Primary quote price used for history and quote alerts: sell side when available, else buy. */
export function primaryQuotePrice(entry: Pick<TraderQuoteEntry, 'buy' | 'sell'>): number | null {
  return entry.sell ?? entry.buy ?? null;
}

function sanitizePrices(raw: unknown): Record<string, number> | null {
  if (!isPlainObject(raw)) return null;
  const prices: Record<string, number> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (key.length === 0 || key.length > 128) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue;
    prices[key] = value;
    count += 1;
  }
  if (count === 0) return null;
  const sorted: Record<string, number> = {};
  for (const key of Object.keys(prices).sort()) sorted[key] = prices[key];
  return sorted;
}

function parseLine(line: string): PriceHistorySnapshot | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const t = parsed.t;
  if (typeof t !== 'number' || !Number.isFinite(t) || t <= 0) return null;
  const prices = sanitizePrices(parsed.prices);
  if (!prices) return null;
  return { t, prices };
}

function snapshotLine(snapshot: PriceHistorySnapshot): string {
  return `${JSON.stringify({ t: snapshot.t, prices: snapshot.prices })}\n`;
}

/**
 * Bounded 7–14 day trader price history, persisted as `price-history.jsonl` in userData (one
 * compact JSON line per sample: `{"t":epochMs,"prices":{"<key>":gold,...}}`). Only numeric,
 * finite, positive primary prices (`sell ?? buy`) are stored. Sampling is throttled to at most
 * one snapshot per 15 minutes; samples older than 14 days (or beyond the row cap) are pruned.
 * Corrupt/partial trailing lines are skipped and cleaned up on load.
 */
export class PriceHistory {
  readonly filePath: string;
  private readonly logger?: LoggerLike;
  private readonly now: () => Date;
  private readonly minIntervalMs: number;
  private readonly retentionMs: number;
  private readonly maxSnapshots: number;
  private snapshots: PriceHistorySnapshot[] = [];
  private initialized = false;

  constructor(options: PriceHistoryOptions) {
    this.filePath = options.filePath;
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date());
    this.minIntervalMs = options.minIntervalMs ?? PRICE_HISTORY_MIN_INTERVAL_MS;
    this.retentionMs = options.retentionMs ?? PRICE_HISTORY_RETENTION_MS;
    this.maxSnapshots = Math.max(1, options.maxSnapshots ?? PRICE_HISTORY_MAX_SNAPSHOTS);
  }

  /** Load persisted samples (tolerant of corrupt/partial lines), prune and compact if needed. */
  init(): void {
    if (this.initialized) return;
    this.initialized = true;
    if (!existsSync(this.filePath)) {
      this.snapshots = [];
      return;
    }
    let raw: string;
    try {
      raw = readFileSync(this.filePath, 'utf8');
    } catch (err) {
      this.logger?.warn(`Unable to read price history: ${shortError(err)}`);
      this.snapshots = [];
      return;
    }
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const parsed: PriceHistorySnapshot[] = [];
    let invalid = 0;
    let lastT = -Infinity;
    for (const line of lines) {
      const snapshot = parseLine(line);
      if (!snapshot || snapshot.t <= lastT) {
        invalid += 1;
        continue;
      }
      lastT = snapshot.t;
      parsed.push(snapshot);
    }
    const { kept, pruned } = this.prune(parsed, this.now().getTime());
    this.snapshots = kept;
    if (invalid > 0) {
      this.logger?.warn(`price-history.jsonl contained ${invalid} invalid line(s); they were skipped`);
    }
    if (invalid > 0 || pruned > 0) this.rewrite();
  }

  private prune(snapshots: PriceHistorySnapshot[], nowMs: number): { kept: PriceHistorySnapshot[]; pruned: number } {
    const cutoff = nowMs - this.retentionMs;
    let kept = snapshots.filter((s) => s.t >= cutoff);
    let pruned = snapshots.length - kept.length;
    if (kept.length > this.maxSnapshots) {
      pruned += kept.length - this.maxSnapshots;
      kept = kept.slice(kept.length - this.maxSnapshots);
    }
    return { kept, pruned };
  }

  private rewrite(): void {
    const text = this.snapshots.map(snapshotLine).join('');
    try {
      writeFileSyncAtomic(this.filePath, text);
    } catch (err) {
      this.logger?.warn(`Failed to compact price history: ${shortError(err)}`);
    }
  }

  /**
   * Record a fresh live quote snapshot. Returns true when a sample was written; returns false
   * when throttled (last sample younger than 15 min), when no valid positive prices exist, or on
   * write errors (never throws).
   */
  record(entries: readonly Pick<TraderQuoteEntry, 'key' | 'buy' | 'sell'>[], timestampMs?: number): boolean {
    if (!this.initialized) this.init();
    const t = typeof timestampMs === 'number' && Number.isFinite(timestampMs) && timestampMs > 0
      ? timestampMs
      : this.now().getTime();
    const prices: Record<string, number> = {};
    for (const entry of entries) {
      if (!entry || typeof entry.key !== 'string' || entry.key.length === 0 || entry.key.length > 128) continue;
      const price = primaryQuotePrice(entry);
      if (price === null || typeof price !== 'number' || !Number.isFinite(price) || price <= 0) continue;
      prices[entry.key] = price;
    }
    const normalized = sanitizePrices(prices);
    if (!normalized) return false;
    const last = this.snapshots[this.snapshots.length - 1];
    if (last && t - last.t < this.minIntervalMs) return false;

    const next = [...this.snapshots, { t, prices: normalized }];
    const { kept, pruned } = this.prune(next, t);
    this.snapshots = kept;
    try {
      if (pruned > 0 || kept.length >= this.maxSnapshots) {
        this.rewrite();
      } else {
        mkdirSync(dirname(this.filePath), { recursive: true });
        appendFileSync(this.filePath, snapshotLine({ t, prices: normalized }), 'utf8');
      }
      return true;
    } catch (err) {
      this.logger?.warn(`Failed to persist price history: ${shortError(err)}`);
      return false;
    }
  }

  /**
   * Query series for the last `days` (clamped 1–14, default 7). `keys` omitted/empty → all keys
   * with data; otherwise only the requested keys (bounded to 500). Points are ascending by `t`.
   */
  getSeries(payload: unknown, nowMs?: number): TradePriceHistory {
    if (!this.initialized) this.init();
    const req = isPlainObject(payload) ? payload : {};
    const days = clampInt(req.days, 1, PRICE_HISTORY_MAX_DAYS, PRICE_HISTORY_DEFAULT_DAYS);
    const generatedAt = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : this.now().getTime();
    let wanted: Set<string> | null = null;
    if (Array.isArray(req.keys)) {
      const set = new Set<string>();
      for (const raw of req.keys) {
        if (typeof raw !== 'string') continue;
        const key = raw.trim();
        if (key.length === 0 || key.length > 128) continue;
        set.add(key);
        if (set.size >= PRICE_HISTORY_MAX_QUERY_KEYS) break;
      }
      if (set.size > 0) wanted = set;
    }
    const since = generatedAt - days * DAY_MS;
    const series: Record<string, TradePricePoint[]> = {};
    for (const snapshot of this.snapshots) {
      if (snapshot.t < since || snapshot.t > generatedAt) continue;
      for (const [key, price] of Object.entries(snapshot.prices)) {
        if (wanted && !wanted.has(key)) continue;
        const list = series[key] ?? (series[key] = []);
        list.push({ t: snapshot.t, price });
      }
    }
    return { generatedAt, days, series };
  }

  /** Number of stored samples (diagnostics/tests). */
  count(): number {
    if (!this.initialized) this.init();
    return this.snapshots.length;
  }
}
