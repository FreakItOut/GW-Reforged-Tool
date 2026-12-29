// @vitest-environment jsdom
/**
 * Frontend Batch 2b — inventory valuation in the Kompass (LiveView) inventory card:
 * - named inventory items are valued with the current trader quotes (primary price = sell ?? buy)
 * - `[data-testid="inventory-valuation"]` shows total gold, "X von Y Items bewertet" and the note
 * - unmatched / unnamed items never get fake values (only counted in X of Y)
 * - missing/empty quotes or inventory handled gracefully
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { BootstrapPayload, BridgeSnapshot, BridgeStatus, TraderQuoteEntry } from '@shared/contracts';
import { translate } from '@renderer/i18n';
import { createEmptyBridgeSnapshot } from '@renderer/lib/live';
import { normalizeItemName, quotePrice, valueInventory } from '@renderer/lib/valuation';
import { useAppStore } from '@renderer/store';
import { LiveView } from '@renderer/views/LiveView';

const tDe = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('de', key, vars);
const tEn = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);

const connectedStatus: BridgeStatus = {
  state: 'connected',
  baseUrl: 'http://127.0.0.1:5181',
  port: 5181,
  pid: 4321,
  protocol: 1,
  bridgeVersion: '1.0.0',
  gwcaVersion: '4.13.1',
  capabilities: ['state', 'inventory', 'entities', 'target', 'events', 'metrics', 'actions'],
  lastCheckedAt: '2026-12-28T12:00:00.000Z',
  error: null,
};

function snap(over: Partial<BridgeSnapshot> = {}): BridgeSnapshot {
  return { ...createEmptyBridgeSnapshot(connectedStatus), updatedAt: '2026-12-28T12:00:00.000Z', ...over };
}

function quote(over: Partial<TraderQuoteEntry> & Pick<TraderQuoteEntry, 'key' | 'name'>): TraderQuoteEntry {
  return { group: 'material', buy: null, sell: null, updatedAt: 1_800_000_000_000, ...over };
}

const ECTO_QUOTE = quote({ key: '0b03a2', name: 'Glob of Ectoplasm', buy: 4900, sell: 5500 });
const SHARD_QUOTE = quote({ key: '0b03b1', name: 'Obsidian Shard', buy: 1300, sell: null });
const DYE_QUOTE = quote({ key: '0a009224d00a01', name: 'Vial of Dye [Black]', buy: 8200, sell: 9500 });

interface LiveOpts {
  items?: Array<{ name: string | null; quantity: number }> | null;
  quotes?: TraderQuoteEntry[];
  locale?: 'de' | 'en';
}

function bootstrapLive(opts: LiveOpts = {}) {
  const items = opts.items === undefined ? [
    { name: 'Glob of Ectoplasm', quantity: 12 },
    { name: 'Obsidian Shard', quantity: 2 },
    { name: null, quantity: 3 },
    { name: 'Feather', quantity: 1 },
  ] : opts.items;
  const bridge = snap({
    inventory: { bagCount: 2, itemCount: 18, bags: [{ type: 'Backpack', itemCount: 18 }] },
    inventoryItems: items as BridgeSnapshot['inventoryItems'],
  });
  const payload = {
    info: { version: '1.0.0' },
    paths: {},
    config: {
      locale: opts.locale ?? 'de',
      theme: { mode: 'dark', accent: 'gold', density: 'comfortable', fontScale: 1 },
      window: { lastView: 'live' },
      events: { notifyOnStart: true },
      api: {
        mode: 'bridge',
        bridge: { enabled: true, injectOnLaunch: true, pollIntervalMs: 1000, entityRange: 1500, maxEntities: 200 },
      },
    },
    secrets: { gamePassword: false, discordWebhook: false, encryptionAvailable: true },
    gameStatus: { state: 'stopped' },
    gameInstall: { found: true, source: 'config', warnings: [], candidates: [] },
    mods: { gameDir: 'C:\\GW', tools: [], tpfMods: [], conflicts: [], needsApply: false, appliedAt: null, appliedGameDir: null, backups: [] },
    trade: {
      quotes: {
        updatedAt: '2026-12-29T12:00:00.000Z',
        source: 'live',
        entries: opts.quotes ?? [ECTO_QUOTE, SHARD_QUOTE],
      },
    },
    bridge,
    events: { events: [], now: '2026-12-28T12:00:00.000Z' },
    builds: { builds: [], maxPoints: 200 },
    notifications: [],
    updateStatus: {},
  } as unknown as BootstrapPayload;
  useAppStore.setState({ toasts: [], diagnostics: null });
  useAppStore.getState().bootstrap(payload, 'demo');
}

const valuationEl = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-testid="inventory-valuation"]');

afterEach(() => cleanup());

/* ───────────────────────────── LiveView card ───────────────────────────── */

describe('Kompass inventory valuation', () => {
  it('shows total gold, "X von Y Items bewertet" and the quote note using sell ?? buy', () => {
    bootstrapLive();
    const { container } = render(<LiveView />);
    const el = valuationEl(container)!;
    expect(el).not.toBeNull();
    expect(el.getAttribute('data-valued')).toBe('14');
    expect(el.getAttribute('data-total')).toBe('18');
    // 12 × 5500 (sell) + 2 × 1300 (buy fallback) = 68600 → "68.6k"
    expect(el.querySelector('.inv-valuation-total')?.textContent).toBe('68.6k');
    expect(el.querySelector('.inv-valuation-total')?.getAttribute('title')).toBe('68.600 Gold nach aktuellen Händlerkursen');
    expect(el.textContent).toContain('Geschätzter Wert');
    expect(el.querySelector('.inv-valuation-count')?.textContent).toBe('14 von 18 Items bewertet');
    expect(el.querySelector('.inv-valuation-note')?.textContent).toBe(
      'Basiert auf aktuellen Händlerkursen (Verkauf, sonst Kauf) – nur Items mit Kurs werden gezählt.',
    );
    // Unmatched item (Feather) and unnamed slots never get a fake value.
    expect(el.textContent).not.toContain('Feather');
    expect(valuationText(container)).not.toContain('0g');

    // English parity.
    expect(tEn('live.valuation.count', { valued: 14, total: 18 })).toBe('14 of 18 items valued');
    expect(tEn('live.valuation.note')).toBe('Based on current trader quotes (sell, otherwise buy) – only items with a quote are counted.');
    expect(tEn('live.valuation.none')).toBe('No quotes for these items');
  });

  it('renders the English texts when the locale is en', () => {
    bootstrapLive({ locale: 'en' });
    const { container } = render(<LiveView />);
    const el = valuationEl(container)!;
    expect(el.textContent).toContain('Estimated value');
    expect(el.querySelector('.inv-valuation-count')?.textContent).toBe('14 of 18 items valued');
    expect(el.querySelector('.inv-valuation-note')?.textContent).toBe(
      'Based on current trader quotes (sell, otherwise buy) – only items with a quote are counted.',
    );
  });

  it('handles empty quotes gracefully: 0 valued, no total, no fake values', () => {
    bootstrapLive({ quotes: [] });
    const { container } = render(<LiveView />);
    const el = valuationEl(container)!;
    expect(el).not.toBeNull();
    expect(el.getAttribute('data-valued')).toBe('0');
    expect(el.getAttribute('data-total')).toBe('18');
    expect(el.querySelector('.inv-valuation-total')).toBeNull();
    expect(el.querySelector('.inv-valuation-empty')?.textContent).toBe('Keine Kurse für diese Items');
    expect(el.querySelector('.inv-valuation-count')?.textContent).toBe('0 von 18 Items bewertet');
  });

  it('handles missing inventory items gracefully (no valuation block)', () => {
    bootstrapLive({ items: null });
    const { container } = render(<LiveView />);
    expect(container.querySelector('.inventory-card')).not.toBeNull();
    expect(valuationEl(container)).toBeNull();
  });
});

function valuationText(container: HTMLElement): string {
  return valuationEl(container)?.textContent ?? '';
}

/* ───────────────────────────── Pure valuation helpers ───────────────────────────── */

describe('valueInventory helpers', () => {
  it('quotePrice uses sell ?? buy and rejects unusable prices', () => {
    expect(quotePrice({ buy: 100, sell: 150 })).toBe(150);
    expect(quotePrice({ buy: 100, sell: null })).toBe(100);
    expect(quotePrice({ buy: null, sell: 150 })).toBe(150);
    expect(quotePrice({ buy: 0, sell: null })).toBeNull();
    expect(quotePrice({ buy: null, sell: Number.NaN })).toBeNull();
    expect(quotePrice(null)).toBeNull();
  });

  it('normalizes names (case, diacritics, punctuation/brackets, whitespace)', () => {
    expect(normalizeItemName('  Vial of Dye [Black] ')).toBe('vial of dye black');
    expect(normalizeItemName('Überraschung!')).toBe('uberraschung');
    expect(normalizeItemName(null)).toBe('');
  });

  it('matches normalized names and German aliases, ignores unmatched/unnamed items', () => {
    const result = valueInventory(
      [
        { name: 'glob of ectoplasm', quantity: 2 },
        { name: 'Klumpen Ektoplasma', quantity: 1 },
        { name: '  vial of dye [black] ', quantity: 3 },
        { name: 'Feather', quantity: 50 },
        { name: null, quantity: 7 },
      ],
      [ECTO_QUOTE, SHARD_QUOTE, DYE_QUOTE],
    );
    // 2 × 5500 + 1 × 5500 (alias) + 3 × 9500 = 45000
    expect(result.totalGold).toBe(45_000);
    expect(result.valuedUnits).toBe(6);
    expect(result.totalUnits).toBe(63);
    expect(result.valuedStacks).toBe(3);
    expect(result.totalStacks).toBe(5);
    expect(result.lines.map((l) => [l.name, l.unitPrice, l.quantity, l.total])).toEqual([
      ['glob of ectoplasm', 5500, 2, 11000],
      ['Klumpen Ektoplasma', 5500, 1, 5500],
      ['  vial of dye [black] ', 9500, 3, 28500],
    ]);
  });

  it('empty/missing input yields a zeroed result', () => {
    expect(valueInventory(null, null)).toEqual({ totalGold: 0, valuedUnits: 0, totalUnits: 0, valuedStacks: 0, totalStacks: 0, lines: [] });
    expect(valueInventory([], [ECTO_QUOTE])).toMatchObject({ totalGold: 0, valuedUnits: 0, totalUnits: 0 });
    expect(valueInventory([{ name: 'Glob of Ectoplasm', quantity: 2 }], [])).toMatchObject({ totalGold: 0, valuedUnits: 0, totalUnits: 2 });
  });
});
