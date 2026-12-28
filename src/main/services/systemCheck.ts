import { existsSync, promises as fsp, statSync } from 'node:fs';
import os from 'node:os';
import type {
  ApiMode,
  BridgeStatus,
  GameInstallInfo,
  GWToolboxPluginsState,
  ModsState,
  SystemCheckGroup,
  SystemCheckItem,
  SystemCheckReport,
  SystemCheckStatus,
  TradeStatus,
} from '@shared/contracts';

export const GAME_DRIVE_WARN_FREE_BYTES = 5 * 1024 * 1024 * 1024;

export interface SystemCheckGpuDevice {
  name: string;
  vendor?: string;
}

export interface SystemCheckGpuResult {
  devices: SystemCheckGpuDevice[];
  error?: string | null;
}

export interface SystemCheckStatFs {
  totalBytes: number;
  freeBytes: number;
}

export interface SystemCheckContext {
  now?: () => Date;
  appVersion: string;
  versions?: { electron?: string; chrome?: string; node?: string };
  platform?: string;
  arch?: string;
  osRelease?: () => string;
  cpus?: () => Array<{ model?: string }>;
  memory?: () => { totalBytes: number; freeBytes: number };
  gpu?: () => Promise<SystemCheckGpuResult> | SystemCheckGpuResult;
  /** Current game directory (may differ from the applied one). */
  gameDir?: string | null;
  install?: GameInstallInfo | null;
  mods?: Pick<ModsState, 'conflicts' | 'needsApply' | 'appliedAt' | 'appliedGameDir'> | null;
  bridge?: { status: BridgeStatus; mode: ApiMode; enabled?: boolean } | null;
  /** Latest lines of `bridge.log` (used to detect hooks-enabled vs hookless mode). */
  bridgeLogText?: string | null;
  gwtoolbox?: GWToolboxPluginsState | null;
  trade?: TradeStatus | null;
  /** Free/total bytes for a drive root or folder path (may be async; default `fs.promises.statfs`). */
  statfs?: (path: string) => SystemCheckStatFs | null | Promise<SystemCheckStatFs | null>;
  exeExists?: (path: string) => boolean;
  exeSizeBytes?: number | null;
}

const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;

/** Human-readable byte size (binary units, 1 decimal place above MiB). */
export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return 'unknown';
  if (bytes >= GIB) return `${(bytes / GIB).toFixed(1)} GB`;
  if (bytes >= MIB) return `${(bytes / MIB).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

/** Definitive bridge lifecycle lines (see native/README.md logging section). */
const BRIDGE_HOOKS_MODE_RE = /bridge mode: GWCA hooks enabled \(no GWToolbox detected\)/i;
const BRIDGE_HOOKLESS_MODE_RE = /GWCA hooks disabled for GWToolbox compatibility \(direct-memory mode\)/i;

/**
 * Parse the bridge run mode from `bridge.log` lines (oldest → newest, e.g. rotated `.1` then
 * current; the last definitive line wins):
 * - hooks:    `bridge mode: GWCA hooks enabled (no GWToolbox detected)`
 * - hookless: `GWCA hooks disabled for GWToolbox compatibility (direct-memory mode)`
 * Anything else (e.g. "without hooks" during init, or a failed/partial disable) leaves the
 * mode `'unknown'`, so a disable attempt that never reached `direct-memory mode` is never
 * reported as hookless.
 */
export function parseBridgeModeFromLog(text: string | null | undefined): 'hooks' | 'hookless' | 'unknown' {
  if (typeof text !== 'string' || text.length === 0) return 'unknown';
  let mode: 'hooks' | 'hookless' | 'unknown' = 'unknown';
  for (const line of text.split(/\r?\n/)) {
    if (line.length === 0) continue;
    if (BRIDGE_HOOKLESS_MODE_RE.test(line)) mode = 'hookless';
    else if (BRIDGE_HOOKS_MODE_RE.test(line)) mode = 'hooks';
  }
  return mode;
}

/**
 * Extract a Windows drive root ("C:\\") or POSIX root ("/") from a folder path. Extended-length
 * drive paths (`\\\\?\\C:\\...`) map to their drive root; UNC paths (`\\\\server\\share`,
 * `\\\\?\\UNC\\...`) return null and are passed to statfs as-is by the caller.
 */
export function driveRootOf(path: string): string | null {
  if (typeof path !== 'string' || path.trim().length === 0) return null;
  const value = path.trim();
  const extendedDrive = /^\\\\\?\\([A-Za-z]:)(?:[\\/]|$)/.exec(value);
  if (extendedDrive) return `${extendedDrive[1].toUpperCase()}\\`;
  const drive = /^([A-Za-z]:)[\\/]/.exec(value);
  if (drive) return `${drive[1].toUpperCase()}\\`;
  if (value.startsWith('/')) return '/';
  return null;
}

/** Non-blocking default via `fs.promises.statfs`. */
async function defaultStatfs(target: string): Promise<SystemCheckStatFs | null> {
  try {
    const stats = await fsp.statfs(target);
    const blockSize = Number(stats.bsize);
    const total = Number(stats.blocks) * blockSize;
    const freeBlocks = Number(stats.bavail ?? stats.bfree);
    const free = freeBlocks * blockSize;
    if (!Number.isFinite(total) || !Number.isFinite(free)) return null;
    return { totalBytes: total, freeBytes: free };
  } catch {
    return null;
  }
}

function check(id: string, label: string, status: SystemCheckStatus, value: string, detail?: string): SystemCheckItem {
  return detail !== undefined && detail.length > 0 ? { id, label, status, value, detail } : { id, label, status, value };
}

function tx(text: string): string {
  return text.trim();
}

/**
 * Build the typed system-check report for the `app:systemCheck` RPC and the diagnostics package.
 * Every environment access is injectable, so tests never depend on real hardware.
 */
export async function runSystemCheck(ctx: SystemCheckContext): Promise<SystemCheckReport> {
  const now = ctx.now ?? (() => new Date());
  const platform = ctx.platform ?? process.platform;
  const arch = ctx.arch ?? process.arch;
  const versions = ctx.versions ?? {
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node ?? '',
  };
  const groups: SystemCheckGroup[] = [];

  // ── App ────────────────────────────────────────────────────────────────────
  groups.push({
    id: 'app',
    title: 'App',
    checks: [
      check('app-version', 'App version', 'info', ctx.appVersion || 'unknown'),
      check(
        'app-runtime',
        'Runtime',
        'info',
        `Electron ${versions.electron || '?'} · Chrome ${versions.chrome || '?'} · Node ${versions.node || '?'}`,
      ),
    ],
  });

  // ── System ─────────────────────────────────────────────────────────────────
  let release = '';
  try {
    release = (ctx.osRelease ?? (() => os.release()))();
  } catch {
    release = '';
  }
  let cpuModel = 'unknown';
  let cpuCount = 0;
  try {
    const cpus = (ctx.cpus ?? (() => os.cpus()))();
    cpuCount = cpus.length;
    cpuModel = cpus[0]?.model?.trim() || 'unknown';
  } catch {
    /* keep defaults */
  }
  let memTotal = 0;
  let memFree = 0;
  try {
    const mem = (ctx.memory ?? (() => ({ totalBytes: os.totalmem(), freeBytes: os.freemem() })))();
    memTotal = mem.totalBytes;
    memFree = mem.freeBytes;
  } catch {
    /* keep defaults */
  }
  const memStatus: SystemCheckStatus = memTotal > 0 && memFree < memTotal * 0.05 ? 'warn' : 'ok';
  groups.push({
    id: 'system',
    title: 'System',
    checks: [
      check('system-os', 'Operating system', 'info', tx(`${platform} ${release} (${arch})`)),
      check('system-cpu', 'CPU', 'info', cpuCount > 0 ? `${cpuModel} · ${cpuCount} cores` : cpuModel),
      check(
        'system-memory',
        'Memory',
        memTotal > 0 ? memStatus : 'info',
        memTotal > 0 ? `${formatBytes(memFree)} free of ${formatBytes(memTotal)}` : 'unknown',
      ),
    ],
  });

  // ── GPU ────────────────────────────────────────────────────────────────────
  let gpuDevices: SystemCheckGpuDevice[] = [];
  let gpuError: string | null = null;
  if (ctx.gpu) {
    try {
      const result = await ctx.gpu();
      gpuDevices = Array.isArray(result?.devices) ? result.devices.filter((d) => typeof d?.name === 'string' && d.name.trim().length > 0) : [];
      gpuError = typeof result?.error === 'string' && result.error.length > 0 ? result.error : null;
    } catch (err) {
      gpuError = err instanceof Error ? err.message : 'GPU query failed';
    }
  } else {
    gpuError = 'GPU info provider not configured';
  }
  groups.push({
    id: 'gpu',
    title: 'GPU',
    checks: [
      check(
        'gpu-devices',
        'Graphics adapter',
        gpuDevices.length > 0 ? 'ok' : gpuError ? 'warn' : 'info',
        gpuDevices.length > 0
          ? gpuDevices.map((d) => (d.vendor ? `${d.name} (${d.vendor})` : d.name)).join(' · ')
          : 'Not detected',
        gpuDevices.length === 0 && gpuError ? gpuError : undefined,
      ),
    ],
  });

  // ── Storage (game drive / game folder) ─────────────────────────────────────
  // Drive-letter paths are probed at their drive root; UNC and other paths without a drive
  // root (e.g. \\server\share\GW, \\?\UNC\...) are probed directly so they are not reported
  // as "no game folder".
  const gameDir = ctx.gameDir ?? ctx.install?.directory ?? null;
  const driveRoot = gameDir ? driveRootOf(gameDir) : null;
  const statTarget = gameDir ? driveRoot ?? gameDir.trim() : null;
  const statfs = ctx.statfs ?? defaultStatfs;
  const driveLabel = driveRoot ? `Game drive (${driveRoot})` : 'Game drive';
  let storageItem: SystemCheckItem;
  if (!gameDir || !statTarget) {
    storageItem = check('storage-game-drive', 'Game drive', 'info', 'No game folder detected');
  } else {
    let stats: SystemCheckStatFs | null = null;
    try {
      stats = await statfs(statTarget);
    } catch {
      stats = null;
    }
    if (!stats) {
      storageItem = check(
        'storage-game-drive',
        driveLabel,
        'info',
        `${driveRoot ? driveRoot.replace(/[\\/]+$/, '') || driveRoot : statTarget} · free space unknown`,
      );
    } else {
      const low = stats.freeBytes < GAME_DRIVE_WARN_FREE_BYTES;
      storageItem = check(
        'storage-game-drive',
        driveLabel,
        low ? 'warn' : 'ok',
        `${formatBytes(stats.freeBytes)} free of ${formatBytes(stats.totalBytes)}`,
        low ? 'Less than 5 GB free on the game drive' : undefined,
      );
    }
  }
  groups.push({ id: 'storage', title: 'Storage', checks: [storageItem] });

  // ── Game ───────────────────────────────────────────────────────────────────
  const install = ctx.install ?? null;
  const exe = install?.executablePath ?? null;
  const exeExistsFn = ctx.exeExists ?? ((p: string) => existsSync(p));
  const exeExists = install?.found === true && typeof exe === 'string' && exe.length > 0 && exeExistsFn(exe);
  let exeSize: number | null = ctx.exeSizeBytes ?? null;
  if (exeSize === null && exeExists && exe) {
    try {
      exeSize = statSync(exe).size;
    } catch {
      exeSize = null;
    }
  }
  const gameChecks: SystemCheckItem[] = [
    check(
      'game-install',
      'Installation',
      install?.found === true ? 'ok' : 'error',
      install?.found === true ? install.directory ?? install.executablePath ?? 'detected' : 'Game folder not found',
      install?.found === true ? `Detected via ${install.source}` : undefined,
    ),
    check(
      'game-executable',
      'Gw.exe',
      exeExists ? 'ok' : 'error',
      exe
        ? exeExists
          ? `${exe}${exeSize !== null ? ` (${formatBytes(exeSize)})` : ''}`
          : `Missing: ${exe}`
        : 'Path unknown',
    ),
  ];
  groups.push({ id: 'game', title: 'Game', checks: gameChecks });

  // ── Mods ───────────────────────────────────────────────────────────────────
  const mods = ctx.mods ?? null;
  const modChecks: SystemCheckItem[] = [];
  if (!mods) {
    modChecks.push(check('mods-state', 'Mod loadout', 'info', 'Mods service state not provided'));
  } else {
    const errors = mods.conflicts.filter((c) => c.severity === 'error');
    const status: SystemCheckStatus = errors.length > 0 ? 'error' : mods.needsApply || mods.conflicts.length > 0 ? 'warn' : 'ok';
    const value = errors.length > 0
      ? `${errors.length} error(s)`
      : mods.needsApply
        ? 'Changes pending apply'
        : mods.appliedAt
          ? 'Applied'
          : 'Not applied';
    modChecks.push(
      check('mods-state', 'Loadout', status, value, mods.conflicts.map((c) => c.message).join('; ') || undefined),
    );
    modChecks.push(check('mods-applied-dir', 'Applied game folder', 'info', mods.appliedGameDir ?? 'Not applied yet'));
  }
  groups.push({ id: 'mods', title: 'Mods', checks: modChecks });

  // ── Bridge ─────────────────────────────────────────────────────────────────
  const bridgeChecks: SystemCheckItem[] = [];
  if (!ctx.bridge) {
    bridgeChecks.push(check('bridge-status', 'ReforgedBridge', 'info', 'Bridge status not provided'));
  } else {
    const { status } = ctx.bridge;
    const stateStatus: SystemCheckStatus = status.state === 'connected' ? 'ok' : status.state === 'error' ? 'error' : 'info';
    const enabledNote = ctx.bridge.enabled === false ? ' (disabled in settings)' : '';
    bridgeChecks.push(
      check(
        'bridge-status',
        'ReforgedBridge',
        stateStatus,
        `${status.state} · mode ${ctx.bridge.mode}${enabledNote}`,
        status.error ?? undefined,
      ),
    );
    bridgeChecks.push(
      check(
        'bridge-capabilities',
        'Capabilities',
        'info',
        status.capabilities.length > 0 ? status.capabilities.join(', ') : 'None reported',
      ),
    );
  }
  const logMode = parseBridgeModeFromLog(ctx.bridgeLogText);
  bridgeChecks.push(
    check(
      'bridge-hooks',
      'GWCA mode',
      'info',
      logMode === 'hooks' ? 'Hooks enabled' : logMode === 'hookless' ? 'Hookless (direct memory)' : 'Not available in bridge.log',
    ),
  );
  groups.push({ id: 'bridge', title: 'ReforgedBridge', checks: bridgeChecks });

  // ── GWToolbox ──────────────────────────────────────────────────────────────
  const gwt = ctx.gwtoolbox ?? null;
  const gwtChecks: SystemCheckItem[] = [];
  if (!gwt || !gwt.available) {
    gwtChecks.push(
      check(
        'gwtoolbox-profile',
        'GWToolbox profile',
        'info',
        'Not found',
        gwt?.error ?? 'No GWToolbox++ profile directory with plugins/ or configs/ was found',
      ),
    );
  } else {
    const enabledCount = gwt.plugins.filter((p) => p.enabled).length;
    gwtChecks.push(check('gwtoolbox-profile', 'GWToolbox profile', 'ok', gwt.profileDir ?? 'detected'));
    gwtChecks.push(
      check(
        'gwtoolbox-plugins',
        'Plugins',
        'info',
        `${gwt.plugins.length} installed · ${enabledCount} enabled${gwt.running ? ' · running' : ''}`,
      ),
    );
  }
  groups.push({ id: 'gwtoolbox', title: 'GWToolbox', checks: gwtChecks });

  // ── Trade ──────────────────────────────────────────────────────────────────
  const tradeChecks: SystemCheckItem[] = [];
  for (const channel of ['kamadan', 'ascalon'] as const) {
    const state = ctx.trade?.channels?.[channel]?.state ?? null;
    const label = channel === 'kamadan' ? 'Kamadan' : 'Ascalon';
    const status: SystemCheckStatus = state === 'connected' ? 'ok' : state === 'error' ? 'warn' : 'info';
    tradeChecks.push(
      check(
        `trade-${channel}`,
        label,
        status,
        state ?? 'not connected',
        ctx.trade?.channels?.[channel]?.error ?? undefined,
      ),
    );
  }
  groups.push({ id: 'trade', title: 'Trade', checks: tradeChecks });

  return { generatedAt: now().toISOString(), groups };
}
