import { describe, expect, it } from 'vitest';
import type { BuildCatalog, PlaySession, TradeMessage, TradeState } from '@shared/contracts';
import { de } from '@renderer/i18n/de';
import { en } from '@renderer/i18n/en';
import { translate } from '@renderer/i18n';
import { formatBytes, formatClock, formatDuration, formatPlaytime, formatRelativeTime } from '@renderer/lib/format';
import { decodeBuild, encodeBuild, formatGold, usedPoints } from '@renderer/lib/domain';
import { computeActivity, computePlaytimeStats } from '@renderer/lib/stats';
import { EVENT_IDS, eventDescription, eventTitle } from '@renderer/lib/events';
import { computeEvents } from '@shared/domain/events';
import { MAX_FEED, useAppStore } from '@renderer/store';

const msg = (id: string, timestamp: number, channel: TradeMessage['channel'] = 'kamadan'): TradeMessage => ({
  id,
  channel,
  sender: 'Tester',
  message: 'WTS Chaos Axe 15k',
  timestamp,
});

const emptyTrade = (messages: TradeMessage[]): TradeState => ({
  status: {
    channels: {
      kamadan: { channel: 'kamadan', state: 'connected', lastMessageAt: null, connectedAt: null, error: null },
      ascalon: { channel: 'ascalon', state: 'connected', lastMessageAt: null, connectedAt: null, error: null },
    },
    updatedAt: new Date(0).toISOString(),
  },
  messages,
  quotes: { updatedAt: new Date(0).toISOString(), entries: [], source: 'none', error: null },
  alertHits: [],
  historyCount: messages.length,
});

describe('i18n dictionaries', () => {
  it('de and en have the same keys with non-empty values', () => {
    const deKeys = Object.keys(de).sort();
    const enKeys = Object.keys(en).sort();
    expect(enKeys).toEqual(deKeys);
    for (const key of deKeys) {
      expect((de as Record<string, string>)[key].length).toBeGreaterThan(0);
      expect((en as Record<string, string>)[key].length).toBeGreaterThan(0);
    }
  });

  it('placeholders match between de and en', () => {
    const placeholders = (s: string) => Array.from(s.matchAll(/\{(\w+)\}/g), (m) => m[1]).sort();
    for (const key of Object.keys(de) as (keyof typeof de)[]) {
      expect(placeholders(en[key])).toEqual(placeholders(de[key]));
    }
  });

  it('translate interpolates variables and switches locale', () => {
    expect(translate('de', 'notif.unreadCount', { count: 3 })).toBe('3 ungelesen');
    expect(translate('en', 'notif.unreadCount', { count: 3 })).toBe('3 unread');
    expect(translate('en', 'nav.dashboard')).toBe('Overview');
  });

  it('localizes all 14 seasonal events to German (and never falls back to backend English)', () => {
    expect(EVENT_IDS).toHaveLength(14);
    // 2026-12-24 (Wintersday December active) and 2026-12-31 20:00 UTC (zero active events, rollover to 2027)
    for (const iso of ['2026-12-24T12:00:00Z', '2026-12-31T20:00:00Z', '2026-06-15T12:00:00Z']) {
      const events = computeEvents(new Date(iso));
      for (const ev of events) {
        const deTitle = eventTitle(ev.id, ev.title, 'de');
        const deDesc = eventDescription(ev.id, ev.description, 'de');
        expect(deDesc).not.toBe(ev.description);
        expect(deDesc).not.toBe(`event.${ev.id}.desc`);
        expect(deDesc).not.toMatch(/^event\./);
        expect(deDesc.length).toBeGreaterThan(40);
        expect(deTitle).not.toBe(`event.${ev.id}.title`);
        // English keeps the backend text verbatim.
        expect(eventDescription(ev.id, ev.description, 'en')).toBe(ev.description);
        expect(eventTitle(ev.id, ev.title, 'en')).toBe(ev.title);
      }
    }
  });
});

describe('format helpers', () => {
  it('formats durations compactly', () => {
    expect(formatDuration(0, 'de')).toBe('< 1 Min.');
    expect(formatDuration(59, 'de')).toBe('< 1 Min.');
    expect(formatDuration(60, 'de')).toBe('1 Min.');
    expect(formatDuration(5400, 'de')).toBe('1 Std. 30 Min.');
    expect(formatDuration(5400, 'en')).toBe('1 hr 30 min');
    expect(formatDuration(90000, 'de')).toBe('1 Tag 1 Std.');
    expect(formatDuration(2 * 86400, 'en')).toBe('2 days');
    expect(formatPlaytime(0, 'de')).toBe('0 Min.');
    expect(formatPlaytime(0, 'en')).toBe('0 min');
  });

  it('formats clocks and bytes', () => {
    expect(formatClock(0)).toBe('00:00:00');
    expect(formatClock(3725)).toBe('01:02:05');
    expect(formatClock(360000)).toBe('100:00:00');
    expect(formatBytes(1536, 'en')).toBe('1.5 KB');
    expect(formatBytes(null, 'de')).toBe('–');
  });

  it('formats relative times', () => {
    const now = Date.UTC(2026, 11, 24, 12, 0, 0);
    expect(formatRelativeTime(now - 20_000, 'de', now)).toBe('gerade eben');
    expect(formatRelativeTime(now - 180_000, 'de', now)).toBe('vor 3 Min.');
    expect(formatRelativeTime(now - 7_200_000, 'de', now)).toBe('vor 2 Std.');
    expect(formatRelativeTime(now + 300_000, 'de', now)).toBe('in 5 Min.');
    expect(formatRelativeTime(now - 180_000, 'en', now)).toBe('3 min ago');
  });
});

describe('shared domain wrappers', () => {
  it('decodes and round-trips a known template', () => {
    const decoded = decodeBuild('OwFj0xfzITOMMMHMie4O0kxZ6PA');
    expect(decoded).not.toBeNull();
    expect(decoded!.primary).toBeGreaterThanOrEqual(1);
    expect(decoded!.primary).toBeLessThanOrEqual(10);
    expect(decoded!.skills).toHaveLength(8);
    expect(usedPoints(decoded!.attributes)).toBeLessThanOrEqual(200);
    const reencoded = encodeBuild(decoded!);
    expect(decodeBuild(reencoded)).toEqual(decoded);
  });

  it('rejects invalid templates', () => {
    expect(decodeBuild('')).toBeNull();
    expect(decodeBuild('not-a-template!!')).toBeNull();
  });

  it('formats gold with the locked rule', () => {
    expect(formatGold(600)).toBe('600g');
    expect(formatGold(1000)).toBe('1k');
    expect(formatGold(5250)).toBe('5.25k');
  });
});

describe('playtime stats', () => {
  const now = new Date(2026, 11, 24, 15, 0, 0);
  const session = (id: string, daysAgo: number, minutes: number): PlaySession => {
    const end = new Date(now.getTime() - daysAgo * 86400000);
    const start = new Date(end.getTime() - minutes * 60000);
    return {
      id,
      startedAt: start.toISOString(),
      endedAt: end.toISOString(),
      durationSeconds: minutes * 60,
      reason: 'normal',
      exitCode: 0,
      characterName: 'Tester',
    };
  };
  const sessions = [session('a', 0, 30), session('b', 2, 60), session('c', 8, 45)];

  it('buckets sessions into the 14-day activity window', () => {
    const days = computeActivity(sessions, 14, now);
    expect(days).toHaveLength(14);
    expect(days[13].isToday).toBe(true);
    expect(days[13].seconds).toBe(1800);
    expect(days[11].seconds).toBe(3600);
    expect(days[5].seconds).toBe(2700);
    expect(days.reduce((s, d) => s + d.seconds, 0)).toBe(8100);
  });

  it('computes totals and the 7-day window', () => {
    const stats = computePlaytimeStats(sessions, now);
    expect(stats.totalSessions).toBe(3);
    expect(stats.totalSeconds).toBe(8100);
    expect(stats.last7Seconds).toBe(5400);
    expect(stats.avgSessionSeconds).toBe(2700);
    expect(stats.lastSession?.id).toBe('a');
  });
});

describe('store reducers', () => {
  it('keeps trade messages sorted newest-first, deduped, and capped', () => {
    const st = () => useAppStore.getState();
    useAppStore.setState({ trade: emptyTrade([msg('a', 100), msg('b', 300)]), tradePaused: false, tradeBuffer: [] });
    st().receiveTradeMessage(msg('c', 200));
    expect(st().trade!.messages.map((m) => m.id)).toEqual(['b', 'c', 'a']);
    st().receiveTradeMessage(msg('c', 200));
    expect(st().trade!.messages).toHaveLength(3);
    for (let i = 0; i < MAX_FEED + 25; i++) st().receiveTradeMessage(msg(`x${i}`, 1000 + i));
    expect(st().trade!.messages).toHaveLength(MAX_FEED);
    expect(st().trade!.messages[0].id).toBe(`x${MAX_FEED + 24}`);
    expect(st().trade!.messages[0].timestamp).toBeGreaterThanOrEqual(st().trade!.messages[1].timestamp);
  });

  it('buffers incoming messages while the feed is paused and flushes on resume', () => {
    const st = () => useAppStore.getState();
    useAppStore.setState({ trade: emptyTrade([msg('a', 100)]), tradePaused: false, tradeBuffer: [] });
    st().setTradePaused(true);
    st().receiveTradeMessage(msg('p1', 500));
    st().receiveTradeMessage(msg('p2', 400));
    st().receiveTradeMessage(msg('p2', 400));
    expect(st().trade!.messages.map((m) => m.id)).toEqual(['a']);
    expect(st().tradeBuffer.map((m) => m.id)).toEqual(['p1', 'p2']);
    st().setTradePaused(false);
    expect(st().trade!.messages.map((m) => m.id)).toEqual(['p1', 'p2', 'a']);
    expect(st().tradeBuffer).toHaveLength(0);
  });

  it('removes retracted messages and keeps the cached build catalog', () => {
    const st = () => useAppStore.getState();
    useAppStore.setState({ trade: emptyTrade([msg('a', 100), msg('b', 100, 'ascalon'), msg('c', 200)]) });
    st().removeTradeMessage('kamadan', 100);
    expect(st().trade!.messages.map((m) => m.id)).toEqual(['b', 'c']);

    const catalog = { source: 'test', professions: [], attributes: [], skills: [{ id: 1 }] } as unknown as BuildCatalog;
    useAppStore.setState({ builds: { builds: [], catalog, maxPoints: 200 } });
    st().setBuilds({ builds: [], catalog: [] as unknown as BuildCatalog, maxPoints: 200 });
    expect(st().builds!.catalog).toBe(catalog);
  });
});
