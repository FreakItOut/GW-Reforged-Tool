import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppConfig, DiagnosticsReport, GWToolboxPluginsState, SystemCheckReport } from '@shared/contracts';
import { isPlainObject } from '@shared/domain/util';
import { redactText } from './logger';
import { readBridgeDiscoveryFiles, resolveBridgeDiscoveryDir } from './bridgeDiscovery';
import { createZip } from './zip';

/** Per-log cap for the packaged log tails (~2 MB). */
export const DIAGNOSTICS_PACKAGE_LOG_CAP_BYTES = 2 * 1024 * 1024;

/**
 * Property names containing one of these fragments (case-insensitive) are treated as secret-ish:
 * string values are replaced by `[REDACTED]`, objects/arrays are dropped, while plain booleans,
 * finite numbers and null are kept as harmless flags/counts (e.g. `discord.hasWebhook`, `tokenCount`).
 */
const SENSITIVE_KEY_RE = /(?:password|passwd|pwd|secret|token|webhook|api[_-]?key|apikey|authorization|cookie|credential|private[_-]?key)/i;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const SECRET_STRING_RE =
  /(?:https?:\/\/)?(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[A-Za-z0-9_-]+/gi;
const REDACTED = '[REDACTED]';

/** Overlap read before redacting and re-capping log tails so a secret crossing the cap is caught. */
export const DIAGNOSTICS_PACKAGE_REDACT_OVERLAP_BYTES = 64 * 1024;

/** True for property names that contain secret-ish fragments and must never be exported verbatim. */
export function isSecretKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key);
}

/**
 * Redact free text for the diagnostics package: extends the logger redaction with email
 * addresses, `-email` arguments, `X-Api-Key` / `X-Reforged-Token` / `Cookie` headers and
 * Discord webhooks.
 */
export function redactPackageText(input: string): string {
  if (typeof input !== 'string' || input.length === 0) return '';
  let out = redactText(input);
  out = out.replace(SECRET_STRING_RE, '[REDACTED_WEBHOOK]');
  // `-email value` / `--email=value` command-line arguments
  out = out.replace(/((?:^|\s)-{1,2}email(?:\s+|=))(?:"[^"]*"|'[^']*'|\S+)/gi, '$1[REDACTED]');
  // Bridge API token header (`X-Reforged-Token: ...`, also `x-reforged-token=...`)
  out = out.replace(/(x-reforged-token\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,}]+)/gi, '$1[REDACTED]');
  // X-Api-Key headers (any case, colon or equals)
  out = out.replace(/(x-api-key\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,}]+)/gi, '$1[REDACTED]');
  // Cookie / Set-Cookie header lines (everything up to the end of the line)
  out = out.replace(/((?:^|\n)\s*(?:set-)?cookie\s*[:=]\s*)[^\r\n]+/gi, '$1[REDACTED]');
  out = out.replace(/((?:"|')?cookie(?:"|')?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,}]+)/gi, '$1[REDACTED]');
  // Authorization header (scheme + value already covered for Bearer; catch anything else)
  out = out.replace(/(authorization\s*[:=]\s*)("[^"]*"|'[^']*'|[^\r\n,}]+)/gi, '$1[REDACTED]');
  // E-mail addresses anywhere
  out = out.replace(EMAIL_RE, '[REDACTED_EMAIL]');
  return out;
}

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 12) return '[TRUNCATED]';
  if (typeof value === 'string') return redactPackageText(value);
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (isSecretKey(key)) {
        if (typeof item === 'string') out[key] = REDACTED;
        else if (typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item)) || item === null) {
          out[key] = item;
        }
        // Objects/arrays under a secret-ish key are dropped entirely.
        continue;
      }
      out[key] = redactValue(item, depth + 1);
    }
    return out;
  }
  return value;
}

/** Redact any JSON-like artifact (all strings + secret-ish keys) before packaging it. */
export function redactPackageJson<T>(value: T): T {
  return redactValue(value) as T;
}

/**
 * Config copy for the package: account e-mail blanked, secret-ish values redacted, free text
 * redacted. Never throws on unexpected shapes.
 */
export function redactConfigForPackage(config: AppConfig): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(config)) as Record<string, unknown>;
  const game = isPlainObject(clone.game) ? clone.game : null;
  if (game) game.email = '';
  return redactValue(clone) as Record<string, unknown>;
}

/** State.json copy for the package: secret-ish values redacted, free text redacted. */
export function redactStateForPackage(state: unknown): unknown {
  return redactValue(isPlainObject(state) ? state : {});
}

/**
 * Concatenated tail (up to `maxBytes`) of one or more files (oldest first, newest last).
 * Missing/unreadable files are skipped; the budget is consumed from the newest file backwards.
 */
function readTailBuffer(filePaths: readonly string[], maxBytes: number): Buffer {
  const cap = Math.max(0, Math.floor(maxBytes));
  if (cap === 0) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let remaining = cap;
  for (let i = filePaths.length - 1; i >= 0 && remaining > 0; i--) {
    const file = filePaths[i];
    if (!file || !existsSync(file)) continue;
    let buf: Buffer;
    try {
      buf = readFileSync(file);
    } catch {
      continue;
    }
    if (buf.length === 0) continue;
    let slice = buf.length > remaining ? buf.subarray(buf.length - remaining) : buf;
    if (slice.length < buf.length) {
      // If we cut into the middle of a UTF-8 sequence, drop the partial leading bytes.
      let start = 0;
      while (start < slice.length && start < 4 && (slice[start] & 0xc0) === 0x80) start++;
      slice = slice.subarray(start);
    }
    chunks.unshift(slice);
    remaining -= slice.length;
  }
  return Buffer.concat(chunks);
}

/**
 * Read the last `maxBytes` of one or more log files (oldest first, newest last) and return the
 * tail capped at `maxBytes` bytes. Missing/unreadable files are skipped; the cap is split from
 * the newest file backwards. Raw (unredacted) helper: use {@link readRedactedLogTail} for export.
 */
export function readLogTailCapped(filePaths: readonly string[], maxBytes: number): string {
  return readTailBuffer(filePaths, maxBytes).toString('utf8');
}

function tailUtf8(buf: Buffer, maxBytes: number): string {
  if (buf.length <= maxBytes) return buf.toString('utf8');
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
  return buf.subarray(start).toString('utf8');
}

/**
 * Redacted log tail capped at `maxBytes`: a larger window (cap + overlap) is read, redacted as a
 * whole and only then cut to the last `maxBytes`, so a header/token/webhook crossing the cap
 * boundary is still recognised and never leaves an unredacted fragment in the package.
 */
export function readRedactedLogTail(filePaths: readonly string[], maxBytes: number): string {
  const cap = Math.max(0, Math.floor(maxBytes));
  if (cap === 0) return '';
  const overlap = Math.min(DIAGNOSTICS_PACKAGE_REDACT_OVERLAP_BYTES, Math.max(cap, 4096));
  const raw = readTailBuffer(filePaths, cap + overlap).toString('utf8');
  const redacted = redactPackageText(raw);
  return tailUtf8(Buffer.from(redacted, 'utf8'), cap);
}

function logFilesWithRotations(basePath: string, rotations: number): string[] {
  // Oldest first: base.N ... base.1, base
  const files: string[] = [];
  for (let i = rotations; i >= 1; i--) files.push(`${basePath}.${i}`);
  files.push(basePath);
  return files;
}

/** Default file name: `GW-Reforged-Tool-Diagnose-YYYYMMDD-HHmmss.zip` (UTC). */
export function defaultDiagnosticsPackageName(now: Date): string {
  const iso = now.toISOString(); // 2026-12-24T12:34:56.789Z
  const stamp = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}`;
  return `GW-Reforged-Tool-Diagnose-${stamp}.zip`;
}

export interface DiagnosticsPackageInput {
  appVersion: string;
  diagnostics: DiagnosticsReport;
  systemCheck: SystemCheckReport;
  config: AppConfig;
  /** Contents of state.json (or an equivalent snapshot). */
  state: unknown;
  /** Directory holding app.log (+ app.log.1, app.log.2). */
  logsDir: string;
  /** Bridge discovery folder; defaults to the standard per-user bridge folder. */
  bridgeDir?: string;
  bridgeLogPath?: string;
  gwtoolbox?: GWToolboxPluginsState | null;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  appArch?: string;
  appPlatform?: string;
  versions?: { electron?: string; chrome?: string; node?: string };
  logCapBytes?: number;
}

export interface DiagnosticsPackageManifest {
  generatedAt: string;
  appVersion: string;
  platform: string;
  arch: string;
  versions: { electron: string; chrome: string; node: string };
  entries: string[];
}

export interface BuiltDiagnosticsPackage {
  buffer: Buffer;
  entries: string[];
  manifest: DiagnosticsPackageManifest;
}

/** Discovery metadata without credentials (token/auth fields are never copied). */
export function collectBridgeDiscoveryMetadata(bridgeDir: string): Record<string, unknown> {
  const files = readBridgeDiscoveryFiles(bridgeDir);
  const items = files.map((file) => {
    if (!file.info) return { fileName: file.path.replace(/^.*[\\/]/, ''), valid: false };
    return {
      fileName: file.info.fileName,
      valid: true,
      pid: file.info.pid,
      port: file.info.port,
      protocol: file.info.protocol,
      bridgeVersion: file.info.bridgeVersion,
      gwcaVersion: file.info.gwcaVersion,
      startedAt: file.info.startedAt,
    };
  });
  return { files: items };
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** Gather all redacted files and build the diagnostics ZIP in memory. */
export function buildDiagnosticsPackage(input: DiagnosticsPackageInput): BuiltDiagnosticsPackage {
  const now = input.now ?? (() => new Date());
  const generatedAt = input.systemCheck.generatedAt || now().toISOString();
  const env = input.env ?? process.env;
  const platform = input.appPlatform ?? process.platform;
  const arch = input.appArch ?? process.arch;
  const versions = {
    electron: input.versions?.electron ?? process.versions.electron ?? '',
    chrome: input.versions?.chrome ?? process.versions.chrome ?? '',
    node: input.versions?.node ?? process.versions.node ?? '',
  };
  const cap = input.logCapBytes ?? DIAGNOSTICS_PACKAGE_LOG_CAP_BYTES;
  const bridgeDir = input.bridgeDir ?? resolveBridgeDiscoveryDir(env);
  const bridgeLogPath = input.bridgeLogPath ?? join(bridgeDir, 'bridge.log');

  const appLogFiles = logFilesWithRotations(join(input.logsDir, 'app.log'), 2);
  const bridgeLogFiles = logFilesWithRotations(bridgeLogPath, 1);

  const entries: Array<{ name: string; data: string }> = [];
  const manifest: DiagnosticsPackageManifest = {
    generatedAt,
    appVersion: input.appVersion,
    platform,
    arch,
    versions,
    entries: [],
  };

  const add = (name: string, data: string): void => {
    entries.push({ name, data });
  };

  // Every text/JSON artifact passes through the same redaction (all strings + secret-ish keys).
  add('diagnostics.json', json(redactPackageJson(input.diagnostics)));
  add('system-check.json', json(redactPackageJson(input.systemCheck)));
  add('config.redacted.json', json(redactConfigForPackage(input.config)));
  add('state.redacted.json', json(redactStateForPackage(input.state)));
  add('app.log.txt', readRedactedLogTail(appLogFiles, cap));
  add('bridge.log.txt', readRedactedLogTail(bridgeLogFiles, cap));
  add('bridge-discovery.json', json(redactPackageJson(collectBridgeDiscoveryMetadata(bridgeDir))));
  add(
    'gwtoolbox.json',
    json(
      redactPackageJson(
        input.gwtoolbox ?? {
          available: false,
          profileDir: null,
          pluginsDir: null,
          configPath: null,
          running: false,
          plugins: [],
          worldCompletion: null,
          error: 'GWToolbox profile not scanned',
        },
      ),
    ),
  );
  // manifest lists every entry including itself
  manifest.entries = ['manifest.json', ...entries.map((e) => e.name)];
  const all = [{ name: 'manifest.json', data: json(redactPackageJson(manifest)) }, ...entries];

  const buffer = createZip(
    all.map((e) => ({ name: e.name, data: e.data, mtime: new Date(generatedAt) })),
    { now: now() },
  );
  return { buffer, entries: all.map((e) => e.name), manifest };
}
