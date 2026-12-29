import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveFirstRunLocale, UI_LOCALE_ENV } from '@shared/domain/firstRunLocale';
import { ConfigService } from '../../src/main/services/configService';
import { captureEmit, fakeLogger, makeTempDir, removeTempDir } from './helpers';

let dir: string;

beforeEach(() => {
  dir = makeTempDir('gwrt-locale-');
});

afterEach(() => {
  removeTempDir(dir);
});

describe('resolveFirstRunLocale (pure)', () => {
  it('returns de for German OS display languages', () => {
    for (const locale of ['de', 'de-DE', 'de-AT', 'de-CH', 'DE-de', 'de_DE']) {
      expect(resolveFirstRunLocale(locale), locale).toBe('de');
    }
  });

  it('returns en for non-German OS display languages', () => {
    for (const locale of ['en', 'en-US', 'en-GB', 'fr-FR', 'pl-PL', 'es-ES', 'ja-JP', 'zh-CN']) {
      expect(resolveFirstRunLocale(locale), locale).toBe('en');
    }
  });

  it('falls back to de when detection is empty, undefined or whitespace', () => {
    expect(resolveFirstRunLocale('')).toBe('de');
    expect(resolveFirstRunLocale('   ')).toBe('de');
    expect(resolveFirstRunLocale(undefined)).toBe('de');
    expect(resolveFirstRunLocale(null)).toBe('de');
  });

  it('uses a valid GW_REFORGED_UI_LOCALE override and ignores invalid values', () => {
    expect(resolveFirstRunLocale('de-DE', { [UI_LOCALE_ENV]: 'en' })).toBe('en');
    expect(resolveFirstRunLocale('en-US', { [UI_LOCALE_ENV]: 'de' })).toBe('de');
    expect(resolveFirstRunLocale('de-DE', { [UI_LOCALE_ENV]: 'EN' })).toBe('en');
    expect(resolveFirstRunLocale('de-DE', { [UI_LOCALE_ENV]: '  De  ' })).toBe('de');
    expect(resolveFirstRunLocale('en-US', { [UI_LOCALE_ENV]: 'fr' })).toBe('en');
    expect(resolveFirstRunLocale('de-DE', { [UI_LOCALE_ENV]: 'fr' })).toBe('de');
    expect(resolveFirstRunLocale('en-US', { [UI_LOCALE_ENV]: '' })).toBe('en');
    expect(resolveFirstRunLocale(undefined, { [UI_LOCALE_ENV]: 'en' })).toBe('en');
  });
});

describe('ConfigService first-run locale', () => {
  const make = (systemLocale: string | undefined, env: Record<string, string | undefined> = {}) => {
    const log = fakeLogger();
    const { events, emit } = captureEmit();
    let calls = 0;
    const service = new ConfigService({
      userDataPath: dir,
      logger: log,
      emit,
      getHasWebhook: () => false,
      getFirstRunLocale: () => {
        calls += 1;
        return resolveFirstRunLocale(systemLocale, env);
      },
    });
    return { service, calls: () => calls };
  };

  it('creates a fresh config with locale de on German systems (de-DE)', () => {
    const { service } = make('de-DE');
    service.init();
    expect(service.getConfig().locale).toBe('de');
    expect(JSON.parse(readFileSync(service.filePath, 'utf8')).locale).toBe('de');
  });

  it('creates a fresh config with locale en on non-German systems (en-US, fr-FR, pl-PL)', () => {
    for (const locale of ['en-US', 'fr-FR', 'pl-PL']) {
      removeTempDir(dir);
      dir = makeTempDir('gwrt-locale-');
      const { service } = make(locale);
      service.init();
      expect(service.getConfig().locale, locale).toBe('en');
      expect(JSON.parse(readFileSync(service.filePath, 'utf8')).locale, locale).toBe('en');
    }
  });

  it('uses de when the OS locale is unavailable/empty/undefined or detection throws', () => {
    const { service } = make(undefined);
    service.init();
    expect(service.getConfig().locale).toBe('de');

    removeTempDir(dir);
    dir = makeTempDir('gwrt-locale-');
    const throwing = new ConfigService({
      userDataPath: dir,
      logger: fakeLogger(),
      emit: captureEmit().emit,
      getHasWebhook: () => false,
      getFirstRunLocale: () => {
        throw new Error('app.getLocale unavailable');
      },
    });
    throwing.init();
    expect(throwing.getConfig().locale).toBe('de');
  });

  it('GW_REFORGED_UI_LOCALE override wins over system language for fresh profiles', () => {
    const { service } = make('de-DE', { [UI_LOCALE_ENV]: 'en' });
    service.init();
    expect(service.getConfig().locale).toBe('en');

    removeTempDir(dir);
    dir = makeTempDir('gwrt-locale-');
    const { service: enToDe } = make('en-US', { [UI_LOCALE_ENV]: 'de' });
    enToDe.init();
    expect(enToDe.getConfig().locale).toBe('de');
  });

  it('keeps the stored locale of existing configs (detection not consulted)', () => {
    const file = join(dir, 'config.json');
    writeFileSync(file, JSON.stringify({ locale: 'en', theme: { mode: 'light' } }), 'utf8');
    const { service, calls } = make('de-DE');
    service.init();
    expect(service.getConfig().locale).toBe('en');
    expect(calls()).toBe(0);

    writeFileSync(file, JSON.stringify({ locale: 'de' }), 'utf8');
    const { service: second, calls: calls2 } = make('en-US');
    second.init();
    expect(second.getConfig().locale).toBe('de');
    expect(calls2()).toBe(0);
  });

  it('explicit user changes via config:update persist normally', () => {
    const { service } = make('de-DE', { [UI_LOCALE_ENV]: 'de' });
    service.init();
    expect(service.update({ locale: 'en' }).locale).toBe('en');
    service.init(); // idempotent re-init keeps stored value
    expect(service.getConfig().locale).toBe('en');
  });
});
