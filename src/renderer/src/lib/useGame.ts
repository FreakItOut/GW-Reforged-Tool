import { useCallback } from 'react';
import { useAppStore } from '@renderer/store';
import { useT } from '@renderer/i18n';
import { rpc, errorMessage } from './bridge';
import { useLiveNow } from './hooks';
import type { LaunchResult } from '@shared/contracts';
import { localizeBackendError } from '@renderer/lib/errors';

export interface LaunchOptions {
  presetId?: string | null;
  argsOverride?: string | null;
  characterOverride?: string | null;
}

/** Launch / stop the game with localized error toasts. */
export function useGameControl() {
  const t = useT();
  const pushToast = useAppStore((s) => s.pushToast);

  const launch = useCallback(
    async (opts?: LaunchOptions): Promise<LaunchResult> => {
      try {
        const res = await rpc('game:launch', opts ?? {});
        if (!res.ok) {
          const codeKey =
            res.code === 'already_running'
              ? 'errors.game.already_running'
              : res.code === 'not_found'
                ? 'errors.game.not_found'
                : res.code === 'mods_apply_failed'
                  ? 'errors.game.mods_apply_failed'
                  : null;
          pushToast({
            kind: 'error',
            title: t('game.launchFailed'),
            message: codeKey ? t(codeKey) : (res.error ?? t('common.unknownError')),
          });
        }
        return res;
      } catch (err) {
        const message = localizeBackendError(err, t);
        pushToast({ kind: 'error', title: t('game.launchFailed'), message });
        return { ok: false, error: message };
      }
    },
    [pushToast, t],
  );

  const stop = useCallback(async (): Promise<boolean> => {
    try {
      const res = await rpc('game:stop');
      if (!res.ok) {
        pushToast({ kind: 'error', title: t('game.stopFailed'), message: res.error ?? t('common.unknownError') });
        return false;
      }
      return true;
    } catch (err) {
      pushToast({ kind: 'error', title: t('game.stopFailed'), message: localizeBackendError(err, t) });
      return false;
    }
  }, [pushToast, t]);

  return { launch, stop };
}

/** Seconds since the current session started (1s tick only while running). */
export function useSessionSeconds(): number {
  const state = useAppStore((s) => s.gameStatus.state);
  const startedAt = useAppStore((s) => s.gameStatus.startedAt);
  const now = useLiveNow(state === 'running' && !!startedAt, 1000);
  if (state !== 'running' || !startedAt) return 0;
  const start = new Date(startedAt).getTime();
  if (!Number.isFinite(start)) return 0;
  return Math.max(0, Math.floor((now - start) / 1000));
}
