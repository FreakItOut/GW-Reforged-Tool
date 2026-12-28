import { join } from 'node:path';
import { isPortableWindowsRun } from '@shared/domain/appIdentity';

/**
 * ProductName of the portable build (see electron-builder.portable.yml). Electron's Windows toast
 * activator (`EnsureShortcut`) creates `%APPDATA%\Microsoft\Windows\Start Menu\Programs\<ProductName>.lnk`
 * on the first notification and repoints it to the running exe + AUMID. The portable build uses its
 * own ProductName so it never overwrites the installed `GW Reforged Tool.lnk`; the transient
 * `GW Reforged Tool Portable.lnk` it creates is removed again on exit.
 */
export const PORTABLE_PRODUCT_NAME = 'GW Reforged Tool Portable';

export interface PortableShortcutCleanupOptions {
  env: Record<string, string | undefined>;
  platform: string;
  appDataDir: string;
  execPath: string;
  readShortcut: (lnkPath: string) => { target?: string };
  unlink: (lnkPath: string) => void;
  exists?: (p: string) => boolean;
}

function normalizeTarget(value: string): string {
  let out = value.trim();
  if (out.length >= 2 && ((out.startsWith('"') && out.endsWith('"')) || (out.startsWith("'") && out.endsWith("'")))) {
    out = out.slice(1, -1).trim();
  }
  while (out.startsWith('\\\\?\\')) {
    out = out.slice(4).trim();
  }
  return out.replace(/\//g, '\\').toLowerCase();
}

/**
 * Removes the portable build's own transient toast shortcut, and only when its target is the
 * current (temporary) portable executable. Returns true only when the shortcut was unlinked.
 * Installed/development runs, foreign targets and all read/unlink errors are no-ops.
 */
export function cleanupPortableToastShortcut(opts: PortableShortcutCleanupOptions): boolean {
  if (opts.platform !== 'win32') return false;
  if (!isPortableWindowsRun(opts.env)) return false;
  try {
    const lnkPath = join(
      opts.appDataDir,
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      `${PORTABLE_PRODUCT_NAME}.lnk`,
    );
    if (opts.exists && !opts.exists(lnkPath)) return false;
    const shortcut = opts.readShortcut(lnkPath);
    const target = shortcut?.target;
    if (typeof target !== 'string' || target.trim().length === 0) return false;
    if (normalizeTarget(target) !== normalizeTarget(opts.execPath)) return false;
    opts.unlink(lnkPath);
    return true;
  } catch {
    return false;
  }
}
