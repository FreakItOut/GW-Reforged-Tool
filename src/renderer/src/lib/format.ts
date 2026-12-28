import type { Locale } from '@shared/contracts';

export function intlLocale(locale: Locale): string {
  return locale === 'de' ? 'de-DE' : 'en-US';
}

function toDate(value: string | number | Date | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatDate(
  value: string | number | Date | null | undefined,
  locale: Locale,
  opts: Intl.DateTimeFormatOptions = { day: '2-digit', month: 'short', year: 'numeric' },
): string {
  const d = toDate(value);
  if (!d) return '–';
  return new Intl.DateTimeFormat(intlLocale(locale), opts).format(d);
}

export function formatDateTime(
  value: string | number | Date | null | undefined,
  locale: Locale,
  opts: Intl.DateTimeFormatOptions = { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' },
): string {
  const d = toDate(value);
  if (!d) return '–';
  return new Intl.DateTimeFormat(intlLocale(locale), opts).format(d);
}

export function formatTime(
  value: string | number | Date | null | undefined,
  locale: Locale,
  withSeconds = false,
): string {
  const d = toDate(value);
  if (!d) return '–';
  return new Intl.DateTimeFormat(intlLocale(locale), {
    hour: '2-digit',
    minute: '2-digit',
    ...(withSeconds ? { second: '2-digit' } : {}),
  }).format(d);
}

export function formatMonthShort(value: string | number | Date, locale: Locale): string {
  const d = toDate(value);
  if (!d) return '–';
  return new Intl.DateTimeFormat(intlLocale(locale), { month: 'short' }).format(d).replace('.', '');
}

export function formatMonthLong(value: string | number | Date, locale: Locale): string {
  const d = toDate(value);
  if (!d) return '–';
  return new Intl.DateTimeFormat(intlLocale(locale), { month: 'long' }).format(d);
}

export function formatWeekday(value: string | number | Date, locale: Locale): string {
  const d = toDate(value);
  if (!d) return '–';
  return new Intl.DateTimeFormat(intlLocale(locale), { weekday: 'short' }).format(d).replace('.', '');
}

export function formatWeekdayLong(value: string | number | Date, locale: Locale): string {
  const d = toDate(value);
  if (!d) return '–';
  return new Intl.DateTimeFormat(intlLocale(locale), { weekday: 'long' }).format(d);
}

export function formatNumber(value: number, locale: Locale, opts: Intl.NumberFormatOptions = {}): string {
  if (!Number.isFinite(value)) return '–';
  return new Intl.NumberFormat(intlLocale(locale), opts).format(value);
}

/**
 * Whole-number formatting for live stats (HP, energy, XP) that may arrive as floats from the APIs:
 * rounds to an integer and applies locale grouping ("482", "1.234").
 */
export function formatWhole(value: number | null | undefined, locale: Locale): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '–';
  return formatNumber(Math.round(value), locale);
}

export function formatPercent(value: number, locale: Locale, fractionDigits = 0): string {
  if (!Number.isFinite(value)) return '–';
  return new Intl.NumberFormat(intlLocale(locale), {
    style: 'percent',
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(Math.max(0, Math.min(1, value)));
}

/** Human readable duration: "1 Std. 24 Min.", "12 Min.", "< 1 Min.", "3 Tage 4 Std." */
export function formatDuration(totalSeconds: number, locale: Locale): string {
  const de = locale === 'de';
  const s = Math.max(0, Math.round(totalSeconds));
  if (s < 60) return de ? '< 1 Min.' : '< 1 min';
  const totalMin = Math.floor(s / 60);
  if (totalMin < 60) return `${totalMin} ${de ? 'Min.' : 'min'}`;
  const totalHours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  if (totalHours < 24) {
    const h = `${totalHours} ${de ? 'Std.' : 'hr'}`;
    return remMin > 0 ? `${h} ${remMin} ${de ? 'Min.' : 'min'}` : h;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  const d = de ? `${days} ${days === 1 ? 'Tag' : 'Tage'}` : `${days} ${days === 1 ? 'day' : 'days'}`;
  if (remHours === 0) return d;
  return `${d} ${remHours} ${de ? 'Std.' : 'hr'}`;
}

/** Compact durations for dense lists: "2 Std. 14 Min." / "48 Min." / "3 Tage 4 Std." */
export function formatSessionDuration(totalSeconds: number, locale: Locale): string {
  return formatDuration(totalSeconds, locale);
}

/** Playtime with a proper zero value ("0 Min." instead of "< 1 Min."). */
export function formatPlaytime(totalSeconds: number, locale: Locale): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return locale === 'de' ? '0 Min.' : '0 min';
  return formatDuration(totalSeconds, locale);
}

/** Monospace session clock: "01:24:07" (hours may exceed 99) */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(sec)}`;
}

export function formatBytes(bytes: number | null | undefined, locale: Locale): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '–';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  const digits = i === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${new Intl.NumberFormat(intlLocale(locale), { maximumFractionDigits: digits }).format(value)} ${units[i]}`;
}

/** Relative time: "gerade eben", "vor 3 Min.", "vor 2 Std.", "vor 3 Tagen" (and EN mirror). */
export function formatRelativeTime(
  value: string | number | Date | null | undefined,
  locale: Locale,
  nowMs: number = Date.now(),
): string {
  const d = toDate(value);
  if (!d) return '–';
  const de = locale === 'de';
  const diff = Math.round((nowMs - d.getTime()) / 1000); // positive = past
  const abs = Math.abs(diff);
  const future = diff < 0;
  if (abs < 45) return de ? 'gerade eben' : 'just now';
  if (abs < 3600) {
    const m = Math.max(1, Math.floor(abs / 60));
    if (future) return de ? `in ${m} Min.` : `in ${m} min`;
    return de ? `vor ${m} Min.` : `${m} min ago`;
  }
  if (abs < 86400) {
    const h = Math.floor(abs / 3600);
    if (future) return de ? `in ${h} Std.` : `in ${h} hr`;
    return de ? `vor ${h} Std.` : `${h} hr ago`;
  }
  if (abs < 86400 * 7) {
    const days = Math.floor(abs / 86400);
    if (future) return de ? `in ${days} ${days === 1 ? 'Tag' : 'Tagen'}` : `in ${days} ${days === 1 ? 'day' : 'days'}`;
    return de ? `vor ${days} ${days === 1 ? 'Tag' : 'Tagen'}` : `${days} ${days === 1 ? 'day' : 'days'} ago`;
  }
  return formatDate(d, locale);
}

/** Short date-time for logs and titles: "24.12., 14:05" */
export function formatShortStamp(value: string | number | Date | null | undefined, locale: Locale): string {
  return formatDateTime(value, locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/** Local calendar day key (YYYY-MM-DD) for grouping by day. */
export function dayKey(value: string | number | Date): string {
  const d = toDate(value);
  if (!d) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function startOfDay(value: string | number | Date): Date {
  const d = toDate(value) ?? new Date();
  const c = new Date(d);
  c.setHours(0, 0, 0, 0);
  return c;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function truncateMiddle(text: string, max = 48): string {
  if (text.length <= max) return text;
  const head = Math.ceil((max - 1) / 2);
  const tail = Math.floor((max - 1) / 2);
  return `${text.slice(0, head)}…${text.slice(-tail)}`;
}

/** Mask an email for display: "mi***@example.com" */
export function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  if (!domain) return email;
  if (user.length <= 2) return `${user[0] ?? ''}***@${domain}`;
  return `${user.slice(0, 2)}***@${domain}`;
}
