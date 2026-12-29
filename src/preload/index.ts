import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { GwBridge } from '../shared/contracts';

/**
 * Sandboxed preload: only `electron` is imported at runtime (the contracts import is type-only
 * and erased). Exposes `window.gw` with `invoke(channel, ...args)` and `on(event, listener)`.
 * Both RPC channels and event names are allow-listed here and validated again in the main process.
 */

const RPC_CHANNELS: readonly string[] = [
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
];

const EVENT_NAMES: readonly string[] = [
  'config:changed',
  'secrets:changed',
  'game:status',
  'game:install',
  'game:session-ended',
  'mods:state',
  'mods:progress',
  'trade:message',
  'trade:remove',
  'trade:status',
  'trade:alert',
  'trade:quotes',
  'trade:quoteAlert',
  'events:state',
  'bridge:status',
  'bridge:snapshot',
  'bridge:event',
  'bridge:chat',
  'update:status',
  'builds:state',
  'notifications:changed',
  'navigate',
];

const invoke = ((channel: string, ...args: unknown[]): Promise<unknown> => {
  if (typeof channel !== 'string' || !RPC_CHANNELS.includes(channel)) {
    return Promise.reject(new Error(`Unknown RPC channel: ${String(channel)}`));
  }
  // Pass the payload through as-is; for no-payload calls this is `undefined`.
  return ipcRenderer.invoke('gw:invoke', channel, args.length > 0 ? args[0] : undefined);
}) as unknown as GwBridge['invoke'];

const on = ((event: string, listener: (payload: unknown) => void): (() => void) => {
  if (typeof event !== 'string' || !EVENT_NAMES.includes(event) || typeof listener !== 'function') {
    return () => {
      /* invalid subscription: no-op unsubscribe */
    };
  }
  const channel = `gw:event:${event}`;
  const wrapped = (_ipcEvent: IpcRendererEvent, payload: unknown): void => {
    listener(payload);
  };
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}) as unknown as GwBridge['on'];

const bridge: GwBridge = { invoke, on };

contextBridge.exposeInMainWorld('gw', bridge);
