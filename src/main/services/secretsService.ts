import { join } from 'node:path';
import type { SecretKey, SecretsStatus } from '@shared/contracts';
import type { LoggerLike } from './common';
import { readJsonFile, writeJsonAtomic } from './fsUtil';

/** Subset of Electron's `safeStorage` used by the secrets store (injectable for tests). */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface SecretsServiceOptions {
  userDataPath: string;
  safeStorage?: SafeStorageLike | null;
  logger?: LoggerLike;
}

export const SECRET_KEYS: readonly SecretKey[] = Object.freeze(['gamePassword', 'discordWebhook']);

const PLAIN_PREFIX = 'plain:';

function isSecretKey(value: unknown): value is SecretKey {
  return value === 'gamePassword' || value === 'discordWebhook';
}

/**
 * Encrypted secret store (`secrets.json`, base64 values). Values are encrypted via Electron
 * `safeStorage` when available; otherwise stored base64-obfuscated (`plain:` prefix) and
 * `encryptionAvailable:false` is reported. Values are only accessible in the main process through
 * `getSecret()` and never logged or exposed over IPC (only `SecretsStatus` booleans leave).
 */
export class SecretsService {
  readonly filePath: string;
  private readonly safeStorage: SafeStorageLike | null;
  private readonly logger?: LoggerLike;
  private readonly values = new Map<SecretKey, string>();
  private initialized = false;

  constructor(options: SecretsServiceOptions) {
    this.filePath = join(options.userDataPath, 'secrets.json');
    this.safeStorage = options.safeStorage ?? null;
    this.logger = options.logger;
  }

  /** True when the OS-level safeStorage encryption is actually available. */
  isEncryptionAvailable(): boolean {
    if (!this.safeStorage) return false;
    try {
      return this.safeStorage.isEncryptionAvailable() === true;
    } catch {
      return false;
    }
  }

  /** Load secrets from disk (idempotent). Corrupt files are ignored (not fatal). */
  init(): void {
    if (this.initialized) return;
    this.initialized = true;
    const result = readJsonFile<unknown>(this.filePath);
    if (!result.ok) {
      if (result.reason === 'corrupt') this.logger?.warn('secrets.json is unreadable and was ignored');
      return;
    }
    if (!result.value || typeof result.value !== 'object' || Array.isArray(result.value)) return;
    const record = result.value as Record<string, unknown>;
    for (const key of SECRET_KEYS) {
      const stored = record[key];
      if (stored === undefined) continue;
      if (typeof stored !== 'string' || stored.length === 0) continue;
      const decoded = this.decodeStored(stored);
      if (decoded !== null && decoded.length > 0) {
        this.values.set(key, decoded);
      } else {
        this.logger?.warn(`Stored secret "${key}" could not be decrypted and was ignored`);
      }
    }
  }

  /** Status booleans only — never the values. */
  getStatus(): SecretsStatus {
    if (!this.initialized) this.init();
    return {
      gamePassword: (this.values.get('gamePassword')?.length ?? 0) > 0,
      discordWebhook: (this.values.get('discordWebhook')?.length ?? 0) > 0,
      encryptionAvailable: this.isEncryptionAvailable(),
    };
  }

  /** Decrypted secret for main-process consumers only. Returns null when not set. */
  getSecret(key: SecretKey): string | null {
    if (!this.initialized) this.init();
    const value = this.values.get(key);
    return value !== undefined && value.length > 0 ? value : null;
  }

  /**
   * Set or delete a secret. `null` or an empty string deletes it.
   * Returns the updated status. Throws on invalid key/value or write failure.
   */
  setSecret(key: SecretKey, value: string | null): SecretsStatus {
    if (!isSecretKey(key)) throw new Error('Unknown secret key');
    if (value !== null && typeof value !== 'string') throw new Error('Secret value must be a string or null');
    if (!this.initialized) this.init();

    let nextValue: string | null;
    if (key === 'discordWebhook') {
      nextValue = typeof value === 'string' ? value.trim() : '';
    } else {
      nextValue = typeof value === 'string' ? value : '';
    }
    if (nextValue !== null && nextValue.length === 0) nextValue = null;

    const previous = this.values.get(key);
    if (nextValue === null) {
      if (previous === undefined) return this.getStatus();
      this.values.delete(key);
    } else {
      this.values.set(key, nextValue);
    }

    try {
      this.persist();
    } catch (err) {
      // Roll back in-memory state when persisting failed.
      if (previous === undefined) this.values.delete(key);
      else this.values.set(key, previous);
      this.logger?.error(`Failed to persist secret "${key}"`);
      throw err instanceof Error ? err : new Error('Failed to save secret');
    }
    this.logger?.info(nextValue === null ? `Secret "${key}" removed` : `Secret "${key}" updated`);
    return this.getStatus();
  }

  private persist(): void {
    const record: Record<string, string> = {};
    for (const key of SECRET_KEYS) {
      const value = this.values.get(key);
      if (value === undefined || value.length === 0) continue;
      record[key] = this.encodeStored(value);
    }
    writeJsonAtomic(this.filePath, record);
  }

  private encodeStored(plain: string): string {
    if (this.isEncryptionAvailable() && this.safeStorage) {
      try {
        return this.safeStorage.encryptString(plain).toString('base64');
      } catch (err) {
        this.logger?.warn('safeStorage encryption failed; storing obfuscated value only', err instanceof Error ? err.message : undefined);
      }
    }
    return Buffer.from(`${PLAIN_PREFIX}${plain}`, 'utf8').toString('base64');
  }

  private decodeStored(stored: string): string | null {
    let buffer: Buffer;
    try {
      buffer = Buffer.from(stored, 'base64');
    } catch {
      return null;
    }
    if (buffer.subarray(0, PLAIN_PREFIX.length).toString('utf8') === PLAIN_PREFIX) {
      return buffer.subarray(PLAIN_PREFIX.length).toString('utf8');
    }
    if (!this.safeStorage || !this.isEncryptionAvailable()) return null;
    try {
      return this.safeStorage.decryptString(buffer);
    } catch {
      return null;
    }
  }
}
