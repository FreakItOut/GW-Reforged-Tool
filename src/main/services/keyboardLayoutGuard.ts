import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { LoggerLike } from './common';
import { shortError } from './common';

// ─────────────────────────────────────────────────────────────────────────────
// Public surface
// ─────────────────────────────────────────────────────────────────────────────

export interface KeyboardLayoutGuardLike {
  capture: () => Promise<string | null> | string | null;
  start: (pid: number, hkl: string) => void;
}

export interface KeyboardLayoutGuardOptions {
  spawnFn?: typeof spawn;
  /** Capture timeout (default 4000 ms). */
  timeoutMs?: number;
  captureTimeoutMs?: number;
  /** Guard duration passed via GW_LAYOUT_TIMEOUT_SEC (default 180 s). */
  guardTimeoutSec?: number;
  timeoutSec?: number;
  logger?: LoggerLike;
  env?: NodeJS.ProcessEnv;
}

export const LAYOUT_CAPTURE_TIMEOUT_MS = 4000;
export const LAYOUT_GUARD_TIMEOUT_SEC = 180;

const HKL_OUTPUT_RE = /^HKL=0x([0-9A-Fa-f]{1,16})$/m;
const HKL_VALUE_RE = /^(0x[0-9A-Fa-f]{1,16}|[0-9]{1,20})$/;

/** UTF-16LE base64 for PowerShell `-EncodedCommand`. */
export function encodeKeyboardLayoutPowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

/** Resolve `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`, else `powershell.exe`. */
export function resolveKeyboardLayoutPowerShell(env: NodeJS.ProcessEnv = process.env): string {
  const root = String(env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? env.WINDIR ?? '').trim();
  if (root.length > 0) {
    const full = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    if (existsSync(full)) return full;
  }
  return 'powershell.exe';
}

function powershellArgs(script: string): string[] {
  return [
    '-NoProfile',
    '-NonInteractive',
    '-WindowStyle',
    'Hidden',
    '-EncodedCommand',
    encodeKeyboardLayoutPowerShell(script),
  ];
}

/**
 * Fixed capture script: reads the foreground window's thread keyboard layout HKL (or the current
 * thread layout when there is no foreground window) and prints `HKL=0x........`.
 */
export const LAYOUT_CAPTURE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -TypeDefinition @'",
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class GwLayoutNative {',
  '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);',
  '  [DllImport("user32.dll")] public static extern IntPtr GetKeyboardLayout(uint idThread);',
  '}',
  "'@",
  '$hwnd = [GwLayoutNative]::GetForegroundWindow()',
  '[uint32]$tid = 0',
  'if ($hwnd -ne [IntPtr]::Zero) {',
  '  [uint32]$procId = 0',
  '  $tid = [GwLayoutNative]::GetWindowThreadProcessId($hwnd, [ref]$procId)',
  '}',
  '$hkl = [GwLayoutNative]::GetKeyboardLayout($tid)',
  '$mask = [int64]4294967295',
  '$value = $hkl.ToInt64() -band $mask',
  'Write-Output ("HKL=0x{0:X8}" -f $value)',
].join('\n');

/**
 * Fixed guard script: loops up to GW_LAYOUT_TIMEOUT_SEC (default 180 s) every ~500 ms while the
 * target process exists. When the game window's keyboard layout differs from GW_LAYOUT_HKL, it
 * posts WM_INPUTLANGCHANGEREQUEST (0x0050, wParam 0, lParam HKL) to the game window. No Windows
 * settings are written permanently; PID/HKL come only from the child environment. No file writes.
 */
export const LAYOUT_GUARD_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "Add-Type -TypeDefinition @'",
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class GwLayoutNative {',
  '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);',
  '  [DllImport("user32.dll")] public static extern IntPtr GetKeyboardLayout(uint idThread);',
  '  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);',
  '}',
  "'@",
  '$mask = [int64]4294967295',
  '$targetPid = 0',
  'if (-not [int]::TryParse($env:GW_LAYOUT_PID, [ref]$targetPid) -or $targetPid -le 0) { exit 2 }',
  '$hklText = $env:GW_LAYOUT_HKL',
  'if ([string]::IsNullOrWhiteSpace($hklText)) { exit 2 }',
  'try {',
  '  if ($hklText.StartsWith("0x", [System.StringComparison]::OrdinalIgnoreCase)) {',
  '    $target = [Convert]::ToInt64($hklText.Substring(2), 16) -band $mask',
  '  } else {',
  '    $target = [int64]$hklText -band $mask',
  '  }',
  '} catch { exit 2 }',
  '$timeoutSec = 180',
  '$timeoutText = $env:GW_LAYOUT_TIMEOUT_SEC',
  'if (-not [int]::TryParse($timeoutText, [ref]$timeoutSec) -or $timeoutSec -le 0) { $timeoutSec = 180 }',
  '$deadline = [DateTime]::UtcNow.AddSeconds($timeoutSec)',
  'while ([DateTime]::UtcNow -lt $deadline) {',
  '  $proc = Get-Process -Id $targetPid -ErrorAction SilentlyContinue',
  '  if ($null -eq $proc) { exit 0 }',
  '  $hwnd = $proc.MainWindowHandle',
  '  if ($hwnd -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 500; continue }',
  '  [uint32]$procId = 0',
  '  [uint32]$tid = [GwLayoutNative]::GetWindowThreadProcessId($hwnd, [ref]$procId)',
  '  $cur = [GwLayoutNative]::GetKeyboardLayout($tid)',
  '  $curValue = $cur.ToInt64() -band $mask',
  '  if ($curValue -ne $target) {',
  '    [void][GwLayoutNative]::PostMessageW($hwnd, 0x0050, [IntPtr]::Zero, [IntPtr]$target)',
  '    Start-Sleep -Milliseconds 250',
  '    continue',
  '  }',
  '  Start-Sleep -Milliseconds 500',
  '}',
  'exit 0',
].join('\n');

/** Parse `HKL=0x...` from command output (CRLF-normalized, strict per-line match). */
export function parseCapturedHkl(output: unknown): string | null {
  const text =
    typeof output === 'string'
      ? output
      : Buffer.isBuffer(output)
        ? output.toString('utf8')
        : null;
  if (text === null) return null;
  const normalized = text.replace(/\r\n?/g, '\n');
  const match = HKL_OUTPUT_RE.exec(normalized);
  if (!match) return null;
  return `0x${match[1]}`;
}

function isValidPid(pid: unknown): pid is number {
  return typeof pid === 'number' && Number.isInteger(pid) && pid > 0;
}

function isValidHkl(hkl: unknown): hkl is string {
  return typeof hkl === 'string' && HKL_VALUE_RE.test(hkl.trim());
}

interface SpawnLikeChild {
  stdout?: { on?: (event: string, listener: (chunk: unknown) => void) => unknown } | null;
  once?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  unref?: () => void;
  kill?: () => unknown;
}

/**
 * Captures the user's active keyboard layout HKL before Gw.exe starts (PowerShell + user32) and
 * starts a hidden, non-detached PowerShell guard for the spawned game pid that keeps restoring
 * that HKL on the game window for up to 180 s via WM_INPUTLANGCHANGEREQUEST (transparent, no
 * permanent Windows settings changes). Never throws; all failures degrade to null/log.
 */
export class KeyboardLayoutGuard implements KeyboardLayoutGuardLike {
  private readonly options: KeyboardLayoutGuardOptions;
  private readonly spawnFn: typeof spawn;
  private readonly env: NodeJS.ProcessEnv;
  private readonly captureTimeoutMs: number;
  private readonly guardTimeoutSec: number;
  private readonly activePids = new Set<number>();

  constructor(options: KeyboardLayoutGuardOptions = {}) {
    this.options = options;
    this.spawnFn = options.spawnFn ?? spawn;
    this.env = { ...process.env, ...(options.env ?? {}) };
    const captureTimeout = options.timeoutMs ?? options.captureTimeoutMs;
    this.captureTimeoutMs =
      typeof captureTimeout === 'number' && Number.isFinite(captureTimeout) && captureTimeout > 0
        ? Math.floor(captureTimeout)
        : LAYOUT_CAPTURE_TIMEOUT_MS;
    const guardTimeout = options.guardTimeoutSec ?? options.timeoutSec;
    this.guardTimeoutSec =
      typeof guardTimeout === 'number' && Number.isFinite(guardTimeout) && guardTimeout > 0
        ? Math.floor(guardTimeout)
        : LAYOUT_GUARD_TIMEOUT_SEC;
  }

  /** Capture the current foreground keyboard layout HKL (`0x...`), or null on any failure. */
  capture(): Promise<string | null> {
    const command = resolveKeyboardLayoutPowerShell(this.env);
    const args = powershellArgs(LAYOUT_CAPTURE_SCRIPT);
    return new Promise<string | null>((resolve) => {
      let settled = false;
      let timer: NodeJS.Timeout | null = null;
      let child: SpawnLikeChild | null | undefined;
      let output = '';
      const finish = (value: string | null): void => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        resolve(value);
      };
      try {
        child = this.spawnFn(command, args, {
          env: this.env,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore'],
        }) as unknown as SpawnLikeChild;
      } catch (err) {
        this.options.logger?.warn(`Keyboard layout capture failed: ${shortError(err)}`);
        finish(null);
        return;
      }
      if (!child) {
        finish(null);
        return;
      }
      try {
        child.stdout?.on?.('data', (chunk: unknown) => {
          if (typeof chunk === 'string') output += chunk;
          else if (Buffer.isBuffer(chunk)) output += chunk.toString('utf8');
          else if (chunk != null) output += String(chunk);
        });
      } catch {
        /* ignore */
      }
      const onDone = (): void => finish(parseCapturedHkl(output));
      const attach = (event: string, listener: (...args: unknown[]) => void): void => {
        try {
          if (typeof child?.once === 'function') child.once(event, listener);
          else child?.on?.(event, listener);
        } catch {
          /* ignore */
        }
      };
      attach('error', (err: unknown) => {
        this.options.logger?.warn(`Keyboard layout capture failed: ${shortError(err)}`);
        finish(null);
      });
      attach('exit', onDone);
      attach('close', onDone);
      timer = setTimeout(() => {
        try {
          child?.kill?.();
        } catch {
          /* ignore */
        }
        this.options.logger?.warn('Keyboard layout capture timed out');
        finish(null);
      }, this.captureTimeoutMs);
    });
  }

  /** Start the layout guard for an owned game pid; duplicate/invalid requests are ignored. */
  start(pid: number, hkl: string): void {
    if (!isValidPid(pid) || !isValidHkl(hkl)) return;
    const normalizedHkl = hkl.trim();
    if (this.activePids.has(pid)) return;
    this.activePids.add(pid);
    const env: NodeJS.ProcessEnv = {
      ...this.env,
      GW_LAYOUT_PID: String(pid),
      GW_LAYOUT_HKL: normalizedHkl,
      GW_LAYOUT_TIMEOUT_SEC: String(this.guardTimeoutSec),
    };
    const command = resolveKeyboardLayoutPowerShell(env);
    const args = powershellArgs(LAYOUT_GUARD_SCRIPT);
    let child: SpawnLikeChild | null | undefined;
    try {
      child = this.spawnFn(command, args, {
        detached: false,
        windowsHide: true,
        stdio: 'ignore',
        env,
      }) as unknown as SpawnLikeChild;
    } catch (err) {
      this.activePids.delete(pid);
      this.options.logger?.warn(`Keyboard layout guard failed to start: ${shortError(err)}`);
      return;
    }
    if (!child) {
      this.activePids.delete(pid);
      return;
    }
    const cleanup = (): void => {
      this.activePids.delete(pid);
    };
    const attach = (event: string, listener: (...args: unknown[]) => void): void => {
      try {
        if (typeof child?.once === 'function') child.once(event, listener);
        else child?.on?.(event, listener);
      } catch {
        /* ignore */
      }
    };
    attach('exit', cleanup);
    attach('close', cleanup);
    attach('error', (err: unknown) => {
      cleanup();
      this.options.logger?.warn(`Keyboard layout guard process error: ${shortError(err)}`);
    });
    try {
      child.unref?.();
    } catch {
      /* ignore */
    }
  }
}
