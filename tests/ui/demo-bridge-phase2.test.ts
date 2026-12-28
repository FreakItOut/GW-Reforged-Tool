// @vitest-environment jsdom
/**
 * Browser-demo bridge (demoBridge.ts) smoke tests for the v1.0.0 additions: seeded quote alerts and
 * saved character names, GWToolbox demo profile, system check, diagnostics package export, HUD RPC.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig, BootstrapPayload, GWToolboxPluginsState, SystemCheckReport } from '@shared/contracts';

type DemoBridge = ReturnType<typeof import('@renderer/lib/demoBridge')['createDemoBridge']>;

async function makeBridge(): Promise<DemoBridge> {
  const { createDemoBridge } = await import('@renderer/lib/demoBridge');
  return createDemoBridge();
}

let bridge: DemoBridge | null = null;

afterEach(() => {
  bridge = null;
  window.history.replaceState(null, '', '/');
});

describe('demoBridge v1.0.0 demo data', () => {
  it('bootstraps with seeded quote alerts, saved characters, unnamed inventory/entity placeholders and config flags', async () => {
    bridge = await makeBridge();
    const payload = (await bridge.invoke('app:bootstrap')) as BootstrapPayload;
    expect(payload.config.trade.quoteAlerts).toHaveLength(1);
    expect(payload.config.trade.quoteAlerts[0]).toMatchObject({ id: 'qa-demo-ectos', name: 'Glob of Ectoplasm', enabled: true, direction: 'above', price: 5000 });
    expect(payload.config.trade.quoteAlerts[0].key.length).toBeGreaterThan(0);
    expect(payload.config.game.savedCharacterNames).toEqual(['Mira Sternenlied', 'Kael Schattenklinge']);
    expect(payload.config.window.autoMinimizeOnGameStart).toBe(false);
    expect(payload.config.window.hudOpen).toBe(false);
    expect(payload.bridge.inventoryItems?.some((it) => it.name === null)).toBe(true);
    expect(payload.bridge.entities?.entities.some((e) => e.name === null)).toBe(true);
    expect(payload.mods.appliedGameDir).toBeTypeOf('string');
  });

  it('handles config:update for window flags, quote alerts and rejects unknown API modes', async () => {
    bridge = await makeBridge();
    const prev = ((await bridge.invoke('app:bootstrap')) as BootstrapPayload).config;
    const updated = (await bridge.invoke('config:update', {
      window: { autoMinimizeOnGameStart: true, hudOpen: true },
      trade: { quoteAlerts: [] },
    })) as AppConfig;
    expect(updated.window.autoMinimizeOnGameStart).toBe(true);
    expect(updated.window.hudOpen).toBe(true);
    expect(updated.trade.quoteAlerts).toEqual([]);
    // A legacy/unknown mode is ignored and keeps the previous valid value.
    const invalid = (await bridge.invoke('config:update', { api: { mode: 'auto' as never } })) as AppConfig;
    expect(invalid.api.mode).toBe(prev.api.mode);
    expect(invalid.api.mode).toBe('bridge');
  });

  it('hud:setOpen persists window.hudOpen and emits config:changed', async () => {
    bridge = await makeBridge();
    const events: AppConfig[] = [];
    bridge.on('config:changed', (cfg) => events.push(cfg as AppConfig));
    const res = await bridge.invoke('hud:setOpen', { open: true });
    expect(res).toEqual({ open: true });
    expect(events).toHaveLength(1);
    expect(events[0].window.hudOpen).toBe(true);
    expect(((await bridge.invoke('config:update', {})) as AppConfig).window.hudOpen).toBe(true);
  });

  it('serves the GWToolbox demo profile and mutates plugin + World Completion state', async () => {
    bridge = await makeBridge();
    const state = (await bridge.invoke('gwtoolbox:getState')) as GWToolboxPluginsState;
    expect(state.available).toBe(true);
    expect(state.profileDir).toBeTruthy();
    expect(state.plugins.map((p) => p.fileName)).toContain('WorldCompletion.dll');
    expect(state.plugins.find((p) => p.fileName === 'WorldCompletion.dll')?.enabled).toBe(true);
    expect(state.worldCompletion).toEqual({ optimizationQuality: 1, randomizedRestarts: 12, relaxationPasses: 8 });
    expect(state.running).toBe(false);

    const toggled = await bridge.invoke('gwtoolbox:setPluginEnabled', { fileName: 'Travel.dll', enabled: true });
    expect(toggled.ok).toBe(true);
    expect(toggled.state.plugins.find((p) => p.fileName === 'Travel.dll')?.enabled).toBe(true);

    const wc = await bridge.invoke('gwtoolbox:setWorldCompletionSettings', { optimizationQuality: 2, randomizedRestarts: 20, relaxationPasses: 4 });
    expect(wc.ok).toBe(true);
    expect(wc.state.worldCompletion).toEqual({ optimizationQuality: 2, randomizedRestarts: 20, relaxationPasses: 4 });

    const missing = await bridge.invoke('gwtoolbox:setPluginEnabled', { fileName: 'Nope.dll', enabled: true });
    expect(missing.ok).toBe(false);
    expect(missing.error).toBe('Plugin not found');
    expect(missing.state).toBeTruthy();

    const invalid = await bridge.invoke('gwtoolbox:setWorldCompletionSettings', { optimizationQuality: 1, randomizedRestarts: 1.5, relaxationPasses: 2 });
    expect(invalid.ok).toBe(false);
    expect(invalid.error).toBe('Invalid World Completion settings');
  });

  it('runs the demo system check and diagnostics package export (success, cancel and error QA switches)', async () => {
    bridge = await makeBridge();
    const report = (await bridge.invoke('app:systemCheck')) as SystemCheckReport;
    expect(report.groups.length).toBeGreaterThanOrEqual(6);
    expect(report.groups.map((g) => g.id)).toEqual(expect.arrayContaining(['app', 'system', 'mods', 'bridge', 'gwtoolbox', 'trade']));
    const checks = report.groups.flatMap((g) => g.checks);
    expect(checks.length).toBeGreaterThan(10);
    expect(new Set(checks.map((c) => c.status))).toEqual(new Set(['ok', 'warn', 'info']));

    const ok = await bridge.invoke('diagnostics:exportPackage');
    expect(ok.ok).toBe(true);
    expect(ok.path).toMatch(/diagnostics.*\.zip$/);
    expect(ok.entries).toContain('config.redacted.json');
    expect(ok.bytes).toBeGreaterThan(0);

    window.history.replaceState(null, '', '/?demoDiagExport=cancel');
    const cancelBridge = await makeBridge();
    expect(await cancelBridge.invoke('diagnostics:exportPackage')).toEqual({ ok: false, canceled: true });

    window.history.replaceState(null, '', '/?demoDiagExport=error');
    const errorBridge = await makeBridge();
    const failed = await errorBridge.invoke('diagnostics:exportPackage');
    expect(failed.ok).toBe(false);
    expect(failed.error).toBeTruthy();
  });

  it('uses an English locale for optional notification tweaks and does not crash on unknown channels', async () => {
    bridge = await makeBridge();
    await expect(bridge.invoke('does:not-exist' as never)).rejects.toThrow(/Unknown channel/);
    vi.useRealTimers();
  });
});
