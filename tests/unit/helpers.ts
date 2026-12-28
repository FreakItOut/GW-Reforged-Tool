import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EmitFn, LoggerLike } from '../../src/main/services/common';

/** Create an isolated temp directory for a test (caller removes it in afterEach). */
export function makeTempDir(prefix = 'gwrt-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function removeTempDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

export interface CapturedEvent {
  event: string;
  payload: unknown;
}

export function captureEmit(): { events: CapturedEvent[]; emit: EmitFn } {
  const events: CapturedEvent[] = [];
  const emit = ((event: string, payload: unknown) => {
    events.push({ event, payload });
  }) as unknown as EmitFn;
  return { events, emit };
}

export interface FakeLogger extends LoggerLike {
  infos: string[];
  warns: string[];
  errors: string[];
  debugs: string[];
  all: string[];
}

export function fakeLogger(): FakeLogger {
  const infos: string[] = [];
  const warns: string[] = [];
  const errors: string[] = [];
  const debugs: string[] = [];
  const all: string[] = [];
  return {
    infos,
    warns,
    errors,
    debugs,
    all,
    info: (m) => {
      infos.push(m);
      all.push(`INFO ${m}`);
    },
    warn: (m) => {
      warns.push(m);
      all.push(`WARN ${m}`);
    },
    error: (m) => {
      errors.push(m);
      all.push(`ERROR ${m}`);
    },
    debug: (m) => {
      debugs.push(m);
      all.push(`DEBUG ${m}`);
    },
  };
}

/** Minimal localStorage-free "now" controller for deterministic tests. */
export function fixedClock(iso: string): { now: () => Date; set: (nextIso: string) => void; advanceMs: (ms: number) => void } {
  let current = new Date(iso).getTime();
  return {
    now: () => new Date(current),
    set: (nextIso: string) => {
      current = new Date(nextIso).getTime();
    },
    advanceMs: (ms: number) => {
      current += ms;
    },
  };
}
