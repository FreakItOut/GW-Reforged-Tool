import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type {
  BridgeSnapshot,
  BridgeState,
  GameStatus,
  LiveCharacterInfo,
  LiveCharacterState,
} from '@shared/contracts';
import { createDefaultConfig } from '../../src/main/services/configValidation';
import {
  AUTO_CONFIRM_CLICK_X_RATIO,
  AUTO_CONFIRM_CLICK_Y_RATIO,
  AUTO_ENTER_SCRIPT,
  AUTO_ENTER_TIMEOUT_MS,
  CharacterAutoEnterService,
  buildAutoEnterCommand,
  computeAutoConfirmClickPoint,
  createWindowsSendEnter,
  runAutoEnter,
  type AutoEnterDeps,
  type AutoEnterOptions,
} from '../../src/main/services/characterAutoEnter';
import { fakeLogger } from './helpers';

const PID = 1234;

function makeChar(name: string, uuid: string): LiveCharacterInfo {
  return {
    uuid,
    name,
    primary: 1,
    secondary: 3,
    campaign: 'Prophecies',
    mapId: 0,
    level: 20,
    pvp: false,
  } as LiveCharacterInfo;
}

function snapshot(options: {
  name?: string | null;
  /** Roster names; default = [name] (or empty when name is null). */
  characters?: string[];
  inGame?: boolean;
  state?: BridgeState;
  pid?: number | null;
} = {}): BridgeSnapshot {
  const name = options.name === undefined ? 'Alt Hero' : options.name;
  const statusState = options.state ?? 'connected';
  const snapshotPid = options.pid === undefined ? PID : options.pid;
  const rosterNames = options.characters ?? (name === null ? [] : [name]);
  const characters = rosterNames.map((n, i) => makeChar(n, `u-${i + 1}`));
  const currentCharacter =
    name === null ? null : (characters.find((c) => c.name === name) ?? makeChar(name, 'u-current'));
  return {
    status: {
      state: statusState,
      baseUrl: 'http://127.0.0.1:5180',
      port: 5180,
      pid: snapshotPid,
      protocol: 1,
      bridgeVersion: '1.2.0',
      gwcaVersion: '4.13.1',
      capabilities: ['state', 'character-select'],
      lastCheckedAt: null,
      error: null,
    },
    health: null,
    login: null,
    currentCharacter,
    characters,
    playerState: options.inGame ? ({ level: 20, currentHp: 480 } as unknown as LiveCharacterState) : null,
    info: null,
    instance: null,
    title: null,
    buildContext: null,
    questLog: null,
    party: null,
    inventory: null,
    inventoryItems: null,
    entities: null,
    skillbar: null,
    events: [],
    chat: [],
    social: null,
    metrics: null,
    updatedAt: null,
  };
}

function gameStatus(overrides: Partial<GameStatus> = {}): GameStatus {
  return {
    state: 'running',
    pid: PID,
    executablePath: 'C:\\GW\\Gw.exe',
    startedAt: '2026-12-26T10:00:00.000Z',
    external: false,
    characterName: 'Alt Hero',
    autoRestarts: 0,
    ...overrides,
  };
}

interface World {
  snap: BridgeSnapshot;
  game: GameStatus;
  nowMs: number;
  sleeps: number[];
  calls: Array<{ pid: number; atMs: number }>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

function makeWorld(initial: { snap?: BridgeSnapshot; game?: GameStatus; onEnter?: (world: World) => void } = {}): World {
  const world: World = {
    snap: initial.snap ?? snapshot(),
    game: initial.game ?? gameStatus(),
    nowMs: 0,
    sleeps: [],
    calls: [],
    sleep: async (ms: number) => {
      world.sleeps.push(ms);
      world.nowMs += ms;
    },
    now: () => world.nowMs,
  };
  return world;
}

const FAST: AutoEnterOptions = {
  pollMs: 10,
  detectTimeoutMs: 50,
  settleMs: 25,
  verifyMs: 30,
  retryDelayMs: 15,
  maxAttempts: 3,
};

function baseDeps(world: World, log = fakeLogger(), onEnter?: (world: World) => void): AutoEnterDeps {
  return {
    getBridgeSnapshot: () => world.snap,
    getGameStatus: () => world.game,
    sleep: world.sleep,
    now: world.now,
    logger: log,
    sendEnter: async (pid: number) => {
      world.calls.push({ pid, atMs: world.nowMs });
      onEnter?.(world);
      return { ok: true };
    },
  };
}

describe('runAutoEnter', () => {
  it('happy path: detects target (trim, case-insensitive), settles, sends Enter once, verifies entered', async () => {
    const world = makeWorld();
    const log = fakeLogger();
    const deps = baseDeps(world, log, (w) => {
      w.snap = snapshot({ name: 'Alt Hero', inGame: true });
    });
    const outcome = await runAutoEnter(deps, PID, '  alt hero  ', FAST);
    expect(outcome).toBe('entered');
    expect(world.calls).toEqual([{ pid: PID, atMs: FAST.settleMs }]);
    expect(world.sleeps[0]).toBe(FAST.settleMs);
    expect(log.infos).toContain('auto-enter: character entered');
  });

  it('returns timeout without sending a key when the target character never appears', async () => {
    const world = makeWorld({ snap: snapshot({ name: 'Someone Else' }) });
    const log = fakeLogger();
    const outcome = await runAutoEnter(baseDeps(world, log), PID, 'Alt Hero', FAST);
    expect(outcome).toBe('timeout');
    expect(world.calls).toEqual([]);
    expect(log.warns.some((w) => w.includes('auto-enter: timed out waiting for character select'))).toBe(true);
    expect(world.sleeps.length).toBeGreaterThan(0);
  });

  it('does not send when the bridge is disconnected or playerState is missing while not matching', async () => {
    const disconnected = makeWorld({ snap: snapshot({ name: null, state: 'unavailable' }) });
    expect(await runAutoEnter(baseDeps(disconnected), PID, 'Alt Hero', FAST)).toBe('timeout');
    expect(disconnected.calls).toEqual([]);

    const wrongPid = makeWorld({ game: gameStatus({ pid: PID + 1 }), snap: snapshot({ name: 'Alt Hero' }) });
    expect(await runAutoEnter(baseDeps(wrongPid), PID, 'Alt Hero', FAST)).toBe('aborted');
    expect(wrongPid.calls).toEqual([]);

    const stopped = makeWorld({ game: gameStatus({ state: 'stopped' }), snap: snapshot({ name: 'Alt Hero' }) });
    expect(await runAutoEnter(baseDeps(stopped), PID, 'Alt Hero', FAST)).toBe('aborted');
    expect(stopped.calls).toEqual([]);
  });

  it('ignores a stale old-pid entered snapshot and enters only after the new pid shows character select', async () => {
    const oldPid = PID - 1;
    // BridgeService still holds the previous game's connected snapshot (playerState != null, old pid).
    const world = makeWorld({ snap: snapshot({ name: 'Alt Hero', inGame: true, pid: oldPid }) });
    const log = fakeLogger();
    const deps = baseDeps(world, log, (w) => {
      w.snap = snapshot({ name: 'Alt Hero', inGame: true, pid: PID });
    });
    const baseSleep = world.sleep;
    let switchedToNewBridge = false;
    deps.sleep = async (ms: number) => {
      await baseSleep(ms);
      if (!switchedToNewBridge) {
        switchedToNewBridge = true;
        // New bridge connected to the target pid; live character select still reports the OLD
        // character as currentCharacter, while the roster contains the target.
        world.snap = snapshot({ name: 'Old Hero', characters: ['Old Hero', 'Alt Hero'], pid: PID });
      }
    };
    const outcome = await runAutoEnter(deps, PID, 'Alt Hero', FAST);
    expect(outcome).toBe('entered');
    expect(world.calls).toEqual([{ pid: PID, atMs: (FAST.pollMs as number) + (FAST.settleMs as number) }]);
    expect(log.infos).toContain('auto-enter: character entered');
    expect(log.infos.filter((m) => m === 'auto-enter: character entered')).toHaveLength(1);
  });

  it('live char-select shape: old currentCharacter + roster containing target (new pid) detects and sends Enter once', async () => {
    const world = makeWorld({
      snap: snapshot({
        name: 'Derwishius Maxima',
        characters: ['Derwishius Maxima', 'Assasino Maximus'],
        pid: PID,
      }),
    });
    const log = fakeLogger();
    const deps = baseDeps(world, log, (w) => {
      w.snap = snapshot({
        name: 'Assasino Maximus',
        characters: ['Derwishius Maxima', 'Assasino Maximus'],
        inGame: true,
        pid: PID,
      });
    });
    const outcome = await runAutoEnter(deps, PID, 'Assasino Maximus', FAST);
    expect(outcome).toBe('entered');
    expect(world.calls).toEqual([{ pid: PID, atMs: FAST.settleMs }]);
    expect(log.infos).toContain('auto-enter: character entered');
    expect(log.infos.filter((m) => m === 'auto-enter: character entered')).toHaveLength(1);
  });

  it('verification stops without another Enter when currentCharacter switches to the target (loading) while old roster remains', async () => {
    const world = makeWorld({
      snap: snapshot({ name: 'Old Hero', characters: ['Old Hero', 'Alt Hero'], pid: PID }),
    });
    const log = fakeLogger();
    const deps = baseDeps(world, log, (w) => {
      // Bridge now reports the target as currentCharacter (loading), playerState still null,
      // roster unchanged. This must stop verification instead of sending a second Enter.
      w.snap = snapshot({ name: 'Alt Hero', characters: ['Old Hero', 'Alt Hero'], pid: PID });
    });
    const outcome = await runAutoEnter(deps, PID, 'Alt Hero', { ...FAST, maxAttempts: 3 });
    expect(outcome).toBe('left-select');
    expect(world.calls).toHaveLength(1);
    expect(world.sleeps).toEqual([FAST.settleMs]);
    expect(log.infos).not.toContain('auto-enter: character entered');
  });

  it('verification waits while character select keeps old currentCharacter + target roster, then sees currentCharacter switch on a later poll (no extra Enter)', async () => {
    const world = makeWorld({
      snap: snapshot({ name: 'Old Hero', characters: ['Old Hero', 'Alt Hero'], pid: PID }),
    });
    const deps = baseDeps(world);
    const baseSleep = world.sleep;
    let switched = false;
    deps.sleep = async (ms: number) => {
      await baseSleep(ms);
      // Skip the settle sleep; after Enter, first verify poll is still old select, then loading starts.
      if (ms !== FAST.settleMs && !switched) {
        switched = true;
        world.snap = snapshot({ name: 'Alt Hero', characters: ['Old Hero', 'Alt Hero'], pid: PID });
      }
    };
    const outcome = await runAutoEnter(deps, PID, 'Alt Hero', { ...FAST, maxAttempts: 3, verifyMs: 40 });
    expect(outcome).toBe('left-select');
    expect(world.calls).toHaveLength(1);
  });

  it('ignores stale old-pid character-select snapshots and disconnected/pid-null snapshots (no Enter)', async () => {
    const cases: Array<[string, BridgeSnapshot]> = [
      ['old-pid char select', snapshot({ name: 'Alt Hero', pid: PID - 1 })],
      ['old-pid in-game', snapshot({ name: 'Alt Hero', inGame: true, pid: PID + 7 })],
      ['null-pid char select', snapshot({ name: 'Alt Hero', pid: null })],
      ['null-pid in-game', snapshot({ name: 'Alt Hero', inGame: true, pid: null })],
      ['disconnected in-game', snapshot({ name: 'Alt Hero', inGame: true, state: 'unavailable', pid: PID })],
      ['disconnected char select', snapshot({ name: 'Alt Hero', state: 'unavailable', pid: PID })],
      ['error state char select', snapshot({ name: 'Alt Hero', state: 'error', pid: PID })],
    ];
    for (const [label, stale] of cases) {
      const world = makeWorld({ snap: stale });
      const log = fakeLogger();
      const outcome = await runAutoEnter(baseDeps(world, log), PID, 'Alt Hero', FAST);
      expect(outcome, label).toBe('timeout');
      expect(world.calls, label).toEqual([]);
      expect(log.infos, label).not.toContain('auto-enter: character entered');
    }
  });

  it('aborts when the game stops during the detection wait', async () => {
    const world = makeWorld({ snap: snapshot({ name: 'Someone Else' }) });
    const deps = baseDeps(world);
    const sleep = world.sleep;
    deps.sleep = async (ms: number) => {
      await sleep(ms);
      world.game = gameStatus({ state: 'stopped', pid: null });
    };
    expect(await runAutoEnter(deps, PID, 'Alt Hero', FAST)).toBe('aborted');
    expect(world.calls).toEqual([]);
  });

  it('returns entered without pressing Enter when already in game or when settled state shows playerState', async () => {
    const alreadyInGame = makeWorld({ snap: snapshot({ name: 'Alt Hero', inGame: true }) });
    const log = fakeLogger();
    expect(await runAutoEnter(baseDeps(alreadyInGame, log), PID, 'Alt Hero', FAST)).toBe('entered');
    expect(alreadyInGame.calls).toEqual([]);
    expect(log.infos).toContain('auto-enter: character entered');

    const settledIntoGame = makeWorld({ snap: snapshot({ name: 'Alt Hero' }) });
    const deps = baseDeps(settledIntoGame);
    const sleep = settledIntoGame.sleep;
    deps.sleep = async (ms: number) => {
      await sleep(ms);
      settledIntoGame.snap = snapshot({ name: 'Alt Hero', inGame: true });
    };
    expect(await runAutoEnter(deps, PID, 'Alt Hero', FAST)).toBe('entered');
    expect(settledIntoGame.calls).toEqual([]);
  });

  it('returns left-select without pressing when character select changed during settle', async () => {
    const world = makeWorld({ snap: snapshot({ name: 'Alt Hero' }) });
    const deps = baseDeps(world);
    const sleep = world.sleep;
    deps.sleep = async (ms: number) => {
      await sleep(ms);
      world.snap = snapshot({ name: null, state: 'unavailable' });
    };
    expect(await runAutoEnter(deps, PID, 'Alt Hero', FAST)).toBe('left-select');
    expect(world.calls).toEqual([]);
  });

  it('retries after a failed sendEnter (focus failure) and succeeds on a later attempt', async () => {
    const world = makeWorld();
    const log = fakeLogger();
    let attempts = 0;
    const deps: AutoEnterDeps = {
      ...baseDeps(world, log),
      sendEnter: async (pid: number) => {
        attempts += 1;
        world.calls.push({ pid, atMs: world.nowMs });
        if (attempts === 1) return { ok: false, error: 'exit 3' };
        world.snap = snapshot({ name: 'Alt Hero', inGame: true });
        return { ok: true };
      },
    };
    expect(await runAutoEnter(deps, PID, 'Alt Hero', FAST)).toBe('entered');
    expect(world.calls).toHaveLength(2);
    expect(log.warns.some((w) => w.includes('auto-enter: confirm click failed (exit 3)'))).toBe(true);
    // settle + retryDelay sleeps before attempt 2 (attempt 1 failed before verification).
    expect(world.sleeps).toContain(FAST.retryDelayMs);
  });

  it('treats a rejected sendEnter like a failure and never throws', async () => {
    const world = makeWorld();
    world.sleeps.length = 0;
    const log = fakeLogger();
    const deps: AutoEnterDeps = {
      ...baseDeps(world, log),
      sendEnter: async () => {
        throw new Error('spawn exploded');
      },
    };
    expect(await runAutoEnter(deps, PID, 'Alt Hero', { ...FAST, maxAttempts: 2 })).toBe('not-entered');
    expect(log.warns.some((w) => w.includes('spawn exploded'))).toBe(true);
  });

  it('stops retrying when the first Enter leaves character select (loading/disconnect/roster empty/currentCharacter target/stale pid)', async () => {
    for (const next of [
      snapshot({ name: null }),
      snapshot({ name: 'Other' }),
      snapshot({ name: 'Old Hero', characters: [], pid: PID }),
      snapshot({ name: 'Alt Hero', characters: ['Old Hero', 'Alt Hero'], pid: PID }),
      snapshot({ name: 'Alt Hero', state: 'unavailable' }),
      snapshot({ name: null, state: 'unavailable' }),
      // A snapshot still belonging to the old pid must not be treated as entered for this run.
      snapshot({ name: 'Alt Hero', inGame: true, pid: PID - 1 }),
      snapshot({ name: 'Alt Hero', pid: null }),
    ]) {
      const world = makeWorld();
      world.sleeps.length = 0;
      const deps = baseDeps(world, fakeLogger(), (w) => {
        w.snap = next;
      });
      const outcome = await runAutoEnter(deps, PID, 'Alt Hero', FAST);
      expect(outcome).toBe('left-select');
      expect(world.calls).toHaveLength(1);
      // No retry delay / additional Enter once character select was left.
      expect(world.sleeps).toEqual([FAST.settleMs]);
    }
  });

  it('retries while character select stays open (old currentCharacter + target roster) and returns not-entered after maxAttempts', async () => {
    const world = makeWorld({
      snap: snapshot({ name: 'Old Hero', characters: ['Old Hero', 'Alt Hero'], pid: PID }),
    });
    const log = fakeLogger();
    const deps = baseDeps(world, log, (w) => {
      // Bridge remains in char select with old currentCharacter + target roster after each Enter.
      w.snap = snapshot({ name: 'Old Hero', characters: ['Old Hero', 'Alt Hero'], pid: PID });
    });
    const outcome = await runAutoEnter(deps, PID, 'Alt Hero', {
      ...FAST,
      maxAttempts: 3,
      verifyMs: 20,
    });
    expect(outcome).toBe('not-entered');
    expect(world.calls).toHaveLength(3);
    expect(world.calls.every((c) => c.pid === PID)).toBe(true);
    expect(log.warns).toContain('auto-enter: character select still open after 3 attempts');
  });

  it('retries while char select stays unchanged with old currentCharacter during verify (waits verifyMs, no early stop)', async () => {
    const world = makeWorld({
      snap: snapshot({ name: 'Old Hero', characters: ['Old Hero', 'Alt Hero'], pid: PID }),
    });
    const log = fakeLogger();
    const outcome = await runAutoEnter(baseDeps(world, log), PID, 'Alt Hero', {
      ...FAST,
      maxAttempts: 2,
      verifyMs: 30,
    });
    expect(outcome).toBe('not-entered');
    expect(world.calls).toHaveLength(2);
    expect(log.infos).not.toContain('auto-enter: character entered');
  });

  it('aborts when the game pid changes during verification', async () => {
    const world = makeWorld();
    const deps = baseDeps(world);
    const send = deps.sendEnter!;
    deps.sendEnter = async (pid: number) => {
      const result = await send(pid);
      world.game = gameStatus({ pid: PID + 1 });
      return result;
    };
    expect(await runAutoEnter(deps, PID, 'Alt Hero', FAST)).toBe('aborted');
    expect(world.calls).toHaveLength(1);
  });

  it('cancels promptly at a sleep boundary and never sends Enter', async () => {
    const world = makeWorld({ snap: snapshot({ name: 'Other' }) });
    let releaseSleep: (() => void) | null = null;
    let cancelled = false;
    const deps: AutoEnterDeps = {
      getBridgeSnapshot: () => world.snap,
      getGameStatus: () => world.game,
      now: world.now,
      logger: fakeLogger(),
      sendEnter: async (pid) => {
        world.calls.push({ pid, atMs: 0 });
        return { ok: true };
      },
      sleep: async (ms) => {
        world.sleeps.push(ms);
        await new Promise<void>((resolve) => {
          releaseSleep = resolve;
        });
      },
      isCancelled: () => cancelled,
    };
    const run = runAutoEnter(deps, PID, 'Alt Hero', FAST);
    await Promise.resolve();
    await Promise.resolve();
    expect(releaseSleep).toBeTypeOf('function');
    cancelled = true;
    releaseSleep!();
    await expect(run).resolves.toBe('cancelled');
    expect(world.calls).toEqual([]);
  });

  it('returns cancelled without sending when config disables autoEnterCharacter', async () => {
    const world = makeWorld();
    const cfg = createDefaultConfig();
    expect(cfg.game.autoEnterCharacter).toBe(false);
    const deps: AutoEnterDeps = { ...baseDeps(world), getConfig: () => cfg };
    expect(await runAutoEnter(deps, PID, 'Alt Hero', FAST)).toBe('cancelled');
    expect(world.calls).toEqual([]);

    const enabled = { ...cfg, game: { ...cfg.game, autoEnterCharacter: true } };
    const world2 = makeWorld();
    const deps2: AutoEnterDeps = {
      ...baseDeps(world2, fakeLogger(), (w) => {
        w.snap = snapshot({ name: 'Alt Hero', inGame: true });
      }),
      getConfig: () => enabled,
    };
    expect(await runAutoEnter(deps2, PID, 'Alt Hero', FAST)).toBe('entered');
    expect(world2.calls).toHaveLength(1);
  });

  it('returns aborted for an empty target name', async () => {
    const world = makeWorld();
    expect(await runAutoEnter(baseDeps(world), PID, '   ', FAST)).toBe('aborted');
    expect(world.calls).toEqual([]);
  });
});

describe('CharacterAutoEnterService', () => {
  it('schedules non-blocking runs, logs outcome, and enters once', async () => {
    const world = makeWorld();
    const log = fakeLogger();
    const service = new CharacterAutoEnterService({
      ...baseDeps(world, log, (w) => {
        w.snap = snapshot({ name: 'Alt Hero', inGame: true });
      }),
      ...FAST,
    });
    const promise = service.schedule(PID, 'Alt Hero');
    expect(promise).toBeInstanceOf(Promise);
    await expect(promise).resolves.toBe('entered');
    expect(world.calls).toHaveLength(1);
    expect(log.infos).toContain('auto-enter: character entered');
  });

  it('does not schedule when config autoEnterCharacter is false (default) and schedules when enabled', async () => {
    const world = makeWorld();
    const cfg = createDefaultConfig();
    const disabled = new CharacterAutoEnterService({
      ...baseDeps(world),
      getConfig: () => cfg,
      ...FAST,
    });
    await expect(disabled.schedule(PID, 'Alt Hero')).resolves.toBeNull();
    expect(world.calls).toEqual([]);

    const enabledCfg = { ...cfg, game: { ...cfg.game, autoEnterCharacter: true } };
    const enabled = new CharacterAutoEnterService({
      ...baseDeps(world, fakeLogger(), (w) => {
        w.snap = snapshot({ name: 'Alt Hero', inGame: true });
      }),
      getConfig: () => enabledCfg,
      ...FAST,
    });
    await expect(enabled.schedule(PID, 'Alt Hero')).resolves.toBe('entered');
    expect(world.calls).toHaveLength(1);
  });

  it('cancel(), dispose() and a new schedule() invalidate the previous run', async () => {
    // cancel()
    const world1 = makeWorld({ snap: snapshot({ name: 'Other' }) });
    const s1 = new CharacterAutoEnterService({ ...baseDeps(world1), ...FAST });
    const p1 = s1.schedule(PID, 'Alt Hero');
    s1.cancel();
    await expect(p1).resolves.toBe('cancelled');
    expect(world1.calls).toEqual([]);

    // dispose()
    const world2 = makeWorld({ snap: snapshot({ name: 'Other' }) });
    const s2 = new CharacterAutoEnterService({ ...baseDeps(world2), ...FAST });
    const p2 = s2.schedule(PID, 'Alt Hero');
    s2.dispose();
    await expect(p2).resolves.toBe('cancelled');
    await expect(s2.schedule(PID, 'Alt Hero')).resolves.toBeNull();
    expect(world2.calls).toEqual([]);

    // new schedule() cancels the previous run and runs the new target
    const world3 = makeWorld({ snap: snapshot({ name: 'Other' }) });
    const s3 = new CharacterAutoEnterService({
      ...baseDeps(world3, fakeLogger(), (w) => {
        w.snap = snapshot({ name: 'Next Hero', inGame: true });
      }),
      ...FAST,
    });
    const first = s3.schedule(PID, 'Alt Hero');
    world3.snap = snapshot({ name: 'Next Hero' });
    const second = s3.schedule(PID, 'Next Hero');
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1).toBe('cancelled');
    expect(r2).toBe('entered');
    expect(world3.calls).toHaveLength(1);
  });

  it('uses injected spawnFn for the default Windows sender when no sendEnter is provided', async () => {
    const world = makeWorld();
    const spawnFn = vi.fn(() => {
      const child = new EventEmitter() as EventEmitter & { kill: () => void };
      child.kill = () => undefined;
      world.snap = snapshot({ name: 'Alt Hero', inGame: true });
      queueMicrotask(() => child.emit('exit', 0, null));
      return child;
    });
    const service = new CharacterAutoEnterService({
      getBridgeSnapshot: () => world.snap,
      getGameStatus: () => world.game,
      logger: fakeLogger(),
      sleep: world.sleep,
      now: world.now,
      spawnFn: spawnFn as unknown as typeof import('node:child_process').spawn,
      ...FAST,
    });
    await expect(service.schedule(PID, 'Alt Hero')).resolves.toBe('entered');
    expect(spawnFn).toHaveBeenCalledTimes(1);
    const [command, args, options] = spawnFn.mock.calls[0] as unknown as [string, string[], { env?: NodeJS.ProcessEnv; windowsHide?: boolean; stdio?: string }];
    expect(command.toLowerCase()).toMatch(/powershell(\.exe)?$/);
    expect(args.slice(0, 5)).toEqual(['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand']);
    expect(options.env?.GW_AUTOENTER_PID).toBe(String(PID));
    expect(options.windowsHide).toBe(true);
    expect(options.stdio).toBe('ignore');
  });
});

describe('default Windows sendEnter helper', () => {
  it('builds a fixed PowerShell command with PID only in env and no interpolation', () => {
    const env = { ...process.env, SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', CUSTOM_VAR: 'kept' };
    const built = buildAutoEnterCommand(4242, env);
    expect(built.command.toLowerCase()).toMatch(/powershell(\.exe)?$/);
    expect(built.args.slice(0, 5)).toEqual(['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand']);
    expect(built.args).toHaveLength(6);
    const decoded = Buffer.from(built.args[5] ?? '', 'base64').toString('utf16le');
    expect(decoded).toBe(AUTO_ENTER_SCRIPT);
    expect(decoded).toContain('GetForegroundWindow');
    expect(decoded).toContain('GetWindowThreadProcessId');
    expect(decoded).toContain('GetCurrentThreadId');
    expect(decoded).toContain('AttachThreadInput');
    expect(decoded).toContain('ShowWindow');
    expect(decoded).toContain('BringWindowToTop');
    expect(decoded).toContain('SetForegroundWindow');
    expect(decoded).toContain('MainWindowHandle');
    expect(decoded).toContain('GetClientRect');
    expect(decoded).toContain('ClientToScreen');
    expect(decoded).toContain('SetCursorPos');
    expect(decoded).toContain('GetCursorPos');
    expect(decoded).toContain('mouse_event(0x0002');
    expect(decoded).toContain('mouse_event(0x0004');
    expect(decoded).toContain(String(AUTO_CONFIRM_CLICK_X_RATIO));
    expect(decoded).toContain(String(AUTO_CONFIRM_CLICK_Y_RATIO));
    expect(decoded).toContain('$env:GW_AUTOENTER_PID');
    expect(decoded).toContain('exit 3');
    expect(decoded).toContain('exit 0');
    expect(decoded).not.toContain('SendKeys');
    expect(decoded).not.toContain('AppActivate');
    expect(decoded).not.toContain('WScript.Shell');
    expect(decoded).not.toContain('4242');
    expect(decoded).not.toContain('Alt Hero');
    expect(built.env.GW_AUTOENTER_PID).toBe('4242');
    expect(built.env.CUSTOM_VAR).toBe('kept');
    expect(built.env.PATH ?? built.env.Path).toBeTruthy();
  });

  it('computes the Spielen/Play confirm click point proportionally (1920x1080 => 1600,1063)', () => {
    expect(AUTO_CONFIRM_CLICK_X_RATIO).toBeCloseTo(1600 / 1920, 6);
    expect(AUTO_CONFIRM_CLICK_Y_RATIO).toBeCloseTo(1063 / 1080, 6);
    expect(computeAutoConfirmClickPoint(1920, 1080)).toEqual({ x: 1600, y: 1063 });
    expect(computeAutoConfirmClickPoint(3840, 2160)).toEqual({ x: 3200, y: 2126 });
    expect(computeAutoConfirmClickPoint(1280, 720)).toEqual({ x: 1067, y: 709 });
    expect(computeAutoConfirmClickPoint(0, 0)).toEqual({ x: 0, y: 0 });
    expect(computeAutoConfirmClickPoint(Number.NaN, -5)).toEqual({ x: 0, y: 0 });
  });

  it('maps spawn exit codes, error events, sync throws and timeout to {ok,error} without throwing', async () => {
    const makeChild = () => {
      const child = new EventEmitter() as EventEmitter & { kill: () => void };
      child.kill = vi.fn();
      return child;
    };

    // exit 0 -> ok
    const spawnOk = vi.fn(() => {
      const child = makeChild();
      queueMicrotask(() => child.emit('exit', 0, null));
      return child;
    });
    const sendOk = createWindowsSendEnter({ spawnFn: spawnOk as unknown as typeof import('node:child_process').spawn });
    await expect(sendOk(PID)).resolves.toEqual({ ok: true });
    expect(spawnOk).toHaveBeenCalledTimes(1);
    const call = spawnOk.mock.calls[0] as unknown as [string, string[], { env: NodeJS.ProcessEnv; windowsHide: boolean; stdio: string }];
    expect(call[1].slice(0, 5)).toEqual(['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand']);
    expect(call[2]).toMatchObject({ windowsHide: true, stdio: 'ignore' });
    expect(call[2].env.GW_AUTOENTER_PID).toBe(String(PID));

    // exit 3 (focus guard failed) -> not ok, no throw
    const spawnFocusFail = vi.fn(() => {
      const child = makeChild();
      queueMicrotask(() => child.emit('exit', 3, null));
      return child;
    });
    const sendFocusFail = createWindowsSendEnter({ spawnFn: spawnFocusFail as unknown as typeof import('node:child_process').spawn });
    await expect(sendFocusFail(PID)).resolves.toEqual({ ok: false, error: 'exit 3' });

    // async error event
    const spawnError = vi.fn(() => {
      const child = makeChild();
      queueMicrotask(() => child.emit('error', new Error('spawn powershell ENOENT')));
      return child;
    });
    const sendError = createWindowsSendEnter({ spawnFn: spawnError as unknown as typeof import('node:child_process').spawn });
    await expect(sendError(PID)).resolves.toEqual({ ok: false, error: 'spawn powershell ENOENT' });

    // synchronous throw
    const sendThrow = createWindowsSendEnter({
      spawnFn: (() => {
        throw new Error('spawn EACCES');
      }) as unknown as typeof import('node:child_process').spawn,
    });
    await expect(sendThrow(PID)).resolves.toEqual({ ok: false, error: 'spawn EACCES' });

    // timeout kills child and resolves error
    const slowChild = makeChild();
    const spawnSlow = vi.fn(() => slowChild);
    const sendTimeout = createWindowsSendEnter({
      spawnFn: spawnSlow as unknown as typeof import('node:child_process').spawn,
      timeoutMs: 15,
    });
    const timedOut = await sendTimeout(PID);
    expect(timedOut).toEqual({ ok: false, error: 'timeout' });
    expect(slowChild.kill).toHaveBeenCalledTimes(1);
    expect(AUTO_ENTER_TIMEOUT_MS).toBeGreaterThanOrEqual(1000);
  });
});
