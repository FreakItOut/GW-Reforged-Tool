/**
 * GW Reforged Tool — shared IPC & domain contracts (owned by backend; additive changes only).
 *
 * This file is the single source of truth for the data exchanged between the Electron main
 * process and the React renderer. It contains types only — no implementation code.
 * See docs/IPC_CONTRACT.md for the behavioural specification of every channel.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Basics
// ─────────────────────────────────────────────────────────────────────────────

export type Locale = 'de' | 'en';
export type ViewId =
  | 'dashboard'
  | 'game'
  | 'mods'
  | 'trade'
  | 'events'
  | 'builds'
  | 'live'
  | 'wiki'
  | 'settings';

export interface AppInfo {
  name: string;
  version: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  isPackaged: boolean;
  locale: string;
}

export interface PathsInfo {
  userData: string;
  config: string;
  logs: string;
  backups: string;
  mods: string;
  tools: string;
  tradeHistory: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Configuration & secrets
// ─────────────────────────────────────────────────────────────────────────────

export type ThemeMode = 'dark' | 'light' | 'system';
export type AccentId = 'gold' | 'violet' | 'crimson' | 'jade' | 'azure';
export type Density = 'comfortable' | 'compact';

export interface ThemeConfig {
  mode: ThemeMode;
  accent: AccentId;
  density: Density;
  /** Font scale 0.85–1.3 (default 1.0, rounded to 2 decimals). Always written by the backend. */
  fontScale?: number;
}

export interface NotificationConfig {
  desktop: boolean;
  sound: boolean;
  quietHoursEnabled: boolean;
  /** "HH:mm" local time */
  quietFrom: string;
  /** "HH:mm" local time */
  quietTo: string;
}

export interface DiscordConfig {
  enabled: boolean;
  /** Stored encrypted in the secrets store, never in config.json. */
  hasWebhook: boolean;
}

export interface ArgsPreset {
  id: string;
  name: string;
  args: string;
}

export interface GameConfig {
  /** Empty string = auto-detect on every start. */
  executablePath: string;
  extraArgs: string;
  presets: ArgsPreset[];
  activePresetId: string | null;
  /** Opt-in auto-login: passes -email/-password to the game client. Password lives in the secrets store. */
  autoLogin: boolean;
  email: string;
  /** Optional -character argument. */
  characterName: string;
  autoRestartOnCrash: boolean;
  maxAutoRestarts: number;
  detectPatches: boolean;
  /**
   * Opt-in: after a character switch (restartWithCharacter) the main process may send a synthetic
   * Enter in character select once the target character is preselected. Default false.
   */
  autoEnterCharacter: boolean;
  /**
   * Manually saved character names for quick selection in the launcher UI (trimmed, unique
   * case-insensitively, 1–32 chars, max 20). Never used automatically for `-character`; only
   * `game.characterName` is passed to the game.
   */
  savedCharacterNames: string[];
}

export type TradeChannel = 'kamadan' | 'ascalon';
export type TradeDirection = 'any' | 'wts' | 'wtb';

export interface TradeAlert {
  id: string;
  name: string;
  enabled: boolean;
  /** Empty array = both channels. */
  channels: TradeChannel[];
  direction: TradeDirection;
  mode: 'contains' | 'regex';
  pattern: string;
  caseSensitive: boolean;
  actions: {
    desktop: boolean;
    sound: boolean;
    discord: boolean;
  };
  createdAt: string;
}

export type TradeQuoteAlertDirection = 'above' | 'below';

/** Trader price alert evaluated on fresh live quote snapshots (edge-triggered). */
export interface TradeQuoteAlert {
  id: string;
  /** Trader quote key (see trader-items.json), e.g. "0b0399". */
  key: string;
  /** Display name; empty falls back to the resolved trader item name at evaluation time. */
  name: string;
  enabled: boolean;
  /**
   * Threshold direction in gold. `above` fires when `price >= price`; `below` fires when
   * `price <= price`. `price` is `entry.sell ?? entry.buy`.
   */
  direction: TradeQuoteAlertDirection;
  /** Threshold in gold (> 0, <= 1e9). */
  price: number;
  actions: { desktop: boolean; sound: boolean; discord: boolean };
  createdAt: string;
}

/** Payload of the `trade:quoteAlert` main → renderer event. */
export interface TradeQuoteAlertEvent {
  alert: TradeQuoteAlert;
  entry: TraderQuoteEntry;
  /** Evaluated price (`entry.sell ?? entry.buy`, gold). */
  price: number;
  at: string;
}

export interface TradeConfig {
  autoConnect: boolean;
  kamadan: boolean;
  ascalon: boolean;
  /** Maximum persisted messages per channel. */
  historyLimit: number;
  traderRefreshSeconds: number;
  alerts: TradeAlert[];
  /** Trader quote keys pinned in the quotes table. */
  quoteWatchlist: string[];
  /** Trader price alerts (max 100). */
  quoteAlerts: TradeQuoteAlert[];
}

export interface EventConfig {
  enabled: boolean;
  notifyOnStart: boolean;
  notifyMinutesBefore: number;
}

/** `bridge` = live API active (subject to `bridge.enabled`); `off` = live API disabled. */
export type ApiMode = 'bridge' | 'off';

/** Own injected API ("ReforgedBridge") settings. */
export interface BridgeApiConfig {
  enabled: boolean;
  /** Inject the bridge DLL automatically when the launcher starts Gw.exe. */
  injectOnLaunch: boolean;
  /** Live REST/WS refresh cadence in ms (clamped 1000–10000). */
  pollIntervalMs: number;
  /** Radius around the player for /entities in game units (clamped 200–5000). */
  entityRange: number;
  /** Max entities returned by /entities (clamped 10–500). */
  maxEntities: number;
}

export interface ApiConfig {
  /** bridge = ReforgedBridge enabled (see `bridge.enabled`); off = disabled. */
  mode: ApiMode;
  bridge: BridgeApiConfig;
}

export interface UpdateConfig {
  /** Check for a newer version automatically after startup (and every 24 h while running). */
  autoCheck: boolean;
  /** Optional custom latest.json manifest URL. Empty = use GitHub Releases of `repo`. */
  feedUrl: string;
  /** GitHub repository (owner/name) for releases when `feedUrl` is empty. */
  repo: string;
  /**
   * When true, quitting the app launches the verified, already downloaded update installer first
   * (v1.0.2+). Default false. Optional in the type so pre-existing renderer/demo config literals
   * stay valid; the backend always writes a boolean.
   */
  installOnQuit?: boolean;
}

/** Saved Focus-HUD rectangle in DIP (virtual-screen coordinates, may be negative). */
export interface HudBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Payload of `hud:setOptions` (both fields optional; numeric opacity is clamped to 0.3–1.0). */
export interface HudOptionsPatch {
  opacity?: number;
  clickThrough?: boolean;
}

/** Result of `hud:getOptions`, `hud:setOptions` and `hud:resetPosition`. */
export interface HudOptionsState {
  open: boolean;
  /** 0.3–1.0 (default 1.0). */
  opacity: number;
  /** True = mouse events pass through the HUD (default false). */
  clickThrough: boolean;
  /** Persisted bounds, or null after reset / fresh profile. */
  bounds: HudBounds | null;
}

export interface WindowConfig {
  sidebarCollapsed: boolean;
  onboardingDone: boolean;
  lastView: ViewId;
  /** Whether the compact Focus HUD window is open. Persisted. */
  hudOpen: boolean;
  /** Minimize the main window when the game transitions to `running` after launch. */
  autoMinimizeOnGameStart: boolean;
  /** Focus-HUD opacity 0.3–1.0 (default 1.0). Always written by the backend. */
  hudOpacity?: number;
  /** Focus-HUD click-through (default false). Always written by the backend. */
  hudClickThrough?: boolean;
  /** Last Focus-HUD bounds, persisted (debounced) on move/resize; null = center on open. */
  hudBounds?: HudBounds | null;
}

export interface AppConfig {
  version: number;
  locale: Locale;
  theme: ThemeConfig;
  notifications: NotificationConfig;
  discord: DiscordConfig;
  game: GameConfig;
  trade: TradeConfig;
  events: EventConfig;
  api: ApiConfig;
  update: UpdateConfig;
  window: WindowConfig;
}

export type DeepPartial<T> = {
  [P in keyof T]?: T[P] extends Array<infer U>
    ? Array<U>
    : T[P] extends object
      ? DeepPartial<T[P]>
      : T[P];
};

export type SecretKey = 'gamePassword' | 'discordWebhook';

export interface SecretsStatus {
  gamePassword: boolean;
  discordWebhook: boolean;
  encryptionAvailable: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// Game / launcher
// ─────────────────────────────────────────────────────────────────────────────

export type GameInstallSource = 'config' | 'steam' | 'registry' | 'common' | 'none';

export interface GameInstallInfo {
  found: boolean;
  executablePath: string | null;
  directory: string | null;
  source: GameInstallSource;
  version: string | null;
  /** Size of Gw.dat in bytes (null if unknown). */
  datSizeBytes: number | null;
  datModifiedAt: string | null;
  executableModifiedAt: string | null;
  warnings: string[];
}

export type GameState = 'stopped' | 'starting' | 'running' | 'stopping';

export interface GameStatus {
  state: GameState;
  pid: number | null;
  executablePath: string | null;
  /** ISO timestamp of session start. */
  startedAt: string | null;
  /** True when the process was not started by this app. */
  external: boolean;
  characterName: string | null;
  autoRestarts: number;
}

export type SessionEndReason = 'normal' | 'crash' | 'stopped' | 'unknown';

export interface PlaySession {
  id: string;
  startedAt: string;
  endedAt: string;
  durationSeconds: number;
  reason: SessionEndReason;
  exitCode: number | null;
  characterName: string | null;
}

export interface ArgsValidation {
  ok: boolean;
  warnings: { token: string; message: string }[];
  normalized: string;
}

export interface LaunchResult {
  ok: boolean;
  pid?: number;
  error?: string;
  code?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Mods
// ─────────────────────────────────────────────────────────────────────────────

export type ModId = 'gwtoolbox' | 'gmod' | 'reshade' | 'dxvk' | 'dsoal';
export type ModInstallMode = 'auto' | 'manual';
export type ModActionType =
  | 'install'
  | 'update'
  | 'uninstall'
  | 'enable'
  | 'disable'
  | 'openFolder';

export interface ModToolInfo {
  id: ModId;
  name: string;
  tagline: string;
  description: string;
  installMode: ModInstallMode;
  /** loader = companion exe started alongside the game; proxy = DLL placed in game dir. */
  kind: 'loader' | 'proxy';
  /** File name inside the game directory, e.g. "d3d9.dll" or "dsound.dll". */
  proxyTarget: string | null;
  installed: boolean;
  version: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  installPath: string | null;
  sourceUrl: string;
  enabled: boolean;
  /** True when the tool is actually in effect in the current game-dir loadout. */
  applied: boolean;
  error: string | null;
  notes: string[];
  /**
   * GWToolbox++ binary verification (present only for `id === 'gwtoolbox'` when installed;
   * computed for `GWToolbox.exe` and cached per path+mtime+size).
   */
  signatureStatus?: GWToolboxSignatureStatus;
  /** Subject of the Authenticode signer certificate, or null when unsigned/unavailable. */
  signerSubject?: string | null;
  /** SHA-256 (lowercase hex) of the installed `GWToolbox.exe`, or null when unreadable. */
  sha256?: string | null;
  /** Whether `GWToolbox.exe` is a valid 32-bit (x86) PE image. */
  peValid?: boolean;
}

/** Authenticode result for `GWToolbox.exe`: valid signed, unsigned (no cert), invalid/rejected, or unverifiable. */
export type GWToolboxSignatureStatus = 'valid' | 'unsigned' | 'invalid' | 'unknown';

export interface TpfMod {
  id: string;
  name: string;
  fileName: string;
  filePath: string;
  sizeBytes: number;
  sha256: string;
  enabled: boolean;
  tags: string[];
  importedAt: string;
}

export interface ModConflict {
  severity: 'warning' | 'error';
  kind:
    | 'proxy-conflict'
    | 'game-running'
    | 'missing-game'
    | 'missing-install'
    | 'no-mods'
    | 'missing-tpf'
    | 'game-dir-changed';
  mods: ModId[];
  message: string;
}

export interface ModBackupInfo {
  id: string;
  createdAt: string;
  description: string;
  files: string[];
  /** Normalized game folder the snapshot was taken from (null for legacy backups). */
  gameDir?: string | null;
}

export interface ModsState {
  gameDir: string | null;
  tools: ModToolInfo[];
  tpfMods: TpfMod[];
  conflicts: ModConflict[];
  needsApply: boolean;
  appliedAt: string | null;
  /** Normalized game folder the current loadout was last applied to (null when never applied). */
  appliedGameDir: string | null;
  backups: ModBackupInfo[];
}

export type ModProgressAction =
  | 'resolve'
  | 'download'
  | 'extract'
  | 'install'
  | 'apply'
  | 'done'
  | 'error';

export interface ModProgress {
  jobId: string;
  modId: ModId | null;
  action: ModProgressAction;
  percent: number | null;
  message: string;
}

export type ModActionResult = { ok: boolean; error?: string };

// ─────────────────────────────────────────────────────────────────────────────
// GWToolbox plugin management (profile folder of the local GWToolbox++ install)
// ─────────────────────────────────────────────────────────────────────────────

export interface GWToolboxPluginInfo {
  fileName: string;
  sizeBytes: number;
  /** ISO timestamp of the DLL's last modification, or null when unknown. */
  modifiedAt: string | null;
  /** True when listed in `configs/default/modules/Plugins.json` → `enabled_plugins`. */
  enabled: boolean;
  /** True when `configs/default/plugins/<name>.json` exists. */
  hasConfig: boolean;
}

export interface WorldCompletionSettings {
  /** 0 = fastest, 1 = balanced, 2 = best quality. */
  optimizationQuality: 0 | 1 | 2;
  /** 0..64 */
  randomizedRestarts: number;
  /** 0..32 */
  relaxationPasses: number;
}

export interface GWToolboxPluginsState {
  available: boolean;
  /** Resolved profile directory (env `GW_REFORGED_GWTOOLBOX_PROFILE` or Documents/GWToolboxpp/<host>). */
  profileDir: string | null;
  pluginsDir: string | null;
  /** `configs/default/modules/Plugins.json` inside the profile. */
  configPath: string | null;
  /** True while GW or GWToolbox is confirmed running (writes are blocked). */
  running: boolean;
  plugins: GWToolboxPluginInfo[];
  /** Settings of `plugins/World Completion.json` (null when the plugin/config is absent). */
  worldCompletion: WorldCompletionSettings | null;
  error: string | null;
}

export interface GWToolboxMutationResult {
  ok: boolean;
  error?: string;
  state: GWToolboxPluginsState;
}

// ─────────────────────────────────────────────────────────────────────────────
// Trade
// ─────────────────────────────────────────────────────────────────────────────

export interface TradeMessage {
  id: string;
  channel: TradeChannel;
  sender: string;
  message: string;
  /** Unix epoch milliseconds. */
  timestamp: number;
}

export type ChannelState = 'connecting' | 'connected' | 'reconnecting' | 'disabled' | 'error';

export interface ChannelStatus {
  channel: TradeChannel;
  state: ChannelState;
  lastMessageAt: number | null;
  connectedAt: number | null;
  error: string | null;
}

export interface TradeStatus {
  channels: Record<TradeChannel, ChannelStatus>;
  updatedAt: string;
}

export interface TradeAlertHit {
  id: string;
  alertId: string;
  alertName: string;
  message: TradeMessage;
  matchedAt: string;
  actions: { desktop: boolean; sound: boolean; discord: boolean };
}

export type TraderQuoteGroup = 'material' | 'rune' | 'dye' | 'other';

export interface TraderQuoteEntry {
  key: string;
  name: string;
  group: TraderQuoteGroup;
  buy: number | null;
  sell: number | null;
  updatedAt: number | null;
}

export interface TraderQuotesSnapshot {
  updatedAt: string;
  entries: TraderQuoteEntry[];
  source: 'live' | 'cache' | 'none';
  error?: string | null;
}

/** One persisted trader-price sample (`price = sell ?? buy`, gold, finite > 0). */
export interface TradePricePoint {
  /** Sample time, epoch milliseconds. */
  t: number;
  price: number;
}

/** Result of `trade:priceHistory` (7-day trend, clamped 1–14 days). */
export interface TradePriceHistory {
  /** Server time of the query, epoch milliseconds. */
  generatedAt: number;
  /** Effective window in days (1–14, default 7). */
  days: number;
  /** Only keys with at least one data point in the window, ascending by `t`. */
  series: Record<string, TradePricePoint[]>;
}

/** Payload of `trade:priceHistory`. */
export interface TradePriceHistoryRequest {
  /** Optional subset of trader quote keys (max 500); omitted/empty = all keys with data. */
  keys?: string[];
  /** Window in days, clamped to 1–14 (default 7). */
  days?: number;
}

/** Result of `trade:exportCsv` (native save dialog). */
export interface TradeCsvExportResult {
  canceled: boolean;
  /** Written file path when `canceled === false`. */
  path?: string;
  /** Number of trade messages written (excluding the header row). */
  rows?: number;
  /** Number of corrupt/partial JSONL lines skipped. */
  skipped?: number;
}

export interface TradeState {
  status: TradeStatus;
  /** Recent messages across both channels, newest first, capped (~400). */
  messages: TradeMessage[];
  quotes: TraderQuotesSnapshot;
  alertHits: TradeAlertHit[];
  historyCount: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// Events (seasonal Guild Wars calendar)
// ─────────────────────────────────────────────────────────────────────────────

export interface GameEventInfo {
  id: string;
  title: string;
  description: string;
  wikiUrl: string;
  /** ISO timestamps (UTC). */
  start: string;
  end: string;
  active: boolean;
  startsInSeconds: number | null;
  endsInSeconds: number | null;
}

export interface EventsState {
  events: GameEventInfo[];
  config: EventConfig;
  now: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Builds
// ─────────────────────────────────────────────────────────────────────────────

export interface BuildAttribute {
  attributeId: number;
  /** Ranks 0..12 (base points). */
  rank: number;
}

export interface BuildInput {
  id?: string | null;
  name: string;
  primary: number;
  secondary: number;
  attributes: BuildAttribute[];
  /** Exactly 8 entries, 0 = empty slot. */
  skills: number[];
  notes: string;
  tags: string[];
}

export interface BuildRecord {
  id: string;
  name: string;
  primary: number;
  secondary: number;
  attributes: BuildAttribute[];
  skills: number[];
  notes: string;
  tags: string[];
  code: string;
  usedPoints: number;
  createdAt: string;
  updatedAt: string;
}

export interface CatalogProfession {
  id: number;
  name: string;
  alias: string;
  attributes: number[];
  primaryAttributeId: number;
}

export interface CatalogAttribute {
  id: number;
  name: string;
  shortName: string;
  professionName: string;
  profession: number;
}

export interface CatalogSkill {
  id: number;
  name: string;
  elite: boolean;
  pveOnly: boolean;
  pvp: boolean;
  campaign: string;
  profession: number;
  attribute: number;
  type: string[];
  energy: number | null;
  activation: number | null;
  recharge: number | null;
  overcast: number | null;
  adrenaline: number | null;
  sacrifice: number | null;
  upkeep: number | null;
  description: string;
  concise: string;
  iconUrl: string;
}

export interface BuildCatalog {
  source: string;
  professions: CatalogProfession[];
  attributes: CatalogAttribute[];
  skills: CatalogSkill[];
}

export interface BuildsState {
  builds: BuildRecord[];
  catalog: BuildCatalog;
  maxPoints: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// Live game state (normalised shapes shared by ReforgedBridge payloads)
// ─────────────────────────────────────────────────────────────────────────────

export interface LiveHealthEntry {
  name: string;
  status: string;
  description: string;
}

export interface LiveHealth {
  processId: number;
  status: string;
  entries: LiveHealthEntry[];
}

export interface LiveCharacterInfo {
  uuid: string;
  name: string;
  primary: number;
  secondary: number;
  campaign: string | number;
  mapId: number;
  level: number;
  pvp: boolean;
}

export interface LiveCharacterState {
  currentExperience: number;
  level: number;
  currentLuxon: number;
  currentKurzick: number;
  currentImperial: number;
  currentBalthazar: number;
  maxLuxon: number;
  maxKurzick: number;
  maxImperial: number;
  maxBalthazar: number;
  totalLuxon: number;
  totalKurzick: number;
  totalImperial: number;
  totalBalthazar: number;
  currentHp: number;
  maxHp: number;
  currentEnergy: number;
  maxEnergy: number;
  primaryProfession: number;
  secondaryProfession: number;
  posX: number;
  posY: number;
}

export interface LivePlayerInformation {
  uuid: string;
  email: string;
  characterName: string;
  accountName: string;
  wins: number;
  losses: number;
  rating: number;
  qualifierPoints: number;
  rank: number;
  tournamentRewardPoints: number;
}

export interface LiveBuildEntry {
  primary: number;
  secondary: number;
  attributes: { id: number; basePoints: number; totalPoints: number }[];
  skills: number[];
}

export interface LivePartyMember {
  heroId: number;
  heroBehavior: string;
  build: LiveBuildEntry;
}

export interface LiveInstanceInfo {
  mapId: number;
  districtNumber: number;
  foesKilled: number;
  foesToKill: number;
  type: string;
  districtRegion: string;
  language: string;
  campaign: string;
  continent: string;
  region: string;
  difficulty: string;
}

export interface LiveTitleInfo {
  id: number;
  titleName: string | null;
  isPercentage: boolean;
  currentPoints: number;
  pointsForCurrentRank: number;
  pointsForNextRank: number;
  tierNumber: number;
  maxTierNumber: number;
}

export interface LiveBuildContext {
  primaryProfessionId: number;
  unlockedProfessions: number;
  unlockedCharacterSkills: number[];
}

export interface LiveQuestLog {
  currentQuestId: number;
  quests: { questId: number; mapFrom: number }[];
}

export interface LivePartyLoadout {
  entries: LivePartyMember[];
}

export interface LiveInventoryInfo {
  bagCount: number;
  itemCount: number;
  bags: { type: string; itemCount: number }[];
}

// ─────────────────────────────────────────────────────────────────────────────
// ReforgedBridge — own injected API (Stufe 1 + Stufe 2, read-only + Stufe-1 actions)
// ─────────────────────────────────────────────────────────────────────────────

export type BridgeState = 'connected' | 'scanning' | 'unavailable' | 'error';

export type BridgeCapability =
  | 'state'
  | 'character-select'
  | 'build'
  | 'party'
  | 'inventory'
  | 'entities'
  | 'target'
  | 'skillbar'
  | 'events'
  | 'chat'
  | 'social'
  | 'metrics'
  | 'actions';

export interface BridgeStatus {
  state: BridgeState;
  baseUrl: string | null;
  port: number | null;
  pid: number | null;
  protocol: number | null;
  bridgeVersion: string | null;
  gwcaVersion: string | null;
  capabilities: BridgeCapability[];
  lastCheckedAt: string | null;
  error: string | null;
}

export type BridgeEntityType =
  | 'player'
  | 'ally'
  | 'enemy'
  | 'npc'
  | 'item'
  | 'gadget'
  | 'unknown';

export interface BridgeEntityEffect {
  skillId: number;
  remainingMs: number | null;
}

export interface BridgeEntity {
  id: number;
  type: BridgeEntityType;
  name: string | null;
  primary: number | null;
  secondary: number | null;
  level: number | null;
  hp: number | null;
  maxHp: number | null;
  x: number;
  y: number;
  distance: number;
  alive: boolean;
  effects: BridgeEntityEffect[];
}

export interface BridgeEntities {
  targetId: number | null;
  entities: BridgeEntity[];
  totalCount: number;
  range: number;
  updatedAt: string;
}

export interface BridgeSkillSlot {
  /** 1..8 */
  slot: number;
  skillId: number;
  rechargeRemainingMs: number | null;
}

export interface BridgeSkillbar {
  slots: BridgeSkillSlot[];
  updatedAt: string;
}

export type BridgeEventType =
  | 'map_change'
  | 'instance_start'
  | 'instance_end'
  | 'player_died'
  | 'player_respawned'
  | 'target_changed'
  | 'level_up'
  | 'skill_used'
  | 'chat_message'
  | 'dialogue'
  | 'loot'
  | 'other';

export interface BridgeEvent {
  seq: number;
  type: BridgeEventType;
  timestampMs: number;
  data: Record<string, string | number | boolean | null>;
}

export interface BridgeChatMessage {
  seq: number;
  /** all | trade | team | guild | alliance | whisper | local | emote | system | other */
  channel: string;
  sender: string;
  message: string;
  timestampMs: number;
}

export interface BridgeGuildMember {
  name: string;
  rank: number | null;
  online: boolean | null;
}

export interface BridgeFriend {
  name: string;
  online: boolean;
}

export interface BridgeSocial {
  guild: { name: string; tag: string } | null;
  members: BridgeGuildMember[];
  friends: BridgeFriend[];
  updatedAt: string;
}

export interface BridgeMetrics {
  pingMs: number | null;
  gameThreadHz: number | null;
  uptimeSeconds: number;
  updatedAt: string;
}

export interface BridgeHealth {
  processId: number;
  protocol: number;
  bridgeVersion: string;
  gwcaVersion: string | null;
  capabilities: BridgeCapability[];
  startedAt: string;
}

export interface BridgeInventoryItem {
  /** Item name, or `null` when the bridge/wire data has no name for the slot (render a placeholder). */
  name: string | null;
  quantity: number;
}

export interface BridgeSnapshot {
  status: BridgeStatus;
  health: BridgeHealth | null;
  login: { email: string; characterName: string } | null;
  /** Normalised live-state payloads shared across bridge transports. */
  currentCharacter: LiveCharacterInfo | null;
  characters: LiveCharacterInfo[];
  playerState: LiveCharacterState | null;
  info: LivePlayerInformation | null;
  instance: LiveInstanceInfo | null;
  title: LiveTitleInfo | null;
  buildContext: LiveBuildContext | null;
  questLog: LiveQuestLog | null;
  party: LivePartyLoadout | null;
  inventory: LiveInventoryInfo | null;
  /** Named inventory items (up to ~100) when the bridge provides item names (v1.1). */
  inventoryItems: BridgeInventoryItem[] | null;
  /** Stufe 2 (only when the connected bridge advertises the capability). */
  entities: BridgeEntities | null;
  skillbar: BridgeSkillbar | null;
  events: BridgeEvent[];
  chat: BridgeChatMessage[];
  social: BridgeSocial | null;
  metrics: BridgeMetrics | null;
  updatedAt: string | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Auto-updater (own manifest / GitHub Releases; see docs/UPDATE_SPEC.md)
// ─────────────────────────────────────────────────────────────────────────────

export type UpdateState =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error'
  | 'unsupported';

export type UpdateAssetKind = 'installer' | 'portable';

export interface UpdateAssetInfo {
  kind: UpdateAssetKind;
  fileName: string;
  url: string;
  sizeBytes: number | null;
  sha256: string | null;
}

export interface UpdateDownloadProgress {
  receivedBytes: number;
  totalBytes: number | null;
  percent: number | null;
}

export interface UpdateStatus {
  state: UpdateState;
  currentVersion: string;
  latestVersion: string | null;
  notes: string | null;
  publishedAt: string | null;
  asset: UpdateAssetInfo | null;
  download: UpdateDownloadProgress | null;
  downloadedPath: string | null;
  lastCheckedAt: string | null;
  error: string | null;
  source: 'github' | 'custom' | 'none';
  canInstall: boolean;
  installKind: UpdateAssetKind | 'dev' | null;
  /** Mirror of `config.update.installOnQuit` (always present in backend responses). */
  installOnQuit?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// Notifications, wiki, diagnostics, bootstrap
// ─────────────────────────────────────────────────────────────────────────────

export type NotificationKind =
  | 'info'
  | 'success'
  | 'warning'
  | 'error'
  | 'trade'
  | 'event'
  | 'game';

export interface AppNotification {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  createdAt: string;
  read: boolean;
  view?: ViewId | null;
}

export interface WikiResult {
  title: string;
  snippet: string;
  url: string;
}

export interface WikiSearchResult {
  query: string;
  results: WikiResult[];
  error: string | null;
}

export interface DiagnosticCheck {
  id: string;
  ok: boolean | null;
  detail: string;
}

export interface DiagnosticsReport {
  generatedAt: string;
  checks: DiagnosticCheck[];
  paths: PathsInfo;
}

/** Result of the `diagnostics:exportPackage` RPC (redacted ZIP package for support requests). */
export interface DiagnosticsExportResult {
  ok: boolean;
  canceled?: boolean;
  path?: string;
  bytes?: number;
  entries?: string[];
  error?: string;
}

export type SystemCheckStatus = 'ok' | 'warn' | 'error' | 'info';

export interface SystemCheckItem {
  id: string;
  label: string;
  status: SystemCheckStatus;
  value: string;
  detail?: string;
}

export interface SystemCheckGroup {
  id: string;
  title: string;
  checks: SystemCheckItem[];
}

/** Result of the `app:systemCheck` RPC. */
export interface SystemCheckReport {
  generatedAt: string;
  groups: SystemCheckGroup[];
}

export interface BootstrapPayload {
  info: AppInfo;
  paths: PathsInfo;
  config: AppConfig;
  secrets: SecretsStatus;
  gameStatus: GameStatus;
  gameInstall: GameInstallInfo;
  mods: ModsState;
  trade: TradeState;
  bridge: BridgeSnapshot;
  updateStatus: UpdateStatus;
  events: EventsState;
  builds: BuildsState;
  notifications: AppNotification[];
}

export interface FileFilter {
  name: string;
  extensions: string[];
}

// ─────────────────────────────────────────────────────────────────────────────
// RPC map (invoke)
// ─────────────────────────────────────────────────────────────────────────────

export interface RpcMap {
  'app:bootstrap': { req: void; res: BootstrapPayload };
  'config:update': { req: DeepPartial<AppConfig>; res: AppConfig };
  'secrets:status': { req: void; res: SecretsStatus };
  'secrets:set': { req: { key: SecretKey; value: string | null }; res: SecretsStatus };
  'app:openExternal': { req: { url: string }; res: void };
  'app:openPath': {
    req: { target: 'userData' | 'logs' | 'backups' | 'mods' | 'gameDir' | 'tools' };
    res: { ok: boolean; error?: string };
  };
  'app:logs': { req: { lines?: number } | void; res: string[] };
  'app:diagnostics': { req: void; res: DiagnosticsReport };
  'app:systemCheck': { req: void; res: SystemCheckReport };
  'diagnostics:exportPackage': { req: void; res: DiagnosticsExportResult };
  'backup:export': { req: void; res: { ok: boolean; path?: string; error?: string } };
  'backup:import': { req: void; res: { ok: boolean; config?: AppConfig; error?: string } };
  'autostart:get': { req: void; res: boolean };
  'autostart:set': { req: { enabled: boolean }; res: boolean };
  'dialog:pickFile': {
    req: { title?: string; defaultPath?: string; filters?: FileFilter[]; multi?: boolean };
    res: string[];
  };
  'dialog:pickDirectory': { req: { title?: string; defaultPath?: string }; res: string | null };
  'app:quit': { req: void; res: void };
  'app:showMain': { req: void; res: void };

  'game:getStatus': { req: void; res: GameStatus };
  'game:detectInstall': { req: void; res: GameInstallInfo };
  'game:validateArgs': { req: { args: string }; res: ArgsValidation };
  'game:launch': {
    req: { presetId?: string | null; argsOverride?: string | null; characterOverride?: string | null } | void;
    res: LaunchResult;
  };
  'game:stop': { req: void; res: { ok: boolean; error?: string } };
  'game:sessions': { req: { limit?: number } | void; res: PlaySession[] };
  'game:restartWithCharacter': {
    req: { characterName: string };
    res: { ok: boolean; pid?: number; error?: string };
  };

  'mods:getState': { req: void; res: ModsState };
  'mods:refresh': { req: void; res: ModsState };
  'mods:action': {
    req: { modId: ModId; action: ModActionType };
    res: ModActionResult;
  };
  'mods:installFromFile': {
    req: { modId: ModId; filePath: string };
    res: ModActionResult;
  };
  'mods:importTpf': { req: void; res: { ok: boolean; imported: number; error?: string } };
  'mods:updateTpf': {
    req: { id: string; patch: { enabled?: boolean; name?: string; tags?: string[] } };
    res: ModsState;
  };
  'mods:removeTpf': { req: { id: string }; res: ModsState };
  'mods:applyLoadout': { req: void; res: ModActionResult };
  'mods:restoreBackup': { req: { id: string }; res: ModActionResult };

  'gwtoolbox:getState': { req: void; res: GWToolboxPluginsState };
  'gwtoolbox:setPluginEnabled': { req: { fileName: string; enabled: boolean }; res: GWToolboxMutationResult };
  'gwtoolbox:setWorldCompletionSettings': { req: WorldCompletionSettings; res: GWToolboxMutationResult };

  'trade:getState': { req: void; res: TradeState };
  'trade:history': {
    req: { channel?: TradeChannel | 'all'; limit?: number; query?: string } | void;
    res: TradeMessage[];
  };
  'trade:refreshQuotes': { req: void; res: TraderQuotesSnapshot };
  'trade:priceHistory': { req: TradePriceHistoryRequest | void; res: TradePriceHistory };
  'trade:exportCsv': { req: void; res: TradeCsvExportResult };
  'trade:clearHistory': { req: void; res: TradeState };

  'events:getState': { req: void; res: EventsState };
  'wiki:search': { req: { query: string }; res: WikiSearchResult };

  'builds:getState': { req: void; res: BuildsState };
  'builds:save': { req: { build: BuildInput }; res: { ok: boolean; build?: BuildRecord; error?: string } };
  'builds:delete': { req: { id: string }; res: BuildsState };

  'hud:setOpen': { req: { open: boolean }; res: { open: boolean } };
  'hud:getOptions': { req: void; res: HudOptionsState };
  'hud:setOptions': { req: HudOptionsPatch; res: HudOptionsState };
  'hud:resetPosition': { req: void; res: HudOptionsState };

  'bridge:getSnapshot': { req: void; res: BridgeSnapshot };
  'bridge:rescan': { req: void; res: BridgeSnapshot };
  'bridge:inject': { req: void; res: ModActionResult };
  'bridge:applyBuild': { req: { code: string }; res: ModActionResult };
  'bridge:setCharacter': { req: { identifier: string }; res: ModActionResult };
  'bridge:setPartyLoadout': { req: { loadout: LivePartyLoadout }; res: ModActionResult };

  'update:getStatus': { req: void; res: UpdateStatus };
  'update:check': { req: void; res: UpdateStatus };
  'update:download': { req: void; res: UpdateStatus };
  'update:install': { req: void; res: ModActionResult };

  'notifications:list': { req: void; res: AppNotification[] };
  'notifications:markRead': { req: { id?: string } | void; res: AppNotification[] };
  'notifications:clear': { req: void; res: AppNotification[] };
  'notifications:test': { req: { title?: string; body?: string } | void; res: void };
}

export type RpcChannel = keyof RpcMap;

// ─────────────────────────────────────────────────────────────────────────────
// Main → renderer events (subscribe via preload `on`)
// ─────────────────────────────────────────────────────────────────────────────

export interface AppEventMap {
  'config:changed': AppConfig;
  'secrets:changed': SecretsStatus;
  'game:status': GameStatus;
  'game:install': GameInstallInfo;
  'game:session-ended': PlaySession;
  'mods:state': ModsState;
  'mods:progress': ModProgress;
  'trade:message': TradeMessage;
  'trade:remove': { channel: TradeChannel; timestamp: number };
  'trade:status': TradeStatus;
  'trade:alert': TradeAlertHit;
  'trade:quotes': TraderQuotesSnapshot;
  'trade:quoteAlert': TradeQuoteAlertEvent;
  'events:state': EventsState;
  'bridge:status': BridgeStatus;
  'bridge:snapshot': BridgeSnapshot;
  'bridge:event': BridgeEvent;
  'bridge:chat': BridgeChatMessage;
  'update:status': UpdateStatus;
  'builds:state': BuildsState;
  'notifications:changed': AppNotification[];
  'navigate': ViewId;
}

export type AppEventName = keyof AppEventMap;

// ─────────────────────────────────────────────────────────────────────────────
// Preload bridge (exposed as window.gw)
// ─────────────────────────────────────────────────────────────────────────────

export interface GwBridge {
  /** Invoke a main-process RPC. RPCs whose payload type is void (or includes void) may be called without one. */
  invoke<K extends RpcChannel>(
    channel: K,
    ...args: [RpcMap[K]['req']] extends [void]
      ? []
      : undefined extends RpcMap[K]['req']
        ? [req?: RpcMap[K]['req']]
        : [req: RpcMap[K]['req']]
  ): Promise<RpcMap[K]['res']>;
  /** Subscribe to a main-process event. Returns an unsubscribe function. */
  on<K extends AppEventName>(event: K, listener: (payload: AppEventMap[K]) => void): () => void;
}

declare global {
  interface Window {
    gw?: GwBridge;
  }
}
