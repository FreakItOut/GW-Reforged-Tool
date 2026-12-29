import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig, BuildRecord } from '@shared/contracts';
import { ConfigService } from '../../src/main/services/configService';
import { BuildsService } from '../../src/main/services/buildsService';
import { BackupService, type BackupDialogPort, type BackupFile } from '../../src/main/services/backupService';
import { captureEmit, fakeLogger, makeTempDir, removeTempDir } from './helpers';

let dir: string;

beforeEach(() => {
  dir = makeTempDir('gwrt-backup-');
});

afterEach(() => {
  removeTempDir(dir);
});

function setup(dialog: BackupDialogPort) {
  const log = fakeLogger();
  const { events, emit } = captureEmit();
  let webhook = false;
  const configService = new ConfigService({
    userDataPath: dir,
    logger: log,
    emit,
    getHasWebhook: () => webhook,
  });
  configService.init();
  const buildsService = new BuildsService({ userDataPath: dir, logger: log, emit });
  buildsService.init();
  const backup = new BackupService({
    documentsDir: dir,
    configService,
    buildsService,
    dialog,
    logger: log,
    now: () => new Date('2026-12-24T12:00:00.000Z'),
  });
  return { backup, configService, buildsService, events, log, setWebhook: (v: boolean) => (webhook = v) };
}

const sampleBuild = {
  name: 'Backup Build',
  primary: 1,
  secondary: 0,
  attributes: [{ attributeId: 21, rank: 5 }],
  skills: [1, 2, 0, 0, 0, 0, 0, 0],
  notes: 'note',
  tags: ['pve'],
};

describe('BackupService – export', () => {
  it('cancelling returns {ok:false} without writing', async () => {
    const { backup } = setup({
      showSaveDialog: async () => ({ canceled: true }),
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    });
    expect(await backup.exportBackup()).toEqual({ ok: false });
  });

  it('exports config + builds without secrets and with hasWebhook forced false', async () => {
    const exportPath = `${dir}/export.json`;
    const dialog: BackupDialogPort = {
      showSaveDialog: async (opts) => {
        expect(opts.defaultPath).toContain('gw-reforged-backup-20261224.json');
        expect(opts.filters[0].extensions).toEqual(['json']);
        return { canceled: false, filePath: exportPath };
      },
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    };
    const { backup, configService, buildsService, setWebhook } = setup(dialog);
    setWebhook(true);
    configService.update({ locale: 'en', theme: { accent: 'jade' }, discord: { enabled: true } });
    configService.setDiscordHasWebhook(true);
    buildsService.save(sampleBuild);

    const result = await backup.exportBackup();
    expect(result).toEqual({ ok: true, path: exportPath });
    const { readFileSync } = await import('node:fs');
    const parsed = JSON.parse(readFileSync(exportPath, 'utf8')) as BackupFile;
    expect(parsed.format).toBe('gw-reforged-backup');
    expect(parsed.version).toBe(1);
    expect(parsed.exportedAt).toBe('2026-12-24T12:00:00.000Z');
    expect(parsed.config.locale).toBe('en');
    expect(parsed.config.theme.accent).toBe('jade');
    expect(parsed.config.discord).toEqual({ enabled: true, hasWebhook: false });
    expect(parsed.builds).toHaveLength(1);
    expect(parsed.builds[0].name).toBe('Backup Build');
    expect(parsed.builds[0].code).toBeTruthy();
    // No secret values / keys in the file.
    const text = JSON.stringify(parsed);
    expect(text).not.toMatch(/password|webhook.*https?:\/\//i);
  });

  it('returns an error when writing fails', async () => {
    const { backup } = setup({
      showSaveDialog: async () => ({ canceled: false, filePath: dir }), // directory → write fails
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    });
    const result = await backup.exportBackup();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Backup export failed/);
  });
});

describe('BackupService – import', () => {
  it('cancelling returns {ok:false}', async () => {
    const { backup } = setup({
      showSaveDialog: async () => ({ canceled: true }),
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    });
    expect(await backup.importBackup()).toEqual({ ok: false });
  });

  it('imports a valid backup: replaces config (preserving hudOpen), imports valid builds, skips invalid', async () => {
    const file = `${dir}/import.json`;
    const exportCfg = {
      version: 1,
      locale: 'en',
      theme: { mode: 'light', accent: 'crimson', density: 'compact' },
      notifications: { desktop: false, sound: false, quietHoursEnabled: true, quietFrom: '23:00', quietTo: '07:00' },
      discord: { enabled: true, hasWebhook: true },
      game: { executablePath: '', extraArgs: '-windowed', presets: [], activePresetId: null, autoLogin: false, email: '', characterName: '', autoRestartOnCrash: false, maxAutoRestarts: 1, detectPatches: false },
      trade: { autoConnect: false, kamadan: false, ascalon: true, historyLimit: 1000, traderRefreshSeconds: 60, alerts: [], quoteWatchlist: ['0b0399'] },
      events: { enabled: false, notifyOnStart: false, notifyMinutesBefore: 5 },
      api: { mode: 'off', bridge: { enabled: false, injectOnLaunch: false, pollIntervalMs: 2000, entityRange: 900, maxEntities: 50 } },
      window: { sidebarCollapsed: true, onboardingDone: true, lastView: 'trade', hudOpen: false },
    };
    const payload = {
      format: 'gw-reforged-backup',
      version: 1,
      exportedAt: '2026-12-01T00:00:00.000Z',
      config: exportCfg,
      builds: [
        { id: 'b1', ...sampleBuild, name: 'Valid One', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' },
        { id: 'b2', name: 'Invalid', primary: 99, secondary: 0, attributes: [], skills: [], notes: '', tags: [] },
        { id: 'b3', ...sampleBuild, name: 'Valid Two' },
      ],
    };
    const { writeFileSync } = await import('node:fs');
    writeFileSync(file, JSON.stringify(payload), 'utf8');
    const { backup, configService, buildsService, setWebhook } = setup({
      showSaveDialog: async () => ({ canceled: true }),
      showOpenDialog: async () => ({ canceled: false, filePaths: [file] }),
    });
    // Current HUD state must be preserved across import.
    configService.update({ window: { hudOpen: true } });
    setWebhook(false);

    const result = await backup.importBackup();
    expect(result.ok).toBe(true);
    const cfg = result.config as AppConfig;
    expect(cfg.locale).toBe('en');
    expect(cfg.theme).toEqual({ mode: 'light', accent: 'crimson', density: 'compact', fontScale: 1 });
    expect(cfg.trade.historyLimit).toBe(1000);
    expect(cfg.api).toEqual({ mode: 'off', bridge: { enabled: false, injectOnLaunch: false, pollIntervalMs: 2000, entityRange: 900, maxEntities: 50 } });
    expect(cfg.window.hudOpen).toBe(true); // preserved from current config
    expect(cfg.window.sidebarCollapsed).toBe(true);
    expect(cfg.discord.enabled).toBe(true);
    expect(cfg.discord.hasWebhook).toBe(false); // derived from secrets, ignores file
    expect(configService.getConfig().locale).toBe('en');

    const builds = buildsService.getState().builds;
    expect(builds.map((b) => b.name).sort()).toEqual(['Valid One', 'Valid Two']);
    const one = builds.find((b) => b.id === 'b1') as BuildRecord;
    expect(one.createdAt).toBe('2026-01-01T00:00:00.000Z');
    expect(one.updatedAt).toBe('2026-01-02T00:00:00.000Z');
  });

  const badPayloads: Array<[string, unknown, RegExp]> = [
    ['invalid JSON', '{ not json', /not valid JSON/],
    ['not an object', '[]', /Invalid backup file/],
    ['unknown format', { format: 'other', version: 1, config: {}, builds: [] }, /unknown format/],
    ['unsupported version', { format: 'gw-reforged-backup', version: 2, config: {}, builds: [] }, /Unsupported backup version/],
    ['missing config', { format: 'gw-reforged-backup', version: 1, builds: [] }, /config is missing/],
    ['builds not array', { format: 'gw-reforged-backup', version: 1, config: {}, builds: {} }, /builds must be a list/],
  ];

  for (const [label, payload, pattern] of badPayloads) {
    it(`rejects: ${label}`, async () => {
      const file = `${dir}/bad.json`;
      const { writeFileSync } = await import('node:fs');
      writeFileSync(file, typeof payload === 'string' ? payload : JSON.stringify(payload), 'utf8');
      const { backup, configService } = setup({
        showSaveDialog: async () => ({ canceled: true }),
        showOpenDialog: async () => ({ canceled: false, filePaths: [file] }),
      });
      const before = configService.getConfig();
      const result = await backup.importBackup();
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(pattern);
      expect(configService.getConfig()).toEqual(before);
    });
  }

  it('returns an error when the selected file cannot be read', async () => {
    const { backup } = setup({
      showSaveDialog: async () => ({ canceled: true }),
      showOpenDialog: async () => ({ canceled: false, filePaths: [`${dir}/missing.json`] }),
    });
    const result = await backup.importBackup();
    expect(result).toEqual({ ok: false, error: 'Unable to read the selected backup file' });
  });

  it('accepts an old backup with a legacy config block: strips it silently, keeps current HUD state', async () => {
    const file = `${dir}/legacy.json`;
    const { writeFileSync } = await import('node:fs');
    const legacyBlock = ['day', 'break'].join('');
    const legacy = {
      version: 1,
      locale: 'en',
      theme: { mode: 'light', accent: 'azure', density: 'comfortable' },
      api: { mode: 'auto' },
      [legacyBlock]: { autoDiscover: true, manualUrl: 'http://localhost:5080', pollIntervalMs: 2000, hudOpen: false },
      window: { sidebarCollapsed: false, onboardingDone: true, lastView: 'live' },
    };
    writeFileSync(
      file,
      JSON.stringify({ format: 'gw-reforged-backup', version: 1, exportedAt: '2026-01-01T00:00:00.000Z', config: legacy, builds: [] }),
      'utf8',
    );
    const { backup, configService, log } = setup({
      showSaveDialog: async () => ({ canceled: true }),
      showOpenDialog: async () => ({ canceled: false, filePaths: [file] }),
    });
    configService.update({ window: { hudOpen: true } });
    const result = await backup.importBackup();
    expect(result.ok).toBe(true);
    const cfg = result.config as AppConfig;
    // Legacy mode key 'auto' migrates to 'bridge'; old block is stripped without warnings.
    expect(cfg.api.mode).toBe('bridge');
    expect(Object.prototype.hasOwnProperty.call(cfg, legacyBlock)).toBe(false);
    // HUD visibility always comes from the current runtime config, not the backup.
    expect(cfg.window.hudOpen).toBe(true);
    expect(cfg.window.lastView).toBe('live');
    expect(log.warns.filter((w) => /Backup config:/.test(w))).toEqual([]);
  });

  it('tolerates a backup with a partial/invalid config by sanitizing it', async () => {
    const file = `${dir}/partial.json`;
    const { writeFileSync } = await import('node:fs');
    writeFileSync(
      file,
      JSON.stringify({
        format: 'gw-reforged-backup',
        version: 1,
        config: { locale: 'xx', theme: { mode: 'light' }, game: { maxAutoRestarts: 99 } },
        builds: [],
      }),
      'utf8',
    );
    const { backup } = setup({
      showSaveDialog: async () => ({ canceled: true }),
      showOpenDialog: async () => ({ canceled: false, filePaths: [file] }),
    });
    const result = await backup.importBackup();
    expect(result.ok).toBe(true);
    expect(result.config?.locale).toBe('de');
    expect(result.config?.theme.mode).toBe('light');
    expect(result.config?.game.maxAutoRestarts).toBe(5);
    expect(result.config?.trade.historyLimit).toBe(5000);
  });
});

describe('BackupService - atomic import (P2-4)', () => {
  const sampleBackup = {
    format: 'gw-reforged-backup',
    version: 1,
    exportedAt: '2026-12-01T00:00:00.000Z',
    config: {
      version: 1,
      locale: 'en',
      theme: { mode: 'light', accent: 'crimson', density: 'compact' },
      window: { sidebarCollapsed: true, onboardingDone: true, lastView: 'trade', hudOpen: false },
      game: { savedCharacterNames: ['Hero'] },
    },
    builds: [{ id: 'from-backup', ...sampleBuild, name: 'From Backup', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' }],
  };

  it('keeps config and builds unchanged when builds.json cannot be written', async () => {
    const fs = await import('node:fs');
    const backupFile = `${dir}/backup.json`;
    fs.writeFileSync(backupFile, JSON.stringify(sampleBackup), 'utf8');
    const { backup, configService, buildsService, events } = setup({
      showSaveDialog: async () => ({ canceled: true }),
      showOpenDialog: async () => ({ canceled: false, filePaths: [backupFile] }),
    });
    buildsService.save({ ...sampleBuild, name: 'Existing Build' });
    const configBefore = configService.getConfig();
    const buildsBefore = buildsService.getState().builds;
    const configFileBefore = fs.readFileSync(configService.filePath, 'utf8');
    const buildsPath = buildsService.filePath;
    const buildsFileBefore = fs.readFileSync(buildsPath, 'utf8');
    const eventsBefore = events.length;

    // Make every builds.json write fail: replace the file with a directory.
    fs.rmSync(buildsPath);
    fs.mkdirSync(buildsPath);

    const result = await backup.importBackup();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Failed to save imported builds/);
    expect(configService.getConfig()).toEqual(configBefore);
    expect(buildsService.getState().builds).toEqual(buildsBefore);
    expect(fs.readFileSync(configService.filePath, 'utf8')).toBe(configFileBefore);
    expect(events.length).toBe(eventsBefore); // no config:changed / builds:state emitted

    // Once writes work again the import replaces both config and builds.
    fs.rmSync(buildsPath, { recursive: true, force: true });
    fs.writeFileSync(buildsPath, buildsFileBefore, 'utf8');
    const ok = await backup.importBackup();
    expect(ok.ok).toBe(true);
    expect(ok.config?.locale).toBe('en');
    expect(ok.config?.game.savedCharacterNames).toEqual(['Hero']);
    expect(buildsService.getState().builds.map((b) => b.name)).toEqual(['From Backup']);
  });

  it('rolls builds back when the config replacement fails afterwards', async () => {
    const fs = await import('node:fs');
    const backupFile = `${dir}/backup.json`;
    fs.writeFileSync(backupFile, JSON.stringify(sampleBackup), 'utf8');
    const { backup, configService, buildsService, events } = setup({
      showSaveDialog: async () => ({ canceled: true }),
      showOpenDialog: async () => ({ canceled: false, filePaths: [backupFile] }),
    });
    buildsService.save({ ...sampleBuild, name: 'Existing Build' });
    const configBefore = configService.getConfig();
    const buildsBefore = buildsService.getState().builds;
    const buildsFileBefore = fs.readFileSync(buildsService.filePath, 'utf8');
    const configFileBefore = fs.readFileSync(configService.filePath, 'utf8');

    (configService as unknown as { replaceConfig: () => never }).replaceConfig = () => {
      throw new Error('config disk full');
    };
    const result = await backup.importBackup();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/config disk full/);
    expect(configService.getConfig()).toEqual(configBefore);
    expect(buildsService.getState().builds).toEqual(buildsBefore);
    expect(fs.readFileSync(buildsService.filePath, 'utf8')).toBe(buildsFileBefore);
    expect(fs.readFileSync(configService.filePath, 'utf8')).toBe(configFileBefore);
    expect(events.filter((e) => e.event === 'config:changed')).toHaveLength(0);
  });
});
