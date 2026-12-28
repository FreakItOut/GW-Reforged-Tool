import type { ModBackupInfo, ModsState } from '@shared/contracts';

/** Normalizes a folder path for comparison: trims, unifies separators, drops trailing separators, lowercases. */
export function normalizeGameDirForCompare(dir: string | null | undefined): string | null {
  if (typeof dir !== 'string') return null;
  const trimmed = dir.trim().replace(/\//g, '\\').replace(/\\+$/g, '');
  if (!trimmed) return null;
  return trimmed.toLowerCase();
}

/**
 * True when both folders are known and differ. Case-insensitive, separator- and trailing-separator
 * tolerant. A missing folder on either side (legacy backup / no snapshot yet) counts as compatible.
 */
export function isDifferentGameDir(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normalizeGameDirForCompare(a);
  const nb = normalizeGameDirForCompare(b);
  if (!na || !nb) return false;
  return na !== nb;
}

/** Legacy backups without `gameDir` stay compatible; only a known, differing folder disables restore. */
export function backupGameDirMismatch(
  backup: Pick<ModBackupInfo, 'gameDir'> | null | undefined,
  mods: Pick<ModsState, 'gameDir'> | null | undefined,
): boolean {
  if (!backup || !mods) return false;
  return isDifferentGameDir(backup.gameDir, mods.gameDir);
}

export interface GameDirChangeInfo {
  changed: boolean;
  /** Folder the loadout was last applied to (fallback when `appliedGameDir` is unknown: "unknown"). */
  appliedDir: string | null;
  /** Folder that is current now. */
  currentDir: string | null;
  /** True when the backend reported an explicit `game-dir-changed` conflict. */
  conflict: boolean;
}

/**
 * Detects a moved game folder from the mods state: an explicit `game-dir-changed` conflict or a
 * pending loadout whose `appliedGameDir` differs from the current `gameDir`.
 */
export function gameDirChangeInfo(
  mods: Pick<ModsState, 'conflicts' | 'needsApply' | 'appliedGameDir' | 'gameDir'> | null | undefined,
): GameDirChangeInfo {
  if (!mods) return { changed: false, appliedDir: null, currentDir: null, conflict: false };
  const conflict = (mods.conflicts ?? []).some((c) => c.kind === 'game-dir-changed');
  const mismatch = mods.needsApply === true && isDifferentGameDir(mods.appliedGameDir, mods.gameDir);
  return {
    changed: conflict || mismatch,
    appliedDir: mods.appliedGameDir ?? null,
    currentDir: mods.gameDir ?? null,
    conflict,
  };
}
