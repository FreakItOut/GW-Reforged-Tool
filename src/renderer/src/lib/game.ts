/** Max saved character names accepted by config validation (`game.savedCharacterNames`). */
export const SAVED_CHARACTER_LIMIT = 20;
/** Max length of one saved character name accepted by config validation. */
export const SAVED_CHARACTER_MAX_LENGTH = 32;

export type AddSavedCharacterReason = 'empty' | 'too_long' | 'limit';

export interface AddSavedCharacterResult {
  list: string[];
  added: boolean;
  reason?: AddSavedCharacterReason;
}

/**
 * Adds a character name to the saved list: trims, dedupes case-insensitively, skips invalid names
 * and respects the 20-entry limit. Returns a new array; the input is never mutated.
 */
export function addSavedCharacter(existing: readonly string[] | null | undefined, rawName: string): AddSavedCharacterResult {
  const list = [...(existing ?? [])];
  const name = (rawName ?? '').trim();
  if (!name) return { list, added: false, reason: 'empty' };
  if (name.length > SAVED_CHARACTER_MAX_LENGTH) return { list, added: false, reason: 'too_long' };
  const key = name.toLowerCase();
  if (list.some((n) => n.trim().toLowerCase() === key)) return { list, added: false };
  if (list.length >= SAVED_CHARACTER_LIMIT) return { list, added: false, reason: 'limit' };
  return { list: [...list, name], added: true };
}

/** Removes a character name from the saved list (case-insensitive); returns a new array. */
export function removeSavedCharacter(existing: readonly string[] | null | undefined, name: string): string[] {
  const key = (name ?? '').trim().toLowerCase();
  if (!key) return [...(existing ?? [])];
  return (existing ?? []).filter((n) => n.trim().toLowerCase() !== key);
}

/**
 * Character suggestions for the auto-login combobox: saved names first, then live bridge roster
 * names (current character + roster), deduped case-insensitively while keeping the first spelling.
 */
export function characterSuggestions(
  saved: readonly string[] | null | undefined,
  bridgeNames: readonly (string | null | undefined)[] | null | undefined,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...(saved ?? []), ...(bridgeNames ?? [])]) {
    const name = (raw ?? '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/** Extracts roster names (current character first) from a bridge snapshot-like object. */
export function bridgeRosterNames(
  bridge: { currentCharacter?: { name?: string | null } | null; characters?: { name?: string | null }[] | null } | null | undefined,
): string[] {
  if (!bridge) return [];
  const names: string[] = [];
  const current = (bridge.currentCharacter?.name ?? '').trim();
  if (current) names.push(current);
  for (const c of bridge.characters ?? []) {
    const name = (c?.name ?? '').trim();
    if (name) names.push(name);
  }
  return names;
}
