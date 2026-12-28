import type { PlaySession } from '@shared/contracts';
import { startOfDay } from './format';

export interface ActivityDay {
  key: string;
  date: Date;
  seconds: number;
  sessions: number;
  isToday: boolean;
}

function sessionEndMs(s: PlaySession): number {
  const e = new Date(s.endedAt).getTime();
  if (Number.isFinite(e)) return e;
  const st = new Date(s.startedAt).getTime();
  return Number.isFinite(st) ? st + (s.durationSeconds || 0) * 1000 : 0;
}

/** Playtime per local calendar day for the last `days` days (oldest first, last = today). */
export function computeActivity(sessions: PlaySession[], days = 14, now = new Date()): ActivityDay[] {
  const todayStart = startOfDay(now);
  const out: ActivityDay[] = [];
  const index = new Map<string, ActivityDay>();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(todayStart);
    d.setDate(d.getDate() - i);
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    const day: ActivityDay = { key, date: d, seconds: 0, sessions: 0, isToday: i === 0 };
    out.push(day);
    index.set(key, day);
  }
  for (const s of sessions) {
    const d = new Date(sessionEndMs(s));
    if (!Number.isFinite(d.getTime())) continue;
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    const day = index.get(key);
    if (!day) continue;
    day.seconds += Math.max(0, s.durationSeconds || 0);
    day.sessions += 1;
  }
  return out;
}

export interface PlaytimeStats {
  totalSeconds: number;
  totalSessions: number;
  avgSessionSeconds: number;
  last7Seconds: number;
  last14Seconds: number;
  todaySeconds: number;
  lastSession: PlaySession | null;
}

export function computePlaytimeStats(sessions: PlaySession[], now = new Date()): PlaytimeStats {
  const today = startOfDay(now).getTime();
  const start7 = today - 6 * 86400000;
  const start14 = today - 13 * 86400000;
  let totalSeconds = 0;
  let last7Seconds = 0;
  let last14Seconds = 0;
  let todaySeconds = 0;
  let lastSession: PlaySession | null = null;
  let lastMs = -Infinity;
  for (const s of sessions) {
    const dur = Math.max(0, s.durationSeconds || 0);
    totalSeconds += dur;
    const end = sessionEndMs(s);
    if (end >= start7) last7Seconds += dur;
    if (end >= start14) last14Seconds += dur;
    if (end >= today) todaySeconds += dur;
    if (end > lastMs) {
      lastMs = end;
      lastSession = s;
    }
  }
  const count = sessions.length;
  return {
    totalSeconds,
    totalSessions: count,
    avgSessionSeconds: count ? Math.round(totalSeconds / count) : 0,
    last7Seconds,
    last14Seconds,
    todaySeconds,
    lastSession,
  };
}
