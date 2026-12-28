import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AppConfig, AppNotification, NotificationKind, ViewId } from '@shared/contracts';
import { isQuietHours } from '@shared/domain/trade';
import type { EmitFn, LoggerLike } from './common';
import { noopEmit } from './common';
import { readJsonFile, writeJsonAtomic } from './fsUtil';
import { VIEW_IDS } from './configValidation';

export interface DesktopNotificationRequest {
  title: string;
  body: string;
  onClick?: () => void;
}

/** Thin adapter around Electron `Notification` (injectable for tests). */
export interface DesktopNotifier {
  show(request: DesktopNotificationRequest): void;
}

export interface NotifyInput {
  kind: NotificationKind;
  title: string;
  body: string;
  view?: ViewId | null;
  /** Explicit opt-in for an OS desktop notification (still gated by settings + quiet hours). */
  desktop?: boolean;
  /** Used by `notifications:test`: ignores quiet hours and the desktop toggle. */
  forceDesktop?: boolean;
  ignoreQuietHours?: boolean;
}

export interface NotificationServiceOptions {
  userDataPath: string;
  logger?: LoggerLike;
  emit?: EmitFn;
  getConfig: () => AppConfig;
  desktop?: DesktopNotifier | null;
  focusMain?: () => void;
  now?: () => Date;
}

const MAX_NOTIFICATIONS = 100;
const KINDS: readonly NotificationKind[] = ['info', 'success', 'warning', 'error', 'trade', 'event', 'game'];

function sanitizeStoredNotifications(raw: unknown): AppNotification[] {
  if (!Array.isArray(raw)) return [];
  const out: AppNotification[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== 'string' || rec.id.length === 0) continue;
    if (typeof rec.title !== 'string' || typeof rec.body !== 'string') continue;
    if (typeof rec.createdAt !== 'string') continue;
    const kind = typeof rec.kind === 'string' && (KINDS as readonly string[]).includes(rec.kind) ? (rec.kind as NotificationKind) : 'info';
    const view = typeof rec.view === 'string' && (VIEW_IDS as readonly string[]).includes(rec.view) ? (rec.view as ViewId) : null;
    out.push({
      id: rec.id,
      kind,
      title: rec.title.slice(0, 200),
      body: rec.body.slice(0, 1000),
      createdAt: rec.createdAt,
      read: rec.read === true,
      view,
    });
    if (out.length >= MAX_NOTIFICATIONS) break;
  }
  return out;
}

/**
 * Notification center (persisted `notifications.json`, max 100, newest first) + optional desktop
 * notifications through an injected notifier. Clicking a desktop notification focuses the main
 * window and emits `navigate` for the notification's view.
 */
export class NotificationService {
  readonly filePath: string;
  private readonly logger?: LoggerLike;
  private readonly emit: EmitFn;
  private readonly getConfig: () => AppConfig;
  private readonly desktop: DesktopNotifier | null;
  private readonly focusMain?: () => void;
  private readonly now: () => Date;
  private items: AppNotification[] = [];
  private initialized = false;

  constructor(options: NotificationServiceOptions) {
    this.filePath = join(options.userDataPath, 'notifications.json');
    this.logger = options.logger;
    this.emit = options.emit ?? noopEmit;
    this.getConfig = options.getConfig;
    this.desktop = options.desktop ?? null;
    this.focusMain = options.focusMain;
    this.now = options.now ?? (() => new Date());
  }

  init(): void {
    if (this.initialized) return;
    this.initialized = true;
    const result = readJsonFile<unknown>(this.filePath);
    if (result.ok) {
      this.items = sanitizeStoredNotifications(result.value);
    } else if (result.reason === 'corrupt') {
      this.logger?.warn('notifications.json is corrupt and was reset');
      this.items = [];
    }
  }

  /** Notifications newest first. */
  list(): AppNotification[] {
    if (!this.initialized) this.init();
    return this.items.map((n) => ({ ...n }));
  }

  /** Create a notification-center entry and optionally show a desktop notification. */
  notify(input: NotifyInput): AppNotification {
    if (!this.initialized) this.init();
    const kind: NotificationKind = (KINDS as readonly string[]).includes(input?.kind) ? input.kind : 'info';
    const title = String(input?.title ?? '').trim().slice(0, 200) || 'Notification';
    const body = String(input?.body ?? '').trim().slice(0, 1000);
    const view = typeof input?.view === 'string' && (VIEW_IDS as readonly string[]).includes(input.view) ? input.view : null;
    const notification: AppNotification = {
      id: randomUUID(),
      kind,
      title,
      body,
      createdAt: this.now().toISOString(),
      read: false,
      view,
    };
    this.items.unshift(notification);
    if (this.items.length > MAX_NOTIFICATIONS) this.items.length = MAX_NOTIFICATIONS;
    this.persist();
    this.broadcast();
    this.maybeShowDesktop(notification, input);
    return { ...notification };
  }

  /** Mark one notification read, or all when `id` is omitted/empty. */
  markRead(id?: string | null): AppNotification[] {
    if (!this.initialized) this.init();
    const target = typeof id === 'string' && id.length > 0 ? id : null;
    let changed = false;
    for (const item of this.items) {
      if (!item.read && (target === null || item.id === target)) {
        item.read = true;
        changed = true;
      }
    }
    if (changed) {
      this.persist();
      this.broadcast();
    }
    return this.list();
  }

  clear(): AppNotification[] {
    if (!this.initialized) this.init();
    if (this.items.length > 0) {
      this.items = [];
      this.persist();
      this.broadcast();
    }
    return [];
  }

  /**
   * `notifications:test`: creates a notification-center entry and forces an OS desktop
   * notification (ignores quiet hours and the desktop toggle).
   */
  test(title?: string, body?: string): AppNotification {
    const t = typeof title === 'string' && title.trim().length > 0 ? title.trim() : 'Test notification';
    const b = typeof body === 'string' && body.trim().length > 0 ? body.trim() : 'Notifications are working.';
    return this.notify({ kind: 'info', title: t, body: b, view: null, desktop: true, forceDesktop: true, ignoreQuietHours: true });
  }

  private maybeShowDesktop(notification: AppNotification, input: NotifyInput): void {
    if (input?.desktop !== true || !this.desktop) return;
    let config: AppConfig;
    try {
      config = this.getConfig();
    } catch {
      return;
    }
    const force = input.forceDesktop === true;
    if (!force && config.notifications.desktop !== true) return;
    if (input.ignoreQuietHours !== true && isQuietHours(config.notifications, this.now())) return;
    try {
      this.desktop.show({
        title: notification.title,
        body: notification.body,
        onClick: () => {
          try {
            this.focusMain?.();
          } catch (err) {
            this.logger?.warn('Failed to focus main window from notification', err instanceof Error ? err.message : undefined);
          }
          if (notification.view) this.emit('navigate', notification.view);
        },
      });
    } catch (err) {
      this.logger?.warn('Desktop notification failed', err instanceof Error ? err.message : undefined);
    }
  }

  private persist(): void {
    try {
      writeJsonAtomic(this.filePath, this.items);
    } catch (err) {
      this.logger?.error('Failed to persist notifications.json', err instanceof Error ? err.message : undefined);
    }
  }

  private broadcast(): void {
    this.emit('notifications:changed', this.list());
  }
}
