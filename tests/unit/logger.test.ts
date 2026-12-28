import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Logger, redactText } from '../../src/main/services/logger';
import { makeTempDir, removeTempDir } from './helpers';

let dir: string;

beforeEach(() => {
  dir = makeTempDir();
});

afterEach(() => {
  removeTempDir(dir);
});

describe('redactText', () => {
  it('redacts -password values and key=value secrets', () => {
    expect(redactText('Gw.exe -windowed -password hunter2 -character Hero')).toBe(
      'Gw.exe -windowed -password [REDACTED] -character Hero',
    );
    expect(redactText('-password="quoted secret" rest')).toBe('-password=[REDACTED] rest');
    expect(redactText('password=abc123 user=bob')).toBe('password=[REDACTED] user=bob');
    expect(redactText('{"token":"ghp_12345","ok":true}')).not.toContain('ghp_12345');
    const bearer = redactText('Authorization: Bearer abc.def.ghi');
    expect(bearer).not.toContain('abc.def.ghi');
    expect(bearer).toMatch(/^Authorization: .*\[REDACTED\]/);
    expect(bearer).not.toContain('Bearer');
  });

  it('redacts Discord webhook URLs', () => {
    const line = 'POST https://discord.com/api/webhooks/123456789/AbCdEf_secret-token failed';
    const redacted = redactText(line);
    expect(redacted).not.toContain('AbCdEf_secret-token');
    expect(redacted).toContain('[REDACTED_WEBHOOK]');
    expect(redactText('https://canary.discordapp.com/api/webhooks/1/xyz')).toBe('[REDACTED_WEBHOOK]');
  });

  it('leaves normal text untouched', () => {
    expect(redactText('Game started (pid 1234): C:\\GW\\Gw.exe -windowed')).toBe(
      'Game started (pid 1234): C:\\GW\\Gw.exe -windowed',
    );
  });
});

describe('Logger', () => {
  it('writes redacted lines to app.log and keeps a ring buffer for tail()', () => {
    const logger = new Logger({ logsDir: join(dir, 'logs') });
    logger.info('hello world');
    logger.warn('careful', { foo: 1 });
    logger.error('launch failed', '-password topsecret -email a@b.c');
    logger.debug('debug details');

    const file = readFileSync(join(dir, 'logs', 'app.log'), 'utf8');
    expect(file).toContain('hello world');
    expect(file).toContain('[WARN] careful {"foo":1}');
    expect(file).toContain('[ERROR] launch failed -password [REDACTED] -email a@b.c');
    expect(file).not.toContain('topsecret');
    expect(file).toContain('debug details');

    const tail = logger.tail(2);
    expect(tail).toHaveLength(2);
    expect(tail[1]).toContain('debug details');
    expect(logger.tail(1000).length).toBe(4);
  });

  it('keeps the ring buffer bounded and clamps tail(n)', () => {
    const logger = new Logger({ logsDir: join(dir, 'logs'), ringSize: 5, fileEnabled: false });
    for (let i = 0; i < 12; i++) logger.info(`line ${i}`);
    expect(logger.tail(100)).toHaveLength(5);
    expect(logger.tail(100)[0]).toContain('line 7');
    expect(logger.tail(100)[4]).toContain('line 11');
    expect(logger.tail(0)).toHaveLength(1);
    expect(logger.tail(-5)).toHaveLength(1);
    expect(logger.tail(Number.NaN)).toHaveLength(5);
  });

  it('rotates the log file when it exceeds maxBytes and keeps the configured archives', () => {
    const logsDir = join(dir, 'logs');
    const logger = new Logger({ logsDir, maxBytes: 1024, keep: 2 });
    const big = 'x'.repeat(300);
    for (let i = 0; i < 12; i++) logger.info(`entry ${i} ${big}`);

    const files = readdirSync(logsDir).sort();
    expect(files).toContain('app.log');
    expect(files).toContain('app.log.1');
    expect(existsSync(join(logsDir, 'app.log.2'))).toBe(true);
    expect(existsSync(join(logsDir, 'app.log.3'))).toBe(false);
    const current = readFileSync(join(logsDir, 'app.log'), 'utf8');
    expect(current).toContain('entry 11');
    const archive1 = readFileSync(join(logsDir, 'app.log.1'), 'utf8');
    expect(archive1.length).toBeGreaterThan(0);
    // Newest log lines are in app.log, older ones in the archives.
    expect(archive1).not.toContain('entry 11');
  });

  it('handles Error metadata and circular objects without throwing', () => {
    const logger = new Logger({ logsDir: join(dir, 'logs'), fileEnabled: false });
    logger.error('boom', new Error('inner failure'));
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    logger.info('circular', circular);
    const lines = logger.tail(10);
    expect(lines[0]).toContain('inner failure');
    expect(lines[1]).toContain('circular');
  });

  it('redacts secrets in metadata too', () => {
    const logger = new Logger({ logsDir: join(dir, 'logs') });
    logger.info('payload', { password: 'hunter2', webhook: 'https://discord.com/api/webhooks/1/abc' });
    const text = logger.tail(10).join('\n');
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('/api/webhooks/1/abc');
  });

  it('does not throw when the log directory cannot be created', () => {
    const fileAsDir = join(dir, 'blocked');
    writeFileSync(fileAsDir, 'x', 'utf8');
    const logger = new Logger({ logsDir: join(fileAsDir, 'logs') });
    expect(() => logger.info('still works in memory')).not.toThrow();
    expect(logger.tail(1)[0]).toContain('still works in memory');
  });
});
