import { useState } from 'react';
import {
  ArrowLeftRight,
  BellOff,
  CalendarDays,
  CheckCheck,
  CheckCircle2,
  Gamepad2,
  Info,
  Trash2,
  TriangleAlert,
  XCircle,
} from 'lucide-react';
import type { AppNotification, NotificationKind } from '@shared/contracts';
import { useAppStore } from '@renderer/store';
import { useT, useLocale } from '@renderer/i18n';
import { rpc } from '@renderer/lib/bridge';
import { dayKey, formatRelativeTime } from '@renderer/lib/format';
import { useClock } from '@renderer/lib/hooks';
import { cx } from './ui';
import { localizeBackendError } from '@renderer/lib/errors';

const KIND_META: Record<NotificationKind, { icon: typeof Info; tone: string }> = {
  info: { icon: Info, tone: 'info' },
  success: { icon: CheckCircle2, tone: 'success' },
  warning: { icon: TriangleAlert, tone: 'warning' },
  error: { icon: XCircle, tone: 'danger' },
  trade: { icon: ArrowLeftRight, tone: 'accent' },
  event: { icon: CalendarDays, tone: 'violet' },
  game: { icon: Gamepad2, tone: 'success' },
};

export function NotificationPopover() {
  const notifications = useAppStore((s) => s.notifications);
  const setNotifications = useAppStore((s) => s.setNotifications);
  const navigate = useAppStore((s) => s.navigate);
  const pushToast = useAppStore((s) => s.pushToast);
  const t = useT();
  const locale = useLocale();
  const clock = useClock();
  const [busy, setBusy] = useState(false);

  const unread = notifications.filter((n) => !n.read).length;
  const today = dayKey(clock);
  const todayItems = notifications.filter((n) => dayKey(n.createdAt) === today);
  const earlierItems = notifications.filter((n) => dayKey(n.createdAt) !== today);

  const markAll = async () => {
    if (busy || unread === 0) return;
    setBusy(true);
    try {
      const list = await rpc('notifications:markRead', {});
      setNotifications(list);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setBusy(false);
    }
  };

  const clearAll = async () => {
    if (busy || notifications.length === 0) return;
    setBusy(true);
    try {
      const list = await rpc('notifications:clear');
      setNotifications(list);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setBusy(false);
    }
  };

  const openItem = async (n: AppNotification) => {
    if (!n.read) {
      try {
        const list = await rpc('notifications:markRead', { id: n.id });
        setNotifications(list);
      } catch (err) {
        pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
      }
    }
    if (n.view) navigate(n.view);
  };

  const renderItem = (n: AppNotification) => {
    const meta = KIND_META[n.kind] ?? KIND_META.info;
    const Icon = meta.icon;
    return (
      <li key={n.id}>
        <button type="button" className={cx('notif-item', !n.read && 'is-unread')} onClick={() => void openItem(n)}>
          <span className={cx('notif-kind', `tile-${meta.tone}`)}>
            <Icon size={15} aria-hidden="true" />
          </span>
          <span className="notif-item-body">
            <span className="notif-item-title">{n.title}</span>
            <span className="notif-item-text">{n.body}</span>
            <span className="notif-item-time">{formatRelativeTime(n.createdAt, locale, clock)}</span>
          </span>
          {!n.read && <span className="notif-unread-dot" aria-label={t('notif.unread')} />}
        </button>
      </li>
    );
  };

  return (
    <div className="notif-popover" role="dialog" aria-label={t('notif.title')}>
      <div className="notif-head">
        <div className="notif-head-title">
          {t('notif.title')}
          {unread > 0 && <span className="notif-count">{t('notif.unreadCount', { count: unread })}</span>}
        </div>
        <div className="notif-head-actions">
          <button
            type="button"
            className="notif-action-btn"
            title={t('notif.markAllRead')}
            aria-label={t('notif.markAllRead')}
            disabled={busy || unread === 0}
            onClick={() => void markAll()}
          >
            <CheckCheck size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="notif-action-btn danger"
            title={t('notif.clear')}
            aria-label={t('notif.clear')}
            disabled={busy || notifications.length === 0}
            onClick={() => void clearAll()}
          >
            <Trash2 size={15} aria-hidden="true" />
          </button>
        </div>
      </div>
      {notifications.length === 0 ? (
        <div className="notif-empty">
          <span className="empty-icon">
            <BellOff size={20} aria-hidden="true" />
          </span>
          <div className="empty-title">{t('notif.emptyTitle')}</div>
          <div className="empty-text">{t('notif.emptyText')}</div>
        </div>
      ) : (
        <div className="notif-list">
          {todayItems.length > 0 && (
            <>
              <div className="notif-group eyebrow">{t('notif.today')}</div>
              <ul>{todayItems.map(renderItem)}</ul>
            </>
          )}
          {earlierItems.length > 0 && (
            <>
              <div className="notif-group eyebrow">{t('notif.earlier')}</div>
              <ul>{earlierItems.map(renderItem)}</ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
