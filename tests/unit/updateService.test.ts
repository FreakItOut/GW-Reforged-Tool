import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppConfig, UpdateConfig, UpdateStatus } from '@shared/contracts';
import { createDefaultConfig } from '../../src/main/services/configValidation';
import {
  DEFAULT_UPDATE_CONFIG,
  PORTABLE_RELAUNCH_SLEEP_MS,
  PORTABLE_RELAUNCH_SCRIPT,
  UpdateService,
  buildPortableRelaunchCommand,
  encodePowerShellCommand,
  isAllowedDownloadUrl,
  isNewerVersion,
  parseSemver,
  resolvePowerShellExecutable,
  sanitizeUpdateFileName,
  selectUpdateAsset,
  type UpdateFetchFn,
  type UpdateFetchResponse,
  type UpdateRuntimeInfo,
  type UpdateServiceOptions,
  type UpdateSpawnFn,
  type UpdateSpawnOptions,
} from '../../src/main/services/updateService';
import { captureEmit, fakeLogger, makeTempDir, removeTempDir } from './helpers';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, timeoutMs = 3000, label = 'condition'): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await sleep(5);
  }
}

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (err: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// ─────────────────────────────────────────────────────────────────────────────
// Local HTTP test server + fetch mocks
// ─────────────────────────────────────────────────────────────────────────────

type RouteHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => void;

class LocalServer {
  readonly requests: Array<{ path: string; headers: IncomingMessage['headers'] }> = [];
  base = '';
  private readonly routes = new Map<string, RouteHandler>();
  private readonly server: Server;

  constructor() {
    this.server = createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      this.requests.push({ path: u.pathname, headers: req.headers });
      const route = this.routes.get(u.pathname);
      if (!route) {
        res.statusCode = 404;
        res.end('not found');
        return;
      }
      route(req, res, u);
    });
  }

  async start(): Promise<this> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => resolve());
    });
    const port = (this.server.address() as AddressInfo).port;
    this.base = `http://127.0.0.1:${port}`;
    return this;
  }

  route(path: string, handler: RouteHandler): this {
    this.routes.set(path, handler);
    return this;
  }

  json(path: string, data: unknown, status = 200): this {
    return this.route(path, (_req, res) => {
      res.statusCode = status;
      res.setHeader('content-type', 'application/json');
      res.end(typeof data === 'string' ? data : JSON.stringify(data));
    });
  }

  bytes(
    path: string,
    data: Buffer,
    opts: { delayMs?: number; chunkSize?: number; status?: number } = {},
  ): this {
    return this.route(path, (_req, res) => {
      const status = opts.status ?? 200;
      if (status !== 200) {
        res.statusCode = status;
        res.end('error');
        return;
      }
      res.statusCode = 200;
      res.setHeader('content-length', String(data.length));
      res.setHeader('content-type', 'application/octet-stream');
      if (!opts.delayMs) {
        res.end(data);
        return;
      }
      const chunkSize = Math.max(1, Math.min(opts.chunkSize ?? data.length, data.length));
      let offset = 0;
      const write = (): void => {
        if (res.destroyed) return;
        if (offset >= data.length) {
          res.end();
          return;
        }
        res.write(data.subarray(offset, offset + chunkSize));
        offset += chunkSize;
        setTimeout(write, opts.delayMs);
      };
      write();
    });
  }

  count(path: string): number {
    return this.requests.filter((r) => r.path === path).length;
  }

  async close(): Promise<void> {
    try {
      (this.server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
    } catch {
      /* ignore */
    }
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

function jsonRes(data: unknown, status = 200): UpdateFetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => data,
  };
}

type MockInit = { headers?: Record<string, string>; signal?: AbortSignal; redirect?: 'manual' | 'follow' | 'error' };
type MockHandler = (url: string, init?: MockInit) => UpdateFetchResponse | Promise<UpdateFetchResponse>;

function mockFetch(handlers: Record<string, MockHandler>): {
  fetchFn: UpdateFetchFn;
  calls: Array<{ url: string; headers?: Record<string, string>; redirect?: string }>;
} {
  const calls: Array<{ url: string; headers?: Record<string, string>; redirect?: string }> = [];
  const fetchFn: UpdateFetchFn = async (url, init) => {
    calls.push({ url, headers: init?.headers, redirect: init?.redirect });
    const handler = handlers[url];
    if (!handler) return jsonRes({ message: 'Not Found' }, 404);
    return handler(url, init);
  };
  return { fetchFn, calls };
}

function redirectRes(location: string | null, status = 302): UpdateFetchResponse {
  const headers: Record<string, string> = {};
  if (location !== null) headers.location = location;
  return { ok: false, status, headers, body: null };
}

function binaryRes(data: Buffer, status = 200, headers: Record<string, string> = {}): UpdateFetchResponse {
  const lowerHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lowerHeaders[k.toLowerCase()] = v;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => lowerHeaders[name.toLowerCase()] ?? null },
    body: null,
    arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer,
  };
}

/** Fake child for spawn tests: emits `spawn` on the next microtask unless told otherwise. */
function fakeChild(event: 'spawn' | 'error' | 'manual' = 'spawn', error?: Error) {
  const child = new EventEmitter() as EventEmitter & {
    unref: () => void;
    kill: () => void;
    killCalls: number;
    unrefCalled: number;
  };
  child.killCalls = 0;
  child.unrefCalled = 0;
  child.unref = () => {
    child.unrefCalled += 1;
  };
  child.kill = () => {
    child.killCalls += 1;
  };
  if (event === 'spawn') queueMicrotask(() => child.emit('spawn'));
  if (event === 'error') queueMicrotask(() => child.emit('error', error ?? Object.assign(new Error('spawn EACCES'), { code: 'EACCES' })));
  return child;
}

function manifest(parts: {
  version?: string;
  notes?: string | null;
  publishedAt?: string | null;
  installer?: unknown;
  portable?: unknown;
}): Record<string, unknown> {
  const assets: Record<string, unknown> = {};
  if (parts.installer !== undefined) assets.installer = parts.installer;
  if (parts.portable !== undefined) assets.portable = parts.portable;
  return {
    version: parts.version ?? '1.2.0',
    notes: parts.notes === undefined ? 'Release notes' : parts.notes,
    publishedAt: parts.publishedAt === undefined ? '2026-12-25T10:00:00.000Z' : parts.publishedAt,
    assets,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Harness
// ─────────────────────────────────────────────────────────────────────────────

interface HarnessOptions {
  config?: Partial<UpdateConfig>;
  runtime?: Partial<Omit<UpdateRuntimeInfo, 'userDataPath'>>;
  appVersion?: string;
  fetchFn?: UpdateFetchFn;
  spawnFn?: UpdateSpawnFn;
  serviceOptions?: Partial<UpdateServiceOptions>;
  clock?: string;
  dirPrefix?: string;
}

interface SpawnCall {
  command: string;
  args: string[];
  options: UpdateSpawnOptions;
}

const cleanups: Array<() => Promise<void> | void> = [];
const services: UpdateService[] = [];

afterEach(async () => {
  for (const service of services.splice(0)) {
    try {
      service.dispose();
    } catch {
      /* ignore */
    }
  }
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      await fn();
    } catch {
      /* ignore */
    }
  }
});

function createHarness(options: HarnessOptions = {}) {
  const dir = makeTempDir(options.dirPrefix ?? 'gwrt-update-');
  cleanups.push(() => removeTempDir(dir));

  const config: AppConfig = createDefaultConfig();
  config.update = { ...DEFAULT_UPDATE_CONFIG, ...(options.config ?? {}) };
  const setUpdate = (patch: Partial<UpdateConfig>): void => {
    config.update = { ...config.update, ...patch };
  };
  const { events, emit } = captureEmit();
  const log = fakeLogger();
  const spawnCalls: SpawnCall[] = [];
  let quitCount = 0;
  const fetchCalls: Array<{ url: string; headers?: Record<string, string> }> = [];

  const baseFetch: UpdateFetchFn = async (input, init) => {
    fetchCalls.push({ url: input, headers: init?.headers });
    if (options.fetchFn) return options.fetchFn(input, init);
    // Retry transient loopback connect errors once (Windows CI can be noisy).
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return (await globalThis.fetch(input, init as RequestInit)) as unknown as UpdateFetchResponse;
      } catch (err) {
        lastErr = err;
        const name = (err as { name?: string } | null)?.name ?? '';
        if (init?.signal?.aborted || name === 'AbortError') throw err;
        await sleep(15 * (attempt + 1));
      }
    }
    throw lastErr;
  };

  const spawnFn: UpdateSpawnFn =
    options.spawnFn ??
    ((command, args, spawnOptions) => {
      spawnCalls.push({ command, args: [...args], options: spawnOptions });
      return fakeChild('spawn');
    });

  const service = new UpdateService({
    getConfig: () => config,
    getAppVersion: () => options.appVersion ?? '1.0.0',
    runtime: {
      isPackaged: false,
      portableDir: null,
      userDataPath: dir,
      platform: 'win32',
      ...(options.runtime ?? {}),
    },
    fetchFn: baseFetch,
    spawnFn,
    quitFn: () => {
      quitCount += 1;
    },
    emit,
    logger: log,
    now: () => new Date(options.clock ?? '2026-12-25T12:00:00.000Z'),
    ...(options.serviceOptions ?? {}),
  });
  services.push(service);

  return {
    service,
    dir,
    config,
    setUpdate,
    events,
    log,
    spawnCalls,
    fetchCalls,
    getQuitCount: () => quitCount,
    updatesDir: join(dir, 'updates'),
    statusEvents: (): UpdateStatus[] =>
      events.filter((e) => e.event === 'update:status').map((e) => e.payload as UpdateStatus),
  };
}

async function startServer(): Promise<LocalServer> {
  const server = await new LocalServer().start();
  cleanups.push(() => server.close());
  return server;
}

/** Serve a manifest on `/latest.json` plus the bytes of an asset at `/files/<fileName>`. */
async function serveUpdate(parts: {
  version?: string;
  assetKind?: 'installer' | 'portable';
  fileName?: string;
  data?: Buffer;
  shaOverride?: string;
  sizeOverride?: number | null;
} = {}): Promise<{ server: LocalServer; data: Buffer; fileName: string; assetPath: string }> {
  const server = await startServer();
  const data = parts.data ?? Buffer.from('fake update binary payload');
  const kind = parts.assetKind ?? 'installer';
  const fileName = parts.fileName ?? `GW-Reforged-Tool-1.2.0-${kind === 'installer' ? 'x64' : 'portable'}.exe`;
  const assetPath = `/files/${fileName}`;
  server.bytes(assetPath, data);
  server.json('/latest.json', {
    version: parts.version ?? '1.2.0',
    notes: 'Changes in 1.2.0',
    publishedAt: '2026-12-25T10:00:00.000Z',
    assets: {
      [kind]: {
        url: assetPath,
        sizeBytes: parts.sizeOverride === undefined ? data.length : parts.sizeOverride,
        sha256: parts.shaOverride ?? sha256(data),
      },
    },
  });
  return { server, data, fileName, assetPath };
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure helpers
// ─────────────────────────────────────────────────────────────────────────────

describe('update helpers', () => {
  it('parses and compares semver-ish versions (suffix ignored)', () => {
    expect(parseSemver('1.2.3')).toEqual([1, 2, 3]);
    expect(parseSemver('v1.2.3')).toEqual([1, 2, 3]);
    expect(parseSemver(' 2.10.0-beta.1 ')).toEqual([2, 10, 0]);
    expect(parseSemver('1.2')).toBeNull();
    expect(parseSemver('nope')).toBeNull();
    expect(parseSemver(null)).toBeNull();
    expect(isNewerVersion('1.2.0', '1.1.9')).toBe(true);
    expect(isNewerVersion('v1.1.0', '1.1.0')).toBe(false);
    expect(isNewerVersion('1.0.9', '1.1.0')).toBe(false);
    expect(isNewerVersion('bad', '1.0.0')).toBeNull();
  });

  it('sanitizes download file names (basename only, unsafe chars, fallback)', () => {
    expect(sanitizeUpdateFileName('GW-Reforged-Tool-1.2.0-x64.exe', '1.2.0', 'installer')).toBe(
      'GW-Reforged-Tool-1.2.0-x64.exe',
    );
    expect(sanitizeUpdateFileName('..\\..\\evil.exe', '1.2.0', 'installer')).toBe('evil.exe');
    expect(sanitizeUpdateFileName('../../evil.exe', '1.2.0', 'installer')).toBe('evil.exe');
    expect(sanitizeUpdateFileName('bad:name?".exe', '1.2.0', 'installer')).toBe('bad_name_.exe');
    expect(sanitizeUpdateFileName('a\u0000b\nc.exe', '1.2.0', 'installer')).toBe('a_b_c.exe');
    expect(sanitizeUpdateFileName('', '1.2.0', 'portable')).toBe('update-1.2.0-portable.exe');
    expect(sanitizeUpdateFileName('...', '1.2.0', 'installer')).toBe('update-1.2.0-installer.exe');
    expect(sanitizeUpdateFileName(null, 'v1.2.3', 'installer')).toBe('update-v1.2.3-installer.exe');
    expect(sanitizeUpdateFileName(`${'x'.repeat(200)}.exe`, '1.2.0', 'installer').length).toBeLessThanOrEqual(120);
    // Reserved Windows device names (even with an extension) fall back to the safe name.
    for (const bad of [
      'NUL',
      'nul',
      'CON',
      'CON.txt',
      'con.exe',
      'PRN',
      'AUX.log',
      'COM1',
      'COM1.exe',
      'com9.txt',
      'LPT1',
      'LPT9',
      'lpt9.portable.exe',
      'NUL.txt.exe',
    ]) {
      expect(sanitizeUpdateFileName(bad, '1.2.0', 'installer'), bad).toBe('update-1.2.0-installer.exe');
    }
    // Normal lookalikes are unaffected (prefix/other digits are not reserved devices).
    expect(sanitizeUpdateFileName('console.exe', '1.2.0', 'installer')).toBe('console.exe');
    expect(sanitizeUpdateFileName('nulify.exe', '1.2.0', 'installer')).toBe('nulify.exe');
    expect(sanitizeUpdateFileName('COM0.exe', '1.2.0', 'installer')).toBe('COM0.exe');
    expect(sanitizeUpdateFileName('LPT10.exe', '1.2.0', 'installer')).toBe('LPT10.exe');
    expect(sanitizeUpdateFileName('GW-Reforged-Tool-1.2.0-x64.exe', '1.2.0', 'installer')).toBe(
      'GW-Reforged-Tool-1.2.0-x64.exe',
    );
  });

  it('builds a no-shell portable relaunch helper that passes the target only via env', () => {
    const target = 'C:\\Users\\Some User\\AppData\\Local\\GW [Tool] & %x%\\updates\\app.exe';
    const env = { ...process.env, GW_TEST_INHERITED: 'yes', SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' };
    const helper = buildPortableRelaunchCommand(target, env);
    expect(helper.command.toLowerCase()).toMatch(/cmd(\.exe)?$/);
    expect(helper.windowsVerbatimArguments).toBe(true);
    expect(helper.args.slice(0, 6)).toEqual(['/d', '/s', '/c', 'start', '""', '/b']);
    expect(helper.args[6]).toBe(`"${resolvePowerShellExecutable(env)}"`);
    expect(helper.args[6]).toContain('powershell');
    expect(helper.args[7]).toBe('-NoProfile');
    expect(helper.args[8]).toBe('-NonInteractive');
    expect(helper.args[9]).toBe('-WindowStyle');
    expect(helper.args[10]).toBe('Hidden');
    expect(helper.args[11]).toBe('-EncodedCommand');
    expect(helper.args).toHaveLength(13);
    const decoded = Buffer.from(helper.args[12] ?? '', 'base64').toString('utf16le');
    expect(decoded).toBe(PORTABLE_RELAUNCH_SCRIPT);
    expect(decoded).toContain(`Start-Sleep -Milliseconds ${PORTABLE_RELAUNCH_SLEEP_MS}`);
    expect(decoded).toContain('New-Object System.Diagnostics.ProcessStartInfo');
    expect(decoded).toContain('$psi.FileName = $target');
    expect(decoded).toContain('$psi.WorkingDirectory = Split-Path -Parent $target');
    expect(decoded).toContain('$psi.UseShellExecute = $true');
    expect(decoded).toContain('[void][System.Diagnostics.Process]::Start($psi)');
    expect(decoded).not.toContain('Start-Process -FilePath');
    expect(decoded).toContain('$env:GW_UPDATE_TARGET');
    expect(decoded).not.toContain('Some User');
    expect(decoded).not.toContain('GW Tool');
    expect(decoded).not.toContain('[Tool]');
    expect(decoded).not.toContain('&');
    expect(decoded).not.toContain('%x%');
    // No argv token contains the target path or its metacharacters (only the env carries it).
    const argvText = helper.args.join(' ');
    expect(argvText).not.toContain('Some User');
    expect(argvText).not.toContain('GW Tool');
    expect(argvText).not.toContain('[Tool]');
    expect(argvText).not.toContain('&');
    expect(argvText).not.toContain('%x%');
    expect(helper.env.GW_UPDATE_TARGET).toBe(target);
    expect(helper.env.GW_TEST_INHERITED).toBe('yes');
    expect(helper.env.PATH ?? helper.env.Path).toBeTruthy();
    expect(encodePowerShellCommand("x = 'ok'")).toBe(Buffer.from("x = 'ok'", 'utf16le').toString('base64'));
  });

  it('requires HTTPS except loopback HTTP for downloads', () => {
    expect(isAllowedDownloadUrl('https://example.com/app.exe')).toBe(true);
    expect(isAllowedDownloadUrl('http://localhost:8080/app.exe')).toBe(true);
    expect(isAllowedDownloadUrl('http://127.0.0.1:8080/app.exe')).toBe(true);
    expect(isAllowedDownloadUrl('http://example.com/app.exe')).toBe(false);
    expect(isAllowedDownloadUrl('file:///C:/app.exe')).toBe(false);
    expect(isAllowedDownloadUrl('not a url')).toBe(false);
  });

  it('selects assets per runtime kind and marks installability', () => {
    const installer = { kind: 'installer' as const, fileName: 'a-x64.exe', url: 'https://e/a.exe', sizeBytes: 1, sha256: 'a'.repeat(64) };
    const portable = { kind: 'portable' as const, fileName: 'a-portable.exe', url: 'https://e/b.exe', sizeBytes: 1, sha256: 'b'.repeat(64) };
    expect(selectUpdateAsset('installer', { installer, portable })).toMatchObject({ asset: { kind: 'installer' }, installable: true });
    expect(selectUpdateAsset('portable', { installer, portable })).toMatchObject({ asset: { kind: 'portable' }, installable: true });
    expect(selectUpdateAsset('portable', { installer })).toMatchObject({ asset: { kind: 'installer' }, installable: false });
    expect(selectUpdateAsset('installer', { portable })).toMatchObject({ asset: { kind: 'portable' }, installable: false });
    expect(selectUpdateAsset('dev', { installer, portable })).toMatchObject({ asset: { kind: 'installer' }, installable: false });
    expect(selectUpdateAsset('dev', { portable })).toMatchObject({ asset: { kind: 'portable' }, installable: false });
    expect(selectUpdateAsset('installer', {})).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Initial status & runtime kind
// ─────────────────────────────────────────────────────────────────────────────

describe('UpdateService initial status and runtime kind', () => {
  it('starts idle in dev mode with the current version and defaults', () => {
    const h = createHarness();
    const s = h.service.getStatus();
    expect(s).toEqual({
      state: 'idle',
      currentVersion: '1.0.0',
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
      installKind: 'dev',
      installOnQuit: false,
    });
  });

  it('derives installKind from injected runtime info and PORTABLE_EXECUTABLE_DIR', () => {
    expect(createHarness({ runtime: { isPackaged: true } }).service.getStatus().installKind).toBe('installer');
    expect(
      createHarness({ runtime: { isPackaged: true, portableDir: 'C:\\Portable' } }).service.getStatus().installKind,
    ).toBe('portable');
    const prev = process.env.PORTABLE_EXECUTABLE_DIR;
    process.env.PORTABLE_EXECUTABLE_DIR = 'C:\\PortableEnv';
    try {
      expect(createHarness({ runtime: { isPackaged: true } }).service.getStatus().installKind).toBe('portable');
    } finally {
      if (prev === undefined) delete process.env.PORTABLE_EXECUTABLE_DIR;
      else process.env.PORTABLE_EXECUTABLE_DIR = prev;
    }
  });

  it('returns defensive copies from getStatus', () => {
    const h = createHarness();
    const a = h.service.getStatus();
    a.notes = 'mutated';
    a.latestVersion = '9.9.9';
    expect(h.service.getStatus().notes).toBeNull();
    expect(h.service.getStatus().latestVersion).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Custom manifest feed
// ─────────────────────────────────────────────────────────────────────────────

describe('UpdateService custom manifest check', () => {
  it('reports an available update and resolves relative asset URLs', async () => {
    const server = await startServer();
    server.json('/latest.json', manifest({
      version: '1.2.0',
      notes: 'Big update',
      publishedAt: '2026-12-24T09:30:00.000Z',
      installer: {
        url: '/files/GW-Reforged-Tool-1.2.0-x64.exe',
        sizeBytes: 123456,
        sha256: 'ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789',
      },
    }));
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true },
    });

    const status = await h.service.check();
    expect(status.state).toBe('available');
    expect(status.currentVersion).toBe('1.0.0');
    expect(status.latestVersion).toBe('1.2.0');
    expect(status.notes).toBe('Big update');
    expect(status.publishedAt).toBe('2026-12-24T09:30:00.000Z');
    expect(status.source).toBe('custom');
    expect(status.lastCheckedAt).toBe('2026-12-25T12:00:00.000Z');
    expect(status.error).toBeNull();
    expect(status.canInstall).toBe(false);
    expect(status.installKind).toBe('installer');
    expect(status.download).toBeNull();
    expect(status.downloadedPath).toBeNull();
    expect(status.asset).toEqual({
      kind: 'installer',
      fileName: 'GW-Reforged-Tool-1.2.0-x64.exe',
      url: `${server.base}/files/GW-Reforged-Tool-1.2.0-x64.exe`,
      sizeBytes: 123456,
      sha256: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
    });

    const req = server.requests.find((r) => r.path === '/latest.json');
    expect(req?.headers.accept).toBe('application/json');
    expect(req?.headers['user-agent']).toBe('GW-Reforged-Tool/1.0.0');
    expect(h.statusEvents().map((s) => s.state)).toEqual(['checking', 'available']);
  });

  it('reports up_to_date when the latest version is not newer', async () => {
    const server = await startServer();
    server.json('/latest.json', manifest({ version: 'v1.0.0' }));
    const h = createHarness({ config: { feedUrl: `${server.base}/latest.json` } });
    const status = await h.service.check();
    expect(status.state).toBe('up_to_date');
    expect(status.latestVersion).toBe('1.0.0');
    expect(status.asset).toBeNull();
    expect(status.canInstall).toBe(false);
    expect(status.error).toBeNull();
    expect(status.source).toBe('custom');
  });

  it('reports invalid_version for non-semver manifest versions', async () => {
    const server = await startServer();
    server.json('/latest.json', manifest({ version: 'banana' }));
    const h = createHarness({ config: { feedUrl: `${server.base}/latest.json` } });
    const status = await h.service.check();
    expect(status.state).toBe('error');
    expect(status.error).toBe('invalid_version');
    expect(status.latestVersion).toBeNull();
    expect(status.asset).toBeNull();
  });

  it('reports no_checksum when no asset carries a valid sha256', async () => {
    const server = await startServer();
    server.json('/latest.json', manifest({
      version: '1.2.0',
      installer: { url: '/files/app.exe', sha256: 'not-a-hash' },
      portable: { url: '/files/app-portable.exe', sha256: null },
    }));
    const h = createHarness({ config: { feedUrl: `${server.base}/latest.json` } });
    const status = await h.service.check();
    expect(status.state).toBe('error');
    expect(status.error).toBe('no_checksum');
    expect(status.latestVersion).toBe('1.2.0');
    expect(status.asset).toBeNull();
  });

  it('reports http 404 for a missing manifest', async () => {
    const server = await startServer();
    const h = createHarness({ config: { feedUrl: `${server.base}/missing.json` } });
    const status = await h.service.check();
    expect(status.state).toBe('error');
    expect(status.error).toBe('http 404');
    expect(status.lastCheckedAt).toBe('2026-12-25T12:00:00.000Z');
  });

  it('reports invalid_feed for malformed JSON and network errors without leaking secrets', async () => {
    const server = await startServer();
    server.json('/bad.json', 'not-json{');
    const h = createHarness({ config: { feedUrl: `${server.base}/bad.json` } });
    expect((await h.service.check()).error).toBe('invalid_feed');

    const secretFetch: UpdateFetchFn = async () => {
      throw new Error('connect failed https://user:topsecret@example.com/x?token=supersecret');
    };
    const h2 = createHarness({
      config: { feedUrl: 'https://example.com/latest.json?token=supersecret' },
      fetchFn: secretFetch,
    });
    const status = await h2.service.check();
    expect(status.state).toBe('error');
    expect(status.error?.startsWith('network: ')).toBe(true);
    expect(status.error).not.toContain('topsecret');
    expect(status.error).not.toContain('supersecret');
    for (const line of h2.log.all) expect(line).not.toContain('supersecret');
    expect(JSON.stringify(h2.service.getStatus())).not.toContain('supersecret');
  });

  it('times out hanging feed requests', async () => {
    const hangingFetch: UpdateFetchFn = () => new Promise<UpdateFetchResponse>(() => undefined);
    const h = createHarness({
      config: { feedUrl: 'https://example.com/latest.json' },
      fetchFn: hangingFetch,
      serviceOptions: { fetchTimeoutMs: 25 },
    });
    const status = await h.service.check();
    expect(status.state).toBe('error');
    expect(status.error).toBe('network: timeout');
  });

  it('single-flights concurrent checks', async () => {
    const server = await startServer();
    server.json('/latest.json', manifest({ version: '1.2.0', installer: { url: '/a.exe', sha256: 'a'.repeat(64) } }));
    const h = createHarness({ config: { feedUrl: `${server.base}/latest.json` } });
    const p1 = h.service.check();
    const p2 = h.service.check();
    expect(p1).toBe(p2);
    await p1;
    expect(server.count('/latest.json')).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// GitHub Releases feed
// ─────────────────────────────────────────────────────────────────────────────

describe('UpdateService GitHub Releases feed', () => {
  const apiUrl = 'https://api.github.com/repos/FreakItOut/GW-Reforged-Tool/releases/latest';

  function release(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      tag_name: 'v1.2.0',
      body: 'GitHub release notes',
      published_at: '2026-12-24T12:00:00.000Z',
      assets: [
        {
          name: 'GW-Reforged-Tool-1.2.0-x64.exe',
          browser_download_url: 'https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.2.0/GW-Reforged-Tool-1.2.0-x64.exe',
          size: 222,
          digest: `sha256:${'1'.repeat(64)}`,
        },
        {
          name: 'GW-Reforged-Tool-1.2.0-x64.exe.blockmap',
          browser_download_url: 'https://github.com/x/blockmap',
          size: 5,
          digest: `sha256:${'2'.repeat(64)}`,
        },
        {
          name: 'GW-Reforged-Tool-1.2.0-portable.exe',
          browser_download_url: 'https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.2.0/GW-Reforged-Tool-1.2.0-portable.exe',
          size: 111,
          digest: `sha256:${'3'.repeat(64)}`,
        },
        { name: 'notes.txt', browser_download_url: 'https://github.com/x/notes.txt', size: 3 },
      ],
      ...overrides,
    };
  }

  it('maps release assets and chooses by runtime kind', async () => {
    const mock = mockFetch({ [apiUrl]: () => jsonRes(release()) });

    const installerHarness = createHarness({ runtime: { isPackaged: true }, fetchFn: mock.fetchFn });
    const installerStatus = await installerHarness.service.check();
    expect(installerStatus.state).toBe('available');
    expect(installerStatus.source).toBe('github');
    expect(installerStatus.latestVersion).toBe('1.2.0');
    expect(installerStatus.notes).toBe('GitHub release notes');
    expect(installerStatus.publishedAt).toBe('2026-12-24T12:00:00.000Z');
    expect(installerStatus.asset).toEqual({
      kind: 'installer',
      fileName: 'GW-Reforged-Tool-1.2.0-x64.exe',
      url: 'https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.2.0/GW-Reforged-Tool-1.2.0-x64.exe',
      sizeBytes: 222,
      sha256: '1'.repeat(64),
    });
    expect(mock.calls[0]?.headers?.Accept).toBe('application/vnd.github+json');
    expect(mock.calls[0]?.headers?.['User-Agent']).toBe('GW-Reforged-Tool/1.0.0');

    const portableHarness = createHarness({
      runtime: { isPackaged: true, portableDir: 'C:\\Portable' },
      fetchFn: mock.fetchFn,
    });
    const portableStatus = await portableHarness.service.check();
    expect(portableStatus.installKind).toBe('portable');
    expect(portableStatus.asset?.kind).toBe('portable');
    expect(portableStatus.asset?.fileName).toBe('GW-Reforged-Tool-1.2.0-portable.exe');

    const devHarness = createHarness({ fetchFn: mock.fetchFn });
    const devStatus = await devHarness.service.check();
    expect(devStatus.installKind).toBe('dev');
    expect(devStatus.asset?.kind).toBe('installer');
    expect(devStatus.canInstall).toBe(false);
  });

  it('reports no_checksum when assets lack a sha256 digest', async () => {
    const mock = mockFetch({
      [apiUrl]: () =>
        jsonRes(
          release({
            assets: [
              {
                name: 'GW-Reforged-Tool-1.2.0-x64.exe',
                browser_download_url: 'https://github.com/x/app.exe',
                size: 10,
              },
            ],
          }),
        ),
    });
    const h = createHarness({ runtime: { isPackaged: true }, fetchFn: mock.fetchFn });
    const status = await h.service.check();
    expect(status.state).toBe('error');
    expect(status.error).toBe('no_checksum');
    expect(status.asset).toBeNull();
  });

  it('picks installer asset for a portable runtime when no portable asset exists', async () => {
    const mock = mockFetch({
      [apiUrl]: () =>
        jsonRes(
          release({
            assets: [
              {
                name: 'GW-Reforged-Tool-1.2.0-x64.exe',
                browser_download_url: 'https://github.com/x/app-x64.exe',
                size: 10,
                digest: `sha256:${'4'.repeat(64)}`,
              },
            ],
          }),
        ),
    });
    const h = createHarness({
      runtime: { isPackaged: true, portableDir: 'C:\\Portable' },
      fetchFn: mock.fetchFn,
    });
    const status = await h.service.check();
    expect(status.state).toBe('available');
    expect(status.asset?.kind).toBe('installer');
    expect(status.installKind).toBe('portable');
    expect(status.canInstall).toBe(false);
  });

  it('reports no_release, invalid_version and 403 rate limit hints', async () => {
    const noTag = mockFetch({ [apiUrl]: () => jsonRes({ body: 'no tag' }) });
    expect((await createHarness({ runtime: { isPackaged: true }, fetchFn: noTag.fetchFn }).service.check()).error).toBe(
      'no_release',
    );

    const badTag = mockFetch({ [apiUrl]: () => jsonRes(release({ tag_name: 'nightly' })) });
    expect(
      (await createHarness({ runtime: { isPackaged: true }, fetchFn: badTag.fetchFn }).service.check()).error,
    ).toBe('invalid_version');

    const limited = mockFetch({ [apiUrl]: () => jsonRes({ message: 'API rate limit exceeded' }, 403) });
    const status = await createHarness({ runtime: { isPackaged: true }, fetchFn: limited.fetchFn }).service.check();
    expect(status.state).toBe('error');
    expect(status.error).toMatch(/http 403/);
    expect(status.error).toMatch(/rate limit/i);

    const missing = mockFetch({});
    expect(
      (await createHarness({ runtime: { isPackaged: true }, fetchFn: missing.fetchFn }).service.check()).error,
    ).toBe('http 404');
  });

  it('uses a latest.json release asset (relative URLs, newer manifest version)', async () => {
    const latestJsonUrl = 'https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.2.0/latest.json';
    const mock = mockFetch({
      [apiUrl]: () =>
        jsonRes(
          release({
            assets: [
              { name: 'latest.json', browser_download_url: latestJsonUrl, size: 100 },
              {
                name: 'GW-Reforged-Tool-1.2.0-x64.exe',
                browser_download_url: 'https://github.com/x/app.exe',
                size: 5,
                digest: `sha256:${'5'.repeat(64)}`,
              },
            ],
          }),
        ),
      [latestJsonUrl]: () =>
        jsonRes(
          manifest({
            version: '1.2.3',
            notes: 'Manifest notes',
            publishedAt: '2026-12-25T11:00:00.000Z',
            installer: {
              url: 'GW-Reforged-Tool-1.2.3-x64.exe',
              sha256: '6'.repeat(64),
              sizeBytes: 999,
            },
          }),
        ),
    });
    const h = createHarness({ runtime: { isPackaged: true }, fetchFn: mock.fetchFn });
    const status = await h.service.check();
    expect(status.state).toBe('available');
    expect(status.latestVersion).toBe('1.2.3');
    expect(status.notes).toBe('Manifest notes');
    expect(status.publishedAt).toBe('2026-12-25T11:00:00.000Z');
    expect(status.asset).toEqual({
      kind: 'installer',
      fileName: 'GW-Reforged-Tool-1.2.3-x64.exe',
      url: 'https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.2.0/GW-Reforged-Tool-1.2.3-x64.exe',
      sizeBytes: 999,
      sha256: '6'.repeat(64),
    });
    expect(mock.calls.map((c) => c.url)).toEqual([apiUrl, latestJsonUrl]);
  });

  it('ignores an older latest.json manifest and falls back to release assets', async () => {
    const latestJsonUrl = 'https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v2.0.0/latest.json';
    const mock = mockFetch({
      [apiUrl]: () =>
        jsonRes(
          release({
            tag_name: 'v2.0.0',
            assets: [
              { name: 'latest.json', browser_download_url: latestJsonUrl, size: 100 },
              {
                name: 'GW-Reforged-Tool-2.0.0-x64.exe',
                browser_download_url: 'https://github.com/x/GW-Reforged-Tool-2.0.0-x64.exe',
                size: 20,
                digest: `sha256:${'7'.repeat(64)}`,
              },
            ],
          }),
        ),
      [latestJsonUrl]: () =>
        jsonRes(
          manifest({
            version: '1.5.0',
            notes: 'Old manifest',
            installer: { url: 'old.exe', sha256: '8'.repeat(64) },
          }),
        ),
    });
    const h = createHarness({ runtime: { isPackaged: true }, fetchFn: mock.fetchFn });
    const status = await h.service.check();
    expect(status.state).toBe('available');
    expect(status.latestVersion).toBe('2.0.0');
    expect(status.notes).toBe('GitHub release notes');
    expect(status.asset?.fileName).toBe('GW-Reforged-Tool-2.0.0-x64.exe');
    expect(status.asset?.sha256).toBe('7'.repeat(64));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Download
// ─────────────────────────────────────────────────────────────────────────────

describe('UpdateService download', () => {
  it('streams to the updates dir, verifies SHA-256, renames atomically and enables install', async () => {
    const { server, data, fileName, assetPath } = await serveUpdate();
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true },
    });
    const available = await h.service.check();
    expect(available.state).toBe('available');

    const result = await h.service.download();
    expect(result.state).toBe('downloaded');
    expect(result.error).toBeNull();
    expect(result.download).toEqual({ receivedBytes: data.length, totalBytes: data.length, percent: 100 });
    expect(result.downloadedPath).toBe(join(h.updatesDir, fileName));
    expect(result.canInstall).toBe(true);
    expect(result.installKind).toBe('installer');
    expect(result.asset?.kind).toBe('installer');
    expect(readFileSync(result.downloadedPath as string).equals(data)).toBe(true);
    expect(existsSync(`${result.downloadedPath}.part`)).toBe(false);
    expect(readdirSync(h.updatesDir)).toEqual([fileName]);
    expect(server.count(assetPath)).toBe(1);

    const states = h.statusEvents().map((s) => s.state);
    expect(states[0]).toBe('checking');
    expect(states).toContain('downloading');
    expect(states[states.length - 1]).toBe('downloaded');
    const downloadingEvents = h.statusEvents().filter((s) => s.state === 'downloading');
    expect(downloadingEvents[0]?.download).toEqual({ receivedBytes: 0, totalBytes: data.length, percent: 0 });
    expect(h.log.all.some((l) => l.includes('Update downloaded and verified'))).toBe(true);
  });

  it('sanitizes unsafe asset file names and keeps the file inside the updates dir', async () => {
    const data = Buffer.from('payload');
    const server = await startServer();
    server.bytes('/files/evil.exe', data);
    server.json('/latest.json', manifest({
      installer: { url: '/files/%2E%2E%2Fevil%20name.exe', sha256: sha256(data), sizeBytes: data.length },
    }));
    // Route alias: URL pathname keeps the encoded segments, so serve the raw encoded path too.
    server.bytes('/files/%2E%2E%2Fevil%20name.exe', data);
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true },
    });
    await h.service.check();
    const result = await h.service.download();
    expect(result.state).toBe('downloaded');
    expect(dirname(result.downloadedPath as string)).toBe(h.updatesDir);
    expect(basename(result.downloadedPath as string)).toBe('evil_name.exe');
    expect(readFileSync(result.downloadedPath as string).equals(data)).toBe(true);
  });

  it('falls back to update-<version>-<kind>.exe when the URL has no file name', async () => {
    const data = Buffer.from('payload-fallback');
    const server = await startServer();
    server.bytes('/files/', data);
    server.json('/latest.json', manifest({
      version: '1.5.0',
      portable: { url: '/files/', sha256: sha256(data), sizeBytes: data.length },
    }));
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true, portableDir: 'C:\\Portable' },
    });
    await h.service.check();
    const result = await h.service.download();
    expect(result.state).toBe('downloaded');
    expect(basename(result.downloadedPath as string)).toBe('update-1.5.0-portable.exe');
    expect(result.canInstall).toBe(true);
  });

  it('accepts uppercase SHA-256 in the manifest', async () => {
    const { server, data, fileName } = await serveUpdate({ shaOverride: sha256('fake update binary payload').toUpperCase() });
    const h = createHarness({ config: { feedUrl: `${server.base}/latest.json` } });
    await h.service.check();
    const result = await h.service.download();
    expect(result.state).toBe('downloaded');
    expect(result.downloadedPath).toBe(join(h.updatesDir, fileName));
    expect(readFileSync(result.downloadedPath as string).equals(data)).toBe(true);
  });

  it('rejects a checksum mismatch, deletes the partial file and keeps the asset', async () => {
    const { server, fileName } = await serveUpdate({ shaOverride: 'f'.repeat(64) });
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true },
    });
    await h.service.check();
    const result = await h.service.download();
    expect(result.state).toBe('error');
    expect(result.error).toBe('checksum_mismatch');
    expect(result.asset?.kind).toBe('installer');
    expect(result.latestVersion).toBe('1.2.0');
    expect(result.downloadedPath).toBeNull();
    expect(result.canInstall).toBe(false);
    expect(existsSync(join(h.updatesDir, fileName))).toBe(false);
    expect(existsSync(join(h.updatesDir, `${fileName}.part`))).toBe(false);
    expect(readdirSync(h.updatesDir)).toEqual([]);
  });

  it('rejects assets above the size cap (manifest sizeBytes and content-length)', async () => {
    const { server, data } = await serveUpdate({ sizeOverride: 500 });
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      serviceOptions: { maxDownloadBytes: 100 },
    });
    await h.service.check();
    const tooBigByManifest = await h.service.download();
    expect(tooBigByManifest.state).toBe('error');
    expect(tooBigByManifest.error).toBe('download failed');
    expect(server.count('/files/GW-Reforged-Tool-1.2.0-portable.exe')).toBe(0);

    const server2 = await startServer();
    server2.bytes('/app.exe', data);
    server2.json('/latest.json', manifest({
      installer: { url: '/app.exe', sha256: sha256(data) },
    }));
    const h2 = createHarness({
      config: { feedUrl: `${server2.base}/latest.json` },
      serviceOptions: { maxDownloadBytes: 10 },
    });
    await h2.service.check();
    const tooBigByHeader = await h2.service.download();
    expect(tooBigByHeader.state).toBe('error');
    expect(tooBigByHeader.error).toBe('download failed');
    expect(existsSync(join(h2.updatesDir, 'app.exe'))).toBe(false);
    expect(existsSync(join(h2.updatesDir, 'app.exe.part'))).toBe(false);
  });

  it('rejects assets larger than the cap when server omits content-length and sizeBytes', async () => {
    const data = Buffer.alloc(2048, 7);
    const server = await startServer();
    server.route('/app.exe', (_req, res) => {
      res.statusCode = 200;
      // No content-length: chunked transfer encoding.
      res.write(data.subarray(0, 1024));
      res.end(data.subarray(1024));
    });
    server.json('/latest.json', manifest({
      installer: { url: '/app.exe', sha256: sha256(data), sizeBytes: null },
    }));
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      serviceOptions: { maxDownloadBytes: 1500 },
    });
    await h.service.check();
    const result = await h.service.download();
    expect(result.state).toBe('error');
    expect(result.error).toBe('download failed');
    expect(readdirSync(h.updatesDir)).toEqual([]);
  });

  it('reports http errors and allows retrying the download', async () => {
    const data = Buffer.from('retry-me');
    const server = await startServer();
    let hits = 0;
    server.route('/app.exe', (_req, res) => {
      hits += 1;
      if (hits === 1) {
        res.statusCode = 500;
        res.end('boom');
        return;
      }
      res.statusCode = 200;
      res.setHeader('content-length', String(data.length));
      res.end(data);
    });
    server.json('/latest.json', manifest({
      installer: { url: '/app.exe', sha256: sha256(data), sizeBytes: data.length },
    }));
    const h = createHarness({ config: { feedUrl: `${server.base}/latest.json` }, runtime: { isPackaged: true } });
    await h.service.check();
    const failed = await h.service.download();
    expect(failed.state).toBe('error');
    expect(failed.error).toBe('http 500');
    expect(failed.asset).not.toBeNull();
    expect(readdirSync(h.updatesDir)).toEqual([]);

    const retried = await h.service.download();
    expect(retried.state).toBe('downloaded');
    expect(retried.downloadedPath).toBe(join(h.updatesDir, 'app.exe'));
    expect(readFileSync(retried.downloadedPath as string).equals(data)).toBe(true);
    expect(hits).toBe(2);
  });

  it('reports http 404 from the asset endpoint', async () => {
    const server = await startServer();
    server.json('/latest.json', manifest({
      installer: { url: '/missing.exe', sha256: 'a'.repeat(64), sizeBytes: 10 },
    }));
    const h = createHarness({ config: { feedUrl: `${server.base}/latest.json` } });
    await h.service.check();
    const result = await h.service.download();
    expect(result.state).toBe('error');
    expect(result.error).toBe('http 404');
  });

  it('rejects plain remote HTTP asset URLs as unsupported', async () => {
    const server = await startServer();
    server.json('/latest.json', manifest({
      installer: { url: 'http://example.com/app.exe', sha256: 'a'.repeat(64), sizeBytes: 10 },
    }));
    const h = createHarness({ config: { feedUrl: `${server.base}/latest.json` } });
    const available = await h.service.check();
    expect(available.state).toBe('available');
    const result = await h.service.download();
    expect(result.state).toBe('error');
    expect(result.error).toBe('unsupported');
    expect(existsSync(join(h.updatesDir, 'app.exe'))).toBe(false);
  });

  it('single-flights concurrent downloads', async () => {
    const data = Buffer.alloc(4096, 3);
    const server = await startServer();
    let hits = 0;
    server.route('/app.exe', (_req, res) => {
      hits += 1;
      res.statusCode = 200;
      res.setHeader('content-length', String(data.length));
      setTimeout(() => res.end(data), 25);
    });
    server.json('/latest.json', manifest({
      installer: { url: '/app.exe', sha256: sha256(data), sizeBytes: data.length },
    }));
    const h = createHarness({ config: { feedUrl: `${server.base}/latest.json` }, runtime: { isPackaged: true } });
    await h.service.check();
    const p1 = h.service.download();
    const p2 = h.service.download();
    expect(p1).toBe(p2);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.state).toBe('downloaded');
    expect(r2.state).toBe('downloaded');
    expect(hits).toBe(1);
  });

  it('throttles progress events instead of emitting one per chunk', async () => {
    const data = Buffer.alloc(4000, 9);
    const server = await startServer();
    server.bytes('/app.exe', data, { delayMs: 0, chunkSize: 10 });
    server.json('/latest.json', manifest({
      installer: { url: '/app.exe', sha256: sha256(data), sizeBytes: data.length },
    }));
    const h = createHarness({ config: { feedUrl: `${server.base}/latest.json` }, runtime: { isPackaged: true } });
    await h.service.check();
    await h.service.download();
    const downloading = h.statusEvents().filter((s) => s.state === 'downloading');
    // 400 chunks of 10 bytes: percent-based (1%) throttling emits far fewer than one per chunk.
    expect(downloading.length).toBeGreaterThan(0);
    expect(downloading.length).toBeLessThan(200);
    const progress = downloading.map((s) => s.download?.receivedBytes ?? -1);
    for (let i = 1; i < progress.length; i += 1) expect(progress[i]).toBeGreaterThanOrEqual(progress[i - 1]);
  });

  it('ignores a stale download result after the feed config changes', async () => {
    const data = Buffer.alloc(3000, 5);
    const server = await startServer();
    server.bytes('/slow.exe', data, { delayMs: 25, chunkSize: 600 });
    server.json('/latest-a.json', manifest({
      version: '1.3.0',
      installer: { url: '/slow.exe', sha256: sha256(data), sizeBytes: data.length },
    }));
    server.json('/latest-b.json', manifest({ version: '1.0.0', notes: 'B feed' }));
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest-a.json` },
      runtime: { isPackaged: true },
    });
    const available = await h.service.check();
    expect(available.state).toBe('available');

    const downloadPromise = h.service.download();
    await waitFor(() => h.service.getStatus().state === 'downloading', 2000, 'download to start');
    await sleep(30);

    h.setUpdate({ feedUrl: `${server.base}/latest-b.json` });
    h.service.onConfigChanged();
    const reset = h.service.getStatus();
    expect(reset.state).toBe('idle');
    expect(reset.latestVersion).toBeNull();
    expect(reset.asset).toBeNull();
    expect(reset.lastCheckedAt).toBeNull();
    expect(reset.source).toBe('none');
    expect(reset.downloadedPath).toBeNull();
    expect(reset.error).toBeNull();

    const staleResult = await downloadPromise;
    expect(staleResult.state).toBe('idle');
    expect(staleResult.downloadedPath).toBeNull();
    await sleep(80);
    expect(readdirSync(h.updatesDir).filter((f) => !f.endsWith('.part'))).toEqual([]);
    expect(existsSync(join(h.updatesDir, 'slow.exe'))).toBe(false);

    const next = await h.service.check();
    expect(next.state).toBe('up_to_date');
    expect(next.notes).toBe('B feed');
    expect(next.source).toBe('custom');
    expect(server.count('/latest-b.json')).toBe(1);
  });

  it('cleans stale part files and old downloads on start and check', async () => {
    const server = await startServer();
    server.json('/latest.json', manifest({ version: '1.0.0' }));
    const h = createHarness({ config: { feedUrl: `${server.base}/latest.json` } });
    mkdirSync(h.updatesDir, { recursive: true });
    writeFileSync(join(h.updatesDir, 'old.exe'), 'old');
    writeFileSync(join(h.updatesDir, 'stale.exe.part'), 'part');
    h.service.start();
    expect(readdirSync(h.updatesDir)).toEqual([]);

    writeFileSync(join(h.updatesDir, 'old.exe'), 'old');
    writeFileSync(join(h.updatesDir, 'stale.exe.part'), 'part');
    await h.service.check();
    expect(readdirSync(h.updatesDir)).toEqual([]);
  });

  it('supports injected fetch responses with an arrayBuffer body', async () => {
    const data = Buffer.from('injected-buffer-payload');
    const manifestUrl = 'https://updates.example.com/latest.json';
    const assetUrl = 'https://updates.example.com/files/app-x64.exe';
    const mock = mockFetch({
      [manifestUrl]: () =>
        jsonRes(
          manifest({
            installer: { url: 'files/app-x64.exe', sha256: sha256(data), sizeBytes: data.length },
          }),
        ),
      [assetUrl]: () => ({
        ok: true,
        status: 200,
        headers: { 'content-length': String(data.length) },
        body: null,
        arrayBuffer: async () =>
          data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer,
      }),
    });
    const h = createHarness({
      config: { feedUrl: manifestUrl },
      runtime: { isPackaged: true },
      fetchFn: mock.fetchFn,
    });
    await h.service.check();
    const result = await h.service.download();
    expect(result.state).toBe('downloaded');
    expect(result.canInstall).toBe(true);
    expect(readFileSync(result.downloadedPath as string).equals(data)).toBe(true);
  });

  it('times out stalled downloads', async () => {
    const manifestUrl = 'https://updates.example.com/latest.json';
    const mock = mockFetch({
      [manifestUrl]: () =>
        jsonRes(manifest({ installer: { url: 'https://updates.example.com/app.exe', sha256: 'a'.repeat(64), sizeBytes: 10 } })),
      'https://updates.example.com/app.exe': () => ({
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: () => new Promise<{ done?: boolean; value?: unknown }>(() => undefined),
            cancel: async () => undefined,
            releaseLock: () => undefined,
          }),
        },
      }),
    });
    const h = createHarness({
      config: { feedUrl: manifestUrl },
      runtime: { isPackaged: true },
      fetchFn: mock.fetchFn,
      serviceOptions: { idleTimeoutMs: 25 },
    });
    await h.service.check();
    const result = await h.service.download();
    expect(result.state).toBe('error');
    expect(result.error).toBe('network: timeout');
  });

  it('reports network errors from the asset request', async () => {
    const manifestUrl = 'https://updates.example.com/latest.json';
    const mock = mockFetch({
      [manifestUrl]: () =>
        jsonRes(manifest({ installer: { url: 'https://updates.example.com/app.exe', sha256: 'a'.repeat(64) } })),
      'https://updates.example.com/app.exe': () => {
        throw new Error('socket hang up');
      },
    });
    const h = createHarness({
      config: { feedUrl: manifestUrl },
      runtime: { isPackaged: true },
      fetchFn: mock.fetchFn,
    });
    await h.service.check();
    const result = await h.service.download();
    expect(result.state).toBe('error');
    expect(result.error).toBe('network: socket hang up');
    expect(result.asset?.kind).toBe('installer');
  });

  it('rejects an https->http remote redirect before fetching the insecure target', async () => {
    const manifestUrl = 'https://updates.example.com/latest.json';
    const assetUrl = 'https://updates.example.com/files/app.exe';
    const insecureUrl = 'http://remote.example.com/insecure.exe';
    const data = Buffer.from('redirected payload');
    const mock = mockFetch({
      [manifestUrl]: () =>
        jsonRes(manifest({ installer: { url: assetUrl, sha256: sha256(data), sizeBytes: data.length } })),
      [assetUrl]: () => redirectRes(insecureUrl),
      [insecureUrl]: () => binaryRes(data),
    });
    const h = createHarness({
      config: { feedUrl: manifestUrl },
      runtime: { isPackaged: true },
      fetchFn: mock.fetchFn,
    });
    await h.service.check();
    const result = await h.service.download();
    expect(result.state).toBe('error');
    expect(result.error).toBe('unsupported: insecure redirect');
    expect(result.asset?.kind).toBe('installer');
    expect(mock.calls.map((c) => c.url)).toEqual([manifestUrl, assetUrl]);
    expect(mock.calls[1]?.redirect).toBe('manual');
    expect(existsSync(join(h.updatesDir, 'app.exe'))).toBe(false);
    expect(readdirSync(h.updatesDir)).toEqual([]);
  });

  it('follows https->https redirects with relative Location resolution', async () => {
    const manifestUrl = 'https://updates.example.com/latest.json';
    const assetUrl = 'https://updates.example.com/files/old.exe';
    const finalUrl = 'https://updates.example.com/releases/app.exe';
    const data = Buffer.from('redirected https payload');
    const mock = mockFetch({
      [manifestUrl]: () =>
        jsonRes(manifest({ installer: { url: assetUrl, sha256: sha256(data), sizeBytes: data.length } })),
      [assetUrl]: () => redirectRes('../releases/app.exe', 301),
      [finalUrl]: () => binaryRes(data, 200, { 'content-length': String(data.length) }),
    });
    const h = createHarness({
      config: { feedUrl: manifestUrl },
      runtime: { isPackaged: true },
      fetchFn: mock.fetchFn,
    });
    await h.service.check();
    const result = await h.service.download();
    expect(result.state).toBe('downloaded');
    expect(result.error).toBeNull();
    expect(mock.calls.map((c) => c.url)).toEqual([manifestUrl, assetUrl, finalUrl]);
    expect(mock.calls[1]?.redirect).toBe('manual');
    expect(mock.calls[2]?.redirect).toBe('manual');
    expect(readFileSync(result.downloadedPath as string).equals(data)).toBe(true);
    expect(readdirSync(h.updatesDir)).toEqual(['old.exe']);
  });

  it('allows loopback http->loopback http redirects', async () => {
    const manifestUrl = 'http://127.0.0.1:59999/latest.json';
    const assetUrl = 'http://127.0.0.1:59999/files/app.exe';
    const finalUrl = 'http://localhost:59999/files/app-next.exe';
    const data = Buffer.from('loopback redirect payload');
    const mock = mockFetch({
      [manifestUrl]: () =>
        jsonRes(manifest({ installer: { url: assetUrl, sha256: sha256(data), sizeBytes: data.length } })),
      [assetUrl]: () => redirectRes(finalUrl, 307),
      [finalUrl]: () => binaryRes(data, 200),
    });
    const h = createHarness({
      config: { feedUrl: manifestUrl },
      runtime: { isPackaged: true },
      fetchFn: mock.fetchFn,
    });
    await h.service.check();
    const result = await h.service.download();
    expect(result.state).toBe('downloaded');
    expect(mock.calls.map((c) => c.url)).toEqual([manifestUrl, assetUrl, finalUrl]);
    expect(readFileSync(result.downloadedPath as string).equals(data)).toBe(true);
  });

  it('rejects redirect chains longer than 5 hops and redirects without Location', async () => {
    const manifestUrl = 'https://updates.example.com/latest.json';
    const assetUrl = 'https://updates.example.com/r0.exe';
    const data = Buffer.from('chain');
    const chain = Array.from({ length: 7 }, (_, i) => `https://updates.example.com/r${i}.exe`);
    const handlers: Record<string, MockHandler> = {
      [manifestUrl]: () =>
        jsonRes(manifest({ installer: { url: assetUrl, sha256: sha256(data), sizeBytes: data.length } })),
    };
    for (let i = 0; i < chain.length - 1; i += 1) {
      handlers[chain[i] as string] = () => redirectRes(chain[i + 1] as string, 302);
    }
    handlers[chain[chain.length - 1] as string] = () => binaryRes(data);
    const mock = mockFetch(handlers);
    const h = createHarness({
      config: { feedUrl: manifestUrl },
      runtime: { isPackaged: true },
      fetchFn: mock.fetchFn,
    });
    await h.service.check();
    const result = await h.service.download();
    expect(result.state).toBe('error');
    expect(result.error).toBe('network: too many redirects');
    // manifest + r0..r5 requested (5 redirects followed, the 6th is rejected), r6 never fetched.
    expect(mock.calls.map((c) => c.url)).toEqual([manifestUrl, ...chain.slice(0, 6)]);
  });

  it('rejects redirects with a missing or invalid Location header', async () => {
    const manifestUrl = 'https://updates.example.com/latest.json';
    const assetUrl = 'https://updates.example.com/app.exe';
    const data = Buffer.from('no-location');
    const run = async (location: string | null): Promise<UpdateStatus> => {
      const mock = mockFetch({
        [manifestUrl]: () =>
          jsonRes(manifest({ installer: { url: assetUrl, sha256: sha256(data), sizeBytes: data.length } })),
        [assetUrl]: () => redirectRes(location),
      });
      const h = createHarness({
        config: { feedUrl: manifestUrl },
        runtime: { isPackaged: true },
        fetchFn: mock.fetchFn,
      });
      await h.service.check();
      const result = await h.service.download();
      expect(mock.calls.map((c) => c.url)).toEqual([manifestUrl, assetUrl]);
      return result;
    };
    expect((await run(null)).error).toBe('network: invalid redirect');
    expect((await run('   ')).error).toBe('network: invalid redirect');
    expect((await run('http://[bad')).error).toBe('network: invalid redirect');
  });

  it('handles a real local HTTP redirect with manual redirect mode', async () => {
    const data = Buffer.from('real local redirect payload');
    const server = await startServer();
    server.route('/files/old.exe', (_req, res) => {
      res.statusCode = 302;
      res.setHeader('location', '/files/new.exe');
      res.end();
    });
    server.bytes('/files/new.exe', data);
    server.json('/latest.json', manifest({
      installer: { url: '/files/old.exe', sha256: sha256(data), sizeBytes: data.length },
    }));
    const h = createHarness({ config: { feedUrl: `${server.base}/latest.json` }, runtime: { isPackaged: true } });
    await h.service.check();
    const result = await h.service.download();
    expect(result.state).toBe('downloaded');
    expect(result.downloadedPath).toBe(join(h.updatesDir, 'old.exe'));
    expect(readFileSync(result.downloadedPath as string).equals(data)).toBe(true);
    expect(server.count('/files/new.exe')).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Install
// ─────────────────────────────────────────────────────────────────────────────

describe('UpdateService install', () => {
  it('refuses to install in development mode', async () => {
    const { server, data, fileName } = await serveUpdate();
    const h = createHarness({ config: { feedUrl: `${server.base}/latest.json` } });
    await h.service.check();
    const downloaded = await h.service.download();
    expect(downloaded.state).toBe('downloaded');
    expect(downloaded.canInstall).toBe(false);
    expect(downloaded.installKind).toBe('dev');
    expect(existsSync(join(h.updatesDir, fileName))).toBe(true);

    const result = await h.service.install();
    expect(result).toEqual({ ok: false, error: 'Updates cannot be installed in development mode' });
    expect(h.spawnCalls).toEqual([]);
    expect(h.getQuitCount()).toBe(0);
    expect(readFileSync(join(h.updatesDir, fileName)).equals(data)).toBe(true);
  });

  it('launches the installer detached, marks installing and quits after ~400 ms', async () => {
    const { server, fileName } = await serveUpdate();
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true },
      serviceOptions: { installerQuitDelayMs: 25 },
    });
    await h.service.check();
    const downloaded = await h.service.download();
    const downloadedPath = downloaded.downloadedPath as string;
    expect(downloaded.canInstall).toBe(true);

    const result = await h.service.install();
    expect(result).toEqual({ ok: true });
    expect(h.service.getStatus().state).toBe('installing');
    expect(h.service.getStatus().canInstall).toBe(false);
    expect(h.spawnCalls).toHaveLength(1);
    expect(h.spawnCalls[0]).toEqual({
      command: downloadedPath,
      args: [],
      options: {
        cwd: dirname(downloadedPath),
        detached: true,
        stdio: 'ignore',
      },
    });
    expect(h.spawnCalls[0]?.command).toBe(join(h.updatesDir, fileName));
    expect(h.statusEvents().at(-1)?.state).toBe('installing');
    await waitFor(() => h.getQuitCount() === 1, 1000, 'quit call');
    expect(h.getQuitCount()).toBe(1);
  });

  it('launches the portable helper via detached PowerShell encoded command with env-only target and quits after ~300 ms', async () => {
    const { server, fileName } = await serveUpdate({ assetKind: 'portable' });
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true, portableDir: 'C:\\Portable' },
      dirPrefix: 'gwrt update [x] & %x% ',
      serviceOptions: { portableQuitDelayMs: 20 },
    });
    await h.service.check();
    const downloaded = await h.service.download();
    const downloadedPath = downloaded.downloadedPath as string;
    expect(downloaded.canInstall).toBe(true);
    expect(downloaded.downloadedPath).toBe(join(h.updatesDir, fileName));
    expect(downloadedPath).toContain('[x] & %x% ');

    const result = await h.service.install();
    expect(result).toEqual({ ok: true });
    expect(h.service.getStatus().state).toBe('installing');
    expect(h.spawnCalls).toHaveLength(1);
    const call = h.spawnCalls[0];
    expect(call.command.toLowerCase()).toMatch(/cmd(\.exe)?$/);
    expect(call.args.slice(0, 6)).toEqual(['/d', '/s', '/c', 'start', '""', '/b']);
    expect(call.args[6]).toContain('powershell');
    expect(call.args[6]).toMatch(/powershell(\.exe)?"$/);
    expect(call.args.slice(7, 12)).toEqual(['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand']);
    expect(call.args).toHaveLength(13);
    const decoded = Buffer.from(call.args[12] ?? '', 'base64').toString('utf16le');
    expect(decoded).toBe(PORTABLE_RELAUNCH_SCRIPT);
    expect(decoded).toContain(`Start-Sleep -Milliseconds ${PORTABLE_RELAUNCH_SLEEP_MS}`);
    expect(decoded).toContain('New-Object System.Diagnostics.ProcessStartInfo');
    expect(decoded).toContain('$psi.FileName = $target');
    expect(decoded).toContain('[void][System.Diagnostics.Process]::Start($psi)');
    expect(decoded).not.toContain('Start-Process -FilePath');
    expect(decoded).toContain('$env:GW_UPDATE_TARGET');
    expect(decoded).not.toContain(downloadedPath);
    expect(decoded).not.toContain('&');
    expect(decoded).not.toContain('%x%');
    expect(decoded).not.toContain('[x]');
    expect(call.options.detached).toBe(true);
    expect(call.options.stdio).toBe('ignore');
    expect(call.options.windowsHide).toBe(true);
    expect(call.options.windowsVerbatimArguments).toBe(true);
    expect(call.options.env?.GW_UPDATE_TARGET).toBe(downloadedPath);
    // Environment is inherited (PATH present) and the target is not passed as an argv token.
    expect(call.options.env?.PATH ?? call.options.env?.Path).toBeTruthy();
    const argvText = call.args.join(' ');
    expect(argvText).not.toContain(downloadedPath);
    expect(argvText).not.toContain('&');
    expect(argvText).not.toContain('%x%');
    expect(argvText).not.toContain('[x]');
    await waitFor(() => h.getQuitCount() === 1, 1000, 'quit call');
  });

  it('keeps the completed update file on dispose so the detached updater can run', async () => {
    const { server, fileName } = await serveUpdate({ assetKind: 'portable' });
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true, portableDir: 'C:\\Portable' },
      serviceOptions: { portableQuitDelayMs: 1000 },
    });
    await h.service.check();
    const downloaded = await h.service.download();
    await h.service.install();
    h.service.dispose();
    expect(existsSync(join(h.updatesDir, fileName))).toBe(true);
    expect(existsSync(downloaded.downloadedPath as string)).toBe(true);
  });

  it('does not auto-install an installer asset on a portable runtime', async () => {
    const { server } = await serveUpdate({ assetKind: 'installer' });
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true, portableDir: 'C:\\Portable' },
    });
    await h.service.check();
    const downloaded = await h.service.download();
    expect(downloaded.state).toBe('downloaded');
    expect(downloaded.asset?.kind).toBe('installer');
    expect(downloaded.canInstall).toBe(false);
    const result = await h.service.install();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/manual/i);
    expect(h.spawnCalls).toEqual([]);
    expect(h.service.getStatus().state).toBe('downloaded');
  });

  it('does not auto-install a portable asset on an installer runtime', async () => {
    const { server } = await serveUpdate({ assetKind: 'portable' });
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true },
    });
    await h.service.check();
    const downloaded = await h.service.download();
    expect(downloaded.canInstall).toBe(false);
    const result = await h.service.install();
    expect(result.ok).toBe(false);
    expect(h.spawnCalls).toEqual([]);
  });

  it('re-verifies the sha256 before installing and rejects tampered files', async () => {
    const { server } = await serveUpdate();
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true },
      serviceOptions: { installerQuitDelayMs: 10 },
    });
    await h.service.check();
    const downloaded = await h.service.download();
    writeFileSync(downloaded.downloadedPath as string, 'tampered!');
    const result = await h.service.install();
    expect(result).toEqual({ ok: false, error: 'checksum_mismatch' });
    expect(existsSync(downloaded.downloadedPath as string)).toBe(false);
    const status = h.service.getStatus();
    expect(status.state).toBe('error');
    expect(status.error).toBe('checksum_mismatch');
    expect(status.downloadedPath).toBeNull();
    expect(h.spawnCalls).toEqual([]);
    expect(h.getQuitCount()).toBe(0);
  });

  it('reports a missing downloaded file and a missing download state', async () => {
    const { server } = await serveUpdate();
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true },
    });
    expect((await h.service.install()).ok).toBe(false);
    await h.service.check();
    await h.service.download();
    const path = h.service.getStatus().downloadedPath as string;
    writeFileSync(path, '');
    // Replace with missing file state.
    const { unlinkSync } = await import('node:fs');
    unlinkSync(path);
    const result = await h.service.install();
    expect(result.ok).toBe(false);
    expect(h.service.getStatus().state).toBe('error');
    expect(h.spawnCalls).toEqual([]);
  });

  it('returns an error when the installer process cannot be spawned', async () => {
    const { server } = await serveUpdate();
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true },
      spawnFn: () => {
        throw new Error('spawn EACCES');
      },
    });
    await h.service.check();
    await h.service.download();
    const result = await h.service.install();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Could not start the update installer/);
    expect(h.service.getStatus().state).toBe('error');
    expect(h.getQuitCount()).toBe(0);
  });

  it('handles an asynchronous spawn error event for the installer without installing or quitting', async () => {
    const { server } = await serveUpdate();
    const spawnCalls: SpawnCall[] = [];
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true },
      serviceOptions: { installerQuitDelayMs: 10 },
      spawnFn: (command, args, options) => {
        spawnCalls.push({ command, args: [...args], options });
        return fakeChild('error', Object.assign(new Error('spawn EACCES https://user:secret@example.com'), { code: 'EACCES' }));
      },
    });
    await h.service.check();
    await h.service.download();
    const result = await h.service.install();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/^Could not start the update installer: /);
    expect(result.error).toContain('spawn EACCES');
    expect(result.error).not.toContain('secret');
    expect(spawnCalls).toHaveLength(1);
    const status = h.service.getStatus();
    expect(status.state).toBe('error');
    expect(status.error).toBe(result.error);
    expect(status.canInstall).toBe(false);
    expect(h.statusEvents().some((s) => s.state === 'installing')).toBe(false);
    expect(h.statusEvents().at(-1)?.state).toBe('error');
    await sleep(40);
    expect(h.getQuitCount()).toBe(0);
  });

  it('handles an asynchronous spawn error event for the portable helper without installing or quitting', async () => {
    const { server } = await serveUpdate({ assetKind: 'portable' });
    const spawnCalls: SpawnCall[] = [];
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true, portableDir: 'C:\\Portable' },
      serviceOptions: { portableQuitDelayMs: 10 },
      spawnFn: (command, args, options) => {
        spawnCalls.push({ command, args: [...args], options });
        return fakeChild('error', Object.assign(new Error('spawn powershell.exe ENOENT'), { code: 'ENOENT' }));
      },
    });
    await h.service.check();
    await h.service.download();
    const result = await h.service.install();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/^Could not start the update installer: /);
    expect(result.error).toContain('spawn powershell.exe ENOENT');
    expect(spawnCalls).toHaveLength(1);
    const status = h.service.getStatus();
    expect(status.state).toBe('error');
    expect(status.canInstall).toBe(false);
    expect(h.statusEvents().some((s) => s.state === 'installing')).toBe(false);
    await sleep(40);
    expect(h.getQuitCount()).toBe(0);
  });

  it('waits for the child spawn event before marking installing (async success)', async () => {
    const { server } = await serveUpdate();
    const child = fakeChild('manual');
    let spawnCalled = false;
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true },
      serviceOptions: { installerQuitDelayMs: 20 },
      spawnFn: () => {
        spawnCalled = true;
        return child;
      },
    });
    await h.service.check();
    await h.service.download();
    const installPromise = h.service.install();
    await waitFor(() => spawnCalled, 1000, 'spawn called');
    await sleep(10);
    // Still awaiting the child's 'spawn' event: not installing, no quit scheduled yet.
    expect(h.service.getStatus().state).toBe('downloaded');
    expect(h.getQuitCount()).toBe(0);
    child.emit('spawn');
    await expect(installPromise).resolves.toEqual({ ok: true });
    expect(h.service.getStatus().state).toBe('installing');
    expect(child.unrefCalled).toBe(1);
    await waitFor(() => h.getQuitCount() === 1, 500, 'quit after spawn');
  });

  it('treats a missing spawn event as a spawn timeout error without installing or quitting', async () => {
    const { server } = await serveUpdate();
    const child = fakeChild('manual');
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true },
      serviceOptions: { spawnTimeoutMs: 25, installerQuitDelayMs: 10 },
      spawnFn: () => child,
    });
    await h.service.check();
    await h.service.download();
    const result = await h.service.install();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Could not start the update installer: spawn timeout/);
    expect(child.killCalls).toBe(1);
    expect(child.unrefCalled).toBe(1);
    expect(h.service.getStatus().state).toBe('error');
    expect(h.statusEvents().some((s) => s.state === 'installing')).toBe(false);
    expect(h.getQuitCount()).toBe(0);
    // Late events from a child that spawned after the timeout must neither crash nor mutate state.
    const eventsBefore = h.statusEvents().length;
    child.emit('spawn');
    child.emit('error', new Error('late spawn error'));
    await sleep(30);
    expect(h.service.getStatus().state).toBe('error');
    expect(h.statusEvents().length).toBe(eventsBefore);
    expect(h.getQuitCount()).toBe(0);
  });

  it('cancels the install when a check starts during sha256 verification (no spawn, no state overwrite)', async () => {
    const { server } = await serveUpdate();
    const gate = deferred<string>();
    let hashStarted = false;
    let hashSignal: AbortSignal | undefined;
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true },
      serviceOptions: {
        installerQuitDelayMs: 10,
        sha256File: async (_path, signal) => {
          hashStarted = true;
          hashSignal = signal;
          return gate.promise;
        },
      },
    });
    await h.service.check();
    const downloaded = await h.service.download();
    const downloadedPath = downloaded.downloadedPath as string;
    const installPromise = h.service.install();
    await waitFor(() => hashStarted, 1000, 'hash started');
    expect(hashSignal?.aborted).toBe(false);

    const checked = await h.service.check();
    expect(checked.state).toBe('available');
    expect(checked.downloadedPath).toBeNull();
    // The active install file must survive the check's cleanup while verification is running.
    expect(existsSync(downloadedPath)).toBe(true);

    gate.resolve(downloaded.asset?.sha256 as string);
    await expect(installPromise).resolves.toEqual({ ok: false, error: 'Update was cancelled' });
    expect(h.spawnCalls).toHaveLength(0);
    expect(h.getQuitCount()).toBe(0);
    const status = h.service.getStatus();
    expect(status.state).toBe('available');
    expect(status.downloadedPath).toBeNull();
    expect(h.statusEvents().some((s) => s.state === 'installing')).toBe(false);
  });

  it('cancels the install when the feed config changes during sha256 verification', async () => {
    const { server } = await serveUpdate();
    const gate = deferred<string>();
    let hashStarted = false;
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true },
      serviceOptions: {
        installerQuitDelayMs: 10,
        sha256File: async () => {
          hashStarted = true;
          return gate.promise;
        },
      },
    });
    await h.service.check();
    const downloaded = await h.service.download();
    const downloadedPath = downloaded.downloadedPath as string;
    const installPromise = h.service.install();
    await waitFor(() => hashStarted, 1000, 'hash started');

    h.setUpdate({ feedUrl: `${server.base}/other.json` });
    h.service.onConfigChanged();
    expect(h.service.getStatus().state).toBe('idle');
    expect(existsSync(downloadedPath)).toBe(true);

    gate.resolve(downloaded.asset?.sha256 as string);
    await expect(installPromise).resolves.toEqual({ ok: false, error: 'Update was cancelled' });
    expect(h.spawnCalls).toHaveLength(0);
    expect(h.getQuitCount()).toBe(0);
    const status = h.service.getStatus();
    expect(status.state).toBe('idle');
    expect(status.error).toBeNull();
    expect(h.statusEvents().some((s) => s.state === 'installing')).toBe(false);
  });

  it('cancels the install when dispose runs during sha256 verification and aborts the hash', async () => {
    const { server } = await serveUpdate();
    const gate = deferred<string>();
    let hashStarted = false;
    let hashSignal: AbortSignal | undefined;
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true },
      serviceOptions: {
        installerQuitDelayMs: 10,
        sha256File: async (_path, signal) => {
          hashStarted = true;
          hashSignal = signal;
          return gate.promise;
        },
      },
    });
    await h.service.check();
    const downloaded = await h.service.download();
    const installPromise = h.service.install();
    await waitFor(() => hashStarted, 1000, 'hash started');

    h.service.dispose();
    expect(hashSignal?.aborted).toBe(true);
    gate.resolve(downloaded.asset?.sha256 as string);
    await expect(installPromise).resolves.toEqual({ ok: false, error: 'Update was cancelled' });
    expect(h.spawnCalls).toHaveLength(0);
    expect(h.getQuitCount()).toBe(0);
    expect(h.statusEvents().some((s) => s.state === 'installing')).toBe(false);
  });

  it('cancels the install when the feed changes while awaiting the spawn event', async () => {
    const { server } = await serveUpdate();
    const child = fakeChild('manual');
    let spawnCalled = false;
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true },
      serviceOptions: { installerQuitDelayMs: 10 },
      spawnFn: () => {
        spawnCalled = true;
        return child;
      },
    });
    await h.service.check();
    await h.service.download();
    const installPromise = h.service.install();
    await waitFor(() => spawnCalled, 1000, 'spawn called');

    h.setUpdate({ feedUrl: `${server.base}/other.json` });
    h.service.onConfigChanged();
    expect(h.service.getStatus().state).toBe('idle');
    child.emit('spawn');
    await expect(installPromise).resolves.toEqual({ ok: false, error: 'Update was cancelled' });
    expect(child.killCalls).toBe(1);
    expect(h.getQuitCount()).toBe(0);
    const status = h.service.getStatus();
    expect(status.state).toBe('idle');
    expect(h.statusEvents().some((s) => s.state === 'installing')).toBe(false);
  });

  it('keeps status, file and quit schedule when config changes while installing (portable helper)', async () => {
    const { server, fileName } = await serveUpdate({ assetKind: 'portable' });
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      runtime: { isPackaged: true, portableDir: 'C:\\Portable' },
      serviceOptions: { portableQuitDelayMs: 1000 },
    });
    await h.service.check();
    const downloaded = await h.service.download();
    const downloadedPath = downloaded.downloadedPath as string;
    expect(downloadedPath).toBe(join(h.updatesDir, fileName));
    await expect(h.service.install()).resolves.toEqual({ ok: true });
    expect(h.service.getStatus().state).toBe('installing');
    expect(existsSync(downloadedPath)).toBe(true);

    h.setUpdate({ feedUrl: `${server.base}/other.json` });
    h.service.onConfigChanged();
    const status = h.service.getStatus();
    expect(status.state).toBe('installing');
    expect(status.downloadedPath).toBe(downloadedPath);
    expect(status.latestVersion).toBe('1.2.0');
    expect(status.error).toBeNull();
    expect(h.config.update.feedUrl).toBe(`${server.base}/other.json`);
    expect(existsSync(downloadedPath)).toBe(true);
    expect(readdirSync(h.updatesDir)).toContain(fileName);
    expect(h.spawnCalls).toHaveLength(1);

    // A manual check while installing is ignored and leaves the update file untouched.
    const checked = await h.service.check();
    expect(checked.state).toBe('installing');
    expect(existsSync(downloadedPath)).toBe(true);
    expect(h.getQuitCount()).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Auto-check & config changes
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// Auto-check & config changes
// ─────────────────────────────────────────────────────────────────────────────

describe('UpdateService auto-check and config changes', () => {
  it('does not auto-check in dev mode without a custom feed URL', async () => {
    const mock = mockFetch({});
    const h = createHarness({
      fetchFn: mock.fetchFn,
      serviceOptions: { minAutoCheckDelayMs: 10 },
    });
    h.service.start();
    await sleep(50);
    expect(mock.calls).toEqual([]);
    expect(h.service.getStatus().state).toBe('idle');
  });

  it('auto-checks ~minAutoCheckDelayMs after start when a custom feed URL is configured', async () => {
    const server = await startServer();
    server.json('/latest.json', manifest({
      version: '1.2.0',
      installer: { url: '/app.exe', sha256: 'a'.repeat(64) },
    }));
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json`, autoCheck: true },
      serviceOptions: { minAutoCheckDelayMs: 20 },
    });
    h.service.start();
    await waitFor(() => server.count('/latest.json') === 1, 1500, 'auto check request');
    await waitFor(() => h.service.getStatus().state === 'available', 1500, 'available status');
    expect(h.statusEvents().some((s) => s.state === 'available')).toBe(true);
  });

  it('does not auto-check when autoCheck is false', async () => {
    const server = await startServer();
    server.json('/latest.json', manifest({ version: '1.2.0' }));
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json`, autoCheck: false },
      serviceOptions: { minAutoCheckDelayMs: 10 },
    });
    h.service.start();
    await sleep(50);
    expect(server.count('/latest.json')).toBe(0);
  });

  it('auto-checks packaged installs against GitHub Releases by default', async () => {
    const apiUrl = 'https://api.github.com/repos/FreakItOut/GW-Reforged-Tool/releases/latest';
    const mock = mockFetch({
      [apiUrl]: () =>
        jsonRes({
          tag_name: 'v1.0.0',
          body: '',
          published_at: '2026-12-20T00:00:00.000Z',
          assets: [],
        }),
    });
    const h = createHarness({
      runtime: { isPackaged: true },
      fetchFn: mock.fetchFn,
      serviceOptions: { minAutoCheckDelayMs: 15 },
    });
    h.service.start();
    await waitFor(() => h.service.getStatus().state === 'up_to_date', 1500, 'up_to_date');
    expect(mock.calls.map((c) => c.url)).toEqual([apiUrl]);
  });

  it('resets the status to idle when the feed changes and rechecks on next check', async () => {
    const server = await startServer();
    server.json('/a.json', manifest({ version: '1.0.0', notes: 'A' }));
    server.json('/b.json', manifest({ version: '1.0.0', notes: 'B' }));
    const h = createHarness({
      config: { feedUrl: `${server.base}/a.json`, autoCheck: false },
      runtime: { isPackaged: true },
    });
    const first = await h.service.check();
    expect(first.state).toBe('up_to_date');
    expect(first.notes).toBe('A');

    // Unrelated config change (same feed) must keep the check result.
    h.setUpdate({ autoCheck: false });
    h.service.onConfigChanged();
    expect(h.service.getStatus().state).toBe('up_to_date');
    expect(h.service.getStatus().lastCheckedAt).not.toBeNull();

    h.setUpdate({ feedUrl: `${server.base}/b.json` });
    h.service.onConfigChanged();
    const reset = h.service.getStatus();
    expect(reset.state).toBe('idle');
    expect(reset.source).toBe('none');
    expect(reset.lastCheckedAt).toBeNull();
    expect(reset.notes).toBeNull();
    expect(reset.asset).toBeNull();
    expect(h.statusEvents().at(-1)?.state).toBe('idle');

    const second = await h.service.check();
    expect(second.state).toBe('up_to_date');
    expect(second.notes).toBe('B');
    expect(server.count('/b.json')).toBe(1);
  });

  it('resets when repo changes even if feedUrl stays empty', async () => {
    const apiA = 'https://api.github.com/repos/owner/one/releases/latest';
    const mock = mockFetch({
      [apiA]: () =>
        jsonRes({ tag_name: 'v1.0.0', body: '', published_at: '2026-12-20T00:00:00.000Z', assets: [] }),
    });
    const h = createHarness({
      config: { repo: 'owner/one', autoCheck: false },
      runtime: { isPackaged: true },
      fetchFn: mock.fetchFn,
    });
    expect((await h.service.check()).state).toBe('up_to_date');
    h.setUpdate({ repo: 'owner/two' });
    h.service.onConfigChanged();
    expect(h.service.getStatus().state).toBe('idle');
    expect(h.service.getStatus().lastCheckedAt).toBeNull();
  });

  it('reschedules auto-check when autoCheck is enabled and cancels it when disabled', async () => {
    const server = await startServer();
    server.json('/latest.json', manifest({ version: '1.0.0' }));
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json`, autoCheck: false },
      serviceOptions: { minAutoCheckDelayMs: 25 },
    });
    h.service.start();
    await sleep(50);
    expect(server.count('/latest.json')).toBe(0);

    h.setUpdate({ autoCheck: true });
    h.service.onConfigChanged();
    await waitFor(() => h.service.getStatus().state === 'up_to_date', 1500, 'auto check after enabling');
    expect(server.count('/latest.json')).toBe(1);

    const h2 = createHarness({
      config: { feedUrl: `${server.base}/latest.json`, autoCheck: true },
      serviceOptions: { minAutoCheckDelayMs: 60 },
    });
    h2.service.start();
    h2.setUpdate({ autoCheck: false });
    h2.service.onConfigChanged();
    await sleep(120);
    expect(server.count('/latest.json')).toBe(1);
    expect(h2.service.getStatus().state).toBe('idle');
  });

  it('resets stale in-flight checks when the feed changes', async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const urlA = 'https://updates.example.com/a.json';
    const urlB = 'https://updates.example.com/b.json';
    const mock = mockFetch({
      [urlA]: async () => {
        await firstGate;
        return jsonRes(manifest({ version: '9.9.9', notes: 'stale' }));
      },
      [urlB]: () => jsonRes(manifest({ version: '1.0.0', notes: 'fresh' })),
    });
    const h = createHarness({
      config: { feedUrl: urlA, autoCheck: false },
      runtime: { isPackaged: true },
      fetchFn: mock.fetchFn,
    });
    const staleCheck = h.service.check();
    await waitFor(() => h.service.getStatus().state === 'checking', 500, 'checking');
    h.setUpdate({ feedUrl: urlB });
    h.service.onConfigChanged();
    expect(h.service.getStatus().state).toBe('idle');
    const fresh = await h.service.check();
    expect(fresh.state).toBe('up_to_date');
    expect(fresh.notes).toBe('fresh');
    releaseFirst();
    const staleResult = await staleCheck;
    expect(staleResult.state).toBe('up_to_date');
    expect(staleResult.notes).toBe('fresh');
    expect(staleResult.latestVersion).toBe('1.0.0');
  });

  it('never rejects check or download and logs non-fatal auto-check failures', async () => {
    const failingFetch: UpdateFetchFn = async () => {
      throw new Error('offline');
    };
    const server = await startServer();
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json` },
      fetchFn: failingFetch,
      serviceOptions: { minAutoCheckDelayMs: 10 },
    });
    h.service.start();
    await waitFor(() => h.service.getStatus().state === 'error', 1500, 'error status');
    expect(h.service.getStatus().error).toMatch(/network/);
    expect(h.log.warns.some((w) => w.includes('Update check failed'))).toBe(true);
  });

  it('uses the injectable sleep hook for auto-check and install quit delays', async () => {
    const server = await startServer();
    server.bytes('/app.exe', Buffer.from('sleep-hook-payload'));
    const data = Buffer.from('sleep-hook-payload');
    server.json('/latest.json', manifest({
      version: '1.2.0',
      installer: { url: '/app.exe', sha256: sha256(data), sizeBytes: data.length },
    }));
    const sleeps: number[] = [];
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json`, autoCheck: true },
      runtime: { isPackaged: true },
      serviceOptions: {
        minAutoCheckDelayMs: 777,
        installerQuitDelayMs: 444,
        sleep: async (ms: number) => {
          sleeps.push(ms);
        },
      },
    });
    h.service.start();
    await waitFor(() => h.service.getStatus().state === 'available', 1500, 'auto check via sleep hook');
    expect(sleeps).toContain(777);

    const downloaded = await h.service.download();
    expect(downloaded.state).toBe('downloaded');
    const result = await h.service.install();
    expect(result).toEqual({ ok: true });
    await waitFor(() => h.getQuitCount() === 1, 1000, 'quit via sleep hook');
    expect(sleeps).toContain(444);
  });

  it('dispose cancels pending auto-check timers and aborts downloads', async () => {
    const server = await startServer();
    server.json('/latest.json', manifest({ version: '1.0.0' }));
    const h = createHarness({
      config: { feedUrl: `${server.base}/latest.json`, autoCheck: true },
      serviceOptions: { minAutoCheckDelayMs: 40 },
    });
    h.service.start();
    h.service.dispose();
    await sleep(80);
    expect(server.count('/latest.json')).toBe(0);
    await expect(h.service.check()).resolves.toMatchObject({ state: 'idle' });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Real Windows helper integration (P1-1): actually spawns the detached PowerShell
// relaunch helper from a path containing spaces, `&` and `%` and verifies the target runs.
// ─────────────────────────────────────────────────────────────────────────────

const windowsIt = process.platform === 'win32' ? it : it.skip;

describe('UpdateService portable relaunch helper (real Windows integration)', () => {
  windowsIt(
    'starts the downloaded .cmd target from a path containing spaces, brackets [x], & and % after the helper delay',
    async () => {
      // Minimal one-line fixture: write the marker immediately, no timeout/ping/sleep commands.
      const batch = Buffer.from('@echo ok> "%~dp0marker.txt"\r\n', 'utf8');
      const server = await startServer();
      server.bytes('/portable_test.cmd', batch);
      server.json('/latest.json', manifest({
        version: '1.2.0',
        portable: {
          url: '/portable_test.cmd',
          sizeBytes: batch.length,
          sha256: sha256(batch),
        },
      }));

      const realCalls: Array<{
        command: string;
        args: string[];
        env?: NodeJS.ProcessEnv;
        windowsVerbatimArguments?: boolean;
      }> = [];
      const children: ChildProcess[] = [];
      let exited = false;
      let exitCode: number | null | undefined;
      const h = createHarness({
        config: { feedUrl: `${server.base}/latest.json` },
        runtime: { isPackaged: true, portableDir: 'C:\\Portable' },
        // Spaces, square brackets, ampersand and percent signs in the user-data path.
        dirPrefix: 'gwrt update [x] & %x% space ',
        serviceOptions: { portableQuitDelayMs: 50 },
        spawnFn: (command, args, options) => {
          realCalls.push({
            command,
            args: [...args],
            env: options.env,
            windowsVerbatimArguments: options.windowsVerbatimArguments,
          });
          const child = nodeSpawn(command, args, options as Parameters<typeof nodeSpawn>[2]);
          children.push(child);
          child.once('exit', (code) => {
            exited = true;
            exitCode = code;
          });
          return child;
        },
      });

      const available = await h.service.check();
      expect(available.state).toBe('available');
      const downloaded = await h.service.download();
      expect(downloaded.state).toBe('downloaded');
      const targetPath = downloaded.downloadedPath as string;
      expect(targetPath).toContain('updates');
      expect(targetPath).toContain(' [x] & %x% space ');
      expect(h.updatesDir).toContain(' [x] & %x% space ');

      const result = await h.service.install();
      expect(result).toEqual({ ok: true });
      expect(h.service.getStatus().state).toBe('installing');

      // Helper argv passes the encoded script (no raw target path), target only via env.
      expect(realCalls).toHaveLength(1);
      const call = realCalls[0]!;
      expect(call.command.toLowerCase()).toMatch(/cmd(\.exe)?$/);
      expect(call.args.slice(0, 6)).toEqual(['/d', '/s', '/c', 'start', '""', '/b']);
      expect(call.args[6]).toContain('powershell');
      expect(call.windowsVerbatimArguments).toBe(true);
      expect(call.args.join(' ')).not.toContain(targetPath);
      expect(call.args.join(' ')).not.toContain('&');
      expect(call.args.join(' ')).not.toContain('%x%');
      expect(call.args.join(' ')).not.toContain('[x]');
      expect(call.env?.GW_UPDATE_TARGET).toBe(targetPath);
      const encodedIndex = call.args.indexOf('-EncodedCommand');
      expect(encodedIndex).toBeGreaterThan(0);
      const decoded = Buffer.from(call.args[encodedIndex + 1] ?? '', 'base64').toString('utf16le');
      expect(decoded).toBe(PORTABLE_RELAUNCH_SCRIPT);
      expect(decoded).not.toContain(targetPath);
      expect(decoded).not.toContain('[x]');
      expect(decoded).not.toContain('Start-Process');

      const markerPath = join(h.updatesDir, 'marker.txt');
      try {
        // The helper sleeps ~1.5 s, then ProcessStartInfo runs the .cmd which writes marker.txt.
        // Generous deadlines: cold PowerShell/cmd startup under loaded CI runners can take many
        // seconds even though the fixture itself does no waiting. Poll until the marker exists
        // AND contains the complete expected text (avoids reading a partially flushed file).
        await waitFor(
          () => {
            try {
              return existsSync(markerPath) && readFileSync(markerPath, 'utf8').trim() === 'ok';
            } catch {
              return false;
            }
          },
          30_000,
          'portable target marker file',
        );
        expect(readFileSync(markerPath, 'utf8').trim()).toBe('ok');
        await waitFor(() => exited, 20_000, 'PowerShell helper exit');
        expect(exitCode).toBe(0);
        expect(children).toHaveLength(1);
      } finally {
        // Never leak the spawned helper process if an assertion/timeout above failed.
        for (const child of children) {
          if (child.exitCode === null && child.signalCode === null) {
            try {
              child.kill();
            } catch {
              /* already gone */
            }
          }
        }
      }
    },
    60_000,
  );
});
