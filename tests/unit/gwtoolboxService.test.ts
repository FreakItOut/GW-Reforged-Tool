import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_WORLD_COMPLETION_SETTINGS,
  GWTOOLBOX_PROFILE_ENV,
  GWTOOLBOX_RUNNING_ERROR,
  GWToolboxService,
  PLUGIN_FILE_RE,
  pluginId,
  sanitizeWorldCompletionSettings,
} from '../../src/main/services/gwtoolboxService';
import { makeTempDir, removeTempDir } from './helpers';

let root: string;

beforeEach(() => {
  root = makeTempDir('gwrt-gwt-');
});

afterEach(() => {
  removeTempDir(root);
});

interface ProfileOptions {
  createPluginsDir?: boolean;
  createConfigsDir?: boolean;
  dlls?: Record<string, number>;
  pluginsJson?: unknown;
  worldJson?: unknown;
  hasPluginConfig?: boolean;
}

let profileSeq = 0;

function makeProfile(options: ProfileOptions = {}): { profileDir: string; pluginsDir: string; configPath: string; worldPath: string } {
  const profileDir = join(root, `profile-${++profileSeq}`);
  const pluginsDir = join(profileDir, 'plugins');
  const configPath = join(profileDir, 'configs', 'default', 'modules', 'Plugins.json');
  const worldPath = join(pluginsDir, 'World Completion.json');
  mkdirSync(profileDir, { recursive: true });
  if (options.createPluginsDir !== false) {
    mkdirSync(pluginsDir, { recursive: true });
    const dlls = options.dlls ?? { 'AutoLoot.dll': 16, 'World Completion.dll': 32 };
    for (const [name, size] of Object.entries(dlls)) {
      writeFileSync(join(pluginsDir, name), Buffer.alloc(size, 7));
    }
  }
  if (options.createConfigsDir !== false) {
    mkdirSync(join(profileDir, 'configs', 'default', 'modules'), { recursive: true });
    if (options.pluginsJson !== undefined) {
      writeFileSync(configPath, typeof options.pluginsJson === 'string' ? options.pluginsJson : JSON.stringify(options.pluginsJson), 'utf8');
    }
    if (options.hasPluginConfig !== false) {
      mkdirSync(join(profileDir, 'configs', 'default', 'plugins'), { recursive: true });
      writeFileSync(join(profileDir, 'configs', 'default', 'plugins', 'World Completion.json'), '{"x":1}', 'utf8');
    }
  }
  if (options.worldJson !== undefined) {
    writeFileSync(worldPath, typeof options.worldJson === 'string' ? options.worldJson : JSON.stringify(options.worldJson), 'utf8');
  }
  return { profileDir, pluginsDir, configPath, worldPath };
}

describe('GWToolboxService – profile resolution', async () => {
  it('prefers explicit profileDir, then env override, then Documents/GWToolboxpp/<hostname>', async () => {
    const envDir = join(root, 'from-env');
    const docs = join(root, 'Documents');
    expect(new GWToolboxService({ profileDir: join(root, 'explicit'), env: { [GWTOOLBOX_PROFILE_ENV]: envDir }, documentsDir: docs, hostname: 'host' }).resolveProfileDir()).toBe(
      join(root, 'explicit'),
    );
    expect(new GWToolboxService({ env: { [GWTOOLBOX_PROFILE_ENV]: ` ${envDir} ` }, documentsDir: docs, hostname: 'host' }).resolveProfileDir()).toBe(envDir);
    expect(new GWToolboxService({ env: {}, documentsDir: docs, hostname: 'host' }).resolveProfileDir()).toBe(join(docs, 'GWToolboxpp', 'host'));
    expect(new GWToolboxService({ env: {}, documentsDir: null }).resolveProfileDir()).toBeNull();
  });

  it('reports unavailable with a clear error when no profile is found or the folder lacks plugins/ and configs/', async () => {
    const noDir = new GWToolboxService({ profileDir: join(root, 'missing'), env: {} }).getState();
    expect(noDir).toMatchObject({ available: false, profileDir: null, pluginsDir: null, configPath: null, plugins: [], worldCompletion: null });
    expect(noDir.error).toMatch(/not found/i);

    const emptyDir = join(root, 'empty-profile');
    mkdirSync(emptyDir, { recursive: true });
    const empty = new GWToolboxService({ profileDir: emptyDir, env: {} }).getState();
    expect(empty.available).toBe(false);
    expect(empty.error).toMatch(/not found/i);

    const unresolved = new GWToolboxService({ env: {}, documentsDir: null }).getState();
    expect(unresolved).toMatchObject({ available: false, profileDir: null });
    expect(unresolved.error).toMatch(/resolved/i);
  });

  it('is available with only plugins/ or only configs/', async () => {
    const pluginsOnly = makeProfile({ createConfigsDir: false, createPluginsDir: true });
    const service = new GWToolboxService({ profileDir: pluginsOnly.profileDir, env: {} });
    const state = service.getState();
    expect(state.available).toBe(true);
    expect(state.plugins).toHaveLength(2);
    expect(state.configPath).toBe(pluginsOnly.configPath);
    expect(state.error).toBeNull();

    const configsOnly = join(root, 'configs-only');
    mkdirSync(join(configsOnly, 'configs'), { recursive: true });
    const only = new GWToolboxService({ profileDir: configsOnly, env: {} }).getState();
    expect(only.available).toBe(true);
    expect(only.plugins).toEqual([]);
  });
});

describe('GWToolboxService – getState', async () => {
  it('lists DLLs sorted with size, modifiedAt, enabled flag and config presence', async () => {
    const p = makeProfile({
      dlls: { 'Zeta.dll': 5, 'alpha.dll': 7, 'World Completion.dll': 32 },
      pluginsJson: { enabled_plugins: ['World Completion', 'Missing'], other: true },
      worldJson: { 'World Completion': { optimization_quality: 2, randomized_restarts: 10, relaxation_passes: 4 } },
    });
    writeFileSync(join(p.pluginsDir, 'readme.txt'), 'not a plugin', 'utf8');
    mkdirSync(join(p.pluginsDir, 'Folder.dll'), { recursive: true });
    const state = new GWToolboxService({ profileDir: p.profileDir, env: {} }).getState();
    expect(state.available).toBe(true);
    expect(state.profileDir).toBe(p.profileDir);
    expect(state.plugins.map((x) => x.fileName)).toEqual(['alpha.dll', 'World Completion.dll', 'Zeta.dll']);
    const wc = state.plugins.find((x) => x.fileName === 'World Completion.dll')!;
    expect(wc).toMatchObject({ sizeBytes: 32, enabled: true, hasConfig: true });
    expect(typeof wc.modifiedAt).toBe('string');
    expect(state.plugins.find((x) => x.fileName === 'alpha.dll')).toMatchObject({ sizeBytes: 7, enabled: false, hasConfig: false });
    expect(state.worldCompletion).toEqual({ optimizationQuality: 2, randomizedRestarts: 10, relaxationPasses: 4 });
    expect(state.running).toBe(false);
    expect(state.error).toBeNull();
  });

  it('tolerates a missing Plugins.json (all plugins disabled) and clamps/defaults World Completion values', async () => {
    const p = makeProfile({
      worldJson: { 'World Completion': { optimization_quality: 9, randomized_restarts: -3, relaxation_passes: 999, extra: 'kept' }, top: 1 },
    });
    const state = new GWToolboxService({ profileDir: p.profileDir, env: {} }).getState();
    expect(state.available).toBe(true);
    expect(state.error).toBeNull();
    expect(state.plugins.every((x) => x.enabled === false)).toBe(true);
    expect(state.worldCompletion).toEqual({ optimizationQuality: 2, randomizedRestarts: 0, relaxationPasses: 32 });
  });

  it('returns defaults for a World Completion file with missing fields and null when the file is absent', async () => {
    const withEmpty = makeProfile({ worldJson: { 'World Completion': {} } });
    expect(new GWToolboxService({ profileDir: withEmpty.profileDir, env: {} }).getState().worldCompletion).toEqual(DEFAULT_WORLD_COMPLETION_SETTINGS);

    const noWorld = makeProfile();
    expect(existsSync(noWorld.worldPath)).toBe(false);
    expect(new GWToolboxService({ profileDir: noWorld.profileDir, env: {} }).getState().worldCompletion).toBeNull();
    expect(sanitizeWorldCompletionSettings({ optimization_quality: 1.4 })).toEqual({
      optimizationQuality: 1,
      randomizedRestarts: 0,
      relaxationPasses: 0,
    });
  });

  it('surfaces a corrupt Plugins.json as an error but still lists plugins', async () => {
    const p = makeProfile({ pluginsJson: '{ not json' });
    const state = new GWToolboxService({ profileDir: p.profileDir, env: {} }).getState();
    expect(state.available).toBe(true);
    expect(state.error).toMatch(/Plugins\.json/);
    expect(state.plugins).toHaveLength(2);
  });

  it('reports the running flag from the injected probe', async () => {
    const p = makeProfile({ pluginsJson: { enabled_plugins: [] } });
    const running = new GWToolboxService({ profileDir: p.profileDir, env: {}, isRunning: () => true }).getState();
    expect(running.running).toBe(true);
  });
});

describe('GWToolboxService – setPluginEnabled', async () => {
  it('enables a plugin, preserves unknown keys and creates a .bak of the previous file', async () => {
    const original = {
      enabled_plugins: ['Alpha'],
      some_setting: { nested: [1, 2, 3] },
      comments_like: 'keep me',
    };
    const p = makeProfile({ pluginsJson: original });
    const service = new GWToolboxService({ profileDir: p.profileDir, env: {} });
    const res = await service.setPluginEnabled({ fileName: 'World Completion.dll', enabled: true });
    expect(res.ok).toBe(true);
    expect(res.error).toBeUndefined();
    expect(res.state.plugins.find((x) => x.fileName === 'World Completion.dll')?.enabled).toBe(true);

    const written = JSON.parse(readFileSync(p.configPath, 'utf8')) as Record<string, unknown>;
    expect(written.enabled_plugins).toEqual(['Alpha', 'World Completion']);
    expect(written.some_setting).toEqual({ nested: [1, 2, 3] });
    expect(written.comments_like).toBe('keep me');
    // Previous content kept as <file>.bak; no temp files left behind.
    expect(JSON.parse(readFileSync(`${p.configPath}.bak`, 'utf8'))).toEqual(original);
    const leftovers = readdirSync(join(p.profileDir, 'configs', 'default', 'modules')).filter((f) => f.endsWith('.tmp'));
    expect(leftovers).toEqual([]);

    // Enabling twice does not duplicate the entry.
    const again = await service.setPluginEnabled({ fileName: 'World Completion.dll', enabled: true });
    expect(again.ok).toBe(true);
    expect((JSON.parse(readFileSync(p.configPath, 'utf8')) as { enabled_plugins: string[] }).enabled_plugins).toEqual(['Alpha', 'World Completion']);
  });

  it('disables a plugin regardless of how the enabled entry is spelled', async () => {
    const p = makeProfile({
      pluginsJson: { enabled_plugins: ['Alpha', 'world completion.dll', 'Other'], keep: true },
    });
    const service = new GWToolboxService({ profileDir: p.profileDir, env: {} });
    const res = await service.setPluginEnabled({ fileName: 'World Completion.dll', enabled: false });
    expect(res.ok).toBe(true);
    const written = JSON.parse(readFileSync(p.configPath, 'utf8')) as { enabled_plugins: string[]; keep: boolean };
    expect(written.enabled_plugins).toEqual(['Alpha', 'Other']);
    expect(written.keep).toBe(true);
    expect(res.state.plugins.find((x) => x.fileName === 'World Completion.dll')?.enabled).toBe(false);
  });

  it('creates Plugins.json (and directories) when the file is missing', async () => {
    const p = makeProfile({ pluginsJson: undefined });
    const service = new GWToolboxService({ profileDir: p.profileDir, env: {} });
    expect(existsSync(p.configPath)).toBe(false);
    const res = await service.setPluginEnabled({ fileName: 'AutoLoot.dll', enabled: true });
    expect(res.ok).toBe(true);
    expect(JSON.parse(readFileSync(p.configPath, 'utf8'))).toEqual({ enabled_plugins: ['AutoLoot'] });
    expect(existsSync(`${p.configPath}.bak`)).toBe(false);
  });

  it('rejects invalid payloads, traversal file names, non-DLL names and unknown plugins without writing', async () => {
    const p = makeProfile({ pluginsJson: { enabled_plugins: [] } });
    const before = readFileSync(p.configPath, 'utf8');
    const service = new GWToolboxService({ profileDir: p.profileDir, env: {} });
    for (const fileName of ['../evil.dll', 'sub/dir.dll', 'sub\\dir.dll', 'evil.exe', 'autoexec.bat', '', '   ', 'a\n.dll']) {
      expect(PLUGIN_FILE_RE.test(fileName), fileName).toBe(false);
      const res = await service.setPluginEnabled({ fileName, enabled: true });
      expect(res.ok, fileName).toBe(false);
      expect(res.error).toBe('Invalid plugin file name');
      expect(res.state.available).toBe(true);
    }
    expect(await service.setPluginEnabled({ fileName: 'Missing.dll', enabled: true })).toMatchObject({ ok: false, error: 'Plugin not found' });
    expect(await service.setPluginEnabled({ fileName: 'AutoLoot.dll', enabled: 'yes' })).toMatchObject({ ok: false, error: 'Invalid enabled flag' });
    expect(await service.setPluginEnabled(null)).toMatchObject({ ok: false, error: 'Invalid plugin payload' });
    expect(await service.setPluginEnabled({ fileName: 123, enabled: true })).toMatchObject({ ok: false });
    expect(readFileSync(p.configPath, 'utf8')).toBe(before);
    expect(existsSync(`${p.configPath}.bak`)).toBe(false);
  });

  it('fails cleanly when the profile is unavailable or Plugins.json is corrupt', async () => {
    const unavailable = new GWToolboxService({ profileDir: join(root, 'nope'), env: {} });
    expect((await unavailable.setPluginEnabled({ fileName: 'AutoLoot.dll', enabled: true })).ok).toBe(false);

    const p = makeProfile({ pluginsJson: '{bad json' });
    const before = readFileSync(p.configPath, 'utf8');
    const res = await new GWToolboxService({ profileDir: p.profileDir, env: {} }).setPluginEnabled({ fileName: 'AutoLoot.dll', enabled: true });
    expect(res).toMatchObject({ ok: false, error: 'Plugins.json is not valid JSON' });
    expect(readFileSync(p.configPath, 'utf8')).toBe(before);
  });

  it('blocks writes while GWToolbox or the game is running and allows them when the probe is unknown', async () => {
    const p = makeProfile({ pluginsJson: { enabled_plugins: [] } });
    const before = readFileSync(p.configPath, 'utf8');
    const running = new GWToolboxService({ profileDir: p.profileDir, env: {}, isRunning: () => true });
    const res = await running.setPluginEnabled({ fileName: 'AutoLoot.dll', enabled: true });
    expect(res).toMatchObject({ ok: false, error: GWTOOLBOX_RUNNING_ERROR });
    expect(res.state.running).toBe(true);
    expect(readFileSync(p.configPath, 'utf8')).toBe(before);
    expect(existsSync(`${p.configPath}.bak`)).toBe(false);

    // A throwing / failing probe means "not confirmed running" → writes are allowed.
    const throwing = new GWToolboxService({
      profileDir: p.profileDir,
      env: {},
      isRunning: () => {
        throw new Error('tasklist failed');
      },
    });
    expect(throwing.getState().running).toBe(false);
    expect((await throwing.setPluginEnabled({ fileName: 'AutoLoot.dll', enabled: true })).ok).toBe(true);
  });
});

describe('GWToolboxService – setWorldCompletionSettings', async () => {
  it('writes settings while preserving unknown keys and creates a .bak backup', async () => {
    const original = {
      'World Completion': {
        optimization_quality: 0,
        randomized_restarts: 1,
        relaxation_passes: 2,
        extra_flag: 'keep',
        nested: { a: 1 },
      },
      other_plugin: { untouched: true },
    };
    const p = makeProfile({ worldJson: original, pluginsJson: { enabled_plugins: [] } });
    const service = new GWToolboxService({ profileDir: p.profileDir, env: {} });
    const res = await service.setWorldCompletionSettings({
      optimizationQuality: 2,
      randomizedRestarts: 12,
      relaxationPasses: 8,
    });
    expect(res.ok).toBe(true);
    expect(res.error).toBeUndefined();
    expect(res.state.worldCompletion).toEqual({ optimizationQuality: 2, randomizedRestarts: 12, relaxationPasses: 8 });

    const written = JSON.parse(readFileSync(p.worldPath, 'utf8')) as Record<string, unknown>;
    expect(written.other_plugin).toEqual({ untouched: true });
    expect(written['World Completion']).toEqual({
      optimization_quality: 2,
      randomized_restarts: 12,
      relaxation_passes: 8,
      extra_flag: 'keep',
      nested: { a: 1 },
    });
    expect(JSON.parse(readFileSync(`${p.worldPath}.bak`, 'utf8'))).toEqual(original);
  });

  it('clamps out-of-range integers into the allowed ranges', async () => {
    const p = makeProfile({ worldJson: { 'World Completion': { optimization_quality: 0, randomized_restarts: 0, relaxation_passes: 0 } } });
    const service = new GWToolboxService({ profileDir: p.profileDir, env: {} });
    const high = await service.setWorldCompletionSettings({ optimizationQuality: 99, randomizedRestarts: 1000, relaxationPasses: 500 });
    expect(high.ok).toBe(true);
    expect(high.state.worldCompletion).toEqual({ optimizationQuality: 2, randomizedRestarts: 64, relaxationPasses: 32 });
    const low = await service.setWorldCompletionSettings({ optimizationQuality: -5, randomizedRestarts: -1, relaxationPasses: -9 });
    expect(low.ok).toBe(true);
    expect(low.state.worldCompletion).toEqual({ optimizationQuality: 0, randomizedRestarts: 0, relaxationPasses: 0 });
    const stored = JSON.parse(readFileSync(p.worldPath, 'utf8')) as Record<string, Record<string, number>>;
    expect(stored['World Completion']).toEqual({ optimization_quality: 0, randomized_restarts: 0, relaxation_passes: 0 });
  });

  it('creates the file when missing and rejects non-integer / wrong-typed values', async () => {
    const p = makeProfile();
    const service = new GWToolboxService({ profileDir: p.profileDir, env: {} });
    const bad: unknown[] = [
      null,
      { optimizationQuality: 1.5, randomizedRestarts: 0, relaxationPasses: 0 },
      { optimizationQuality: '1', randomizedRestarts: 0, relaxationPasses: 0 },
      { optimizationQuality: 1, randomizedRestarts: Number.NaN, relaxationPasses: 0 },
      { optimizationQuality: 1, randomizedRestarts: 0, relaxationPasses: null },
      { optimizationQuality: 1, randomizedRestarts: 0 },
    ];
    for (const payload of bad) {
      const res = await service.setWorldCompletionSettings(payload);
      expect(res.ok, JSON.stringify(payload)).toBe(false);
      expect(typeof res.error).toBe('string');
    }
    expect(existsSync(p.worldPath)).toBe(false);

    const ok = await service.setWorldCompletionSettings({ optimizationQuality: 1, randomizedRestarts: 3, relaxationPasses: 4 });
    expect(ok.ok).toBe(true);
    expect(JSON.parse(readFileSync(p.worldPath, 'utf8'))).toEqual({
      'World Completion': { optimization_quality: 1, randomized_restarts: 3, relaxation_passes: 4 },
    });
  });

  it('blocks writes while running and refuses corrupt JSON or an unavailable profile', async () => {
    const corrupt = makeProfile({ worldJson: '{oops' });
    const service = new GWToolboxService({ profileDir: corrupt.profileDir, env: {} });
    expect(await service.setWorldCompletionSettings({ optimizationQuality: 1, randomizedRestarts: 1, relaxationPasses: 1 })).toMatchObject({
      ok: false,
      error: 'World Completion.json is not valid JSON',
    });
    expect(readFileSync(corrupt.worldPath, 'utf8')).toBe('{oops');

    const p = makeProfile();
    const running = new GWToolboxService({ profileDir: p.profileDir, env: {}, isRunning: () => true });
    expect(await running.setWorldCompletionSettings({ optimizationQuality: 1, randomizedRestarts: 1, relaxationPasses: 1 })).toMatchObject({
      ok: false,
      error: GWTOOLBOX_RUNNING_ERROR,
    });
    expect(existsSync(p.worldPath)).toBe(false);

    const unavailable = new GWToolboxService({ profileDir: join(root, 'missing'), env: {} });
    expect((await unavailable.setWorldCompletionSettings({ optimizationQuality: 1, randomizedRestarts: 1, relaxationPasses: 1 })).ok).toBe(false);
  });

  it('derives stable plugin ids from DLL names and enabled_plugins entries', async () => {
    expect(pluginId('World Completion.dll')).toBe('world completion');
    expect(pluginId('  World Completion.DLL ')).toBe('world completion');
    expect(pluginId('World Completion')).toBe('world completion');
  });
});

describe('GWToolboxService – async running probe (P2-3)', () => {
  it('getState() stays non-blocking with an async probe (cached flag), getStateAsync() awaits the fresh flag', async () => {
    const p = makeProfile({ pluginsJson: { enabled_plugins: [] } });
    let running = true;
    let probes = 0;
    const service = new GWToolboxService({
      profileDir: p.profileDir,
      env: {},
      isRunning: async () => {
        probes += 1;
        return running;
      },
    });
    // Sync read returns immediately with the cached flag (false) while the probe settles in background.
    const syncState = service.getState();
    expect(syncState.available).toBe(true);
    expect(syncState.running).toBe(false);
    expect(probes).toBe(1);

    expect((await service.getStateAsync()).running).toBe(true);
    running = false;
    expect((await service.getStateAsync()).running).toBe(false);
    expect(probes).toBeGreaterThanOrEqual(3);
  });

  it('mutations await the async probe and stay blocked while the game/toolbox is running', async () => {
    const p = makeProfile({ pluginsJson: { enabled_plugins: [] } });
    let running = true;
    const service = new GWToolboxService({ profileDir: p.profileDir, env: {}, isRunning: async () => running });
    const before = readFileSync(p.configPath, 'utf8');

    const blockedPlugin = await service.setPluginEnabled({ fileName: 'AutoLoot.dll', enabled: true });
    expect(blockedPlugin).toMatchObject({ ok: false, error: GWTOOLBOX_RUNNING_ERROR });
    expect(blockedPlugin.state.running).toBe(true);
    const blockedWc = await service.setWorldCompletionSettings({ optimizationQuality: 1, randomizedRestarts: 1, relaxationPasses: 1 });
    expect(blockedWc).toMatchObject({ ok: false, error: GWTOOLBOX_RUNNING_ERROR });
    expect(readFileSync(p.configPath, 'utf8')).toBe(before);
    expect(existsSync(p.worldPath)).toBe(false);
    expect(existsSync(`${p.configPath}.bak`)).toBe(false);

    running = false;
    const enabled = await service.setPluginEnabled({ fileName: 'AutoLoot.dll', enabled: true });
    expect(enabled.ok).toBe(true);
    expect(enabled.state.running).toBe(false);
    expect(enabled.state.plugins.find((x) => x.fileName === 'AutoLoot.dll')?.enabled).toBe(true);
    expect(JSON.parse(readFileSync(p.configPath, 'utf8'))).toEqual({ enabled_plugins: ['AutoLoot'] });
    const wc = await service.setWorldCompletionSettings({ optimizationQuality: 2, randomizedRestarts: 5, relaxationPasses: 3 });
    expect(wc.ok).toBe(true);
    expect(wc.state.worldCompletion).toEqual({ optimizationQuality: 2, randomizedRestarts: 5, relaxationPasses: 3 });
  });

  it('a rejecting async probe is treated as not confirmed running (writes allowed)', async () => {
    const p = makeProfile({ pluginsJson: { enabled_plugins: [] } });
    const service = new GWToolboxService({
      profileDir: p.profileDir,
      env: {},
      isRunning: async () => {
        throw new Error('tasklist failed');
      },
    });
    expect((await service.getStateAsync()).running).toBe(false);
    const res = await service.setPluginEnabled({ fileName: 'AutoLoot.dll', enabled: true });
    expect(res.ok).toBe(true);
  });
});
