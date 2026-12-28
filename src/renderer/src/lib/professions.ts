export interface ProfessionInfo {
  id: number;
  name: string;
  alias: string;
}

/** Static profession table (mirrors the bundled catalog) for places without the catalog (e.g. the HUD). */
export const PROFESSIONS: Record<number, ProfessionInfo> = {
  1: { id: 1, name: 'Warrior', alias: 'W' },
  2: { id: 2, name: 'Ranger', alias: 'R' },
  3: { id: 3, name: 'Monk', alias: 'Mo' },
  4: { id: 4, name: 'Necromancer', alias: 'N' },
  5: { id: 5, name: 'Mesmer', alias: 'Me' },
  6: { id: 6, name: 'Elementalist', alias: 'E' },
  7: { id: 7, name: 'Assassin', alias: 'A' },
  8: { id: 8, name: 'Ritualist', alias: 'Rt' },
  9: { id: 9, name: 'Paragon', alias: 'P' },
  10: { id: 10, name: 'Dervish', alias: 'D' },
};

export function profInfo(id: number | null | undefined): ProfessionInfo | null {
  if (!id) return null;
  return PROFESSIONS[id] ?? null;
}

export function profName(id: number | null | undefined): string {
  return profInfo(id)?.name ?? '';
}

export function profAlias(id: number | null | undefined): string {
  return profInfo(id)?.alias ?? '';
}

export function profColorVar(id: number | null | undefined): string {
  const n = id && PROFESSIONS[id] ? id : 1;
  return `var(--prof-${n})`;
}

export function profInkVar(id: number | null | undefined): string {
  const n = id && PROFESSIONS[id] ? id : 1;
  return `var(--prof-${n}-ink)`;
}

export function profCombo(primary: number | null | undefined, secondary: number | null | undefined): string {
  const p = profAlias(primary);
  const s = profAlias(secondary);
  if (p && s) return `${p}/${s}`;
  return p || s || '–';
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
