import type { TFunction } from '@renderer/i18n';
import type { ModConflict } from '@shared/contracts';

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
