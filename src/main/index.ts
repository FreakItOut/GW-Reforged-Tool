import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import {
  BrowserWindow,
  Notification,
  app,
  dialog,
  nativeTheme,
  safeStorage,
  shell,
} from 'electron';
import type { AppConfig, GameStatus, UpdateStatus } from '@shared/contracts';
import { isPortableWindowsRun, resolveWindowsAppUserModelId } from '@shared/domain/appIdentity';
import { shouldAutoMinimize } from '@shared/domain/autoMinimize';
import { resolveFirstRunLocale } from '@shared/domain/firstRunLocale';
import { registerIpc, broadcast, type IpcContext } from './ipc';
import { isDevEnvironment, setupAppMenu } from './menu';
import { WindowManager, hudAllowed } from './windows';
import { Logger } from './services/logger';
import { StateStore } from './services/stateStore';
import { SecretsService, type SafeStorageLike } from './services/secretsService';
import { ConfigService } from './services/configService';
import { NotificationService, type DesktopNotifier } from './services/notificationService';
import { GameDetectService } from './services/gameDetect';
import { GameLauncher } from './services/gameLauncher';
import { EventsService } from './services/eventsService';
import { BuildsService } from './services/buildsService';
import { WikiService } from './services/wikiService';
import { BackupService, type BackupDialogPort } from './services/backupService';
import { ModsService } from './services/modsService';
import { QuotesService } from './services/quotesService';
import { TradeService } from './services/tradeService';
import { GWToolboxService } from './services/gwtoolboxService';
import { BridgeService, BRIDGE_LAUNCH_INJECT_DELAY_MS } from './services/bridgeService';
import { UpdateService } from './services/updateService';
import { CharacterAutoEnterService } from './services/characterAutoEnter';
import { KeyboardLayoutGuard } from './services/keyboardLayoutGuard';
import { createHudController, type HudControllerLike } from './services/hudController';
import { cleanupPortableToastShortcut } from './services/portableShortcut';
import type { EmitFn } from './services/common';

// ─────────────────────────────────────────────────────────────────────────────
// Early setup: app identity, userData override (before lock/services), Windows AUMID
// ─────────────────────────────────────────────────────────────────────────────

app.setName('GW Reforged Tool');

const userDataOverride = process.env.GW_REFORGED_USER_DATA;
if (typeof userDataOverride === 'string' && userDataOverride.trim().length > 0) {
  const overrideDir = resolve(userDataOverride.trim());
  try {
    mkdirSync(overrideDir, { recursive: true });
    app.setPath('userData', overrideDir);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('Failed to apply GW_REFORGED_USER_DATA override:', err instanceof Error ? err.message : err);
  }
}

// Only the installed (NSIS) build uses the stable AUMID that matches electron-builder's appId and
// the Start Menu shortcut. Dev/E2E runs (electron.exe, out/) use `.dev`, and portable builds
// (packaged, but extracted to a random %TEMP% dir) use `.portable`, so Windows never caches the
// Electron icon or rewrites the installed shortcut for the stable identity.
const isPortable = isPortableWindowsRun(process.env);
const appUserModelId = resolveWindowsAppUserModelId(process.platform, app.isPackaged, isPortable);
if (appUserModelId) {
  app.setAppUserModelId(appUserModelId);
}

let windows: WindowManager | null = null;
let shutdownApp: (() => void) | null = null;
let tryInstallOnQuit: (() => boolean) | null = null;
let portableShortcutCleanupDone = false;

/**
 * Portable builds only: remove the transient `GW Reforged Tool Portable.lnk` that Electron's
 * toast activator creates in the Start Menu, and only if it still points at this (temporary)
 * portable executable. Runs at most once per process; never throws and never blocks exit.
 */
function cleanupPortableShortcutOnce(): void {
  if (portableShortcutCleanupDone) return;
  if (process.platform !== 'win32' || !isPortableWindowsRun(process.env)) return;
  portableShortcutCleanupDone = true;
  try {
    let appDataDir = '';
    try {
      appDataDir = app.getPath('appData');
    } catch {
      return;
    }
    cleanupPortableToastShortcut({
      env: process.env,
      platform: process.platform,
      appDataDir,
      execPath: process.execPath,
      exists: existsSync,
      readShortcut: (p) => shell.readShortcutLink(p),
      unlink: unlinkSync,
    });
  } catch {
    /* never block shutdown */
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    try {
      windows?.showMain();
    } catch {
      /* ignore */
    }
  });
  void startApplication();
}

async function startApplication(): Promise<void> {
  await app.whenReady();
  try {
    bootstrap();
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('Fatal startup error:', err);
    dialog.showErrorBox('GW Reforged Tool', `Startup failed: ${err instanceof Error ? err.message : String(err)}`);
    app.quit();
  }
}

function bootstrap(): void {
  const userDataPath = app.getPath('userData');
  mkdirSync(userDataPath, { recursive: true });
  const logsDir = join(userDataPath, 'logs');

  // ── 1. logger, state, secrets, config ────────────────────────────────────
  const logger = new Logger({ logsDir });
  logger.info(`Starting GW Reforged Tool ${app.getVersion()} (${process.platform}, Electron ${process.versions.electron})`);
  if (process.platform === 'win32' && appUserModelId) {
    logger.info(
      `Windows AppUserModelId: ${appUserModelId} (packaged=${app.isPackaged}, portable=${isPortable})`,
    );
  }

  process.on('uncaughtException', (err) => {
    logger.error(`Uncaught exception: ${err.message}`, err.stack);
  });
  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled rejection', reason instanceof Error ? (reason.stack ?? reason.message) : String(reason));
  });

  const stateStore = new StateStore({ userDataPath, logger });
  stateStore.init();

  // Tray snapshot must exist before the launcher emits its first status.
  let lastGameState: GameStatus = {
    state: 'stopped',
    pid: null,
    executablePath: null,
    startedAt: null,
    external: false,
    characterName: null,
    autoRestarts: 0,
  };
  let lastUpdateStatus: UpdateStatus | null = null;
  let refreshTray: (config: AppConfig, game: GameStatus, updateStatus?: UpdateStatus | null) => void =
    () => undefined;
  let minimizeMain: () => void = () => undefined;

  // Services referenced lazily from the emit wrapper are declared before the first emit can fire.
  let modsService: ModsService | undefined;
  let quotesService: QuotesService | undefined;
  let tradeService: TradeService | undefined;
  let bridgeService: BridgeService | undefined;
  let updateService: UpdateService | undefined;
  let autoEnterService: CharacterAutoEnterService | undefined;

  const emit: EmitFn = (event, payload) => {
    if ((event as string) === 'game:status') {
      const previousState = lastGameState.state;
      const next = payload as unknown as GameStatus;
      lastGameState = next;
      // Auto-minimize only when an owned launch (or crash auto-restart) enters `running` from
      // `starting`; externally detected or reconciled sessions never minimize the window.
      try {
        if (shouldAutoMinimize(previousState, next.state, configService.getConfig().window.autoMinimizeOnGameStart)) {
          minimizeMain();
        }
      } catch (err) {
        logger.warn('Auto-minimize on game start failed', err instanceof Error ? err.message : undefined);
      }
      try {
        refreshTray(configService.getConfig(), lastGameState);
      } catch {
        /* tray may not exist yet */
      }
    }
    if ((event as string) === 'game:install' && modsService) {
      try {
        modsService.onGameDirChanged();
      } catch (err) {
        logger.warn('Mods game-folder check failed', err instanceof Error ? err.message : undefined);
      }
    }
    if ((event as string) === 'update:status') {
      lastUpdateStatus = payload as unknown as UpdateStatus;
      try {
        refreshTray(configService.getConfig(), lastGameState, lastUpdateStatus);
      } catch {
        /* tray may not exist yet */
      }
    }
    broadcast(event, payload);
  };

  let documentsDir = userDataPath;
  try {
    documentsDir = app.getPath('documents') || userDataPath;
  } catch {
    documentsDir = userDataPath;
  }

  let safeStorageWrapper: SafeStorageLike | null = null;
  try {
    safeStorageWrapper = {
      isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
      encryptString: (plain: string) => safeStorage.encryptString(plain),
      decryptString: (encrypted: Buffer) => safeStorage.decryptString(encrypted),
    };
  } catch (err) {
    logger.warn('safeStorage is unavailable', err instanceof Error ? err.message : undefined);
    safeStorageWrapper = null;
  }
  const secretsService = new SecretsService({ userDataPath, logger, safeStorage: safeStorageWrapper });
  secretsService.init();

  const configService = new ConfigService({
    userDataPath,
    logger,
    emit,
    getHasWebhook: () => secretsService.getStatus().discordWebhook,
    // Fresh profile only: German OS display language → 'de', otherwise 'en'; env override wins.
    getFirstRunLocale: () => {
      let systemLocale: string | undefined;
      try {
        systemLocale = app.getLocale();
      } catch {
        systemLocale = undefined;
      }
      return resolveFirstRunLocale(systemLocale, process.env);
    },
  });
  configService.init();

  // ── 2. window manager + notifications ────────────────────────────────────
  const isDev = isDevEnvironment();
  const desktopNotifier: DesktopNotifier = {
    show(request) {
      try {
        if (!Notification.isSupported()) return;
        const notification = new Notification({ title: request.title, body: request.body, silent: true });
        if (request.onClick) notification.on('click', request.onClick);
        notification.show();
      } catch (err) {
        logger.warn('Desktop notification could not be shown', err instanceof Error ? err.message : undefined);
      }
    },
  };

  let hudController: HudControllerLike | null = null;
  const windowManager = new WindowManager({
    preloadPath: join(__dirname, '../preload/index.js'),
    onHudClosed: () => {
      // User closed the HUD window (Alt+F4 etc.): persist hudOpen=false without re-creating it.
      hudController?.handleWindowClosedByUser();
    },
    onHudBoundsChanged: (bounds) => {
      hudController?.handleBoundsChanged(bounds);
    },
  });
  windows = windowManager;
  minimizeMain = () => windowManager.minimizeMain();

  const controller = createHudController({
    hudWindow: {
      get noHud() {
        return !hudAllowed();
      },
      canOpen: () => windowManager.getMainWindow() !== null,
      isOpen: () => windowManager.isHudOpen(),
      toggle: (open) => windowManager.toggleHud(open),
      setOptions: (options) => windowManager.setHudOptions(options),
      resetPosition: () => {
        windowManager.resetHudPosition();
      },
    },
    getConfig: () => configService.getConfig(),
    updateConfig: (patch) => configService.update(patch),
    logger,
  });
  hudController = controller;
  // Seed the window layer with persisted HUD options (opacity/click-through/bounds); the main
  // window does not exist yet, so this never opens the HUD here.
  controller.syncFromConfig(configService.getConfig());

  const notificationService = new NotificationService({
    userDataPath,
    logger,
    emit,
    getConfig: () => configService.getConfig(),
    desktop: desktopNotifier,
    focusMain: () => windowManager.showMain(),
  });
  notificationService.init();

  // ── 3. game detection, launcher ──────────────────────────────────────────
  const gameDetect = new GameDetectService({
    userDataPath,
    getConfig: () => configService.getConfig(),
    stateStore,
    emit,
    logger,
    notify: (input) => notificationService.notify(input),
  });
  gameDetect.detectInstall();

  // Wave-2 services are created below (mods needs the launcher's game status; the launcher's
  // hooks read `modsService` lazily when a launch actually happens).

  // Windows keyboard-layout guard: captures the user's active HKL before owned Gw.exe spawns and
  // restores it on the game window for up to 180 s (transparent, no permanent settings changes).
  const keyboardLayoutGuard = new KeyboardLayoutGuard({ logger });

  const gameLauncher = new GameLauncher({
    userDataPath,
    getConfig: () => configService.getConfig(),
    keyboardLayoutGuard,
    stateStore,
    detect: gameDetect,
    getGamePassword: () => secretsService.getSecret('gamePassword'),
    emit,
    logger,
    notification: notificationService,
    // Wave-2 hooks: apply pending mods before launch; side-launch GWToolbox when installed+enabled.
    onBeforeLaunch: async () => {
      if (!modsService) return { ok: true };
      const modsState = modsService.getState();
      if (!modsState.needsApply || !modsState.gameDir) return { ok: true };
      return modsService.applyLoadout({ forLaunch: true });
    },
    toolbox: () => {
      if (!modsService) return null;
      const modsState = modsService.getState();
      const tool = modsState.tools.find((t) => t.id === 'gwtoolbox');
      if (!tool || !tool.installed || !tool.enabled) return null;
      const baseDir = tool.installPath ?? join(userDataPath, 'tools', 'gwtoolbox');
      return { installed: true, enabled: true, exePath: join(baseDir, 'GWToolbox.exe') };
    },
    // Optional ReforgedBridge auto-injection after owned game spawn (non-blocking, non-fatal).
    onPostLaunch: (pid) => {
      const service = bridgeService;
      if (!service || !service.shouldAutoInject()) return;
      void service.injectIntoPid(pid).then((result) => {
        if (!result.ok) {
          logger.warn(`ReforgedBridge auto-injection failed for pid ${pid}: ${result.error ?? 'unknown error'}`);
        }
      });
    },
    postLaunchDelayMs: BRIDGE_LAUNCH_INJECT_DELAY_MS,
    // Optional opt-in synthetic Enter in character select after a character-switch restart only.
    onCharacterSwitchLaunched: (pid, characterName) => {
      if (configService.getConfig().game.autoEnterCharacter) {
        autoEnterService?.schedule(pid, characterName);
      } else {
        autoEnterService?.cancel();
      }
    },
  });
  gameLauncher.init();

  // ── 3b. wave-2 services: mods, quotes, trade, bridge ─────────────────────
  const mods = new ModsService({
    userDataPath,
    stateStore,
    detect: gameDetect,
    getGameStatus: () => gameLauncher.getStatus(),
    isGameProcessRunning: () => gameLauncher.checkGameProcessRunning(),
    emit,
    logger,
    pickTpfFiles: async () => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
      const options = {
        title: 'Import texture mods',
        properties: ['openFile', 'multiSelections'] as ('openFile' | 'multiSelections')[],
        filters: [{ name: 'Texture mods', extensions: ['tpf', 'zip'] }],
      };
      const result = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
      return result.canceled ? [] : result.filePaths;
    },
    openPath: (dir) => shell.openPath(dir),
  });
  mods.init();
  modsService = mods;
  // Startup reconciliation: flag needsApply + game-dir-changed when the game folder moved since
  // the last apply (or the applied files no longer match the current folder).
  mods.onGameDirChanged();

  const quotes = new QuotesService({
    userDataPath,
    getConfig: () => configService.getConfig(),
    emit,
    logger,
    notificationService,
    getDiscordWebhook: () => secretsService.getSecret('discordWebhook'),
  });
  quotes.init();
  quotesService = quotes;

  const trade = new TradeService({
    userDataPath,
    getConfig: () => configService.getConfig(),
    getQuotes: () => quotes.getSnapshot(),
    refreshQuotesFn: () => quotes.refresh(),
    getPriceHistory: (payload) => quotes.getPriceHistory(payload),
    getDiscordWebhook: () => secretsService.getSecret('discordWebhook'),
    notificationService,
    emit,
    logger,
  });
  trade.init();
  tradeService = trade;

  const bridge = new BridgeService({
    getConfig: () => configService.getConfig(),
    emit,
    logger,
    env: process.env,
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    repoRoot: resolve(__dirname, '../..'),
    getGameStatus: () => gameLauncher.getStatus(),
    probeProcesses: () => gameLauncher.probeGameProcessIds(),
  });
  bridge.init();
  bridgeService = bridge;

  // GWToolbox++ profile helper: profile folder = env override or Documents/GWToolboxpp/<host>.
  // Writes are blocked only when GW or GWToolbox is *confirmed* running (probe failure → allowed).
  // The process probe runs asynchronously (execFile, never execFileSync) so read-only RPCs such
  // as gwtoolbox:getState, app:systemCheck and diagnostics:exportPackage never block the main
  // thread; mutations await the same probe before writing.
  const gwtoolbox = new GWToolboxService({
    documentsDir,
    env: process.env,
    hostname: hostname(),
    isRunning: () => {
      const status = gameLauncher.getStatus();
      if (status.state === 'running' || status.state === 'starting' || status.state === 'stopping') {
        return Promise.resolve(true);
      }
      if (process.platform !== 'win32') return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        try {
          execFile(
            'tasklist',
            ['/FI', 'IMAGENAME eq GWToolbox.exe', '/FO', 'CSV', '/NH'],
            { encoding: 'utf8', timeout: 1500, windowsHide: true },
            (err, stdout) => {
              if (err) {
                resolve(false);
                return;
              }
              resolve(/gwtoolbox\.exe/i.test(String(stdout)));
            },
          );
        } catch {
          resolve(false);
        }
      });
    },
    logger,
  });

  const autoEnter = new CharacterAutoEnterService({
    getBridgeSnapshot: () => bridgeService!.getSnapshot(),
    getGameStatus: () => gameLauncher.getStatus(),
    getConfig: () => configService.getConfig(),
    logger,
  });
  autoEnterService = autoEnter;

  const updates = new UpdateService({
    getConfig: () => configService.getConfig(),
    getAppVersion: () => app.getVersion(),
    runtime: {
      isPackaged: app.isPackaged,
      portableDir: process.env.PORTABLE_EXECUTABLE_DIR ?? null,
      userDataPath,
      platform: process.platform,
    },
    logger,
    emit,
    quitFn: () => {
      try {
        shutdownApp?.();
      } catch {
        /* ignore */
      }
      app.quit();
    },
  });
  updateService = updates;

  // ── 4. events, builds, wiki, backup ──────────────────────────────────────
  const eventsService = new EventsService({
    stateStore,
    getConfig: () => configService.getConfig(),
    emit,
    notify: (input) => notificationService.notify(input),
    logger,
  });

  const buildsService = new BuildsService({ userDataPath, emit, logger });
  buildsService.init();

  const wikiService = new WikiService({ logger });

  const dialogPort: BackupDialogPort = {
    showSaveDialog: (options) => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
      return win && !win.isDestroyed() ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options);
    },
    showOpenDialog: async (options) => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
      const result = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
      return { canceled: result.canceled, filePaths: result.filePaths };
    },
  };
  const backupService = new BackupService({
    documentsDir,
    configService,
    buildsService,
    dialog: dialogPort,
    logger,
  });

  // ── 5b. install-on-quit (update.installOnQuit) ───────────────────────────
  // When enabled AND a downloaded, SHA-256-verified update is ready, quitting first launches the
  // existing validated install flow (UpdateService.install re-hashes the file) instead of exiting.
  // Returns true when the quit was captured; the install flow later calls quitFn → app.quit for
  // the real shutdown. Failed installs fall through to a normal quit (never traps the user).
  let quitInstallInFlight = false;
  let quitInstallFailed = false;
  const maybeInstallOnQuit = (): boolean => {
    if (quitInstallInFlight || quitInstallFailed) return false;
    const svc = updateService;
    if (!svc) return false;
    let eligible = false;
    try {
      eligible = svc.shouldInstallOnQuit();
    } catch {
      eligible = false;
    }
    if (!eligible) return false;
    quitInstallInFlight = true;
    const resumeNormalQuit = (): void => {
      quitInstallInFlight = false;
      quitInstallFailed = true;
      try {
        shutdownApp?.();
      } catch {
        /* ignore */
      }
      app.quit();
    };
    void svc
      .installOnQuit()
      .then((result) => {
        if (!result.ok) resumeNormalQuit();
      })
      .catch(() => resumeNormalQuit());
    return true;
  };
  tryInstallOnQuit = maybeInstallOnQuit;

  // ── 6. atomic shutdown ───────────────────────────────────────────────────
  let ipcCleanup: (() => void) | null = null;
  let configUnsubscribe: (() => void) | null = null;
  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      ipcCleanup?.();
    } catch {
      /* ignore */
    }
    try {
      configUnsubscribe?.();
    } catch {
      /* ignore */
    }
    try {
      eventsService.stop();
    } catch {
      /* ignore */
    }
    try {
      tradeService?.dispose();
    } catch {
      /* ignore */
    }
    try {
      quotesService?.dispose();
    } catch {
      /* ignore */
    }
    try {
      autoEnterService?.dispose();
    } catch {
      /* ignore */
    }
    try {
      bridgeService?.dispose();
    } catch {
      /* ignore */
    }
    try {
      updateService?.dispose();
    } catch {
      /* ignore */
    }
    try {
      gameLauncher.dispose();
    } catch {
      /* ignore */
    }
    try {
      windowManager.destroy();
    } catch {
      /* ignore */
    }
    cleanupPortableShortcutOnce();
    logger.info('Application shutting down');
  };
  shutdownApp = shutdown;

  // ── 7. register IPC (before loading any window) ──────────────────────────
  const ipcContext: IpcContext = {
    userDataPath,
    logger,
    configService,
    secretsService,
    notificationService,
    gameDetect,
    gameLauncher,
    eventsService,
    buildsService,
    wikiService,
    backupService,
    mods,
    gwtoolbox,
    trade,
    bridge,
    updateService: updates,
    hud: controller,
    showMain: () => windowManager.showMain(),
    quit: () => {
      if (maybeInstallOnQuit()) return;
      shutdown();
      app.quit();
    },
  };
  ipcCleanup = registerIpc(ipcContext);

  // ── 8. main window, menu, tray, theme ────────────────────────────────────
  const startConfig = configService.getConfig();
  const startMinimized = process.argv.includes('--minimized');
  const mainWindow = windowManager.createMainWindow(startConfig.theme.mode, { minimize: startMinimized });
  setupAppMenu(isDev);

  refreshTray = (config: AppConfig, game: GameStatus, updateStatus?: UpdateStatus | null): void => {
    windowManager.updateTray(config, game, updateStatus ?? lastUpdateStatus ?? updateService?.getStatus() ?? null);
  };
  windowManager.createTray({
    onOpen: () => windowManager.showMain(),
    onOpenUpdate: () => {
      windowManager.showMain();
      broadcast('navigate', 'settings');
    },
    onToggleGame: () => {
      const status = gameLauncher.getStatus();
      if (status.state === 'running' || status.state === 'starting') {
        gameLauncher.stop();
      } else if (status.state === 'stopped') {
        void gameLauncher.launch().then((result) => {
          if (!result.ok && result.error) logger.warn(`Tray launch failed: ${result.error}`);
        });
      }
    },
    onToggleHud: () => {
      controller.setOpen(!windowManager.isHudOpen());
    },
    onQuit: () => {
      if (maybeInstallOnQuit()) return;
      shutdown();
      app.quit();
    },
  });
  lastUpdateStatus = updates.getStatus();
  refreshTray(startConfig, lastGameState, lastUpdateStatus);

  configUnsubscribe = configService.subscribe((nextConfig, previousConfig) => {
    try {
      windowManager.applyTheme(nextConfig);
    } catch {
      /* ignore */
    }
    try {
      refreshTray(nextConfig, lastGameState);
    } catch {
      /* ignore */
    }
    try {
      eventsService.onConfigChanged();
    } catch (err) {
      logger.warn('events config change handler failed', err instanceof Error ? err.message : undefined);
    }
    try {
      trade.onConfigChanged();
    } catch (err) {
      logger.warn('trade config change handler failed', err instanceof Error ? err.message : undefined);
    }
    try {
      quotes.onConfigChanged();
    } catch (err) {
      logger.warn('quotes config change handler failed', err instanceof Error ? err.message : undefined);
    }
    try {
      bridge.onConfigChanged();
    } catch (err) {
      logger.warn('bridge config change handler failed', err instanceof Error ? err.message : undefined);
    }
    try {
      updateService?.onConfigChanged();
    } catch (err) {
      logger.warn('update config change handler failed', err instanceof Error ? err.message : undefined);
    }
    if (previousConfig.game.autoEnterCharacter && !nextConfig.game.autoEnterCharacter) {
      try {
        autoEnterService?.cancel();
      } catch (err) {
        logger.warn('auto-enter cancel failed', err instanceof Error ? err.message : undefined);
      }
    }
    const hudSettingsChanged =
      nextConfig.window.hudOpacity !== previousConfig.window.hudOpacity ||
      nextConfig.window.hudClickThrough !== previousConfig.window.hudClickThrough ||
      JSON.stringify(nextConfig.window.hudBounds ?? null) !==
        JSON.stringify(previousConfig.window.hudBounds ?? null);
    if (nextConfig.window.hudOpen !== previousConfig.window.hudOpen || hudSettingsChanged) {
      try {
        controller.syncFromConfig(nextConfig);
      } catch (err) {
        logger.warn('HUD sync failed', err instanceof Error ? err.message : undefined);
      }
    }
  });

  nativeTheme.on('updated', () => {
    try {
      windowManager.refreshSystemTheme(configService.getConfig().theme.mode);
    } catch {
      /* ignore */
    }
  });

  // ── 9. HUD at startup (only when configured and allowed) ─────────────────
  if (startConfig.window.hudOpen && hudAllowed()) {
    const openHudWhenReady = (): void => {
      const current = configService.getConfig();
      if (current.window.hudOpen && hudAllowed() && windowManager.getMainWindow()) {
        controller.syncFromConfig(current);
      }
    };
    if (mainWindow.isVisible()) openHudWhenReady();
    else mainWindow.once('ready-to-show', openHudWhenReady);
  }

  // ── 10. background loops start once, after window creation ───────────────
  eventsService.start();
  quotes.start();
  trade.start();
  bridge.start();
  updates.start();
  void mods.refreshVersions().catch(() => undefined);

  app.on('activate', () => {
    if (!windowManager.getMainWindow()) {
      const cfg = configService.getConfig();
      windowManager.createMainWindow(cfg.theme.mode, { minimize: false });
    }
    windowManager.showMain();
  });

  logger.info(`Startup complete (userData: ${userDataPath})`);
}

app.on('before-quit', (event) => {
  // update.installOnQuit: capture the quit once when a verified downloaded update is ready.
  // The installer flow quits the app again after launching; that second quit passes through.
  try {
    if (tryInstallOnQuit?.()) {
      event.preventDefault();
      return;
    }
  } catch {
    /* never block quitting on updater errors */
  }
  try {
    shutdownApp?.();
  } catch {
    /* ignore */
  }
});

app.on('will-quit', () => {
  cleanupPortableShortcutOnce();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('render-process-gone', (_event, _webContents, details) => {
  // eslint-disable-next-line no-console
  console.error('Renderer process gone:', details.reason, details.exitCode);
});
