import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig, DiagnosticsReport, GWToolboxPluginsState, SystemCheckReport } from '@shared/contracts';
import { createDefaultConfig } from '../../src/main/services/configValidation';
import {
  DIAGNOSTICS_PACKAGE_LOG_CAP_BYTES,
  buildDiagnosticsPackage,
  collectBridgeDiscoveryMetadata,
  defaultDiagnosticsPackageName,
  isSecretKey,
  readLogTailCapped,
  readRedactedLogTail,
  redactConfigForPackage,
  redactPackageJson,
  redactPackageText,
  redactStateForPackage,
} from '../../src/main/services/diagnosticsPackage';
import { readZipEntries } from '../../src/main/services/zip';
import { makeTempDir, removeTempDir } from './helpers';

let dir: string;
let logsDir: string;
let bridgeDir: string;

beforeEach(() => {
  dir = makeTempDir('gwrt-diagpkg-');
  logsDir = join(dir, 'logs');
  bridgeDir = join(dir, 'bridge');
  mkdirSync(logsDir, { recursive: true });
  mkdirSync(bridgeDir, { recursive: true });
});

afterEach(() => {
  removeTempDir(dir);
});

const DISCOVERY_TOKEN = 'token-super-secret-123456';

function writeDiscovery(): void {
  writeFileSync(
    join(bridgeDir, 'bridge-4242.json'),
    JSON.stringify({
      pid: 4242,
      port: 5180,
      token: DISCOVERY_TOKEN,
      protocol: 1,
      bridgeVersion: '1.3.0',
      gwcaVersion: '4.13.1',
      startedAt: '2026-12-24T11:59:00.000Z',
    }),
    'utf8',
  );
}

function sampleDiagnostics(): DiagnosticsReport {
  return {
    generatedAt: '2026-12-24T12:00:00.000Z',
    checks: [{ id: 'game-install', ok: true, detail: 'Found via config: E:\\Guild Wars' }],
    paths: {
      userData: dir,
      config: join(dir, 'config.json'),
      logs: logsDir,
      backups: join(dir, 'backups'),
      mods: join(dir, 'mods'),
      tools: join(dir, 'tools'),
      tradeHistory: join(dir, 'trade-history.jsonl'),
    },
  };
}

function sampleSystemCheck(): SystemCheckReport {
  return {
    generatedAt: '2026-12-24T12:00:00.000Z',
    groups: [
      { id: 'app', title: 'App', checks: [{ id: 'app-version', label: 'App version', status: 'info', value: '1.0.0' }] },
    ],
  };
}

function sampleConfig(): AppConfig {
  const config = createDefaultConfig();
  config.game.email = 'hero@example.com';
  config.game.savedCharacterNames = ['Hero', 'Müller'];
  config.discord.hasWebhook = true;
  config.game.characterName = 'Hero';
  return config;
}

describe('redaction helpers', () => {
  it('redacts emails, -email args, passwords, tokens, API keys, Authorization and Discord webhooks', () => {
    const text = [
      'start -email hero@example.com -password topsecret -character "Müller"',
      'contact someone@example.org for details',
      'token=abc123 X-Api-Key: key-999 Authorization: Bearer bearer-xyz',
      'webhook https://discord.com/api/webhooks/123/supersecret and https://canary.discord.com/api/v10/webhooks/9/abcDEF',
      '{"password":"p@ss","apiKey":"k1","secret":"s1"}',
    ].join('\n');
    const out = redactPackageText(text);
    for (const leaked of ['hero@example.com', 'someone@example.org', 'topsecret', 'abc123', 'key-999', 'bearer-xyz', 'supersecret', 'abcDEF', 'p@ss', 'k1', 's1']) {
      expect(out, leaked).not.toContain(leaked);
    }
    expect(out).toContain('[REDACTED_EMAIL]');
    expect(out).toContain('[REDACTED_WEBHOOK]');
    expect(out).toContain('-character "Müller"'); // character names are not secrets
    expect(out).toContain('X-Api-Key: [REDACTED]');
  });

  it('blanks game.email and redacts secret-like values from the config copy (harmless flags kept)', () => {
    const config = {
      ...sampleConfig(),
      webhookUrl: 'https://discord.com/api/webhooks/1/secret',
      discordWebhook: 'https://discord.com/api/webhooks/2/secret2',
      accessToken: 'access-secret',
      nested: { apiKey: 'k', token: 't', keep: 'visible' },
    } as unknown as AppConfig;
    const redacted = redactConfigForPackage(config) as unknown as Record<string, unknown>;
    const game = redacted.game as Record<string, unknown>;
    expect(game.email).toBe('');
    expect(game.characterName).toBe('Hero');
    expect(game.savedCharacterNames).toEqual(['Hero', 'Müller']);
    expect(redacted.webhookUrl).toBe('[REDACTED]');
    expect(redacted.discordWebhook).toBe('[REDACTED]');
    expect(redacted.accessToken).toBe('[REDACTED]');
    expect(redacted.nested).toEqual({ apiKey: '[REDACTED]', token: '[REDACTED]', keep: 'visible' });
    // Boolean secrets-status flag (discord.hasWebhook) is harmless and stays readable.
    expect(redacted.discord).toEqual({ enabled: false, hasWebhook: true });
    const text = JSON.stringify(redacted);
    expect(text).not.toContain('hero@example.com');
    expect(text).not.toContain('/webhooks/1/secret');
    expect(text).not.toContain('/webhooks/2/secret2');
    expect(text).not.toContain('access-secret');
  });

  it('redacts secret-like values from state and redacts free text values', () => {
    const state = {
      mods: { expensive: 'keep', appliedGameDir: 'c:\\games\\gw' },
      activeSession: { pid: 123, token: 'abc', note: 'mail me at a@b.co' },
      secret: 'shh',
    };
    const out = redactStateForPackage(state) as Record<string, unknown>;
    expect(out.secret).toBe('[REDACTED]');
    expect(out.mods).toEqual({ expensive: 'keep', appliedGameDir: 'c:\\games\\gw' });
    const session = out.activeSession as Record<string, unknown>;
    expect(session.pid).toBe(123);
    expect(session.token).toBe('[REDACTED]');
    expect(session.note).toBe('mail me at [REDACTED_EMAIL]');
    expect(JSON.stringify(out)).not.toContain('shh');
    expect(JSON.stringify(out)).not.toContain('a@b.co');
  });

  it('P2-8: redacts X-Reforged-Token, Cookie and prefixed/suffixed secret keys; keeps harmless booleans', () => {
    const text = [
      'X-Reforged-Token: bridge-token-secret-1',
      'x-reforged-token=bridge-token-secret-2',
      'Cookie: session=abc123; theme=dark',
      'x-api-key: key-secret-4',
      '{"discordWebhook":"https://discord.com/api/webhooks/1/hook-secret","accessToken":"tok-secret-3"}',
    ].join('\n');
    const out = redactPackageText(text);
    for (const secret of ['bridge-token-secret-1', 'bridge-token-secret-2', 'abc123', 'theme=dark', 'key-secret-4', 'hook-secret', 'tok-secret-3']) {
      expect(out, secret).not.toContain(secret);
    }
    expect(out).toContain('X-Reforged-Token: [REDACTED]');
    expect(out).toContain('Cookie: [REDACTED]');

    for (const key of ['discordWebhook', 'accessToken', 'refresh_token', 'x-api-key', 'apiKey', 'sessionCookie', 'authorization', 'credential', 'gamePassword', 'hasWebhook']) {
      expect(isSecretKey(key), key).toBe(true);
    }
    for (const key of ['gpuDevices', 'characterName', 'savedCharacterNames', 'worldCompletion', 'detail', 'value']) {
      expect(isSecretKey(key), key).toBe(false);
    }

    const obj = {
      hasWebhook: true,
      gamePassword: false,
      tokenCount: 42,
      discordWebhook: 'https://discord.com/api/webhooks/1/secret-hook',
      accessToken: 'secret-access',
      refresh_token: 'secret-refresh',
      'x-api-key': 'secret-x',
      credentials: { user: 'a', pass: 'b' },
      authCookie: ['a=1'],
      harmless: { keep: 'visible', count: 3, email: 'person@example.org' },
    };
    const redacted = redactPackageJson(obj) as unknown as Record<string, unknown>;
    expect(redacted.hasWebhook).toBe(true); // boolean flag kept
    expect(redacted.gamePassword).toBe(false); // boolean flag kept
    expect(redacted.tokenCount).toBe(42); // numeric count kept
    expect(redacted.discordWebhook).toBe('[REDACTED]');
    expect(redacted.accessToken).toBe('[REDACTED]');
    expect(redacted.refresh_token).toBe('[REDACTED]');
    expect(redacted['x-api-key']).toBe('[REDACTED]');
    expect(redacted.credentials).toBeUndefined(); // complex value under secret-ish key dropped
    expect(redacted.authCookie).toBeUndefined();
    expect(redacted.harmless).toEqual({ keep: 'visible', count: 3, email: '[REDACTED_EMAIL]' });
    expect(JSON.stringify(redacted)).not.toContain('secret-');
  });
});

describe('readLogTailCapped', () => {
  it('reads the newest files first and caps the total size', () => {
    const old = join(dir, 'app.log.1');
    const current = join(dir, 'app.log');
    writeFileSync(old, 'OLD-OLD-OLD-', 'utf8');
    writeFileSync(current, 'NEW-NEW-', 'utf8');
    expect(readLogTailCapped([old, current], 8)).toBe('NEW-NEW-');
    expect(readLogTailCapped([old, current], 12)).toBe('OLD-NEW-NEW-');
    expect(readLogTailCapped([old, current], 100)).toBe('OLD-OLD-OLD-NEW-NEW-');
    expect(readLogTailCapped([join(dir, 'missing.log'), current], 100)).toBe('NEW-NEW-');
    expect(readLogTailCapped([current], 0)).toBe('');
  });

  it('P2-8: redacts before capping so a secret crossing the cap boundary leaves no fragment', () => {
    const file = join(dir, 'cut.log');
    const secret = 'SUPERSECRETTOKEN1234567890';
    const content = `${'a'.repeat(30)} Authorization: Bearer ${secret}\n${'b'.repeat(10)}`;
    writeFileSync(file, content, 'utf8');
    const cap = 35;
    // Raw tail slicing alone would cut through the secret and lose the "Bearer " prefix.
    const rawTail = readLogTailCapped([file], cap);
    expect(rawTail).toContain('PERSECRETTOKEN');
    expect(rawTail).not.toContain('Bearer');

    const out = readRedactedLogTail([file], cap);
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(cap);
    expect(out).not.toContain('PERSECRET');
    expect(out).not.toContain('SECRETTOKEN');
    expect(out).not.toContain(secret);
    expect(out.endsWith('b'.repeat(10))).toBe(true);
    expect(out).toContain('[REDACTED]');

    // Same guarantee through the package builder with a tiny log cap.
    writeFileSync(join(logsDir, 'app.log'), content, 'utf8');
    const built = buildDiagnosticsPackage({
      appVersion: '1.0.0',
      diagnostics: sampleDiagnostics(),
      systemCheck: sampleSystemCheck(),
      config: sampleConfig(),
      state: {},
      logsDir,
      bridgeDir,
      gwtoolbox: null,
      logCapBytes: cap,
      now: () => new Date('2026-12-24T12:00:00.000Z'),
    });
    const files = Object.fromEntries(readZipEntries(built.buffer).map((e) => [e.name, e.data.toString('utf8')]));
    expect(Buffer.byteLength(files['app.log.txt'])).toBeLessThanOrEqual(cap);
    expect(files['app.log.txt']).not.toContain('PERSECRET');
    expect(files['app.log.txt']).not.toContain('SECRETTOKEN');
  });

  it('P2-8: redacts diagnostics, system-check and gwtoolbox artifacts too (no JSON bypass)', () => {
    const diagnostics = sampleDiagnostics();
    diagnostics.checks.push({ id: 'diag-x', ok: true, detail: 'Authorization: Bearer diag-secret-1 contact ops@example.com' });
    (diagnostics as unknown as Record<string, unknown>).accessToken = 'diag-secret-2';
    const systemCheck = sampleSystemCheck();
    systemCheck.groups[0].checks.push({
      id: 'sys-x',
      label: 'Sys',
      status: 'info',
      value: 'token=sys-secret-3',
      detail: 'X-Reforged-Token: sys-secret-4',
    });
    const built = buildDiagnosticsPackage({
      appVersion: '1.0.0',
      diagnostics,
      systemCheck,
      config: {
        ...sampleConfig(),
        discordWebhook: 'https://discord.com/api/webhooks/7/cfg-secret-5',
        accessToken: 'cfg-secret-6',
      } as unknown as AppConfig,
      state: { mods: { appliedGameDir: 'c:\\gw' } },
      logsDir,
      bridgeDir,
      gwtoolbox: {
        available: true,
        profileDir: join(dir, 'profile'),
        pluginsDir: null,
        configPath: null,
        running: false,
        plugins: [],
        worldCompletion: null,
        error: null,
        accessToken: 'gwt-secret-7',
        sessionCookie: 'gwt-secret-8',
      } as unknown as GWToolboxPluginsState,
      now: () => new Date('2026-12-24T12:00:00.000Z'),
    });
    const files = Object.fromEntries(readZipEntries(built.buffer).map((e) => [e.name, e.data.toString('utf8')]));
    const everything = Object.values(files).join('\n');
    for (const secret of [
      'diag-secret-1',
      'ops@example.com',
      'diag-secret-2',
      'sys-secret-3',
      'sys-secret-4',
      'cfg-secret-5',
      'cfg-secret-6',
      'gwt-secret-7',
      'gwt-secret-8',
    ]) {
      expect(everything, secret).not.toContain(secret);
    }
    expect(files['diagnostics.json']).toContain('[REDACTED]');
    expect(files['diagnostics.json']).not.toContain('ops@example.com');
    expect(files['system-check.json']).toContain('[REDACTED]');
    expect(files['config.redacted.json']).toContain('[REDACTED]');
    const gwt = JSON.parse(files['gwtoolbox.json']) as Record<string, unknown>;
    expect(gwt).toMatchObject({ accessToken: '[REDACTED]', sessionCookie: '[REDACTED]', available: true });
    // The report still parses as JSON with its structure intact.
    const parsedSystem = JSON.parse(files['system-check.json']) as SystemCheckReport;
    expect(parsedSystem.groups[0].id).toBe('app');
    const parsedDiag = JSON.parse(files['diagnostics.json']) as DiagnosticsReport;
    expect(parsedDiag.checks.some((c) => c.id === 'diag-x')).toBe(true);
  });

  it('does not start in the middle of a multi-byte UTF-8 sequence', () => {
    const file = join(dir, 'utf8.log');
    writeFileSync(file, 'abäcd', 'utf8'); // 'ä' = 2 bytes
    expect(readLogTailCapped([file], 4)).toBe('äcd'); // starts on the 'ä' lead byte
    expect(readLogTailCapped([file], 3)).toBe('cd'); // would start mid-sequence → partial bytes dropped
    expect(readLogTailCapped([file], 2)).toBe('cd');
  });
});

describe('diagnostics package', () => {
  it('formats the default file name as GW-Reforged-Tool-Diagnose-YYYYMMDD-HHmmss.zip', () => {
    expect(defaultDiagnosticsPackageName(new Date('2026-12-24T12:34:56.789Z'))).toBe(
      'GW-Reforged-Tool-Diagnose-20261224-123456.zip',
    );
    expect(DIAGNOSTICS_PACKAGE_LOG_CAP_BYTES).toBe(2 * 1024 * 1024);
  });

  it('collects bridge discovery metadata without tokens or auth fields', () => {
    writeDiscovery();
    const meta = collectBridgeDiscoveryMetadata(bridgeDir) as {
      files: Array<Record<string, unknown>>;
    };
    expect(meta.files).toHaveLength(1);
    expect(meta.files[0]).toEqual({
      fileName: 'bridge-4242.json',
      valid: true,
      pid: 4242,
      port: 5180,
      protocol: 1,
      bridgeVersion: '1.3.0',
      gwcaVersion: '4.13.1',
      startedAt: '2026-12-24T11:59:00.000Z',
    });
    expect(JSON.stringify(meta)).not.toContain(DISCOVERY_TOKEN);
    expect(JSON.stringify(meta)).not.toContain('token');
  });

  it('builds a redacted ZIP with the expected entries and no secret files', () => {
    writeDiscovery();
    writeFileSync(
      join(logsDir, 'app.log'),
      [
        '2026-12-24 [INFO] Starting -email hero@example.com -password topsecret -character "Müller"',
        '2026-12-24 [INFO] token=abc123 X-Api-Key: key-999',
        '2026-12-24 [WARN] https://discord.com/api/webhooks/123/supersecret',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(join(logsDir, 'app.log.1'), 'older-log-line\n', 'utf8');
    writeFileSync(join(logsDir, 'app.log.2'), 'oldest-log-line\n', 'utf8');
    writeFileSync(
      join(bridgeDir, 'bridge.log'),
      '2026-12-24T11:59:00Z bridge mode: GWCA hooks enabled (no GWToolbox detected)\n',
      'utf8',
    );
    writeFileSync(join(bridgeDir, 'bridge.log.1'), 'rotated bridge log\n', 'utf8');
    // Files that must never be included even if they exist in userData.
    writeFileSync(join(dir, 'secrets.json'), '{"gamePassword":"x"}', 'utf8');
    writeFileSync(join(dir, 'trade-history.jsonl'), '{"message":"secret trade"}\n', 'utf8');

    const built = buildDiagnosticsPackage({
      appVersion: '1.0.0',
      diagnostics: sampleDiagnostics(),
      systemCheck: sampleSystemCheck(),
      config: sampleConfig(),
      state: {
        version: 1,
        eventNotifications: {},
        mods: { appliedGameDir: 'c:\\games\\gw', token: 'state-token' },
      },
      logsDir,
      bridgeDir,
      gwtoolbox: {
        available: true,
        profileDir: join(dir, 'profile'),
        pluginsDir: join(dir, 'profile', 'plugins'),
        configPath: join(dir, 'profile', 'configs', 'default', 'modules', 'Plugins.json'),
        running: false,
        plugins: [{ fileName: 'World Completion.dll', sizeBytes: 10, modifiedAt: null, enabled: true, hasConfig: true }],
        worldCompletion: { optimizationQuality: 1, randomizedRestarts: 2, relaxationPasses: 3 },
        error: null,
      },
      env: { LOCALAPPDATA: dir },
      now: () => new Date('2026-12-24T12:00:00.000Z'),
      appPlatform: 'win32',
      appArch: 'x64',
      versions: { electron: '45.0.0', chrome: '140.0.0', node: '22.0.0' },
    });

    expect(built.entries).toEqual([
      'manifest.json',
      'diagnostics.json',
      'system-check.json',
      'config.redacted.json',
      'state.redacted.json',
      'app.log.txt',
      'bridge.log.txt',
      'bridge-discovery.json',
      'gwtoolbox.json',
    ]);
    expect(built.buffer.readUInt32LE(0)).toBe(0x04034b50);

    const zipEntries = readZipEntries(built.buffer);
    expect(zipEntries.map((e) => e.name)).toEqual(built.entries);
    const files = Object.fromEntries(zipEntries.map((e) => [e.name, e.data.toString('utf8')]));

    // Never included files.
    expect(files['secrets.json']).toBeUndefined();
    expect(files['trade-history.jsonl']).toBeUndefined();
    const everything = Object.values(files).join('\n');
    for (const secret of ['topsecret', 'abc123', 'key-999', 'supersecret', 'hero@example.com', DISCOVERY_TOKEN, 'state-token']) {
      expect(everything, secret).not.toContain(secret);
    }

    // manifest
    const manifest = JSON.parse(files['manifest.json']) as {
      generatedAt: string;
      appVersion: string;
      platform: string;
      arch: string;
      versions: Record<string, string>;
      entries: string[];
    };
    expect(manifest).toMatchObject({
      generatedAt: '2026-12-24T12:00:00.000Z',
      appVersion: '1.0.0',
      platform: 'win32',
      arch: 'x64',
      versions: { electron: '45.0.0', chrome: '140.0.0', node: '22.0.0' },
    });
    expect(manifest.entries).toEqual(built.entries);

    // diagnostics / system-check pass through as JSON
    expect(JSON.parse(files['diagnostics.json'])).toEqual(sampleDiagnostics());
    expect(JSON.parse(files['system-check.json'])).toEqual(sampleSystemCheck());

    // config + state redaction
    const cfg = JSON.parse(files['config.redacted.json']) as { game: Record<string, unknown>; discord: Record<string, unknown> };
    expect(cfg.game.email).toBe('');
    expect(cfg.game.savedCharacterNames).toEqual(['Hero', 'Müller']);
    expect(cfg.discord.hasWebhook).toBe(true);
    const state = JSON.parse(files['state.redacted.json']) as { mods: Record<string, unknown> };
    expect(state.mods.appliedGameDir).toBe('c:\\games\\gw');
    expect(state.mods.token).toBe('[REDACTED]');

    // log tails (oldest first) + redaction
    const appLog = files['app.log.txt'];
    expect(appLog.indexOf('oldest-log-line')).toBeLessThan(appLog.indexOf('older-log-line'));
    expect(appLog.indexOf('older-log-line')).toBeLessThan(appLog.indexOf('[INFO] Starting'));
    expect(appLog).toContain('-character "Müller"');
    expect(appLog).toContain('[REDACTED]');
    expect(appLog).toContain('[REDACTED_WEBHOOK]');
    const bridgeLog = files['bridge.log.txt'];
    expect(bridgeLog).toContain('rotated bridge log');
    expect(bridgeLog).toContain('GWCA hooks enabled');

    // discovery metadata: no token, gwtoolbox summary present
    const discovery = JSON.parse(files['bridge-discovery.json']) as { files: Array<Record<string, unknown>> };
    expect(discovery.files[0]).toMatchObject({ pid: 4242, port: 5180, protocol: 1, bridgeVersion: '1.3.0' });
    expect(files['bridge-discovery.json']).not.toContain(DISCOVERY_TOKEN);
    const gwt = JSON.parse(files['gwtoolbox.json']) as { available: boolean; plugins: unknown[] };
    expect(gwt.available).toBe(true);
    expect(gwt.plugins).toHaveLength(1);
  });

  it('tolerates missing logs, missing bridge folder and missing gwtoolbox state', () => {
    const built = buildDiagnosticsPackage({
      appVersion: '1.0.0',
      diagnostics: sampleDiagnostics(),
      systemCheck: sampleSystemCheck(),
      config: sampleConfig(),
      state: {},
      logsDir: join(dir, 'no-logs'),
      bridgeDir: join(dir, 'no-bridge'),
      gwtoolbox: null,
      now: () => new Date('2026-12-24T12:00:00.000Z'),
    });
    const files = Object.fromEntries(readZipEntries(built.buffer).map((e) => [e.name, e.data.toString('utf8')]));
    expect(files['app.log.txt']).toBe('');
    expect(files['bridge.log.txt']).toBe('');
    expect(JSON.parse(files['bridge-discovery.json'])).toEqual({ files: [] });
    expect(JSON.parse(files['gwtoolbox.json'])).toMatchObject({ available: false, profileDir: null });
  });

  it('caps packaged log tails to the configured byte budget', () => {
    const line = '0123456789abcdef\n'; // 17 bytes each, no secrets
    writeFileSync(join(logsDir, 'app.log'), line.repeat(10), 'utf8');
    writeFileSync(join(logsDir, 'app.log.1'), line.repeat(10), 'utf8');
    writeFileSync(join(logsDir, 'app.log.2'), line.repeat(10), 'utf8');
    writeFileSync(join(bridgeDir, 'bridge.log'), line.repeat(10), 'utf8');
    writeFileSync(join(bridgeDir, 'bridge.log.1'), line.repeat(10), 'utf8');
    const built = buildDiagnosticsPackage({
      appVersion: '1.0.0',
      diagnostics: sampleDiagnostics(),
      systemCheck: sampleSystemCheck(),
      config: sampleConfig(),
      state: {},
      logsDir,
      bridgeDir,
      gwtoolbox: null,
      logCapBytes: 50,
      now: () => new Date('2026-12-24T12:00:00.000Z'),
    });
    const files = Object.fromEntries(readZipEntries(built.buffer).map((e) => [e.name, e.data.toString('utf8')]));
    expect(Buffer.byteLength(files['app.log.txt'])).toBeLessThanOrEqual(50);
    expect(Buffer.byteLength(files['bridge.log.txt'])).toBeLessThanOrEqual(50);
    expect(Buffer.byteLength(files['app.log.txt'])).toBeGreaterThan(0);
    // Tail keeps the newest bytes (end of the current file).
    expect(files['app.log.txt'].endsWith('0123456789abcdef\n')).toBe(true);
  });
});
