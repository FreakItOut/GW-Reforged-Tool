import { spawn, execFile, execFileSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import type {
  AppConfig,
  GameInstallInfo,
  GameState,
  GameStatus,
  LaunchResult,
  PlaySession,
  SessionEndReason,
} from '@shared/contracts';
import { clampInt, isPlainObject } from '@shared/domain/util';
import {
  composeLaunchArgs,
  formatArgsForLog,
} from '@shared/domain/args';
import type { EmitFn, LoggerLike } from './common';
import { noopEmit, shortError } from './common';
import type { ActiveSessionState, StateStore } from './stateStore';
import type { NotifyInput } from './notificationService';
import type { KeyboardLayoutGuardLike } from './keyboardLayoutGuard';
import { readJsonFile, writeJsonAtomic } from './fsUtil';

/** Minimal detection surface needed by the launcher. */
export interface GameDetectLike {
  getCached(): GameInstallInfo | null;
  detectInstall(): GameInstallInfo;
  recheck(): GameInstallInfo;
}

export interface ToolboxState {
  installed: boolean;
  enabled: boolean;
  exePath: string | null;
}

export interface GameLauncherOptions {
  userDataPath: string;
  getConfig: () => AppConfig;
  stateStore: StateStore;
  detect: GameDetectLike;
  /** Decrypted game password (main-process only) or null. */
  getGamePassword: () => string | null;
  emit?: EmitFn;
  logger?: LoggerLike;
  notification?: { notify(input: NotifyInput): unknown };
  /** Wave 2 hook: apply pending mod loadout before launching. */
  onBeforeLaunch?: () => Promise<{ ok: boolean; error?: string }> | { ok: boolean; error?: string };
  /** Wave 2 hook: GWToolbox++ installed & enabled state. */
  toolbox?: () => ToolboxState | null;
  /**
   * Non-blocking hook called after an owned Gw.exe was spawned and is still running, after
   * `postLaunchDelayMs` (default 1200 ms). Used for optional ReforgedBridge auto-injection; errors
   * and rejections are logged and never affect the launch. Timer is cleared on stop/dispose/exit.
   */
  onPostLaunch?: (pid: number) => void | Promise<void>;
  postLaunchDelayMs?: number;
  /**
   * Non-blocking hook called only after a successful `restartWithCharacter` launch (never on a
   * normal launch or on errors), e.g. to schedule optional synthetic Enter in character select.
   * Hook errors/rejections are logged and never affect the restart result.
   */
  onCharacterSwitchLaunched?: (pid: number, characterName: string) => void | Promise<void>;
  /**
   * Optional keyboard-layout guard (Windows only): capture the user's active HKL just before
   * spawning an owned Gw.exe and start a hidden restorer for the spawned pid. Failures are logged
   * and never block/fail a launch; never used for external process adoption or failed spawns.
   */
  keyboardLayoutGuard?: KeyboardLayoutGuardLike;
  spawnFn?: typeof spawn;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /**
   * Returns PIDs of running `Gw.exe` processes (default: Windows `tasklist`). Exceptions from this
   * function are treated like a failed probe (unknown). Prefer `probeProcesses` to distinguish
   * "no match" from "probe failed".
   */
  listProcesses?: () => number[];
  /**
   * Synchronous Gw.exe process probe. `{ok:false}` means the probe could not run (timeout,
   * non-zero exit, missing tool) → callers fail closed / skip the tick instead of assuming "no game".
   */
  probeProcesses?: () => ProcessProbeResult;
  /**
   * Optional asynchronous process probe used by the monitor tick (single-flight; the result is
   * applied on completion only when the tracked session state is unchanged since the probe
   * started). Default on Windows: non-blocking `tasklist`. Explicit synchronous checks
   * (`checkGameProcessRunning`, `probeGameProcessIds`, startup reconcile) keep using `probeProcesses`.
   */
  probeProcessesAsync?: (done: (result: ProcessProbeResult) => void) => void;
  /** Kills a process gracefully (force=false) or forcefully (force=true). */
  killProcess?: (pid: number, force: boolean) => boolean;
  /**
   * Tri-state liveness probe used when reconciling a persisted active session at startup.
   * `true` = alive, `false` = conclusively gone, `null`/throw = probe failed (unknown → defer
   * finalization and resolve on a later successful probe).
   */
  isPidAlive?: (pid: number) => boolean | null;
  restartDelaysMs?: [number, number];
  toolboxDelayMs?: number;
  externalPollMs?: number;
  stopGraceMs?: number;
  now?: () => Date;
}

export type ProcessProbeResult = { ok: true; pids: number[] } | { ok: false; error: string };

/** Parse `tasklist /FI "IMAGENAME eq Gw.exe" /FO CSV /NH` output into PIDs. */
export function parseTasklistGwPids(output: string): number[] {
  const pids: number[] = [];
  if (typeof output !== 'string') return pids;
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*"Gw\.exe"\s*,\s*"(\d+)"/i.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    if (Number.isInteger(pid) && pid > 0) pids.push(pid);
  }
  return pids;
}

function sanitizeSessions(raw: unknown): PlaySession[] {
  if (!Array.isArray(raw)) return [];
  const out: PlaySession[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== 'string' || !rec.id) continue;
    if (typeof rec.startedAt !== 'string' || typeof rec.endedAt !== 'string') continue;
    if (typeof rec.durationSeconds !== 'number' || !Number.isFinite(rec.durationSeconds) || rec.durationSeconds < 0) continue;
    const reason: SessionEndReason =
      rec.reason === 'normal' || rec.reason === 'crash' || rec.reason === 'stopped' || rec.reason === 'unknown'
        ? rec.reason
        : 'unknown';
    out.push({
      id: rec.id,
      startedAt: rec.startedAt,
      endedAt: rec.endedAt,
      durationSeconds: Math.round(rec.durationSeconds),
      reason,
      exitCode: typeof rec.exitCode === 'number' && Number.isFinite(rec.exitCode) ? rec.exitCode : null,
      characterName: typeof rec.characterName === 'string' ? rec.characterName : null,
    });
  }
  out.sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt));
  return out.slice(0, 500);
}

interface LaunchContext {
  exePath: string;
  cwd: string;
  tokens: string[];
  characterName: string | null;
}

/**
 * Game process lifecycle: spawn/stop state machine, external Gw.exe adoption, GWToolbox side
 * launch, crash auto-restart (10 s / 30 s, max configured), session history and active-session
 * reconciliation across app restarts.
 */
export class GameLauncher {
  private readonly options: GameLauncherOptions;
  private readonly emit: EmitFn;
  private readonly logger?: LoggerLike;
  private readonly platform: NodeJS.Platform;
  private readonly now: () => Date;
  private readonly sessionsPath: string;
  private readonly envBase: NodeJS.ProcessEnv;
  private readonly externalEnabled: boolean;
  private readonly spawnFn: typeof spawn;
  private readonly probeProcessesFn: () => ProcessProbeResult;
  /** Async monitor-tick probe (non-blocking `tasklist` by default on Windows); null = sync probe. */
  private readonly probeProcessesAsyncFn: ((done: (result: ProcessProbeResult) => void) => void) | null;
  private readonly killProcessFn: (pid: number, force: boolean) => boolean;
  private readonly isPidAliveFn: (pid: number) => boolean | null;
  private probeInFlight = false;
  private probeFailureLogged = false;
  /** Persisted active session whose liveness probe was unknown at startup (resolved later). */
  private pendingReconcile: ActiveSessionState | null = null;

  private sessions: PlaySession[] = [];
  private initialized = false;
  private disposed = false;

  private state: GameState = 'stopped';
  private pid: number | null = null;
  private external = false;
  private startedAtMs: number | null = null;
  private startedAtIso: string | null = null;
  private characterName: string | null = null;
  private autoRestarts = 0;
  private stopRequested = false;

  private child: ChildProcess | null = null;
  private childExitHandler: ((code: number | null, signal: NodeJS.Signals | null) => void) | null = null;
  private toolboxChild: ChildProcess | null = null;
  private toolboxTimer: NodeJS.Timeout | null = null;
  private stoppedWaiters: Array<(stopped: boolean) => void> = [];
  private restartPromise: Promise<{ ok: boolean; pid?: number; error?: string }> | null = null;
  private restartCharacterName: string | null = null;
  private restartLaunching = false;
  private restartTimer: NodeJS.Timeout | null = null;
  private postLaunchTimer: NodeJS.Timeout | null = null;
  private stopForceTimer: NodeJS.Timeout | null = null;
  private monitorTimer: NodeJS.Timeout | null = null;
  private lastLaunch: LaunchContext | null = null;
  private launchToken = 0;

  constructor(options: GameLauncherOptions) {
    this.options = options;
    this.emit = options.emit ?? noopEmit;
    this.logger = options.logger;
    this.platform = options.platform ?? process.platform;
    this.now = options.now ?? (() => new Date());
    this.sessionsPath = join(options.userDataPath, 'sessions.json');
    const env = options.env ?? process.env;
    this.envBase = env;
    this.externalEnabled = env.GW_REFORGED_DISABLE_EXTERNAL !== '1' && this.platform === 'win32';
    this.spawnFn = options.spawnFn ?? spawn;
    if (options.probeProcesses) {
      const probe = options.probeProcesses;
      this.probeProcessesFn = () => probe();
    } else if (options.listProcesses) {
      const list = options.listProcesses;
      this.probeProcessesFn = () => {
        try {
          const pids = list();
          if (!Array.isArray(pids)) return { ok: false, error: 'Process probe returned an invalid result' };
          return { ok: true, pids };
        } catch (err) {
          return { ok: false, error: shortError(err) || 'Process probe failed' };
        }
      };
    } else {
      this.probeProcessesFn = () => defaultProbeGwProcesses(this.platform);
    }
    if (options.probeProcessesAsync) {
      this.probeProcessesAsyncFn = options.probeProcessesAsync;
    } else if (!options.probeProcesses && !options.listProcesses && this.platform === 'win32') {
      this.probeProcessesAsyncFn = defaultProbeGwProcessesAsync;
    } else {
      this.probeProcessesAsyncFn = null;
    }
    this.killProcessFn =
      options.killProcess ??
      ((pid, force) =>
        defaultKillProcess(this.platform, pid, force, () => {
          const probe = this.probeProcessesFn();
          return probe.ok ? probe.pids : [];
        }));
    this.isPidAliveFn =
      options.isPidAlive ??
      ((pid: number): boolean | null => {
        if (this.platform === 'win32') {
          const probe = this.probeProcessesFn();
          // A failed tasklist probe is "unknown", never "process gone".
          if (!probe.ok) return null;
          return probe.pids.includes(pid);
        }
        try {
          process.kill(pid, 0);
          return true;
        } catch (err) {
          // ESRCH = conclusively no such process; anything else (e.g. EPERM) is unknown.
          return (err as NodeJS.ErrnoException | null)?.code === 'ESRCH' ? false : null;
        }
      });
  }

  /** Load sessions, reconcile a persisted active session and start the monitor ticker. */
  init(): void {
    if (this.initialized) return;
    this.initialized = true;
    this.loadSessions();
    this.reconcileActiveSession();
    this.startMonitor();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const waiter of this.stoppedWaiters.splice(0)) {
      try {
        waiter(false);
      } catch {
        /* ignore */
      }
    }
    this.cancelRestartTimer();
    this.cancelToolboxTimer();
    this.cancelPostLaunchTimer();
    this.clearStopForceTimer();
    if (this.monitorTimer) {
      clearInterval(this.monitorTimer);
      this.monitorTimer = null;
    }
    // Persist the final heartbeat while running; the next startup reconciles the session.
    if (this.state === 'running' && this.pid !== null) {
      this.touchActiveSession(this.now());
    }
    // Detach from an owned child: the game keeps running after the app quits.
    if (this.child) {
      if (this.childExitHandler) {
        try {
          this.child.removeListener('exit', this.childExitHandler);
        } catch {
          /* ignore */
        }
      }
      this.childExitHandler = null;
      try {
        this.child.unref?.();
      } catch {
        /* ignore */
      }
      this.child = null;
    }
  }

  // ── public API ────────────────────────────────────────────────────────────

  getStatus(): GameStatus {
    this.ensureInit();
    const cached = this.options.detect.getCached();
    return {
      state: this.state,
      pid: this.state === 'stopped' ? null : this.pid,
      executablePath: cached?.executablePath ?? null,
      startedAt: this.state === 'stopped' ? null : this.startedAtIso,
      external: this.state === 'stopped' ? false : this.external,
      characterName: this.state === 'stopped' ? null : this.characterName,
      autoRestarts: this.autoRestarts,
    };
  }

  /** Session history, newest first, limit clamped 1..500. */
  getSessions(limit?: unknown): PlaySession[] {
    this.ensureInit();
    const n = clampInt(limit, 1, 500, 50);
    return this.sessions.slice(0, n).map((s) => ({ ...s }));
  }

  /**
   * Synchronous Gw.exe probe for mod-safety checks.
   * `true` = a Gw.exe process is running, `false` = confirmed not running (or external detection
   * disabled), `null` = the probe could not run (unknown) → callers must fail closed.
   */
  checkGameProcessRunning(): boolean | null {
    if (!this.externalEnabled) return false;
    const probe = this.probeProcessesFn();
    if (!probe.ok) {
      this.logProbeFailure(probe.error);
      return null;
    }
    this.probeFailureLogged = false;
    return probe.pids.length > 0;
  }

  /** PID-capable Gw.exe probe (used by explicit ReforgedBridge injection). */
  probeGameProcessIds(): ProcessProbeResult {
    this.ensureInit();
    if (!this.externalEnabled) return { ok: true, pids: [] };
    const probe = this.probeProcessesFn();
    if (!probe.ok) this.logProbeFailure(probe.error);
    return probe;
  }

  private logProbeFailure(error: string): void {
    if (this.probeFailureLogged) return;
    this.probeFailureLogged = true;
    this.logger?.warn(`Could not verify Gw.exe processes (treating the game state as unknown): ${error}`);
  }

  async launch(payload?: unknown): Promise<LaunchResult> {
    this.ensureInit();
    if (this.restartPromise && !this.restartLaunching) {
      return { ok: false, code: 'already_running', error: 'Character restart is in progress' };
    }
    if (this.pendingReconcile) {
      this.resolvePendingReconcile();
      if (this.pendingReconcile) {
        return { ok: false, code: 'already_running', error: 'Could not verify whether the game is still running' };
      }
    }
    if (this.state !== 'stopped') {
      return { ok: false, code: 'already_running', error: 'Game is already running' };
    }
    const req = isPlainObject(payload) ? payload : {};
    const presetId = typeof req.presetId === 'string' ? req.presetId : null;
    const argsOverride = typeof req.argsOverride === 'string' ? req.argsOverride : null;
    const characterOverride = typeof req.characterOverride === 'string' ? req.characterOverride : null;

    const config = this.options.getConfig();
    let install = this.options.detect.getCached();
    if (!install || !install.found || !install.executablePath || !install.directory) {
      install = this.options.detect.detectInstall();
    }
    if (!install.found || !install.executablePath || !install.directory) {
      return { ok: false, code: 'not_found', error: 'Game installation not found' };
    }

    // Early launch guard (P2-7): a manual launch resets the auto-restart chain and takes the
    // `starting` state synchronously BEFORE awaiting the pre-launch hook, so a concurrent
    // launch() gets `already_running` instead of queuing behind the mods mutex and failing later.
    this.cancelRestartTimer();
    this.lastLaunch = null;
    this.autoRestarts = 0;
    this.state = 'starting';
    this.emitStatus();
    const revertGuard = (): void => {
      if (this.state === 'starting') {
        this.state = 'stopped';
        this.emitStatus();
      }
    };

    if (this.options.onBeforeLaunch) {
      let result: { ok: boolean; error?: string } | null = null;
      try {
        result = await this.options.onBeforeLaunch();
      } catch (err) {
        revertGuard();
        return { ok: false, code: 'mods_apply_failed', error: shortError(err) || 'Applying the mod loadout failed' };
      }
      if (this.disposed) {
        revertGuard();
        return { ok: false, code: 'spawn_failed', error: 'Application is shutting down' };
      }
      if (!result || !result.ok) {
        revertGuard();
        return {
          ok: false,
          code: 'mods_apply_failed',
          error: result?.error || 'Applying the mod loadout failed',
        };
      }
    }

    // We still hold the launch guard; no other launch can pass the entry check while state is 'starting'.
    let baseArgs: string;
    if (argsOverride !== null) {
      baseArgs = argsOverride;
    } else {
      const wantedId = presetId ?? config.game.activePresetId;
      const preset = wantedId ? config.game.presets.find((p) => p.id === wantedId) : undefined;
      baseArgs = preset ? preset.args : config.game.extraArgs;
    }

    const composed = composeLaunchArgs({
      baseArgs,
      autoLogin: config.game.autoLogin,
      email: config.game.email,
      password: this.options.getGamePassword(),
      characterName: config.game.characterName,
      characterOverride,
    });
    if (!composed.ok) {
      revertGuard();
      return { ok: false, code: 'invalid_args', error: composed.error ?? 'Invalid launch arguments' };
    }
    const character =
      (characterOverride ?? '').trim() || config.game.characterName.trim() || null;

    return this.spawnGame(
      {
        exePath: install.executablePath,
        cwd: install.directory,
        tokens: composed.tokens,
        characterName: character,
      },
      false,
      true,
    );
  }

  stop(): { ok: boolean; error?: string } {
    this.ensureInit();
    // A pending auto-restart can be cancelled while the state is already stopped.
    if (this.restartTimer !== null && this.state === 'stopped') {
      this.cancelRestartTimer();
      this.autoRestarts = 0;
      this.lastLaunch = null;
      this.emitStatus();
      return { ok: true };
    }
    if (this.state === 'stopped') return { ok: false, error: 'Game is not running' };
    if (this.state === 'stopping') return { ok: true };
    if (this.state === 'starting') return { ok: false, error: 'Game is still starting' };

    this.stopRequested = true;
    this.state = 'stopping';
    this.cancelToolboxTimer();
    this.cancelPostLaunchTimer();
    this.emitStatus();

    const pid = this.pid;
    if (pid === null) {
      this.resetRuntimeState();
      this.clearActiveSession();
      this.emitStatus();
      return { ok: false, error: 'Game process is unknown' };
    }

    if (this.external) {
      // External processes are not our child; force-kill via taskkill / SIGKILL.
      try {
        this.killProcessFn(pid, true);
      } catch (err) {
        this.logger?.warn('Failed to stop external game process', shortError(err));
      }
    } else {
      const child = this.child;
      try {
        if (this.platform === 'win32' || !child?.kill) {
          this.killProcessFn(pid, false);
        } else {
          child.kill('SIGTERM');
        }
      } catch (err) {
        this.logger?.warn('Failed to request graceful game shutdown', shortError(err));
      }
    }

    this.clearStopForceTimer();
    this.stopForceTimer = setTimeout(() => {
      this.stopForceTimer = null;
      this.forceStop();
    }, this.options.stopGraceMs ?? 4000);
    return { ok: true };
  }

  /**
   * v1.1 launcher-based character switch: validate the character name, manually stop a running
   * game (owned or external; no crash auto-restart), wait until state `stopped` (15 s timeout),
   * then launch again with `characterOverride`. Serialized with the launch guard so concurrent
   * launches are rejected while a restart is in progress.
   */
  restartWithCharacter(payload: unknown): Promise<{ ok: boolean; pid?: number; error?: string }> {
    this.ensureInit();
    if (this.disposed) return Promise.resolve({ ok: false, error: 'Application is shutting down' });
    const raw = isPlainObject(payload) ? payload.characterName : undefined;
    const characterName = typeof raw === 'string' ? raw.trim() : '';
    if (
      characterName.length < 1 ||
      characterName.length > 64 ||
      /[\u0000-\u001F\u007F-\u009F]/.test(characterName)
    ) {
      return Promise.resolve({ ok: false, error: 'Invalid character name' });
    }
    if (this.restartPromise) {
      // Only join an in-flight restart for the same (trimmed, case-sensitive) character; a
      // different target must not receive the first call's result.
      if (this.restartCharacterName === characterName) return this.restartPromise;
      return Promise.resolve({ ok: false, error: 'Character restart is in progress' });
    }
    const promise = this.runRestartWithCharacter(characterName).finally(() => {
      if (this.restartPromise === promise) {
        this.restartPromise = null;
        this.restartCharacterName = null;
      }
    });
    this.restartPromise = promise;
    this.restartCharacterName = characterName;
    return promise;
  }

  private async runRestartWithCharacter(
    characterName: string,
  ): Promise<{ ok: boolean; pid?: number; error?: string }> {
    if (this.state === 'starting') {
      return { ok: false, error: 'Game is still starting' };
    }
    if (this.state === 'running' || this.state === 'stopping') {
      if (this.state === 'running') {
        const stopped = this.stop();
        if (!stopped.ok) return { ok: false, error: stopped.error ?? 'Could not stop the game' };
      }
      const reachedStopped = await this.waitForStopped(15_000);
      if (!reachedStopped) return { ok: false, error: 'Could not stop the game' };
      if (this.disposed) return { ok: false, error: 'Application is shutting down' };
    } else if (this.state !== 'stopped') {
      return { ok: false, error: 'Could not stop the game' };
    }
    this.restartLaunching = true;
    let result: LaunchResult;
    try {
      result = await this.launch({ characterOverride: characterName });
    } finally {
      this.restartLaunching = false;
    }
    if (!result.ok) {
      return { ok: false, error: result.error ?? 'Could not start the game' };
    }
    if (typeof result.pid !== 'number') {
      return { ok: false, error: 'The game process did not report a pid' };
    }
    try {
      const hook = this.options.onCharacterSwitchLaunched?.(result.pid, characterName);
      if (hook && typeof (hook as Promise<void>).catch === 'function') {
        (hook as Promise<void>).catch((err) => {
          this.logger?.warn(`Character switch launch hook failed: ${shortError(err)}`);
        });
      }
    } catch (err) {
      this.logger?.warn(`Character switch launch hook failed: ${shortError(err)}`);
    }
    return { ok: true, pid: result.pid };
  }

  private waitForStopped(timeoutMs: number): Promise<boolean> {
    if (this.state === 'stopped') return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const onStopped = (stopped: boolean): void => finish(stopped);
      const finish = (stopped: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const idx = this.stoppedWaiters.indexOf(onStopped);
        if (idx >= 0) this.stoppedWaiters.splice(idx, 1);
        resolve(stopped && this.state === 'stopped');
      };
      this.stoppedWaiters.push(onStopped);
      const timer = setTimeout(() => finish(false), Math.max(0, timeoutMs));
      timer.unref?.();
    });
  }

  // ── internals: init/reconcile ─────────────────────────────────────────────

  private ensureInit(): void {
    if (!this.initialized) this.init();
  }

  private loadSessions(): void {
    const result = readJsonFile<unknown>(this.sessionsPath);
    if (result.ok) {
      this.sessions = sanitizeSessions(result.value);
    } else if (result.reason === 'corrupt') {
      this.logger?.warn('sessions.json is corrupt and was reset');
      this.sessions = [];
    } else {
      this.sessions = [];
    }
  }

  private persistSessions(): void {
    try {
      writeJsonAtomic(this.sessionsPath, this.sessions.slice(0, 500));
    } catch (err) {
      this.logger?.error('Failed to persist sessions.json', shortError(err));
    }
  }

  private reconcileActiveSession(): void {
    let saved;
    try {
      saved = this.options.stateStore.get().activeSession;
    } catch {
      saved = undefined;
    }
    if (!saved || typeof saved.pid !== 'number' || typeof saved.startedAt !== 'string') return;

    const normalized: ActiveSessionState = {
      pid: saved.pid,
      startedAt: saved.startedAt,
      characterName: typeof saved.characterName === 'string' ? saved.characterName : null,
      external: saved.external === true,
      autoRestarts: typeof saved.autoRestarts === 'number' ? saved.autoRestarts : 0,
      lastSeenAt:
        typeof saved.lastSeenAt === 'string' && saved.lastSeenAt ? saved.lastSeenAt : saved.startedAt,
    };

    const alive = this.probeSessionAlive(normalized.pid);
    if (alive === null) {
      // Probe failed/timed out: do NOT finalize the persisted session (that would split playtime
      // when the monitor later re-adopts the still-running process as a new session). Keep it
      // pending and resolve it on a later successful probe.
      this.pendingReconcile = normalized;
      this.logger?.warn(
        `Could not verify persisted game session (pid ${normalized.pid}); deferring reconciliation until a later probe succeeds`,
      );
      return;
    }
    if (alive) {
      this.resumePersistedSession(normalized, this.now());
      return;
    }
    this.finalizePersistedSession(normalized);
  }

  /** Tri-state liveness probe: true = alive, false = conclusively gone, null = unknown/throw. */
  private probeSessionAlive(pid: number): boolean | null {
    try {
      const value = this.isPidAliveFn(pid);
      if (value === true) return true;
      if (value === false) return false;
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Resolve a deferred startup reconciliation once a later liveness probe succeeds. Leaves the
   * session pending when the probe is still unknown.
   */
  private resolvePendingReconcile(): void {
    const saved = this.pendingReconcile;
    if (!saved) return;
    const alive = this.probeSessionAlive(saved.pid);
    if (alive === null) return;
    if (alive) {
      this.resumePersistedSession(saved, this.now());
    } else {
      this.finalizePersistedSession(saved);
    }
  }

  private resumePersistedSession(saved: ActiveSessionState, now: Date): void {
    // Resume the still-running session with its original start time. We no longer own the
    // process (it survived an app restart), so it is tracked as external.
    this.pendingReconcile = null;
    this.state = 'running';
    this.pid = saved.pid;
    this.external = true;
    this.startedAtMs = Date.parse(saved.startedAt);
    this.startedAtIso = saved.startedAt;
    this.characterName = saved.characterName;
    this.autoRestarts = saved.autoRestarts;
    this.stopRequested = false;
    this.lastLaunch = null;
    this.writeActiveSession(now);
    this.logger?.info(`Resumed running game session (pid ${saved.pid}, started ${saved.startedAt})`);
    // Emit the resolved transition so the renderer and tray/lastGameState snapshot see the
    // resumed session (startup resume happens before tray creation, deferred resume on a tick).
    this.emitStatus();
  }

  private finalizePersistedSession(saved: ActiveSessionState): void {
    // Process is conclusively gone (crash, reboot, or user closed the game while the app was
    // closed): finalize the session using the last known heartbeat.
    this.pendingReconcile = null;
    const endedAtIso = saved.lastSeenAt || saved.startedAt;
    const startedMs = Date.parse(saved.startedAt);
    const endedMs = Date.parse(endedAtIso);
    const durationSeconds =
      Number.isFinite(startedMs) && Number.isFinite(endedMs) ? Math.max(0, Math.round((endedMs - startedMs) / 1000)) : 0;
    const session: PlaySession = {
      id: randomUUID(),
      startedAt: saved.startedAt,
      endedAt: endedAtIso,
      durationSeconds,
      reason: 'unknown',
      exitCode: null,
      characterName: saved.characterName,
    };
    this.sessions.unshift(session);
    if (this.sessions.length > 500) this.sessions.length = 500;
    this.persistSessions();
    try {
      this.options.stateStore.update((draft) => {
        delete draft.activeSession;
      });
    } catch (err) {
      this.logger?.warn('Failed to clear activeSession after reconciliation', shortError(err));
    }
    this.logger?.info(`Finalized interrupted session ${session.id} (${durationSeconds}s, reason unknown)`);
    this.emit('game:session-ended', session);
    this.emitStatus();
  }

  private startMonitor(): void {
    if (this.monitorTimer) return;
    const interval = this.options.externalPollMs ?? 4000;
    this.monitorTimer = setInterval(() => this.monitorTick(), interval);
    // Do not keep a plain Node process alive just for the monitor (Electron keeps the loop alive).
    this.monitorTimer.unref?.();
  }

  // ── internals: spawning ───────────────────────────────────────────────────

  /** True when an owned launch will side-launch GWToolbox (same state as scheduleToolboxLaunch). */
  private toolboxWillLaunch(): boolean {
    if (!this.options.toolbox) return false;
    try {
      const state = this.options.toolbox();
      return !!state && state.installed && state.enabled && !!state.exePath;
    } catch {
      return false;
    }
  }

  /**
   * When GWToolbox is installed & enabled, start Gw.exe with REFBRIDGE_NO_HOOKS=1 so the injected
   * bridge initialises GWCA then disables its hooks before GWToolbox launches (direct-memory mode).
   * Any user-set value (options.env or process.env) is preserved; only an undefined value is set.
   */
  private buildGameSpawnEnv(): NodeJS.ProcessEnv | undefined {
    if (!this.toolboxWillLaunch()) return undefined;
    const env: NodeJS.ProcessEnv = { ...this.envBase };
    if (env.REFBRIDGE_NO_HOOKS === undefined && process.env.REFBRIDGE_NO_HOOKS !== undefined) {
      env.REFBRIDGE_NO_HOOKS = process.env.REFBRIDGE_NO_HOOKS;
    }
    if (env.REFBRIDGE_NO_HOOKS === undefined) env.REFBRIDGE_NO_HOOKS = '1';
    return env;
  }

  private async spawnGame(context: LaunchContext, autoRestarting: boolean, guardAlreadyHeld = false): Promise<LaunchResult> {
    if (!guardAlreadyHeld) {
      if (this.state !== 'stopped') {
        return { ok: false, code: 'already_running', error: 'Game is already running' };
      }
      this.state = 'starting';
      this.emitStatus();
    }

    const gameEnv = this.buildGameSpawnEnv();
    // Capture the user's active keyboard layout while their window is still in the foreground,
    // immediately before spawning owned Gw.exe (Windows only; failures never block the launch).
    let capturedLayout: string | null = null;
    if (this.platform === 'win32' && this.options.keyboardLayoutGuard) {
      try {
        const captured = await this.options.keyboardLayoutGuard.capture();
        if (typeof captured === 'string' && captured.trim().length > 0) {
          capturedLayout = captured.trim();
        }
      } catch (err) {
        this.logger?.warn(`Keyboard layout capture failed: ${shortError(err)}`);
      }
    }
    let child: ChildProcess;
    try {
      child = this.spawnFn(context.exePath, context.tokens, {
        cwd: context.cwd,
        detached: false,
        stdio: 'ignore',
        windowsHide: false,
        ...(gameEnv ? { env: gameEnv } : {}),
      });
    } catch (err) {
      this.state = 'stopped';
      this.emitStatus();
      return { ok: false, code: 'spawn_failed', error: shortError(err) };
    }

    const spawnResult = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ ok: false, error: 'Timed out waiting for the game process to start' });
      }, 5000);
      timer.unref?.();
      const cleanup = () => {
        clearTimeout(timer);
        child.removeListener('spawn', onSpawn);
        child.removeListener('error', onError);
      };
      const onSpawn = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ ok: true });
      };
      const onError = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ ok: false, error: err?.message || 'Failed to start the game' });
      };
      child.once('spawn', onSpawn);
      child.once('error', onError);
    });

    if (!spawnResult.ok) {
      this.state = 'stopped';
      this.emitStatus();
      return { ok: false, code: 'spawn_failed', error: spawnResult.error ?? 'Failed to start the game' };
    }
    if (typeof child.pid !== 'number' || child.pid <= 0) {
      this.state = 'stopped';
      this.emitStatus();
      return { ok: false, code: 'spawn_failed', error: 'The game process did not report a pid' };
    }
    if (this.disposed) {
      try {
        child.unref?.();
      } catch {
        /* ignore */
      }
      this.state = 'stopped';
      return { ok: false, code: 'spawn_failed', error: 'Application is shutting down' };
    }

    const now = this.now();
    this.child = child;
    this.pid = child.pid;
    this.external = false;
    this.startedAtMs = now.getTime();
    this.startedAtIso = now.toISOString();
    this.characterName = context.characterName;
    this.stopRequested = false;
    if (!autoRestarting) this.autoRestarts = 0;
    this.lastLaunch = {
      exePath: context.exePath,
      cwd: context.cwd,
      tokens: [...context.tokens],
      characterName: context.characterName,
    };
    this.launchToken += 1;
    const token = this.launchToken;
    this.state = 'running';

    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      this.handleOwnedExit(child, code, signal, token);
    };
    this.childExitHandler = onExit;
    child.once('exit', onExit);

    this.writeActiveSession(now);
    // Never log raw argv: mask the password value before logging.
    this.logger?.info(
      `Game started (pid ${child.pid}${autoRestarting ? `, auto-restart ${this.autoRestarts}` : ''}): ${context.exePath} ${formatArgsForLog(context.tokens)}`,
    );
    this.emitStatus();
    // Start the keyboard-layout guard only for a successfully spawned owned game (never for
    // external adoption or failed spawns); guard failures never affect the launch.
    if (this.platform === 'win32' && capturedLayout && this.options.keyboardLayoutGuard) {
      try {
        const started = this.options.keyboardLayoutGuard.start(child.pid, capturedLayout) as unknown;
        if (started && typeof (started as Promise<void>).catch === 'function') {
          (started as Promise<void>).catch((err) => {
            this.logger?.warn(`Keyboard layout guard failed: ${shortError(err)}`);
          });
        }
      } catch (err) {
        this.logger?.warn(`Keyboard layout guard failed: ${shortError(err)}`);
      }
    }
    this.scheduleToolboxLaunch(token, child.pid);
    this.schedulePostLaunch(child.pid, token);
    try {
      this.options.detect.recheck();
    } catch (err) {
      this.logger?.warn('Game install recheck after launch failed', shortError(err));
    }
    return { ok: true, pid: child.pid };
  }

  private handleOwnedExit(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null, token: number): void {
    if (this.disposed || token !== this.launchToken || this.child !== child) return;
    this.child = null;
    this.childExitHandler = null;
    this.clearStopForceTimer();
    this.cleanupToolbox();

    const wasStopping = this.stopRequested;
    const exitCode = typeof code === 'number' ? code : null;
    const reason: SessionEndReason = wasStopping
      ? 'stopped'
      : exitCode === null || exitCode === 0
        ? 'normal'
        : 'crash';

    const session = this.buildSession(reason, exitCode);
    this.recordSession(session);
    this.emit('game:session-ended', session);
    this.resetRuntimeState();
    this.clearActiveSession();
    try {
      this.options.detect.recheck();
    } catch (err) {
      this.logger?.warn('Game install recheck after exit failed', shortError(err));
    }

    const exitLabel = exitCode === null ? (signal ?? 'signal') : String(exitCode);
    if (reason === 'crash') {
      this.logger?.warn(`Game exited abnormally (code ${exitLabel})`);
      const config = this.options.getConfig();
      const maxRestarts = clampInt(config.game.maxAutoRestarts, 0, 5);
      if (config.game.autoRestartOnCrash && this.autoRestarts < maxRestarts && this.lastLaunch) {
        this.autoRestarts += 1;
        const delays = this.options.restartDelaysMs ?? [10_000, 30_000];
        const delayMs = this.autoRestarts === 1 ? delays[0] : delays[1];
        this.emitStatus();
        this.logger?.warn(
          `Scheduling auto-restart ${this.autoRestarts}/${maxRestarts} in ${Math.round(delayMs / 1000)} s`,
        );
        this.cancelRestartTimer();
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          void this.runPendingRestart();
        }, delayMs);
        this.restartTimer.unref?.();
        return;
      }
      this.logger?.warn(`Game crashed (exit ${exitLabel}); auto-restart not possible or disabled`);
      this.autoRestarts = 0;
      this.lastLaunch = null;
      this.emitStatus();
      return;
    }

    this.logger?.info(`Game session ended (${reason}, exit ${exitLabel}, ${session.durationSeconds}s)`);
    this.autoRestarts = 0;
    this.lastLaunch = null;
    this.emitStatus();
  }

  private async runPendingRestart(): Promise<void> {
    if (this.disposed || this.state !== 'stopped') return;
    const last = this.lastLaunch;
    if (!last) {
      this.autoRestarts = 0;
      this.emitStatus();
      return;
    }
    const result = await this.spawnGame(last, true);
    if (!result.ok) {
      this.logger?.warn(`Auto-restart failed: ${result.error ?? 'unknown error'}`);
      this.autoRestarts = 0;
      this.lastLaunch = null;
      this.emitStatus();
    }
  }

  private forceStop(): void {
    if (this.state !== 'stopping' || this.pid === null) return;
    const pid = this.pid;
    if (this.external) {
      let stillRunning = true;
      if (this.externalEnabled) {
        const probe = this.probeProcessesFn();
        // Probe failure = unknown → still attempt the forced kill.
        stillRunning = probe.ok ? probe.pids.includes(pid) : true;
      }
      if (stillRunning) {
        try {
          this.killProcessFn(pid, true);
        } catch (err) {
          this.logger?.warn('Force stop of external game process failed', shortError(err));
        }
      }
      return;
    }
    // Owned child: force kill after the grace period.
    try {
      this.killProcessFn(pid, true);
    } catch (err) {
      this.logger?.warn('Force stop of game process failed', shortError(err));
    }
    try {
      this.child?.kill?.('SIGKILL');
    } catch {
      /* ignore */
    }
  }

  // ── internals: external monitoring ────────────────────────────────────────

  private monitorTick(): void {
    if (this.disposed) return;
    const now = this.now();
    if (this.pendingReconcile) {
      // Startup reconciliation was deferred because the liveness probe was unknown. Never adopt
      // the process as a new session or finalize the persisted one until a later probe succeeds.
      this.resolvePendingReconcile();
      return;
    }
    if (this.state === 'running' && this.pid !== null) {
      this.touchActiveSession(now);
    }
    if (!this.externalEnabled) return;
    // Only probe when external detection matters: while stopped (to adopt an externally started
    // game) or while tracking an external session (to detect its end). While our own owned game is
    // starting/running/stopping, the child's `exit` event handles the end of the session — no
    // blocking tasklist call every 4 s.
    const needsProbe = this.state === 'stopped' || this.external;
    if (!needsProbe) return;
    if (this.probeInFlight) return; // async probe still running: single-flight, skip this tick
    if (this.probeProcessesAsyncFn) {
      this.startAsyncMonitorProbe();
      return;
    }
    let probe: ProcessProbeResult;
    try {
      probe = this.probeProcessesFn();
    } catch (err) {
      // A throwing probe is treated like a failed probe (unknown) → fail closed.
      probe = { ok: false, error: shortError(err) || 'Process probe failed' };
    }
    if (!probe.ok) {
      // Unknown process state (probe failed/timed out): never adopt or finalize on this tick.
      this.logProbeFailure(probe.error);
      return;
    }
    this.probeFailureLogged = false;
    this.applyProbePids(probe.pids, now);
  }

  /** Apply a successful probe result to the external-session state machine. */
  private applyProbePids(pids: number[], now: Date): void {
    if (this.state === 'stopped') {
      const running = pids[0];
      if (running !== undefined) {
        // Cancel a pending auto-restart: the user started the game themselves.
        this.cancelRestartTimer();
        this.autoRestarts = 0;
        this.lastLaunch = null;
        this.state = 'running';
        this.pid = running;
        this.external = true;
        this.startedAtMs = now.getTime();
        this.startedAtIso = now.toISOString();
        this.characterName = null;
        this.stopRequested = false;
        this.writeActiveSession(now);
        this.logger?.info(`Detected externally started game process (pid ${running})`);
        this.emitStatus();
      }
      return;
    }
    if (this.external && this.pid !== null) {
      if (this.state === 'running' && !pids.includes(this.pid)) {
        this.finalizeExternalEnd('normal');
      } else if (this.state === 'stopping' && !pids.includes(this.pid)) {
        this.finalizeExternalEnd('stopped');
      }
    }
  }

  /**
   * Launch the non-blocking monitor probe (default: async `tasklist`). The result is applied only
   * if neither dispose nor a session state change happened while the probe was in flight; a stale
   * result is dropped and the next tick re-probes.
   */
  private startAsyncMonitorProbe(): void {
    const probeFn = this.probeProcessesAsyncFn;
    if (!probeFn) return;
    const snapshot = { state: this.state, pid: this.pid, external: this.external };
    this.probeInFlight = true;
    let settled = false;
    const onResult = (probe: ProcessProbeResult): void => {
      if (settled) return;
      settled = true;
      this.probeInFlight = false;
      if (this.disposed) return;
      if (this.state !== snapshot.state || this.pid !== snapshot.pid || this.external !== snapshot.external) {
        // State changed while tasklist ran: drop the stale result, next tick re-probes.
        return;
      }
      if (!probe.ok) {
        this.logProbeFailure(probe.error);
        return;
      }
      this.probeFailureLogged = false;
      this.applyProbePids(probe.pids, this.now());
    };
    try {
      probeFn(onResult);
    } catch (err) {
      onResult({ ok: false, error: shortError(err) || 'Process probe failed' });
    }
  }

  private finalizeExternalEnd(reason: SessionEndReason): void {
    if (this.state === 'stopped' || !this.external) return;
    this.clearStopForceTimer();
    this.cancelToolboxTimer();
    const finalReason: SessionEndReason = this.stopRequested ? 'stopped' : reason;
    const session = this.buildSession(finalReason, null);
    this.recordSession(session);
    this.emit('game:session-ended', session);
    this.resetRuntimeState();
    this.clearActiveSession();
    this.autoRestarts = 0;
    this.lastLaunch = null;
    this.logger?.info(`External game session ended (${finalReason}, ${session.durationSeconds}s)`);
    this.emitStatus();
  }

  // ── internals: session & state helpers ────────────────────────────────────

  private buildSession(reason: SessionEndReason, exitCode: number | null): PlaySession {
    const ended = this.now();
    const startedMs = this.startedAtMs ?? ended.getTime();
    const durationSeconds = Math.max(0, Math.round((ended.getTime() - startedMs) / 1000));
    return {
      id: randomUUID(),
      startedAt: this.startedAtIso ?? ended.toISOString(),
      endedAt: ended.toISOString(),
      durationSeconds,
      reason,
      exitCode,
      characterName: this.characterName,
    };
  }

  private recordSession(session: PlaySession): void {
    this.sessions.unshift(session);
    if (this.sessions.length > 500) this.sessions.length = 500;
    this.persistSessions();
  }

  private cancelPostLaunchTimer(): void {
    if (this.postLaunchTimer) {
      clearTimeout(this.postLaunchTimer);
      this.postLaunchTimer = null;
    }
  }

  private schedulePostLaunch(pid: number, token: number): void {
    this.cancelPostLaunchTimer();
    if (!this.options.onPostLaunch) return;
    const delay = Math.max(0, this.options.postLaunchDelayMs ?? 1200);
    this.postLaunchTimer = setTimeout(() => {
      this.postLaunchTimer = null;
      if (this.disposed || token !== this.launchToken || this.state !== 'running' || this.pid !== pid || this.external) return;
      try {
        const result = this.options.onPostLaunch?.(pid);
        if (result && typeof (result as Promise<void>).catch === 'function') {
          (result as Promise<void>).catch((err) => {
            this.logger?.warn('Post-launch hook failed', shortError(err));
          });
        }
      } catch (err) {
        this.logger?.warn('Post-launch hook failed', shortError(err));
      }
    }, delay);
    this.postLaunchTimer.unref?.();
  }

  private resetRuntimeState(): void {
    this.cancelPostLaunchTimer();
    this.state = 'stopped';
    this.pid = null;
    this.external = false;
    this.startedAtMs = null;
    this.startedAtIso = null;
    this.characterName = null;
    this.stopRequested = false;
    this.launchToken += 1;
  }

  private emitStatus(): void {
    this.emit('game:status', this.getStatus());
    if (this.state === 'stopped' && this.stoppedWaiters.length > 0) {
      for (const waiter of this.stoppedWaiters.splice(0)) {
        try {
          waiter(true);
        } catch {
          /* ignore */
        }
      }
    }
  }

  private writeActiveSession(now: Date = this.now()): void {
    if (this.state === 'stopped' || this.pid === null || this.startedAtIso === null) return;
    const snapshot = {
      pid: this.pid,
      startedAt: this.startedAtIso,
      characterName: this.characterName,
      external: this.external,
      autoRestarts: this.autoRestarts,
      lastSeenAt: now.toISOString(),
    };
    try {
      this.options.stateStore.update((draft) => {
        draft.activeSession = snapshot;
      });
    } catch (err) {
      this.logger?.warn('Failed to persist activeSession', shortError(err));
    }
  }

  private touchActiveSession(now: Date): void {
    if (this.pid === null) return;
    try {
      this.options.stateStore.update((draft) => {
        if (draft.activeSession && draft.activeSession.pid === this.pid) {
          draft.activeSession.lastSeenAt = now.toISOString();
          draft.activeSession.autoRestarts = this.autoRestarts;
          draft.activeSession.characterName = this.characterName;
          draft.activeSession.external = this.external;
        }
      });
    } catch (err) {
      this.logger?.warn('Failed to update activeSession heartbeat', shortError(err));
    }
  }

  private clearActiveSession(): void {
    try {
      if (this.options.stateStore.get().activeSession) {
        this.options.stateStore.update((draft) => {
          delete draft.activeSession;
        });
      }
    } catch (err) {
      this.logger?.warn('Failed to clear activeSession', shortError(err));
    }
  }

  // ── internals: timers & toolbox ───────────────────────────────────────────

  private cancelRestartTimer(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private clearStopForceTimer(): void {
    if (this.stopForceTimer) {
      clearTimeout(this.stopForceTimer);
      this.stopForceTimer = null;
    }
  }

  private cancelToolboxTimer(): void {
    if (this.toolboxTimer) {
      clearTimeout(this.toolboxTimer);
      this.toolboxTimer = null;
    }
  }

  private scheduleToolboxLaunch(token: number, gamePid: number): void {
    this.cancelToolboxTimer();
    if (!this.options.toolbox) return;
    let state: ToolboxState | null = null;
    try {
      state = this.options.toolbox();
    } catch {
      state = null;
    }
    if (!state || !state.installed || !state.enabled || !state.exePath) return;
    const exePath = state.exePath;
    const delayMs = this.options.toolboxDelayMs ?? 2500;
    this.toolboxTimer = setTimeout(() => {
      this.toolboxTimer = null;
      if (this.disposed || token !== this.launchToken || this.state !== 'running' || this.external) return;
      // Headless injection: without `/pid <Gw.exe pid>` GWToolbox.exe opens its interactive
      // InjectWindow and exits with InjectReply_Cancel if the user closes it without confirming.
      // `/localdll` makes the GWToolbox launcher load the toolbox DLL from its own directory
      // (our managed, pinned `tools/gwtoolbox/GWToolboxdll.dll`) instead of the self-updatable
      // copy in `Documents/GWToolboxpp/`; it also skips GWToolbox's own installer/updater.
      const toolboxArgs = ['/localdll', '/pid', String(gamePid)];
      try {
        const child = this.spawnFn(exePath, toolboxArgs, {
          cwd: dirname(exePath),
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
        child.once('error', (err: Error) => {
          this.logger?.warn('GWToolbox could not be started', err?.message ?? 'unknown error');
        });
        child.once('exit', (code: number | null, signal: NodeJS.Signals | null) => {
          if (code !== null && code !== 0) {
            this.logger?.warn(`GWToolbox launcher exited with code ${code}`);
          } else if (code === null && signal) {
            this.logger?.warn(`GWToolbox launcher terminated by signal ${signal}`);
          }
          // The launcher normally injects and exits quickly; forget it so game-end cleanup
          // never targets a possibly reused pid.
          if (this.toolboxChild === child) this.toolboxChild = null;
        });
        child.unref?.();
        this.toolboxChild = child;
        this.logger?.info(`Launched GWToolbox (pid ${child.pid ?? 'unknown'}) /localdll /pid ${gamePid}`);
      } catch (err) {
        this.logger?.warn('GWToolbox could not be started', shortError(err));
      }
    }, delayMs);
    this.toolboxTimer.unref?.();
  }

  private cleanupToolbox(): void {
    this.cancelToolboxTimer();
    const child = this.toolboxChild;
    this.toolboxChild = null;
    if (!child) return;
    const pid = child.pid;
    try {
      if (pid !== undefined && (this.platform === 'win32' || !child.kill)) {
        this.killProcessFn(pid, true);
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      /* ignore cleanup failures */
    }
  }
}

/**
 * Windows `tasklist` probe. Distinguishes "no match" (`{ok:true, pids:[]}`) from a failed probe
 * (non-zero exit, timeout, missing binary → `{ok:false}`), so callers can fail closed.
 */
function defaultProbeGwProcesses(platform: NodeJS.Platform): ProcessProbeResult {
  if (platform !== 'win32') return { ok: true, pids: [] };
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq Gw.exe', '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return { ok: true, pids: parseTasklistGwPids(out) };
  } catch (err) {
    return { ok: false, error: shortError(err) || 'tasklist failed' };
  }
}

/**
 * Non-blocking Windows `tasklist` probe used by the 4 s monitor tick (`execFile`, timeout 3 s).
 * Never throws and calls `done` at most once: `{ok:true, pids}` (no match → empty pids) or
 * `{ok:false, error}` on non-zero exit/timeout/missing binary (callers fail closed).
 */
function defaultProbeGwProcessesAsync(done: (result: ProcessProbeResult) => void): void {
  let settled = false;
  const finish = (result: ProcessProbeResult): void => {
    if (settled) return;
    settled = true;
    done(result);
  };
  try {
    execFile(
      'tasklist',
      ['/FI', 'IMAGENAME eq Gw.exe', '/FO', 'CSV', '/NH'],
      { encoding: 'utf8', timeout: 3000, windowsHide: true },
      (err, stdout) => {
        if (err) {
          finish({ ok: false, error: shortError(err) || 'tasklist failed' });
          return;
        }
        finish({ ok: true, pids: parseTasklistGwPids(typeof stdout === 'string' ? stdout : '') });
      },
    );
  } catch (err) {
    finish({ ok: false, error: shortError(err) || 'tasklist failed' });
  }
}

function defaultKillProcess(platform: NodeJS.Platform, pid: number, force: boolean, listProcesses: () => number[]): boolean {
  if (platform === 'win32') {
    try {
      if (!force) {
        execFileSync('taskkill', ['/PID', String(pid)], { stdio: 'ignore', timeout: 4000, windowsHide: true });
        return true;
      }
      // Force kill the process (and its own child process tree if it has one).
      execFileSync('taskkill', ['/PID', String(pid), '/F', '/T'], { stdio: 'ignore', timeout: 4000, windowsHide: true });
      return true;
    } catch {
      return false;
    }
  }
  try {
    process.kill(pid, force ? 'SIGKILL' : 'SIGTERM');
    return true;
  } catch {
    return !listProcesses().includes(pid);
  }
}
