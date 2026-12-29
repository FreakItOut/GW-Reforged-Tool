import { useMemo, useState } from 'react';
import { BellRing, CalendarDays, Clock, ExternalLink, Sparkles } from 'lucide-react';
import type { EventConfig, GameEventInfo } from '@shared/contracts';
import { useAppStore } from '@renderer/store';
import { useT, useLocale } from '@renderer/i18n';
import { rpc } from '@renderer/lib/bridge';
import {
  formatDate,
  formatDateTime,
  formatDuration,
  formatMonthShort,
  formatWeekdayLong,
} from '@renderer/lib/format';
import { useClock } from '@renderer/lib/hooks';
import { eventCategoryLabel, eventDescription, eventTitle } from '@renderer/lib/events';
import { motifKindForEvent, EventMotif } from '@renderer/components/EventMotif';
import { Badge, Button, Card, EmptyState, PageHeader, SectionHeader, Select, Toggle, cx } from '@renderer/components/ui';
import { localizeBackendError } from '@renderer/lib/errors';

function secondsLeft(ev: GameEventInfo, clock: number, kind: 'end' | 'start'): number {
  const target = new Date(kind === 'end' ? ev.end : ev.start).getTime();
  if (Number.isFinite(target)) return Math.max(0, Math.ceil((target - clock) / 1000));
  return Math.max(0, (kind === 'end' ? ev.endsInSeconds : ev.startsInSeconds) ?? 0);
}

function EventHero({ ev, clock, featured }: { ev: GameEventInfo; clock: number; featured?: boolean }) {
  const t = useT();
  const locale = useLocale();
  const pushToast = useAppStore((s) => s.pushToast);
  const kind = motifKindForEvent(ev.id);
  const title = eventTitle(ev.id, ev.title, locale);
  const description = eventDescription(ev.id, ev.description, locale);
  const category = eventCategoryLabel(ev.id, locale);
  const left = secondsLeft(ev, clock, ev.active ? 'end' : 'start');

  const openWiki = async () => {
    try {
      await rpc('app:openExternal', { url: ev.wikiUrl });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  return (
    <article className={cx('card event-hero', `event-theme-${kind}`, !ev.active && 'is-upcoming', featured && 'is-featured')}>
      <div className="event-hero-art" aria-hidden="true">
        <EventMotif id={ev.id} size={featured ? 280 : 200} />
      </div>
      <div className="event-hero-grain" aria-hidden="true" />
      <div className="event-hero-content">
        <div className="event-hero-badges">
          <span className="event-status">
            <span className="event-status-dot" aria-hidden="true" />
            {ev.active ? t('events.nowActive') : t('events.nextUp')}
          </span>
          {category && <span className="event-cat">{category}</span>}
        </div>
        <h2 className="event-hero-title">{title}</h2>
        <div className="event-hero-count">
          <span className="event-count-label">{ev.active ? t('events.endsIn') : t('events.startsIn')}</span>
          <span className="event-count-value mono">{formatDuration(left, locale)}</span>
        </div>
        <p className="event-hero-desc">{description}</p>
        <div className="event-hero-meta">
          <span className="event-hero-daterange">
            <CalendarDays size={14} aria-hidden="true" />
            {formatDateTime(ev.start, locale, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
            <span className="event-hero-dash">–</span>
            {formatDateTime(ev.end, locale, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
          </span>
          <span className="event-hero-local">{t('events.localTime')}</span>
        </div>
        <div className="event-hero-actions">
          <Button variant="event-ghost" size="sm" icon={<ExternalLink size={14} aria-hidden="true" />} onClick={() => void openWiki()}>
            {t('events.openWiki')}
          </Button>
        </div>
      </div>
    </article>
  );
}

function TimelineItem({ ev, clock, index }: { ev: GameEventInfo; clock: number; index: number }) {
  const t = useT();
  const locale = useLocale();
  const pushToast = useAppStore((s) => s.pushToast);
  const kind = motifKindForEvent(ev.id);
  const title = eventTitle(ev.id, ev.title, locale);
  const description = eventDescription(ev.id, ev.description, locale);
  const left = secondsLeft(ev, clock, 'start');
  const startDate = new Date(ev.start);
  const dayNum = new Intl.DateTimeFormat(locale === 'de' ? 'de-DE' : 'en-US', { day: '2-digit' }).format(startDate);
  const monthShort = formatMonthShort(ev.start, locale);

  const openWiki = async () => {
    try {
      await rpc('app:openExternal', { url: ev.wikiUrl });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  return (
    <li className={cx('timeline-item', `event-theme-${kind}`)} style={{ animationDelay: `${Math.min(index, 8) * 30}ms` }}>
      <div className="timeline-date" aria-hidden="true">
        <span className="timeline-month">{monthShort}</span>
        <span className="timeline-day">{dayNum}</span>
      </div>
      <div className="card timeline-card">
        <div className="timeline-motif" aria-hidden="true">
          <EventMotif id={ev.id} size={86} />
        </div>
        <div className="timeline-body">
          <div className="timeline-head">
            <h3 className="timeline-title">{title}</h3>
            <span className="timeline-count">
              <Clock size={13} aria-hidden="true" />
              <span className="mono">{t('events.startsInShort', { duration: formatDuration(left, locale) })}</span>
            </span>
          </div>
          <div className="timeline-when">
            {formatWeekdayLong(ev.start, locale)}, {formatDate(ev.start, locale, { day: '2-digit', month: 'long', year: 'numeric' })}
            <span className="timeline-when-sep">·</span>
            {formatDateTime(ev.start, locale, { hour: '2-digit', minute: '2-digit' })} – {formatDateTime(ev.end, locale, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
          </div>
          <p className="timeline-desc clamp-2" title={description}>
            {description}
          </p>
        </div>
        <div className="timeline-side">
          <Button variant="ghost" size="sm" icon={<ExternalLink size={14} aria-hidden="true" />} onClick={() => void openWiki()}>
            {t('events.wiki')}
          </Button>
        </div>
      </div>
    </li>
  );
}

export function EventsView() {
  const t = useT();
  const locale = useLocale();
  const clock = useClock();
  const events = useAppStore((s) => s.events?.events ?? []);
  const config = useAppStore((s) => s.config);
  const setConfig = useAppStore((s) => s.setConfig);
  const pushToast = useAppStore((s) => s.pushToast);
  const [saving, setSaving] = useState(false);

  const active = useMemo(() => events.filter((e) => e.active), [events]);
  const upcoming = useMemo(() => events.filter((e) => !e.active), [events]);
  const nextUpcoming = upcoming[0] ?? null;
  const timelineEvents = active.length > 0 ? upcoming : upcoming.slice(1);

  const notifyCfg = config?.events ?? { enabled: true, notifyOnStart: true, notifyMinutesBefore: 15 };

  const updateEvents = async (patch: Partial<EventConfig>) => {
    if (saving) return;
    setSaving(true);
    try {
      const latest = useAppStore.getState().config;
      const next: EventConfig = {
        enabled: latest?.events.enabled ?? true,
        notifyOnStart: latest?.events.notifyOnStart ?? true,
        notifyMinutesBefore: latest?.events.notifyMinutesBefore ?? 15,
        ...patch,
      };
      const cfg = await rpc('config:update', { events: next });
      setConfig(cfg);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setSaving(false);
    }
  };

  const minuteOptions = useMemo(() => {
    const base = [0, 5, 10, 15, 30, 60, 120];
    if (!base.includes(notifyCfg.notifyMinutesBefore)) base.push(notifyCfg.notifyMinutesBefore);
    return base.sort((a, b) => a - b);
  }, [notifyCfg.notifyMinutesBefore]);

  const now = new Date(clock);
  const nextYearNote = timelineEvents.filter((e) => new Date(e.start).getFullYear() > now.getFullYear()).length;

  return (
    <div className="view events-view">
      <PageHeader
        eyebrow={t('nav.group.play')}
        title={t('events.title')}
        subtitle={t('events.subtitle')}
        actions={
          <Badge tone={active.length > 0 ? 'success' : 'neutral'} dot>
            {active.length > 0 ? t('events.activeCount', { count: active.length }) : t('events.noneActive')}
          </Badge>
        }
      />

      <div className="card events-notifier">
        <div className="events-notifier-lead">
          <span className="events-notifier-icon">
            <BellRing size={17} aria-hidden="true" />
          </span>
          <div>
            <div className="events-notifier-title">{t('events.notifier.title')}</div>
            <div className="events-notifier-sub">{t('events.notifier.sub')}</div>
          </div>
        </div>
        <div className="events-notifier-controls">
          <Toggle checked={notifyCfg.enabled} onChange={(next) => void updateEvents({ enabled: next })} label={t('events.notifier.enabled')} disabled={saving} />
          <span className="events-notifier-divider" aria-hidden="true" />
          <Toggle
            checked={notifyCfg.notifyOnStart}
            onChange={(next) => void updateEvents({ notifyOnStart: next })}
            label={t('events.notifier.onStart')}
            disabled={saving || !notifyCfg.enabled}
            size="sm"
          />
          <div className={cx('events-notifier-select', (!notifyCfg.enabled || !notifyCfg.notifyOnStart) && 'is-disabled')}>
            <label htmlFor="event-notify-minutes" className="tiny dim">
              {t('events.notifier.leadLabel')}
            </label>
            <Select
              id="event-notify-minutes"
              selectSize="sm"
              value={String(notifyCfg.notifyMinutesBefore)}
              disabled={saving || !notifyCfg.enabled || !notifyCfg.notifyOnStart}
              onChange={(e) => void updateEvents({ notifyMinutesBefore: Math.max(0, Math.min(1440, Number(e.target.value) || 0)) })}
            >
              {minuteOptions.map((m) => (
                <option key={m} value={m}>
                  {m === 0 ? t('events.notifier.atStart') : t('events.notifier.minutesBefore', { count: m })}
                </option>
              ))}
            </Select>
          </div>
        </div>
      </div>

      {events.length === 0 ? (
        <Card>
          <EmptyState icon={<CalendarDays size={22} aria-hidden="true" />} title={t('events.emptyTitle')} text={t('events.emptyText')} />
        </Card>
      ) : (
        <>
          {active.length > 0 ? (
            <div className={cx('events-hero-grid', active.length > 1 && 'is-multi')}>
              {active.map((ev) => (
                <EventHero key={ev.id} ev={ev} clock={clock} featured={active.length === 1} />
              ))}
            </div>
          ) : (
            nextUpcoming && (
              <>
                <div className="events-next-note">
                  <Sparkles size={14} aria-hidden="true" /> {t('events.noneActiveNote', { title: eventTitle(nextUpcoming.id, nextUpcoming.title, locale) })}
                </div>
                <div className="events-hero-grid">
                  <EventHero ev={nextUpcoming} clock={clock} featured />
                </div>
              </>
            )
          )}

          <section aria-labelledby="events-timeline-title">
            <SectionHeader
              title={t('events.timelineTitle')}
              titleId="events-timeline-title"
              subtitle={t('events.timelineSub', { count: timelineEvents.length })}
              actions={nextYearNote > 0 ? <span className="dim tiny">{t('events.nextYearNote', { count: nextYearNote })}</span> : undefined}
            />
            {timelineEvents.length === 0 ? (
              <Card>
                <EmptyState compact icon={<CalendarDays size={20} aria-hidden="true" />} title={t('events.timelineEmptyTitle')} text={t('events.timelineEmptyText')} />
              </Card>
            ) : (
              <ol className="events-timeline">
                {timelineEvents.map((ev, i) => (
                  <TimelineItem key={ev.id} ev={ev} clock={clock} index={i} />
                ))}
              </ol>
            )}
          </section>
        </>
      )}
    </div>
  );
}

export default EventsView;
