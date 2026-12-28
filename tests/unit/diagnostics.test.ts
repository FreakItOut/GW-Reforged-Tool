import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ApiMode, BridgeState, TradeStatus } from '@shared/contracts';
import { collectDiagnostics, DIAGNOSTIC_IDS, probeWritable, type DiagnosticsInput } from '../../src/main/services/diagnostics';
import { makeTempDir, removeTempDir } from './helpers';

let dir: string;

beforeEach(() => {
  dir = makeTempDir('gwrt-diag-');
});

afterEach(() => {
  removeTempDir(dir);
});

function tradeStatus(kamadan: TradeStatus['channels']['kamadan']['state'], ascalon: TradeStatus['channels']['ascalon']['state']): TradeStatus {
  return {
    channels: {
      kamadan: { channel: 'kamadan', state: kamadan, lastMessageAt: null, connectedAt: null, error: kamadan === 'reconnecting' ? 'socket closed' : null },
      ascalon: { channel: 'ascalon', state: ascalon, lastMessageAt: null, connectedAt: null, error: null },
    },
    updatedAt: '2026-12-24T12:00:00.000Z',
  };
}

function baseInput(overrides: Partial<DiagnosticsInput> = {}): DiagnosticsInput {
  return {
    paths: {
      userData: dir,
      config: `${dir}/config.json`,
      logs: `${dir}/logs`,
      backups: `${dir}/backups`,
      mods: `${dir}/mods`,
      tools: `${dir}/tools`,
      tradeHistory: `${dir}/trade-history.jsonl`,
    },
    install: {
      found: true,
      executablePath: 'E:\\Guild Wars\\Gw.exe',
      directory: 'E:\\Guild Wars',
      source: 'config',
      version: null,
      datSizeBytes: 100,
      datModifiedAt: null,
      executableModifiedAt: null,
      warnings: [],
    },
    executableExists: true,
    encryptionAvailable: true,
    tradeStatus: tradeStatus('connected', 'connected'),
    bridgeStatus: { state: 'connected', mode: 'bridge', error: null },
    mods: { conflicts: [], needsApply: false },
    configWritable: true,
    configLoadOk: true,
    autostart: false,
    generatedAt: '2026-12-24T12:00:00.000Z',
    ...overrides,
  };
}

describe('collectDiagnostics', () => {
  it('returns the 9 stable check ids in order with all-ok details', () => {
    const report = collectDiagnostics(baseInput());
    expect(report.generatedAt).toBe('2026-12-24T12:00:00.000Z');
    expect(report.checks.map((c) => c.id)).toEqual([...DIAGNOSTIC_IDS]);
    expect(DIAGNOSTIC_IDS).toEqual([
      'game-install',
      'game-executable',
      'encryption',
      'trade-kamadan',
      'trade-ascalon',
      'refbridge',
      'mods-state',
      'config-writable',
      'autostart',
    ]);
    expect(report.checks.find((c) => c.id === 'game-install')?.ok).toBe(true);
    expect(report.checks.find((c) => c.id === 'game-executable')?.ok).toBe(true);
    expect(report.checks.find((c) => c.id === 'encryption')?.ok).toBe(true);
    expect(report.checks.find((c) => c.id === 'trade-kamadan')?.ok).toBe(true);
    expect(report.checks.find((c) => c.id === 'trade-ascalon')?.ok).toBe(true);
    expect(report.checks.find((c) => c.id === 'refbridge')?.ok).toBe(true);
    expect(report.checks.find((c) => c.id === 'mods-state')?.ok).toBe(true);
    expect(report.checks.find((c) => c.id === 'config-writable')?.ok).toBe(true);
    // Optional feature, disabled in baseInput → neutral (never red).
    expect(report.checks.find((c) => c.id === 'autostart')).toEqual({
      id: 'autostart',
      ok: null,
      detail: 'Autostart is disabled',
    });
    expect(report.checks.filter((c) => c.ok === false)).toEqual([]);
    expect(report.paths).toEqual(baseInput().paths);
  });

  it('reports failures when things are missing', () => {
    const report = collectDiagnostics(
      baseInput({
        install: null,
        executableExists: false,
        encryptionAvailable: false,
        tradeStatus: tradeStatus('reconnecting', 'disabled'),
        mods: {
          conflicts: [{ severity: 'error', kind: 'missing-game', mods: [], message: 'Game folder not found' }],
          needsApply: true,
        },
        configWritable: false,
        configLoadOk: false,
        autostart: null,
      }),
    );
    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(byId['game-install']).toMatchObject({ ok: false, detail: 'No game installation detected' });
    expect(byId['game-executable']).toMatchObject({ ok: false });
    expect(byId['encryption']).toMatchObject({ ok: false });
    expect(byId['encryption'].detail).toMatch(/obfuscated/);
    expect(byId['trade-kamadan'].ok).toBe(false);
    expect(byId['trade-kamadan'].detail).toContain('reconnecting');
    expect(byId['trade-kamadan'].detail).toContain('socket closed');
    expect(byId['trade-ascalon'].ok).toBe(false);
    expect(byId['mods-state'].ok).toBe(false);
    expect(byId['mods-state'].detail).toContain('Loadout changes pending apply');
    expect(byId['mods-state'].detail).toContain('Game folder not found');
    expect(byId['config-writable'].ok).toBe(false);
    expect(byId['autostart']).toMatchObject({ ok: null });
  });

  it('treats warnings-only mods conflicts as ok, and needsApply alone as not ok', () => {
    const warningConflict = collectDiagnostics(
      baseInput({
        mods: { conflicts: [{ severity: 'warning', kind: 'game-running', mods: [], message: 'Game is running' }], needsApply: false },
      }),
    );
    expect(warningConflict.checks.find((c) => c.id === 'mods-state')?.ok).toBe(true);
    const pending = collectDiagnostics(baseInput({ mods: { conflicts: [], needsApply: true } }));
    expect(pending.checks.find((c) => c.id === 'mods-state')?.ok).toBe(false);
  });

  it('degrades gracefully when wave-2 services are absent (wave 1)', () => {
    const report = collectDiagnostics(baseInput({ tradeStatus: null, bridgeStatus: null, mods: null }));
    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(byId['trade-kamadan'].ok).toBeNull();
    expect(byId['trade-ascalon'].ok).toBeNull();
    expect(byId['refbridge'].ok).toBeNull();
    expect(byId['mods-state'].ok).toBeNull();
    expect(report.checks).toHaveLength(9);
  });

  it('reports a missing executable when the install is found but Gw.exe vanished', () => {
    const report = collectDiagnostics(baseInput({ executableExists: false }));
    const exe = report.checks.find((c) => c.id === 'game-executable');
    expect(exe?.ok).toBe(false);
    expect(exe?.detail).toContain('Executable missing');
  });

  it('maps refbridge state/mode: connected→true, error→false, bridge-mode unavailable→false, otherwise null', () => {
    const cases: Array<{ state: BridgeState; mode: ApiMode; ok: boolean | null; detail: RegExp }> = [
      { state: 'connected', mode: 'bridge', ok: true, detail: /connected/i },
      { state: 'connected', mode: 'off', ok: true, detail: /connected/i },
      { state: 'error', mode: 'bridge', ok: false, detail: /error/i },
      { state: 'error', mode: 'off', ok: false, detail: /error/i },
      { state: 'unavailable', mode: 'bridge', ok: false, detail: /not running.*bridge mode/i },
      { state: 'unavailable', mode: 'off', ok: null, detail: /not running/i },
      { state: 'scanning', mode: 'bridge', ok: null, detail: /Scanning/i },
      { state: 'scanning', mode: 'off', ok: null, detail: /Scanning/i },
    ];
    for (const c of cases) {
      const report = collectDiagnostics(baseInput({ bridgeStatus: { state: c.state, mode: c.mode, error: c.state === 'error' ? 'GWCA init failed' : null } }));
      const check = report.checks.find((x) => x.id === 'refbridge');
      expect(check?.ok, `${c.mode}/${c.state}`).toBe(c.ok);
      expect(check?.detail).toMatch(c.detail);
      if (c.state === 'error') expect(check?.detail).toContain('GWCA init failed');
    }
    const missing = collectDiagnostics(baseInput({ bridgeStatus: null }));
    expect(missing.checks.find((c) => c.id === 'refbridge')).toEqual({
      id: 'refbridge',
      ok: null,
      detail: 'ReforgedBridge status unavailable',
    });
  });

  it('maps refbridge to neutral when api.bridge.enabled is false, regardless of state/mode', () => {
    for (const state of ['connected', 'error', 'unavailable', 'scanning'] as BridgeState[]) {
      for (const mode of ['bridge', 'off'] as ApiMode[]) {
        const report = collectDiagnostics(
          baseInput({
            bridgeStatus: {
              state,
              mode,
              enabled: false,
              error: state === 'error' ? 'ignored while disabled' : null,
            },
          }),
        );
        const check = report.checks.find((c) => c.id === 'refbridge');
        expect(check, `${mode}/${state}`).toEqual({
          id: 'refbridge',
          ok: null,
          detail: 'ReforgedBridge disabled',
        });
      }
    }
  });

  it('autostart: enabled → true, disabled/unavailable → neutral null (never false)', () => {
    const enabled = collectDiagnostics(baseInput({ autostart: true }));
    expect(enabled.checks.find((c) => c.id === 'autostart')).toEqual({
      id: 'autostart',
      ok: true,
      detail: 'Autostart is enabled',
    });
    const disabled = collectDiagnostics(baseInput({ autostart: false }));
    expect(disabled.checks.find((c) => c.id === 'autostart')).toEqual({
      id: 'autostart',
      ok: null,
      detail: 'Autostart is disabled',
    });
    const unavailable = collectDiagnostics(baseInput({ autostart: null }));
    expect(unavailable.checks.find((c) => c.id === 'autostart')).toEqual({
      id: 'autostart',
      ok: null,
      detail: 'Autostart status unavailable',
    });
    for (const autostart of [true, false, null]) {
      const report = collectDiagnostics(baseInput({ autostart }));
      expect(report.checks.find((c) => c.id === 'autostart')?.ok).not.toBe(false);
    }
  });
});

describe('probeWritable', () => {
  it('returns true for a writable folder and cleans up its probe file', async () => {
    const { readdirSync } = await import('node:fs');
    expect(probeWritable(dir)).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('returns false when the target is a file (not a directory)', async () => {
    const { writeFileSync } = await import('node:fs');
    const file = `${dir}/blocked`;
    writeFileSync(file, 'x', 'utf8');
    expect(probeWritable(file)).toBe(false);
  });
});
