import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import type { AppConfig, GameInstallInfo, GameState, GameStatus } from '@shared/contracts';
import { shouldAutoMinimize } from '@shared/domain/autoMinimize';
import { createDefaultConfig } from '../../src/main/services/configValidation';
import { StateStore } from '../../src/main/services/stateStore';
import { GameLauncher, type ProcessProbeResult } from '../../src/main/services/gameLauncher';
import { captureEmit, fakeLogger, makeTempDir, removeTempDir } from './helpers';

class FakeChild extends EventEmitter {
  pid: number;
  constructor(pid: number) {
    super();
    this.pid = pid;
  }
  kill(): boolean {
    return true;
  }
  unref(): void {}
}

const INSTALL: GameInstallInfo = {
  found: true,
  executablePath: 'C:\\Fake GW\\Gw.exe',
  directory: 'C:\\Fake GW',
  source: 'config',
  version: null,
  datSizeBytes: 100,
  datModifiedAt: null,
  executableModifiedAt: null,
  warnings: [],
};

let dir: string;

beforeEach(() => {
  dir = makeTempDir('gwrt-automin-');
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  removeTempDir(dir);
});

function createHarness(options: { probe?: () => ProcessProbeResult; alive?: boolean | null; persistedSession?: boolean } = {}) {
  const config: AppConfig = createDefaultConfig();
  config.game.autoRestartOnCrash = true;
  config.game.maxAutoRestarts = 1;
  const log = fakeLogger();
  const { events, emit } = captureEmit();
  const stateStore = new StateStore({ userDataPath: dir, logger: log });
  stateStore.init();
  if (options.persistedSession) {
    stateStore.update((draft) => {
      draft.activeSession = {
        pid: 777,
        startedAt: '2026-12-24T11:00:00.000Z',
        characterName: 'Hero',
        external: false,
        autoRestarts: 0,
        lastSeenAt: '2026-12-24T11:30:00.000Z',
      };
    });
  }
  let nowMs = Date.parse('2026-12-24T12:00:00.000Z');
  const children: FakeChild[] = [];
  let nextPid = 1000;
  const spawnFn = ((_command: string, _args: readonly string[]) => {
    const child = new FakeChild(nextPid++);
    children.push(child);
    queueMicrotask(() => child.emit('spawn'));
    return child as unknown as ChildProcess;
  }) as unknown as typeof import('node:child_process').spawn;

  let probePids: number[] = [];
  let aliveResult: boolean | null = options.alive === undefined ? false : options.alive;
  const launcher = new GameLauncher({
    userDataPath: dir,
    getConfig: () => config,
    stateStore,
    detect: {
      getCached: () => ({ ...INSTALL }),
      detectInstall: () => ({ ...INSTALL }),
      recheck: () => ({ ...INSTALL }),
    },
    getGamePassword: () => null,
    emit,
    logger: log,
    spawnFn,
    platform: 'win32',
    env: {},
    probeProcesses: options.probe ?? (() => ({ ok: true, pids: [...probePids] })),
    killProcess: () => true,
    isPidAlive: () => aliveResult,
    restartDelaysMs: [10, 20],
    externalPollMs: 100,
    now: () => new Date(nowMs),
  });

  return {
    launcher,
    stateStore,
    children,
    statusEvents: (): GameStatus[] => events.filter((e) => e.event === 'game:status').map((e) => e.payload as GameStatus),
    setProbePids: (pids: number[]) => {
      probePids = pids;
    },
    setAlive: (value: boolean | null) => {
      aliveResult = value;
    },
    advance: async (ms: number) => {
      nowMs += ms;
      await vi.advanceTimersByTimeAsync(ms);
    },
  };
}

/** Mirrors the `index.ts` emit wrapper: counts how often auto-minimize would fire. */
function minimizeCount(statuses: GameStatus[], enabled = true): number {
  let prev: GameState = 'stopped';
  let count = 0;
  for (const status of statuses) {
    if (shouldAutoMinimize(prev, status.state, enabled)) count += 1;
    prev = status.state;
  }
  return count;
}

describe('auto-minimize integration with GameLauncher status transitions', () => {
  it('minimizes once on an owned launch (starting → running)', async () => {
    const h = createHarness();
    h.launcher.init();
    const launched = await h.launcher.launch();
    expect(launched.ok).toBe(true);
    const statuses = h.statusEvents();
    expect(statuses.map((s) => s.state)).toEqual(['starting', 'running']);
    expect(statuses[1].external).toBe(false);
    expect(minimizeCount(statuses)).toBe(1);

    // Monitor ticks / repeated running statuses never trigger again.
    const before = h.statusEvents().length;
    await h.advance(500);
    expect(h.statusEvents().length).toBe(before);
    expect(minimizeCount(h.statusEvents())).toBe(1);
    h.launcher.dispose();
  });

  it('does NOT minimize when an already-running game is adopted externally (stopped → running external)', async () => {
    const h = createHarness();
    h.launcher.init();
    h.setProbePids([4242]);
    await h.advance(100);
    const statuses = h.statusEvents();
    expect(statuses.map((s) => s.state)).toEqual(['running']);
    expect(statuses[0].external).toBe(true);
    expect(minimizeCount(statuses)).toBe(0);
    h.launcher.dispose();
  });

  it('does NOT minimize on a deferred startup reconciliation that later resumes a session', async () => {
    const h = createHarness({ persistedSession: true, alive: null });
    h.launcher.init();
    // Liveness unknown → reconciliation deferred; no status transition is emitted yet.
    expect(h.statusEvents()).toEqual([]);
    h.setAlive(true);
    await h.advance(100); // monitor tick resolves the pending reconcile
    const statuses = h.statusEvents();
    expect(statuses.map((s) => s.state)).toEqual(['running']);
    expect(statuses[0].external).toBe(true);
    expect(minimizeCount(statuses)).toBe(0);
    h.launcher.dispose();
  });

  it('does NOT minimize when the persisted session is resumed immediately at startup', () => {
    const h = createHarness({ persistedSession: true, alive: true });
    h.launcher.init();
    const statuses = h.statusEvents();
    expect(statuses.map((s) => s.state)).toEqual(['running']);
    expect(statuses[0].external).toBe(true);
    // The app's last emitted state before startup is `stopped` → stopped → running is not a minimize edge.
    expect(minimizeCount(statuses)).toBe(0);
    h.launcher.dispose();
  });

  it('auto-restart after a crash passes starting → running again and minimizes again', async () => {
    const h = createHarness();
    h.launcher.init();
    expect((await h.launcher.launch()).ok).toBe(true);
    h.children[0].emit('exit', 1, null); // crash → auto-restart scheduled
    await h.advance(10);
    const statuses = h.statusEvents();
    expect(statuses.map((s) => s.state)).toEqual(['starting', 'running', 'stopped', 'starting', 'running']);
    expect(minimizeCount(statuses)).toBe(2);
    h.launcher.dispose();
  });

  it('never minimizes when the option is disabled', async () => {
    const h = createHarness();
    h.launcher.init();
    expect((await h.launcher.launch()).ok).toBe(true);
    expect(minimizeCount(h.statusEvents(), false)).toBe(0);
    h.launcher.dispose();
  });
});
