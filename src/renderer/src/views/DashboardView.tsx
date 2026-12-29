import { memo, useMemo, useState, type ReactNode } from 'react';
import {
  Activity,
  ArrowLeftRight,
  ArrowRight,
  Bell,
  CalendarDays,
  CheckCircle2,
  CircleDashed,
  Clock,
  Gamepad2,
  HeartPulse,
  Play,
  PlugZap,
  Power,
  Puzzle,
  Radar,
  RefreshCw,
  Square,
  TriangleAlert,
  Wifi,
  Wrench,
  Zap,
} from 'lucide-react';
import type { BridgeSnapshot, GameInstallSource, TradeMessage } from '@shared/contracts';
import { useAppStore } from '@renderer/store';
import { useT, useLocale, type TranslationKey } from '@renderer/i18n';
import { rpc } from '@renderer/lib/bridge';
import {
  formatClock,
  formatDate,
  formatDateTime,
  formatDuration,
  formatNumber,
  formatPlaytime,
  formatRelativeTime,
  formatWeekdayLong,
  formatWhole,
  startOfDay,
} from '@renderer/lib/format';
import { useLiveProvider } from '@renderer/lib/useLive';
import { computeActivity, computePlaytimeStats, type ActivityDay } from '@renderer/lib/stats';
import { profCombo, profInkVar, profName, initials, profColorVar } from '@renderer/lib/professions';
import { eventDescription, eventTitle } from '@renderer/lib/events';
import { eventCategoryLabel } from '@renderer/lib/events';
import { motifKindForEvent, EventMotif } from '@renderer/components/EventMotif';
import { useClock } from '@renderer/lib/hooks';
import { useGameControl, useSessionSeconds } from '@renderer/lib/useGame';
import { localizeModError, localizeBackendError } from '@renderer/lib/errors';
import { gameDirChangeInfo } from '@renderer/lib/mods';
import { safeTradeIntent } from '@renderer/lib/domain';
import { Badge, Button, Card, EmptyState, ProgressBar, SectionHeader, Select, StatTile, cx } from '@renderer/components/ui';

/* ───────────────────────────── Launch hero ───────────────────────────── */

function HeroRunes() {
  const ticks = Array.from({ length: 24 }, (_, i) => {
    const a = (i * Math.PI * 2) / 24;
    const r1 = 118;
    const r2 = i % 6 === 0 ? 132 : 125;
    return {
      x1: 300 + Math.cos(a) * r1,
      y1: 152 + Math.sin(a) * r1,
      x2: 300 + Math.cos(a) * r2,
      y2: 152 + Math.sin(a) * r2,
      major: i % 6 === 0,
    };
  });
  return (
    <svg viewBox="0 0 440 320" className="hero-runes" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="heroRing" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--accent)" stopOpacity="0.95" />
          <stop offset="0.55" stopColor="var(--accent)" stopOpacity="0.35" />
          <stop offset="1" stopColor="var(--accent)" stopOpacity="0.02" />
        </linearGradient>
        <radialGradient id="heroCore" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="var(--accent)" stopOpacity="0.28" />
          <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="300" cy="152" r="150" fill="url(#heroCore)" />
      <circle cx="300" cy="152" r="118" fill="none" stroke="url(#heroRing)" strokeWidth="1.3" />
      <circle cx="300" cy="152" r="92" fill="none" stroke="var(--accent)" strokeWidth="1" opacity="0.35" strokeDasharray="2 7" />
      <circle cx="300" cy="152" r="64" fill="none" stroke="url(#heroRing)" strokeWidth="1.5" />
      <circle cx="300" cy="152" r="30" fill="none" stroke="var(--accent)" strokeWidth="1" opacity="0.5" />
      <path d="M300 34 L418 152 L300 270 L182 152 Z" fill="none" stroke="url(#heroRing)" strokeWidth="1.1" opacity="0.55" />
      <path d="M300 66 L386 152 L300 238 L214 152 Z" fill="none" stroke="var(--accent)" strokeWidth="0.9" opacity="0.3" />
      {ticks.map((tk, i) => (
        <line key={i} x1={tk.x1} y1={tk.y1} x2={tk.x2} y2={tk.y2} stroke="var(--accent)" strokeWidth={tk.major ? 1.6 : 1} opacity={tk.major ? 0.7 : 0.35} />
      ))}
      {[
        [300, 34],
        [418, 152],
        [300, 270],
        [182, 152],
      ].map(([x, y], i) => (
        <rect key={i} x={x - 4} y={y - 4} width="8" height="8" transform={`rotate(45 ${x} ${y})`} fill="var(--accent)" opacity="0.8" />
      ))}
      {/* Flame rune */}
      <g transform="translate(278 118) scale(1.38)" opacity="0.92">
        <path
          d="M16 4 C20 10 28 14 28 22 C28 28.5 23 33 16 33 C9 33 4 28.5 4 22 C4 17.5 6.8 14.2 9.8 11.8 C9.4 14.6 10.5 16.4 12.4 17.2 C11.2 12.6 12.6 8.4 16 4 Z"
          fill="var(--accent)"
        />
        <path
          d="M16 17.2 C18.6 20.2 20.6 21.9 20.6 25.4 C20.6 28.2 18.6 30.4 16 30.4 C13.4 30.4 11.4 28.2 11.4 25.4 C11.4 23 13 21.4 14.4 20.2 C14.6 21.5 15.2 22.2 16.1 22.6 C15.6 20.6 15.7 18.8 16 17.2 Z"
          fill="var(--bg-surface)"
          opacity="0.85"
        />
      </g>
    </svg>
  );
}

const SOURCE_KEY: Record<GameInstallSource, TranslationKey> = {
  config: 'dash.source.config',
  steam: 'dash.source.steam',
  registry: 'dash.source.registry',
  common: 'dash.source.common',
  none: 'dash.source.none',
};

function LaunchHero({ stats }: { stats: ReturnType<typeof computePlaytimeStats> }) {
  const t = useT();
  const locale = useLocale();
  const gameStatus = useAppStore((s) => s.gameStatus);
  const gameInstall = useAppStore((s) => s.gameInstall);
  const config = useAppStore((s) => s.config);
  const setConfig = useAppStore((s) => s.setConfig);
  const pushToast = useAppStore((s) => s.pushToast);
  const navigate = useAppStore((s) => s.navigate);
  const { launch, stop } = useGameControl();
  const seconds = useSessionSeconds();
  const [launching, setLaunching] = useState(false);

  const state = gameStatus.state;
  const running = state === 'running';
  const presets = config?.game.presets ?? [];
  const activePresetId = config?.game.activePresetId ?? '';

  const onLaunch = async () => {
    if (launching) return;
    setLaunching(true);
    try {
      await launch({});
    } finally {
      setLaunching(false);
    }
  };

  const onChangePreset = async (value: string) => {
    try {
      const cfg = await rpc('config:update', { game: { activePresetId: value || null } });
      setConfig(cfg);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  const exe = gameInstall?.executablePath ?? '';
  const installFound = !!gameInstall?.found;

  return (
    <section className={cx('card hero-card', running && 'is-running', state === 'starting' && 'is-starting')} aria-labelledby="hero-title">
      <div className="hero-art" aria-hidden="true">
        <HeroRunes />
      </div>
      <div className="hero-content">
        <div className="hero-eyebrow eyebrow">
          <span className={cx('hero-live-dot', running && 'is-live')} aria-hidden="true" />
          REFORGED COMPANION
          <span className="hero-eyebrow-sep">/</span>
          <span className="hero-eyebrow-state">
            {running ? t('dash.hero.eyebrowRunning') : state === 'starting' ? t('dash.hero.eyebrowStarting') : state === 'stopping' ? t('dash.hero.eyebrowStopping') : t('dash.hero.eyebrowReady')}
          </span>
        </div>

        {running ? (
          <>
            <div className="hero-heading hero-heading-session" id="hero-title">
              {t('dash.hero.sessionRunning')}
            </div>
            <div className="hero-timer mono" aria-label={t('dash.hero.sessionTimer')}>
              {formatClock(seconds)}
            </div>
            <div className="hero-sub hero-sub-row">
              <span>{gameStatus.characterName ?? t('dash.hero.characterUnknown')}</span>
              {gameStatus.pid && <span className="mono hero-pid">PID {gameStatus.pid}</span>}
              {gameStatus.external && <Badge tone="warning">{t('dash.hero.external')}</Badge>}
            </div>
          </>
        ) : (
          <>
            <h2 className="hero-heading" id="hero-title">
              Guild Wars <span className="hero-heading-accent">Reforged</span>
            </h2>
            <p className="hero-sub">
              {state === 'starting' ? t('dash.hero.starting') : state === 'stopping' ? t('dash.hero.stopping') : t('dash.hero.sub')}
            </p>
          </>
        )}

        <div className="hero-controls">
          {running ? (
            <Button variant="danger-outline" size="lg" className="hero-play-btn" icon={<Square size={15} fill="currentColor" aria-hidden="true" />} onClick={() => void stop()}>
              {t('topbar.stop')}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="lg"
              className="hero-play-btn"
              icon={<Play size={17} fill="currentColor" aria-hidden="true" />}
              loading={launching || state === 'starting'}
              disabled={state === 'stopping'}
              onClick={() => void onLaunch()}
            >
              {state === 'starting' ? t('dash.hero.startingShort') : t('dash.hero.play')}
            </Button>
          )}
          <div className="hero-preset" title={t('dash.hero.presetLabel')}>
            <Select
              selectSize="md"
              aria-label={t('dash.hero.presetLabel')}
              value={activePresetId}
              onChange={(e) => void onChangePreset(e.target.value)}
              wrapClassName="hero-preset-select"
            >
              <option value="">{t('dash.hero.presetNone')}</option>
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </div>
        </div>

        <div className="hero-meta">
          <button
            type="button"
            className="hero-install-chip"
            title={installFound ? exe : t('dash.hero.noInstall')}
            onClick={() => navigate('game')}
          >
            <Gamepad2 size={14} aria-hidden="true" />
            <span className="mono truncate">{installFound ? exe : t('dash.hero.noInstall')}</span>
            {installFound && gameInstall && <span className="hero-install-src">{t(SOURCE_KEY[gameInstall.source] ?? 'dash.source.none')}</span>}
          </button>
        </div>

        <div className="hero-facts">
          <div className="hero-fact">
            <span className="hero-fact-label">{t('dash.hero.factToday')}</span>
            <span className="hero-fact-value mono">{formatPlaytime(stats.todaySeconds, locale)}</span>
          </div>
          <div className="hero-fact">
            <span className="hero-fact-label">{t('dash.hero.factLast')}</span>
            <span className="hero-fact-value mono">
              {stats.lastSession ? formatDuration(stats.lastSession.durationSeconds, locale) : t('dash.hero.noSession')}
            </span>
          </div>
          <div className="hero-fact">
            <span className="hero-fact-label">{t('dash.hero.factWeek')}</span>
            <span className="hero-fact-value mono">{formatPlaytime(stats.last7Seconds, locale)}</span>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ───────────────────────────── Seasonal event card ───────────────────────────── */

function SeasonalCard() {
  const t = useT();
  const locale = useLocale();
  const events = useAppStore((s) => s.events?.events);
  const clock = useClock();
  const navigate = useAppStore((s) => s.navigate);

  const active = events?.find((e) => e.active) ?? null;
  const upcoming = events?.find((e) => !e.active) ?? null;
  const ev = active ?? upcoming;

  if (!ev) {
    return (
      <Card className="dash-card event-card event-empty">
        <EmptyState
          compact
          icon={<CalendarDays size={20} aria-hidden="true" />}
          title={t('dash.event.none')}
          text={t('dash.event.noneHint')}
          action={
            <Button variant="secondary" size="sm" onClick={() => navigate('events')}>
              {t('dash.event.toCalendar')}
            </Button>
          }
        />
      </Card>
    );
  }

  const kind = motifKindForEvent(ev.id);
  const title = eventTitle(ev.id, ev.title, locale);
  const description = eventDescription(ev.id, ev.description, locale);
  const category = eventCategoryLabel(ev.id, locale);
  const activeNow = ev.active;
  const secondsLeft = activeNow ? Math.max(0, ev.endsInSeconds ?? Math.ceil((new Date(ev.end).getTime() - clock) / 1000)) : Math.max(0, ev.startsInSeconds ?? Math.ceil((new Date(ev.start).getTime() - clock) / 1000));

  return (
    <section className={cx('card event-card', `event-theme-${kind}`, !activeNow && 'is-upcoming')} aria-labelledby="seasonal-title">
      <div className="event-art" aria-hidden="true">
        <EventMotif id={ev.id} size={212} />
      </div>
      <div className="event-grain" aria-hidden="true" />
      <div className="event-content">
        <div className="event-top">
          <span className="event-status">
            <span className="event-status-dot" aria-hidden="true" />
            {activeNow ? t('dash.event.active') : t('dash.event.upcoming')}
          </span>
          {category && <span className="event-cat">{category}</span>}
        </div>
        <h2 className="event-title" id="seasonal-title">
          {title}
        </h2>
        <div className="event-count">
          <span className="event-count-label">{activeNow ? t('dash.event.endsIn') : t('dash.event.startsIn')}</span>
          <span className="event-count-value mono">{formatDuration(secondsLeft, locale)}</span>
        </div>
        <p className="event-desc">{description}</p>
        <div className="event-foot">
          <span className="event-date">{formatDate(ev.start, locale, { day: '2-digit', month: 'short' })} – {formatDate(ev.end, locale, { day: '2-digit', month: 'short' })}</span>
          <Button variant="event-ghost" size="sm" iconRight={<ArrowRight size={15} aria-hidden="true" />} onClick={() => navigate('events')}>
            {t('dash.event.toCalendar')}
          </Button>
        </div>
      </div>
    </section>
  );
}

/* ───────────────────────────── Activity chart ───────────────────────────── */

function ActivityChart({ days, totalSeconds, locale }: { days: ActivityDay[]; totalSeconds: number; locale: 'de' | 'en' }) {
  const t = useT();
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...days.map((d) => d.seconds));
  const CHART_H = 148;
  const avg = days.reduce((s, d) => s + d.seconds, 0) / Math.max(1, days.length);
  const avgPct = Math.min(1, avg / max);
  const hovered = hover !== null ? days[hover] : null;
  const tooltipLeft = hover !== null ? `${((hover + 0.5) / days.length) * 100}%` : '0%';

  return (
    <section className="card dash-card activity-card" aria-labelledby="activity-title">
      <SectionHeader
        title={t('dash.activity.title')}
        subtitle={t('dash.activity.sub')}
        titleId="activity-title"
        actions={
          <div className="activity-total">
            <span className="eyebrow">{t('dash.activity.total')}</span>
            <span className="activity-total-value mono">{formatPlaytime(totalSeconds, locale)}</span>
          </div>
        }
      />
      <div className="chart" role="group" aria-label={t('dash.activity.aria')}>
        <div className="chart-plot" style={{ height: CHART_H }}>
          <div className="chart-grid" aria-hidden="true">
            <span style={{ bottom: '100%' }} />
            <span style={{ bottom: '50%' }} />
            <span style={{ bottom: '0%' }} />
          </div>
          {avg > 0 && (
            <div className="chart-avg" style={{ bottom: `${avgPct * 100}%` }} aria-hidden="true">
              <span className="chart-avg-label">{t('dash.activity.avg')}</span>
            </div>
          )}
          <div className="chart-bars">
            {days.map((d, i) => {
              const pct = d.seconds > 0 ? Math.max(0.045, d.seconds / max) : 0;
              const label = `${formatWeekdayLong(d.date, locale)}, ${formatDate(d.date, locale, { day: '2-digit', month: 'long' })}: ${
                d.seconds > 0 ? formatDuration(d.seconds, locale) : t('dash.activity.emptyDay')
              }`;
              return (
                <div
                  key={d.key}
                  className={cx('chart-col', d.isToday && 'is-today', hover === i && 'is-hover')}
                  tabIndex={0}
                  role="img"
                  aria-label={label}
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={() => setHover((h) => (h === i ? null : h))}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover((h) => (h === i ? null : h))}
                >
                  {d.seconds > 0 ? (
                    <div className="chart-bar" style={{ height: `${pct * 100}%` }}>
                      <span className="chart-bar-cap" />
                    </div>
                  ) : (
                    <span className="chart-zero" aria-hidden="true" />
                  )}
                </div>
              );
            })}
          </div>
          {hovered && (
            <div className="chart-tooltip" style={{ left: tooltipLeft }} role="presentation">
              <div className="chart-tooltip-date">
                {formatWeekdayLong(hovered.date, locale)}, {formatDate(hovered.date, locale, { day: '2-digit', month: 'short' })}
              </div>
              <div className="chart-tooltip-value mono">
                {hovered.seconds > 0 ? formatDuration(hovered.seconds, locale) : t('dash.activity.emptyDay')}
              </div>
              {hovered.sessions > 0 && <div className="chart-tooltip-sub">{t('dash.activity.sessions', { count: hovered.sessions })}</div>}
            </div>
          )}
        </div>
        <div className="chart-axis" aria-hidden="true">
          {days.map((d, i) => {
            const show = i % 2 === 1 || i === days.length - 1;
            return (
              <span key={d.key} className={cx('chart-axis-label', d.isToday && 'is-today')}>
                {show ? (d.isToday ? t('dash.activity.today') : formatDate(d.date, locale, { day: '2-digit', month: '2-digit' }).replace(/\s/g, '')) : ''}
              </span>
            );
          })}
        </div>
      </div>
    </section>
  );
}

/* ───────────────────────────── Live card (Eigene API) ───────────────────────────── */

function LiveCard() {
  const t = useT();
  const live = useLiveProvider();
  const setBridgeSnapshot = useAppStore((s) => s.setBridgeSnapshot);
  const navigate = useAppStore((s) => s.navigate);
  const setSettingsSection = useAppStore((s) => s.setSettingsSection);
  const pushToast = useAppStore((s) => s.pushToast);
  const bridgeEnabled = useAppStore((s) => s.config?.api.bridge.enabled ?? true);
  const [busy, setBusy] = useState(false);

  const connected = live.provider === 'bridge' && !!live.bridge;
  const off = live.mode === 'off';
  const bridgeOff = !off && !bridgeEnabled;
  const targetState = live.bridge?.status.state;
  const scanning = !connected && !off && !bridgeOff && targetState === 'scanning';

  const rescan = async () => {
    if (busy || off || bridgeOff) return;
    setBusy(true);
    try {
      const snap = await rpc('bridge:rescan');
      setBridgeSnapshot(snap);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setBusy(false);
    }
  };

  const openSetup = () => {
    setSettingsSection('api');
    navigate('settings');
  };

  // Neutral "Live-API" title when the live API is switched off, own API otherwise.
  const cardTitle = off ? t('dash.api.liveTitle') : t('dash.api.title');
  const badge = connected ? (
    <Badge tone="success" dot>
      {t('dash.api.connected')}
    </Badge>
  ) : off || bridgeOff ? (
    <Badge tone="neutral" dot>
      {t('status.liveDisabled')}
    </Badge>
  ) : scanning ? (
    <Badge tone="warning" dot>
      {t('dash.api.scanning')}
    </Badge>
  ) : (
    <Badge tone="neutral" dot>
      {t('dash.api.offline')}
    </Badge>
  );

  return (
    <section className="card dash-card bridge-card" aria-labelledby="bridge-card-title">
      <SectionHeader
        title={cardTitle}
        titleId="bridge-card-title"
        icon={off ? <Power size={16} aria-hidden="true" /> : <PlugZap size={16} aria-hidden="true" />}
        actions={badge}
      />
      {connected && live.bridge ? (
        <ConnectedLive snap={live.bridge} onOpen={() => navigate('live')} />
      ) : (
        <div className="bridge-offline">
          <div className="bridge-radar" aria-hidden="true">
            <span className="radar-ring radar-ring-1" />
            <span className="radar-ring radar-ring-2" />
            {off ? <Power size={22} /> : <PlugZap size={22} />}
          </div>
          {off ? (
            <>
              <div className="bridge-offline-title">{t('dash.api.disabledTitle')}</div>
              <p className="bridge-offline-text">{t('dash.api.disabledHint')}</p>
              <div className="bridge-offline-actions">
                <Button variant="primary" size="sm" icon={<PlugZap size={14} aria-hidden="true" />} onClick={openSetup}>
                  {t('dash.api.openSetup')}
                </Button>
              </div>
            </>
          ) : bridgeOff ? (
            <>
              <div className="bridge-offline-title">{t('dash.api.bridgeOffTitle')}</div>
              <p className="bridge-offline-text">{t('dash.api.bridgeOffHint')}</p>
              <div className="bridge-offline-actions">
                <Button variant="primary" size="sm" icon={<PlugZap size={14} aria-hidden="true" />} onClick={openSetup}>
                  {t('dash.api.openSetup')}
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="bridge-offline-title">{t('dash.api.offlineTitle')}</div>
              <p className="bridge-offline-text">{t('dash.api.offlineHint')}</p>
              <div className="bridge-offline-actions">
                <Button
                  variant="primary"
                  size="sm"
                  icon={<RefreshCw size={14} className={cx((busy || scanning) && 'spin')} aria-hidden="true" />}
                  loading={busy}
                  disabled={scanning}
                  onClick={() => void rescan()}
                >
                  {t('dash.api.scan')}
                </Button>
                <Button variant="ghost" size="sm" icon={<PlugZap size={13} aria-hidden="true" />} onClick={openSetup}>
                  {t('dash.api.openSetup')}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}

function ConnectedLive({ snap, onOpen }: { snap: BridgeSnapshot; onOpen: () => void }) {
  const t = useT();
  const locale = useLocale();
  const ps = snap.playerState;
  const ch = snap.currentCharacter;
  const inst = snap.instance;
  const hpPct = ps && ps.maxHp > 0 ? Math.max(0, Math.min(1, ps.currentHp / ps.maxHp)) : 0;
  const enPct = ps && ps.maxEnergy > 0 ? Math.max(0, Math.min(1, ps.currentEnergy / ps.maxEnergy)) : 0;
  const name = ch?.name ?? snap.login?.characterName ?? t('dash.api.noCharacter');
  const primary = ch?.primary ?? ps?.primaryProfession ?? 1;
  const secondary = ch?.secondary ?? ps?.secondaryProfession ?? 0;
  const region = inst?.region && inst.region !== 'unknown' ? inst.region : null;

  let extra: ReactNode = null;
  {
    const b = snap;
    const caps = b.status.capabilities ?? [];
    const parts: ReactNode[] = [];
    if (caps.includes('metrics') && b.metrics && b.metrics.pingMs !== null && Number.isFinite(b.metrics.pingMs)) {
      parts.push(
        <span key="ping" className="bridge-extra-item">
          <Wifi size={12} aria-hidden="true" />
          <span className="mono">{t('live.metrics.pingValue', { value: formatNumber(Math.round(b.metrics.pingMs), locale) })}</span>
        </span>,
      );
    }
    if (caps.includes('entities') && b.entities) {
      const count = Math.max(b.entities.totalCount ?? 0, b.entities.entities?.length ?? 0);
      parts.push(
        <span key="ent" className="bridge-extra-item">
          <Radar size={12} aria-hidden="true" />
          <span className="mono">{t('dash.api.entities', { count })}</span>
        </span>,
      );
    }
    if (caps.includes('metrics') && b.metrics && b.metrics.gameThreadHz !== null && Number.isFinite(b.metrics.gameThreadHz)) {
      parts.push(
        <span key="hz" className="bridge-extra-item">
          <Activity size={12} aria-hidden="true" />
          <span className="mono">
            {t('live.metrics.hzValue', { value: formatNumber(b.metrics.gameThreadHz, locale, { maximumFractionDigits: 1 }) })}
          </span>
        </span>,
      );
    }
    if (parts.length > 0) extra = <div className="bridge-extra">{parts}</div>;
  }

  return (
    <div className="bridge-live">
      <div className="bridge-char">
        <div className="bridge-avatar" style={{ background: `linear-gradient(140deg, ${profColorVar(primary)}, color-mix(in srgb, ${profColorVar(primary)} 35%, var(--bg-surface)))` }}>
          <span style={{ color: '#12151c' }}>{initials(name)}</span>
        </div>
        <div className="bridge-char-text">
          <div className="bridge-char-name truncate" title={name}>
            {name}
          </div>
          <div className="bridge-char-sub">
            {ch?.level ? t('dash.api.level', { level: ch.level }) : null}
            {ch?.level ? ' · ' : ''}
            {profCombo(primary, secondary)}
            {profName(primary) ? ` · ${profName(primary)}` : ''}
          </div>
        </div>
      </div>
      <div className="bridge-vitals">
        <div className="vital-row">
          <span className="vital-label">
            <HeartPulse size={13} aria-hidden="true" /> {t('dash.api.hp')}
          </span>
          <ProgressBar value={hpPct} tone="danger" height={7} label="HP" className="vital-bar vital-bar-hp" />
          {/* Bridge payloads may return float HP/energy: always round + group for display (never raw floats). */}
          <span className="vital-num mono">{ps ? `${formatWhole(ps.currentHp, locale)}/${formatWhole(ps.maxHp, locale)}` : '–'}</span>
        </div>
        <div className="vital-row">
          <span className="vital-label">
            <Zap size={13} aria-hidden="true" /> {t('dash.api.energy')}
          </span>
          <ProgressBar value={enPct} tone="info" height={7} label="Energy" className="vital-bar" />
          <span className="vital-num mono">{ps ? `${formatWhole(ps.currentEnergy, locale)}/${formatWhole(ps.maxEnergy, locale)}` : '–'}</span>
        </div>
      </div>
      <div className="bridge-map">
        <span className="bridge-map-dot" aria-hidden="true" />
        <span className="bridge-map-name truncate">{region ?? t('live.unknown')}</span>
        <span className="mono dim">#{inst?.mapId ?? ch?.mapId ?? '–'}</span>
        {inst?.campaign && inst.campaign !== 'unknown' && <span className="bridge-map-campaign">{inst.campaign}</span>}
      </div>
      {extra}
      <Button variant="secondary" size="sm" block iconRight={<ArrowRight size={14} aria-hidden="true" />} onClick={onOpen}>
        {t('dash.api.open')}
      </Button>
    </div>
  );
}

/* ───────────────────────────── Trade ticker ───────────────────────────── */

function TickerRow({ msg, clock }: { msg: TradeMessage; clock: number }) {
  const locale = useLocale();
  const intent = safeTradeIntent(msg.message);
  return (
    <li className="ticker-row">
      <span className={cx('intent-tag', `intent-${intent}`)}>{intent === 'wts' ? 'WTS' : intent === 'wtb' ? 'WTB' : 'WTT'}</span>
      <span className={cx('channel-chip', `channel-${msg.channel}`)} title={msg.channel === 'kamadan' ? 'Kamadan' : 'Ascalon'}>
        {msg.channel === 'kamadan' ? 'K' : 'A'}
      </span>
      <span className="ticker-sender">{msg.sender}</span>
      <span className="ticker-msg truncate" title={msg.message}>
        {msg.message}
      </span>
      <span className="ticker-time mono" title={formatDateTime(msg.timestamp, locale)}>
        {formatRelativeTime(msg.timestamp, locale, clock)}
      </span>
    </li>
  );
}

function TradeTickerCard() {
  const t = useT();
  const messages = useAppStore((s) => s.trade?.messages);
  const status = useAppStore((s) => s.trade?.status);
  const navigate = useAppStore((s) => s.navigate);
  const clock = useClock();
  const latest = useMemo(() => (messages ?? []).slice(0, 4), [messages]);
  const kState = status?.channels.kamadan.state ?? 'disabled';
  const aState = status?.channels.ascalon.state ?? 'disabled';
  const anyLive = kState === 'connected' || aState === 'connected';
  const anyConnecting = ['connecting', 'reconnecting'].includes(kState) || ['connecting', 'reconnecting'].includes(aState);

  return (
    <section className="card dash-card ticker-card" aria-labelledby="ticker-title">
      <SectionHeader
        title={t('dash.live.title')}
        subtitle={t('dash.live.sub')}
        titleId="ticker-title"
        actions={
          <button type="button" className="link-btn" onClick={() => navigate('trade')}>
            {t('dash.live.all')} <ArrowRight size={14} aria-hidden="true" />
          </button>
        }
      />
      <div className="ticker-channels">
        <span className={cx('channel-pill', `state-${kState}`)}>
          <span className="channel-pill-dot" aria-hidden="true" /> Kamadan
        </span>
        <span className={cx('channel-pill', `state-${aState}`)}>
          <span className="channel-pill-dot" aria-hidden="true" /> Ascalon
        </span>
      </div>
      {latest.length > 0 ? (
        <ul className="ticker-list">
          {latest.map((m) => (
            <TickerRow key={m.id} msg={m} clock={clock} />
          ))}
        </ul>
      ) : anyConnecting ? (
        <div className="ticker-empty">
          <span className="dot-loader" aria-hidden="true" />
          <span>{t('dash.live.emptyConnecting')}</span>
        </div>
      ) : (
        <EmptyState
          compact
          icon={<ArrowLeftRight size={20} aria-hidden="true" />}
          title={anyLive ? t('dash.live.empty') : t('dash.live.offlineTitle')}
          text={anyLive ? t('dash.live.emptyHint') : t('dash.live.offlineHint')}
          action={
            <Button variant="secondary" size="sm" onClick={() => navigate('trade')}>
              {t('dash.live.open')}
            </Button>
          }
        />
      )}
    </section>
  );
}

/* ───────────────────────────── Mod loadout card ───────────────────────────── */

function ModLoadoutCard() {
  const t = useT();
  const locale = useLocale();
  const mods = useAppStore((s) => s.mods);
  const gameState = useAppStore((s) => s.gameStatus.state);
  const setMods = useAppStore((s) => s.setMods);
  const pushToast = useAppStore((s) => s.pushToast);
  const navigate = useAppStore((s) => s.navigate);
  const clock = useClock();
  const [applying, setApplying] = useState(false);

  if (!mods) return null;
  const running = gameState !== 'stopped';
  const proxyD3d9 = mods.tools.find((m) => m.enabled && m.proxyTarget === 'd3d9.dll' && m.kind === 'proxy');
  const proxyDsound = mods.tools.find((m) => m.enabled && m.proxyTarget === 'dsound.dll');
  const enabledTools = mods.tools.filter((m) => m.enabled);
  const enabledTpf = mods.tpfMods.filter((m) => m.enabled).length;

  const apply = async () => {
    if (applying) return;
    setApplying(true);
    try {
      const res = await rpc('mods:applyLoadout');
      if (res.ok) {
        pushToast({ kind: 'success', title: t('mods.applied') });
        try {
          setMods(await rpc('mods:getState'));
        } catch {
          /* state event will follow */
        }
      } else {
        pushToast({ kind: 'error', title: t('mods.applyFailed'), message: localizeModError(res.error, t) });
      }
    } catch (err) {
      pushToast({ kind: 'error', title: t('mods.applyFailed'), message: localizeBackendError(err, t) });
    } finally {
      setApplying(false);
    }
  };

  const dirChange = gameDirChangeInfo(mods);
  const blocked = running && (mods.needsApply || dirChange.changed);

  return (
    <section className="card dash-card mods-card" aria-labelledby="mods-card-title">
      <SectionHeader
        title={t('dash.mods.title')}
        titleId="mods-card-title"
        actions={
          <button type="button" className="link-btn" onClick={() => navigate('mods')}>
            {t('dash.mods.manage')} <ArrowRight size={14} aria-hidden="true" />
          </button>
        }
      />
      <div className="mods-summary">
        <div className="mods-row">
          <span className="mods-row-key mono">d3d9.dll</span>
          <span className="mods-row-arrow" aria-hidden="true">
            →
          </span>
          {proxyD3d9 ? <Badge tone="accent">{proxyD3d9.name}</Badge> : <span className="mods-row-none">{t('dash.mods.none')}</span>}
          <span className="mods-row-tail" />
          <span className="mods-row-meta">{proxyD3d9?.applied ? t('dash.mods.appliedShort') : proxyD3d9 ? t('dash.mods.pendingShort') : '–'}</span>
        </div>
        <div className="mods-row">
          <span className="mods-row-key mono">dsound.dll</span>
          <span className="mods-row-arrow" aria-hidden="true">
            →
          </span>
          {proxyDsound ? <Badge tone="accent">{proxyDsound.name}</Badge> : <span className="mods-row-none">{t('dash.mods.none')}</span>}
          <span className="mods-row-tail" />
          <span className="mods-row-meta">{proxyDsound?.applied ? t('dash.mods.appliedShort') : proxyDsound ? t('dash.mods.pendingShort') : '–'}</span>
        </div>
        <div className="mods-row">
          <span className="mods-row-key">{t('dash.mods.tpf')}</span>
          <span className="mods-row-arrow" aria-hidden="true">
            →
          </span>
          <Badge tone={enabledTpf > 0 ? 'accent' : 'neutral'}>{t('dash.mods.tpfCount', { enabled: enabledTpf, total: mods.tpfMods.length })}</Badge>
          <span className="mods-row-tail" />
          <span className="mods-row-meta">{t('dash.mods.toolsCount', { enabled: enabledTools.length, total: mods.tools.length })}</span>
        </div>
      </div>

      {dirChange.changed && (
        <div className="mods-state is-warning mods-dir-change" role="alert">
          <div className="mods-state-text">
            <TriangleAlert size={15} aria-hidden="true" />
            <div>
              <div className="mods-state-title">{t('mods.gameDirChanged.title')}</div>
              <div className="mods-state-sub">
                {t('mods.gameDirChanged.text', {
                  from: dirChange.appliedDir ?? t('mods.gameDirChanged.unknown'),
                  to: dirChange.currentDir ?? t('mods.gameDirChanged.unknown'),
                })}
              </div>
            </div>
          </div>
          <Button
            variant="primary"
            size="sm"
            loading={applying}
            disabled={applying || running}
            title={running ? t('mods.blockedHint') : undefined}
            onClick={() => void apply()}
          >
            {t('mods.gameDirChanged.apply')}
          </Button>
        </div>
      )}

      {mods.needsApply ? (
        <div className={cx('mods-state', blocked ? 'is-warning' : 'is-pending')}>
          <div className="mods-state-text">
            {blocked ? <TriangleAlert size={15} aria-hidden="true" /> : <Wrench size={15} aria-hidden="true" />}
            <div>
              <div className="mods-state-title">{blocked ? t('mods.blockedTitle') : t('dash.mods.pending')}</div>
              <div className="mods-state-sub">
                {blocked ? t('mods.blockedHint') : mods.appliedAt ? t('dash.mods.lastApplied', { time: formatRelativeTime(mods.appliedAt, locale, clock) }) : t('dash.mods.neverApplied')}
              </div>
            </div>
          </div>
          <Button variant="primary" size="sm" loading={applying} disabled={blocked} title={blocked ? t('mods.blockedHint') : undefined} onClick={() => void apply()}>
            {t('dash.mods.apply')}
          </Button>
        </div>
      ) : mods.appliedAt ? (
        <div className="mods-state is-applied">
          <div className="mods-state-text">
            <CheckCircle2 size={15} aria-hidden="true" />
            <div>
              <div className="mods-state-title">{t('dash.mods.applied')}</div>
              <div className="mods-state-sub">{t('dash.mods.lastApplied', { time: formatRelativeTime(mods.appliedAt, locale, clock) })}</div>
            </div>
          </div>
          {mods.conflicts.length > 0 && (
            <Badge tone="warning">
              {t('dash.mods.conflictCount', { count: mods.conflicts.length })}
            </Badge>
          )}
        </div>
      ) : (
        <div className="mods-state is-neutral">
          <div className="mods-state-text">
            <CircleDashed size={15} aria-hidden="true" />
            <div>
              <div className="mods-state-title">{t('mods.statusNone')}</div>
              <div className="mods-state-sub">{t('dash.mods.neverApplied')}</div>
            </div>
          </div>
          {mods.conflicts.length > 0 && (
            <Badge tone="warning">
              {t('dash.mods.conflictCount', { count: mods.conflicts.length })}
            </Badge>
          )}
        </div>
      )}
    </section>
  );
}

/* ───────────────────────────── Dashboard view ───────────────────────────── */

export function DashboardView() {
  const t = useT();
  const locale = useLocale();
  const clock = useClock();
  const sessions = useAppStore((s) => s.sessions);
  const mods = useAppStore((s) => s.mods);
  const gameStatus = useAppStore((s) => s.gameStatus);
  const notifications = useAppStore((s) => s.notifications);
  const alertHits = useAppStore((s) => s.trade?.alertHits);
  const live = useLiveProvider();
  const navigate = useAppStore((s) => s.navigate);

  const stats = useMemo(() => computePlaytimeStats(sessions, new Date(clock)), [sessions, clock]);
  const activity = useMemo(() => computeActivity(sessions, 14, new Date(clock)), [sessions, clock]);

  const hour = new Date(clock).getHours();
  const greetingKey: TranslationKey =
    hour < 5 ? 'dash.greet.night' : hour < 11 ? 'dash.greet.morning' : hour < 18 ? 'dash.greet.day' : 'dash.greet.evening';
  const dateLine = new Intl.DateTimeFormat(locale === 'de' ? 'de-DE' : 'en-US', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(clock));

  const startToday = startOfDay(clock).getTime();
  const hitsToday = (alertHits ?? []).filter((h) => new Date(h.matchedAt).getTime() >= startToday).length;
  const unread = notifications.filter((n) => !n.read).length;
  const enabledTools = mods ? mods.tools.filter((m) => m.enabled).length : 0;
  const installedTools = mods ? mods.tools.filter((m) => m.installed).length : 0;

  const running = gameStatus.state === 'running';

  const statusLine = running
    ? t('dash.status.running')
    : live.provider === 'bridge'
      ? t('dash.status.readyBridge')
      : t('dash.status.noLive');

  const activityTotal = useMemo(() => activity.reduce((s, d) => s + d.seconds, 0), [activity]);

  return (
    <div className="view dashboard-view">
      <header className="dash-greeting">
        <div>
          <div className="eyebrow dash-greet-eyebrow">
            {t(greetingKey)} <span className="dash-greet-dot">·</span> {dateLine}
          </div>
          <h1 className="dash-title">{t('dash.title')}</h1>
        </div>
        <div className="dash-status-line">
          <span className={cx('status-dot-wrap', running ? 'tone-success' : 'tone-accent', running && 'is-pulsing')} aria-hidden="true">
            <span className="status-dot" />
          </span>
          <span>{statusLine}</span>
        </div>
      </header>

      <div className="dash-grid">
        <LaunchHero stats={stats} />
        <SeasonalCard />

        <div className="dash-stats">
          <StatTile
            label={t('dash.stat.week')}
            value={<span className="mono">{formatPlaytime(stats.last7Seconds, locale)}</span>}
            sub={t('dash.stat.weekSub', { sessions: sessions.filter((s) => new Date(s.endedAt).getTime() >= startOfDay(clock).getTime() - 6 * 86400000).length })}
            icon={<Clock size={17} aria-hidden="true" />}
            tone="accent"
            onClick={() => navigate('game')}
          />
          <StatTile
            label={t('dash.stat.sessions')}
            value={<span className="mono">{stats.totalSessions}</span>}
            sub={t('dash.stat.sessionsSub', { avg: stats.avgSessionSeconds > 0 ? formatDuration(stats.avgSessionSeconds, locale) : (locale === 'de' ? '0 Min.' : '0 min') })}
            icon={<Gamepad2 size={17} aria-hidden="true" />}
            tone="info"
            onClick={() => navigate('game')}
          />
          <StatTile
            label={t('dash.stat.mods')}
            value={
              <span className="mono">
                {enabledTools}
                <span className="stat-value-dim">/{mods?.tools.length ?? 0}</span>
              </span>
            }
            sub={
              mods?.needsApply ? (
                <span className="stat-sub-warn">
                  <span className="inline-dot tone-warning" aria-hidden="true" /> {t('dash.stat.modsPending')}
                </span>
              ) : (
                t('dash.stat.modsApplied', { installed: installedTools })
              )
            }
            icon={<Puzzle size={17} aria-hidden="true" />}
            tone="violet"
            onClick={() => navigate('mods')}
          />
          <StatTile
            label={t('dash.stat.alerts')}
            value={<span className="mono">{hitsToday}</span>}
            sub={
              hitsToday > 0
                ? t('dash.stat.alertsSub', { count: hitsToday })
                : unread > 0
                  ? t('dash.stat.unreadSub', { count: unread })
                  : t('dash.stat.alertsNone')
            }
            icon={<Bell size={17} aria-hidden="true" />}
            tone="success"
            onClick={() => navigate('trade')}
          />
        </div>

        <ActivityChart days={activity} totalSeconds={activityTotal} locale={locale} />
        <LiveCard />
        <TradeTickerCard />
        <ModLoadoutCard />
      </div>
    </div>
  );
}

export default DashboardView;
