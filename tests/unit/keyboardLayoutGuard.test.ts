import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  KeyboardLayoutGuard,
  LAYOUT_CAPTURE_SCRIPT,
  LAYOUT_CAPTURE_TIMEOUT_MS,
  LAYOUT_GUARD_SCRIPT,
  LAYOUT_GUARD_TIMEOUT_SEC,
  parseCapturedHkl,
  resolveKeyboardLayoutPowerShell,
} from '../../src/main/services/keyboardLayoutGuard';
import { fakeLogger } from './helpers';

const PID = 4242;
const HKL = '0x04070407';

type SpawnMock = ReturnType<typeof vi.fn>;

function fakeCaptureChild(options: { output?: string; exitCode?: number; emit?: boolean } = {}) {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    kill: ReturnType<typeof vi.fn>;
    unref: ReturnType<typeof vi.fn>;
  };
  child.stdout = new EventEmitter();
  child.kill = vi.fn();
  child.unref = vi.fn();
  if (options.emit !== false) {
    queueMicrotask(() => {
      if (options.output !== undefined) child.stdout.emit('data', Buffer.from(options.output, 'utf8'));
      child.emit('exit', options.exitCode ?? 0, null);
    });
  }
  return child;
}

function fakeGuardChild() {
  const child = new EventEmitter() as EventEmitter & {
    kill: ReturnType<typeof vi.fn>;
    unref: ReturnType<typeof vi.fn>;
  };
  child.kill = vi.fn();
  child.unref = vi.fn();
  return child;
}

function asSpawn(fn: SpawnMock): typeof import('node:child_process').spawn {
  return fn as unknown as typeof import('node:child_process').spawn;
}

function decodedArg(args: readonly string[]): string {
  const index = args.indexOf('-EncodedCommand');
  expect(index).toBeGreaterThanOrEqual(0);
  return Buffer.from(args[index + 1] ?? '', 'base64').toString('utf16le');
}

describe('keyboard layout guard: HKL parsing', () => {
  it('parses strict HKL=0x... lines with LF/CRLF and ignores other lines', () => {
    expect(parseCapturedHkl('HKL=0x04070407')).toBe('0x04070407');
    expect(parseCapturedHkl('HKL=0x04070407\r\n')).toBe('0x04070407');
    expect(parseCapturedHkl('warning: something\r\nHKL=0x04070407\r\n')).toBe('0x04070407');
    expect(parseCapturedHkl(Buffer.from('HKL=0x0C0A0C0A\n', 'utf8'))).toBe('0x0C0A0C0A');
    expect(parseCapturedHkl('HKL=0x0407040a\n')).toBe('0x0407040a');
    expect(parseCapturedHkl('HKL=0x1234567890ABCDEF\n')).toBe('0x1234567890ABCDEF');
  });

  it('rejects malformed, missing, oversized or non-string output', () => {
    for (const bad of [
      '',
      'nothing here',
      'HKL=0x',
      'HKL=0xZZZZ',
      'HKL=0x0407040G',
      'prefix HKL=0x04070407',
      'HKL=0x04070407 suffix',
      'HKL=0x1234567890ABCDEF0', // 17 hex digits > 16
      'hlk=0x04070407',
      'HKL=04070407',
      'HKL=0x04070407x',
    ]) {
      expect(parseCapturedHkl(bad), bad).toBeNull();
    }
    expect(parseCapturedHkl(null)).toBeNull();
    expect(parseCapturedHkl(undefined)).toBeNull();
    expect(parseCapturedHkl(1234)).toBeNull();
    expect(parseCapturedHkl({})).toBeNull();
  });
});

describe('keyboard layout guard: capture()', () => {
  it('spawns PowerShell with a fixed encoded script and parses HKL from stdout', async () => {
    const child = fakeCaptureChild({ output: 'HKL=0x04070407\r\n' });
    const spawnFn = vi.fn(() => child);
    const guard = new KeyboardLayoutGuard({ spawnFn: asSpawn(spawnFn) });

    await expect(guard.capture()).resolves.toBe('0x04070407');

    expect(spawnFn).toHaveBeenCalledTimes(1);
    const [command, args, options] = spawnFn.mock.calls[0] as unknown as [
      string,
      string[],
      { env?: NodeJS.ProcessEnv; windowsHide?: boolean; stdio?: unknown },
    ];
    expect(command.toLowerCase()).toMatch(/powershell(\.exe)?$/);
    expect(args.slice(0, 5)).toEqual(['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand']);
    expect(args).toHaveLength(6);
    const script = decodedArg(args);
    expect(script).toBe(LAYOUT_CAPTURE_SCRIPT);
    expect(script).toContain('GetForegroundWindow');
    expect(script).toContain('GetWindowThreadProcessId');
    expect(script).toContain('GetKeyboardLayout');
    expect(script).toContain('HKL=0x');
    expect(script).not.toContain('SendKeys');
    expect(script).not.toContain('SetKeyboardLayout');
    // Fixed script: no PID/HKL/user string interpolation.
    expect(script).not.toContain(String(PID));
    expect(script).not.toContain('04070407');
    expect(options.windowsHide).toBe(true);
    expect(options.stdio).toEqual(['ignore', 'pipe', 'ignore']);
    expect(options.env?.PATH ?? options.env?.Path).toBeTruthy();
  });

  it('returns null for invalid or missing output and error events without throwing', async () => {
    const invalidOutput = new KeyboardLayoutGuard({
      spawnFn: asSpawn(vi.fn(() => fakeCaptureChild({ output: 'garbage\r\n' }))),
    });
    await expect(invalidOutput.capture()).resolves.toBeNull();

    const emptyOutput = new KeyboardLayoutGuard({ spawnFn: asSpawn(vi.fn(() => fakeCaptureChild({ output: '' }))) });
    await expect(emptyOutput.capture()).resolves.toBeNull();

    const errorChild = fakeCaptureChild({ emit: false });
    const spawnError = vi.fn(() => {
      queueMicrotask(() => errorChild.emit('error', new Error('powershell missing')));
      return errorChild;
    });
    const log = fakeLogger();
    const errored = new KeyboardLayoutGuard({ spawnFn: asSpawn(spawnError), logger: log });
    await expect(errored.capture()).resolves.toBeNull();
    expect(log.warns.some((w) => w.includes('Keyboard layout capture failed'))).toBe(true);
  });

  it('never throws on synchronous spawn failure', async () => {
    const log = fakeLogger();
    const guard = new KeyboardLayoutGuard({
      spawnFn: asSpawn(
        vi.fn(() => {
          throw new Error('spawn EACCES');
        }),
      ),
      logger: log,
    });
    await expect(guard.capture()).resolves.toBeNull();
    expect(log.warns.some((w) => w.includes('spawn EACCES'))).toBe(true);
  });

  it('times out, kills the child and resolves null', async () => {
    const child = fakeCaptureChild({ emit: false });
    const log = fakeLogger();
    const guard = new KeyboardLayoutGuard({
      spawnFn: asSpawn(vi.fn(() => child)),
      timeoutMs: 20,
      logger: log,
    });
    await expect(guard.capture()).resolves.toBeNull();
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(log.warns.some((w) => w.includes('timed out'))).toBe(true);
    expect(LAYOUT_CAPTURE_TIMEOUT_MS).toBe(4000);
  });

  it('also resolves a valid HKL on close events and uses the exported PowerShell resolver', async () => {
    const child = fakeCaptureChild({ emit: false });
    const spawnFn = vi.fn(() => {
      queueMicrotask(() => {
        child.stdout.emit('data', 'HKL=0x04090409\r\n');
        child.emit('close', 0, null);
      });
      return child;
    });
    const guard = new KeyboardLayoutGuard({
      spawnFn: asSpawn(spawnFn),
      env: { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', CUSTOM_FLAG: '1' },
    });
    await expect(guard.capture()).resolves.toBe('0x04090409');
    expect(resolveKeyboardLayoutPowerShell({ SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' }).toLowerCase()).toMatch(
      /powershell(\.exe)?$/,
    );
    expect(resolveKeyboardLayoutPowerShell({ SystemRoot: 'Z:\\does-not-exist-xyz' })).toBe('powershell.exe');
  });
});

describe('keyboard layout guard: start()', () => {
  it('spawns a hidden non-detached guard with env-only PID/HKL/timeout and unrefs it', () => {
    const child = fakeGuardChild();
    const spawnFn = vi.fn(() => child);
    const guard = new KeyboardLayoutGuard({
      spawnFn: asSpawn(spawnFn),
      env: { CUSTOM_LAYOUT_ENV: 'inherited' },
    });

    guard.start(PID, HKL);

    expect(spawnFn).toHaveBeenCalledTimes(1);
    const [command, args, options] = spawnFn.mock.calls[0] as unknown as [
      string,
      string[],
      { detached?: boolean; windowsHide?: boolean; stdio?: unknown; env?: NodeJS.ProcessEnv },
    ];
    expect(command.toLowerCase()).toMatch(/powershell(\.exe)?$/);
    expect(args.slice(0, 5)).toEqual(['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand']);
    expect(args).toHaveLength(6);
    const script = decodedArg(args);
    expect(script).toBe(LAYOUT_GUARD_SCRIPT);
    expect(script).toContain('PostMessageW');
    expect(script).toContain('0x0050');
    expect(script).toContain('GetKeyboardLayout');
    expect(script).toContain('GetWindowThreadProcessId');
    expect(script).toContain('Get-Process');
    expect(script).toContain('MainWindowHandle');
    expect(script).toContain('GW_LAYOUT_PID');
    expect(script).toContain('GW_LAYOUT_HKL');
    expect(script).toContain('GW_LAYOUT_TIMEOUT_SEC');
    expect(script).not.toContain(String(PID));
    expect(script).not.toContain('04070407');
    expect(script).not.toContain('SendKeys');
    expect(script).not.toContain('SetKeyboardLayout');
    expect(options.detached).toBe(false);
    expect(options.windowsHide).toBe(true);
    expect(options.stdio).toBe('ignore');
    expect(options.env?.GW_LAYOUT_PID).toBe(String(PID));
    expect(options.env?.GW_LAYOUT_HKL).toBe(HKL);
    expect(options.env?.GW_LAYOUT_TIMEOUT_SEC).toBe(String(LAYOUT_GUARD_TIMEOUT_SEC));
    expect(options.env?.CUSTOM_LAYOUT_ENV).toBe('inherited');
    expect(options.env?.PATH ?? options.env?.Path).toBeTruthy();
    expect(child.unref).toHaveBeenCalledTimes(1);
  });

  it('passes a custom guard timeout and accepts trimmed HKL/decimal forms', () => {
    const spawnFn = vi.fn(() => fakeGuardChild());
    const guard = new KeyboardLayoutGuard({ spawnFn: asSpawn(spawnFn), guardTimeoutSec: 30 });
    guard.start(77, '  0x04070407  ');
    guard.start(78, '67582983');
    expect(spawnFn).toHaveBeenCalledTimes(2);
    const firstEnv = (spawnFn.mock.calls[0] as unknown as [string, string[], { env: NodeJS.ProcessEnv }])[2].env;
    const secondEnv = (spawnFn.mock.calls[1] as unknown as [string, string[], { env: NodeJS.ProcessEnv }])[2].env;
    expect(firstEnv.GW_LAYOUT_HKL).toBe(HKL);
    expect(firstEnv.GW_LAYOUT_TIMEOUT_SEC).toBe('30');
    expect(secondEnv.GW_LAYOUT_HKL).toBe('67582983');
  });

  it('ignores duplicate active pids and allows a new guard after the child exits/errors', () => {
    const children: Array<ReturnType<typeof fakeGuardChild>> = [];
    const spawnFn = vi.fn(() => {
      const child = fakeGuardChild();
      children.push(child);
      return child;
    });
    const guard = new KeyboardLayoutGuard({ spawnFn: asSpawn(spawnFn) });
    guard.start(PID, HKL);
    guard.start(PID, HKL);
    expect(spawnFn).toHaveBeenCalledTimes(1);
    children[0]!.emit('exit', 0, null);
    guard.start(PID, HKL);
    expect(spawnFn).toHaveBeenCalledTimes(2);

    // Error event cleans up too and logs.
    const log = fakeLogger();
    const errorChild = fakeGuardChild();
    const spawnErr = vi.fn(() => errorChild);
    const guard2 = new KeyboardLayoutGuard({ spawnFn: asSpawn(spawnErr), logger: log });
    guard2.start(99, HKL);
    errorChild.emit('error', new Error('guard died'));
    expect(log.warns.some((w) => w.includes('Keyboard layout guard process error'))).toBe(true);
    guard2.start(99, HKL);
    expect(spawnErr).toHaveBeenCalledTimes(2);
  });

  it('ignores invalid pid/hkl values without spawning', () => {
    const spawnFn = vi.fn(() => fakeGuardChild());
    const guard = new KeyboardLayoutGuard({ spawnFn: asSpawn(spawnFn) });
    const bad: Array<[unknown, unknown]> = [
      [0, HKL],
      [-5, HKL],
      [1.5, HKL],
      [Number.NaN, HKL],
      ['4242', HKL],
      [PID, ''],
      [PID, '   '],
      [PID, 'not-a-hkl'],
      [PID, '0xZZZZ'],
      [PID, '0x1234567890ABCDEF0'],
      [PID, null],
      [PID, undefined],
      [PID, 12345],
    ];
    for (const [pid, hkl] of bad) {
      guard.start(pid as number, hkl as string);
    }
    expect(spawnFn).not.toHaveBeenCalled();
  });

  it('swallows and logs spawn throws, cleaning up the active pid for a later retry', () => {
    const log = fakeLogger();
    let attempt = 0;
    const spawnFn = vi.fn(() => {
      attempt += 1;
      if (attempt === 1) throw new Error('spawn EACCES');
      return fakeGuardChild();
    });
    const guard = new KeyboardLayoutGuard({ spawnFn: asSpawn(spawnFn), logger: log });
    expect(() => guard.start(PID, HKL)).not.toThrow();
    expect(log.warns.some((w) => w.includes('Keyboard layout guard failed to start'))).toBe(true);
    expect(log.warns.some((w) => w.includes('spawn EACCES'))).toBe(true);
    expect(() => guard.start(PID, HKL)).not.toThrow();
    expect(spawnFn).toHaveBeenCalledTimes(2);
  });

  it('handles a missing child object without throwing', () => {
    const spawnFn = vi.fn(() => null);
    const guard = new KeyboardLayoutGuard({ spawnFn: asSpawn(spawnFn) });
    expect(() => guard.start(PID, HKL)).not.toThrow();
    expect(spawnFn).toHaveBeenCalledTimes(1);
  });
});
