import { useState } from 'react';
import { ArrowLeftRight, FolderSearch, Puzzle, Radar, Sparkles } from 'lucide-react';
import { useAppStore } from '@renderer/store';
import { useT } from '@renderer/i18n';
import { rpc, errorMessage } from '@renderer/lib/bridge';
import { Button } from './ui';
import { Modal } from './Modal';
import { LogoMark } from './Logo';

export function Onboarding() {
  const modal = useAppStore((s) => s.modal);
  const closeModal = useAppStore((s) => s.closeModal);
  const pushToast = useAppStore((s) => s.pushToast);
  const navigate = useAppStore((s) => s.navigate);
  const setGameInstall = useAppStore((s) => s.setGameInstall);
  const t = useT();
  const [busy, setBusy] = useState<'done' | 'detect' | null>(null);
  const open = modal?.kind === 'onboarding';

  const finish = async (detect: boolean) => {
    if (busy) return;
    setBusy(detect ? 'detect' : 'done');
    try {
      if (open) {
        try {
          await rpc('config:update', { window: { onboardingDone: true } });
        } catch (err) {
          pushToast({ kind: 'error', title: t('common.error'), message: errorMessage(err) });
        }
        closeModal();
      }
      if (detect) {
        navigate('game');
        try {
          const install = await rpc('game:detectInstall');
          setGameInstall(install);
        } catch (err) {
          pushToast({ kind: 'error', title: t('game.detectFailed'), message: errorMessage(err) });
        }
      }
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
