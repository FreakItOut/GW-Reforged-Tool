import { describe, expect, it } from 'vitest';
import type { ModsState, TradeQuoteAlert, TradeQuoteAlertEvent } from '@shared/contracts';
import {
  backupGameDirMismatch,
  gameDirChangeInfo,
  isDifferentGameDir,
  normalizeGameDirForCompare,
} from '@renderer/lib/mods';
import {
  SAVED_CHARACTER_LIMIT,
  addSavedCharacter,
  bridgeRosterNames,
  characterSuggestions,
  removeSavedCharacter,
} from '@renderer/lib/game';
import {
  MAX_QUOTE_ALERT_HITS,
  MAX_QUOTE_ALERTS,
  TRADE_ROW_HEIGHT,
  anchorScrollOnPrepend,
  buildQuoteAlert,
  firstMatchingMessage,
  hasDuplicateQuoteAlert,
  newQuoteAlarmDraft,
  newQuoteAlertId,
  parseQuoteAlertPrice,
  patternSuggestions,
  pushQuoteAlertHit,
  quoteAlertEventEffects,
  quoteAlertToast,
  shouldPlayQuoteAlertSound,
  virtualWindow,
} from '@renderer/lib/trade';
import { entityDisplayName, entityLabel } from '@renderer/lib/live';
import { translate } from '@renderer/i18n';
import { useAppStore } from '@renderer/store';

const tDe = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('de', key, vars);
const tEn = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);

/* ───────────────────────────── Feature 4: game folder changed ───────────────────────────── */

describe('game folder change helpers', () => {
  it('normalizes paths for comparison (separators, trailing slashes, case, whitespace)', () => {
    expect(normalizeGameDirForCompare('  C:/Games/GW/  ')).toBe('c:\\games\\gw');
    expect(normalizeGameDirForCompare('C:\\Games\\GW\\\\')).toBe('c:\\games\\gw');
    expect(normalizeGameDirForCompare('')).toBeNull();
    expect(normalizeGameDirForCompare('   ')).toBeNull();
    expect(normalizeGameDirForCompare(null)).toBeNull();
    expect(normalizeGameDirForCompare(undefined)).toBeNull();
    expect(isDifferentGameDir('C:/Guild Wars/', 'c:\\guild wars')).toBe(false);
    expect(isDifferentGameDir('C:\\Guild Wars', 'D:\\Guild Wars')).toBe(true);
    // Missing folder on either side (legacy backup / unknown) is treated as compatible.
    expect(isDifferentGameDir(null, 'C:\\GW')).toBe(false);
    expect(isDifferentGameDir('C:\\GW', null)).toBe(false);
    expect(isDifferentGameDir(undefined, undefined)).toBe(false);
  });

  it('flags only backups from a known, different game folder (legacy null stays compatible)', () => {
    const mods = { gameDir: 'C:\\Games\\GW' };
    expect(backupGameDirMismatch({ gameDir: 'c:/games/gw/' }, mods)).toBe(false);
    expect(backupGameDirMismatch({ gameDir: 'D:\\Games\\GW' }, mods)).toBe(true);
    expect(backupGameDirMismatch({ gameDir: null }, mods)).toBe(false);
    expect(backupGameDirMismatch({}, mods)).toBe(false);
    expect(backupGameDirMismatch(null, mods)).toBe(false);
    expect(backupGameDirMismatch({ gameDir: 'D:\\GW' }, null)).toBe(false);
  });

  const baseMods = (over: Partial<ModsState> = {}): Pick<ModsState, 'conflicts' | 'needsApply' | 'appliedGameDir' | 'gameDir'> => ({
    conflicts: [],
    needsApply: false,
    appliedGameDir: 'C:\\Games\\GW',
    gameDir: 'C:\\Games\\GW',
    ...over,
  });

  it('detects an explicit game-dir-changed conflict', () => {
    const info = gameDirChangeInfo(
      baseMods({
        conflicts: [{ severity: 'warning', kind: 'game-dir-changed', mods: [], message: 'moved' }],
        needsApply: false,
        appliedGameDir: 'D:\\Old',
        gameDir: 'C:\\New',
      }),
    );
    expect(info).toEqual({ changed: true, appliedDir: 'D:\\Old', currentDir: 'C:\\New', conflict: true });
  });

  it('detects a pending loadout whose applied folder differs from the current folder', () => {
    expect(gameDirChangeInfo(baseMods({ needsApply: true, appliedGameDir: 'D:\\Old', gameDir: 'C:\\New' }))).toMatchObject({
      changed: true,
      conflict: false,
      appliedDir: 'D:\\Old',
      currentDir: 'C:\\New',
    });
    // Case / separator differences alone are not a move.
    expect(gameDirChangeInfo(baseMods({ needsApply: true, appliedGameDir: 'c:/games/gw/', gameDir: 'C:\\Games\\GW' })).changed).toBe(false);
    // An applied loadout without pending changes is never flagged by the mismatch heuristic.
    expect(gameDirChangeInfo(baseMods({ needsApply: false, appliedGameDir: 'D:\\Old', gameDir: 'C:\\New' })).changed).toBe(false);
    // Missing folders are not flagged.
    expect(gameDirChangeInfo(baseMods({ needsApply: true, appliedGameDir: null, gameDir: 'C:\\New' })).changed).toBe(false);
    expect(gameDirChangeInfo(null)).toEqual({ changed: false, appliedDir: null, currentDir: null, conflict: false });
  });
});

/* ───────────────────────────── Feature 3: saved character names ───────────────────────────── */

describe('saved character helpers', () => {
  it('adds names trimmed, deduped case-insensitively, respecting length and the 20-entry limit', () => {
    expect(addSavedCharacter([], '  Mira Sternenlied  ')).toEqual({ list: ['Mira Sternenlied'], added: true });
    expect(addSavedCharacter(['Mira Sternenlied'], 'mira sternenlied')).toEqual({ list: ['Mira Sternenlied'], added: false });
    expect(addSavedCharacter(['Mira'], '   ')).toMatchObject({ added: false, reason: 'empty' });
    expect(addSavedCharacter([], 'x'.repeat(33))).toMatchObject({ added: false, reason: 'too_long' });
    expect(addSavedCharacter([], 'x'.repeat(32))).toMatchObject({ added: true });
    const full = Array.from({ length: SAVED_CHARACTER_LIMIT }, (_, i) => `Char ${i + 1}`);
    expect(full).toHaveLength(20);
    expect(addSavedCharacter(full, 'Char 21')).toMatchObject({ added: false, reason: 'limit' });
    // Still allows re-using an already saved name when the list is full.
    expect(addSavedCharacter(full, 'char 3')).toEqual({ list: full, added: false });
    // Never mutates the input.
    const original = ['A'];
    const added = addSavedCharacter(original, 'B');
    expect(original).toEqual(['A']);
    expect(added.list).toEqual(['A', 'B']);
  });

  it('removes names case-insensitively and leaves unknown names untouched', () => {
    expect(removeSavedCharacter(['Mira', 'Kael', 'Aldric'], 'kael')).toEqual(['Mira', 'Aldric']);
    expect(removeSavedCharacter(['Mira'], 'Nobody')).toEqual(['Mira']);
    expect(removeSavedCharacter(null, 'Mira')).toEqual([]);
  });

  it('builds suggestions: saved first, then bridge roster, deduped case-insensitively', () => {
    expect(characterSuggestions(['Mira', 'Kael'], ['mira', 'Aldric', null, '', '  Kael  ', 'Sylva'])).toEqual([
      'Mira',
      'Kael',
      'Aldric',
      'Sylva',
    ]);
    expect(characterSuggestions(null, undefined)).toEqual([]);
    expect(
      bridgeRosterNames({
        currentCharacter: { name: 'Mira' },
        characters: [{ name: 'Kael' }, { name: null }, { name: '  ' }, { name: 'Mira' }],
      }),
    ).toEqual(['Mira', 'Kael', 'Mira']);
    expect(bridgeRosterNames(null)).toEqual([]);
  });
});

/* ───────────────────────────── Feature 6/7: placeholder names & ping n/v ───────────────────────────── */

describe('unnamed entity placeholder', () => {
  it('localizes the placeholder for null/blank entity names and keeps real names', () => {
    expect(entityDisplayName({ id: 15, name: null }, tDe)).toBe('(Name nicht lesbar)');
    expect(entityDisplayName({ id: 15, name: '   ' }, tDe)).toBe('(Name nicht lesbar)');
    expect(entityDisplayName({ id: 15, name: null }, tEn)).toBe('(name unreadable)');
    expect(entityDisplayName({ id: 6, name: 'Koss Ironfist' }, tDe)).toBe('Koss Ironfist');
    expect(entityLabel({ id: 15, name: null })).toBeNull();
    expect(tDe('live.metrics.pingNa')).toBe('n/v');
    expect(tEn('live.metrics.pingNa')).toBe('n/a');
    expect(tDe('live.metrics.pingNaSub')).toBe('Nicht verfügbar');
  });
});

/* ───────────────────────────── Feature 9: virtualized trade list ───────────────────────────── */

describe('virtualWindow', () => {
  it('returns an empty window for an empty list', () => {
    expect(virtualWindow(0, 640, TRADE_ROW_HEIGHT, 0)).toEqual({ start: 0, end: 0, topPad: 0, bottomPad: 0, totalHeight: 0 });
  });

  it('renders only the visible rows plus overscan and keeps total height = count × rowHeight', () => {
    const win = virtualWindow(0, 640, TRADE_ROW_HEIGHT, 1200);
    expect(win.start).toBe(0);
    expect(win.end).toBe(Math.ceil(640 / TRADE_ROW_HEIGHT) + 6);
    expect(win.end).toBeLessThan(20);
    expect(win.topPad).toBe(0);
    expect(win.totalHeight).toBe(1200 * TRADE_ROW_HEIGHT);
    expect(win.topPad + (win.end - win.start) * TRADE_ROW_HEIGHT + win.bottomPad).toBe(win.totalHeight);
  });

  it('moves the window when scrolled and clamps at the end of the list', () => {
    const row = TRADE_ROW_HEIGHT;
    const mid = virtualWindow(100 * row + 10, 600, row, 300, 4);
    expect(mid.start).toBe(96);
    expect(mid.end).toBe(100 + Math.ceil(600 / row) + 4);
    expect(mid.topPad).toBe(96 * row);
    expect(mid.topPad + (mid.end - mid.start) * row + mid.bottomPad).toBe(300 * row);

    const end = virtualWindow(400 * row, 600, row, 300, 4);
    expect(end.start).toBe(295);
    expect(end.end).toBe(300);
    expect(end.bottomPad).toBe(0);
    // Scrolled far past the end still yields the last rows (never an empty slice with rows present).
    expect(virtualWindow(999999, 600, row, 300, 4)).toMatchObject({ end: 300, bottomPad: 0 });
  });

  it('clamps invalid input safely', () => {
    const win = virtualWindow(-50, Number.NaN, TRADE_ROW_HEIGHT, 10, -3);
    expect(win.start).toBe(0);
    expect(win.end).toBeGreaterThanOrEqual(1);
    expect(win.totalHeight).toBe(10 * TRADE_ROW_HEIGHT);
    expect(virtualWindow(0, 640, 0, 5).totalHeight).toBe(5 * TRADE_ROW_HEIGHT);
    expect(virtualWindow(0, 640, TRADE_ROW_HEIGHT, -4)).toEqual({ start: 0, end: 0, topPad: 0, bottomPad: 0, totalHeight: 0 });
  });

  it('anchors the scroll position when rows are prepended at the top', () => {
    expect(anchorScrollOnPrepend(0, 0, 3, TRADE_ROW_HEIGHT)).toBe(0);
    expect(anchorScrollOnPrepend(240, 0, 2, TRADE_ROW_HEIGHT)).toBe(240 + 2 * TRADE_ROW_HEIGHT);
    expect(anchorScrollOnPrepend(240, 0, 0, TRADE_ROW_HEIGHT)).toBe(240);
    expect(anchorScrollOnPrepend(Number.NaN, 0, 2, TRADE_ROW_HEIGHT)).toBe(0);
  });
});

/* ───────────────────────────── Feature 9: quote price alerts ───────────────────────────── */

describe('quote price alert helpers', () => {
  const entry = { key: '0b03a2', name: 'Glob of Ectoplasm' };
  const draft = (over: Partial<ReturnType<typeof newQuoteAlarmDraft>> = {}) => ({ ...newQuoteAlarmDraft(entry), price: '500', ...over });

  it('parses price thresholds strictly', () => {
    expect(parseQuoteAlertPrice('500')).toBe(500);
    expect(parseQuoteAlertPrice(' 12,5 ')).toBe(12.5);
    expect(parseQuoteAlertPrice('0.25')).toBe(0.25);
    expect(parseQuoteAlertPrice(1000)).toBe(1000);
    expect(parseQuoteAlertPrice('0')).toBeNull();
    expect(parseQuoteAlertPrice('-5')).toBeNull();
    expect(parseQuoteAlertPrice('abc')).toBeNull();
    expect(parseQuoteAlertPrice('')).toBeNull();
    expect(parseQuoteAlertPrice('1e6')).toBeNull();
    expect(parseQuoteAlertPrice('1,000')).toBeNull(); // 3 decimals are rejected (ambiguous thousands separator)
    expect(parseQuoteAlertPrice('1,23456')).toBeNull();
    expect(parseQuoteAlertPrice('1000000001')).toBeNull();
    expect(parseQuoteAlertPrice('1000000000')).toBe(1_000_000_000);
    expect(parseQuoteAlertPrice(null)).toBeNull();
    expect(parseQuoteAlertPrice(Number.NaN)).toBeNull();
  });

  it('builds a new enabled alert with qa- id, trimmed name, key, direction, actions and ISO timestamp', () => {
    const now = new Date('2026-12-28T12:00:00.000Z');
    const res = buildQuoteAlert({ ...draft({ direction: 'below', price: '250' }), actions: { desktop: true, sound: false, discord: true } }, 3, now, () => 0.123456789);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.alert.id.startsWith('qa-')).toBe(true);
    expect(res.alert.id.length).toBeLessThanOrEqual(64);
    expect(res.alert).toMatchObject({
      key: '0b03a2',
      name: 'Glob of Ectoplasm',
      enabled: true,
      direction: 'below',
      price: 250,
      actions: { desktop: true, sound: false, discord: true },
      createdAt: '2026-12-28T12:00:00.000Z',
    });
    expect(newQuoteAlertId(now.getTime())).not.toBe(newQuoteAlertId(now.getTime()));
  });

  it('rejects invalid prices and enforces the 100-alert limit', () => {
    expect(buildQuoteAlert(draft({ price: '0' }), 0)).toEqual({ ok: false, reason: 'price' });
    expect(buildQuoteAlert(draft({ price: '' }), 0)).toEqual({ ok: false, reason: 'price' });
    expect(buildQuoteAlert(draft({ price: '9999999999' }), 0)).toEqual({ ok: false, reason: 'price' });
    expect(buildQuoteAlert(draft(), MAX_QUOTE_ALERTS)).toEqual({ ok: false, reason: 'limit' });
    expect(buildQuoteAlert(draft(), MAX_QUOTE_ALERTS - 1).ok).toBe(true);
  });

  it('detects duplicate key + direction + price and defaults drafts to "above" with desktop+sound', () => {
    const first = buildQuoteAlert(draft(), 0);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const existing: TradeQuoteAlert[] = [first.alert];
    expect(hasDuplicateQuoteAlert(existing, { key: '0b03a2', direction: 'above', price: 500 })).toBe(true);
    expect(hasDuplicateQuoteAlert(existing, { key: '0b03a2', direction: 'below', price: 500 })).toBe(false);
    expect(hasDuplicateQuoteAlert(existing, { key: '0b03a2', direction: 'above', price: 501 })).toBe(false);
    expect(newQuoteAlarmDraft(entry)).toEqual({
      key: '0b03a2',
      name: 'Glob of Ectoplasm',
      direction: 'above',
      price: '',
      actions: { desktop: true, sound: true, discord: false },
    });
  });

  it('tracks quote-alert hits newest first, capped at 20, and decides the sound flag', () => {
    const hit = (id: string, sound: boolean): TradeQuoteAlertEvent => ({
      alert: {
        id,
        key: '0b03a2',
        name: 'Glob of Ectoplasm',
        enabled: true,
        direction: 'above',
        price: 500,
        actions: { desktop: true, sound, discord: false },
        createdAt: '2026-12-28T12:00:00.000Z',
      },
      entry: {
        key: '0b03a2',
        name: 'Glob of Ectoplasm',
        group: 'material',
        buy: 480,
        sell: 510,
        updatedAt: 1_800_000_000_000,
      },
      price: 510,
      at: '2026-12-28T12:01:00.000Z',
    });
    let list: TradeQuoteAlertEvent[] = [];
    for (let i = 0; i < 25; i++) list = pushQuoteAlertHit(list, hit(`qa-${i}`, i % 2 === 0));
    expect(MAX_QUOTE_ALERT_HITS).toBe(20);
    expect(list).toHaveLength(20);
    expect(list[0].alert.id).toBe('qa-24');
    expect(list[19].alert.id).toBe('qa-5');
    expect(shouldPlayQuoteAlertSound(hit('a', true), true)).toBe(true);
    expect(shouldPlayQuoteAlertSound(hit('a', true), false)).toBe(false);
    expect(shouldPlayQuoteAlertSound(hit('a', true), undefined)).toBe(false);
    expect(shouldPlayQuoteAlertSound(hit('a', false), true)).toBe(false);

    // Store slice: receiveQuoteAlert prepends, caps at 20 and keeps the newest hit first.
    useAppStore.setState({ quoteAlertHits: [] });
    for (let i = 0; i < 22; i++) useAppStore.getState().receiveQuoteAlert(hit(`qa-${i}`, true));
    expect(useAppStore.getState().quoteAlertHits).toHaveLength(20);
    expect(useAppStore.getState().quoteAlertHits[0].alert.id).toBe('qa-21');
  });

  it('builds item-name suggestions from catalogue, quotes and watchlist (deduped, case-insensitive)', () => {
    const names = patternSuggestions(
      [{ key: 'custom-key', name: 'Glob of Ectoplasm' }, { key: 'x', name: '  ' }, { key: 'y', name: 'Ecto Custom Item' }],
      ['0b03a2', 'missing-key'],
    );
    expect(names).toContain('Glob of Ectoplasm');
    expect(names).toContain('Ecto Custom Item');
    expect(names).toContain('Obsidian Shard');
    expect(names).toContain('Feather');
    expect(names.filter((n) => n.toLowerCase() === 'glob of ectoplasm')).toHaveLength(1);
    expect(names).toEqual(names.slice().sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
    // Catalogue-only fallback still yields items when no quotes/watchlist are available.
    expect(patternSuggestions(null, undefined).length).toBeGreaterThan(50);
  });

  it('picks the first matching message as a capped preview sample', () => {
    const msgs = [
      { id: 'm1', channel: 'kamadan', sender: 'Seller', message: 'WTS Chaos Axe 15k', timestamp: 3 },
      { id: 'm2', channel: 'kamadan', sender: 'Buyer', message: 'WTB Ectos 5k each', timestamp: 2 },
    ] as unknown as Parameters<typeof firstMatchingMessage>[0];
    expect(firstMatchingMessage(msgs, (m) => /ecto/i.test(m.message))).toBe('Buyer: WTB Ectos 5k each');
    expect(firstMatchingMessage(msgs, () => false)).toBeNull();
    expect(firstMatchingMessage(null, () => true)).toBeNull();
    const long = firstMatchingMessage(msgs, (m) => m.id === 'm1', 10);
    expect(long).toHaveLength(10);
    expect(long?.endsWith('…')).toBe(true);
  });
});

/* ───────────────────────────── trade:quoteAlert in-app toast ───────────────────────────── */

describe('trade:quoteAlert toast', () => {
  const makeHit = (over: {
    alertName?: string;
    entryName?: string;
    direction?: 'above' | 'below';
    threshold?: number;
    price?: number;
    actions?: { desktop: boolean; sound: boolean; discord: boolean };
  } = {}): TradeQuoteAlertEvent => ({
    alert: {
      id: 'qa-1',
      key: '0b03a2',
      name: over.alertName ?? 'Glob of Ectoplasm',
      enabled: true,
      direction: over.direction ?? 'above',
      price: over.threshold ?? 5000,
      actions: over.actions ?? { desktop: true, sound: true, discord: false },
      createdAt: '2026-12-28T12:00:00.000Z',
    },
    entry: {
      key: '0b03a2',
      name: over.entryName ?? 'Glob of Ectoplasm',
      group: 'material',
      buy: 4800,
      sell: over.price ?? 5100,
      updatedAt: 1_800_000_000_000,
    },
    price: over.price ?? 5100,
    at: '2026-12-28T12:01:00.000Z',
  });

  it('formats the German toast: "Preisalarm: {item}" and "{price} g · ab {threshold} g"', () => {
    const toast = quoteAlertToast(makeHit(), tDe, 'de');
    expect(toast).toEqual({ kind: 'info', title: 'Preisalarm: Glob of Ectoplasm', message: '5.100 g · ab 5.000 g' });
    // Below-direction wording.
    const below = quoteAlertToast(makeHit({ direction: 'below', threshold: 50, price: 45 }), tDe, 'de');
    expect(below.message).toBe('45 g · unter 50 g');
  });

  it('formats the English toast, falls back to the entry name / key and keeps locale number formatting', () => {
    const toast = quoteAlertToast(
      makeHit({ alertName: '', entryName: 'Obsidian Shard', direction: 'below', threshold: 50, price: 45.5 }),
      tEn,
      'en',
    );
    expect(toast).toEqual({ kind: 'info', title: 'Price alert: Obsidian Shard', message: '45.5 g · below 50 g' });

    const byKey = quoteAlertToast(makeHit({ alertName: '   ', entryName: '' }), tEn, 'en');
    expect(byKey.title).toBe('Price alert: 0b03a2');
    expect(byKey.message).toBe('5,100 g · at or above 5,000 g');
  });

  it('always produces a toast, independent of the alert sound/desktop actions; chime only when enabled', () => {
    const silent = makeHit({ actions: { desktop: false, sound: false, discord: false } });
    const effects = quoteAlertEventEffects(silent, { t: tDe, locale: 'de', notificationsSound: true });
    expect(effects.toast.title).toBe('Preisalarm: Glob of Ectoplasm');
    expect(effects.toast.message).toBe('5.100 g · ab 5.000 g');
    expect(effects.playSound).toBe(false);

    const loud = makeHit({ actions: { desktop: false, sound: true, discord: false } });
    expect(quoteAlertEventEffects(loud, { t: tDe, locale: 'de', notificationsSound: true }).playSound).toBe(true);
    expect(quoteAlertEventEffects(loud, { t: tDe, locale: 'de', notificationsSound: false }).playSound).toBe(false);
    expect(quoteAlertEventEffects(loud, { t: tDe, locale: 'de', notificationsSound: true }).toast.title).toBe('Preisalarm: Glob of Ectoplasm');
  });

  it('reaches the store toast list and recent hits when the event handler runs', () => {
    useAppStore.setState({ toasts: [], quoteAlertHits: [] });
    const hit = makeHit({ actions: { desktop: false, sound: false, discord: false } });
    // Mirrors the App.tsx trade:quoteAlert listener: receive hit + push localized toast.
    const effects = quoteAlertEventEffects(hit, { t: tDe, locale: 'de', notificationsSound: true });
    const state = useAppStore.getState();
    state.receiveQuoteAlert(hit);
    state.pushToast(effects.toast);

    const toasts = useAppStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({ kind: 'info', title: 'Preisalarm: Glob of Ectoplasm', message: '5.100 g · ab 5.000 g' });
    expect(useAppStore.getState().quoteAlertHits).toHaveLength(1);
    expect(useAppStore.getState().quoteAlertHits[0].price).toBe(5100);
  });
});
