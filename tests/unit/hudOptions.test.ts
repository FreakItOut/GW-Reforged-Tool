import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig, HudBounds } from '@shared/contracts';
import {
  clampHudBoundsToArea,
  clampHudOpacity,
  defaultHudBounds,
  isHudBoundsVisibleOnDisplays,
  normalizeHudBounds,
  resolveHudBoundsOnDisplays,
  type DisplayWorkArea,
} from '@shared/domain/hudGeometry';
import { createDefaultConfig, applyConfigPatch, sanitizeConfig } from '../../src/main/services/configValidation';
import { ConfigService } from '../../src/main/services/configService';
import { createHudController, type HudWindowPort } from '../../src/main/services/hudController';
import { captureEmit, fakeLogger, makeTempDir, removeTempDir } from './helpers';

let dir: string;

beforeEach(() => {
  dir = makeTempDir('gwrt-hud-options-');
});

afterEach(() => {
  removeTempDir(dir);
});

const PRIMARY: DisplayWorkArea = { x: 0, y: 0, width: 1920, height: 1040 };
const LEFT: DisplayWorkArea = { x: -1920, y: 0, width: 1920, height: 1040 };
const RIGHT: DisplayWorkArea = { x: 1920, y: 0, width: 1920, height: 1040 };

function inside(b: HudBounds, area: DisplayWorkArea): boolean {
  return (
    b.x >= area.x &&
    b.y >= area.y &&
    b.x + b.width <= area.x + area.width &&
    b.y + b.height <= area.y + area.height
  );
}

describe('HUD geometry (pure)', () => {
  it('clamps opacity to 0.3–1.0 and rounds to two decimals', () => {
    expect(clampHudOpacity(0)).toBe(0.3);
    expect(clampHudOpacity(0.1)).toBe(0.3);
    expect(clampHudOpacity(0.3)).toBe(0.3);
    expect(clampHudOpacity(0.7)).toBe(0.7);
    expect(clampHudOpacity(0.555)).toBe(0.56);
    expect(clampHudOpacity(1)).toBe(1);
    expect(clampHudOpacity(5)).toBe(1);
    expect(clampHudOpacity(Number.NaN)).toBe(1);
    expect(clampHudOpacity('0.5')).toBe(1);
    expect(clampHudOpacity(undefined, 0.8)).toBe(0.8);
  });

  it('normalizes bounds and rejects malformed input', () => {
    expect(normalizeHudBounds(null)).toBeNull();
    expect(normalizeHudBounds({ x: 0, y: 0, width: '420', height: 200 })).toBeNull();
    expect(normalizeHudBounds({ x: 1, y: 2 })).toBeNull();
    expect(normalizeHudBounds({ x: 10.6, y: -20.2, width: 100, height: 50 })).toEqual({
      x: 11,
      y: -20,
      width: 240,
      height: 120,
    });
    expect(normalizeHudBounds({ x: 0, y: 0, width: 99999, height: 99999 })).toEqual({
      x: 0,
      y: 0,
      width: 1600,
      height: 1200,
    });
  });

  it('centers default bounds on the primary work area', () => {
    expect(defaultHudBounds(PRIMARY)).toEqual({ x: 750, y: 420, width: 420, height: 200 });
    // (1040 - 200) / 2 = 420
    // Smaller primary display: size is limited to the work area.
    const small = { x: 100, y: 50, width: 300, height: 180 };
    expect(defaultHudBounds(small)).toEqual({ x: 100, y: 50, width: 300, height: 180 });
  });

  it('treats a rectangle as visible only when at least 48×32 DIP overlaps a display', () => {
    expect(isHudBoundsVisibleOnDisplays({ x: 0, y: 0, width: 420, height: 200 }, [PRIMARY])).toBe(true);
    expect(isHudBoundsVisibleOnDisplays({ x: 1900, y: 100, width: 420, height: 200 }, [PRIMARY])).toBe(false);
    expect(isHudBoundsVisibleOnDisplays({ x: 1880, y: 100, width: 420, height: 200 }, [PRIMARY])).toBe(false); // overlap 40 < 48
    expect(isHudBoundsVisibleOnDisplays({ x: 1872, y: 100, width: 420, height: 200 }, [PRIMARY])).toBe(true); // overlap 48
    expect(isHudBoundsVisibleOnDisplays({ x: -1900, y: 0, width: 420, height: 200 }, [PRIMARY, LEFT])).toBe(true);
    expect(isHudBoundsVisibleOnDisplays({ x: 5000, y: 0, width: 420, height: 200 }, [PRIMARY])).toBe(false);
    expect(isHudBoundsVisibleOnDisplays(null, [PRIMARY])).toBe(false);
    expect(isHudBoundsVisibleOnDisplays({ x: 0, y: 0, width: 420, height: 200 }, [])).toBe(false);
  });

  it('clamps a rectangle fully into its display work area', () => {
    expect(clampHudBoundsToArea({ x: 1800, y: 950, width: 420, height: 200 }, PRIMARY)).toEqual({
      x: 1500,
      y: 840,
      width: 420,
      height: 200,
    });
    expect(clampHudBoundsToArea({ x: -50, y: -50, width: 420, height: 200 }, PRIMARY)).toEqual({
      x: 0,
      y: 0,
      width: 420,
      height: 200,
    });
  });

  it('centers on primary when no valid bounds are saved', () => {
    expect(resolveHudBoundsOnDisplays(null, [PRIMARY, RIGHT], PRIMARY)).toEqual(defaultHudBounds(PRIMARY));
    expect(resolveHudBoundsOnDisplays(undefined, [PRIMARY], PRIMARY)).toEqual(defaultHudBounds(PRIMARY));
    expect(resolveHudBoundsOnDisplays({ x: 0 } as unknown as HudBounds, [PRIMARY], PRIMARY)).toEqual(
      defaultHudBounds(PRIMARY),
    );
  });

  it('restores visible bounds on a secondary monitor (negative coordinates) and clamps to it', () => {
    const saved = { x: -1000, y: 200, width: 420, height: 200 };
    expect(resolveHudBoundsOnDisplays(saved, [PRIMARY, LEFT], PRIMARY)).toEqual(saved);
    const partiallyOff = { x: -2000, y: 100, width: 420, height: 200 }; // left edge 80 DIP off-screen
    const resolved = resolveHudBoundsOnDisplays(partiallyOff, [PRIMARY, LEFT], PRIMARY);
    expect(resolved).toEqual({ x: -1920, y: 100, width: 420, height: 200 });
    expect(inside(resolved, LEFT)).toBe(true);
  });

  it('moves a rectangle from a disconnected monitor onto the nearest connected display', () => {
    // Saved on a right-hand monitor that is no longer connected.
    const saved = { x: 2020, y: 200, width: 420, height: 200 };
    const resolved = resolveHudBoundsOnDisplays(saved, [PRIMARY, LEFT], PRIMARY);
    expect(inside(resolved, PRIMARY)).toBe(true);
    expect(resolved).toEqual({ x: 1500, y: 200, width: 420, height: 200 });

    // Saved on a left-hand monitor that is no longer connected → nearest is now primary.
    const savedLeft = { x: -1200, y: 200, width: 420, height: 200 };
    const resolvedLeft = resolveHudBoundsOnDisplays(savedLeft, [PRIMARY, RIGHT], PRIMARY);
    expect(inside(resolvedLeft, PRIMARY)).toBe(true);
    expect(resolvedLeft).toEqual({ x: 0, y: 200, width: 420, height: 200 });
  });

  it('clamps oversized saved bounds to the target display size', () => {
    const saved = { x: 10, y: 10, width: 3000, height: 2000 };
    const resolved = resolveHudBoundsOnDisplays(saved, [PRIMARY], PRIMARY);
    expect(resolved).toEqual({ x: 10, y: 0, width: 1600, height: 1040 });
    expect(inside(resolved, PRIMARY)).toBe(true);
  });
});

describe('HUD config defaults, sanitize and strict validation', () => {
  it('has documented HUD/update defaults', () => {
    const cfg = createDefaultConfig();
    expect(cfg.window.hudOpacity).toBe(1);
    expect(cfg.window.hudClickThrough).toBe(false);
    expect(cfg.window.hudBounds).toBeNull();
    expect(cfg.update.installOnQuit).toBe(false);
  });

  it('merges HUD defaults into existing configs without warnings', () => {
    const legacy = createDefaultConfig() as unknown as Record<string, unknown>;
    const w = legacy.window as Record<string, unknown>;
    delete w.hudOpacity;
    delete w.hudClickThrough;
    delete w.hudBounds;
    delete (legacy.update as Record<string, unknown>).installOnQuit;
    const { config, warnings } = sanitizeConfig(legacy, { hasWebhook: false });
    expect(config.window.hudOpacity).toBe(1);
    expect(config.window.hudClickThrough).toBe(false);
    expect(config.window.hudBounds).toBeNull();
    expect(config.update.installOnQuit).toBe(false);
    expect(warnings).toEqual([]);
  });

  it('sanitizes invalid HUD values leniently (clamp/warn/fallback)', () => {
    const raw = createDefaultConfig() as unknown as Record<string, unknown>;
    raw.window = {
      hudOpacity: 0.1,
      hudClickThrough: 'yes',
      hudBounds: { x: 100, y: 200, width: 99, height: 99999 },
    };
    const out = sanitizeConfig(raw, { hasWebhook: false });
    expect(out.config.window.hudOpacity).toBe(0.3);
    expect(out.config.window.hudClickThrough).toBe(false);
    expect(out.warnings.some((w) => w.includes('window.hudClickThrough'))).toBe(true);
    expect(out.config.window.hudBounds).toEqual({ x: 100, y: 200, width: 240, height: 1200 });

    const bad = sanitizeConfig({ window: { hudOpacity: 'x', hudBounds: 'nope' } }, { hasWebhook: false });
    expect(bad.config.window.hudOpacity).toBe(1);
    expect(bad.config.window.hudBounds).toBeNull();
    expect(bad.warnings.some((w) => w.includes('window.hudOpacity'))).toBe(true);
    expect(bad.warnings.some((w) => w.includes('window.hudBounds'))).toBe(true);
  });

  it('strictly validates HUD and installOnQuit patches (clamp numbers, reject wrong types)', () => {
    const cfg = createDefaultConfig();
    const patched = applyConfigPatch(
      cfg,
      {
        window: {
          hudOpacity: 2,
          hudClickThrough: true,
          hudBounds: { x: -100, y: 20.4, width: 100, height: 9000 },
        },
        update: { installOnQuit: true },
      },
      { hasWebhook: false },
    );
    expect(patched.window.hudOpacity).toBe(1);
    expect(patched.window.hudClickThrough).toBe(true);
    expect(patched.window.hudBounds).toEqual({ x: -100, y: 20, width: 240, height: 1200 });
    expect(patched.update.installOnQuit).toBe(true);

    expect(applyConfigPatch(patched, { window: { hudOpacity: 0.05 } }, { hasWebhook: false }).window.hudOpacity).toBe(0.3);
    expect(applyConfigPatch(patched, { window: { hudBounds: null } }, { hasWebhook: false }).window.hudBounds).toBeNull();

    const bad: Array<[unknown, RegExp]> = [
      [{ window: { hudOpacity: '0.5' } }, /Invalid config: window\.hudOpacity/],
      [{ window: { hudOpacity: Number.NaN } }, /Invalid config: window\.hudOpacity/],
      [{ window: { hudClickThrough: 'yes' } }, /Invalid config: window\.hudClickThrough/],
      [{ window: { hudBounds: 'x' } }, /Invalid config: window\.hudBounds/],
      [{ window: { hudBounds: { x: 0, y: 0, width: 420 } } }, /Invalid config: window\.hudBounds\.height/],
      [{ window: { hudBounds: { x: NaN, y: 0, width: 420, height: 200 } } }, /Invalid config: window\.hudBounds\.x/],
      [{ update: { installOnQuit: 'yes' } }, /Invalid config: update\.installOnQuit/],
    ];
    for (const [patch, pattern] of bad) {
      expect(() => applyConfigPatch(cfg, patch, { hasWebhook: false })).toThrow(pattern);
    }
    // sanitize keeps a boolean installOnQuit and warns on invalid values.
    expect(sanitizeConfig({ update: { installOnQuit: true } }, { hasWebhook: false }).config.update.installOnQuit).toBe(true);
    const wrong = sanitizeConfig({ update: { installOnQuit: 1 } }, { hasWebhook: false });
    expect(wrong.config.update.installOnQuit).toBe(false);
    expect(wrong.warnings.some((w) => w.includes('update.installOnQuit'))).toBe(true);
  });
});

function setup() {
  const log = fakeLogger();
  const { events, emit } = captureEmit();
  const configService = new ConfigService({
    userDataPath: dir,
    logger: log,
    emit,
    getHasWebhook: () => false,
  });
  configService.init();
  let open = false;
  const applied: Array<{ opacity?: number; clickThrough?: boolean; bounds?: HudBounds | null }> = [];
  let resetCalls = 0;
  const port: HudWindowPort = {
    noHud: false,
    canOpen: () => true,
    isOpen: () => open,
    toggle: (want: boolean) => {
      open = want === true;
      return open;
    },
    setOptions: (options) => {
      applied.push(options);
    },
    resetPosition: () => {
      resetCalls += 1;
    },
  };
  const controller = createHudController({
    hudWindow: port,
    getConfig: () => configService.getConfig(),
    updateConfig: (patch) => configService.update(patch),
    logger: log,
  });
  const configEvents = (): AppConfig[] =>
    events.filter((e) => e.event === 'config:changed').map((e) => e.payload as AppConfig);
  return { controller, configService, applied, configEvents, getOpen: () => open, getResetCalls: () => resetCalls };
}

describe('HUD controller options (hud:getOptions / hud:setOptions / hud:resetPosition)', () => {
  it('reports defaults and current open state', () => {
    const { controller, getOpen } = setup();
    expect(controller.getOptions()).toEqual({ open: false, opacity: 1, clickThrough: false, bounds: null });
    controller.setOpen(true);
    expect(getOpen()).toBe(true);
    expect(controller.getOptions().open).toBe(true);
  });

  it('validates, persists and applies opacity and click-through live', () => {
    const { controller, configService, applied, configEvents } = setup();
    controller.setOpen(true);
    const state = controller.setOptions({ opacity: 0.6, clickThrough: true });
    expect(state).toEqual({ open: true, opacity: 0.6, clickThrough: true, bounds: null });
    expect(configService.getConfig().window.hudOpacity).toBe(0.6);
    expect(configService.getConfig().window.hudClickThrough).toBe(true);
    expect(applied.at(-1)).toMatchObject({ opacity: 0.6, clickThrough: true });
    expect(configEvents().at(-1)?.window).toMatchObject({ hudOpacity: 0.6, hudClickThrough: true });
    // persisted to disk
    expect(JSON.parse(readFileSync(configService.filePath, 'utf8')).window).toMatchObject({
      hudOpacity: 0.6,
      hudClickThrough: true,
    });
  });

  it('clamps opacity into 0.3–1.0 and rejects invalid payloads', () => {
    const { controller, configService, configEvents } = setup();
    expect(controller.setOptions({ opacity: 0.05 }).opacity).toBe(0.3);
    expect(controller.setOptions({ opacity: 5 }).opacity).toBe(1);
    expect(controller.setOptions({ opacity: 0.777 }).opacity).toBe(0.78);
    expect(configService.getConfig().window.hudOpacity).toBe(0.78);

    const eventsBefore = configEvents().length;
    for (const bad of [null, 'x', 1, [], { opacity: '0.5' }, { opacity: Number.NaN }, { opacity: Infinity }, { clickThrough: 'yes' }, { clickThrough: 1 }]) {
      expect(() => controller.setOptions(bad), JSON.stringify(bad)).toThrow(/Invalid HUD options/);
    }
    expect(configEvents().length).toBe(eventsBefore);
    // empty patch is a no-op that returns the current state.
    expect(controller.setOptions({})).toEqual({ open: false, opacity: 0.78, clickThrough: false, bounds: null });
    expect(configEvents().length).toBe(eventsBefore);
  });

  it('resetPosition clears persisted bounds and calls the window reset hook', () => {
    const { controller, configService, configEvents, getResetCalls } = setup();
    controller.handleBoundsChanged({ x: 100, y: 120, width: 420, height: 200 });
    expect(configService.getConfig().window.hudBounds).toEqual({ x: 100, y: 120, width: 420, height: 200 });
    const countBefore = configEvents().length;
    const state = controller.resetPosition();
    expect(state.bounds).toBeNull();
    expect(configService.getConfig().window.hudBounds).toBeNull();
    expect(getResetCalls()).toBe(1);
    expect(configEvents().length).toBe(countBefore + 1);
    // second reset is idempotent (no extra config event) but still re-centers the window.
    controller.resetPosition();
    expect(configEvents().length).toBe(countBefore + 1);
    expect(getResetCalls()).toBe(2);
  });

  it('handleBoundsChanged clamps, persists once and ignores malformed input', () => {
    const { controller, configService, configEvents } = setup();
    controller.handleBoundsChanged({ x: 10.4, y: -20.6, width: 50, height: 99999 });
    expect(configService.getConfig().window.hudBounds).toEqual({ x: 10, y: -21, width: 240, height: 1200 });
    const count = configEvents().length;
    controller.handleBoundsChanged({ x: 10, y: -21, width: 240, height: 1200 });
    expect(configEvents().length).toBe(count); // unchanged → no write
    controller.handleBoundsChanged({ x: 'bad' });
    controller.handleBoundsChanged(null);
    expect(configEvents().length).toBe(count);
  });

  it('syncFromConfig applies persisted options live without writing config', () => {
    const { controller, configService, applied, configEvents } = setup();
    const cfg = configService.getConfig();
    cfg.window.hudOpacity = 0.45;
    cfg.window.hudClickThrough = true;
    cfg.window.hudBounds = { x: 50, y: 60, width: 420, height: 200 };
    controller.syncFromConfig(cfg);
    expect(applied.at(-1)).toEqual({
      opacity: 0.45,
      clickThrough: true,
      bounds: { x: 50, y: 60, width: 420, height: 200 },
    });
    expect(configEvents()).toEqual([]);
  });

  it('setOpen(true) pushes the persisted options to the window before creating it', () => {
    const { controller, configService, applied } = setup();
    controller.setOptions({ opacity: 0.5, clickThrough: true });
    applied.length = 0;
    controller.handleBoundsChanged({ x: 200, y: 300, width: 420, height: 200 });
    applied.length = 0;
    controller.setOpen(true);
    expect(applied[0]).toEqual({
      opacity: 0.5,
      clickThrough: true,
      bounds: configService.getConfig().window.hudBounds,
    });
  });

  it('round-trips through config:update (renderer-driven options without hud:setOptions)', () => {
    const { controller, configService } = setup();
    configService.update({ window: { hudOpacity: 0.3, hudClickThrough: true } });
    expect(controller.getOptions()).toMatchObject({ opacity: 0.3, clickThrough: true });
    configService.update({ window: { hudBounds: { x: 1, y: 2, width: 420, height: 200 } } });
    expect(controller.getOptions().bounds).toEqual({ x: 1, y: 2, width: 420, height: 200 });
  });
});
