import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig, BridgeSnapshot, BridgeStatus, LiveCharacterState } from '@shared/contracts';
import { createDefaultConfig } from '../../src/main/services/configValidation';
import { BridgeService, resolveBridgeBinDir } from '../../src/main/services/bridgeService';
import {
  STALE_DISCOVERY_TMP_MS,
  cleanupStaleDiscoveryTemps,
  parseBridgeDiscovery,
  readBridgeDiscoveryFiles,
  resolveBridgeDiscoveryDir,
} from '../../src/main/services/bridgeDiscovery';
import type { ProcessProbeResult } from '../../src/main/services/gameLauncher';
import { captureEmit, fakeLogger, makeTempDir, removeTempDir } from './helpers';

const ALL_CAPS = [
  'state',
  'character-select',
  'build',
  'party',
  'inventory',
  'entities',
  'target',
  'skillbar',
  'events',
  'chat',
  'social',
  'metrics',
  'actions',
];

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, timeoutMs = 8000, label = 'condition'): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await sleep(10);
  }
}

/**
 * Test-only fetch wrapper: retries loopback connect-level failures (ETIMEDOUT/ECONNRESET)
 * that Windows can emit when the machine is heavily oversubscribed (e.g. several full vitest
 * runs in parallel). Real HTTP semantics, headers and status handling are unchanged; aborted
 * requests are never retried. Production uses the default global fetch.
 */
function retryingFetch(): typeof fetch {
  const wrapped = async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    let attempt = 0;
    for (;;) {
      try {
        return await globalThis.fetch(input, init);
      } catch (err) {
        const signal = init?.signal ?? null;
        const name = (err as { name?: string } | null)?.name ?? '';
        const causeCode = String((err as { cause?: { code?: string } } | null)?.cause?.code ?? '');
        const msg = String((err as Error | null)?.message ?? '');
        const transient =
          name !== 'AbortError' &&
          signal?.aborted !== true &&
          (causeCode === 'ETIMEDOUT' ||
            causeCode === 'ECONNRESET' ||
            causeCode === 'ECONNREFUSED' ||
            causeCode === 'UND_ERR_CONNECT_TIMEOUT' ||
            causeCode === 'UND_ERR_SOCKET' ||
            /fetch failed|connect ETIMEDOUT/i.test(msg));
        if (!transient || attempt >= 6) throw err;
        attempt += 1;
        await sleep(25 * attempt);
      }
    }
  };
  return wrapped as typeof fetch;
}

function wsEncode(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header: Buffer;
  if (len < 126) header = Buffer.from([0x81, len]);
  else if (len <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

interface RecordedRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: IncomingMessage['headers'];
  body: string;
}

type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, body: string, server: MockBridge) => void;

class MockBridge {
  readonly server: Server;
  readonly token: string;
  port = 0;
  requests: RecordedRequest[] = [];
  overrides = new Map<string, Handler>();
  wsSockets = new Set<Socket>();
  wsBuffers = new Map<Socket, Buffer>();
  wsReceived: Array<Record<string, unknown>> = [];
  wsConnections = 0;
  wsAutoHello = true;
  /** When true, REST endpoints reuse identical payloads but vary only nested updatedAt fields. */
  varyingUpdatedAt = false;
  private stampCounter = 0;
  health: Record<string, unknown> = {
    ok: true,
    processId: 4242,
    protocol: 1,
    bridgeVersion: '1.0.0',
    gwcaVersion: '4.13.1',
    capabilities: ALL_CAPS,
    startedAt: '2026-12-24T18:00:00.000Z',
    error: null,
  };
  events: Array<Record<string, unknown>> = [];
  chats: Array<Record<string, unknown>> = [];
  entities: Array<Record<string, unknown>> = [
    {
      id: 3,
      type: 'enemy',
      name: 'Target',
      primary: 1,
      secondary: 0,
      level: 20,
      hp: 500,
      maxHp: 600,
      x: 50,
      y: 0,
      distance: 50,
      alive: true,
      effects: [{ skillId: 10, remainingMs: 900 }],
    },
    {
      id: 1,
      type: 'player',
      name: 'Hero',
      primary: 1,
      secondary: 3,
      level: 20,
      hp: 480.5,
      maxHp: 600,
      x: 0,
      y: 0,
      distance: 0,
      alive: true,
      effects: [],
    },
  ];

  constructor(token: string) {
    this.token = token;
    this.server = createServer((req, res) => {
      void this.handle(req, res).catch(() => {
        try {
          if (!res.headersSent) res.writeHead(500);
          res.end();
        } catch {
          /* ignore */
        }
      });
    });
    this.server.on('upgrade', (req, socket) => this.handleUpgrade(req, socket as Socket));
  }

  async listen(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', () => resolve()));
    this.port = (this.server.address() as AddressInfo).port;
    return this;
  }

  async close(): Promise<void> {
    this.closeWs();
    this.server.closeAllConnections?.();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  private updatedAtStamp(): string {
    if (!this.varyingUpdatedAt) return '2026-12-24T18:00:00.000Z';
    this.stampCounter += 1;
    return new Date(1700000000000 + this.stampCounter * 1000).toISOString();
  }

  setOverride(method: string, path: string, handler: Handler | null): void {
    const key = `${method} ${path}`;
    if (handler) this.overrides.set(key, handler);
    else this.overrides.delete(key);
  }

  countRequests(method: string, pathName: string): number {
    return this.requests.filter((r) => r.method === method && r.path === pathName).length;
  }

  clearRequests(): void {
    this.requests = [];
  }

  sendJson(obj: unknown): void {
    // Mirror event/chat frames into the REST rings (like the real bridge) so ?since= catch-up
    // sees the same sequence; dedupe existing seq and reset on a bridge seq reset to 1.
    if (obj && typeof obj === 'object') {
      const rec = obj as { type?: unknown; data?: Record<string, unknown> };
      const seq = typeof rec.data?.seq === 'number' ? rec.data.seq : null;
      if (seq !== null && rec.type === 'event' && rec.data) {
        const existing = this.events.some((e) => e.seq === seq);
        if (existing && seq <= 1 && (this.events.at(-1)?.seq as number) > 1) this.events = [];
        if (!this.events.some((e) => e.seq === seq)) {
          this.events.push(rec.data);
          this.events.sort((a, b) => Number(a.seq) - Number(b.seq));
        }
      } else if (seq !== null && rec.type === 'chat' && rec.data) {
        const existing = this.chats.some((m) => m.seq === seq);
        if (existing && seq <= 1 && (this.chats.at(-1)?.seq as number) > 1) this.chats = [];
        if (!this.chats.some((m) => m.seq === seq)) {
          this.chats.push(rec.data);
          this.chats.sort((a, b) => Number(a.seq) - Number(b.seq));
        }
      }
    }
    const frame = wsEncode(JSON.stringify(obj));
    for (const socket of this.wsSockets) {
      try {
        socket.write(frame);
      } catch {
        /* ignore */
      }
    }
  }

  sendHello(): void {
    this.sendJson({
      type: 'hello',
      protocol: 1,
      processId: 4242,
      bridgeVersion: '1.0.0',
      gwcaVersion: '4.13.1',
      capabilities: ALL_CAPS,
      startedAt: '2026-12-24T18:00:00.000Z',
    });
  }

  closeWs(): void {
    for (const socket of this.wsSockets) {
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
    }
    this.wsSockets.clear();
  }

  writeDiscovery(dir: string, overrides: Record<string, unknown> = {}, pid = 4242): string {
    const path = join(dir, `bridge-${pid}.json`);
    const info = {
      pid,
      port: this.port,
      token: this.token,
      protocol: 1,
      bridgeVersion: '1.0.0',
      gwcaVersion: '4.13.1',
      startedAt: '2026-12-24T18:00:00.000Z',
      ...overrides,
    };
    writeFileSync(path, JSON.stringify(info), 'utf8');
    return path;
  }

  private send(res: ServerResponse, status: number, body: unknown): void {
    const text = body === null ? 'null' : JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) });
    res.end(text);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url ?? '/', 'http://localhost');
    const method = req.method ?? 'GET';
    const pathName = url.pathname;
    this.requests.push({ method, path: pathName, query: url.searchParams, headers: req.headers, body });

    const override = this.overrides.get(`${method} ${pathName}`);
    if (override) {
      override(req, res, url, body, this);
      return;
    }
    if (req.headers['x-reforged-token'] !== this.token) {
      this.send(res, 401, { ok: false, error: 'unauthorized' });
      return;
    }
    if (method === 'GET' && pathName === '/api/v1/health') {
      this.send(res, 200, this.health);
      return;
    }
    if (method === 'GET' && pathName === '/api/v1/login') {
      this.send(res, 200, { email: 'hero@example.com', characterName: 'Hero' });
      return;
    }
    if (method === 'GET' && pathName === '/api/v1/character-select') {
      this.send(res, 200, {
        currentCharacter: { uuid: 'u-1', name: 'Hero', primary: 1, secondary: 3, campaign: 'Prophecies', mapId: 140, level: 20, pvp: false },
        characters: [
          { uuid: 'u-1', name: 'Hero', primary: 1, secondary: 3, campaign: 'Prophecies', mapId: 140, level: 20, pvp: false },
          { uuid: 'u-2', name: 'Alt', primary: 5, secondary: 6, campaign: 'Factions', mapId: 500, level: 12, pvp: true },
        ],
      });
      return;
    }
    if (method === 'GET' && pathName === '/api/v1/player/state') {
      this.send(res, 200, {
        currentExperience: 100,
        level: 20,
        currentHp: 480.5,
        maxHp: 600,
        currentEnergy: 32.5,
        maxEnergy: 42,
        primaryProfession: 1,
        secondaryProfession: 3,
        posX: 1.5,
        posY: -2.5,
      });
      return;
    }
    if (method === 'GET' && pathName === '/api/v1/player/info') {
      this.send(res, 200, {
        uuid: 'u-1',
        email: 'hero@example.com',
        characterName: 'Hero',
        accountName: 'Account',
        wins: 12,
        losses: 3,
        rating: 1500,
        qualifierPoints: 4,
        rank: 2,
        tournamentRewardPoints: 9,
      });
      return;
    }
    if (method === 'GET' && pathName === '/api/v1/player/instance-info') {
      this.send(res, 200, {
        mapId: 140,
        districtNumber: 2,
        foesKilled: 5,
        foesToKill: 10,
        type: 'Explorable',
        districtRegion: 'America',
        language: 'English',
        campaign: 'Prophecies',
        continent: 'Tyria',
        region: 'Kryta',
        difficulty: 'Normal',
      });
      return;
    }
    if (method === 'GET' && pathName === '/api/v1/player/title') {
      this.send(res, 200, {
        id: 7,
        titleName: null,
        isPercentage: false,
        currentPoints: 100,
        pointsForCurrentRank: 50,
        pointsForNextRank: 200,
        tierNumber: 2,
        maxTierNumber: 5,
      });
      return;
    }
    if (method === 'GET' && pathName === '/api/v1/player/build-context') {
      this.send(res, 200, { primaryProfessionId: 1, unlockedProfessions: 5, unlockedCharacterSkills: [1, 2, 3] });
      return;
    }
    if (method === 'GET' && pathName === '/api/v1/player/build') {
      this.send(res, 200, { primary: 1, secondary: 3, attributes: [{ id: 17, basePoints: 10, totalPoints: 12 }], skills: [1, 2, 3, 4, 5, 6, 7, 8] });
      return;
    }
    if (method === 'GET' && pathName === '/api/v1/player/quest-log') {
      this.send(res, 200, { currentQuestId: 42, quests: [{ questId: 1, mapFrom: 10 }] });
      return;
    }
    if (method === 'GET' && pathName === '/api/v1/party') {
      this.send(res, 200, {
        entries: [
          {
            heroId: 0,
            heroBehavior: 'Undefined',
            build: { primary: 1, secondary: 3, attributes: [{ id: 17, basePoints: 10, totalPoints: 12 }], skills: [1, 2, 3, 4, 5, 6, 7, 8] },
          },
        ],
      });
      return;
    }
    if (method === 'GET' && pathName === '/api/v1/inventory') {
      this.send(res, 200, {
        bags: [
          { bagType: 'Inventory', items: [{ itemModelId: 101, name: 'Sword', quantity: 1 }, { itemModelId: 102, quantity: 2 }] },
          { bagType: 'Belt', items: [{ itemModelId: 201, quantity: 1 }] },
        ],
      });
      return;
    }
    if (method === 'GET' && pathName === '/api/v1/social') {
      this.send(res, 200, {
        guild: { name: 'Guild', tag: '[G]' },
        members: [{ name: 'Hero', rank: 1, online: true }],
        friends: [{ name: 'Friend', online: false }],
        updatedAt: this.updatedAtStamp(),
      });
      return;
    }
    if (method === 'GET' && pathName === '/api/v1/metrics') {
      this.send(res, 200, { pingMs: 25, gameThreadHz: 60, uptimeSeconds: 12, updatedAt: this.updatedAtStamp() });
      return;
    }
    if (method === 'GET' && pathName === '/api/v1/skillbar') {
      const slots = Array.from({ length: 8 }, (_, i) => ({ slot: i + 1, skillId: 100 + i + 1, rechargeRemainingMs: i === 0 ? null : 1500 }));
      this.send(res, 200, { slots, updatedAt: this.updatedAtStamp() });
      return;
    }
    if (method === 'GET' && pathName === '/api/v1/entities') {
      this.send(res, 200, {
        targetId: 3,
        range: Number(url.searchParams.get('range') ?? 1500),
        totalCount: this.entities.length,
        updatedAt: this.updatedAtStamp(),
        entities: this.entities,
      });
      return;
    }
    if (method === 'GET' && pathName === '/api/v1/events') {
      const since = Number(url.searchParams.get('since') ?? 0);
      const items = this.events.filter((e) => Number(e.seq) > since).slice(0, 200);
      this.send(res, 200, { latestSeq: this.events.at(-1)?.seq ?? 0, events: items });
      return;
    }
    if (method === 'GET' && pathName === '/api/v1/chat') {
      const since = Number(url.searchParams.get('since') ?? 0);
      const items = this.chats.filter((m) => Number(m.seq) > since).slice(0, 200);
      this.send(res, 200, { latestSeq: this.chats.at(-1)?.seq ?? 0, messages: items });
      return;
    }
    if (method === 'POST' && pathName === '/api/v1/player/build') {
      if (url.searchParams.get('code') === 'bad') {
        this.send(res, 400, { ok: false, error: 'invalid_code' });
      } else {
        this.send(res, 200, { ok: true });
      }
      return;
    }
    if (method === 'POST' && pathName.startsWith('/api/v1/character-select/')) {
      if (pathName.includes('unsupported')) this.send(res, 503, { ok: false, error: 'unsupported' });
      else this.send(res, 200, { ok: true });
      return;
    }
    if (method === 'POST' && pathName === '/api/v1/party') {
      this.send(res, 200, { ok: true });
      return;
    }
    this.send(res, 404, { ok: false, error: 'not_found' });
  }

  private handleUpgrade(req: IncomingMessage, socket: Socket): void {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/v1/ws' || url.searchParams.get('token') !== this.token) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const key = String(req.headers['sec-websocket-key'] ?? '');
    const accept = createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    this.wsSockets.add(socket);
    this.wsBuffers.set(socket, Buffer.alloc(0));
    this.wsConnections += 1;
    socket.on('data', (data) => this.onWsData(socket, data));
    socket.on('close', () => {
      this.wsSockets.delete(socket);
      this.wsBuffers.delete(socket);
    });
    socket.on('error', () => {
      this.wsSockets.delete(socket);
    });
    if (this.wsAutoHello) {
      setTimeout(() => {
        if (this.wsSockets.has(socket)) {
          try {
            socket.write(
              wsEncode(
                JSON.stringify({
                  type: 'hello',
                  protocol: 1,
                  processId: 4242,
                  bridgeVersion: '1.0.0',
                  gwcaVersion: '4.13.1',
                  capabilities: ALL_CAPS,
                  startedAt: '2026-12-24T18:00:00.000Z',
                }),
              ),
            );
          } catch {
            /* ignore */
          }
        }
      }, 5);
    }
  }

  private onWsData(socket: Socket, data: Buffer): void {
    const prev = this.wsBuffers.get(socket) ?? Buffer.alloc(0);
    let buf = Buffer.concat([prev, data]);
    for (;;) {
      if (buf.length < 2) break;
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) break;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) break;
        len = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      if (masked) {
        if (buf.length < offset + 4) break;
      }
      const total = offset + (masked ? 4 : 0) + len;
      if (buf.length < total) break;
      let payload = buf.subarray(offset + (masked ? 4 : 0), total);
      if (masked) {
        const mask = buf.subarray(offset, offset + 4);
        payload = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]));
      }
      if (opcode === 0x1) {
        try {
          this.wsReceived.push(JSON.parse(payload.toString('utf8')));
        } catch {
          /* ignore */
        }
      }
      buf = buf.subarray(total);
    }
    this.wsBuffers.set(socket, buf);
  }
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      await fn();
    } catch {
      /* ignore */
    }
  }
});

interface HarnessOptions {
  configPatch?: (config: AppConfig) => void;
  serviceOptions?: Record<string, unknown>;
  alive?: (pid: number) => boolean;
  discoveryOverrides?: Record<string, unknown>;
  writeDiscovery?: boolean;
  env?: NodeJS.ProcessEnv;
  pollIntervalMs?: number;
  heavyEvery?: number;
  rescanIntervalMs?: number;
  errorRescanIntervalMs?: number;
  healthTimeoutMs?: number;
  ws?: boolean;
  connect?: boolean;
  autoStart?: boolean;
}

async function createBridgeHarness(options: HarnessOptions = {}) {
  const dir = makeTempDir('gwrt-bridge-test-');
  const token = 'super-secret-token-0123456789abcdef';
  const bridge = await new MockBridge(token).listen();
  const config = createDefaultConfig();
  config.api.bridge.pollIntervalMs = options.pollIntervalMs ?? 20;
  if (options.configPatch) options.configPatch(config);
  if (options.writeDiscovery !== false) bridge.writeDiscovery(dir, options.discoveryOverrides ?? {}, 4242);
  const log = fakeLogger();
  const { events, emit } = captureEmit();
  const service = new BridgeService({
    getConfig: () => config,
    emit,
    logger: log,
    discoveryDir: dir,
    binDir: join(dir, 'bin'),
    env: { ...process.env, ...(options.env ?? {}) },
    isPidAlive: options.alive ?? (() => true),
    fetchFn: retryingFetch(),
    healthTimeoutMs: options.healthTimeoutMs ?? 3000,
    requestTimeoutMs: 10000,
    actionTimeoutMs: 10000,
    rescanIntervalMs: options.rescanIntervalMs ?? 100,
    errorRescanIntervalMs: options.errorRescanIntervalMs ?? 100,
    wsReconnectMinMs: 40,
    wsReconnectMaxMs: 160,
    heavyEvery: options.heavyEvery ?? 5,
    minPollIntervalMs: 20,
    injectTimeoutMs: 2000,
    discoveryPollMs: 3000,
    discoveryPollIntervalMs: 10,
    WebSocketImpl: options.ws === false ? null : undefined,
    ...(options.serviceOptions ?? {}),
  });
  service.init();
  if (options.autoStart !== false) service.start();
  cleanups.push(async () => {
    service.dispose();
    await bridge.close();
    removeTempDir(dir);
  });
  if (options.connect !== false && options.autoStart !== false) {
    await waitFor(() => service.getSnapshot().status.state === 'connected', 8000, 'bridge connected');
  }
  return { service, bridge, dir, config, log, events, token };
}

function statusEvents(events: Array<{ event: string; payload: unknown }>): BridgeStatus[] {
  return events.filter((e) => e.event === 'bridge:status').map((e) => e.payload as BridgeStatus);
}

function snapshotEvents(events: Array<{ event: string; payload: unknown }>): BridgeSnapshot[] {
  return events.filter((e) => e.event === 'bridge:snapshot').map((e) => e.payload as BridgeSnapshot);
}

function samplePartyLoadout() {
  return {
    entries: [
      {
        heroId: 1,
        heroBehavior: 'Fight',
        build: {
          primary: 1,
          secondary: 2,
          attributes: [{ id: 17, basePoints: 10, totalPoints: 12 }],
          skills: [1, 2, 3, 4, 5, 6, 7, 8],
        },
      },
    ],
  };
}

describe('bridge discovery helpers', () => {
  it('parses/validates discovery files and ignores malformed entries', () => {
    const dir = makeTempDir('gwrt-bridge-disc-');
    cleanups.push(() => removeTempDir(dir));
    writeFileSync(
      join(dir, 'bridge-123.json'),
      JSON.stringify({ pid: 123, port: 5181, token: 'abc', protocol: 1, bridgeVersion: '1.0.0', gwcaVersion: '4.13.1', startedAt: 'x' }),
    );
    writeFileSync(join(dir, 'bridge-124.json'), JSON.stringify({ pid: -1, port: 5181, token: 'abc', protocol: 1 }));
    writeFileSync(join(dir, 'bridge-125.json'), '{broken');
    writeFileSync(join(dir, 'bridge-126.json'), JSON.stringify({ pid: 126, port: 5182, token: 'future', protocol: 2 }));
    writeFileSync(join(dir, 'not-a-discovery.json'), JSON.stringify({ pid: 1, port: 1, token: 'x', protocol: 1 }));
    const files = readBridgeDiscoveryFiles(dir);
    expect(files.map((f) => f.info?.pid ?? null).sort()).toEqual([123, null, null, null]);
    expect(files.find((f) => f.info?.pid === 123)?.info).toMatchObject({ port: 5181, token: 'abc', protocol: 1, bridgeVersion: '1.0.0' });
    expect(files.find((f) => f.path.endsWith('bridge-126.json'))).toMatchObject({ info: null, unsupported: true });
    expect(parseBridgeDiscovery({ pid: 1, port: 70000, token: 'x', protocol: 1 }, 'p', 'f')).toBeNull();
    expect(parseBridgeDiscovery({ pid: 1, port: 5000, token: '', protocol: 1 }, 'p', 'f')).toBeNull();
    expect(parseBridgeDiscovery({ pid: 1, port: 5000, token: 'x', protocol: 2 }, 'p', 'f')).toBeNull();
  });

  it('cleans only stale discovery temp leftovers and keeps fresh/unrelated files', () => {
    const dir = makeTempDir('gwrt-bridge-tmp-');
    cleanups.push(() => removeTempDir(dir));
    const stale = join(dir, '.bridge-4242.deadbeef.tmp');
    const fresh = join(dir, '.bridge-4242.cafebabe.tmp');
    const unrelated = join(dir, 'notes.tmp');
    writeFileSync(stale, 'token=secret');
    writeFileSync(fresh, 'token=secret');
    writeFileSync(unrelated, 'keep');
    const now = Date.now();
    const old = new Date(now - STALE_DISCOVERY_TMP_MS - 5_000);
    utimesSync(stale, old, old);
    expect(cleanupStaleDiscoveryTemps(dir, STALE_DISCOVERY_TMP_MS, now)).toBe(1);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(unrelated)).toBe(true);
  });

  it('resolves discovery/bin directories from env, packaged resources and dev repo root', () => {
    expect(resolveBridgeDiscoveryDir({ GW_REFORGED_BRIDGE_DIR: ' C:\\tmp\\bridge ' } as NodeJS.ProcessEnv)).toBe('C:\\tmp\\bridge');
    expect(resolveBridgeDiscoveryDir({ LOCALAPPDATA: 'C:\\Users\\X\\AppData\\Local' } as NodeJS.ProcessEnv)).toBe(
      join('C:\\Users\\X\\AppData\\Local', 'GW Reforged Tool', 'bridge'),
    );
    expect(resolveBridgeBinDir({ env: { GW_REFORGED_BRIDGE_BIN_DIR: 'C:\\bin' } as NodeJS.ProcessEnv, isPackaged: true })).toBe('C:\\bin');
    expect(resolveBridgeBinDir({ env: {} as NodeJS.ProcessEnv, isPackaged: true, resourcesPath: 'C:\\App\\resources' })).toBe(
      join('C:\\App\\resources', 'bridge'),
    );
    expect(resolveBridgeBinDir({ env: {} as NodeJS.ProcessEnv, isPackaged: false, repoRoot: 'C:\\repo' })).toBe(
      join('C:\\repo', 'native', 'dist', 'win-x86'),
    );
  });
});

describe('BridgeService – discovery, connection & lifecycle', () => {
  it('connects to a discovered bridge, probes health and exposes the snapshot/status', async () => {
    const h = await createBridgeHarness();
    const snap = h.service.getSnapshot();
    expect(snap.status).toMatchObject({
      state: 'connected',
      baseUrl: h.bridge.baseUrl,
      port: h.bridge.port,
      pid: 4242,
      protocol: 1,
      bridgeVersion: '1.0.0',
      gwcaVersion: '4.13.1',
      error: null,
    });
    expect(snap.status.capabilities).toEqual(ALL_CAPS);
    expect(snap.health).toMatchObject({ processId: 4242, protocol: 1, bridgeVersion: '1.0.0', gwcaVersion: '4.13.1', capabilities: ALL_CAPS });
    expect(statusEvents(h.events).map((s) => s.state)).toContain('connected');
    expect(snapshotEvents(h.events).at(-1)?.status.state).toBe('connected');
    expect(h.log.infos.some((l) => /Connected to ReforgedBridge on port/.test(l))).toBe(true);
  });

  it('cleans stale discovery entries (dead pid, 401 token) and malformed files, then connects to the valid one', async () => {
    const dir = makeTempDir('gwrt-bridge-stale-');
    const alive = new Set<number>([4242]);
    const bridge = await new MockBridge('real-token').listen();
    cleanups.push(async () => {
      await bridge.close();
      removeTempDir(dir);
    });
    // Dead pid
    writeFileSync(join(dir, 'bridge-1001.json'), JSON.stringify({ pid: 1001, port: 5190, token: 'x', protocol: 1 }));
    // Same port as the valid bridge, lower pid → probed first, 401 → cleaned.
    writeFileSync(join(dir, 'bridge-1002.json'), JSON.stringify({ pid: 1002, port: bridge.port, token: 'wrong-token', protocol: 1 }));
    alive.add(1002);
    // Malformed
    writeFileSync(join(dir, 'bridge-1004.json'), '{broken');
    // Valid candidate
    writeFileSync(join(dir, 'bridge-4242.json'), JSON.stringify({ pid: 4242, port: bridge.port, token: 'real-token', protocol: 1 }));

    const config = createDefaultConfig();
    config.api.bridge.pollIntervalMs = 20;
    const log = fakeLogger();
    const { emit } = captureEmit();
    const service = new BridgeService({
      getConfig: () => config,
      emit,
      logger: log,
      discoveryDir: dir,
      env: { ...process.env },
      isPidAlive: (pid) => alive.has(pid),
      fetchFn: retryingFetch(),
      healthTimeoutMs: 5000,
      requestTimeoutMs: 10000,
      rescanIntervalMs: 500,
      minPollIntervalMs: 20,
      WebSocketImpl: null,
    });
    service.init();
    service.start();
    cleanups.push(() => service.dispose());
    await waitFor(() => service.getSnapshot().status.state === 'connected', 8000, 'valid candidate connected');
    expect(existsSync(join(dir, 'bridge-1001.json'))).toBe(false);
    expect(existsSync(join(dir, 'bridge-1002.json'))).toBe(false); // 401 cleaned
    expect(existsSync(join(dir, 'bridge-1004.json'))).toBe(false); // malformed cleaned
    expect(existsSync(join(dir, 'bridge-4242.json'))).toBe(true); // valid file retained
    expect(service.getSnapshot().status).toMatchObject({ state: 'connected', pid: 4242, port: bridge.port });
  });

  it('keeps a discovery entry whose health probe times out and retries on a later rescan', async () => {
    const dir = makeTempDir('gwrt-bridge-timeout-');
    const hanging = await new MockBridge('hang-token').listen();
    hanging.setOverride('GET', '/api/v1/health', () => {
      /* never respond */
    });
    cleanups.push(async () => {
      await hanging.close();
      removeTempDir(dir);
    });
    const file = join(dir, 'bridge-1003.json');
    writeFileSync(file, JSON.stringify({ pid: 1003, port: hanging.port, token: 'hang-token', protocol: 1 }));
    const config = createDefaultConfig();
    const { emit } = captureEmit();
    const service = new BridgeService({
      getConfig: () => config,
      emit,
      logger: fakeLogger(),
      discoveryDir: dir,
      env: { ...process.env },
      isPidAlive: () => true,
      fetchFn: retryingFetch(),
      healthTimeoutMs: 1000,
      requestTimeoutMs: 5000,
      rescanIntervalMs: 400,
      minPollIntervalMs: 20,
      WebSocketImpl: null,
    });
    service.init();
    service.start();
    cleanups.push(() => service.dispose());
    await waitFor(() => service.getSnapshot().status.state === 'unavailable', 8000, 'unavailable after timeout');
    // A timeout is inconclusive: the discovery file must stay and be retried.
    expect(existsSync(file)).toBe(true);
    hanging.setOverride('GET', '/api/v1/health', null);
    await waitFor(() => service.getSnapshot().status.state === 'connected', 8000, 'connected on later rescan after timeout');
    expect(existsSync(file)).toBe(true);
    // Reaching connected after the timeout proves a later rescan retried the retained file.
  });

  it('keeps a discovery entry on HTTP 5xx and connects on a later rescan', async () => {
    const dir = makeTempDir('gwrt-bridge-5xx-');
    const bridge = await new MockBridge('retry-token').listen();
    cleanups.push(async () => {
      await bridge.close();
      removeTempDir(dir);
    });
    const file = bridge.writeDiscovery(dir, {}, 4242);
    bridge.setOverride('GET', '/api/v1/health', (_req, res) => {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'starting' }));
    });
    const config = createDefaultConfig();
    const { emit } = captureEmit();
    const service = new BridgeService({
      getConfig: () => config,
      emit,
      logger: fakeLogger(),
      discoveryDir: dir,
      env: { ...process.env },
      isPidAlive: () => true,
      fetchFn: retryingFetch(),
      healthTimeoutMs: 5000,
      requestTimeoutMs: 10000,
      rescanIntervalMs: 200,
      minPollIntervalMs: 20,
      WebSocketImpl: null,
    });
    service.init();
    service.start();
    cleanups.push(() => service.dispose());
    await waitFor(() => service.getSnapshot().status.state === 'unavailable', 8000, 'unavailable while bridge returns 503');
    expect(existsSync(file)).toBe(true);
    bridge.setOverride('GET', '/api/v1/health', null);
    await waitFor(() => service.getSnapshot().status.state === 'connected', 8000, 'connected on later rescan after 503');
    expect(existsSync(file)).toBe(true);
    // Reaching connected after the 503 proves a later rescan retried the retained file.
  });

  it('keeps future-protocol discovery files and cleans stale temp leftovers without leaking tokens', async () => {
    const dir = makeTempDir('gwrt-bridge-future-');
    const futureToken = 'future-protocol-secret-token-0123456789';
    const tmpToken = 'tmp-secret-token-0123456789abcdef';
    const futureFile = join(dir, 'bridge-9999.json');
    const oldTmp = join(dir, '.bridge-9999.deadbeef.tmp');
    const freshTmp = join(dir, '.bridge-8888.cafebabe.tmp');
    writeFileSync(
      futureFile,
      JSON.stringify({ pid: 9999, port: 5199, token: futureToken, protocol: 2, bridgeVersion: '2.0.0', startedAt: '2030-01-01T00:00:00.000Z' }),
    );
    writeFileSync(oldTmp, JSON.stringify({ token: tmpToken }));
    writeFileSync(freshTmp, JSON.stringify({ token: tmpToken }));
    const old = new Date(Date.now() - STALE_DISCOVERY_TMP_MS - 5_000);
    utimesSync(oldTmp, old, old);

    const config = createDefaultConfig();
    const log = fakeLogger();
    const { events, emit } = captureEmit();
    const service = new BridgeService({
      getConfig: () => config,
      emit,
      logger: log,
      discoveryDir: dir,
      env: { ...process.env },
      isPidAlive: () => true,
      fetchFn: retryingFetch(),
      healthTimeoutMs: 5000,
      requestTimeoutMs: 10000,
      rescanIntervalMs: 500,
      minPollIntervalMs: 20,
      WebSocketImpl: null,
    });
    service.init();
    service.start();
    cleanups.push(() => {
      service.dispose();
      removeTempDir(dir);
    });
    await waitFor(() => !existsSync(oldTmp), 5000, 'stale tmp removed');
    await waitFor(() => service.getSnapshot().status.state === 'unavailable', 5000, 'future protocol ignored');
    await sleep(120);
    expect(existsSync(oldTmp)).toBe(false);
    expect(existsSync(freshTmp)).toBe(true);
    expect(existsSync(futureFile)).toBe(true);
    expect(service.getSnapshot().status).toMatchObject({ state: 'unavailable', baseUrl: null, pid: null });
    const leakText = JSON.stringify({ snap: service.getSnapshot(), events, log: [...log.infos, ...log.warns, ...log.errors] });
    expect(leakText).not.toContain(futureToken);
    expect(leakText).not.toContain(tmpToken);
  });

  it('prefers the candidate whose pid matches the running Gw.exe, else the lowest port', async () => {
    const dirLow = makeTempDir('gwrt-bridge-pref-');
    const tokenA = 'token-a';
    const tokenB = 'token-b';
    const bridgeA = await new MockBridge(tokenA).listen(); // lower/higher port depends; allocate accordingly
    const bridgeB = await new MockBridge(tokenB).listen();
    cleanups.push(async () => {
      await bridgeA.close();
      await bridgeB.close();
      removeTempDir(dirLow);
    });
    // Candidate A pid 1111, candidate B pid 2222. Ensure distinct ports; order by port.
    const low = bridgeA.port <= bridgeB.port ? bridgeA : bridgeB;
    const high = bridgeA.port <= bridgeB.port ? bridgeB : bridgeA;
    const lowToken = low === bridgeA ? tokenA : tokenB;
    const highToken = high === bridgeA ? tokenA : tokenB;
    const lowPid = 1111;
    const highPid = 2222;
    writeFileSync(join(dirLow, `bridge-${lowPid}.json`), JSON.stringify({ pid: lowPid, port: low.port, token: lowToken, protocol: 1 }));
    writeFileSync(join(dirLow, `bridge-${highPid}.json`), JSON.stringify({ pid: highPid, port: high.port, token: highToken, protocol: 1 }));

    // No running pid match → lowest port chosen.
    const config = createDefaultConfig();
    config.api.bridge.pollIntervalMs = 20;
    const makeService = (runningPid: number | null) => {
      const { emit } = captureEmit();
      const svc = new BridgeService({
        getConfig: () => config,
        emit,
        logger: fakeLogger(),
        discoveryDir: dirLow,
        env: { ...process.env },
        isPidAlive: () => true,
        fetchFn: retryingFetch(),
        getGameStatus: () =>
          runningPid === null
            ? { state: 'stopped', pid: null, executablePath: null, startedAt: null, external: false, characterName: null, autoRestarts: 0 }
            : { state: 'running', pid: runningPid, executablePath: null, startedAt: null, external: true, characterName: null, autoRestarts: 0 },
        healthTimeoutMs: 5000,
        requestTimeoutMs: 10000,
        rescanIntervalMs: 500,
        minPollIntervalMs: 20,
        WebSocketImpl: null,
      });
      svc.init();
      svc.start();
      cleanups.push(() => svc.dispose());
      return svc;
    };
    const first = makeService(null);
    await waitFor(() => first.getSnapshot().status.state === 'connected', 8000, 'lowest port connected');
    expect(first.getSnapshot().status).toMatchObject({ pid: lowPid, port: low.port });

    // Running Gw.exe pid matches the higher-port candidate → preferred even though port is higher.
    const second = makeService(highPid);
    await waitFor(() => second.getSnapshot().status.state === 'connected', 8000, 'pid matching candidate connected');
    expect(second.getSnapshot().status).toMatchObject({ pid: highPid, port: high.port });
    expect(second.getSnapshot().status.baseUrl).toBe(high.baseUrl);
  });

  it('health ok:false sets error status with empty capabilities, retries every error interval and recovers', async () => {
    const h = await createBridgeHarness({ connect: false, autoStart: false, errorRescanIntervalMs: 1500 });
    h.bridge.health = { ...h.bridge.health, ok: false, error: 'GWCA_Initialize failed', capabilities: [] };
    h.service.start();
    await waitFor(() => h.service.getSnapshot().status.state === 'error', 8000, 'error status');
    const snap = h.service.getSnapshot();
    expect(snap.status).toMatchObject({ state: 'error', error: 'GWCA_Initialize failed', capabilities: [], pid: 4242 });
    expect(snap.health).toBeNull();
    expect(snap.playerState).toBeNull();
    expect(statusEvents(h.events).some((s) => s.state === 'error')).toBe(true);

    // No rapid discovery loop while in error; timer retries only after errorRescanIntervalMs.
    const healthCallsBefore = h.bridge.countRequests('GET', '/api/v1/health');
    await sleep(200);
    expect(h.bridge.countRequests('GET', '/api/v1/health')).toBe(healthCallsBefore);

    // Flip health to ok and wait for retry → connected.
    h.bridge.health = { ...h.bridge.health, ok: true, error: null, capabilities: ALL_CAPS };
    await waitFor(() => h.service.getSnapshot().status.state === 'connected', 8000, 'recovered connected');
    expect(h.service.getSnapshot().status.capabilities).toEqual(ALL_CAPS);
  });

  it('is disabled for api.mode off and env GW_REFORGED_DISABLE_BRIDGE=1 (no polling/injection)', async () => {
    const h1 = await createBridgeHarness({ connect: false, configPatch: (c) => (c.api.mode = 'off') });
    await sleep(120);
    expect(h1.service.getSnapshot().status.state).toBe('unavailable');
    expect(h1.bridge.requests).toHaveLength(0);
    expect(await h1.service.inject()).toMatchObject({ ok: false, error: expect.stringMatching(/disabled/i) });

    const h2 = await createBridgeHarness({ connect: false, env: { GW_REFORGED_DISABLE_BRIDGE: '1' } });
    await sleep(120);
    expect(h2.service.getSnapshot().status.state).toBe('unavailable');
    expect(h2.bridge.requests).toHaveLength(0);
    expect(h2.service.shouldAutoInject()).toBe(false);
    expect(await h2.service.inject()).toMatchObject({ ok: false, error: expect.stringMatching(/disabled/i) });
  });

  it('api.bridge.enabled=false disables discovery/polling/actions and reacts to toggling', async () => {
    const h = await createBridgeHarness({ connect: false, configPatch: (c) => (c.api.bridge.enabled = false) });
    await sleep(200);
    expect(h.bridge.requests).toHaveLength(0);
    const snap = h.service.getSnapshot();
    expect(snap.status).toMatchObject({ state: 'unavailable', error: null });
    expect(snap.playerState).toBeNull();
    expect(snap.events).toEqual([]);
    expect(h.service.shouldAutoInject()).toBe(false);
    expect(h.service.isServiceAllowed()).toBe(false);
    expect(await h.service.inject()).toEqual({ ok: false, error: 'ReforgedBridge is disabled' });
    expect(await h.service.applyBuild({ code: 'abc' })).toEqual({ ok: false, error: 'ReforgedBridge is disabled' });
    expect(await h.service.setCharacter({ identifier: 'Hero' })).toEqual({ ok: false, error: 'ReforgedBridge is disabled' });
    expect(await h.service.setPartyLoadout({ loadout: samplePartyLoadout() })).toEqual({
      ok: false,
      error: 'ReforgedBridge is disabled',
    });
    const disabledRescan = await h.service.rescan();
    expect(disabledRescan.status).toMatchObject({ state: 'unavailable', error: null });
    expect(disabledRescan.login).toBeNull();
    expect(h.bridge.requests).toHaveLength(0);

    // Toggle on → normal discovery/connect/actions work again.
    h.config.api.bridge.enabled = true;
    h.service.onConfigChanged();
    await waitFor(() => h.service.getSnapshot().status.state === 'connected', 8000, 'connected after enabling');
    expect(h.service.shouldAutoInject()).toBe(true);
    expect(h.service.isServiceAllowed()).toBe(true);
    await waitFor(
      () => {
        const s = h.service.getSnapshot();
        return s.playerState !== null && s.party !== null && s.inventory !== null && s.social !== null;
      },
      8000,
      'data populated after enabling',
    );

    // Toggle off while connected → WS/polling stop, snapshot data resets, actions fail cleanly.
    h.config.api.bridge.enabled = false;
    h.service.onConfigChanged();
    await waitFor(() => h.service.getSnapshot().status.state === 'unavailable', 3000, 'unavailable after disabling');
    await sleep(150);
    const requestsAfterDisable = h.bridge.requests.length;
    await sleep(250);
    expect(h.bridge.requests.length).toBe(requestsAfterDisable);
    const offSnap = h.service.getSnapshot();
    expect(offSnap.status).toMatchObject({ state: 'unavailable', error: null });
    expect(offSnap.health).toBeNull();
    expect(offSnap.login).toBeNull();
    expect(offSnap.playerState).toBeNull();
    expect(offSnap.party).toBeNull();
    expect(offSnap.events).toEqual([]);
    expect(offSnap.chat).toEqual([]);
    expect(offSnap.updatedAt).toBeNull();
    expect(await h.service.applyBuild({ code: 'abc' })).toEqual({ ok: false, error: 'ReforgedBridge is disabled' });
    expect(await h.service.inject()).toEqual({ ok: false, error: 'ReforgedBridge is disabled' });
    expect((await h.service.rescan()).status.state).toBe('unavailable');
    expect(statusEvents(h.events).map((s) => s.state)).toEqual(expect.arrayContaining(['unavailable', 'connected']));
  });

  it('reacts to api.mode switching bridge ↔ off without polling while inactive', async () => {
    const h = await createBridgeHarness({ ws: false, pollIntervalMs: 30 });
    await waitFor(() => h.service.getSnapshot().status.state === 'connected', 8000, 'connected');
    // Bridge mode keeps the service active.
    h.config.api.mode = 'bridge';
    h.service.onConfigChanged();
    await sleep(80);
    expect(h.service.getSnapshot().status.state).toBe('connected');
    expect(h.bridge.countRequests('GET', '/api/v1/health')).toBeGreaterThan(0);

    // Switch to off → inactive, polling stops, status unavailable.
    h.config.api.mode = 'off';
    h.service.onConfigChanged();
    await waitFor(() => h.service.getSnapshot().status.state === 'unavailable', 3000, 'inactive unavailable');
    await sleep(150); // let any in-flight request/abort settle
    const requestsAfterDisable = h.bridge.requests.length;
    await sleep(250);
    expect(h.bridge.requests.length).toBe(requestsAfterDisable);
    expect(await h.service.rescan()).toMatchObject({ status: { state: 'unavailable' } });

    // Staying in off → still inactive (no polling, no actions).
    h.service.onConfigChanged();
    await sleep(150);
    const requestsAfterOff = h.bridge.requests.length;
    await sleep(150);
    expect(h.bridge.requests.length).toBe(requestsAfterOff);
    expect(await h.service.inject()).toMatchObject({ ok: false, error: expect.stringMatching(/disabled/i) });

    // Back to bridge → scanning then reconnects.
    h.config.api.mode = 'bridge';
    h.service.onConfigChanged();
    await waitFor(() => h.service.getSnapshot().status.state === 'connected', 8000, 'reconnected after mode bridge');
    expect(statusEvents(h.events).map((s) => s.state)).toEqual(expect.arrayContaining(['connected', 'unavailable', 'scanning']));
  });

  it('dispose stops timers/requests/WS and keeps the frozen snapshot', async () => {
    const h = await createBridgeHarness({ pollIntervalMs: 2000, ws: false });
    await waitFor(
      () =>
        h.service.getSnapshot().social !== null &&
        h.service.getSnapshot().health !== null &&
        h.bridge.countRequests('GET', '/api/v1/health') >= 1,
      8000,
      'initial slow batch complete',
    );
    await sleep(50);
    h.bridge.clearRequests();
    h.service.dispose();
    const statusCountAfterDispose = statusEvents(h.events).length;
    const snapshotCountAfterDispose = snapshotEvents(h.events).length;
    // Config callbacks arriving after dispose must be ignored (no status/snapshot/network activity).
    h.config.api.bridge.enabled = false;
    h.service.onConfigChanged();
    h.config.api.mode = 'off';
    h.service.onConfigChanged();
    h.config.api.bridge.enabled = true;
    h.config.api.mode = 'bridge';
    h.service.onConfigChanged();
    await sleep(300);
    expect(h.bridge.requests).toHaveLength(0);
    expect(statusEvents(h.events).length).toBe(statusCountAfterDispose);
    expect(snapshotEvents(h.events).length).toBe(snapshotCountAfterDispose);
    expect(h.service.getSnapshot().status.state).toBe('connected'); // frozen snapshot after dispose
  });
});

describe('BridgeService – REST normalization & polling', () => {
  it('normalizes all Stufe-1 endpoints, inventory summary and slow batch on connect', async () => {
    const h = await createBridgeHarness({ ws: false, pollIntervalMs: 25, heavyEvery: 5 });
    await waitFor(() => {
      const s = h.service.getSnapshot();
      return s.login !== null && s.party !== null && s.inventory !== null && s.social !== null && s.metrics !== null && s.entities !== null && s.skillbar !== null && s.title !== null && s.info !== null && s.instance !== null && s.buildContext !== null && s.questLog !== null;
    }, 8000, 'all slow-batch data populated');
    const snap = h.service.getSnapshot();
    expect(snap.login).toEqual({ email: 'hero@example.com', characterName: 'Hero' });
    expect(snap.currentCharacter).toMatchObject({ uuid: 'u-1', name: 'Hero', primary: 1, secondary: 3, campaign: 'Prophecies', mapId: 140, level: 20, pvp: false });
    expect(snap.characters.map((c) => c.name)).toEqual(['Hero', 'Alt']);
    expect(snap.playerState).toMatchObject({ level: 20, currentHp: 480.5, maxHp: 600, posX: 1.5, posY: -2.5 });
    expect(snap.info).toMatchObject({ uuid: 'u-1', email: 'hero@example.com', characterName: 'Hero', accountName: 'Account', rating: 1500 });
    expect(snap.instance).toMatchObject({ mapId: 140, type: 'Explorable', campaign: 'Prophecies', difficulty: 'Normal' });
    expect(snap.title).toMatchObject({ id: 7, titleName: null, tierNumber: 2, maxTierNumber: 5 });
    expect(snap.buildContext).toEqual({ primaryProfessionId: 1, unlockedProfessions: 5, unlockedCharacterSkills: [1, 2, 3] });
    expect(snap.questLog).toEqual({ currentQuestId: 42, quests: [{ questId: 1, mapFrom: 10 }] });
    expect(snap.party?.entries).toHaveLength(1);
    expect(snap.party?.entries[0]).toMatchObject({ heroId: 0, heroBehavior: 'Undefined' });
    expect(snap.party?.entries[0].build.skills).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    // Full wire inventory is normalized to the Electron summary shape.
    expect(snap.inventory).toEqual({
      bagCount: 2,
      itemCount: 3,
      bags: [
        { type: 'Inventory', itemCount: 2 },
        { type: 'Belt', itemCount: 1 },
      ],
    });
    // Item slots are exposed separately; unnamed slots are kept with name: null (summary shape unchanged).
    expect(snap.inventoryItems).toEqual([
      { name: 'Sword', quantity: 1 },
      { name: null, quantity: 2 },
      { name: null, quantity: 1 },
    ]);
    expect(snap.entities?.targetId).toBe(3);
    expect(snap.entities?.entities.map((e) => e.id)).toEqual([3, 1]);
    expect(snap.skillbar?.slots).toHaveLength(8);
    expect(snap.skillbar?.slots[0]).toEqual({ slot: 1, skillId: 101, rechargeRemainingMs: null });
    expect(snap.social).toMatchObject({ guild: { name: 'Guild', tag: '[G]' }, friends: [{ name: 'Friend', online: false }] });
    expect(snap.metrics).toMatchObject({ pingMs: 25, gameThreadHz: 60, uptimeSeconds: 12 });
    expect(snap.updatedAt).not.toBeNull();

    for (const path of [
      '/api/v1/login',
      '/api/v1/character-select',
      '/api/v1/player/info',
      '/api/v1/player/instance-info',
      '/api/v1/player/title',
      '/api/v1/player/build-context',
      '/api/v1/player/build',
      '/api/v1/player/quest-log',
      '/api/v1/party',
      '/api/v1/inventory',
      '/api/v1/social',
      '/api/v1/health',
    ]) {
      expect(h.bridge.countRequests('GET', path), `missing slow-batch GET ${path}`).toBeGreaterThanOrEqual(1);
    }
    // Entities request carries the configured range/limit.
    const entReq = h.bridge.requests.find((r) => r.path === '/api/v1/entities');
    expect(entReq?.query.get('range')).toBe('1500');
    expect(entReq?.query.get('limit')).toBe('200');

    // Slow batch runs every 5 cycles: wait for a second slow batch to finish its last data path.
    await waitFor(() => h.bridge.countRequests('GET', '/api/v1/login') >= 2, 8000, 'second slow batch start');
    await waitFor(() => h.bridge.countRequests('GET', '/api/v1/social') >= 2, 8000, 'second slow batch social');
  });

  it('503/null optional endpoints become null fields and never disconnect; only health failures disconnect', async () => {
    const h = await createBridgeHarness({ ws: false, pollIntervalMs: 25, heavyEvery: 1 });
    const nullRoute = (_req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end('null');
    };
    h.bridge.setOverride('GET', '/api/v1/player/title', nullRoute);
    h.bridge.setOverride('GET', '/api/v1/party', nullRoute);
    h.bridge.setOverride('GET', '/api/v1/inventory', nullRoute);
    h.bridge.setOverride('GET', '/api/v1/social', nullRoute);
    h.bridge.setOverride('GET', '/api/v1/entities', nullRoute);
    await waitFor(() => {
      const s = h.service.getSnapshot();
      return s.login !== null && s.title === null && s.party === null && s.inventory === null && s.inventoryItems === null && s.social === null && s.entities === null;
    }, 8000, 'optional fields null');
    expect(h.service.getSnapshot().status.state).toBe('connected');
    expect(h.service.getSnapshot().login).not.toBeNull();
    expect(h.service.getSnapshot().inventoryItems).toBeNull();
  });

  it('emits bridge:snapshot only when data/status changes (ignores updatedAt) and bridge:status on change', async () => {
    const h = await createBridgeHarness({ ws: false, pollIntervalMs: 25, heavyEvery: 50 });
    await waitFor(() => {
      const s = h.service.getSnapshot();
      return s.playerState !== null && s.login !== null && s.party !== null && s.inventory !== null && s.social !== null && s.title !== null && s.entities !== null && s.skillbar !== null && s.metrics !== null && s.health !== null;
    }, 8000, 'all data populated');
    // Wait until a poll cycle *after* the initial slow batch has started, proving the first
    // snapshot/status emit is complete and no delayed emit can race the measurement below.
    const healthIdx = h.bridge.requests.findIndex((r) => r.path === '/api/v1/health');
    await waitFor(
      () => healthIdx < 0 || h.bridge.requests.slice(healthIdx + 1).some((r) => r.path === '/api/v1/events'),
      8000,
      'poll cycle after initial slow batch',
    );
    await sleep(40);
    const snapshotsBefore = snapshotEvents(h.events).length;
    const statusesBefore = statusEvents(h.events).length;
    await sleep(220); // several unchanged poll cycles (no slow batch within 50 cycles)
    expect(snapshotEvents(h.events).length).toBe(snapshotsBefore);
    expect(statusEvents(h.events).length).toBe(statusesBefore);

    h.bridge.setOverride('GET', '/api/v1/player/state', (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ currentHp: 123, level: 21, maxHp: 600 }));
    });
    await waitFor(() => h.service.getSnapshot().playerState?.currentHp === 123, 8000, 'state change applied');
    await waitFor(() => snapshotEvents(h.events).length > snapshotsBefore, 8000, 'snapshot emitted for state change');
    expect(snapshotEvents(h.events).length).toBe(snapshotsBefore + 1);
    expect(snapshotEvents(h.events).at(-1)?.playerState?.currentHp).toBe(123);
  });

  it('does not emit snapshots when only nested updatedAt fields change (REST)', async () => {
    const h = await createBridgeHarness({ ws: false, pollIntervalMs: 30, heavyEvery: 1 });
    await waitFor(
      () => {
        const s = h.service.getSnapshot();
        return (
          s.playerState !== null &&
          s.login !== null &&
          s.party !== null &&
          s.inventory !== null &&
          s.social !== null &&
          s.title !== null &&
          s.entities !== null &&
          s.skillbar !== null &&
          s.metrics !== null &&
          s.health !== null &&
          h.bridge.countRequests('GET', '/api/v1/social') >= 2
        );
      },
      8000,
      'initial polling settled',
    );
    await sleep(80);
    const snapshotsBefore = snapshotEvents(h.events).length;
    const healthBefore = h.bridge.countRequests('GET', '/api/v1/health');
    const socialBefore = h.bridge.countRequests('GET', '/api/v1/social');
    h.bridge.varyingUpdatedAt = true;
    await waitFor(
      () =>
        h.bridge.countRequests('GET', '/api/v1/health') >= healthBefore + 2 &&
        h.bridge.countRequests('GET', '/api/v1/social') >= socialBefore + 2,
      8000,
      'cycles with varying updatedAt',
    );
    await sleep(80);
    expect(snapshotEvents(h.events).length).toBe(snapshotsBefore);
    expect(statusEvents(h.events).length).toBeGreaterThan(0);
  });

  it('disconnects after 2 consecutive health failures, resets data to null and emits status+snapshot', async () => {
    const h = await createBridgeHarness({ ws: false, pollIntervalMs: 25, heavyEvery: 1, rescanIntervalMs: 5000, errorRescanIntervalMs: 5000 });
    await waitFor(() => {
      const s = h.service.getSnapshot();
      return s.login !== null && s.playerState !== null && s.party !== null;
    }, 8000, 'populated');
    h.bridge.setOverride('GET', '/api/v1/health', (_req, res) => {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'GWCA closed' }));
    });
    await waitFor(() => h.service.getSnapshot().status.state === 'unavailable' || h.service.getSnapshot().status.state === 'error', 8000, 'disconnected after 2 health failures');
    const snap = h.service.getSnapshot();
    expect(['unavailable', 'error']).toContain(snap.status.state);
    expect(snap.status.error).toMatch(/GWCA closed|HTTP 503/);
    expect(snap.health).toBeNull();
    expect(snap.login).toBeNull();
    expect(snap.currentCharacter).toBeNull();
    expect(snap.characters).toEqual([]);
    expect(snap.playerState).toBeNull();
    expect(snap.party).toBeNull();
    expect(snap.inventory).toBeNull();
    expect(snap.inventoryItems).toBeNull();
    expect(snap.entities).toBeNull();
    expect(snap.skillbar).toBeNull();
    expect(snap.events).toEqual([]);
    expect(snap.chat).toEqual([]);
    expect(snap.updatedAt).toBeNull();
    const snapEvents = snapshotEvents(h.events);
    expect(snapEvents.at(-1)?.playerState).toBeNull();
    expect(snapEvents.at(-1)?.status.state).toBe(snap.status.state);
    expect(statusEvents(h.events).at(-1)?.state).toBe(snap.status.state);
    expect(h.bridge.countRequests('GET', '/api/v1/health')).toBeGreaterThanOrEqual(2);
  });

  it('a single health failure does not disconnect; a later healthy check resets the failure count', async () => {
    const h = await createBridgeHarness({ ws: false, pollIntervalMs: 25, heavyEvery: 1 });
    await waitFor(() => h.service.getSnapshot().playerState !== null, 8000, 'populated');
    let first = true;
    let healthChecks = 0;
    h.bridge.setOverride('GET', '/api/v1/health', (req, res, _url, _body, server) => {
      healthChecks += 1;
      if (first) {
        first = false;
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'transient' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(server.health));
    });
    await waitFor(() => !first && healthChecks >= 3, 8000, 'failure followed by healthy checks');
    expect(h.service.getSnapshot().status.state).toBe('connected');
    expect(h.service.getSnapshot().playerState).not.toBeNull();
  });

  it('REST fallback picks up events/chat with since/limit and dedupes by seq', async () => {
    const h = await createBridgeHarness({ ws: false, pollIntervalMs: 25, heavyEvery: 10 });
    h.bridge.events = [
      { seq: 1, type: 'target_changed', timestampMs: 1000, data: { targetId: 3 } },
      { seq: 2, type: 'skill_used', timestampMs: 1100, data: { skillId: 5, targetId: 3 } },
    ];
    h.bridge.chats = [{ seq: 1, channel: 'trade', sender: 'Seller', message: 'WTS', timestampMs: 1000 }];
    await waitFor(() => h.service.getSnapshot().events.length === 2 && h.service.getSnapshot().chat.length === 1, 8000, 'events/chat fetched');
    const evMsgs = h.events.filter((e) => e.event === 'bridge:event');
    const chatMsgs = h.events.filter((e) => e.event === 'bridge:chat');
    expect(evMsgs.map((e) => (e.payload as { seq: number }).seq)).toEqual([1, 2]);
    expect(chatMsgs.map((e) => (e.payload as { seq: number }).seq)).toEqual([1]);

    h.bridge.events.push({ seq: 3, type: 'map_change', timestampMs: 1200, data: { mapId: 140 } });
    await waitFor(() => h.service.getSnapshot().events.length === 3, 8000, 'new event via REST');
    expect(h.service.getSnapshot().events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(h.events.filter((e) => e.event === 'bridge:event').map((e) => (e.payload as { seq: number }).seq)).toEqual([1, 2, 3]);
    const eventsReq = h.bridge.requests.filter((r) => r.path === '/api/v1/events').at(-1);
    expect(Number(eventsReq?.query.get('since'))).toBeGreaterThanOrEqual(2);
    const chatReq = h.bridge.requests.filter((r) => r.path === '/api/v1/chat').at(-1);
    expect(chatReq?.query.get('limit')).toBe('200');
    await waitFor(
      () => h.bridge.requests.filter((r) => r.path === '/api/v1/chat').some((r) => Number(r.query.get('since')) >= 1),
      2000,
      'chat catch-up with since',
    );
  });
});

describe('BridgeService – WebSocket ingestion, fallback & reconnect', () => {
  it('ingests hello/tick/entities/event/chat, sends config after hello, dedupes and caps rings', async () => {
    // Long poll interval: REST stays out of the way while asserting WS frames (freshness window
    // is 2x interval), so CPU scheduling delays cannot let REST overwrite WS values mid-test.
    const h = await createBridgeHarness({ pollIntervalMs: 5000, heavyEvery: 50 });
    await waitFor(() => h.bridge.wsConnections >= 1, 8000, 'ws connected');
    await waitFor(() => h.bridge.wsReceived.some((m) => m.type === 'config'), 8000, 'config frame sent after hello');
    const cfg = h.bridge.wsReceived.find((m) => m.type === 'config') as Record<string, unknown>;
    expect(cfg).toMatchObject({ type: 'config', entityRange: 1500, maxEntities: 200 });

    h.bridge.sendJson({
      type: 'tick',
      data: {
        playerState: {
          currentExperience: 100,
          level: 20,
          currentHp: 400,
          maxHp: 600,
          currentEnergy: 20,
          maxEnergy: 40,
          primaryProfession: 1,
          secondaryProfession: 3,
          posX: 0,
          posY: 0,
        } as Partial<LiveCharacterState>,
        skillbar: { slots: [{ slot: 1, skillId: 101, rechargeRemainingMs: 500 }, { slot: 2, skillId: 102, rechargeRemainingMs: null }], updatedAt: '2026-12-24T18:00:00.000Z' },
        metrics: { pingMs: 30, gameThreadHz: 60, uptimeSeconds: 5, updatedAt: '2026-12-24T18:00:00.000Z' },
      },
    });
    h.bridge.sendJson({
      type: 'entities',
      data: {
        targetId: 3,
        range: 1500,
        totalCount: 2,
        updatedAt: '2026-12-24T18:00:00.000Z',
        entities: h.bridge.entities,
      },
    });
    h.bridge.sendJson({ type: 'event', data: { seq: 1, type: 'target_changed', timestampMs: 1000, data: { targetId: 3 } } });
    h.bridge.sendJson({ type: 'event', data: { seq: 1, type: 'target_changed', timestampMs: 1000, data: { targetId: 3 } } }); // duplicate
    h.bridge.sendJson({ type: 'chat', data: { seq: 1, channel: 'guild', sender: 'Leader', message: 'Hello', timestampMs: 1000 } });
    h.bridge.sendJson({ type: 'heartbeat', timestampMs: 1000 });
    await waitFor(() => h.service.getSnapshot().events.length === 1 && h.service.getSnapshot().chat.length === 1, 8000, 'ws frames applied');
    const snap = h.service.getSnapshot();
    expect(snap.playerState?.currentHp).toBe(400);
    expect(snap.skillbar?.slots).toHaveLength(2);
    expect(snap.metrics).toMatchObject({ pingMs: 30, gameThreadHz: 60 });
    expect(snap.entities?.entities.map((e) => e.id)).toEqual([3, 1]);
    expect(snap.events[0]).toMatchObject({ seq: 1, type: 'target_changed' });
    expect(snap.chat[0]).toMatchObject({ seq: 1, channel: 'guild', sender: 'Leader', message: 'Hello' });
    expect(h.events.filter((e) => e.event === 'bridge:event')).toHaveLength(1);
    expect(h.events.filter((e) => e.event === 'bridge:chat')).toHaveLength(1);

    // Cap rings at 200 (newest kept, ascending) and emit each new event/chat.
    for (let seq = 2; seq <= 205; seq++) {
      h.bridge.sendJson({ type: 'event', data: { seq, type: 'other', timestampMs: 1000 + seq, data: { n: seq } } });
      h.bridge.sendJson({ type: 'chat', data: { seq, channel: 'local', sender: 'A', message: `m${seq}`, timestampMs: 1000 + seq } });
    }
    await waitFor(() => h.service.getSnapshot().events.at(-1)?.seq === 205 && h.service.getSnapshot().chat.at(-1)?.seq === 205, 4000, '205 frames applied');
    const capped = h.service.getSnapshot();
    expect(capped.events).toHaveLength(200);
    expect(capped.events[0].seq).toBe(6);
    expect(capped.chat).toHaveLength(200);
    expect(capped.chat[0].seq).toBe(6);

    // Stale duplicate seq is ignored.
    const evCountBefore = h.events.filter((e) => e.event === 'bridge:event').length;
    h.bridge.sendJson({ type: 'event', data: { seq: 100, type: 'other', timestampMs: 1, data: {} } });
    await sleep(60);
    expect(h.service.getSnapshot().events.at(-1)?.seq).toBe(205);
    expect(h.events.filter((e) => e.event === 'bridge:event').length).toBe(evCountBefore);
  });

  it('resets the event/chat slices when bridge seq resets to 1', async () => {
    const h = await createBridgeHarness({ pollIntervalMs: 5000, heavyEvery: 50 });
    await waitFor(() => h.bridge.wsConnections >= 1, 8000, 'ws connected');
    // Wait for the full initial poll (including the slow batch health check at its end) so no
    // in-flight REST events/chat catch-up can race the WS frames below.
    await waitFor(
      () =>
        h.service.getSnapshot().playerState !== null &&
        h.service.getSnapshot().health !== null &&
        h.bridge.countRequests('GET', '/api/v1/chat') >= 1,
      8000,
      'initial REST poll settled',
    );
    for (let seq = 1; seq <= 5; seq++) {
      h.bridge.sendJson({ type: 'event', data: { seq, type: 'other', timestampMs: seq, data: {} } });
      h.bridge.sendJson({ type: 'chat', data: { seq, channel: 'local', sender: 'A', message: `m${seq}`, timestampMs: seq } });
    }
    await waitFor(() => h.service.getSnapshot().events.length === 5, 8000, 'events 1..5');
    h.bridge.sendJson({ type: 'event', data: { seq: 1, type: 'map_change', timestampMs: 9999, data: { mapId: 1 } } });
    h.bridge.sendJson({ type: 'chat', data: { seq: 1, channel: 'local', sender: 'B', message: 'reset', timestampMs: 9999 } });
    await waitFor(() => h.service.getSnapshot().events.length === 1 && h.service.getSnapshot().chat.length === 1, 8000, 'reset slices');
    expect(h.service.getSnapshot().events[0]).toMatchObject({ seq: 1, type: 'map_change' });
    expect(h.service.getSnapshot().chat[0]).toMatchObject({ seq: 1, message: 'reset' });
  });

  it('skips REST state/skillbar/entities/metrics while WS frames are fresh and resumes REST when WS closes', async () => {
    // Freshness window = 2x interval (6000 ms); ticks every 30 ms stay fresh even under load.
    const h = await createBridgeHarness({ pollIntervalMs: 3000, heavyEvery: 50, ws: true });
    await waitFor(() => h.bridge.wsConnections >= 1, 8000, 'ws connected');
    // Wait for the initial connect poll (including slow batch) to finish before clearing requests.
    await waitFor(
      () =>
        h.service.getSnapshot().playerState !== null &&
        h.service.getSnapshot().health !== null &&
        h.service.getSnapshot().social !== null &&
        h.bridge.countRequests('GET', '/api/v1/chat') >= 1,
      8000,
      'initial connect poll complete',
    );
    const tick = () => {
      h.bridge.sendJson({
        type: 'tick',
        data: {
          playerState: { currentExperience: 1, level: 20, currentHp: 333, maxHp: 600, currentEnergy: 10, maxEnergy: 40, primaryProfession: 1, secondaryProfession: 3, posX: 0, posY: 0 },
          skillbar: { slots: [{ slot: 1, skillId: 101, rechargeRemainingMs: 1 }], updatedAt: '2026-12-24T18:00:00.000Z' },
          metrics: { pingMs: 30, gameThreadHz: 60, uptimeSeconds: 5, updatedAt: '2026-12-24T18:00:00.000Z' },
        },
      });
      h.bridge.sendJson({
        type: 'entities',
        data: { targetId: 3, range: 1500, totalCount: 2, updatedAt: '2026-12-24T18:00:00.000Z', entities: h.bridge.entities },
      });
    };
    // Keep WS frames fresh while observing at least one full poll cycle.
    const keepAlive = setInterval(tick, 30);
    tick();
    await waitFor(() => h.service.getSnapshot().playerState?.currentHp === 333, 8000, 'ws tick applied');
    await sleep(100);
    h.bridge.clearRequests();
    await sleep(3200); // > 1 poll interval, freshness window is 6000 ms
    clearInterval(keepAlive);
    expect(h.bridge.countRequests('GET', '/api/v1/player/state')).toBe(0);
    expect(h.bridge.countRequests('GET', '/api/v1/skillbar')).toBe(0);
    expect(h.bridge.countRequests('GET', '/api/v1/entities')).toBe(0);
    expect(h.bridge.countRequests('GET', '/api/v1/metrics')).toBe(0);
    // Slow batch/events fallback can still run; state is not overwritten by REST.
    expect(h.service.getSnapshot().playerState?.currentHp).toBe(333);

    // Use a shorter interval from here on so the stale WS freshness window expires quickly
    // once WS stops sending frames (the test is about skip-vs-resume, not a long wait).
    h.config.api.bridge.pollIntervalMs = 300;
    // Close WS from the server side → service reconnects (new WS connection) and REST fallback resumes.
    const connectionsBefore = h.bridge.wsConnections;
    h.bridge.closeWs();
    await waitFor(() => h.bridge.wsConnections > connectionsBefore, 8000, 'ws reconnected');
    h.bridge.setOverride('GET', '/api/v1/player/state', (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ level: 20, currentHp: 777, maxHp: 600 }));
    });
    await waitFor(() => h.service.getSnapshot().playerState?.currentHp === 777, 15000, 'REST fallback after WS closed/lastWs stale');
    expect(h.service.getSnapshot().status.state).toBe('connected');
  });

  it('does not emit snapshots when WS tick/entities differ only in updatedAt', async () => {
    const h = await createBridgeHarness({ pollIntervalMs: 5000, heavyEvery: 50 });
    await waitFor(
      () => h.bridge.wsConnections >= 1 && h.bridge.wsReceived.some((m) => m.type === 'config'),
      8000,
      'ws ready',
    );
    await waitFor(
      () => {
        const s = h.service.getSnapshot();
        return (
          s.playerState !== null &&
          s.health !== null &&
          s.social !== null &&
          h.bridge.countRequests('GET', '/api/v1/chat') >= 1
        );
      },
      8000,
      'initial poll complete',
    );
    const tick = {
      playerState: {
        currentExperience: 100,
        level: 20,
        currentHp: 432,
        maxHp: 600,
        currentEnergy: 20,
        maxEnergy: 40,
        primaryProfession: 1,
        secondaryProfession: 3,
        posX: 1,
        posY: 2,
      },
      skillbar: {
        slots: [
          { slot: 1, skillId: 101, rechargeRemainingMs: 500 },
          { slot: 2, skillId: 102, rechargeRemainingMs: null },
        ],
        updatedAt: '2026-12-24T18:00:01.000Z',
      },
      metrics: { pingMs: 31, gameThreadHz: 60, uptimeSeconds: 5, updatedAt: '2026-12-24T18:00:01.000Z' },
    };
    const entities = {
      targetId: 3,
      range: 1500,
      totalCount: 2,
      updatedAt: '2026-12-24T18:00:01.000Z',
      entities: h.bridge.entities,
    };
    h.bridge.sendJson({ type: 'tick', data: tick });
    h.bridge.sendJson({ type: 'entities', data: entities });
    await waitFor(
      () => {
        const s = h.service.getSnapshot();
        return (
          s.playerState?.currentHp === 432 &&
          s.skillbar?.slots.length === 2 &&
          s.metrics?.pingMs === 31 &&
          s.entities?.targetId === 3
        );
      },
      8000,
      'ws baseline applied',
    );
    await sleep(80);
    const snapshotsBefore = snapshotEvents(h.events).length;
    h.bridge.sendJson({
      type: 'tick',
      data: {
        ...tick,
        skillbar: { ...tick.skillbar, updatedAt: '2026-12-24T18:00:05.000Z' },
        metrics: { ...tick.metrics, updatedAt: '2026-12-24T18:00:06.000Z' },
      },
    });
    h.bridge.sendJson({ type: 'entities', data: { ...entities, updatedAt: '2026-12-24T18:00:07.000Z' } });
    await sleep(150);
    expect(snapshotEvents(h.events).length).toBe(snapshotsBefore);
  });

  it('resets event/chat rings when a same-pid bridge restarts with a new hello startedAt', async () => {
    const h = await createBridgeHarness({ pollIntervalMs: 5000, heavyEvery: 50 });
    await waitFor(
      () => h.bridge.wsConnections >= 1 && h.bridge.wsReceived.some((m) => m.type === 'config'),
      8000,
      'ws ready',
    );
    await waitFor(
      () => {
        const s = h.service.getSnapshot();
        return (
          s.playerState !== null &&
          s.health !== null &&
          s.social !== null &&
          h.bridge.countRequests('GET', '/api/v1/chat') >= 1
        );
      },
      8000,
      'initial poll complete',
    );
    h.bridge.sendJson({ type: 'event', data: { seq: 1, type: 'target_changed', timestampMs: 1000, data: { targetId: 3 } } });
    h.bridge.sendJson({ type: 'chat', data: { seq: 1, channel: 'guild', sender: 'A', message: 'old', timestampMs: 1000 } });
    await waitFor(
      () => h.service.getSnapshot().events.length === 1 && h.service.getSnapshot().chat.length === 1,
      8000,
      'first session rings',
    );
    expect(h.events.filter((e) => e.event === 'bridge:event')).toHaveLength(1);
    expect(h.events.filter((e) => e.event === 'bridge:chat')).toHaveLength(1);

    // Bridge restarts inside the same Gw.exe pid: REST rings restart too and hello has a new startedAt.
    h.bridge.events = [];
    h.bridge.chats = [];
    h.bridge.sendJson({
      type: 'hello',
      protocol: 1,
      processId: 4242,
      bridgeVersion: '1.0.0',
      gwcaVersion: '4.13.1',
      capabilities: ALL_CAPS,
      startedAt: '2026-12-24T19:00:00.000Z',
    });
    await waitFor(
      () => h.service.getSnapshot().events.length === 0 && h.service.getSnapshot().chat.length === 0,
      8000,
      'rings reset after hello restart',
    );
    h.bridge.sendJson({ type: 'event', data: { seq: 1, type: 'map_change', timestampMs: 2000, data: { mapId: 140 } } });
    h.bridge.sendJson({ type: 'chat', data: { seq: 1, channel: 'local', sender: 'B', message: 'new', timestampMs: 2000 } });
    await waitFor(
      () => {
        const s = h.service.getSnapshot();
        return (
          s.events.length === 1 &&
          s.chat.length === 1 &&
          s.events[0].type === 'map_change' &&
          s.chat[0].message === 'new'
        );
      },
      8000,
      'new session rings applied',
    );
    expect(h.events.filter((e) => e.event === 'bridge:event')).toHaveLength(2);
    expect(h.events.filter((e) => e.event === 'bridge:chat')).toHaveLength(2);
  });

  it('reconnects WS with backoff after close and does not reconnect after dispose', async () => {
    const h = await createBridgeHarness({ pollIntervalMs: 80, heavyEvery: 50 });
    await waitFor(() => h.bridge.wsConnections >= 1, 8000, 'first ws');
    const c1 = h.bridge.wsConnections;
    h.bridge.closeWs();
    await waitFor(() => h.bridge.wsConnections >= c1 + 1, 8000, 'ws reconnect 1');
    const c2 = h.bridge.wsConnections;
    h.bridge.closeWs();
    await waitFor(() => h.bridge.wsConnections >= c2 + 1, 8000, 'ws reconnect 2');
    expect(h.service.getSnapshot().status.state).toBe('connected');
    h.service.dispose();
    const afterDispose = h.bridge.wsConnections;
    h.bridge.closeWs();
    await sleep(160);
    expect(h.bridge.wsConnections).toBe(afterDispose);
  });
});

describe('BridgeService – actions', () => {
  it('sends applyBuild/setCharacter/setPartyLoadout with the right method, path, headers and body', async () => {
    const h = await createBridgeHarness({ ws: false, pollIntervalMs: 100, heavyEvery: 50 });
    h.bridge.clearRequests();
    expect(await h.service.applyBuild({ code: 'OgNDwcb/OkEtY9YmcXl+1CaB' })).toEqual({ ok: true });
    const buildReq = h.bridge.requests.find((r) => r.method === 'POST' && r.path === '/api/v1/player/build');
    expect(buildReq?.query.get('code')).toBe('OgNDwcb/OkEtY9YmcXl+1CaB');
    expect(buildReq?.headers['x-reforged-token']).toBe(h.token);
    expect(buildReq?.headers['content-type']).toBeUndefined();
    expect(buildReq?.body).toBe('');

    expect(await h.service.setCharacter({ identifier: 'My Hero' })).toEqual({ ok: true });
    const charReq = h.bridge.requests.find((r) => r.method === 'POST' && r.path.startsWith('/api/v1/character-select/'));
    expect(charReq?.path).toBe('/api/v1/character-select/My%20Hero');
    expect(charReq?.headers['content-type']).toBeUndefined();
    expect(charReq?.body).toBe('');

    const loadout = {
      entries: [
        {
          heroId: 1,
          heroBehavior: 'Fight',
          build: { primary: 1, secondary: 2, attributes: [{ id: 17, basePoints: 10, totalPoints: 12 }], skills: [1, 2, 3, 4, 5, 6, 7, 8] },
        },
      ],
    };
    expect(await h.service.setPartyLoadout({ loadout })).toEqual({ ok: true });
    const partyReq = h.bridge.requests.find((r) => r.method === 'POST' && r.path === '/api/v1/party');
    expect(partyReq?.headers['content-type']).toBe('application/json');
    expect(JSON.parse(partyReq?.body ?? 'null')).toEqual(loadout);

    // Invalid payloads are rejected before any request.
    const countBefore = h.bridge.requests.length;
    expect(await h.service.applyBuild({ code: '  ' })).toMatchObject({ ok: false, error: expect.stringMatching(/Invalid build/) });
    expect(await h.service.setCharacter({ identifier: '' })).toMatchObject({ ok: false });
    expect(await h.service.setPartyLoadout({})).toMatchObject({ ok: false, error: 'Invalid party loadout' });
    expect(h.bridge.requests.length).toBe(countBefore);
  });

  it('rejects party loadouts outside native bounds before making any request', async () => {
    const h = await createBridgeHarness({ ws: false, pollIntervalMs: 100, heavyEvery: 50 });
    h.bridge.clearRequests();
    const valid = samplePartyLoadout();
    const badPayloads: unknown[] = [
      { loadout: { entries: Array.from({ length: 9 }, () => valid.entries[0]) } },
      { loadout: { entries: [{ ...valid.entries[0], heroId: 41 }] } },
      { loadout: { entries: [{ ...valid.entries[0], heroId: -1 }] } },
      { loadout: { entries: [{ ...valid.entries[0], build: { ...valid.entries[0].build, skills: [1, 2, 3, 4, 5, 6, 7, 8, 9] } }] } },
      {
        loadout: {
          entries: [
            {
              ...valid.entries[0],
              build: {
                ...valid.entries[0].build,
                attributes: Array.from({ length: 13 }, (_, i) => ({ id: i, basePoints: 1, totalPoints: 1 })),
              },
            },
          ],
        },
      },
      { loadout: { entries: [{ ...valid.entries[0], heroId: 1.5 }] } },
    ];
    for (const payload of badPayloads) {
      expect(await h.service.setPartyLoadout(payload)).toEqual({ ok: false, error: 'Invalid party loadout' });
    }
    expect(h.bridge.requests.filter((r) => r.method === 'POST')).toHaveLength(0);
    // Both wrapped ({loadout}) and direct ({entries}) shapes are accepted when valid.
    expect(await h.service.setPartyLoadout({ loadout: valid })).toEqual({ ok: true });
    expect(await h.service.setPartyLoadout(valid)).toEqual({ ok: true });
    expect(h.bridge.requests.filter((r) => r.method === 'POST')).toHaveLength(2);
  });

  it('surfaces HTTP errors cleanly, including 503 unsupported and 400 invalid_code', async () => {
    const h = await createBridgeHarness({ ws: false, pollIntervalMs: 100, heavyEvery: 50 });
    expect(await h.service.applyBuild({ code: 'bad' })).toEqual({ ok: false, error: 'HTTP 400 invalid_code' });
    expect(await h.service.setCharacter({ identifier: 'unsupported' })).toEqual({ ok: false, error: 'HTTP 503 unsupported' });
    h.bridge.setOverride('POST', '/api/v1/player/build', (_req, res) => {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('boom');
    });
    expect(await h.service.applyBuild({ code: 'abc' })).toEqual({ ok: false, error: 'HTTP 500' });
    // Actions while disconnected return a clear error without network calls.
    h.config.api.mode = 'off';
    h.service.onConfigChanged();
    expect(await h.service.applyBuild({ code: 'abc' })).toMatchObject({ ok: false, error: expect.stringMatching(/disabled/i) });
  });
});

describe('BridgeService – injection', () => {
  function makeFakeChild() {
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      kill: ReturnType<typeof vi.fn>;
      pid: number;
    };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = vi.fn();
    child.pid = 555;
    return child;
  }

  async function makeInjectHarness(options: { withBin?: boolean; healthOk?: boolean } = {}) {
    const h = await createBridgeHarness({ connect: false, autoStart: false, ws: false });
    const binDir = join(h.dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    if (options.withBin !== false) {
      writeFileSync(join(binDir, 'refbridge-injector.exe'), 'fake-injector');
      writeFileSync(join(binDir, 'refbridge.dll'), 'fake-dll');
    }
    // Recreate service with binDir pointing at the temp bin directory.
    h.service.dispose();
    const log = fakeLogger();
    const { events, emit } = captureEmit();
    const spawnFn = vi.fn();
    const service = new BridgeService({
      getConfig: () => h.config,
      emit,
      logger: log,
      discoveryDir: h.dir,
      binDir,
      env: { ...process.env },
      isPidAlive: () => true,
      fetchFn: retryingFetch(),
      getGameStatus: () =>
        ({ state: 'running', pid: 4242, executablePath: null, startedAt: null, external: false, characterName: null, autoRestarts: 0 }),
      healthTimeoutMs: 5000,
      requestTimeoutMs: 10000,
      rescanIntervalMs: 5000,
      minPollIntervalMs: 50,
      injectTimeoutMs: 3000,
      discoveryPollMs: 3000,
      discoveryPollIntervalMs: 10,
      spawnFn: spawnFn as unknown as typeof import('node:child_process').spawn,
      WebSocketImpl: null,
    });
    service.init();
    cleanups.push(() => service.dispose());
    return { service, bridge: h.bridge, dir: h.dir, log, events, spawnFn, binDir, config: h.config };
  }

  it('resolves the running Gw.exe pid, spawns the injector with args and connects after discovery appears', async () => {
    const h = await makeInjectHarness();
    h.bridge.health = { ...h.bridge.health, ok: true };
    const child = makeFakeChild();
    h.spawnFn.mockReturnValue(child);
    const injectPromise = h.service.inject();
    await waitFor(() => h.spawnFn.mock.calls.length === 1, 3000, 'spawn called');
    expect(h.spawnFn).toHaveBeenCalledTimes(1);
    const [exe, args, opts] = h.spawnFn.mock.calls[0] as [string, string[], { windowsHide?: boolean }];
    expect(exe).toBe(join(h.binDir, 'refbridge-injector.exe'));
    expect(args).toEqual(['4242', join(h.binDir, 'refbridge.dll')]);
    expect(opts.windowsHide).toBe(true);
    child.emit('exit', 0);
    const result = await injectPromise;
    expect(result).toEqual({ ok: true });
    expect(h.service.getSnapshot().status.state).toBe('connected');
  });

  it('uses the external probe pid when the launcher has no owned running process', async () => {
    const dir = makeTempDir('gwrt-bridge-inject-probe-');
    const bridge = await new MockBridge('probe-token').listen();
    cleanups.push(async () => {
      await bridge.close();
      removeTempDir(dir);
    });
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, 'refbridge-injector.exe'), 'x');
    writeFileSync(join(binDir, 'refbridge.dll'), 'x');
    bridge.writeDiscovery(dir, {}, 7777);
    const config = createDefaultConfig();
    const spawnFn = vi.fn((_command: string, _args: string[]) => {
      const c = makeFakeChild();
      setTimeout(() => c.emit('exit', 0), 5);
      return c;
    });
    const { emit } = captureEmit();
    const service = new BridgeService({
      getConfig: () => config,
      emit,
      logger: fakeLogger(),
      discoveryDir: dir,
      binDir,
      env: { ...process.env },
      isPidAlive: () => true,
      fetchFn: retryingFetch(),
      getGameStatus: () => ({ state: 'stopped', pid: null, executablePath: null, startedAt: null, external: false, characterName: null, autoRestarts: 0 }),
      probeProcesses: () => ({ ok: true, pids: [7777] }),
      spawnFn: spawnFn as unknown as typeof import('node:child_process').spawn,
      WebSocketImpl: null,
      healthTimeoutMs: 5000,
      requestTimeoutMs: 10000,
      injectTimeoutMs: 3000,
      discoveryPollMs: 3000,
      discoveryPollIntervalMs: 10,
      rescanIntervalMs: 5000,
    });
    service.init();
    cleanups.push(() => service.dispose());
    expect(await service.inject()).toEqual({ ok: true });
    expect(spawnFn.mock.calls[0][1]).toEqual(['7777', join(binDir, 'refbridge.dll')]);
    expect(service.getSnapshot().status).toMatchObject({ state: 'connected', pid: 7777 });
  });

  it('returns clear errors for not running, missing binaries, injector timeout/exit errors and health error', async () => {
    // Not running: create service with stopped status and empty probe.
    const dir = makeTempDir('gwrt-bridge-inject-errors-');
    cleanups.push(() => removeTempDir(dir));
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    const config = createDefaultConfig();
    const spawnFn = vi.fn();
    const makeService = (probe: () => ProcessProbeResult, injectTimeoutMs = 5000) => {
      const svc = new BridgeService({
        getConfig: () => config,
        emit: captureEmit().emit,
        logger: fakeLogger(),
        discoveryDir: dir,
        binDir,
        env: { ...process.env },
        isPidAlive: () => true,
        fetchFn: retryingFetch(),
        getGameStatus: () => ({ state: 'stopped', pid: null, executablePath: null, startedAt: null, external: false, characterName: null, autoRestarts: 0 }),
        probeProcesses: probe,
        spawnFn: spawnFn as unknown as typeof import('node:child_process').spawn,
        WebSocketImpl: null,
        injectTimeoutMs,
        healthTimeoutMs: 5000,
        requestTimeoutMs: 10000,
        discoveryPollMs: 3000,
        discoveryPollIntervalMs: 10,
        rescanIntervalMs: 5000,
        errorRescanIntervalMs: 5000,
      });
      svc.init();
      cleanups.push(() => svc.dispose());
      return svc;
    };
    const notRunning = makeService(() => ({ ok: true, pids: [] }));
    expect(await notRunning.inject()).toEqual({ ok: false, error: 'Guild Wars is not running' });

    // Missing binaries.
    const missing = makeService(() => ({ ok: true, pids: [123] }));
    expect(await missing.inject()).toMatchObject({ ok: false, error: expect.stringMatching(/binaries are missing/i) });
    expect(spawnFn).not.toHaveBeenCalled();

    // Add binaries; timeout case (child never exits).
    writeFileSync(join(binDir, 'refbridge-injector.exe'), 'x');
    writeFileSync(join(binDir, 'refbridge.dll'), 'x');
    const timeoutSvc = makeService(() => ({ ok: true, pids: [123] }), 60);
    const hangChild = makeFakeChild();
    spawnFn.mockReturnValueOnce(hangChild);
    const timedOut = await timeoutSvc.injectIntoPid(123);
    expect(timedOut).toEqual({ ok: false, error: 'Injector timed out' });
    expect(hangChild.kill).toHaveBeenCalled();

    // Longer injector timeout for the interactive (emit-exit) cases below so CPU load cannot
    // cause a spurious timeout before the test emits the child exit event.
    const svc = makeService(() => ({ ok: true, pids: [123] }));

    // Non-zero exit with stderr detail.
    const failChild = makeFakeChild();
    spawnFn.mockReturnValueOnce(failChild);
    const failPromise = svc.injectIntoPid(123);
    await waitFor(() => spawnFn.mock.calls.length === 2, 3000, 'second spawn');
    failChild.stderr.emit('data', 'LoadLibrary failed\n');
    failChild.emit('exit', 5);
    expect(await failPromise).toEqual({ ok: false, error: 'Injector failed (exit 5): LoadLibrary failed' });

    // Spawn throws synchronously.
    spawnFn.mockImplementationOnce(() => {
      throw new Error('spawn EACCES');
    });
    expect(await svc.injectIntoPid(123)).toEqual({ ok: false, error: 'spawn EACCES' });

    // Injector exits 0 but bridge health reports error.
    const bridge = await new MockBridge('err-token').listen();
    cleanups.push(() => bridge.close());
    bridge.health = { ...bridge.health, ok: false, error: 'GWCA init failed', capabilities: [] };
    bridge.writeDiscovery(dir, {}, 321);
    const okChild = makeFakeChild();
    spawnFn.mockReturnValueOnce(okChild);
    const okPromise = svc.injectIntoPid(321);
    await waitFor(() => spawnFn.mock.calls.length === 4, 3000, 'fourth spawn');
    okChild.emit('exit', 0);
    expect(await okPromise).toEqual({ ok: false, error: 'GWCA init failed' });
    expect(svc.getSnapshot().status.state).toBe('error');
  });
});

describe('BridgeService – token hygiene', () => {
  it('never exposes the token in snapshot, status/events, logs or action errors', async () => {
    const h = await createBridgeHarness({ ws: false, pollIntervalMs: 40, heavyEvery: 1 });
    await waitFor(() => h.service.getSnapshot().playerState !== null, 8000, 'connected data');
    expect(await h.service.applyBuild({ code: 'abc' })).toEqual({ ok: true });

    // Malicious/echoing bridge error containing the token must be redacted in action errors too.
    h.bridge.setOverride('POST', '/api/v1/player/build', (_req, res) => {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: `token=${h.token} raw ${h.token}` }));
    });
    const actionErr = await h.service.applyBuild({ code: 'abc' });
    expect(actionErr.ok).toBe(false);
    expect(actionErr.error).not.toContain(h.token);
    expect(actionErr.error).toContain('token=***');

    // Malicious/echoing bridge error containing the token must be redacted in status/logs.
    h.bridge.setOverride('GET', '/api/v1/health', (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, processId: 4242, protocol: 1, bridgeVersion: '1.0.0', gwcaVersion: null, capabilities: [], startedAt: 'x', error: `bad token=${h.token} raw ${h.token}` }));
    });
    await waitFor(() => h.service.getSnapshot().status.state === 'error', 8000, 'error status');
    const snapJson = JSON.stringify(h.service.getSnapshot());
    const eventsJson = JSON.stringify(h.events);
    const logText = [...h.log.infos, ...h.log.warns, ...h.log.errors].join('\n');
    expect(snapJson).not.toContain(h.token);
    expect(eventsJson).not.toContain(h.token);
    expect(logText).not.toContain(h.token);
    expect(h.service.getSnapshot().status.error).toContain('token=***');
  });
});
