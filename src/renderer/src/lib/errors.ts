import type { TFunction } from '@renderer/i18n';
import type { ModConflict } from '@shared/contracts';
import { updateErrorText } from './update';

/** Map common English backend mod errors to localized text; fall back to the raw message. */
export function localizeModError(error: string | undefined | null, t: TFunction): string {
  const raw = (error ?? '').trim();
  const e = raw.toLowerCase();
  if (!e) return t('common.unknownError');
  if (e.includes('close the game') || e.includes('game is running')) return t('errors.mods.gameRunning');
  if (e.includes('manual install')) return t('errors.mods.manualOnly');
  if (e.includes('install the tool first') || e.includes('not installed')) return t('errors.mods.notInstalled');
  if (e.includes('game_dir_mismatch') || e.includes('different game folder')) return t('errors.mods.gameDirMismatch');
  if (e.includes('game directory') || e.includes('game install') || e.includes('executable not found')) return t('errors.mods.noGameDir');
  if (e.includes('backup not found')) return t('errors.mods.backupNotFound');
  if (e.includes('busy') || e.includes('in progress')) return t('errors.mods.busy');
  if (e.includes('64-bit') || e.includes('x86') || e.includes('pe32') || e.includes('.dll')) return t('errors.mods.invalidDll');
  if (e.includes('network') || e.includes('fetch') || e.includes('timeout') || e.includes('rate limit') || e.includes('github')) {
    return t('errors.mods.network');
  }
  if (e.includes('permission') || e.includes('eacces') || e.includes('access denied')) return t('errors.mods.permission');
  return raw;
}

/** Localized text for a computed mods conflict kind. */
export function conflictText(conflict: ModConflict, t: TFunction): string {
  switch (conflict.kind) {
    case 'missing-game':
      return t('conflicts.missing-game');
    case 'game-running':
      return t('conflicts.game-running');
    case 'missing-install':
      return t('conflicts.missing-install');
    case 'proxy-conflict':
      return t('conflicts.proxy-conflict');
    case 'missing-tpf':
      return t('conflicts.missing-tpf');
    case 'no-mods':
      return t('conflicts.no-mods');
    case 'game-dir-changed':
      return t('conflicts.game-dir-changed');
    default:
      return conflict.message || t('common.unknownError');
  }
}

export function localizeBuildError(error: string | undefined | null, t: TFunction): string {
  const raw = (error ?? '').trim();
  const e = raw.toLowerCase();
  if (!e) return t('common.unknownError');
  if (e.includes('name is required')) return t('errors.builds.nameRequired');
  if (e.includes('name must be')) return t('errors.builds.nameTooLong');
  if (e.includes('primary profession')) return t('errors.builds.primary');
  if (e.includes('secondary profession must differ')) return t('errors.builds.sameProfession');
  if (e.includes('secondary profession')) return t('errors.builds.secondary');
  if (e.includes('8 skill')) return t('errors.builds.skillsCount');
  if (e.includes('unknown skill')) return t('errors.builds.unknownSkill');
  if (e.includes('unknown attribute')) return t('errors.builds.unknownAttribute');
  if (e.includes('attribute ranks')) return t('errors.builds.rankRange');
  if (e.includes('attribute points') || e.includes('too many')) return t('errors.builds.tooManyPoints');
  return raw;
}

/** Map alert regex validation failures to localized text. */
export function regexError(pattern: string, caseSensitive: boolean): string | null {
  if (!pattern.trim()) return 'empty';
  try {
    // eslint-disable-next-line no-new
    new RegExp(pattern, caseSensitive ? '' : 'i');
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : 'invalid';
  }
}

/* ───────────────────────────── Backend error localization (v1.1 Batch 2) ───────────────────────────── */

/** Extracts a readable raw message from a thrown value (mirrors `lib/bridge` errorMessage). */
export function rawErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object') {
    try {
      return JSON.stringify(err);
    } catch {
      return 'Unknown error';
    }
  }
  return typeof err === 'number' || typeof err === 'boolean' ? String(err) : '';
}

/**
 * Maps the common English backend error families to localized text (DE/EN dictionaries).
 * Returns `null` for unknown messages so callers can keep the original English text.
 *
 * Families: updater (network/HTTP/manifest/checksum/download/unsupported/cancelled), game
 * launch/stop, ReforgedBridge/API (disabled/offline/timeout/unsupported/inject), mods/loadout/apply
 * conflicts & folder changes, backup import/export, diagnostics export/file dialogs, trade CSV
 * export, config save validation and generic busy/shutdown/IO errors.
 */
export function mapBackendError(err: unknown, t: TFunction): string | null {
  const text = typeof err === 'string' ? err.trim() : rawErrorMessage(err).trim();
  if (!text) return null;
  const lower = text.toLowerCase();

  // ── Config validation (settings saves, autostart, HUD options) ──
  if (lower.startsWith('invalid config') || lower.startsWith('invalid autostart') || lower.startsWith('invalid hud options')) {
    return t('errors.config.invalid');
  }

  // ── Updater: short English codes and network/HTTP details from updateService ──
  if (
    lower === 'network' ||
    lower.startsWith('network:') ||
    lower === 'no_release' ||
    lower === 'no_checksum' ||
    lower === 'invalid_version' ||
    lower === 'invalid_feed' ||
    lower === 'file_too_large' ||
    lower === 'checksum_mismatch' ||
    lower === 'download failed' ||
    lower === 'unsupported' ||
    /^http\s+\d{3}\b/.test(lower)
  ) {
    const localized = updateErrorText(text, t);
    if (localized !== text) return localized;
  }
  const httpDownload = /^download failed\s*\(http\s*(\d{3})\)/i.exec(text);
  if (httpDownload) return t('errors.network.http', { code: httpDownload[1] });
  if (lower.startsWith('updates cannot be installed in development mode') || lower.startsWith('unsupported:')) {
    return t('settings.updates.errUnsupported');
  }
  if (lower === 'update was cancelled' || lower === 'cancelled') return t('errors.update.cancelled');
  if (lower === 'no downloaded update' || lower === 'no verified downloaded update' || lower === 'downloaded update is missing') {
    return t('errors.update.notDownloaded');
  }
  if (lower === 'application is shutting down') return t('errors.general.shuttingDown');
  if (lower === 'installation already in progress') return t('errors.general.busy');

  // ── Game launch / stop / character restart ──
  if (lower === 'game installation not found' || lower === 'not_found') return t('errors.game.not_found');
  if (lower === 'game is already running' || lower === 'already_running') return t('errors.game.already_running');
  if (lower === 'game is not running') return t('errors.game.notRunning');
  if (lower === 'game is still starting') return t('errors.game.stillStarting');
  if (lower === 'could not stop the game') return t('errors.game.stopFailed');
  if (lower.includes('timed out waiting for the game process to start')) return t('errors.game.startTimeout');
  if (lower === 'failed to start the game' || lower === 'could not start the game' || lower === 'spawn_failed') return t('errors.game.startFailed');
  if (lower === 'the game process did not report a pid') return t('errors.game.noPid');
  if (lower === 'character restart is in progress') return t('errors.game.restartInProgress');
  if (lower === 'could not verify whether the game is still running') return t('errors.game.verifyFailed');
  if (lower === 'applying the mod loadout failed' || lower === 'mods_apply_failed') return t('errors.game.mods_apply_failed');
  if (lower === 'invalid launch arguments' || lower === 'invalid_args') return t('errors.game.invalidArgs');
  if (lower === 'invalid character name') return t('errors.game.invalidCharacter');

  // ── ReforgedBridge / own API ──
  if (lower === 'reforgedbridge is disabled') return t('errors.bridge.disabled');
  if (lower === 'reforgedbridge is not connected') return t('errors.bridge.notConnected');
  if (lower === 'reforgedbridge service is disposed') return t('errors.bridge.unavailable');
  if (lower.includes('503') && lower.includes('unsupported')) return t('errors.bridge.unsupported');
  if (lower === 'guild wars is not running' || lower === 'gw not running') return t('errors.bridge.gameNotRunning');
  if (lower === 'invalid game process id') return t('errors.bridge.invalidPid');
  if (lower === 'injector timed out' || /inject\w*.*timed out/i.test(text)) return t('errors.bridge.injectTimeout');
  if (lower.includes('inject') && (lower.includes('failed') || lower.includes('error'))) return t('errors.bridge.injectFailed');
  if (lower === 'request timed out' || (lower.includes('bridge') && (lower.includes('timed out') || lower.includes('timeout')))) {
    return t('errors.bridge.timeout');
  }
  if (
    (lower.includes('bridge') && (lower.includes('offline') || lower.includes('unreachable') || lower.includes('not reachable'))) ||
    lower === 'econnrefused'
  ) {
    return t('errors.bridge.offline');
  }

  // ── Backup import / export (before generic permission/dll patterns) ──
  if (lower.includes('unable to read the selected backup file')) return t('errors.backup.readFailed');
  if (lower.startsWith('invalid backup file')) return t('errors.backup.invalid');
  if (lower === 'unsupported backup version') return t('errors.backup.unsupportedVersion');
  if (lower.startsWith('backup export failed')) return t('errors.backup.exportFailed');
  if (lower.startsWith('backup import failed')) return t('errors.backup.importFailed');
  if (lower === 'failed to save imported builds') return t('errors.backup.saveBuildsFailed');

  // ── File dialogs / diagnostics export / trade CSV ──
  if (lower.startsWith('could not open save dialog')) return t('errors.file.saveDialog');
  if (lower.startsWith('could not read trade history')) return t('errors.trade.csvReadFailed');
  if (lower.startsWith('could not write csv file')) return t('errors.trade.csvWriteFailed');
  if (lower === 'export failed') return t('errors.diagnostics.exportFailed');
  if (lower.includes('ebusy')) return t('errors.file.busy');
  if (lower.includes('enospc') || lower.includes('no space left')) return t('errors.file.noSpace');

  // ── Mods / loadout / apply conflicts & folder changes ──
  if (lower.includes('close the game') || lower.includes('game is running')) return t('errors.mods.gameRunning');
  if (lower.includes('manual install')) return t('errors.mods.manualOnly');
  if (lower.includes('only reshade and dsoal support manual dll import')) return t('errors.mods.onlyManualDll');
  if (lower.includes('install the tool first') || lower.includes('is not installed') || lower === 'not installed') return t('errors.mods.notInstalled');
  if (lower.includes('game_dir_mismatch') || lower.includes('different game folder')) return t('errors.mods.gameDirMismatch');
  if (
    lower.includes('game directory') ||
    lower.includes('game install') ||
    lower.includes('game folder was not found') ||
    lower.includes('executable not found')
  ) {
    return t('errors.mods.noGameDir');
  }
  if (lower.includes('could not verify that the game is closed')) return t('errors.mods.verifyClosed');
  if (lower.includes('backup not found')) return t('errors.mods.backupNotFound');
  if (lower.includes('backup manifest is unreadable') || lower.includes('unable to restore previous builds')) return t('errors.mods.backupUnreadable');
  if (/^backup file for .+ is missing/i.test(text)) return t('errors.mods.backupFileMissing');
  if (lower.includes('gwtoolbox.exe verification failed') || lower.includes('unable to verify gwtoolbox.exe')) return t('errors.mods.gwtoolboxVerify');
  if (lower.includes('invalid import payload') || lower.includes('no dll file selected') || lower.includes('selected path is not a file') || lower.includes('selected file does not exist') || lower.includes('please select a .dll file')) {
    return t('errors.mods.invalidImport');
  }
  if (lower.includes('exceeds the size limit')) return t('errors.mods.downloadTooLarge');
  if (lower.includes('download returned an empty file')) return t('errors.mods.downloadEmpty');
  if (lower.includes('only .tpf and .zip texture mods are supported')) return t('errors.mods.tpfUnsupported');
  if (lower.startsWith('download failed')) return t('errors.network.downloadFailed');
  if (lower.includes('busy') || lower.includes('in progress')) return t('errors.mods.busy');
  if (
    lower.includes('64-bit') ||
    lower.includes('x86') ||
    lower.includes('pe32') ||
    lower.includes('.dll') ||
    lower.includes('not a valid windows pe file') ||
    lower.includes('pe header')
  ) {
    return t('errors.mods.invalidDll');
  }
  if (lower.includes('network') || lower.includes('fetch') || lower.includes('timeout') || lower.includes('rate limit') || lower.includes('github')) {
    return t('errors.mods.network');
  }
  if (lower.includes('permission') || lower.includes('eacces') || lower.includes('eperm') || lower.includes('access denied')) return t('errors.mods.permission');

  return null;
}

/**
 * Localized text for a backend/RPC error. Known error families are translated via the DE/EN
 * dictionaries; the original English message is appended in parentheses for diagnosis. Unknown
 * errors are returned unchanged (raw English text stays available for troubleshooting/tests).
 */
export function localizeBackendError(err: unknown, t: TFunction): string {
  const raw = rawErrorMessage(err).trim();
  if (!raw) return t('common.unknownError');
  const mapped = mapBackendError(raw, t);
  if (!mapped) return raw;
  const m = mapped.trim();
  if (!m) return raw;
  if (m.toLowerCase() === raw.toLowerCase() || m.toLowerCase().includes(raw.toLowerCase())) return m;
  return `${m} (${raw})`;
}
