import type { AppConfig, EventsState, GameEventInfo } from '@shared/contracts';
import {
  computeEvents,
  getEventNotificationCandidates,
  pruneEventLedger,
} from '@shared/domain/events';
import type { EmitFn, LoggerLike } from './common';
import { noopEmit, shortError, stableStringify } from './common';
import type { StateStore } from './stateStore';
import type { NotifyInput } from './notificationService';

export interface EventsServiceOptions {
  stateStore: StateStore;
  getConfig: () => AppConfig;
  emit?: EmitFn;
  notify?: (input: NotifyInput) => unknown;
  logger?: LoggerLike;
  tickMs?: number;
  now?: () => Date;
}

function activeSignature(events: readonly GameEventInfo[]): string {
  return events
    .filter((e) => e.active)
    .map((e) => `${e.id}:${e.start}:${e.end}`)
    .join('|');
}

/**
 * Seasonal events state + notifier. Ticker every 30 s: computes events, emits `events:state` when
 * the active set changes and creates one notification-center entry per event occurrence in the
 * configured lead window (`events.enabled && events.notifyOnStart`). The ledger key
 * `${eventId}:${startISO}` is written only when the center entry is actually created.
 */
export class EventsService {
  private readonly options: EventsServiceOptions;
  private readonly emit: EmitFn;
  private readonly logger?: LoggerLike;
  private readonly now: () => Date;
  private timer: NodeJS.Timeout | null = null;
  private lastActiveSignature: string | null = null;
  private lastEventsConfig = '';
  private started = false;

  constructor(options: EventsServiceOptions) {
    this.options = options;
    this.emit = options.emit ?? noopEmit;
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date());
  }

  /** Fresh events state (computed for "now") plus the current events config. */
  getState(now: Date = this.now()): EventsState {
    const events = computeEvents(now);
    const config = this.options.getConfig().events;
    return {
      events,
      config: { enabled: config.enabled, notifyOnStart: config.notifyOnStart, notifyMinutesBefore: config.notifyMinutesBefore },
      now: now.toISOString(),
    };
  }

  /** Start the 30 s ticker (idempotent) and run the first tick immediately. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.lastEventsConfig = stableStringify(this.options.getConfig().events);
    this.tick();
    const interval = this.options.tickMs ?? 30_000;
    this.timer = setInterval(() => this.tick(), interval);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.started = false;
  }

  /** Called by the config listener: emits `events:state` whenever `config.events` changed. */
  onConfigChanged(): void {
    const config = this.options.getConfig();
    const eventsConfig = stableStringify(config.events);
    if (eventsConfig === this.lastEventsConfig) return;
    this.lastEventsConfig = eventsConfig;
    const now = this.now();
    this.emit('events:state', this.getState(now));
    this.processNotifications(now);
  }

  /** One ticker pass: state-change detection, ledger pruning and start notifications. */
  tick(): void {
    const now = this.now();
    const events = computeEvents(now);
    const signature = activeSignature(events);
    let changed = false;
    if (signature !== this.lastActiveSignature) {
      this.lastActiveSignature = signature;
      changed = true;
    }
    const config = this.options.getConfig().events;
    if (changed || stableStringify(config) !== this.lastEventsConfig) {
      this.lastEventsConfig = stableStringify(config);
      this.emit('events:state', { events, config: { ...config }, now: now.toISOString() });
    }
    this.processNotifications(now, events);
  }

  private processNotifications(now: Date, precomputed?: GameEventInfo[]): void {
    let ledger: Record<string, string>;
    try {
      ledger = { ...this.options.stateStore.get().eventNotifications };
    } catch (err) {
      this.logger?.warn('Unable to read event notification ledger', shortError(err));
      return;
    }
    const pruned = pruneEventLedger(ledger, now, 14) as Record<string, string>;
    const pruneChanged = Object.keys(pruned).length !== Object.keys(ledger).length;

    const config = this.options.getConfig();
    let newKeys = 0;
    const notify = this.options.notify;
    if (notify && config.events.enabled && config.events.notifyOnStart) {
      const events = precomputed ?? computeEvents(now);
      const candidates = getEventNotificationCandidates(events, now, config.events.notifyMinutesBefore);
      for (const candidate of candidates) {
        if (Object.prototype.hasOwnProperty.call(pruned, candidate.key)) continue;
        const { title, body } = this.buildNotificationText(candidate.event, candidate.started, candidate.minutesUntilStart, config.locale);
        try {
          notify({ kind: 'event', title, body, view: 'events', desktop: true });
          pruned[candidate.key] = now.toISOString();
          newKeys += 1;
        } catch (err) {
          this.logger?.warn('Failed to create event notification', shortError(err));
        }
      }
    }

    if (newKeys > 0 || pruneChanged) {
      try {
        this.options.stateStore.update((draft) => {
          draft.eventNotifications = pruned;
        });
      } catch (err) {
        this.logger?.warn('Failed to persist event notification ledger', shortError(err));
      }
    }
  }

  private buildNotificationText(
    event: GameEventInfo,
    started: boolean,
    minutesUntilStart: number,
    locale: 'de' | 'en',
  ): { title: string; body: string } {
    if (locale === 'de') {
      return {
        title: `Saison-Event: ${event.title}`,
        body: started
          ? `${event.title} ist jetzt aktiv – viel Spaß in Tyria!`
          : `${event.title} beginnt in ${minutesUntilStart} ${minutesUntilStart === 1 ? 'Minute' : 'Minuten'}.`,
      };
    }
    return {
      title: `Seasonal event: ${event.title}`,
      body: started
        ? `${event.title} is live now – enjoy the festival!`
        : `${event.title} starts in ${minutesUntilStart} ${minutesUntilStart === 1 ? 'minute' : 'minutes'}.`,
    };
  }
}
