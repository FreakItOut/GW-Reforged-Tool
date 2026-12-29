/**
 * Auto-updater helpers (v1.1) — pure functions only (no React / store imports) so the store, the
 * Settings view and the unit tests can share them. See docs/UPDATE_SPEC.md §1–§6.
 */
import type {
  Locale,
  UpdateAssetInfo,
  UpdateAssetKind,
  UpdateConfig,
  UpdateDownloadProgress,
  UpdateState,
  UpdateStatus,
} from '@shared/contracts';
import type { TranslationKey } from '@renderer/i18n';
import { formatBytes, formatNumber } from './format';

export const UPDATE_REPO_DEFAULT = 'FreakItOut/GW-Reforged-Tool';
export const UPDATE_REPO_MAX = 120;
export const UPDATE_FEED_MAX = 500;

/** Defaults from UPDATE_SPEC §1 (also merged into older stored configs). */
export const DEFAULT_UPDATE_CONFIG: UpdateConfig = {
  autoCheck: true,
  feedUrl: '',
  repo: UPDATE_REPO_DEFAULT,
  installOnQuit: false,
};

export const UPDATE_STATES: UpdateState[] = [
  'idle',
  'unsupported',
  'checking',
  'up_to_date',
  'available',
  'downloading',
  'downloaded',
  'installing',
  'error',
];

/* ───────────────────────────── Normalization ───────────────────────────── */

/** Fill missing/invalid `AppConfig.update` fields with the v1.1 defaults (existing configs merge defaults). */
export function normalizeUpdateConfig(input: Partial<UpdateConfig> | null | undefined): UpdateConfig {
  const raw = input ?? {};
  return {
    autoCheck: typeof raw.autoCheck === 'boolean' ? raw.autoCheck : DEFAULT_UPDATE_CONFIG.autoCheck,
    feedUrl: typeof raw.feedUrl === 'string' ? raw.feedUrl : DEFAULT_UPDATE_CONFIG.feedUrl,
    repo: typeof raw.repo === 'string' && raw.repo.trim().length > 0 ? raw.repo : DEFAULT_UPDATE_CONFIG.repo,
    installOnQuit: typeof raw.installOnQuit === 'boolean' ? raw.installOnQuit : (DEFAULT_UPDATE_CONFIG.installOnQuit ?? false),
  };
}

export function createEmptyUpdateStatus(overrides: Partial<UpdateStatus> = {}): UpdateStatus {
  return {
    state: 'idle',
    currentVersion: '',
    latestVersion: null,
    notes: null,
    publishedAt: null,
    asset: null,
    download: null,
    downloadedPath: null,
    lastCheckedAt: null,
    error: null,
    source: 'none',
    canInstall: false,
    installKind: null,
    installOnQuit: false,
    ...overrides,
  };
}

function normalizeAsset(input: UpdateAssetInfo | null | undefined): UpdateAssetInfo | null {
  if (!input || typeof input !== 'object') return null;
  if (input.kind !== 'installer' && input.kind !== 'portable') return null;
  return {
    kind: input.kind,
    fileName: typeof input.fileName === 'string' ? input.fileName : '',
    url: typeof input.url === 'string' ? input.url : '',
    sizeBytes: typeof input.sizeBytes === 'number' && Number.isFinite(input.sizeBytes) ? input.sizeBytes : null,
    sha256: typeof input.sha256 === 'string' ? input.sha256 : null,
  };
}

function normalizeDownload(input: UpdateDownloadProgress | null | undefined): UpdateDownloadProgress | null {
  if (!input || typeof input !== 'object') return null;
  const receivedBytes = Number(input.receivedBytes);
  const totalBytes = input.totalBytes === null || input.totalBytes === undefined ? null : Number(input.totalBytes);
  const percent = input.percent === null || input.percent === undefined ? null : Number(input.percent);
  return {
    receivedBytes: Number.isFinite(receivedBytes) ? Math.max(0, receivedBytes) : 0,
    totalBytes: totalBytes !== null && Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : null,
    percent: percent !== null && Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : null,
  };
}

/**
 * Defensive `UpdateStatus` normalizer. Bootstrap payloads from older builds or partial demo/QAA mocks may
 * omit the slice → a safe `idle` status is returned instead of crashing the Settings view.
 */
export function normalizeUpdateStatus(
  input: Partial<UpdateStatus> | null | undefined,
  fallbackCurrentVersion = '',
): UpdateStatus {
  const base = createEmptyUpdateStatus({ currentVersion: fallbackCurrentVersion });
  if (!input || typeof input !== 'object') return base;
  const state = (UPDATE_STATES as string[]).includes(input.state as string) ? (input.state as UpdateState) : 'idle';
  const source = input.source === 'github' || input.source === 'custom' ? input.source : 'none';
  const installKind: UpdateAssetKind | 'dev' | null =
    input.installKind === 'installer' || input.installKind === 'portable' || input.installKind === 'dev' ? input.installKind : null;
  const currentVersion =
    typeof input.currentVersion === 'string' && input.currentVersion.trim().length > 0 ? input.currentVersion : fallbackCurrentVersion;
  const str = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);
  return {
    ...base,
    state,
    currentVersion,
    latestVersion: str(input.latestVersion),
    notes: str(input.notes),
    publishedAt: str(input.publishedAt),
    asset: normalizeAsset(input.asset),
    download: normalizeDownload(input.download),
    downloadedPath: str(input.downloadedPath),
    lastCheckedAt: str(input.lastCheckedAt),
    error: str(input.error),
    source,
    canInstall: input.canInstall === true,
    installKind,
    installOnQuit: input.installOnQuit === true,
  };
}

/* ───────────────────────────── Client-side validation ───────────────────────────── */

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export interface UpdateFieldCheck {
  ok: boolean;
  /** Trimmed value that should be persisted when `ok` is true. */
  value: string;
  errorKey: TranslationKey | null;
}

/** GitHub `owner/name` per UPDATE_SPEC §1 (≤ 120 chars, ASCII word chars plus `. _ -`). */
export function checkUpdateRepo(raw: string): UpdateFieldCheck {
  const value = (raw ?? '').trim();
  if (!value) return { ok: false, value, errorKey: 'settings.updates.repoRequired' };
  if (value.length > UPDATE_REPO_MAX) return { ok: false, value, errorKey: 'settings.updates.repoTooLong' };
  if (!REPO_RE.test(value)) return { ok: false, value, errorKey: 'settings.updates.repoInvalid' };
  return { ok: true, value, errorKey: null };
}

/** Optional custom manifest URL: empty = GitHub Releases; otherwise http(s) URL, ≤ 500 chars. */
export function checkUpdateFeedUrl(raw: string): UpdateFieldCheck {
  const value = (raw ?? '').trim();
  if (!value) return { ok: true, value, errorKey: null };
  if (value.length > UPDATE_FEED_MAX) return { ok: false, value, errorKey: 'settings.updates.feedTooLong' };
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { ok: false, value, errorKey: 'settings.updates.feedInvalid' };
    }
  } catch {
    return { ok: false, value, errorKey: 'settings.updates.feedInvalid' };
  }
  return { ok: true, value, errorKey: null };
}

/* ───────────────────────────── Status snapshot freshness & debounced edits ───────────────────────────── */

/**
 * True when an `update:getStatus` response captured at `capturedSeq` may still be applied.
 * The store's `updateStatusEventSeq` advances on every `update:status` event and whenever an update RPC
 * action starts or returns its result, so an unchanged revision means no newer status was observed
 * while the call was in flight.
 */
export function isUpdateStatusSnapshotFresh(capturedSeq: number, currentSeq: number): boolean {
  return capturedSeq === currentSeq;
}

export type UpdateTextField = keyof Pick<UpdateConfig, 'repo' | 'feedUrl'>;

export interface UpdateTextCommit {
  ok: boolean;
  /** Trimmed value that is persisted when `ok` is true. */
  value: string;
  /** True only for a valid draft whose trimmed value differs from the persisted value. */
  shouldSave: boolean;
}

/** Shared validation + dirty check for the debounced repo/feed inputs (timer fire, blur, unmount flush). */
export function decideUpdateTextCommit(field: UpdateTextField, raw: string, persisted: string): UpdateTextCommit {
  const check = field === 'repo' ? checkUpdateRepo(raw) : checkUpdateFeedUrl(raw);
  return { ok: check.ok, value: check.value, shouldSave: check.ok && check.value !== persisted };
}

export interface UpdateTextFieldDraft {
  field: UpdateTextField;
  raw: string;
}

/**
 * Patches to persist when pending debounced edits are flushed (e.g. on unmount / section switch):
 * only valid drafts whose trimmed value differs from the persisted config are included; invalid drafts
 * are never saved (they remain visible as inline errors while the section is mounted).
 */
export function flushUpdateTextPatches(
  pending: readonly UpdateTextFieldDraft[],
  persisted: Pick<UpdateConfig, 'repo' | 'feedUrl'>,
): Partial<Pick<UpdateConfig, 'repo' | 'feedUrl'>> {
  const patch: Partial<Pick<UpdateConfig, 'repo' | 'feedUrl'>> = {};
  for (const draft of pending) {
    const decision = decideUpdateTextCommit(draft.field, draft.raw, persisted[draft.field]);
    if (decision.shouldSave) patch[draft.field] = decision.value;
  }
  return patch;
}

/* ───────────────────────────── State → badge / actions ───────────────────────────── */

export type UpdateBadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';

export function updateStateLabelKey(state: UpdateState): TranslationKey {
  return `settings.updates.state.${state}` as TranslationKey;
}

export function updateStateTone(state: UpdateState): UpdateBadgeTone {
  switch (state) {
    case 'unsupported':
    case 'idle':
      return 'neutral';
    case 'checking':
    case 'downloading':
      return 'info';
    case 'up_to_date':
    case 'downloaded':
      return 'success';
    case 'available':
      return 'accent';
    case 'installing':
      return 'warning';
    case 'error':
      return 'danger';
    default:
      return 'neutral';
  }
}

/** True while an update operation is running: all other update actions are disabled. */
export function isUpdateBusy(state: UpdateState | null | undefined): boolean {
  return state === 'checking' || state === 'downloading' || state === 'installing';
}

/** "Jetzt prüfen" is only blocked while another update operation is in flight. */
export function canCheckForUpdate(status: Pick<UpdateStatus, 'state'> | null | undefined): boolean {
  return !isUpdateBusy(status?.state);
}

export function canDownloadUpdate(status: Pick<UpdateStatus, 'state' | 'asset'> | null | undefined): boolean {
  return status?.state === 'available' && !!status.asset;
}

/** Install is only allowed for a downloaded + verified package that matches the runtime kind. */
export function canInstallUpdate(status: Pick<UpdateStatus, 'state' | 'canInstall'> | null | undefined): boolean {
  return status?.state === 'downloaded' && status.canInstall === true;
}

/* ───────────────────────────── Download progress formatting ───────────────────────────── */

/** Percent (0..100) from `percent` or `receivedBytes / totalBytes`; null when it cannot be derived. */
export function updateProgressPercent(download: UpdateDownloadProgress | null | undefined): number | null {
  if (!download) return null;
  if (typeof download.percent === 'number' && Number.isFinite(download.percent)) {
    return Math.max(0, Math.min(100, download.percent));
  }
  if (
    typeof download.totalBytes === 'number' &&
    Number.isFinite(download.totalBytes) &&
    download.totalBytes > 0 &&
    typeof download.receivedBytes === 'number' &&
    Number.isFinite(download.receivedBytes)
  ) {
    return Math.max(0, Math.min(100, (download.receivedBytes / download.totalBytes) * 100));
  }
  return null;
}

/** "42 %" (de) / "42%" (en), clamped and rounded. */
export function formatUpdatePercent(percent: number, locale: Locale): string {
  if (!Number.isFinite(percent)) return '–';
  const n = Math.round(Math.max(0, Math.min(100, percent)));
  return locale === 'de' ? `${formatNumber(n, locale)} %` : `${formatNumber(n, locale)}%`;
}

/** "12,3 MB / 121,4 MB" or just the received amount when the total is unknown; null without progress. */
export function formatUpdateBytes(receivedBytes: number | null | undefined, totalBytes: number | null | undefined, locale: Locale): string | null {
  const received = typeof receivedBytes === 'number' && Number.isFinite(receivedBytes) ? Math.max(0, receivedBytes) : null;
  if (received === null) return null;
  const total = typeof totalBytes === 'number' && Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : null;
  return total !== null ? `${formatBytes(received, locale)} / ${formatBytes(total, locale)}` : formatBytes(received, locale);
}

/* ───────────────────────────── Asset / install helpers ───────────────────────────── */

export function updateAssetKindLabelKey(kind: UpdateAssetKind | null | undefined): TranslationKey | null {
  if (kind === 'installer') return 'settings.updates.assetInstaller';
  if (kind === 'portable') return 'settings.updates.assetPortable';
  return null;
}

export function updateInstallKindLabelKey(kind: UpdateStatus['installKind']): TranslationKey | null {
  if (kind === 'installer') return 'settings.updates.kind.installer';
  if (kind === 'portable') return 'settings.updates.kind.portable';
  if (kind === 'dev') return 'settings.updates.kind.dev';
  return null;
}

/**
 * Why a downloaded update cannot be installed automatically (UPDATE_SPEC §3):
 * - `dev`: unpackaged development build → never installable.
 * - `manual-installer-on-portable`: portable runtime, but the release only has an installer asset.
 * - `manual-portable-on-installer`: installed runtime, but the release only has a portable asset.
 */
export type UpdateInstallHintKind = 'none' | 'dev' | 'manual-installer-on-portable' | 'manual-portable-on-installer' | 'unavailable';

export function updateInstallHintKind(status: Pick<UpdateStatus, 'state' | 'canInstall' | 'installKind' | 'asset'>): UpdateInstallHintKind {
  if (status.state !== 'downloaded') return 'none';
  if (status.canInstall) return 'none';
  if (status.installKind === 'dev') return 'dev';
  const assetKind = status.asset?.kind ?? null;
  if (!assetKind) return 'unavailable';
  if (status.installKind === 'portable' && assetKind === 'installer') return 'manual-installer-on-portable';
  if (status.installKind === 'installer' && assetKind === 'portable') return 'manual-portable-on-installer';
  return 'unavailable';
}

export const UPDATE_INSTALL_HINT_KEYS: Record<Exclude<UpdateInstallHintKind, 'none'>, TranslationKey> = {
  dev: 'settings.updates.installHintDev',
  'manual-installer-on-portable': 'settings.updates.installHintInstallerOnPortable',
  'manual-portable-on-installer': 'settings.updates.installHintPortableOnInstaller',
  unavailable: 'settings.updates.installHintUnavailable',
};

/** Install button label: installer builds launch the NSIS installer and quit; portable builds swap in place. */
export function updateInstallButtonKey(status: Pick<UpdateStatus, 'installKind'>): TranslationKey {
  return status.installKind === 'installer' ? 'settings.updates.installInstaller' : 'settings.updates.installPortable';
}

/** Short explanation of what the install button will do (installer vs portable behavior). */
export function updateInstallBehaviourKey(status: Pick<UpdateStatus, 'installKind'>): TranslationKey {
  return status.installKind === 'installer' ? 'settings.updates.installHintInstaller' : 'settings.updates.installHintPortable';
}

/** Confirmation dialog body for `update:install` depending on the runtime/install kind. */
export function updateInstallConfirmBodyKey(status: Pick<UpdateStatus, 'installKind'>): TranslationKey {
  return status.installKind === 'installer' ? 'settings.updates.confirmBodyInstaller' : 'settings.updates.confirmBodyPortable';
}

/* ───────────────────────────── Error / notes presentation ───────────────────────────── */

/** Localized description for the short English updater error codes from UPDATE_SPEC §4/§5. */
export function updateErrorText(raw: string | null | undefined, t: (key: TranslationKey, vars?: Record<string, string | number>) => string): string {
  const text = (raw ?? '').trim();
  if (!text) return t('settings.updates.errUnknown');
  const lower = text.toLowerCase();
  if (lower === 'network' || lower.startsWith('network:')) {
    const detail = text.replace(/^network:\s*/i, '').trim();
    return detail ? t('settings.updates.errNetworkDetail', { detail }) : t('settings.updates.errNetwork');
  }
  const http = /^http\s+(\d{3})\b/i.exec(text);
  if (http) {
    const code = http[1];
    if (code === '404') return t('settings.updates.errHttp404');
    if (code === '403') return t('settings.updates.errHttp403');
    return t('settings.updates.errHttp', { code });
  }
  switch (lower) {
    case 'no_release':
      return t('settings.updates.errNoRelease');
    case 'no_checksum':
      return t('settings.updates.errNoChecksum');
    case 'invalid_version':
      return t('settings.updates.errInvalidVersion');
    case 'invalid_feed':
      return t('settings.updates.errInvalidFeed');
    case 'file_too_large':
      return t('settings.updates.errFileTooLarge');
    case 'download failed':
      return t('settings.updates.errDownloadFailed');
    case 'checksum_mismatch':
      return t('settings.updates.errChecksum');
    case 'unsupported':
      return t('settings.updates.errUnsupported');
    default:
      return text;
  }
}

/** Release notes for display: CRLF → LF, trimmed, capped to a sensible length (UI scrolls the rest). */
export function updateNotesText(notes: string | null | undefined): string {
  const text = (notes ?? '').replace(/\r\n?/g, '\n').trim();
  return text.length > 6000 ? `${text.slice(0, 6000)}…` : text;
}

/** GitHub releases page for a valid `owner/name` repo; null when the repo string is not usable. */
export function updateReleasesUrl(repo: string | null | undefined): string | null {
  const check = checkUpdateRepo(repo ?? '');
  return check.ok ? `https://github.com/${check.value}/releases` : null;
}
