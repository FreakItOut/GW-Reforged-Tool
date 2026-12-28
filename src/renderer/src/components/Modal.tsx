import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Info, ShieldAlert, X } from 'lucide-react';
import { useAppStore } from '@renderer/store';
import { useFocusTrap } from '@renderer/lib/hooks';
import { useT } from '@renderer/i18n';
import { Button, IconButton, cx } from './ui';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  labelledBy?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  dismissable?: boolean;
  /** Hide default close button (custom header provided). */
  hideClose?: boolean;
  closeLabel?: string;
  top?: 'center' | 'top';
}

export function Modal({ open, onClose, children, className, labelledBy, size = 'md', dismissable = true, hideClose, closeLabel, top = 'center' }: ModalProps) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, open);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const dismissableRef = useRef(dismissable);
  dismissableRef.current = dismissable;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dismissableRef.current) {
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;
  return createPortal(
    <div
      className={cx('modal-backdrop', top === 'top' && 'modal-backdrop-top')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && dismissableRef.current) onCloseRef.current();
      }}
    >
      <div
        ref={ref}
        className={cx('modal', `modal-${size}`, className)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
      >
        {!hideClose && (
          <div className="modal-close">
            <IconButton label={closeLabel ?? 'Close'} size="sm" onClick={onClose} disabled={!dismissable}>
              <X size={16} aria-hidden="true" />
            </IconButton>
          </div>
        )}
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** Global confirm dialog host (driven by store.modal). */
export function ConfirmHost() {
  const modal = useAppStore((s) => s.modal);
  const closeModal = useAppStore((s) => s.closeModal);
  const t = useT();
  const [busy, setBusy] = useState(false);

  const options = modal && modal.kind === 'confirm' ? modal.options : null;

  useEffect(() => {
    if (!options) setBusy(false);
  }, [options]);

  if (!options) return null;
  const tone = options.tone ?? 'primary';
  const iconKind = options.icon ?? (tone === 'danger' ? 'danger' : 'info');
  const Icon = iconKind === 'danger' ? ShieldAlert : iconKind === 'warning' ? AlertTriangle : Info;

  const handleConfirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await options.onConfirm();
    } finally {
      setBusy(false);
      closeModal();
    }
  };

  return (
    <Modal open onClose={closeModal} size="sm" labelledBy="confirm-dialog-title" dismissable={!busy} closeLabel={t('common.close')} hideClose>
      <div className="confirm-body">
        <div className={cx('confirm-icon', `tone-${iconKind}`)}>
          <Icon size={22} aria-hidden="true" />
        </div>
        <h2 id="confirm-dialog-title" className="confirm-title">
          {options.title}
        </h2>
        {options.body && <p className="confirm-text">{options.body}</p>}
        {options.note && (
          <p className="confirm-note">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{options.note}</span>
          </p>
        )}
      </div>
      <div className="confirm-actions">
        <Button variant="ghost" onClick={closeModal} disabled={busy}>
          {options.cancelLabel ?? t('common.cancel')}
        </Button>
        <Button
          variant={tone === 'danger' ? 'danger' : 'primary'}
          loading={busy}
          onClick={handleConfirm}
          data-autofocus
        >
          {options.confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}
