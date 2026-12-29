import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..', '..');
const contractsSrc = readFileSync(join(root, 'src/shared/contracts.ts'), 'utf8');
const preloadSrc = readFileSync(join(root, 'src/preload/index.ts'), 'utf8');
const ipcSrc = readFileSync(join(root, 'src/main/ipc.ts'), 'utf8');

function block(src: string, startMarker: string, endMarker: string): string {
  const start = src.indexOf(startMarker);
  const end = src.indexOf(endMarker, start);
  if (start < 0 || end < 0) throw new Error(`marker not found: ${startMarker}`);
  return src.slice(start, end);
}

function extractQuoted(src: string, pattern: RegExp): string[] {
  const out: string[] = [];
  let m: RegExpExecArray | null;
  const re = new RegExp(pattern.source, pattern.flags);
  while ((m = re.exec(src)) !== null) out.push(m[1]);
  return out;
}

const contractRpcChannels = extractQuoted(block(contractsSrc, 'export interface RpcMap', 'export type RpcChannel'), /'([a-z]+:[a-zA-Z]+)'\s*:\s*\{/g);
const contractEvents = [
  ...extractQuoted(block(contractsSrc, 'export interface AppEventMap', 'export type AppEventName'), /'([a-z]+:[a-zA-Z-]+)'\s*:/g),
  // events without a namespace prefix:
  ...extractQuoted(block(contractsSrc, 'export interface AppEventMap', 'export type AppEventName'), /^\s{2}'?(navigate)'?\s*:/gm),
];
const preloadRpcChannels = extractQuoted(block(preloadSrc, 'const RPC_CHANNELS', '];'), /'([a-z]+:[a-zA-Z]+)'/g);
const preloadEvents = extractQuoted(block(preloadSrc, 'const EVENT_NAMES', '];'), /'([a-z]+:[a-zA-Z-]+|navigate)'/g);

describe('IPC contract consistency', () => {
  it('preload RPC allow-list matches RpcMap exactly', () => {
    expect(contractRpcChannels.length).toBeGreaterThan(40);
    expect([...preloadRpcChannels].sort()).toEqual([...contractRpcChannels].sort());
    expect(new Set(preloadRpcChannels).size).toBe(preloadRpcChannels.length);
  });

  it('preload event allow-list matches AppEventMap exactly', () => {
    expect([...preloadEvents].sort()).toEqual([...contractEvents].sort());
    expect(contractEvents).toContain('trade:remove');
    expect(contractEvents).toContain('navigate');
    expect(contractEvents).toContain('game:session-ended');
  });

  it('main handler table defines a handler for every RpcMap channel', () => {
    const handlers = block(ipcSrc, 'const handlers: HandlerTable = {', 'const rawHandlers');
    for (const channel of contractRpcChannels) {
      expect(handlers, `missing handler for ${channel}`).toContain(`'${channel}':`);
    }
  });

  it('wave-2 channels call the real service ports directly (no placeholder handlers left)', () => {
    const handlers = block(ipcSrc, 'const handlers: HandlerTable = {', 'const rawHandlers');
    for (const channel of contractRpcChannels.filter((c) => /^(mods|trade):/.test(c) && c !== 'trade:exportCsv')) {
      expect(handlers).toContain(`'${channel}':`);
      expect(handlers).toMatch(new RegExp(`'${channel}':[^\\n]*ctx\\.(mods|trade)\\.`));
    }
    // CSV export is a main-process helper (dialog + file conversion), not a service-port call.
    expect(handlers).toMatch(/'trade:exportCsv':[\s\S]{0,160}exportTradeHistoryCsv\(/);
    expect(ipcSrc).not.toMatch(/requireService/);
    expect(ipcSrc.toLowerCase()).not.toContain('unavailable');
    expect(ipcSrc).not.toContain('emptyModsState');
    expect(ipcSrc).not.toContain('emptyTradeState');
  });

  it('HUD RPCs (setOpen, getOptions, setOptions, resetPosition) are wired through contracts, preload and ipc', () => {
    const handlers = block(ipcSrc, 'const handlers: HandlerTable = {', 'const rawHandlers');
    const hudChannels = contractRpcChannels.filter((c) => /^hud:/.test(c));
    expect(hudChannels).toEqual(['hud:setOpen', 'hud:getOptions', 'hud:setOptions', 'hud:resetPosition']);
    for (const channel of hudChannels) {
      expect(preloadRpcChannels).toContain(channel);
      expect(handlers).toContain(`'${channel}':`);
    }
    expect(handlers).toMatch(/'hud:setOpen':\s*\(payload\)\s*=>\s*\{[\s\S]{0,400}ctx\.hud\.setOpen/);
    expect(handlers).toMatch(/'hud:getOptions':[^\n]*ctx\.hud\.getOptions/);
    expect(handlers).toMatch(/'hud:setOptions':[^\n]*ctx\.hud\.setOptions/);
    expect(handlers).toMatch(/'hud:resetPosition':[^\n]*ctx\.hud\.resetPosition/);
    expect(contractEvents.filter((e) => /^hud:/.test(e))).toEqual([]);
  });

  it('bridge channels are wired end to end (handlers, allow-lists, bootstrap, events)', () => {
    const handlers = block(ipcSrc, 'const handlers: HandlerTable = {', 'const rawHandlers');
    for (const channel of contractRpcChannels.filter((c) => c.startsWith('bridge:'))) {
      expect(handlers).toContain(`'${channel}':`);
      expect(handlers).toMatch(new RegExp(`'${channel}':[^\\n]*ctx\\.bridge\\.`));
    }
    for (const channel of [
      'bridge:getSnapshot',
      'bridge:rescan',
      'bridge:inject',
      'bridge:applyBuild',
      'bridge:setCharacter',
      'bridge:setPartyLoadout',
    ]) {
      expect(preloadRpcChannels).toContain(channel);
      expect(ipcSrc).toContain(`'${channel}'`);
    }
    for (const event of ['bridge:status', 'bridge:snapshot', 'bridge:event', 'bridge:chat']) {
      expect(contractEvents).toContain(event);
      expect(preloadEvents).toContain(event);
    }
    const bootstrap = block(ipcSrc, "'app:bootstrap':", "'config:update':");
    expect(bootstrap).toMatch(/bridge:\s*ctx\.bridge\.getSnapshot\(\)/);
    const diagnosticsSrc = readFileSync(join(root, 'src/main/services/diagnostics.ts'), 'utf8');
    expect(diagnosticsSrc).toContain("'refbridge'");
    expect(ipcSrc).toContain('bridgeStatus:');
    expect(ipcSrc).toContain('ctx.bridge.getSnapshot()');
  });

  it('bridge and HUD are disposed/wired in main index', () => {
    const indexSrc = readFileSync(join(root, 'src/main/index.ts'), 'utf8');
    expect(indexSrc).toContain('new BridgeService(');
    expect(indexSrc).toContain('bridgeService?.dispose()');
    expect(indexSrc).toContain('bridge.onConfigChanged()');
    expect(indexSrc).toContain('bridge.start()');
    expect(indexSrc).toContain('service.shouldAutoInject()');
    expect(indexSrc).toContain('service.injectIntoPid(pid)');
    expect(indexSrc).toContain('probeGameProcessIds');
    expect(indexSrc).toContain('createHudController(');
    expect(indexSrc).toContain('controller.syncFromConfig(nextConfig)');
    expect(indexSrc).toContain('nextConfig.window.hudOpen !== previousConfig.window.hudOpen');
    expect(indexSrc).toContain('startConfig.window.hudOpen');
  });

  it('preload only imports electron at runtime (type-only import of contracts)', () => {
    const importLines = preloadSrc.split(/\r?\n/).filter((l) => /^\s*import\s/.test(l));
    expect(importLines).toHaveLength(2);
    expect(importLines[0]).toMatch(/from 'electron'/);
    expect(importLines[1]).toMatch(/^import type .* from '\.\.\/shared\/contracts'/);
    expect(preloadSrc).not.toMatch(/require\(/);
    expect(preloadSrc).not.toMatch(/from '@shared/);
    expect(preloadSrc).not.toMatch(/node:/);
  });

  it('v1.1 updater and character restart channels are wired end to end', () => {
    const handlers = block(ipcSrc, 'const handlers: HandlerTable = {', 'const rawHandlers');
    for (const channel of ['update:getStatus', 'update:check', 'update:download', 'update:install']) {
      expect(contractRpcChannels).toContain(channel);
      expect(preloadRpcChannels).toContain(channel);
      expect(handlers).toMatch(new RegExp(`'${channel}':[^\\n]*ctx\\.updateService\\.`));
    }
    expect(contractRpcChannels).toContain('game:restartWithCharacter');
    expect(preloadRpcChannels).toContain('game:restartWithCharacter');
    expect(handlers).toMatch(/'game:restartWithCharacter':[^\n]*ctx\.gameLauncher\.restartWithCharacter/);
    expect(contractEvents).toContain('update:status');
    expect(preloadEvents).toContain('update:status');

    const bootstrap = block(ipcSrc, "'app:bootstrap':", "'config:update':");
    expect(bootstrap).toMatch(/updateStatus:\s*ctx\.updateService\.getStatus\(\)/);
    expect(ipcSrc).toContain('updateService: UpdateServicePort');

    const indexSrc = readFileSync(join(root, 'src/main/index.ts'), 'utf8');
    expect(indexSrc).toContain('new UpdateService(');
    expect(indexSrc).toContain('updateService?.dispose()');
    expect(indexSrc).toContain('updateService?.onConfigChanged()');
    expect(indexSrc).toContain('updates.start()');
    expect(indexSrc).toContain('updateService: updates');
    expect(indexSrc).toContain('quitFn:');
  });

  it('v1.0.0 feature channels are wired end to end (diagnostics package, system check, GWToolbox, quote alerts)', () => {
    const handlers = block(ipcSrc, 'const handlers: HandlerTable = {', 'const rawHandlers');
    for (const channel of [
      'app:systemCheck',
      'diagnostics:exportPackage',
      'gwtoolbox:getState',
      'gwtoolbox:setPluginEnabled',
      'gwtoolbox:setWorldCompletionSettings',
    ]) {
      expect(contractRpcChannels, channel).toContain(channel);
      expect(preloadRpcChannels, channel).toContain(channel);
      expect(handlers, channel).toContain(`'${channel}':`);
    }
    expect(handlers).toMatch(/'gwtoolbox:getState':\s*\(\)\s*=>[\s\S]{0,200}?ctx\.gwtoolbox\.getState/);
    expect(handlers).toMatch(/'gwtoolbox:getState':\s*\(\)\s*=>[\s\S]{0,200}?getStateAsync/);
    expect(handlers).toMatch(/'gwtoolbox:setPluginEnabled':[^\n]*ctx\.gwtoolbox\.setPluginEnabled/);
    expect(handlers).toMatch(/'gwtoolbox:setWorldCompletionSettings':[^\n]*ctx\.gwtoolbox\.setWorldCompletionSettings/);
    expect(handlers).toMatch(/'app:systemCheck':[^\n]*runSystemCheck/);
    expect(handlers).toMatch(/'diagnostics:exportPackage':[\s\S]{0,800}buildDiagnosticsPackage/);
    expect(contractEvents).toContain('trade:quoteAlert');
    expect(preloadEvents).toContain('trade:quoteAlert');
    expect(ipcSrc).toContain('readGpuInfo');
    expect(ipcSrc).toContain('runSystemCheck');

    const indexSrc = readFileSync(join(root, 'src/main/index.ts'), 'utf8');
    expect(indexSrc).toContain("import { shouldAutoMinimize } from '@shared/domain/autoMinimize';");
    expect(indexSrc).toContain('shouldAutoMinimize(');
    expect(indexSrc).toContain('windowManager.minimizeMain()');
    expect(indexSrc).toContain('modsService.onGameDirChanged()');
    expect(indexSrc).toContain('mods.onGameDirChanged();');
    expect(indexSrc).toContain('new GWToolboxService(');
    expect(indexSrc).toContain('gwtoolbox,');
    expect(indexSrc).toContain('notificationService,');
    expect(indexSrc).toContain("getDiscordWebhook: () => secretsService.getSecret('discordWebhook')");
    const windowsSrc = readFileSync(join(root, 'src/main/windows.ts'), 'utf8');
    expect(windowsSrc).toContain('minimizeMain(): void');
    expect(windowsSrc).toContain('win.minimize()');
    expect(windowsSrc).not.toContain('win.hide()');

    // Contract/config surface for the new features.
    expect(contractsSrc).toContain('savedCharacterNames: string[]');
    expect(contractsSrc).toContain('quoteAlerts: TradeQuoteAlert[]');
    expect(contractsSrc).toContain('autoMinimizeOnGameStart: boolean');
    expect(contractsSrc).toContain('appliedGameDir: string | null');
    expect(contractsSrc).toContain('export interface DiagnosticsExportResult');
    expect(contractsSrc).toContain('export interface SystemCheckReport');
    expect(contractsSrc).toContain('export interface GWToolboxPluginsState');
    expect(contractsSrc).toContain('export interface TradeQuoteAlertEvent');
    expect(contractsSrc).toMatch(/export interface BridgeInventoryItem \{\s*\/\*\*[^*]*\*\/\s*name: string \| null;/);
  });

  it('ipc exposes broadcast guarded against destroyed windows', () => {
    const broadcastFn = block(ipcSrc, 'export function broadcast', 'type Handler<');
    expect(broadcastFn).toContain('isDestroyed()');
    expect(broadcastFn).toContain('try {');
    expect(broadcastFn).toContain("gw:event:");
  });
});
