import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '@shared/contracts';
import { createDefaultConfig } from '../../src/main/services/configValidation';
import { ConfigService } from '../../src/main/services/configService';
import { createHudController, type HudWindowPort } from '../../src/main/services/hudController';
import { captureEmit, fakeLogger, makeTempDir, removeTempDir } from './helpers';

let dir: string;

beforeEach(() => {
  dir = makeTempDir('gwrt-hud-');
});

afterEach(() => {
  removeTempDir(dir);
});

/** Fake HUD window port mirroring `WindowManager.toggleHud` semantics. */
function createFakeHudWindow(options: { noHud?: boolean; canOpen?: boolean } = {}) {
  let open = false;
  let mainWindowReady = options.canOpen ?? true;
  const calls: boolean[] = [];
  let userCloseCallback: (() => void) | null = null;
  const port: HudWindowPort = {
    get noHud() {
      return options.noHud === true;
    },
    canOpen: () => mainWindowReady,
    isOpen: () => open,
    toggle: (want: boolean) => {
      calls.push(want);
      if (want) {
        if (options.noHud === true || !mainWindowReady) return false;
        open = true;
        return true;
      }
      open = false;
      return false;
    },
  };
  return {
    port,
    calls,
    isOpen: () => open,
    setMainReady: (ready: boolean) => {
      mainWindowReady = ready;
    },
    setNoHud: (value: boolean) => {
      options.noHud = value;
    },
    /** Simulate the user closing the window directly (Alt+F4) → triggers the closed callback. */
    simulateUserClose: () => {
      if (!open) return;
      open = false;
      userCloseCallback?.();
    },
    onUserClose: (cb: () => void) => {
      userCloseCallback = cb;
    },
  };
}

function setup(options: { noHud?: boolean; canOpen?: boolean } = {}) {
  const log = fakeLogger();
  const { events, emit } = captureEmit();
  const configService = new ConfigService({
    userDataPath: dir,
    logger: log,
    emit,
    getHasWebhook: () => false,
  });
  configService.init();
  const window = createFakeHudWindow(options);
  const controller = createHudController({
    hudWindow: window.port,
    getConfig: () => configService.getConfig(),
    updateConfig: (patch) => configService.update(patch),
    logger: log,
  });
  window.onUserClose(() => controller.handleWindowClosedByUser());
  const configEvents = () => events.filter((e) => e.event === 'config:changed').map((e) => e.payload as AppConfig);
  return { controller, window, configService, configEvents, log };
}

describe('HUD controller (hud:setOpen logic)', () => {
  it('opens the HUD, persists hudOpen=true and emits config:changed', () => {
    const { controller, window, configService, configEvents } = setup();
    expect(configService.getConfig().window.hudOpen).toBe(false);
    expect(controller.setOpen(true)).toEqual({ open: true });
    expect(window.isOpen()).toBe(true);
    expect(configService.getConfig().window.hudOpen).toBe(true);
    expect(configEvents()).toHaveLength(1);
    expect(configEvents()[0].window.hudOpen).toBe(true);
    expect(JSON.parse(readFileSync(configService.filePath, 'utf8')).window.hudOpen).toBe(true);
  });

  it('is idempotent: opening an already open HUD does not create a second window or extra config writes', () => {
    const { controller, window, configEvents } = setup();
    expect(controller.setOpen(true)).toEqual({ open: true });
    expect(window.calls).toEqual([true]);
    expect(configEvents()).toHaveLength(1);
    expect(controller.setOpen(true)).toEqual({ open: true });
    expect(window.calls).toEqual([true]); // toggle not called again
    expect(configEvents()).toHaveLength(1);
  });

  it('closes the HUD and persists hudOpen=false', () => {
    const { controller, window, configService, configEvents } = setup();
    controller.setOpen(true);
    expect(controller.setOpen(false)).toEqual({ open: false });
    expect(window.isOpen()).toBe(false);
    expect(configService.getConfig().window.hudOpen).toBe(false);
    expect(configEvents()).toHaveLength(2);
    // Closing an already closed HUD is idempotent.
    expect(controller.setOpen(false)).toEqual({ open: false });
    expect(window.calls).toEqual([true, false]);
    expect(configEvents()).toHaveLength(2);
  });

  it('honours GW_REFORGED_NO_HUD semantics: reports open=false, never opens, persists false', () => {
    const { controller, window, configService, configEvents } = setup({ noHud: true });
    expect(controller.setOpen(true)).toEqual({ open: false });
    expect(window.isOpen()).toBe(false);
    expect(window.calls).toEqual([]); // toggle never called
    expect(configService.getConfig().window.hudOpen).toBe(false);
    expect(configEvents()).toHaveLength(0); // nothing changed
  });

  it('returns actual open=false when the main window is not ready yet', () => {
    const { controller, window, configService } = setup({ canOpen: false });
    expect(controller.setOpen(true)).toEqual({ open: false });
    expect(window.isOpen()).toBe(false);
    expect(configService.getConfig().window.hudOpen).toBe(false);
    window.setMainReady(true);
    expect(controller.setOpen(true)).toEqual({ open: true });
    expect(window.isOpen()).toBe(true);
  });

  it('user closing the window persists hudOpen=false without re-creating it', () => {
    const { controller, window, configService, configEvents } = setup();
    controller.setOpen(true);
    const callsBefore = [...window.calls];
    window.simulateUserClose();
    expect(window.isOpen()).toBe(false);
    expect(configService.getConfig().window.hudOpen).toBe(false);
    expect(window.calls).toEqual(callsBefore); // no toggle(false) re-entry
    expect(configEvents().at(-1)?.window.hudOpen).toBe(false);
    // Calling handleWindowClosedByUser again is a no-op.
    const count = configEvents().length;
    controller.handleWindowClosedByUser();
    expect(configEvents().length).toBe(count);
  });

  it('syncFromConfig opens/closes the window without writing config back', () => {
    const { controller, window, configService, configEvents } = setup();
    const open = configService.getConfig();
    open.window.hudOpen = true;
    controller.syncFromConfig(open);
    expect(window.isOpen()).toBe(true);
    expect(configEvents()).toHaveLength(0);
    controller.syncFromConfig(open); // idempotent
    expect(window.calls).toEqual([true]);
    const closed = { ...open, window: { ...open.window, hudOpen: false } };
    controller.syncFromConfig(closed);
    expect(window.isOpen()).toBe(false);
    expect(window.calls).toEqual([true, false]);
  });

  it('syncFromConfig does not open the HUD when NO_HUD is active', () => {
    const { controller, window } = setup({ noHud: true });
    const cfg = createDefaultConfig();
    cfg.window.hudOpen = true;
    controller.syncFromConfig(cfg);
    expect(window.isOpen()).toBe(false);
    expect(window.calls).toEqual([]);
  });

  it('persists state through config:update round-trips (renderer-driven toggle)', () => {
    const { controller, configService } = setup();
    // Renderer calls hud:setOpen → controller; config changes flow through ConfigService.
    controller.setOpen(true);
    expect(configService.update({ theme: { mode: 'light' } }).window.hudOpen).toBe(true); // unrelated update keeps it
    const updated = configService.update({ window: { hudOpen: false } });
    expect(updated.window.hudOpen).toBe(false);
    // Controller reconciles the window when config changes (config listener calls syncFromConfig).
    controller.syncFromConfig(updated);
    expect(controller.setOpen(false)).toEqual({ open: false });
  });
});
