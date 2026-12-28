import type { AppEventMap, AppEventName, GwBridge, RpcChannel, RpcMap } from '@shared/contracts';

/**
 * Renderer bridge facade.
 * - Electron: uses window.gw (preload contextBridge).
 * - Browser preview (Vite dev server only): dynamically loads the demo bridge when window.gw is absent.
 *   The dynamic import sits behind `import.meta.env.DEV`, so production bundles never include the demo
 *   data and the Electron path never touches it.
 * - Production without window.gw: no demo fallback — the app shows a fatal message instead.
 */
const demoBridge: GwBridge | null =
  !window.gw && import.meta.env.DEV ? (await import('./demoBridge')).createDemoBridge() : null;

export const bridgeMode: 'electron' | 'demo' | 'none' = window.gw ? 'electron' : demoBridge ? 'demo' : 'none';

function resolveBridge(): GwBridge | null {
  return window.gw ?? demoBridge;
}

export type RpcArgs<K extends RpcChannel> = [RpcMap[K]['req']] extends [void]
  ? []
  : undefined extends RpcMap[K]['req']
    ? [req?: RpcMap[K]['req']]
    : [req: RpcMap[K]['req']];

export async function rpc<K extends RpcChannel>(channel: K, ...args: RpcArgs<K>): Promise<RpcMap[K]['res']> {
  const bridge = resolveBridge();
  if (!bridge) throw new Error('IPC bridge unavailable');
  try {
    return await bridge.invoke(channel, ...args);
  } catch (err) {
    // Normalise rejected invokes to Error with a readable message.
    if (err instanceof Error) throw err;
    throw new Error(typeof err === 'string' ? err : 'IPC error');
  }
}

export function on<K extends AppEventName>(event: K, listener: (payload: AppEventMap[K]) => void): () => void {
  const bridge = resolveBridge();
  if (!bridge) return () => {};
  return bridge.on(event, listener);
}

export function hasBridge(): boolean {
  return resolveBridge() !== null;
}

/** Human readable error text from an unknown thrown value. */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return 'Unknown error';
  }
}
