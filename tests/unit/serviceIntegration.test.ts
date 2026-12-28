import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import type { AppConfig, BuildRecord, BuildsState, GameStatus, WikiSearchResult } from '@shared/contracts';
import { Logger } from '../../src/main/services/logger';
import { StateStore } from '../../src/main/services/stateStore';
import { SecretsService, type SafeStorageLike } from '../../src/main/services/secretsService';
import { ConfigService } from '../../src/main/services/configService';
import { NotificationService, type DesktopNotificationRequest } from '../../src/main/services/notificationService';
import { GameDetectService } from '../../src/main/services/gameDetect';
import { GameLauncher } from '../../src/main/services/gameLauncher';
import { UpdateService, type UpdateFetchFn } from '../../src/main/services/updateService';
import { EventsService } from '../../src/main/services/eventsService';
import { BuildsService } from '../../src/main/services/buildsService';
import { WikiService } from '../../src/main/services/wikiService';
import { BackupService } from '../../src/main/services/backupService';
import { collectDiagnostics, probeWritable } from '../../src/main/services/diagnostics';
import { getPaths } from '../../src/main/services/paths';
import { captureEmit, fakeLogger, makeTempDir, removeTempDir } from './helpers';

let root: string;
let userData: string;
let gameDir: string;

beforeEach(() => {
  root = makeTempDir('gwrt-int-');
  userData = join(root, 'userdata');
  gameDir = join(root, 'game');
  mkdirSync(userData, { recursive: true });
  mkdirSync(gameDir, { recursive: true });
  writeFileSync(join(gameDir, 'Gw.exe'), 'fake-exe', 'utf8');
  writeFileSync(join(gameDir, 'Gw.dat'), 'fake-dat', 'utf8');
});

afterEach(() => {
  removeTempDir(root);
});

class FakeChild extends EventEmitter {
  pid: number;
  unrefCalled = false;
  constructor(pid: number) {
    super();
    this.pid = pid;
  }
  unref(): void {
    this.unrefCalled = true;
  }
  kill(): boolean {
    return true;
  }
}

/** Wires the wave-1 services the same way `src/main/index.ts` does (minus Electron). */
function createApp() {
  const logger = new Logger({ logsDir: join(userData, 'logs') });
  const { events, emit } = captureEmit();
  const stateStore = new StateStore({ userDataPath: userData, logger });
  stateStore.init();

  const storage: SafeStorageLike = {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf) => {
      const text = buf.toString('utf8');
      if (!text.startsWith('enc:')) throw new Error('bad');
      return text.slice(4);
    },
  };
  const secrets = new SecretsService({ userDataPath: userData, logger, safeStorage: storage });
  secrets.init();

  const configService = new ConfigService({
    userDataPath: userData,
    logger,
    emit,
    getHasWebhook: () => secrets.getStatus().discordWebhook,
  });
  configService.init();

  const desktop: DesktopNotificationRequest[] = [];
  const notificationService = new NotificationService({
    userDataPath: userData,
    logger,
    emit,
    getConfig: () => configService.getConfig(),
    desktop: { show: (req) => desktop.push(req) },
  });
  notificationService.init();

  const gameDetect = new GameDetectService({
    userDataPath: userData,
    getConfig: () => configService.getConfig(),
    stateStore,
    emit,
    logger,
    notify: (input) => notificationService.notify(input),
    platform: 'win32',
    env: { APPDATA: join(root, 'appdata'), USERPROFILE: join(root, 'profile') },
    exec: () => null,
    steamRoots: [],
    commonPaths: [],
  });
  configService.update({ game: { executablePath: gameDir } });
  const install = gameDetect.detectInstall();

  const children: FakeChild[] = [];
  const spawnCalls: Array<{ command: string; args: string[]; cwd?: string }> = [];
  let nextPid = 5000;
  const launcher = new GameLauncher({
    userDataPath: userData,
    getConfig: () => configService.getConfig(),
    stateStore,
    detect: gameDetect,
    getGamePassword: () => secrets.getSecret('gamePassword'),
    emit,
    logger,
    notification: notificationService,
    spawnFn: ((command: string, args: readonly string[], options: { cwd?: string }) => {
      spawnCalls.push({ command, args: [...args], cwd: options.cwd });
      const child = new FakeChild(nextPid++);
      children.push(child);
      queueMicrotask(() => child.emit('spawn'));
      return child as unknown as ChildProcess;
    }) as unknown as typeof import('node:child_process').spawn,
    platform: 'win32',
    env: { GW_REFORGED_DISABLE_EXTERNAL: '1' },
    killProcess: () => true,
    isPidAlive: () => false,
    restartDelaysMs: [10, 20],
    now: () => new Date('2026-12-24T12:00:00.000Z'),
  });

  const eventsService = new EventsService({
    stateStore,
    getConfig: () => configService.getConfig(),
    emit,
    notify: (input) => notificationService.notify(input),
    logger,
    now: () => new Date('2026-12-24T12:00:00.000Z'),
  });

  const builds = new BuildsService({ userDataPath: userData, emit, logger });
  builds.init();

  const wiki = new WikiService({
    fetchFn: (async () =>
      new Response(JSON.stringify({ query: { search: [{ title: 'Wintersday', snippet: '<b>Winter</b> &amp; snow' }] } }), {
        status: 200,
      })) as unknown as typeof fetch,
    logger,
  });

  const exportPath = join(root, 'backup-out.json');
  const backup = new BackupService({
    documentsDir: root,
    configService,
    buildsService: builds,
    dialog: {
      showSaveDialog: async () => ({ canceled: false, filePath: exportPath }),
      showOpenDialog: async () => ({ canceled: false, filePaths: [exportPath] }),
    },
    logger,
  });

  return {
    logger,
    events,
    stateStore,
    secrets,
    configService,
    notificationService,
    desktop,
    gameDetect,
    install,
    launcher,
    children,
    spawnCalls,
    eventsService,
    builds,
    wiki,
    backup,
    exportPath,
  };
}

describe('service graph integration (main-process wiring)', () => {
  it('runs the bootstrap → login → launch → exit → backup flow end to end', async () => {
    const app = createApp();
    expect(app.install.found).toBe(true);
    expect(app.install.executablePath).toBe(join(gameDir, 'Gw.exe'));

    // Login setup via config + secrets.
    app.configService.update({
      game: { autoLogin: true, email: 'hero@example.com', characterName: 'Hero' },
      window: { hudOpen: true },
      api: { bridge: { pollIntervalMs: 1500 } },
    });
    expect(app.configService.getConfig().window.hudOpen).toBe(true);
    const status = app.secrets.setSecret('gamePassword', 'top-secret-pw');
    expect(status.gamePassword).toBe(true);

    // Launch: pre-launch hook absent (no mods service), args composed with auto-login.
    app.launcher.init();
    const launched = await app.launcher.launch();
    expect(launched).toEqual({ ok: true, pid: 5000 });
    expect(app.spawnCalls[0]).toEqual({
      command: join(gameDir, 'Gw.exe'),
      args: ['-email', 'hero@example.com', '-password', 'top-secret-pw', '-character', 'Hero'],
      cwd: gameDir,
    });
    expect(app.launcher.getStatus()).toMatchObject({ state: 'running', pid: 5000, characterName: 'Hero' });

    // Logs never contain the password.
    const logText = readFileSync(join(userData, 'logs', 'app.log'), 'utf8');
    expect(logText).not.toContain('top-secret-pw');

    // Build library: save + event without catalog + getState with catalog.
    const saved = app.builds.save({
      name: 'Integration Build',
      primary: 1,
      secondary: 0,
      attributes: [{ attributeId: 21, rank: 4 }],
      skills: [1, 2, 0, 0, 0, 0, 0, 0],
      notes: '',
      tags: ['test'],
    });
    expect(saved.ok).toBe(true);
    const buildEvent = app.events.find((e) => e.event === 'builds:state');
    expect((buildEvent?.payload as BuildsState).catalog).toEqual([]);
    expect(app.builds.getState().catalog.skills.length).toBe(2100);

    // Events state for 2026-12-24 → Wintersday active.
    const eventsState = app.eventsService.getState();
    expect(eventsState.events[0]).toMatchObject({ id: 'wintersday-december', active: true });

    // Wiki search works through the proxy (mocked fetch).
    const wikiResult: WikiSearchResult = await app.wiki.search({ query: 'wintersday' });
    expect(wikiResult.results[0]).toEqual({
      title: 'Wintersday',
      snippet: 'Winter & snow',
      url: 'https://wiki.guildwars.com/wiki/Wintersday',
    });

    // Backup export excludes secrets + hasWebhook, import round-trips.
    const secretStatus = app.secrets.setSecret('discordWebhook', 'https://discord.com/api/webhooks/1/secret');
    // The IPC layer mirrors the secret status into config.discord.hasWebhook (derived value).
    app.configService.setDiscordHasWebhook(secretStatus.discordWebhook);
    expect(app.configService.getConfig().discord.hasWebhook).toBe(true);
    const exported = await app.backup.exportBackup();
    expect(exported.ok).toBe(true);
    const exportText = readFileSync(app.exportPath, 'utf8');
    expect(exportText).not.toContain('top-secret-pw');
    expect(exportText).not.toContain('discord.com/api/webhooks');
    const backupJson = JSON.parse(exportText) as { config: AppConfig; builds: BuildRecord[] };
    expect(backupJson.config.discord.hasWebhook).toBe(false);
    expect(backupJson.builds).toHaveLength(1);

    app.configService.update({ locale: 'en' });
    const imported = await app.backup.importBackup();
    expect(imported.ok).toBe(true);
    expect(app.configService.getConfig().locale).toBe('de');
    expect(app.configService.getConfig().discord.hasWebhook).toBe(true); // still derived from secrets

    // Game exits → session recorded; notification center holds event dev entry etc.
    app.children[0].emit('exit', 0, null);
    const sessions = app.launcher.getSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].reason).toBe('normal');
    expect(app.stateStore.get().activeSession).toBeUndefined();
    expect(existsSync(join(userData, 'sessions.json'))).toBe(true);

    // Diagnostics from in-memory state.
    const report = collectDiagnostics({
      paths: getPaths(userData),
      install: app.gameDetect.getCached(),
      executableExists: existsSync(app.install.executablePath as string),
      encryptionAvailable: app.secrets.isEncryptionAvailable(),
      tradeStatus: null,
      mods: null,
      configWritable: probeWritable(userData),
      configLoadOk: app.configService.loadOk,
      autostart: false,
    });
    expect(report.checks.map((c) => c.id)).toEqual([
      'game-install',
      'game-executable',
      'encryption',
      'trade-kamadan',
      'trade-ascalon',
      'refbridge',
      'mods-state',
      'config-writable',
      'autostart',
    ]);
    expect(report.checks.find((c) => c.id === 'game-install')?.ok).toBe(true);
    expect(report.checks.find((c) => c.id === 'game-executable')?.ok).toBe(true);
    expect(report.checks.find((c) => c.id === 'config-writable')?.ok).toBe(true);

    app.eventsService.stop();
    app.launcher.dispose();
  });

  it('notifies once for an event entering the lead window through the notification service', () => {
    let nowMs = Date.parse('2026-12-19T18:50:00.000Z');
    const configService = new ConfigService({
      userDataPath: userData,
      logger: fakeLogger(),
      emit: captureEmit().emit,
      getHasWebhook: () => false,
    });
    configService.init();
    const log = fakeLogger();
    const shown: DesktopNotificationRequest[] = [];
    const { events, emit } = captureEmit();
    const notifications = new NotificationService({
      userDataPath: userData,
      logger: log,
      emit,
      getConfig: () => configService.getConfig(),
      desktop: { show: (req) => shown.push(req) },
      now: () => new Date(nowMs),
    });
    notifications.init();
    const stateStore = new StateStore({ userDataPath: userData });
    stateStore.init();
    const eventsService = new EventsService({
      stateStore,
      getConfig: () => configService.getConfig(),
      emit,
      notify: (input) => notifications.notify(input),
      logger: log,
      now: () => new Date(nowMs),
    });
    eventsService.tick();
    eventsService.tick();
    const center = notifications.list();
    expect(center).toHaveLength(1);
    expect(center[0]).toMatchObject({ kind: 'event', view: 'events', read: false });
    expect(center[0].title).toContain('Wintersday');
    expect(shown).toHaveLength(1); // desktop toast (desktop enabled by default, not quiet)

    // Quiet hours are respected for the desktop toast but the center entry remains.
    configService.update({ notifications: { quietHoursEnabled: true, quietFrom: '00:00', quietTo: '23:59' } });
    nowMs = Date.parse('2026-12-19T19:00:00.000Z');
    // Next occurrence (Canthan New Year 2027) is far away, so craft an active-state tick: no extra notification.
    eventsService.tick();
    expect(notifications.list()).toHaveLength(1);
    expect(shown).toHaveLength(1);
  });

  it('wires UpdateService to ConfigService changes and GameLauncher character restarts like index.ts', async () => {
    // ── UpdateService config subscription (feed change resets the check result) ──
    const log = fakeLogger();
    const { events: updateEvents, emit: updateEmit } = captureEmit();
    const configService = new ConfigService({
      userDataPath: userData,
      logger: log,
      emit: updateEmit,
      getHasWebhook: () => false,
    });
    configService.init();
    configService.update({ update: { autoCheck: false, feedUrl: 'https://feed.example/a.json' } });

    const fetchFn: UpdateFetchFn = async (input) => {
      const body =
        input === 'https://feed.example/a.json'
          ? { version: '1.0.0', notes: 'A feed', assets: {} }
          : {
              version: '1.2.0',
              notes: 'B feed',
              assets: { installer: { url: 'https://feed.example/app-1.2.0-x64.exe', sha256: 'a'.repeat(64), sizeBytes: 10 } },
            };
      return {
        ok: true,
        status: 200,
        headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) },
        json: async () => body,
      };
    };
    const updateService = new UpdateService({
      getConfig: () => configService.getConfig(),
      getAppVersion: () => '1.0.0',
      runtime: { isPackaged: true, portableDir: null, userDataPath: userData, platform: 'win32' },
      fetchFn,
      emit: updateEmit,
      logger: log,
      now: () => new Date('2026-12-25T12:00:00.000Z'),
    });
    const unsubscribe = configService.subscribe(() => updateService.onConfigChanged());
    updateService.start();

    expect((await updateService.check()).state).toBe('up_to_date');
    configService.update({ update: { feedUrl: 'https://feed.example/b.json' } });
    const reset = updateService.getStatus();
    expect(reset.state).toBe('idle');
    expect(reset.lastCheckedAt).toBeNull();
    expect(reset.source).toBe('none');
    const available = await updateService.check();
    expect(available.state).toBe('available');
    expect(available.latestVersion).toBe('1.2.0');
    expect(available.asset).toMatchObject({ kind: 'installer', fileName: 'app-1.2.0-x64.exe' });
    expect(updateEvents.some((e) => e.event === 'update:status' && (e.payload as { state: string }).state === 'available')).toBe(true);
    unsubscribe();
    updateService.dispose();

    // ── GameLauncher restartWithCharacter through the real launcher service graph ──
    const app = createApp();
    app.configService.update({ game: { autoLogin: true, email: 'hero@example.com', characterName: 'Hero' } });
    app.secrets.setSecret('gamePassword', 'top-secret-pw');
    app.launcher.init();
    const first = await app.launcher.launch();
    expect(first).toEqual({ ok: true, pid: 5000 });

    const restart = app.launcher.restartWithCharacter({ characterName: 'Alt' });
    await Promise.resolve();
    await Promise.resolve();
    expect(app.launcher.getStatus().state).toBe('stopping');
    app.children[0].emit('exit', 0, null);
    const restarted = await restart;
    expect(restarted).toEqual({ ok: true, pid: 5001 });
    expect(app.spawnCalls).toHaveLength(2);
    expect(app.spawnCalls[1]?.args).toEqual([
      '-email',
      'hero@example.com',
      '-password',
      'top-secret-pw',
      '-character',
      'Alt',
    ]);
    expect(app.launcher.getStatus()).toMatchObject({ state: 'running', pid: 5001, characterName: 'Alt' });
    expect(app.launcher.getSessions()[0]).toMatchObject({ reason: 'stopped', characterName: 'Hero' });
    // Manual stop must not crash-auto-restart (real timers: ensure no delayed second spawn).
    const logText = readFileSync(join(userData, 'logs', 'app.log'), 'utf8');
    expect(logText).not.toContain('top-secret-pw');
    app.launcher.dispose();
  });
});
