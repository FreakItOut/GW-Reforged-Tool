/** Font scaling limits for `theme.fontScale` (renderer applies it to the root font size). */
export const FONT_SCALE_MIN = 0.85;
export const FONT_SCALE_MAX = 1.3;
export const FONT_SCALE_DEFAULT = 1.0;

/** Clamp a font scale to 0.85–1.3 and round to two decimals; non-finite input → 1.0. */
export function clampFontScale(value: unknown, fallback: number = FONT_SCALE_DEFAULT): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  const clamped = Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, n));
  return Math.round(clamped * 100) / 100;
}
