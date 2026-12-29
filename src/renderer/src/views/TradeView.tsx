import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeftRight,
  BellRing,
  Check,
  Download,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Star,
  Trash2,
  TriangleAlert,
  Volume2,
  Webhook,
  X,
} from 'lucide-react';
import type {
  ChannelState,
  TradeAlert,
  TradeAlertHit,
  TradeChannel,
  TradeDirection,
  TradeMessage,
  TradePriceHistory,
  TradeQuoteAlert,
  TradeQuoteAlertDirection,
  TraderQuoteEntry,
  TraderQuoteGroup,
} from '@shared/contracts';
import { useAppStore, MAX_FEED } from '@renderer/store';
import { useT, useLocale, type TranslationKey } from '@renderer/i18n';
import { rpc } from '@renderer/lib/bridge';
import {
  formatDateTime,
  formatNumber,
  formatRelativeTime,
  formatTime,
} from '@renderer/lib/format';
import { useClock } from '@renderer/lib/hooks';
import { formatGold, safeMatchesAlertRule, safePriceHints, safeTradeIntent } from '@renderer/lib/domain';
import { localizeBackendError, regexError } from '@renderer/lib/errors';
import {
  MAX_TREND_KEYS,
  PRICE_HISTORY_DAYS,
  PRICE_HISTORY_REFRESH_MS,
  TRADE_FALLBACK_VIEWPORT,
  TRADE_ROW_HEIGHT,
  anchorScrollOnPrepend,
  buildQuoteAlert,
  firstMatchingMessage,
  formatDeltaPct,
  hasDuplicateQuoteAlert,
  newQuoteAlarmDraft,
  parseQuoteAlertPrice,
  patternSuggestions,
  priceSeriesStats,
  sparklineGeometry,
  trendHistoryKeys,
  virtualWindow,
  type QuoteAlarmDraft,
} from '@renderer/lib/trade';
import {
  Badge,
  Button,
  Card,
  CopyButton,
  EmptyState,
  Field,
  IconButton,
  Input,
  PageHeader,
  SectionHeader,
  Segmented,
  Textarea,
  Toggle,
  cx,
} from '@renderer/components/ui';

type TabId = 'feed' | 'alerts' | 'quotes';
type DirFilter = 'all' | 'wts' | 'wtb';
type ChannelFilter = 'all' | TradeChannel;
type QuoteGroupFilter = 'all' | TraderQuoteGroup;

const STATE_KEY: Record<ChannelState, TranslationKey> = {
  connected: 'trade.state.connected',
  connecting: 'trade.state.connecting',
  reconnecting: 'trade.state.reconnecting',
  disabled: 'trade.state.disabled',
  error: 'trade.state.error',
};

function useChannelPills() {
  const t = useT();
  const status = useAppStore((s) => s.trade?.status);
  return (['kamadan', 'ascalon'] as TradeChannel[]).map((ch) => {
    const st: ChannelState = status?.channels[ch].state ?? 'disabled';
    return {
      channel: ch,
      label: ch === 'kamadan' ? 'Kamadan' : 'Ascalon',
      state: st,
      text: t(STATE_KEY[st]),
      pulse: st === 'connected' || st === 'reconnecting',
    };
  });
}

/* ───────────────────────────── Feed helpers ───────────────────────────── */

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function highlightMessage(text: string, alerts: TradeAlert[]): ReactNode {
  const patterns = alerts
    .filter((a) => a.enabled && a.mode === 'contains' && !a.caseSensitive && a.pattern.trim().length >= 2)
    .map((a) => a.pattern.trim());
  if (!patterns.length) return text;
  const unique = Array.from(new Set(patterns.map((p) => p.toLowerCase()))).sort((a, b) => b.length - a.length);
  let re: RegExp;
  try {
    re = new RegExp(`(${unique.map(escapeRegex).join('|')})`, 'gi');
  } catch {
    return text;
  }
  const parts = text.split(re);
  if (parts.length === 1) return text;
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark className="trade-mark" key={i}>
        {part}
      </mark>
    ) : (
      <span key={i}>{part}</span>
    ),
  );
}

function MessageCard({ msg, alerts, clock }: { msg: TradeMessage; alerts: TradeAlert[]; clock: number }) {
  const t = useT();
  const locale = useLocale();
  const intent = safeTradeIntent(msg.message);
  const hints = useMemo(() => {
    const seen = new Set<string>();
    return safePriceHints(msg.message)
      .filter((h) => {
        const key = h.raw.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 5);
  }, [msg.message]);
  const intentLabel = intent === 'wts' ? 'WTS' : intent === 'wtb' ? 'WTB' : 'WTT';

  return (
    <article className={cx('trade-msg', `channel-${msg.channel}`)}>
      <div className="trade-msg-side">
        <span className={cx('intent-tag', `intent-${intent}`)}>{intentLabel}</span>
        <span className={cx('channel-chip', `channel-${msg.channel}`)} title={msg.channel === 'kamadan' ? 'Kamadan' : 'Ascalon'}>
          {msg.channel === 'kamadan' ? 'Kamadan' : 'Ascalon'}
        </span>
      </div>
      <div className="trade-msg-main">
        <div className="trade-msg-head">
          <span className="trade-sender">{msg.sender}</span>
          <span className="trade-time mono" title={`${formatDateTime(msg.timestamp, locale, { dateStyle: 'medium', timeStyle: 'medium' })}`}>
            {formatRelativeTime(msg.timestamp, locale, clock)}
          </span>
          <span className="trade-exact mono" title={t('trade.exactTime')}>
            {formatTime(msg.timestamp, locale)}
          </span>
          <CopyButton text={msg.message} label={t('trade.copyMessage')} copiedLabel={t('common.copied')} className="trade-copy" />
        </div>
        <p className="trade-text selectable">{highlightMessage(msg.message, alerts)}</p>
        {hints.length > 0 && (
          <div className="trade-hints" aria-label={t('trade.priceHints')}>
            {hints.map((h, i) => (
              <span
                className="price-chip mono"
                key={`${h.raw}-${i}`}
                title={h.goldEstimate !== undefined ? `≈ ${formatGold(h.goldEstimate)}` : h.unit}
              >
                {h.raw}
              </span>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}

function FeedTab() {
  const t = useT();
  const locale = useLocale();
  const clock = useClock();
  const trade = useAppStore((s) => s.trade);
  const paused = useAppStore((s) => s.tradePaused);
  const buffer = useAppStore((s) => s.tradeBuffer);
  const setTradePaused = useAppStore((s) => s.setTradePaused);
  const alerts = useAppStore((s) => s.config?.trade.alerts ?? []);
  const pushToast = useAppStore((s) => s.pushToast);

  const [query, setQuery] = useState('');
  const [dir, setDir] = useState<DirFilter>('all');
  const [channel, setChannel] = useState<ChannelFilter>('all');
  const [extra, setExtra] = useState<TradeMessage[]>([]);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(TRADE_FALLBACK_VIEWPORT);
  const listRef = useRef<HTMLDivElement>(null);
  const prevTopRef = useRef<{ filterKey: string; topId: string | null; count: number }>({ filterKey: '', topId: null, count: 0 });

  // Merge live messages with older history loaded on demand; newest first, deduped.
  const allMessages = useMemo(() => {
    if (!trade) return [] as TradeMessage[];
    const seen = new Set<string>();
    const out: TradeMessage[] = [];
    for (const m of [...trade.messages, ...extra]) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      out.push(m);
    }
    out.sort((a, b) => b.timestamp - a.timestamp);
    return out.slice(0, 1200);
  }, [trade, extra]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allMessages.filter((m) => {
      if (channel !== 'all' && m.channel !== channel) return false;
      if (dir !== 'all' && safeTradeIntent(m.message) !== dir) return false;
      if (q && !m.sender.toLowerCase().includes(q) && !m.message.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [allMessages, query, dir, channel]);

  const filterKey = `${query.trim().toLowerCase()}|${dir}|${channel}`;
  // Windowed rendering: only the visible slice (+ overscan) of the fixed-height rows lives in the DOM.
  const vwin = useMemo(
    () => virtualWindow(scrollTop, viewportH, TRADE_ROW_HEIGHT, filtered.length),
    [scrollTop, viewportH, filtered.length],
  );
  const windowRows = filtered.slice(vwin.start, vwin.end);
  const historyCount = trade?.historyCount ?? 0;
  const hasMoreHistory = historyCount > allMessages.length;
  const hasRows = filtered.length > 0;

  // Measure the scroll viewport (and follow resizes) so the window covers the visible area.
  useEffect(() => {
    const el = listRef.current;
    if (!el || !hasRows) return;
    const measure = () => {
      const h = el.clientHeight;
      if (h > 0) setViewportH(h);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasRows]);

  // Search / direction / channel changes jump back to the newest message.
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
    setScrollTop(0);
  }, [filterKey]);

  // Newest-at-top inserts: while scrolled down, shift scrollTop by the number of prepended rows so
  // the message under the cursor stays put. Older history appended at the bottom never shifts.
  useEffect(() => {
    const prev = prevTopRef.current;
    const topId = filtered[0]?.id ?? null;
    const el = listRef.current;
    if (prev.filterKey === filterKey && prev.count > 0 && filtered.length > prev.count && prev.topId && topId !== prev.topId && el && el.scrollTop > 0) {
      const addedAtTop = filtered.findIndex((m) => m.id === prev.topId);
      if (addedAtTop > 0) {
        const next = anchorScrollOnPrepend(el.scrollTop, 0, addedAtTop, TRADE_ROW_HEIGHT);
        el.scrollTop = next;
        setScrollTop(next);
      }
    }
    prevTopRef.current = { filterKey, topId, count: filtered.length };
  }, [filtered, filterKey]);

  const loadMore = useCallback(async () => {
    if (loadingOlder || !hasMoreHistory) return;
    setLoadingOlder(true);
    try {
      const older = await rpc('trade:history', { channel: channel === 'all' ? 'all' : channel, limit: Math.min(1000, extra.length + 200) });
      setExtra((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        const next = [...prev];
        for (const m of older) {
          if (seen.has(m.id)) continue;
          seen.add(m.id);
          next.push(m);
        }
        return next;
      });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setLoadingOlder(false);
    }
  }, [loadingOlder, hasMoreHistory, channel, extra.length, pushToast, t]);

  const exportCsv = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const res = await rpc('trade:exportCsv');
      if (res.canceled) return;
      const rows = typeof res.rows === 'number' && Number.isFinite(res.rows) ? res.rows : 0;
      const skipped = typeof res.skipped === 'number' && Number.isFinite(res.skipped) ? res.skipped : 0;
      const parts: string[] = [t('trade.csv.rows', { rows: formatNumber(rows, locale) })];
      if (res.path) parts.push(res.path);
      if (skipped > 0) parts.push(t('trade.csv.skipped', { count: formatNumber(skipped, locale) }));
      pushToast({ kind: 'success', title: t('trade.csv.exported'), message: parts.join(' · ') });
    } catch (err) {
      pushToast({ kind: 'error', title: t('trade.csv.failed'), message: localizeBackendError(err, t) });
    } finally {
      setExporting(false);
    }
  };

  const onListScroll = () => {
    const el = listRef.current;
    if (!el) return;
    setScrollTop(el.scrollTop);
  };

  const resetFilters = () => {
    setQuery('');
    setDir('all');
    setChannel('all');
  };

  const channelStates = [trade?.status.channels.kamadan.state ?? 'disabled', trade?.status.channels.ascalon.state ?? 'disabled'];
  const anyConnecting = channelStates.some((s) => s === 'connecting' || s === 'reconnecting');
  const anyLive = channelStates.some((s) => s === 'connected');
  const filtersActive = query.trim().length > 0 || dir !== 'all' || channel !== 'all';
  const msgCount = trade?.messages.length ?? 0;

  return (
    <div className="trade-feed-tab">
      <div className="card trade-toolbar">
        <div className="trade-search">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('trade.feed.searchPlaceholder')}
            aria-label={t('trade.feed.search')}
            icon={<Search size={15} aria-hidden="true" />}
            suffix={
              query ? (
                <button type="button" className="input-clear" aria-label={t('trade.feed.clearSearch')} title={t('trade.feed.clearSearch')} onClick={() => setQuery('')}>
                  <X size={13} aria-hidden="true" />
                </button>
              ) : undefined
            }
          />
        </div>
        <Segmented<DirFilter>
          ariaLabel={t('trade.feed.directionFilter')}
          value={dir}
          onChange={setDir}
          size="sm"
          options={[
            { value: 'all', label: t('trade.feed.dirAll') },
            { value: 'wts', label: 'WTS' },
            { value: 'wtb', label: 'WTB' },
          ]}
        />
        <Segmented<ChannelFilter>
          ariaLabel={t('trade.feed.channelFilter')}
          value={channel}
          onChange={setChannel}
          size="sm"
          options={[
            { value: 'all', label: t('trade.feed.channelAll') },
            {
              value: 'kamadan',
              label: (
                <>
                  <span className="seg-dot channel-dot-kamadan" aria-hidden="true" /> Kamadan
                </>
              ),
            },
            {
              value: 'ascalon',
              label: (
                <>
                  <span className="seg-dot channel-dot-ascalon" aria-hidden="true" /> Ascalon
                </>
              ),
            },
          ]}
        />
        <span className="trade-toolbar-spacer" />
        <Button
          variant={paused ? 'primary' : 'secondary'}
          size="sm"
          icon={paused ? <Play size={14} fill="currentColor" aria-hidden="true" /> : <span className="pause-glyph" aria-hidden="true" />}
          onClick={() => setTradePaused(!paused)}
          aria-pressed={paused}
        >
          {paused ? t('trade.feed.resume', { count: buffer.length }) : t('trade.feed.pause')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          icon={<Download size={14} aria-hidden="true" />}
          loading={exporting}
          data-testid="trade-export-csv"
          onClick={() => void exportCsv()}
        >
          {t('trade.feed.exportCsv')}
        </Button>
      </div>

      <div className="trade-feed-meta">
        <span>
          {t('trade.feed.countShown', { shown: filtered.length, total: filtered.length })}
          {allMessages.length > filtered.length && (
            <span className="dim"> {t('trade.feed.filteredFrom', { total: allMessages.length })}</span>
          )}
        </span>
        <span className="trade-feed-meta-right">
          {paused && (
            <span className="trade-paused-pill">
              <span className="inline-dot tone-accent" aria-hidden="true" /> {t('trade.feed.pausedPill', { count: buffer.length })}
            </span>
          )}
          <span className="dim">{t('trade.feed.historyCount', { count: formatNumber(historyCount, locale) })}</span>
        </span>
      </div>

      {paused && (
        <div className="trade-paused-banner" role="status">
          <span className="inline-dot tone-accent is-pulsing" aria-hidden="true" />
          <span className="grow">{t('trade.feed.pausedBanner', { count: buffer.length })}</span>
          <button type="button" className="link-btn" onClick={() => setTradePaused(false)}>
            {t('trade.feed.resumeNow')}
          </button>
        </div>
      )}

      {filtered.length === 0 ? (
        filtersActive && msgCount > 0 ? (
          <Card className="trade-empty-card">
            <EmptyState
              icon={<Search size={22} aria-hidden="true" />}
              title={t('trade.feed.noMatchTitle')}
              text={t('trade.feed.noMatchText')}
              action={
                <Button variant="secondary" size="sm" onClick={resetFilters}>
                  {t('trade.feed.resetFilters')}
                </Button>
              }
            />
          </Card>
        ) : msgCount === 0 && anyConnecting ? (
          <Card className="trade-empty-card">
            <div className="trade-connecting">
              <span className="dot-loader" aria-hidden="true" />
              <div className="empty-title">{t('trade.feed.connectingTitle')}</div>
              <div className="empty-text">{t('trade.feed.connectingText')}</div>
            </div>
          </Card>
        ) : (
          <Card className="trade-empty-card">
            <EmptyState
              icon={<ArrowLeftRight size={22} aria-hidden="true" />}
              title={anyLive ? t('trade.feed.emptyTitle') : t('trade.feed.offlineTitle')}
              text={anyLive ? t('trade.feed.emptyText') : t('trade.feed.offlineText')}
            />
          </Card>
        )
      ) : (
        <div className="trade-feed-list trade-virtual" ref={listRef} onScroll={onListScroll} aria-live="off" tabIndex={0} role="list" aria-label={t('trade.feed.listLabel')}>
          {vwin.topPad > 0 && <div className="trade-virtual-spacer" style={{ height: vwin.topPad }} aria-hidden="true" />}
          {windowRows.map((m, i) => (
            <div key={m.id} className="trade-virtual-row" role="listitem" data-trade-row={vwin.start + i}>
              <MessageCard msg={m} alerts={alerts} clock={clock} />
            </div>
          ))}
          {vwin.bottomPad > 0 && <div className="trade-virtual-spacer" style={{ height: vwin.bottomPad }} aria-hidden="true" />}
          {hasMoreHistory && (
            <div className="trade-more">
              <Button variant="secondary" size="sm" loading={loadingOlder} onClick={() => void loadMore()}>
                {t('trade.feed.loadOlder')}
              </Button>
            </div>
          )}
          {allMessages.length >= MAX_FEED && !hasMoreHistory && <div className="trade-more dim tiny">{t('trade.feed.endOfHistory')}</div>}
        </div>
      )}
    </div>
  );
}

/* ───────────────────────────── Alerts tab ───────────────────────────── */

interface AlertDraft {
  id: string | null;
  name: string;
  enabled: boolean;
  channels: TradeChannel[];
  direction: TradeDirection;
  mode: 'contains' | 'regex';
  pattern: string;
  caseSensitive: boolean;
  actions: { desktop: boolean; sound: boolean; discord: boolean };
  createdAt: string | null;
}

function newDraft(): AlertDraft {
  return {
    id: null,
    name: '',
    enabled: true,
    channels: [],
    direction: 'any',
    mode: 'contains',
    pattern: '',
    caseSensitive: false,
    actions: { desktop: true, sound: true, discord: false },
    createdAt: null,
  };
}

function draftFromAlert(a: TradeAlert): AlertDraft {
  return {
    id: a.id,
    name: a.name,
    enabled: a.enabled,
    channels: [...a.channels],
    direction: a.direction,
    mode: a.mode,
    pattern: a.pattern,
    caseSensitive: a.caseSensitive,
    actions: { ...a.actions },
    createdAt: a.createdAt,
  };
}

function CheckRow({
  checked,
  onChange,
  label,
  hint,
  disabled,
  icon,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
  icon?: ReactNode;
}) {
  return (
    <label className={cx('check-row', disabled && 'is-disabled', checked && 'is-checked')}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="check-box" aria-hidden="true">
        <Check size={12} />
      </span>
      {icon && <span className="check-icon">{icon}</span>}
      <span className="check-text">
        <span className="check-label">{label}</span>
        {hint && <span className="check-hint">{hint}</span>}
      </span>
    </label>
  );
}

/** Localized threshold text for a trader price alert: "ab 500 g" / "unter 50 g". */
function quoteAlertConditionText(
  alert: Pick<TradeQuoteAlert, 'direction' | 'price'>,
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string,
  locale: 'de' | 'en',
): string {
  const price = formatNumber(alert.price, locale);
  return alert.direction === 'above'
    ? t('trade.quoteAlerts.condAbove', { price })
    : t('trade.quoteAlerts.condBelow', { price });
}

function AlertsTab() {
  const t = useT();
  const locale = useLocale();
  const clock = useClock();
  const config = useAppStore((s) => s.config);
  const secrets = useAppStore((s) => s.secrets);
  const trade = useAppStore((s) => s.trade);
  const quoteEntries = useAppStore((s) => s.trade?.quotes?.entries);
  const quoteHits = useAppStore((s) => s.quoteAlertHits);
  const setConfig = useAppStore((s) => s.setConfig);
  const pushToast = useAppStore((s) => s.pushToast);
  const openConfirm = useAppStore((s) => s.openConfirm);

  const alerts = config?.trade.alerts ?? [];
  const hits = trade?.alertHits ?? [];
  const discordReady = !!(config?.discord.enabled && secrets.discordWebhook);

  // "contains" pattern suggestions: live quotes + watchlist + bundled trader catalogue.
  const suggestions = useMemo(
    () => patternSuggestions(quoteEntries, config?.trade.quoteWatchlist),
    [quoteEntries, config?.trade.quoteWatchlist],
  );

  const [draft, setDraft] = useState<AlertDraft | null>(null);
  const [saving, setSaving] = useState(false);

  const update = (patch: Partial<AlertDraft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  const nameError = draft ? (draft.name.trim().length === 0 ? t('trade.alerts.errName') : draft.name.trim().length > 60 ? t('trade.alerts.errNameLong') : null) : null;
  const patternError = draft
    ? draft.pattern.trim().length === 0
      ? t('trade.alerts.errPattern')
      : draft.pattern.length > 200
        ? t('trade.alerts.errPatternLong')
        : draft.mode === 'regex' && regexError(draft.pattern, draft.caseSensitive)
          ? t('trade.alerts.errRegex')
          : null
    : null;

  const preview = useMemo(() => {
    if (!draft || !draft.pattern.trim() || patternError) return null;
    const rule: TradeAlert = {
      id: draft.id ?? 'draft',
      name: draft.name || 'draft',
      enabled: true,
      channels: draft.channels,
      direction: draft.direction,
      mode: draft.mode,
      pattern: draft.pattern,
      caseSensitive: draft.caseSensitive,
      actions: { ...draft.actions },
      createdAt: draft.createdAt ?? new Date().toISOString(),
    };
    const recent = (trade?.messages ?? []).slice(0, 50);
    let count = 0;
    for (const m of recent) if (safeMatchesAlertRule(rule, m)) count++;
    const sample = count > 0 ? firstMatchingMessage(recent, (m) => safeMatchesAlertRule(rule, m)) : null;
    return { count, total: recent.length, sample };
  }, [draft, patternError, trade?.messages]);

  const valid = !!draft && !nameError && !patternError;

  const persistAlerts = async (nextAlerts: TradeAlert[], okTitle: string) => {
    const cfg = await rpc('config:update', { trade: { alerts: nextAlerts } });
    setConfig(cfg);
    pushToast({ kind: 'success', title: okTitle });
  };

  const save = async () => {
    if (!draft || !valid || saving) return;
    const latest = useAppStore.getState().config;
    if (!latest) return;
    setSaving(true);
    try {
      const alert: TradeAlert = {
        id: draft.id ?? `alert-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        name: draft.name.trim(),
        enabled: draft.enabled,
        channels: [...draft.channels],
        direction: draft.direction,
        mode: draft.mode,
        pattern: draft.pattern,
        caseSensitive: draft.caseSensitive,
        actions: { ...draft.actions },
        createdAt: draft.createdAt ?? new Date().toISOString(),
      };
      const existingList = latest.trade.alerts.map((a) => ({ ...a, channels: [...a.channels], actions: { ...a.actions } }));
      const exists = existingList.some((a) => a.id === alert.id);
      if (!exists && existingList.length >= 100) {
        pushToast({ kind: 'warning', title: t('trade.alerts.errLimit') });
        return;
      }
      const nextAlerts = exists ? existingList.map((a) => (a.id === alert.id ? alert : a)) : [...existingList, alert];
      await persistAlerts(nextAlerts, exists ? t('trade.alerts.saved') : t('trade.alerts.created'));
      setDraft(null);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setSaving(false);
    }
  };

  const toggleAlert = async (alert: TradeAlert, enabled: boolean) => {
    const latest = useAppStore.getState().config;
    if (!latest) return;
    try {
      const nextAlerts = latest.trade.alerts.map((a) => ({ ...a, channels: [...a.channels], actions: { ...a.actions }, enabled: a.id === alert.id ? enabled : a.enabled }));
      const cfg = await rpc('config:update', { trade: { alerts: nextAlerts } });
      setConfig(cfg);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  const deleteAlert = (alert: TradeAlert) => {
    openConfirm({
      title: t('trade.alerts.deleteTitle'),
      body: t('trade.alerts.deleteBody', { name: alert.name }),
      confirmLabel: t('trade.alerts.delete'),
      tone: 'danger',
      icon: 'warning',
      onConfirm: async () => {
        const latest = useAppStore.getState().config;
        if (!latest) return;
        const nextAlerts = latest.trade.alerts.filter((a) => a.id !== alert.id).map((a) => ({ ...a, channels: [...a.channels], actions: { ...a.actions } }));
        await persistAlerts(nextAlerts, t('trade.alerts.deleted'));
        if (draft?.id === alert.id) setDraft(null);
      },
    });
  };

  return (
    <div className="alerts-layout">
      <div className="alerts-col">
        <Card className="alerts-card">
          <SectionHeader
            title={t('trade.alerts.rulesTitle')}
            subtitle={t('trade.alerts.rulesSub', { count: alerts.length })}
            icon={<BellRing size={16} aria-hidden="true" />}
            actions={
              <Button variant="primary" size="sm" icon={<Plus size={14} aria-hidden="true" />} onClick={() => setDraft(newDraft())}>
                {t('trade.alerts.new')}
              </Button>
            }
          />
          {alerts.length === 0 ? (
            <EmptyState
              compact
              icon={<BellRing size={20} aria-hidden="true" />}
              title={t('trade.alerts.emptyTitle')}
              text={t('trade.alerts.emptyText')}
              action={
                <Button variant="primary" size="sm" icon={<Plus size={14} aria-hidden="true" />} onClick={() => setDraft(newDraft())}>
                  {t('trade.alerts.new')}
                </Button>
              }
            />
          ) : (
            <ul className="alert-rules">
              {alerts.map((a) => (
                <li key={a.id} className={cx('alert-rule', draft?.id === a.id && 'is-editing', !a.enabled && 'is-off')}>
                  <div className="alert-rule-top">
                    <Toggle checked={a.enabled} onChange={(next) => void toggleAlert(a, next)} label={t('trade.alerts.toggleLabel', { name: a.name })} size="sm" hideLabel />
                    <div className="alert-rule-title">
                      <span className="alert-rule-name truncate" title={a.name}>
                        {a.name}
                      </span>
                      <span className="alert-rule-meta">
                        <span className="mono alert-pattern-preview truncate" title={a.pattern}>
                          {a.mode === 'regex' ? `/${a.pattern}/${a.caseSensitive ? '' : 'i'}` : `„${a.pattern}“`}
                        </span>
                      </span>
                    </div>
                    <div className="alert-rule-actions">
                      <IconButton
                        label={t('trade.alerts.edit')}
                        size="sm"
                        variant="ghost"
                        onClick={() => setDraft(draftFromAlert(a))}
                      >
                        <Pencil size={14} aria-hidden="true" />
                      </IconButton>
                      <IconButton label={t('trade.alerts.delete')} size="sm" variant="ghost" tone="danger" onClick={() => deleteAlert(a)}>
                        <Trash2 size={14} aria-hidden="true" />
                      </IconButton>
                    </div>
                  </div>
                  <div className="alert-rule-tags">
                    {a.channels.length === 0 ? (
                      <Badge tone="neutral">{t('trade.alerts.bothChannels')}</Badge>
                    ) : (
                      a.channels.map((ch) => (
                        <Badge key={ch} tone={ch === 'kamadan' ? 'info' : 'violet'}>
                          {ch === 'kamadan' ? 'Kamadan' : 'Ascalon'}
                        </Badge>
                      ))
                    )}
                    <Badge tone={a.direction === 'any' ? 'neutral' : 'accent'}>
                      {a.direction === 'any' ? t('trade.alerts.dirAny') : a.direction.toUpperCase()}
                    </Badge>
                    <Badge tone="neutral">{a.mode === 'regex' ? t('trade.alerts.modeRegex') : t('trade.alerts.modeContains')}</Badge>
                    <span className="alert-rule-actions-icons">
                      {a.actions.desktop && <BellRing size={13} aria-label={t('trade.alerts.actionDesktop')} />}
                      {a.actions.sound && <Volume2 size={13} aria-label={t('trade.alerts.actionSound')} />}
                      {a.actions.discord && <Webhook size={13} aria-label={t('trade.alerts.actionDiscord')} />}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="alerts-card hits-card">
          <SectionHeader
            title={t('trade.alerts.hitsTitle')}
            subtitle={t('trade.alerts.hitsSub', { count: hits.length })}
            icon={<BellRing size={16} aria-hidden="true" />}
          />
          {hits.length === 0 ? (
            <EmptyState compact icon={<BellRing size={20} aria-hidden="true" />} title={t('trade.alerts.hitsEmpty')} text={t('trade.alerts.hitsEmptyText')} />
          ) : (
            <ul className="alert-hits">
              {hits.slice(0, 10).map((h: TradeAlertHit) => (
                <li key={h.id} className="alert-hit">
                  <div className="alert-hit-head">
                    <span className="alert-hit-name">{h.alertName}</span>
                    <span className={cx('channel-chip', `channel-${h.message.channel}`)}>{h.message.channel === 'kamadan' ? 'Kamadan' : 'Ascalon'}</span>
                    <span className="grow" />
                    <span className="mono tiny dim" title={formatDateTime(h.matchedAt, locale)}>
                      {formatRelativeTime(h.matchedAt, locale, clock)}
                    </span>
                  </div>
                  <div className="alert-hit-text selectable">
                    <span className="alert-hit-sender">{h.message.sender}:</span> {h.message.message}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="alerts-card quote-hits-card">
          <SectionHeader
            title={t('trade.quoteAlerts.hitsTitle')}
            subtitle={t('trade.quoteAlerts.hitsSub', { count: quoteHits.length })}
            icon={<BellRing size={16} aria-hidden="true" />}
          />
          {quoteHits.length === 0 ? (
            <EmptyState compact icon={<BellRing size={20} aria-hidden="true" />} title={t('trade.quoteAlerts.hitsEmpty')} text={t('trade.quoteAlerts.hitsEmptyText')} />
          ) : (
            <ul className="alert-hits">
              {quoteHits.slice(0, 12).map((h, i) => (
                <li key={`${h.alert.id}-${h.at}-${i}`} className="alert-hit">
                  <div className="alert-hit-head">
                    <span className="alert-hit-name">{h.alert.name || h.entry.name || h.alert.key}</span>
                    <Badge tone={h.alert.direction === 'above' ? 'success' : 'info'}>{quoteAlertConditionText(h.alert, t, locale)}</Badge>
                    <span className="grow" />
                    <span className="mono tiny dim" title={formatDateTime(h.at, locale)}>
                      {formatRelativeTime(h.at, locale, clock)}
                    </span>
                  </div>
                  <div className="alert-hit-text selectable">
                    <span className="alert-hit-sender">{t('trade.quoteAlerts.hitPrice', { price: formatNumber(h.price, locale) })}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card className="alerts-card editor-card">
        {!draft ? (
          <div className="alert-editor-empty">
            <span className="empty-icon">
              <BellRing size={22} aria-hidden="true" />
            </span>
            <div className="empty-title">{t('trade.alerts.editorPlaceholderTitle')}</div>
            <div className="empty-text">{t('trade.alerts.editorPlaceholderText')}</div>
            <Button variant="primary" size="sm" icon={<Plus size={14} aria-hidden="true" />} onClick={() => setDraft(newDraft())}>
              {t('trade.alerts.new')}
            </Button>
          </div>
        ) : (
          <div className="alert-editor">
            <SectionHeader
              title={draft.id ? t('trade.alerts.editorEdit') : t('trade.alerts.editorNew')}
              icon={draft.id ? <Pencil size={16} aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}
              actions={
                <IconButton label={t('trade.alerts.cancel')} size="sm" onClick={() => setDraft(null)}>
                  <X size={15} aria-hidden="true" />
                </IconButton>
              }
            />

            <Field label={t('trade.alerts.fieldName')} htmlFor="alert-name">
              <Input
                id="alert-name"
                value={draft.name}
                maxLength={60}
                placeholder={t('trade.alerts.namePlaceholder')}
                invalid={draft.name.length > 0 && !!nameError}
                onChange={(e) => update({ name: e.target.value })}
              />
            </Field>

            <div className="alert-editor-row">
              <Field label={t('trade.alerts.fieldChannels')} hint={draft.channels.length === 0 ? t('trade.alerts.channelHint') : undefined}>
                <div className="chip-select">
                  {(['kamadan', 'ascalon'] as TradeChannel[]).map((ch) => {
                    const on = draft.channels.includes(ch);
                    return (
                      <button
                        key={ch}
                        type="button"
                        className={cx('chip-toggle', on && 'is-on')}
                        aria-pressed={on}
                        onClick={() => update({ channels: on ? draft.channels.filter((c) => c !== ch) : [...draft.channels, ch] })}
                      >
                        <span className={cx('seg-dot', ch === 'kamadan' ? 'channel-dot-kamadan' : 'channel-dot-ascalon')} aria-hidden="true" />
                        {ch === 'kamadan' ? 'Kamadan' : 'Ascalon'}
                        {on && <Check size={13} aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              </Field>
              <Field label={t('trade.alerts.fieldDirection')}>
                <Segmented<TradeDirection>
                  ariaLabel={t('trade.alerts.fieldDirection')}
                  value={draft.direction}
                  onChange={(direction) => update({ direction })}
                  size="sm"
                  options={[
                    { value: 'any', label: t('trade.alerts.dirAny') },
                    { value: 'wts', label: 'WTS' },
                    { value: 'wtb', label: 'WTB' },
                  ]}
                />
              </Field>
            </div>

            <Field label={t('trade.alerts.fieldMode')}>
              <Segmented<'contains' | 'regex'>
                ariaLabel={t('trade.alerts.fieldMode')}
                value={draft.mode}
                onChange={(mode) => update({ mode })}
                size="sm"
                options={[
                  { value: 'contains', label: t('trade.alerts.modeContains') },
                  { value: 'regex', label: t('trade.alerts.modeRegex') },
                ]}
              />
            </Field>

            <Field label={t('trade.alerts.fieldPattern')} htmlFor="alert-pattern" hint={draft.mode === 'contains' ? t('trade.alerts.patternSuggestHint') : undefined}>
              {draft.mode === 'contains' ? (
                <Input
                  id="alert-pattern"
                  mono
                  list="alert-pattern-items"
                  autoComplete="off"
                  value={draft.pattern}
                  maxLength={200}
                  spellCheck={false}
                  invalid={!!patternError && draft.pattern.length > 0}
                  placeholder={t('trade.alerts.patternPlaceholder')}
                  onChange={(e) => update({ pattern: e.target.value })}
                />
              ) : (
                <Textarea
                  id="alert-pattern"
                  mono
                  rows={2}
                  value={draft.pattern}
                  maxLength={220}
                  spellCheck={false}
                  invalid={!!patternError && draft.pattern.length > 0}
                  placeholder={t('trade.alerts.patternPlaceholderRegex')}
                  onChange={(e) => update({ pattern: e.target.value })}
                />
              )}
            </Field>
            {draft.mode === 'contains' && (
              <datalist id="alert-pattern-items">
                {suggestions.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            )}

            <div className="alert-editor-checks">
              <CheckRow
                checked={draft.caseSensitive}
                onChange={(caseSensitive) => update({ caseSensitive })}
                label={t('trade.alerts.caseSensitive')}
                hint={t('trade.alerts.caseSensitiveHint')}
              />
            </div>

            {draft.pattern.trim().length > 0 && patternError && draft.mode === 'regex' && draft.pattern.length <= 200 && (
              <div className="alert-inline-error" role="alert">
                <TriangleAlert size={14} aria-hidden="true" /> {patternError}
              </div>
            )}

            <div className="alert-preview" aria-live="polite">
              {preview ? (
                <>
                  {preview.count > 0 ? (
                    <span className="alert-preview-ok">
                      <Check size={14} aria-hidden="true" /> {t('trade.alerts.previewMatches', { count: preview.count, total: preview.total })}
                    </span>
                  ) : (
                    <span className="alert-preview-none">{t('trade.alerts.previewNoMatches', { total: preview.total })}</span>
                  )}
                  {preview.count > 0 && preview.sample && (
                    <span className="alert-preview-sample truncate" title={preview.sample}>
                      {t('trade.alerts.previewSample', { sample: preview.sample })}
                    </span>
                  )}
                </>
              ) : (
                <span className="dim">{t('trade.alerts.previewHint')}</span>
              )}
            </div>

            <div className="alert-editor-actions">
              <div className="eyebrow">{t('trade.alerts.fieldActions')}</div>
              <div className="alert-action-grid">
                <CheckRow
                  checked={draft.actions.desktop}
                  onChange={(desktop) => update({ actions: { ...draft.actions, desktop } })}
                  label={t('trade.alerts.actionDesktop')}
                  hint={t('trade.alerts.actionDesktopHint')}
                  icon={<BellRing size={15} aria-hidden="true" />}
                />
                <CheckRow
                  checked={draft.actions.sound}
                  onChange={(sound) => update({ actions: { ...draft.actions, sound } })}
                  label={t('trade.alerts.actionSound')}
                  hint={t('trade.alerts.actionSoundHint')}
                  icon={<Volume2 size={15} aria-hidden="true" />}
                />
                <CheckRow
                  checked={draft.actions.discord && discordReady}
                  onChange={(discord) => update({ actions: { ...draft.actions, discord } })}
                  label={t('trade.alerts.actionDiscord')}
                  hint={discordReady ? t('trade.alerts.actionDiscordHint') : t('trade.alerts.discordUnavailable')}
                  icon={<Webhook size={15} aria-hidden="true" />}
                  disabled={!discordReady}
                />
              </div>
            </div>

            <div className="alert-editor-foot">
              <Button variant="ghost" onClick={() => setDraft(null)}>
                {t('trade.alerts.cancel')}
              </Button>
              <Button variant="primary" icon={<Save size={15} aria-hidden="true" />} loading={saving} disabled={!valid} onClick={() => void save()}>
                {draft.id ? t('trade.alerts.save') : t('trade.alerts.create')}
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

/* ───────────────────────────── Quotes tab ───────────────────────────── */

const GROUP_KEY: Record<TraderQuoteGroup, TranslationKey> = {
  material: 'trade.quotes.groupMaterial',
  rune: 'trade.quotes.groupRune',
  dye: 'trade.quotes.groupDye',
  other: 'trade.quotes.groupOther',
};

function QuotesTab() {
  const t = useT();
  const locale = useLocale();
  const clock = useClock();
  const quotes = useAppStore((s) => s.trade?.quotes);
  const config = useAppStore((s) => s.config);
  const secrets = useAppStore((s) => s.secrets);
  const setQuotes = useAppStore((s) => s.setQuotes);
  const setConfig = useAppStore((s) => s.setConfig);
  const pushToast = useAppStore((s) => s.pushToast);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<QuoteGroupFilter>('all');
  const [refreshing, setRefreshing] = useState(false);
  const [alarmDraft, setAlarmDraft] = useState<QuoteAlarmDraft | null>(null);
  const [alarmError, setAlarmError] = useState<string | null>(null);
  const [savingAlarm, setSavingAlarm] = useState(false);
  const [history, setHistory] = useState<TradePriceHistory | null>(null);
  const historyReqRef = useRef(0);

  const watchlist = config?.trade.quoteWatchlist ?? [];
  const watchSet = useMemo(() => new Set(watchlist), [watchlist]);
  const quoteAlerts = config?.trade.quoteAlerts ?? [];
  const discordReady = !!(config?.discord.enabled && secrets.discordWebhook);

  const entries = quotes?.entries ?? [];
  const groupsPresent = useMemo(() => {
    const set = new Set<TraderQuoteGroup>();
    for (const e of entries) set.add(e.group);
    return set;
  }, [entries]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries
      .filter((e) => (group === 'all' ? true : e.group === group))
      .filter((e) => (q ? e.name.toLowerCase().includes(q) || e.key.toLowerCase().includes(q) : true))
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, locale === 'de' ? 'de' : 'en'));
  }, [entries, group, query, locale]);

  const pinned = filtered.filter((e) => watchSet.has(e.key));
  const rest = filtered.filter((e) => !watchSet.has(e.key));

  /* ── 7-day price trend (trade:priceHistory) for watched / visible quote keys ── */
  const historyKeys = useMemo(
    () =>
      trendHistoryKeys(
        watchlist,
        entries.map((e) => e.key),
        filtered.map((e) => e.key),
      ),
    [watchlist, entries, filtered],
  );
  const historyKeysSig = historyKeys.join('\n');
  const quotesUpdatedAt = quotes?.updatedAt ?? '';
  const quotesSource = quotes?.source ?? 'none';
  useEffect(() => {
    const keys = historyKeysSig ? historyKeysSig.split('\n').slice(0, MAX_TREND_KEYS) : [];
    const requestId = ++historyReqRef.current;
    if (keys.length === 0) {
      setHistory(null);
      return;
    }
    let disposed = false;
    const load = async () => {
      try {
        const res = await rpc('trade:priceHistory', { keys, days: PRICE_HISTORY_DAYS });
        if (!disposed && requestId === historyReqRef.current) setHistory(res);
      } catch {
        /* Trend data is optional: tolerate errors/empty silently (no error toast). */
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), PRICE_HISTORY_REFRESH_MS);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [historyKeysSig, quotesUpdatedAt, quotesSource]);

  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const snap = await rpc('trade:refreshQuotes');
      setQuotes(snap);
    } catch (err) {
      pushToast({ kind: 'error', title: t('trade.quotes.refreshFailed'), message: localizeBackendError(err, t) });
    } finally {
      setRefreshing(false);
    }
  };

  const toggleWatch = async (entry: TraderQuoteEntry) => {
    const latest = useAppStore.getState().config;
    if (!latest) return;
    const cur = latest.trade.quoteWatchlist ?? [];
    const has = cur.includes(entry.key);
    if (!has && cur.length >= 500) {
      pushToast({ kind: 'warning', title: t('trade.quotes.watchlistLimit') });
      return;
    }
    const next = has ? cur.filter((k) => k !== entry.key) : [...cur, entry.key];
    try {
      const cfg = await rpc('config:update', { trade: { quoteWatchlist: next } });
      setConfig(cfg);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  /* ── Price alerts (config.trade.quoteAlerts) ── */

  const openAlarm = (entry: TraderQuoteEntry) => {
    setAlarmDraft(newQuoteAlarmDraft(entry));
    setAlarmError(null);
  };

  const closeAlarm = () => {
    setAlarmDraft(null);
    setAlarmError(null);
  };

  const patchAlarm = (patch: Partial<QuoteAlarmDraft>) => {
    setAlarmDraft((d) => (d ? { ...d, ...patch } : d));
    setAlarmError(null);
  };

  const patchAlarmActions = (patch: Partial<QuoteAlarmDraft['actions']>) => {
    setAlarmDraft((d) => (d ? { ...d, actions: { ...d.actions, ...patch } } : d));
  };

  const alarmPriceInvalid = !!alarmDraft && alarmDraft.price.trim().length > 0 && parseQuoteAlertPrice(alarmDraft.price) === null;

  const saveAlarm = async () => {
    if (!alarmDraft || savingAlarm) return;
    const latest = useAppStore.getState().config;
    if (!latest) return;
    const existing = latest.trade.quoteAlerts ?? [];
    const built = buildQuoteAlert(alarmDraft, existing.length);
    if (!built.ok) {
      const msg = built.reason === 'limit' ? t('trade.quoteAlerts.errLimit') : t('trade.quoteAlerts.errPrice');
      setAlarmError(msg);
      pushToast({ kind: 'warning', title: t('trade.quoteAlerts.saveFailed'), message: msg });
      return;
    }
    if (hasDuplicateQuoteAlert(existing, built.alert)) {
      const msg = t('trade.quoteAlerts.errDuplicate');
      setAlarmError(msg);
      pushToast({ kind: 'warning', title: t('trade.quoteAlerts.saveFailed'), message: msg });
      return;
    }
    setSavingAlarm(true);
    try {
      const cfg = await rpc('config:update', { trade: { quoteAlerts: [...existing, built.alert] } });
      setConfig(cfg);
      pushToast({
        kind: 'success',
        title: t('trade.quoteAlerts.created'),
        message: `${built.alert.name || built.alert.key} · ${quoteAlertConditionText(built.alert, t, locale)}`,
      });
      setAlarmDraft(null);
      setAlarmError(null);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setSavingAlarm(false);
    }
  };

  const persistQuoteAlerts = async (next: TradeQuoteAlert[], okTitle?: string) => {
    try {
      const cfg = await rpc('config:update', { trade: { quoteAlerts: next } });
      setConfig(cfg);
      if (okTitle) pushToast({ kind: 'success', title: okTitle });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  const toggleQuoteAlert = (alert: TradeQuoteAlert, enabled: boolean) => {
    const latest = useAppStore.getState().config;
    if (!latest) return;
    const next = (latest.trade.quoteAlerts ?? []).map((a) => ({
      ...a,
      actions: { ...a.actions },
      enabled: a.id === alert.id ? enabled : a.enabled,
    }));
    void persistQuoteAlerts(next);
  };

  const deleteQuoteAlert = (alert: TradeQuoteAlert) => {
    const latest = useAppStore.getState().config;
    if (!latest) return;
    const next = (latest.trade.quoteAlerts ?? []).filter((a) => a.id !== alert.id).map((a) => ({ ...a, actions: { ...a.actions } }));
    void persistQuoteAlerts(next, t('trade.quoteAlerts.deleted'));
  };

  const source = quotes?.source ?? 'none';
  const groupOptions: { value: QuoteGroupFilter; label: string; count: number }[] = [
    { value: 'all', label: t('trade.quotes.groupAll'), count: entries.length },
    { value: 'material', label: t('trade.quotes.groupMaterial'), count: entries.filter((e) => e.group === 'material').length },
    { value: 'rune', label: t('trade.quotes.groupRune'), count: entries.filter((e) => e.group === 'rune').length },
    { value: 'dye', label: t('trade.quotes.groupDye'), count: entries.filter((e) => e.group === 'dye').length },
  ];
  if (groupsPresent.has('other')) groupOptions.push({ value: 'other', label: t('trade.quotes.groupOther'), count: entries.filter((e) => e.group === 'other').length });

  const renderRow = (e: TraderQuoteEntry, isPinned: boolean) => {
    const spread = e.buy !== null && e.sell !== null ? e.sell - e.buy : null;
    const spreadTone = spread === null ? 'neutral' : spread > 0 ? 'positive' : spread < 0 ? 'negative' : 'zero';
    const hasAlarm = quoteAlerts.some((a) => a.key === e.key);
    const editing = alarmDraft?.key === e.key;
    const trendPoints = history?.series?.[e.key] ?? [];
    const trendStats = priceSeriesStats(trendPoints);
    const trendGeo = trendStats ? sparklineGeometry(trendPoints) : null;
    const trendDeltaTone =
      trendStats?.deltaPct === null || trendStats?.deltaPct === undefined
        ? 'neutral'
        : trendStats.deltaPct > 0
          ? 'positive'
          : trendStats.deltaPct < 0
            ? 'negative'
            : 'zero';
    // Watched rows always show the trend line; without a watchlist, visible rows with history do.
    const showTrend = isPinned || (watchlist.length === 0 && trendStats !== null);
    return (
      <Fragment key={e.key}>
        <div className={cx('quote-row', isPinned && 'is-pinned', editing && 'is-editing-alarm')} role="row">
          <span role="cell" className="quote-star">
            <button
              type="button"
              className={cx('quote-star-btn', isPinned && 'is-on')}
              aria-label={isPinned ? t('trade.quotes.unwatch', { name: e.name }) : t('trade.quotes.watch', { name: e.name })}
              aria-pressed={isPinned}
              title={isPinned ? t('trade.quotes.unwatch', { name: e.name }) : t('trade.quotes.watch', { name: e.name })}
              onClick={() => void toggleWatch(e)}
            >
              <Star size={15} fill={isPinned ? 'currentColor' : 'none'} aria-hidden="true" />
            </button>
          </span>
          <span role="cell" className="quote-name">
            <span className={cx('quote-group-dot', `group-${e.group}`)} aria-hidden="true" title={t(GROUP_KEY[e.group])} />
            <span className="truncate" title={`${e.name} · ${e.key}`}>
              {e.name}
            </span>
          </span>
          <span role="cell" className="quote-price mono">
            {e.buy !== null ? formatGold(e.buy) : '–'}
          </span>
          <span role="cell" className="quote-price mono">
            {e.sell !== null ? formatGold(e.sell) : '–'}
          </span>
          <span role="cell" className={cx('quote-spread mono', `is-${spreadTone}`)}>
            {spread === null ? '–' : spread > 0 ? `+${formatGold(spread)}` : formatGold(spread)}
          </span>
          <span role="cell" className="quote-updated dim">
            {e.updatedAt ? formatRelativeTime(e.updatedAt, locale, clock) : '–'}
          </span>
          <span role="cell" className="quote-alarm">
            <button
              type="button"
              className={cx('quote-alarm-btn', isPinned && 'is-pinned', hasAlarm && 'has-alert', editing && 'is-on')}
              aria-label={t('trade.quoteAlerts.openFor', { name: e.name })}
              aria-pressed={editing}
              title={hasAlarm ? t('trade.quoteAlerts.hasAlertTitle', { name: e.name }) : t('trade.quoteAlerts.openFor', { name: e.name })}
              onClick={() => (editing ? closeAlarm() : openAlarm(e))}
            >
              <BellRing size={15} aria-hidden="true" />
            </button>
          </span>
        </div>
        {showTrend && (
          <div className={cx('quote-trend-row', isPinned && 'is-pinned')} data-key={e.key} data-testid="quote-trend">
            {trendStats && trendGeo ? (
              <>
                <div
                  className="quote-sparkline"
                  data-testid="quote-sparkline"
                  data-key={e.key}
                  role="img"
                  aria-label={t('trade.trend.sparklineLabel', { name: e.name })}
                  title={t('trade.trend.tooltip', {
                    count: trendStats.count,
                    min: formatGold(trendStats.min),
                    max: formatGold(trendStats.max),
                  })}
                >
                  <svg viewBox={`0 0 ${trendGeo.width} ${trendGeo.height}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
                    <path className="quote-sparkline-area" d={trendGeo.area} />
                    <path className="quote-sparkline-line" d={trendGeo.line} />
                  </svg>
                </div>
                <div className="quote-trend-stats">
                  <span className="quote-trend-stat">
                    <span className="quote-trend-label">{t('trade.trend.min')}</span>
                    <span className="mono">{formatGold(trendStats.min)}</span>
                  </span>
                  <span className="quote-trend-stat">
                    <span className="quote-trend-label">{t('trade.trend.max')}</span>
                    <span className="mono">{formatGold(trendStats.max)}</span>
                  </span>
                  <span className="quote-trend-stat">
                    <span className="quote-trend-label">{t('trade.trend.median')}</span>
                    <span className="mono">{formatGold(trendStats.median)}</span>
                  </span>
                  <span className="quote-trend-stat">
                    <span className="quote-trend-label">{t('trade.trend.delta')}</span>
                    <span className={cx('mono', 'quote-trend-delta', `is-${trendDeltaTone}`)}>
                      {formatDeltaPct(trendStats.deltaPct, locale)}
                    </span>
                  </span>
                  {spread !== null && (
                    <span className="quote-trend-stat">
                      <span className="quote-trend-label">{t('trade.trend.spread')}</span>
                      <span className={cx('mono', `is-${spreadTone}`)}>
                        {spread > 0 ? `+${formatGold(spread)}` : formatGold(spread)}
                      </span>
                    </span>
                  )}
                </div>
              </>
            ) : (
              <span className="quote-trend-empty">{t('trade.trend.noHistory')}</span>
            )}
          </div>
        )}
        {editing && alarmDraft && (
          <div className="quote-alarm-form" role="group" aria-label={t('trade.quoteAlerts.formTitle', { name: e.name })}>
            <div className="quote-alarm-form-head">
              <BellRing size={14} aria-hidden="true" />
              <span className="quote-alarm-form-title">{t('trade.quoteAlerts.formTitle', { name: e.name })}</span>
              <span className="grow" />
              <IconButton label={t('trade.quoteAlerts.cancel')} size="sm" variant="ghost" onClick={closeAlarm}>
                <X size={14} aria-hidden="true" />
              </IconButton>
            </div>
            <div className="quote-alarm-form-row">
              <Segmented<TradeQuoteAlertDirection>
                ariaLabel={t('trade.quoteAlerts.directionLabel')}
                size="sm"
                value={alarmDraft.direction}
                onChange={(direction) => patchAlarm({ direction })}
                options={[
                  { value: 'above', label: t('trade.quoteAlerts.dirAbove') },
                  { value: 'below', label: t('trade.quoteAlerts.dirBelow') },
                ]}
              />
              <div className="quote-alarm-price">
                <Input
                  inputSize="sm"
                  mono
                  inputMode="decimal"
                  autoComplete="off"
                  value={alarmDraft.price}
                  placeholder={t('trade.quoteAlerts.pricePlaceholder')}
                  aria-label={t('trade.quoteAlerts.priceLabel')}
                  invalid={alarmPriceInvalid}
                  onChange={(ev) => patchAlarm({ price: ev.target.value })}
                  onKeyDown={(ev) => {
                    if (ev.key === 'Enter') void saveAlarm();
                  }}
                  suffix={<span className="quote-alarm-unit tiny dim">g</span>}
                />
              </div>
              <div className="quote-alarm-checks">
                <label className="quote-alarm-check">
                  <input type="checkbox" checked={alarmDraft.actions.desktop} onChange={(ev) => patchAlarmActions({ desktop: ev.target.checked })} />
                  <BellRing size={13} aria-hidden="true" />
                  <span>{t('trade.quoteAlerts.actionDesktop')}</span>
                </label>
                <label className="quote-alarm-check">
                  <input type="checkbox" checked={alarmDraft.actions.sound} onChange={(ev) => patchAlarmActions({ sound: ev.target.checked })} />
                  <Volume2 size={13} aria-hidden="true" />
                  <span>{t('trade.quoteAlerts.actionSound')}</span>
                </label>
                <label className={cx('quote-alarm-check', !discordReady && 'is-disabled')} title={discordReady ? undefined : t('trade.alerts.discordUnavailable')}>
                  <input
                    type="checkbox"
                    disabled={!discordReady}
                    checked={alarmDraft.actions.discord && discordReady}
                    onChange={(ev) => patchAlarmActions({ discord: ev.target.checked })}
                  />
                  <Webhook size={13} aria-hidden="true" />
                  <span>{t('trade.quoteAlerts.actionDiscord')}</span>
                </label>
              </div>
              <span className="grow" />
              <Button variant="ghost" size="sm" onClick={closeAlarm}>
                {t('trade.quoteAlerts.cancel')}
              </Button>
              <Button
                variant="primary"
                size="sm"
                icon={<Save size={14} aria-hidden="true" />}
                loading={savingAlarm}
                disabled={savingAlarm || alarmDraft.price.trim().length === 0}
                onClick={() => void saveAlarm()}
              >
                {t('trade.quoteAlerts.save')}
              </Button>
            </div>
            {alarmError && (
              <div className="inline-error" role="alert">
                <TriangleAlert size={13} aria-hidden="true" /> {alarmError}
              </div>
            )}
            <div className="quote-alarm-hint tiny dim">{t('trade.quoteAlerts.hint')}</div>
          </div>
        )}
      </Fragment>
    );
  };

  return (
    <div className="quotes-tab">
      <div className="card quotes-toolbar">
        <div className="quotes-info">
          <span className="quotes-updated">
            <span className={cx('quotes-source-dot', `is-${source}`)} aria-hidden="true" />
            {quotes?.updatedAt ? t('trade.quotes.updated', { time: formatRelativeTime(quotes.updatedAt, locale, clock) }) : t('trade.quotes.updatedNever')}
          </span>
          <Badge tone={source === 'live' ? 'success' : source === 'cache' ? 'warning' : 'neutral'} dot>
            {source === 'live' ? t('trade.quotes.sourceLive') : source === 'cache' ? t('trade.quotes.sourceCache') : t('trade.quotes.sourceNone')}
          </Badge>
          <span className="dim tiny">{t('trade.quotes.autoRefresh', { seconds: config?.trade.traderRefreshSeconds ?? 30 })}</span>
        </div>
        <span className="grow" />
        <div className="quotes-search">
          <Input
            inputSize="sm"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('trade.quotes.searchPlaceholder')}
            aria-label={t('trade.quotes.search')}
            icon={<Search size={14} aria-hidden="true" />}
            suffix={
              query ? (
                <button type="button" className="input-clear" aria-label={t('trade.feed.clearSearch')} onClick={() => setQuery('')}>
                  <X size={13} aria-hidden="true" />
                </button>
              ) : undefined
            }
          />
        </div>
        <Button variant="secondary" size="sm" icon={<RefreshCw size={14} className={cx(refreshing && 'spin')} aria-hidden="true" />} loading={refreshing} onClick={() => void refresh()}>
          {t('trade.quotes.refresh')}
        </Button>
      </div>

      <div className="quotes-filter-row">
        <Segmented<QuoteGroupFilter>
          ariaLabel={t('trade.quotes.groupFilter')}
          value={group}
          onChange={setGroup}
          size="sm"
          options={groupOptions.map((g) => ({ value: g.value, label: g.label, count: g.count }))}
        />
        <span className="grow" />
        <span className="dim tiny">{t('trade.quotes.showing', { shown: filtered.length, total: entries.length })}</span>
      </div>

      {quotes?.error && entries.length > 0 && (
        <div className="callout callout-warning quotes-warning">
          <TriangleAlert size={15} aria-hidden="true" />
          <div className="callout-text">{t('trade.quotes.cacheWarning')}</div>
        </div>
      )}

      <Card className="quote-alerts-card">
        <SectionHeader
          title={t('trade.quoteAlerts.title')}
          subtitle={t('trade.quoteAlerts.sub', { count: quoteAlerts.length })}
          icon={<BellRing size={16} aria-hidden="true" />}
        />
        {quoteAlerts.length === 0 ? (
          <EmptyState
            compact
            icon={<BellRing size={20} aria-hidden="true" />}
            title={t('trade.quoteAlerts.emptyTitle')}
            text={t('trade.quoteAlerts.emptyText')}
          />
        ) : (
          <ul className="quote-alert-list" aria-label={t('trade.quoteAlerts.title')}>
            {quoteAlerts.map((a) => (
              <li key={a.id} className={cx('quote-alert-row', !a.enabled && 'is-off')}>
                <Toggle
                  checked={a.enabled}
                  onChange={(next) => toggleQuoteAlert(a, next)}
                  label={t('trade.quoteAlerts.toggleLabel', { name: a.name || a.key })}
                  size="sm"
                  hideLabel
                />
                <div className="quote-alert-text">
                  <span className="quote-alert-name truncate" title={a.name || a.key}>
                    {a.name || a.key}
                  </span>
                  <span className="quote-alert-cond tiny dim">{quoteAlertConditionText(a, t, locale)}</span>
                </div>
                <span className="alert-rule-actions-icons">
                  {a.actions.desktop && <BellRing size={13} aria-label={t('trade.alerts.actionDesktop')} />}
                  {a.actions.sound && <Volume2 size={13} aria-label={t('trade.alerts.actionSound')} />}
                  {a.actions.discord && <Webhook size={13} aria-label={t('trade.alerts.actionDiscord')} />}
                </span>
                <IconButton
                  label={t('trade.quoteAlerts.delete', { name: a.name || a.key })}
                  size="sm"
                  variant="ghost"
                  tone="danger"
                  onClick={() => deleteQuoteAlert(a)}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="card quotes-card">
        {entries.length === 0 ? (
          <EmptyState
            icon={<ArrowLeftRight size={22} aria-hidden="true" />}
            title={t('trade.quotes.emptyTitle')}
            text={t('trade.quotes.emptyText')}
            action={
              <Button variant="primary" size="sm" icon={<RefreshCw size={14} aria-hidden="true" />} loading={refreshing} onClick={() => void refresh()}>
                {t('trade.quotes.refresh')}
              </Button>
            }
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            compact
            icon={<Search size={20} aria-hidden="true" />}
            title={t('trade.quotes.noMatchTitle')}
            text={t('trade.quotes.noMatchText')}
            action={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setQuery('');
                  setGroup('all');
                }}
              >
                {t('trade.feed.resetFilters')}
              </Button>
            }
          />
        ) : (
          <div className="quotes-table" role="table" aria-label={t('trade.quotes.title')}>
            <div className="quote-row quote-head" role="row">
              <span role="columnheader" />
              <span role="columnheader">{t('trade.quotes.colItem')}</span>
              <span role="columnheader" className="quote-num">
                {t('trade.quotes.colBuy')}
              </span>
              <span role="columnheader" className="quote-num">
                {t('trade.quotes.colSell')}
              </span>
              <span role="columnheader" className="quote-num">
                {t('trade.quotes.colSpread')}
              </span>
              <span role="columnheader">{t('trade.quotes.colUpdated')}</span>
              <span role="columnheader" className="quote-alarm-head" title={t('trade.quoteAlerts.colAlarm')}>
                <BellRing size={12} aria-hidden="true" />
                <span className="sr-only">{t('trade.quoteAlerts.colAlarm')}</span>
              </span>
            </div>
            {pinned.length > 0 && (
              <>
                <div className="quotes-group-row">
                  <Star size={12} fill="currentColor" aria-hidden="true" /> {t('trade.quotes.pinnedGroup', { count: pinned.length })}
                </div>
                {pinned.map((e) => renderRow(e, true))}
              </>
            )}
            {rest.length > 0 && (
              <>
                {pinned.length > 0 && (
                  <div className="quotes-group-row">
                    <ArrowLeftRight size={12} aria-hidden="true" /> {t('trade.quotes.allGroup', { count: rest.length })}
                  </div>
                )}
                {rest.map((e) => renderRow(e, false))}
              </>
            )}
          </div>
        )}
      </div>
      <div className="quotes-foot dim tiny">{t('trade.quotes.sourceNote')}</div>
    </div>
  );
}

/* ───────────────────────────── Trade view ───────────────────────────── */

export function TradeView() {
  const t = useT();
  const [tab, setTab] = useState<TabId>('feed');
  const alerts = useAppStore((s) => s.config?.trade.alerts ?? []);
  const hits = useAppStore((s) => s.trade?.alertHits.length ?? 0);
  const pills = useChannelPills();
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (typeof el.scrollTo === 'function') el.scrollTo({ top: 0 });
    else el.scrollTop = 0;
  }, [tab]);

  const tabs: { id: TabId; label: string; count?: number; icon: ReactNode }[] = [
    { id: 'feed', label: t('trade.tab.feed'), icon: <ArrowLeftRight size={15} aria-hidden="true" /> },
    { id: 'alerts', label: t('trade.tab.alerts'), count: alerts.length, icon: <BellRing size={15} aria-hidden="true" /> },
    { id: 'quotes', label: t('trade.tab.quotes'), icon: <Star size={15} aria-hidden="true" /> },
  ];

  return (
    <div className="view trade-view">
      <PageHeader
        eyebrow={t('nav.group.play')}
        title={t('trade.title')}
        subtitle={t('trade.subtitle')}
        actions={
          <div className="channel-pills" aria-label={t('trade.channelStatus')}>
            {pills.map((p) => (
              <span key={p.channel} className={cx('channel-pill', `state-${p.state}`)} title={`${p.label}: ${p.text}`}>
                <span className={cx('channel-pill-dot', p.pulse && 'is-pulsing')} aria-hidden="true" />
                <span className="channel-pill-name">{p.label}</span>
                <span className="channel-pill-state">{p.text}</span>
              </span>
            ))}
          </div>
        }
      />

      <div className="trade-tabs-row">
        <div className="trade-tabs" role="tablist" aria-label={t('trade.tabsLabel')}>
          {tabs.map((tb) => (
            <button
              key={tb.id}
              type="button"
              role="tab"
              id={`trade-tab-${tb.id}`}
              aria-selected={tab === tb.id}
              aria-controls={`trade-panel-${tb.id}`}
              className={cx('trade-tab', tab === tb.id && 'is-active')}
              onClick={() => setTab(tb.id)}
            >
              {tb.icon}
              <span>{tb.label}</span>
              {typeof tb.count === 'number' && <span className="trade-tab-count">{tb.count}</span>}
              {tb.id === 'alerts' && hits > 0 && tab !== 'alerts' && <span className="trade-tab-hit" title={t('trade.alerts.hitsSub', { count: hits })} />}
            </button>
          ))}
        </div>
      </div>

      <div ref={scrollRef} className="trade-tab-panel" role="tabpanel" id={`trade-panel-${tab}`} aria-labelledby={`trade-tab-${tab}`}>
        {tab === 'feed' && <FeedTab />}
        {tab === 'alerts' && <AlertsTab />}
        {tab === 'quotes' && <QuotesTab />}
      </div>
    </div>
  );
}

export default TradeView;
