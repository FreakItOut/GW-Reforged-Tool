import { join } from 'node:path';
import type { AppConfig } from '@shared/contracts';
import type { EmitFn, LoggerLike } from './common';
import { noopEmit } from './common';
import {
  applyConfigPatch,
  cloneConfig,
  createDefaultConfig,
  sanitizeConfig,
} from './configValidation';
import { readJsonFile, writeJsonAtomic } from './fsUtil';

export interface ConfigServiceOptions {
  userDataPath: string;
  logger?: LoggerLike;
  emit?: EmitFn;
  /** Derived from the secrets store (`discord.hasWebhook`). */
  getHasWebhook: () => boolean;
  /**
   * Locale for a brand-new profile (config.json does not exist yet). Called only in that case;
   * existing configs keep their stored locale. Defaults to `'de'` when omitted or on throw.
   */
  getFirstRunLocale?: () => AppConfig['locale'];
}

export type ConfigListener = (config: AppConfig, previous: AppConfig) => void;

/**
 * Owns `config.json`: defaults, tolerant load (with `.bak` recovery), strict patch updates
 * (atomic write + `.bak` of the previous valid config), listeners and `config:changed` emits.
 */
export class ConfigService {
  readonly filePath: string;
  readonly backupPath: string;
  private config: AppConfig;
  private readonly logger?: LoggerLike;
  private readonly emit: EmitFn;
  private readonly getHasWebhook: () => boolean;
  private readonly getFirstRunLocale?: () => AppConfig['locale'];
  private readonly listeners = new Set<ConfigListener>();
  private initialized = false;
  /** False when the main file was corrupt/unreadable and no valid backup was available. */
  loadOk = true;
  loadWarnings: string[] = [];

  constructor(options: ConfigServiceOptions) {
    this.filePath = join(options.userDataPath, 'config.json');
    this.backupPath = `${this.filePath}.bak`;
    this.logger = options.logger;
    this.emit = options.emit ?? noopEmit;
    this.getHasWebhook = options.getHasWebhook;
    this.getFirstRunLocale = options.getFirstRunLocale;
    this.config = { ...createDefaultConfig(), discord: { enabled: false, hasWebhook: options.getHasWebhook() } };
  }

  /** Fresh-profile defaults with the detected first-run locale (never used for existing files). */
  private createFreshConfig(hasWebhook: boolean): AppConfig {
    const config = { ...createDefaultConfig(), discord: { enabled: false, hasWebhook } };
    try {
      const locale = this.getFirstRunLocale?.();
      if (locale === 'de' || locale === 'en') config.locale = locale;
    } catch {
      /* detection unavailable → keep default 'de' */
    }
    return config;
  }

  /** Load config from disk (idempotent). Never throws. */
  init(): AppConfig {
    if (this.initialized) return this.getConfig();
    this.initialized = true;
    const hasWebhook = this.getHasWebhook();
    const main = readJsonFile<unknown>(this.filePath);

    if (main.ok) {
      const { config, warnings, migrated } = sanitizeConfig(main.value, { hasWebhook });
      this.config = config;
      this.loadWarnings = warnings;
      for (const warning of warnings) this.logger?.warn(`config: ${warning}`);
      if (warnings.length > 0) {
        this.logger?.warn(`config.json contained invalid values; sanitized config saved (${warnings.length} warning(s))`);
        try {
          writeJsonAtomic(this.filePath, this.config, { backup: true });
        } catch (err) {
          this.logger?.error('Failed to save sanitized config', err);
        }
      } else if (migrated) {
        // Legacy keys/modes were rewritten silently: persist the cleaned file without noise.
        try {
          writeJsonAtomic(this.filePath, this.config, { backup: true });
        } catch (err) {
          this.logger?.error('Failed to save migrated config', err);
        }
      }
      return this.getConfig();
    }

    if (main.reason === 'missing') {
      // Fresh profile only: auto-detect the first-run locale (de on German Windows, else en).
      this.config = this.createFreshConfig(hasWebhook);
      this.logger?.info('No config.json found; created default configuration');
      try {
        writeJsonAtomic(this.filePath, this.config);
      } catch (err) {
        this.loadOk = false;
        this.logger?.error('Failed to write default config', err);
      }
      return this.getConfig();
    }

    // Corrupt main file → try the backup
    this.logger?.warn(`config.json is corrupt (${main.error ?? 'parse error'}); trying config.json.bak`);
    const backup = readJsonFile<unknown>(this.backupPath);
    if (backup.ok) {
      const { config, warnings } = sanitizeConfig(backup.value, { hasWebhook });
      this.config = config;
      this.loadWarnings = [`config.json was corrupt; restored from backup`, ...warnings];
      this.logger?.warn('config.json restored from config.json.bak');
      try {
        writeJsonAtomic(this.filePath, this.config);
      } catch (err) {
        this.logger?.error('Failed to persist restored config', err);
      }
      return this.getConfig();
    }

    this.loadOk = false;
    this.loadWarnings = [`config.json and its backup are unreadable; defaults restored`];
    this.config = this.createFreshConfig(hasWebhook);
    this.logger?.error('config.json and config.json.bak are unreadable; using defaults');
    try {
      writeJsonAtomic(this.filePath, this.config);
    } catch (err) {
      this.logger?.error('Failed to write default config', err);
    }
    return this.getConfig();
  }

  /** Current configuration (deep clone; safe for callers to mutate). */
  getConfig(): AppConfig {
    return cloneConfig(this.config);
  }

  /** Subscribe to config changes (used by main-process wiring: theme, tray, HUD, events). */
  subscribe(listener: ConfigListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Apply a deep-merge patch (strict validation). Throws `Invalid config: ...` without mutating
   * state when the patch is invalid. Emits `config:changed` and returns the full config.
   */
  update(patch: unknown): AppConfig {
    if (!this.initialized) this.init();
    const next = applyConfigPatch(this.config, patch, { hasWebhook: this.getHasWebhook() });
    return this.commit(next);
  }

  /** Replace the whole config with untrusted data (backup import): tolerant sanitize + save. */
  replaceConfig(raw: unknown): { config: AppConfig; warnings: string[] } {
    if (!this.initialized) this.init();
    const { config, warnings } = sanitizeConfig(raw, { hasWebhook: this.getHasWebhook() });
    const saved = this.commit(config);
    return { config: saved, warnings };
  }

  /** Update the derived `discord.hasWebhook` flag after the secrets store changed. */
  setDiscordHasWebhook(value: boolean): AppConfig {
    if (!this.initialized) this.init();
    if (this.config.discord.hasWebhook === value) return this.getConfig();
    const next = cloneConfig(this.config);
    next.discord.hasWebhook = value;
    return this.commit(next);
  }

  private commit(next: AppConfig): AppConfig {
    const previous = this.config;
    next.version = 1;
    if (JSON.stringify(next) === JSON.stringify(previous)) return this.getConfig();
    writeJsonAtomic(this.filePath, next, { backup: true });
    this.config = cloneConfig(next);
    const snapshot = this.getConfig();
    this.emit('config:changed', snapshot);
    for (const listener of [...this.listeners]) {
      try {
        listener(cloneConfig(snapshot), cloneConfig(previous));
      } catch (err) {
        this.logger?.error('Config listener failed', err);
      }
    }
    return this.getConfig();
  }
}
