import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { app, dialog, ipcMain, shell, BrowserWindow, type IpcMainInvokeEvent, type OpenDialogOptions, type SaveDialogOptions } from 'electron';
import type {
  AppEventMap,
  AppEventName,
  DiagnosticsExportResult,
  FileFilter,
  GWToolboxPluginsState,
  SystemCheckReport,
  RpcChannel,
  RpcMap,
} from '@shared/contracts';
import { clampInt, errorMessage, isPlainObject } from '@shared/domain/util';
import { validateArgs } from '@shared/domain/args';
import type { Logger } from './services/logger';
import type { ConfigService } from './services/configService';
import type { SecretsService } from './services/secretsService';
import type { NotificationService } from './services/notificationService';
import type { GameDetectService } from './services/gameDetect';
import type { GameLauncher } from './services/gameLauncher';
import type { EventsService } from './services/eventsService';
import type { BuildsService } from './services/buildsService';
import type { WikiService } from './services/wikiService';
import type { BackupService } from './services/backupService';
import type {
  BridgeServicePort,
  GWToolboxServicePort,
  HudController,
  ModsServicePort,
  TradeServicePort,
  UpdateServicePort,
} from './services/ports';
import { getPaths } from './services/paths';
import { collectDiagnostics, probeWritable } from './services/diagnostics';
import { ensureDir, readJsonFile, writeFileSyncAtomic } from './services/fsUtil';
import { runSystemCheck, type SystemCheckContext } from './services/systemCheck';
import {
  buildDiagnosticsPackage,
  defaultDiagnosticsPackageName,
  readLogTailCapped,
} from './services/diagnosticsPackage';
import { resolveBridgeDiscoveryDir } from './services/bridgeDiscovery';
import { exportTradeHistoryCsv } from './services/tradeCsvExport';

export interface IpcContext {
  userDataPath: string;
  logger: Logger;
  configService: ConfigService;
  secretsService: SecretsService;
  notificationService: NotificationService;
  gameDetect: GameDetectService;
  gameLauncher: GameLauncher;
  eventsService: EventsService;
  buildsService: BuildsService;
  wikiService: WikiService;
  backupService: BackupService;
  mods: ModsServicePort;
  gwtoolbox: GWToolboxServicePort;
  trade: TradeServicePort;
  bridge: BridgeServicePort;
  updateService: UpdateServicePort;
  hud: HudController;
  showMain: () => void;
  /** Cleanup services and quit the app. */
  quit: () => void;
}

/**
 * Typed broadcast helper: sends `gw:event:<name>` to every live window (main + HUD), skipping
 * destroyed windows and swallowing send errors (a window may close mid-broadcast).
 */
export function broadcast<K extends AppEventName>(event: K, payload: AppEventMap[K]): void {
  const channel = `gw:event:${event}`;
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      if (win.isDestroyed()) continue;
      const contents = win.webContents;
      if (contents.isDestroyed()) continue;
      contents.send(channel, payload);
    } catch {
      /* ignore windows that closed between the check and the send */
    }
  }
}

type Handler<K extends RpcChannel> = (payload: unknown) => RpcMap[K]['res'] | Promise<RpcMap[K]['res']>;
type HandlerTable = { [K in RpcChannel]: Handler<K> };

function parseFilters(raw: unknown): FileFilter[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const filters: FileFilter[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    if (typeof item.name !== 'string') continue;
    if (!Array.isArray(item.extensions)) continue;
    const extensions = item.extensions
      .filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
      .map((e) => e.trim().replace(/^\./, ''));
    if (extensions.length === 0) continue;
    filters.push({ name: item.name, extensions });
  }
  return filters.length > 0 ? filters : undefined;
}

function pickTitleAndDefaultPath(payload: unknown): { title: string | undefined; defaultPath: string | undefined } {
  if (!isPlainObject(payload)) return { title: undefined, defaultPath: undefined };
  return {
    title: typeof payload.title === 'string' && payload.title.trim() ? payload.title : undefined,
    defaultPath: typeof payload.defaultPath === 'string' && payload.defaultPath.trim() ? payload.defaultPath : undefined,
  };
}

async function openDialog(options: OpenDialogOptions): Promise<Electron.OpenDialogReturnValue> {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) ?? null;
  if (win && !win.isDestroyed()) return dialog.showOpenDialog(win, options);
  return dialog.showOpenDialog(options);
}

async function saveDialog(options: SaveDialogOptions): Promise<Electron.SaveDialogReturnValue> {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) ?? null;
  if (win && !win.isDestroyed()) return dialog.showSaveDialog(win, options);
  return dialog.showSaveDialog(options);
}

function getDocumentsDir(fallback: string): string {
  try {
    const dir = app.getPath('documents');
    return typeof dir === 'string' && dir.length > 0 ? dir : fallback;
  } catch {
    return fallback;
  }
}

/** GPU adapter names through Electron's `app.getGPUInfo('basic')`; never throws. */
async function readGpuInfo(): Promise<{ devices: Array<{ name: string; vendor?: string }>; error?: string | null }> {
  try {
    if (typeof app.getGPUInfo !== 'function') return { devices: [], error: 'GPU info is not supported by this runtime' };
    const info = (await app.getGPUInfo('basic')) as { gpuDevice?: Array<{ deviceString?: string; driverVendor?: string }> } | null;
    const devices = Array.isArray(info?.gpuDevice)
      ? info.gpuDevice
          .map((d) => ({
            name: typeof d?.deviceString === 'string' && d.deviceString.trim().length > 0 ? d.deviceString.trim() : '',
            vendor: typeof d?.driverVendor === 'string' && d.driverVendor.trim().length > 0 ? d.driverVendor.trim() : undefined,
          }))
          .filter((d) => d.name.length > 0)
      : [];
    return { devices, error: null };
  } catch (err) {
    return { devices: [], error: errorMessage(err) || 'GPU query failed' };
  }
}

function getAutostart(): boolean | null {
  try {
    return app.getLoginItemSettings().openAtLogin === true;
  } catch {
    return null;
  }
}

/**
 * Registers the single `gw:invoke` IPC handler implementing every channel in `RpcMap`.
 * Payloads are validated defensively; unexpected exceptions are logged (secrets redacted) and
 * rejected with a short message. Returns a cleanup function that removes the handler.
 */
export function registerIpc(ctx: IpcContext): () => void {
  const paths = getPaths(ctx.userDataPath);

  // Awaits the non-blocking running probe (never executes the synchronous process probe on the
  // main thread); failures degrade to a null GWToolbox section.
  const safeGwtoolboxState = async (): Promise<GWToolboxPluginsState | null> => {
    try {
      if (!ctx.gwtoolbox) return null;
      return typeof ctx.gwtoolbox.getStateAsync === 'function'
        ? await ctx.gwtoolbox.getStateAsync()
        : ctx.gwtoolbox.getState();
    } catch {
      return null;
    }
  };

  const runDiagnostics = () => {
    const install = ctx.gameDetect.getCached() ?? ctx.gameDetect.detectInstall();
    const modsState = ctx.mods.getState();
    const tradeState = ctx.trade.getState();
    const bridgeSnapshot = ctx.bridge.getSnapshot();
    const config = ctx.configService.getConfig();
    const exe = install.executablePath;
    return collectDiagnostics({
      paths,
      install,
      executableExists: typeof exe === 'string' && exe.length > 0 && existsSync(exe),
      encryptionAvailable: ctx.secretsService.isEncryptionAvailable(),
      tradeStatus: tradeState.status,
      bridgeStatus: {
        state: bridgeSnapshot.status.state,
        mode: config.api.mode,
        enabled: config.api.bridge.enabled,
        error: bridgeSnapshot.status.error,
      },
      mods: { conflicts: modsState.conflicts, needsApply: modsState.needsApply },
      configWritable: probeWritable(ctx.userDataPath),
      configLoadOk: ctx.configService.loadOk,
      autostart: getAutostart(),
    });
  };

  const runSystemCheckReport = async (): Promise<SystemCheckReport> => {
    const install = ctx.gameDetect.getCached() ?? ctx.gameDetect.detectInstall();
    const modsState = ctx.mods.getState();
    const tradeState = ctx.trade.getState();
    const bridgeSnapshot = ctx.bridge.getSnapshot();
    const config = ctx.configService.getConfig();
    const bridgeDir = resolveBridgeDiscoveryDir(process.env);
    // Rotated log first (older) then the current one (newest): the last definitive mode line wins.
    const bridgeLogText = readLogTailCapped(
      [join(bridgeDir, 'bridge.log.1'), join(bridgeDir, 'bridge.log')],
      64 * 1024,
    );
    const context: SystemCheckContext = {
      appVersion: app.getVersion(),
      versions: {
        electron: process.versions.electron ?? '',
        chrome: process.versions.chrome ?? '',
        node: process.versions.node ?? '',
      },
      platform: process.platform,
      arch: process.arch,
      gpu: readGpuInfo,
      gameDir: install.found ? install.directory : null,
      install,
      mods: modsState,
      bridge: {
        status: bridgeSnapshot.status,
        mode: config.api.mode,
        enabled: config.api.bridge.enabled,
      },
      bridgeLogText,
      gwtoolbox: await safeGwtoolboxState(),
      trade: tradeState.status ?? null,
    };
    return runSystemCheck(context);
  };

  const handlers: HandlerTable = {
    // ── app / system ────────────────────────────────────────────────────────
    'app:bootstrap': () => {
      const install = ctx.gameDetect.getCached() ?? ctx.gameDetect.detectInstall();
      return {
        info: {
          name: 'GW Reforged Tool',
          version: app.getVersion(),
          electron: process.versions.electron ?? '',
          chrome: process.versions.chrome ?? '',
          node: process.versions.node ?? '',
          platform: process.platform,
          isPackaged: app.isPackaged,
          locale: app.getLocale(),
        },
        paths,
        config: ctx.configService.getConfig(),
        secrets: ctx.secretsService.getStatus(),
        gameStatus: ctx.gameLauncher.getStatus(),
        gameInstall: install,
        mods: ctx.mods.getState(),
        trade: ctx.trade.getState(),
        bridge: ctx.bridge.getSnapshot(),
        updateStatus: ctx.updateService.getStatus(),
        events: ctx.eventsService.getState(),
        builds: ctx.buildsService.getState(),
        notifications: ctx.notificationService.list(),
      };
    },

    'config:update': (payload) => ctx.configService.update(payload),

    'secrets:status': () => ctx.secretsService.getStatus(),

    'secrets:set': (payload) => {
      if (!isPlainObject(payload)) throw new Error('Invalid secrets payload');
      const key = payload.key;
      const rawValue = payload.value;
      if (key !== 'gamePassword' && key !== 'discordWebhook') throw new Error('Invalid secret key');
      if (rawValue !== null && rawValue !== undefined && typeof rawValue !== 'string') {
        throw new Error('Invalid secret value');
      }
      const value = typeof rawValue === 'string' ? rawValue : null;
      const status = ctx.secretsService.setSecret(key, value);
      if (key === 'discordWebhook') {
        ctx.configService.setDiscordHasWebhook(status.discordWebhook);
      }
      broadcast('secrets:changed', status);
      return ctx.secretsService.getStatus();
    },

    'app:openExternal': async (payload) => {
      const url = isPlainObject(payload) ? payload.url : undefined;
      if (typeof url !== 'string') throw new Error('Invalid URL');
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error('Invalid URL');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Only http and https URLs can be opened');
      }
      await shell.openExternal(parsed.toString());
    },

    'app:openPath': async (payload) => {
      const target = isPlainObject(payload) ? payload.target : undefined;
      let dir: string | null = null;
      switch (target) {
        case 'userData':
          dir = ctx.userDataPath;
          break;
        case 'logs':
          dir = paths.logs;
          break;
        case 'backups':
          dir = paths.backups;
          break;
        case 'mods':
          dir = paths.mods;
          break;
        case 'tools':
          dir = paths.tools;
          break;
        case 'gameDir': {
          const install = ctx.gameDetect.getCached() ?? ctx.gameDetect.detectInstall();
          if (!install.found || !install.directory) {
            return { ok: false, error: 'Game installation not found' };
          }
          dir = install.directory;
          break;
        }
        default:
          return { ok: false, error: `Unknown path target: ${String(target)}` };
      }
      try {
        ensureDir(dir);
        const error = await shell.openPath(dir);
        if (error) return { ok: false, error };
        return { ok: true };
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
    },

    'app:logs': (payload) => {
      const requested = isPlainObject(payload) && typeof payload.lines === 'number' ? payload.lines : 200;
      return ctx.logger.tail(clampInt(requested, 1, 2000, 200));
    },

    'app:diagnostics': () => runDiagnostics(),

    'app:systemCheck': () => runSystemCheckReport(),

    'diagnostics:exportPackage': async (): Promise<DiagnosticsExportResult> => {
      try {
        const now = new Date();
        const picked = await saveDialog({
          title: 'Export diagnostics package',
          defaultPath: join(getDocumentsDir(ctx.userDataPath), defaultDiagnosticsPackageName(now)),
          filters: [{ name: 'ZIP', extensions: ['zip'] }],
        });
        if (picked.canceled || typeof picked.filePath !== 'string' || picked.filePath.length === 0) {
          return { ok: false, canceled: true };
        }
        const stateFile = readJsonFile<unknown>(join(ctx.userDataPath, 'state.json'));
        const built = buildDiagnosticsPackage({
          appVersion: app.getVersion(),
          diagnostics: runDiagnostics(),
          systemCheck: await runSystemCheckReport(),
          config: ctx.configService.getConfig(),
          state: stateFile.ok ? stateFile.value : {},
          logsDir: paths.logs,
          bridgeDir: resolveBridgeDiscoveryDir(process.env),
          gwtoolbox: await safeGwtoolboxState(),
          env: process.env,
          now: () => now,
          appPlatform: process.platform,
          appArch: process.arch,
        });
        writeFileSyncAtomic(picked.filePath, built.buffer);
        ctx.logger.info(`Diagnostics package exported (${built.buffer.length} bytes, ${built.entries.length} entries)`);
        return { ok: true, path: picked.filePath, bytes: built.buffer.length, entries: built.entries };
      } catch (err) {
        const message = errorMessage(err) || 'Export failed';
        ctx.logger.warn('Diagnostics package export failed', message);
        return { ok: false, error: message };
      }
    },

    'backup:export': () => ctx.backupService.exportBackup(),
    'backup:import': () => ctx.backupService.importBackup(),

    'autostart:get': () => getAutostart() === true,

    'autostart:set': (payload) => {
      const enabled = isPlainObject(payload) ? payload.enabled : undefined;
      if (typeof enabled !== 'boolean') throw new Error('Invalid autostart payload');
      try {
        app.setLoginItemSettings({ openAtLogin: enabled, args: ['--minimized'] });
        return app.getLoginItemSettings().openAtLogin === true;
      } catch (err) {
        ctx.logger.warn('Failed to update autostart settings', errorMessage(err));
        return false;
      }
    },

    'dialog:pickFile': async (payload) => {
      const { title, defaultPath } = pickTitleAndDefaultPath(payload);
      const filters = isPlainObject(payload) ? parseFilters(payload.filters) : undefined;
      const multi = isPlainObject(payload) && payload.multi === true;
      const properties: OpenDialogOptions['properties'] = multi ? ['openFile', 'multiSelections'] : ['openFile'];
      const result = await openDialog({ title, defaultPath, filters, properties });
      return result.canceled ? [] : result.filePaths;
    },

    'dialog:pickDirectory': async (payload) => {
      const { title, defaultPath } = pickTitleAndDefaultPath(payload);
      const result = await openDialog({ title, defaultPath, properties: ['openDirectory', 'createDirectory'] });
      return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
    },

    'app:quit': () => {
      setImmediate(() => ctx.quit());
    },

    'app:showMain': () => {
      ctx.showMain();
    },

    // ── game ────────────────────────────────────────────────────────────────
    'game:getStatus': () => ctx.gameLauncher.getStatus(),
    'game:detectInstall': () => ctx.gameDetect.detectInstall(),
    'game:validateArgs': (payload) => {
      const args = isPlainObject(payload) && typeof payload.args === 'string' ? payload.args : '';
      return validateArgs(args);
    },
    'game:launch': (payload) => ctx.gameLauncher.launch(payload),
    'game:stop': () => ctx.gameLauncher.stop(),
    'game:sessions': (payload) => ctx.gameLauncher.getSessions(isPlainObject(payload) ? payload.limit : undefined),
    'game:restartWithCharacter': (payload) => ctx.gameLauncher.restartWithCharacter(payload),

    // ── mods (wave 2) ───────────────────────────────────────────────────────
    'mods:getState': () => ctx.mods.getState(),
    'mods:refresh': () => ctx.mods.refresh(),
    'mods:action': (payload) => ctx.mods.action(payload),
    'mods:installFromFile': (payload) => ctx.mods.installFromFile(payload),
    'mods:importTpf': () => ctx.mods.importTpf(),
    'mods:updateTpf': (payload) => ctx.mods.updateTpf(payload),
    'mods:removeTpf': (payload) => ctx.mods.removeTpf(payload),
    'mods:applyLoadout': () => ctx.mods.applyLoadout(),
    'mods:restoreBackup': (payload) => ctx.mods.restoreBackup(payload),

    // ── GWToolbox plugin management (async: fresh non-blocking running probe) ─
    'gwtoolbox:getState': () =>
      typeof ctx.gwtoolbox.getStateAsync === 'function'
        ? ctx.gwtoolbox.getStateAsync()
        : Promise.resolve(ctx.gwtoolbox.getState()),
    'gwtoolbox:setPluginEnabled': (payload) => ctx.gwtoolbox.setPluginEnabled(payload),
    'gwtoolbox:setWorldCompletionSettings': (payload) => ctx.gwtoolbox.setWorldCompletionSettings(payload),

    // ── trade (wave 2) ──────────────────────────────────────────────────────
    'trade:getState': () => ctx.trade.getState(),
    'trade:history': (payload) => ctx.trade.history(payload),
    'trade:refreshQuotes': () => ctx.trade.refreshQuotes(),
    'trade:priceHistory': (payload) => (typeof ctx.trade.priceHistory === 'function' ? ctx.trade.priceHistory(payload) : { generatedAt: Date.now(), days: 7, series: {} }),
    'trade:exportCsv': () =>
      exportTradeHistoryCsv({
        historyPath: join(ctx.userDataPath, 'trade-history.jsonl'),
        documentsDir: getDocumentsDir(ctx.userDataPath),
        pickSavePath: (options) => saveDialog(options),
      }),
    'trade:clearHistory': () => ctx.trade.clearHistory(),

    // ── events / wiki / builds ──────────────────────────────────────────────
    'events:getState': () => ctx.eventsService.getState(),
    'wiki:search': (payload) => ctx.wikiService.search(payload),

    'builds:getState': () => ctx.buildsService.getState(),
    'builds:save': (payload) => ctx.buildsService.save(isPlainObject(payload) ? payload.build : undefined),
    'builds:delete': (payload) => ctx.buildsService.delete(isPlainObject(payload) && typeof payload.id === 'string' ? payload.id : ''),

    // ── Focus HUD window ───────────────────────────────────────────────────
    'hud:setOpen': (payload) => {
      const open = isPlainObject(payload) ? payload.open : undefined;
      if (typeof open !== 'boolean') throw new Error('Invalid HUD state');
      return ctx.hud.setOpen(open);
    },
    'hud:getOptions': () => ctx.hud.getOptions(),
    'hud:setOptions': (payload) => ctx.hud.setOptions(payload === undefined ? {} : payload),
    'hud:resetPosition': () => ctx.hud.resetPosition(),

    // ── ReforgedBridge (own injected API, wave N2) ─────────────────────────
    'bridge:getSnapshot': () => ctx.bridge.getSnapshot(),
    'bridge:rescan': () => ctx.bridge.rescan(),
    'bridge:inject': () => ctx.bridge.inject(),
    'bridge:applyBuild': (payload) => ctx.bridge.applyBuild(payload),
    'bridge:setCharacter': (payload) => ctx.bridge.setCharacter(payload),
    'bridge:setPartyLoadout': (payload) => ctx.bridge.setPartyLoadout(payload),

    // Auto-updater (v1.1)
    'update:getStatus': () => ctx.updateService.getStatus(),
    'update:check': () => ctx.updateService.check(),
    'update:download': () => ctx.updateService.download(),
    'update:install': () => ctx.updateService.install(),

    // ── notifications ───────────────────────────────────────────────────────
    'notifications:list': () => ctx.notificationService.list(),
    'notifications:markRead': (payload) => {
      const id = isPlainObject(payload) && typeof payload.id === 'string' && payload.id.length > 0 ? payload.id : undefined;
      return ctx.notificationService.markRead(id);
    },
    'notifications:clear': () => ctx.notificationService.clear(),
    'notifications:test': (payload) => {
      const title = isPlainObject(payload) && typeof payload.title === 'string' ? payload.title : undefined;
      const body = isPlainObject(payload) && typeof payload.body === 'string' ? payload.body : undefined;
      ctx.notificationService.test(title, body);
    },
  };

  const rawHandlers = handlers as unknown as Record<string, (payload: unknown) => unknown>;

  const listener = async (_event: IpcMainInvokeEvent, channel: unknown, payload: unknown): Promise<unknown> => {
    if (typeof channel !== 'string' || !Object.prototype.hasOwnProperty.call(rawHandlers, channel)) {
      throw new Error(`Unknown RPC channel: ${String(channel)}`);
    }
    try {
      return await rawHandlers[channel](payload);
    } catch (err) {
      const message = errorMessage(err) || 'Unexpected error';
      ctx.logger.error(`RPC ${channel} failed: ${message}`);
      // Expected failures carry a user-presentable message (e.g. "Invalid config: ...").
      throw new Error(message);
    }
  };

  ipcMain.removeHandler('gw:invoke');
  ipcMain.handle('gw:invoke', listener);

  return () => {
    try {
      ipcMain.removeHandler('gw:invoke');
    } catch {
      /* ignore */
    }
  };
}

/** List of RPC channels implemented by the handler table (useful for tests/diagnostics). */
export const IPC_CHANNELS: readonly RpcChannel[] = Object.freeze([
  'app:bootstrap',
  'config:update',
  'secrets:status',
  'secrets:set',
  'app:openExternal',
  'app:openPath',
  'app:logs',
  'app:diagnostics',
  'app:systemCheck',
  'diagnostics:exportPackage',
  'backup:export',
  'backup:import',
  'autostart:get',
  'autostart:set',
  'dialog:pickFile',
  'dialog:pickDirectory',
  'app:quit',
  'app:showMain',
  'game:getStatus',
  'game:detectInstall',
  'game:validateArgs',
  'game:launch',
  'game:stop',
  'game:sessions',
  'game:restartWithCharacter',
  'mods:getState',
  'mods:refresh',
  'mods:action',
  'mods:installFromFile',
  'mods:importTpf',
  'mods:updateTpf',
  'mods:removeTpf',
  'mods:applyLoadout',
  'mods:restoreBackup',
  'gwtoolbox:getState',
  'gwtoolbox:setPluginEnabled',
  'gwtoolbox:setWorldCompletionSettings',
  'trade:getState',
  'trade:history',
  'trade:refreshQuotes',
  'trade:priceHistory',
  'trade:exportCsv',
  'trade:clearHistory',
  'events:getState',
  'wiki:search',
  'builds:getState',
  'builds:save',
  'builds:delete',
  'hud:setOpen',
  'hud:getOptions',
  'hud:setOptions',
  'hud:resetPosition',
  'bridge:getSnapshot',
  'bridge:rescan',
  'bridge:inject',
  'bridge:applyBuild',
  'bridge:setCharacter',
  'bridge:setPartyLoadout',
  'update:getStatus',
  'update:check',
  'update:download',
  'update:install',
  'notifications:list',
  'notifications:markRead',
  'notifications:clear',
  'notifications:test',
]);
