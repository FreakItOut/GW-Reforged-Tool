import { useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  CircleAlert,
  CircleDashed,
  FolderSearch,
  Gamepad2,
  Puzzle,
  Radar,
  Sparkles,
} from 'lucide-react';
import type { TranslationKey } from '@renderer/i18n';
import { useAppStore } from '@renderer/store';
import { useT } from '@renderer/i18n';
import { rpc } from '@renderer/lib/bridge';
import { Button, cx } from './ui';
import { Modal } from './Modal';
import { LogoMark } from './Logo';
import { localizeBackendError } from '@renderer/lib/errors';

type CheckStatus = 'ok' | 'warn' | 'neutral';
type CheckTarget = 'game' | 'mods' | 'live';
type CheckId = 'game' | 'gwtoolbox' | 'bridge';

interface CheckItem {
  id: CheckId;
  target: CheckTarget;
  status: CheckStatus;
  titleKey: TranslationKey;
  detail: string;
  actionKey: TranslationKey;
}

const CHECK_ICON: Record<CheckStatus, typeof CheckCircle2> = {
  ok: CheckCircle2,
  warn: CircleAlert,
  neutral: CircleDashed,
};

const CHECK_TONE: Record<CheckStatus, string> = {
  ok: 'success',
  warn: 'warning',
  neutral: 'neutral',
};

const CHECK_ITEM_ICON: Record<CheckId, typeof Gamepad2> = {
  game: Gamepad2,
  gwtoolbox: Puzzle,
  bridge: Radar,
};

/** Derives the three "Erste Schritte" checklist states from existing store data (no extra RPCs). */
function useFirstStepsChecks(): { checks: CheckItem[]; okCount: number } {
  const t = useT();
  const config = useAppStore((s) => s.config);
  const gameInstall = useAppStore((s) => s.gameInstall);
  const mods = useAppStore((s) => s.mods);
  const bridge = useAppStore((s) => s.bridge);

  // (a) Game path detected/configured
  const exePath = (gameInstall?.executablePath || config?.game.executablePath || '').trim();
  const gameOk = gameInstall?.found === true || exePath.length > 0;
  const gameDetail = gameOk ? exePath || '–' : t('onboarding.check.gameMissing');

  // (b) GWToolbox++ active (from the mods state; neutral when unknown/not installed)
  const gwt = mods?.tools.find((m) => m.id === 'gwtoolbox') ?? null;
  let gwtStatus: CheckStatus = 'neutral';
  let gwtDetail = t('onboarding.check.gwtUnknown');
  if (gwt) {
    if (gwt.installed && gwt.enabled) {
      gwtStatus = 'ok';
      gwtDetail = gwt.version && gwt.version !== 'manual' ? t('onboarding.check.gwtActiveVersion', { version: gwt.version }) : t('onboarding.check.gwtActive');
    } else if (gwt.installed) {
      gwtStatus = 'warn';
      gwtDetail = t('onboarding.check.gwtDisabled');
    } else {
      gwtStatus = 'neutral';
      gwtDetail = t('onboarding.check.gwtMissing');
    }
  }

  // (c) Own API (ReforgedBridge) connected/reachable
  const apiMode = config?.api.mode ?? 'bridge';
  const bridgeEnabled = config?.api.bridge.enabled ?? true;
  const bridgeState = bridge?.status.state ?? 'unavailable';
  let bridgeStatus: CheckStatus = 'neutral';
  let bridgeDetail: string;
  if (apiMode === 'off' || !bridgeEnabled) {
    bridgeStatus = 'neutral';
    bridgeDetail = t('onboarding.check.bridgeOff');
  } else if (bridgeState === 'connected') {
    bridgeStatus = 'ok';
    bridgeDetail = bridge?.status.baseUrl ? t('onboarding.check.bridgeConnected', { url: bridge.status.baseUrl }) : t('onboarding.check.bridgeConnectedPlain');
  } else if (bridgeState === 'error') {
    bridgeStatus = 'warn';
    bridgeDetail = t('onboarding.check.bridgeError');
  } else if (bridgeState === 'scanning') {
    bridgeStatus = 'neutral';
    bridgeDetail = t('onboarding.check.bridgeScanning');
  } else {
    bridgeStatus = 'neutral';
    bridgeDetail = t('onboarding.check.bridgeOffline');
  }

  const checks: CheckItem[] = [
    {
      id: 'game',
      target: 'game',
      status: gameOk ? 'ok' : 'warn',
      titleKey: 'onboarding.check.gameTitle',
      detail: gameDetail,
      actionKey: 'onboarding.check.gameAction',
    },
    {
      id: 'gwtoolbox',
      target: 'mods',
      status: gwtStatus,
      titleKey: 'onboarding.check.gwtTitle',
      detail: gwtDetail,
      actionKey: 'onboarding.check.gwtAction',
    },
    {
      id: 'bridge',
      target: 'live',
      status: bridgeStatus,
      titleKey: 'onboarding.check.bridgeTitle',
      detail: bridgeDetail,
      actionKey: 'onboarding.check.bridgeAction',
    },
  ];
  return { checks, okCount: checks.filter((c) => c.status === 'ok').length };
}

export function Onboarding() {
  const modal = useAppStore((s) => s.modal);
  const closeModal = useAppStore((s) => s.closeModal);
  const pushToast = useAppStore((s) => s.pushToast);
  const navigate = useAppStore((s) => s.navigate);
  const setGameInstall = useAppStore((s) => s.setGameInstall);
  const t = useT();
  const [busy, setBusy] = useState<'done' | 'detect' | null>(null);
  const open = modal?.kind === 'onboarding';
  const { checks, okCount } = useFirstStepsChecks();

  const completeOnboarding = async () => {
    try {
      await rpc('config:update', { window: { onboardingDone: true } });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  const finish = async (detect: boolean) => {
    if (busy) return;
    setBusy(detect ? 'detect' : 'done');
    try {
      if (open) {
        await completeOnboarding();
        closeModal();
      }
      if (detect) {
        navigate('game');
        try {
          const install = await rpc('game:detectInstall');
          setGameInstall(install);
        } catch (err) {
          pushToast({ kind: 'error', title: t('game.detectFailed'), message: localizeBackendError(err, t) });
        }
      }
    } finally {
      setBusy(null);
    }
  };

  /** Checklist action: persist dismissal, close the onboarding and jump to the relevant view. */
  const goTo = async (view: CheckTarget) => {
    if (busy) return;
    setBusy('done');
    try {
      if (open) {
        await completeOnboarding();
        closeModal();
      }
      navigate(view);
    } finally {
      setBusy(null);
    }
  };

  const features = [
    { icon: <Puzzle size={19} aria-hidden="true" />, tone: 'accent', title: t('onboarding.f1.title'), text: t('onboarding.f1.text') },
    { icon: <ArrowLeftRight size={19} aria-hidden="true" />, tone: 'success', title: t('onboarding.f2.title'), text: t('onboarding.f2.text') },
    { icon: <Radar size={19} aria-hidden="true" />, tone: 'info', title: t('onboarding.f3.title'), text: t('onboarding.f3.text') },
  ];

  return (
    <Modal open={open} onClose={() => void finish(false)} size="md" labelledBy="onboarding-title" hideClose className="onboarding-modal">
      <div className="onboarding-hero">
        <div className="onboarding-logo">
          <LogoMark size={46} />
        </div>
        <div>
          <div className="eyebrow onboarding-eyebrow">
            <Sparkles size={12} aria-hidden="true" /> {t('onboarding.eyebrow')}
          </div>
          <h2 id="onboarding-title" className="onboarding-title">
            {t('onboarding.title')}
          </h2>
        </div>
      </div>
      <p className="onboarding-lead">{t('onboarding.lead')}</p>

      <section className="onboarding-checklist" aria-label={t('onboarding.checklist.title')} data-testid="onboarding-checklist">
        <div className="onboarding-checklist-head">
          <span className="eyebrow">{t('onboarding.checklist.title')}</span>
          <span className="onboarding-checklist-count tiny dim">{t('onboarding.checklist.count', { ok: okCount, total: checks.length })}</span>
        </div>
        <ul className="onboarding-checklist-list">
          {checks.map((c) => {
            const StatusIcon = CHECK_ICON[c.status];
            const ItemIcon = CHECK_ITEM_ICON[c.id];
            return (
              <li key={c.id} className={cx('onboarding-check', `is-${c.status}`)} data-check={c.id} data-status={c.status}>
                <span className={cx('onboarding-check-item', `tile-${CHECK_TONE[c.status]}`)} aria-hidden="true">
                  <ItemIcon size={15} />
                </span>
                <div className="onboarding-check-text">
                  <div className="onboarding-check-title">
                    <span className={cx('onboarding-check-status', `tone-${CHECK_TONE[c.status]}`)} aria-hidden="true">
                      <StatusIcon size={13} />
                    </span>
                    <span>{t(c.titleKey)}</span>
                    <span className="sr-only">{t(`onboarding.check.status.${c.status}` as TranslationKey)}</span>
                  </div>
                  <div className="onboarding-check-detail truncate" title={c.detail}>
                    {c.detail}
                  </div>
                </div>
                <button
                  type="button"
                  className="link-btn onboarding-check-action"
                  disabled={busy !== null}
                  onClick={() => void goTo(c.target)}
                >
                  {t(c.actionKey)}
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <ul className="onboarding-features">
        {features.map((f) => (
          <li key={f.title} className="onboarding-feature">
            <span className={`onboarding-feature-icon tile-${f.tone}`}>{f.icon}</span>
            <div>
              <div className="onboarding-feature-title">{f.title}</div>
              <div className="onboarding-feature-text">{f.text}</div>
            </div>
          </li>
        ))}
      </ul>
      <div className="onboarding-actions">
        <Button
          variant="secondary"
          icon={<FolderSearch size={16} aria-hidden="true" />}
          loading={busy === 'detect'}
          disabled={busy !== null}
          onClick={() => void finish(true)}
        >
          {t('onboarding.detect')}
        </Button>
        <Button variant="primary" loading={busy === 'done'} disabled={busy !== null} onClick={() => void finish(false)} data-autofocus>
          {t('onboarding.start')}
        </Button>
      </div>
    </Modal>
  );
}
