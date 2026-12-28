import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ApiConfig,
  ApiMode,
  AppConfig,
  BridgeChatMessage,
  BridgeEntities,
  BridgeEvent,
  BridgeHealth,
  BridgeSnapshot,
  BridgeStatus,
  GameStatus,
  ModActionResult,
} from '@shared/contracts';
import { errorMessage, isPlainObject } from '@shared/domain/util';
import type { ProcessProbeResult } from './gameLauncher';
import type { EmitFn, LoggerLike } from './common';
import { noopEmit } from './common';
import {
  normalizeBridgeCapabilities,
  normalizeBridgeChat,
  normalizeBridgeCharacterSelect,
  normalizeBridgeEntities,
  normalizeBridgeEvent,
  normalizeBridgeInventoryItems,
  normalizeBridgeMetrics,
  normalizeBridgeParty,
  normalizeBridgeSkillbar,
  normalizeBridgeSocial,
  bridgeNormalizers,
} from './bridgeNormalize';
import {
  cleanupStaleDiscoveryTemps,
  parseBridgeHealthResponse,
  readBridgeDiscoveryFiles,
  removeDiscoveryFile,
  resolveBridgeDiscoveryDir,
  type BridgeDiscoveryInfo,
} from './bridgeDiscovery';

export const BRIDGE_HEALTH_TIMEOUT_MS = 800;
export const BRIDGE_REQUEST_TIMEOUT_MS = 2500;
export const BRIDGE_ACTION_TIMEOUT_MS = 8000;
export const BRIDGE_RESCAN_INTERVAL_MS = 5000;
export const BRIDGE_ERROR_RESCAN_INTERVAL_MS = 10_000;
export const BRIDGE_WS_RECONNECT_MIN_MS = 1000;
export const BRIDGE_WS_RECONNECT_MAX_MS = 30_000;
export const BRIDGE_HEAVY_EVERY = 5;
export const BRIDGE_INJECT_TIMEOUT_MS = 8000;
export const BRIDGE_DISCOVERY_POLL_MS = 6000;
export const BRIDGE_DISCOVERY_POLL_INTERVAL_MS = 200;
export const BRIDGE_LAUNCH_INJECT_DELAY_MS = 1200;

/** Default `config.api` (also used when older config objects are missing the block). */
export function defaultApiConfig(): ApiConfig {
  return {
    mode: 'bridge',
    bridge: {
      enabled: true,
      injectOnLaunch: true,
      pollIntervalMs: 1000,
      entityRange: 1500,
      maxEntities: 200,
    },
  };
}

/** Resolve the bridge binary directory: env override → packaged resources/bridge → dev repo dist. */
export function resolveBridgeBinDir(opts: {
  env?: NodeJS.ProcessEnv;
  isPackaged?: boolean;
  resourcesPath?: string;
  repoRoot?: string;
} = {}): string {
  const env = opts.env ?? process.env;
  const override = env.GW_REFORGED_BRIDGE_BIN_DIR;
  if (typeof override === 'string' && override.trim().length > 0) return override.trim();
  if (opts.isPackaged) {
    const resources = opts.resourcesPath ?? (process as unknown as { resourcesPath?: string }).resourcesPath ?? '';
    return join(resources, 'bridge');
  }
  const repoRoot = opts.repoRoot ?? process.cwd();
  return join(repoRoot, 'native', 'dist', 'win-x86');
}

interface WsLike {
  readyState?: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener?(type: string, listener: (event: unknown) => void): void;
  removeEventListener?(type: string, listener: (event: unknown) => void): void;
  onopen?: ((event: unknown) => void) | null;
  onmessage?: ((event: unknown) => void) | null;
  onclose?: ((event: unknown) => void) | null;
  onerror?: ((event: unknown) => void) | null;
}
type WsCtor = new (url: string) => WsLike;

export interface BridgeServiceOptions {
  getConfig: () => AppConfig;
  emit?: EmitFn;
  logger?: LoggerLike;
  fetchFn?: typeof fetch;
  WebSocketImpl?: WsCtor | null;
  spawnFn?: typeof spawn;
  env?: NodeJS.ProcessEnv;
  discoveryDir?: string;
  binDir?: string;
  isPackaged?: boolean;
  resourcesPath?: string;
  repoRoot?: string;
  getGameStatus?: () => GameStatus;
  probeProcesses?: () => ProcessProbeResult;
  isPidAlive?: (pid: number) => boolean;
  now?: () => Date;
  healthTimeoutMs?: number;
  requestTimeoutMs?: number;
  actionTimeoutMs?: number;
  rescanIntervalMs?: number;
  errorRescanIntervalMs?: number;
  wsReconnectMinMs?: number;
  wsReconnectMaxMs?: number;
  heavyEvery?: number;
  minPollIntervalMs?: number;
  injectTimeoutMs?: number;
  discoveryPollMs?: number;
  discoveryPollIntervalMs?: number;
}

interface BridgeConnection {
  info: BridgeDiscoveryInfo;
  baseUrl: string;
  token: string;
}

interface ApiResult {
  ok: boolean;
  status: number;
  json: unknown;
  error?: string;
  networkError?: boolean;
}

type BridgeData = Omit<BridgeSnapshot, 'status' | 'health' | 'updatedAt'>;

function emptyData(): BridgeData {
  return {
    login: null,
    currentCharacter: null,
    characters: [],
    playerState: null,
    info: null,
    instance: null,
    title: null,
    buildContext: null,
    questLog: null,
    party: null,
    inventory: null,
    inventoryItems: null,
    entities: null,
    skillbar: null,
    events: [],
    chat: [],
    social: null,
    metrics: null,
  };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  const n = Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Canonical value for change detection: drops volatile `updatedAt` fields at any nesting level
 * (skillbar/metrics/entities/social wire timestamps) so identical data does not emit snapshots.
 */
function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === 'updatedAt') continue;
      out[key] = stableValue(item);
    }
    return out;
  }
  return value;
}

const MAX_PARTY_ENTRIES = 8;
const MAX_PARTY_HERO_ID = 40;
const MAX_PARTY_ATTRIBUTES = 12;
const MAX_PARTY_SKILLS = 8;

/** Mirror of the native POST /party bounds so invalid loadouts never reach the game process. */
function isValidPartyLoadout(loadout: Record<string, unknown>): boolean {
  if (!Array.isArray(loadout.entries) || loadout.entries.length > MAX_PARTY_ENTRIES) return false;
  for (const entry of loadout.entries) {
    if (!isPlainObject(entry)) return false;
    const heroId = entry.heroId;
    if (typeof heroId !== 'number' || !Number.isInteger(heroId) || heroId < 0 || heroId > MAX_PARTY_HERO_ID) return false;
    if (typeof entry.heroBehavior !== 'string') return false;
    if (!isPlainObject(entry.build)) return false;
    const build = entry.build;
    if (typeof build.primary !== 'number' || !Number.isFinite(build.primary)) return false;
    if (typeof build.secondary !== 'number' || !Number.isFinite(build.secondary)) return false;
    if (!Array.isArray(build.attributes) || build.attributes.length > MAX_PARTY_ATTRIBUTES) return false;
    if (!Array.isArray(build.skills) || build.skills.length > MAX_PARTY_SKILLS) return false;
    if (
      !build.attributes.every(
        (attr) =>
          isPlainObject(attr) &&
          typeof attr.id === 'number' &&
          typeof attr.basePoints === 'number' &&
          typeof attr.totalPoints === 'number',
      )
    ) {
      return false;
    }
    if (!build.skills.every((skill) => typeof skill === 'number' && Number.isFinite(skill))) return false;
  }
  return true;
}

/**
 * ReforgedBridge client service: discovery, health probe, WebSocket ingestion, REST polling
 * fallback, normalisation, actions and launcher injection. Token stays internal (never logged or
 * included in snapshots/status/errors).
 */
export class BridgeService {
  private readonly options: BridgeServiceOptions;
  private readonly emit: EmitFn;
  private readonly logger?: LoggerLike;
  private readonly fetchFn: typeof fetch;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => Date;
  private readonly healthTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly actionTimeoutMs: number;
  private readonly rescanIntervalMs: number;
  private readonly errorRescanIntervalMs: number;
  private readonly wsReconnectMinMs: number;
  private readonly wsReconnectMaxMs: number;
  private readonly heavyEvery: number;
  private readonly minPollIntervalMs: number;
  private readonly injectTimeoutMs: number;
  private readonly discoveryPollMs: number;
  private readonly discoveryPollIntervalMs: number;

  private status: BridgeStatus;
  private health: BridgeHealth | null = null;
  private data: BridgeData = emptyData();
  private updatedAt: string | null = null;
  private connection: BridgeConnection | null = null;
  private lastEventSeq = 0;
  private lastChatSeq = 0;
  private wsSessionStartedAt: string | null = null;
  private lastWs = { playerState: 0, skillbar: 0, metrics: 0, entities: 0 };
  private healthFailures = 0;
  private cycle = 0;
  private pollingEpoch = 0;
  private ws: WsLike | null = null;
  private wsReconnectAttempts = 0;
  private wsClosedByApp = false;
  private wsReconnectTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private rescanTimer: NodeJS.Timeout | null = null;
  private scanInFlight: Promise<void> | null = null;
  private readonly controllers = new Set<AbortController>();
  private lastStatusSig = '';
  private lastSnapshotSig = '';
  private started = false;
  private disposed = false;
  private initialized = false;
  private lastAllowed = false;

  constructor(options: BridgeServiceOptions) {
    this.options = options;
    this.emit = options.emit ?? noopEmit;
    this.logger = options.logger;
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.env = options.env ?? process.env;
    this.now = options.now ?? (() => new Date());
    this.healthTimeoutMs = options.healthTimeoutMs ?? BRIDGE_HEALTH_TIMEOUT_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? BRIDGE_REQUEST_TIMEOUT_MS;
    this.actionTimeoutMs = options.actionTimeoutMs ?? BRIDGE_ACTION_TIMEOUT_MS;
    this.rescanIntervalMs = options.rescanIntervalMs ?? BRIDGE_RESCAN_INTERVAL_MS;
    this.errorRescanIntervalMs = options.errorRescanIntervalMs ?? BRIDGE_ERROR_RESCAN_INTERVAL_MS;
    this.wsReconnectMinMs = options.wsReconnectMinMs ?? BRIDGE_WS_RECONNECT_MIN_MS;
    this.wsReconnectMaxMs = options.wsReconnectMaxMs ?? BRIDGE_WS_RECONNECT_MAX_MS;
    this.heavyEvery = Math.max(1, options.heavyEvery ?? BRIDGE_HEAVY_EVERY);
    this.minPollIntervalMs = Math.max(10, options.minPollIntervalMs ?? 1000);
    this.injectTimeoutMs = options.injectTimeoutMs ?? BRIDGE_INJECT_TIMEOUT_MS;
    this.discoveryPollMs = options.discoveryPollMs ?? BRIDGE_DISCOVERY_POLL_MS;
    this.discoveryPollIntervalMs = options.discoveryPollIntervalMs ?? BRIDGE_DISCOVERY_POLL_INTERVAL_MS;
    this.status = this.initialStatus();
  }

  private initialStatus(): BridgeStatus {
    return {
      state: 'scanning',
      baseUrl: null,
      port: null,
      pid: null,
      protocol: null,
      bridgeVersion: null,
      gwcaVersion: null,
      capabilities: [],
      lastCheckedAt: null,
      error: null,
    };
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private unavailableStatus(error: string | null): BridgeStatus {
    return {
      state: 'unavailable',
      baseUrl: null,
      port: null,
      pid: null,
      protocol: null,
      bridgeVersion: null,
      gwcaVersion: null,
      capabilities: [],
      lastCheckedAt: this.nowIso(),
      error,
    };
  }

  private apiConfig(): ApiConfig {
    let cfg: AppConfig;
    try {
      cfg = this.options.getConfig();
    } catch {
      return defaultApiConfig();
    }
    const defaults = defaultApiConfig();
    const raw = (cfg as AppConfig & { api?: Partial<ApiConfig> }).api;
    if (!isPlainObject(raw)) return defaults;
    const rawMode: unknown = raw.mode;
    const bridgeRaw: Record<string, unknown> = isPlainObject(raw.bridge) ? (raw.bridge as Record<string, unknown>) : {};
    const mode: ApiMode = rawMode === 'off' ? 'off' : rawMode === 'bridge' ? 'bridge' : defaults.mode;
    const bridge = {
      enabled: typeof bridgeRaw.enabled === 'boolean' ? bridgeRaw.enabled : defaults.bridge.enabled,
      injectOnLaunch: typeof bridgeRaw.injectOnLaunch === 'boolean' ? bridgeRaw.injectOnLaunch : defaults.bridge.injectOnLaunch,
      pollIntervalMs:
        typeof bridgeRaw.pollIntervalMs === 'number' && Number.isFinite(bridgeRaw.pollIntervalMs)
          ? clampInt(bridgeRaw.pollIntervalMs, 1, 10000, defaults.bridge.pollIntervalMs)
          : defaults.bridge.pollIntervalMs,
      entityRange:
        typeof bridgeRaw.entityRange === 'number' && Number.isFinite(bridgeRaw.entityRange)
          ? clampInt(bridgeRaw.entityRange, 200, 5000, defaults.bridge.entityRange)
          : defaults.bridge.entityRange,
      maxEntities:
        typeof bridgeRaw.maxEntities === 'number' && Number.isFinite(bridgeRaw.maxEntities)
          ? clampInt(bridgeRaw.maxEntities, 10, 500, defaults.bridge.maxEntities)
          : defaults.bridge.maxEntities,
    };
    return { mode, bridge };
  }

  private pollIntervalMs(): number {
    const raw = this.apiConfig().bridge.pollIntervalMs;
    return Math.max(this.minPollIntervalMs, Math.min(10000, raw));
  }

  private isEnvDisabled(): boolean {
    return this.env.GW_REFORGED_DISABLE_BRIDGE === '1';
  }

  private isModeAllowed(): boolean {
    return this.apiConfig().mode === 'bridge';
  }

  /** True when bridge discovery/polling/injection is allowed by config (`enabled` + mode) + env. */
  isServiceAllowed(): boolean {
    return !this.disposed && !this.isEnvDisabled() && this.isModeAllowed() && this.apiConfig().bridge.enabled;
  }

  /** True when the launcher should auto-inject on an owned game launch. */
  shouldAutoInject(): boolean {
    if (!this.isServiceAllowed()) return false;
    return this.apiConfig().bridge.injectOnLaunch;
  }

  private sanitizeText(text: string): string {
    let out = text;
    const token = this.connection?.token;
    if (token && token.length > 0) out = out.split(token).join('***');
    out = out.replace(/([?&]token=)[^&\s"']+/gi, '$1***');
    return out;
  }

  // ── lifecycle ─────────────────────────────────────────────────────────────

  init(): void {
    if (this.initialized) return;
    this.initialized = true;
    this.lastAllowed = this.isServiceAllowed();
    if (!this.lastAllowed) {
      this.status = this.unavailableStatus(null);
    } else {
      this.status = this.initialStatus();
    }
  }

  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    const allowed = this.isServiceAllowed();
    this.lastAllowed = allowed;
    if (!allowed) {
      this.status = this.unavailableStatus(null);
      this.emitStatusIfChanged();
      return;
    }
    this.status = this.initialStatus();
    this.emitStatusIfChanged();
    void this.scanAndSchedule();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.started = false;
    this.clearRescanTimer();
    this.stopPolling();
    this.clearWsReconnectTimer();
    this.closeWebSocket();
    this.abortControllers();
    this.connection = null;
  }

  onConfigChanged(): void {
    if (this.disposed) return;
    const allowed = this.isServiceAllowed();
    if (!allowed) {
      this.lastAllowed = false;
      if (this.started || this.initialized) {
        this.stopAllForInactive();
      }
      return;
    }
    if (!this.started || this.disposed) return;
    if (!this.lastAllowed) {
      this.lastAllowed = true;
      this.stopConnectionInternals();
      this.data = emptyData();
      this.updatedAt = null;
      this.health = null;
      this.lastEventSeq = 0;
      this.lastChatSeq = 0;
      this.lastWs = { playerState: 0, skillbar: 0, metrics: 0, entities: 0 };
      this.status = this.initialStatus();
      this.emitStatusIfChanged();
      void this.scanAndSchedule();
      return;
    }
    if (this.connection) {
      this.sendWsConfig();
    } else if (!this.rescanTimer) {
      this.scheduleRescan();
    }
  }

  private stopAllForInactive(): void {
    this.clearRescanTimer();
    this.stopConnectionInternals();
    this.data = emptyData();
    this.updatedAt = null;
    this.health = null;
    this.lastEventSeq = 0;
    this.lastChatSeq = 0;
    this.lastWs = { playerState: 0, skillbar: 0, metrics: 0, entities: 0 };
    this.status = this.unavailableStatus(null);
    this.emitStatusIfChanged();
  }

  private stopConnectionInternals(): void {
    this.stopPolling();
    this.clearWsReconnectTimer();
    this.closeWebSocket();
    this.abortControllers();
    this.connection = null;
    this.wsSessionStartedAt = null;
    this.healthFailures = 0;
    this.cycle = 0;
  }

  private abortControllers(): void {
    for (const controller of this.controllers) {
      try {
        controller.abort();
      } catch {
        /* ignore */
      }
    }
    this.controllers.clear();
  }

  // ── snapshot & emissions ────────────────────────────────────────────────

  getStatus(): BridgeStatus {
    return { ...this.status, capabilities: [...this.status.capabilities] };
  }

  getSnapshot(): BridgeSnapshot {
    return {
      status: clone(this.status),
      health: this.health ? clone(this.health) : null,
      login: this.data.login ? { ...this.data.login } : null,
      currentCharacter: this.data.currentCharacter ? { ...this.data.currentCharacter } : null,
      characters: this.data.characters.map((c) => ({ ...c })),
      playerState: this.data.playerState ? { ...this.data.playerState } : null,
      info: this.data.info ? { ...this.data.info } : null,
      instance: this.data.instance ? { ...this.data.instance } : null,
      title: this.data.title ? { ...this.data.title } : null,
      buildContext: this.data.buildContext
        ? { ...this.data.buildContext, unlockedCharacterSkills: [...this.data.buildContext.unlockedCharacterSkills] }
        : null,
      questLog: this.data.questLog
        ? { ...this.data.questLog, quests: this.data.questLog.quests.map((q) => ({ ...q })) }
        : null,
      party: this.data.party
        ? {
            entries: this.data.party.entries.map((e) => ({
              ...e,
              build: { ...e.build, attributes: e.build.attributes.map((a) => ({ ...a })), skills: [...e.build.skills] },
            })),
          }
        : null,
      inventory: this.data.inventory
        ? { ...this.data.inventory, bags: this.data.inventory.bags.map((b) => ({ ...b })) }
        : null,
      inventoryItems: this.data.inventoryItems ? this.data.inventoryItems.map((item) => ({ ...item })) : null,
      entities: this.data.entities
        ? {
            ...this.data.entities,
            entities: this.data.entities.entities.map((e) => ({
              ...e,
              effects: e.effects.map((eff) => ({ ...eff })),
            })),
          }
        : null,
      skillbar: this.data.skillbar
        ? { ...this.data.skillbar, slots: this.data.skillbar.slots.map((s) => ({ ...s })) }
        : null,
      events: this.data.events.map((e) => ({ ...e, data: { ...e.data } })),
      chat: this.data.chat.map((m) => ({ ...m })),
      social: this.data.social
        ? {
            ...this.data.social,
            guild: this.data.social.guild ? { ...this.data.social.guild } : null,
            members: this.data.social.members.map((m) => ({ ...m })),
            friends: this.data.social.friends.map((f) => ({ ...f })),
          }
        : null,
      metrics: this.data.metrics ? { ...this.data.metrics } : null,
      updatedAt: this.updatedAt,
    };
  }

  private snapshotSignature(snap: BridgeSnapshot): string {
    const { status, health, updatedAt: _updatedAt, ...data } = snap;
    return JSON.stringify(
      stableValue({
        status: {
          state: status.state,
          baseUrl: status.baseUrl,
          port: status.port,
          pid: status.pid,
          protocol: status.protocol,
          bridgeVersion: status.bridgeVersion,
          gwcaVersion: status.gwcaVersion,
          capabilities: status.capabilities,
          error: status.error,
        },
        health,
        data,
      }),
    );
  }

  private publishSnapshot(): void {
    if (this.disposed) return;
    const snap = this.getSnapshot();
    const sig = this.snapshotSignature(snap);
    if (sig === this.lastSnapshotSig) return;
    this.lastSnapshotSig = sig;
    this.emit('bridge:snapshot', snap);
  }

  private emitStatusIfChanged(): void {
    if (this.disposed) return;
    const sig = JSON.stringify(this.status);
    if (sig !== this.lastStatusSig) {
      this.lastStatusSig = sig;
      this.emit('bridge:status', { ...this.status, capabilities: [...this.status.capabilities] });
    }
    this.publishSnapshot();
  }

  private touchUpdatedAt(): void {
    this.updatedAt = this.nowIso();
  }

  // ── discovery / connection ───────────────────────────────────────────────

  private discoveryDir(): string {
    if (this.options.discoveryDir) return this.options.discoveryDir;
    return resolveBridgeDiscoveryDir(this.env);
  }

  private resolveBinDir(): string {
    if (this.options.binDir) return this.options.binDir;
    return resolveBridgeBinDir({
      env: this.env,
      isPackaged: this.options.isPackaged,
      resourcesPath: this.options.resourcesPath,
      repoRoot: this.options.repoRoot,
    });
  }

  private isPidAlive(pid: number): boolean {
    if (this.options.isPidAlive) {
      try {
        return this.options.isPidAlive(pid) === true;
      } catch {
        return false;
      }
    }
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      return code === 'EPERM';
    }
  }

  private runningGamePids(): Set<number> {
    const pids = new Set<number>();
    try {
      const own = this.options.getGameStatus?.();
      if (own && own.pid !== null && own.state !== 'stopped') pids.add(own.pid);
    } catch {
      /* ignore */
    }
    if (this.options.probeProcesses) {
      try {
        const probe = this.options.probeProcesses();
        if (probe.ok) for (const pid of probe.pids) if (Number.isInteger(pid) && pid > 0) pids.add(pid);
      } catch {
        /* ignore */
      }
    }
    return pids;
  }

  private async fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const controller = new AbortController();
    this.controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      return await this.fetchFn(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
      this.controllers.delete(controller);
    }
  }

  private async request(conn: BridgeConnection, path: string, init?: RequestInit, timeoutMs?: number): Promise<ApiResult> {
    const controller = new AbortController();
    this.controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), timeoutMs ?? this.requestTimeoutMs);
    timer.unref?.();
    try {
      const headers: Record<string, string> = { ...((init?.headers as Record<string, string> | undefined) ?? {}) };
      headers['X-Reforged-Token'] = conn.token;
      const res = await this.fetchFn(`${conn.baseUrl}/api/v1${path}`, { ...init, headers, signal: controller.signal });
      let json: unknown = null;
      try {
        const text = await res.text();
        if (text.trim().length > 0) {
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
        }
      } catch {
        json = null;
      }
      return { ok: res.ok, status: res.status, json, error: res.ok ? undefined : `HTTP ${res.status}` };
    } catch (err) {
      const aborted = controller.signal.aborted;
      return {
        ok: false,
        status: 0,
        json: null,
        error: aborted ? 'Request timed out' : this.sanitizeText(errorMessage(err) || 'Request failed'),
        networkError: true,
      };
    } finally {
      clearTimeout(timer);
      this.controllers.delete(controller);
    }
  }

  private probeHealth(conn: { info: BridgeDiscoveryInfo; baseUrl: string; token: string }): Promise<
    | { kind: 'ok'; health: BridgeHealth & { ok: boolean; error: string | null } }
    | { kind: 'bridge-error'; health: BridgeHealth & { ok: boolean; error: string | null }; message: string }
    | { kind: 'stale'; reason: string; clean: boolean }
  > {
    return (async () => {
      try {
        const res = await this.fetchWithTimeout(
          `${conn.baseUrl}/api/v1/health`,
          { method: 'GET', headers: { 'X-Reforged-Token': conn.token } },
          this.healthTimeoutMs,
        );
        // Only conclusive staleness deletes a discovery file: 401 unauthorized here, plus dead pid
        // and malformed discovery files in doScan. 5xx/timeouts/network errors leave the file for retry.
        if (res.status === 401) return { kind: 'stale' as const, reason: 'unauthorized', clean: true };
        if (!res.ok) return { kind: 'stale' as const, reason: `HTTP ${res.status}`, clean: false };
        let raw: unknown = null;
        try {
          raw = await res.json();
        } catch {
          return { kind: 'stale' as const, reason: 'invalid health response', clean: false };
        }
        const health = parseBridgeHealthResponse(raw);
        if (!health) return { kind: 'stale' as const, reason: 'invalid health response', clean: false };
        if (!health.ok) {
          const msg = this.sanitizeText(health.error ?? 'GWCA initialization failed');
          return { kind: 'bridge-error' as const, health, message: msg };
        }
        return { kind: 'ok' as const, health };
      } catch (err) {
        const aborted = (err as { name?: string } | null)?.name === 'AbortError';
        return {
          kind: 'stale' as const,
          reason: aborted ? 'health probe timed out' : this.sanitizeText(errorMessage(err) || 'health probe failed'),
          // Transient probe failures (timeout / connection error) must never delete a valid file.
          clean: false,
        };
      }
    })();
  }

  private async scan(): Promise<void> {
    if (this.disposed || !this.isServiceAllowed()) return;
    if (this.status.state === 'connected' && this.connection) return;
    if (this.scanInFlight) return this.scanInFlight;
    const run = this.doScan().finally(() => {
      if (this.scanInFlight === run) this.scanInFlight = null;
    });
    this.scanInFlight = run;
    return run;
  }

  private async doScan(): Promise<void> {
    const dir = this.discoveryDir();
    cleanupStaleDiscoveryTemps(dir);
    const files = readBridgeDiscoveryFiles(dir);
    if (files.length === 0) {
      this.setUnavailable(null);
      return;
    }
    const valid: BridgeDiscoveryInfo[] = [];
    for (const file of files) {
      if (!file.info) {
        // Unsupported (future-protocol) discovery files are kept untouched; only malformed ones go.
        if (!file.unsupported) removeDiscoveryFile(file.path);
        continue;
      }
      if (!this.isPidAlive(file.info.pid)) {
        removeDiscoveryFile(file.path);
        continue;
      }
      valid.push(file.info);
    }
    if (valid.length === 0) {
      this.setUnavailable(null);
      return;
    }
    const running = this.runningGamePids();
    valid.sort((a, b) => {
      const am = running.has(a.pid) ? 0 : 1;
      const bm = running.has(b.pid) ? 0 : 1;
      if (am !== bm) return am - bm;
      return a.port - b.port || a.pid - b.pid;
    });
    let firstError: { info: BridgeDiscoveryInfo; health: BridgeHealth & { ok: boolean; error: string | null }; message: string } | null = null;
    for (const info of valid) {
      if (this.disposed || !this.isServiceAllowed()) return;
      const baseUrl = `http://127.0.0.1:${info.port}`;
      const conn = { info, baseUrl, token: info.token };
      const result = await this.probeHealth(conn);
      if (this.disposed || !this.isServiceAllowed()) return;
      if (result.kind === 'ok') {
        this.connect(conn, result.health);
        return;
      }
      if (result.kind === 'bridge-error') {
        if (!firstError) firstError = { info, health: result.health, message: result.message };
        continue;
      }
      if (result.clean) removeDiscoveryFile(info.path);
    }
    if (firstError) {
      this.setErrorStatus(firstError.info, firstError.health, firstError.message);
    } else {
      this.setUnavailable(null);
    }
  }

  private setUnavailable(error: string | null): void {
    this.stopConnectionInternals();
    const next = this.unavailableStatus(error ? this.sanitizeText(error) : null);
    this.status = next;
    this.health = null;
    this.data = emptyData();
    this.updatedAt = null;
    this.lastEventSeq = 0;
    this.lastChatSeq = 0;
    this.lastWs = { playerState: 0, skillbar: 0, metrics: 0, entities: 0 };
    this.emitStatusIfChanged();
  }

  private setErrorStatus(info: BridgeDiscoveryInfo, health: (BridgeHealth & { ok: boolean; error: string | null }) | null, message: string): void {
    this.stopConnectionInternals();
    this.health = null;
    this.data = emptyData();
    this.updatedAt = null;
    this.lastEventSeq = 0;
    this.lastChatSeq = 0;
    this.lastWs = { playerState: 0, skillbar: 0, metrics: 0, entities: 0 };
    this.status = {
      state: 'error',
      baseUrl: `http://127.0.0.1:${info.port}`,
      port: info.port,
      pid: info.pid,
      protocol: health?.protocol ?? info.protocol,
      bridgeVersion: health?.bridgeVersion ?? info.bridgeVersion,
      gwcaVersion: health?.gwcaVersion ?? info.gwcaVersion,
      capabilities: health ? [...health.capabilities] : [],
      lastCheckedAt: this.nowIso(),
      error: this.sanitizeText(message),
    };
    this.emitStatusIfChanged();
  }

  private connect(conn: BridgeConnection, health: BridgeHealth & { ok: boolean; error: string | null }): void {
    this.clearRescanTimer();
    this.stopConnectionInternals();
    this.connection = conn;
    this.health = {
      processId: health.processId,
      protocol: health.protocol,
      bridgeVersion: health.bridgeVersion,
      gwcaVersion: health.gwcaVersion,
      capabilities: [...health.capabilities],
      startedAt: health.startedAt,
    };
    this.data = emptyData();
    this.updatedAt = null;
    this.lastEventSeq = 0;
    this.lastChatSeq = 0;
    this.lastWs = { playerState: 0, skillbar: 0, metrics: 0, entities: 0 };
    this.healthFailures = 0;
    this.cycle = 0;
    this.wsReconnectAttempts = 0;
    this.status = {
      state: 'connected',
      baseUrl: conn.baseUrl,
      port: conn.info.port,
      pid: conn.info.pid,
      protocol: health.protocol,
      bridgeVersion: health.bridgeVersion,
      gwcaVersion: health.gwcaVersion,
      capabilities: [...health.capabilities],
      lastCheckedAt: this.nowIso(),
      error: null,
    };
    this.logger?.info(`Connected to ReforgedBridge on port ${conn.info.port} (pid ${conn.info.pid})`);
    this.emitStatusIfChanged();
    this.openWebSocket();
    this.startPolling();
  }

  private handleDisconnect(reason: string, state: 'unavailable' | 'error'): void {
    const cleanReason = this.sanitizeText(reason);
    this.logger?.warn(`ReforgedBridge disconnected: ${cleanReason}`);
    this.stopConnectionInternals();
    this.health = null;
    this.data = emptyData();
    this.updatedAt = null;
    this.lastEventSeq = 0;
    this.lastChatSeq = 0;
    this.lastWs = { playerState: 0, skillbar: 0, metrics: 0, entities: 0 };
    this.status = {
      state,
      baseUrl: null,
      port: null,
      pid: null,
      protocol: null,
      bridgeVersion: null,
      gwcaVersion: null,
      capabilities: [],
      lastCheckedAt: this.nowIso(),
      error: cleanReason,
    };
    this.emitStatusIfChanged();
    if (this.started && this.isServiceAllowed()) this.scheduleRescan();
  }

  // ── rescan timer ──────────────────────────────────────────────────────────

  private clearRescanTimer(): void {
    if (this.rescanTimer) {
      clearTimeout(this.rescanTimer);
      this.rescanTimer = null;
    }
  }

  private scheduleRescan(): void {
    if (this.disposed || !this.started || !this.isServiceAllowed()) return;
    if (this.status.state === 'connected') return;
    if (this.rescanTimer) return;
    const delay = this.status.state === 'error' ? this.errorRescanIntervalMs : this.rescanIntervalMs;
    this.rescanTimer = setTimeout(() => {
      this.rescanTimer = null;
      void this.scanAndSchedule();
    }, delay);
    this.rescanTimer.unref?.();
  }

  private async scanAndSchedule(): Promise<void> {
    if (this.disposed || !this.started || !this.isServiceAllowed()) return;
    if (this.status.state === 'connected') return;
    try {
      await this.scan();
    } catch (err) {
      this.logger?.warn(`ReforgedBridge scan failed: ${this.sanitizeText(errorMessage(err))}`);
    }
    if (this.disposed || !this.started || !this.isServiceAllowed()) return;
    if ((this.status.state as string) !== 'connected') this.scheduleRescan();
  }

  async rescan(): Promise<BridgeSnapshot> {
    if (this.disposed || !this.isServiceAllowed()) return this.getSnapshot();
    if (this.status.state === 'connected' && this.connection) return this.getSnapshot();
    this.clearRescanTimer();
    try {
      await this.scan();
    } catch (err) {
      this.logger?.warn(`ReforgedBridge rescan failed: ${this.sanitizeText(errorMessage(err))}`);
    }
    if (!this.disposed && this.started && this.isServiceAllowed() && (this.status.state as string) !== 'connected') {
      this.scheduleRescan();
    }
    return this.getSnapshot();
  }

  // ── WebSocket ─────────────────────────────────────────────────────────────

  private wsCtor(): WsCtor | null {
    if (this.options.WebSocketImpl !== undefined) return this.options.WebSocketImpl;
    const globalWs = (globalThis as unknown as { WebSocket?: WsCtor }).WebSocket;
    return typeof globalWs === 'function' ? globalWs : null;
  }

  private clearWsReconnectTimer(): void {
    if (this.wsReconnectTimer) {
      clearTimeout(this.wsReconnectTimer);
      this.wsReconnectTimer = null;
    }
  }

  private closeWebSocket(): void {
    this.wsClosedByApp = true;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close(1000);
      } catch {
        /* ignore */
      }
    }
  }

  private openWebSocket(): void {
    if (this.disposed || !this.connection || !this.isServiceAllowed()) return;
    const Ctor = this.wsCtor();
    if (!Ctor) return;
    this.clearWsReconnectTimer();
    this.closeWebSocket();
    const conn = this.connection;
    // Token travels only in the WS query string; never log this URL.
    const url = `ws://127.0.0.1:${conn.info.port}/api/v1/ws?token=${encodeURIComponent(conn.token)}`;
    let ws: WsLike;
    try {
      ws = new Ctor(url);
    } catch (err) {
      this.logger?.warn(`ReforgedBridge WebSocket could not be opened: ${this.sanitizeText(errorMessage(err))}`);
      this.scheduleWsReconnect();
      return;
    }
    this.ws = ws;
    this.wsClosedByApp = false;
    const onOpen = (): void => {
      if (this.ws !== ws) return;
      this.wsReconnectAttempts = 0;
    };
    const onMessage = (event: unknown): void => {
      if (this.ws !== ws || this.connection !== conn) return;
      const dataObj = (event as { data?: unknown } | null)?.data;
      const text = typeof dataObj === 'string' ? dataObj : typeof event === 'string' ? event : '';
      if (!text) return;
      this.handleWsMessage(text);
    };
    const onClose = (): void => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.wsClosedByApp || this.disposed || !this.connection) return;
      this.scheduleWsReconnect();
    };
    const onError = (): void => {
      /* close handler drives reconnect */
    };
    if (typeof ws.addEventListener === 'function') {
      ws.addEventListener('open', onOpen);
      ws.addEventListener('message', onMessage);
      ws.addEventListener('close', onClose);
      ws.addEventListener('error', onError);
    } else {
      ws.onopen = onOpen;
      ws.onmessage = onMessage;
      ws.onclose = onClose;
      ws.onerror = onError;
    }
  }

  private scheduleWsReconnect(): void {
    if (this.disposed || !this.connection || !this.isServiceAllowed()) return;
    if (this.wsReconnectTimer) return;
    const delay = Math.min(this.wsReconnectMaxMs, this.wsReconnectMinMs * 2 ** this.wsReconnectAttempts);
    this.wsReconnectAttempts += 1;
    this.wsReconnectTimer = setTimeout(() => {
      this.wsReconnectTimer = null;
      this.openWebSocket();
    }, delay);
    this.wsReconnectTimer.unref?.();
  }

  private sendWsConfig(): void {
    if (!this.ws) return;
    const bridge = this.apiConfig().bridge;
    try {
      this.ws.send(JSON.stringify({ type: 'config', entityRange: bridge.entityRange, maxEntities: bridge.maxEntities }));
    } catch {
      /* writer/close error handled by close handler */
    }
  }

  private handleWsMessage(text: string): void {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return;
    }
    if (!isPlainObject(value)) return;
    const type = typeof value.type === 'string' ? value.type : '';
    switch (type) {
      case 'hello': {
        const snap = this.getSnapshot();
        const capabilities = Array.isArray(value.capabilities)
          ? normalizeBridgeCapabilities(value.capabilities)
          : snap.status.capabilities;
        let changed = false;
        let restarted = false;
        const startedAt = typeof value.startedAt === 'string' && value.startedAt.length > 0 ? value.startedAt : null;
        if (startedAt) {
          if (this.wsSessionStartedAt !== null && this.wsSessionStartedAt !== startedAt) {
            // Same-pid bridge restarted (new process session with a fresh event/chat sequence):
            // discard the old rings and sequence cursors so new seq=1 items are accepted.
            this.data.events = [];
            this.data.chat = [];
            this.lastEventSeq = 0;
            this.lastChatSeq = 0;
            this.touchUpdatedAt();
            restarted = true;
          }
          this.wsSessionStartedAt = startedAt;
        }
        if (JSON.stringify(capabilities) !== JSON.stringify(this.status.capabilities)) {
          this.status = { ...this.status, capabilities: [...capabilities] };
          changed = true;
        }
        if (typeof value.gwcaVersion === 'string' && value.gwcaVersion !== this.status.gwcaVersion) {
          this.status = { ...this.status, gwcaVersion: value.gwcaVersion };
          changed = true;
        } else if (value.gwcaVersion === null && this.status.gwcaVersion !== null) {
          this.status = { ...this.status, gwcaVersion: null };
          changed = true;
        }
        if (typeof value.bridgeVersion === 'string' && value.bridgeVersion !== this.status.bridgeVersion) {
          this.status = { ...this.status, bridgeVersion: value.bridgeVersion };
          changed = true;
        }
        if (changed || restarted) this.emitStatusIfChanged();
        this.sendWsConfig();
        break;
      }
      case 'tick': {
        const data = value.data;
        if (!isPlainObject(data)) break;
        const stamp = Date.now();
        if ('playerState' in data) {
          this.setPlayerState(data.playerState);
          this.lastWs.playerState = stamp;
        }
        if ('skillbar' in data) {
          this.setSkillbar(data.skillbar);
          this.lastWs.skillbar = stamp;
        }
        if ('metrics' in data) {
          this.setMetrics(data.metrics);
          this.lastWs.metrics = stamp;
        }
        this.publishSnapshot();
        break;
      }
      case 'entities': {
        const data = value.data;
        const parsed = normalizeBridgeEntities(data, this.apiConfig().bridge.entityRange, this.nowIso());
        if (parsed) {
          this.setEntities(parsed);
          this.lastWs.entities = Date.now();
          this.publishSnapshot();
        }
        break;
      }
      case 'event': {
        const ev = normalizeBridgeEvent(value.data);
        if (!ev) break;
        if (ev.seq <= 1 && this.lastEventSeq > 1) {
          // Bridge restarted its event sequence mid-connection: reset the slice.
          this.data.events = [];
          this.lastEventSeq = 0;
        }
        if (this.mergeEvents([ev], true)) {
          this.lastEventSeq = Math.max(this.lastEventSeq, ev.seq);
          this.publishSnapshot();
        }
        break;
      }
      case 'chat': {
        const msg = normalizeBridgeChat(value.data);
        if (!msg) break;
        if (msg.seq <= 1 && this.lastChatSeq > 1) {
          this.data.chat = [];
          this.lastChatSeq = 0;
        }
        if (this.mergeChat([msg], true)) {
          this.lastChatSeq = Math.max(this.lastChatSeq, msg.seq);
          this.publishSnapshot();
        }
        break;
      }
      case 'heartbeat':
      case 'pong':
      default:
        break;
    }
  }

  // ── data setters ──────────────────────────────────────────────────────────

  private assignField<K extends keyof BridgeData>(key: K, value: BridgeData[K]): boolean {
    if (JSON.stringify(stableValue(this.data[key])) === JSON.stringify(stableValue(value))) return false;
    this.data[key] = value;
    this.touchUpdatedAt();
    return true;
  }

  private setPlayerState(raw: unknown): boolean {
    if (raw !== null && isPlainObject(raw)) {
      return this.assignField('playerState', bridgeNormalizers.playerState(raw as Record<string, unknown>));
    }
    return this.assignField('playerState', null);
  }

  private setSkillbar(raw: unknown): boolean {
    if (raw === null || raw === undefined) return this.assignField('skillbar', null);
    const parsed = normalizeBridgeSkillbar(raw, this.nowIso());
    return parsed ? this.assignField('skillbar', parsed) : false;
  }

  private setMetrics(raw: unknown): boolean {
    if (raw === null || raw === undefined) return this.assignField('metrics', null);
    const parsed = normalizeBridgeMetrics(raw, this.nowIso());
    return parsed ? this.assignField('metrics', parsed) : false;
  }

  private setEntities(value: BridgeEntities | null): boolean {
    return this.assignField('entities', value);
  }

  private setLogin(raw: unknown): boolean {
    if (isPlainObject(raw)) return this.assignField('login', bridgeNormalizers.login(raw as Record<string, unknown>));
    return this.assignField('login', null);
  }

  private setCharacterSelect(raw: unknown): boolean {
    if (!isPlainObject(raw)) {
      const changed = this.assignField('characters', []);
      const changed2 = this.assignField('currentCharacter', null);
      return changed || changed2;
    }
    const parsed = normalizeBridgeCharacterSelect(raw as Record<string, unknown>);
    const changedChars = this.assignField('characters', parsed.characters);
    const changedCurrent = this.assignField('currentCharacter', parsed.currentCharacter);
    return changedChars || changedCurrent;
  }

  private setPlayerInfo(raw: unknown): boolean {
    if (isPlainObject(raw)) return this.assignField('info', bridgeNormalizers.playerInfo(raw as Record<string, unknown>));
    return this.assignField('info', null);
  }

  private setInstance(raw: unknown): boolean {
    if (isPlainObject(raw)) return this.assignField('instance', bridgeNormalizers.instance(raw as Record<string, unknown>));
    return this.assignField('instance', null);
  }

  private setTitle(raw: unknown): boolean {
    if (isPlainObject(raw)) return this.assignField('title', bridgeNormalizers.title(raw as Record<string, unknown>));
    return this.assignField('title', null);
  }

  private setBuildContext(raw: unknown): boolean {
    if (isPlainObject(raw)) return this.assignField('buildContext', bridgeNormalizers.buildContext(raw as Record<string, unknown>));
    return this.assignField('buildContext', null);
  }

  private setBuild(raw: unknown): boolean {
    // BuildEntry is not part of BridgeSnapshot data fields; kept for /player/build Actions/read normalization.
    void raw;
    return false;
  }

  private setQuestLog(raw: unknown): boolean {
    if (isPlainObject(raw)) return this.assignField('questLog', bridgeNormalizers.questLog(raw as Record<string, unknown>));
    return this.assignField('questLog', null);
  }

  private setParty(raw: unknown): boolean {
    if (isPlainObject(raw)) return this.assignField('party', normalizeBridgeParty(raw as Record<string, unknown>));
    return this.assignField('party', null);
  }

  private setInventory(raw: unknown): boolean {
    if (isPlainObject(raw)) {
      const changedSummary = this.assignField('inventory', bridgeNormalizers.inventory(raw as Record<string, unknown>));
      const changedItems = this.assignField('inventoryItems', normalizeBridgeInventoryItems(raw));
      return changedSummary || changedItems;
    }
    const changedSummary = this.assignField('inventory', null);
    const changedItems = this.assignField('inventoryItems', null);
    return changedSummary || changedItems;
  }

  private setSocial(raw: unknown): boolean {
    if (isPlainObject(raw)) return this.assignField('social', normalizeBridgeSocial(raw, this.nowIso()));
    return this.assignField('social', null);
  }

  private mergeEvents(incoming: BridgeEvent[], emitIndividual: boolean): boolean {
    if (incoming.length === 0) return false;
    let events = [...this.data.events];
    let changed = false;
    for (const ev of [...incoming].sort((a, b) => a.seq - b.seq)) {
      if (events.some((e) => e.seq === ev.seq)) continue;
      events.push(ev);
      changed = true;
      if (emitIndividual) this.emit('bridge:event', { ...ev, data: { ...ev.data } });
    }
    if (!changed) return false;
    events.sort((a, b) => a.seq - b.seq);
    if (events.length > 200) events = events.slice(-200);
    this.data.events = events;
    this.touchUpdatedAt();
    return true;
  }

  private mergeChat(incoming: BridgeChatMessage[], emitIndividual: boolean): boolean {
    if (incoming.length === 0) return false;
    let chat = [...this.data.chat];
    let changed = false;
    for (const msg of [...incoming].sort((a, b) => a.seq - b.seq)) {
      if (chat.some((m) => m.seq === msg.seq)) continue;
      chat.push(msg);
      changed = true;
      if (emitIndividual) this.emit('bridge:chat', { ...msg });
    }
    if (!changed) return false;
    chat.sort((a, b) => a.seq - b.seq);
    if (chat.length > 200) chat = chat.slice(-200);
    this.data.chat = chat;
    this.touchUpdatedAt();
    return true;
  }

  // ── REST polling ──────────────────────────────────────────────────────────

  private stopPolling(): void {
    this.pollingEpoch += 1;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private startPolling(): void {
    this.stopPolling();
    if (!this.connection || this.disposed) return;
    const epoch = this.pollingEpoch;
    this.cycle = 0;
    const run = async (): Promise<void> => {
      if (this.disposed || !this.connection || epoch !== this.pollingEpoch) return;
      await this.pollOnce(epoch);
      if (this.disposed || !this.connection || epoch !== this.pollingEpoch) return;
      this.pollTimer = setTimeout(() => {
        this.pollTimer = null;
        void run();
      }, this.pollIntervalMs());
      this.pollTimer.unref?.();
    };
    void run();
  }

  private wsFresh(kind: keyof typeof this.lastWs, intervalMs: number): boolean {
    const at = this.lastWs[kind];
    return at > 0 && Date.now() - at < intervalMs * 2;
  }

  private async pollOnce(epoch: number): Promise<void> {
    if (this.disposed || epoch !== this.pollingEpoch) return;
    const conn = this.connection;
    if (!conn) return;
    const interval = this.pollIntervalMs();
    const bridgeCfg = this.apiConfig().bridge;
    const doSlow = this.cycle % this.heavyEvery === 0;
    this.cycle += 1;
    try {
      // REST responses must never overwrite a newer WebSocket frame that arrived while the
      // request was in flight (record the request start time, compare to lastWs after await).
      if (!this.wsFresh('playerState', interval)) {
        const startedAt = Date.now();
        const res = await this.request(conn, '/player/state');
        if (this.connection !== conn || epoch !== this.pollingEpoch) return;
        if (this.lastWs.playerState < startedAt) {
          this.setPlayerState(res.ok && isPlainObject(res.json) ? res.json : null);
        }
      }
      if (!this.wsFresh('skillbar', interval)) {
        const startedAt = Date.now();
        const res = await this.request(conn, '/skillbar');
        if (this.connection !== conn || epoch !== this.pollingEpoch) return;
        if (this.lastWs.skillbar < startedAt) {
          this.setSkillbar(res.ok && isPlainObject(res.json) ? res.json : null);
        }
      }
      if (!this.wsFresh('metrics', interval)) {
        const startedAt = Date.now();
        const res = await this.request(conn, '/metrics');
        if (this.connection !== conn || epoch !== this.pollingEpoch) return;
        if (this.lastWs.metrics < startedAt) {
          this.setMetrics(res.ok && isPlainObject(res.json) ? res.json : null);
        }
      }
      if (!this.wsFresh('entities', interval)) {
        const startedAt = Date.now();
        const res = await this.request(conn, `/entities?range=${bridgeCfg.entityRange}&limit=${bridgeCfg.maxEntities}`);
        if (this.connection !== conn || epoch !== this.pollingEpoch) return;
        if (this.lastWs.entities < startedAt) {
          this.setEntities(
            res.ok && isPlainObject(res.json)
              ? normalizeBridgeEntities(res.json, bridgeCfg.entityRange, this.nowIso())
              : null,
          );
        }
      }
      await this.fetchEventsAndChat(conn, epoch);
      if (this.connection !== conn || epoch !== this.pollingEpoch) return;
      if (doSlow) {
        await this.runSlowBatch(conn, epoch);
        if (this.connection !== conn || epoch !== this.pollingEpoch) return;
      }
      this.publishSnapshot();
    } catch (err) {
      this.logger?.warn(`ReforgedBridge poll failed: ${this.sanitizeText(errorMessage(err))}`);
    }
  }

  private async fetchEventsAndChat(conn: BridgeConnection, epoch: number): Promise<void> {
    const evRes = await this.request(conn, `/events?since=${this.lastEventSeq}`);
    if (this.disposed || this.connection !== conn || epoch !== this.pollingEpoch) return;
    if (evRes.ok && isPlainObject(evRes.json) && Array.isArray(evRes.json.events)) {
      const latestSeq = typeof evRes.json.latestSeq === 'number' ? evRes.json.latestSeq : null;
      if (latestSeq !== null && latestSeq < this.lastEventSeq) {
        this.data.events = [];
        this.lastEventSeq = 0;
      }
      const baseline = this.lastEventSeq;
      const incoming: BridgeEvent[] = [];
      for (const raw of evRes.json.events) {
        const ev = normalizeBridgeEvent(raw);
        // Skip events already seen/dropped from the 200-item snapshot slice (e.g. WS frames that
        // arrived while this REST catch-up was in flight); REST advances only by what it merged.
        if (ev && ev.seq > baseline) incoming.push(ev);
      }
      if (this.mergeEvents(incoming, true)) {
        for (const ev of incoming) this.lastEventSeq = Math.max(this.lastEventSeq, ev.seq);
      }
    }
    const chatRes = await this.request(conn, `/chat?since=${this.lastChatSeq}&limit=200`);
    if (this.disposed || this.connection !== conn || epoch !== this.pollingEpoch) return;
    if (chatRes.ok && isPlainObject(chatRes.json) && Array.isArray(chatRes.json.messages)) {
      const latestSeq = typeof chatRes.json.latestSeq === 'number' ? chatRes.json.latestSeq : null;
      if (latestSeq !== null && latestSeq < this.lastChatSeq) {
        this.data.chat = [];
        this.lastChatSeq = 0;
      }
      const baseline = this.lastChatSeq;
      const incoming: BridgeChatMessage[] = [];
      for (const raw of chatRes.json.messages) {
        const msg = normalizeBridgeChat(raw);
        if (msg && msg.seq > baseline) incoming.push(msg);
      }
      if (this.mergeChat(incoming, true)) {
        for (const msg of incoming) this.lastChatSeq = Math.max(this.lastChatSeq, msg.seq);
      }
    }
  }

  private async runSlowBatch(conn: BridgeConnection, epoch: number): Promise<void> {
    const apply = (path: string, res: ApiResult): boolean => {
      if (this.connection !== conn || epoch !== this.pollingEpoch) return false;
      const raw = res.ok && isPlainObject(res.json) ? res.json : null;
      switch (path) {
        case '/login':
          this.setLogin(raw);
          break;
        case '/character-select':
          this.setCharacterSelect(raw);
          break;
        case '/player/info':
          this.setPlayerInfo(raw);
          break;
        case '/player/instance-info':
          this.setInstance(raw);
          break;
        case '/player/title':
          this.setTitle(raw);
          break;
        case '/player/build-context':
          this.setBuildContext(raw);
          break;
        case '/player/build':
          this.setBuild(raw);
          break;
        case '/player/quest-log':
          this.setQuestLog(raw);
          break;
        case '/party':
          this.setParty(raw);
          break;
        case '/inventory':
          this.setInventory(raw);
          break;
        case '/social':
          this.setSocial(raw);
          break;
        default:
          break;
      }
      return true;
    };
    const paths = [
      '/login',
      '/character-select',
      '/player/info',
      '/player/instance-info',
      '/player/title',
      '/player/build-context',
      '/player/build',
      '/player/quest-log',
      '/party',
      '/inventory',
      '/social',
    ];
    for (const path of paths) {
      if (this.disposed || epoch !== this.pollingEpoch || this.connection !== conn) return;
      const res = await this.request(conn, path);
      if (!apply(path, res)) return;
    }
    if (this.disposed || epoch !== this.pollingEpoch || this.connection !== conn) return;
    const res = await this.request(conn, '/health', undefined, this.healthTimeoutMs);
    if (this.disposed || epoch !== this.pollingEpoch || this.connection !== conn) return;
    const jsonObj = isPlainObject(res.json) ? res.json : null;
    if (res.ok && jsonObj && jsonObj.ok === true) {
      this.healthFailures = 0;
      const parsed = parseBridgeHealthResponse(jsonObj);
      if (parsed && parsed.ok && this.health) {
        const nextHealth: BridgeHealth = {
          processId: parsed.processId,
          protocol: parsed.protocol,
          bridgeVersion: parsed.bridgeVersion,
          gwcaVersion: parsed.gwcaVersion,
          capabilities: [...parsed.capabilities],
          startedAt: parsed.startedAt,
        };
        const healthChanged = JSON.stringify(nextHealth) !== JSON.stringify(this.health);
        this.health = nextHealth;
        if (healthChanged) {
          this.status = {
            ...this.status,
            protocol: parsed.protocol,
            bridgeVersion: parsed.bridgeVersion,
            gwcaVersion: parsed.gwcaVersion,
            capabilities: [...parsed.capabilities],
          };
          this.emitStatusIfChanged();
        }
      }
      return;
    }
    this.healthFailures += 1;
    const bridgeError =
      jsonObj && typeof jsonObj.error === 'string' && jsonObj.error.length > 0 ? jsonObj.error : null;
    const healthOkFalse = jsonObj !== null && jsonObj.ok === false;
    const reason = bridgeError ?? res.error ?? `Health check failed (HTTP ${res.status})`;
    this.logger?.warn(
      `ReforgedBridge health check failed (${this.healthFailures}/2): ${this.sanitizeText(reason)}`,
    );
    if (this.healthFailures >= 2) {
      this.handleDisconnect(reason, healthOkFalse || bridgeError !== null ? 'error' : 'unavailable');
    }
  }

  // ── actions ───────────────────────────────────────────────────────────────

  private async actionRequest(path: string, init?: RequestInit): Promise<ModActionResult> {
    if (!this.isServiceAllowed()) return { ok: false, error: 'ReforgedBridge is disabled' };
    const conn = this.connection;
    if (!conn || this.status.state !== 'connected') {
      return { ok: false, error: 'ReforgedBridge is not connected' };
    }
    const res = await this.request(conn, path, init, this.actionTimeoutMs);
    if (res.ok) {
      if (isPlainObject(res.json) && res.json.ok === false) {
        const code = typeof res.json.error === 'string' ? res.json.error : null;
        return { ok: false, error: this.sanitizeText(`HTTP ${res.status}${code ? ` ${code}` : ''}`) };
      }
      return { ok: true };
    }
    const code = isPlainObject(res.json) && typeof res.json.error === 'string' ? res.json.error : null;
    const statusPart = res.status > 0 ? `HTTP ${res.status}` : '';
    const fallback = res.error ? this.sanitizeText(res.error) : 'Request failed';
    const error = statusPart && code ? `${statusPart} ${code}` : statusPart || code || fallback;
    return { ok: false, error: this.sanitizeText(error) };
  }

  applyBuild(payload: unknown): Promise<ModActionResult> {
    if (!this.isServiceAllowed()) return Promise.resolve({ ok: false, error: 'ReforgedBridge is disabled' });
    const code = isPlainObject(payload) && typeof payload.code === 'string' ? payload.code.trim() : '';
    if (code.length === 0 || code.length > 1024) return Promise.resolve({ ok: false, error: 'Invalid build template code' });
    return this.actionRequest(`/player/build?code=${encodeURIComponent(code)}`, { method: 'POST' });
  }

  setCharacter(payload: unknown): Promise<ModActionResult> {
    if (!this.isServiceAllowed()) return Promise.resolve({ ok: false, error: 'ReforgedBridge is disabled' });
    const identifier =
      isPlainObject(payload) && typeof payload.identifier === 'string' ? payload.identifier.trim() : '';
    if (identifier.length === 0 || identifier.length > 128) {
      return Promise.resolve({ ok: false, error: 'Invalid character identifier' });
    }
    return this.actionRequest(`/character-select/${encodeURIComponent(identifier)}`, { method: 'POST' });
  }

  setPartyLoadout(payload: unknown): Promise<ModActionResult> {
    if (!this.isServiceAllowed()) return Promise.resolve({ ok: false, error: 'ReforgedBridge is disabled' });
    if (!isPlainObject(payload)) return Promise.resolve({ ok: false, error: 'Invalid party loadout' });
    const loadout = isPlainObject(payload.loadout)
      ? payload.loadout
      : Array.isArray(payload.entries)
        ? payload
        : null;
    if (!loadout || !isValidPartyLoadout(loadout)) {
      return Promise.resolve({ ok: false, error: 'Invalid party loadout' });
    }
    return this.actionRequest('/party', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(loadout),
    });
  }

  // ── injection ─────────────────────────────────────────────────────────────

  private findRunningGamePid(): number | null {
    try {
      const own = this.options.getGameStatus?.();
      if (own && own.pid !== null && own.state !== 'stopped') return own.pid;
    } catch {
      /* ignore */
    }
    if (this.options.probeProcesses) {
      try {
        const probe = this.options.probeProcesses();
        if (probe.ok && probe.pids.length > 0) {
          const pid = probe.pids.find((p) => Number.isInteger(p) && p > 0);
          if (pid !== undefined) return pid;
        }
      } catch {
        /* ignore */
      }
    }
    return null;
  }

  private runInjector(injectorPath: string, args: string[]): Promise<{ code: number | null; stdout: string; stderr: string; error?: string }> {
    return new Promise((resolve) => {
      let settled = false;
      let stdout = '';
      let stderr = '';
      let timer: NodeJS.Timeout | null = null;
      const finish = (result: { code: number | null; stdout: string; stderr: string; error?: string }): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(result);
      };
      let child: ChildProcess;
      try {
        const spawnFn = this.options.spawnFn ?? spawn;
        child = spawnFn(injectorPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (err) {
        resolve({ code: null, stdout: '', stderr: '', error: this.sanitizeText(errorMessage(err)) });
        return;
      }
      timer = setTimeout(() => {
        try {
          child.kill?.();
        } catch {
          /* ignore */
        }
        finish({ code: null, stdout, stderr, error: 'Injector timed out' });
      }, this.injectTimeoutMs);
      timer.unref?.();
      child.stdout?.on?.('data', (chunk: unknown) => {
        if (stdout.length < 2000) stdout += String(chunk);
      });
      child.stderr?.on?.('data', (chunk: unknown) => {
        if (stderr.length < 2000) stderr += String(chunk);
      });
      child.once?.('error', (err: Error) => {
        finish({ code: null, stdout, stderr, error: this.sanitizeText(err?.message || 'Injector failed to start') });
      });
      const onExit = (code: number | null): void => {
        finish({ code, stdout, stderr });
      };
      child.once?.('exit', onExit);
      child.once?.('close', onExit);
    });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
    });
  }

  private async waitForDiscovery(targetPid: number): Promise<ModActionResult> {
    const deadline = Date.now() + this.discoveryPollMs;
    let lastError: string | null = null;
    while (!this.disposed && Date.now() <= deadline) {
      const files = readBridgeDiscoveryFiles(this.discoveryDir());
      const candidate =
        files.find((f) => f.info && f.info.pid === targetPid)?.info ??
        files.find((f) => f.info && this.isPidAlive(f.info.pid))?.info ??
        null;
      if (candidate) {
        const conn: BridgeConnection = {
          info: candidate,
          baseUrl: `http://127.0.0.1:${candidate.port}`,
          token: candidate.token,
        };
        const probe = await this.probeHealth(conn);
        if (probe.kind === 'ok') {
          this.connect(conn, probe.health);
          return { ok: true };
        }
        if (probe.kind === 'bridge-error') {
          this.setErrorStatus(candidate, probe.health, probe.message);
          return { ok: false, error: this.sanitizeText(probe.message) };
        }
        lastError = probe.reason;
      }
      if (Date.now() + this.discoveryPollIntervalMs > deadline) break;
      await this.sleep(this.discoveryPollIntervalMs);
    }
    return { ok: false, error: lastError ? `ReforgedBridge did not become ready: ${this.sanitizeText(lastError)}` : 'ReforgedBridge did not become ready in time' };
  }

  async injectIntoPid(pid: number): Promise<ModActionResult> {
    if (this.disposed) return { ok: false, error: 'ReforgedBridge service is disposed' };
    if (!this.isServiceAllowed()) return { ok: false, error: 'ReforgedBridge is disabled' };
    if (!Number.isInteger(pid) || pid <= 0) return { ok: false, error: 'Invalid game process id' };
    const binDir = this.resolveBinDir();
    const injectorPath = join(binDir, 'refbridge-injector.exe');
    const dllPath = join(binDir, 'refbridge.dll');
    if (!existsSync(injectorPath) || !existsSync(dllPath)) {
      return { ok: false, error: `ReforgedBridge binaries are missing in ${binDir}` };
    }
    this.logger?.info(`Injecting ReforgedBridge into pid ${pid}`);
    const result = await this.runInjector(injectorPath, [String(pid), dllPath]);
    if (result.error) {
      return { ok: false, error: this.sanitizeText(result.error) };
    }
    if (result.code !== 0) {
      const detail = (result.stderr || result.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
      const msg = detail ? `Injector failed (exit ${String(result.code)}): ${detail}` : `Injector failed (exit ${String(result.code)})`;
      return { ok: false, error: this.sanitizeText(msg) };
    }
    return this.waitForDiscovery(pid);
  }

  async inject(): Promise<ModActionResult> {
    if (!this.isServiceAllowed()) return { ok: false, error: 'ReforgedBridge is disabled' };
    const pid = this.findRunningGamePid();
    if (pid === null) return { ok: false, error: 'Guild Wars is not running' };
    return this.injectIntoPid(pid);
  }
}
