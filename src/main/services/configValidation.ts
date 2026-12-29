import type {
  AccentId,
  ApiMode,
  AppConfig,
  ArgsPreset,
  Density,
  HudBounds,
  Locale,
  ThemeMode,
  TradeAlert,
  TradeChannel,
  TradeDirection,
  TradeQuoteAlert,
  TradeQuoteAlertDirection,
  ViewId,
} from '@shared/contracts';
import { clampHudOpacity, isHudBoundsLike, normalizeHudBounds } from '@shared/domain/hudGeometry';
import { clampFontScale, FONT_SCALE_DEFAULT, FONT_SCALE_MAX, FONT_SCALE_MIN } from '@shared/domain/theme';
import { isPlainObject } from '@shared/domain/util';

export { clampFontScale, FONT_SCALE_DEFAULT, FONT_SCALE_MAX, FONT_SCALE_MIN };

export const CONFIG_VERSION = 1;

export const VIEW_IDS: readonly ViewId[] = Object.freeze([
  'dashboard',
  'game',
  'mods',
  'trade',
  'events',
  'builds',
  'live',
  'wiki',
  'settings',
]);

export const LOCALE_VALUES: readonly Locale[] = ['de', 'en'];
export const THEME_MODE_VALUES: readonly ThemeMode[] = ['dark', 'light', 'system'];
export const ACCENT_VALUES: readonly AccentId[] = ['gold', 'violet', 'crimson', 'jade', 'azure'];
export const DENSITY_VALUES: readonly Density[] = ['comfortable', 'compact'];
export const TRADE_CHANNEL_VALUES: readonly TradeChannel[] = ['kamadan', 'ascalon'];
export const TRADE_DIRECTION_VALUES: readonly TradeDirection[] = ['any', 'wts', 'wtb'];
export const ALERT_MODE_VALUES: readonly ('contains' | 'regex')[] = ['contains', 'regex'];
export const API_MODE_VALUES: readonly ApiMode[] = ['bridge', 'off'];

/**
 * Old configuration identifiers that are still recognised on load/import so existing files and
 * backups migrate cleanly. They are never written back to disk.
 */
const LEGACY_SERVICE_KEY = 'day' + 'break';
const LEGACY_AUTO_MODE = 'auto';

export const CONFIG_LIMITS = Object.freeze({
  maxAutoRestarts: { min: 0, max: 5 },
  historyLimit: { min: 500, max: 20000 },
  traderRefreshSeconds: { min: 10, max: 3600 },
  pollIntervalMs: { min: 1000, max: 10000 },
  notifyMinutesBefore: { min: 0, max: 1440 },
  bridgeEntityRange: { min: 200, max: 5000 },
  bridgeMaxEntities: { min: 10, max: 500 },
  alerts: 100,
  presets: 50,
  quoteWatchlist: 500,
  quoteAlerts: 100,
  alertPattern: 200,
  alertName: 60,
  presetName: 40,
  savedCharacterNames: 20,
});

export const SAVED_CHARACTER_NAME_MAX_LENGTH = 32;
export const QUOTE_ALERT_KEY_MAX_LENGTH = 64;
export const QUOTE_ALERT_ID_MAX_LENGTH = 64;
export const QUOTE_ALERT_NAME_MAX_LENGTH = 80;
export const QUOTE_ALERT_PRICE_MIN = 0;
export const QUOTE_ALERT_PRICE_MAX = 1_000_000_000;

const QUIET_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const UPDATE_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function isValidUpdateFeedUrl(url: string): boolean {
  if (url.length === 0) return true;
  if (url.length > 500) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Fresh default configuration (IPC contract §1). */
export function createDefaultConfig(): AppConfig {
  return {
    version: CONFIG_VERSION,
    locale: 'de',
    theme: { mode: 'dark', accent: 'gold', density: 'comfortable', fontScale: FONT_SCALE_DEFAULT },
    notifications: {
      desktop: true,
      sound: true,
      quietHoursEnabled: false,
      quietFrom: '22:00',
      quietTo: '08:00',
    },
    discord: { enabled: false, hasWebhook: false },
    game: {
      executablePath: '',
      extraArgs: '',
      presets: [],
      activePresetId: null,
      autoLogin: false,
      email: '',
      characterName: '',
      autoRestartOnCrash: true,
      maxAutoRestarts: 2,
      detectPatches: true,
      autoEnterCharacter: false,
      savedCharacterNames: [],
    },
    trade: {
      autoConnect: true,
      kamadan: true,
      ascalon: true,
      historyLimit: 5000,
      traderRefreshSeconds: 30,
      alerts: [],
      quoteWatchlist: [],
      quoteAlerts: [],
    },
    events: { enabled: true, notifyOnStart: true, notifyMinutesBefore: 15 },
    api: {
      mode: 'bridge',
      bridge: {
        enabled: true,
        injectOnLaunch: true,
        pollIntervalMs: 1000,
        entityRange: 1500,
        maxEntities: 200,
      },
    },
    update: { autoCheck: true, feedUrl: '', repo: 'FreakItOut/GW-Reforged-Tool', installOnQuit: false },
    window: {
      sidebarCollapsed: false,
      onboardingDone: false,
      lastView: 'dashboard',
      hudOpen: false,
      autoMinimizeOnGameStart: false,
      hudOpacity: 1,
      hudClickThrough: false,
      hudBounds: null,
    },
  };
}

export function cloneConfig(config: AppConfig): AppConfig {
  return JSON.parse(JSON.stringify(config)) as AppConfig;
}

// ─────────────────────────────────────────────────────────────────────────────
// Alert & preset validation
// ─────────────────────────────────────────────────────────────────────────────

function isValidRegex(pattern: string, caseSensitive: boolean): boolean {
  try {
    // eslint-disable-next-line no-new
    new RegExp(pattern, caseSensitive ? '' : 'i');
    return true;
  } catch {
    return false;
  }
}

/** Validate one alert from untrusted input. Throws Error with a field-specific message (no prefix). */
function validateAlert(input: unknown, path: string): TradeAlert {
  if (!isPlainObject(input)) throw new Error(`${path} must be an object`);
  const id = input.id;
  if (typeof id !== 'string' || id.trim().length === 0 || id.length > 100) {
    throw new Error(`${path}.id must be a non-empty string`);
  }
  if (typeof input.name !== 'string') throw new Error(`${path}.name must be a string`);
  const name = input.name.trim();
  if (name.length < 1 || name.length > CONFIG_LIMITS.alertName) {
    throw new Error(`${path}.name must be between 1 and ${CONFIG_LIMITS.alertName} characters`);
  }
  if (typeof input.enabled !== 'boolean') throw new Error(`${path}.enabled must be a boolean`);
  if (!Array.isArray(input.channels)) throw new Error(`${path}.channels must be an array`);
  const channels: TradeChannel[] = [];
  for (const channel of input.channels) {
    if (typeof channel !== 'string' || !(TRADE_CHANNEL_VALUES as readonly string[]).includes(channel)) {
      throw new Error(`${path}.channels contains an invalid channel`);
    }
    if (!channels.includes(channel as TradeChannel)) channels.push(channel as TradeChannel);
  }
  if (typeof input.direction !== 'string' || !(TRADE_DIRECTION_VALUES as readonly string[]).includes(input.direction)) {
    throw new Error(`${path}.direction must be one of any, wts, wtb`);
  }
  if (typeof input.mode !== 'string' || !(ALERT_MODE_VALUES as readonly string[]).includes(input.mode)) {
    throw new Error(`${path}.mode must be one of contains, regex`);
  }
  if (typeof input.pattern !== 'string') throw new Error(`${path}.pattern must be a string`);
  const pattern = input.pattern.trim();
  if (pattern.length < 1 || pattern.length > CONFIG_LIMITS.alertPattern) {
    throw new Error(`${path}.pattern must be between 1 and ${CONFIG_LIMITS.alertPattern} characters`);
  }
  if (typeof input.caseSensitive !== 'boolean') throw new Error(`${path}.caseSensitive must be a boolean`);
  const caseSensitive = input.caseSensitive;
  if (input.mode === 'regex' && !isValidRegex(pattern, caseSensitive)) {
    throw new Error(`${path}.pattern is not a valid regular expression`);
  }
  if (!isPlainObject(input.actions)) throw new Error(`${path}.actions must be an object`);
  const rawActions = input.actions;
  const readAction = (key: 'desktop' | 'sound' | 'discord'): boolean => {
    const v = rawActions[key];
    if (v === undefined) return false;
    if (typeof v !== 'boolean') throw new Error(`${path}.actions.${key} must be a boolean`);
    return v;
  };
  const actions = { desktop: readAction('desktop'), sound: readAction('sound'), discord: readAction('discord') };
  let createdAt: string;
  if (input.createdAt === undefined) createdAt = new Date().toISOString();
  else if (typeof input.createdAt === 'string' && input.createdAt.length > 0 && input.createdAt.length <= 40) createdAt = input.createdAt;
  else throw new Error(`${path}.createdAt must be an ISO timestamp string`);

  return {
    id,
    name,
    enabled: input.enabled,
    channels,
    direction: input.direction as TradeDirection,
    mode: input.mode as 'contains' | 'regex',
    pattern,
    caseSensitive,
    actions,
    createdAt,
  };
}

function validatePreset(input: unknown, path: string): ArgsPreset {
  if (!isPlainObject(input)) throw new Error(`${path} must be an object`);
  if (typeof input.id !== 'string' || input.id.trim().length === 0 || input.id.length > 100) {
    throw new Error(`${path}.id must be a non-empty string`);
  }
  if (typeof input.name !== 'string') throw new Error(`${path}.name must be a string`);
  const name = input.name.trim();
  if (name.length < 1 || name.length > CONFIG_LIMITS.presetName) {
    throw new Error(`${path}.name must be between 1 and ${CONFIG_LIMITS.presetName} characters`);
  }
  if (typeof input.args !== 'string') throw new Error(`${path}.args must be a string`);
  if (input.args.length > 4000) throw new Error(`${path}.args must be at most 4000 characters`);
  return { id: input.id, name, args: input.args };
}

/** Quote keys use the same rules as the quote watchlist: trimmed, 1..64 chars. */
function isValidQuoteKey(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= QUOTE_ALERT_KEY_MAX_LENGTH;
}

function readAlertActions(input: unknown, path: string): { desktop: boolean; sound: boolean; discord: boolean } {
  if (!isPlainObject(input)) throw new Error(`${path}.actions must be an object`);
  const read = (key: 'desktop' | 'sound' | 'discord'): boolean => {
    const v = input[key];
    if (v === undefined) return false;
    if (typeof v !== 'boolean') throw new Error(`${path}.actions.${key} must be a boolean`);
    return v;
  };
  return { desktop: read('desktop'), sound: read('sound'), discord: read('discord') };
}

function readCreatedAt(input: unknown, path: string): string {
  if (input === undefined) return new Date().toISOString();
  if (typeof input === 'string' && input.length > 0 && input.length <= 40) return input;
  throw new Error(`${path}.createdAt must be an ISO timestamp string`);
}

/** Validate one quote alert from untrusted input. Throws Error with a field-specific message. */
function validateQuoteAlert(input: unknown, path: string): TradeQuoteAlert {
  if (!isPlainObject(input)) throw new Error(`${path} must be an object`);
  if (typeof input.id !== 'string' || input.id.trim().length === 0 || input.id.length > QUOTE_ALERT_ID_MAX_LENGTH) {
    throw new Error(`${path}.id must be a non-empty string of at most ${QUOTE_ALERT_ID_MAX_LENGTH} characters`);
  }
  if (!isValidQuoteKey(input.key)) {
    throw new Error(`${path}.key must be a non-empty string of at most ${QUOTE_ALERT_KEY_MAX_LENGTH} characters`);
  }
  if (typeof input.name !== 'string') throw new Error(`${path}.name must be a string`);
  const name = input.name.trim();
  if (name.length > QUOTE_ALERT_NAME_MAX_LENGTH) {
    throw new Error(`${path}.name must be at most ${QUOTE_ALERT_NAME_MAX_LENGTH} characters`);
  }
  if (typeof input.enabled !== 'boolean') throw new Error(`${path}.enabled must be a boolean`);
  const direction = input.direction;
  if (direction !== 'above' && direction !== 'below') {
    throw new Error(`${path}.direction must be one of above, below`);
  }
  if (typeof input.price !== 'number' || !Number.isFinite(input.price)) {
    throw new Error(`${path}.price must be a finite number`);
  }
  if (input.price <= QUOTE_ALERT_PRICE_MIN || input.price > QUOTE_ALERT_PRICE_MAX) {
    throw new Error(`${path}.price must be greater than 0 and at most ${QUOTE_ALERT_PRICE_MAX}`);
  }
  const actions = readAlertActions(input.actions, path);
  return {
    id: input.id,
    key: input.key.trim(),
    name,
    enabled: input.enabled,
    direction: direction as TradeQuoteAlertDirection,
    price: input.price,
    actions,
    createdAt: readCreatedAt(input.createdAt, path),
  };
}

/** Strict validation for `game.savedCharacterNames` (config:update). Trims and dedupes case-insensitively. */
function validateSavedCharacterNames(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) invalid(`${path} must be an array`);
  if (value.length > CONFIG_LIMITS.savedCharacterNames) {
    invalid(`${path} must contain at most ${CONFIG_LIMITS.savedCharacterNames} entries`);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  value.forEach((raw, i) => {
    if (typeof raw !== 'string') invalid(`${path}[${i}] must be a string`);
    const name = raw.trim();
    if (name.length < 1) invalid(`${path}[${i}] must not be empty`);
    if (name.length > SAVED_CHARACTER_NAME_MAX_LENGTH) {
      invalid(`${path}[${i}] must be at most ${SAVED_CHARACTER_NAME_MAX_LENGTH} characters`);
    }
    if (CONTROL_CHAR_RE.test(name)) invalid(`${path}[${i}] must not contain control characters`);
    const key = name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(name);
    }
  });
  return out;
}

/** Lenient `savedCharacterNames`: invalid entries are dropped, duplicates removed, capped at 20. */
function normalizeSavedCharacterNames(value: unknown, path: string, warnings: string[]): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    warnings.push(`${path}: expected array`);
    return [];
  }
  if (value.length > CONFIG_LIMITS.savedCharacterNames) {
    warnings.push(`${path}: too many entries, truncated`);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (typeof raw !== 'string') continue;
    const name = raw.trim();
    if (name.length < 1 || name.length > SAVED_CHARACTER_NAME_MAX_LENGTH || CONTROL_CHAR_RE.test(name)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= CONFIG_LIMITS.savedCharacterNames) break;
  }
  return out;
}

/** Lenient `quoteAlerts`: invalid entries are skipped with a warning, duplicate ids dropped, capped at 100. */
function sanitizeQuoteAlerts(value: unknown, path: string, warnings: string[]): TradeQuoteAlert[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    warnings.push(`${path}: expected array`);
    return [];
  }
  if (value.length > CONFIG_LIMITS.quoteAlerts) {
    warnings.push(`${path}: too many entries, truncated`);
  }
  const out: TradeQuoteAlert[] = [];
  const seen = new Set<string>();
  const slice = value.slice(0, CONFIG_LIMITS.quoteAlerts + 20);
  for (let i = 0; i < slice.length && out.length < CONFIG_LIMITS.quoteAlerts; i++) {
    try {
      const alert = validateQuoteAlert(slice[i], `${path}[${i}]`);
      if (seen.has(alert.id)) {
        warnings.push(`${path}[${i}].id: duplicate id`);
        continue;
      }
      seen.add(alert.id);
      out.push(alert);
    } catch (err) {
      warnings.push(err instanceof Error ? err.message : `${path}[${i}]: invalid`);
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Lenient sanitizer (disk load, backup import, migrations)
// ─────────────────────────────────────────────────────────────────────────────

export interface SanitizeOptions {
  hasWebhook: boolean;
  /** Base values used as fallbacks (defaults for disk load). */
  base?: AppConfig;
}

function asRecord(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {};
}

/**
 * Tolerant configuration validation for files on disk / backups: invalid values fall back to the
 * base value (defaults) and are reported as warnings. Legacy keys and modes are migrated silently
 * (`migrated` is true when anything was rewritten so callers can persist the cleaned config).
 * Never throws.
 */
export function sanitizeConfig(
  raw: unknown,
  options: SanitizeOptions,
): { config: AppConfig; warnings: string[]; migrated: boolean } {
  const warnings: string[] = [];
  let migrated = false;
  const base = options.base ?? createDefaultConfig();
  const fallback = cloneConfig(base);
  fallback.version = CONFIG_VERSION;

  if (!isPlainObject(raw)) {
    if (raw !== undefined && raw !== null) warnings.push('config: root must be an object; using defaults');
    fallback.discord.hasWebhook = options.hasWebhook;
    return { config: fallback, warnings, migrated };
  }

  if (Object.prototype.hasOwnProperty.call(raw, LEGACY_SERVICE_KEY)) migrated = true;

  const bool = (value: unknown, fb: boolean, path: string): boolean => {
    if (value === undefined) return fb;
    if (typeof value === 'boolean') return value;
    warnings.push(`${path}: expected boolean`);
    return fb;
  };
  const str = (value: unknown, fb: string, path: string, maxLen = 4000): string => {
    if (value === undefined) return fb;
    if (typeof value !== 'string') {
      warnings.push(`${path}: expected string`);
      return fb;
    }
    if (value.length > maxLen) {
      warnings.push(`${path}: too long, truncated`);
      return value.slice(0, maxLen);
    }
    return value;
  };
  const enumVal = <T extends string>(value: unknown, allowed: readonly T[], fb: T, path: string): T => {
    if (value === undefined) return fb;
    if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T;
    warnings.push(`${path}: invalid value`);
    return fb;
  };
  const intClamped = (value: unknown, fb: number, min: number, max: number, path: string): number => {
    if (value === undefined) return fb;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      warnings.push(`${path}: expected number`);
      return fb;
    }
    return Math.min(max, Math.max(min, Math.round(value)));
  };

  const theme = asRecord(raw.theme);
  const themeBase = fallback.theme;
  const baseFontScale = typeof themeBase.fontScale === 'number' ? themeBase.fontScale : FONT_SCALE_DEFAULT;
  let fontScale = baseFontScale;
  if (theme.fontScale !== undefined) {
    if (typeof theme.fontScale === 'number' && Number.isFinite(theme.fontScale)) {
      fontScale = clampFontScale(theme.fontScale, baseFontScale);
    } else {
      warnings.push('theme.fontScale: expected number');
    }
  }
  const nextTheme = {
    mode: enumVal(theme.mode, THEME_MODE_VALUES, themeBase.mode, 'theme.mode'),
    accent: enumVal(theme.accent, ACCENT_VALUES, themeBase.accent, 'theme.accent'),
    density: enumVal(theme.density, DENSITY_VALUES, themeBase.density, 'theme.density'),
    fontScale,
  };

  const notifications = asRecord(raw.notifications);
  const nBase = fallback.notifications;
  const quietOr = (value: unknown, fb: string, path: string): string => {
    if (value === undefined) return fb;
    if (typeof value === 'string' && QUIET_TIME_RE.test(value)) return value;
    warnings.push(`${path}: expected HH:mm`);
    return fb;
  };
  const nextNotifications = {
    desktop: bool(notifications.desktop, nBase.desktop, 'notifications.desktop'),
    sound: bool(notifications.sound, nBase.sound, 'notifications.sound'),
    quietHoursEnabled: bool(notifications.quietHoursEnabled, nBase.quietHoursEnabled, 'notifications.quietHoursEnabled'),
    quietFrom: quietOr(notifications.quietFrom, nBase.quietFrom, 'notifications.quietFrom'),
    quietTo: quietOr(notifications.quietTo, nBase.quietTo, 'notifications.quietTo'),
  };

  const discord = asRecord(raw.discord);
  const nextDiscord = {
    enabled: bool(discord.enabled, fallback.discord.enabled, 'discord.enabled'),
    hasWebhook: options.hasWebhook,
  };

  // Game
  const game = asRecord(raw.game);
  const gBase = fallback.game;
  let presets = gBase.presets;
  if (game.presets !== undefined) {
    if (!Array.isArray(game.presets)) {
      warnings.push('game.presets: expected array');
    } else {
      const parsed: ArgsPreset[] = [];
      const seen = new Set<string>();
      const slice = game.presets.slice(0, CONFIG_LIMITS.presets + 20);
      if (game.presets.length > CONFIG_LIMITS.presets) warnings.push('game.presets: too many entries, truncated');
      for (let i = 0; i < slice.length && parsed.length < CONFIG_LIMITS.presets; i++) {
        try {
          const preset = validatePreset(slice[i], `game.presets[${i}]`);
          if (seen.has(preset.id)) {
            warnings.push(`game.presets[${i}].id: duplicate id`);
            continue;
          }
          seen.add(preset.id);
          parsed.push(preset);
        } catch (err) {
          warnings.push(err instanceof Error ? err.message : `game.presets[${i}]: invalid`);
        }
      }
      presets = parsed;
    }
  }
  let activePresetId: string | null = gBase.activePresetId;
  if (game.activePresetId !== undefined) {
    if (game.activePresetId === null) activePresetId = null;
    else if (typeof game.activePresetId === 'string') activePresetId = game.activePresetId;
    else warnings.push('game.activePresetId: expected string or null');
  }
  if (activePresetId !== null && !presets.some((p) => p.id === activePresetId)) activePresetId = null;
  const nextGame = {
    executablePath: str(game.executablePath, gBase.executablePath, 'game.executablePath', 1000).trim(),
    extraArgs: str(game.extraArgs, gBase.extraArgs, 'game.extraArgs', 4000),
    presets,
    activePresetId,
    autoLogin: bool(game.autoLogin, gBase.autoLogin, 'game.autoLogin'),
    email: str(game.email, gBase.email, 'game.email', 254).trim(),
    characterName: str(game.characterName, gBase.characterName, 'game.characterName', 60).trim(),
    autoRestartOnCrash: bool(game.autoRestartOnCrash, gBase.autoRestartOnCrash, 'game.autoRestartOnCrash'),
    maxAutoRestarts: intClamped(
      game.maxAutoRestarts,
      gBase.maxAutoRestarts,
      CONFIG_LIMITS.maxAutoRestarts.min,
      CONFIG_LIMITS.maxAutoRestarts.max,
      'game.maxAutoRestarts',
    ),
    detectPatches: bool(game.detectPatches, gBase.detectPatches, 'game.detectPatches'),
    autoEnterCharacter: bool(game.autoEnterCharacter, gBase.autoEnterCharacter, 'game.autoEnterCharacter'),
    savedCharacterNames: normalizeSavedCharacterNames(game.savedCharacterNames, 'game.savedCharacterNames', warnings),
  };

  // Trade
  const trade = asRecord(raw.trade);
  const tBase = fallback.trade;
  let alerts = tBase.alerts;
  if (trade.alerts !== undefined) {
    if (!Array.isArray(trade.alerts)) {
      warnings.push('trade.alerts: expected array');
    } else {
      const parsed: TradeAlert[] = [];
      const seen = new Set<string>();
      const slice = trade.alerts.slice(0, CONFIG_LIMITS.alerts + 20);
      if (trade.alerts.length > CONFIG_LIMITS.alerts) warnings.push('trade.alerts: too many entries, truncated');
      for (let i = 0; i < slice.length && parsed.length < CONFIG_LIMITS.alerts; i++) {
        try {
          const alert = validateAlert(slice[i], `trade.alerts[${i}]`);
          if (seen.has(alert.id)) {
            warnings.push(`trade.alerts[${i}].id: duplicate id`);
            continue;
          }
          seen.add(alert.id);
          parsed.push(alert);
        } catch (err) {
          warnings.push(err instanceof Error ? err.message : `trade.alerts[${i}]: invalid`);
        }
      }
      alerts = parsed;
    }
  }
  let quoteWatchlist = tBase.quoteWatchlist;
  if (trade.quoteWatchlist !== undefined) {
    if (!Array.isArray(trade.quoteWatchlist)) {
      warnings.push('trade.quoteWatchlist: expected array');
    } else {
      const seen = new Set<string>();
      const list: string[] = [];
      for (const entry of trade.quoteWatchlist) {
        if (typeof entry !== 'string') {
          warnings.push('trade.quoteWatchlist: expected string entries');
          continue;
        }
        const key = entry.trim();
        if (key.length === 0 || seen.has(key)) continue;
        seen.add(key);
        list.push(key);
      }
      if (list.length > CONFIG_LIMITS.quoteWatchlist) warnings.push('trade.quoteWatchlist: too many entries, truncated');
      quoteWatchlist = list.slice(0, CONFIG_LIMITS.quoteWatchlist);
    }
  }
  const quoteAlerts = sanitizeQuoteAlerts(trade.quoteAlerts, 'trade.quoteAlerts', warnings);
  const nextTrade = {
    autoConnect: bool(trade.autoConnect, tBase.autoConnect, 'trade.autoConnect'),
    kamadan: bool(trade.kamadan, tBase.kamadan, 'trade.kamadan'),
    ascalon: bool(trade.ascalon, tBase.ascalon, 'trade.ascalon'),
    historyLimit: intClamped(
      trade.historyLimit,
      tBase.historyLimit,
      CONFIG_LIMITS.historyLimit.min,
      CONFIG_LIMITS.historyLimit.max,
      'trade.historyLimit',
    ),
    traderRefreshSeconds: intClamped(
      trade.traderRefreshSeconds,
      tBase.traderRefreshSeconds,
      CONFIG_LIMITS.traderRefreshSeconds.min,
      CONFIG_LIMITS.traderRefreshSeconds.max,
      'trade.traderRefreshSeconds',
    ),
    alerts,
    quoteWatchlist,
    quoteAlerts,
  };

  // Events
  const events = asRecord(raw.events);
  const eBase = fallback.events;
  const nextEvents = {
    enabled: bool(events.enabled, eBase.enabled, 'events.enabled'),
    notifyOnStart: bool(events.notifyOnStart, eBase.notifyOnStart, 'events.notifyOnStart'),
    notifyMinutesBefore: intClamped(
      events.notifyMinutesBefore,
      eBase.notifyMinutesBefore,
      CONFIG_LIMITS.notifyMinutesBefore.min,
      CONFIG_LIMITS.notifyMinutesBefore.max,
      'events.notifyMinutesBefore',
    ),
  };

  // Own API / ReforgedBridge (Addendum B) — existing config files without `api` get defaults.
  // Legacy blocks from older configs are ignored silently (only `window.hudOpen` is migrated below).
  if (raw.api !== undefined && raw.api !== null && !isPlainObject(raw.api)) {
    warnings.push('api: expected object');
  }
  const api = asRecord(raw.api);
  if (api.bridge !== undefined && api.bridge !== null && !isPlainObject(api.bridge)) {
    warnings.push('api.bridge: expected object');
  }
  const apiBridge = asRecord(api.bridge);
  const aBase = fallback.api;
  const abBase = aBase.bridge;
  let apiMode: ApiMode;
  if (api.mode === undefined) {
    apiMode = aBase.mode;
  } else if (api.mode === 'bridge' || api.mode === 'off') {
    apiMode = api.mode;
  } else if (api.mode === LEGACY_AUTO_MODE) {
    apiMode = 'bridge';
    migrated = true;
  } else if (api.mode === LEGACY_SERVICE_KEY) {
    apiMode = 'off';
    migrated = true;
  } else {
    warnings.push('api.mode: invalid value');
    apiMode = 'bridge';
  }
  const nextApi = {
    mode: apiMode,
    bridge: {
      enabled: bool(apiBridge.enabled, abBase.enabled, 'api.bridge.enabled'),
      injectOnLaunch: bool(apiBridge.injectOnLaunch, abBase.injectOnLaunch, 'api.bridge.injectOnLaunch'),
      pollIntervalMs: intClamped(
        apiBridge.pollIntervalMs,
        abBase.pollIntervalMs,
        CONFIG_LIMITS.pollIntervalMs.min,
        CONFIG_LIMITS.pollIntervalMs.max,
        'api.bridge.pollIntervalMs',
      ),
      entityRange: intClamped(
        apiBridge.entityRange,
        abBase.entityRange,
        CONFIG_LIMITS.bridgeEntityRange.min,
        CONFIG_LIMITS.bridgeEntityRange.max,
        'api.bridge.entityRange',
      ),
      maxEntities: intClamped(
        apiBridge.maxEntities,
        abBase.maxEntities,
        CONFIG_LIMITS.bridgeMaxEntities.min,
        CONFIG_LIMITS.bridgeMaxEntities.max,
        'api.bridge.maxEntities',
      ),
    },
  };

  // Update (v1.1 auto-updater; existing configs without `update` get defaults)
  if (raw.update !== undefined && raw.update !== null && !isPlainObject(raw.update)) {
    warnings.push('update: expected object');
  }
  const updateRec = asRecord(raw.update);
  const uBase = fallback.update;
  let updateFeedUrl = uBase.feedUrl;
  if (updateRec.feedUrl !== undefined) {
    if (typeof updateRec.feedUrl !== 'string') {
      warnings.push('update.feedUrl: expected string');
    } else {
      const trimmed = updateRec.feedUrl.trim();
      if (!isValidUpdateFeedUrl(trimmed)) {
        warnings.push('update.feedUrl: must be an http(s) URL of at most 500 characters');
      } else {
        updateFeedUrl = trimmed;
      }
    }
  }
  let updateRepo = uBase.repo;
  if (updateRec.repo !== undefined) {
    if (typeof updateRec.repo !== 'string') {
      warnings.push('update.repo: expected string');
    } else {
      const trimmed = updateRec.repo.trim();
      if (trimmed.length === 0) {
        if (updateFeedUrl.length > 0) updateRepo = '';
        else warnings.push('update.repo: must be owner/name when update.feedUrl is empty');
      } else if (trimmed.length > 120 || !UPDATE_REPO_RE.test(trimmed)) {
        warnings.push('update.repo: must match owner/name');
      } else {
        updateRepo = trimmed;
      }
    }
  }
  const nextUpdate = {
    autoCheck: bool(updateRec.autoCheck, uBase.autoCheck, 'update.autoCheck'),
    feedUrl: updateFeedUrl,
    repo: updateRepo,
    installOnQuit: bool(
      updateRec.installOnQuit,
      uBase.installOnQuit === true,
      'update.installOnQuit',
    ),
  };

  // Window. HUD visibility lives in `window.hudOpen`; configs written before the move keep
  // their value through a silent one-time migration from the legacy block.
  const windowRec = asRecord(raw.window);
  const wBase = fallback.window;
  const legacyHudOpen = asRecord(raw[LEGACY_SERVICE_KEY]).hudOpen;
  let hudOpen: boolean;
  if (windowRec.hudOpen !== undefined) {
    hudOpen = bool(windowRec.hudOpen, wBase.hudOpen, 'window.hudOpen');
  } else if (typeof legacyHudOpen === 'boolean') {
    hudOpen = legacyHudOpen;
    migrated = true;
  } else {
    hudOpen = wBase.hudOpen;
  }
  const baseHudOpacity = typeof wBase.hudOpacity === 'number' ? wBase.hudOpacity : 1;
  let hudOpacity = baseHudOpacity;
  if (windowRec.hudOpacity !== undefined) {
    if (typeof windowRec.hudOpacity === 'number' && Number.isFinite(windowRec.hudOpacity)) {
      hudOpacity = clampHudOpacity(windowRec.hudOpacity, baseHudOpacity);
    } else {
      warnings.push('window.hudOpacity: expected number');
    }
  }
  const baseHudBounds: HudBounds | null = wBase.hudBounds ?? null;
  let hudBounds: HudBounds | null = baseHudBounds;
  if (windowRec.hudBounds !== undefined) {
    if (windowRec.hudBounds === null) {
      hudBounds = null;
    } else if (isHudBoundsLike(windowRec.hudBounds)) {
      hudBounds = normalizeHudBounds(windowRec.hudBounds);
    } else {
      warnings.push('window.hudBounds: expected { x, y, width, height } or null');
    }
  }
  const nextWindow = {
    sidebarCollapsed: bool(windowRec.sidebarCollapsed, wBase.sidebarCollapsed, 'window.sidebarCollapsed'),
    onboardingDone: bool(windowRec.onboardingDone, wBase.onboardingDone, 'window.onboardingDone'),
    lastView: enumVal(windowRec.lastView, VIEW_IDS, 'dashboard' as ViewId, 'window.lastView'),
    hudOpen,
    autoMinimizeOnGameStart: bool(
      windowRec.autoMinimizeOnGameStart,
      wBase.autoMinimizeOnGameStart,
      'window.autoMinimizeOnGameStart',
    ),
    hudOpacity,
    hudClickThrough: bool(windowRec.hudClickThrough, wBase.hudClickThrough === true, 'window.hudClickThrough'),
    hudBounds,
  };

  const config: AppConfig = {
    version: CONFIG_VERSION,
    locale: enumVal(raw.locale, LOCALE_VALUES, fallback.locale, 'locale'),
    theme: nextTheme,
    notifications: nextNotifications,
    discord: nextDiscord,
    game: nextGame,
    trade: nextTrade,
    events: nextEvents,
    api: nextApi,
    update: nextUpdate,
    window: nextWindow,
  };

  return { config, warnings, migrated };
}

// ─────────────────────────────────────────────────────────────────────────────
// Strict patch application (config:update) — throws Error('Invalid config: <field> ...')
// ─────────────────────────────────────────────────────────────────────────────

function invalid(detail: string): never {
  throw new Error(`Invalid config: ${detail}`);
}

function strictObject(value: unknown, path: string): Record<string, unknown> {
  if (!isPlainObject(value)) invalid(`${path} must be an object`);
  return value;
}

function strictBool(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') invalid(`${path} must be a boolean`);
  return value;
}

function strictString(value: unknown, path: string, opts: { max: number; min?: number; trim?: boolean }): string {
  if (typeof value !== 'string') invalid(`${path} must be a string`);
  const v = opts.trim ? value.trim() : value;
  if (opts.min !== undefined && v.length < opts.min) invalid(`${path} must not be empty`);
  if (v.length > opts.max) invalid(`${path} must be at most ${opts.max} characters`);
  return v;
}

function strictEnum<T extends string>(value: unknown, allowed: readonly T[], path: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    invalid(`${path} must be one of: ${allowed.join(', ')}`);
  }
  return value as T;
}

function strictNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid(`${path} must be a number`);
  return value;
}

function strictIntInRange(value: unknown, path: string, min: number, max: number): number {
  const n = strictNumber(value, path);
  if (!Number.isInteger(n)) invalid(`${path} must be an integer`);
  return Math.min(max, Math.max(min, n));
}

function strictQuietTime(value: unknown, path: string): string {
  if (typeof value !== 'string' || !QUIET_TIME_RE.test(value)) invalid(`${path} must match HH:mm`);
  return value;
}

/**
 * Apply a deep-merge patch to `current` and return the validated next config.
 * Arrays are replaced wholesale. Invalid input throws without mutating `current`.
 * Out-of-range numeric limits are clamped (IPC §1); wrong types/enums/formats throw.
 */
export function applyConfigPatch(current: AppConfig, patch: unknown, options: { hasWebhook: boolean }): AppConfig {
  if (!isPlainObject(patch)) invalid('payload must be an object');
  const next = cloneConfig(current);
  next.version = CONFIG_VERSION;

  // locale
  if (patch.locale !== undefined) {
    next.locale = strictEnum(patch.locale, LOCALE_VALUES, 'locale');
  }

  // theme
  if (patch.theme !== undefined) {
    const theme = strictObject(patch.theme, 'theme');
    if (theme.mode !== undefined) next.theme.mode = strictEnum(theme.mode, THEME_MODE_VALUES, 'theme.mode');
    if (theme.accent !== undefined) next.theme.accent = strictEnum(theme.accent, ACCENT_VALUES, 'theme.accent');
    if (theme.density !== undefined) next.theme.density = strictEnum(theme.density, DENSITY_VALUES, 'theme.density');
    if (theme.fontScale !== undefined) {
      next.theme.fontScale = clampFontScale(strictNumber(theme.fontScale, 'theme.fontScale'));
    }
  }

  // notifications
  if (patch.notifications !== undefined) {
    const n = strictObject(patch.notifications, 'notifications');
    if (n.desktop !== undefined) next.notifications.desktop = strictBool(n.desktop, 'notifications.desktop');
    if (n.sound !== undefined) next.notifications.sound = strictBool(n.sound, 'notifications.sound');
    if (n.quietHoursEnabled !== undefined) {
      next.notifications.quietHoursEnabled = strictBool(n.quietHoursEnabled, 'notifications.quietHoursEnabled');
    }
    if (n.quietFrom !== undefined) next.notifications.quietFrom = strictQuietTime(n.quietFrom, 'notifications.quietFrom');
    if (n.quietTo !== undefined) next.notifications.quietTo = strictQuietTime(n.quietTo, 'notifications.quietTo');
  }

  // discord (hasWebhook is derived from secrets, always ignored)
  if (patch.discord !== undefined) {
    const d = strictObject(patch.discord, 'discord');
    if (d.enabled !== undefined) next.discord.enabled = strictBool(d.enabled, 'discord.enabled');
  }

  // game
  if (patch.game !== undefined) {
    const g = strictObject(patch.game, 'game');
    if (g.executablePath !== undefined) {
      next.game.executablePath = strictString(g.executablePath, 'game.executablePath', { max: 1000, trim: true });
    }
    if (g.extraArgs !== undefined) next.game.extraArgs = strictString(g.extraArgs, 'game.extraArgs', { max: 4000 });
    if (g.presets !== undefined) {
      if (!Array.isArray(g.presets)) invalid('game.presets must be an array');
      if (g.presets.length > CONFIG_LIMITS.presets) invalid(`game.presets must contain at most ${CONFIG_LIMITS.presets} entries`);
      const parsed: ArgsPreset[] = [];
      const seen = new Set<string>();
      g.presets.forEach((raw, i) => {
        let preset;
        try {
          preset = validatePreset(raw, `game.presets[${i}]`);
        } catch (err) {
          invalid(err instanceof Error ? err.message : `game.presets[${i}] is invalid`);
        }
        if (seen.has(preset.id)) invalid(`game.presets[${i}].id duplicates another preset id`);
        seen.add(preset.id);
        parsed.push(preset);
      });
      next.game.presets = parsed;
      // If the active preset disappeared and the patch doesn't explicitly set activePresetId, clear it.
      if (next.game.activePresetId !== null && !parsed.some((p) => p.id === next.game.activePresetId)) {
        next.game.activePresetId = null;
      }
    }
    if (g.activePresetId !== undefined) {
      if (g.activePresetId === null) {
        next.game.activePresetId = null;
      } else if (typeof g.activePresetId === 'string') {
        if (!next.game.presets.some((p) => p.id === g.activePresetId)) {
          invalid('game.activePresetId must reference an existing preset');
        }
        next.game.activePresetId = g.activePresetId;
      } else {
        invalid('game.activePresetId must be a string or null');
      }
    }
    if (g.autoLogin !== undefined) next.game.autoLogin = strictBool(g.autoLogin, 'game.autoLogin');
    if (g.email !== undefined) next.game.email = strictString(g.email, 'game.email', { max: 254, trim: true });
    if (g.characterName !== undefined) {
      next.game.characterName = strictString(g.characterName, 'game.characterName', { max: 60, trim: true });
    }
    if (g.autoRestartOnCrash !== undefined) {
      next.game.autoRestartOnCrash = strictBool(g.autoRestartOnCrash, 'game.autoRestartOnCrash');
    }
    if (g.maxAutoRestarts !== undefined) {
      next.game.maxAutoRestarts = strictIntInRange(
        g.maxAutoRestarts,
        'game.maxAutoRestarts',
        CONFIG_LIMITS.maxAutoRestarts.min,
        CONFIG_LIMITS.maxAutoRestarts.max,
      );
    }
    if (g.detectPatches !== undefined) next.game.detectPatches = strictBool(g.detectPatches, 'game.detectPatches');
    if (g.autoEnterCharacter !== undefined) {
      next.game.autoEnterCharacter = strictBool(g.autoEnterCharacter, 'game.autoEnterCharacter');
    }
    if (g.savedCharacterNames !== undefined) {
      next.game.savedCharacterNames = validateSavedCharacterNames(g.savedCharacterNames, 'game.savedCharacterNames');
    }
  }

  // trade
  if (patch.trade !== undefined) {
    const t = strictObject(patch.trade, 'trade');
    if (t.autoConnect !== undefined) next.trade.autoConnect = strictBool(t.autoConnect, 'trade.autoConnect');
    if (t.kamadan !== undefined) next.trade.kamadan = strictBool(t.kamadan, 'trade.kamadan');
    if (t.ascalon !== undefined) next.trade.ascalon = strictBool(t.ascalon, 'trade.ascalon');
    if (t.historyLimit !== undefined) {
      next.trade.historyLimit = strictIntInRange(
        t.historyLimit,
        'trade.historyLimit',
        CONFIG_LIMITS.historyLimit.min,
        CONFIG_LIMITS.historyLimit.max,
      );
    }
    if (t.traderRefreshSeconds !== undefined) {
      next.trade.traderRefreshSeconds = strictIntInRange(
        t.traderRefreshSeconds,
        'trade.traderRefreshSeconds',
        CONFIG_LIMITS.traderRefreshSeconds.min,
        CONFIG_LIMITS.traderRefreshSeconds.max,
      );
    }
    if (t.alerts !== undefined) {
      if (!Array.isArray(t.alerts)) invalid('trade.alerts must be an array');
      if (t.alerts.length > CONFIG_LIMITS.alerts) {
        invalid(`trade.alerts must contain at most ${CONFIG_LIMITS.alerts} entries`);
      }
      const parsed: TradeAlert[] = [];
      const seen = new Set<string>();
      t.alerts.forEach((raw, i) => {
        let alert: TradeAlert;
        try {
          alert = validateAlert(raw, `trade.alerts[${i}]`);
        } catch (err) {
          invalid(err instanceof Error ? err.message : `trade.alerts[${i}] is invalid`);
        }
        if (seen.has(alert.id)) invalid(`trade.alerts[${i}].id duplicates another alert id`);
        seen.add(alert.id);
        parsed.push(alert);
      });
      next.trade.alerts = parsed;
    }
    if (t.quoteWatchlist !== undefined) {
      if (!Array.isArray(t.quoteWatchlist)) invalid('trade.quoteWatchlist must be an array');
      if (t.quoteWatchlist.length > CONFIG_LIMITS.quoteWatchlist) {
        invalid(`trade.quoteWatchlist must contain at most ${CONFIG_LIMITS.quoteWatchlist} entries`);
      }
      const seen = new Set<string>();
      const list: string[] = [];
      t.quoteWatchlist.forEach((raw, i) => {
        if (typeof raw !== 'string') invalid(`trade.quoteWatchlist[${i}] must be a string`);
        const key = raw.trim();
        if (key.length === 0) return;
        if (key.length > 64) invalid(`trade.quoteWatchlist[${i}] must be at most 64 characters`);
        if (!seen.has(key)) {
          seen.add(key);
          list.push(key);
        }
      });
      next.trade.quoteWatchlist = list;
    }
    if (t.quoteAlerts !== undefined) {
      if (!Array.isArray(t.quoteAlerts)) invalid('trade.quoteAlerts must be an array');
      if (t.quoteAlerts.length > CONFIG_LIMITS.quoteAlerts) {
        invalid(`trade.quoteAlerts must contain at most ${CONFIG_LIMITS.quoteAlerts} entries`);
      }
      const parsed: TradeQuoteAlert[] = [];
      const seen = new Set<string>();
      t.quoteAlerts.forEach((raw, i) => {
        let alert: TradeQuoteAlert;
        try {
          alert = validateQuoteAlert(raw, `trade.quoteAlerts[${i}]`);
        } catch (err) {
          invalid(err instanceof Error ? err.message : `trade.quoteAlerts[${i}] is invalid`);
        }
        if (seen.has(alert.id)) invalid(`trade.quoteAlerts[${i}].id duplicates another quote alert id`);
        seen.add(alert.id);
        parsed.push(alert);
      });
      next.trade.quoteAlerts = parsed;
    }
  }

  // events
  if (patch.events !== undefined) {
    const e = strictObject(patch.events, 'events');
    if (e.enabled !== undefined) next.events.enabled = strictBool(e.enabled, 'events.enabled');
    if (e.notifyOnStart !== undefined) next.events.notifyOnStart = strictBool(e.notifyOnStart, 'events.notifyOnStart');
    if (e.notifyMinutesBefore !== undefined) {
      next.events.notifyMinutesBefore = strictIntInRange(
        e.notifyMinutesBefore,
        'events.notifyMinutesBefore',
        CONFIG_LIMITS.notifyMinutesBefore.min,
        CONFIG_LIMITS.notifyMinutesBefore.max,
      );
    }
  }

  // api (own ReforgedBridge API)
  if (patch.api !== undefined) {
    const a = strictObject(patch.api, 'api');
    if (a.mode !== undefined) next.api.mode = strictEnum(a.mode, API_MODE_VALUES, 'api.mode');
    if (a.bridge !== undefined) {
      const b = strictObject(a.bridge, 'api.bridge');
      if (b.enabled !== undefined) next.api.bridge.enabled = strictBool(b.enabled, 'api.bridge.enabled');
      if (b.injectOnLaunch !== undefined) {
        next.api.bridge.injectOnLaunch = strictBool(b.injectOnLaunch, 'api.bridge.injectOnLaunch');
      }
      if (b.pollIntervalMs !== undefined) {
        next.api.bridge.pollIntervalMs = strictIntInRange(
          b.pollIntervalMs,
          'api.bridge.pollIntervalMs',
          CONFIG_LIMITS.pollIntervalMs.min,
          CONFIG_LIMITS.pollIntervalMs.max,
        );
      }
      if (b.entityRange !== undefined) {
        next.api.bridge.entityRange = strictIntInRange(
          b.entityRange,
          'api.bridge.entityRange',
          CONFIG_LIMITS.bridgeEntityRange.min,
          CONFIG_LIMITS.bridgeEntityRange.max,
        );
      }
      if (b.maxEntities !== undefined) {
        next.api.bridge.maxEntities = strictIntInRange(
          b.maxEntities,
          'api.bridge.maxEntities',
          CONFIG_LIMITS.bridgeMaxEntities.min,
          CONFIG_LIMITS.bridgeMaxEntities.max,
        );
      }
    }
  }

  // update (v1.1 auto-updater)
  if (patch.update !== undefined) {
    const u = strictObject(patch.update, 'update');
    if (u.autoCheck !== undefined) next.update.autoCheck = strictBool(u.autoCheck, 'update.autoCheck');
    if (u.feedUrl !== undefined) {
      const feedUrl = strictString(u.feedUrl, 'update.feedUrl', { max: 500, trim: true });
      if (!isValidUpdateFeedUrl(feedUrl)) invalid('update.feedUrl must be a valid http(s) URL');
      next.update.feedUrl = feedUrl;
    }
    if (u.repo !== undefined) {
      const repo = strictString(u.repo, 'update.repo', { max: 120, trim: true });
      if (repo.length > 0 && !UPDATE_REPO_RE.test(repo)) {
        invalid('update.repo must match owner/name');
      }
      next.update.repo = repo;
    }
    if (u.installOnQuit !== undefined) {
      next.update.installOnQuit = strictBool(u.installOnQuit, 'update.installOnQuit');
    }
    if (next.update.repo.length === 0 && next.update.feedUrl.length === 0) {
      invalid('update.repo must be set when update.feedUrl is empty');
    }
  }

  // window
  if (patch.window !== undefined) {
    const w = strictObject(patch.window, 'window');
    if (w.sidebarCollapsed !== undefined) next.window.sidebarCollapsed = strictBool(w.sidebarCollapsed, 'window.sidebarCollapsed');
    if (w.onboardingDone !== undefined) next.window.onboardingDone = strictBool(w.onboardingDone, 'window.onboardingDone');
    if (w.lastView !== undefined) next.window.lastView = strictEnum(w.lastView, VIEW_IDS, 'window.lastView');
    if (w.hudOpen !== undefined) next.window.hudOpen = strictBool(w.hudOpen, 'window.hudOpen');
    if (w.autoMinimizeOnGameStart !== undefined) {
      next.window.autoMinimizeOnGameStart = strictBool(w.autoMinimizeOnGameStart, 'window.autoMinimizeOnGameStart');
    }
    if (w.hudOpacity !== undefined) {
      next.window.hudOpacity = clampHudOpacity(strictNumber(w.hudOpacity, 'window.hudOpacity'));
    }
    if (w.hudClickThrough !== undefined) {
      next.window.hudClickThrough = strictBool(w.hudClickThrough, 'window.hudClickThrough');
    }
    if (w.hudBounds !== undefined) {
      if (w.hudBounds === null) {
        next.window.hudBounds = null;
      } else {
        const b = strictObject(w.hudBounds, 'window.hudBounds');
        const rawBounds = {
          x: strictNumber(b.x, 'window.hudBounds.x'),
          y: strictNumber(b.y, 'window.hudBounds.y'),
          width: strictNumber(b.width, 'window.hudBounds.width'),
          height: strictNumber(b.height, 'window.hudBounds.height'),
        };
        next.window.hudBounds = normalizeHudBounds(rawBounds);
      }
    }
  }

  next.version = CONFIG_VERSION;
  next.discord.hasWebhook = options.hasWebhook;
  return next;
}
