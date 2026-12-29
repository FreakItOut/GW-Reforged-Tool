import type {
  BridgeSnapshot,
  GWToolboxMutationResult,
  GWToolboxPluginsState,
  HudOptionsState,
  ModActionResult,
  ModsState,
  TraderQuotesSnapshot,
  TradeMessage,
  TradePriceHistory,
  TradeState,
  UpdateStatus,
} from '@shared/contracts';

/**
 * Service ports consumed by the IPC handler table (`src/main/ipc.ts`). The real services
 * (`ModsService`, `TradeService`, `BridgeService`, `UpdateService`) implement these structurally;
 * HUD window control is provided by the Electron glue in `index.ts`.
 */
export interface ModsServicePort {
  getState(): ModsState;
  refresh(): ModsState | Promise<ModsState>;
  action(payload: unknown): Promise<ModActionResult> | ModActionResult;
  installFromFile(payload: unknown): Promise<ModActionResult> | ModActionResult;
  importTpf(): Promise<{ ok: boolean; imported: number; error?: string }>;
  updateTpf(payload: unknown): ModsState | Promise<ModsState>;
  removeTpf(payload: unknown): ModsState | Promise<ModsState>;
  applyLoadout(): Promise<ModActionResult>;
  restoreBackup(payload: unknown): Promise<ModActionResult>;
}

export interface TradeServicePort {
  getState(): TradeState;
  history(payload: unknown): TradeMessage[];
  refreshQuotes(): Promise<TraderQuotesSnapshot>;
  /** Optional on lightweight test doubles; implemented by `TradeService`. */
  priceHistory?(payload: unknown): TradePriceHistory;
  clearHistory(): TradeState | Promise<TradeState>;
}

export interface BridgeServicePort {
  getSnapshot(): BridgeSnapshot;
  rescan(): Promise<BridgeSnapshot>;
  inject(): Promise<ModActionResult>;
  applyBuild(payload: unknown): Promise<ModActionResult>;
  setCharacter(payload: unknown): Promise<ModActionResult>;
  setPartyLoadout(payload: unknown): Promise<ModActionResult>;
}

export interface GWToolboxServicePort {
  getState(): GWToolboxPluginsState;
  /** Optional non-blocking variant that awaits a fresh running probe (used by IPC/system check). */
  getStateAsync?(): Promise<GWToolboxPluginsState>;
  setPluginEnabled(payload: unknown): GWToolboxMutationResult | Promise<GWToolboxMutationResult>;
  setWorldCompletionSettings(payload: unknown): GWToolboxMutationResult | Promise<GWToolboxMutationResult>;
}

export interface UpdateServicePort {
  getStatus(): UpdateStatus;
  check(): Promise<UpdateStatus>;
  download(): Promise<UpdateStatus>;
  install(): Promise<ModActionResult>;
  /** Optional install-on-quit hooks (implemented by `UpdateService`). */
  shouldInstallOnQuit?(): boolean;
  installOnQuit?(): Promise<ModActionResult>;
}

/** HUD window controller implemented in index.ts (window manager glue). */
export interface HudController {
  /** Open/close the Focus HUD; returns the actual resulting state. */
  setOpen(open: boolean): { open: boolean };
  /** Current Focus-HUD options (opacity/clickThrough/bounds + open state). */
  getOptions(): HudOptionsState;
  /** Validate, persist and apply opacity/click-through changes; returns the resulting state. */
  setOptions(patch: unknown): HudOptionsState;
  /** Clear persisted bounds and re-center the HUD on the primary display. */
  resetPosition(): HudOptionsState;
  /** Persist (already clamped) bounds reported after the user moved/resized the HUD. */
  handleBoundsChanged(bounds: unknown): void;
}
