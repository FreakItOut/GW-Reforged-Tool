import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { x as tarExtract } from 'tar';
import type {
  GameInstallInfo,
  GameStatus,
  ModActionResult,
  ModActionType,
  ModBackupInfo,
  ModConflict,
  ModId,
  ModProgress,
  ModProgressAction,
  ModsState,
  ModToolInfo,
  TpfMod,
} from '@shared/contracts';
import { isPlainObject, errorMessage } from '@shared/domain/util';
import type { EmitFn, LoggerLike } from './common';
import { noopEmit, SerialQueue, shortError } from './common';
import type { StateStore } from './stateStore';
import { ensureDir, readJsonFile, safeUnlink, writeFileSyncAtomic, writeJsonAtomic } from './fsUtil';
import { createGWToolboxVerifier, type GWToolboxBinaryVerification } from './gwtoolboxSignature';

// ─────────────────────────────────────────────────────────────────────────────
// Constants & tool registry
// ─────────────────────────────────────────────────────────────────────────────

export const MANAGED_TARGETS = ['d3d9.dll', 'dsound.dll', 'modlist.txt'] as const;
export type ManagedTarget = (typeof MANAGED_TARGETS)[number];

export const MOD_TOOL_ORDER: readonly ModId[] = Object.freeze(['gwtoolbox', 'gmod', 'dxvk', 'reshade', 'dsoal']);
/** Proxies that occupy the single `d3d9.dll` slot. */
export const D3D9_PROXIES: readonly ModId[] = Object.freeze(['gmod', 'dxvk', 'reshade']);

const MAX_MANUAL_DLL_BYTES = 100 * 1024 * 1024;
const MAX_TPF_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024;
const LATEST_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_BACKUPS = 20;
/** Bounded per-target history of applied payload hashes (older tool versions survive upgrades). */
const MAX_APPLIED_HISTORY = 8;

export interface ToolDefinition {
  id: ModId;
  name: string;
  tagline: string;
  description: string;
  installMode: 'auto' | 'manual';
  kind: 'loader' | 'proxy';
  proxyTarget: 'd3d9.dll' | 'dsound.dll' | null;
  sourceUrl: string;
  repo: string | null;
  /** Main payload file relative to the tool dir (used for install detection + hashing). */
  payloadFile: string;
  notes: string[];
}

/**
 * GWToolbox++ is pinned to the last known-good release (v1.1.1 hotfix).
 * 8.35 replaced its legacy C++ `gwca.dll` with a C API (`GW_*` only), which breaks C++ GWCA
 * plugins such as WorldCompletion v0.6.1 (their old mangled `?GetMapContext@GW@@...` imports no
 * longer resolve, so LoadLibraryW fails), and 8.35 also has an open upstream crash-on-exit bug
 * (gwdevhub/GWToolboxpp#2791). Our launcher additionally starts GWToolbox.exe with `/localdll`
 * so the managed copy of this pinned release is used instead of the auto-updating Documents copy.
 * Remove this pin once upstream ships a fixed release and compatible plugins.
 */
export const GWTOOLBOX_PINNED_TAG = '8.34_Release';

export const TOOL_DEFINITIONS: Record<ModId, ToolDefinition> = {
  gwtoolbox: {
    id: 'gwtoolbox',
    name: 'GWToolbox++',
    tagline: 'Quest tracker, overlays, travel, builds and timer tools.',
    description:
      'Official GWToolbox++ companion executable, launched alongside Guild Wars about 2.5 seconds after the game starts.',
    installMode: 'auto',
    kind: 'loader',
    proxyTarget: null,
    sourceUrl: 'https://github.com/gwdevhub/GWToolboxpp',
    repo: 'gwdevhub/GWToolboxpp',
    payloadFile: 'GWToolbox.exe',
    notes: [
      'Starts GWToolbox.exe automatically about 2.5 s after Gw.exe when enabled.',
      'No files are placed into the game folder for this tool.',
    ],
  },
  gmod: {
    id: 'gmod',
    name: 'gMod',
    tagline: 'Texture-mod loader (successor to uMod/Texmod).',
    description:
      'Direct3D 9 proxy DLL (gMod.dll renamed to d3d9.dll) that loads .tpf texture mods listed in modlist.txt next to it.',
    installMode: 'auto',
    kind: 'proxy',
    proxyTarget: 'd3d9.dll',
    sourceUrl: 'https://github.com/gwdevhub/gMod',
    repo: 'gwdevhub/gMod',
    payloadFile: 'gMod.dll',
    notes: [
      'Uses the documented d3d9.dll proxy method together with modlist.txt in the game folder.',
      'Known to conflict with ReShade 5.0.1 and newer when both are used as d3d9 proxies.',
    ],
  },
  dxvk: {
    id: 'dxvk',
    name: 'DXVK',
    tagline: 'Vulkan-based D3D9 translation layer (32-bit d3d9.dll).',
    description: 'Direct3D 9 proxy DLL from DXVK (x32/d3d9.dll) that translates Direct3D 9 calls to Vulkan.',
    installMode: 'auto',
    kind: 'proxy',
    proxyTarget: 'd3d9.dll',
    sourceUrl: 'https://github.com/doitsujin/dxvk',
    repo: 'doitsujin/dxvk',
    payloadFile: 'x32/d3d9.dll',
    notes: ['Only the 32-bit x32/d3d9.dll is extracted from the official release archive.', 'Requires a Vulkan-capable GPU/driver.'],
  },
  reshade: {
    id: 'reshade',
    name: 'ReShade',
    tagline: 'Post-processing shader injector (32-bit ReShade32.dll).',
    description: 'Manual import of the 32-bit ReShade DLL (ReShade32.dll), used as a d3d9.dll proxy in the game folder.',
    installMode: 'manual',
    kind: 'proxy',
    proxyTarget: 'd3d9.dll',
    sourceUrl: 'https://reshade.me',
    repo: null,
    payloadFile: 'ReShade32.dll',
    notes: [
      'Download ReShade from reshade.me and import the 32-bit ReShade32.dll.',
      'Known to conflict with gMod when both are used as d3d9 proxies.',
    ],
  },
  dsoal: {
    id: 'dsoal',
    name: 'DSOAL',
    tagline: 'DirectSound to OpenAL soft audio proxy (dsound.dll).',
    description: 'Manual import of the 32-bit dsound.dll proxy from DSOAL, enabling HRTF/OpenAL Soft audio.',
    installMode: 'manual',
    kind: 'proxy',
    proxyTarget: 'dsound.dll',
    sourceUrl: 'https://github.com/Themaister/dsoal',
    repo: null,
    payloadFile: 'dsound.dll',
    notes: ['Import a 32-bit dsound.dll (OpenAL Soft based DSOAL build).'],
  },
};

const MANUAL_DLL_NAME: Partial<Record<ModId, string>> = {
  reshade: 'ReShade32.dll',
  dsoal: 'dsound.dll',
};

// ─────────────────────────────────────────────────────────────────────────────
// Persisted state, originals & backups
// ─────────────────────────────────────────────────────────────────────────────

export interface PersistedModsState {
  enabled: Partial<Record<ModId, boolean>>;
  tpfMods: TpfMod[];
  appliedAt: string | null;
  needsApply: boolean;
  /** Normalized game folder the current loadout was last applied to (null when never applied). */
  appliedGameDir: string | null;
  /** sha256 of the payload we last wrote to each managed game target. */
  appliedHashes: Partial<Record<ManagedTarget, string>>;
  /** sha256 of the modlist.txt content written by the last apply (gMod applied check). */
  modlistHash: string | null;
  /**
   * Bounded per-target history of payload/modlist hashes this tool has written. Lets ownership
   * checks recognise older tool payloads (e.g. after a payload upgrade or a snapshot restore).
   */
  appliedHistory: Partial<Record<ManagedTarget, string[]>>;
}

export interface OriginalEntry {
  existed: boolean;
  hash?: string;
  backupFile?: 'original';
}

interface OriginalsManifest {
  /** Normalized game folder these originals were captured from (absent in legacy manifests). */
  gameDir?: string | null;
  targets: Partial<Record<ManagedTarget, OriginalEntry>>;
}

interface BackupManifest {
  id: string;
  createdAt: string;
  files: string[];
  existed: Record<string, boolean>;
  /** Normalized game folder the snapshot was taken from (absent in legacy backups). */
  gameDir?: string | null;
  /**
   * Ownership metadata captured at snapshot time (before the apply swap). Older manifests lack
   * these fields and fall back to the runtime ownership checks.
   */
  appliedHashes?: Partial<Record<ManagedTarget, string>>;
  modlistHash?: string | null;
  /** sha256 of the snapshot files that were recognised as tool-owned content at snapshot time. */
  ownedHashes?: Partial<Record<ManagedTarget, string>>;
}

interface VersionFile {
  version: string;
  installedAt?: string;
  source?: string;
  importedFrom?: string;
  tag?: string;
}

interface ReleaseAsset {
  name: string;
  url: string;
  size: number | null;
}

interface LatestRelease {
  tag: string;
  version: string;
  assets: ReleaseAsset[];
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Normalize a game folder path for ownership comparisons: absolute, lowercased, no trailing
 * path separator (Windows drive roots keep their backslash, e.g. `c:\`).
 */
export function normalizeGameDirPath(dir: string): string {
  if (typeof dir !== 'string') return '';
  let value = dir.trim();
  if (value.length === 0) return '';
  try {
    value = resolve(value);
  } catch {
    /* keep the raw path when resolving fails */
  }
  value = value.replace(/[\\/]+$/, '');
  if (/^[A-Za-z]:$/.test(value)) value = `${value}\\`;
  return value.toLowerCase();
}

/** Normalize tool versions: strip a leading `v` and trailing `_Release` (case-insensitive). */
export function normalizeVersion(version: string | null | undefined): string {
  if (typeof version !== 'string') return '';
  return version
    .trim()
    .replace(/^v/i, '')
    .replace(/_release$/i, '')
    .trim();
}

export type PeCheck = { ok: true } | { ok: false; error: string };

/**
 * Validate a PE32 (x86, 32-bit) header from a buffer holding at least the DOS + PE headers.
 * `fileSize` is the full file size (for bounds checks). Pure — used by the file validator and tests.
 */
export function inspectPeHeader(head: Uint8Array, fileSize: number, readAt?: (offset: number, length: number) => Uint8Array | null): PeCheck {
  if (fileSize < 0x40) return { ok: false, error: 'File is too small to be a PE file' };
  if (head.length < 0x40) return { ok: false, error: 'Unable to read the DOS header' };
  if (head[0] !== 0x4d || head[1] !== 0x5a) return { ok: false, error: 'Not a valid Windows PE file (missing MZ header)' };
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const peOffset = view.getUint32(0x3c, true);
  if (peOffset < 0x40 || peOffset > 64 * 1024 * 1024) return { ok: false, error: 'Invalid PE header offset' };
  if (peOffset + 24 > fileSize) return { ok: false, error: 'Invalid PE header offset (out of bounds)' };
  if (peOffset + 24 > head.length) {
    if (!readAt) return { ok: false, error: 'Unable to read the PE header' };
    const pe = readAt(peOffset, 24);
    if (!pe || pe.length < 24) return { ok: false, error: 'Unable to read the PE header' };
    return inspectPeHeaderAt(pe, fileSize);
  }
  return inspectPeHeaderAt(head.subarray(peOffset, peOffset + 24), fileSize);
}

function inspectPeHeaderAt(pe: Uint8Array, fileSize: number): PeCheck {
  if (pe.length < 24) return { ok: false, error: 'Truncated PE header' };
  if (pe[0] !== 0x50 || pe[1] !== 0x45 || pe[2] !== 0x00 || pe[3] !== 0x00) {
    return { ok: false, error: 'Not a valid Windows PE file (missing PE signature)' };
  }
  const view = new DataView(pe.buffer, pe.byteOffset, pe.byteLength);
  const machine = view.getUint16(4, true);
  if (machine === 0x8664) return { ok: false, error: '64-bit (x64) DLLs are not supported; import a 32-bit (x86) DLL' };
  if (machine !== 0x014c) {
    return { ok: false, error: `Unsupported PE machine type 0x${machine.toString(16).padStart(4, '0')} (expected x86 0x014c)` };
  }
  return { ok: true };
}

/** Validate that a file is a 32-bit (x86) PE DLL/exe. */
export function validatePe32File(filePath: string): PeCheck {
  let size: number;
  try {
    size = statSync(filePath).size;
  } catch {
    return { ok: false, error: 'File not found' };
  }
  if (size < 0x40) return { ok: false, error: 'File is too small to be a PE file' };
  let fd: number | null = null;
  try {
    fd = openSync(filePath, 'r');
    const head = Buffer.alloc(0x40);
    const readHead = readSync(fd, head, 0, 0x40, 0);
    if (readHead < 0x40) return { ok: false, error: 'Unable to read the DOS header' };
    const readAt = (offset: number, length: number): Uint8Array | null => {
      if (offset + length > size) return null;
      const buf = Buffer.alloc(length);
      const n = readSync(fd as number, buf, 0, length, offset);
      return n === length ? buf : null;
    };
    return inspectPeHeader(head, size, readAt);
  } catch (err) {
    return { ok: false, error: `Unable to read file: ${errorMessage(err)}` };
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function roundTimeId(now: Date): string {
  const iso = now.toISOString(); // 2026-12-24T12:34:56.789Z
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}-${iso.slice(20, 23)}`;
}

function backupDescription(createdAt: string): string {
  // "Loadout YYYY-MM-DD HH:mm"
  const d = new Date(createdAt);
  if (Number.isNaN(d.getTime())) return 'Loadout';
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `Loadout ${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function isModId(value: unknown): value is ModId {
  return typeof value === 'string' && (MOD_TOOL_ORDER as readonly string[]).includes(value);
}

function isModAction(value: unknown): value is ModActionType {
  return (
    value === 'install' ||
    value === 'update' ||
    value === 'uninstall' ||
    value === 'enable' ||
    value === 'disable' ||
    value === 'openFolder'
  );
}

function defaultPersisted(): PersistedModsState {
  return {
    enabled: {},
    tpfMods: [],
    appliedAt: null,
    needsApply: false,
    appliedGameDir: null,
    appliedHashes: {},
    modlistHash: null,
    appliedHistory: {},
  };
}

function sanitizePersisted(raw: unknown): PersistedModsState {
  const base = defaultPersisted();
  if (!isPlainObject(raw)) return base;
  const enabled: Partial<Record<ModId, boolean>> = {};
  if (isPlainObject(raw.enabled)) {
    for (const id of MOD_TOOL_ORDER) {
      if (raw.enabled[id] === true) enabled[id] = true;
    }
  }
  const tpfMods: TpfMod[] = [];
  if (Array.isArray(raw.tpfMods)) {
    for (const item of raw.tpfMods) {
      if (!isPlainObject(item)) continue;
      if (typeof item.id !== 'string' || typeof item.filePath !== 'string' || typeof item.fileName !== 'string') continue;
      tpfMods.push({
        id: item.id,
        name: typeof item.name === 'string' ? item.name : item.fileName,
        fileName: item.fileName,
        filePath: item.filePath,
        sizeBytes: typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes) ? item.sizeBytes : 0,
        sha256: typeof item.sha256 === 'string' ? item.sha256 : '',
        enabled: item.enabled === true,
        tags: Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === 'string') : [],
        importedAt: typeof item.importedAt === 'string' ? item.importedAt : new Date().toISOString(),
      });
    }
  }
  const appliedHashes: Partial<Record<ManagedTarget, string>> = {};
  if (isPlainObject(raw.appliedHashes)) {
    for (const target of MANAGED_TARGETS) {
      const value = raw.appliedHashes[target];
      if (typeof value === 'string' && value.length > 0) appliedHashes[target] = value;
    }
  }
  const appliedHistory: Partial<Record<ManagedTarget, string[]>> = {};
  if (isPlainObject(raw.appliedHistory)) {
    for (const target of MANAGED_TARGETS) {
      const list = raw.appliedHistory[target];
      if (!Array.isArray(list)) continue;
      const hashes: string[] = [];
      for (const value of list) {
        if (typeof value === 'string' && value.length > 0 && !hashes.includes(value)) hashes.push(value);
      }
      if (hashes.length > 0) appliedHistory[target] = hashes.slice(-MAX_APPLIED_HISTORY);
    }
  }
  const appliedGameDir =
    typeof raw.appliedGameDir === 'string' && raw.appliedGameDir.trim().length > 0
      ? normalizeGameDirPath(raw.appliedGameDir)
      : null;
  return {
    enabled,
    tpfMods,
    appliedAt: typeof raw.appliedAt === 'string' ? raw.appliedAt : null,
    needsApply: raw.needsApply === true,
    appliedGameDir: appliedGameDir && appliedGameDir.length > 0 ? appliedGameDir : null,
    appliedHashes,
    modlistHash: typeof raw.modlistHash === 'string' ? raw.modlistHash : null,
    appliedHistory,
  };
}

function writeAllSync(fd: number, buffer: Buffer, length: number): void {
  let offset = 0;
  while (offset < length) {
    offset += writeSync(fd, buffer, offset, length - offset);
  }
}

function copyFileAtomic(from: string, to: string): void {
  ensureDir(dirname(to));
  const data = readFileSync(from);
  writeFileSyncAtomic(to, data);
}

/** Stream a file into `dest` while computing its sha256 (no full-file buffer). */
function copyAndHashFile(source: string, dest: string): { sizeBytes: number; sha256: string } {
  ensureDir(dirname(dest));
  const inFd = openSync(source, 'r');
  let outFd: number | null = null;
  let size = 0;
  try {
    outFd = openSync(dest, 'w');
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const read = readSync(inFd, buffer, 0, buffer.length, null);
      if (read <= 0) break;
      size += read;
      if (size > MAX_TPF_BYTES + 1) throw new Error('File exceeds the 2 GB limit');
      hash.update(buffer.subarray(0, read));
      writeAllSync(outFd, buffer, read);
    }
    return { sizeBytes: size, sha256: hash.digest('hex') };
  } finally {
    try {
      closeSync(inFd);
    } catch {
      /* ignore */
    }
    if (outFd !== null) {
      try {
        closeSync(outFd);
      } catch {
        /* ignore */
      }
    }
  }
}

export interface ModsInstallProvider {
  getCached(): GameInstallInfo | null;
  detectInstall(): GameInstallInfo;
}

export interface ModsServiceOptions {
  userDataPath: string;
  stateStore: StateStore;
  detect: ModsInstallProvider;
  getGameStatus: () => GameStatus;
  /**
   * Synchronous Gw.exe check. `true` = running, `false` = confirmed not running, `null`/undefined =
   * could not verify (probe failed) → callers fail closed and treat the game as running/unknown.
   */
  isGameProcessRunning?: () => boolean | null;
  emit?: EmitFn;
  logger?: LoggerLike;
  fetchFn?: typeof fetch;
  /** Multi-select dialog for TPF import (returns absolute file paths; [] on cancel). */
  pickTpfFiles?: () => Promise<string[]>;
  /** Electron `shell.openPath` adapter. */
  openPath?: (dir: string) => Promise<string>;
  now?: () => Date;
  newId?: () => string;
  /** Test/diagnostic seam: called right before each managed target is replaced (may throw). */
  beforeTargetReplace?: (target: ManagedTarget) => void;
  /**
   * Test/diagnostic seam: called before each stored original is copied into the folder-change
   * archive (may throw to simulate a copy failure; live originals must then stay untouched).
   */
  beforeArchiveCopy?: (target: ManagedTarget, archiveDir: string) => void;
  /** Test seam: overrides the cached GWToolbox.exe verifier (PE + SHA-256 + Authenticode). */
  verifyGWToolbox?: (filePath: string) => GWToolboxBinaryVerification;
}

/** Error returned when a backup/originals set belongs to a different game folder. */
export const GAME_DIR_MISMATCH_ERROR = 'game_dir_mismatch: this backup was created for a different game folder';

// ─────────────────────────────────────────────────────────────────────────────
// Service
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Mod manager: tool registry + GitHub installer, manual DLL import, TPF library, loadout
 * staging/apply/restore with ownership-aware originals, atomic swap + rollback and backups.
 * All mutating operations run through a single serialized queue (single-flight).
 */
export class ModsService {
  private readonly options: ModsServiceOptions;
  private readonly emit: EmitFn;
  private readonly logger?: LoggerLike;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly fetchFn: typeof fetch;
  private readonly toolsDir: string;
  private readonly modsDir: string;
  private readonly tpfDir: string;
  private readonly originalsDir: string;
  private readonly backupsDir: string;
  private readonly queue = new SerialQueue();
  private readonly latestCache = new Map<ModId, { value: LatestRelease | null; fetchedAt: number }>();
  private readonly actionErrors = new Map<ModId, string>();
  private readonly hashCache = new Map<string, { size: number; mtimeMs: number; hash: string }>();
  private readonly gwtoolboxVerifier: (filePath: string) => GWToolboxBinaryVerification;
  private initialized = false;

  constructor(options: ModsServiceOptions) {
    this.options = options;
    this.emit = options.emit ?? noopEmit;
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? (() => randomUUID());
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.toolsDir = join(options.userDataPath, 'tools');
    this.modsDir = join(options.userDataPath, 'mods');
    this.tpfDir = join(this.modsDir, 'tpf');
    this.originalsDir = join(this.modsDir, 'originals');
    this.backupsDir = join(options.userDataPath, 'backups', 'mods');
    this.gwtoolboxVerifier = options.verifyGWToolbox ?? createGWToolboxVerifier();
  }

  init(): void {
    if (this.initialized) return;
    this.initialized = true;
    try {
      mkdirSync(this.toolsDir, { recursive: true });
    } catch {
      /* created lazily on demand */
    }
  }

  // ── state ────────────────────────────────────────────────────────────────

  getState(): ModsState {
    const persisted = this.loadPersisted();
    const gameDir = this.getGameDir();
    // Legacy state without `appliedGameDir`: adopt the current folder when the applied files match.
    const beforeAppliedDir = persisted.appliedGameDir;
    this.evaluateAppliedState(persisted, gameDir, true);
    if (persisted.appliedGameDir !== beforeAppliedDir) this.persistQuietly(persisted);
    const gameStatus = this.safeGameStatus();
    const gameRunning = gameStatus.state !== 'stopped';

    const tools: ModToolInfo[] = MOD_TOOL_ORDER.map((id) => {
      const def = TOOL_DEFINITIONS[id];
      const installed = this.isInstalled(id);
      const versionFile = installed ? this.readInstalledVersion(id) : null;
      const version = installed ? (versionFile?.version ?? null) : null;
      const latest = def.installMode === 'auto' ? (this.latestCache.get(id)?.value?.version ?? null) : null;
      const updateAvailable =
        installed &&
        latest !== null &&
        (version === null || normalizeVersion(latest) !== normalizeVersion(version));
      const enabled = persisted.enabled[id] === true;
      // GWToolbox++ binary verification (cached per path+mtime+size): SHA-256, PE32/x86 header and
      // Authenticode status. Unsigned/unknown never blocks start (reported only); an invalid PE
      // is surfaced through the existing `error` field unless an action error already exists.
      let verification: GWToolboxBinaryVerification | null = null;
      if (id === 'gwtoolbox' && installed) {
        try {
          verification = this.gwtoolboxVerifier(this.payloadPath(id));
        } catch (err) {
          verification = {
            sha256: null,
            peValid: false,
            peError: `Unable to verify GWToolbox.exe: ${errorMessage(err)}`,
            signatureStatus: 'unknown',
            signerSubject: null,
          };
        }
      }
      const verificationError =
        verification && !verification.peValid
          ? `GWToolbox.exe verification failed: ${verification.peError ?? 'not a valid 32-bit (x86) PE file'}`
          : null;
      return {
        id,
        name: def.name,
        tagline: def.tagline,
        description: def.description,
        installMode: def.installMode,
        kind: def.kind,
        proxyTarget: def.proxyTarget,
        installed,
        version,
        latestVersion: latest,
        updateAvailable,
        installPath: installed ? this.toolDir(id) : null,
        sourceUrl: def.sourceUrl,
        enabled,
        applied: this.isApplied(id, def, persisted, gameDir, enabled),
        error: this.actionErrors.get(id) ?? verificationError,
        notes: [...def.notes],
        ...(verification
          ? {
              signatureStatus: verification.signatureStatus,
              signerSubject: verification.signerSubject,
              sha256: verification.sha256,
              peValid: verification.peValid,
            }
          : {}),
      };
    });

    const conflicts = this.computeConflicts(persisted, tools, gameDir, gameRunning);
    return {
      gameDir,
      tools,
      tpfMods: persisted.tpfMods.map((t) => ({ ...t, tags: [...t.tags] })),
      conflicts,
      needsApply: persisted.needsApply,
      appliedAt: persisted.appliedAt,
      appliedGameDir: persisted.appliedGameDir,
      backups: this.listBackups(),
    };
  }

  /**
   * Reconcile the applied loadout with the current game folder. Call at startup (after the game
   * folder is detected) and whenever `game:install` reports a change. When a loadout was applied
   * before and the current folder differs from `appliedGameDir` — or the applied files in the
   * current folder no longer match the applied hashes/modlist — `needsApply` is set and the
   * `game-dir-changed` conflict is reported via `mods:state`. Legacy state without
   * `appliedGameDir` is adopted silently when the applied files still match the current folder.
   * Never touches game files and never reuses originals captured in another folder.
   */
  onGameDirChanged(): void {
    const persisted = this.loadPersisted();
    const gameDir = this.getGameDir();
    const before = persisted.appliedGameDir;
    const state = this.evaluateAppliedState(persisted, gameDir, true);
    let changed = false;
    if (persisted.appliedGameDir !== before) {
      this.persistQuietly(persisted);
      changed = true;
    }
    if (state.status !== 'never' && state.status !== 'ok' && !persisted.needsApply) {
      persisted.needsApply = true;
      this.persistQuietly(persisted);
      changed = true;
    }
    if (changed) this.emitState();
  }

  private persistQuietly(persisted: PersistedModsState): boolean {
    try {
      this.savePersisted(persisted);
      return true;
    } catch (err) {
      this.logger?.warn('Failed to persist mods state', shortError(err));
      return false;
    }
  }

  /** Recompute state, refresh GitHub latest versions (non-fatal) and emit `mods:state`. */
  async refresh(): Promise<ModsState> {
    await this.refreshVersions();
    this.emitState();
    return this.getState();
  }

  /** Fetch latest release info for auto tools (cached 10 min). Never throws. */
  async refreshVersions(): Promise<void> {
    const autoTools = MOD_TOOL_ORDER.filter((id) => TOOL_DEFINITIONS[id].installMode === 'auto');
    await Promise.all(
      autoTools.map(async (id) => {
        try {
          await this.getLatest(id, false);
        } catch {
          /* passive version checks never fail actions */
        }
      }),
    );
  }

  // ── mods:action ──────────────────────────────────────────────────────────

  async action(payload: unknown): Promise<ModActionResult> {
    if (!isPlainObject(payload)) return { ok: false, error: 'Invalid mod action payload' };
    const modId = payload.modId;
    const action = payload.action;
    if (!isModId(modId)) return { ok: false, error: 'Unknown mod id' };
    if (!isModAction(action)) return { ok: false, error: 'Unknown mod action' };

    if (action === 'openFolder') {
      return this.openToolFolder(modId);
    }

    return this.queue.run(async () => {
      if (action === 'install' || action === 'update') {
        const result = await this.performInstall(modId);
        if (result.ok) this.emitState();
        return result;
      }
      if (action === 'uninstall') return this.uninstallTool(modId);
      if (action === 'enable') return this.enableTool(modId);
      return this.disableTool(modId);
    });
  }

  private async openToolFolder(modId: ModId): Promise<ModActionResult> {
    try {
      const dir = this.toolDir(modId);
      ensureDir(dir);
      const error = this.options.openPath ? await this.options.openPath(dir) : '';
      return error ? { ok: false, error } : { ok: true };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  }

  private uninstallTool(modId: ModId): ModActionResult {
    const persisted = this.loadPersisted();
    const dir = this.toolDir(modId);
    try {
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      return { ok: false, error: `Failed to remove ${TOOL_DEFINITIONS[modId].name}: ${errorMessage(err)}` };
    }
    const nextEnabled = { ...persisted.enabled };
    let needsApply = persisted.needsApply;
    if (nextEnabled[modId] === true) {
      nextEnabled[modId] = false;
      needsApply = true;
    }
    this.actionErrors.delete(modId);
    this.hashCache.clear();
    this.savePersisted({ ...persisted, enabled: nextEnabled, needsApply });
    this.emitState();
    return { ok: true };
  }

  private enableTool(modId: ModId): ModActionResult {
    const persisted = this.loadPersisted();
    if (!this.isInstalled(modId)) {
      return { ok: false, error: `${TOOL_DEFINITIONS[modId].name} is not installed` };
    }
    const nextEnabled = { ...persisted.enabled };
    if (D3D9_PROXIES.includes(modId)) {
      for (const other of D3D9_PROXIES) {
        if (other !== modId) delete nextEnabled[other];
      }
    }
    nextEnabled[modId] = true;
    this.actionErrors.delete(modId);
    this.savePersisted({ ...persisted, enabled: nextEnabled, needsApply: true });
    this.emitState();
    return { ok: true };
  }

  private disableTool(modId: ModId): ModActionResult {
    const persisted = this.loadPersisted();
    const wasEnabled = persisted.enabled[modId] === true;
    const nextEnabled = { ...persisted.enabled };
    delete nextEnabled[modId];
    this.actionErrors.delete(modId);
    this.savePersisted({ ...persisted, enabled: nextEnabled, needsApply: wasEnabled ? true : persisted.needsApply });
    this.emitState();
    return { ok: true };
  }

  // ── manual DLL import ────────────────────────────────────────────────────

  async installFromFile(payload: unknown): Promise<ModActionResult> {
    if (!isPlainObject(payload)) return { ok: false, error: 'Invalid import payload' };
    const modId = payload.modId;
    const filePath = payload.filePath;
    if (!isModId(modId)) return { ok: false, error: 'Unknown mod id' };
    if (modId !== 'reshade' && modId !== 'dsoal') {
      return { ok: false, error: 'Only ReShade and DSOAL support manual DLL import' };
    }
    if (typeof filePath !== 'string' || filePath.trim().length === 0) {
      return { ok: false, error: 'No DLL file selected' };
    }
    return this.queue.run(async () => this.performManualImport(modId, resolve(filePath)));
  }

  private performManualImport(modId: 'reshade' | 'dsoal', filePath: string): ModActionResult {
    const def = TOOL_DEFINITIONS[modId];
    const canonicalName = MANUAL_DLL_NAME[modId] as string;
    try {
      if (!existsSync(filePath)) return { ok: false, error: 'Selected file does not exist' };
      const stat = statSync(filePath);
      if (!stat.isFile()) return { ok: false, error: 'Selected path is not a file' };
      if (extname(filePath).toLowerCase() !== '.dll') {
        return { ok: false, error: 'Please select a .dll file' };
      }
      if (stat.size > MAX_MANUAL_DLL_BYTES) {
        return { ok: false, error: 'DLL is too large (maximum 100 MB)' };
      }
      const pe = validatePe32File(filePath);
      if (!pe.ok) {
        this.actionErrors.set(modId, pe.error);
        this.emitState();
        return { ok: false, error: pe.error };
      }
      const dir = this.toolDir(modId);
      ensureDir(dir);
      const dest = join(dir, canonicalName);
      const tmp = join(dir, `${canonicalName}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
      try {
        copyFileSync(filePath, tmp);
        renameSync(tmp, dest);
      } catch (err) {
        safeUnlink(tmp);
        throw err;
      }
      const persisted = this.loadPersisted();
      const nowIso = this.now().toISOString();
      writeJsonAtomic(join(dir, 'version.json'), {
        version: 'manual',
        installedAt: nowIso,
        source: 'import',
        importedFrom: basename(filePath),
      });
      this.actionErrors.delete(modId);
      this.hashCache.clear();
      this.savePersisted({ ...persisted, needsApply: persisted.enabled[modId] === true ? true : persisted.needsApply });
      this.logger?.info(`${def.name} DLL imported as ${canonicalName}`);
      this.emitState();
      return { ok: true };
    } catch (err) {
      const message = `Failed to import DLL: ${errorMessage(err)}`;
      this.actionErrors.set(modId, message);
      this.emitState();
      return { ok: false, error: message };
    }
  }

  // ── GitHub install / update ──────────────────────────────────────────────

  /** Pinned release tag for tools that must not follow upstream `latest` (null = latest). */
  private pinnedTagFor(modId: ModId): string | null {
    return modId === 'gwtoolbox' ? GWTOOLBOX_PINNED_TAG : null;
  }

  private async getLatest(modId: ModId, force: boolean): Promise<LatestRelease | null> {
    const def = TOOL_DEFINITIONS[modId];
    if (!def.repo) return null;
    const cached = this.latestCache.get(modId);
    const nowMs = Date.now();
    if (!force && cached && nowMs - cached.fetchedAt < LATEST_CACHE_TTL_MS) return cached.value;
    const value = await this.fetchLatestRelease(def.repo, this.pinnedTagFor(modId));
    this.latestCache.set(modId, { value, fetchedAt: Date.now() });
    return value;
  }

  /**
   * Resolve a GitHub release: the exact tag endpoint when `pinnedTag` is set (GWToolbox++ 8.34),
   * otherwise `releases/latest`. Missing/malformed releases resolve to null (never throws).
   */
  private async fetchLatestRelease(repo: string, pinnedTag: string | null = null): Promise<LatestRelease | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    timer.unref?.();
    const label = pinnedTag ? `pinned release ${pinnedTag}` : 'latest release';
    try {
      const url = pinnedTag
        ? `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(pinnedTag)}`
        : `https://api.github.com/repos/${repo}/releases/latest`;
      const res = await this.fetchFn(url, {
        method: 'GET',
        headers: { 'User-Agent': 'GW-Reforged-Tool', Accept: 'application/vnd.github+json' },
        signal: controller.signal,
      });
      if (!res.ok) {
        this.logger?.warn(`GitHub ${label} for ${repo} failed (HTTP ${res.status})`);
        return null;
      }
      const json = (await res.json()) as unknown;
      if (!isPlainObject(json) || typeof json.tag_name !== 'string' || json.tag_name.trim().length === 0) {
        this.logger?.warn(`GitHub ${label} for ${repo} has an unexpected shape`);
        return null;
      }
      const rawAssets = Array.isArray(json.assets) ? json.assets : [];
      const assets: ReleaseAsset[] = [];
      for (const raw of rawAssets) {
        if (!isPlainObject(raw)) continue;
        if (typeof raw.name !== 'string' || typeof raw.browser_download_url !== 'string') continue;
        assets.push({
          name: raw.name,
          url: raw.browser_download_url,
          size: typeof raw.size === 'number' && Number.isFinite(raw.size) ? raw.size : null,
        });
      }
      const tag = json.tag_name.trim();
      return { tag, version: normalizeVersion(tag), assets };
    } catch (err) {
      this.logger?.warn(`GitHub ${label} for ${repo} failed: ${shortError(err)}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private emitProgress(modId: ModId, jobId: string, action: ModProgressAction, message: string, percent: number | null = null): void {
    const progress: ModProgress = { jobId, modId, action, percent, message };
    this.emit('mods:progress', progress);
  }

  private async performInstall(modId: ModId): Promise<ModActionResult> {
    const def = TOOL_DEFINITIONS[modId];
    const jobId = randomUUID();
    if (def.installMode !== 'auto') {
      return { ok: false, error: 'Manual install: import the DLL file' };
    }
    this.actionErrors.delete(modId);
    this.emitProgress(modId, jobId, 'resolve', `Resolving latest ${def.name} release`);
    const latest = await this.getLatest(modId, true);
    if (!latest) {
      const pinned = this.pinnedTagFor(modId);
      const error = pinned
        ? `Could not resolve the pinned GitHub release ${pinned} for ${def.name}`
        : `Could not resolve the latest GitHub release for ${def.name}`;
      this.actionErrors.set(modId, error);
      this.emitProgress(modId, jobId, 'error', error);
      return { ok: false, error };
    }
    const tmpDir = join(this.toolsDir, `${modId}.tmp`);
    const stagedFiles: { from: string; to: string }[] = [];
    try {
      rmSync(tmpDir, { recursive: true, force: true });
      ensureDir(tmpDir);

      if (modId === 'gwtoolbox') {
        for (const assetName of ['GWToolbox.exe', 'GWToolboxdll.dll']) {
          const asset = latest.assets.find((a) => a.name === assetName);
          if (!asset) throw new Error(`Release asset ${assetName} was not found`);
          await this.downloadAsset(asset, join(tmpDir, assetName), modId, jobId);
        }
        stagedFiles.push({ from: join(tmpDir, 'GWToolbox.exe'), to: 'GWToolbox.exe' });
        stagedFiles.push({ from: join(tmpDir, 'GWToolboxdll.dll'), to: 'GWToolboxdll.dll' });
      } else if (modId === 'gmod') {
        const asset = latest.assets.find((a) => a.name === 'gMod.dll');
        if (!asset) throw new Error('Release asset gMod.dll was not found');
        const dllPath = join(tmpDir, 'gMod.dll');
        await this.downloadAsset(asset, dllPath, modId, jobId);
        const pe = validatePe32File(dllPath);
        if (!pe.ok) throw new Error(`Downloaded gMod.dll is invalid: ${pe.error}`);
        stagedFiles.push({ from: dllPath, to: 'gMod.dll' });
      } else {
        // dxvk
        const asset =
          latest.assets.find((a) => a.name.toLowerCase().endsWith('.tar.gz')) ??
          latest.assets.find((a) => a.name.toLowerCase().endsWith('.tgz'));
        if (!asset) throw new Error('DXVK release archive (.tar.gz) was not found');
        const archivePath = join(tmpDir, asset.name);
        await this.downloadAsset(asset, archivePath, modId, jobId);
        this.emitProgress(modId, jobId, 'extract', 'Extracting x32/d3d9.dll', null);
        const extractDir = join(tmpDir, 'extract');
        ensureDir(extractDir);
        await tarExtract({
          file: archivePath,
          cwd: extractDir,
          strict: true,
          filter: (entryPath: string) => /(^|\/)x32\/d3d9\.dll$/i.test(entryPath),
        });
        const found = findFile(extractDir, (relativePath) => /(^|[\\/])x32[\\/]d3d9\.dll$/i.test(relativePath));
        if (!found) throw new Error('x32/d3d9.dll was not found in the DXVK archive');
        const pe = validatePe32File(found);
        if (!pe.ok) throw new Error(`Extracted d3d9.dll is invalid: ${pe.error}`);
        const stagedDir = join(tmpDir, 'payload', 'x32');
        ensureDir(stagedDir);
        const stagedDll = join(stagedDir, 'd3d9.dll');
        renameSync(found, stagedDll);
        stagedFiles.push({ from: stagedDll, to: 'x32/d3d9.dll' });
      }

      this.emitProgress(modId, jobId, 'install', `Installing ${def.name} ${latest.version}`, null);
      const destDir = this.toolDir(modId);
      ensureDir(destDir);
      for (const file of stagedFiles) {
        const dest = join(destDir, file.to);
        ensureDir(dirname(dest));
        try {
          renameSync(file.from, dest);
        } catch {
          copyFileSync(file.from, dest);
        }
      }
      writeJsonAtomic(join(destDir, 'version.json'), {
        version: latest.version,
        installedAt: this.now().toISOString(),
        source: 'github',
        tag: latest.tag,
      });
      this.hashCache.clear();
      const persisted = this.loadPersisted();
      const wasEnabled = persisted.enabled[modId] === true;
      if (wasEnabled) this.savePersisted({ ...persisted, needsApply: true });
      this.logger?.info(`${def.name} ${latest.version} installed`);
      this.emitProgress(modId, jobId, 'done', `${def.name} ${latest.version} installed`, 100);
      return { ok: true };
    } catch (err) {
      const message = errorMessage(err);
      this.actionErrors.set(modId, message);
      this.logger?.error(`${def.name} installation failed: ${message}`);
      this.emitProgress(modId, jobId, 'error', message, null);
      return { ok: false, error: message };
    } finally {
      try {
        rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        /* ignore temp cleanup errors */
      }
    }
  }

  private async downloadAsset(asset: ReleaseAsset, destPath: string, modId: ModId, jobId: string): Promise<void> {
    const controller = new AbortController();
    let abortReason: string | null = null;
    let idleTimer: NodeJS.Timeout | null = null;
    const overallTimer = setTimeout(() => {
      abortReason = 'download timed out';
      controller.abort();
    }, 5 * 60 * 1000);
    overallTimer.unref?.();
    const resetIdle = (): void => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        abortReason = 'download stalled (no data for 20 s)';
        controller.abort();
      }, 20_000);
      idleTimer.unref?.();
    };
    resetIdle();
    let fd: number | null = null;
    try {
      ensureDir(dirname(destPath));
      let res: Response;
      try {
        res = await this.fetchFn(asset.url, {
          method: 'GET',
          headers: { 'User-Agent': 'GW-Reforged-Tool' },
          signal: controller.signal,
          redirect: 'follow',
        });
      } catch (err) {
        throw new Error(abortReason ?? `Download failed: ${shortError(err)}`);
      }
      if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
      const headerLength = Number(res.headers.get('content-length'));
      const total = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : asset.size;
      if (total !== null && total > MAX_DOWNLOAD_BYTES) throw new Error('Download exceeds the size limit');

      this.emitProgress(modId, jobId, 'download', `Downloading ${asset.name}`, total && total > 0 ? 0 : null);
      fd = openSync(destPath, 'w');
      let received = 0;
      let lastPercent = -1;
      const writeChunk = (chunk: Uint8Array): void => {
        received += chunk.length;
        if (received > MAX_DOWNLOAD_BYTES) {
          abortReason = 'Download exceeds the size limit';
          controller.abort();
          throw new Error(abortReason);
        }
        const buf = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        writeAllSync(fd as number, buf, buf.length);
        if (total !== null && total > 0) {
          const pct = Math.max(0, Math.min(100, Math.floor((received / total) * 100)));
          if (pct !== lastPercent) {
            lastPercent = pct;
            this.emitProgress(modId, jobId, 'download', `Downloading ${asset.name}`, pct);
          }
        }
        resetIdle();
      };

      try {
        if (res.body && typeof res.body.getReader === 'function') {
          const reader = res.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.length > 0) writeChunk(value);
          }
        } else {
          const buffer = new Uint8Array(await res.arrayBuffer());
          writeChunk(buffer);
        }
      } catch (err) {
        if (abortReason) throw new Error(abortReason);
        throw err instanceof Error ? err : new Error(shortError(err));
      }
      if (received === 0) throw new Error('Download returned an empty file');
      if (fd !== null) {
        closeSync(fd);
        fd = null;
      }
      if (total !== null && total > 0 && received !== total) {
        this.logger?.warn(`Downloaded size for ${asset.name} differs from the expected size (${received}/${total})`);
      }
      this.emitProgress(modId, jobId, 'download', `Downloaded ${asset.name}`, 100);
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      clearTimeout(overallTimer);
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          /* ignore */
        }
      }
    }
  }

  // ── TPF library ──────────────────────────────────────────────────────────

  async importTpf(): Promise<{ ok: boolean; imported: number; error?: string }> {
    let files: string[];
    try {
      files = this.options.pickTpfFiles ? await this.options.pickTpfFiles() : [];
    } catch (err) {
      return { ok: false, imported: 0, error: errorMessage(err) };
    }
    if (!Array.isArray(files) || files.length === 0) return { ok: true, imported: 0 };
    return this.queue.run(async () => this.performImportTpf(files));
  }

  private performImportTpf(files: string[]): { ok: boolean; imported: number; error?: string } {
    const persisted = this.loadPersisted();
    const tpfMods = persisted.tpfMods.map((t) => ({ ...t, tags: [...t.tags] }));
    const knownHashes = new Set(tpfMods.map((t) => t.sha256).filter((h) => h.length > 0));
    let imported = 0;
    ensureDir(this.tpfDir);
    for (const rawFile of files) {
      const source = resolve(String(rawFile));
      const id = this.newId();
      const tempDest = join(this.tpfDir, `.import-${id}.tmp`);
      try {
        if (!existsSync(source)) throw new Error('File does not exist');
        const stat = statSync(source);
        if (!stat.isFile()) throw new Error('Not a file');
        const ext = extname(source).toLowerCase();
        if (ext !== '.tpf' && ext !== '.zip') throw new Error('Only .tpf and .zip texture mods are supported');
        if (stat.size > MAX_TPF_BYTES) throw new Error('File exceeds the 2 GB limit');
        const { sizeBytes, sha256 } = copyAndHashFile(source, tempDest);
        if (knownHashes.has(sha256) || tpfMods.some((t) => t.sha256 === sha256)) {
          safeUnlink(tempDest);
          this.logger?.info(`Skipped duplicate texture mod: ${basename(source)}`);
          continue;
        }
        const fileName = `${id}${ext}`;
        const finalPath = join(this.tpfDir, fileName);
        renameSync(tempDest, finalPath);
        let canonicalPath = resolve(finalPath);
        try {
          canonicalPath = realpathSync(finalPath);
        } catch {
          /* keep resolved path */
        }
        const rawName = basename(source, extname(source)).trim();
        const mod: TpfMod = {
          id,
          name: rawName.length > 0 ? rawName : 'Texture Mod',
          fileName,
          filePath: canonicalPath,
          sizeBytes,
          sha256,
          enabled: true,
          tags: [],
          importedAt: this.now().toISOString(),
        };
        tpfMods.push(mod);
        knownHashes.add(sha256);
        imported += 1;
      } catch (err) {
        safeUnlink(tempDest);
        this.logger?.warn(`Texture mod import failed for ${basename(source)}: ${errorMessage(err)}`);
      }
    }
    if (imported > 0) {
      this.savePersisted({ ...persisted, tpfMods, needsApply: true });
      this.emitState();
    }
    return { ok: true, imported };
  }

  async updateTpf(payload: unknown): Promise<ModsState> {
    return this.queue.run(async () => {
      const persisted = this.loadPersisted();
      if (!isPlainObject(payload) || typeof payload.id !== 'string') return this.getState();
      const index = persisted.tpfMods.findIndex((t) => t.id === payload.id);
      if (index < 0) return this.getState();
      const patch = isPlainObject(payload.patch) ? payload.patch : {};
      const current = persisted.tpfMods[index];
      const next: TpfMod = { ...current, tags: [...current.tags] };
      let needsApply = persisted.needsApply;
      if (typeof patch.enabled === 'boolean' && patch.enabled !== current.enabled) {
        next.enabled = patch.enabled;
        needsApply = true;
      }
      if (typeof patch.name === 'string') {
        const trimmed = patch.name.trim();
        if (trimmed.length > 0) next.name = trimmed.slice(0, 80);
      }
      if (Array.isArray(patch.tags)) {
        const seen = new Set<string>();
        const tags: string[] = [];
        for (const rawTag of patch.tags) {
          if (typeof rawTag !== 'string') continue;
          const tag = rawTag.trim().slice(0, 24);
          if (tag.length === 0) continue;
          const key = tag.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          tags.push(tag);
          if (tags.length >= 8) break;
        }
        next.tags = tags;
      }
      if (
        next.enabled !== current.enabled ||
        next.name !== current.name ||
        JSON.stringify(next.tags) !== JSON.stringify(current.tags)
      ) {
        const tpfMods = persisted.tpfMods.map((t, i) => (i === index ? next : t));
        this.savePersisted({ ...persisted, tpfMods, needsApply });
        this.emitState();
      }
      return this.getState();
    });
  }

  async removeTpf(payload: unknown): Promise<ModsState> {
    return this.queue.run(async () => {
      const persisted = this.loadPersisted();
      if (!isPlainObject(payload) || typeof payload.id !== 'string') return this.getState();
      const entry = persisted.tpfMods.find((t) => t.id === payload.id);
      if (!entry) return this.getState();
      // Containment check (resolve + realpath) BEFORE any unlink. A tampered/out-of-tree
      // `filePath` from state.json is ignored; fall back to the sanitized `<id>.<ext>` fileName
      // inside the managed TPF directory.
      const candidates: string[] = [entry.filePath];
      const fileName = typeof entry.fileName === 'string' ? entry.fileName : '';
      if (fileName.length > 0 && basename(fileName) === fileName && !fileName.includes('..')) {
        candidates.push(join(this.tpfDir, fileName));
      }
      const removed = new Set<string>();
      for (const candidate of candidates) {
        const real = this.resolveContainedPath(candidate, this.tpfDir);
        if (!real) continue;
        const key = real.toLowerCase();
        if (removed.has(key)) continue;
        removed.add(key);
        try {
          unlinkSync(real);
        } catch (err) {
          this.logger?.warn(`Failed to delete texture mod file: ${shortError(err)}`);
        }
      }
      const tpfMods = persisted.tpfMods.filter((t) => t.id !== payload.id);
      this.savePersisted({ ...persisted, tpfMods, needsApply: true });
      this.emitState();
      return this.getState();
    });
  }

  // ── apply loadout ────────────────────────────────────────────────────────

  /**
   * Apply the staged loadout. options.forLaunch is used only by the launcher's pre-launch hook:
   * the launcher holds its starting guard while awaiting that hook (no game process exists yet),
   * so the launcher-state check is skipped for that call; the synchronous process probe still runs.
   */
  async applyLoadout(options?: { forLaunch?: boolean }): Promise<ModActionResult> {
    return this.queue.run(async () => this.performApply(options?.forLaunch === true));
  }

  private performApply(forLaunch = false): ModActionResult {
    const persisted = this.loadPersisted();
    const gameDir = this.getGameDir();
    if (!gameDir) return { ok: false, error: 'Game folder was not found – set up the game installation first' };
    const processState = this.probeGameProcess(forLaunch);
    if (processState.unknown) return { ok: false, error: 'Could not verify that the game is closed' };
    if (processState.running) return { ok: false, error: 'Close the game before applying the loadout' };

    const enabled = persisted.enabled;
    const enabledProxies = D3D9_PROXIES.filter((id) => enabled[id] === true);
    if (enabledProxies.length > 1) {
      return { ok: false, error: 'Only one d3d9 proxy can be enabled (gMod, DXVK or ReShade)' };
    }

    // Verify every enabled tool is installed and read its payload before touching anything.
    const payloadBuffers = new Map<ModId, Buffer>();
    for (const id of MOD_TOOL_ORDER) {
      if (enabled[id] !== true) continue;
      if (!this.isInstalled(id)) {
        return { ok: false, error: `${TOOL_DEFINITIONS[id].name} is enabled but not installed` };
      }
      const targetKey = id === 'gwtoolbox' ? null : id;
      if (targetKey) {
        try {
          payloadBuffers.set(id, readFileSync(this.payloadPath(id)));
        } catch (err) {
          return { ok: false, error: `Failed to read the ${TOOL_DEFINITIONS[id].name} payload: ${errorMessage(err)}` };
        }
      }
    }

    // Write-access preflight before any state/file mutation.
    const probe = join(gameDir, `.gwrt-probe-${process.pid}-${randomBytes(4).toString('hex')}.tmp`);
    try {
      writeFileSync(probe, 'ok', 'utf8');
      unlinkSync(probe);
    } catch (err) {
      safeUnlink(probe);
      return { ok: false, error: `Game folder is not writable: ${errorMessage(err)}` };
    }

    try {
      // 1. Ownership-aware originals refresh.
      const originals = this.refreshOriginals(persisted, gameDir);
      // 2. Compute desired content per managed target.
      const desired: Record<ManagedTarget, Buffer | null> = {
        'd3d9.dll': null,
        'dsound.dll': null,
        'modlist.txt': null,
      };
      if (enabledProxies.length === 1) desired['d3d9.dll'] = payloadBuffers.get(enabledProxies[0]) ?? null;
      if (enabled['dsoal'] === true) desired['dsound.dll'] = payloadBuffers.get('dsoal') ?? null;
      if (enabled['gmod'] === true) {
        desired['modlist.txt'] = Buffer.from(this.buildModlistContent(persisted, true), 'utf8');
      }
      // Targets without a payload: restore the original or remove.
      for (const target of MANAGED_TARGETS) {
        if (desired[target] !== null) continue;
        const original = originals[target];
        if (original?.existed) {
          const backupPath = this.originalBackupPath(target);
          if (!existsSync(backupPath)) {
            return { ok: false, error: `Original backup for ${target} is missing` };
          }
          desired[target] = readFileSync(backupPath);
        } else {
          desired[target] = null;
        }
      }

      // 3. Snapshot backup of current game-dir targets (before modifying them), recording the
      // ownership metadata that describes the files being copied.
      this.createSnapshotBackup(gameDir, persisted);

      // 4. Capture previous content for rollback + stage temp files in the game dir.
      const previous: Record<ManagedTarget, Buffer | null> = {
        'd3d9.dll': null,
        'dsound.dll': null,
        'modlist.txt': null,
      };
      for (const target of MANAGED_TARGETS) {
        const dest = join(gameDir, target);
        if (existsSync(dest)) previous[target] = readFileSync(dest);
      }
      const tempPaths: Partial<Record<ManagedTarget, string>> = {};
      const done: ManagedTarget[] = [];
      try {
        for (const target of MANAGED_TARGETS) {
          const content = desired[target];
          if (content === null) continue;
          const temp = join(gameDir, `.gwrt-${randomBytes(6).toString('hex')}.tmp`);
          writeFileSync(temp, content);
          tempPaths[target] = temp;
        }

        // Re-check right before replacing (closes the poll race). Probe failures fail closed.
        const preSwap = this.probeGameProcess(forLaunch);
        if (preSwap.unknown) throw new Error('Could not verify that the game is closed');
        if (preSwap.running) throw new Error('Close the game before applying the loadout');
        for (const target of MANAGED_TARGETS) {
          this.options.beforeTargetReplace?.(target);
          const recheck = this.probeGameProcess(forLaunch);
          if (recheck.unknown) throw new Error('Could not verify that the game is closed');
          if (recheck.running) throw new Error('Close the game before applying the loadout');
          const dest = join(gameDir, target);
          const content = desired[target];
          if (content !== null) {
            const temp = tempPaths[target] as string;
            renameSync(temp, dest);
            delete tempPaths[target];
            done.push(target);
          } else if (existsSync(dest)) {
            unlinkSync(dest);
            done.push(target);
          }
        }
      } catch (err) {
        // Roll back targets we already replaced, restoring the exact previous content.
        this.rollbackTargets(gameDir, done, previous);
        for (const temp of Object.values(tempPaths)) {
          if (temp) safeUnlink(temp);
        }
        const message = errorMessage(err);
        this.logger?.error(`Loadout apply failed: ${message}`);
        return { ok: false, error: `Failed to apply the loadout: ${message}` };
      }
      // Clean any remaining temp files (e.g. for targets that were not swapped because content was null).
      for (const temp of Object.values(tempPaths)) {
        if (temp) safeUnlink(temp);
      }

      // 5. Persist applied metadata. If the state write fails after the swap, roll the game-dir
      // targets back to their exact previous content so files and ownership metadata never diverge.
      // Only content authored by us (enabled payload / modlist) is an applied hash; a restored
      // original backup is not "owned payload" content.
      const appliedHashes: Partial<Record<ManagedTarget, string>> = {};
      for (const target of MANAGED_TARGETS) {
        const content = desired[target];
        if (content === null) continue;
        const authoredByUs =
          (target === 'd3d9.dll' && enabledProxies.length === 1) ||
          (target === 'dsound.dll' && enabled['dsoal'] === true) ||
          (target === 'modlist.txt' && enabled['gmod'] === true);
        if (authoredByUs) appliedHashes[target] = sha256Hex(content);
      }
      const nowIso = this.now().toISOString();
      this.hashCache.clear();
      try {
        this.savePersisted({
          ...persisted,
          appliedAt: nowIso,
          needsApply: false,
          appliedGameDir: normalizeGameDirPath(gameDir),
          appliedHashes,
          modlistHash: appliedHashes['modlist.txt'] ?? null,
          appliedHistory: this.mergeAppliedHistory(persisted, appliedHashes),
        });
      } catch (persistErr) {
        this.rollbackTargets(gameDir, done, previous);
        this.hashCache.clear();
        const message = errorMessage(persistErr);
        this.logger?.error(`Failed to persist loadout state; game folder was rolled back: ${message}`);
        return { ok: false, error: `Failed to save the loadout state: ${message}` };
      }
      this.emitState();
      return { ok: true };
    } catch (err) {
      const message = errorMessage(err);
      this.logger?.error(`Loadout apply failed: ${message}`);
      return { ok: false, error: message };
    }
  }

  /** Ownership-aware originals tracking (Addendum A.2). */
  private refreshOriginals(persisted: PersistedModsState, gameDir: string): Record<ManagedTarget, OriginalEntry> {
    const normDir = normalizeGameDirPath(gameDir);
    const loaded = this.loadOriginals();
    let baseTargets: Partial<Record<ManagedTarget, OriginalEntry>> = loaded.targets;
    const folderReset = !this.originalsBelongToDir(loaded, persisted, gameDir);
    if (folderReset) {
      // Originals captured in another folder must never be reused: archive them (keeping the old
      // backups intact) and capture fresh originals from the current folder. Abort BEFORE any
      // live original is removed or replaced when archiving fails.
      const archived = this.archiveOriginals(loaded, loaded.gameDir ?? persisted.appliedGameDir ?? 'legacy');
      if (!archived.ok) throw new Error(`Failed to archive existing originals: ${archived.error}`);
      baseTargets = {};
      for (const target of MANAGED_TARGETS) safeUnlink(this.originalBackupPath(target));
    }
    // Persisted ownership metadata (applied hashes, history, modlist hash, installed payload
    // hashes) only describes THIS folder when the loadout was last applied here. After moving to
    // another folder, files found there are captured as originals regardless of matching hashes
    // until the new apply establishes its own baseline.
    const allowPersistedOwnership = !folderReset || persisted.appliedGameDir === normDir;
    const next = {} as Record<ManagedTarget, OriginalEntry>;
    ensureDir(this.originalsDir);
    for (const target of MANAGED_TARGETS) {
      const dest = join(gameDir, target);
      const currentHash = this.hashFileFresh(dest);
      const appliedHash = allowPersistedOwnership ? persisted.appliedHashes[target] ?? null : null;
      const existing = baseTargets[target];
      const backupPath = this.originalBackupPath(target);
      // Defence in depth (P1-1): content that is recognisably our own output (installed tool
      // payload, persisted/expected modlist, known applied-hash history, or a modlist referencing
      // our TPF library) must never overwrite the stored pristine original — even when
      // `appliedHashes` was lost or is stale. A file identical to the stored original is never
      // treated as our payload.
      const storedOriginal = currentHash !== null && this.isStoredOriginalContent(target, currentHash, existing);
      const ownedByUs =
        allowPersistedOwnership &&
        currentHash !== null &&
        !storedOriginal &&
        this.isOwnedContent(target, dest, currentHash, persisted, existing);
      if (currentHash !== null && currentHash !== appliedHash && !ownedByUs) {
        // Current content is pristine or was changed externally (patch, verify, other tool):
        // treat it as the new original.
        if (existing && existing.existed === true && existing.hash === currentHash && existsSync(backupPath)) {
          next[target] = existing;
        } else {
          copyFileAtomic(dest, backupPath);
          next[target] = { existed: true, hash: currentHash, backupFile: 'original' };
        }
      } else if (existing) {
        next[target] = existing;
      } else {
        // Target absent, unchanged since we wrote it, or recognised as our own payload with no
        // earlier record → nothing existed before us.
        next[target] = { existed: false };
      }
    }
    const saved: OriginalsManifest = {
      gameDir: normDir,
      targets: {
        'd3d9.dll': next['d3d9.dll'],
        'dsound.dll': next['dsound.dll'],
        'modlist.txt': next['modlist.txt'],
      },
    };
    writeJsonAtomic(this.originalsManifestPath(), saved);
    return next;
  }

  /**
   * True when the stored originals were captured in `gameDir`. Legacy manifests without
   * `gameDir` belong to the current folder only when the persisted applied state resolves to it
   * (and the applied files match).
   */
  private originalsBelongToDir(manifest: OriginalsManifest, persisted: PersistedModsState, gameDir: string): boolean {
    if (!manifest.targets || Object.keys(manifest.targets).length === 0) return true;
    const normDir = normalizeGameDirPath(gameDir);
    if (typeof manifest.gameDir === 'string' && manifest.gameDir.trim().length > 0) {
      return normalizeGameDirPath(manifest.gameDir) === normDir;
    }
    if (persisted.appliedGameDir !== null) return persisted.appliedGameDir === normDir;
    return this.filesMatchAppliedState(persisted, gameDir);
  }

  /**
   * Copy the current originals set aside before it is replaced for another folder. Reports
   * failure to the caller so no live original is removed/replaced unless the archive succeeded.
   */
  private archiveOriginals(manifest: OriginalsManifest, oldDir: string): { ok: true } | { ok: false; error: string } {
    try {
      const key = sha256Hex(normalizeGameDirPath(oldDir) || oldDir).slice(0, 12);
      const archiveDir = join(this.originalsDir, 'archive', key);
      ensureDir(archiveDir);
      for (const target of MANAGED_TARGETS) {
        const source = this.originalBackupPath(target);
        if (!existsSync(source)) continue;
        this.options.beforeArchiveCopy?.(target, archiveDir);
        copyFileAtomic(source, join(archiveDir, `${target}.orig`));
      }
      writeJsonAtomic(join(archiveDir, 'originals.json'), manifest);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  }

  private createSnapshotBackup(gameDir: string, persisted: PersistedModsState): void {
    const id = roundTimeId(this.now());
    let dir = join(this.backupsDir, id);
    // Extremely unlikely collision within the same millisecond: add a suffix.
    if (existsSync(dir)) dir = join(this.backupsDir, `${id}-${randomBytes(2).toString('hex')}`);
    const backupId = basename(dir);
    ensureDir(dir);
    const createdAt = this.now().toISOString();
    const files: string[] = [];
    const existed: Record<string, boolean> = {};
    const originals = this.loadOriginals();
    const ownedHashes: Partial<Record<ManagedTarget, string>> = {};
    const appliedHashes: Partial<Record<ManagedTarget, string>> = {};
    for (const target of MANAGED_TARGETS) {
      const applied = persisted.appliedHashes[target];
      if (typeof applied === 'string' && applied.length > 0) appliedHashes[target] = applied;
      const source = join(gameDir, target);
      const present = existsSync(source);
      existed[target] = present;
      if (present) {
        copyFileSync(source, join(dir, target));
        files.push(target);
        // The snapshot is taken before the swap, so the current disk content is ours only when
        // the ownership test recognises it (applied hash / history / installed payload /
        // expected modlist) and it is not the stored pristine original.
        const hash = this.hashFileFresh(source);
        const existing = originals.targets[target];
        if (
          hash !== null &&
          !this.isStoredOriginalContent(target, hash, existing) &&
          this.isOwnedContent(target, source, hash, persisted, existing)
        ) {
          ownedHashes[target] = hash;
        }
      }
    }
    const manifest: BackupManifest = {
      id: backupId,
      createdAt,
      files,
      existed,
      gameDir: normalizeGameDirPath(gameDir),
      appliedHashes,
      modlistHash: persisted.modlistHash,
      ownedHashes,
    };
    writeJsonAtomic(join(dir, 'manifest.json'), manifest);
    this.pruneBackups();
  }

  private pruneBackups(): void {
    try {
      const ids = this.listBackupIds();
      for (const id of ids.slice(MAX_BACKUPS)) {
        rmSync(join(this.backupsDir, id), { recursive: true, force: true });
      }
    } catch (err) {
      this.logger?.warn(`Failed to prune mod backups: ${shortError(err)}`);
    }
  }

  private listBackupIds(): string[] {
    if (!existsSync(this.backupsDir)) return [];
    try {
      return readdirSync(this.backupsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .filter((name) => /^[A-Za-z0-9_-]+$/.test(name))
        .sort()
        .reverse();
    } catch {
      return [];
    }
  }

  private listBackups(): ModBackupInfo[] {
    const out: ModBackupInfo[] = [];
    for (const id of this.listBackupIds()) {
      const manifestPath = join(this.backupsDir, id, 'manifest.json');
      const parsed = readJsonFile<unknown>(manifestPath);
      if (!parsed.ok || !isPlainObject(parsed.value)) continue;
      const files = Array.isArray(parsed.value.files)
        ? parsed.value.files.filter((f): f is string => typeof f === 'string' && (MANAGED_TARGETS as readonly string[]).includes(f))
        : [];
      const createdAt = typeof parsed.value.createdAt === 'string' ? parsed.value.createdAt : '';
      const gameDir = typeof parsed.value.gameDir === 'string' && parsed.value.gameDir.trim().length > 0 ? parsed.value.gameDir : null;
      out.push({
        id,
        createdAt,
        description: backupDescription(createdAt),
        files,
        gameDir,
      });
      if (out.length >= MAX_BACKUPS) break;
    }
    return out;
  }

  async restoreBackup(payload: unknown): Promise<ModActionResult> {
    const id = isPlainObject(payload) && typeof payload.id === 'string' ? payload.id : '';
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return { ok: false, error: 'Backup not found' };
    return this.queue.run(async () => this.performRestoreBackup(id));
  }

  private performRestoreBackup(id: string): ModActionResult {
    const dir = join(this.backupsDir, id);
    const manifestPath = join(dir, 'manifest.json');
    if (!existsSync(manifestPath)) return { ok: false, error: 'Backup not found' };
    const parsed = readJsonFile<unknown>(manifestPath);
    if (!parsed.ok || !isPlainObject(parsed.value)) return { ok: false, error: 'Backup manifest is unreadable' };
    const gameDir = this.getGameDir();
    if (!gameDir) return { ok: false, error: 'Game folder was not found – set up the game installation first' };
    const normalizedGameDir = normalizeGameDirPath(gameDir);
    const persisted = this.loadPersisted();
    const backupGameDir =
      typeof parsed.value.gameDir === 'string' && parsed.value.gameDir.trim().length > 0 ? parsed.value.gameDir : null;
    if (backupGameDir !== null) {
      if (normalizeGameDirPath(backupGameDir) !== normalizedGameDir) {
        // Snapshots belong to the folder they were taken from; never write another folder's files.
        return { ok: false, error: GAME_DIR_MISMATCH_ERROR };
      }
    } else if (this.evaluateAppliedState(persisted, gameDir, false).status === 'changed') {
      // Legacy snapshot without `gameDir`: accept only when nothing indicates that the game folder
      // changed since the loadout was applied (same folder, applied files still match). After a
      // folder change such a snapshot may contain files from the old folder and is rejected.
      return { ok: false, error: GAME_DIR_MISMATCH_ERROR };
    }
    const processState = this.probeGameProcess();
    if (processState.unknown) return { ok: false, error: 'Could not verify that the game is closed' };
    if (processState.running) return { ok: false, error: 'Close the game before restoring a backup' };

    const probe = join(gameDir, `.gwrt-probe-${process.pid}-${randomBytes(4).toString('hex')}.tmp`);
    try {
      writeFileSync(probe, 'ok', 'utf8');
      unlinkSync(probe);
    } catch (err) {
      safeUnlink(probe);
      return { ok: false, error: `Game folder is not writable: ${errorMessage(err)}` };
    }

    const existedRaw = isPlainObject(parsed.value.existed) ? parsed.value.existed : {};
    // Owned-content metadata captured in the snapshot manifest (absent in older backups → fall
    // back to the runtime ownership checks below).
    const manifestOwnedHashes: Partial<Record<ManagedTarget, string>> = {};
    const manifestAppliedHashes: Partial<Record<ManagedTarget, string>> = {};
    const rawOwnedHashes = isPlainObject(parsed.value.ownedHashes) ? parsed.value.ownedHashes : null;
    const rawAppliedHashes = isPlainObject(parsed.value.appliedHashes) ? parsed.value.appliedHashes : null;
    for (const target of MANAGED_TARGETS) {
      const owned = rawOwnedHashes ? rawOwnedHashes[target] : undefined;
      if (typeof owned === 'string' && owned.length > 0) manifestOwnedHashes[target] = owned;
      const applied = rawAppliedHashes ? rawAppliedHashes[target] : undefined;
      if (typeof applied === 'string' && applied.length > 0) manifestAppliedHashes[target] = applied;
    }
    const manifestModlistHash = typeof parsed.value.modlistHash === 'string' ? parsed.value.modlistHash : null;
    const manifestOwnedByHash = (target: ManagedTarget, hash: string): boolean => {
      if (rawOwnedHashes) return manifestOwnedHashes[target] === hash;
      if (manifestAppliedHashes[target] === hash) return true;
      return target === 'modlist.txt' && manifestModlistHash !== null && manifestModlistHash === hash;
    };

    // Originals from another folder are archived before any game file is touched: when the
    // archive fails, abort with everything (originals, manifest, game files, state) unchanged.
    const loadedOriginals = this.loadOriginals();
    const originalsBelong = this.originalsBelongToDir(loadedOriginals, persisted, gameDir);
    if (!originalsBelong) {
      const archived = this.archiveOriginals(loadedOriginals, loadedOriginals.gameDir ?? persisted.appliedGameDir ?? 'legacy');
      if (!archived.ok) return { ok: false, error: `Failed to archive existing originals: ${archived.error}` };
    }

    const previous: Partial<Record<ManagedTarget, Buffer | null>> = {};
    for (const target of MANAGED_TARGETS) {
      const dest = join(gameDir, target);
      previous[target] = existsSync(dest) ? readFileSync(dest) : null;
    }
    const restored: ManagedTarget[] = [];
    const rollbackGameFiles = (): void => {
      for (const target of [...restored].reverse()) {
        const prev = previous[target];
        if (prev === undefined) continue;
        try {
          if (prev !== null) writeFileSyncAtomic(join(gameDir, target), prev);
          else safeUnlink(join(gameDir, target));
        } catch {
          /* best effort rollback */
        }
      }
    };
    try {
      for (const target of MANAGED_TARGETS) {
        const dest = join(gameDir, target);
        const existed = existedRaw[target] === true;
        if (existed) {
          const backupFile = join(dir, target);
          if (!existsSync(backupFile)) throw new Error(`Backup file for ${target} is missing`);
          writeFileSyncAtomic(dest, readFileSync(backupFile));
        } else if (existsSync(dest)) {
          unlinkSync(dest);
        }
        restored.push(target);
      }
    } catch (err) {
      rollbackGameFiles();
      const message = errorMessage(err);
      return { ok: false, error: `Failed to restore backup: ${message}` };
    }
    this.hashCache.clear();
    // Ownership re-derivation (P1-1/R1): snapshots are taken on every apply, so a restored snapshot
    // may contain our own payload (applied-state snapshot, possibly from an older tool payload
    // version) or pristine content. Files recorded as ours in the snapshot manifest (or matching
    // the runtime ownership checks) keep the stored pristine originals and get appliedHashes
    // recorded; everything else restored is pristine content and becomes the stored original.

    // Snapshot the live originals (.orig files + manifest) so a failed manifest/state write can
    // roll back bytes as well as metadata — game files, originals and state stay consistent.
    const originalsSnapshot: Partial<Record<ManagedTarget, Buffer | null>> = {};
    for (const target of MANAGED_TARGETS) {
      const backupPath = this.originalBackupPath(target);
      originalsSnapshot[target] = existsSync(backupPath) ? readFileSync(backupPath) : null;
    }
    const rollbackAll = (): void => {
      rollbackGameFiles();
      for (const target of MANAGED_TARGETS) {
        const backupPath = this.originalBackupPath(target);
        const snap = originalsSnapshot[target];
        try {
          if (snap !== null && snap !== undefined) writeFileSyncAtomic(backupPath, snap);
          else safeUnlink(backupPath);
        } catch {
          /* best effort rollback */
        }
      }
      try {
        writeJsonAtomic(this.originalsManifestPath(), loadedOriginals);
      } catch {
        /* best effort manifest restore */
      }
      this.hashCache.clear();
    };

    const originalsManifest: OriginalsManifest = originalsBelong
      ? loadedOriginals
      : { targets: {}, gameDir: normalizedGameDir };
    const nextTargets: Partial<Record<ManagedTarget, OriginalEntry>> = { ...originalsManifest.targets };
    const appliedHashes: Partial<Record<ManagedTarget, string>> = {};
    let modlistHash: string | null = null;
    try {
      if (!originalsBelong) {
        for (const target of MANAGED_TARGETS) safeUnlink(this.originalBackupPath(target));
      }
      ensureDir(this.originalsDir);
      for (const target of MANAGED_TARGETS) {
        const dest = join(gameDir, target);
        const hash = existsSync(dest) ? this.hashFileFresh(dest) : null;
        const existing = originalsManifest.targets[target];
        const storedOriginal = hash !== null && this.isStoredOriginalContent(target, hash, existing);
        const manifestOwned = hash !== null && manifestOwnedByHash(target, hash);
        const runtimeOwned = hash !== null && !storedOriginal && this.isOwnedContent(target, dest, hash, persisted, existing);
        // Legacy manifest fail-safe (P2-2): a pre-hardening snapshot (no ownedHashes) may restore an
        // old tool payload that current state/history no longer knows. If a pristine original is
        // already stored for this target, never overwrite it with the unrecognised restored content;
        // keep the stored original and record the restored hash as known applied content (bounded
        // appliedHistory via mergeAppliedHistory) so later re-apply/disable cycles restore pristine.
        const backupPathForTarget = this.originalBackupPath(target);
        const legacyFailSafe =
          hash !== null &&
          rawOwnedHashes === null &&
          !manifestOwned &&
          !storedOriginal &&
          existing !== undefined &&
          existing.existed === true &&
          existsSync(backupPathForTarget);
        const owned = hash !== null && (manifestOwned || runtimeOwned || legacyFailSafe);
        if (owned && hash !== null) {
          appliedHashes[target] = hash;
          if (target === 'modlist.txt') modlistHash = hash;
          if (!existing) nextTargets[target] = { existed: false };
        } else if (hash !== null) {
          const backupPath = this.originalBackupPath(target);
          if (!(existing && existing.existed === true && existing.hash === hash && existsSync(backupPath))) {
            copyFileAtomic(dest, backupPath);
          }
          nextTargets[target] = { existed: true, hash, backupFile: 'original' };
        } else {
          nextTargets[target] = { existed: false };
          safeUnlink(this.originalBackupPath(target));
        }
      }
      writeJsonAtomic(this.originalsManifestPath(), {
        gameDir: normalizedGameDir,
        targets: {
          'd3d9.dll': nextTargets['d3d9.dll'],
          'dsound.dll': nextTargets['dsound.dll'],
          'modlist.txt': nextTargets['modlist.txt'],
        },
      } as OriginalsManifest);
      this.savePersisted({
        ...persisted,
        appliedAt: null,
        needsApply: true,
        appliedGameDir: null,
        appliedHashes,
        modlistHash,
        appliedHistory: this.mergeAppliedHistory(persisted, appliedHashes),
      });
    } catch (err) {
      // Persistence failure after restoring files: roll the game-dir targets back, restore the
      // previous originals (.orig bytes + manifest) so files, originals and state stay consistent.
      rollbackAll();
      const message = errorMessage(err);
      return { ok: false, error: `Failed to restore backup: ${message}` };
    }
    this.emitState();
    return { ok: true };
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  private loadPersisted(): PersistedModsState {
    try {
      return sanitizePersisted(this.options.stateStore.get().mods);
    } catch {
      return defaultPersisted();
    }
  }

  private savePersisted(next: PersistedModsState): void {
    const appliedHistory: Partial<Record<ManagedTarget, string[]>> = {};
    for (const target of MANAGED_TARGETS) {
      const list = next.appliedHistory?.[target];
      if (Array.isArray(list) && list.length > 0) appliedHistory[target] = [...list];
    }
    const clean: PersistedModsState = {
      enabled: { ...next.enabled },
      tpfMods: next.tpfMods.map((t) => ({ ...t, tags: [...t.tags] })),
      appliedAt: next.appliedAt,
      needsApply: next.needsApply,
      appliedGameDir: next.appliedGameDir ? normalizeGameDirPath(next.appliedGameDir) : null,
      appliedHashes: { ...next.appliedHashes },
      modlistHash: next.modlistHash,
      appliedHistory,
    };
    this.options.stateStore.update((draft) => {
      draft.mods = clean as unknown as Record<string, unknown>;
    });
  }

  private emitState(): void {
    this.emit('mods:state', this.getState());
  }

  private getGameDir(): string | null {
    try {
      const cached = this.options.detect.getCached();
      if (cached) return cached.found ? cached.directory : null;
      const fresh = this.options.detect.detectInstall();
      return fresh.found ? fresh.directory : null;
    } catch {
      return null;
    }
  }

  private safeGameStatus(): GameStatus {
    try {
      return this.options.getGameStatus();
    } catch {
      return {
        state: 'stopped',
        pid: null,
        executablePath: null,
        startedAt: null,
        external: false,
        characterName: null,
        autoRestarts: 0,
      };
    }
  }

  /**
   * Fail-closed process probe: a running game state, a positive process match OR an unavailable
   * probe (null/throw) all block game-dir writes. `unknown` distinguishes "cannot verify".
   */
  private probeGameProcess(forLaunch = false): { running: boolean; unknown: boolean } {
    if (!forLaunch && this.safeGameStatus().state !== 'stopped') return { running: true, unknown: false };
    if (!this.options.isGameProcessRunning) return { running: false, unknown: false };
    try {
      const result = this.options.isGameProcessRunning();
      if (result === null || result === undefined) return { running: true, unknown: true };
      return { running: result === true, unknown: false };
    } catch {
      return { running: true, unknown: true };
    }
  }

  /** Roll back already replaced targets to their captured previous content (best effort). */
  private rollbackTargets(
    gameDir: string,
    done: readonly ManagedTarget[],
    previous: Partial<Record<ManagedTarget, Buffer | null>>,
  ): void {
    for (const target of [...done].reverse()) {
      const dest = join(gameDir, target);
      const prev = previous[target];
      if (prev === undefined) continue;
      try {
        if (prev !== null) writeFileSyncAtomic(dest, prev);
        else safeUnlink(dest);
      } catch (rollbackErr) {
        this.logger?.error(`Rollback for ${target} failed: ${shortError(rollbackErr)}`);
      }
    }
  }

  private payloadHash(id: ModId): string | null {
    if (!this.isInstalled(id)) return null;
    return this.hashFileCached(this.payloadPath(id));
  }

  /** gMod `modlist.txt` content for the currently staged TPF set (existing files only). */
  private buildModlistContent(persisted: PersistedModsState, logMissing: boolean): string {
    const lines: string[] = [];
    for (const tpf of persisted.tpfMods) {
      if (!tpf.enabled) continue;
      if (existsSync(tpf.filePath)) lines.push(tpf.filePath);
      else if (logMissing) this.logger?.warn(`Texture mod file is missing and was skipped: ${tpf.name}`);
    }
    return lines.length > 0 ? `${lines.join('\n')}\n` : '';
  }

  /** True when every line of a modlist file references a TPF file in our library. */
  private modlistMatchesLibrary(filePath: string, persisted: PersistedModsState): boolean {
    try {
      const text = readFileSync(filePath, 'utf8');
      if (text.length === 0) return false;
      const known = new Set(persisted.tpfMods.map((t) => t.filePath.toLowerCase()));
      const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
      return lines.length > 0 && lines.every((line) => known.has(line.toLowerCase()));
    } catch {
      return false;
    }
  }

  /**
   * True when `hash` equals the stored pristine original managed for `target` (so an old applied
   * hash or a coincidental payload match must not reclassify the original as our content).
   */
  private isStoredOriginalContent(target: ManagedTarget, hash: string, existing: OriginalEntry | undefined): boolean {
    if (!existing || existing.existed !== true) return false;
    if (typeof existing.hash === 'string' && existing.hash.length > 0) return existing.hash === hash;
    const backupPath = this.originalBackupPath(target);
    return existsSync(backupPath) && this.hashFileFresh(backupPath) === hash;
  }

  /**
   * Merge the previous applied hashes + history and the newly applied hashes into a bounded
   * per-target history (newest last, deduplicated). Stored original hashes are never recorded as
   * tool-owned payload history.
   */
  private mergeAppliedHistory(
    prev: PersistedModsState,
    newHashes: Partial<Record<ManagedTarget, string>>,
  ): Partial<Record<ManagedTarget, string[]>> {
    const originals = this.loadOriginals();
    const out: Partial<Record<ManagedTarget, string[]>> = {};
    for (const target of MANAGED_TARGETS) {
      const existing = originals.targets[target];
      const list: string[] = [];
      const push = (hash: string | undefined | null): void => {
        if (typeof hash !== 'string' || hash.length === 0) return;
        if (existing && existing.existed === true && existing.hash === hash) return;
        if (list.includes(hash)) return;
        list.push(hash);
      };
      const previousHistory = Array.isArray(prev.appliedHistory?.[target]) ? prev.appliedHistory[target] as string[] : [];
      for (const hash of previousHistory) push(hash);
      push(prev.appliedHashes[target]);
      push(newHashes[target]);
      if (list.length > 0) out[target] = list.slice(-MAX_APPLIED_HISTORY);
    }
    return out;
  }

  /**
   * Ownership test used by `refreshOriginals`, `createSnapshotBackup` and `restoreBackup`: true
   * when `hash` matches content this tool produced — the persisted applied hash / applied-hash
   * history for the target, an installed tool payload (d3d9 proxies / DSOAL), the persisted or
   * expected gMod modlist, an empty modlist when the stored original says none existed, or a
   * modlist referencing our TPF library. `filePath` is only read for the modlist library check.
   */
  private isOwnedContent(
    target: ManagedTarget,
    filePath: string,
    hash: string,
    persisted: PersistedModsState,
    existing?: OriginalEntry,
  ): boolean {
    if (persisted.appliedHashes[target] === hash) return true;
    if (Array.isArray(persisted.appliedHistory?.[target]) && persisted.appliedHistory[target]!.includes(hash)) return true;
    if (target === 'd3d9.dll') return D3D9_PROXIES.some((id) => this.payloadHash(id) === hash);
    if (target === 'dsound.dll') return this.payloadHash('dsoal') === hash;
    if (persisted.modlistHash !== null && persisted.modlistHash === hash) return true;
    const expected = Buffer.from(this.buildModlistContent(persisted, false), 'utf8');
    if (sha256Hex(expected) === hash) {
      if (expected.length > 0) return true;
      // Empty modlist: we write a 0-byte modlist.txt when gMod is enabled with zero TPF mods.
      // Without history/applied-hash evidence (checked above), accept it only while gMod is staged
      // enabled (or the stored original says nothing existed before us and gMod is the owner).
      // Requiring gMod to be enabled narrows the P3 false positive where an external tool creates a
      // 0-byte modlist after our baseline; a genuinely pre-existing 0-byte file is kept as original.
      if (persisted.enabled.gmod === true && existing && existing.existed === false) return true;
    }
    return target === 'modlist.txt' && this.modlistMatchesLibrary(filePath, persisted);
  }

  /** True when `rel` (from path.relative(base, candidate)) stays inside `base`. */
  private isRelativeInside(rel: string): boolean {
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../') && !isAbsolute(rel);
  }

  /**
   * Resolve `filePath` only when it — after resolving symlinks/realpath — stays inside `dir`.
   * Returns the canonical real path, or null when outside/missing (callers must not touch it).
   */
  private resolveContainedPath(filePath: string, dir: string): string | null {
    try {
      const base = resolve(dir);
      const candidate = resolve(filePath);
      if (!this.isRelativeInside(relative(base, candidate))) return null;
      if (!existsSync(base) || !existsSync(candidate)) return null;
      const realBase = realpathSync(base);
      const realCandidate = realpathSync(candidate);
      if (!this.isRelativeInside(relative(realBase, realCandidate))) return null;
      return realCandidate;
    } catch {
      return null;
    }
  }

  private toolDir(id: ModId): string {
    return join(this.toolsDir, id);
  }

  private payloadPath(id: ModId): string {
    return join(this.toolDir(id), TOOL_DEFINITIONS[id].payloadFile);
  }

  private isInstalled(id: ModId): boolean {
    try {
      return existsSync(this.payloadPath(id));
    } catch {
      return false;
    }
  }

  private readInstalledVersion(id: ModId): VersionFile | null {
    const parsed = readJsonFile<unknown>(join(this.toolDir(id), 'version.json'));
    if (!parsed.ok || !isPlainObject(parsed.value)) return null;
    const v = parsed.value;
    return {
      version: typeof v.version === 'string' ? v.version : '',
      installedAt: typeof v.installedAt === 'string' ? v.installedAt : undefined,
      source: typeof v.source === 'string' ? v.source : undefined,
      importedFrom: typeof v.importedFrom === 'string' ? v.importedFrom : undefined,
      tag: typeof v.tag === 'string' ? v.tag : undefined,
    };
  }

  private originalsManifestPath(): string {
    return join(this.originalsDir, 'originals.json');
  }

  private originalBackupPath(target: ManagedTarget): string {
    return join(this.originalsDir, `${target}.orig`);
  }

  private loadOriginals(): OriginalsManifest {
    const parsed = readJsonFile<unknown>(this.originalsManifestPath());
    if (!parsed.ok || !isPlainObject(parsed.value) || !isPlainObject(parsed.value.targets)) return { targets: {} };
    const gameDir =
      typeof parsed.value.gameDir === 'string' && parsed.value.gameDir.trim().length > 0
        ? normalizeGameDirPath(parsed.value.gameDir)
        : null;
    const targets: Partial<Record<ManagedTarget, OriginalEntry>> = {};
    for (const target of MANAGED_TARGETS) {
      const raw = parsed.value.targets[target];
      if (!isPlainObject(raw)) continue;
      if (typeof raw.existed !== 'boolean') continue;
      targets[target] = {
        existed: raw.existed,
        hash: typeof raw.hash === 'string' ? raw.hash : undefined,
        backupFile: raw.backupFile === 'original' ? 'original' : undefined,
      };
    }
    return gameDir ? { gameDir, targets } : { targets };
  }

  /**
   * True when every recorded applied hash/modlist hash matches the files in `gameDir`.
   * With `allowEmpty`, a state that tracks no files at all (e.g. the last apply had no
   * file-writing mods enabled) also matches — callers must only use this when the persisted
   * `appliedGameDir` already equals `gameDir`. Legacy backfill requires at least one check.
   */
  private filesMatchAppliedState(persisted: PersistedModsState, gameDir: string, allowEmpty = false): boolean {
    let checked = 0;
    for (const target of MANAGED_TARGETS) {
      const applied = persisted.appliedHashes[target];
      if (typeof applied === 'string' && applied.length > 0) {
        checked += 1;
        if (this.hashFileCached(join(gameDir, target)) !== applied) return false;
      }
    }
    if (typeof persisted.modlistHash === 'string' && persisted.modlistHash.length > 0) {
      checked += 1;
      if (this.hashFileCached(join(gameDir, 'modlist.txt')) !== persisted.modlistHash) return false;
    }
    return checked > 0 || allowEmpty;
  }

  /**
   * Compare the persisted applied state with the current game folder.
   * - `never`: nothing was applied yet (no appliedAt and no appliedGameDir).
   * - `ok`: applied folder equals the current folder and the applied hashes/modlist still match.
   * - `changed`: folder differs, files no longer match, or legacy state (no appliedGameDir) that
   *   cannot be matched to the current folder (treated as not applied).
   * With `allowBackfill`, legacy state that still matches the current folder adopts it.
   */
  private evaluateAppliedState(
    persisted: PersistedModsState,
    gameDir: string | null,
    allowBackfill: boolean,
  ): { status: 'never' | 'ok' | 'changed'; appliedGameDir: string | null } {
    const hasApplied = persisted.appliedAt !== null || persisted.appliedGameDir !== null;
    if (!hasApplied) return { status: 'never', appliedGameDir: null };
    const normalizedCurrent = gameDir ? normalizeGameDirPath(gameDir) : null;
    if (persisted.appliedGameDir === null) {
      if (allowBackfill && normalizedCurrent !== null && gameDir && this.filesMatchAppliedState(persisted, gameDir)) {
        persisted.appliedGameDir = normalizedCurrent;
        return { status: 'ok', appliedGameDir: normalizedCurrent };
      }
      return { status: 'changed', appliedGameDir: null };
    }
    if (normalizedCurrent === null || normalizedCurrent !== persisted.appliedGameDir) {
      return { status: 'changed', appliedGameDir: persisted.appliedGameDir };
    }
    // Zero-file applies (no proxy / gMod enabled) persist no hashes; for the same applied folder
    // that still counts as matching, otherwise every apply would look stale on the next start.
    if (!gameDir || !this.filesMatchAppliedState(persisted, gameDir, true)) {
      return { status: 'changed', appliedGameDir: persisted.appliedGameDir };
    }
    return { status: 'ok', appliedGameDir: persisted.appliedGameDir };
  }

  private isApplied(
    id: ModId,
    def: ToolDefinition,
    persisted: PersistedModsState,
    gameDir: string | null,
    enabled: boolean,
  ): boolean {
    if (!enabled || !this.isInstalled(id)) return false;
    if (def.kind === 'loader') return true;
    if (!gameDir) return false;
    // The loadout must have been applied to this exact folder (never another one).
    if (!persisted.appliedGameDir || persisted.appliedGameDir !== normalizeGameDirPath(gameDir)) return false;
    const target = def.proxyTarget;
    if (!target) return false;
    const payloadHash = this.hashFileCached(this.payloadPath(id));
    if (!payloadHash) return false;
    if (target === 'd3d9.dll' && !D3D9_PROXIES.includes(id)) return false;
    const currentHash = this.hashFileCached(join(gameDir, target));
    if (!currentHash || currentHash !== payloadHash) return false;
    if (id === 'gmod') {
      if (persisted.modlistHash === null) return false;
      const modlistHash = this.hashFileCached(join(gameDir, 'modlist.txt'));
      if (!modlistHash || modlistHash !== persisted.modlistHash) return false;
    }
    return true;
  }

  private computeConflicts(
    persisted: PersistedModsState,
    tools: ModToolInfo[],
    gameDir: string | null,
    gameRunning: boolean,
  ): ModConflict[] {
    const conflicts: ModConflict[] = [];
    const enabledIds = MOD_TOOL_ORDER.filter((id) => persisted.enabled[id] === true);
    const enabledTpf = persisted.tpfMods.filter((t) => t.enabled);
    const byId = new Map(tools.map((t) => [t.id, t]));

    if (!gameDir && (enabledIds.length > 0 || enabledTpf.length > 0)) {
      conflicts.push({
        severity: 'error',
        kind: 'missing-game',
        mods: enabledIds,
        message: 'Game folder not found – mods cannot be applied until the installation is detected',
      });
    }

    // Applied loadout vs. current game folder: report when the folder changed since the last
    // apply or the applied files were replaced/removed in the current folder.
    const appliedState = this.evaluateAppliedState(persisted, gameDir, false);
    if (appliedState.status === 'changed') {
      const normalizedCurrent = gameDir ? normalizeGameDirPath(gameDir) : null;
      const folderDiffers =
        appliedState.appliedGameDir === null ||
        normalizedCurrent === null ||
        appliedState.appliedGameDir !== normalizedCurrent;
      conflicts.push({
        severity: 'warning',
        kind: 'game-dir-changed',
        mods: [],
        message: folderDiffers
          ? `Mods were applied to a different game folder (applied: ${appliedState.appliedGameDir ?? 'unknown'}; current: ${normalizedCurrent ?? 'not detected'}). Apply the loadout again.`
          : `Applied mod files no longer match the files in the game folder (${normalizedCurrent}). Apply the loadout again.`,
      });
    }

    if (gameRunning && persisted.needsApply) {
      conflicts.push({
        severity: 'warning',
        kind: 'game-running',
        mods: [],
        message: 'Close the game before applying the loadout',
      });
    }

    const missingInstall = enabledIds.filter((id) => !byId.get(id)?.installed);
    if (missingInstall.length > 0) {
      conflicts.push({
        severity: 'error',
        kind: 'missing-install',
        mods: missingInstall,
        message: `Enabled mods are not installed: ${missingInstall.map((id) => TOOL_DEFINITIONS[id].name).join(', ')}`,
      });
    }

    const enabledProxies = D3D9_PROXIES.filter((id) => persisted.enabled[id] === true);
    if (enabledProxies.length > 1) {
      conflicts.push({
        severity: 'error',
        kind: 'proxy-conflict',
        mods: enabledProxies,
        message: 'Only one d3d9 proxy (gMod, DXVK or ReShade) can be enabled at a time',
      });
    }

    const missingTpf = enabledTpf.filter((t) => !existsSync(t.filePath));
    if (missingTpf.length > 0) {
      conflicts.push({
        severity: 'warning',
        kind: 'missing-tpf',
        mods: [],
        message: `Texture mod files are missing: ${missingTpf.map((t) => t.name).join(', ')}`,
      });
    }

    if (persisted.enabled['gmod'] === true && enabledTpf.length === 0) {
      conflicts.push({
        severity: 'warning',
        kind: 'no-mods',
        mods: ['gmod'],
        message: 'gMod is enabled but no texture mods (TPF) are enabled',
      });
    }

    return conflicts;
  }

  private hashFileFresh(path: string): string | null {
    try {
      const stat = statSync(path);
      if (!stat.isFile()) return null;
      return sha256Hex(readFileSync(path));
    } catch {
      return null;
    }
  }

  private hashFileCached(path: string): string | null {
    try {
      const stat = statSync(path);
      if (!stat.isFile()) return null;
      const cached = this.hashCache.get(path);
      if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached.hash;
      const hash = sha256Hex(readFileSync(path));
      this.hashCache.set(path, { size: stat.size, mtimeMs: stat.mtimeMs, hash });
      return hash;
    } catch {
      return null;
    }
  }

}

function findFile(dir: string, predicate: (relativePath: string, fullPath: string) => boolean, base = dir): string | null {
  let entries: import('node:fs').Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = findFile(full, predicate, base);
      if (nested) return nested;
    } else if (entry.isFile()) {
      const relative = full.slice(base.length + 1);
      if (predicate(relative, full)) return full;
    }
  }
  return null;
}
