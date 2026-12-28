import { useMemo } from 'react';
import type { BridgeSnapshot } from '@shared/contracts';
import { useAppStore } from '@renderer/store';
import { selectLiveProvider, type LiveProviderSelection } from './live';

export interface LiveProviderView extends LiveProviderSelection {
  bridge: BridgeSnapshot | null;
  /** Snapshot of the connected bridge (null when no bridge is connected). */
  snapshot: BridgeSnapshot | null;
}

/**
 * Live-provider selection for renderer views: ReforgedBridge ("Eigene API") according to
 * `config.api.mode` (`bridge` or `off`).
 */
export function useLiveProvider(): LiveProviderView {
  const bridge = useAppStore((s) => s.bridge);
  const mode = useAppStore((s) => s.config?.api.mode ?? 'bridge');
  const bridgeEnabled = useAppStore((s) => s.config?.api.bridge.enabled ?? true);

  return useMemo(() => {
    const sel = selectLiveProvider(mode, bridge?.status.state, bridgeEnabled);
    const snapshot = sel.provider === 'bridge' ? bridge : null;
    return { ...sel, bridge, snapshot };
  }, [bridge, mode, bridgeEnabled]);
}
