import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  nativeTheme,
  screen,
  shell,
  type MenuItemConstructorOptions,
  type NativeImage,
} from 'electron';
import type { AppConfig, GameStatus, HudBounds, UpdateStatus } from '@shared/contracts';
import {
  clampHudOpacity,
  normalizeHudBounds,
  resolveHudBoundsOnDisplays,
  type DisplayWorkArea,
} from '@shared/domain/hudGeometry';
import { resolveTrayUpdateHint } from '@shared/domain/updateHint';
import { isAllowedNavigation } from './navigation';

export const TITLEBAR_OVERLAY_HEIGHT = 46;

/** Titlebar overlay colors per Addendum A.7. */
export const THEME_COLORS = {
  dark: { surface: '#0a0d13', symbol: '#f2f5fa' },
  light: { surface: '#f5f3ee', symbol: '#131720' },
} as const;

export interface ResolvedThemeColors {
  dark: boolean;
  surface: string;
  symbol: string;
}

/** Resolve theme mode + OS preference to concrete titlebar colors. */
export function resolveThemeColors(mode: AppConfig['theme']['mode'], systemPrefersDark: boolean): ResolvedThemeColors {
  const dark = mode === 'dark' || (mode === 'system' && systemPrefersDark);
  return dark ? { dark: true, ...THEME_COLORS.dark } : { dark: false, ...THEME_COLORS.light };
}

/** `GW_REFORGED_NO_HUD=1` disables the HUD window (used by E2E and headless runs). */
export function hudAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GW_REFORGED_NO_HUD !== '1';
}

/** Fallback tray icon (16×16 gold dot PNG) used when no packaged icon asset is present. */
const FALLBACK_TRAY_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAP0lEQVR4nGN4siWOgRJMSMF/KCbJgP8EMF4DCGnGMIQczSiGDB4DSNUMN4RqBgx8GFDFAIoTElWSMlUyE0kYAPPbgZPDq3ZVAAAAAElFTkSuQmCC';

export function resolveIconPath(): string | null {
  const candidates: string[] = [];
  if (process.resourcesPath) {
    // extraResources `{ from: 'resources', to: 'resources' }` lands here (packaged app).
    candidates.push(
      join(process.resourcesPath, 'resources', 'icon.ico'),
      join(process.resourcesPath, 'resources', 'icon.png'),
      join(process.resourcesPath, 'icon.ico'),
      join(process.resourcesPath, 'icon.png'),
    );
  }
  candidates.push(
    join(__dirname, '../../resources/icon.ico'),
    join(__dirname, '../../resources/icon.png'),
    join(__dirname, '../resources/icon.ico'),
    join(__dirname, '../resources/icon.png'),
  );
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate)) return candidate;
    } catch {
      /* ignore */
    }
  }
  return null;
}

export interface TrayHandlers {
  onOpen(): void;
  onToggleGame(): void;
  onToggleHud(): void;
  /** Click on the "Update verfügbar" tray item: focus main window and open Settings → Updates. */
  onOpenUpdate?(): void;
  onQuit(): void;
}

export interface WindowManagerOptions {
  preloadPath: string;
  /** Dev renderer URL (ELECTRON_RENDERER_URL); when absent the built renderer file is loaded. */
  rendererUrl?: string;
  /** Called when the user closes the HUD window without going through the app. */
  onHudClosed?: () => void;
  /** Called (debounced) after the user moved/resized the HUD, with the new bounds. */
  onHudBoundsChanged?: (bounds: HudBounds) => void;
  /** Disable the HUD entirely (GW_REFORGED_NO_HUD=1). */
  noHud?: boolean;
}

interface HudWindowOptionsState {
  opacity: number;
  clickThrough: boolean;
  bounds: HudBounds | null;
}

const HUD_BOUNDS_PERSIST_DEBOUNCE_MS = 300;

interface WindowConfigSnapshot {
  minimize: boolean;
}

function safeOpenExternal(url: string): void {
  if (/^https?:\/\//i.test(url)) {
    void shell.openExternal(url).catch(() => undefined);
  }
}

/**
 * Electron window/tray glue: main window (hidden titlebar + overlay colors), compact Focus HUD
 * window (`#hud` route) and the tray icon with a locale-aware context menu.
 */
export class WindowManager {
  private readonly options: WindowManagerOptions;
  private mainWindow: BrowserWindow | null = null;
  private hudWindow: BrowserWindow | null = null;
  private tray: Tray | null = null;
  private trayHandlers: TrayHandlers | null = null;
  private hudClosingInternally = false;
  private destroyed = false;
  private hudOptions: HudWindowOptionsState = { opacity: 1, clickThrough: false, bounds: null };
  private hudBoundsTimer: NodeJS.Timeout | null = null;
  private lastProgrammaticHudBounds: HudBounds | null = null;
  private readonly displayChangeListener = (): void => this.reclampHudToDisplays();

  constructor(options: WindowManagerOptions) {
    this.options = options;
    this.options.rendererUrl = options.rendererUrl ?? process.env.ELECTRON_RENDERER_URL;
    this.options.noHud = options.noHud ?? process.env.GW_REFORGED_NO_HUD === '1';
    try {
      screen.on('display-added', this.displayChangeListener);
      screen.on('display-removed', this.displayChangeListener);
      screen.on('display-metrics-changed', this.displayChangeListener);
    } catch {
      /* screen unavailable (headless/tests) */
    }
  }

  getMainWindow(): BrowserWindow | null {
    return this.mainWindow && !this.mainWindow.isDestroyed() ? this.mainWindow : null;
  }

  getHudWindow(): BrowserWindow | null {
    return this.hudWindow && !this.hudWindow.isDestroyed() ? this.hudWindow : null;
  }

  /** Create the main application window. `show:false` until `ready-to-show`. */
  createMainWindow(themeMode: AppConfig['theme']['mode'], windowConfig: WindowConfigSnapshot): BrowserWindow {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) return this.mainWindow;
    const colors = resolveThemeColors(themeMode, nativeTheme.shouldUseDarkColors);
    const isMac = process.platform === 'darwin';
    const iconPath = resolveIconPath();
    const win = new BrowserWindow({
      width: 1440,
      height: 920,
      minWidth: 1120,
      minHeight: 720,
      show: false,
      backgroundColor: colors.surface,
      title: 'GW Reforged Tool',
      ...(iconPath ? { icon: iconPath } : {}),
      titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
      ...(isMac
        ? { trafficLightPosition: { x: 16, y: 15 } }
        : {
            titleBarOverlay: {
              color: colors.surface,
              symbolColor: colors.symbol,
              height: TITLEBAR_OVERLAY_HEIGHT,
            },
          }),
      webPreferences: {
        preload: this.options.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
      },
    });
    this.mainWindow = win;
    this.hardenWebContents(win);

    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      if (!windowConfig.minimize) win.show();
    });
    win.on('closed', () => {
      if (this.mainWindow === win) this.mainWindow = null;
    });
    this.applyThemeToWindow(win, themeMode, false);
    void this.loadRenderer(win);
    return win;
  }

  /** Restore, show and focus the main window (tray, notifications, second-instance). */
  showMain(): void {
    const win = this.getMainWindow();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    try {
      win.focus();
    } catch {
      /* ignore focus errors */
    }
  }

  /**
   * Minimize the main window (only when it exists, is visible and not already minimized).
   * Never hides or restores it; no-op when destroyed/minimized/hidden.
   */
  minimizeMain(): void {
    const win = this.getMainWindow();
    if (!win || win.isDestroyed() || win.isMinimized() || !win.isVisible()) return;
    try {
      win.minimize();
    } catch {
      /* ignore minimize errors on unusual window states */
    }
  }

  isHudOpen(): boolean {
    return this.getHudWindow() !== null;
  }

  /**
   * Open or close the Focus HUD window. Returns the actual resulting open state.
   * Idempotent; never creates the HUD when `GW_REFORGED_NO_HUD=1` or the main window is absent.
   */
  toggleHud(open: boolean): boolean {
    if (this.destroyed) return false;
    if (open) {
      if (this.options.noHud) return false;
      if (this.getHudWindow()) return true;
      if (!this.getMainWindow()) return false;
      this.hudWindow = this.createHudWindow();
      return this.hudWindow !== null;
    }
    const hud = this.hudWindow;
    this.hudWindow = null;
    this.clearHudBoundsTimer();
    if (hud && !hud.isDestroyed()) {
      this.hudClosingInternally = true;
      try {
        hud.destroy();
      } finally {
        this.hudClosingInternally = false;
      }
    }
    return false;
  }

  /**
   * Store HUD options (opacity 0.3–1.0, click-through, persisted bounds) and apply them live to
   * the HUD window when it exists. `bounds: null` clears the stored rectangle (next open centers
   * on the primary display).
   */
  setHudOptions(options: { opacity?: number; clickThrough?: boolean; bounds?: HudBounds | null }): void {
    if (options.opacity !== undefined) this.hudOptions.opacity = clampHudOpacity(options.opacity);
    if (options.clickThrough !== undefined) this.hudOptions.clickThrough = options.clickThrough === true;
    if (options.bounds !== undefined) this.hudOptions.bounds = normalizeHudBounds(options.bounds);
    const hud = this.getHudWindow();
    if (!hud) return;
    try {
      hud.setOpacity(this.hudOptions.opacity);
    } catch {
      /* ignore opacity errors on unsupported platforms */
    }
    try {
      hud.setIgnoreMouseEvents(this.hudOptions.clickThrough, { forward: true });
    } catch {
      /* ignore click-through errors */
    }
    if (options.bounds !== undefined) {
      this.applyHudBounds(hud, resolveHudBoundsOnDisplays(this.hudOptions.bounds, ...this.currentDisplays()));
    }
  }

  /** Clear the stored rectangle and (when open) re-center the HUD on the primary display. */
  resetHudPosition(): HudBounds {
    this.hudOptions.bounds = null;
    const resolved = resolveHudBoundsOnDisplays(null, ...this.currentDisplays());
    const hud = this.getHudWindow();
    if (hud) this.applyHudBounds(hud, resolved);
    return resolved;
  }

  /** Re-clamp the open HUD into the connected displays after a display change. */
  reclampHudToDisplays(): void {
    const hud = this.getHudWindow();
    if (!hud || this.destroyed) return;
    try {
      const current = hud.getBounds();
      const resolved = resolveHudBoundsOnDisplays(
        { x: current.x, y: current.y, width: current.width, height: current.height },
        ...this.currentDisplays(),
      );
      if (
        resolved.x === current.x &&
        resolved.y === current.y &&
        resolved.width === current.width &&
        resolved.height === current.height
      ) {
        return;
      }
      this.hudOptions.bounds = resolved;
      this.applyHudBounds(hud, resolved);
      try {
        this.options.onHudBoundsChanged?.(resolved);
      } catch {
        /* ignore persistence errors */
      }
    } catch {
      /* ignore display clamp errors */
    }
  }

  /** Update titlebar overlay + background colors for the current config theme. */
  applyTheme(config: AppConfig): void {
    const win = this.getMainWindow();
    if (win) this.applyThemeToWindow(win, config.theme.mode, true);
  }

  /** Re-apply overlay colors when the OS theme changes (call from `nativeTheme.on('updated')`). */
  refreshSystemTheme(mode: AppConfig['theme']['mode']): void {
    if (mode !== 'system') return;
    const win = this.getMainWindow();
    if (win) this.applyThemeToWindow(win, mode, true);
  }

  createTray(handlers: TrayHandlers): void {
    if (this.tray || this.destroyed) return;
    this.trayHandlers = handlers;
    try {
      const icon = this.loadTrayIcon();
      const tray = new Tray(icon);
      tray.setToolTip('GW Reforged Tool');
      tray.on('click', () => this.trayHandlers?.onOpen());
      tray.on('double-click', () => this.trayHandlers?.onOpen());
      this.tray = tray;
    } catch (err) {
      // Tray is optional; never crash when the environment has no notification area.
      // eslint-disable-next-line no-console
      console.warn('Tray unavailable:', err instanceof Error ? err.message : err);
      this.tray = null;
    }
  }

  updateTray(config: AppConfig, game: GameStatus, updateStatus?: UpdateStatus | null): void {
    const tray = this.tray;
    const handlers = this.trayHandlers;
    if (!tray || !handlers || tray.isDestroyed()) return;
    const de = config.locale === 'de';
    const running = game.state === 'running';
    const canToggle = game.state === 'running' || game.state === 'stopped';
    const updateHint = resolveTrayUpdateHint(config.locale, updateStatus);
    const template: MenuItemConstructorOptions[] = [
      ...(updateHint
        ? [
            {
              label: updateHint,
              click: () => handlers.onOpenUpdate?.() ?? handlers.onOpen(),
            } as MenuItemConstructorOptions,
            { type: 'separator' } as MenuItemConstructorOptions,
          ]
        : []),
      { label: de ? 'Öffnen' : 'Open', click: () => handlers.onOpen() },
      {
        label: running || game.state === 'starting' ? (de ? 'Spiel stoppen' : 'Stop game') : de ? 'Spiel starten' : 'Start game',
        enabled: canToggle,
        click: () => handlers.onToggleGame(),
      },
      {
        label: de ? 'Fokus-HUD umschalten' : 'Toggle Focus HUD',
        type: 'checkbox',
        checked: this.isHudOpen(),
        click: () => handlers.onToggleHud(),
      },
      { type: 'separator' },
      { label: de ? 'Beenden' : 'Quit', click: () => handlers.onQuit() },
    ];
    try {
      tray.setContextMenu(Menu.buildFromTemplate(template));
    } catch {
      /* ignore tray menu errors */
    }
    try {
      tray.setToolTip(updateHint ? `GW Reforged Tool — ${updateHint}` : 'GW Reforged Tool');
    } catch {
      /* ignore tooltip errors */
    }
  }

  /** Destroy HUD + tray (app shutdown). Does not trigger the user-close HUD callback. */
  destroy(): void {
    this.destroyed = true;
    try {
      screen.removeListener('display-added', this.displayChangeListener);
      screen.removeListener('display-removed', this.displayChangeListener);
      screen.removeListener('display-metrics-changed', this.displayChangeListener);
    } catch {
      /* ignore */
    }
    this.clearHudBoundsTimer();
    const hud = this.hudWindow;
    this.hudWindow = null;
    this.clearHudBoundsTimer();
    if (hud && !hud.isDestroyed()) {
      this.hudClosingInternally = true;
      try {
        hud.destroy();
      } catch {
        /* ignore */
      } finally {
        this.hudClosingInternally = false;
      }
    }
    if (this.tray) {
      try {
        this.tray.destroy();
      } catch {
        /* ignore */
      }
      this.tray = null;
    }
    this.trayHandlers = null;
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private currentDisplays(): [DisplayWorkArea[], DisplayWorkArea] {
    let displays: DisplayWorkArea[] = [];
    let primary: DisplayWorkArea = { x: 0, y: 0, width: 1920, height: 1080 };
    try {
      const all = screen.getAllDisplays();
      displays = all.map((d) => ({ x: d.workArea.x, y: d.workArea.y, width: d.workArea.width, height: d.workArea.height }));
      const p = screen.getPrimaryDisplay();
      primary = { x: p.workArea.x, y: p.workArea.y, width: p.workArea.width, height: p.workArea.height };
      if (displays.length === 0) displays = [primary];
    } catch {
      displays = [primary];
    }
    return [displays, primary];
  }

  private applyHudBounds(hud: BrowserWindow, bounds: HudBounds): void {
    try {
      if (hud.isDestroyed()) return;
      this.lastProgrammaticHudBounds = { ...bounds };
      hud.setBounds(bounds);
    } catch {
      /* ignore bounds errors */
    }
  }

  private clearHudBoundsTimer(): void {
    if (this.hudBoundsTimer) {
      clearTimeout(this.hudBoundsTimer);
      this.hudBoundsTimer = null;
    }
  }

  private scheduleHudBoundsPersist(): void {
    if (this.destroyed || !this.options.onHudBoundsChanged) return;
    this.clearHudBoundsTimer();
    this.hudBoundsTimer = setTimeout(() => {
      this.hudBoundsTimer = null;
      const hud = this.getHudWindow();
      if (!hud || this.destroyed) return;
      try {
        const b = hud.getBounds();
        const last = this.lastProgrammaticHudBounds;
        this.lastProgrammaticHudBounds = null;
        if (last && last.x === b.x && last.y === b.y && last.width === b.width && last.height === b.height) {
          return;
        }
        const normalized = normalizeHudBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
        if (normalized) this.options.onHudBoundsChanged?.(normalized);
      } catch {
        /* ignore */
      }
    }, HUD_BOUNDS_PERSIST_DEBOUNCE_MS);
    this.hudBoundsTimer.unref?.();
  }

  private createHudWindow(): BrowserWindow | null {
    const iconPath = resolveIconPath();
    try {
      const resolved = resolveHudBoundsOnDisplays(this.hudOptions.bounds, ...this.currentDisplays());
      const hud = new BrowserWindow({
        x: resolved.x,
        y: resolved.y,
        width: resolved.width,
        height: resolved.height,
        show: false,
        frame: false,
        transparent: true,
        resizable: false,
        hasShadow: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        backgroundColor: '#00000000',
        title: 'GW Reforged Tool HUD',
        ...(iconPath ? { icon: iconPath } : {}),
        webPreferences: {
          preload: this.options.preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
          spellcheck: false,
        },
      });
      this.lastProgrammaticHudBounds = { ...resolved };
      try {
        hud.setAlwaysOnTop(true, 'floating');
      } catch {
        hud.setAlwaysOnTop(true);
      }
      try {
        hud.setOpacity(this.hudOptions.opacity);
      } catch {
        /* ignore */
      }
      try {
        hud.setIgnoreMouseEvents(this.hudOptions.clickThrough, { forward: true });
      } catch {
        /* ignore */
      }
      this.hardenWebContents(hud);
      hud.once('ready-to-show', () => {
        if (!hud.isDestroyed()) hud.show();
      });
      hud.on('moved', () => this.scheduleHudBoundsPersist());
      hud.on('resize', () => this.scheduleHudBoundsPersist());
      hud.on('closed', () => {
        const wasCurrent = this.hudWindow === hud;
        if (wasCurrent) {
          this.hudWindow = null;
          this.clearHudBoundsTimer();
        }
        if (wasCurrent && !this.hudClosingInternally && !this.destroyed) {
          try {
            this.options.onHudClosed?.();
          } catch {
            /* ignore */
          }
        }
      });
      void this.loadRenderer(hud, 'hud');
      return hud;
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('Unable to create HUD window:', err instanceof Error ? err.message : err);
      return null;
    }
  }

  private applyThemeToWindow(win: BrowserWindow, mode: AppConfig['theme']['mode'], live: boolean): void {
    if (win.isDestroyed()) return;
    const colors = resolveThemeColors(mode, nativeTheme.shouldUseDarkColors);
    try {
      win.setBackgroundColor(colors.surface);
    } catch {
      /* ignore */
    }
    if (process.platform === 'darwin') return;
    try {
      if (live) {
        win.setTitleBarOverlay({
          color: colors.surface,
          symbolColor: colors.symbol,
          height: TITLEBAR_OVERLAY_HEIGHT,
        });
      }
    } catch {
      /* ignore overlay errors on unsupported platforms/window states */
    }
  }

  private async loadRenderer(win: BrowserWindow, hash?: 'hud'): Promise<void> {
    const devUrl = this.options.rendererUrl;
    try {
      if (devUrl) {
        let target = devUrl;
        if (hash) {
          const url = new URL(devUrl);
          url.hash = hash;
          target = url.toString();
        }
        await win.loadURL(target);
      } else {
        const file = join(__dirname, '../renderer/index.html');
        if (hash) await win.loadFile(file, { hash });
        else await win.loadFile(file);
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('Failed to load renderer:', err instanceof Error ? err.message : err);
    }
  }

  private hardenWebContents(win: BrowserWindow): void {
    win.webContents.setWindowOpenHandler(({ url }) => {
      safeOpenExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event, url) => {
      // Exact-entry allow-list (P2-4): file:// URLs share the opaque "null" origin, so only the
      // exact entry document (prod) or the dev server origin (dev) may be navigated to.
      if (isAllowedNavigation(win.webContents.getURL(), url, this.options.rendererUrl)) return;
      event.preventDefault();
      safeOpenExternal(url);
    });
  }

  private loadTrayIcon(): NativeImage {
    const iconPath = resolveIconPath();
    if (iconPath) {
      const fromFile = nativeImage.createFromPath(iconPath);
      if (!fromFile.isEmpty()) {
        return process.platform === 'win32' ? fromFile : fromFile.resize({ width: 18, height: 18 });
      }
    }
    const fallback = nativeImage.createFromDataURL(FALLBACK_TRAY_ICON_DATA_URL);
    return fallback;
  }
}
