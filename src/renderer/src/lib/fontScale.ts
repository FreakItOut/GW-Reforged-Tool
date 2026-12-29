/**
 * UI font scaling (Backend Batch 2 / Addendum F.4): `config.theme.fontScale` is a number 0.85–1.3
 * (default 1.0, rounded to 2 decimals). The renderer applies it globally through Chromium's CSS
 * `zoom` on the document root, driven by the `--font-scale` custom property and the
 * `data-font-scale` attribute (see `styles/base.css`). At the default 1.0 no zoom rule matches, so
 * default rendering (screenshots, layouts at 1440×900 / 1280×800) stays untouched.
 *
 * Using CSS `zoom` (instead of only raising `html { font-size }`) scales the whole interface –
 * typography, spacing, fixed-size grids and virtualized row heights – consistently, while keeping
 * px-based styles intact. In Chromium the root-element zoom also adjusts the effective viewport so
 * `100vh`/`100%` layouts still fill the window.
 */
export const FONT_SCALE_MIN = 0.85;
export const FONT_SCALE_MAX = 1.3;
export const FONT_SCALE_DEFAULT = 1;

/** Selectable presets (Settings → Darstellung → Schriftgröße). */
export const FONT_SCALE_VALUES = [0.85, 1, 1.15, 1.3] as const;

/** Mirrors backend `clampFontScale`: clamp to 0.85–1.3, round to 2 decimals, invalid → 1.0. */
export function normalizeFontScale(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return FONT_SCALE_DEFAULT;
  return Math.round(Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, n)) * 100) / 100;
}

/**
 * Writes the scale to the root element (`data-font-scale` + `--font-scale`). Default 1.0 is written
 * as values but matches no zoom CSS rule (`:root[data-font-scale]:not([data-font-scale='1'])`), so
 * the default rendering path is unchanged. Returns the normalized scale that was applied.
 */
export function applyFontScale(raw: unknown, root: HTMLElement = document.documentElement): number {
  const scale = normalizeFontScale(raw);
  root.dataset.fontScale = String(scale);
  root.style.setProperty('--font-scale', String(scale));
  return scale;
}
