import { describe, expect, it } from 'vitest';
import {
  EVENT_DEFINITIONS,
  computeEvents,
  getEventNotificationCandidates,
  getEventWindow,
  pruneEventLedger,
} from '@shared/domain/events';

const at = (iso: string): Date => new Date(iso);

describe('events – definitions', () => {
  it('contains the 14 stable event ids in calendar order', () => {
    expect(EVENT_DEFINITIONS).toHaveLength(14);
    expect(EVENT_DEFINITIONS.map((e) => e.id)).toEqual([
      'wintersday-january',
      'canthan-new-year',
      'lucky-treats-week',
      'april-fools',
      'sweet-treats-week',
      'anniversary',
      'dragon-festival',
      'wintersday-july',
      'wayfarers-reverie',
      'pirate-week',
      'breast-cancer-awareness',
      'halloween',
      'special-treats-week',
      'wintersday-december',
    ]);
  });

  it('has unique ids, non-empty text and valid 19:00 UTC windows', () => {
    expect(new Set(EVENT_DEFINITIONS.map((e) => e.id)).size).toBe(14);
    for (const def of EVENT_DEFINITIONS) {
      expect(def.title.length).toBeGreaterThan(0);
      expect(def.description.length).toBeGreaterThan(20);
      expect(def.wikiUrl.startsWith('https://wiki.guildwars.com/wiki/')).toBe(true);
      const win = getEventWindow(def, 2026);
      expect(new Date(win.startMs).getUTCHours()).toBe(19);
      expect(new Date(win.startMs).getUTCMinutes()).toBe(0);
      expect(new Date(win.endMs).getUTCHours()).toBe(19);
      expect(win.endMs).toBeGreaterThan(win.startMs);
    }
  });
});

describe('events – 2026-12-24 Wintersday case', () => {
  const now = at('2026-12-24T12:00:00.000Z');
  const events = computeEvents(now);

  it('returns all 14 events with Wintersday (December) active first', () => {
    expect(events).toHaveLength(14);
    const first = events[0];
    expect(first.id).toBe('wintersday-december');
    expect(first.active).toBe(true);
    expect(first.start).toBe('2026-12-19T19:00:00.000Z');
    expect(first.end).toBe('2026-12-31T19:00:00.000Z');
    expect(first.endsInSeconds).toBe(630000); // 7 days 7 hours
    expect(first.startsInSeconds).toBeNull();
  });

  it('rolls Wintersday (January) over to 2027 as the next upcoming event', () => {
    expect(events[1].id).toBe('wintersday-january');
    expect(events[1].active).toBe(false);
    expect(events[1].start).toBe('2027-01-01T19:00:00.000Z');
    expect(events[1].end).toBe('2027-01-02T19:00:00.000Z');
    expect(events[1].startsInSeconds).toBe(716400); // 8 days 7 hours
    expect(events[1].endsInSeconds).toBeNull();
    expect(events[1].title).toBe('Wintersday');
    expect(events[1].description).toBe(EVENT_DEFINITIONS[0].description);
  });

  it('sorts active first and upcoming ascending by start', () => {
    const active = events.filter((e) => e.active);
    expect(active).toHaveLength(1);
    const upcoming = events.slice(active.length);
    expect(upcoming.every((e) => !e.active)).toBe(true);
    for (let i = 1; i < upcoming.length; i++) {
      expect(Date.parse(upcoming[i].start)).toBeGreaterThanOrEqual(Date.parse(upcoming[i - 1].start));
    }
    expect(upcoming[1].id).toBe('canthan-new-year');
    expect(upcoming[1].start).toBe('2027-01-31T19:00:00.000Z');
    expect(events[events.length - 2].id).toBe('halloween');
    expect(events[events.length - 1].id).toBe('special-treats-week');
    expect(events[events.length - 1].start).toBe('2027-11-21T19:00:00.000Z');
  });
});

describe('events – boundaries and rollover', () => {
  it('activates exactly at 19:00:00 UTC on the start day', () => {
    const before = computeEvents(at('2026-12-19T18:59:59.000Z'));
    const dec = before.find((e) => e.id === 'wintersday-december');
    expect(dec?.active).toBe(false);
    expect(dec?.start).toBe('2026-12-19T19:00:00.000Z');
    expect(dec?.startsInSeconds).toBe(1);

    const exact = computeEvents(at('2026-12-19T19:00:00.000Z'));
    const active = exact.find((e) => e.id === 'wintersday-december');
    expect(active?.active).toBe(true);
    expect(active?.endsInSeconds).toBe(12 * 24 * 3600);
    expect(exact[0].id).toBe('wintersday-december');
  });

  it('keeps the event active at the exact end instant and allows zero active events afterwards', () => {
    const atEnd = computeEvents(at('2026-12-31T19:00:00.000Z'));
    expect(atEnd.find((e) => e.id === 'wintersday-december')?.active).toBe(true);
    expect(atEnd.find((e) => e.id === 'wintersday-december')?.endsInSeconds).toBe(0);

    const gap = computeEvents(at('2026-12-31T19:00:01.000Z'));
    expect(gap.filter((e) => e.active)).toHaveLength(0);
    expect(gap).toHaveLength(14);
    expect(gap[0].id).toBe('wintersday-january');
    expect(gap[0].active).toBe(false);
    expect(gap[0].start).toBe('2027-01-01T19:00:00.000Z');
    expect(gap[0].startsInSeconds).toBe(86399);
    // wintersday-december rolls over to 2027
    const dec = gap.find((e) => e.id === 'wintersday-december');
    expect(dec?.start).toBe('2027-12-19T19:00:00.000Z');
    expect(dec?.active).toBe(false);
    // upcoming sorted: wintersday-january first, canthan-new-year next
    expect(gap[1].id).toBe('canthan-new-year');
  });

  it('handles the January edition around New Year', () => {
    const events = computeEvents(at('2026-01-01T20:00:00.000Z'));
    const active = events[0];
    expect(active.id).toBe('wintersday-january');
    expect(active.active).toBe(true);
    expect(active.start).toBe('2026-01-01T19:00:00.000Z');
    expect(active.endsInSeconds).toBe(23 * 3600); // until Jan 2 19:00 UTC
    const dec = events.find((e) => e.id === 'wintersday-december');
    expect(dec?.start).toBe('2026-12-19T19:00:00.000Z');
    expect(dec?.active).toBe(false);
    expect(Date.parse(dec?.start ?? '')).toBeGreaterThan(Date.parse(events[0].start));
  });

  it('handles single-day events (April Fools) with 24h windows', () => {
    const before = computeEvents(at('2026-03-31T20:00:00.000Z'));
    const aprilBefore = before.find((e) => e.id === 'april-fools');
    expect(aprilBefore?.active).toBe(false);
    expect(aprilBefore?.start).toBe('2026-04-01T19:00:00.000Z');
    expect(aprilBefore?.startsInSeconds).toBe(23 * 3600);

    const during = computeEvents(at('2026-04-01T20:00:00.000Z'));
    const april = during.find((e) => e.id === 'april-fools');
    expect(april?.active).toBe(true);
    expect(april?.endsInSeconds).toBe(23 * 3600);
    expect(during[0].id).toBe('april-fools');
    expect(april?.description.startsWith('*CLASSIFIED INFORMATION*')).toBe(true);
  });

  it('supports multiple simultaneously active events ordered by soonest end', () => {
    // Halloween (Oct 18 – Nov 2) and Breast Cancer Awareness (Oct 1 – Nov 2) overlap.
    const events = computeEvents(at('2026-10-20T12:00:00.000Z'));
    const active = events.filter((e) => e.active);
    expect(active.map((e) => e.id).sort()).toEqual(['breast-cancer-awareness', 'halloween']);
    expect(active.every((e) => e.end === '2026-11-02T19:00:00.000Z')).toBe(true);
    expect(events.slice(0, 2).every((e) => e.active)).toBe(true);
    // tie on end → earlier start first
    expect(active[0].id).toBe('breast-cancer-awareness');
    const next = events[2];
    expect(next.active).toBe(false);
    expect(next.start).toBe('2026-11-21T19:00:00.000Z');
  });

  it('uses UTC for the year, not local time', () => {
    // 2026-12-31T23:30:00Z is still 2026 in UTC → wintersday-december ended at 19:00 UTC.
    const events = computeEvents(at('2026-12-31T23:30:00.000Z'));
    expect(events.filter((e) => e.active)).toHaveLength(0);
    expect(events[0].start).toBe('2027-01-01T19:00:00.000Z');
  });
});

describe('events – notification candidates & ledger pruning', () => {
  it('selects events within the lead window or already active', () => {
    const now = at('2026-12-24T12:00:00.000Z');
    const events = computeEvents(now);
    // 15 minutes lead: wintersday-january starts in 8 days → not a candidate; december is active → candidate.
    const candidates = getEventNotificationCandidates(events, now, 15);
    expect(candidates.map((c) => c.key)).toEqual(['wintersday-december:2026-12-19T19:00:00.000Z']);
    expect(candidates[0].started).toBe(true);
    expect(candidates[0].minutesUntilStart).toBe(0);

    // A huge lead includes the upcoming January event too.
    const withUpcoming = getEventNotificationCandidates(events, now, 20000);
    const keys = withUpcoming.map((c) => c.key);
    expect(keys).toContain('wintersday-january:2027-01-01T19:00:00.000Z');
    const jan = withUpcoming.find((c) => c.event.id === 'wintersday-january');
    expect(jan?.started).toBe(false);
    expect(jan?.minutesUntilStart).toBe(8 * 24 * 60 + 7 * 60);
  });

  it('fires exactly when entering the lead window', () => {
    const start = Date.parse('2026-12-19T19:00:00.000Z');
    const lead = 15;
    const beforeNow = new Date(start - lead * 60_000 - 1);
    expect(getEventNotificationCandidates(computeEvents(beforeNow), beforeNow, lead)).toHaveLength(0);

    const insideNow = new Date(start - lead * 60_000);
    const inside = getEventNotificationCandidates(computeEvents(insideNow), insideNow, lead);
    const dec = inside.find((c) => c.key === 'wintersday-december:2026-12-19T19:00:00.000Z');
    expect(dec).toBeDefined();
    expect(dec?.started).toBe(false);
    expect(dec?.minutesUntilStart).toBe(15);

    // One second before the start it is still upcoming; at the start instant it counts as started.
    const almostNow = new Date(start - 1000);
    const almost = getEventNotificationCandidates(computeEvents(almostNow), almostNow, lead);
    expect(almost.find((c) => c.event.id === 'wintersday-december')?.started).toBe(false);
    const atStart = new Date(start);
    const started = getEventNotificationCandidates(computeEvents(atStart), atStart, lead);
    expect(started.find((c) => c.event.id === 'wintersday-december')?.started).toBe(true);
  });
  it('prunes ledger entries older than 14 days and keeps recent/unknown keys', () => {
    const now = at('2026-12-24T12:00:00.000Z');
    const ledger = {
      'wintersday-december:2026-12-19T19:00:00.000Z': '2026-12-19T18:45:00.000Z',
      'halloween:2026-10-18T19:00:00.000Z': '2026-10-18T18:45:00.000Z',
      'anniversary:2026-04-22T19:00:00.000Z': '2026-04-22T18:45:00.000Z',
      'canthan-new-year:2027-01-31T19:00:00.000Z': '2026-12-24T12:00:00.000Z',
      'weird-key': 'x',
    };
    const pruned = pruneEventLedger(ledger, now);
    expect(Object.keys(pruned).sort()).toEqual(
      ['canthan-new-year:2027-01-31T19:00:00.000Z', 'weird-key', 'wintersday-december:2026-12-19T19:00:00.000Z'].sort(),
    );
  });
});
