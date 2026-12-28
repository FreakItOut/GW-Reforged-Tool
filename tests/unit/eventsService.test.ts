import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig, EventsState } from '@shared/contracts';
import { createDefaultConfig } from '../../src/main/services/configValidation';
import { StateStore } from '../../src/main/services/stateStore';
import { EventsService } from '../../src/main/services/eventsService';
import type { NotifyInput } from '../../src/main/services/notificationService';
import { captureEmit, fakeLogger, fixedClock, makeTempDir, removeTempDir } from './helpers';

let dir: string;

beforeEach(() => {
  dir = makeTempDir('gwrt-events-');
});

afterEach(() => {
  vi.useRealTimers();
  removeTempDir(dir);
});

function setup(nowIso: string, configOverrides: Partial<AppConfig['events']> = {}) {
  const config = createDefaultConfig();
  Object.assign(config.events, configOverrides);
  const clock = fixedClock(nowIso);
  const log = fakeLogger();
  const { events, emit } = captureEmit();
  const notifications: NotifyInput[] = [];
  const stateStore = new StateStore({ userDataPath: dir, logger: log });
  stateStore.init();
  const service = new EventsService({
    stateStore,
    getConfig: () => config,
    emit,
    notify: (input) => {
      notifications.push(input);
    },
    logger: log,
    now: clock.now,
  });
  return { service, config, clock, events, notifications, stateStore, log };
}

describe('EventsService – state', () => {
  it('getState returns fresh events plus the events config', () => {
    const { service, config } = setup('2026-12-24T12:00:00.000Z');
    const state = service.getState();
    expect(state.now).toBe('2026-12-24T12:00:00.000Z');
    expect(state.events).toHaveLength(14);
    expect(state.events[0]).toMatchObject({ id: 'wintersday-december', active: true, endsInSeconds: 630000 });
    expect(state.events[1]).toMatchObject({ id: 'wintersday-january', active: false, startsInSeconds: 716400 });
    expect(state.config).toEqual(config.events);
    // state.config must be a copy
    state.config.enabled = false;
    expect(config.events.enabled).toBe(true);
  });
});

describe('EventsService – ticker and state emissions', () => {
  it('start() ticks immediately, emits events:state and then only on active-set changes', () => {
    vi.useFakeTimers();
    const ctx = setup('2026-12-24T12:00:00.000Z');
    ctx.service.start();
    expect(ctx.events.filter((e) => e.event === 'events:state')).toHaveLength(1);
    const payload = ctx.events[0].payload as EventsState;
    expect(payload.events[0].id).toBe('wintersday-december');
    expect(payload.config.enabled).toBe(true);

    // Nothing changed → next tick emits nothing.
    vi.advanceTimersByTime(30_000);
    ctx.service.tick();
    expect(ctx.events.filter((e) => e.event === 'events:state')).toHaveLength(1);

    // Move into the zero-active-events gap on Dec 31 after 19:00 UTC.
    ctx.clock.set('2026-12-31T19:00:05.000Z');
    vi.advanceTimersByTime(30_000);
    const emitted = ctx.events.filter((e) => e.event === 'events:state');
    expect(emitted).toHaveLength(2);
    const gapState = emitted[1].payload as EventsState;
    expect(gapState.events.filter((e) => e.active)).toHaveLength(0);
    expect(gapState.now).toBe('2026-12-31T19:00:05.000Z');

    // Start of wintersday-january → active set changes again.
    ctx.clock.set('2027-01-01T19:00:00.000Z');
    vi.advanceTimersByTime(30_000);
    const emitted3 = ctx.events.filter((e) => e.event === 'events:state');
    expect(emitted3).toHaveLength(3);
    expect((emitted3[2].payload as EventsState).events[0]).toMatchObject({ id: 'wintersday-january', active: true });
    ctx.service.stop();
    ctx.service.start(); // restart is allowed
    ctx.service.stop();
  });
});

describe('EventsService – notifier & ledger', () => {
  it('notifies once when entering the lead window and records the ledger key', () => {
    const ctx = setup('2026-12-19T18:40:00.000Z', { notifyMinutesBefore: 15 });
    ctx.service.tick(); // 20 minutes before start → outside the lead window
    expect(ctx.notifications).toHaveLength(0);
    expect(ctx.stateStore.get().eventNotifications).toEqual({});

    ctx.clock.set('2026-12-19T18:45:00.000Z'); // exactly 15 minutes before → notify
    ctx.service.tick();
    expect(ctx.notifications).toHaveLength(1);
    expect(ctx.notifications[0]).toMatchObject({ kind: 'event', view: 'events', desktop: true });
    expect(ctx.notifications[0].title).toContain('Wintersday');
    expect(ctx.notifications[0].body).toContain('15 Minuten');
    const key = 'wintersday-december:2026-12-19T19:00:00.000Z';
    expect(ctx.stateStore.get().eventNotifications[key]).toBe('2026-12-19T18:45:00.000Z');

    // Repeated ticks and the actual start do not notify again.
    ctx.clock.set('2026-12-19T18:50:00.000Z');
    ctx.service.tick();
    ctx.clock.set('2026-12-19T19:00:00.000Z');
    ctx.service.tick();
    expect(ctx.notifications).toHaveLength(1);
  });

  it('uses English text when locale is en and handles the active-start wording', () => {
    const ctx = setup('2026-12-24T12:00:00.000Z');
    ctx.config.locale = 'en';
    ctx.service.tick(); // active wintersday-december, empty ledger → one "live" notification
    expect(ctx.notifications).toHaveLength(1);
    expect(ctx.notifications[0].title).toBe('Seasonal event: Wintersday');
    expect(ctx.notifications[0].body).toContain('is live now');
    expect(ctx.stateStore.get().eventNotifications['wintersday-december:2026-12-19T19:00:00.000Z']).toBeDefined();
    ctx.service.tick();
    expect(ctx.notifications).toHaveLength(1);
  });

  it('follows the configured lead time for upcoming events', () => {
    const ctx = setup('2026-12-19T18:50:00.000Z', { notifyMinutesBefore: 10 });
    ctx.service.tick();
    expect(ctx.notifications).toHaveLength(1);
    expect(ctx.notifications[0].body).toContain('10 Minuten');
  });

  it('does not write the ledger or notify while events notifications are disabled', () => {
    const ctx = setup('2026-12-19T18:50:00.000Z', { enabled: false });
    ctx.service.tick();
    expect(ctx.notifications).toHaveLength(0);
    expect(ctx.stateStore.get().eventNotifications).toEqual({});

    // notifyOnStart=false behaves the same.
    ctx.config.events.enabled = true;
    ctx.config.events.notifyOnStart = false;
    ctx.service.tick();
    expect(ctx.notifications).toHaveLength(0);
    expect(ctx.stateStore.get().eventNotifications).toEqual({});

    // Enabling before the event still notifies.
    ctx.config.events.notifyOnStart = true;
    ctx.clock.set('2026-12-19T18:55:00.000Z');
    ctx.service.onConfigChanged();
    expect(ctx.notifications).toHaveLength(1);
    expect(ctx.stateStore.get().eventNotifications['wintersday-december:2026-12-19T19:00:00.000Z']).toBeDefined();
  });

  it('emits events:state and processes notifications immediately when config.events changes', () => {
    const ctx = setup('2026-12-19T18:50:00.000Z', { enabled: false });
    ctx.service.tick();
    const before = ctx.events.filter((e) => e.event === 'events:state').length;
    // Unrelated config change → no emit.
    ctx.config.theme.mode = 'light';
    ctx.service.onConfigChanged();
    expect(ctx.events.filter((e) => e.event === 'events:state').length).toBe(before);
    // events config change → emit + notify (now enabled).
    ctx.config.events.enabled = true;
    ctx.service.onConfigChanged();
    expect(ctx.events.filter((e) => e.event === 'events:state').length).toBe(before + 1);
    expect(ctx.notifications).toHaveLength(1);
  });

  it('prunes ledger entries whose occurrence started more than 14 days ago', () => {
    const ctx = setup('2026-12-24T12:00:00.000Z');
    ctx.stateStore.update((draft) => {
      draft.eventNotifications = {
        'halloween:2026-10-18T19:00:00.000Z': '2026-10-18T18:45:00.000Z',
        'anniversary:2026-04-22T19:00:00.000Z': '2026-04-22T18:45:00.000Z',
        'wintersday-december:2026-12-19T19:00:00.000Z': '2026-12-19T18:45:00.000Z',
      };
    });
    ctx.config.events.enabled = false; // pruning happens regardless of enabled
    ctx.service.tick();
    const ledger = ctx.stateStore.get().eventNotifications;
    expect(Object.keys(ledger)).toEqual(['wintersday-december:2026-12-19T19:00:00.000Z']);
  });

  it('does not record the ledger when notifying throws (so it can retry)', () => {
    const config = createDefaultConfig();
    const stateStore = new StateStore({ userDataPath: dir });
    stateStore.init();
    const clock = fixedClock('2026-12-24T12:00:00.000Z');
    let calls = 0;
    const service = new EventsService({
      stateStore,
      getConfig: () => config,
      emit: () => undefined,
      notify: () => {
        calls += 1;
        throw new Error('notification center unavailable');
      },
      now: clock.now,
    });
    service.tick();
    expect(calls).toBe(1);
    expect(stateStore.get().eventNotifications).toEqual({});
    service.tick();
    expect(calls).toBe(2);
  });
});
