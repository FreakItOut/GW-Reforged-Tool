import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SecretsService, type SafeStorageLike } from '../../src/main/services/secretsService';
import { fakeLogger, makeTempDir, removeTempDir } from './helpers';

let dir: string;

beforeEach(() => {
  dir = makeTempDir();
});

afterEach(() => {
  removeTempDir(dir);
});

/** Reversible fake "encryption" (prefixes a marker) to verify values never land in plaintext. */
function fakeSafeStorage(available = true): SafeStorageLike & { available: boolean } {
  return {
    available,
    isEncryptionAvailable() {
      return this.available;
    },
    encryptString(plain: string): Buffer {
      return Buffer.from(`ENC:${plain}`, 'utf8');
    },
    decryptString(encrypted: Buffer): string {
      const text = encrypted.toString('utf8');
      if (!text.startsWith('ENC:')) throw new Error('bad ciphertext');
      return text.slice(4);
    },
  };
}

describe('SecretsService', () => {
  it('starts empty with status booleans only', () => {
    const service = new SecretsService({ userDataPath: dir, safeStorage: fakeSafeStorage(true) });
    service.init();
    expect(service.getStatus()).toEqual({ gamePassword: false, discordWebhook: false, encryptionAvailable: true });
    expect(service.getSecret('gamePassword')).toBeNull();
    expect(service.getSecret('discordWebhook')).toBeNull();
  });

  it('encrypts secrets via safeStorage, persists base64 and decrypts on demand', () => {
    const logger = fakeLogger();
    const storage = fakeSafeStorage(true);
    const service = new SecretsService({ userDataPath: dir, safeStorage: storage, logger });
    service.init();

    const status = service.setSecret('gamePassword', 'hunter2');
    expect(status).toEqual({ gamePassword: true, discordWebhook: false, encryptionAvailable: true });
    expect(service.getSecret('gamePassword')).toBe('hunter2');

    const raw = readFileSync(join(dir, 'secrets.json'), 'utf8');
    expect(raw).not.toContain('hunter2'); // no plaintext on disk
    const parsed = JSON.parse(raw) as Record<string, string>;
    expect(Buffer.from(parsed.gamePassword, 'base64').toString('utf8')).toBe('ENC:hunter2');
    // Logs never contain the secret value.
    expect(logger.all.join('\n')).not.toContain('hunter2');

    // A fresh instance decrypts the stored value.
    const reloaded = new SecretsService({ userDataPath: dir, safeStorage: fakeSafeStorage(true) });
    reloaded.init();
    expect(reloaded.getSecret('gamePassword')).toBe('hunter2');
    expect(reloaded.getStatus().gamePassword).toBe(true);
  });

  it('stores both keys independently and trims the discord webhook', () => {
    const service = new SecretsService({ userDataPath: dir, safeStorage: fakeSafeStorage(true) });
    service.init();
    service.setSecret('gamePassword', 'pw with spaces ');
    const status = service.setSecret('discordWebhook', '  https://discord.com/api/webhooks/123/abc  ');
    expect(status).toEqual({ gamePassword: true, discordWebhook: true, encryptionAvailable: true });
    expect(service.getSecret('gamePassword')).toBe('pw with spaces ');
    expect(service.getSecret('discordWebhook')).toBe('https://discord.com/api/webhooks/123/abc');
  });

  it('deletes secrets on null or empty string (never logs the value)', () => {
    const logger = fakeLogger();
    const service = new SecretsService({ userDataPath: dir, safeStorage: fakeSafeStorage(true), logger });
    service.init();
    service.setSecret('gamePassword', 'secret-value');
    service.setSecret('discordWebhook', 'https://discord.com/api/webhooks/1/token');

    expect(service.setSecret('gamePassword', null)).toEqual({
      gamePassword: false,
      discordWebhook: true,
      encryptionAvailable: true,
    });
    expect(service.getSecret('gamePassword')).toBeNull();

    expect(service.setSecret('discordWebhook', '')).toEqual({
      gamePassword: false,
      discordWebhook: false,
      encryptionAvailable: true,
    });
    expect(service.getSecret('discordWebhook')).toBeNull();
    const parsed = JSON.parse(readFileSync(join(dir, 'secrets.json'), 'utf8')) as Record<string, string>;
    expect(parsed).toEqual({});
    expect(logger.all.join('\n')).not.toContain('secret-value');
    expect(logger.all.join('\n')).not.toContain('token');
  });

  it('works without encryption: base64 obfuscation and encryptionAvailable=false', () => {
    const service = new SecretsService({ userDataPath: dir, safeStorage: null });
    service.init();
    const status = service.setSecret('gamePassword', 'plain-password');
    expect(status).toEqual({ gamePassword: true, discordWebhook: false, encryptionAvailable: false });
    expect(service.getSecret('gamePassword')).toBe('plain-password');
    const parsed = JSON.parse(readFileSync(join(dir, 'secrets.json'), 'utf8')) as Record<string, string>;
    expect(Buffer.from(parsed.gamePassword, 'base64').toString('utf8')).toBe('plain:plain-password');

    const reloaded = new SecretsService({ userDataPath: dir, safeStorage: null });
    reloaded.init();
    expect(reloaded.getSecret('gamePassword')).toBe('plain-password');
    expect(reloaded.getStatus().encryptionAvailable).toBe(false);
  });

  it('reports unavailable when safeStorage throws', () => {
    const throwing: SafeStorageLike = {
      isEncryptionAvailable: () => {
        throw new Error('no keyring');
      },
      encryptString: () => {
        throw new Error('no keyring');
      },
      decryptString: () => {
        throw new Error('no keyring');
      },
    };
    const service = new SecretsService({ userDataPath: dir, safeStorage: throwing });
    service.init();
    const status = service.setSecret('gamePassword', 'pw');
    expect(status.encryptionAvailable).toBe(false);
    expect(status.gamePassword).toBe(true);
    expect(service.getSecret('gamePassword')).toBe('pw');
  });

  it('drops undecryptable stored values on load (without throwing)', () => {
    writeFileSync(join(dir, 'secrets.json'), JSON.stringify({ gamePassword: 'not-valid-cipher', discordWebhook: 123 }), 'utf8');
    const logger = fakeLogger();
    const service = new SecretsService({ userDataPath: dir, safeStorage: fakeSafeStorage(true), logger });
    service.init();
    expect(service.getStatus()).toEqual({ gamePassword: false, discordWebhook: false, encryptionAvailable: true });
    expect(logger.warns.length).toBeGreaterThan(0);
  });

  it('tolerates corrupt secrets.json', () => {
    writeFileSync(join(dir, 'secrets.json'), '{ broken', 'utf8');
    const logger = fakeLogger();
    const service = new SecretsService({ userDataPath: dir, safeStorage: fakeSafeStorage(true), logger });
    service.init();
    expect(service.getStatus().gamePassword).toBe(false);
    expect(logger.warns.length).toBeGreaterThan(0);
  });

  it('throws on invalid key/value and rolls back memory on write failure', () => {
    const service = new SecretsService({ userDataPath: dir, safeStorage: fakeSafeStorage(true) });
    service.init();
    expect(() => service.setSecret('bogus' as never, 'x')).toThrow(/Unknown secret key/);
    expect(() => service.setSecret('gamePassword', 42 as never)).toThrow(/string or null/);

    // Make the target path a directory so the atomic write fails.
    const service2 = new SecretsService({ userDataPath: join(dir, 'as-dir'), safeStorage: fakeSafeStorage(true) });
    service2.init();
    // create a directory named secrets.json inside as-dir so the atomic write fails
    mkdirSync(join(dir, 'as-dir', 'secrets.json'), { recursive: true });
    expect(() => service2.setSecret('gamePassword', 'pw')).toThrow();
    expect(service2.getStatus().gamePassword).toBe(false);
    expect(existsSync(join(dir, 'as-dir', 'secrets.json'))).toBe(true);
  });
});
