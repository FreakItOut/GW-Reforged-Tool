import { existsSync, mkdirSync, renameSync, statSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { errorMessage } from '@shared/domain/util';
import type { LoggerLike } from './common';
import { safeUnlink } from './fsUtil';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LoggerOptions {
  /** Directory for `app.log` (usually `<userData>/logs`). */
  logsDir: string;
  /** Rotate when the log file exceeds this size (default 2 MB). */
  maxBytes?: number;
  /** Number of rotated archives to keep (default 2 → app.log.1, app.log.2). */
  keep?: number;
  /** In-memory ring buffer size for `tail()` (default 300 lines). */
  ringSize?: number;
  /** Disable file output (tests / browser-like use). */
  fileEnabled?: boolean;
}

const LEVEL_TAGS: Record<LogLevel, string> = {
  debug: 'DEBUG',
  info: 'INFO',
  warn: 'WARN',
  error: 'ERROR',
};

/**
 * Redact secrets from log text: passwords after `-password`, key=value/JSON secrets,
 * Discord webhook URLs and bearer tokens. Never log raw argv or secret values.
 */
export function redactText(input: string): string {
  let out = input;
  // Bearer tokens first, so `Authorization: Bearer <token>` never leaks the token.
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._\-]+/gi, '$1[REDACTED]');
  // Discord webhook URLs (with or without scheme, canary/ptb hosts)
  out = out.replace(
    /(?:https?:\/\/)?(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[A-Za-z0-9_\-]+/gi,
    '[REDACTED_WEBHOOK]',
  );
  // Command line style `-password value` / `--password=value`
  out = out.replace(/((?:^|\s)-{1,2}password(?:\s+|=))(?:"[^"]*"|'[^']*'|\S+)/gi, '$1[REDACTED]');
  // key=value, key: value, "key":"value"
  out = out.replace(
    /((?:"|')?(?:password|passwd|pwd|secret|token|webhook|webhookurl|authorization|api[_-]?key)(?:"|')?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,}]+)/gi,
    '$1[REDACTED]',
  );
  return out;
}

function formatMeta(meta: unknown): string {
  if (meta === undefined) return '';
  if (meta instanceof Error) return ` ${meta.message}${meta.stack ? `\n${meta.stack}` : ''}`;
  if (typeof meta === 'string') return ` ${meta}`;
  try {
    return ` ${JSON.stringify(meta)}`;
  } catch {
    return ` ${String(meta)}`;
  }
}

/** Append-only file logger with size rotation, redaction and an in-memory ring buffer. */
export class Logger implements LoggerLike {
  readonly logsDir: string;
  readonly filePath: string;
  private readonly maxBytes: number;
  private readonly keep: number;
  private readonly ringSize: number;
  private readonly fileEnabled: boolean;
  private readonly ring: string[] = [];
  private fileErrorLogged = false;

  constructor(options: LoggerOptions) {
    this.logsDir = options.logsDir;
    this.filePath = join(options.logsDir, 'app.log');
    this.maxBytes = Math.max(1024, options.maxBytes ?? 2 * 1024 * 1024);
    this.keep = Math.max(0, Math.floor(options.keep ?? 2));
    this.ringSize = Math.max(1, Math.floor(options.ringSize ?? 300));
    this.fileEnabled = options.fileEnabled !== false;
    if (this.fileEnabled) {
      try {
        mkdirSync(this.logsDir, { recursive: true });
      } catch {
        this.fileEnabled = false;
      }
    }
  }

  debug(message: string, meta?: unknown): void {
    this.log('debug', message, meta);
  }

  info(message: string, meta?: unknown): void {
    this.log('info', message, meta);
  }

  warn(message: string, meta?: unknown): void {
    this.log('warn', message, meta);
  }

  error(message: string, meta?: unknown): void {
    this.log('error', message, meta);
  }

  log(level: LogLevel, message: string, meta?: unknown): void {
    const timestamp = new Date().toISOString();
    const raw = `${timestamp} [${LEVEL_TAGS[level]}] ${typeof message === 'string' ? message : String(message)}${formatMeta(meta)}`;
    // Redact each line (multi-line stacks) so secrets can never slip through.
    const line = redactText(raw).split(/\r?\n/).map((l, i) => (i === 0 ? l : `    ${l}`)).join('\n');
    this.ring.push(line);
    while (this.ring.length > this.ringSize) this.ring.shift();
    if (this.fileEnabled) this.appendToFile(line);
  }

  /** Last `lines` log lines (clamped 1..2000, bounded by the ring buffer). */
  tail(lines = 200): string[] {
    const n = Math.min(2000, Math.max(1, Number.isFinite(lines) ? Math.floor(lines) : 200));
    return this.ring.slice(-n);
  }

  private appendToFile(line: string): void {
    try {
      if (existsSync(this.filePath)) {
        const size = statSync(this.filePath).size;
        if (size + Buffer.byteLength(line) + 1 > this.maxBytes) this.rotate();
      }
      appendFileSync(this.filePath, `${line}\n`, 'utf8');
    } catch {
      if (!this.fileErrorLogged) {
        this.fileErrorLogged = true;
        // eslint-disable-next-line no-console
        console.error('Logger: unable to write log file', this.filePath);
      }
    }
  }

  private rotate(): void {
    try {
      if (this.keep <= 0) {
        safeUnlink(this.filePath);
        return;
      }
      safeUnlink(`${this.filePath}.${this.keep}`);
      for (let i = this.keep - 1; i >= 1; i--) {
        const from = `${this.filePath}.${i}`;
        if (existsSync(from)) renameSync(from, `${this.filePath}.${i + 1}`);
      }
      renameSync(this.filePath, `${this.filePath}.1`);
    } catch (err) {
      // If rotation fails (file locked), try appending anyway.
      // eslint-disable-next-line no-console
      console.error(`Logger: rotation failed: ${errorMessage(err)}`);
    }
  }
}
