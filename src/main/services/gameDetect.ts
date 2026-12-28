import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import type { AppConfig, GameInstallInfo, GameInstallSource, ViewId } from '@shared/contracts';
import type { EmitFn, LoggerLike } from './common';
import { noopEmit } from './common';
import type { StateStore } from './stateStore';
import type { NotificationKind } from '@shared/contracts';

export interface FileStat {
  size: number;
  mtimeMs: number;
}

export interface GameDetectOptions {
  userDataPath: string;
  getConfig: () => AppConfig;
  stateStore: StateStore;
  emit?: EmitFn;
  logger?: LoggerLike;
  notify?: (input: { kind: NotificationKind; title: string; body: string; view?: ViewId | null; desktop?: boolean }) => void;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  fileExists?: (path: string) => boolean;
  isDirectory?: (path: string) => boolean;
  readDir?: (path: string) => string[];
  readTextFile?: (path: string) => string | null;
  statFile?: (path: string) => FileStat | null;
  isWritableDir?: (path: string) => boolean;
  /** Sync command runner for `reg query` (defaults to execFileSync on win32). */
  exec?: (command: string, args: string[]) => string | null;
  /** Overrides the common-path candidate list (tests). */
  commonPaths?: string[];
  /** Overrides the Steam root list (tests); `[]` disables Steam detection. */
  steamRoots?: string[];
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure parsers (exported for tests)
// ─────────────────────────────────────────────────────────────────────────────

/** Extract library `path` values from Steam's `libraryfolders.vdf`. */
export function parseLibraryFoldersVdf(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  if (typeof text !== 'string') return out;
  const re = /"path"\s+"([^"]+)"/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const path = match[1].replace(/\\\\/g, '\\').trim();
    if (!path) continue;
    const key = path.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(path);
  }
  return out;
}

/** Extract `installdir` from a Steam `appmanifest_<appid>.acf`. */
export function parseAppManifestInstalldir(text: string): string | null {
  if (typeof text !== 'string') return null;
  const match = /"installdir"\s+"([^"]+)"/i.exec(text);
  return match ? match[1].trim() : null;
}

/** Extract string values from `reg query <key>` output. */
export function parseRegQueryValues(output: string): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  if (typeof output !== 'string') return out;
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s+(.+?)\s{2,}REG_(?:EXPAND_)?SZ\s{2,}(.*)$/.exec(line);
    if (!match) continue;
    const value = match[2].trim();
    if (value) out.push({ name: match[1].trim(), value });
  }
  return out;
}

/** Human-readable byte size (MB/GB) for notifications. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Service
// ─────────────────────────────────────────────────────────────────────────────

const REGISTRY_KEYS = [
  'HKLM\\SOFTWARE\\WOW6432Node\\ArenaNet\\Guild Wars',
  'HKLM\\SOFTWARE\\WOW6432Node\\ArenaNet\\Guild Wars Reforged',
  'HKLM\\SOFTWARE\\ArenaNet\\Guild Wars',
  'HKLM\\SOFTWARE\\ArenaNet\\Guild Wars Reforged',
  'HKCU\\Software\\ArenaNet\\Guild Wars',
  'HKCU\\Software\\ArenaNet\\Guild Wars Reforged',
];

const STEAM_REGISTRY_KEY = 'HKCU\\Software\\Valve\\Steam';
const STEAM_APP_ID = 29720;

/**
 * Locates the Guild Wars install (config → Steam → registry → common paths), reads Gw.dat
 * metadata, caches the result and tracks the Gw.dat patch baseline in state.json.
 */
export class GameDetectService {
  private readonly options: GameDetectOptions;
  private readonly emit: EmitFn;
  private readonly logger?: LoggerLike;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private cached: GameInstallInfo | null = null;

  constructor(options: GameDetectOptions) {
    this.options = options;
    this.emit = options.emit ?? noopEmit;
    this.logger = options.logger;
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
  }

  getCached(): GameInstallInfo | null {
    return this.cached ? JSON.parse(JSON.stringify(this.cached)) as GameInstallInfo : null;
  }

  /** Full detection run. Emits `game:install` on changes and patch notifications. */
  detectInstall(): GameInstallInfo {
    const info = this.detect();
    return this.finishDetection(info);
  }

  /** Re-stat the known install (used on launch/exit) without re-running registry/Steam scans. */
  recheck(): GameInstallInfo {
    if (this.cached && this.cached.found && this.cached.executablePath && this.exists(this.cached.executablePath)) {
      const info = this.buildInfo(this.cached.executablePath, this.cached.source, []);
      return this.finishDetection(info);
    }
    return this.detectInstall();
  }

  // ── detection stages ──────────────────────────────────────────────────────

  private detect(): GameInstallInfo {
    const config = this.options.getConfig();
    const preWarnings: string[] = [];

    // 1. Config override
    const configured = (config.game.executablePath ?? '').trim();
    if (configured.length > 0) {
      const found = this.resolveConfiguredPath(configured);
      if (found) return this.buildInfo(found, 'config', preWarnings);
      preWarnings.push(`Configured game path was not found: ${configured}`);
    }

    // 2. Steam
    const steam = this.detectSteam();
    if (steam) return this.buildInfo(steam, 'steam', preWarnings);

    // 3. Registry
    const registry = this.detectRegistry();
    if (registry) return this.buildInfo(registry, 'registry', preWarnings);

    // 4. Common paths
    for (const candidate of this.commonPathCandidates()) {
      if (this.exists(candidate)) return this.buildInfo(resolve(candidate), 'common', preWarnings);
    }

    return {
      found: false,
      executablePath: null,
      directory: null,
      source: 'none',
      version: null,
      datSizeBytes: null,
      datModifiedAt: null,
      executableModifiedAt: null,
      warnings: preWarnings,
    };
  }

  private resolveConfiguredPath(rawPath: string): string | null {
    let value = rawPath.trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).trim();
    if (value.length === 0) return null;
    const abs = resolve(value);
    if (this.isDir(abs)) return this.findExeInDir(abs);
    if (this.exists(abs) && basename(abs).toLowerCase() === 'gw.exe') return abs;
    return null;
  }

  private findExeInDir(dir: string): string | null {
    const direct = join(dir, 'Gw.exe');
    if (this.exists(direct)) return direct;
    // Case-sensitive filesystems fallback (Windows is normally case-insensitive).
    try {
      const entries = (this.options.readDir ?? defaultReadDir)(dir);
      const entry = entries.find((e) => e.toLowerCase() === 'gw.exe');
      if (entry) {
        const candidate = join(dir, entry);
        if (this.exists(candidate)) return candidate;
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  private readText(filePath: string): string | null {
    if (this.options.readTextFile) return this.options.readTextFile(filePath);
    try {
      return readFileSync(filePath, 'utf8');
    } catch {
      return null;
    }
  }

  private exec(command: string, args: string[]): string | null {
    if (this.options.exec) return this.options.exec(command, args);
    if (this.platform !== 'win32') return null;
    try {
      return execFileSync(command, args, { encoding: 'utf8', timeout: 2000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return null;
    }
  }

  private steamRootCandidates(): string[] {
    if (this.options.steamRoots) return this.options.steamRoots;
    const roots: string[] = [];
    const reg = this.exec('reg', ['query', STEAM_REGISTRY_KEY]);
    if (reg) {
      for (const entry of parseRegQueryValues(reg)) {
        if (/steampath|steam\s*path|install/i.test(entry.name)) roots.push(entry.value);
      }
    }
    const pf86 = this.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
    const pf = this.env['ProgramFiles'] ?? 'C:\\Program Files';
    roots.push(join(pf86, 'Steam'), join(pf, 'Steam'), 'C:\\Steam');
    return dedupePaths(roots);
  }

  private detectSteam(): string | null {
    const roots = this.steamRootCandidates().filter((r) => r.length > 0);
    for (const root of roots) {
      const libraries: string[] = [root];
      const vdf = this.readText(join(root, 'steamapps', 'libraryfolders.vdf'));
      if (vdf) libraries.push(...parseLibraryFoldersVdf(vdf));
      for (const lib of dedupePaths(libraries)) {
        const steamapps = join(lib, 'steamapps');
        const manifest = this.readText(join(steamapps, `appmanifest_${STEAM_APP_ID}.acf`));
        if (manifest) {
          const installdir = parseAppManifestInstalldir(manifest);
          if (installdir) {
            const exe = join(steamapps, 'common', installdir, 'Gw.exe');
            if (this.exists(exe)) return resolve(exe);
            const resolvedExe = this.findExeInDir(join(steamapps, 'common', installdir));
            if (resolvedExe) return resolve(resolvedExe);
          }
        }
        const named = [
          join(steamapps, 'common', 'Guild Wars Reforged', 'Gw.exe'),
          join(steamapps, 'common', 'Guild Wars', 'Gw.exe'),
        ];
        for (const candidate of named) {
          if (this.exists(candidate)) return resolve(candidate);
        }
        const commonDir = join(steamapps, 'common');
        if (this.isDir(commonDir)) {
          let dirs: string[] = [];
          try {
            dirs = (this.options.readDir ?? defaultReadDir)(commonDir).slice().sort();
          } catch {
            dirs = [];
          }
          for (const dir of dirs) {
            const candidate = join(commonDir, dir, 'Gw.exe');
            if (this.exists(candidate)) return resolve(candidate);
          }
        }
      }
    }
    return null;
  }

  private detectRegistry(): string | null {
    if (this.platform !== 'win32' && !this.options.exec) return null;
    for (const key of REGISTRY_KEYS) {
      const output = this.exec('reg', ['query', key]);
      if (!output) continue;
      for (const entry of parseRegQueryValues(output)) {
        const expanded = entry.value.replace(/%([^%]+)%/g, (whole, name: string) => this.env[name] ?? whole);
        if (!expanded) continue;
        const trimmed = expanded.replace(/^"|"$/g, '');
        if (/\.exe$/i.test(trimmed)) {
          if (this.exists(trimmed) && basename(trimmed).toLowerCase() === 'gw.exe') return resolve(trimmed);
        } else {
          const exe = this.findExeInDir(trimmed);
          if (exe) return resolve(exe);
        }
      }
    }
    return null;
  }

  private commonPathCandidates(): string[] {
    if (this.options.commonPaths) return this.options.commonPaths;
    const pf86 = this.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
    const pf = this.env['ProgramFiles'] ?? 'C:\\Program Files';
    const candidates: string[] = [];
    for (const base of [pf86, pf]) {
      for (const name of ['Guild Wars', 'Guild Wars Reforged']) candidates.push(join(base, name, 'Gw.exe'));
    }
    for (const drive of ['C', 'D', 'E', 'F', 'G', 'H']) {
      for (const name of ['Guild Wars', 'Guild Wars Reforged']) candidates.push(`${drive}:\\${name}\\Gw.exe`);
      for (const name of ['Guild Wars', 'Guild Wars Reforged']) {
        candidates.push(`${drive}:\\SteamLibrary\\steamapps\\common\\${name}\\Gw.exe`);
      }
    }
    return dedupePaths(candidates);
  }

  // ── info building ─────────────────────────────────────────────────────────

  private buildInfo(exePath: string, source: GameInstallSource, preWarnings: string[]): GameInstallInfo {
    const exe = resolve(exePath);
    const directory = dirname(exe);
    const warnings = [...preWarnings];
    const exeStat = this.stat(exe);

    let datStat: FileStat | null = null;
    const localDat = join(directory, 'Gw.dat');
    if (this.exists(localDat)) {
      datStat = this.stat(localDat);
    } else {
      const appData = this.env.APPDATA;
      if (appData) {
        const candidate = join(appData, 'Guild Wars', 'Gw.dat');
        if (this.exists(candidate)) datStat = this.stat(candidate);
      }
      if (!datStat) {
        const profile = this.env.USERPROFILE;
        if (profile) {
          const candidate = join(profile, 'Documents', 'Guild Wars', 'Gw.dat');
          if (this.exists(candidate)) datStat = this.stat(candidate);
        }
      }
    }
    if (!datStat) warnings.push('Gw.dat was not found next to Gw.exe');
    if (!this.isWritableDir(directory)) warnings.push('Game folder may not be writable (mods require write access)');

    return {
      found: true,
      executablePath: exe,
      directory,
      source,
      version: null,
      datSizeBytes: datStat ? datStat.size : null,
      datModifiedAt: datStat ? new Date(datStat.mtimeMs).toISOString() : null,
      executableModifiedAt: exeStat ? new Date(exeStat.mtimeMs).toISOString() : null,
      warnings,
    };
  }

  // ── caching, events & patch baseline ──────────────────────────────────────

  private finishDetection(info: GameInstallInfo): GameInstallInfo {
    const previous = this.cached;
    this.cached = info;
    let emittedInstall = false;

    const pathChanged =
      previous !== null &&
      (previous.found !== info.found || previous.executablePath !== info.executablePath);
    if (pathChanged) {
      emittedInstall = true;
      this.emit('game:install', info);
    }

    if (info.found && info.executablePath) {
      const config = this.options.getConfig();
      let baseline: { exePath: string; datModifiedAt: string | null; datSizeBytes: number | null } | undefined;
      try {
        baseline = this.options.stateStore.get().gameBaseline;
      } catch {
        baseline = undefined;
      }
      const hasDat = info.datModifiedAt !== null && info.datSizeBytes !== null;
      const baselineHasDat = !!baseline && baseline.datModifiedAt !== null && baseline.datSizeBytes !== null;
      const sameExe = !!baseline && baseline.exePath === info.executablePath;
      const datChanged =
        sameExe &&
        baselineHasDat &&
        hasDat &&
        (baseline!.datModifiedAt !== info.datModifiedAt || baseline!.datSizeBytes !== info.datSizeBytes);
      const baselineDiffers =
        !baseline ||
        baseline.exePath !== info.executablePath ||
        baseline.datModifiedAt !== info.datModifiedAt ||
        baseline.datSizeBytes !== info.datSizeBytes;

      if (datChanged) {
        this.logger?.info(`Gw.dat changed (${baseline!.datSizeBytes} → ${info.datSizeBytes} bytes)`);
        if (!emittedInstall) {
          emittedInstall = true;
          this.emit('game:install', info);
        }
        if (config.game.detectPatches) this.notifyPatch(config, info);
      }
      if (baselineDiffers) {
        try {
          this.options.stateStore.update((draft) => {
            draft.gameBaseline = {
              exePath: info.executablePath as string,
              datModifiedAt: info.datModifiedAt,
              datSizeBytes: info.datSizeBytes,
            };
          });
        } catch (err) {
          this.logger?.warn('Failed to persist game baseline', err instanceof Error ? err.message : undefined);
        }
      }
    }

    return JSON.parse(JSON.stringify(info)) as GameInstallInfo;
  }

  private notifyPatch(config: AppConfig, info: GameInstallInfo): void {
    const notify = this.options.notify;
    if (!notify) return;
    const size = formatBytes(info.datSizeBytes ?? 0);
    const modified = info.datModifiedAt ?? '';
    const title = config.locale === 'de' ? 'Spiel aktualisiert' : 'Game updated';
    const body =
      config.locale === 'de'
        ? `Gw.dat wurde aktualisiert (${size}, geändert: ${modified}).`
        : `Gw.dat was updated (${size}, modified: ${modified}).`;
    try {
      notify({ kind: 'info', title, body, view: 'game', desktop: true });
    } catch (err) {
      this.logger?.warn('Failed to notify about game update', err instanceof Error ? err.message : undefined);
    }
  }

  // ── fs helpers ────────────────────────────────────────────────────────────

  private exists(path: string): boolean {
    if (this.options.fileExists) return this.options.fileExists(path);
    return existsSync(path);
  }

  private isDir(path: string): boolean {
    if (this.options.isDirectory) return this.options.isDirectory(path);
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  }

  private stat(path: string): FileStat | null {
    if (this.options.statFile) return this.options.statFile(path);
    try {
      const s = statSync(path);
      return { size: s.size, mtimeMs: s.mtimeMs };
    } catch {
      return null;
    }
  }

  private isWritableDir(dir: string): boolean {
    if (this.options.isWritableDir) return this.options.isWritableDir(dir);
    try {
      accessSync(dir, constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }
}

function defaultReadDir(dir: string): string[] {
  return readdirSync(dir);
}

function dedupePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of paths) {
    if (!p) continue;
    const key = p.toLowerCase().replace(/[\\/]+$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}
