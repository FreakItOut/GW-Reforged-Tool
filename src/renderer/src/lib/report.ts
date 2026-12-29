/** Public issue tracker for "Problem melden" (opened externally via the existing app:openExternal RPC). */
export const REPORT_ISSUE_URL = 'https://github.com/FreakItOut/GW-Reforged-Tool/issues/new';

export interface IssueSummaryInput {
  appVersion: string;
  platform: string;
  electron?: string | null;
  /** ISO timestamp of the report. */
  generatedAt: string;
  packagePath: string;
  bytes?: number | null;
  entries?: string[] | null;
}

/**
 * Concise, redacted plain-text summary copied to the clipboard for a GitHub issue. Contains only
 * app version, platform/Electron, timestamp and the diagnostics ZIP path/size/file count — never
 * config values, paths beyond the export, usernames, emails, tokens or passwords.
 */
export function buildIssueSummary(input: IssueSummaryInput): string {
  const appVersion = (input.appVersion || '–').trim();
  const platform = (input.platform || 'unknown').trim();
  const electron = typeof input.electron === 'string' && input.electron.trim() ? input.electron.trim() : null;
  const pkg = (input.packagePath || '–').trim();
  const size =
    typeof input.bytes === 'number' && Number.isFinite(input.bytes) && input.bytes >= 0
      ? ` (${Math.max(1, Math.round(input.bytes / 1024))} KB${Array.isArray(input.entries) && input.entries.length > 0 ? `, ${input.entries.length} files` : ''})`
      : '';
  return [
    'GW Reforged Tool – issue summary',
    `Version: ${appVersion} (${platform}${electron ? `, Electron ${electron}` : ''})`,
    `Timestamp: ${input.generatedAt}`,
    `Diagnostics ZIP: ${pkg}${size}`,
    '',
    'No config contents or secrets are included in this summary.',
  ].join('\n');
}
