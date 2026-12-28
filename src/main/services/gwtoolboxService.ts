import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type {
  GWToolboxMutationResult,
  GWToolboxPluginInfo,
  GWToolboxPluginsState,
  WorldCompletionSettings,
} from '@shared/contracts';
import { isPlainObject } from '@shared/domain/util';
import type { LoggerLike } from './common';
import { readJsonFile, writeJsonAtomic } from './fsUtil';

export const GWTOOLBOX_PROFILE_ENV = 'GW_REFORGED_GWTOOLBOX_PROFILE';
export const GWTOOLBOX_RUNNING_ERROR = 'GWToolbox/Spiel läuft – bitte schließen';
export const GWTOOLBOX_PROFILE_PARENT = 'GWToolboxpp';
export const WORLD_COMPLETION_PLUGIN = 'World Completion';
export const WORLD_COMPLETION_CONFIG_FILE = 'World Completion.json';

export const PLUGIN_FILE_RE = /^[A-Za-z0-9 _.-]+\.dll$/;
export const WORLD_COMPLETION_LIMITS = Object.freeze({
  optimizationQuality: { min: 0, max: 2 },
  randomizedRestarts: { min: 0, max: 64 },
  relaxationPasses: { min: 0, max: 32 },
});

export const DEFAULT_WORLD_COMPLETION_SETTINGS: WorldCompletionSettings = Object.freeze({
  optimizationQuality: 0,
  randomizedRestarts: 0,
  relaxationPasses: 0,
});

/** Plugin identity used to match DLL file names and `enabled_plugins` entries. */
export function pluginId(name: string): string {
  return name.trim().replace(/\.dll$/i, '').toLowerCase();
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function readSettingsNumber(rec: Record<string, unknown>, key: string, min: number, max: number, fallback: number): number {
  const raw = rec[key];
  if (typeof raw === 'number' && Number.isFinite(raw)) return clampInt(raw, min, max);
  return fallback;
}

/** Parse the `"World Completion"` settings object (missing/invalid fields fall back to defaults). */
export function sanitizeWorldCompletionSettings(raw: Record<string, unknown>): WorldCompletionSettings {
  return {
    optimizationQuality: readSettingsNumber(
      raw,
      'optimization_quality',
      WORLD_COMPLETION_LIMITS.optimizationQuality.min,
      WORLD_COMPLETION_LIMITS.optimizationQuality.max,
      DEFAULT_WORLD_COMPLETION_SETTINGS.optimizationQuality,
    ) as 0 | 1 | 2,
    randomizedRestarts: readSettingsNumber(
      raw,
      'randomized_restarts',
      WORLD_COMPLETION_LIMITS.randomizedRestarts.min,
      WORLD_COMPLETION_LIMITS.randomizedRestarts.max,
      DEFAULT_WORLD_COMPLETION_SETTINGS.randomizedRestarts,
    ),
    relaxationPasses: readSettingsNumber(
      raw,
      'relaxation_passes',
      WORLD_COMPLETION_LIMITS.relaxationPasses.min,
      WORLD_COMPLETION_LIMITS.relaxationPasses.max,
      DEFAULT_WORLD_COMPLETION_SETTINGS.relaxationPasses,
    ),
  };
}

export interface GWToolboxServiceOptions {
  /** Explicit profile directory (highest precedence; used by tests). */
  profileDir?: string | null;
  /** Documents folder for the default `Documents/GWToolboxpp/<hostname>` profile. */
  documentsDir?: string | null;
  env?: NodeJS.ProcessEnv;
  hostname?: string;
  /**
   * True only when GW or GWToolbox is *confirmed* running. A failed/unknown probe must return
   * false so that writes are not blocked by uncertainty. May be async (production uses a
   * non-blocking process probe): `getStateAsync()` and both mutations await it, while the sync
   * `getState()` only uses a synchronous return or the cached snapshot.
   */
  isRunning?: () => boolean | Promise<boolean>;
  logger?: LoggerLike;
}

function emptyState(error: string | null): GWToolboxPluginsState {
  return {
    available: false,
    profileDir: null,
    pluginsDir: null,
    configPath: null,
    running: false,
    plugins: [],
    worldCompletion: null,
    error,
  };
}

/**
 * GWToolbox++ profile helper: lists plugins, toggles `Plugins.json` entries and edits the
 * World Completion settings file. All JSON writes are atomic, keep unknown keys and create a
 * `.bak` copy of the previous file. Writes are blocked while GWToolbox or the game is running.
 */
export class GWToolboxService {
  private readonly options: GWToolboxServiceOptions;
  /** Last known running flag (settled by sync probes, probeRunning() or background refreshes). */
  private runningSnapshot = false;

  constructor(options: GWToolboxServiceOptions = {}) {
    this.options = options;
  }

  /** Resolve the profile directory (explicit option → env override → Documents/GWToolboxpp/<host>). */
  resolveProfileDir(): string | null {
    const explicit = this.options.profileDir;
    if (typeof explicit === 'string' && explicit.trim().length > 0) return explicit.trim();
    const env = this.options.env ?? process.env;
    const override = env[GWTOOLBOX_PROFILE_ENV];
    if (typeof override === 'string' && override.trim().length > 0) return override.trim();
    const documents = this.options.documentsDir;
    if (typeof documents !== 'string' || documents.trim().length === 0) return null;
    const host = this.options.hostname && this.options.hostname.trim().length > 0 ? this.options.hostname.trim() : 'localhost';
    return join(documents, GWTOOLBOX_PROFILE_PARENT, host);
  }

  /**
   * Non-blocking read for the synchronous `getState()`: a synchronous probe result is used
   * directly; for an async probe the cached snapshot is returned while the promise settles in
   * the background (never awaited here).
   */
  private readRunningSync(): boolean {
    const probe = this.options.isRunning;
    if (!probe) return false;
    try {
      const result = probe();
      if (typeof result === 'boolean') {
        this.runningSnapshot = result;
        return result;
      }
      if (result && typeof (result as Promise<boolean>).then === 'function') {
        void Promise.resolve(result).then(
          (value) => {
            this.runningSnapshot = value === true;
          },
          () => {
            this.runningSnapshot = false;
          },
        );
      }
    } catch {
      // Unknown probe result: never block writes on uncertainty.
      return false;
    }
    return this.runningSnapshot;
  }

  /** Fresh running probe for async callers (IPC handlers, mutations). Never throws. */
  private async probeRunning(): Promise<boolean> {
    try {
      const result = this.options.isRunning ? await this.options.isRunning() : false;
      this.runningSnapshot = result === true;
    } catch {
      this.runningSnapshot = false;
    }
    return this.runningSnapshot;
  }

  private readEnabledList(configPath: string): { enabled: string[]; error: string | null } {
    if (!existsSync(configPath)) return { enabled: [], error: null };
    const parsed = readJsonFile<unknown>(configPath);
    if (!parsed.ok) return { enabled: [], error: 'Plugins.json could not be read' };
    if (!isPlainObject(parsed.value)) return { enabled: [], error: 'Plugins.json has an unexpected shape' };
    const raw = parsed.value.enabled_plugins;
    if (!Array.isArray(raw)) return { enabled: [], error: null };
    const enabled: string[] = [];
    for (const item of raw) {
      if (typeof item === 'string' && item.trim().length > 0) enabled.push(item);
    }
    return { enabled, error: null };
  }

  private readWorldCompletion(profileDir: string): WorldCompletionSettings | null {
    const file = join(profileDir, 'plugins', WORLD_COMPLETION_CONFIG_FILE);
    if (!existsSync(file)) return null;
    const parsed = readJsonFile<unknown>(file);
    if (!parsed.ok || !isPlainObject(parsed.value)) return null;
    const section = parsed.value[WORLD_COMPLETION_PLUGIN];
    if (!isPlainObject(section)) return { ...DEFAULT_WORLD_COMPLETION_SETTINGS };
    return sanitizeWorldCompletionSettings(section);
  }

  /**
   * Read-only snapshot of the GWToolbox profile without blocking: uses a synchronous probe
   * result or the cached running flag. Never throws.
   */
  getState(): GWToolboxPluginsState {
    return this.buildState(this.readRunningSync());
  }

  /**
   * Read-only snapshot with a freshly awaited (non-blocking) running probe. Used by the
   * `gwtoolbox:getState` RPC and the system-check / diagnostics package. Never throws.
   */
  async getStateAsync(): Promise<GWToolboxPluginsState> {
    return this.buildState(await this.probeRunning());
  }

  private buildState(running: boolean): GWToolboxPluginsState {
    const profileDir = this.resolveProfileDir();
    if (!profileDir) {
      return { ...emptyState('GWToolbox profile folder could not be resolved'), running };
    }
    try {
      const pluginsDir = join(profileDir, 'plugins');
      const configsDir = join(profileDir, 'configs');
      const hasPluginsDir = existsSync(pluginsDir) && statSync(pluginsDir).isDirectory();
      const hasConfigsDir = existsSync(configsDir) && statSync(configsDir).isDirectory();
      if (!existsSync(profileDir) || (!hasPluginsDir && !hasConfigsDir)) {
        return { ...emptyState('GWToolbox profile folder not found'), running };
      }
      const configPath = join(configsDir, 'default', 'modules', 'Plugins.json');
      const { enabled, error: enabledError } = this.readEnabledList(configPath);
      const enabledIds = new Set(enabled.map(pluginId));

      const plugins: GWToolboxPluginInfo[] = [];
      if (hasPluginsDir) {
        let entries: string[] = [];
        try {
          entries = readdirSync(pluginsDir);
        } catch {
          entries = [];
        }
        const dlls = entries.filter((name) => /\.dll$/i.test(name));
        dlls.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()) || (a < b ? -1 : a > b ? 1 : 0));
        for (const fileName of dlls) {
          let sizeBytes = 0;
          let modifiedAt: string | null = null;
          try {
            const stat = statSync(join(pluginsDir, fileName));
            if (!stat.isFile()) continue;
            sizeBytes = stat.size;
            modifiedAt = stat.mtime.toISOString();
          } catch {
            continue;
          }
          const baseName = fileName.replace(/\.dll$/i, '');
          plugins.push({
            fileName,
            sizeBytes,
            modifiedAt,
            enabled: enabledIds.has(pluginId(fileName)),
            hasConfig: existsSync(join(configsDir, 'default', 'plugins', `${baseName}.json`)),
          });
        }
      }

      return {
        available: true,
        profileDir,
        pluginsDir,
        configPath,
        running,
        plugins,
        worldCompletion: this.readWorldCompletion(profileDir),
        error: enabledError,
      };
    } catch (err) {
      return {
        ...emptyState(err instanceof Error ? err.message : 'Failed to scan GWToolbox profile'),
        profileDir,
        running,
      };
    }
  }

  /**
   * Enable or disable one installed plugin DLL in `Plugins.json` (unknown keys preserved).
   * Awaits a fresh running probe before touching any file; fails closed while running.
   */
  async setPluginEnabled(payload: unknown): Promise<GWToolboxMutationResult> {
    if (!isPlainObject(payload)) return { ok: false, error: 'Invalid plugin payload', state: this.getState() };
    const fileName = payload.fileName;
    const enabled = payload.enabled;
    if (typeof fileName !== 'string' || !PLUGIN_FILE_RE.test(fileName)) {
      return { ok: false, error: 'Invalid plugin file name', state: this.getState() };
    }
    if (typeof enabled !== 'boolean') {
      return { ok: false, error: 'Invalid enabled flag', state: this.getState() };
    }
    if (await this.probeRunning()) {
      return { ok: false, error: GWTOOLBOX_RUNNING_ERROR, state: this.buildState(true) };
    }

    // Re-resolve state freshly so writes act on the current profile and confirm availability.
    const before = this.buildState(false);
    if (!before.available || !before.pluginsDir || !before.configPath || !before.profileDir) {
      return { ok: false, error: before.error ?? 'GWToolbox profile not found', state: before };
    }
    const plugin = before.plugins.find((p) => p.fileName === fileName);
    if (!plugin) return { ok: false, error: 'Plugin not found', state: before };

    const existing = readJsonFile<unknown>(before.configPath);
    let doc: Record<string, unknown> = {};
    if (existing.ok) {
      if (!isPlainObject(existing.value)) {
        return { ok: false, error: 'Plugins.json has an unexpected shape', state: before };
      }
      doc = existing.value;
    } else if (existing.reason === 'corrupt') {
      return { ok: false, error: 'Plugins.json is not valid JSON', state: before };
    }

    const rawList = doc.enabled_plugins;
    const list: unknown[] = Array.isArray(rawList) ? [...rawList] : [];
    const canonicalName = fileName.replace(/\.dll$/i, '');
    const targetId = pluginId(fileName);
    const nextList = list.filter((item) => typeof item !== 'string' || pluginId(item) !== targetId);
    if (enabled) nextList.push(canonicalName);
    const nextDoc: Record<string, unknown> = { ...doc, enabled_plugins: nextList };

    try {
      writeJsonAtomic(before.configPath, nextDoc, { backup: true });
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to write Plugins.json', state: this.getState() };
    }
    const after = this.getState();
    if (after.error) return { ok: false, error: after.error, state: after };
    return { ok: true, state: after };
  }

  /**
   * Update `plugins/World Completion.json` → `"World Completion"` (unknown keys preserved).
   * Awaits a fresh running probe before touching any file; fails closed while running.
   */
  async setWorldCompletionSettings(payload: unknown): Promise<GWToolboxMutationResult> {
    if (!isPlainObject(payload)) {
      return { ok: false, error: 'Invalid World Completion settings', state: this.getState() };
    }
    const q = payload.optimizationQuality;
    const r = payload.randomizedRestarts;
    const p = payload.relaxationPasses;
    if (typeof q !== 'number' || !Number.isInteger(q)) {
      return { ok: false, error: 'optimizationQuality must be an integer between 0 and 2', state: this.getState() };
    }
    if (typeof r !== 'number' || !Number.isInteger(r)) {
      return { ok: false, error: 'randomizedRestarts must be an integer between 0 and 64', state: this.getState() };
    }
    if (typeof p !== 'number' || !Number.isInteger(p)) {
      return { ok: false, error: 'relaxationPasses must be an integer between 0 and 32', state: this.getState() };
    }
    const clamped: WorldCompletionSettings = {
      optimizationQuality: clampInt(
        q,
        WORLD_COMPLETION_LIMITS.optimizationQuality.min,
        WORLD_COMPLETION_LIMITS.optimizationQuality.max,
      ) as 0 | 1 | 2,
      randomizedRestarts: clampInt(
        r,
        WORLD_COMPLETION_LIMITS.randomizedRestarts.min,
        WORLD_COMPLETION_LIMITS.randomizedRestarts.max,
      ),
      relaxationPasses: clampInt(
        p,
        WORLD_COMPLETION_LIMITS.relaxationPasses.min,
        WORLD_COMPLETION_LIMITS.relaxationPasses.max,
      ),
    };
    if (await this.probeRunning()) {
      return { ok: false, error: GWTOOLBOX_RUNNING_ERROR, state: this.buildState(true) };
    }

    const before = this.buildState(false);
    if (!before.available || !before.profileDir) {
      return { ok: false, error: before.error ?? 'GWToolbox profile not found', state: before };
    }
    const file = join(before.profileDir, 'plugins', WORLD_COMPLETION_CONFIG_FILE);
    const existing = readJsonFile<unknown>(file);
    let doc: Record<string, unknown> = {};
    if (existing.ok) {
      if (!isPlainObject(existing.value)) {
        return { ok: false, error: 'World Completion.json has an unexpected shape', state: before };
      }
      doc = existing.value;
    } else if (existing.reason === 'corrupt') {
      return { ok: false, error: 'World Completion.json is not valid JSON', state: before };
    }
    const rawSection = doc[WORLD_COMPLETION_PLUGIN];
    const section: Record<string, unknown> = isPlainObject(rawSection) ? rawSection : {};
    const nextDoc: Record<string, unknown> = {
      ...doc,
      [WORLD_COMPLETION_PLUGIN]: {
        ...section,
        optimization_quality: clamped.optimizationQuality,
        randomized_restarts: clamped.randomizedRestarts,
        relaxation_passes: clamped.relaxationPasses,
      },
    };
    try {
      writeJsonAtomic(file, nextDoc, { backup: true });
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to write World Completion.json',
        state: this.getState(),
      };
    }
    return { ok: true, state: this.getState() };
  }
}
