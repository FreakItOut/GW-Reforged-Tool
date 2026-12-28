/**
 * Small pure helpers shared between main, preload types and renderer.
 */

/** Clamp a number into [min, max]. Non-finite values fall back to `min`. */
export function clamp(value: number, min: number, max: number): number {
  if (typeof value !== 'number' || Number.isNaN(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** Clamp an integer into [min, max]; non-finite values fall back to `min`. */
export function clampInt(value: unknown, min: number, max: number, fallback?: number): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback !== undefined ? clampInt(fallback, min, max, min) : min;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** True for plain objects (not arrays, not null). */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Safe, human-readable message for an unknown thrown value. */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

/** Normalise a single-line string (collapse whitespace) and trim it. */
export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}
