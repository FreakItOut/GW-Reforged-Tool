import type { GameState } from '../contracts';

/**
 * True only when an *owned* launch enters the running state: `starting` → `running` while the
 * option is enabled. Owned launches (including crash auto-restarts) always pass through
 * `starting`; externally adopted or reconciled (resumed) sessions go `stopped` → `running` and
 * never minimize the app window.
 */
export function shouldAutoMinimize(
  prevState: GameState | null | undefined,
  nextState: GameState | null | undefined,
  enabled: boolean,
): boolean {
  return enabled === true && prevState === 'starting' && nextState === 'running';
}
