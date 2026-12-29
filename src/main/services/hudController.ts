import type { AppConfig, HudBounds, HudOptionsState } from '@shared/contracts';
import { clampHudOpacity, normalizeHudBounds } from '@shared/domain/hudGeometry';
import { isPlainObject } from '@shared/domain/util';
import type { HudController } from './ports';
import type { LoggerLike } from './common';

/** Thin port over the Electron HUD window (implemented by `WindowManager`). */
export interface HudWindowPort {
  /** True when the HUD is disabled by environment (`GW_REFORGED_NO_HUD=1`). */
  readonly noHud: boolean;
  /** True once the main window exists (the HUD is only created after it). */
  canOpen(): boolean;
  isOpen(): boolean;
  /** Open or close the HUD window; returns the actual resulting open state. Idempotent. */
  toggle(open: boolean): boolean;
  /** Apply (and remember) opacity / click-through / bounds live. Optional for lightweight ports. */
  setOptions?(options: { opacity?: number; clickThrough?: boolean; bounds?: HudBounds | null }): void;
  /** Re-center the HUD on the primary display (clears the stored rectangle). */
  resetPosition?(): void;
}

export interface HudControllerLike extends HudController {
  /** Called when the user closes the HUD window directly (Alt+F4 etc.). */
  handleWindowClosedByUser(): void;
  /** Reconcile the HUD window with persisted config without writing config back. */
  syncFromConfig(config: AppConfig): void;
}

export interface HudWindowPatch {
  hudOpen?: boolean;
  hudOpacity?: number;
  hudClickThrough?: boolean;
  hudBounds?: HudBounds | null;
}

export interface CreateHudControllerOptions {
  hudWindow: HudWindowPort;
  getConfig: () => AppConfig;
  updateConfig: (patch: { window: HudWindowPatch }) => unknown;
  logger?: LoggerLike;
}

function effectiveOpacity(config: AppConfig): number {
  return clampHudOpacity(config.window.hudOpacity);
}

function effectiveClickThrough(config: AppConfig): boolean {
  return config.window.hudClickThrough === true;
}

function effectiveBounds(config: AppConfig): HudBounds | null {
  return normalizeHudBounds(config.window.hudBounds);
}

function sameBounds(a: HudBounds | null, b: HudBounds | null): boolean {
  if (a === null || b === null) return a === b;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/**
 * HUD state logic (testable without Electron):
 * - `setOpen(true)` (RPC `hud:setOpen`) is idempotent, honours NO_HUD (actual open=false) and
 *   persists the actual state into `config.window.hudOpen` (which emits `config:changed`).
 * - `handleWindowClosedByUser()` persists window.hudOpen=false without re-creating the window.
 * - `syncFromConfig()` applies HUD options live and opens/closes the window when config changes
 *   without re-writing config.
 * - `setOptions()` (RPC `hud:setOptions`) validates opacity (0.3–1.0, clamped) and clickThrough
 *   (boolean), persists `window.hudOpacity` / `window.hudClickThrough` and applies them live.
 * - `resetPosition()` (RPC `hud:resetPosition`) clears `window.hudBounds` and re-centers the HUD.
 * - `handleBoundsChanged()` persists a clamped `window.hudBounds` after user moves/resizes.
 */
export function createHudController(options: CreateHudControllerOptions): HudControllerLike {
  const persist = (open: boolean): void => {
    try {
      if (options.getConfig().window.hudOpen !== open) {
        options.updateConfig({ window: { hudOpen: open } });
      }
    } catch (err) {
      options.logger?.warn('Failed to persist HUD state', err instanceof Error ? err.message : undefined);
    }
  };

  const readState = (): HudOptionsState => {
    const config = options.getConfig();
    return {
      open: options.hudWindow.isOpen(),
      opacity: effectiveOpacity(config),
      clickThrough: effectiveClickThrough(config),
      bounds: effectiveBounds(config),
    };
  };

  return {
    setOpen(open: boolean): { open: boolean } {
      const want = open === true;
      const hw = options.hudWindow;
      if (want) {
        if (hw.noHud) {
          if (hw.isOpen()) hw.toggle(false);
          persist(false);
          return { open: false };
        }
        if (hw.isOpen()) {
          // Already open → idempotent, just make sure config reflects it.
          persist(true);
          return { open: true };
        }
        if (!hw.canOpen()) {
          persist(false);
          return { open: false };
        }
        // Make sure the window is created with the persisted options even if no config change
        // event reached the window layer yet.
        const config = options.getConfig();
        hw.setOptions?.({
          opacity: effectiveOpacity(config),
          clickThrough: effectiveClickThrough(config),
          bounds: effectiveBounds(config),
        });
        const actual = hw.toggle(true);
        persist(actual);
        return { open: actual };
      }
      if (hw.isOpen()) hw.toggle(false);
      persist(false);
      return { open: false };
    },

    getOptions(): HudOptionsState {
      return readState();
    },

    setOptions(patch: unknown): HudOptionsState {
      if (!isPlainObject(patch)) throw new Error('Invalid HUD options');
      const rawOpacity = patch.opacity;
      const rawClickThrough = patch.clickThrough;
      if (rawOpacity !== undefined && (typeof rawOpacity !== 'number' || !Number.isFinite(rawOpacity))) {
        throw new Error('Invalid HUD options: opacity must be a number between 0.3 and 1.0');
      }
      if (rawClickThrough !== undefined && typeof rawClickThrough !== 'boolean') {
        throw new Error('Invalid HUD options: clickThrough must be a boolean');
      }
      const current = options.getConfig();
      const nextOpacity = rawOpacity !== undefined ? clampHudOpacity(rawOpacity) : effectiveOpacity(current);
      const nextClickThrough =
        rawClickThrough !== undefined ? rawClickThrough : effectiveClickThrough(current);
      const windowPatch: HudWindowPatch = {};
      if (nextOpacity !== effectiveOpacity(current)) windowPatch.hudOpacity = nextOpacity;
      if (nextClickThrough !== effectiveClickThrough(current)) windowPatch.hudClickThrough = nextClickThrough;
      if (Object.keys(windowPatch).length > 0) {
        options.updateConfig({ window: windowPatch });
      }
      options.hudWindow.setOptions?.({ opacity: nextOpacity, clickThrough: nextClickThrough });
      return readState();
    },

    resetPosition(): HudOptionsState {
      const current = options.getConfig();
      if (current.window.hudBounds !== null && current.window.hudBounds !== undefined) {
        options.updateConfig({ window: { hudBounds: null } });
      }
      options.hudWindow.resetPosition?.();
      return readState();
    },

    handleBoundsChanged(bounds: unknown): void {
      const normalized = normalizeHudBounds(bounds);
      if (!normalized) return;
      const current = effectiveBounds(options.getConfig());
      if (sameBounds(current, normalized)) return;
      try {
        options.updateConfig({ window: { hudBounds: normalized } });
      } catch (err) {
        options.logger?.warn('Failed to persist HUD bounds', err instanceof Error ? err.message : undefined);
      }
    },

    handleWindowClosedByUser(): void {
      persist(false);
    },

    syncFromConfig(config: AppConfig): void {
      const hw = options.hudWindow;
      const opacity = effectiveOpacity(config);
      const clickThrough = effectiveClickThrough(config);
      const bounds = effectiveBounds(config);
      hw.setOptions?.({ opacity, clickThrough, bounds });
      const want = config.window.hudOpen === true && !hw.noHud;
      if (want === hw.isOpen()) return;
      if (want) {
        if (hw.canOpen()) hw.toggle(true);
      } else {
        hw.toggle(false);
      }
    },
  };
}
