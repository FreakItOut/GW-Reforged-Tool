import {
  ATTRIBUTE_RANK_COSTS,
  MAX_ATTRIBUTE_POINTS,
  MAX_RANK,
  decodeSkillTemplate,
  encodeSkillTemplate,
  getUsedAttributePoints,
} from '@shared/domain/buildCodec';
import { formatGold, matchesAlertRule, parsePriceHints, parseTradeIntent } from '@shared/domain/trade';
import type { BuildAttribute, TradeAlert, TradeMessage } from '@shared/contracts';

export {
  ATTRIBUTE_RANK_COSTS,
  MAX_ATTRIBUTE_POINTS,
  MAX_RANK,
  formatGold,
  matchesAlertRule,
  parsePriceHints,
  parseTradeIntent,
};

export interface TemplateData {
  primary: number;
  secondary: number;
  attributes: BuildAttribute[];
  skills: number[];
}

export function normalizeSkills(skills: number[]): number[] {
  const out = Array.from({ length: 8 }, (_, i) => {
    const n = Number(skills[i] ?? 0);
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
  });
  return out;
}

export function normalizeAttributes(attrs: BuildAttribute[]): BuildAttribute[] {
  const seen = new Map<number, number>();
  for (const a of attrs) {
    const id = Number(a.attributeId);
    const rank = Math.min(MAX_RANK, Math.max(0, Math.round(Number(a.rank) || 0)));
    if (!Number.isFinite(id) || id < 0) continue;
    if (rank <= 0) continue;
    seen.set(id, Math.min(MAX_RANK, Math.max(seen.get(id) ?? 0, rank)));
  }
  return Array.from(seen.entries())
    .map(([attributeId, rank]) => ({ attributeId, rank }))
    .sort((a, b) => a.attributeId - b.attributeId);
}

export function usedPoints(attrs: ReadonlyArray<{ rank: number }>, maxPoints = MAX_ATTRIBUTE_POINTS): number {
  try {
    const pts = getUsedAttributePoints(attrs as ReadonlyArray<{ rank: number }>);
    if (typeof pts === 'number' && Number.isFinite(pts)) return pts;
  } catch {
    /* fall through to local computation */
  }
  return attrs.reduce((sum, a) => sum + (ATTRIBUTE_RANK_COSTS[Math.max(0, Math.min(MAX_RANK, a.rank)) - 1] ?? 0), 0);
}

/** Cost of reaching a rank from the previous rank (rank 1..MAX_RANK). */
export function rankStepCost(rank: number): number {
  if (rank <= 0 || rank > MAX_RANK) return 0;
  return ATTRIBUTE_RANK_COSTS[rank - 1] ?? 0;
}

/** Encode a build into a Guild Wars skill template code. Returns '' on failure. */
export function encodeBuild(build: TemplateData): string {
  try {
    const attributes = normalizeAttributes(build.attributes).map((a) => ({ attributeId: a.attributeId, rank: a.rank }));
    return encodeSkillTemplate({
      primary: build.primary,
      secondary: build.secondary,
      attributes,
      skills: normalizeSkills(build.skills),
    });
  } catch {
    return '';
  }
}

/** Decode a template code into normalised data, or null when invalid. */
export function decodeBuild(code: string): TemplateData | null {
  const trimmed = code.trim();
  if (!trimmed) return null;
  try {
    const decoded = decodeSkillTemplate(trimmed);
    if (!decoded) return null;
    const primary = Number(decoded.primary);
    const secondary = Number(decoded.secondary ?? 0);
    if (!Number.isInteger(primary) || primary < 1 || primary > 10) return null;
    if (!Number.isInteger(secondary) || secondary < 0 || secondary > 10) return null;
    return {
      primary,
      secondary,
      attributes: normalizeAttributes(decoded.attributes ?? []),
      skills: normalizeSkills(decoded.skills ?? []),
    };
  } catch {
    return null;
  }
}

export function safeMatchesAlertRule(alert: TradeAlert, message: TradeMessage): boolean {
  try {
    return matchesAlertRule(alert, message);
  } catch {
    return false;
  }
}

export function safePriceHints(text: string): ReturnType<typeof parsePriceHints> {
  try {
    return parsePriceHints(text) ?? [];
  } catch {
    return [];
  }
}

export function safeTradeIntent(text: string): 'wts' | 'wtb' | 'other' {
  try {
    return parseTradeIntent(text);
  } catch {
    return 'other';
  }
}
