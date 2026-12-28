import type { AppConfig } from '@shared/contracts';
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
}

export interface HudControllerLike extends HudController {
  /** Called when the user closes the HUD window directly (Alt+F4 etc.). */
  handleWindowClosedByUser(): void;
  /** Reconcile the HUD window with persisted config without writing config back. */
  syncFromConfig(config: AppConfig): void;
}

export interface CreateHudControllerOptions {
  hudWindow: HudWindowPort;
  getConfig: () => AppConfig;
  updateConfig: (patch: { window: { hudOpen: boolean } }) => unknown;
  logger?: LoggerLike;
}

/**
 * HUD state logic (testable without Electron):
 * - `setOpen(true)` (RPC `hud:setOpen`) is idempotent, honours NO_HUD (actual open=false) and
 *   persists the actual state into `config.window.hudOpen` (which emits `config:changed`).
 * - `handleWindowClosedByUser()` persists window.hudOpen=false without re-creating the window.
 * - `syncFromConfig()` opens/closes the window when config changes without re-writing config.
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
        const actual = hw.toggle(true);
        persist(actual);
        return { open: actual };
      }
      if (hw.isOpen()) hw.toggle(false);
      persist(false);
      return { open: false };
    },

    handleWindowClosedByUser(): void {
      persist(false);
    },

    syncFromConfig(config: AppConfig): void {
      const hw = options.hudWindow;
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
