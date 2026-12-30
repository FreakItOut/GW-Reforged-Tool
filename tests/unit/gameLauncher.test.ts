import { EventEmitter } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import type { AppConfig, GameInstallInfo, GameStatus, PlaySession } from '@shared/contracts';
import { AUTO_LOGIN_CHARACTER_PLACEHOLDER } from '../../src/shared/domain/args';
import { createDefaultConfig } from '../../src/main/services/configValidation';
import { StateStore, type ActiveSessionState } from '../../src/main/services/stateStore';
import {
  GameLauncher,
  parseTasklistGwPids,
  type GameDetectLike,
  type ProcessProbeResult,
  type ToolboxState,
} from '../../src/main/services/gameLauncher';
import type { KeyboardLayoutGuardLike } from '../../src/main/services/keyboardLayoutGuard';
import { captureEmit, fakeLogger, makeTempDir, removeTempDir } from './helpers';

class FakeChild extends EventEmitter {
  pid: number;
  readonly killCalls: Array<string | undefined> = [];
  unrefCalled = false;

  constructor(pid: number) {
    super();
    this.pid = pid;
  }

  kill(signal?: string): boolean {
    this.killCalls.push(signal);
    return true;
  }

  unref(): void {
    this.unrefCalled = true;
  }

  emitExit(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.emit('exit', code, signal);
  }
}

interface SpawnCall {
  command: string;
  args: string[];
  options: { cwd?: string; detached?: boolean; stdio?: unknown; windowsHide?: boolean; env?: NodeJS.ProcessEnv };
}

const INSTALL: GameInstallInfo = {
  found: true,
  executablePath: 'C:\\Fake GW\\Gw.exe',
  directory: 'C:\\Fake GW',
  source: 'config',
  version: null,
  datSizeBytes: 100,
  datModifiedAt: '2026-12-01T00:00:00.000Z',
  executableModifiedAt: '2026-12-01T00:00:00.000Z',
  warnings: [],
};

const NOT_FOUND: GameInstallInfo = {
  found: false,
  executablePath: null,
  directory: null,
  source: 'none',
  version: null,
  datSizeBytes: null,
  datModifiedAt: null,
  executableModifiedAt: null,
  warnings: [],
};

let dir: string;

beforeEach(() => {
  dir = makeTempDir('gwrt-launcher-');
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  removeTempDir(dir);
});

interface HarnessOptions {
  install?: GameInstallInfo | null;
  external?: boolean;
  autoSpawnFails?: boolean;
  toolbox?: ToolboxState | null;
  toolboxThrows?: boolean;
  env?: NodeJS.ProcessEnv;
  onBeforeLaunch?: () => Promise<{ ok: boolean; error?: string }>;
  onPostLaunch?: (pid: number) => void | Promise<void>;
  postLaunchDelayMs?: number;
  onCharacterSwitchLaunched?: (pid: number, characterName: string) => void | Promise<void>;
  keyboardLayoutGuard?: KeyboardLayoutGuardLike;
  platform?: NodeJS.Platform;
  password?: string | null;
  initialClock?: string;
  probeProcesses?: () => ProcessProbeResult;
  probeProcessesAsync?: (done: (result: ProcessProbeResult) => void) => void;
  /** Omit the injected pid-liveness probe so the launcher's default tri-state probe is used. */
  useDefaultPidAlive?: boolean;
}

function createHarness(options: HarnessOptions = {}) {
  const config: AppConfig = createDefaultConfig();
  config.game.extraArgs = '-windowed -nosound';
  config.game.autoRestartOnCrash = true;
  config.game.maxAutoRestarts = 2;
  const log = fakeLogger();
  const { events, emit } = captureEmit();
  const stateStore = new StateStore({ userDataPath: dir, logger: log });
  stateStore.init();

  let nowMs = Date.parse(options.initialClock ?? '2026-12-24T12:00:00.000Z');
  const now = (): Date => new Date(nowMs);

  const spawnCalls: SpawnCall[] = [];
  const children: FakeChild[] = [];
  let nextPid = 1000;
  const spawnFn = ((command: string, args: readonly string[], spawnOptions: SpawnCall['options']) => {
    spawnCalls.push({ command, args: [...args], options: spawnOptions });
    const child = new FakeChild(nextPid++);
    children.push(child);
    queueMicrotask(() => {
      if (options.autoSpawnFails) child.emit('error', Object.assign(new Error('spawn Gw.exe ENOENT'), { code: 'ENOENT' }));
      else child.emit('spawn');
    });
    return child as unknown as ChildProcess;
  }) as unknown as typeof import('node:child_process').spawn;

  let cachedInstall: GameInstallInfo | null = options.install === null ? null : options.install ?? { ...INSTALL };
  let recheckCount = 0;
  const detect: GameDetectLike = {
    getCached: () => (cachedInstall ? { ...cachedInstall } : null),
    detectInstall: () => {
      if (!cachedInstall) cachedInstall = { ...NOT_FOUND };
      return { ...cachedInstall };
    },
    recheck: () => {
      recheckCount += 1;
      return { ...(cachedInstall ?? NOT_FOUND) };
    },
  };

  const listProcesses = vi.fn<() => number[]>(() => []);
  const killProcess = vi.fn<(pid: number, force: boolean) => boolean>(() => true);
  const isPidAlive = vi.fn<(pid: number) => boolean | null>(() => false);

  const launcher = new GameLauncher({
    userDataPath: dir,
    getConfig: () => config,
    stateStore,
    detect,
    getGamePassword: () => (options.password === undefined ? null : options.password),
    emit,
    logger: log,
    onBeforeLaunch: options.onBeforeLaunch,
    onPostLaunch: options.onPostLaunch,
    postLaunchDelayMs: options.postLaunchDelayMs,
    onCharacterSwitchLaunched: options.onCharacterSwitchLaunched,
    keyboardLayoutGuard: options.keyboardLayoutGuard,
    toolbox: options.toolboxThrows
      ? () => {
          throw new Error('toolbox state unavailable');
        }
      : options.toolbox
        ? () => options.toolbox ?? null
        : undefined,
    spawnFn,
    platform: options.platform ?? 'win32',
    env: options.env ?? (options.external ? {} : { GW_REFORGED_DISABLE_EXTERNAL: '1' }),
    listProcesses,
    probeProcesses: options.probeProcesses,
    probeProcessesAsync: options.probeProcessesAsync,
    killProcess,
    isPidAlive: options.useDefaultPidAlive ? undefined : isPidAlive,
    now,
  });

  return {
    launcher,
    config,
    log,
    events,
    stateStore,
    spawnCalls,
    children,
    listProcesses,
    killProcess,
    isPidAlive,
    detect,
    get recheckCount() {
      return recheckCount;
    },
    setInstall: (info: GameInstallInfo | null) => {
      cachedInstall = info;
    },
    advanceClock: (ms: number) => {
      nowMs += ms;
    },
    async advance(ms: number) {
      nowMs += ms;
      await vi.advanceTimersByTimeAsync(ms);
    },
    async flush() {
      await Promise.resolve();
      await Promise.resolve();
    },
    statusEvents(): GameStatus[] {
      return events.filter((e) => e.event === 'game:status').map((e) => e.payload as GameStatus);
    },
  };
}

type Harness = ReturnType<typeof createHarness>;

async function launchOk(h: Harness, payload?: unknown) {
  h.launcher.init();
  const promise = h.launcher.launch(payload);
  const result = await promise;
  expect(result.ok).toBe(true);
  return result;
}

describe('parseTasklistGwPids', () => {
  it('extracts Gw.exe pids from CSV output and ignores noise', () => {
    const output = [
      '"Gw.exe","1234","Console","1","250,000 K"',
      '"Gw.exe","4321","Console","1","250,000 K"',
      '"Other.exe","9999","Console","1","10 K"',
      'INFO: No tasks are running which match the specified criteria.',
      '',
    ].join('\r\n');
    expect(parseTasklistGwPids(output)).toEqual([1234, 4321]);
    expect(parseTasklistGwPids('')).toEqual([]);
  });
});

describe('GameLauncher – launch', () => {
  it('returns not_found when no installation exists', async () => {
    const h = createHarness({ install: null });
    h.launcher.init();
    expect(await h.launcher.launch()).toMatchObject({ ok: false, code: 'not_found' });
    expect(h.spawnCalls).toHaveLength(0);
    expect(h.launcher.getStatus().state).toBe('stopped');
  });

  it('spawns Gw.exe with composed args, updates state and persists the active session', async () => {
    const h = createHarness({ password: 'pw-secret' });
    h.config.game.autoLogin = true;
    h.config.game.email = 'hero@example.com';
    h.config.game.characterName = 'My Hero';
    h.launcher.init();

    const result = await h.launcher.launch();
    expect(result).toEqual({ ok: true, pid: 1000 });
    expect(h.spawnCalls).toHaveLength(1);
    expect(h.spawnCalls[0]).toEqual({
      command: INSTALL.executablePath,
      args: ['-windowed', '-nosound', '-email', 'hero@example.com', '-password', 'pw-secret', '-character', 'My Hero'],
      options: { cwd: INSTALL.directory, detached: false, stdio: 'ignore', windowsHide: false },
    });
    const status = h.launcher.getStatus();
    expect(status).toEqual({
      state: 'running',
      pid: 1000,
      executablePath: INSTALL.executablePath,
      startedAt: '2026-12-24T12:00:00.000Z',
      external: false,
      characterName: 'My Hero',
      autoRestarts: 0,
    });
    expect(h.statusEvents().map((s) => s.state)).toEqual(['starting', 'running']);
    expect(h.recheckCount).toBe(1);

    // Active session persisted with original start time.
    const active = h.stateStore.get().activeSession as ActiveSessionState;
    expect(active).toMatchObject({
      pid: 1000,
      startedAt: '2026-12-24T12:00:00.000Z',
      characterName: 'My Hero',
      external: false,
      autoRestarts: 0,
      lastSeenAt: '2026-12-24T12:00:00.000Z',
    });

    // Password never appears in logs.
    const allLogs = h.log.all.join('\n');
    expect(allLogs).not.toContain('pw-secret');
    expect(allLogs).toContain('-password [REDACTED]');

    // Launching again while running is rejected.
    expect(await h.launcher.launch()).toEqual({ ok: false, code: 'already_running', error: 'Game is already running' });
    expect(h.spawnCalls).toHaveLength(1);
  });

  it('omits auto-login when the password is missing', async () => {
    const h = createHarness({ password: null });
    h.config.game.autoLogin = true;
    h.config.game.email = 'hero@example.com';
    h.config.game.characterName = 'Hero';
    await launchOk(h);
    expect(h.spawnCalls[0].args).toEqual(['-windowed', '-nosound', '-character', 'Hero']);
  });

  it('appends the auto-login placeholder -character when characterName is blank (live auto-login fix)', async () => {
    const h = createHarness({ password: 'pw-secret' });
    h.config.game.autoLogin = true;
    h.config.game.email = 'hero@example.com';
    expect(h.config.game.characterName).toBe('');
    await launchOk(h);
    expect(h.spawnCalls[0]?.args).toEqual([
      '-windowed',
      '-nosound',
      '-email',
      'hero@example.com',
      '-password',
      'pw-secret',
      '-character',
      AUTO_LOGIN_CHARACTER_PLACEHOLDER,
    ]);
    expect(h.spawnCalls[0]?.args.filter((a) => a === '-character')).toHaveLength(1);
    // Log still redacts the password; the placeholder is safe to log.
    const logText = h.log.all.join('\n');
    expect(logText).not.toContain('pw-secret');
    expect(logText).toContain('-password [REDACTED]');
    expect(logText).toContain(`-character ${AUTO_LOGIN_CHARACTER_PLACEHOLDER}`);

    // restartWithCharacter replaces the placeholder with exactly one override.
    const restart = h.launcher.restartWithCharacter({ characterName: 'Alt Hero' });
    await h.flush();
    h.children[0].emitExit(0);
    const result = await restart;
    expect(result).toEqual({ ok: true, pid: 1001 });
    expect(h.spawnCalls[1]?.args).toEqual([
      '-windowed',
      '-nosound',
      '-email',
      'hero@example.com',
      '-password',
      'pw-secret',
      '-character',
      'Alt Hero',
    ]);
    expect(h.spawnCalls[1]?.args.filter((a) => a === '-character')).toHaveLength(1);
    expect(h.spawnCalls[1]?.args).not.toContain(AUTO_LOGIN_CHARACTER_PLACEHOLDER);
  });

  it('keeps a base-args -character instead of the auto-login placeholder and adds no placeholder when autoLogin is off', async () => {
    const h = createHarness({ password: 'pw' });
    h.config.game.autoLogin = true;
    h.config.game.email = 'hero@example.com';
    h.config.game.characterName = '';
    h.config.game.extraArgs = '-windowed -character PresetHero';
    await launchOk(h);
    expect(h.spawnCalls[0]?.args).toEqual([
      '-windowed',
      '-character',
      'PresetHero',
      '-email',
      'hero@example.com',
      '-password',
      'pw',
    ]);
    expect(h.spawnCalls[0]?.args).not.toContain(AUTO_LOGIN_CHARACTER_PLACEHOLDER);
    h.children[0].emitExit(0);

    const off = createHarness({ password: 'pw' });
    off.config.game.autoLogin = false;
    off.config.game.email = 'hero@example.com';
    off.config.game.characterName = '';
    await launchOk(off);
    expect(off.spawnCalls[0]?.args).toEqual(['-windowed', '-nosound']);
    expect(off.spawnCalls[0]?.args).not.toContain('-character');
  });

  it('selects arguments: argsOverride → presetId → activePresetId → extraArgs', async () => {
    const h = createHarness();
    h.config.game.presets = [
      { id: 'p1', name: 'Active', args: '-windowed -screen 1280x720' },
      { id: 'p2', name: 'Other', args: '-fullscreen' },
    ];
    h.config.game.activePresetId = 'p1';

    await launchOk(h);
    expect(h.spawnCalls[0].args).toEqual(['-windowed', '-screen', '1280x720']);
    h.children[0].emitExit(0);

    await launchOk(h, { presetId: 'p2' });
    expect(h.spawnCalls[1].args).toEqual(['-fullscreen']);
    h.children[1].emitExit(0);

    await launchOk(h, { argsOverride: '-windowed -mute', characterOverride: 'Override Hero', presetId: 'p2' });
    expect(h.spawnCalls[2].args).toEqual(['-windowed', '-mute', '-character', 'Override Hero']);
    h.children[2].emitExit(0);

    h.config.game.activePresetId = null;
    await launchOk(h);
    expect(h.spawnCalls[3].args).toEqual(['-windowed', '-nosound']);
  });

  it('does not duplicate -email when the base args already contain it', async () => {
    const h = createHarness({ password: 'pw' });
    h.config.game.autoLogin = true;
    h.config.game.email = 'hero@example.com';
    h.config.game.extraArgs = '-windowed -email custom@example.com';
    await launchOk(h);
    expect(h.spawnCalls[0].args).toEqual(['-windowed', '-email', 'custom@example.com']);
  });

  it('rejects unbalanced quotes in the launch arguments', async () => {
    const h = createHarness();
    h.launcher.init();
    const result = await h.launcher.launch({ argsOverride: '-windowed "broken' });
    expect(result).toEqual({ ok: false, code: 'invalid_args', error: 'Unbalanced quotes in launch arguments' });
    expect(h.spawnCalls).toHaveLength(0);
    expect(h.launcher.getStatus().state).toBe('stopped');
  });

  it('handles spawn errors without leaving the state machine stuck', async () => {
    const h = createHarness({ autoSpawnFails: true });
    h.launcher.init();
    const result = await h.launcher.launch();
    expect(result.ok).toBe(false);
    expect(result.code).toBe('spawn_failed');
    expect(result.error).toContain('ENOENT');
    expect(h.launcher.getStatus().state).toBe('stopped');
    expect(h.statusEvents().map((s) => s.state)).toEqual(['starting', 'stopped']);
    expect(h.stateStore.get().activeSession).toBeUndefined();
    expect(h.launcher.getSessions()).toEqual([]);
  });

  it('aborts launch when the mods pre-launch hook fails', async () => {
    const h = createHarness({ onBeforeLaunch: async () => ({ ok: false, error: 'Loadout apply failed' }) });
    h.launcher.init();
    const result = await h.launcher.launch();
    expect(result).toEqual({ ok: false, code: 'mods_apply_failed', error: 'Loadout apply failed' });
    expect(h.spawnCalls).toHaveLength(0);
    expect(h.launcher.getStatus().state).toBe('stopped');
  });

  it('runs the pre-launch hook when it succeeds', async () => {
    const hook = vi.fn(async () => ({ ok: true }));
    const h = createHarness({ onBeforeLaunch: hook });
    await launchOk(h);
    expect(hook).toHaveBeenCalledTimes(1);
    expect(h.spawnCalls).toHaveLength(1);
  });
});

describe('GameLauncher – sessions and exit handling', () => {
  it('records a normal session on exit code 0 and clears the active session', async () => {
    const h = createHarness();
    await launchOk(h);
    h.advanceClock(90_000);
    h.children[0].emitExit(0);

    const sessions = h.launcher.getSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      startedAt: '2026-12-24T12:00:00.000Z',
      endedAt: '2026-12-24T12:01:30.000Z',
      durationSeconds: 90,
      reason: 'normal',
      exitCode: 0,
    });
    expect(sessions[0].id).toBeTruthy();
    expect(h.launcher.getStatus()).toMatchObject({ state: 'stopped', pid: null, startedAt: null, external: false, autoRestarts: 0 });
    expect(h.stateStore.get().activeSession).toBeUndefined();
    expect(h.events.some((e) => e.event === 'game:session-ended')).toBe(true);
    expect(h.statusEvents().at(-1)?.state).toBe('stopped');
    const onDisk = JSON.parse(readFileSync(join(dir, 'sessions.json'), 'utf8')) as PlaySession[];
    expect(onDisk).toHaveLength(1);
    expect(onDisk[0].durationSeconds).toBe(90);
  });

  it('auto-restarts crashes after 10 s then 30 s (max 2) and stops afterwards', async () => {
    const h = createHarness();
    await launchOk(h);

    // First crash
    h.advanceClock(30_000);
    h.children[0].emitExit(1);
    expect(h.launcher.getSessions()[0]).toMatchObject({ reason: 'crash', exitCode: 1, durationSeconds: 30 });
    expect(h.launcher.getStatus()).toMatchObject({ state: 'stopped', autoRestarts: 1 });
    expect(h.statusEvents().at(-1)).toMatchObject({ state: 'stopped', autoRestarts: 1 });

    await h.advance(9_999);
    expect(h.spawnCalls).toHaveLength(1);
    await h.advance(1);
    await h.flush();
    expect(h.spawnCalls).toHaveLength(2);
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', pid: 1001, autoRestarts: 1 });

    // Second crash → 30 s delay
    h.advanceClock(10_000);
    h.children[1].emitExit(2);
    expect(h.launcher.getStatus()).toMatchObject({ state: 'stopped', autoRestarts: 2 });
    await h.advance(10_000);
    expect(h.spawnCalls).toHaveLength(2); // no relaunch after 10 s the second time
    await h.advance(20_000);
    await h.flush();
    expect(h.spawnCalls).toHaveLength(3);
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', pid: 1002, autoRestarts: 2 });

    // Third crash → limit reached, no further restart
    h.advanceClock(5_000);
    h.children[2].emitExit(3);
    expect(h.launcher.getStatus()).toMatchObject({ state: 'stopped', autoRestarts: 0 });
    await h.advance(120_000);
    expect(h.spawnCalls).toHaveLength(3);
    expect(h.launcher.getSessions().map((s) => s.reason)).toEqual(['crash', 'crash', 'crash']);
  });

  it('does not auto-restart when disabled or maxAutoRestarts is 0', async () => {
    const h = createHarness();
    h.config.game.autoRestartOnCrash = false;
    await launchOk(h);
    h.children[0].emitExit(1);
    await h.advance(60_000);
    expect(h.spawnCalls).toHaveLength(1);
    expect(h.launcher.getStatus().autoRestarts).toBe(0);

    h.config.game.autoRestartOnCrash = true;
    h.config.game.maxAutoRestarts = 0;
    await launchOk(h);
    h.children[1].emitExit(1);
    await h.advance(60_000);
    expect(h.spawnCalls).toHaveLength(2);
  });

  it('manual stop: graceful kill, forced kill after 4 s grace, session reason stopped, no restart', async () => {
    const h = createHarness();
    await launchOk(h);
    h.advanceClock(20_000);
    expect(h.launcher.stop()).toEqual({ ok: true });
    expect(h.launcher.getStatus().state).toBe('stopping');
    expect(h.killProcess).toHaveBeenCalledWith(1000, false);
    expect(h.statusEvents().map((s) => s.state)).toEqual(['starting', 'running', 'stopping']);

    await h.advance(3_999);
    expect(h.killProcess).toHaveBeenCalledTimes(1);
    await h.advance(1);
    expect(h.killProcess).toHaveBeenLastCalledWith(1000, true);
    expect(h.children[0].killCalls).toContain('SIGKILL');

    h.advanceClock(1_000);
    h.children[0].emitExit(null, 'SIGKILL');
    const session = h.launcher.getSessions()[0];
    expect(session).toMatchObject({ reason: 'stopped', exitCode: null, durationSeconds: 25 });
    expect(h.launcher.getStatus().state).toBe('stopped');
    await h.advance(60_000);
    expect(h.spawnCalls).toHaveLength(1);
  });

  it('manual stop does not force-kill when the process exits within the grace period', async () => {
    const h = createHarness();
    await launchOk(h);
    h.launcher.stop();
    h.children[0].emitExit(0);
    expect(h.launcher.getSessions()[0]).toMatchObject({ reason: 'stopped', exitCode: 0 });
    await h.advance(10_000);
    expect(h.killProcess).toHaveBeenCalledTimes(1);
    expect(h.killProcess).toHaveBeenCalledWith(1000, false);
  });

  it('stop() errors when nothing is running, and cancels a pending auto-restart', async () => {
    const h = createHarness();
    h.launcher.init();
    expect(h.launcher.stop()).toEqual({ ok: false, error: 'Game is not running' });

    await launchOk(h);
    h.children[0].emitExit(1);
    expect(h.launcher.getStatus().autoRestarts).toBe(1);
    expect(h.launcher.stop()).toEqual({ ok: true });
    expect(h.launcher.getStatus()).toMatchObject({ state: 'stopped', autoRestarts: 0 });
    await h.advance(60_000);
    expect(h.spawnCalls).toHaveLength(1);
    expect(h.launcher.stop()).toEqual({ ok: false, error: 'Game is not running' });
  });

  it('a manual launch cancels a pending auto-restart and resets the chain counter', async () => {
    const h = createHarness();
    await launchOk(h);
    h.children[0].emitExit(1);
    expect(h.launcher.getStatus().autoRestarts).toBe(1);
    const second = await h.launcher.launch();
    expect(second.ok).toBe(true);
    expect(h.launcher.getStatus().autoRestarts).toBe(0);
    await h.advance(60_000);
    expect(h.spawnCalls).toHaveLength(2);
    expect(h.children[1].pid).toBe(1001);
  });
});

describe('GameLauncher – GWToolbox side launch', () => {
  const toolbox: ToolboxState = {
    installed: true,
    enabled: true,
    exePath: 'C:\\Tools\\gwtoolbox\\GWToolbox.exe',
  };

  it('starts GWToolbox 2.5 s after the game and cleans it up when the game ends', async () => {
    const h = createHarness({ toolbox });
    await launchOk(h);
    expect(h.spawnCalls).toHaveLength(1);
    await h.advance(2_499);
    expect(h.spawnCalls).toHaveLength(1);
    await h.advance(1);
    expect(h.spawnCalls).toHaveLength(2);
    expect(h.spawnCalls[1]).toMatchObject({
      command: 'C:\\Tools\\gwtoolbox\\GWToolbox.exe',
      args: ['/localdll', '/pid', '1000'],
      options: { cwd: 'C:\\Tools\\gwtoolbox', detached: true, stdio: 'ignore' },
    });
    expect(h.children[1].unrefCalled).toBe(true);
    expect(h.log.infos.some((line) => line.includes('Launched GWToolbox (pid 1001)') && line.includes('/pid 1000'))).toBe(true);

    h.children[0].emitExit(0);
    expect(h.killProcess).toHaveBeenCalledWith(1001, true);
  });

  it('logs a non-fatal warning on non-zero GWToolbox launcher exit and forgets the exited launcher', async () => {
    const h = createHarness({ toolbox });
    await launchOk(h);
    await h.advance(2_500);
    expect(h.spawnCalls).toHaveLength(2);
    expect(h.spawnCalls[1].args).toEqual(['/localdll', '/pid', '1000']);
    const toolboxChild = h.children[1];

    toolboxChild.emitExit(5);
    expect(h.log.warns).toContain('GWToolbox launcher exited with code 5');
    expect(h.launcher.getStatus().state).toBe('running');

    // Launcher normally exits 0 after injecting: no warning, and game-end cleanup does not
    // target its (possibly reused) pid because toolboxChild was cleared on exit.
    toolboxChild.emitExit(0);
    expect(h.log.warns.filter((line) => line.includes('GWToolbox launcher exited'))).toHaveLength(1);
    h.children[0].emitExit(0);
    expect(h.killProcess).not.toHaveBeenCalledWith(1001, true);
  });

  it('keeps a GWToolbox spawn error non-fatal and leaves the game running', async () => {
    const h = createHarness({ toolbox });
    await launchOk(h);
    await h.advance(2_500);
    h.children[1].emit('error', new Error('spawn GWToolbox EACCES'));
    expect(h.log.warns.some((line) => line.includes('GWToolbox could not be started'))).toBe(true);
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', pid: 1000 });
  });

  it('passes REFBRIDGE_NO_HOOKS=1 to owned Gw.exe only when GWToolbox is installed and enabled', async () => {
    const enabled = createHarness({ toolbox });
    await launchOk(enabled);
    const env = enabled.spawnCalls[0].options.env;
    expect(env?.REFBRIDGE_NO_HOOKS).toBe('1');
    expect(env?.GW_REFORGED_DISABLE_EXTERNAL).toBe('1');
    // Only Gw.exe receives the hookless env; the GWToolbox launcher spawn is unchanged.
    expect(enabled.spawnCalls[0].args).toEqual(['-windowed', '-nosound']);
    await enabled.advance(2_500);
    expect(enabled.spawnCalls[1].args).toEqual(['/localdll', '/pid', '1000']);
    expect(enabled.spawnCalls[1].options.env).toBeUndefined();

    const disabled = createHarness({ toolbox: { ...toolbox, enabled: false } });
    await launchOk(disabled);
    expect(disabled.spawnCalls[0].options.env).toBeUndefined();

    const notInstalled = createHarness({ toolbox: { ...toolbox, installed: false } });
    await launchOk(notInstalled);
    expect(notInstalled.spawnCalls[0].options.env).toBeUndefined();

    const noExe = createHarness({ toolbox: { ...toolbox, exePath: null } });
    await launchOk(noExe);
    expect(noExe.spawnCalls[0].options.env).toBeUndefined();

    const throwing = createHarness({ toolbox, toolboxThrows: true });
    await launchOk(throwing);
    expect(throwing.spawnCalls[0].options.env).toBeUndefined();
  });

  it('preserves a user-set REFBRIDGE_NO_HOOKS from process.env or options.env', async () => {
    vi.stubEnv('REFBRIDGE_NO_HOOKS', '0');
    const fromProcess = createHarness({ toolbox });
    await launchOk(fromProcess);
    expect(fromProcess.spawnCalls[0].options.env?.REFBRIDGE_NO_HOOKS).toBe('0');

    const fromOptions = createHarness({
      toolbox,
      env: { GW_REFORGED_DISABLE_EXTERNAL: '1', REFBRIDGE_NO_HOOKS: 'custom' },
    });
    await launchOk(fromOptions);
    expect(fromOptions.spawnCalls[0].options.env?.REFBRIDGE_NO_HOOKS).toBe('custom');
  });

  it('does not start GWToolbox when disabled or when the game exits before 2.5 s', async () => {
    const disabled = createHarness({ toolbox: { ...toolbox, enabled: false } });
    await launchOk(disabled);
    await disabled.advance(3_000);
    expect(disabled.spawnCalls).toHaveLength(1);

    const early = createHarness({ toolbox });
    await launchOk(early);
    await early.advance(1_000);
    early.children[0].emitExit(0);
    await early.advance(5_000);
    expect(early.spawnCalls).toHaveLength(1);
  });
});

describe('GameLauncher – external process adoption & stop', () => {
  it('does not poll tasklist when GW_REFORGED_DISABLE_EXTERNAL=1', async () => {
    const h = createHarness();
    h.listProcesses.mockReturnValue([4321]);
    h.launcher.init();
    await h.advance(20_000);
    expect(h.listProcesses).not.toHaveBeenCalled();
    expect(h.launcher.getStatus().state).toBe('stopped');
  });

  it('adopts an externally started Gw.exe and ends the session when it disappears', async () => {
    const h = createHarness({ external: true });
    h.listProcesses.mockReturnValue([4321]);
    h.launcher.init();
    await h.advance(4_000);
    expect(h.launcher.getStatus()).toMatchObject({
      state: 'running',
      pid: 4321,
      external: true,
      startedAt: '2026-12-24T12:00:04.000Z',
      characterName: null,
    });
    expect(h.stateStore.get().activeSession).toMatchObject({ pid: 4321, external: true });

    h.listProcesses.mockReturnValue([]);
    await h.advance(4_000);
    expect(h.launcher.getStatus()).toMatchObject({ state: 'stopped', pid: null });
    const session = h.launcher.getSessions()[0];
    expect(session).toMatchObject({ reason: 'normal', exitCode: null, durationSeconds: 4 });
    expect(h.stateStore.get().activeSession).toBeUndefined();

    // External sessions never auto-restart.
    await h.advance(60_000);
    expect(h.launcher.getStatus().state).toBe('stopped');
    expect(h.spawnCalls).toHaveLength(0);
  });

  it('stops an external process with a forced kill and records reason stopped', async () => {
    const h = createHarness({ external: true });
    h.listProcesses.mockReturnValue([5555]);
    h.launcher.init();
    await h.advance(4_000);
    h.advanceClock(6_000);
    expect(h.launcher.stop()).toEqual({ ok: true });
    expect(h.launcher.getStatus().state).toBe('stopping');
    expect(h.killProcess).toHaveBeenCalledWith(5555, true);

    h.listProcesses.mockReturnValue([]);
    await h.advance(4_000);
    expect(h.launcher.getStatus().state).toBe('stopped');
    expect(h.launcher.getSessions()[0]).toMatchObject({ reason: 'stopped', durationSeconds: 10 });
  });

  it('heartbeat updates activeSession.lastSeenAt while running', async () => {
    const h = createHarness();
    await launchOk(h);
    h.listProcesses.mockReturnValue([]);
    await h.advance(8_000);
    expect(h.stateStore.get().activeSession?.lastSeenAt).toBe('2026-12-24T12:00:08.000Z');
  });

  it('skips the external process probe while an owned game is running (heartbeat + child exit still work)', async () => {
    const h = createHarness({ external: true });
    h.listProcesses.mockReturnValue([]);
    await launchOk(h);
    h.listProcesses.mockClear();
    await h.advance(12_000);
    // Owned game running: no external tasklist probe on any of the three monitor ticks.
    expect(h.listProcesses).not.toHaveBeenCalled();
    expect(h.stateStore.get().activeSession?.lastSeenAt).toBe('2026-12-24T12:00:12.000Z');
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', external: false });
    // The child's exit event still ends the owned session.
    h.children[0].emitExit(0);
    await h.flush();
    expect(h.launcher.getStatus().state).toBe('stopped');
    // Once stopped again, external detection probes resume.
    h.listProcesses.mockReturnValue([]);
    await h.advance(4_000);
    expect(h.listProcesses).toHaveBeenCalledTimes(1);
    h.launcher.dispose();
  });

  it('async monitor probe is single-flight, applies on completion and drops stale results', async () => {
    const pending: Array<(r: ProcessProbeResult) => void> = [];
    const asyncProbe = vi.fn((done: (r: ProcessProbeResult) => void) => {
      pending.push(done);
    });
    const syncProbe = vi.fn<() => ProcessProbeResult>(() => ({ ok: true, pids: [4321] }));
    const h = createHarness({ external: true, probeProcesses: syncProbe, probeProcessesAsync: asyncProbe });
    h.launcher.init();
    await h.advance(4_000);
    expect(asyncProbe).toHaveBeenCalledTimes(1);
    expect(syncProbe).not.toHaveBeenCalled(); // monitor tick uses the async probe

    // Tick while the probe is in flight is skipped (single-flight).
    await h.advance(4_000);
    expect(asyncProbe).toHaveBeenCalledTimes(1);
    expect(pending).toHaveLength(1);

    // Completion applies the result: external pid is adopted at completion time.
    pending.shift()!({ ok: true, pids: [4321] });
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', pid: 4321, external: true });
    expect(h.stateStore.get().activeSession).toMatchObject({ pid: 4321, external: true });

    // Next tick probes again while external; then the user stops the game before it returns.
    await h.advance(4_000);
    expect(asyncProbe).toHaveBeenCalledTimes(2);
    const stale = pending.shift()!;
    h.launcher.stop();
    expect(h.launcher.getStatus().state).toBe('stopping');
    // Stale "process gone" result from the running snapshot must be dropped (state changed).
    stale({ ok: true, pids: [] });
    expect(h.launcher.getStatus().state).toBe('stopping');
    expect(h.launcher.getSessions()).toEqual([]);
    expect(h.stateStore.get().activeSession).toBeDefined();

    // A fresh probe started in the stopping state finalizes the external session as stopped.
    await h.advance(4_000);
    expect(asyncProbe).toHaveBeenCalledTimes(3);
    pending.shift()!({ ok: true, pids: [] });
    expect(h.launcher.getStatus().state).toBe('stopped');
    const sessions = h.launcher.getSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ reason: 'stopped', exitCode: null, durationSeconds: 8 });
    expect(h.stateStore.get().activeSession).toBeUndefined();
    h.launcher.dispose();
  });

  it('drops an in-flight external probe result when an owned game was launched in the meantime', async () => {
    const pending: Array<(r: ProcessProbeResult) => void> = [];
    const asyncProbe = vi.fn((done: (r: ProcessProbeResult) => void) => {
      pending.push(done);
    });
    const h = createHarness({
      external: true,
      probeProcesses: () => ({ ok: true, pids: [9999] }),
      probeProcessesAsync: asyncProbe,
    });
    h.launcher.init();
    await h.advance(4_000);
    expect(asyncProbe).toHaveBeenCalledTimes(1);
    const stale = pending.shift()!;

    // User starts our own game via the launcher while tasklist is still in flight.
    const result = await h.launcher.launch();
    expect(result.ok).toBe(true);
    await h.flush();
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', external: false });
    const ownedPid = h.launcher.getStatus().pid;

    // Stale result reporting some Gw.exe pid must not replace the owned session or mark it external.
    stale({ ok: true, pids: [9999] });
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', external: false, pid: ownedPid });
    expect(h.stateStore.get().activeSession).toMatchObject({ pid: ownedPid, external: false });

    // Owned game running → no further external probes until it exits.
    await h.advance(12_000);
    expect(asyncProbe).toHaveBeenCalledTimes(1);
    h.children[0].emitExit(0);
    await h.flush();
    expect(h.launcher.getStatus().state).toBe('stopped');

    // Stopped again → probing resumes (and a failed async probe fails closed without adopting).
    await h.advance(4_000);
    expect(asyncProbe).toHaveBeenCalledTimes(2);
    pending.shift()!({ ok: false, error: 'tasklist timed out' });
    expect(h.launcher.getStatus().state).toBe('stopped');
    expect(h.log.warns.some((w) => /could not verify gw\.exe processes/i.test(w))).toBe(true);
    h.launcher.dispose();
  });
});

describe('GameLauncher – active session reconciliation', () => {
  const savedSession: ActiveSessionState = {
    pid: 777,
    startedAt: '2026-12-24T10:00:00.000Z',
    characterName: 'Hero',
    external: false,
    autoRestarts: 1,
    lastSeenAt: '2026-12-24T11:00:00.000Z',
  };

  it('resumes a still-running session with its original start time (marked external)', () => {
    const h = createHarness({ initialClock: '2026-12-24T12:00:00.000Z' });
    h.stateStore.update((draft) => {
      draft.activeSession = { ...savedSession };
    });
    h.isPidAlive.mockReturnValue(true);
    h.launcher.init();

    expect(h.isPidAlive).toHaveBeenCalledWith(777);
    expect(h.launcher.getStatus()).toMatchObject({
      state: 'running',
      pid: 777,
      external: true,
      startedAt: '2026-12-24T10:00:00.000Z',
      characterName: 'Hero',
      autoRestarts: 1,
    });
    expect(h.launcher.getSessions()).toEqual([]);
    expect(h.stateStore.get().activeSession).toMatchObject({ pid: 777, lastSeenAt: '2026-12-24T12:00:00.000Z', external: true });
    expect(h.spawnCalls).toHaveLength(0);
    expect(h.killProcess).not.toHaveBeenCalled();

    // When the process later disappears (monitor tick / stop), the session is recorded from the original start.
    h.launcher.stop();
    expect(h.killProcess).toHaveBeenCalledWith(777, true);
  });

  it('finalizes a vanished session with endedAt = lastSeenAt and reason unknown', () => {
    const h = createHarness({ initialClock: '2026-12-24T12:00:00.000Z' });
    h.stateStore.update((draft) => {
      draft.activeSession = { ...savedSession };
    });
    h.isPidAlive.mockReturnValue(false);
    h.launcher.init();

    expect(h.launcher.getStatus().state).toBe('stopped');
    const sessions = h.launcher.getSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      startedAt: '2026-12-24T10:00:00.000Z',
      endedAt: '2026-12-24T11:00:00.000Z',
      durationSeconds: 3600,
      reason: 'unknown',
      exitCode: null,
      characterName: 'Hero',
    });
    expect(h.stateStore.get().activeSession).toBeUndefined();
    expect(h.spawnCalls).toHaveLength(0);
    expect(h.killProcess).not.toHaveBeenCalled();
    const onDisk = JSON.parse(readFileSync(join(dir, 'sessions.json'), 'utf8')) as PlaySession[];
    expect(onDisk).toHaveLength(1);
  });

  it('defers reconciliation when the liveness probe is unknown (null) and resumes the same session on a later successful probe', async () => {
    const probe = vi.fn<() => ProcessProbeResult>(() => ({ ok: true, pids: [777] }));
    const h = createHarness({ external: true, probeProcesses: probe, initialClock: '2026-12-24T12:00:00.000Z' });
    h.stateStore.update((draft) => {
      draft.activeSession = { ...savedSession };
    });
    // First startup probe fails (unknown), the next monitor probe reports the process still alive.
    h.isPidAlive.mockReturnValueOnce(null).mockReturnValueOnce(true).mockReturnValue(true);
    h.launcher.init();

    // Unknown probe must NOT finalize the persisted session or adopt a new one.
    expect(h.launcher.getStatus().state).toBe('stopped');
    expect(h.launcher.getSessions()).toEqual([]);
    expect(h.stateStore.get().activeSession).toMatchObject({
      pid: 777,
      startedAt: '2026-12-24T10:00:00.000Z',
      lastSeenAt: '2026-12-24T11:00:00.000Z',
    });
    expect(h.log.warns.some((w) => /deferring reconciliation/i.test(w))).toBe(true);

    // Later successful probe resolves the pending session with its original start time.
    await h.advance(4_000);
    expect(h.isPidAlive).toHaveBeenCalledTimes(2);
    expect(h.launcher.getStatus()).toMatchObject({
      state: 'running',
      pid: 777,
      external: true,
      startedAt: '2026-12-24T10:00:00.000Z',
      characterName: 'Hero',
    });
    expect(h.launcher.getSessions()).toEqual([]);
    expect(h.stateStore.get().activeSession).toMatchObject({
      pid: 777,
      startedAt: '2026-12-24T10:00:00.000Z',
      lastSeenAt: '2026-12-24T12:00:04.000Z',
    });

    // Further ticks must not re-adopt or split the session.
    await h.advance(8_000);
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', pid: 777, startedAt: '2026-12-24T10:00:00.000Z' });
    expect(h.launcher.getSessions()).toEqual([]);
    expect(h.spawnCalls).toHaveLength(0);

    // When the process finally disappears, exactly one session is recorded from the original start.
    probe.mockReturnValue({ ok: true, pids: [] });
    await h.advance(4_000);
    const sessions = h.launcher.getSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      startedAt: '2026-12-24T10:00:00.000Z',
      endedAt: '2026-12-24T12:00:16.000Z',
      durationSeconds: 7216,
      reason: 'normal',
    });
    expect(h.stateStore.get().activeSession).toBeUndefined();
  });

  it('defers reconciliation when the liveness probe throws and finalizes only once a probe conclusively says gone', async () => {
    const h = createHarness({ initialClock: '2026-12-24T12:00:00.000Z' });
    h.stateStore.update((draft) => {
      draft.activeSession = { ...savedSession };
    });
    h.isPidAlive.mockImplementationOnce(() => {
      throw new Error('tasklist timeout');
    });
    h.isPidAlive.mockReturnValueOnce(false);
    h.launcher.init();
    expect(h.launcher.getStatus().state).toBe('stopped');
    expect(h.launcher.getSessions()).toEqual([]);
    expect(h.stateStore.get().activeSession?.pid).toBe(777);

    // Next probe succeeds and conclusively reports the process gone → finalize with heartbeat.
    await h.advance(4_000);
    const sessions = h.launcher.getSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      startedAt: '2026-12-24T10:00:00.000Z',
      endedAt: '2026-12-24T11:00:00.000Z',
      durationSeconds: 3600,
      reason: 'unknown',
    });
    expect(h.stateStore.get().activeSession).toBeUndefined();
  });

  it('persistently failing probe keeps the persisted session pending: no finalization, no adoption, no split', async () => {
    const probe = vi.fn<() => ProcessProbeResult>(() => ({ ok: true, pids: [777] }));
    const h = createHarness({ external: true, probeProcesses: probe, initialClock: '2026-12-24T12:00:00.000Z' });
    h.stateStore.update((draft) => {
      draft.activeSession = { ...savedSession };
    });
    h.isPidAlive.mockReturnValue(null);
    h.launcher.init();
    await h.advance(20_000);

    // Even though the monitor's tasklist probe sees pid 777, it must not adopt it as a NEW session.
    expect(h.launcher.getStatus().state).toBe('stopped');
    expect(h.launcher.getSessions()).toEqual([]);
    expect(h.spawnCalls).toHaveLength(0);
    expect(h.killProcess).not.toHaveBeenCalled();
    expect(h.stateStore.get().activeSession).toMatchObject({
      pid: 777,
      startedAt: '2026-12-24T10:00:00.000Z',
      lastSeenAt: '2026-12-24T11:00:00.000Z',
    });
    // Launching while reconciliation is unresolved is refused instead of risking a split session.
    expect(await h.launcher.launch()).toMatchObject({ ok: false, code: 'already_running' });
    expect(h.spawnCalls).toHaveLength(0);

    // Probe recovers and reports gone → the single persisted session is finalized with its heartbeat.
    h.isPidAlive.mockReturnValue(false);
    await h.advance(4_000);
    expect(h.launcher.getSessions()).toHaveLength(1);
    expect(h.launcher.getSessions()[0]).toMatchObject({
      startedAt: '2026-12-24T10:00:00.000Z',
      endedAt: '2026-12-24T11:00:00.000Z',
      durationSeconds: 3600,
      reason: 'unknown',
    });
    expect(h.stateStore.get().activeSession).toBeUndefined();
  });

  it('default win32 liveness probe (tasklist) failing once is tri-state unknown, not "session gone"', async () => {
    const saved: ActiveSessionState = {
      pid: 777,
      startedAt: '2026-12-24T10:00:00.000Z',
      characterName: 'Hero',
      external: false,
      autoRestarts: 1,
      lastSeenAt: '2026-12-24T11:00:00.000Z',
    };
    const probe = vi
      .fn<() => ProcessProbeResult>()
      .mockReturnValueOnce({ ok: false, error: 'tasklist timed out' })
      .mockReturnValue({ ok: true, pids: [777] });
    const h = createHarness({
      external: true,
      probeProcesses: probe,
      useDefaultPidAlive: true,
      initialClock: '2026-12-24T12:00:00.000Z',
    });
    h.stateStore.update((draft) => {
      draft.activeSession = { ...saved };
    });
    h.launcher.init();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(h.launcher.getStatus().state).toBe('stopped');
    expect(h.launcher.getSessions()).toEqual([]);
    expect(h.stateStore.get().activeSession).toMatchObject({ pid: 777, startedAt: saved.startedAt });

    // Next successful tasklist probe resumes the SAME session (original startedAt, no new session).
    await h.advance(4_000);
    expect(h.launcher.getStatus()).toMatchObject({
      state: 'running',
      pid: 777,
      external: true,
      startedAt: saved.startedAt,
      characterName: 'Hero',
      autoRestarts: 1,
    });
    expect(h.launcher.getSessions()).toEqual([]);
    expect(h.stateStore.get().activeSession).toMatchObject({ pid: 777, startedAt: saved.startedAt });

    // No duplicate adoption on later ticks while the process is still listed.
    await h.advance(8_000);
    expect(h.launcher.getSessions()).toEqual([]);
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', pid: 777, startedAt: saved.startedAt });

    // Persistent probe failure after resume: monitor tick is skipped, session stays active.
    probe.mockReturnValue({ ok: false, error: 'tasklist timed out' });
    await h.advance(8_000);
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', pid: 777, startedAt: saved.startedAt });
    expect(h.launcher.getSessions()).toEqual([]);

    // Probe recovers with no process → finalized once from the original start time.
    probe.mockReturnValue({ ok: true, pids: [] });
    await h.advance(4_000);
    expect(h.launcher.getSessions()).toHaveLength(1);
    expect(h.launcher.getSessions()[0]).toMatchObject({
      startedAt: saved.startedAt,
      endedAt: '2026-12-24T12:00:24.000Z',
      reason: 'normal',
    });
    expect(h.stateStore.get().activeSession).toBeUndefined();
  });

  it('quit while playing keeps activeSession with the final heartbeat and records no session yet', async () => {
    const h = createHarness();
    await launchOk(h);
    h.advanceClock(45_000);
    h.launcher.dispose();
    const active = h.stateStore.get().activeSession;
    expect(active).toBeDefined();
    expect(active?.lastSeenAt).toBe('2026-12-24T12:00:45.000Z');
    expect(active?.startedAt).toBe('2026-12-24T12:00:00.000Z');
    expect(h.launcher.getSessions()).toEqual([]);
    expect(h.children[0].unrefCalled).toBe(true);

    // After dispose the exit event is ignored (no session recorded, no kill).
    const eventsBefore = h.events.length;
    h.children[0].emitExit(0);
    expect(h.launcher.getSessions()).toEqual([]);
    expect(h.events.length).toBe(eventsBefore);
    expect(h.killProcess).not.toHaveBeenCalled();

    // A fresh launcher on the same state dir finds the process gone → finalizes with the heartbeat.
    const second = new GameLauncher({
      userDataPath: dir,
      getConfig: () => h.config,
      stateStore: h.stateStore,
      detect: h.detect,
      getGamePassword: () => null,
      emit: () => undefined,
      platform: 'win32',
      env: { GW_REFORGED_DISABLE_EXTERNAL: '1' },
      isPidAlive: () => false,
      now: () => new Date('2026-12-24T12:05:00.000Z'),
    });
    second.init();
    const sessions = second.getSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      startedAt: '2026-12-24T12:00:00.000Z',
      endedAt: '2026-12-24T12:00:45.000Z',
      durationSeconds: 45,
      reason: 'unknown',
    });
    second.dispose();
  });
});

describe('GameLauncher – P2-1 reconciliation event emission', () => {
  const savedSession: ActiveSessionState = {
    pid: 777,
    startedAt: '2026-12-24T10:00:00.000Z',
    characterName: 'Hero',
    external: false,
    autoRestarts: 1,
    lastSeenAt: '2026-12-24T11:00:00.000Z',
  };

  function seedActive(h: Harness): void {
    h.stateStore.update((draft) => {
      draft.activeSession = { ...savedSession };
    });
  }

  function sessionEndedEvents(h: Harness): PlaySession[] {
    return h.events.filter((e) => e.event === 'game:session-ended').map((e) => e.payload as PlaySession);
  }

  it('immediate startup resume emits game:status before init returns so the tray sees the running state', () => {
    const h = createHarness({ initialClock: '2026-12-24T12:00:00.000Z' });
    seedActive(h);
    h.isPidAlive.mockReturnValue(true);
    expect(h.statusEvents()).toEqual([]);
    h.launcher.init();
    const statuses = h.statusEvents();
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toMatchObject({
      state: 'running',
      pid: 777,
      external: true,
      startedAt: '2026-12-24T10:00:00.000Z',
      characterName: 'Hero',
    });
    expect(sessionEndedEvents(h)).toEqual([]);
    expect(h.launcher.getSessions()).toEqual([]);
  });

  it('deferred resume via monitor tick emits game:status once with original startedAt and no duplicate events', async () => {
    const h = createHarness({ initialClock: '2026-12-24T12:00:00.000Z' });
    seedActive(h);
    h.isPidAlive.mockReturnValueOnce(null).mockReturnValue(true);
    h.launcher.init();
    expect(h.statusEvents()).toEqual([]); // still pending: no state transition yet

    await h.advance(4_000);
    const statuses = h.statusEvents();
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toMatchObject({
      state: 'running',
      pid: 777,
      external: true,
      startedAt: '2026-12-24T10:00:00.000Z',
      characterName: 'Hero',
    });
    expect(sessionEndedEvents(h)).toEqual([]);
    expect(h.launcher.getSessions()).toEqual([]);

    // Further ticks keep the same session without emitting duplicate status events.
    await h.advance(8_000);
    expect(h.statusEvents()).toHaveLength(1);
    expect(sessionEndedEvents(h)).toEqual([]);
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', pid: 777, startedAt: savedSession.startedAt });
  });

  it('deferred finalize via monitor tick emits game:session-ended with the recorded session and a stopped status', async () => {
    const h = createHarness({ initialClock: '2026-12-24T12:00:00.000Z' });
    seedActive(h);
    h.isPidAlive.mockReturnValueOnce(null).mockReturnValue(false);
    h.launcher.init();
    expect(h.events).toEqual([]);

    await h.advance(4_000);
    const ended = sessionEndedEvents(h);
    expect(ended).toHaveLength(1);
    expect(ended[0]).toMatchObject({
      startedAt: '2026-12-24T10:00:00.000Z',
      endedAt: '2026-12-24T11:00:00.000Z',
      durationSeconds: 3600,
      reason: 'unknown',
      exitCode: null,
      characterName: 'Hero',
    });
    expect(h.launcher.getSessions()).toEqual(ended);
    const statuses = h.statusEvents();
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toMatchObject({ state: 'stopped', pid: null });
    expect(h.stateStore.get().activeSession).toBeUndefined();

    // Later ticks do nothing (no duplicate session-ended/status events).
    await h.advance(8_000);
    expect(sessionEndedEvents(h)).toHaveLength(1);
    expect(h.statusEvents()).toHaveLength(1);
    expect(h.launcher.getSessions()).toHaveLength(1);
  });

  it('launch() resolving a pending probe to alive emits the running status and returns already_running', async () => {
    const h = createHarness({ initialClock: '2026-12-24T12:00:00.000Z' });
    seedActive(h);
    h.isPidAlive.mockReturnValueOnce(null).mockReturnValue(true);
    h.launcher.init();
    expect(h.statusEvents()).toEqual([]);

    const result = await h.launcher.launch();
    expect(result).toMatchObject({ ok: false, code: 'already_running' });
    expect(h.launcher.getStatus()).toMatchObject({
      state: 'running',
      pid: 777,
      external: true,
      startedAt: '2026-12-24T10:00:00.000Z',
    });
    const statuses = h.statusEvents();
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toMatchObject({ state: 'running', pid: 777, startedAt: '2026-12-24T10:00:00.000Z' });
    expect(sessionEndedEvents(h)).toEqual([]);
    expect(h.launcher.getSessions()).toEqual([]);
    expect(h.spawnCalls).toHaveLength(0);
  });

  it('launch() resolving a pending probe to gone emits session-ended/stopped and then continues a normal launch', async () => {
    const h = createHarness({ initialClock: '2026-12-24T12:00:00.000Z' });
    seedActive(h);
    h.isPidAlive.mockReturnValueOnce(null).mockReturnValue(false);
    h.launcher.init();
    expect(h.statusEvents()).toEqual([]);

    const result = await h.launcher.launch();
    expect(result).toEqual({ ok: true, pid: 1000 });
    expect(h.spawnCalls).toHaveLength(1);
    const ended = sessionEndedEvents(h);
    expect(ended).toHaveLength(1);
    expect(ended[0]).toMatchObject({
      startedAt: '2026-12-24T10:00:00.000Z',
      endedAt: '2026-12-24T11:00:00.000Z',
      durationSeconds: 3600,
      reason: 'unknown',
    });
    expect(h.launcher.getSessions()).toHaveLength(1);
    expect(h.launcher.getSessions()[0]).toMatchObject({ id: ended[0].id, startedAt: savedSession.startedAt });
    expect(h.statusEvents().map((s) => s.state)).toEqual(['stopped', 'starting', 'running']);
    expect(h.statusEvents().at(-1)).toMatchObject({ state: 'running', pid: 1000 });
    expect(h.stateStore.get().activeSession).toMatchObject({ pid: 1000, startedAt: '2026-12-24T12:00:00.000Z' });
  });
});

describe('GameLauncher – post-launch hook (ReforgedBridge auto-inject timing)', () => {
  it('calls onPostLaunch after ~1200 ms for owned launches only, non-blocking and non-fatal', async () => {
    const calls: number[] = [];
    const h = createHarness({
      onPostLaunch: (pid) => {
        calls.push(pid);
      },
    });
    await launchOk(h);
    expect(calls).toEqual([]);
    await h.advance(1199);
    expect(calls).toEqual([]);
    await h.advance(1);
    expect(calls).toEqual([1000]);
    // Launch promise/result already resolved before the hook timer; second launch never happens.
    expect(h.spawnCalls).toHaveLength(1);
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', pid: 1000 });
  });

  it('does not fire after stop, exit or dispose before the delay, and never for externally adopted games', async () => {
    // Stop before delay clears the timer.
    const stopSpy = vi.fn();
    const h1 = createHarness({ onPostLaunch: stopSpy });
    await launchOk(h1);
    await h1.advance(500);
    h1.launcher.stop();
    await h1.advance(3000);
    expect(stopSpy).not.toHaveBeenCalled();

    // Exit before delay.
    const exitSpy = vi.fn();
    const h2 = createHarness({ onPostLaunch: exitSpy });
    await launchOk(h2);
    h2.children[0].emitExit(0);
    await h2.advance(3000);
    expect(exitSpy).not.toHaveBeenCalled();

    // Dispose before delay.
    const disposeSpy = vi.fn();
    const h3 = createHarness({ onPostLaunch: disposeSpy });
    await launchOk(h3);
    await h3.advance(500);
    h3.launcher.dispose();
    await h3.advance(3000);
    expect(disposeSpy).not.toHaveBeenCalled();

    // External process adoption (monitor tick) never auto-injects.
    const externalSpy = vi.fn();
    const h4 = createHarness({ external: true, onPostLaunch: externalSpy });
    h4.launcher.init();
    h4.listProcesses.mockReturnValue([4321]);
    await h4.advance(4000);
    await h4.advance(3000);
    expect(h4.launcher.getStatus()).toMatchObject({ state: 'running', pid: 4321, external: true });
    expect(externalSpy).not.toHaveBeenCalled();
  });

  it('contains sync throws and rejected promises from the post-launch hook', async () => {
    const throwH = createHarness({
      onPostLaunch: () => {
        throw new Error('inject exploded');
      },
    });
    await launchOk(throwH);
    await throwH.advance(1200);
    expect(throwH.launcher.getStatus().state).toBe('running');
    expect(throwH.log.warns.some((w) => /post-launch hook failed/i.test(w))).toBe(true);

    const rejectH = createHarness({
      onPostLaunch: async () => {
        throw new Error('inject rejected');
      },
    });
    await launchOk(rejectH);
    await rejectH.advance(1200);
    await rejectH.flush();
    expect(rejectH.launcher.getStatus().state).toBe('running');
    expect(rejectH.log.warns.some((w) => /post-launch hook failed/i.test(w))).toBe(true);
  });
});

describe('GameLauncher – session persistence limits', () => {
  it('clamps the sessions limit and caps persisted history at 500', () => {
    const stored: PlaySession[] = [];
    for (let i = 0; i < 520; i++) {
      const start = Date.parse('2026-01-01T00:00:00.000Z') + i * 3_600_000;
      stored.push({
        id: `s-${i}`,
        startedAt: new Date(start).toISOString(),
        endedAt: new Date(start + 600_000).toISOString(),
        durationSeconds: 600,
        reason: 'normal',
        exitCode: 0,
        characterName: null,
      });
    }
    // Shuffle so sorting newest-first is exercised.
    writeFileSync(join(dir, 'sessions.json'), JSON.stringify(stored.reverse()), 'utf8');
    const h = createHarness();
    h.launcher.init();
    expect(h.launcher.getSessions(9999)).toHaveLength(500);
    expect(h.launcher.getSessions(9999)[0].id).toBe('s-519');
    expect(h.launcher.getSessions()).toHaveLength(50);
    expect(h.launcher.getSessions(0)).toHaveLength(1);
    expect(h.launcher.getSessions(5)).toHaveLength(5);
  });

  it('tolerates corrupt sessions.json', () => {
    writeFileSync(join(dir, 'sessions.json'), 'not json', 'utf8');
    const h = createHarness();
    h.launcher.init();
    expect(h.launcher.getSessions()).toEqual([]);
    expect(h.log.warns.length).toBeGreaterThan(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Review regressions (P2-3 fail-closed probe, P2-7 concurrent launch guard)
// ─────────────────────────────────────────────────────────────────────────────

describe('GameLauncher – P2-3 fail-closed process probe', () => {
  it('treats a failed probe as unknown: no adoption, no finalization, null from checkGameProcessRunning', async () => {
    const probe = vi.fn<() => ProcessProbeResult>(() => ({ ok: false, error: 'tasklist ENOENT' }));
    const h = createHarness({ external: true, probeProcesses: probe });
    h.launcher.init();
    // Unknown probe: never adopt, never claim "not running".
    expect(h.launcher.checkGameProcessRunning()).toBeNull();
    await h.advance(8_000);
    expect(h.launcher.getStatus().state).toBe('stopped');
    expect(h.log.warns.some((w) => /could not verify gw\.exe processes/i.test(w))).toBe(true);

    // Probe works → adoption resumes.
    probe.mockReturnValue({ ok: true, pids: [4321] });
    expect(h.launcher.checkGameProcessRunning()).toBe(true);
    await h.advance(4_000);
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', external: true, pid: 4321 });

    // Probe fails while an external session is tracked → tick is skipped, session is NOT finalized.
    probe.mockReturnValue({ ok: false, error: 'tasklist timed out' });
    await h.advance(12_000);
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', external: true, pid: 4321 });
    expect(h.launcher.getSessions()).toEqual([]);
    expect(h.stateStore.get().activeSession).toBeDefined();

    // Probe recovers with no process → session finalized normally.
    probe.mockReturnValue({ ok: true, pids: [] });
    expect(h.launcher.checkGameProcessRunning()).toBe(false);
    await h.advance(4_000);
    expect(h.launcher.getStatus().state).toBe('stopped');
    expect(h.launcher.getSessions()).toHaveLength(1);
    expect(h.launcher.getSessions()[0]).toMatchObject({ reason: 'normal', exitCode: null });
    expect(h.stateStore.get().activeSession).toBeUndefined();
  });

  it('treats a throwing listProcesses probe as a failed probe (null), not as "no game"', async () => {
    const h = createHarness({ external: true });
    h.listProcesses.mockImplementation(() => {
      throw new Error('spawnSync tasklist ENOENT');
    });
    h.launcher.init();
    expect(h.launcher.checkGameProcessRunning()).toBeNull();
    await h.advance(8_000);
    expect(h.launcher.getStatus().state).toBe('stopped');
    expect(h.log.warns.some((w) => /could not verify gw\.exe processes/i.test(w))).toBe(true);
  });

  it('skips probing entirely when external detection is disabled (reports false, probe not called)', () => {
    const probe = vi.fn<() => ProcessProbeResult>(() => ({ ok: false, error: 'should not run' }));
    const h = createHarness({ probeProcesses: probe });
    h.launcher.init();
    expect(h.launcher.checkGameProcessRunning()).toBe(false);
    expect(probe).not.toHaveBeenCalled();
  });

  it('still force-kills an external process when the probe fails during forceStop', async () => {
    const probe = vi.fn<() => ProcessProbeResult>(() => ({ ok: true, pids: [5555] }));
    const h = createHarness({ external: true, probeProcesses: probe });
    h.launcher.init();
    await h.advance(4_000);
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', external: true, pid: 5555 });
    h.launcher.stop();
    expect(h.killProcess).toHaveBeenCalledWith(5555, true);
    h.killProcess.mockClear();
    // Probe now fails → unknown → forceStop still attempts a forced kill instead of assuming "gone".
    probe.mockReturnValue({ ok: false, error: 'tasklist failed' });
    await h.advance(4_000);
    expect(h.killProcess).toHaveBeenCalledWith(5555, true);
    // Session stays running while the state is unknown.
    expect(h.launcher.getStatus().state).toBe('stopping');
  });
});

describe('GameLauncher – P2-7 concurrent launch guard', () => {
  it('returns already_running for a second launch while the first awaits a slow pre-launch hook', async () => {
    let releaseHook!: () => void;
    const hook = vi.fn(
      () =>
        new Promise<{ ok: boolean; error?: string }>((resolve) => {
          releaseHook = () => resolve({ ok: true });
        }),
    );
    const h = createHarness({ onBeforeLaunch: hook });
    h.launcher.init();

    const first = h.launcher.launch();
    // The hook is invoked synchronously and the launcher already holds the 'starting' guard.
    expect(hook).toHaveBeenCalledTimes(1);
    expect(h.launcher.getStatus().state).toBe('starting');
    expect(h.statusEvents().map((s) => s.state)).toEqual(['starting']);

    const second = await h.launcher.launch();
    expect(second).toEqual({ ok: false, code: 'already_running', error: 'Game is already running' });
    expect(hook).toHaveBeenCalledTimes(1); // second launch never entered the hook / mods queue
    expect(h.spawnCalls).toHaveLength(0);
    expect(h.launcher.getStatus().state).toBe('starting');

    releaseHook();
    const firstResult = await first;
    expect(firstResult).toEqual({ ok: true, pid: 1000 });
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', pid: 1000 });
    expect(h.spawnCalls).toHaveLength(1);
    // Exactly one 'starting' transition followed by 'running'.
    expect(h.statusEvents().map((s) => s.state)).toEqual(['starting', 'running']);
  });

  it('reverts the starting guard to stopped when the hook fails or throws, allowing a retry', async () => {
    let attempt = 0;
    const hook = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) return { ok: false, error: 'apply failed' };
      if (attempt === 2) throw new Error('mods queue exploded');
      return { ok: true };
    });
    const h = createHarness({ onBeforeLaunch: hook });
    h.launcher.init();

    const first = await h.launcher.launch();
    expect(first).toEqual({ ok: false, code: 'mods_apply_failed', error: 'apply failed' });
    expect(h.launcher.getStatus().state).toBe('stopped');
    expect(h.spawnCalls).toHaveLength(0);

    const second = await h.launcher.launch();
    expect(second).toEqual({ ok: false, code: 'mods_apply_failed', error: 'mods queue exploded' });
    expect(h.launcher.getStatus().state).toBe('stopped');
    expect(h.spawnCalls).toHaveLength(0);

    const third = await h.launcher.launch();
    expect(third).toEqual({ ok: true, pid: 1000 });
    expect(h.launcher.getStatus().state).toBe('running');
    expect(h.statusEvents().map((s) => s.state)).toEqual(['starting', 'stopped', 'starting', 'stopped', 'starting', 'running']);
  });

  it('reverts the guard for invalid arguments and not-found installs without emitting a stale starting state', async () => {
    const h = createHarness();
    h.launcher.init();
    const invalid = await h.launcher.launch({ argsOverride: '-windowed "broken' });
    expect(invalid).toEqual({ ok: false, code: 'invalid_args', error: 'Unbalanced quotes in launch arguments' });
    expect(h.launcher.getStatus().state).toBe('stopped');
    expect(h.statusEvents().map((s) => s.state)).toEqual(['starting', 'stopped']);
    expect(h.spawnCalls).toHaveLength(0);

    const noInstall = createHarness({ install: null });
    noInstall.launcher.init();
    expect(await noInstall.launcher.launch()).toMatchObject({ ok: false, code: 'not_found' });
    expect(noInstall.statusEvents()).toEqual([]); // never entered the starting guard
  });

  it('two concurrent launches against a real slow applyLoadout hook (single apply, single spawn)', async () => {
    let releaseApply!: () => void;
    let applyCalls = 0;
    const hook = vi.fn(async () => {
      applyCalls += 1;
      await new Promise<void>((resolve) => {
        releaseApply = resolve;
      });
      return { ok: true };
    });
    const h = createHarness({ onBeforeLaunch: hook });
    h.launcher.init();
    const first = h.launcher.launch();
    const second = h.launcher.launch();
    const secondResult = await second;
    expect(secondResult).toEqual({ ok: false, code: 'already_running', error: 'Game is already running' });
    expect(applyCalls).toBe(1);
    releaseApply();
    expect((await first).ok).toBe(true);
    expect(h.spawnCalls).toHaveLength(1);
    expect(h.launcher.getStatus().state).toBe('running');
  });
});

describe('GameLauncher – restartWithCharacter (v1.1 launcher character switch)', () => {
  it('rejects invalid character names without touching a running game', async () => {
    const h = createHarness();
    await launchOk(h);
    const invalidPayloads: unknown[] = [
      undefined,
      null,
      {},
      { characterName: '' },
      { characterName: '   ' },
      { characterName: 'x'.repeat(65) },
      { characterName: 'Bad\nName' },
      { characterName: 'Bad\u0000Name' },
      { characterName: 'Bad\u007fName' },
      { characterName: 42 },
    ];
    for (const payload of invalidPayloads) {
      await expect(h.launcher.restartWithCharacter(payload)).resolves.toEqual({
        ok: false,
        error: 'Invalid character name',
      });
    }
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', pid: 1000 });
    expect(h.killProcess).not.toHaveBeenCalled();
    expect(h.spawnCalls).toHaveLength(1);
  });

  it('launches directly with -character when the game is not running', async () => {
    const h = createHarness({ password: 'pw' });
    h.config.game.autoLogin = true;
    h.config.game.email = 'hero@example.com';
    h.config.game.characterName = 'Base';
    h.launcher.init();

    const result = await h.launcher.restartWithCharacter({ characterName: '  Alt Hero  ' });
    expect(result).toEqual({ ok: true, pid: 1000 });
    expect(h.spawnCalls).toHaveLength(1);
    expect(h.spawnCalls[0]?.args).toEqual([
      '-windowed',
      '-nosound',
      '-email',
      'hero@example.com',
      '-password',
      'pw',
      '-character',
      'Alt Hero',
    ]);
    expect(h.launcher.getStatus()).toMatchObject({
      state: 'running',
      pid: 1000,
      characterName: 'Alt Hero',
    });
    expect(h.statusEvents().map((s) => s.state)).toEqual(['starting', 'running']);
  });

  it('accepts a 64-character name', async () => {
    const h = createHarness();
    const name = 'A'.repeat(64);
    const result = await h.launcher.restartWithCharacter({ characterName: name });
    expect(result).toEqual({ ok: true, pid: 1000 });
    expect(h.launcher.getStatus().characterName).toBe(name);
  });

  it('stops a running owned game, relaunches with the override, and never crash-auto-restarts the manual stop', async () => {
    const h = createHarness({ password: 'pw' });
    h.config.game.autoRestartOnCrash = true;
    h.config.game.maxAutoRestarts = 2;
    h.config.game.characterName = 'Base';
    await launchOk(h);

    const restart = h.launcher.restartWithCharacter({ characterName: 'Alt' });
    // A same-name restart joins the in-flight restart; a different name (case-sensitive) is rejected.
    expect(h.launcher.restartWithCharacter({ characterName: ' Alt ' })).toBe(restart);
    await expect(h.launcher.restartWithCharacter({ characterName: 'Other' })).resolves.toEqual({
      ok: false,
      error: 'Character restart is in progress',
    });
    await expect(h.launcher.restartWithCharacter({ characterName: 'alt' })).resolves.toEqual({
      ok: false,
      error: 'Character restart is in progress',
    });
    await h.flush();
    expect(h.launcher.getStatus().state).toBe('stopping');
    expect(h.killProcess).toHaveBeenCalledWith(1000, false);
    expect(await h.launcher.launch()).toEqual({
      ok: false,
      code: 'already_running',
      error: 'Character restart is in progress',
    });

    h.children[0].emitExit(0);
    const result = await restart;
    expect(result).toEqual({ ok: true, pid: 1001 });
    expect(h.spawnCalls).toHaveLength(2);
    expect(h.spawnCalls[1]?.args.slice(-2)).toEqual(['-character', 'Alt']);
    expect(h.launcher.getStatus()).toMatchObject({
      state: 'running',
      pid: 1001,
      characterName: 'Alt',
      autoRestarts: 0,
    });
    expect(h.launcher.getSessions()[0]).toMatchObject({ reason: 'stopped', characterName: 'Base' });

    await h.advance(60_000);
    expect(h.spawnCalls).toHaveLength(2);
    expect(h.launcher.getStatus().state).toBe('running');
  });

  it('stops an externally running game, waits for it to vanish, then relaunches with the override', async () => {
    const h = createHarness({ external: true });
    h.listProcesses.mockReturnValue([5555]);
    h.launcher.init();
    await h.advance(4_000);
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', pid: 5555, external: true });

    const restart = h.launcher.restartWithCharacter({ characterName: 'External Alt' });
    await h.flush();
    expect(h.launcher.getStatus().state).toBe('stopping');
    expect(h.killProcess).toHaveBeenCalledWith(5555, true);

    h.listProcesses.mockReturnValue([]);
    await h.advance(4_000);
    const result = await restart;
    expect(result).toEqual({ ok: true, pid: 1000 });
    expect(h.spawnCalls).toHaveLength(1);
    expect(h.spawnCalls[0]?.args.slice(-2)).toEqual(['-character', 'External Alt']);
    expect(h.launcher.getStatus()).toMatchObject({
      state: 'running',
      pid: 1000,
      external: false,
      characterName: 'External Alt',
    });
    expect(h.launcher.getSessions()[0]).toMatchObject({ reason: 'stopped' });

    await h.advance(60_000);
    expect(h.spawnCalls).toHaveLength(1);
  });

  it('returns Could not stop the game after the 15 s stop timeout', async () => {
    const h = createHarness();
    await launchOk(h);
    const restart = h.launcher.restartWithCharacter({ characterName: 'Alt' });
    await h.flush();
    expect(h.launcher.getStatus().state).toBe('stopping');

    await h.advance(14_999);
    // Still waiting just before the timeout; the restart promise has not settled.
    let settled = false;
    void restart.then(() => {
      settled = true;
    });
    await h.flush();
    expect(settled).toBe(false);

    await h.advance(1);
    await expect(restart).resolves.toEqual({ ok: false, error: 'Could not stop the game' });
    expect(h.spawnCalls).toHaveLength(1);
    expect(h.launcher.getStatus().state).toBe('stopping');
  });

  it('rejects a restart while the game is still starting', async () => {
    let release!: () => void;
    const h = createHarness({
      onBeforeLaunch: () =>
        new Promise<{ ok: boolean; error?: string }>((resolve) => {
          release = () => resolve({ ok: true });
        }),
    });
    h.launcher.init();
    const first = h.launcher.launch();
    await h.flush();
    expect(h.launcher.getStatus().state).toBe('starting');
    await expect(h.launcher.restartWithCharacter({ characterName: 'Alt' })).resolves.toEqual({
      ok: false,
      error: 'Game is still starting',
    });
    release();
    await first;
    expect(h.launcher.getStatus().state).toBe('running');
  });

  it('rejects a restart while already stopping (joins the wait) and returns launch errors', async () => {
    const h = createHarness();
    await launchOk(h);
    expect(h.launcher.stop()).toEqual({ ok: true });
    expect(h.launcher.getStatus().state).toBe('stopping');

    h.children[0].emitExit(0);
    // Process already stopped synchronously via exit handler; restart launches directly.
    const result = await h.launcher.restartWithCharacter({ characterName: 'Alt' });
    expect(result).toEqual({ ok: true, pid: 1001 });
    expect(h.spawnCalls).toHaveLength(2);

    const noInstall = createHarness({ install: null });
    await expect(noInstall.launcher.restartWithCharacter({ characterName: 'Alt' })).resolves.toEqual({
      ok: false,
      error: 'Game installation not found',
    });
    expect(noInstall.spawnCalls).toHaveLength(0);
  });

  it('replaces -character in extraArgs and the active preset so the restart really uses the new name (P2-4)', async () => {
    const h = createHarness({ password: 'pw' });
    h.config.game.autoLogin = true;
    h.config.game.email = 'hero@example.com';
    h.config.game.characterName = 'Base';
    h.config.game.extraArgs = '-windowed -character "Old Extra" -nosound';
    await launchOk(h);
    expect(h.spawnCalls[0]?.args).toContain('Old Extra');

    // extraArgs contains -character "Old Extra".
    const first = h.launcher.restartWithCharacter({ characterName: 'New Hero' });
    await h.flush();
    h.children[0].emitExit(0);
    const firstResult = await first;
    expect(firstResult).toEqual({ ok: true, pid: 1001 });
    expect(h.spawnCalls[1]?.args).toEqual([
      '-windowed',
      '-nosound',
      '-email',
      'hero@example.com',
      '-password',
      'pw',
      '-character',
      'New Hero',
    ]);
    expect(h.spawnCalls[1]?.args).not.toContain('Old Extra');
    expect(h.spawnCalls[1]?.args.filter((a) => /^--?character/i.test(a))).toHaveLength(1);
    expect(h.launcher.getStatus()).toMatchObject({ characterName: 'New Hero', state: 'running' });

    // Active preset contains -character=OldPreset.
    h.config.game.extraArgs = '-windowed -nosound';
    h.config.game.presets = [{ id: 'p1', name: 'Preset', args: '-windowed -character=OldPreset -fps 60' }];
    h.config.game.activePresetId = 'p1';
    const second = h.launcher.restartWithCharacter({ characterName: 'Preset New' });
    await h.flush();
    h.children[1].emitExit(0);
    const secondResult = await second;
    expect(secondResult).toEqual({ ok: true, pid: 1002 });
    expect(h.spawnCalls[2]?.args).toEqual([
      '-windowed',
      '-fps',
      '60',
      '-email',
      'hero@example.com',
      '-password',
      'pw',
      '-character',
      'Preset New',
    ]);
    expect(h.spawnCalls[2]?.args).not.toContain('OldPreset');
    expect(h.spawnCalls[2]?.args.join(' ')).not.toContain('character=OldPreset');
    expect(h.launcher.getStatus().characterName).toBe('Preset New');
  });

  it('invokes onCharacterSwitchLaunched only after a successful restartWithCharacter', async () => {
    const calls: Array<{ pid: number; name: string }> = [];
    const h = createHarness({
      password: 'pw',
      onCharacterSwitchLaunched: (pid, name) => {
        calls.push({ pid, name });
      },
    });
    // Normal launch / game:launch never triggers the character-switch hook.
    await launchOk(h);
    expect(calls).toEqual([]);

    // Invalid payloads and errors never trigger the hook.
    await expect(h.launcher.restartWithCharacter({ characterName: '' })).resolves.toMatchObject({ ok: false });
    expect(calls).toEqual([]);

    const restart = h.launcher.restartWithCharacter({ characterName: 'Alt' });
    await h.flush();
    h.children[0].emitExit(0);
    const result = await restart;
    expect(result).toEqual({ ok: true, pid: 1001 });
    expect(calls).toEqual([{ pid: 1001, name: 'Alt' }]);

    // Another normal launch after the restart must not re-trigger auto-enter.
    h.children[1].emitExit(0);
    await launchOk(h);
    expect(calls).toHaveLength(1);

    // Failed restart launch (no install) does not invoke the hook.
    const noInstallCalls: Array<{ pid: number; name: string }> = [];
    const noInstall = createHarness({
      install: null,
      onCharacterSwitchLaunched: (pid, name) => {
        noInstallCalls.push({ pid, name });
      },
    });
    await expect(noInstall.launcher.restartWithCharacter({ characterName: 'Alt' })).resolves.toEqual({
      ok: false,
      error: 'Game installation not found',
    });
    expect(noInstallCalls).toEqual([]);
  });

  it('logs a throwing/rejecting onCharacterSwitchLaunched hook without failing the restart', async () => {
    const throwing = createHarness({
      onCharacterSwitchLaunched: () => {
        throw new Error('hook boom');
      },
    });
    await expect(throwing.launcher.restartWithCharacter({ characterName: 'Alt' })).resolves.toEqual({
      ok: true,
      pid: 1000,
    });
    expect(throwing.log.warns.some((w) => w.includes('hook boom'))).toBe(true);

    const rejecting = createHarness({
      onCharacterSwitchLaunched: async () => {
        throw new Error('async hook boom');
      },
    });
    await expect(rejecting.launcher.restartWithCharacter({ characterName: 'Alt' })).resolves.toEqual({
      ok: true,
      pid: 1000,
    });
    await rejecting.flush();
    expect(rejecting.log.warns.some((w) => w.includes('async hook boom'))).toBe(true);
  });
});

describe('GameLauncher – keyboard layout guard', () => {
  const HKL = '0x04070407';

  function makeGuard(overrides: Partial<KeyboardLayoutGuardLike> = {}) {
    const events: string[] = [];
    const capture = vi.fn(async () => {
      events.push('capture');
      return HKL;
    });
    const start = vi.fn((pid: number, hkl: string) => {
      events.push(`start:${pid}:${hkl}`);
    });
    const guard: KeyboardLayoutGuardLike = {
      capture: overrides.capture ?? capture,
      start: overrides.start ?? start,
    };
    return { guard, capture, start, events };
  }

  it('captures the active HKL before spawn and starts the guard with the spawned pid for a normal launch', async () => {
    const { guard, capture, start, events } = makeGuard();
    const h = createHarness({ keyboardLayoutGuard: guard });
    const launched = await launchOk(h);
    expect(launched).toEqual({ ok: true, pid: 1000 });
    expect(capture).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(1000, HKL);
    expect(events).toEqual(['capture', `start:1000:${HKL}`]);
    expect(h.spawnCalls).toHaveLength(1);
    expect(h.launcher.getStatus()).toMatchObject({ state: 'running', pid: 1000 });
  });

  it('also guards restartWithCharacter launches (same owned spawn path) and never external adopt/stop', async () => {
    const { guard, capture, start } = makeGuard();
    const h = createHarness({ keyboardLayoutGuard: guard });
    await launchOk(h);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(1000, HKL);

    const restart = h.launcher.restartWithCharacter({ characterName: 'Alt Hero' });
    await h.flush();
    h.children[0].emitExit(0);
    const result = await restart;
    expect(result).toEqual({ ok: true, pid: 1001 });
    expect(capture).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenLastCalledWith(1001, HKL);

    // Manual stop does not run the guard.
    h.children[1].emitExit(0);
    expect(h.launcher.stop()).toEqual({ ok: false, error: 'Game is not running' });
    expect(capture).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledTimes(2);

    // External process adoption does not run the guard.
    const external = createHarness({ external: true, keyboardLayoutGuard: guard });
    external.listProcesses.mockReturnValue([4321]);
    external.launcher.init();
    await external.advance(4000);
    expect(external.launcher.getStatus()).toMatchObject({ state: 'running', pid: 4321, external: true });
    expect(capture).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('skips start when capture returns null/empty and never runs for a failed spawn', async () => {
    const emptyCapture = vi.fn(async () => null);
    const empty = makeGuard({ capture: emptyCapture });
    const h = createHarness({ keyboardLayoutGuard: empty.guard });
    await launchOk(h);
    expect(emptyCapture).toHaveBeenCalledTimes(1);
    expect(empty.start).not.toHaveBeenCalled();

    const blankCapture = vi.fn(async () => '   ');
    const blank = makeGuard({ capture: blankCapture });
    const hBlank = createHarness({ keyboardLayoutGuard: blank.guard });
    await launchOk(hBlank);
    expect(blankCapture).toHaveBeenCalledTimes(1);
    expect(blank.start).not.toHaveBeenCalled();

    const failed = makeGuard();
    const hFail = createHarness({ autoSpawnFails: true, keyboardLayoutGuard: failed.guard });
    hFail.launcher.init();
    const result = await hFail.launcher.launch();
    expect(result.ok).toBe(false);
    expect(failed.capture).toHaveBeenCalledTimes(1); // capture happens just before spawn
    expect(failed.start).not.toHaveBeenCalled();
    expect(hFail.launcher.getStatus().state).toBe('stopped');
  });

  it('never fails or blocks a launch when capture or start throws/rejects', async () => {
    const captureThrows = makeGuard({
      capture: () => {
        throw new Error('capture boom');
      },
    });
    const h1 = createHarness({ keyboardLayoutGuard: captureThrows.guard });
    await expect(launchOk(h1)).resolves.toEqual({ ok: true, pid: 1000 });
    expect(h1.log.warns.some((w) => w.includes('capture boom'))).toBe(true);
    expect(captureThrows.start).not.toHaveBeenCalled();

    const captureRejects = makeGuard({ capture: vi.fn(async () => Promise.reject(new Error('async capture boom'))) });
    const h2 = createHarness({ keyboardLayoutGuard: captureRejects.guard });
    await expect(launchOk(h2)).resolves.toEqual({ ok: true, pid: 1000 });
    expect(h2.log.warns.some((w) => w.includes('async capture boom'))).toBe(true);
    expect(captureRejects.start).not.toHaveBeenCalled();

    const startThrows = makeGuard({
      start: () => {
        throw new Error('guard start boom');
      },
    });
    const h3 = createHarness({ keyboardLayoutGuard: startThrows.guard });
    await expect(launchOk(h3)).resolves.toEqual({ ok: true, pid: 1000 });
    expect(h3.log.warns.some((w) => w.includes('guard start boom'))).toBe(true);
    expect(h3.launcher.getStatus()).toMatchObject({ state: 'running', pid: 1000 });

    const startRejects = makeGuard({ start: vi.fn(async () => Promise.reject(new Error('async start boom'))) as unknown as KeyboardLayoutGuardLike['start'] });
    const h4 = createHarness({ keyboardLayoutGuard: startRejects.guard });
    await expect(launchOk(h4)).resolves.toEqual({ ok: true, pid: 1000 });
    await h4.flush();
    expect(h4.log.warns.some((w) => w.includes('async start boom'))).toBe(true);
    expect(h4.launcher.getStatus()).toMatchObject({ state: 'running', pid: 1000 });
  });

  it('skips capture/start on non-Windows platforms', async () => {
    const { guard, capture, start } = makeGuard();
    const h = createHarness({ platform: 'linux', keyboardLayoutGuard: guard });
    await expect(launchOk(h)).resolves.toEqual({ ok: true, pid: 1000 });
    expect(capture).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });
});
