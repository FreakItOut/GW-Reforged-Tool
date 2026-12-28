import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { AppConfig, BridgeSnapshot, GameStatus } from '@shared/contracts';
import type { LoggerLike } from './common';
import { shortError } from './common';

// ─────────────────────────────────────────────────────────────────────────────
// Public types & defaults
// ─────────────────────────────────────────────────────────────────────────────

export type AutoEnterOutcome =
  | 'entered'
  | 'left-select'
  | 'timeout'
  | 'not-entered'
  | 'cancelled'
  | 'aborted';

export interface AutoEnterSendResult {
  ok: boolean;
  error?: string;
}

export type AutoEnterSendFn = (pid: number) => Promise<AutoEnterSendResult>;

export interface AutoEnterDeps {
  getBridgeSnapshot: () => BridgeSnapshot;
  getGameStatus: () => GameStatus;
  /** Injected confirm action; defaults to the Windows PowerShell foreground + click helper. */
  sendEnter?: AutoEnterSendFn;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  logger?: LoggerLike;
  getConfig?: () => AppConfig;
  /** Internal cancellation predicate (also optionally supplied by tests). */
  isCancelled?: () => boolean;
}

export interface AutoEnterOptions {
  pollMs?: number;
  detectTimeoutMs?: number;
  settleMs?: number;
  verifyMs?: number;
  retryDelayMs?: number;
  maxAttempts?: number;
  logger?: LoggerLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  getConfig?: () => AppConfig;
  isCancelled?: () => boolean;
}

export const AUTO_ENTER_DEFAULTS = Object.freeze({
  pollMs: 400,
  detectTimeoutMs: 30_000,
  settleMs: 900,
  // Loading into the character can take a few seconds; old-currentCharacter char select must not
  // cause an immediately verified "left select" before loading starts.
  verifyMs: 4_000,
  retryDelayMs: 2_000,
  maxAttempts: 3,
});

const DEFAULT_SLEEP = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, ms));
    timer.unref?.();
  });

const DEFAULT_NOW = (): number => Date.now();

// ─────────────────────────────────────────────────────────────────────────────
// Default Windows synth confirm-click sender (PowerShell foreground activation + click)
// ─────────────────────────────────────────────────────────────────────────────

export const AUTO_ENTER_TIMEOUT_MS = 6000;

/**
 * Proportional position of Guild Wars' character-select "Spielen"/Play button inside the client
 * rect (live-verified at 1920x1080: client point 1600,1063). Enter does not confirm character
 * select; a synthetic left click at this point does.
 */
export const AUTO_CONFIRM_CLICK_X_RATIO = 0.8333333;
export const AUTO_CONFIRM_CLICK_Y_RATIO = 0.9842593;

/** Compute the client-relative confirm button point (rounded); 1920x1080 => 1600,1063. */
export function computeAutoConfirmClickPoint(width: number, height: number): { x: number; y: number } {
  const w = typeof width === 'number' && Number.isFinite(width) && width > 0 ? width : 0;
  const h = typeof height === 'number' && Number.isFinite(height) && height > 0 ? height : 0;
  return {
    x: Math.round(w * AUTO_CONFIRM_CLICK_X_RATIO),
    y: Math.round(h * AUTO_CONFIRM_CLICK_Y_RATIO),
  };
}

/** UTF-16LE base64 for PowerShell `-EncodedCommand`. */
export function encodeAutoEnterPowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

/**
 * Fixed PowerShell script (no user strings interpolated): reads the target PID only from
 * `$env:GW_AUTOENTER_PID`, resolves its main window, robustly brings it to the foreground
 * (AttachThreadInput + ShowWindow + BringWindowToTop + SetForegroundWindow, then verifies the
 * foreground PID is the target), computes the client-rect proportional "Spielen"/Play button
 * point (native `-character` preselects the target; Enter does not confirm), moves the cursor
 * there and performs a left mouse click, then restores the cursor. Exit codes: 0 = click sent,
 * 2 = invalid PID / process / main window unavailable, 3 = foreground focus check failed (no
 * click), other = unexpected error.
 */
export const AUTO_ENTER_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -TypeDefinition @'",
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class GwAutoEnterNative {',
  '  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }',
  '  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
  '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);',
  '  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();',
  '  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);',
  '  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);',
  '  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);',
  '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);',
  '  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);',
  '  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);',
  '  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);',
  '  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);',
  '  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);',
  '}',
  "'@",
  '$targetPid = 0',
  'if (-not [int]::TryParse($env:GW_AUTOENTER_PID, [ref]$targetPid)) { exit 2 }',
  '$proc = Get-Process -Id $targetPid -ErrorAction SilentlyContinue',
  'if ($null -eq $proc) { exit 2 }',
  '$hwnd = $proc.MainWindowHandle',
  'if ($hwnd -eq [IntPtr]::Zero) { exit 2 }',
  '$fgHwnd = [GwAutoEnterNative]::GetForegroundWindow()',
  '[uint32]$fgPid = 0',
  '[uint32]$fgThread = [GwAutoEnterNative]::GetWindowThreadProcessId($fgHwnd, [ref]$fgPid)',
  '[uint32]$curThread = [GwAutoEnterNative]::GetCurrentThreadId()',
  '[void][GwAutoEnterNative]::AttachThreadInput($curThread, $fgThread, $true)',
  '[void][GwAutoEnterNative]::ShowWindow($hwnd, 9)',
  '[void][GwAutoEnterNative]::BringWindowToTop($hwnd)',
  '[void][GwAutoEnterNative]::SetForegroundWindow($hwnd)',
  '[void][GwAutoEnterNative]::AttachThreadInput($curThread, $fgThread, $false)',
  'Start-Sleep -Milliseconds 400',
  '$fgHwnd = [GwAutoEnterNative]::GetForegroundWindow()',
  '[uint32]$fgPid = 0',
  '[void][GwAutoEnterNative]::GetWindowThreadProcessId($fgHwnd, [ref]$fgPid)',
  'if ($fgPid -ne $targetPid) { exit 3 }',
  '$rect = New-Object GwAutoEnterNative+RECT',
  'if (-not [GwAutoEnterNative]::GetClientRect($hwnd, [ref]$rect)) { exit 4 }',
  '$pt = New-Object GwAutoEnterNative+POINT',
  `$pt.X = [int][Math]::Round($rect.Right * ${AUTO_CONFIRM_CLICK_X_RATIO})`,
  `$pt.Y = [int][Math]::Round($rect.Bottom * ${AUTO_CONFIRM_CLICK_Y_RATIO})`,
  'if (-not [GwAutoEnterNative]::ClientToScreen($hwnd, [ref]$pt)) { exit 4 }',
  '$old = New-Object GwAutoEnterNative+POINT',
  'if (-not [GwAutoEnterNative]::GetCursorPos([ref]$old)) { $old.X = 0; $old.Y = 0 }',
  '[void][GwAutoEnterNative]::SetCursorPos($pt.X, $pt.Y)',
  'Start-Sleep -Milliseconds 120',
  '[GwAutoEnterNative]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)',
  'Start-Sleep -Milliseconds 80',
  '[GwAutoEnterNative]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)',
  'Start-Sleep -Milliseconds 150',
  '[void][GwAutoEnterNative]::SetCursorPos($old.X, $old.Y)',
  'exit 0',
].join('\n');

/** Resolve `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`, else `powershell.exe`. */
export function resolveAutoEnterPowerShell(env: NodeJS.ProcessEnv = process.env): string {
  const root = String(env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? env.WINDIR ?? '').trim();
  if (root.length > 0) {
    const full = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    if (existsSync(full)) return full;
  }
  return 'powershell.exe';
}

export interface AutoEnterCommand {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

/** Build the fixed PowerShell helper command; the PID is passed ONLY via child env. */
export function buildAutoEnterCommand(pid: number, baseEnv: NodeJS.ProcessEnv = process.env): AutoEnterCommand {
  const env: NodeJS.ProcessEnv = { ...process.env, ...baseEnv, GW_AUTOENTER_PID: String(pid) };
  return {
    command: resolveAutoEnterPowerShell(env),
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-EncodedCommand',
      encodeAutoEnterPowerShell(AUTO_ENTER_SCRIPT),
    ],
    env,
  };
}

export interface WindowsSendEnterOptions {
  spawnFn?: typeof spawn;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

interface SpawnLikeChild {
  once?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  kill?: () => unknown;
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message || err.name || 'error';
  if (typeof err === 'string') return err;
  return 'error';
}

/**
 * Create the default Windows synthetic-Enter sender (injectable spawn for hermetic tests).
 * Never throws: spawn failures, exit != 0 and timeouts resolve `{ok:false, error}`.
 */
export function createWindowsSendEnter(options: WindowsSendEnterOptions = {}): AutoEnterSendFn {
  const spawnFn = options.spawnFn ?? spawn;
  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : AUTO_ENTER_TIMEOUT_MS;
  const baseEnv = options.env ?? process.env;
  return (pid: number): Promise<AutoEnterSendResult> => {
    let command: AutoEnterCommand;
    try {
      command = buildAutoEnterCommand(pid, baseEnv);
    } catch (err) {
      return Promise.resolve({ ok: false, error: errorText(err) });
    }
    return new Promise<AutoEnterSendResult>((resolve) => {
      let settled = false;
      let timer: NodeJS.Timeout | null = null;
      const finish = (result: AutoEnterSendResult): void => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        resolve(result);
      };
      let child: SpawnLikeChild | null | undefined;
      try {
        child = spawnFn(command.command, command.args, {
          env: command.env,
          windowsHide: true,
          stdio: 'ignore',
        }) as unknown as SpawnLikeChild;
      } catch (err) {
        finish({ ok: false, error: errorText(err) });
        return;
      }
      timer = setTimeout(() => {
        try {
          child?.kill?.();
        } catch {
          /* ignore */
        }
        finish({ ok: false, error: 'timeout' });
      }, timeoutMs);
      timer.unref?.();
      const attach = (event: string, listener: (...args: unknown[]) => void): void => {
        try {
          if (typeof child?.once === 'function') child.once(event, listener);
          else child?.on?.(event, listener);
        } catch {
          /* ignore */
        }
      };
      attach('error', (err: unknown) => finish({ ok: false, error: errorText(err) }));
      const onExit = (code: unknown, signal?: unknown): void => {
        if (code === 0) {
          finish({ ok: true });
        } else if (typeof code === 'number') {
          finish({ ok: false, error: `exit ${code}` });
        } else {
          finish({ ok: false, error: `signal ${String(signal ?? 'unknown')}` });
        }
      };
      attach('exit', onExit);
      attach('close', onExit);
    });
  };
}

/** Default Windows implementation used when no `sendEnter` dependency is injected. */
export const windowsSendEnter: AutoEnterSendFn = createWindowsSendEnter();

// ─────────────────────────────────────────────────────────────────────────────
// Pure helpers
// ─────────────────────────────────────────────────────────────────────────────

function trimName(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function namesMatch(a: unknown, b: unknown): boolean {
  const left = trimName(a);
  const right = trimName(b);
  if (left.length === 0 || right.length === 0) return false;
  if (left === right) return true;
  return left.toLowerCase() === right.toLowerCase();
}

function snapshotConnectedToPid(snapshot: BridgeSnapshot | null, pid: number): boolean {
  if (!snapshot) return false;
  return snapshot.status?.state === 'connected' && snapshot.status.pid === pid;
}

/**
 * Character select for the target: connected to THIS pid, not in game (`playerState == null`),
 * and the account/character roster contains the target name. Do NOT require `currentCharacter`
 * to match: live GW bridge still reports the OLD character as currentCharacter while at character
 * select (the `-character <target>` CLI argument only preselects the matching roster entry).
 */
function snapshotShowsTargetCharacterSelect(
  snapshot: BridgeSnapshot | null,
  pid: number,
  target: string,
): boolean {
  if (!snapshotConnectedToPid(snapshot, pid)) return false;
  if (snapshot!.playerState != null) return false;
  const roster = Array.isArray(snapshot!.characters) ? snapshot!.characters : [];
  return roster.some((c) => namesMatch(c?.name, target));
}

function snapshotShowsEntered(snapshot: BridgeSnapshot | null, pid: number): boolean {
  if (!snapshotConnectedToPid(snapshot, pid)) return false;
  return snapshot!.playerState != null;
}

/**
 * After Enter: the bridge still reports connected pid + playerState null, but `currentCharacter`
 * switched to the target (or another character). This is the loading hand-off out of character
 * select, so stop retrying (left-select) and never send another Enter in game/chat.
 */
function snapshotShowsTargetAsCurrentCharacter(snapshot: BridgeSnapshot | null, pid: number, target: string): boolean {
  if (!snapshotConnectedToPid(snapshot, pid)) return false;
  if (snapshot!.playerState != null) return false;
  return namesMatch(snapshot!.currentCharacter?.name, target);
}

function configAllowsAutoEnter(getConfig: AutoEnterDeps['getConfig']): boolean {
  if (typeof getConfig !== 'function') return true;
  try {
    return getConfig()?.game?.autoEnterCharacter === true;
  } catch {
    return false;
  }
}

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function nonNegativeInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

// ─────────────────────────────────────────────────────────────────────────────
// Runner
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Detect the target character preselected in character select, wait for it to settle, then send
 * synthetic Enter (at most maxAttempts) and verify the game entered. Never sends more Enters once
 * character select was left (playerState visible or currentCharacter/connection changed/loading).
 * All waits use the injectable sleep; cancellation is checked at every step.
 */
export async function runAutoEnter(
  deps: AutoEnterDeps,
  pid: number,
  characterName: string,
  options: AutoEnterOptions = {},
): Promise<AutoEnterOutcome> {
  const logger = options.logger ?? deps.logger;
  if (!configAllowsAutoEnter(deps.getConfig ?? options.getConfig)) {
    logger?.debug?.('auto-enter: disabled in config');
    return 'cancelled';
  }
  const target = trimName(characterName);
  if (target.length === 0) {
    logger?.warn('auto-enter: no target character name');
    return 'aborted';
  }
  const sleep = deps.sleep ?? options.sleep ?? DEFAULT_SLEEP;
  const now = deps.now ?? options.now ?? DEFAULT_NOW;
  const isCancelled = (): boolean => deps.isCancelled?.() === true || options.isCancelled?.() === true;
  const sendEnter = deps.sendEnter ?? windowsSendEnter;
  const pollMs = positiveInt(options.pollMs, AUTO_ENTER_DEFAULTS.pollMs);
  const detectTimeoutMs = nonNegativeInt(options.detectTimeoutMs, AUTO_ENTER_DEFAULTS.detectTimeoutMs);
  const settleMs = nonNegativeInt(options.settleMs, AUTO_ENTER_DEFAULTS.settleMs);
  const verifyMs = nonNegativeInt(options.verifyMs, AUTO_ENTER_DEFAULTS.verifyMs);
  const retryDelayMs = nonNegativeInt(options.retryDelayMs, AUTO_ENTER_DEFAULTS.retryDelayMs);
  const maxAttempts = Math.max(1, positiveInt(options.maxAttempts, AUTO_ENTER_DEFAULTS.maxAttempts));

  const gameRunning = (): boolean => {
    try {
      const status = deps.getGameStatus();
      return !!status && status.state === 'running' && status.pid === pid;
    } catch {
      return false;
    }
  };
  const readSnapshot = (): BridgeSnapshot | null => {
    try {
      return deps.getBridgeSnapshot() ?? null;
    } catch {
      return null;
    }
  };
  const entered = (): AutoEnterOutcome => {
    logger?.info('auto-enter: character entered');
    return 'entered';
  };
  const leftSelect = (reason: string): AutoEnterOutcome => {
    logger?.debug?.(`auto-enter: left character select (${reason})`);
    return 'left-select';
  };

  // 1) Wait/poll for connected bridge snapshot in character select with the target preselected.
  const detectDeadline = now() + detectTimeoutMs;
  const maxDetectPolls = Math.max(1, Math.ceil(detectTimeoutMs / pollMs));
  let detected = false;
  let detectPolls = 0;
  for (;;) {
    if (isCancelled()) {
      logger?.debug?.('auto-enter: cancelled');
      return 'cancelled';
    }
    if (!gameRunning()) {
      logger?.debug?.('auto-enter: game stopped or pid changed, aborting');
      return 'aborted';
    }
    const snapshot = readSnapshot();
    if (snapshotShowsEntered(snapshot, pid)) return entered();
    if (snapshotShowsTargetCharacterSelect(snapshot, pid, target)) {
      detected = true;
      break;
    }
    if (detectPolls >= maxDetectPolls || now() >= detectDeadline) break;
    const remaining = detectDeadline - now();
    await sleep(remaining > 0 && remaining < pollMs ? remaining : pollMs);
    detectPolls += 1;
  }
  if (!detected) {
    if (isCancelled()) return 'cancelled';
    if (!gameRunning()) return 'aborted';
    logger?.warn(`auto-enter: timed out waiting for character select (${target})`);
    return 'timeout';
  }

  // 2) Let character select settle (UI animation/input lock), then re-check before any key.
  if (settleMs > 0) await sleep(settleMs);
  if (isCancelled()) return 'cancelled';
  if (!gameRunning()) return 'aborted';
  {
    const snapshot = readSnapshot();
    if (snapshotShowsEntered(snapshot, pid)) return entered();
    if (!snapshotShowsTargetCharacterSelect(snapshot, pid, target)) {
      // A stale snapshot from another pid (old game/bridge) or a disconnected bridge is not
      // character select for this run; treat leaving the target select as left-select.
      return leftSelect('before Enter');
    }
  }

  // 3) Attempts: send Enter only while char select + target is still shown; verify afterwards.
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (isCancelled()) return 'cancelled';
    if (!gameRunning()) return 'aborted';
    const before = readSnapshot();
    if (snapshotShowsEntered(before, pid)) return entered();
    if (!snapshotShowsTargetCharacterSelect(before, pid, target)) {
      return leftSelect('before Enter attempt');
    }

    let result: AutoEnterSendResult;
    try {
      result = await sendEnter(pid);
    } catch (err) {
      result = { ok: false, error: shortError(err) };
    }
    if (isCancelled()) return 'cancelled';
    if (!result || result.ok !== true) {
      logger?.warn(`auto-enter: confirm click failed (${result?.error ?? 'unknown'})`);
      if (attempt >= maxAttempts) break;
      if (retryDelayMs > 0) await sleep(retryDelayMs);
      continue;
    }

    // 4) Verify: playerState visible => entered. Leaving character select (currentCharacter no
    // longer target / disconnected / loading) stops immediately: never send another Enter in game.
    const verifyDeadline = now() + verifyMs;
    const maxVerifyPolls = Math.max(1, Math.ceil(verifyMs / pollMs));
    let verifyPolls = 0;
    let stillInSelect = true;
    for (;;) {
      if (isCancelled()) return 'cancelled';
      if (!gameRunning()) return 'aborted';
      const snapshot = readSnapshot();
      if (snapshotShowsEntered(snapshot, pid)) return entered();
      if (snapshotShowsTargetAsCurrentCharacter(snapshot, pid, target)) {
        stillInSelect = false;
        return leftSelect('after Enter: currentCharacter switched (loading)');
      }
      if (!snapshotShowsTargetCharacterSelect(snapshot, pid, target)) {
        stillInSelect = false;
        return leftSelect('after Enter: roster/connection gone');
      }
      if (verifyPolls >= maxVerifyPolls || now() >= verifyDeadline) break;
      const remaining = verifyDeadline - now();
      await sleep(remaining > 0 && remaining < pollMs ? remaining : pollMs);
      verifyPolls += 1;
    }
    if (stillInSelect) {
      logger?.debug?.(`auto-enter: still in character select after attempt ${attempt}/${maxAttempts}`);
    }
    if (attempt < maxAttempts) {
      if (retryDelayMs > 0) await sleep(retryDelayMs);
    }
  }

  if (isCancelled()) return 'cancelled';
  if (!gameRunning()) return 'aborted';
  {
    const finalSnapshot = readSnapshot();
    if (snapshotShowsEntered(finalSnapshot, pid)) return entered();
    if (!snapshotShowsTargetCharacterSelect(finalSnapshot, pid, target)) {
      return leftSelect('after attempts: roster/connection gone');
    }
  }
  logger?.warn(`auto-enter: character select still open after ${maxAttempts} attempts`);
  return 'not-entered';
}

// ─────────────────────────────────────────────────────────────────────────────
// Service
// ─────────────────────────────────────────────────────────────────────────────

export interface CharacterAutoEnterServiceOptions extends AutoEnterDeps, AutoEnterOptions {
  /** Injectable spawn for the default Windows sendEnter implementation (tests). */
  spawnFn?: typeof spawn;
  env?: NodeJS.ProcessEnv;
  sendEnterTimeoutMs?: number;
}

export class CharacterAutoEnterService {
  private readonly options: CharacterAutoEnterServiceOptions;
  private token = 0;
  private disposed = false;
  private lastRun: Promise<AutoEnterOutcome | null> | null = null;
  private readonly defaultSendEnter: AutoEnterSendFn;

  constructor(options: CharacterAutoEnterServiceOptions) {
    this.options = options;
    this.defaultSendEnter = createWindowsSendEnter({
      spawnFn: options.spawnFn,
      env: options.env,
      timeoutMs: options.sendEnterTimeoutMs,
    });
  }

  /**
   * Cancel any previous run and start a new non-blocking auto-enter run. Returns the run promise
   * for tests/callers that want to await it (the main-process wiring does not await it).
   * Config disabled (`game.autoEnterCharacter !== true`) => no run (`null`).
   */
  schedule(pid: number, characterName: string): Promise<AutoEnterOutcome | null> {
    if (this.disposed) return Promise.resolve(null);
    this.cancel();
    const getConfig = this.options.getConfig;
    if (typeof getConfig === 'function' && !configAllowsAutoEnter(getConfig)) {
      this.options.logger?.debug?.('auto-enter: disabled in config');
      return Promise.resolve(null);
    }
    const token = ++this.token;
    const deps: AutoEnterDeps = {
      getBridgeSnapshot: this.options.getBridgeSnapshot,
      getGameStatus: this.options.getGameStatus,
      sendEnter: this.options.sendEnter ?? this.defaultSendEnter,
      sleep: this.options.sleep,
      now: this.options.now,
      logger: this.options.logger,
      getConfig: this.options.getConfig,
      isCancelled: () => this.disposed || this.token !== token,
    };
    const runOptions: AutoEnterOptions = {
      pollMs: this.options.pollMs,
      detectTimeoutMs: this.options.detectTimeoutMs,
      settleMs: this.options.settleMs,
      verifyMs: this.options.verifyMs,
      retryDelayMs: this.options.retryDelayMs,
      maxAttempts: this.options.maxAttempts,
      logger: this.options.logger,
      sleep: this.options.sleep,
      now: this.options.now,
      getConfig: this.options.getConfig,
    };
    let run!: Promise<AutoEnterOutcome | null>;
    run = runAutoEnter(deps, pid, characterName, runOptions)
      .catch((err): AutoEnterOutcome => {
        this.options.logger?.warn('auto-enter: unexpected failure', shortError(err));
        return 'aborted';
      })
      .then((outcome) => {
        if (this.lastRun === run) this.lastRun = null;
        this.options.logger?.debug?.(`auto-enter: finished (${outcome})`);
        return outcome;
      });
    this.lastRun = run;
    return run;
  }

  /** Invalidate the active run (it aborts promptly at the next check/sleep boundary). */
  cancel(): void {
    this.token += 1;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.token += 1;
    this.lastRun = null;
  }
}
