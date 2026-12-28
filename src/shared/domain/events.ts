/**
 * Guild Wars seasonal event calendar (shared, pure).
 *
 * Our own calendar of the recurring in-game festivals. Every window opens and closes at
 * 19:00 UTC (12:00 UTC-7) on the given month/day; the names and dates follow the published
 * game schedule, and the descriptions are written for display in this app.
 */
import type { GameEventInfo } from '../contracts';

export interface EventDefinition {
  id: string;
  title: string;
  description: string;
  wikiUrl: string;
  /** [month 1-12, day] inclusive start at 19:00 UTC. */
  from: [number, number];
  /** [month 1-12, day] end at 19:00 UTC. */
  to: [number, number];
}

export const EVENT_BOUNDARY_HOUR_UTC = 19;

export const EVENT_DEFINITIONS: readonly EventDefinition[] = Object.freeze([
  {
    id: 'wintersday-january',
    title: 'Wintersday',
    description:
      'Towns across Tyria glow with festive decorations. Deliver presents, push back the Grentches and join the seasonal cheer; on January 1 a grand finale runs every three hours.',
    wikiUrl: 'https://wiki.guildwars.com/wiki/Wintersday',
    from: [1, 1],
    to: [1, 2],
  },
  {
    id: 'canthan-new-year',
    title: 'Canthan New Year',
    description:
      'Cantha welcomes the new year with a week of festivities: prepare a feast for the Celestial Animal, watch fireworks, win prizes and visit the Shing Jea Boardwalk.',
    wikiUrl: 'https://wiki.guildwars.com/wiki/Canthan_New_Year',
    from: [1, 31],
    to: [2, 7],
  },
  {
    id: 'lucky-treats-week',
    title: 'Lucky Treats Week',
    description:
      'Shamrock Ale and Four-Leaf Clovers drop across Tyria for one short spring week. Gather as many as you can before the event ends.',
    wikiUrl: 'https://wiki.guildwars.com/wiki/Lucky_Treats_Week',
    from: [3, 14],
    to: [3, 21],
  },
  {
    id: 'april-fools',
    title: "April Fools' Day",
    description:
      '*CLASSIFIED INFORMATION*\nThe realm’s strangest holiday returns. Expect odd sights, silly surprises and a day of harmless mischief across Tyria — enjoy it while it lasts.',
    wikiUrl: 'https://wiki.guildwars.com/wiki/April_Fools%27_Day',
    from: [4, 1],
    to: [4, 2],
  },
  {
    id: 'sweet-treats-week',
    title: 'Sweet Treats Week',
    description:
      'Chocolate Bunnies and Golden Eggs are mixed into regular loot drops across Tyria for one spring week.',
    wikiUrl: 'https://wiki.guildwars.com/wiki/Sweet_Treats_Week',
    from: [4, 10],
    to: [4, 17],
  },
  {
    id: 'anniversary',
    title: 'Guild Wars Anniversary Celebration',
    description:
      'Celebrate another year of Guild Wars with party hats, fireworks and festivities across the realms.',
    wikiUrl: 'https://wiki.guildwars.com/wiki/Anniversary_Celebration',
    from: [4, 22],
    to: [5, 6],
  },
  {
    id: 'dragon-festival',
    title: 'Dragon Festival',
    description:
      'Cantha hosts a summer festival of fireworks and red bean cakes. Collect victory tokens and trade them for festival hats.',
    wikiUrl: 'https://wiki.guildwars.com/wiki/Dragon_Festival',
    from: [6, 27],
    to: [7, 4],
  },
  {
    id: 'wintersday-july',
    title: 'Wintersday In July',
    description:
      'A mid-summer taste of Wintersday: seasonal treats drop again and the Snowball Arena is open for a week.',
    wikiUrl: 'https://wiki.guildwars.com/wiki/Wintersday_in_July',
    from: [7, 24],
    to: [7, 31],
  },
  {
    id: 'wayfarers-reverie',
    title: "Wayfarer's Reverie",
    description:
      'Visit the festival coordinator on each continent and complete travel-themed quests. Proof of your journeys across Tyria earns a special reward.',
    wikiUrl: 'https://wiki.guildwars.com/wiki/Wayfarer%27s_Reverie',
    from: [8, 25],
    to: [9, 1],
  },
  {
    id: 'pirate-week',
    title: 'Pirate Week',
    description:
      'For one week the locals of Lion’s Arch and Kamadan talk like pirates. Join the fun or walk the plank.',
    wikiUrl: 'https://wiki.guildwars.com/wiki/Pirate_Week',
    from: [9, 13],
    to: [9, 20],
  },
  {
    id: 'breast-cancer-awareness',
    title: 'Breast Cancer Awareness Month',
    description:
      'Sadie Salvitas visits Lion’s Arch on October 1 and sells vials of pink dye all month long in support of breast cancer awareness.',
    wikiUrl: 'https://wiki.guildwars.com/wiki/Login_screen_announcements/Archive#Breast_Cancer_Awareness_Month',
    from: [10, 1],
    to: [11, 2],
  },
  {
    id: 'halloween',
    title: 'Halloween',
    description:
      'Mad King Thorn and his Lunatic Court bring two weeks of mischief to Tyria. The fun builds up to October 31, when the Mad King appears every three hours.',
    wikiUrl: 'https://wiki.guildwars.com/wiki/Halloween',
    from: [10, 18],
    to: [11, 2],
  },
  {
    id: 'special-treats-week',
    title: 'Special Treats Week',
    description:
      'Slices of Pumpkin Pie and Hard Apple Cider enter the loot tables across Tyria for a week as Wintersday approaches.',
    wikiUrl: 'https://wiki.guildwars.com/wiki/Special_Treats_Week',
    from: [11, 21],
    to: [11, 28],
  },
  {
    id: 'wintersday-december',
    title: 'Wintersday',
    description:
      'Towns across Tyria glow with festive decorations. Deliver presents, push back the Grentches and join the seasonal cheer; on January 1 a grand finale runs every three hours.',
    wikiUrl: 'https://wiki.guildwars.com/wiki/Wintersday',
    from: [12, 19],
    to: [12, 31],
  },
]);

export interface EventWindow {
  startMs: number;
  endMs: number;
}

/** Window of an event definition for a given calendar year (UTC, 19:00 boundaries). */
export function getEventWindow(def: Pick<EventDefinition, 'from' | 'to'>, year: number): EventWindow {
  return {
    startMs: Date.UTC(year, def.from[0] - 1, def.from[1], EVENT_BOUNDARY_HOUR_UTC, 0, 0, 0),
    endMs: Date.UTC(year, def.to[0] - 1, def.to[1], EVENT_BOUNDARY_HOUR_UTC, 0, 0, 0),
  };
}

/**
 * Compute the 14 seasonal events for `now`: active windows first (ending soonest first), then
 * upcoming occurrences (next start, rolling into next year when this year's window has passed).
 */
export function computeEvents(now: Date = new Date()): GameEventInfo[] {
  const nowMs = Number.isFinite(now.getTime()) ? now.getTime() : Date.now();
  const year = new Date(nowMs).getUTCFullYear();

  interface Entry {
    info: GameEventInfo;
    sortStart: number;
    sortEnd: number;
  }
  const active: Entry[] = [];
  const upcoming: Entry[] = [];

  for (const def of EVENT_DEFINITIONS) {
    // Search a small year range so windows that wrap New Year (if any are ever added) still resolve.
    let activeWindow: { startMs: number; endMs: number } | null = null;
    let nextWindow: { startMs: number; endMs: number } | null = null;
    for (let y = year - 1; y <= year + 2; y++) {
      const win = getEventWindow(def, y);
      if (win.startMs <= nowMs && nowMs <= win.endMs) {
        if (!activeWindow) activeWindow = win;
      } else if (win.startMs > nowMs) {
        if (!nextWindow || win.startMs < nextWindow.startMs) nextWindow = win;
      }
    }

    if (activeWindow) {
      active.push({
        sortStart: activeWindow.startMs,
        sortEnd: activeWindow.endMs,
        info: {
          id: def.id,
          title: def.title,
          description: def.description,
          wikiUrl: def.wikiUrl,
          start: new Date(activeWindow.startMs).toISOString(),
          end: new Date(activeWindow.endMs).toISOString(),
          active: true,
          startsInSeconds: null,
          endsInSeconds: Math.max(0, Math.floor((activeWindow.endMs - nowMs) / 1000)),
        },
      });
    } else if (nextWindow) {
      upcoming.push({
        sortStart: nextWindow.startMs,
        sortEnd: nextWindow.endMs,
        info: {
          id: def.id,
          title: def.title,
          description: def.description,
          wikiUrl: def.wikiUrl,
          start: new Date(nextWindow.startMs).toISOString(),
          end: new Date(nextWindow.endMs).toISOString(),
          active: false,
          startsInSeconds: Math.max(0, Math.ceil((nextWindow.startMs - nowMs) / 1000)),
          endsInSeconds: null,
        },
      });
    }
  }

  active.sort((a, b) => a.sortEnd - b.sortEnd || a.sortStart - b.sortStart);
  upcoming.sort((a, b) => a.sortStart - b.sortStart || a.sortEnd - b.sortEnd);

  return [...active, ...upcoming].map((entry) => entry.info);
}

export interface EventNotificationCandidate {
  /** Stable ledger key `${eventId}:${startISO}`. */
  key: string;
  event: GameEventInfo;
  /** True when the event has already started (within the grace window). */
  started: boolean;
  minutesUntilStart: number;
}

/**
 * Events whose start notification should fire now: the start is at most `notifyMinutesBefore`
 * away (or has already happened while the event is still active) and the occurrence has ended.
 * The caller tracks fired keys in the ledger and only writes it when a notification is created.
 */
export function getEventNotificationCandidates(
  events: readonly GameEventInfo[],
  now: Date,
  notifyMinutesBefore: number,
): EventNotificationCandidate[] {
  const nowMs = now.getTime();
  const beforeMs = Math.max(0, notifyMinutesBefore) * 60_000;
  const candidates: EventNotificationCandidate[] = [];
  for (const event of events) {
    const startMs = Date.parse(event.start);
    const endMs = Date.parse(event.end);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
    if (nowMs >= startMs - beforeMs && nowMs <= endMs) {
      candidates.push({
        key: `${event.id}:${event.start}`,
        event,
        started: nowMs >= startMs,
        minutesUntilStart: Math.max(0, Math.ceil((startMs - nowMs) / 60_000)),
      });
    }
  }
  return candidates;
}

/**
 * Start timestamps of ledger keys older than `maxAgeDays` (used to prune state.json).
 * Keys look like `${eventId}:${startISO}`; unknown keys are kept.
 */
export function pruneEventLedger(ledger: Record<string, unknown>, now: Date, maxAgeDays = 14): Record<string, unknown> {
  const cutoff = now.getTime() - maxAgeDays * 24 * 60 * 60 * 1000;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(ledger)) {
    const sep = key.indexOf(':');
    const iso = sep >= 0 ? key.slice(sep + 1) : '';
    const startMs = Date.parse(iso);
    if (Number.isFinite(startMs) && startMs < cutoff) continue;
    out[key] = value;
  }
  return out;
}
