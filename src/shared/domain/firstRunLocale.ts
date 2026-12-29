import type { Locale } from '../contracts';

/** Env override for the first-run UI locale (`de` / `en`, case-insensitive; invalid ignored). */
export const UI_LOCALE_ENV = 'GW_REFORGED_UI_LOCALE';

/** Parse the test/E2E locale override; returns null for missing or invalid values. */
export function parseUiLocaleOverride(raw: string | undefined): Locale | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  if (value === 'de' || value === 'en') return value;
  return null;
}

/**
 * Locale for a brand-new profile (no config.json yet):
 * 1. `GW_REFORGED_UI_LOCALE` override when valid (`de`/`en`),
 * 2. `'de'` when the OS display language starts with `de` (de-DE, de-AT, de-CH, …),
 * 3. `'en'` otherwise,
 * 4. `'de'` fallback when detection is unavailable/empty/throws.
 *
 * Existing configs never pass through here; their stored `locale` is kept unchanged.
 */
export function resolveFirstRunLocale(
  systemLocale: string | undefined | null,
  env: Record<string, string | undefined> = {},
): Locale {
  const override = parseUiLocaleOverride(env?.[UI_LOCALE_ENV]);
  if (override) return override;
  try {
    const normalized = typeof systemLocale === 'string' ? systemLocale.trim().toLowerCase() : '';
    if (normalized.length === 0) return 'de';
    return normalized.startsWith('de') ? 'de' : 'en';
  } catch {
    return 'de';
  }
}
