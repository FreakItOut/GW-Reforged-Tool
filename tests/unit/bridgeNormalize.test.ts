import { describe, expect, it } from 'vitest';
import {
  emptyBridgeSnapshotData,
  normalizeBridgeInventoryItems,
} from '../../src/main/services/bridgeNormalize';

describe('normalizeBridgeInventoryItems', () => {
  it('maps items across bags to {name, quantity} and keeps unnamed items with name: null', () => {
    const raw = {
      bags: [
        {
          bagType: 'Inventory',
          items: [
            { itemModelId: 101, name: 'Sword', quantity: 1 },
            { itemModelId: 102, quantity: 2 },
            { itemModelId: 103, name: '  Ectoplasm  ', quantity: 3 },
          ],
        },
        { bagType: 'Belt', items: [{ itemModelId: 201, quantity: 1 }, { itemModelId: 202, name: 'Lockpick' }] },
        { bagType: 'Broken', items: 'nope' },
        null,
      ],
    };
    expect(normalizeBridgeInventoryItems(raw)).toEqual([
      { name: 'Sword', quantity: 1 },
      { name: null, quantity: 2 },
      { name: 'Ectoplasm', quantity: 3 },
      { name: null, quantity: 1 },
      { name: 'Lockpick', quantity: 1 },
    ]);
  });

  it('keeps unnamed / blank / non-string named slots with name: null (never drops the slot)', () => {
    const result = normalizeBridgeInventoryItems({
      bags: [
        {
          items: [
            { quantity: 5 },
            { name: '', quantity: 1 },
            { name: '   ', quantity: 2 },
            { name: 42, quantity: 3 },
            { name: null, quantity: 4 },
            { name: 'Valid', quantity: 6 },
          ],
        },
      ],
    });
    expect(result).toEqual([
      { name: null, quantity: 5 },
      { name: null, quantity: 1 },
      { name: null, quantity: 2 },
      { name: null, quantity: 3 },
      { name: null, quantity: 4 },
      { name: 'Valid', quantity: 6 },
    ]);
    // Every entry carries an explicit name key (string or null).
    expect(result?.every((item) => 'name' in item && (item.name === null || typeof item.name === 'string'))).toBe(true);
  });

  it('caps the result at 100 items (including unnamed slots)', () => {
    const items = Array.from({ length: 130 }, (_, i) => ({ name: `Item ${i + 1}`, quantity: i + 1 }));
    const result = normalizeBridgeInventoryItems({ bags: [{ bagType: 'Inventory', items }] });
    expect(result).toHaveLength(100);
    expect(result?.[0]).toEqual({ name: 'Item 1', quantity: 1 });
    expect(result?.[99]).toEqual({ name: 'Item 100', quantity: 100 });

    const unnamed = Array.from({ length: 130 }, () => ({ quantity: 1 }));
    const capped = normalizeBridgeInventoryItems({ bags: [{ items: unnamed }] });
    expect(capped).toHaveLength(100);
    expect(capped?.every((item) => item.name === null && item.quantity === 1)).toBe(true);
  });

  it('returns null only when there are no usable item slots or the payload is invalid', () => {
    expect(normalizeBridgeInventoryItems(null)).toBeNull();
    expect(normalizeBridgeInventoryItems({})).toBeNull();
    expect(normalizeBridgeInventoryItems({ bags: [] })).toBeNull();
    expect(normalizeBridgeInventoryItems({ bags: [{ items: [] }] })).toBeNull();
    expect(normalizeBridgeInventoryItems({ bags: [{ items: ['named?', 3, null] }] })).toBeNull();
    expect(normalizeBridgeInventoryItems({ bags: [{ items: 'nope' }, null] })).toBeNull();
  });

  it('defaults missing or invalid quantities to 1 and truncates positive fractions', () => {
    const raw = {
      bags: [
        {
          items: [
            { name: 'NoQty' },
            { name: 'Zero', quantity: 0 },
            { name: 'Negative', quantity: -5 },
            { name: 'Fraction', quantity: 2.9 },
            { name: 'StringQty', quantity: '4' },
          ],
        },
      ],
    };
    expect(normalizeBridgeInventoryItems(raw)).toEqual([
      { name: 'NoQty', quantity: 1 },
      { name: 'Zero', quantity: 1 },
      { name: 'Negative', quantity: 1 },
      { name: 'Fraction', quantity: 2 },
      { name: 'StringQty', quantity: 4 },
    ]);
  });

  it('is part of the cleared/empty bridge snapshot data', () => {
    const empty = emptyBridgeSnapshotData();
    expect(empty.inventoryItems).toBeNull();
    expect(empty.inventory).toBeNull();
  });
});
