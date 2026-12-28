import { join } from 'node:path';
import type { LoggerLike } from './common';
import { readJsonFile, writeJsonAtomic } from './fsUtil';

/** Currently running (or awaiting reconciliation) game session persisted across app restarts. */
export interface ActiveSessionState {
  pid: number;
  /** ISO timestamp of when this session started. */
  startedAt: string;
  characterName: string | null;
  external: boolean;
  autoRestarts: number;
  /** ISO timestamp of the last heartbeat while the session was running. */
  lastSeenAt: string;
}

/** Patch baseline for Gw.dat patch detection. */
export interface GameBaseline {
  exePath: string;
  datModifiedAt: string | null;
  datSizeBytes: number | null;
}

export interface AppState {
  version: 1;
  gameBaseline?: GameBaseline;
  activeSession?: ActiveSessionState;
  eventNotifications: Record<string, string>;
  /** Wave 2 (mods) and other services may store additional structured state here. */
  mods?: Record<string, unknown>;
  quotes?: Record<string, unknown>;
  [key: string]: unknown;
}

function emptyState(): AppState {
  return { version: 1, eventNotifications: {} };
}

function normalizeLoaded(raw: unknown): AppState {
  // Preserve any forward-compatible keys but guarantee the base shape.
  const state: AppState = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } as AppState : emptyState();
  state.version = 1;
  if (!state.eventNotifications || typeof state.eventNotifications !== 'object' || Array.isArray(state.eventNotifications)) {
    state.eventNotifications = {};
  }
  return state;
}

/**
 * Single atomic JSON state store for `state.json` (runtime state: patch baseline, active session,
 * event notification ledger, wave-2 mods/quotes metadata). Tolerates missing/corrupt files.
 */
export class StateStore {
  readonly filePath: string;
  private state: AppState = emptyState();
  private loaded = false;
  private readonly logger?: LoggerLike;

  constructor(options: { userDataPath: string; logger?: LoggerLike }) {
    this.filePath = join(options.userDataPath, 'state.json');
    this.logger = options.logger;
  }

  /** Load state from disk (idempotent). Corrupt files are reset to defaults + warning. */
  init(): void {
    if (this.loaded) return;
    this.loaded = true;
    const result = readJsonFile<unknown>(this.filePath);
    if (result.ok) {
      this.state = normalizeLoaded(result.value);
      return;
    }
    if (result.reason === 'corrupt') {
      this.logger?.warn(`state.json is corrupt and was reset: ${result.error ?? 'parse error'}`);
    }
    this.state = emptyState();
  }

  /** Snapshot of the current state (deep clone). */
  get(): AppState {
    if (!this.loaded) this.init();
    return JSON.parse(JSON.stringify(this.state)) as AppState;
  }

  /** Mutate the state via `mutator`, persist atomically and return the new snapshot. */
  update(mutator: (draft: AppState) => void): AppState {
    if (!this.loaded) this.init();
    const draft = JSON.parse(JSON.stringify(this.state)) as AppState;
    mutator(draft);
    draft.version = 1;
    writeJsonAtomic(this.filePath, draft);
    this.state = draft;
    return this.get();
  }

  /** Shallow-merge top-level keys and persist. */
  patch(partial: Partial<AppState>): AppState {
    return this.update((draft) => {
      for (const [key, value] of Object.entries(partial)) {
        if (value === undefined) delete (draft as Record<string, unknown>)[key];
        else (draft as Record<string, unknown>)[key] = value;
      }
    });
  }
}
