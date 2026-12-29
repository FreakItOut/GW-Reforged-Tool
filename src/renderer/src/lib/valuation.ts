/**
 * Inventory valuation (Frontend Batch 2b): estimates the gold value of named inventory items from
 * the current trader quotes. Pure functions only (no React / store imports).
 *
 * Rules:
 * - Primary price per quote is `sell ?? buy` (same as quote alerts / price history); only finite
 *   prices > 0 count. Items without a usable quote are never assigned a fake value.
 * - Matching is name-based: normalized (case/diacritics/punctuation-insensitive) comparison of the
 *   inventory item name against the quote entry name, the bundled trader catalogue name for the
 *   quote key, and a small high-confidence DE→EN alias table for German client item names.
 *   Unknown/localized names simply stay unmatched (counted in "X of Y items valued" as not valued).
 */
import type { BridgeInventoryItem, TraderQuoteEntry } from '@shared/contracts';
import traderItemsJson from '@shared/data/trader-items.json';

const traderCatalogueNames = traderItemsJson as Record<string, string>;

export interface InventoryValuationLine {
  name: string;
  quantity: number;
  unitPrice: number;
  total: number;
  quoteKey: string;
}

export interface InventoryValuation {
  totalGold: number;
  /** Units (sum of quantities) with a matching trader quote. */
  valuedUnits: number;
  /** Units (sum of quantities) across all inventory slots (incl. unnamed/unmatched items). */
  totalUnits: number;
  /** Item stacks matched to a quote. */
  valuedStacks: number;
  totalStacks: number;
  lines: InventoryValuationLine[];
}

/** Lowercase, strip diacritics, replace any run of non-alphanumerics with a single space. */
export function normalizeItemName(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Small, high-confidence DE→EN alias table (normalized keys) for German Guild Wars client item
 * names that differ from the trader catalogue names. Deliberately conservative: unmatched names
 * are not valued rather than guessed.
 */
export const ITEM_NAME_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  'klumpen ektoplasma': 'glob of ectoplasm',
  obsidianscherbe: 'obsidian shard',
  diamant: 'diamond',
  rubin: 'ruby',
  saphir: 'sapphire',
});

/** Primary quote price: `sell` when present, otherwise `buy`; null when neither is usable. */
export function quotePrice(entry: Pick<TraderQuoteEntry, 'buy' | 'sell'> | null | undefined): number | null {
  if (!entry) return null;
  const sell = entry.sell;
  if (typeof sell === 'number' && Number.isFinite(sell) && sell > 0) return sell;
  const buy = entry.buy;
  if (typeof buy === 'number' && Number.isFinite(buy) && buy > 0) return buy;
  return null;
}

/** One inventory slot's usable quantity (positive integer; invalid → 0 = ignored). */
function slotQuantity(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/**
 * Values inventory items against the current trader quotes. Empty/missing input yields a zeroed
 * result with `totalUnits: 0` and no lines.
 */
export function valueInventory(
  items: readonly BridgeInventoryItem[] | null | undefined,
  quotes: readonly TraderQuoteEntry[] | null | undefined,
): InventoryValuation {
  const byName = new Map<string, { key: string; price: number }>();
  const register = (name: string | null | undefined, key: string, price: number): void => {
    const norm = normalizeItemName(name);
    if (norm && !byName.has(norm)) byName.set(norm, { key, price });
  };
  for (const q of quotes ?? []) {
    if (!q || typeof q !== 'object') continue;
    const price = quotePrice(q);
    if (price === null) continue;
    register(q.name, q.key, price);
    register(traderCatalogueNames[q.key], q.key, price);
  }

  let totalGold = 0;
  let valuedUnits = 0;
  let totalUnits = 0;
  let valuedStacks = 0;
  let totalStacks = 0;
  const lines: InventoryValuationLine[] = [];

  for (const item of items ?? []) {
    if (!item || typeof item !== 'object') continue;
    const quantity = slotQuantity(item.quantity);
    if (quantity <= 0) continue;
    totalStacks += 1;
    totalUnits += quantity;
    const norm = normalizeItemName(item.name);
    if (!norm) continue;
    const alias = ITEM_NAME_ALIASES[norm];
    const hit = byName.get(norm) ?? (alias ? byName.get(alias) : undefined);
    if (!hit) continue;
    const total = hit.price * quantity;
    totalGold += total;
    valuedUnits += quantity;
    valuedStacks += 1;
    lines.push({
      name: typeof item.name === 'string' ? item.name : '',
      quantity,
      unitPrice: hit.price,
      total,
      quoteKey: hit.key,
    });
  }

  return { totalGold, valuedUnits, totalUnits, valuedStacks, totalStacks, lines };
}
