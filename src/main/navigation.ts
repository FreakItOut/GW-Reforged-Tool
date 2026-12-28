/**
 * Renderer navigation allow-rule (pure, no Electron imports).
 *
 * The sandboxed preload (and with it `window.gw`) is attached to every page loaded in a window's
 * webContents, so in-app navigation must stay on the app's own entry document:
 * - production (`file:`): the target must be the exact same file URL as the current entry
 *   document (hash ignored). `file://` URLs have an opaque origin, so comparing origins alone
 *   would accept any local HTML file (P2-4).
 * - development (`rendererUrl` from `ELECTRON_RENDERER_URL`): the target must share the dev
 *   server's origin; `file:` and cross-origin targets are rejected.
 * Everything else is rejected; the caller opens `http(s)` targets externally and blocks the rest.
 */

/** URL string without its hash fragment, or null for invalid URLs. */
export function stripUrlHash(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

export function isAllowedNavigation(currentUrl: string, nextUrl: string, rendererUrl?: string | null): boolean {
  let current: URL;
  let next: URL;
  try {
    current = new URL(currentUrl);
    next = new URL(nextUrl);
  } catch {
    return false;
  }

  // Same-document navigation (only the hash changes, e.g. #/route or #hud).
  if (
    current.protocol === next.protocol &&
    current.host === next.host &&
    current.pathname === next.pathname &&
    current.search === next.search
  ) {
    return true;
  }

  // Development: same origin as the Vite dev server URL only.
  if (rendererUrl) {
    try {
      const dev = new URL(rendererUrl);
      return (next.protocol === 'http:' || next.protocol === 'https:') && next.origin === dev.origin;
    } catch {
      return false;
    }
  }

  // Production: only the exact entry file (ignoring hash).
  if (next.protocol !== 'file:' || current.protocol !== 'file:') return false;
  const cur = stripUrlHash(currentUrl);
  const nxt = stripUrlHash(nextUrl);
  return cur !== null && nxt !== null && cur === nxt;
}
