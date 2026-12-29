import type { GameState } from '@shared/contracts';

/**
 * Shape cue for status dots. Every status is conveyed by color AND a distinct silhouette so it is
 * readable without color perception (WCAG 1.4.1 "Use of Color"):
 *   online   = filled circle with check mark
 *   activity = hollow ring (starting / stopping / scanning / connecting)
 *   warning  = triangle with exclamation mark
 *   error    = octagon with cross
 *   idle     = hollow circle
 *   accent   = filled dot with glow (decorative)
 */
export type StatusShape = 'online' | 'activity' | 'warning' | 'error' | 'idle' | 'accent';

/** Game launcher state → status shape. */
export function gameStatusShape(state: GameState): StatusShape {
  if (state === 'running') return 'online';
  if (state === 'starting' || state === 'stopping') return 'activity';
  return 'idle';
}

/** Trade channel aggregate → status shape. */
export type TradeStatusKind = 'disabled' | 'connected' | 'partial' | 'connecting' | 'error';
export function tradeStatusShape(kind: TradeStatusKind): StatusShape {
  switch (kind) {
    case 'connected':
      return 'online';
    case 'partial':
      return 'warning';
    case 'connecting':
      return 'activity';
    case 'error':
      return 'error';
    default:
      return 'idle';
  }
}

/** Own API (ReforgedBridge) aggregate → status shape. */
export type ApiStatusKind = 'online' | 'disabled' | 'scanning' | 'error' | 'offline';
export function apiStatusShape(kind: ApiStatusKind): StatusShape {
  switch (kind) {
    case 'online':
      return 'online';
    case 'scanning':
      return 'activity';
    case 'error':
      return 'error';
    default:
      return 'idle';
  }
}
