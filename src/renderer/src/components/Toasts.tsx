import { useEffect } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useAppStore, type ToastItem } from '@renderer/store';
import { useT } from '@renderer/i18n';
import { cx } from './ui';

const TOAST_ICONS = {
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  error: XCircle,
} as const;

function ToastCard({ item, onDismiss }: { item: ToastItem; onDismiss: (id: string) => void }) {
  const t = useT();
  const Icon = TOAST_ICONS[item.kind];
  useEffect(() => {
    const id = window.setTimeout(() => onDismiss(item.id), item.duration);
    return () => window.clearTimeout(id);
  }, [item.id, item.duration, onDismiss]);

  return (
    <div className={cx('toast', `toast-${item.kind}`)} role={item.kind === 'error' ? 'alert' : 'status'}>
      <span className="toast-icon">
        <Icon size={18} aria-hidden="true" />
      </span>
      <div className="toast-body">
        <div className="toast-title">{item.title}</div>
        {item.message && <div className="toast-message">{item.message}</div>}
      </div>
      <button type="button" className="toast-close" aria-label={t('common.close')} title={t('common.close')} onClick={() => onDismiss(item.id)}>
        <X size={14} aria-hidden="true" />
      </button>
      <span className="toast-progress" style={{ animationDuration: `${item.duration}ms` }} aria-hidden="true" />
    </div>
  );
}

export function ToastViewport() {
  const toasts = useAppStore((s) => s.toasts);
  const dismiss = useAppStore((s) => s.dismissToast);
  return (
    <div className="toast-viewport" aria-live="polite">
      {toasts.map((item) => (
        <ToastCard key={item.id} item={item} onDismiss={dismiss} />
      ))}
    </div>
  );
}
