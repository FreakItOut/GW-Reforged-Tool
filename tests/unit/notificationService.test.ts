import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig, AppNotification, NotificationConfig } from '@shared/contracts';
import { createDefaultConfig } from '../../src/main/services/configValidation';
import {
  NotificationService,
  type DesktopNotificationRequest,
  type DesktopNotifier,
} from '../../src/main/services/notificationService';
import { captureEmit, fakeLogger, fixedClock, makeTempDir, removeTempDir } from './helpers';

let dir: string;

beforeEach(() => {
  dir = makeTempDir();
});

afterEach(() => {
  removeTempDir(dir);
});

function setup(options: { desktop?: boolean; quiet?: Partial<NotificationConfig>; nowIso?: string } = {}) {
  const config: AppConfig = createDefaultConfig();
  config.notifications.desktop = options.desktop ?? true;
  if (options.quiet) Object.assign(config.notifications, options.quiet);
  const clock = fixedClock(options.nowIso ?? '2026-12-24T12:00:00.000Z');
  const log = fakeLogger();
  const { events, emit } = captureEmit();
  const shown: DesktopNotificationRequest[] = [];
  const desktop: DesktopNotifier = {
    show: (req) => {
      shown.push(req);
    },
  };
  const focusMain = vi.fn();
  const service = new NotificationService({
    userDataPath: dir,
    logger: log,
    emit,
    getConfig: () => config,
    desktop,
    focusMain,
    now: clock.now,
  });
  service.init();
  return { service, config, clock, events, shown, focusMain, log };
}

describe('NotificationService – center', () => {
  it('notify() prepends a notification, persists it and emits notifications:changed', () => {
    const { service, events } = setup();
    const n = service.notify({ kind: 'info', title: 'Hello', body: 'World' });
    expect(n.id).toBeTruthy();
    expect(n.createdAt).toBe('2026-12-24T12:00:00.000Z');
    expect(n.read).toBe(false);
    expect(n.view).toBeNull();
    expect(service.list()).toHaveLength(1);
    expect(events.filter((e) => e.event === 'notifications:changed')).toHaveLength(1);
    const onDisk = JSON.parse(readFileSync(join(dir, 'notifications.json'), 'utf8')) as AppNotification[];
    expect(onDisk[0].title).toBe('Hello');
  });

  it('keeps at most 100 notifications, newest first', () => {
    const { service } = setup();
    for (let i = 0; i < 120; i++) service.notify({ kind: 'info', title: `T${i}`, body: 'b', desktop: false });
    const list = service.list();
    expect(list).toHaveLength(100);
    expect(list[0].title).toBe('T119');
    expect(list[99].title).toBe('T20');
    expect(service.list()[0].id).not.toBe(list[1].id);
  });

  it('markRead marks one, all, or all when payload is empty', () => {
    const { service } = setup();
    const a = service.notify({ kind: 'info', title: 'A', body: 'a' });
    const b = service.notify({ kind: 'info', title: 'B', body: 'b' });
    const c = service.notify({ kind: 'info', title: 'C', body: 'c' });
    let list = service.markRead(a.id);
    expect(list.find((n) => n.id === a.id)?.read).toBe(true);
    expect(list.find((n) => n.id === b.id)?.read).toBe(false);
    list = service.markRead();
    expect(list.every((n) => n.read)).toBe(true);
    expect(list.find((n) => n.id === c.id)?.read).toBe(true);
    // Empty / unknown ids mark all as read.
    service.notify({ kind: 'info', title: 'D', body: 'd' });
    const list2 = service.markRead('');
    expect(list2.every((n) => n.read)).toBe(true);
    expect(b.id).toBeTruthy();
  });

  it('clear() empties the list and emits', () => {
    const { service, events } = setup();
    service.notify({ kind: 'info', title: 'A', body: 'a' });
    const before = events.length;
    expect(service.clear()).toEqual([]);
    expect(service.list()).toEqual([]);
    expect(events.length).toBe(before + 1);
    expect(service.clear()).toEqual([]); // idempotent, no emit
    expect(events.length).toBe(before + 1);
  });

  it('reloads persisted notifications and tolerates corrupt files', () => {
    const first = setup();
    first.service.notify({ kind: 'trade', title: 'Alert', body: 'msg', view: 'trade' });
    const second = new NotificationService({
      userDataPath: dir,
      logger: fakeLogger(),
      emit: () => undefined,
      getConfig: () => createDefaultConfig(),
    });
    second.init();
    expect(second.list()).toHaveLength(1);
    expect(second.list()[0]).toMatchObject({ kind: 'trade', title: 'Alert', view: 'trade', read: false });

    writeFileSync(join(dir, 'notifications.json'), '{ corrupt', 'utf8');
    const third = new NotificationService({
      userDataPath: dir,
      logger: fakeLogger(),
      emit: () => undefined,
      getConfig: () => createDefaultConfig(),
    });
    third.init();
    expect(third.list()).toEqual([]);
  });
});

describe('NotificationService – desktop notifications', () => {
  it('shows a desktop notification when requested and enabled', () => {
    const { service, shown } = setup();
    service.notify({ kind: 'game', title: 'Game started', body: 'Have fun', desktop: true });
    expect(shown).toHaveLength(1);
    expect(shown[0].title).toBe('Game started');
    expect(shown[0].body).toBe('Have fun');
  });

  it('does not show desktop notifications when desktop is false or the setting is off', () => {
    const off = setup({ desktop: false });
    off.service.notify({ kind: 'game', title: 'T', body: 'B', desktop: true });
    expect(off.shown).toHaveLength(0);
    const on = setup();
    on.service.notify({ kind: 'game', title: 'T', body: 'B', desktop: false });
    on.service.notify({ kind: 'game', title: 'T', body: 'B' });
    expect(on.shown).toHaveLength(0);
  });

  it('respects quiet hours (including overnight ranges)', () => {
    const quiet = { quietHoursEnabled: true, quietFrom: '22:00', quietTo: '08:00' };
    const night = setup({ quiet, nowIso: '2026-12-24T23:00:00.000Z' });
    night.service.notify({ kind: 'trade', title: 'T', body: 'B', desktop: true });
    expect(night.shown).toHaveLength(0);
    expect(night.service.list()).toHaveLength(1); // center entry still created

    const day = setup({ quiet, nowIso: '2026-12-24T12:00:00.000Z' });
    day.service.notify({ kind: 'trade', title: 'T', body: 'B', desktop: true });
    expect(day.shown).toHaveLength(1);
  });

  it('clicking a desktop notification focuses the main window and emits navigate', () => {
    const { service, shown, events, focusMain } = setup();
    service.notify({ kind: 'event', title: 'Wintersday', body: 'Live', view: 'events', desktop: true });
    expect(shown).toHaveLength(1);
    shown[0].onClick?.();
    expect(focusMain).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.event === 'navigate' && e.payload === 'events')).toBe(true);

    // No view → focus only, no navigate.
    const navigateCount = events.filter((e) => e.event === 'navigate').length;
    service.notify({ kind: 'info', title: 'No view', body: 'x', desktop: true });
    shown[1].onClick?.();
    expect(focusMain).toHaveBeenCalledTimes(2);
    expect(events.filter((e) => e.event === 'navigate')).toHaveLength(navigateCount);
  });

  it('test() forces a desktop notification even during quiet hours / desktop disabled', () => {
    const { service, shown } = setup({
      desktop: false,
      quiet: { quietHoursEnabled: true, quietFrom: '00:00', quietTo: '23:59' },
      nowIso: '2026-12-24T12:00:00.000Z',
    });
    service.test();
    expect(shown).toHaveLength(1);
    expect(shown[0].title).toBe('Test notification');
    expect(shown[0].body).toBe('Notifications are working.');
    const n = service.list()[0];
    expect(n.kind).toBe('info');
    expect(service.test('Custom', 'Body')).toMatchObject({ title: 'Custom', body: 'Body' });
    expect(shown[1].title).toBe('Custom');
  });

  it('test() ignores a desktop notifier that throws', () => {
    const log = fakeLogger();
    const service = new NotificationService({
      userDataPath: dir,
      logger: log,
      emit: () => undefined,
      getConfig: () => createDefaultConfig(),
      desktop: {
        show: () => {
          throw new Error('no notification service');
        },
      },
    });
    service.init();
    expect(() => service.test()).not.toThrow();
    expect(service.list()).toHaveLength(1);
    expect(log.warns.length).toBeGreaterThan(0);
  });
});
