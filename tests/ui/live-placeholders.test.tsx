// @vitest-environment jsdom
/**
 * v1.0.0 placeholders & ping:
 * - unnamed bridge entities render "(Name nicht lesbar)" / "(name unreadable)" with #id as secondary info
 *   (Nearby list + event-feed descriptions)
 * - unnamed inventory items are kept (name: null) and rendered with the placeholder + quantity
 * - MetricsCard shows a neutral "n/v" (EN "n/a") with "Nicht verfügbar" and an explanatory tooltip
 *   when pingMs is null/non-finite instead of a misleading dash
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { AppConfig, BootstrapPayload, BridgeEntity, BridgeEvent, BridgeSnapshot, BridgeStatus } from '@shared/contracts';
import { translate } from '@renderer/i18n';
import { createEmptyBridgeSnapshot } from '@renderer/lib/live';
import { useAppStore } from '@renderer/store';
import { EventsFeedCard, MetricsCard, NearbyCard } from '@renderer/components/LiveBridgeCards';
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

function entity(over: Partial<BridgeEntity> & Pick<BridgeEntity, 'id'>): BridgeEntity {
  return {
    type: 'enemy',
    name: null,
    primary: null,
    secondary: null,
    level: null,
    hp: null,
    maxHp: null,
    x: 0,
    y: 0,
    distance: 100,
    alive: true,
    effects: [],
    ...over,
  };
}

function setLocale(locale: 'de' | 'en') {
  useAppStore.setState({ config: { locale } as AppConfig });
}

afterEach(() => {
  cleanup();
  useAppStore.setState({ config: null });
});

describe('unnamed entity placeholders', () => {
  it('NearbyCard renders the placeholder plus #id for unnamed entities and keeps real names plain', () => {
    setLocale('de');
    const data = {
      targetId: 15,
      entities: [
        entity({ id: 15, name: null, level: 18, maxHp: 480, hp: 355, distance: 410 }),
        entity({ id: 16, name: '   ', distance: 500 }),
        entity({ id: 6, name: 'Kournan Taskmaster', type: 'enemy', distance: 336 }),
      ],
      totalCount: 3,
      range: 1500,
      updatedAt: '2026-12-28T12:00:00.000Z',
    };
    const { container } = render(<NearbyCard snap={snap({ entities: data })} targetCapable />);

    const rows = Array.from(container.querySelectorAll('.nearby-row'));
    expect(rows).toHaveLength(3);

    // Rows are distance-sorted: named (336) first, unnamed #15 (410), blank-name #16 (500).
    const named = rows[0];
    expect(named.querySelector('.nearby-name')?.textContent).toBe('Kournan Taskmaster');
    expect(named.querySelector('.nearby-id')).toBeNull();
    expect(named.querySelector('.nearby-name')?.classList.contains('is-placeholder')).toBe(false);

    const first = rows[1];
    expect(first.textContent).toContain(tDe('live.nearby.target'));
    expect(first.querySelector('.nearby-name')?.textContent).toBe(tDe('live.nameUnreadable'));
    expect(first.querySelector('.nearby-name')?.textContent).toBe('(Name nicht lesbar)');
    expect(first.querySelector('.nearby-id')?.textContent).toBe('#15');
    expect(first.querySelector('.nearby-name')?.classList.contains('is-placeholder')).toBe(true);
    expect(first.querySelector('.nearby-hp-bar')?.getAttribute('aria-label')).toBe(tDe('live.nearby.hpAria', { name: '(Name nicht lesbar)' }));

    const blank = rows[2];
    expect(blank.querySelector('.nearby-name')?.textContent).toBe('(Name nicht lesbar)');
    expect(blank.querySelector('.nearby-id')?.textContent).toBe('#16');
  });

  it('NearbyCard uses the English placeholder when the locale is en', () => {
    setLocale('en');
    const data = { targetId: null, entities: [entity({ id: 15, name: null })], totalCount: 1, range: 1500, updatedAt: '2026-12-28T12:00:00.000Z' };
    const { container } = render(<NearbyCard snap={snap({ entities: data })} targetCapable />);
    expect(container.querySelector('.nearby-name')?.textContent).toBe('(name unreadable)');
    expect(container.querySelector('.nearby-id')?.textContent).toBe('#15');
    expect(tEn('live.nameUnreadable')).toBe('(name unreadable)');
  });

  it('EventsFeedCard localizes target-changed events for unnamed entities and falls back to #id for unknown ids', () => {
    setLocale('de');
    const base = 1_700_000_000_000;
    const events: BridgeEvent[] = [
      { seq: 1, type: 'target_changed', timestampMs: base + 2000, data: { targetId: 15 } },
      { seq: 2, type: 'target_changed', timestampMs: base + 1000, data: { targetId: 99 } },
      { seq: 3, type: 'skill_used', timestampMs: base, data: { skillId: 190, targetId: 15 } },
    ];
    const bridgeSnap = snap({
      entities: { targetId: 15, entities: [entity({ id: 15, name: null })], totalCount: 1, range: 1500, updatedAt: '2026-12-28T12:00:00.000Z' },
      events,
    });
    const { container } = render(<EventsFeedCard snap={bridgeSnap} />);
    const texts = Array.from(container.querySelectorAll('.event-feed-text')).map((el) => el.textContent);
    // Newest first: seq 1, seq 2, seq 3.
    expect(texts[0]).toBe(`Ziel gewechselt: ${tDe('live.nameUnreadable')}`);
    expect(texts[0]).toBe('Ziel gewechselt: (Name nicht lesbar)');
    expect(texts[1]).toBe('Ziel gewechselt: #99');
    expect(texts[2]).toBe(`#190 auf ${tDe('live.nameUnreadable')} gewirkt`);
  });
});

describe('MetricsCard ping n/v', () => {
  it('shows neutral n/v, "Nicht verfügbar" and an explanatory tooltip when pingMs is null', () => {
    setLocale('de');
    const bridgeSnap = snap({ metrics: { pingMs: null, gameThreadHz: 60, uptimeSeconds: 3661, updatedAt: '2026-12-28T12:00:00.000Z' } });
    const { container } = render(<MetricsCard snap={bridgeSnap} />);
    const tile = container.querySelector('.metric-tile')!;
    expect(tile.classList.contains('is-na')).toBe(true);
    expect(tile.classList.contains('is-bad')).toBe(false);
    expect(tile.classList.contains('is-warn')).toBe(false);
    expect(tile.classList.contains('is-good')).toBe(false);
    expect(tile.querySelector('.metric-value')?.textContent).toBe('n/v');
    expect(tile.querySelector('.metric-sub')?.textContent).toBe(tDe('live.metrics.pingNaSub'));
    expect(tile.querySelector('.metric-sub')?.textContent).toBe('Nicht verfügbar');
    const hint = tile.getAttribute('title');
    expect(hint).toBe(tDe('live.metrics.pingNaHint'));
    expect(hint).toMatch(/hookless\/GWToolbox/);
    expect(hint).toMatch(/stabile Anzeige/);
    // No misleading dash for the ping value; the other metric tiles keep working.
    expect(tile.querySelector('.metric-value')?.textContent).not.toBe('–');
    expect(container.querySelectorAll('.metric-tile')).toHaveLength(3);
    expect(container.querySelectorAll('.metric-tile')[1].querySelector('.metric-value')?.textContent).toBe('60,0 Hz');
  });

  it('treats non-finite ping values (NaN/Infinity) like null and uses n/a in English', () => {
    setLocale('en');
    for (const pingMs of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const bridgeSnap = snap({ metrics: { pingMs, gameThreadHz: 60, uptimeSeconds: 10, updatedAt: '2026-12-28T12:00:00.000Z' } });
      const { container, unmount } = render(<MetricsCard snap={bridgeSnap} />);
      const tile = container.querySelector('.metric-tile')!;
      expect(tile.classList.contains('is-na')).toBe(true);
      expect(tile.querySelector('.metric-value')?.textContent).toBe('n/a');
      expect(tile.querySelector('.metric-sub')?.textContent).toBe('Not available');
      expect(tile.getAttribute('title')).toBe(tEn('live.metrics.pingNaHint'));
      unmount();
    }
  });

  it('keeps numeric ping values with their tone classes and no n/v tooltip', () => {
    setLocale('de');
    const bridgeSnap = snap({ metrics: { pingMs: 46.4, gameThreadHz: 60, uptimeSeconds: 10, updatedAt: '2026-12-28T12:00:00.000Z' } });
    const { container } = render(<MetricsCard snap={bridgeSnap} />);
    const tile = container.querySelector('.metric-tile')!;
    expect(tile.classList.contains('is-good')).toBe(true);
    expect(tile.classList.contains('is-na')).toBe(false);
    expect(tile.querySelector('.metric-value')?.textContent).toBe(tDe('live.metrics.pingValue', { value: '46' }));
    expect(tile.querySelector('.metric-sub')?.textContent).toBe(tDe('live.metrics.pingGood'));
    expect(tile.getAttribute('title')).toBeNull();
  });
});

describe('LiveView inventory placeholder rows', () => {
  function bootstrapLive() {
    const bridge = snap({
      inventory: { bagCount: 1, itemCount: 15, bags: [{ type: 'Backpack', itemCount: 15 }] },
      inventoryItems: [
        { name: 'Glob of Ectoplasm', quantity: 12 },
        { name: null, quantity: 3 },
      ],
    });
    const payload = {
      info: { version: '1.0.0' },
      paths: {},
      config: {
        locale: 'de',
        theme: { mode: 'dark', accent: 'gold', density: 'comfortable' },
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
      trade: { quotes: { entries: [], updatedAt: null, source: 'none' } },
      bridge,
      events: { events: [], now: '2026-12-28T12:00:00.000Z' },
      builds: { builds: [], maxPoints: 200 },
      notifications: [],
      updateStatus: {},
    } as unknown as BootstrapPayload;
    useAppStore.setState({ toasts: [], diagnostics: null });
    useAppStore.getState().bootstrap(payload, 'demo');
  }

  it('keeps unnamed items and renders a placeholder row with quantity next to named items', () => {
    bootstrapLive();
    const { container } = render(<LiveView />);
    const rows = Array.from(container.querySelectorAll('.inventory-card .inv-item-row'));
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector('.inv-item-name')?.textContent).toBe('Glob of Ectoplasm');
    expect(rows[0].querySelector('.inv-item-qty')?.textContent).toBe('×12');

    const unnamed = rows[1];
    expect(unnamed.classList.contains('is-unnamed')).toBe(true);
    expect(unnamed.querySelector('.inv-item-name')?.textContent).toBe('(Name nicht lesbar)');
    expect(unnamed.querySelector('.inv-item-name')?.classList.contains('is-placeholder')).toBe(true);
    expect(unnamed.querySelector('.inv-item-qty')?.textContent).toBe('×3');
    expect(unnamed.getAttribute('title')).toBe(tDe('live.inventory.itemTitle', { name: '(Name nicht lesbar)', count: 3 }));
  });
});
