import type { HudBounds } from '../contracts';

/** Focus-HUD option limits (shared by config validation, the HUD controller and geometry). */
export const HUD_MIN_OPACITY = 0.3;
export const HUD_MAX_OPACITY = 1.0;
export const HUD_DEFAULT_OPACITY = 1.0;
export const HUD_DEFAULT_WIDTH = 420;
export const HUD_DEFAULT_HEIGHT = 200;
export const HUD_MIN_WIDTH = 240;
export const HUD_MIN_HEIGHT = 120;
export const HUD_MAX_WIDTH = 1600;
export const HUD_MAX_HEIGHT = 1200;
/** Minimum overlap (DIP) with a display work area for saved bounds to count as visible. */
export const HUD_MIN_VISIBLE_WIDTH = 48;
export const HUD_MIN_VISIBLE_HEIGHT = 32;

export interface DisplayWorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Clamp opacity to 0.3–1.0 and round to two decimals; non-finite input falls back to 1.0. */
export function clampHudOpacity(value: unknown, fallback = HUD_DEFAULT_OPACITY): number {
  const n = isFiniteNumber(value) ? value : fallback;
  const clamped = Math.min(HUD_MAX_OPACITY, Math.max(HUD_MIN_OPACITY, n));
  return Math.round(clamped * 100) / 100;
}

/** True when `raw` looks like a bounds object with finite numeric fields. */
export function isHudBoundsLike(raw: unknown): raw is HudBounds {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  return isFiniteNumber(r.x) && isFiniteNumber(r.y) && isFiniteNumber(r.width) && isFiniteNumber(r.height);
}

/**
 * Normalize bounds: integer coordinates, width/height clamped to the supported HUD range
 * (240×120 … 1600×1200). Returns null for invalid input.
 */
export function normalizeHudBounds(raw: unknown): HudBounds | null {
  if (!isHudBoundsLike(raw)) return null;
  return {
    x: Math.round(raw.x),
    y: Math.round(raw.y),
    width: Math.min(HUD_MAX_WIDTH, Math.max(HUD_MIN_WIDTH, Math.round(raw.width))),
    height: Math.min(HUD_MAX_HEIGHT, Math.max(HUD_MIN_HEIGHT, Math.round(raw.height))),
  };
}

function intersectionSize(a: HudBounds, b: DisplayWorkArea): { width: number; height: number } {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return { width: Math.max(0, width), height: Math.max(0, height) };
}

/** True when at least 48×32 DIP of `bounds` lies inside any connected display work area. */
export function isHudBoundsVisibleOnDisplays(
  bounds: HudBounds | null | undefined,
  displays: readonly DisplayWorkArea[],
): boolean {
  if (!bounds || displays.length === 0) return false;
  for (const display of displays) {
    const overlap = intersectionSize(bounds, display);
    const needWidth = Math.min(HUD_MIN_VISIBLE_WIDTH, display.width);
    const needHeight = Math.min(HUD_MIN_VISIBLE_HEIGHT, display.height);
    if (overlap.width >= needWidth && overlap.height >= needHeight) return true;
  }
  return false;
}

/**
 * Clamp `bounds` so it lies fully inside `area`. The size is first limited to the work area
 * (never larger than the display and never below the HUD minimum unless the display is smaller).
 */
export function clampHudBoundsToArea(bounds: HudBounds, area: DisplayWorkArea): HudBounds {
  const maxWidth = Math.max(1, Math.floor(area.width));
  const maxHeight = Math.max(1, Math.floor(area.height));
  const width = Math.min(maxWidth, Math.max(Math.min(HUD_MIN_WIDTH, maxWidth), Math.round(bounds.width)));
  const height = Math.min(maxHeight, Math.max(Math.min(HUD_MIN_HEIGHT, maxHeight), Math.round(bounds.height)));
  const minX = Math.round(area.x);
  const minY = Math.round(area.y);
  const maxX = Math.round(area.x + area.width - width);
  const maxY = Math.round(area.y + area.height - height);
  const x = Math.min(Math.max(Math.round(bounds.x), minX), Math.max(minX, maxX));
  const y = Math.min(Math.max(Math.round(bounds.y), minY), Math.max(minY, maxY));
  return { x, y, width, height };
}

/** Default bounds: centered on the primary display work area. */
export function defaultHudBounds(primary: DisplayWorkArea): HudBounds {
  const width = Math.min(Math.max(1, Math.floor(primary.width)), HUD_DEFAULT_WIDTH);
  const height = Math.min(Math.max(1, Math.floor(primary.height)), HUD_DEFAULT_HEIGHT);
  return {
    x: Math.round(primary.x + (primary.width - width) / 2),
    y: Math.round(primary.y + (primary.height - height) / 2),
    width,
    height,
  };
}

function squaredDistanceToArea(bounds: HudBounds, area: DisplayWorkArea): number {
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  const nearestX = Math.min(Math.max(cx, area.x), area.x + area.width);
  const nearestY = Math.min(Math.max(cy, area.y), area.y + area.height);
  return (cx - nearestX) ** 2 + (cy - nearestY) ** 2;
}

/**
 * Resolve the rectangle used when opening the HUD or after a display change:
 * - no/invalid saved bounds → centered on the primary display;
 * - saved bounds still meaningfully visible on a connected display → clamped fully into the
 *   display with the largest overlap (never off-screen);
 * - saved bounds no longer visible (monitor unplugged / layout changed) → moved to the nearest
 *   connected display (ties prefer primary) and clamped inside its work area.
 */
export function resolveHudBoundsOnDisplays(
  saved: HudBounds | null | undefined,
  displays: readonly DisplayWorkArea[],
  primary: DisplayWorkArea,
): HudBounds {
  const validDisplays = displays.filter(
    (d) => d && isFiniteNumber(d.x) && isFiniteNumber(d.y) && d.width > 0 && d.height > 0,
  );
  const primaryArea =
    primary && primary.width > 0 && primary.height > 0 ? primary : validDisplays[0];
  if (!primaryArea) return defaultHudBounds({ x: 0, y: 0, width: 1920, height: 1080 });
  if (validDisplays.length === 0) return defaultHudBounds(primaryArea);

  const normalized = normalizeHudBounds(saved);
  if (!normalized) return defaultHudBounds(primaryArea);

  let bestArea: DisplayWorkArea | null = null;
  let bestOverlapArea = 0;
  for (const display of validDisplays) {
    const overlap = intersectionSize(normalized, display);
    const area = overlap.width * overlap.height;
    if (area > bestOverlapArea) {
      bestOverlapArea = area;
      bestArea = display;
    }
  }
  if (bestArea && bestOverlapArea > 0 && isHudBoundsVisibleOnDisplays(normalized, [bestArea])) {
    return clampHudBoundsToArea(normalized, bestArea);
  }

  // Not meaningfully visible anywhere: pick the nearest display (ties → primary).
  let target: DisplayWorkArea = validDisplays.includes(primaryArea) ? primaryArea : validDisplays[0];
  let bestDistance = squaredDistanceToArea(normalized, target);
  for (const display of validDisplays) {
    const distance = squaredDistanceToArea(normalized, display);
    if (distance < bestDistance) {
      bestDistance = distance;
      target = display;
    }
  }
  return clampHudBoundsToArea(normalized, target);
}
