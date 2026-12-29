import type { Locale, UpdateStatus } from '../contracts';

/**
 * Tray hint text for the auto-updater ("Update verfügbar: vX.Y.Z" / "Update available: vX.Y.Z").
 * Shown only while the updater reports an installable/downloadable newer version (`available`)
 * or a verified downloaded update (`downloaded`) with a non-empty `latestVersion`; returns null
 * for idle/checking/up_to_date/downloading/installing/error/unsupported states.
 */
export function resolveTrayUpdateHint(
  locale: Locale,
  status: Pick<UpdateStatus, 'state' | 'latestVersion'> | null | undefined,
): string | null {
  if (!status) return null;
  if (status.state !== 'available' && status.state !== 'downloaded') return null;
  if (typeof status.latestVersion !== 'string') return null;
  const version = status.latestVersion.trim();
  if (version.length === 0) return null;
  const versionLabel = version.startsWith('v') ? version : `v${version}`;
  return locale === 'de' ? `Update verfügbar: ${versionLabel}` : `Update available: ${versionLabel}`;
}
