import { create } from 'zustand';
import type {
  AppConfig,
  AppInfo,
  AppNotification,
  BootstrapPayload,
  BridgeChatMessage,
  BridgeEvent,
  BridgeSnapshot,
  BridgeStatus,
  BuildsState,
  DiagnosticsReport,
  EventsState,
  GameInstallInfo,
  GameStatus,
  ModId,
  ModProgress,
  ModsState,
  PathsInfo,
  PlaySession,
  SecretsStatus,
  TradeAlertHit,
  TradeMessage,
  TradeQuoteAlertEvent,
  TradeState,
  TradeStatus,
  TraderQuotesSnapshot,
  UpdateStatus,
  ViewId,
} from '@shared/contracts';
import { createEmptyBridgeSnapshot, normalizeBridgeSnapshot } from '@renderer/lib/live';
import { pushQuoteAlertHit, shouldPlayQuoteAlertSound } from '@renderer/lib/trade';
import { createEmptyUpdateStatus, isUpdateStatusSnapshotFresh, normalizeUpdateConfig, normalizeUpdateStatus } from '@renderer/lib/update';

export type ToastKind = 'info' | 'success' | 'warning' | 'error';

export interface ToastItem {
  id: string;
  kind: ToastKind;
  title: string;
  message?: string;
  duration: number;
}

export interface ConfirmOptions {
  title: string;
  body?: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  icon?: 'warning' | 'danger' | 'info';
  /** Optional secondary hint rendered below the body (e.g. auto-login notice). */
  note?: string;
  onConfirm: () => void | Promise<void>;
}

export type ModalState =
  | { kind: 'confirm'; options: ConfirmOptions }
  | { kind: 'onboarding' }
  | null;

export const MAX_FEED = 400;

let toastSeq = 0;

function mergeMessages(existing: TradeMessage[], incoming: TradeMessage[], cap = MAX_FEED): TradeMessage[] {
  if (!incoming.length) return existing;
  const seen = new Set(existing.map((m) => m.id));
  const fresh = incoming.filter((m) => {
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });
  if (!fresh.length) return existing;
  const all = existing.concat(fresh);
  all.sort((a, b) => b.timestamp - a.timestamp || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return all.length > cap ? all.slice(0, cap) : all;
}

/* ───────────────────────────── ReforgedBridge rings ───────────────────────────── */

/** Bounded event / chat rings kept in the renderer (ascending by `seq`, deduped by `seq`). */
export const MAX_BRIDGE_RING = 200;

/** Append one ring item; duplicates by `seq` are ignored, oldest entries are dropped beyond `cap`. */
export function appendBridgeRing<T extends { seq: number }>(existing: T[], item: T, cap = MAX_BRIDGE_RING): T[] {
  if (existing.some((e) => e.seq === item.seq)) return existing;
  const next = [...existing, item].sort((a, b) => a.seq - b.seq);
  return next.length > cap ? next.slice(next.length - cap) : next;
}

/** Merge two rings by `seq` (incoming wins on duplicates), ascending, capped to the newest `cap` entries. */
export function mergeBridgeRing<T extends { seq: number }>(existing: T[], incoming: T[] | null | undefined, cap = MAX_BRIDGE_RING): T[] {
  const list = incoming ?? [];
  if (list.length === 0) return existing.length > cap ? existing.slice(existing.length - cap) : existing;
  const bySeq = new Map<number, T>();
  for (const item of existing) bySeq.set(item.seq, item);
  for (const item of list) bySeq.set(item.seq, item);
  const all = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
  return all.length > cap ? all.slice(all.length - cap) : all;
}

/** Tolerance for frame timestamps that may sit marginally before `health.startedAt` (same clock, local IPC). */
const BRIDGE_SESSION_SKEW_MS = 1500;

/** Bridge session start ("health.startedAt"), or null when the snapshot does not carry a usable timestamp. */
function bridgeSessionStartedAt(snap: BridgeSnapshot): string | null {
  const startedAt = snap.health?.startedAt;
  return typeof startedAt === 'string' && startedAt.trim().length > 0 ? startedAt.trim() : null;
}

/**
 * True when a snapshot belongs to the same connected bridge session as the current slice (rings are merged,
 * seq cursors continue). A bridge that restarts inside the same OS process keeps its pid but gets a new
 * `health.startedAt` → new session, rings/cursors are reset to the incoming snapshot.
 * Falls back to the pid when `startedAt` is missing on either side (legacy/partial snapshots).
 */
function sameBridgeSession(cur: BridgeSnapshot, next: BridgeSnapshot): boolean {
  if (cur.status.state !== 'connected' || next.status.state !== 'connected') return false;
  const curPid = cur.health?.processId ?? cur.status.pid;
  const nextPid = next.health?.processId ?? next.status.pid;
  // Different process → always a new session.
  if (curPid != null && nextPid != null && curPid !== nextPid) return false;
  const curStarted = bridgeSessionStartedAt(cur);
  const nextStarted = bridgeSessionStartedAt(next);
  if (curStarted !== null && nextStarted !== null) return curStarted === nextStarted;
  if (curPid == null || nextPid == null) return true;
  return curPid === nextPid;
}

/**
 * Frames timestamped clearly before the current session's `health.startedAt` belong to a previous bridge
 * session (late frames after a same-pid restart) and must not be mixed into the reset rings.
 */
function isStaleBridgeFrame(snap: BridgeSnapshot, timestampMs: number): boolean {
  if (!Number.isFinite(timestampMs)) return false;
  const startedAt = bridgeSessionStartedAt(snap);
  if (startedAt === null) return false;
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) return false;
  return timestampMs < startMs - BRIDGE_SESSION_SKEW_MS;
}

function isViewId(v: unknown): v is ViewId {
  return (
    typeof v === 'string' &&
    ['dashboard', 'game', 'mods', 'trade', 'events', 'builds', 'live', 'wiki', 'settings'].includes(v)
  );
}

export interface AppState {
  // bootstrap / meta
  ready: boolean;
  fatal: string | null;
  bridgeMode: 'electron' | 'demo' | 'none';
  info: AppInfo | null;
  paths: PathsInfo | null;
  config: AppConfig | null;
  secrets: SecretsStatus;
  // domain slices
  gameStatus: GameStatus;
  gameInstall: GameInstallInfo | null;
  sessions: PlaySession[];
  sessionsLoaded: boolean;
  mods: ModsState | null;
  modProgress: Record<string, ModProgress>;
  modJobs: Partial<Record<ModId, { action: string }>>;
  trade: TradeState | null;
  tradePaused: boolean;
  tradeBuffer: TradeMessage[];
  /** In-memory recent trader price-alert hits (`trade:quoteAlert`), newest first, capped at 20. */
  quoteAlertHits: TradeQuoteAlertEvent[];
  bridge: BridgeSnapshot | null;
  updateStatus: UpdateStatus;
  /**
   * Monotonic revision of the update status: advanced on every `update:status` event and whenever an
   * update RPC action starts/returns. `update:getStatus` snapshots captured at an older revision are ignored.
   */
  updateStatusEventSeq: number;
  events: EventsState | null;
  builds: BuildsState | null;
  notifications: AppNotification[];
  // ui
  activeView: ViewId;
  systemDark: boolean;
  clock: number;
  paletteOpen: boolean;
  notifOpen: boolean;
  toasts: ToastItem[];
  modal: ModalState;
  diagnostics: DiagnosticsReport | null;
  // settings screen helpers
  settingsSection: string;
  // cross-view requests (command palette → builds view)
  buildsOpenRequest: { id: string; tick: number } | null;
  buildsNewRequest: number;
  buildsImportRequest: number;

  // actions
  bootstrap: (payload: BootstrapPayload, mode: 'electron' | 'demo' | 'none') => void;
  setFatal: (message: string) => void;
  setConfig: (config: AppConfig) => void;
  setSecrets: (secrets: SecretsStatus) => void;
  setSystemDark: (dark: boolean) => void;
  tick: () => void;
  navigate: (view: ViewId) => void;
  /**
   * Navigation requested from main (tray update hint / notification click). Like `navigate`, but
   * `'settings'` opens the Updates sub-section directly (tray "Update available" hint).
   */
  navigateFromMain: (view: ViewId) => void;

  setGameStatus: (status: GameStatus) => void;
  setGameInstall: (install: GameInstallInfo) => void;
  setSessions: (sessions: PlaySession[]) => void;
  addSessionEnded: (session: PlaySession) => void;
  setMods: (mods: ModsState) => void;
  setModProgress: (progress: ModProgress) => void;
  setModJob: (modId: ModId, action: string | null) => void;
  setTradeState: (trade: TradeState) => void;
  setTradeStatus: (status: TradeStatus) => void;
  receiveTradeMessage: (message: TradeMessage) => void;
  removeTradeMessage: (channel: TradeMessage['channel'], timestamp: number) => void;
  receiveTradeAlert: (hit: TradeAlertHit) => void;
  receiveQuoteAlert: (hit: TradeQuoteAlertEvent) => void;
  setQuotes: (quotes: TraderQuotesSnapshot) => void;
  setTradePaused: (paused: boolean) => void;
  setEvents: (events: EventsState) => void;
  setBridgeStatus: (status: BridgeStatus) => void;
  setBridgeSnapshot: (snapshot: BridgeSnapshot) => void;
  receiveBridgeEvent: (event: BridgeEvent) => void;
  receiveBridgeChat: (message: BridgeChatMessage) => void;
  setUpdateStatus: (status: UpdateStatus) => void;
  /** `update:status` event from main: replaces the slice and advances `updateStatusEventSeq`. */
  receiveUpdateStatus: (status: UpdateStatus) => void;
  /** Advances `updateStatusEventSeq` so in-flight `update:getStatus` snapshots are treated as stale. */
  bumpUpdateStatusSeq: () => void;
  /** Applies a `update:getStatus` response only if no newer revision arrived since it was requested. */
  applyUpdateStatusSnapshot: (status: UpdateStatus, capturedSeq: number) => boolean;
  setBuilds: (builds: BuildsState) => void;
  setNotifications: (list: AppNotification[]) => void;
  setDiagnostics: (report: DiagnosticsReport) => void;
  setSettingsSection: (section: string) => void;
  requestOpenBuild: (id: string) => void;
  requestNewBuild: () => void;
  requestImportBuild: () => void;

  openPalette: () => void;
  closePalette: () => void;
  togglePalette: () => void;
  setNotifOpen: (open: boolean) => void;
  pushToast: (toast: { kind?: ToastKind; title: string; message?: string; duration?: number }) => void;
  dismissToast: (id: string) => void;
  openConfirm: (options: ConfirmOptions) => void;
  openOnboarding: () => void;
  closeModal: () => void;
}

/** Merges v1.1 `config.update` defaults into configs from older builds / partial mocks. */
export function normalizeAppConfig(config: AppConfig): AppConfig {
  if (!config || typeof config !== 'object') return config;
  return { ...config, update: normalizeUpdateConfig(config.update) };
}

const DEFAULT_GAME_STATUS: GameStatus = {
  state: 'stopped',
  pid: null,
  executablePath: null,
  startedAt: null,
  external: false,
  characterName: null,
  autoRestarts: 0,
};

export const useAppStore = create<AppState>()((set, get) => ({
  ready: false,
  fatal: null,
  bridgeMode: 'none',
  info: null,
  paths: null,
  config: null,
  secrets: { gamePassword: false, discordWebhook: false, encryptionAvailable: true },
  gameStatus: DEFAULT_GAME_STATUS,
  gameInstall: null,
  sessions: [],
  sessionsLoaded: false,
  mods: null,
  modProgress: {},
  modJobs: {},
  trade: null,
  tradePaused: false,
  tradeBuffer: [],
  quoteAlertHits: [],
  bridge: null,
  updateStatus: createEmptyUpdateStatus(),
  updateStatusEventSeq: 0,
  events: null,
  builds: null,
  notifications: [],
  activeView: 'dashboard',
  systemDark: true,
  clock: Date.now(),
  paletteOpen: false,
  notifOpen: false,
  toasts: [],
  modal: null,
  diagnostics: null,
  settingsSection: 'appearance',
  buildsOpenRequest: null,
  buildsNewRequest: 0,
  buildsImportRequest: 0,

  bootstrap: (payload, mode) => {
    const view = isViewId(payload.config.window.lastView) ? payload.config.window.lastView : 'dashboard';
    const config = normalizeAppConfig(payload.config);
    set({
      ready: true,
      fatal: null,
      bridgeMode: mode,
      info: payload.info,
      paths: payload.paths,
      config,
      secrets: payload.secrets,
      gameStatus: payload.gameStatus,
      gameInstall: payload.gameInstall,
      mods: payload.mods,
      trade: payload.trade,
      bridge: payload.bridge ? normalizeBridgeSnapshot(payload.bridge) : null,
      // Backwards-safe: older payloads/mocks without `updateStatus` start in the idle state.
      updateStatus: normalizeUpdateStatus(payload.updateStatus, payload.info?.version ?? ''),
      events: payload.events,
      builds: payload.builds,
      notifications: payload.notifications,
      activeView: view,
      clock: Date.now(),
    });
  },

  setFatal: (message) => set({ fatal: message, ready: false }),
  setConfig: (nextConfig) => {
    const prev = get().config;
    const config = normalizeAppConfig(nextConfig);
    set({ config });
    // Keep event config mirror in sync with config changes.
    if (prev && prev.events !== config.events) {
      const ev = get().events;
      if (ev) set({ events: { ...ev, config: config.events } });
    }
  },
  setSecrets: (secrets) => set({ secrets }),
  setSystemDark: (dark) => set({ systemDark: dark }),
  tick: () => set({ clock: Date.now() }),
  navigate: (view) => {
    if (!isViewId(view)) return;
    set({ activeView: view, paletteOpen: false, notifOpen: false });
  },
  navigateFromMain: (view) => {
    if (!isViewId(view)) return;
    // Tray update hint broadcasts navigate('settings') → land on Settings → Updates directly.
    // Sidebar/CommandPalette navigation uses `navigate` and keeps the default/last section.
    set({ activeView: view, paletteOpen: false, notifOpen: false, ...(view === 'settings' ? { settingsSection: 'updates' } : {}) });
  },

  setGameStatus: (status) => set({ gameStatus: status }),
  setGameInstall: (install) => set({ gameInstall: install }),
  setSessions: (sessions) => set({ sessions, sessionsLoaded: true }),
  addSessionEnded: (session) => {
    const existing = get().sessions;
    const next = [session, ...existing.filter((s) => s.id !== session.id)];
    set({ sessions: next.slice(0, 500), sessionsLoaded: get().sessionsLoaded });
  },
  setMods: (mods) => {
    const jobs = get().modJobs;
    const progress: Record<string, ModProgress> = {};
    for (const [jobId, p] of Object.entries(get().modProgress)) {
      // Keep progress only for jobs that are still running locally and not finished.
      if (!p.modId || !jobs[p.modId]) continue;
      if (p.action === 'done' || p.action === 'error') continue;
      progress[jobId] = p;
    }
    set({ mods, modProgress: progress });
  },
  setModProgress: (progress) => {
    set({ modProgress: { ...get().modProgress, [progress.jobId]: progress } });
  },
  setModJob: (modId, action) => {
    const jobs = { ...get().modJobs };
    if (action) jobs[modId] = { action };
    else delete jobs[modId];
    set({ modJobs: jobs });
  },
  setTradeState: (trade) => {
    // Merge buffered messages that arrived while paused.
    set({ trade });
  },
  setTradeStatus: (status) => {
    const trade = get().trade;
    if (!trade) return;
    set({ trade: { ...trade, status } });
  },
  receiveTradeMessage: (message) => {
    const { trade, tradePaused, tradeBuffer } = get();
    if (!trade) return;
    if (tradePaused) {
      if (trade.messages.some((m) => m.id === message.id) || tradeBuffer.some((m) => m.id === message.id)) return;
      const nextBuffer = [message, ...tradeBuffer];
      nextBuffer.sort((a, b) => b.timestamp - a.timestamp);
      set({ tradeBuffer: nextBuffer.slice(0, MAX_FEED) });
      return;
    }
    const messages = mergeMessages(trade.messages, [message]);
    if (messages === trade.messages) return;
    set({ trade: { ...trade, messages } });
  },
  removeTradeMessage: (channel, timestamp) => {
    const { trade, tradeBuffer } = get();
    if (tradeBuffer.length) {
      set({ tradeBuffer: tradeBuffer.filter((m) => !(m.channel === channel && m.timestamp === timestamp)) });
    }
    if (!trade) return;
    const next = trade.messages.filter((m) => !(m.channel === channel && m.timestamp === timestamp));
    if (next.length !== trade.messages.length) set({ trade: { ...trade, messages: next } });
  },
  receiveTradeAlert: (hit) => {
    const trade = get().trade;
    const current = trade ? trade.alertHits : [];
    if (current.some((h) => h.id === hit.id)) return;
    const alertHits = [hit, ...current].slice(0, 50);
    if (trade) set({ trade: { ...trade, alertHits } });
  },
  receiveQuoteAlert: (hit) => {
    set({ quoteAlertHits: pushQuoteAlertHit(get().quoteAlertHits, hit) });
  },
  setQuotes: (quotes) => {
    const trade = get().trade;
    if (!trade) return;
    set({ trade: { ...trade, quotes } });
  },
  setTradePaused: (paused) => {
    const { trade, tradeBuffer } = get();
    if (!paused && trade && tradeBuffer.length) {
      const messages = mergeMessages(trade.messages, tradeBuffer);
      set({ tradePaused: false, tradeBuffer: [], trade: { ...trade, messages } });
    } else {
      set({ tradePaused: paused });
    }
  },
  setEvents: (events) => set({ events }),
  setBridgeStatus: (status) => {
    const snap = get().bridge;
    if (snap) set({ bridge: { ...snap, status } });
    else set({ bridge: createEmptyBridgeSnapshot(status) });
  },
  setBridgeSnapshot: (incoming) => {
    // Backwards-safe: snapshots from older bridges/mocks may lack v1.1 fields (inventoryItems, null rings).
    const snapshot = normalizeBridgeSnapshot(incoming);
    const cur = get().bridge;
    if (cur && sameBridgeSession(cur, snapshot)) {
      // Same bridge session (same pid + same health.startedAt): keep rings merged so event/chat frames
      // that raced with this snapshot are not lost; dedupe by seq continues.
      const events = mergeBridgeRing(cur.events ?? [], snapshot.events);
      const chat = mergeBridgeRing(cur.chat ?? [], snapshot.chat);
      set({ bridge: { ...snapshot, events, chat } });
      return;
    }
    // First snapshot, reconnect after disconnect, a new bridge process, or a same-pid restart with a new
    // health.startedAt: RESET the rings (and thereby the seq cursors) to the incoming snapshot's rings.
    set({ bridge: { ...snapshot, events: snapshot.events ?? [], chat: snapshot.chat ?? [] } });
  },
  receiveBridgeEvent: (event) => {
    const snap = get().bridge;
    if (!snap || isStaleBridgeFrame(snap, event.timestampMs)) return;
    const existing = snap.events ?? [];
    const events = appendBridgeRing(existing, event);
    if (events === existing) return;
    set({ bridge: { ...snap, events } });
  },
  receiveBridgeChat: (message) => {
    const snap = get().bridge;
    if (!snap || isStaleBridgeFrame(snap, message.timestampMs)) return;
    const existing = snap.chat ?? [];
    const chat = appendBridgeRing(existing, message);
    if (chat === existing) return;
    set({ bridge: { ...snap, chat } });
  },
  // Plain replace semantics for RPC action results (and backwards-compatible callers/tests).
  setUpdateStatus: (status) => set({ updateStatus: status }),
  receiveUpdateStatus: (status) =>
    set((state) => ({ updateStatus: status, updateStatusEventSeq: state.updateStatusEventSeq + 1 })),
  bumpUpdateStatusSeq: () => set((state) => ({ updateStatusEventSeq: state.updateStatusEventSeq + 1 })),
  applyUpdateStatusSnapshot: (status, capturedSeq) => {
    if (!isUpdateStatusSnapshotFresh(capturedSeq, get().updateStatusEventSeq)) return false;
    set({ updateStatus: status });
    return true;
  },
  setBuilds: (builds) => {
    const cached = get().builds?.catalog;
    // builds:state events may omit the catalog; keep the cached catalog from bootstrap.
    const catalog = builds.catalog && builds.catalog.skills && builds.catalog.skills.length > 0 ? builds.catalog : (cached ?? builds.catalog);
    set({ builds: { ...builds, catalog } });
  },
  setNotifications: (list) => set({ notifications: list }),
  setDiagnostics: (report) => set({ diagnostics: report }),
  setSettingsSection: (section) => set({ settingsSection: section }),
  requestOpenBuild: (id) => {
    set({ activeView: 'builds', paletteOpen: false, notifOpen: false, buildsOpenRequest: { id, tick: Date.now() } });
  },
  requestNewBuild: () => {
    set({ activeView: 'builds', paletteOpen: false, notifOpen: false, buildsNewRequest: get().buildsNewRequest + 1 });
  },
  requestImportBuild: () => {
    set({ activeView: 'builds', paletteOpen: false, notifOpen: false, buildsImportRequest: get().buildsImportRequest + 1 });
  },

  openPalette: () => set({ paletteOpen: true, notifOpen: false, modal: null }),
  closePalette: () => set({ paletteOpen: false }),
  togglePalette: () => set({ paletteOpen: !get().paletteOpen, notifOpen: false }),
  setNotifOpen: (open) => set({ notifOpen: open, paletteOpen: false }),
  pushToast: (toast) => {
    const kind = toast.kind ?? 'info';
    const item: ToastItem = {
      id: `t-${Date.now()}-${++toastSeq}`,
      kind,
      title: toast.title,
      message: toast.message,
      duration: toast.duration ?? (kind === 'error' ? 7000 : 4500),
    };
    const next = [...get().toasts, item];
    set({ toasts: next.slice(-4) });
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
  openConfirm: (options) => set({ modal: { kind: 'confirm', options }, paletteOpen: false, notifOpen: false }),
  openOnboarding: () => set({ modal: { kind: 'onboarding' } }),
  closeModal: () => set({ modal: null }),
}));
