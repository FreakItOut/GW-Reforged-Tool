import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig, TradeAlert } from '@shared/contracts';
import {
  API_MODE_VALUES,
  applyConfigPatch,
  createDefaultConfig,
  sanitizeConfig,
} from '../../src/main/services/configValidation';
import { ConfigService } from '../../src/main/services/configService';
import { captureEmit, fakeLogger, makeTempDir, removeTempDir } from './helpers';

let dir: string;

beforeEach(() => {
  dir = makeTempDir();
});

afterEach(() => {
  removeTempDir(dir);
});

function alert(overrides: Partial<TradeAlert> = {}): TradeAlert {
  return {
    id: 'alert-1',
    name: 'Ecto buyer',
    enabled: true,
    channels: ['kamadan'],
    direction: 'wtb',
    mode: 'contains',
    pattern: 'ecto',
    caseSensitive: false,
    actions: { desktop: true, sound: false, discord: false },
    createdAt: '2026-12-24T00:00:00.000Z',
    ...overrides,
  };
}

function makeService(hasWebhook = false) {
  const log = fakeLogger();
  const { events, emit } = captureEmit();
  let webhook = hasWebhook;
  const service = new ConfigService({
    userDataPath: dir,
    logger: log,
    emit,
    getHasWebhook: () => webhook,
  });
  service.init();
  return {
    service,
    log,
    events,
    setWebhook: (v: boolean) => {
      webhook = v;
    },
  };
}

describe('default config', () => {
  it('matches the documented defaults (version 1)', () => {
    const cfg = createDefaultConfig();
    expect(cfg).toEqual({
      version: 1,
      locale: 'de',
      theme: { mode: 'dark', accent: 'gold', density: 'comfortable', fontScale: 1 },
      notifications: { desktop: true, sound: true, quietHoursEnabled: false, quietFrom: '22:00', quietTo: '08:00' },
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
        bridge: { enabled: true, injectOnLaunch: true, pollIntervalMs: 1000, entityRange: 1500, maxEntities: 200 },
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
    });
  });

  it('defines exactly two API modes: bridge and off', () => {
    expect(API_MODE_VALUES).toEqual(['bridge', 'off']);
    expect(Object.keys(createDefaultConfig()).sort()).toEqual([
      'api',
      'discord',
      'events',
      'game',
      'locale',
      'notifications',
      'theme',
      'trade',
      'update',
      'version',
      'window',
    ]);
  });

  it('defaults game.autoEnterCharacter to false for existing configs and sanitizes invalid values', () => {
    const legacy = createDefaultConfig() as unknown as Record<string, unknown>;
    delete (legacy.game as Record<string, unknown>).autoEnterCharacter;
    const merged = sanitizeConfig(legacy, { hasWebhook: false });
    expect(merged.config.game.autoEnterCharacter).toBe(false);
    expect(merged.warnings).toEqual([]);

    const raw = createDefaultConfig() as unknown as Record<string, unknown>;
    (raw.game as Record<string, unknown>).autoEnterCharacter = 'yes';
    const sanitized = sanitizeConfig(raw, { hasWebhook: false });
    expect(sanitized.config.game.autoEnterCharacter).toBe(false);
    expect(sanitized.warnings.some((w) => w.includes('game.autoEnterCharacter'))).toBe(true);

    const enabled = sanitizeConfig(
      { game: { autoEnterCharacter: true } },
      { hasWebhook: false },
    );
    expect(enabled.config.game.autoEnterCharacter).toBe(true);
    expect(enabled.warnings).toEqual([]);
  });

  it('strictly validates game.autoEnterCharacter via config:update', () => {
    const cfg = createDefaultConfig();
    expect(cfg.game.autoEnterCharacter).toBe(false);
    expect(
      applyConfigPatch(cfg, { game: { autoEnterCharacter: true } }, { hasWebhook: false }).game.autoEnterCharacter,
    ).toBe(true);
    expect(
      applyConfigPatch(cfg, { game: { autoEnterCharacter: false } }, { hasWebhook: false }).game
        .autoEnterCharacter,
    ).toBe(false);
    for (const bad of ['true', 1, null]) {
      expect(() =>
        applyConfigPatch(cfg, { game: { autoEnterCharacter: bad } }, { hasWebhook: false }),
      ).toThrow(/Invalid config: game\.autoEnterCharacter/);
    }
    // Existing game fields keep working together with the new flag.
    const combined = applyConfigPatch(
      cfg,
      { game: { autoLogin: true, characterName: 'Hero', autoEnterCharacter: true } },
      { hasWebhook: false },
    );
    expect(combined.game).toMatchObject({ autoLogin: true, characterName: 'Hero', autoEnterCharacter: true });
  });

  it('merges update defaults for existing config files without an update block', () => {
    const legacy = createDefaultConfig() as unknown as Record<string, unknown>;
    delete legacy.update;
    const { config, warnings } = sanitizeConfig(legacy, { hasWebhook: false });
    expect(config.update).toEqual({
      autoCheck: true,
      feedUrl: '',
      repo: 'FreakItOut/GW-Reforged-Tool',
      installOnQuit: false,
    });
    expect(warnings).toEqual([]);
  });

  it('sanitizes invalid update fields back to defaults with warnings', () => {
    const raw = createDefaultConfig() as unknown as Record<string, unknown>;
    raw.update = { autoCheck: 'yes', feedUrl: 'ftp://example.com/latest.json', repo: 'bad repo' };
    const { config, warnings } = sanitizeConfig(raw, { hasWebhook: false });
    expect(config.update).toEqual({
      autoCheck: true,
      feedUrl: '',
      repo: 'FreakItOut/GW-Reforged-Tool',
      installOnQuit: false,
    });
    expect(warnings.some((w) => w.includes('update.autoCheck'))).toBe(true);
    expect(warnings.some((w) => w.includes('update.feedUrl'))).toBe(true);
    expect(warnings.some((w) => w.includes('update.repo'))).toBe(true);

    const withCustom = sanitizeConfig(
      { update: { autoCheck: false, feedUrl: '  http://localhost:8765/latest.json  ', repo: '' } },
      { hasWebhook: false },
    );
    expect(withCustom.config.update).toEqual({
      autoCheck: false,
      feedUrl: 'http://localhost:8765/latest.json',
      repo: '',
      installOnQuit: false,
    });
    expect(withCustom.warnings).toEqual([]);
  });

  it('strictly validates update patches via config:update', () => {
    const cfg = createDefaultConfig();
    expect(applyConfigPatch(cfg, { update: { autoCheck: false } }, { hasWebhook: false }).update.autoCheck).toBe(false);
    const custom = applyConfigPatch(cfg, {
      update: { feedUrl: '  http://localhost:8765/latest.json ', repo: 'owner/repo' },
    }, { hasWebhook: false });
    expect(custom.update).toEqual({
      autoCheck: true,
      feedUrl: 'http://localhost:8765/latest.json',
      repo: 'owner/repo',
      installOnQuit: false,
    });
    const bad: Array<[unknown, RegExp]> = [
      [{ update: { autoCheck: 'false' } }, /Invalid config: update\.autoCheck/],
      [{ update: { feedUrl: 'not a url' } }, /Invalid config: update\.feedUrl/],
      [{ update: { feedUrl: 'ftp://example.com/latest.json' } }, /Invalid config: update\.feedUrl/],
      [{ update: { feedUrl: `https://example.com/${'a'.repeat(500)}` } }, /Invalid config: update\.feedUrl/],
      [{ update: { repo: 'no-slash' } }, /Invalid config: update\.repo/],
      [{ update: { repo: 'a/b/c' } }, /Invalid config: update\.repo/],
      [{ update: { repo: 'bad repo' } }, /Invalid config: update\.repo/],
      [{ update: { repo: `a/${'b'.repeat(130)}` } }, /Invalid config: update\.repo/],
      [{ update: { repo: '' } }, /Invalid config: update\.repo/],
      [{ update: { feedUrl: '', repo: '' } }, /Invalid config: update\.repo/],
      [{ update: 'nope' }, /Invalid config: update/],
    ];
    for (const [patch, pattern] of bad) {
      expect(() => applyConfigPatch(cfg, patch, { hasWebhook: false })).toThrow(pattern);
    }
    // Empty repo is allowed when a custom feed URL is configured.
    expect(
      applyConfigPatch(cfg, { update: { feedUrl: 'https://example.com/latest.json', repo: '' } }, { hasWebhook: false })
        .update.repo,
    ).toBe('');
  });

  it('merges api defaults for existing config files without an api block', () => {
    const legacy = createDefaultConfig() as unknown as Record<string, unknown>;
    delete legacy.api;
    const { config, warnings } = sanitizeConfig(legacy, { hasWebhook: false });
    expect(config.api).toEqual({
      mode: 'bridge',
      bridge: { enabled: true, injectOnLaunch: true, pollIntervalMs: 1000, entityRange: 1500, maxEntities: 200 },
    });
    expect(warnings).toEqual([]);
  });

  it('returns a fresh object every call', () => {
    const a = createDefaultConfig();
    a.theme.mode = 'light';
    a.game.presets.push({ id: 'x', name: 'X', args: '' });
    expect(createDefaultConfig().theme.mode).toBe('dark');
    expect(createDefaultConfig().game.presets).toEqual([]);
  });
});

// Legacy identifiers are assembled at runtime so the old product name never appears in code.
const LEGACY_SERVICE_KEY = ['day', 'break'].join('');
const LEGACY_SERVICE_MODE = LEGACY_SERVICE_KEY;

describe('config migration (legacy blocks and API modes)', () => {
  it('migrates api.mode: auto → bridge, legacy service mode → off, silently', () => {
    const auto = sanitizeConfig({ api: { mode: 'auto' } }, { hasWebhook: false });
    expect(auto.config.api.mode).toBe('bridge');
    expect(auto.warnings).toEqual([]);
    expect(auto.migrated).toBe(true);

    const legacyOff = sanitizeConfig({ api: { mode: LEGACY_SERVICE_MODE } }, { hasWebhook: false });
    expect(legacyOff.config.api.mode).toBe('off');
    expect(legacyOff.warnings).toEqual([]);
    expect(legacyOff.migrated).toBe(true);
  });

  it('defaults missing or invalid api.mode to bridge (invalid is reported)', () => {
    const missing = sanitizeConfig({}, { hasWebhook: false });
    expect(missing.config.api.mode).toBe('bridge');
    expect(missing.warnings).toEqual([]);
    expect(missing.migrated).toBe(false);

    const invalid = sanitizeConfig({ api: { mode: 'nightly' } }, { hasWebhook: false });
    expect(invalid.config.api.mode).toBe('bridge');
    expect(invalid.warnings.some((w) => w.includes('api.mode'))).toBe(true);

    for (const mode of ['auto', LEGACY_SERVICE_MODE, 'bridge', 'off'] as const) {
      const res = sanitizeConfig({ api: { mode } }, { hasWebhook: false, base: { ...createDefaultConfig(), api: { mode: 'off', bridge: createDefaultConfig().api.bridge } } });
      expect(['bridge', 'off']).toContain(res.config.api.mode);
    }
  });

  it('strips the legacy config block silently (no warnings, migrated flag set)', () => {
    const raw: Record<string, unknown> = {
      locale: 'en',
      [LEGACY_SERVICE_KEY]: {
        autoDiscover: true,
        manualUrl: 'http://localhost:5080',
        pollIntervalMs: 500,
        hudOpen: true,
      },
    };
    const { config, warnings, migrated } = sanitizeConfig(raw, { hasWebhook: false });
    expect(warnings).toEqual([]);
    expect(migrated).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(config, LEGACY_SERVICE_KEY)).toBe(false);
    // Old HUD visibility moves into window.hudOpen.
    expect(config.window.hudOpen).toBe(true);
    expect(config.locale).toBe('en');
  });

  it('migrates legacy hudOpen into window.hudOpen; window.hudOpen wins when both exist', () => {
    const fromLegacy = sanitizeConfig({ [LEGACY_SERVICE_KEY]: { hudOpen: true } }, { hasWebhook: false });
    expect(fromLegacy.config.window.hudOpen).toBe(true);
    expect(fromLegacy.warnings).toEqual([]);
    expect(fromLegacy.migrated).toBe(true);

    const both = sanitizeConfig(
      { window: { hudOpen: false }, [LEGACY_SERVICE_KEY]: { hudOpen: true } },
      { hasWebhook: false },
    );
    expect(both.config.window.hudOpen).toBe(false);

    const dflt = sanitizeConfig({}, { hasWebhook: false });
    expect(dflt.config.window.hudOpen).toBe(false);
    expect(dflt.migrated).toBe(false);
  });

  it('reports invalid window.hudOpen and falls back to false', () => {
    const { config, warnings } = sanitizeConfig({ window: { hudOpen: 'yes' } }, { hasWebhook: false });
    expect(config.window.hudOpen).toBe(false);
    expect(warnings.some((w) => w.includes('window.hudOpen'))).toBe(true);
  });

  it('loads an old config.json from disk, migrates it silently and persists the cleaned file', () => {
    const oldConfig = {
      version: 1,
      locale: 'en',
      api: { mode: 'auto', bridge: { enabled: true } },
      [LEGACY_SERVICE_KEY]: { autoDiscover: true, manualUrl: 'http://localhost:5080', pollIntervalMs: 2000, hudOpen: true },
      window: { sidebarCollapsed: true, onboardingDone: false, lastView: 'live' },
    };
    writeFileSync(join(dir, 'config.json'), JSON.stringify(oldConfig), 'utf8');
    const { service, log } = makeService(false);
    expect(service.loadOk).toBe(true);
    const cfg = service.getConfig();
    expect(cfg.api.mode).toBe('bridge');
    expect(cfg.window.hudOpen).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(cfg, LEGACY_SERVICE_KEY)).toBe(false);
    expect(log.warns).toEqual([]);
    const persisted = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(persisted, LEGACY_SERVICE_KEY)).toBe(false);
    expect((persisted.window as Record<string, unknown>).hudOpen).toBe(true);
  });

  it('strict config:update accepts only bridge/off and rejects legacy modes', () => {
    const cfg = createDefaultConfig();
    expect(applyConfigPatch(cfg, { api: { mode: 'bridge' } }, { hasWebhook: false }).api.mode).toBe('bridge');
    expect(applyConfigPatch(cfg, { api: { mode: 'off' } }, { hasWebhook: false }).api.mode).toBe('off');
    for (const bad of ['auto', LEGACY_SERVICE_MODE, 'nightly']) {
      expect(() => applyConfigPatch(cfg, { api: { mode: bad } }, { hasWebhook: false })).toThrow(/Invalid config: api\.mode/);
    }
    // Legacy block patches are ignored like any other unknown key and never appear in the result.
    const next = applyConfigPatch(
      cfg,
      { [LEGACY_SERVICE_KEY]: { hudOpen: true, pollIntervalMs: 500 }, window: { hudOpen: true } },
      { hasWebhook: false },
    );
    expect(next.window.hudOpen).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(next, LEGACY_SERVICE_KEY)).toBe(false);
  });
});

describe('ConfigService – load & recovery', () => {
  it('creates config.json with defaults in a fresh directory', () => {
    const { service } = makeService(true);
    expect(service.loadOk).toBe(true);
    const cfg = service.getConfig();
    expect(cfg.locale).toBe('de');
    expect(cfg.discord.hasWebhook).toBe(true); // derived from secrets, not from defaults
    expect(existsSync(join(dir, 'config.json'))).toBe(true);
    expect(service.getConfig().discord.hasWebhook).toBe(true);
  });

  it('sanitizes invalid values on load and logs warnings', () => {
    const raw = {
      version: 99,
      locale: 'fr',
      theme: { mode: 'neon', accent: 'violet', density: 'compact' },
      notifications: { quietFrom: '25:00', quietTo: '07:00', desktop: 'yes' },
      game: { maxAutoRestarts: 99, maxAutoRestarts2: 1 },
      trade: { historyLimit: 5, traderRefreshSeconds: 99999, alerts: 'nope' },
      window: { lastView: 'unknown-view', hudOpen: 'yes' },
      discord: { hasWebhook: true },
    };
    writeFileSync(join(dir, 'config.json'), JSON.stringify(raw), 'utf8');
    const log = fakeLogger();
    const { emit } = captureEmit();
    const service = new ConfigService({ userDataPath: dir, logger: log, emit, getHasWebhook: () => false });
    service.init();
    const cfg = service.getConfig();
    expect(cfg.version).toBe(1);
    expect(cfg.locale).toBe('de');
    expect(cfg.theme).toEqual({ mode: 'dark', accent: 'violet', density: 'compact', fontScale: 1 });
    expect(cfg.notifications.quietFrom).toBe('22:00');
    expect(cfg.notifications.quietTo).toBe('07:00');
    expect(cfg.notifications.desktop).toBe(true);
    expect(cfg.game.maxAutoRestarts).toBe(5); // clamped
    expect(cfg.trade.historyLimit).toBe(500);
    expect(cfg.trade.traderRefreshSeconds).toBe(3600);
    expect(cfg.trade.alerts).toEqual([]);
    expect(cfg.window.lastView).toBe('dashboard');
    expect(cfg.window.hudOpen).toBe(false);
    expect(cfg.api.mode).toBe('bridge');
    expect(cfg.discord.hasWebhook).toBe(false);
    expect(log.warns.length).toBeGreaterThan(0);
    // Sanitized config is persisted.
    const persisted = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as AppConfig;
    expect(persisted.locale).toBe('de');
    expect(persisted.trade.historyLimit).toBe(500);
  });

  it('recovers from config.json.bak when the main file is corrupt', () => {
    const good = createDefaultConfig();
    good.locale = 'en';
    good.theme.accent = 'jade';
    writeFileSync(join(dir, 'config.json'), '{"broken": ', 'utf8');
    writeFileSync(join(dir, 'config.json.bak'), JSON.stringify(good), 'utf8');
    const { service, log } = makeService();
    expect(service.loadOk).toBe(true);
    expect(service.getConfig().locale).toBe('en');
    expect(service.getConfig().theme.accent).toBe('jade');
    expect(log.warns.some((w) => /restored from config\.json\.bak/i.test(w))).toBe(true);
    // Repaired file is valid JSON again.
    expect(() => JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'))).not.toThrow();
  });

  it('falls back to defaults when both config.json and its backup are corrupt', () => {
    writeFileSync(join(dir, 'config.json'), 'not json', 'utf8');
    writeFileSync(join(dir, 'config.json.bak'), 'also not json', 'utf8');
    const { service, log } = makeService();
    expect(service.loadOk).toBe(false);
    expect(service.getConfig().locale).toBe('de');
    expect(log.errors.length + log.warns.length).toBeGreaterThan(0);
  });
});

describe('ConfigService – update semantics', () => {
  it('deep-merges plain objects, replaces arrays wholesale and emits config:changed', () => {
    const { service, events } = makeService();
    const listenerCalls: { next: AppConfig; prev: AppConfig }[] = [];
    service.subscribe((next, prev) => listenerCalls.push({ next, prev }));

    const updated = service.update({
      theme: { mode: 'light' },
      game: {
        presets: [{ id: 'p1', name: 'WvW', args: '-windowed' }],
        activePresetId: 'p1',
      },
    });
    expect(updated.theme).toEqual({ mode: 'light', accent: 'gold', density: 'comfortable', fontScale: 1 });
    expect(updated.game.presets).toHaveLength(1);
    expect(updated.game.activePresetId).toBe('p1');
    expect(events.filter((e) => e.event === 'config:changed')).toHaveLength(1);
    expect((events[0].payload as AppConfig).theme.mode).toBe('light');
    expect(listenerCalls).toHaveLength(1);
    expect(listenerCalls[0].prev.theme.mode).toBe('dark');

    // Array replaced wholesale (not merged by index).
    const second = service.update({
      game: { presets: [{ id: 'p2', name: 'PvE', args: '-nosound' }] },
    });
    expect(second.game.presets.map((p) => p.id)).toEqual(['p2']);
    expect(second.game.activePresetId).toBeNull(); // removed preset is cleared
  });

  it('persists to disk and keeps the previous valid config as config.json.bak', () => {
    const { service } = makeService();
    service.update({ locale: 'en' });
    const backup1 = JSON.parse(readFileSync(join(dir, 'config.json.bak'), 'utf8')) as AppConfig;
    expect(backup1.locale).toBe('de');
    service.update({ theme: { accent: 'crimson' } });
    const backup2 = JSON.parse(readFileSync(join(dir, 'config.json.bak'), 'utf8')) as AppConfig;
    expect(backup2.locale).toBe('en');
    expect(backup2.theme.accent).toBe('gold');
    const current = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as AppConfig;
    expect(current.locale).toBe('en');
    expect(current.theme.accent).toBe('crimson');
  });

  it('clamps numeric limits instead of throwing', () => {
    const { service } = makeService();
    const cfg = service.update({
      game: { maxAutoRestarts: 99 },
      trade: { historyLimit: 10, traderRefreshSeconds: 1 },
      api: { bridge: { pollIntervalMs: 500 } },
      events: { notifyMinutesBefore: 5000 },
    });
    expect(cfg.game.maxAutoRestarts).toBe(5);
    expect(cfg.trade.historyLimit).toBe(500);
    expect(cfg.trade.traderRefreshSeconds).toBe(10);
    expect(cfg.api.bridge.pollIntervalMs).toBe(1000);
    expect(cfg.events.notifyMinutesBefore).toBe(1440);
    const low = service.update({
      game: { maxAutoRestarts: -3 },
      trade: { historyLimit: 999999, traderRefreshSeconds: 999999 },
      api: { bridge: { pollIntervalMs: 999999 } },
      events: { notifyMinutesBefore: -5 },
    });
    expect(low.game.maxAutoRestarts).toBe(0);
    expect(low.trade.historyLimit).toBe(20000);
    expect(low.trade.traderRefreshSeconds).toBe(3600);
    expect(low.api.bridge.pollIntervalMs).toBe(10000);
    expect(low.events.notifyMinutesBefore).toBe(0);
  });

  it('ignores version, discord.hasWebhook and unknown keys', () => {
    const { service } = makeService(true);
    const cfg = service.update({ version: 7, unknownKey: 1, discord: { enabled: true, hasWebhook: false } } as unknown);
    expect(cfg.version).toBe(1);
    expect(cfg.discord.enabled).toBe(true);
    expect(cfg.discord.hasWebhook).toBe(true); // still derived from secrets
  });

  it('persists window.hudOpen through config:update and ignores legacy block patches', () => {
    const { service } = makeService();
    expect(service.update({ window: { hudOpen: true } }).window.hudOpen).toBe(true);
    expect(service.update({ window: { hudOpen: false } }).window.hudOpen).toBe(false);
    const before = service.getConfig();
    const after = service.update({ [LEGACY_SERVICE_KEY]: { hudOpen: true, pollIntervalMs: 500 } } as unknown);
    expect(after).toEqual(before);
    expect(Object.prototype.hasOwnProperty.call(after, LEGACY_SERVICE_KEY)).toBe(false);
  });

  it('returns clones so callers cannot mutate internal state', () => {
    const { service } = makeService();
    const cfg = service.getConfig();
    cfg.locale = 'en';
    cfg.trade.alerts.push(alert());
    expect(service.getConfig().locale).toBe('de');
    expect(service.getConfig().trade.alerts).toEqual([]);
  });

  it('does not rewrite the file for an identical patch', () => {
    const { service, events } = makeService();
    service.update({ theme: { mode: 'dark' } });
    expect(events).toHaveLength(0);
  });

  it('updates discord.hasWebhook via setDiscordHasWebhook and emits', () => {
    const { service, events } = makeService(false);
    expect(service.getConfig().discord.hasWebhook).toBe(false);
    const next = service.setDiscordHasWebhook(true);
    expect(next.discord.hasWebhook).toBe(true);
    expect(events).toHaveLength(1);
    service.setDiscordHasWebhook(true);
    expect(events).toHaveLength(1); // no-op when unchanged
  });

  it('replaces the config via replaceConfig (tolerant) and emits', () => {
    const { service, events } = makeService(true);
    const replaced = service.replaceConfig({ locale: 'en', theme: { mode: 'invalid' }, game: { maxAutoRestarts: 99 } });
    expect(replaced.config.locale).toBe('en');
    expect(replaced.config.theme.mode).toBe('dark');
    expect(replaced.config.game.maxAutoRestarts).toBe(5);
    expect(replaced.config.discord.hasWebhook).toBe(true);
    expect(replaced.warnings.length).toBeGreaterThan(0);
    expect(events.at(-1)?.event).toBe('config:changed');
  });
});

describe('ConfigService – invalid updates throw without partial mutation', () => {
  const invalidCases: Array<[string, unknown, RegExp]> = [
    ['non-object patch', 'nope', /Invalid config: payload must be an object/],
    ['null patch', null, /Invalid config/],
    ['invalid locale', { locale: 'fr' }, /Invalid config: locale must be one of/],
    ['invalid theme.mode', { theme: { mode: 'neon' } }, /Invalid config: theme\.mode/],
    ['invalid accent', { theme: { accent: 'pink' } }, /Invalid config: theme\.accent/],
    ['invalid density', { theme: { density: 'huge' } }, /Invalid config: theme\.density/],
    ['non-object theme', { theme: 'dark' }, /Invalid config: theme must be an object/],
    ['non-boolean desktop', { notifications: { desktop: 'yes' } }, /Invalid config: notifications\.desktop/],
    ['bad quietFrom', { notifications: { quietFrom: '24:00' } }, /Invalid config: notifications\.quietFrom/],
    ['bad quietTo', { notifications: { quietTo: '8:00' } }, /Invalid config: notifications\.quietTo/],
    ['bad lastView', { window: { lastView: 'somewhere' } }, /Invalid config: window\.lastView/],
    ['non-boolean autoLogin', { game: { autoLogin: 1 } }, /Invalid config: game\.autoLogin/],
    ['non-string email', { game: { email: 5 } }, /Invalid config: game\.email/],
    ['non-number maxAutoRestarts', { game: { maxAutoRestarts: '2' } }, /Invalid config: game\.maxAutoRestarts/],
    ['fractional maxAutoRestarts', { game: { maxAutoRestarts: 2.5 } }, /Invalid config: game\.maxAutoRestarts/],
    ['presets not array', { game: { presets: {} } }, /Invalid config: game\.presets must be an array/],
    ['preset empty name', { game: { presets: [{ id: 'a', name: '   ', args: '' }] } }, /Invalid config: game\.presets\[0\]\.name/],
    ['preset name too long', { game: { presets: [{ id: 'a', name: 'x'.repeat(41), args: '' }] } }, /Invalid config: game\.presets\[0\]\.name/],
    [
      'duplicate preset ids',
      { game: { presets: [{ id: 'a', name: 'A', args: '' }, { id: 'a', name: 'B', args: '' }] } },
      /Invalid config: game\.presets\[1\]\.id/,
    ],
    ['activePresetId unknown', { game: { activePresetId: 'missing' } }, /Invalid config: game\.activePresetId/],
    ['alerts not array', { trade: { alerts: {} } }, /Invalid config: trade\.alerts must be an array/],
    ['alert not object', { trade: { alerts: ['x'] } }, /Invalid config: trade\.alerts\[0\] must be an object/],
    ['alert empty name', { trade: { alerts: [alert({ name: '  ' })] } }, /Invalid config: trade\.alerts\[0\]\.name/],
    ['alert name > 60', { trade: { alerts: [alert({ name: 'x'.repeat(61) })] } }, /Invalid config: trade\.alerts\[0\]\.name/],
    ['alert bad channel', { trade: { alerts: [alert({ channels: ['lionsarch' as never] })] } }, /Invalid config: trade\.alerts\[0\]\.channels/],
    ['alert bad direction', { trade: { alerts: [alert({ direction: 'wtt' as never })] } }, /Invalid config: trade\.alerts\[0\]\.direction/],
    ['alert bad mode', { trade: { alerts: [alert({ mode: 'glob' as never })] } }, /Invalid config: trade\.alerts\[0\]\.mode/],
    ['alert empty pattern', { trade: { alerts: [alert({ pattern: '  ' })] } }, /Invalid config: trade\.alerts\[0\]\.pattern/],
    ['alert pattern > 200', { trade: { alerts: [alert({ pattern: 'x'.repeat(201) })] } }, /Invalid config: trade\.alerts\[0\]\.pattern/],
    [
      'alert invalid regex',
      { trade: { alerts: [alert({ mode: 'regex', pattern: '([unclosed' })] } },
      /Invalid config: trade\.alerts\[0\]\.pattern is not a valid regular expression/,
    ],
    ['alert missing actions', { trade: { alerts: [{ ...alert(), actions: undefined }] } }, /Invalid config: trade\.alerts\[0\]\.actions/],
    ['alert action wrong type', { trade: { alerts: [alert({ actions: { desktop: 'yes' as never, sound: false, discord: false } })] } }, /Invalid config: trade\.alerts\[0\]\.actions\.desktop/],
    [
      'duplicate alert ids',
      { trade: { alerts: [alert({ id: 'same' }), alert({ id: 'same', name: 'Other' })] } },
      /Invalid config: trade\.alerts\[1\]\.id duplicates/,
    ],
    ['watchlist not array', { trade: { quoteWatchlist: '0b0399' } }, /Invalid config: trade\.quoteWatchlist must be an array/],
    ['watchlist non-string', { trade: { quoteWatchlist: [123] } }, /Invalid config: trade\.quoteWatchlist\[0\]/],
    ['non-boolean events.enabled', { events: { enabled: 'true' } }, /Invalid config: events\.enabled/],
    ['non-boolean window.hudOpen', { window: { hudOpen: 'yes' } }, /Invalid config: window\.hudOpen/],
    ['bad api.mode', { api: { mode: 'nightly' } }, /Invalid config: api\.mode/],
    ['legacy auto api.mode', { api: { mode: 'auto' } }, /Invalid config: api\.mode/],
    ['legacy service api.mode', { api: { mode: LEGACY_SERVICE_MODE } }, /Invalid config: api\.mode/],
    ['non-object api', { api: 'off' }, /Invalid config: api must be an object/],
    ['non-object api.bridge', { api: { bridge: true } }, /Invalid config: api\.bridge must be an object/],
    ['non-boolean api.bridge.enabled', { api: { bridge: { enabled: 'yes' } } }, /Invalid config: api\.bridge\.enabled/],
    ['non-boolean injectOnLaunch', { api: { bridge: { injectOnLaunch: 1 } } }, /Invalid config: api\.bridge\.injectOnLaunch/],
    ['non-number pollIntervalMs', { api: { bridge: { pollIntervalMs: 'fast' } } }, /Invalid config: api\.bridge\.pollIntervalMs/],
    ['fractional pollIntervalMs', { api: { bridge: { pollIntervalMs: 1234.5 } } }, /Invalid config: api\.bridge\.pollIntervalMs/],
    ['non-number entityRange', { api: { bridge: { entityRange: 'far' } } }, /Invalid config: api\.bridge\.entityRange/],
    ['non-number maxEntities', { api: { bridge: { maxEntities: 'many' } } }, /Invalid config: api\.bridge\.maxEntities/],
  ];

  for (const [label, patch, pattern] of invalidCases) {
    it(`rejects: ${label}`, () => {
      const { service, events } = makeService();
      service.update({ locale: 'en' }); // known valid state
      const before = service.getConfig();
      const fileBefore = readFileSync(join(dir, 'config.json'), 'utf8');
      const emittedBefore = events.length;
      expect(() => service.update(patch)).toThrow(pattern);
      expect(service.getConfig()).toEqual(before);
      expect(readFileSync(join(dir, 'config.json'), 'utf8')).toBe(fileBefore);
      expect(events.length).toBe(emittedBefore);
    });
  }

  it('rejects more than 100 alerts, 50 presets and 500 watchlist keys', () => {
    const { service } = makeService();
    const alerts = Array.from({ length: 101 }, (_, i) => alert({ id: `a${i}`, name: `Alert ${i}` }));
    expect(() => service.update({ trade: { alerts } })).toThrow(/trade\.alerts must contain at most 100/);
    const presets = Array.from({ length: 51 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, args: '' }));
    expect(() => service.update({ game: { presets } })).toThrow(/game\.presets must contain at most 50/);
    const watchlist = Array.from({ length: 501 }, (_, i) => `key${i}`);
    expect(() => service.update({ trade: { quoteWatchlist: watchlist } })).toThrow(/quoteWatchlist must contain at most 500/);
    // 100 alerts / 50 presets / 500 keys are allowed.
    const ok = service.update({
      trade: { alerts: alerts.slice(0, 100), quoteWatchlist: watchlist.slice(0, 500) },
      game: { presets: presets.slice(0, 50) },
    });
    expect(ok.trade.alerts).toHaveLength(100);
    expect(ok.game.presets).toHaveLength(50);
    expect(ok.trade.quoteWatchlist).toHaveLength(500);
  });

  it('accepts a valid alert and fills optional fields', () => {
    const { service } = makeService();
    const cfg = service.update({
      trade: {
        alerts: [
          {
            id: 'a1',
            name: '  Ecto  ',
            enabled: true,
            channels: ['kamadan', 'ascalon', 'kamadan'],
            direction: 'any',
            mode: 'regex',
            pattern: '\\b5\\s*ectos?\\b',
            caseSensitive: true,
            actions: { desktop: true, sound: true, discord: false },
          },
        ],
      },
    });
    const saved = cfg.trade.alerts[0];
    expect(saved.name).toBe('Ecto');
    expect(saved.channels).toEqual(['kamadan', 'ascalon']);
    expect(typeof saved.createdAt).toBe('string');
    expect(Number.isFinite(Date.parse(saved.createdAt))).toBe(true);
  });

  it('deduplicates quoteWatchlist keys and trims them', () => {
    const { service } = makeService();
    const cfg = service.update({ trade: { quoteWatchlist: [' 0b0399 ', '0b0399', 'kill', ''] } });
    expect(cfg.trade.quoteWatchlist).toEqual(['0b0399', 'kill']);
  });

  it('updates api config, clamps numeric limits and accepts all api modes', () => {
    const { service } = makeService();
    const cfg = service.update({
      api: {
        mode: 'bridge',
        bridge: { enabled: false, injectOnLaunch: false, pollIntervalMs: 10, entityRange: 99999, maxEntities: 1 },
      },
    });
    expect(cfg.api).toEqual({
      mode: 'bridge',
      bridge: { enabled: false, injectOnLaunch: false, pollIntervalMs: 1000, entityRange: 5000, maxEntities: 10 },
    });
    const upper = service.update({ api: { bridge: { pollIntervalMs: 99999, entityRange: 1, maxEntities: 9999 } } });
    expect(upper.api.bridge).toEqual({ enabled: false, injectOnLaunch: false, pollIntervalMs: 10000, entityRange: 200, maxEntities: 500 });
    for (const mode of ['bridge', 'off'] as const) {
      expect(service.update({ api: { mode } }).api.mode).toBe(mode);
    }
    // Partial bridge patch keeps other api fields.
    const partial = service.update({ api: { bridge: { enabled: true } } });
    expect(partial.api.bridge).toMatchObject({ enabled: true, injectOnLaunch: false, pollIntervalMs: 10000 });
  });

  it('sanitizes invalid api values on disk load with warnings and clamps ranges', () => {
    const raw = {
      api: {
        mode: 'nightly',
        bridge: { enabled: 'yes', injectOnLaunch: 0, pollIntervalMs: 5, entityRange: 9999, maxEntities: 2 },
      },
    };
    const { config, warnings } = sanitizeConfig(raw, { hasWebhook: false });
    expect(config.api).toEqual({
      mode: 'bridge',
      bridge: { enabled: true, injectOnLaunch: true, pollIntervalMs: 1000, entityRange: 5000, maxEntities: 10 },
    });
    expect(warnings.some((w) => w.includes('api.mode'))).toBe(true);
    expect(warnings.some((w) => w.includes('api.bridge.enabled'))).toBe(true);
    expect(warnings.some((w) => w.includes('api.bridge.injectOnLaunch'))).toBe(true);
  });
});

describe('pure helpers', () => {
  it('applyConfigPatch does not mutate the current config object', () => {
    const current = createDefaultConfig();
    const snapshot = JSON.parse(JSON.stringify(current));
    const next = applyConfigPatch(current, { theme: { mode: 'light' } }, { hasWebhook: false });
    expect(current).toEqual(snapshot);
    expect(next).not.toBe(current);
    expect(next.theme.mode).toBe('light');
  });

  it('sanitizeConfig returns defaults for non-object input', () => {
    const { config, warnings } = sanitizeConfig('garbage', { hasWebhook: true });
    expect(config).toEqual({ ...createDefaultConfig(), discord: { enabled: false, hasWebhook: true } });
    expect(warnings.length).toBeGreaterThan(0);
  });
});

describe('game.savedCharacterNames', () => {
  it('defaults to an empty list and keeps saved names out of the launch character field', () => {
    const cfg = createDefaultConfig();
    expect(cfg.game.savedCharacterNames).toEqual([]);
    expect(cfg.game.characterName).toBe('');
  });

  it('sanitizes: trims, drops invalid/control/overlong entries, dedupes case-insensitively, preserves order, caps at 20', () => {
    const raw = {
      game: {
        savedCharacterNames: [
          '  Hero  ',
          'hero',
          '',
          '   ',
          42,
          null,
          'Bad\u0007Name',
          'Bad\nName',
          'x'.repeat(33),
          'x'.repeat(32),
          'Müller',
          'MÜLLER',
          'Alt Two',
        ],
      },
    };
    const { config } = sanitizeConfig(raw, { hasWebhook: false });
    expect(config.game.savedCharacterNames).toEqual(['Hero', 'x'.repeat(32), 'Müller', 'Alt Two']);

    const many = Array.from({ length: 30 }, (_, i) => `Hero${i}`);
    const capped = sanitizeConfig({ game: { savedCharacterNames: many } }, { hasWebhook: false });
    expect(capped.config.game.savedCharacterNames).toHaveLength(20);
    expect(capped.config.game.savedCharacterNames[0]).toBe('Hero0');
    expect(capped.config.game.savedCharacterNames[19]).toBe('Hero19');
    expect(capped.warnings.some((w) => w.includes('game.savedCharacterNames'))).toBe(true);

    const wrongType = sanitizeConfig({ game: { savedCharacterNames: 'Hero' } }, { hasWebhook: false });
    expect(wrongType.config.game.savedCharacterNames).toEqual([]);
    expect(wrongType.warnings.some((w) => w.includes('game.savedCharacterNames'))).toBe(true);
  });

  it('strictly validates game.savedCharacterNames via config:update', () => {
    const cfg = createDefaultConfig();
    const next = applyConfigPatch(
      cfg,
      { game: { savedCharacterNames: ['  Hero ', 'hero', 'Müller', 'My Hero'] } },
      { hasWebhook: false },
    );
    expect(next.game.savedCharacterNames).toEqual(['Hero', 'Müller', 'My Hero']);
    expect(next.game.characterName).toBe('');

    const bad: Array<[unknown, RegExp]> = [
      ['Hero', /Invalid config: game\.savedCharacterNames must be an array/],
      [[42], /Invalid config: game\.savedCharacterNames\[0\] must be a string/],
      [['   '], /Invalid config: game\.savedCharacterNames\[0\] must not be empty/],
      [['x'.repeat(33)], /Invalid config: game\.savedCharacterNames\[0\] must be at most 32/],
      [['Bad\u0007Name'], /Invalid config: game\.savedCharacterNames\[0\] must not contain control characters/],
      [Array.from({ length: 21 }, (_, i) => `Hero${i}`), /Invalid config: game\.savedCharacterNames must contain at most 20 entries/],
    ];
    for (const [value, pattern] of bad) {
      expect(() => applyConfigPatch(cfg, { game: { savedCharacterNames: value } }, { hasWebhook: false })).toThrow(pattern);
    }
  });
});

describe('trade.quoteAlerts', () => {
  const validAlert = (overrides: Record<string, unknown> = {}) => ({
    id: 'qa-1',
    key: '0b0399',
    name: 'Ectoplasm',
    enabled: true,
    direction: 'above',
    price: 5000,
    actions: { desktop: true, sound: false, discord: false },
    createdAt: '2026-12-24T00:00:00.000Z',
    ...overrides,
  });

  it('defaults to an empty list and validates via config:update', () => {
    const cfg = createDefaultConfig();
    expect(cfg.trade.quoteAlerts).toEqual([]);
    const next = applyConfigPatch(
      cfg,
      {
        trade: {
          quoteAlerts: [
            validAlert(),
            validAlert({ id: 'qa-2', key: ' 0a0092 ', name: '  ', direction: 'below', price: 0.5, actions: { desktop: false, discord: true } }),
          ],
        },
      },
      { hasWebhook: false },
    );
    expect(next.trade.quoteAlerts).toHaveLength(2);
    expect(next.trade.quoteAlerts[0]).toMatchObject({ id: 'qa-1', key: '0b0399', direction: 'above', price: 5000 });
    expect(next.trade.quoteAlerts[1]).toMatchObject({
      id: 'qa-2',
      key: '0a0092',
      name: '',
      direction: 'below',
      price: 0.5,
      actions: { desktop: false, sound: false, discord: true },
    });

    const invalid: Array<[unknown, RegExp]> = [
      ['nope', /Invalid config: trade\.quoteAlerts must be an array/],
      [[42], /Invalid config: trade\.quoteAlerts\[0\] must be an object/],
      [[validAlert({ id: '' })], /Invalid config: trade\.quoteAlerts\[0\]\.id/],
      [[validAlert({ id: 'x'.repeat(65) })], /Invalid config: trade\.quoteAlerts\[0\]\.id/],
      [[validAlert({ key: '' })], /Invalid config: trade\.quoteAlerts\[0\]\.key/],
      [[validAlert({ key: '   ' })], /Invalid config: trade\.quoteAlerts\[0\]\.key/],
      [[validAlert({ key: 'k'.repeat(65) })], /Invalid config: trade\.quoteAlerts\[0\]\.key/],
      [[validAlert({ name: 5 })], /Invalid config: trade\.quoteAlerts\[0\]\.name must be a string/],
      [[validAlert({ name: 'n'.repeat(81) })], /Invalid config: trade\.quoteAlerts\[0\]\.name must be at most 80/],
      [[validAlert({ enabled: 'yes' })], /Invalid config: trade\.quoteAlerts\[0\]\.enabled must be a boolean/],
      [[validAlert({ direction: 'sideways' })], /Invalid config: trade\.quoteAlerts\[0\]\.direction must be one of above, below/],
      [[validAlert({ price: 0 })], /Invalid config: trade\.quoteAlerts\[0\]\.price must be greater than 0/],
      [[validAlert({ price: -5 })], /Invalid config: trade\.quoteAlerts\[0\]\.price must be greater than 0/],
      [[validAlert({ price: 1_000_000_001 })], /Invalid config: trade\.quoteAlerts\[0\]\.price/],
      [[validAlert({ price: '5000' })], /Invalid config: trade\.quoteAlerts\[0\]\.price must be a finite number/],
      [[validAlert({ price: Number.NaN })], /Invalid config: trade\.quoteAlerts\[0\]\.price must be a finite number/],
      [[validAlert({ actions: null })], /Invalid config: trade\.quoteAlerts\[0\]\.actions must be an object/],
      [[validAlert({ actions: { desktop: 'yes' } })], /Invalid config: trade\.quoteAlerts\[0\]\.actions\.desktop must be a boolean/],
      [[validAlert(), validAlert()], /Invalid config: trade\.quoteAlerts\[1\]\.id duplicates/],
      [
        Array.from({ length: 101 }, (_, i) => validAlert({ id: `qa-${i}` })),
        /Invalid config: trade\.quoteAlerts must contain at most 100 entries/,
      ],
    ];
    for (const [value, pattern] of invalid) {
      expect(() => applyConfigPatch(cfg, { trade: { quoteAlerts: value } }, { hasWebhook: false })).toThrow(pattern);
    }
  });

  it('sanitizes disk configs: drops invalid entries and duplicate ids, truncates to 100 with warnings', () => {
    const raw = {
      trade: {
        quoteAlerts: [
          validAlert(),
          validAlert(), // duplicate id
          validAlert({ id: 'qa-bad', price: 0 }),
          validAlert({ id: 'qa-3', key: ' other ', direction: 'below', price: 10 }),
        ],
      },
    };
    const { config, warnings } = sanitizeConfig(raw, { hasWebhook: false });
    expect(config.trade.quoteAlerts.map((a) => a.id)).toEqual(['qa-1', 'qa-3']);
    expect(config.trade.quoteAlerts[1].key).toBe('other');
    expect(warnings.some((w) => w.includes('trade.quoteAlerts[1].id: duplicate id'))).toBe(true);
    expect(warnings.some((w) => w.includes('trade.quoteAlerts[2].price'))).toBe(true);

    const many = Array.from({ length: 120 }, (_, i) => validAlert({ id: `qa-${i}` }));
    const capped = sanitizeConfig({ trade: { quoteAlerts: many } }, { hasWebhook: false });
    expect(capped.config.trade.quoteAlerts).toHaveLength(100);
    expect(capped.warnings.some((w) => w.includes('trade.quoteAlerts: too many entries'))).toBe(true);
  });
});

describe('window.autoMinimizeOnGameStart', () => {
  it('defaults to false and validates on load and update', () => {
    expect(createDefaultConfig().window.autoMinimizeOnGameStart).toBe(false);

    const enabled = applyConfigPatch(createDefaultConfig(), { window: { autoMinimizeOnGameStart: true } }, { hasWebhook: false });
    expect(enabled.window.autoMinimizeOnGameStart).toBe(true);
    expect(() =>
      applyConfigPatch(createDefaultConfig(), { window: { autoMinimizeOnGameStart: 'yes' } }, { hasWebhook: false }),
    ).toThrow(/Invalid config: window\.autoMinimizeOnGameStart must be a boolean/);

    const fromDisk = sanitizeConfig({ window: { autoMinimizeOnGameStart: true } }, { hasWebhook: false });
    expect(fromDisk.config.window.autoMinimizeOnGameStart).toBe(true);
    expect(fromDisk.warnings).toEqual([]);

    const invalid = sanitizeConfig({ window: { autoMinimizeOnGameStart: 1 } }, { hasWebhook: false });
    expect(invalid.config.window.autoMinimizeOnGameStart).toBe(false);
    expect(invalid.warnings.some((w) => w.includes('window.autoMinimizeOnGameStart'))).toBe(true);
  });
});
