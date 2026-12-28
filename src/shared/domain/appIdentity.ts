/**
 * Windows AppUserModelID (AUMID) identity for GW Reforged Tool.
 *
 * The stable id must match `appId` in electron-builder.yml: the NSIS installer's Start Menu
 * shortcut is stamped with it, and Windows resolves the taskbar button icon/grouping for a
 * running process from that shortcut. Only the installed (NSIS) build may claim it:
 * - Unpackaged runs (dev / E2E via electron.exe or `out/`) use `.dev`.
 * - Portable runs extract to a random `%TEMP%\<rand>\` directory and run packaged, so they use
 *   `.portable`; otherwise Windows would cache the Electron icon for the stable id or retarget
 *   the installed Start Menu shortcut to the temporary extraction path.
 */
export const WINDOWS_APP_USER_MODEL_ID = 'de.freakitout.gwreforgedtool';
export const WINDOWS_DEV_APP_USER_MODEL_ID = 'de.freakitout.gwreforgedtool.dev';
export const WINDOWS_PORTABLE_APP_USER_MODEL_ID = 'de.freakitout.gwreforgedtool.portable';

// `platform` is typed as `string` (not `NodeJS.Platform`) because shared modules are also
// type-checked by the web tsconfig, which does not load Node's global types. `process.platform`
// (a NodeJS.Platform) is assignable to it.
export function resolveWindowsAppUserModelId(
  platform: string,
  isPackaged: boolean,
  isPortable = false,
): string | null {
  if (platform !== 'win32') return null;
  if (!isPackaged) return WINDOWS_DEV_APP_USER_MODEL_ID;
  return isPortable ? WINDOWS_PORTABLE_APP_USER_MODEL_ID : WINDOWS_APP_USER_MODEL_ID;
}

/**
 * True when running as an electron-builder portable Windows build. The portable launcher sets
 * `PORTABLE_EXECUTABLE_DIR` (and `PORTABLE_EXECUTABLE_FILE`) at runtime. A missing, empty or
 * whitespace-only marker does not count.
 */
export function isPortableWindowsRun(env: Record<string, string | undefined>): boolean {
  const dir = env.PORTABLE_EXECUTABLE_DIR;
  if (typeof dir === 'string' && dir.trim().length > 0) return true;
  const file = env.PORTABLE_EXECUTABLE_FILE;
  return typeof file === 'string' && file.trim().length > 0;
}
