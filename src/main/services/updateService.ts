import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  readdirSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { open, rename } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type {
  AppConfig,
  ModActionResult,
  UpdateAssetInfo,
  UpdateAssetKind,
  UpdateConfig,
  UpdateStatus,
} from '@shared/contracts';
import { isPlainObject } from '@shared/domain/util';
import type { EmitFn, LoggerLike } from './common';
import { noopEmit, shortError } from './common';
import { ensureDir, safeUnlink } from './fsUtil';

// ─────────────────────────────────────────────────────────────────────────────
// Injectable surfaces
// ─────────────────────────────────────────────────────────────────────────────

export interface UpdateRuntimeInfo {
  isPackaged?: boolean;
  /** electron-builder portable `PORTABLE_EXECUTABLE_DIR` (empty/null when not portable). */
  portableDir?: string | null;
  userDataPath: string;
  platform?: NodeJS.Platform | string;
  /** Optional explicit portable flag (in addition to `portableDir` / env). */
  isPortable?: boolean;
}

export interface UpdateFetchResponse {
  ok?: boolean;
  status?: number;
  headers?: { get?(name: string): string | null } | Record<string, unknown> | null;
  body?: unknown;
  url?: string;
  redirected?: boolean;
  json?(): Promise<unknown>;
  text?(): Promise<string>;
  arrayBuffer?(): Promise<ArrayBuffer>;
}

export type UpdateFetchRedirect = 'manual' | 'follow' | 'error';

export type UpdateFetchFn = (
  input: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal; redirect?: UpdateFetchRedirect },
) => Promise<UpdateFetchResponse>;

export interface UpdateSpawnOptions {
  cwd?: string;
  detached?: boolean;
  stdio?: 'ignore' | 'inherit' | 'pipe' | unknown;
  windowsHide?: boolean;
  env?: NodeJS.ProcessEnv;
  windowsVerbatimArguments?: boolean;
}

export type UpdateSpawnFn = (command: string, args: string[], options: UpdateSpawnOptions) => unknown;

export interface UpdateServiceOptions {
  /** Reads the current app/update config (full AppConfig or just the UpdateConfig subtree). */
  getConfig?: () => AppConfig | UpdateConfig | { update?: UpdateConfig } | unknown;
  /** Alias for `getConfig` used by some wiring helpers. */
  getBootstrapConfig?: () => unknown;
  /** App version (`app.getVersion()`), or a plain string via `appVersion`/`currentVersion`. */
  getAppVersion?: () => string;
  getCurrentVersion?: () => string;
  appVersion?: string;
  currentVersion?: string;
  runtime?: UpdateRuntimeInfo;
  userDataPath?: string;
  paths?: { userData?: string; userDataPath?: string };
  fetchFn?: UpdateFetchFn;
  spawnFn?: UpdateSpawnFn;
  quitFn?: () => void;
  logger?: LoggerLike;
  emit?: EmitFn;
  now?: () => Date;
  clock?: (() => Date) | { now(): Date };
  sleep?: (ms: number) => Promise<void>;
  env?: NodeJS.ProcessEnv;
  /** Auto-check delay after start/config enable (default 5000 ms). */
  minAutoCheckDelayMs?: number;
  autoCheckDelayMs?: number;
  /** Background re-check interval while running (default 24 h). */
  autoCheckIntervalMs?: number;
  /** Feed/manifest request timeout (default 10 000 ms). */
  fetchTimeoutMs?: number;
  feedTimeoutMs?: number;
  /** Download connect/headers timeout (default 30 000 ms). */
  headerTimeoutMs?: number;
  connectTimeoutMs?: number;
  /** Download idle-read timeout (default 60 000 ms). */
  idleTimeoutMs?: number;
  progressThrottleMs?: number;
  maxDownloadBytes?: number;
  maxFileSizeBytes?: number;
  installerQuitDelayMs?: number;
  portableQuitDelayMs?: number;
  quitDelayMs?: number;
  /** Readiness timeout while awaiting a spawned child's `spawn`/`error` event (default 5000 ms). */
  spawnTimeoutMs?: number;
  /** Injectable file-hash implementation for install verification tests. */
  sha256File?: (filePath: string, signal?: AbortSignal) => Promise<string>;
  hashFileFn?: (filePath: string, signal?: AbortSignal) => Promise<string>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Constants & pure helpers
// ─────────────────────────────────────────────────────────────────────────────

export const DEFAULT_UPDATE_CONFIG: Readonly<UpdateConfig> = Object.freeze({
  autoCheck: true,
  feedUrl: '',
  repo: 'FreakItOut/GW-Reforged-Tool',
  installOnQuit: false,
});

/** Background auto-check interval while the app stays running (24 h). */
export const AUTO_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Pure gate for `update.installOnQuit`: only true when the option is enabled, the updater is in
 * the `downloaded` state with a verified downloadable asset for this runtime kind, a downloaded
 * path is present and the asset carries a well-formed SHA-256. The actual install path
 * (`UpdateService.install`) re-hashes the file and refuses mismatches, so this gate never bypasses
 * verification.
 */
export function shouldInstallUpdateOnQuit(input: {
  installOnQuit?: boolean;
  status?: Pick<UpdateStatus, 'state' | 'canInstall' | 'asset' | 'downloadedPath'> | null;
  installKind?: UpdateAssetKind | 'dev' | null;
}): boolean {
  if (input.installOnQuit !== true) return false;
  const status = input.status;
  if (!status || status.state !== 'downloaded' || status.canInstall !== true) return false;
  if (typeof status.downloadedPath !== 'string' || status.downloadedPath.trim().length === 0) return false;
  const asset = status.asset;
  if (!asset || typeof asset.sha256 !== 'string' || !SHA256_RE.test(asset.sha256)) return false;
  if (input.installKind === 'dev') return false;
  if (input.installKind && asset.kind !== input.installKind) return false;
  return true;
}

export const UPDATE_ERRORS = Object.freeze({
  network: (detail: string): string => `network: ${detail}`,
  noRelease: 'no_release',
  noChecksum: 'no_checksum',
  invalidVersion: 'invalid_version',
  invalidFeed: 'invalid_feed',
  checksumMismatch: 'checksum_mismatch',
  downloadFailed: 'download failed',
  unsupported: 'unsupported',
  // The size cap is a download failure like any other (keeps the documented short error set).
  fileTooLarge: 'download failed',
  devInstall: 'Updates cannot be installed in development mode',
});

const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
const PROGRESS_THROTTLE_MS = 150;
const AUTO_CHECK_DELAY_MS = 5000;
const FEED_TIMEOUT_MS = 10_000;
const HEADER_TIMEOUT_MS = 30_000;
const IDLE_TIMEOUT_MS = 60_000;
const INSTALLER_QUIT_DELAY_MS = 400;
const PORTABLE_QUIT_DELAY_MS = 300;
/** Delay inside the detached portable relaunch helper so the old app has quit before start. */
export const PORTABLE_RELAUNCH_SLEEP_MS = 1500;
/** Maximum asset-download redirect hops that are followed (each hop re-validated). */
const MAX_DOWNLOAD_REDIRECTS = 5;
const SPAWN_READY_TIMEOUT_MS = 5000;
const SHA256_RE = /^[0-9a-f]{64}$/i;
const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/i;
const WINDOWS_RESERVED_BASENAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F-\u009F]/;

export type Semver = [number, number, number];

/** Parse a semver-ish version (`v1.2.3`, `1.2.3-beta.1`; suffix ignored for compare). */
export function parseSemver(version: unknown): Semver | null {
  if (typeof version !== 'string') return null;
  const match = SEMVER_RE.exec(version.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (![major, minor, patch].every((n) => Number.isSafeInteger(n) && n >= 0)) return null;
  return [major, minor, patch];
}

/** Compare two parsed versions: <0 when a<b, 0 equal, >0 when a>b. */
export function compareSemver(a: Semver, b: Semver): number {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/** True when `latest` is strictly newer than `current`; null when either is not semver-ish. */
export function isNewerVersion(latest: string, current: string): boolean | null {
  const a = parseSemver(latest);
  const b = parseSemver(current);
  if (!a || !b) return null;
  return compareSemver(a, b) > 0;
}

export function formatSemver(v: Semver): string {
  return `${v[0]}.${v[1]}.${v[2]}`;
}

function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/** Asset downloads require HTTPS except loopback HTTP (local tests). */
export function isAllowedDownloadUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:') return true;
    if (parsed.protocol === 'http:') return isLocalHost(parsed.hostname);
    return false;
  } catch {
    return false;
  }
}

/** Short, single-line, URL-redacted error text (never includes stack traces or secrets). */
export function sanitizeErrorText(err: unknown): string {
  let msg = err instanceof Error ? err.message : typeof err === 'string' ? err : shortError(err);
  msg = (msg ?? '').split(/\r?\n/)[0] ?? '';
  msg = msg.replace(/https?:\/\/\S+/gi, '[url]');
  msg = msg.replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
  if (msg.length > 140) msg = msg.slice(0, 140);
  return msg || 'error';
}

function fallbackUpdateFileName(version: string, kind: UpdateAssetKind): string {
  const versionPart = String(version ?? '0.0.0').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 40) || '0.0.0';
  return `update-${versionPart}-${kind}.exe`;
}

/**
 * Sanitize a download file name to a safe basename (no path separators, quotes, control chars
 * or other Windows-unsafe characters, and no reserved Windows device names such as CON/NUL/
 * COM1/LPT9 even with an extension). Falls back to `update-<version>-<kind>.exe`.
 */
export function sanitizeUpdateFileName(fileName: unknown, version: string, kind: UpdateAssetKind): string {
  const raw = typeof fileName === 'string' ? fileName : '';
  const base = raw.split(/[\\/]/).pop() ?? '';
  let safe = base
    .replace(/[\u0000-\u001F\u007F-\u009F"<>|:*?]/g, '_')
    .replace(/[^A-Za-z0-9._ -]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+/, '')
    .replace(/[._ ]+$/, '');
  if (safe.length > 120) {
    const ext = /\.[A-Za-z0-9]{1,10}$/.exec(safe)?.[0] ?? '';
    safe = `${safe.slice(0, Math.max(1, 120 - ext.length))}${ext}`;
  }
  if (safe.length === 0 || safe === '.' || safe === '..') {
    return fallbackUpdateFileName(version, kind);
  }
  // Windows resolves `CON`, `NUL.txt`, `COM1.exe`, ... to devices regardless of extension.
  const deviceBasename = safe.split('.')[0] ?? '';
  if (WINDOWS_RESERVED_BASENAME_RE.test(deviceBasename)) {
    return fallbackUpdateFileName(version, kind);
  }
  return safe;
}

function hasControlChars(value: string): boolean {
  return CONTROL_CHARS_RE.test(value);
}

/** UTF-16LE base64 for PowerShell `-EncodedCommand`. */
export function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

/**
 * PowerShell script for the delayed portable relaunch. The target path is NEVER interpolated
 * into the script: it is read from `$env:GW_UPDATE_TARGET` at runtime, so spaces, `&`, `%`,
 * `[`/`]`, quotes or other cmd/PowerShell metacharacters in the user-data path cannot break or
 * reparse it. The file is started through .NET `ProcessStartInfo` with `UseShellExecute = $true`
 * instead of `Start-Process -FilePath`, because the latter wildcard-interprets literal `[`/`]`
 * characters in the path (N-P2-1).
 */
export const PORTABLE_RELAUNCH_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  `Start-Sleep -Milliseconds ${PORTABLE_RELAUNCH_SLEEP_MS}`,
  '$target = $env:GW_UPDATE_TARGET',
  'if ([string]::IsNullOrWhiteSpace($target)) { exit 2 }',
  '$psi = New-Object System.Diagnostics.ProcessStartInfo',
  '$psi.FileName = $target',
  '$psi.WorkingDirectory = Split-Path -Parent $target',
  '$psi.UseShellExecute = $true',
  '[void][System.Diagnostics.Process]::Start($psi)',
].join('\n');

/** Resolve `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`, else `powershell.exe`. */
export function resolvePowerShellExecutable(env: NodeJS.ProcessEnv = process.env): string {
  const root = String(env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? env.WINDIR ?? '').trim();
  if (root.length > 0) {
    const full = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    if (existsSync(full)) return full;
  }
  return 'powershell.exe';
}

function resolveCommandShell(env: NodeJS.ProcessEnv): string {
  const shell = String(
    env.ComSpec ?? env.COMSPEC ?? process.env.ComSpec ?? process.env.COMSPEC ?? 'cmd.exe',
  ).trim();
  return shell.length > 0 ? shell : 'cmd.exe';
}

export interface PortableRelaunchCommand {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  windowsVerbatimArguments: boolean;
}

/**
 * Build the detached portable relaunch helper command.
 *
 * Design (P1-1):
 * - The helper is a PowerShell `-EncodedCommand` (UTF-16LE base64) that sleeps
 *   `PORTABLE_RELAUNCH_SLEEP_MS` and starts the target via .NET `ProcessStartInfo`
 *   (`FileName = $target`, `WorkingDirectory = Split-Path -Parent $target`,
 *   `UseShellExecute = $true`, `[System.Diagnostics.Process]::Start($psi)`) with the target read
 *   ONLY from `$env:GW_UPDATE_TARGET`. The path is never interpolated into the script or any
 *   command-line token, so spaces, `&`, `%`, `[`/`]` or other metacharacters cannot break it.
 * - On Windows, spawning `powershell.exe` itself with `detached: true` (DETACHED_PROCESS) makes
 *   PowerShell exit immediately without executing anything; therefore the detached child is the
 *   system command interpreter, started with `windowsVerbatimArguments: true` and the safe,
 *   fixed argv `start "" /b "<powershell>" -NoProfile -NonInteractive -WindowStyle Hidden
 *   -EncodedCommand <base64>` (no user data, no target path, base64 has no cmd metacharacters).
 *   `cmd /c start /b` launches PowerShell in the background and returns; PowerShell waits 1.5 s
 *   (old app quits after ~300 ms), starts the portable exe and exits.
 * - The target is passed only via the child environment; the rest of the environment is inherited.
 */
export function buildPortableRelaunchCommand(
  targetPath: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): PortableRelaunchCommand {
  const env: NodeJS.ProcessEnv = { ...process.env, ...baseEnv };
  env.GW_UPDATE_TARGET = targetPath;
  const powershell = resolvePowerShellExecutable(env);
  const encoded = encodePowerShellCommand(PORTABLE_RELAUNCH_SCRIPT);
  return {
    command: resolveCommandShell(env),
    args: [
      '/d',
      '/s',
      '/c',
      'start',
      '""',
      '/b',
      `"${powershell}"`,
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-EncodedCommand',
      encoded,
    ],
    env,
    windowsVerbatimArguments: true,
  };
}

function fileNameFromUrl(url: string, fallbackVersion: string, kind: UpdateAssetKind): string {
  try {
    const parsed = new URL(url);
    if (parsed.pathname === '/' || parsed.pathname.endsWith('/')) {
      return `update-${fallbackVersion}-${kind}.exe`;
    }
    const seg = parsed.pathname.split('/').filter(Boolean).pop() ?? '';
    if (!seg) return `update-${fallbackVersion}-${kind}.exe`;
    try {
      return decodeURIComponent(seg);
    } catch {
      return seg;
    }
  } catch {
    return `update-${fallbackVersion}-${kind}.exe`;
  }
}

export interface SelectedAsset {
  asset: UpdateAssetInfo;
  /** True when this asset can be installed by the current runtime kind. */
  installable: boolean;
}

/**
 * Choose the asset matching the runtime kind per docs/UPDATE_SPEC.md §3:
 * portable prefers portable then installer; installer prefers installer then portable; dev takes
 * installer ?? portable and can never install in-place.
 */
export function selectUpdateAsset(
  installKind: UpdateAssetKind | 'dev',
  assets: { installer?: UpdateAssetInfo | null; portable?: UpdateAssetInfo | null } | null | undefined,
): SelectedAsset | null {
  const installer = assets?.installer ?? null;
  const portable = assets?.portable ?? null;
  let chosen: UpdateAssetInfo | null = null;
  if (installKind === 'portable') chosen = portable ?? installer;
  else if (installKind === 'installer') chosen = installer ?? portable;
  else chosen = installer ?? portable;
  if (!chosen) return null;
  return { asset: { ...chosen }, installable: installKind !== 'dev' && chosen.kind === installKind };
}

function normalizeUpdateConfig(raw: unknown): UpdateConfig {
  const rec = isPlainObject(raw)
    ? isPlainObject(raw.update)
      ? raw.update
      : raw
    : {};
  const autoCheck = typeof rec.autoCheck === 'boolean' ? rec.autoCheck : DEFAULT_UPDATE_CONFIG.autoCheck;
  const feedUrl = typeof rec.feedUrl === 'string' ? rec.feedUrl.trim() : DEFAULT_UPDATE_CONFIG.feedUrl;
  const repo = typeof rec.repo === 'string' ? rec.repo.trim() : DEFAULT_UPDATE_CONFIG.repo;
  const installOnQuit =
    typeof rec.installOnQuit === 'boolean' ? rec.installOnQuit : DEFAULT_UPDATE_CONFIG.installOnQuit === true;
  return { autoCheck, feedUrl, repo, installOnQuit };
}

function feedKeyOf(config: UpdateConfig): string {
  return `${config.feedUrl}\n${config.repo}`;
}

function getResponseStatus(res: UpdateFetchResponse): number {
  if (typeof res?.status === 'number' && Number.isFinite(res.status)) return res.status;
  return res?.ok === false ? 0 : 200;
}

function isResponseOk(res: UpdateFetchResponse): boolean {
  if (typeof res?.ok === 'boolean') return res.ok;
  const status = getResponseStatus(res);
  return status >= 200 && status < 300;
}

function httpError(status: number): string {
  if (status === 403) return 'http 403 (rate limit)';
  return `http ${status}`;
}

function getResponseHeader(res: UpdateFetchResponse, name: string): string | null {
  const headers: unknown = res?.headers;
  if (!headers || typeof headers !== 'object') return null;
  const maybeGet = (headers as { get?: unknown }).get;
  if (typeof maybeGet === 'function') {
    try {
      const value = (maybeGet as (n: string) => unknown).call(headers, name);
      return value === null || value === undefined ? null : String(value);
    } catch {
      return null;
    }
  }
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() !== lower) continue;
    if (Array.isArray(value)) return value.length > 0 ? String(value[0]) : null;
    return value === null || value === undefined ? null : String(value);
  }
  return null;
}

function parseContentLength(res: UpdateFetchResponse): number | null {
  const raw = getResponseHeader(res, 'content-length');
  if (!raw) return null;
  const n = Number(raw.trim());
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.trunc(n);
}

function parseSizeBytes(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.trunc(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.trim());
    if (Number.isFinite(n) && n >= 0) return Math.trunc(n);
  }
  return null;
}

function parseSha256(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return SHA256_RE.test(trimmed) ? trimmed : null;
}

function toBuffer(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  if (chunk instanceof ArrayBuffer) return Buffer.from(chunk);
  if (ArrayBuffer.isView(chunk)) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  if (typeof chunk === 'string') return Buffer.from(chunk, 'utf8');
  throw new TypeError('Invalid download chunk');
}

class TimeoutError extends Error {
  constructor() {
    super('timeout');
    this.name = 'TimeoutError';
  }
}

class SizeLimitError extends Error {
  constructor() {
    super('file too large');
    this.name = 'SizeLimitError';
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, onTimeout?: () => void): Promise<T> {
  if (!Number.isFinite(ms) || ms <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        onTimeout?.();
      } catch {
        /* ignore */
      }
      reject(new TimeoutError());
    }, ms);
    timer.unref?.();
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** Race a promise against an abort signal (used for install verification cancellation). */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('aborted'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

async function readJsonResponse(res: UpdateFetchResponse): Promise<unknown> {
  if (res && typeof res.json === 'function') return res.json();
  if (res && typeof res.text === 'function') {
    const text = await res.text();
    return JSON.parse(text);
  }
  throw new Error('invalid response body');
}

async function sha256File(filePath: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  const stream = createReadStream(filePath);
  const onAbort = (): void => {
    try {
      stream.destroy(new Error('aborted'));
    } catch {
      /* ignore */
    }
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    for await (const chunk of stream) {
      if (signal?.aborted) throw new Error('aborted');
      hash.update(toBuffer(chunk));
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
  return hash.digest('hex');
}

// ─────────────────────────────────────────────────────────────────────────────
// Manifest / release parsing
// ─────────────────────────────────────────────────────────────────────────────

interface ParsedRelease {
  ok: true;
  version: string;
  notes: string | null;
  publishedAt: string | null;
  assets: { installer: UpdateAssetInfo | null; portable: UpdateAssetInfo | null };
}

interface ParseFailure {
  ok: false;
  error: string;
}

function parseManifestAsset(
  raw: unknown,
  kind: UpdateAssetKind,
  baseUrl: string,
  fallbackVersion: string,
): UpdateAssetInfo | null {
  if (!isPlainObject(raw)) return null;
  const sha256 = parseSha256(raw.sha256);
  if (!sha256) return null;
  if (typeof raw.url !== 'string' || raw.url.trim().length === 0) return null;
  let resolved: string;
  try {
    resolved = new URL(raw.url.trim(), baseUrl).toString();
  } catch {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(resolved);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const fileName = fileNameFromUrl(parsed.toString(), fallbackVersion, kind);
  return {
    kind,
    fileName,
    url: parsed.toString(),
    sizeBytes: parseSizeBytes(raw.sizeBytes ?? raw.size),
    sha256,
  };
}

/** Parse a custom `latest.json` manifest (schema §2.1); asset URLs resolve against `manifestUrl`. */
export function parseUpdateManifest(raw: unknown, manifestUrl: string): ParsedRelease | ParseFailure {
  if (!isPlainObject(raw)) return { ok: false, error: UPDATE_ERRORS.invalidFeed };
  if (typeof raw.version !== 'string' || raw.version.trim().length === 0) {
    return { ok: false, error: UPDATE_ERRORS.invalidVersion };
  }
  const parsedVersion = parseSemver(raw.version);
  if (!parsedVersion) return { ok: false, error: UPDATE_ERRORS.invalidVersion };
  const version = formatSemver(parsedVersion);
  const notes = typeof raw.notes === 'string' ? raw.notes : null;
  const publishedAt =
    typeof raw.publishedAt === 'string' && raw.publishedAt.trim().length > 0 ? raw.publishedAt.trim() : null;
  const assetsRec = isPlainObject(raw.assets) ? raw.assets : {};
  const installer = parseManifestAsset(assetsRec.installer, 'installer', manifestUrl, version);
  const portable = parseManifestAsset(assetsRec.portable, 'portable', manifestUrl, version);
  return { ok: true, version, notes, publishedAt, assets: { installer, portable } };
}

function parseGitHubDigest(digest: unknown): string | null {
  if (typeof digest !== 'string') return null;
  const match = /^sha256:([0-9a-f]{64})$/i.exec(digest.trim());
  return match ? match[1].toLowerCase() : null;
}

function classifyGitHubAsset(name: string): UpdateAssetKind | null {
  const lower = name.toLowerCase();
  if (!lower.endsWith('.exe')) return null;
  if (lower.endsWith('.blockmap')) return null;
  if (/portable.*\.exe$/i.test(name)) return 'portable';
  if (/-x64\.exe$/i.test(name)) return 'installer';
  return null;
}

function mapGitHubReleaseAssets(rawAssets: unknown): {
  installer: UpdateAssetInfo | null;
  portable: UpdateAssetInfo | null;
} {
  const out: { installer: UpdateAssetInfo | null; portable: UpdateAssetInfo | null } = {
    installer: null,
    portable: null,
  };
  if (!Array.isArray(rawAssets)) return out;
  for (const raw of rawAssets) {
    if (!isPlainObject(raw)) continue;
    if (typeof raw.name !== 'string' || raw.name.trim().length === 0) continue;
    const name = raw.name.trim();
    if (name.toLowerCase() === 'latest.json') continue;
    const kind = classifyGitHubAsset(name);
    if (!kind || out[kind]) continue;
    const sha256 = parseGitHubDigest(raw.digest);
    if (!sha256) continue;
    const urlRaw =
      typeof raw.browser_download_url === 'string' && raw.browser_download_url.trim().length > 0
        ? raw.browser_download_url.trim()
        : typeof raw.url === 'string'
          ? raw.url.trim()
          : '';
    if (!urlRaw) continue;
    let parsed: URL;
    try {
      parsed = new URL(urlRaw);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
    out[kind] = {
      kind,
      fileName: basename(name.replace(/\\/g, '/')) || name,
      url: parsed.toString(),
      sizeBytes: parseSizeBytes(raw.size),
      sha256,
    };
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Service
// ─────────────────────────────────────────────────────────────────────────────

interface ConfigSync {
  config: UpdateConfig;
  feedChanged: boolean;
  autoCheckEnabled: boolean;
}

export class UpdateService {
  private readonly options: UpdateServiceOptions;
  private readonly emit: EmitFn;
  private readonly logger?: LoggerLike;
  private readonly fetchFn: UpdateFetchFn;
  private readonly spawnFn: UpdateSpawnFn;
  private readonly quitFn: () => void;
  private readonly now: () => Date;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchTimeoutMs: number;
  private readonly headerTimeoutMs: number;
  private readonly idleTimeoutMs: number;
  private readonly progressThrottleMs: number;
  private readonly maxDownloadBytes: number;
  private readonly autoCheckDelayMs: number;
  private readonly autoCheckIntervalMs: number;
  private readonly installerQuitDelayMs: number;
  private readonly portableQuitDelayMs: number;
  private readonly spawnTimeoutMs: number;

  private status: UpdateStatus;
  private lastUpdateConfig: UpdateConfig;
  private started = false;
  private disposed = false;

  private checkPromise: Promise<UpdateStatus> | null = null;
  private downloadPromise: Promise<UpdateStatus> | null = null;
  private installPromise: Promise<ModActionResult> | null = null;
  private installEpoch = 0;
  private activeInstall: { token: number; feedEpoch: number; assetKey: string; path: string } | null = null;
  private installingPath: string | null = null;
  private installAbort: AbortController | null = null;

  /** Incremented when the feed/repo changes; stale async work checks this and is ignored. */
  private feedEpoch = 0;
  /** Incremented whenever a download is cancelled/superseded. */
  private downloadToken = 0;
  private activeDownloadToken: number | null = null;
  private checkAbort: AbortController | null = null;
  private downloadAbort: AbortController | null = null;
  private autoCheckTimer: NodeJS.Timeout | null = null;
  private autoCheckGen = 0;
  private autoCheckSleepPending = false;
  private quitTimer: NodeJS.Timeout | null = null;
  private quitGen = 0;

  private lastProgressEmitMs = 0;
  private lastEmittedPercent: number | null = null;

  constructor(options: UpdateServiceOptions) {
    this.options = options;
    this.emit = options.emit ?? noopEmit;
    this.logger = options.logger;
    this.fetchFn =
      options.fetchFn ??
      ((input, init) => globalThis.fetch(input, init as RequestInit) as unknown as Promise<UpdateFetchResponse>);
    this.spawnFn =
      options.spawnFn ??
      ((command, args, spawnOptions) =>
        spawn(command, args, spawnOptions as Parameters<typeof spawn>[2]));
    this.quitFn = options.quitFn ?? (() => undefined);
    this.now = this.resolveNow(options);
    this.env = options.env ?? process.env;
    this.fetchTimeoutMs = this.positive(options.fetchTimeoutMs ?? options.feedTimeoutMs, FEED_TIMEOUT_MS);
    this.headerTimeoutMs = this.positive(options.headerTimeoutMs ?? options.connectTimeoutMs, HEADER_TIMEOUT_MS);
    this.idleTimeoutMs = this.positive(options.idleTimeoutMs, IDLE_TIMEOUT_MS);
    this.progressThrottleMs = this.positive(options.progressThrottleMs, PROGRESS_THROTTLE_MS);
    this.maxDownloadBytes = this.positive(
      options.maxDownloadBytes ?? options.maxFileSizeBytes,
      MAX_DOWNLOAD_BYTES,
    );
    this.autoCheckDelayMs = Math.max(
      0,
      options.minAutoCheckDelayMs ?? options.autoCheckDelayMs ?? AUTO_CHECK_DELAY_MS,
    );
    this.autoCheckIntervalMs = this.positive(options.autoCheckIntervalMs, AUTO_CHECK_INTERVAL_MS);
    const sharedQuitDelay = options.quitDelayMs;
    this.installerQuitDelayMs = Math.max(
      0,
      sharedQuitDelay ?? options.installerQuitDelayMs ?? INSTALLER_QUIT_DELAY_MS,
    );
    this.portableQuitDelayMs = Math.max(
      0,
      sharedQuitDelay ?? options.portableQuitDelayMs ?? PORTABLE_QUIT_DELAY_MS,
    );
    this.spawnTimeoutMs = this.positive(options.spawnTimeoutMs, SPAWN_READY_TIMEOUT_MS);
    this.lastUpdateConfig = this.readUpdateConfig();
    this.status = this.createInitialStatus();
  }

  // ── lifecycle ──────────────────────────────────────────────────────────────

  /** Clean stale temp/old downloads and schedule the automatic check when eligible. */
  init(): void {
    this.start();
  }

  start(): void {
    if (this.disposed) return;
    if (this.started) return;
    this.started = true;
    // Pick up config changes that happened before start without emitting a spurious reset.
    const sync = this.syncConfig();
    this.cleanupUpdatesDir();
    if (this.status.state !== 'idle' || this.status.latestVersion !== null) {
      this.status = this.createInitialStatus();
      this.emitStatus();
    }
    if (sync.config.autoCheck) this.scheduleAutoCheck();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearAutoCheckTimer();
    this.quitGen += 1;
    if (this.quitTimer) {
      clearTimeout(this.quitTimer);
      this.quitTimer = null;
    }
    try {
      this.checkAbort?.abort();
    } catch {
      /* ignore */
    }
    this.checkAbort = null;
    try {
      this.downloadAbort?.abort();
    } catch {
      /* ignore */
    }
    this.downloadAbort = null;
    // Invalidate any pending install (hashing/spawn-wait) and abort its file hash stream.
    this.installEpoch += 1;
    this.activeInstall = null;
    try {
      this.installAbort?.abort();
    } catch {
      /* ignore */
    }
    this.installAbort = null;
    this.feedEpoch += 1;
    this.downloadToken += 1;
    this.activeDownloadToken = null;
    // Only drop partial files here: a completed installer/portable download may still be needed
    // by the detached updater process after the app quits.
    this.cleanupUpdatesDir(new Set(), true);
    this.installingPath = null;
  }

  /**
   * Called by the main-process wiring whenever `config.json` changed. Resets the check result when
   * the feed/repo changed (ignoring stale in-flight work) and reschedules the auto check when
   * enabled/feed changed.
   */
  onConfigChanged(_nextConfig?: unknown, _previousConfig?: unknown): void {
    if (this.disposed) return;
    const previous = this.lastUpdateConfig;
    const sync = this.syncConfig();
    const installOnQuitChanged =
      (previous.installOnQuit === true) !== (sync.config.installOnQuit === true);
    // While the installer has been launched the app is quitting: store config only, never reset
    // the status, delete the update file or schedule another check.
    if (this.status.state === 'installing') {
      this.clearAutoCheckTimer();
      return;
    }
    if (installOnQuitChanged) this.emitStatus();
    const autoCheckToggledOn = !previous.autoCheck && sync.config.autoCheck;
    if (!sync.config.autoCheck) {
      this.clearAutoCheckTimer();
      return;
    }
    if (sync.feedChanged || autoCheckToggledOn) {
      this.clearAutoCheckTimer();
      this.scheduleAutoCheck();
    }
  }

  // ── public API ─────────────────────────────────────────────────────────────

  getStatus(): UpdateStatus {
    const installKind = this.resolveInstallKind();
    const status: UpdateStatus = {
      ...this.status,
      currentVersion: this.resolveCurrentVersion(),
      installKind,
      installOnQuit: this.lastUpdateConfig.installOnQuit === true,
      asset: this.status.asset ? { ...this.status.asset } : null,
      download: this.status.download ? { ...this.status.download } : null,
    };
    status.canInstall = this.computeCanInstall(status.state, installKind, status.asset);
    return status;
  }

  /** Check the feed for a newer release. Never rejects; failures land in `status.error`. */
  check(): Promise<UpdateStatus> {
    if (this.disposed) return Promise.resolve(this.getStatus());
    this.syncConfig();
    // A manual check consumes any pending automatic check.
    this.clearAutoCheckTimer();
    if (this.status.state === 'installing') return Promise.resolve(this.getStatus());
    if (this.checkPromise) return this.checkPromise;
    // A new check resets any download in progress / completed download and cancels any install
    // that is still verifying its hash (the check result replaces the downloaded state).
    if (this.downloadPromise || this.status.state === 'downloading') this.cancelActiveDownload();
    if (this.activeInstall) {
      try {
        this.installAbort?.abort();
      } catch {
        /* ignore */
      }
    }
    const epoch = this.feedEpoch;
    const promise = this.runCheck().catch((err): UpdateStatus => {
      this.logger?.warn('Update check failed unexpectedly', sanitizeErrorText(err));
      if (!this.disposed && epoch === this.feedEpoch) {
        this.applyCheckError(UPDATE_ERRORS.network(sanitizeErrorText(err)));
      }
      return this.getStatus();
    });
    this.checkPromise = promise;
    void promise.finally(() => {
      if (this.checkPromise === promise) this.checkPromise = null;
      this.maybeScheduleNextAutoCheck();
    });
    return promise;
  }

  /** Alias kept for callers that prefer the explicit name. */
  checkForUpdates(): Promise<UpdateStatus> {
    return this.check();
  }

  /** Download + verify the selected asset. Single-flight; returns current status when not available. */
  download(): Promise<UpdateStatus> {
    if (this.disposed) return Promise.resolve(this.getStatus());
    this.syncConfig();
    if (this.status.state === 'installing') return Promise.resolve(this.getStatus());
    if (this.status.state === 'downloaded') return Promise.resolve(this.getStatus());
    if (this.downloadPromise) return this.downloadPromise;
    const promise = this.runDownloadFlow().catch((err): UpdateStatus => {
      this.logger?.warn('Update download failed unexpectedly', sanitizeErrorText(err));
      return this.getStatus();
    });
    this.downloadPromise = promise;
    void promise.finally(() => {
      if (this.downloadPromise === promise) this.downloadPromise = null;
    });
    return promise;
  }

  /** Alias kept for callers that prefer the explicit name. */
  downloadUpdate(): Promise<UpdateStatus> {
    return this.download();
  }

  /** Launch the downloaded installer/portable updater and schedule app quit. */
  install(): Promise<ModActionResult> {
    if (this.disposed) return Promise.resolve({ ok: false, error: 'Application is shutting down' });
    this.syncConfig();
    if (this.installPromise) return this.installPromise;
    if (this.status.state === 'installing') {
      return Promise.resolve({ ok: false, error: 'Installation already in progress' });
    }
    const promise = this.runInstall().catch((err): ModActionResult => {
      const message = sanitizeErrorText(err);
      this.logger?.warn('Update install failed unexpectedly', message);
      return { ok: false, error: message };
    });
    this.installPromise = promise;
    void promise.finally(() => {
      if (this.installPromise === promise) this.installPromise = null;
    });
    return promise;
  }

  /** Alias kept for callers that prefer the explicit name. */
  installUpdate(): Promise<ModActionResult> {
    return this.install();
  }

  /**
   * True when quitting should launch the update installer instead of exiting normally:
   * `update.installOnQuit === true` AND the updater holds a downloaded, verified update that can
   * be installed by this runtime kind. Never bypasses the SHA-256 re-check inside `install()`.
   */
  shouldInstallOnQuit(): boolean {
    if (this.disposed) return false;
    let installOnQuit = this.lastUpdateConfig.installOnQuit === true;
    try {
      installOnQuit = this.syncConfig().config.installOnQuit === true;
    } catch {
      /* keep last known value */
    }
    if (!installOnQuit) return false;
    const status = this.getStatus();
    return shouldInstallUpdateOnQuit({
      installOnQuit,
      status,
      installKind: status.installKind,
    });
  }

  /**
   * Install-on-quit entry point: when eligible, delegates to the existing `install()` flow
   * (re-verifies SHA-256, launches installer/relaunch helper and schedules quit). Otherwise
   * returns `{ ok: false }` without touching anything.
   */
  installOnQuit(): Promise<ModActionResult> {
    if (!this.shouldInstallOnQuit()) {
      return Promise.resolve({ ok: false, error: 'No verified downloaded update' });
    }
    return this.install();
  }

  // ── runtime / config helpers ───────────────────────────────────────────────

  private resolveNow(options: UpdateServiceOptions): () => Date {
    const clock = options.clock;
    if (typeof clock === 'function') return clock;
    if (clock && typeof clock === 'object' && typeof clock.now === 'function') {
      return () => clock.now();
    }
    if (typeof options.now === 'function') return options.now;
    return () => new Date();
  }

  private positive(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
  }

  private resolveCurrentVersion(): string {
    for (const getter of [this.options.getAppVersion, this.options.getCurrentVersion]) {
      if (typeof getter !== 'function') continue;
      try {
        const v = getter();
        if (typeof v === 'string' && v.trim().length > 0) return v.trim();
      } catch {
        /* try next */
      }
    }
    const raw = this.options.appVersion ?? this.options.currentVersion ?? '0.0.0';
    return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : '0.0.0';
  }

  private resolveInstallKind(): UpdateAssetKind | 'dev' {
    const runtime = this.options.runtime;
    const portableDir =
      typeof runtime?.portableDir === 'string' && runtime.portableDir.trim().length > 0
        ? runtime.portableDir.trim()
        : '';
    const envPortable = this.env.PORTABLE_EXECUTABLE_DIR;
    if (
      runtime?.isPortable === true ||
      portableDir.length > 0 ||
      (typeof envPortable === 'string' && envPortable.trim().length > 0)
    ) {
      return 'portable';
    }
    if (runtime?.isPackaged === true) return 'installer';
    return 'dev';
  }

  private resolveUserDataPath(): string {
    return (
      this.options.runtime?.userDataPath ??
      this.options.userDataPath ??
      this.options.paths?.userDataPath ??
      this.options.paths?.userData ??
      ''
    );
  }

  private updatesDir(): string {
    return join(this.resolveUserDataPath(), 'updates');
  }

  private readUpdateConfig(): UpdateConfig {
    try {
      const getter = this.options.getConfig ?? this.options.getBootstrapConfig;
      if (typeof getter !== 'function') return { ...DEFAULT_UPDATE_CONFIG };
      return normalizeUpdateConfig(getter());
    } catch {
      return { ...DEFAULT_UPDATE_CONFIG };
    }
  }

  /** Re-read config; on feed/repo change reset the status and cancel/ignore in-flight work. */
  private syncConfig(): ConfigSync {
    const previous = this.lastUpdateConfig;
    const config = this.readUpdateConfig();
    const feedChanged = feedKeyOf(previous) !== feedKeyOf(config);
    this.lastUpdateConfig = config;
    if (feedChanged) {
      if (this.status.state === 'installing') {
        // Installer launched and quit scheduled: keep the stored feed config, but do not reset
        // status or delete the update directory (the detached helper may still start the file).
        return {
          config,
          feedChanged,
          autoCheckEnabled: config.autoCheck,
        };
      }
      this.feedEpoch += 1;
      this.cancelActiveDownload();
      // Any in-flight install verification belongs to the old feed snapshot: abort its hash now
      // so it cancels promptly without spawning (the protected file stays until its finally).
      if (this.activeInstall) {
        try {
          this.installAbort?.abort();
        } catch {
          /* ignore */
        }
      }
      try {
        this.checkAbort?.abort();
      } catch {
        /* ignore */
      }
      this.checkAbort = null;
      this.checkPromise = null;
      this.cleanupUpdatesDir();
      this.status = this.createInitialStatus();
      this.emitStatus();
    }
    return {
      config,
      feedChanged,
      autoCheckEnabled: config.autoCheck,
    };
  }

  private createInitialStatus(): UpdateStatus {
    return {
      state: 'idle',
      currentVersion: this.resolveCurrentVersion(),
      latestVersion: null,
      notes: null,
      publishedAt: null,
      asset: null,
      download: null,
      downloadedPath: null,
      lastCheckedAt: null,
      error: null,
      source: 'none',
      canInstall: false,
      installKind: this.resolveInstallKind(),
      installOnQuit: this.lastUpdateConfig.installOnQuit === true,
    };
  }

  private computeCanInstall(
    state: UpdateStatus['state'],
    installKind: UpdateAssetKind | 'dev',
    asset: UpdateAssetInfo | null,
  ): boolean {
    if (state !== 'downloaded' || installKind === 'dev' || !asset) return false;
    return asset.kind === installKind;
  }

  private isAutoCheckEligible(config: UpdateConfig): boolean {
    if (!config.autoCheck) return false;
    return this.options.runtime?.isPackaged === true || config.feedUrl.length > 0;
  }

  // ── auto-check scheduling ─────────────────────────────────────────────────

  private scheduleAutoCheck(
    delayMs: number = this.autoCheckDelayMs,
    useSleepHook = true,
  ): void {
    this.clearAutoCheckTimer();
    if (this.disposed || !this.started) return;
    if (!this.isAutoCheckEligible(this.lastUpdateConfig)) return;
    const gen = this.autoCheckGen;
    const run = (): void => {
      if (gen !== this.autoCheckGen || this.disposed || !this.started) return;
      this.autoCheckTimer = null;
      this.autoCheckSleepPending = false;
      if (!this.isAutoCheckEligible(this.lastUpdateConfig)) return;
      // `check()` clears the pending timer and, once it settles, calls
      // `maybeScheduleNextAutoCheck()` which re-arms the next 24 h background check.
      void this.check().catch((err) => {
        this.logger?.warn('Automatic update check failed', sanitizeErrorText(err));
      });
    };
    if (useSleepHook && typeof this.options.sleep === 'function') {
      this.autoCheckSleepPending = true;
      const sleepFn = this.options.sleep;
      void Promise.resolve()
        .then(() => sleepFn(delayMs))
        .then(run)
        .catch((err) => {
          this.autoCheckSleepPending = false;
          this.logger?.warn('Automatic update check scheduling failed', sanitizeErrorText(err));
        });
      return;
    }
    const timer = setTimeout(run, delayMs);
    timer.unref?.();
    this.autoCheckTimer = timer;
  }

  /**
   * After every settled check, re-arm the next background check (24 h) when auto-check is enabled
   * and eligible, unless one is already scheduled or an install is in progress. Manual checks do
   * not overlap: the next run is only scheduled after the previous check promise settled, and a
   * pending timer makes `check()` single-flight.
   */
  private maybeScheduleNextAutoCheck(): void {
    if (this.disposed || !this.started) return;
    if (this.checkPromise || this.autoCheckTimer || this.autoCheckSleepPending) return;
    if (this.status.state === 'installing') return;
    if (!this.isAutoCheckEligible(this.lastUpdateConfig)) return;
    // The follow-up always uses a real (unref'd) timer, even when the initial-delay `sleep`
    // hook is injected: an instantly-resolving sleep stub must not spin a hot loop. Tests that
    // exercise periodic checks pass a short `autoCheckIntervalMs`.
    this.scheduleAutoCheck(this.autoCheckIntervalMs, false);
  }

  private clearAutoCheckTimer(): void {
    this.autoCheckGen += 1;
    this.autoCheckSleepPending = false;
    if (this.autoCheckTimer) {
      clearTimeout(this.autoCheckTimer);
      this.autoCheckTimer = null;
    }
  }

  // ── status helpers ────────────────────────────────────────────────────────

  private safeEmitStatus(): void {
    const status = this.getStatus();
    try {
      this.emit('update:status', status);
    } catch (err) {
      this.logger?.warn('Failed to broadcast update status', sanitizeErrorText(err));
    }
  }

  private emitStatus(): void {
    this.status.installKind = this.resolveInstallKind();
    this.status.canInstall = this.computeCanInstall(this.status.state, this.status.installKind, this.status.asset);
    this.safeEmitStatus();
  }

  private applyCheckError(error: string): void {
    this.status = {
      ...this.status,
      state: 'error',
      latestVersion: null,
      notes: null,
      publishedAt: null,
      asset: null,
      download: null,
      downloadedPath: null,
      lastCheckedAt: this.now().toISOString(),
      error,
      source: this.sourceForConfig(this.lastUpdateConfig),
      canInstall: false,
    };
    this.emitStatus();
  }

  private sourceForConfig(config: UpdateConfig): UpdateStatus['source'] {
    return config.feedUrl.length > 0 ? 'custom' : 'github';
  }

  // ── check ─────────────────────────────────────────────────────────────────

  private isCheckStale(epoch: number): boolean {
    return this.disposed || epoch !== this.feedEpoch;
  }

  private async runCheck(): Promise<UpdateStatus> {
    const config = this.lastUpdateConfig;
    const epoch = this.feedEpoch;
    const source = this.sourceForConfig(config);
    const installKind = this.resolveInstallKind();

    if (config.feedUrl.length === 0 && config.repo.length === 0) {
      this.applyCheckError(UPDATE_ERRORS.noRelease);
      return this.getStatus();
    }

    // New check resets download/downloadedPath and stale files.
    this.cleanupUpdatesDir();
    this.status = {
      ...this.status,
      state: 'checking',
      latestVersion: null,
      notes: null,
      publishedAt: null,
      asset: null,
      download: null,
      downloadedPath: null,
      error: null,
      source,
      canInstall: false,
      installKind,
    };
    this.emitStatus();

    const result = config.feedUrl.length > 0
      ? await this.fetchCustomFeed(config.feedUrl, epoch)
      : await this.fetchGitHubFeed(config.repo, epoch);
    if (this.isCheckStale(epoch)) return this.getStatus();

    const checkedAt = this.now().toISOString();
    if (!result.ok) {
      this.applyCheckError(result.error);
      this.logger?.warn(`Update check failed: ${result.error}`);
      return this.getStatus();
    }

    const currentRaw = this.resolveCurrentVersion();
    const currentParsed = parseSemver(currentRaw) ?? [0, 0, 0];
    const latestParsed = parseSemver(result.version);
    if (!latestParsed) {
      this.applyCheckError(UPDATE_ERRORS.invalidVersion);
      return this.getStatus();
    }
    const latestVersion = formatSemver(latestParsed);
    const available = compareSemver(latestParsed, currentParsed) > 0;

    if (!available) {
      this.status = {
        ...this.status,
        state: 'up_to_date',
        latestVersion,
        notes: result.notes,
        publishedAt: result.publishedAt,
        asset: null,
        download: null,
        downloadedPath: null,
        lastCheckedAt: checkedAt,
        error: null,
        source,
        canInstall: false,
        installKind,
      };
      this.emitStatus();
      this.logger?.info(`Update check complete: up to date (${currentRaw} >= ${latestVersion})`);
      return this.getStatus();
    }

    const selection = selectUpdateAsset(installKind, result.assets);
    if (!selection) {
      this.status = {
        ...this.status,
        state: 'error',
        latestVersion,
        notes: result.notes,
        publishedAt: result.publishedAt,
        asset: null,
        download: null,
        downloadedPath: null,
        lastCheckedAt: checkedAt,
        error: UPDATE_ERRORS.noChecksum,
        source,
        canInstall: false,
        installKind,
      };
      this.emitStatus();
      this.logger?.warn('Update available but no usable asset with a valid sha256 was found');
      return this.getStatus();
    }

    this.status = {
      ...this.status,
      state: 'available',
      latestVersion,
      notes: result.notes,
      publishedAt: result.publishedAt,
      asset: selection.asset,
      download: null,
      downloadedPath: null,
      lastCheckedAt: checkedAt,
      error: null,
      source,
      canInstall: false,
      installKind,
    };
    this.emitStatus();
    this.logger?.info(`Update available: ${latestVersion} (current ${currentRaw}, asset ${selection.asset.kind})`);
    return this.getStatus();
  }

  private async fetchJson(
    url: string,
    headers: Record<string, string>,
    epoch: number,
  ): Promise<{ ok: true; json: unknown } | { ok: false; error: string }> {
    const controller = new AbortController();
    this.checkAbort = controller;
    let response: UpdateFetchResponse;
    try {
      response = await withTimeout(
        Promise.resolve().then(() => this.fetchFn(url, { headers, signal: controller.signal })),
        this.fetchTimeoutMs,
        () => controller.abort(),
      );
    } catch (err) {
      if (this.checkAbort === controller) this.checkAbort = null;
      if (this.isCheckStale(epoch)) return { ok: false, error: UPDATE_ERRORS.network('aborted') };
      if (err instanceof TimeoutError) return { ok: false, error: UPDATE_ERRORS.network('timeout') };
      return { ok: false, error: UPDATE_ERRORS.network(sanitizeErrorText(err)) };
    }
    try {
      const status = getResponseStatus(response);
      if (!isResponseOk(response)) {
        return { ok: false, error: httpError(status) };
      }
      try {
        const json = await withTimeout(readJsonResponse(response), this.fetchTimeoutMs, () =>
          controller.abort(),
        );
        return { ok: true, json };
      } catch (err) {
        if (err instanceof TimeoutError) return { ok: false, error: UPDATE_ERRORS.network('timeout') };
        return { ok: false, error: UPDATE_ERRORS.invalidFeed };
      }
    } finally {
      if (this.checkAbort === controller) this.checkAbort = null;
    }
  }

  private feedHeaders(accept: string): Record<string, string> {
    return {
      Accept: accept,
      'User-Agent': `GW-Reforged-Tool/${this.resolveCurrentVersion()}`,
    };
  }

  private async fetchCustomFeed(
    feedUrl: string,
    epoch: number,
  ): Promise<ParsedRelease | ParseFailure> {
    const res = await this.fetchJson(feedUrl, this.feedHeaders('application/json'), epoch);
    if (!res.ok) return { ok: false, error: res.error };
    return parseUpdateManifest(res.json, feedUrl);
  }

  private async fetchGitHubFeed(
    repo: string,
    epoch: number,
  ): Promise<ParsedRelease | ParseFailure> {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      return { ok: false, error: UPDATE_ERRORS.noRelease };
    }
    const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
    const headers = this.feedHeaders('application/vnd.github+json');
    const res = await this.fetchJson(apiUrl, headers, epoch);
    if (!res.ok) return { ok: false, error: res.error };
    const raw = res.json;
    if (!isPlainObject(raw)) return { ok: false, error: UPDATE_ERRORS.invalidFeed };
    if (typeof raw.tag_name !== 'string' || raw.tag_name.trim().length === 0) {
      return { ok: false, error: UPDATE_ERRORS.noRelease };
    }
    const releaseParsed = parseSemver(raw.tag_name);
    const releaseNotes = typeof raw.body === 'string' ? raw.body : null;
    const releasePublishedAt =
      typeof raw.published_at === 'string' && raw.published_at.trim().length > 0
        ? raw.published_at.trim()
        : null;
    const rawAssets = Array.isArray(raw.assets) ? raw.assets : [];

    // Optional latest.json release asset overrides assets/notes (schema §2.2).
    const manifestAsset = rawAssets.find(
      (a): a is Record<string, unknown> => isPlainObject(a) && typeof a.name === 'string' && a.name.toLowerCase() === 'latest.json',
    );
    if (manifestAsset) {
      const manifestUrlRaw =
        typeof manifestAsset.browser_download_url === 'string' && manifestAsset.browser_download_url.trim().length > 0
          ? manifestAsset.browser_download_url.trim()
          : typeof manifestAsset.url === 'string'
            ? manifestAsset.url.trim()
            : '';
      if (manifestUrlRaw) {
        const manifestRes = await this.fetchJson(manifestUrlRaw, headers, epoch);
        if (this.isCheckStale(epoch)) return { ok: false, error: UPDATE_ERRORS.network('aborted') };
        if (manifestRes.ok) {
          const parsed = parseUpdateManifest(manifestRes.json, manifestUrlRaw);
          if (parsed.ok) {
            const manifestParsed = parseSemver(parsed.version);
            if (
              manifestParsed &&
              (!releaseParsed || compareSemver(manifestParsed, releaseParsed) >= 0)
            ) {
              return {
                ok: true,
                version: parsed.version,
                notes: parsed.notes ?? releaseNotes,
                publishedAt: parsed.publishedAt ?? releasePublishedAt,
                assets: parsed.assets,
              };
            }
          } else {
            this.logger?.warn(`latest.json manifest ignored (${parsed.error})`);
          }
        } else {
          this.logger?.warn(`latest.json manifest could not be fetched (${manifestRes.error})`);
        }
      }
    }

    if (!releaseParsed) {
      return { ok: false, error: UPDATE_ERRORS.invalidVersion };
    }
    return {
      ok: true,
      version: formatSemver(releaseParsed),
      notes: releaseNotes,
      publishedAt: releasePublishedAt,
      assets: mapGitHubReleaseAssets(rawAssets),
    };
  }

  // ── download ──────────────────────────────────────────────────────────────

  private cancelActiveDownload(): void {
    this.downloadToken += 1;
    this.activeDownloadToken = null;
    try {
      this.downloadAbort?.abort();
    } catch {
      /* ignore */
    }
    this.downloadAbort = null;
    this.downloadPromise = null;
  }

  private isDownloadCurrent(epoch: number, token: number): boolean {
    return !this.disposed && epoch === this.feedEpoch && token === this.activeDownloadToken;
  }

  private isProtectedInstallFile(fullPath: string): boolean {
    const candidates = [this.installingPath, this.activeInstall?.path];
    const lower = fullPath.toLowerCase();
    return candidates.some(
      (candidate): boolean => typeof candidate === 'string' && candidate.length > 0 && candidate.toLowerCase() === lower,
    );
  }

  private cleanupUpdatesDir(keepNames: Set<string> = new Set(), partsOnly = false): void {
    const dir = this.updatesDir();
    try {
      const entries = readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        if (keepNames.has(entry.name)) continue;
        if (partsOnly && !entry.name.toLowerCase().endsWith('.part')) continue;
        const fullPath = join(dir, entry.name);
        // Never delete the file an in-flight verification or launched installer depends on.
        if (this.isProtectedInstallFile(fullPath)) continue;
        try {
          unlinkSync(fullPath);
        } catch {
          /* best effort */
        }
      }
    } catch {
      /* directory missing/unreadable */
    }
  }

  private async runDownloadFlow(): Promise<UpdateStatus> {
    // Wait for an in-flight check, then download only when an update is available.
    if (this.checkPromise) {
      try {
        await this.checkPromise;
      } catch {
        /* check never rejects */
      }
    }
    if (this.disposed) return this.getStatus();
    if (this.status.state === 'installing') return this.getStatus();
    if (this.status.state === 'downloaded') return this.getStatus();
    const canRetry = this.status.state === 'available' || (this.status.state === 'error' && this.status.asset !== null);
    if (!canRetry || !this.status.asset) return this.getStatus();
    return this.runDownload(this.status.asset, this.status.latestVersion ?? '0.0.0');
  }

  private failDownload(epoch: number, token: number, message: string): UpdateStatus {
    if (!this.isDownloadCurrent(epoch, token)) return this.getStatus();
    this.activeDownloadToken = null;
    this.status = {
      ...this.status,
      state: 'error',
      error: message,
      download: null,
      downloadedPath: null,
      canInstall: false,
    };
    this.emitStatus();
    this.logger?.warn(`Update download failed: ${message}`);
    return this.getStatus();
  }

  private maybeEmitProgress(progress: { receivedBytes: number; totalBytes: number | null; percent: number | null }, force = false): void {
    const nowMs = Date.now();
    const percent = progress.percent;
    const percentDelta =
      percent !== null && this.lastEmittedPercent !== null ? Math.abs(percent - this.lastEmittedPercent) : 0;
    const enoughTime = nowMs - this.lastProgressEmitMs >= this.progressThrottleMs;
    const enoughPercent = percent !== null && (this.lastEmittedPercent === null || percentDelta >= 1);
    if (!force && !enoughTime && !enoughPercent) return;
    this.lastProgressEmitMs = nowMs;
    this.lastEmittedPercent = percent;
    this.emitStatus();
  }

  /**
   * Fetch the download response with redirects handled manually so EVERY hop is validated with
   * `isAllowedDownloadUrl` BEFORE it is requested (an https asset URL must not redirect to plain
   * remote http). Up to 5 redirects are followed; relative Location values resolve against the
   * current URL. Other fetches (feeds) keep the default follow behaviour.
   */
  private async fetchDownloadResponse(
    initialUrl: string,
    controller: AbortController,
    epoch: number,
    token: number,
  ): Promise<
    | { ok: true; response: UpdateFetchResponse }
    | { ok: false; cancelled: true }
    | { ok: false; error: string }
  > {
    let currentUrl = initialUrl;
    for (let followed = 0; ; followed += 1) {
      if (!this.isDownloadCurrent(epoch, token)) return { ok: false, cancelled: true };
      if (!isAllowedDownloadUrl(currentUrl)) {
        return { ok: false, error: `${UPDATE_ERRORS.unsupported}: insecure redirect` };
      }
      let response: UpdateFetchResponse;
      try {
        response = await withTimeout(
          Promise.resolve().then(() =>
            this.fetchFn(currentUrl, {
              headers: {
                'User-Agent': `GW-Reforged-Tool/${this.resolveCurrentVersion()}`,
              },
              signal: controller.signal,
              redirect: 'manual',
            }),
          ),
          this.headerTimeoutMs,
          () => controller.abort(),
        );
      } catch (err) {
        if (!this.isDownloadCurrent(epoch, token)) return { ok: false, cancelled: true };
        if (err instanceof TimeoutError) return { ok: false, error: UPDATE_ERRORS.network('timeout') };
        return { ok: false, error: UPDATE_ERRORS.network(sanitizeErrorText(err)) };
      }
      if (!this.isDownloadCurrent(epoch, token)) return { ok: false, cancelled: true };

      const status = getResponseStatus(response);
      if (status >= 300 && status < 400) {
        const location = (getResponseHeader(response, 'location') ?? '').trim();
        if (location.length === 0) return { ok: false, error: UPDATE_ERRORS.network('invalid redirect') };
        if (followed >= MAX_DOWNLOAD_REDIRECTS) {
          return { ok: false, error: UPDATE_ERRORS.network('too many redirects') };
        }
        let nextUrl: string;
        try {
          nextUrl = new URL(location, currentUrl).toString();
        } catch {
          return { ok: false, error: UPDATE_ERRORS.network('invalid redirect') };
        }
        if (!isAllowedDownloadUrl(nextUrl)) {
          return { ok: false, error: `${UPDATE_ERRORS.unsupported}: insecure redirect` };
        }
        currentUrl = nextUrl;
        continue;
      }

      // Defensive: if an injected fetch followed redirects itself despite `manual`, validate the
      // final URL it reports before accepting the body.
      const reportedUrl = typeof response.url === 'string' && response.url.trim().length > 0 ? response.url.trim() : null;
      if (response.redirected === true || (reportedUrl !== null && reportedUrl !== currentUrl)) {
        if (!reportedUrl || !isAllowedDownloadUrl(reportedUrl)) {
          return { ok: false, error: `${UPDATE_ERRORS.unsupported}: insecure redirect` };
        }
      }
      return { ok: true, response };
    }
  }

  private async runDownload(assetSnapshot: UpdateAssetInfo, version: string): Promise<UpdateStatus> {
    const epoch = this.feedEpoch;
    const token = ++this.downloadToken;
    this.activeDownloadToken = token;
    const asset: UpdateAssetInfo = { ...assetSnapshot };

    if (!isAllowedDownloadUrl(asset.url)) {
      return this.failDownload(epoch, token, UPDATE_ERRORS.unsupported);
    }
    if (asset.sizeBytes !== null && asset.sizeBytes > this.maxDownloadBytes) {
      return this.failDownload(epoch, token, UPDATE_ERRORS.fileTooLarge);
    }

    const dir = this.updatesDir();
    try {
      ensureDir(dir);
    } catch {
      return this.failDownload(epoch, token, UPDATE_ERRORS.downloadFailed);
    }
    const safeName = sanitizeUpdateFileName(asset.fileName, version, asset.kind);
    const finalPath = join(dir, safeName);
    const partPath = `${finalPath}.part`;
    this.cleanupUpdatesDir(new Set());

    if (!this.isDownloadCurrent(epoch, token)) return this.getStatus();

    const totalInitial = asset.sizeBytes;
    this.status = {
      ...this.status,
      state: 'downloading',
      download: {
        receivedBytes: 0,
        totalBytes: totalInitial,
        percent: totalInitial !== null && totalInitial > 0 ? 0 : null,
      },
      downloadedPath: null,
      error: null,
      canInstall: false,
      asset,
    };
    this.recomputeStatus();
    this.lastProgressEmitMs = Date.now();
    this.lastEmittedPercent = 0;
    this.emitStatus();
    this.logger?.info(`Update download started: ${safeName} (${asset.kind})`);

    const controller = new AbortController();
    this.downloadAbort = controller;
    const hash = createHash('sha256');
    let received = 0;
    let totalBytes: number | null = asset.sizeBytes;
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    let stale = false;

    const closeHandle = async (): Promise<void> => {
      if (!handle) return;
      const h = handle;
      handle = null;
      try {
        await h.close();
      } catch {
        /* ignore */
      }
    };

    try {
      const fetched = await this.fetchDownloadResponse(asset.url, controller, epoch, token);
      if (!fetched.ok) {
        if ('cancelled' in fetched) {
          stale = true;
          return this.getStatus();
        }
        return this.failDownload(epoch, token, fetched.error);
      }
      const response = fetched.response;
      if (!isResponseOk(response)) {
        return this.failDownload(epoch, token, httpError(getResponseStatus(response)));
      }

      const contentLength = parseContentLength(response);
      if (contentLength !== null) {
        if (contentLength > this.maxDownloadBytes) {
          return this.failDownload(epoch, token, UPDATE_ERRORS.fileTooLarge);
        }
        if (totalBytes === null) totalBytes = contentLength;
      }
      totalBytes = totalBytes ?? null;
      this.status = {
        ...this.status,
        download: {
          receivedBytes: 0,
          totalBytes,
          percent: totalBytes !== null && totalBytes > 0 ? 0 : null,
        },
      };

      try {
        handle = await open(partPath, 'w');
      } catch {
        return this.failDownload(epoch, token, UPDATE_ERRORS.downloadFailed);
      }

      const onChunk = async (chunk: Buffer): Promise<boolean> => {
        if (!this.isDownloadCurrent(epoch, token)) {
          stale = true;
          return false;
        }
        if (chunk.length === 0) return true;
        received += chunk.length;
        if (received > this.maxDownloadBytes) throw new SizeLimitError();
        let offset = 0;
        while (offset < chunk.length && handle) {
          const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset);
          if (bytesWritten <= 0) throw new Error('write failed');
          offset += bytesWritten;
        }
        hash.update(chunk);
        const percent =
          totalBytes !== null && totalBytes > 0
            ? Math.min(100, Math.floor((received / totalBytes) * 100))
            : null;
        if (!this.isDownloadCurrent(epoch, token)) {
          stale = true;
          return false;
        }
        this.status = {
          ...this.status,
          download: { receivedBytes: received, totalBytes, percent },
        };
        this.maybeEmitProgress({ receivedBytes: received, totalBytes, percent });
        return true;
      };

      const consumed = await this.consumeBody(response, controller, onChunk);
      await closeHandle();
      if (stale || consumed === 'stale' || !this.isDownloadCurrent(epoch, token)) {
        stale = true;
        if (this.activeDownloadToken === null) safeUnlink(partPath);
        return this.getStatus();
      }

      const digest = hash.digest('hex').toLowerCase();
      const expected = (asset.sha256 ?? '').toLowerCase();
      if (!expected || digest !== expected) {
        safeUnlink(partPath);
        this.activeDownloadToken = null;
        return this.failDownloadWithin(epoch, 'checksum_mismatch');
      }

      // Atomic rename to the final path.
      try {
        safeUnlink(finalPath);
        await rename(partPath, finalPath);
      } catch {
        safeUnlink(partPath);
        return this.failDownload(epoch, token, UPDATE_ERRORS.downloadFailed);
      }
      if (!this.isDownloadCurrent(epoch, token)) {
        // Feed changed while finishing: never expose the stale download.
        safeUnlink(finalPath);
        return this.getStatus();
      }

      this.activeDownloadToken = null;
      const finalPercent = totalBytes !== null && totalBytes > 0 ? 100 : null;
      this.status = {
        ...this.status,
        state: 'downloaded',
        download: { receivedBytes: received, totalBytes: totalBytes ?? received, percent: finalPercent },
        downloadedPath: finalPath,
        error: null,
        asset,
      };
      this.recomputeStatus();
      this.emitStatus();
      this.logger?.info(`Update downloaded and verified: ${safeName} (${received} bytes)`);
      return this.getStatus();
    } catch (err) {
      await closeHandle();
      if (!this.isDownloadCurrent(epoch, token)) {
        // Superseded/aborted: remove our partial file when no newer download owns it.
        if (this.activeDownloadToken === null) safeUnlink(partPath);
        return this.getStatus();
      }
      if (err instanceof SizeLimitError) {
        safeUnlink(partPath);
        return this.failDownload(epoch, token, UPDATE_ERRORS.fileTooLarge);
      }
      if (err instanceof TimeoutError) {
        safeUnlink(partPath);
        return this.failDownload(epoch, token, UPDATE_ERRORS.network('timeout'));
      }
      safeUnlink(partPath);
      if (stale) return this.getStatus();
      return this.failDownload(epoch, token, UPDATE_ERRORS.downloadFailed);
    } finally {
      await closeHandle();
      if (this.downloadAbort === controller) this.downloadAbort = null;
      if (this.activeDownloadToken === token) this.activeDownloadToken = null;
    }
  }

  private recomputeStatus(): void {
    this.status.installKind = this.resolveInstallKind();
    this.status.canInstall = this.computeCanInstall(
      this.status.state,
      this.status.installKind,
      this.status.asset,
    );
  }

  /** checksum_mismatch after we already detached the active token. */
  private failDownloadWithin(epoch: number, message: string): UpdateStatus {
    if (this.disposed || epoch !== this.feedEpoch) return this.getStatus();
    this.status = {
      ...this.status,
      state: 'error',
      error: message,
      download: null,
      downloadedPath: null,
      canInstall: false,
    };
    this.emitStatus();
    this.logger?.warn(`Update download failed: ${message}`);
    return this.getStatus();
  }

  private async consumeBody(
    response: UpdateFetchResponse,
    controller: AbortController,
    onChunk: (chunk: Buffer) => Promise<boolean>,
  ): Promise<'done' | 'stale'> {
    const body = response.body as
      | {
          getReader?: () => {
            read(): Promise<{ done?: boolean; value?: unknown }>;
            cancel?(): Promise<unknown> | unknown;
            releaseLock?(): void;
          };
          [Symbol.asyncIterator]?: () => AsyncIterator<unknown>;
        }
      | null
      | undefined;
    if (body && typeof body.getReader === 'function') {
      const reader = body.getReader();
      try {
        for (;;) {
          const step = await withTimeout(reader.read(), this.idleTimeoutMs, () => controller.abort());
          if (step.done) return 'done';
          const buf = toBuffer(step.value);
          if (buf.length === 0) continue;
          const keepGoing = await onChunk(buf);
          if (!keepGoing) {
            try {
              await reader.cancel?.();
            } catch {
              /* ignore */
            }
            return 'stale';
          }
        }
      } finally {
        try {
          reader.releaseLock?.();
        } catch {
          /* ignore */
        }
      }
    }
    if (body && typeof body[Symbol.asyncIterator] === 'function') {
      const iterator = (
        body as { [Symbol.asyncIterator](): AsyncIterator<unknown> }
      )[Symbol.asyncIterator]();
      for (;;) {
        const step = await withTimeout(iterator.next(), this.idleTimeoutMs, () => controller.abort());
        if (step.done) return 'done';
        const buf = toBuffer(step.value);
        if (buf.length === 0) continue;
        const keepGoing = await onChunk(buf);
        if (!keepGoing) {
          try {
            await iterator.return?.();
          } catch {
            /* ignore */
          }
          return 'stale';
        }
      }
    }
    if (typeof response.arrayBuffer === 'function') {
      const ab = await withTimeout(response.arrayBuffer(), this.idleTimeoutMs, () => controller.abort());
      const buf = Buffer.from(ab);
      if (buf.length > 0) {
        const keepGoing = await onChunk(buf);
        if (!keepGoing) return 'stale';
      }
      return 'done';
    }
    if (typeof response.text === 'function') {
      const text = await withTimeout(response.text(), this.idleTimeoutMs, () => controller.abort());
      const buf = Buffer.from(text, 'utf8');
      if (buf.length > 0) {
        const keepGoing = await onChunk(buf);
        if (!keepGoing) return 'stale';
      }
      return 'done';
    }
    return 'done';
  }

  // ── install ───────────────────────────────────────────────────────────────

  private assetKeyOf(asset: UpdateAssetInfo | null): string {
    if (!asset) return '';
    return [
      asset.kind,
      asset.fileName,
      asset.url,
      asset.sizeBytes === null ? '' : String(asset.sizeBytes),
      asset.sha256 ?? '',
    ].join('|');
  }

  private isInstallAttemptCurrent(
    token: number,
    snapshot: { feedEpoch: number; assetKey: string; path: string },
  ): boolean {
    if (this.disposed || this.installEpoch !== token || this.feedEpoch !== snapshot.feedEpoch) return false;
    if (this.activeInstall?.token !== token) return false;
    if (this.status.state !== 'downloaded') return false;
    if (this.status.downloadedPath !== snapshot.path) return false;
    return this.assetKeyOf(this.status.asset) === snapshot.assetKey;
  }

  private applyInstallStatusError(message: string, clearDownloadedPath: boolean): void {
    this.status = {
      ...this.status,
      state: 'error',
      error: message,
      canInstall: false,
      ...(clearDownloadedPath ? { downloadedPath: null, download: null } : {}),
    };
    this.emitStatus();
    this.logger?.warn(message);
  }

  private async runInstall(): Promise<ModActionResult> {
    const installKind = this.resolveInstallKind();
    if (installKind === 'dev') {
      return { ok: false, error: UPDATE_ERRORS.devInstall };
    }
    if (this.disposed) return { ok: false, error: 'Update was cancelled' };
    if (this.status.state !== 'downloaded') {
      return { ok: false, error: 'No downloaded update' };
    }
    const asset = this.status.asset ? { ...this.status.asset } : null;
    const downloadedPath = this.status.downloadedPath;
    if (!asset || !downloadedPath) {
      return { ok: false, error: 'No downloaded update' };
    }
    if (asset.kind !== installKind) {
      return {
        ok: false,
        error:
          asset.kind === 'installer' && installKind === 'portable'
            ? 'Installer must be run manually on the portable build'
            : 'This update cannot be installed automatically',
      };
    }

    // Capture an attempt epoch + snapshot. Every await (hash, spawn-readiness) re-validates this
    // before spawning or mutating status, so a concurrent check/feed change/dispose cannot make a
    // stale install overwrite state or launch an old file.
    const token = ++this.installEpoch;
    const snapshot = {
      feedEpoch: this.feedEpoch,
      assetKey: this.assetKeyOf(asset),
      path: downloadedPath,
    };
    this.activeInstall = { token, ...snapshot };
    const installAbort = new AbortController();
    this.installAbort = installAbort;
    const cancelled = (): ModActionResult => ({ ok: false, error: 'Update was cancelled' });
    const isCurrent = (): boolean => this.isInstallAttemptCurrent(token, snapshot);

    try {
      if (!isCurrent()) return cancelled();
      if (hasControlChars(downloadedPath)) {
        const message = 'Could not start the update installer: invalid path';
        if (!isCurrent()) return cancelled();
        this.applyInstallStatusError(message, false);
        return { ok: false, error: message };
      }
      if (!existsSync(downloadedPath)) {
        if (!isCurrent()) return cancelled();
        this.applyInstallStatusError('Downloaded update is missing', true);
        return { ok: false, error: 'Downloaded update is missing' };
      }

      let actualSha: string;
      try {
        const stat = statSync(downloadedPath);
        if (!stat.isFile()) throw new Error('not a file');
        const hashFn = this.options.sha256File ?? this.options.hashFileFn ?? sha256File;
        const hashPromise = Promise.resolve().then(() => hashFn(downloadedPath, installAbort.signal));
        actualSha = await raceAbort(hashPromise, installAbort.signal);
      } catch {
        if (installAbort.signal.aborted || !isCurrent()) return cancelled();
        this.applyInstallStatusError(UPDATE_ERRORS.downloadFailed, true);
        return { ok: false, error: UPDATE_ERRORS.downloadFailed };
      }
      if (!isCurrent()) return cancelled();

      const expected = (asset.sha256 ?? '').toLowerCase();
      if (!expected || actualSha.toLowerCase() !== expected) {
        if (!isCurrent()) return cancelled();
        safeUnlink(downloadedPath);
        this.applyInstallStatusError(UPDATE_ERRORS.checksumMismatch, true);
        return { ok: false, error: UPDATE_ERRORS.checksumMismatch };
      }
      if (!isCurrent()) return cancelled();

      // Integrity is enforced by SHA-256 over the downloaded path. Residual risk (accepted,
      // documented): a same-privilege local process could swap the file between this verification
      // and process creation (TOCTOU); it cannot gain privileges beyond the current user, and only
      // sanitized filenames inside our per-user updates directory are executed here.
      let quitDelay = this.installerQuitDelayMs;
      let launch: { ok: boolean; error?: string; kill?: () => void };
      if (asset.kind === 'installer') {
        quitDelay = this.installerQuitDelayMs;
        launch = await this.launchDetached(
          downloadedPath,
          [],
          {
            cwd: dirname(downloadedPath),
            detached: true,
            stdio: 'ignore',
          },
          installAbort.signal,
        );
      } else {
        quitDelay = this.portableQuitDelayMs;
        const helper = buildPortableRelaunchCommand(downloadedPath, this.env);
        launch = await this.launchDetached(
          helper.command,
          helper.args,
          {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
            env: helper.env,
            windowsVerbatimArguments: helper.windowsVerbatimArguments,
          },
          installAbort.signal,
        );
      }
      if (!isCurrent()) {
        // Cancelled/superseded while waiting for the spawn event: do not touch status or quit;
        // best-effort terminate anything we just spawned.
        if (launch.ok) {
          try {
            launch.kill?.();
          } catch {
            /* ignore */
          }
        }
        return cancelled();
      }
      if (!launch.ok) {
        const message = `Could not start the update installer: ${sanitizeErrorText(launch.error ?? 'unknown error')}`;
        this.applyInstallStatusError(message, false);
        return { ok: false, error: message };
      }

      this.activeInstall = null;
      this.installingPath = downloadedPath;
      this.status = {
        ...this.status,
        state: 'installing',
        error: null,
        canInstall: false,
        installKind,
      };
      this.recomputeStatus();
      this.emitStatus();
      this.logger?.info(`Update installer launched (${asset.kind}); quitting in ${quitDelay} ms`);

      if (this.quitTimer) {
        clearTimeout(this.quitTimer);
        this.quitTimer = null;
      }
      this.quitGen += 1;
      const quitGeneration = this.quitGen;
      const fireQuit = (): void => {
        if (quitGeneration !== this.quitGen || this.disposed) return;
        this.quitTimer = null;
        try {
          this.quitFn();
        } catch (err) {
          this.logger?.warn('Failed to quit for update installation', sanitizeErrorText(err));
        }
      };
      if (typeof this.options.sleep === 'function') {
        const sleepFn = this.options.sleep;
        void Promise.resolve()
          .then(() => sleepFn(quitDelay))
          .then(fireQuit)
          .catch((err) => {
            this.logger?.warn('Update install quit scheduling failed', sanitizeErrorText(err));
          });
      } else {
        const timer = setTimeout(fireQuit, quitDelay);
        timer.unref?.();
        this.quitTimer = timer;
      }
      return { ok: true };
    } finally {
      if (this.installAbort === installAbort) this.installAbort = null;
      if (this.activeInstall?.token === token) this.activeInstall = null;
    }
  }

  /**
   * Spawn a detached child and wait for its `spawn` or `error` event (plus a short timeout) before
   * the caller mutates state/schedules quit. Real `child_process.spawn` reports ENOENT/EACCES
   * asynchronously via `error`; synchronous throws are returned as failures too.
   */
  private launchDetached(
    command: string,
    args: string[],
    options: UpdateSpawnOptions,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; error?: string; kill?: () => void }> {
    let child: {
      once?: (event: string, listener: (...args: unknown[]) => void) => unknown;
      on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
      removeListener?: (event: string, listener: (...args: unknown[]) => void) => unknown;
      unref?: () => void;
      kill?: (signal?: unknown) => unknown;
    } | null | undefined;
    try {
      child = this.spawnFn(command, args, options) as typeof child;
    } catch (err) {
      return Promise.resolve({ ok: false, error: sanitizeErrorText(err) });
    }
    const unref = (): void => {
      try {
        child?.unref?.();
      } catch {
        /* ignore */
      }
    };
    const kill = (): void => {
      try {
        child?.kill?.();
      } catch {
        /* ignore */
      }
    };
    const hasEvents = !!child && (typeof child.once === 'function' || typeof child.on === 'function');
    if (!hasEvents) {
      if (signal?.aborted) {
        kill();
        return Promise.resolve({ ok: false, error: 'cancelled', kill });
      }
      unref();
      return Promise.resolve({ ok: true, kill });
    }
    return new Promise((resolve) => {
      let settled = false;
      let timer: NodeJS.Timeout | null = null;
      const onAbort = (): void => {
        kill();
        finish({ ok: false, error: 'cancelled' });
      };
      const attachOn = (event: string, listener: (...args: unknown[]) => void): void => {
        if (!child) return;
        if (typeof child.once === 'function') child.once(event, listener);
        else child.on?.(event, listener);
      };
      const cleanup = (): void => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        try {
          signal?.removeEventListener('abort', onAbort);
        } catch {
          /* ignore */
        }
        try {
          child?.removeListener?.('spawn', onSpawn as (...args: unknown[]) => void);
          child?.removeListener?.('error', onError as (...args: unknown[]) => void);
        } catch {
          /* ignore */
        }
      };
      const finish = (result: { ok: boolean; error?: string }): void => {
        if (settled) return;
        settled = true;
        cleanup();
        if (result.ok) {
          unref();
          // Keep a passive error listener so later child errors are logged, not unhandled.
          try {
            child?.on?.('error', (err: unknown) => {
              this.logger?.warn('Update installer process error', sanitizeErrorText(err));
            });
          } catch {
            /* ignore */
          }
        } else {
          try {
            child?.on?.('error', () => undefined);
          } catch {
            /* ignore */
          }
          if (result.error !== 'cancelled') {
            this.logger?.warn('Update installer spawn failed', result.error ?? 'unknown error');
          }
        }
        resolve({ ...result, kill });
      };
      const onSpawn = (): void => finish({ ok: true });
      const onError = (err: unknown): void => finish({ ok: false, error: sanitizeErrorText(err) });
      if (signal?.aborted) {
        onAbort();
        return;
      }
      try {
        attachOn('spawn', onSpawn);
        attachOn('error', onError);
        signal?.addEventListener('abort', onAbort, { once: true });
      } catch (err) {
        finish({ ok: false, error: sanitizeErrorText(err) });
        return;
      }
      timer = setTimeout(() => {
        // A child may still emit `spawn` after the readiness timeout: terminate and unref it
        // best-effort, and keep the one-shot listeners detached/no-op so it cannot mutate state.
        kill();
        unref();
        finish({ ok: false, error: 'spawn timeout' });
      }, this.spawnTimeoutMs);
      timer.unref?.();
    });
  }
}

export default UpdateService;
