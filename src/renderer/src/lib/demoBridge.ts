/**
 * Browser-preview demo bridge.
 *
 * Only used by `npm run dev:renderer` when `window.gw` is absent (Vite dev server). The Electron
 * build always has the real preload bridge, so this module never feeds data into the real app.
 * It implements the full IPC contract with realistic German demo data and simulated live events.
 */
import type {
  AppConfig,
  AppEventMap,
  AppEventName,
  AppNotification,
  AppInfo,
  ArgsValidation,
  BootstrapPayload,
  BuildCatalog,
  BridgeCapability,
  BridgeChatMessage,
  BridgeEntities,
  BridgeEntity,
  BridgeEntityType,
  BridgeEvent,
  BridgeEventType,
  BridgeHealth,
  BridgeInventoryItem,
  BridgeMetrics,
  BridgeSkillbar,
  BridgeSnapshot,
  BridgeSocial,
  BridgeStatus,
  BuildRecord,
  ChannelStatus,
  DiagnosticCheck,
  DiagnosticsReport,
  GameInstallInfo,
  GameStatus,
  GWToolboxPluginInfo,
  GWToolboxPluginsState,
  GwBridge,
  HudOptionsState,
  LiveCharacterInfo,
  LiveCharacterState,
  LivePartyMember,
  ModId,
  ModToolInfo,
  PlaySession,
  SecretsStatus,
  SystemCheckGroup,
  SystemCheckReport,
  TradeAlert,
  TradeAlertHit,
  TradeChannel,
  TradeMessage,
  TradeQuoteAlert,
  TradeState,
  TradeStatus,
  TraderQuoteEntry,
  TraderQuotesSnapshot,
  TpfMod,
  UpdateAssetInfo,
  UpdateConfig,
  UpdateStatus,
  WikiResult,
  WorldCompletionSettings,
} from '@shared/contracts';
import skillsJson from '@shared/data/skills.json';
import traderItemsJson from '@shared/data/trader-items.json';
import { computeEvents } from '@shared/domain/events';
import {
  encodeBuild,
  decodeBuild,
  normalizeAttributes,
  normalizeSkills,
  safeMatchesAlertRule,
  usedPoints,
} from './domain';
import { formatDuration } from './format';
import { createEmptyBridgeSnapshot } from './live';
import { DEFAULT_UPDATE_CONFIG, checkUpdateFeedUrl, checkUpdateRepo, createEmptyUpdateStatus, normalizeUpdateConfig } from './update';

const catalog = skillsJson as unknown as BuildCatalog;
const traderNames = traderItemsJson as Record<string, string>;

const USER_DATA = 'C:\\Users\\Demo\\AppData\\Roaming\\GW Reforged Tool';
const GAME_DIR = 'E:\\Guild Wars Reforged';
const GAME_EXE = `${GAME_DIR}\\Gw.exe`;
const DEMO_DOWNLOADS = 'C:\\Users\\Demo\\Downloads';

type Listener = (payload: unknown) => void;

function deepMerge<T>(base: T, patch: unknown): T {
  if (patch === null || patch === undefined) return base;
  if (Array.isArray(patch)) return patch as unknown as T;
  if (typeof patch !== 'object' || typeof base !== 'object' || base === null || Array.isArray(base)) {
    return patch as T;
  }
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (v === undefined) continue;
    out[k] = k in out ? deepMerge(out[k], v) : v;
  }
  return out as T;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function randomHex(len: number): string {
  const chars = '0123456789abcdef';
  let s = '';
  for (let i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

function findSkillId(name: string): number {
  const found = catalog.skills.find((s) => s.name === name && s.profession !== 0) ?? catalog.skills.find((s) => s.name === name);
  return found ? found.id : 0;
}

function traderKeyByName(name: string): string | null {
  for (const [k, v] of Object.entries(traderNames)) {
    if (v === name) return k;
  }
  return null;
}

export function createDemoBridge(): GwBridge {
  const listeners = new Map<string, Set<Listener>>();
  const now0 = Date.now();
  const urlParams = new URLSearchParams(window.location.search);
  const forceOnboarding = urlParams.get('onboarding') === '1';
  // Demo-only QA switches (browser preview): start with the bridge disconnected or the game running.
  const demoBridgeOff = urlParams.get('demoBridge') === 'off';
  const demoGameRunning = urlParams.get('demoGame') === 'running';
  // Demo-only QA switch: `?demoDiagExport=cancel|error` previews the diagnostics package result states.
  const demoDiagExport = urlParams.get('demoDiagExport');
  // `?demoCaps=native` mimics the v1.1 native GWCA bridge subset (no skillbar/social/metrics; chat is native now)
  // to QA capability gating.
  const demoCapsNative = urlParams.get('demoCaps') === 'native';
  // Demo-only QA switch: `?demoUpdate=<mode>` drives the Updates settings preview (default `available` v1.1.0).
  const demoUpdateMode = urlParams.get('demoUpdate') ?? 'available';
  // Demo-only QA switch: `?demoInventory=off` hides the named inventory items (empty-state check).
  const demoInventoryOff = urlParams.get('demoInventory') === 'off';

  function emit<K extends AppEventName>(event: K, payload: AppEventMap[K]): void {
    const set = listeners.get(event);
    if (!set) return;
    for (const fn of Array.from(set)) {
      try {
        fn(payload);
      } catch (err) {
        console.error(`[demoBridge] listener error for ${event}`, err);
      }
    }
  }

  // ───────────────────────────── Config ─────────────────────────────
  const demoEctoKey = traderKeyByName('Glob of Ectoplasm');
  const demoQuoteAlerts: TradeQuoteAlert[] = demoEctoKey
    ? [
        {
          id: 'qa-demo-ectos',
          key: demoEctoKey,
          name: 'Glob of Ectoplasm',
          enabled: true,
          direction: 'above',
          price: 5000,
          actions: { desktop: true, sound: true, discord: false },
          createdAt: iso(now0),
        },
      ]
    : [];
  const initialConfig: AppConfig = {
    version: 1,
    locale: 'de',
    theme: { mode: 'dark', accent: 'gold', density: 'comfortable', fontScale: 1 },
    notifications: {
      desktop: true,
      sound: true,
      quietHoursEnabled: false,
      quietFrom: '22:00',
      quietTo: '08:00',
    },
    discord: { enabled: false, hasWebhook: false },
    game: {
      executablePath: '',
      extraArgs: '-windowed -nosound',
      presets: [
        { id: 'preset-farm', name: 'Farm-Routine', args: '-windowed -nosound -fps 60' },
        { id: 'preset-windowed', name: 'Fenstermodus', args: '-windowed -nosound' },
        { id: 'preset-repair', name: 'Reparatur', args: '-repair -windowed' },
      ],
      activePresetId: 'preset-farm',
      autoLogin: false,
      email: '',
      characterName: 'Mira Sternenlied',
      autoRestartOnCrash: true,
      maxAutoRestarts: 2,
      detectPatches: true,
      autoEnterCharacter: false,
      savedCharacterNames: ['Mira Sternenlied', 'Kael Schattenklinge'],
    },
    trade: {
      autoConnect: true,
      kamadan: true,
      ascalon: true,
      historyLimit: 5000,
      traderRefreshSeconds: 30,
      alerts: [],
      quoteWatchlist: [],
      quoteAlerts: demoQuoteAlerts,
    },
    events: { enabled: true, notifyOnStart: true, notifyMinutesBefore: 15 },
    api: {
      mode: 'bridge',
      bridge: { enabled: true, injectOnLaunch: true, pollIntervalMs: 1000, entityRange: 1500, maxEntities: 200 },
    },
    update: { ...DEFAULT_UPDATE_CONFIG },
    window: {
      sidebarCollapsed: false,
      onboardingDone: !forceOnboarding,
      lastView: 'dashboard',
      hudOpen: false,
      autoMinimizeOnGameStart: false,
      hudOpacity: 1,
      hudClickThrough: false,
      hudBounds: null,
    },
  };

  let config: AppConfig = deepMerge(initialConfig, {});
  let secrets: SecretsStatus = { gamePassword: false, discordWebhook: false, encryptionAvailable: true };

  // ───────────────────────────── Info & paths ─────────────────────────────
  const info: AppInfo = {
    name: 'GW Reforged Tool',
    version: '1.0.0',
    electron: '45.8.2',
    chrome: '144.0.7559.96',
    node: '22.20.0',
    platform: 'win32',
    isPackaged: false,
    locale: 'de-DE',
  };

  const paths: BootstrapPayload['paths'] = {
    userData: USER_DATA,
    config: `${USER_DATA}\\config.json`,
    logs: `${USER_DATA}\\logs`,
    backups: `${USER_DATA}\\backups`,
    mods: `${USER_DATA}\\mods`,
    tools: `${USER_DATA}\\tools`,
    tradeHistory: `${USER_DATA}\\trade-history.jsonl`,
  };

  // ───────────────────────────── Auto-updater (demo simulation) ─────────────────────────────
  const UPDATE_REPO = DEFAULT_UPDATE_CONFIG.repo;
  const UPDATE_VERSION = '1.1.0';
  const DEMO_RELEASE_TAG = `v${UPDATE_VERSION}`;
  const DEMO_UPDATE_NOTES = [
    '• Neuer Updater: Updates werden gesucht, heruntergeladen und vor der Installation per SHA-256 geprüft.',
    '• Charakterwechsel im Kompass startet das Spiel direkt mit dem gewählten Charakter neu.',
    '• Inventar zeigt benannte Gegenstände, Effekte zeigen ihre Restzeit.',
    '• Native Bridge: Chat, Ping und Namen über GWCA.',
  ].join('\n');
  const DEMO_INSTALLER_ASSET: UpdateAssetInfo = {
    kind: 'installer',
    fileName: `GW-Reforged-Tool-${UPDATE_VERSION}-x64.exe`,
    url: `https://github.com/${UPDATE_REPO}/releases/download/${DEMO_RELEASE_TAG}/GW-Reforged-Tool-${UPDATE_VERSION}-x64.exe`,
    sizeBytes: 127_211_439,
    sha256: '9f2c41d8a7b3e6c05d1f8a2b4c6d8e0f1a3b5c7d9e1f2a4b6c8d0e2f4a6b8c0d',
  };
  const DEMO_PORTABLE_ASSET: UpdateAssetInfo = {
    kind: 'portable',
    fileName: `GW-Reforged-Tool-${UPDATE_VERSION}-portable.exe`,
    url: `https://github.com/${UPDATE_REPO}/releases/download/${DEMO_RELEASE_TAG}/GW-Reforged-Tool-${UPDATE_VERSION}-portable.exe`,
    sizeBytes: 114_500_000,
    sha256: '3a7e19c4b2d6f8a0c1e3d5f7a9b1c3d5e7f9a1b2c4d6e8f0a2b4c6d8e0f2a4b6',
  };
  /** Demo current version stays 1.0.0 so the v1.1.0 preview release is always "available". */
  const UPDATE_CURRENT_VERSION = '1.0.0';

  function demoUpdateBase(): UpdateStatus {
    return {
      ...createEmptyUpdateStatus({ currentVersion: UPDATE_CURRENT_VERSION }),
      latestVersion: UPDATE_VERSION,
      notes: DEMO_UPDATE_NOTES,
      publishedAt: '2026-12-25T12:00:00.000Z',
      lastCheckedAt: iso(now0 - 1000 * 60 * 7),
      source: 'github',
      installKind: 'installer',
    };
  }

  function makeInitialUpdateStatus(): UpdateStatus {
    const base = demoUpdateBase();
    const fullDownload = (asset: UpdateAssetInfo) => ({ receivedBytes: asset.sizeBytes ?? 0, totalBytes: asset.sizeBytes, percent: 100 });
    const downloadedPath = (asset: UpdateAssetInfo) => `${USER_DATA}\\updates\\${asset.fileName}`;
    switch (demoUpdateMode) {
      case 'idle':
        return { ...base, state: 'idle', latestVersion: null, notes: null, publishedAt: null, lastCheckedAt: null, source: 'none' };
      case 'unsupported':
        return { ...base, state: 'unsupported', latestVersion: null, notes: null, publishedAt: null, lastCheckedAt: null, source: 'none', installKind: 'dev' };
      case 'checking':
        return { ...base, state: 'checking', latestVersion: null, notes: null, publishedAt: null, lastCheckedAt: null, source: 'none' };
      case 'up_to_date':
        return { ...base, state: 'up_to_date', latestVersion: UPDATE_CURRENT_VERSION };
      case 'downloading':
        return {
          ...base,
          state: 'downloading',
          asset: { ...DEMO_INSTALLER_ASSET },
          download: { receivedBytes: 53_428_204, totalBytes: DEMO_INSTALLER_ASSET.sizeBytes, percent: 42 },
        };
      case 'downloaded':
        return {
          ...base,
          state: 'downloaded',
          asset: { ...DEMO_INSTALLER_ASSET },
          download: fullDownload(DEMO_INSTALLER_ASSET),
          downloadedPath: downloadedPath(DEMO_INSTALLER_ASSET),
          canInstall: true,
          installKind: 'installer',
        };
      case 'portable':
        return {
          ...base,
          state: 'downloaded',
          asset: { ...DEMO_PORTABLE_ASSET },
          download: fullDownload(DEMO_PORTABLE_ASSET),
          downloadedPath: downloadedPath(DEMO_PORTABLE_ASSET),
          canInstall: true,
          installKind: 'portable',
        };
      case 'dev':
        return {
          ...base,
          state: 'downloaded',
          asset: { ...DEMO_INSTALLER_ASSET },
          download: fullDownload(DEMO_INSTALLER_ASSET),
          downloadedPath: downloadedPath(DEMO_INSTALLER_ASSET),
          canInstall: false,
          installKind: 'dev',
        };
      case 'portable-installer':
        return {
          ...base,
          state: 'downloaded',
          asset: { ...DEMO_INSTALLER_ASSET },
          download: fullDownload(DEMO_INSTALLER_ASSET),
          downloadedPath: downloadedPath(DEMO_INSTALLER_ASSET),
          canInstall: false,
          installKind: 'portable',
        };
      case 'installer-portable':
        return {
          ...base,
          state: 'downloaded',
          asset: { ...DEMO_PORTABLE_ASSET },
          download: fullDownload(DEMO_PORTABLE_ASSET),
          downloadedPath: downloadedPath(DEMO_PORTABLE_ASSET),
          canInstall: false,
          installKind: 'installer',
        };
      case 'installing':
        return {
          ...base,
          state: 'installing',
          asset: { ...DEMO_INSTALLER_ASSET },
          download: fullDownload(DEMO_INSTALLER_ASSET),
          downloadedPath: downloadedPath(DEMO_INSTALLER_ASSET),
          canInstall: true,
          installKind: 'installer',
        };
      case 'error':
        return {
          ...base,
          state: 'error',
          latestVersion: null,
          notes: null,
          publishedAt: null,
          asset: null,
          error: 'no_release',
          lastCheckedAt: iso(now0 - 1000 * 45),
        };
      case 'error-download':
        return {
          ...base,
          state: 'error',
          asset: { ...DEMO_INSTALLER_ASSET },
          error: 'checksum_mismatch',
          lastCheckedAt: iso(now0 - 1000 * 90),
        };
      case 'available':
      default:
        return { ...base, state: 'available', asset: { ...DEMO_INSTALLER_ASSET } };
    }
  }

  let updateStatus: UpdateStatus = makeInitialUpdateStatus();
  // Changing feedUrl/repo while an operation is running invalidates its pending result (UPDATE_SPEC §4).
  let updateRunToken = 0;
  let updateRetriedOnce = false;
  let updateMode = demoUpdateMode;

  function copyUpdateStatus(): UpdateStatus {
    return {
      ...updateStatus,
      asset: updateStatus.asset ? { ...updateStatus.asset } : null,
      download: updateStatus.download ? { ...updateStatus.download } : null,
    };
  }

  function emitUpdateStatus(): UpdateStatus {
    const copy = copyUpdateStatus();
    emit('update:status', copy);
    return copy;
  }

  /** Feed/repo change → previous check result is discarded and the status returns to idle (UPDATE_SPEC §1). */
  function resetUpdateToIdle(): void {
    updateRunToken++;
    updateMode = demoUpdateMode;
    updateRetriedOnce = false;
    updateStatus = {
      ...createEmptyUpdateStatus({ currentVersion: UPDATE_CURRENT_VERSION }),
      installKind: updateStatus.installKind,
    };
    emitUpdateStatus();
  }

  // ───────────────────────────── Alerts, watchlist, builds ─────────────────────────────
  const nowIso = iso(now0);
  const demoAlerts: TradeAlert[] = [
    {
      id: 'alert-ecto',
      name: 'Ecto gesucht',
      enabled: true,
      channels: [],
      direction: 'wtb',
      mode: 'contains',
      pattern: 'ecto',
      caseSensitive: false,
      actions: { desktop: true, sound: true, discord: true },
      createdAt: iso(now0 - 1000 * 60 * 60 * 24 * 12),
    },
    {
      id: 'alert-chaos',
      name: 'Chaos-Axt',
      enabled: true,
      channels: ['kamadan'],
      direction: 'any',
      mode: 'contains',
      pattern: 'chaos axe',
      caseSensitive: false,
      actions: { desktop: true, sound: true, discord: false },
      createdAt: iso(now0 - 1000 * 60 * 60 * 24 * 5),
    },
    {
      id: 'alert-voltaic',
      name: 'Voltaic Spear – Top-Rolls',
      enabled: false,
      channels: ['kamadan'],
      direction: 'wts',
      mode: 'regex',
      pattern: 'voltaic\\s+spear.*(q9|15\\^50)',
      caseSensitive: false,
      actions: { desktop: false, sound: true, discord: false },
      createdAt: iso(now0 - 1000 * 60 * 60 * 30),
    },
  ];
  config.trade.alerts = demoAlerts;
  config.trade.quoteWatchlist = ['Glob of Ectoplasm', 'Rune of Minor Vigor', 'Vial of Dye [Black]', 'Obsidian Shard']
    .map((n) => traderKeyByName(n))
    .filter((k): k is string => !!k);

  const build1: BuildRecord = buildRecord({
    id: 'build-sf',
    name: 'Searing Flames – E/Me',
    primary: 6,
    secondary: 5,
    attributes: [
      { attributeId: 10, rank: 12 },
      { attributeId: 12, rank: 10 },
      { attributeId: 3, rank: 3 },
    ],
    skills: [884, 1379, 845, 184, 192, 189, 190, 2],
    notes: 'Klassischer Feuer-Burst für PvE-Gruppen. Searing Flames vor dem Burst setzen und mit Glowing Gaze Energie zurückholen.',
    tags: ['PvE', 'Farm', 'Feuer'],
    createdAgoMs: 1000 * 60 * 60 * 24 * 9,
    updatedAgoMs: 1000 * 60 * 60 * 5,
  });
  const build2: BuildRecord = buildRecord({
    id: 'build-wmo',
    name: 'Schwert & Taktik – W/Mo',
    primary: 1,
    secondary: 3,
    attributes: [
      { attributeId: 20, rank: 12 },
      { attributeId: 17, rank: 10 },
      { attributeId: 21, rank: 6 },
    ],
    skills: [382, 384, 385, 383, 348, 349, 1, 2],
    notes: 'Solider Frontliner für Missionen: Blutung aufbauen, mit Gash und Final Thrust finishen. „Watch Yourself!“ schützt die Gruppe.',
    tags: ['PvE', 'Melee'],
    createdAgoMs: 1000 * 60 * 60 * 24 * 21,
    updatedAgoMs: 1000 * 60 * 60 * 24 * 2,
  });
  const build3: BuildRecord = buildRecord({
    id: 'build-woh',
    name: 'Word of Healing – M/Me',
    primary: 3,
    secondary: 5,
    attributes: [
      { attributeId: 13, rank: 12 },
      { attributeId: 16, rank: 10 },
      { attributeId: 3, rank: 4 },
    ],
    skills: [282, 2061, 283, 274, 1399, 288, 2, 290],
    notes: 'Reaktiver Gruppenheiler mit starker Energieversorgung über Divine Favor.',
    tags: ['PvE', 'Support', 'Heilung'],
    createdAgoMs: 1000 * 60 * 60 * 24 * 3,
    updatedAgoMs: 1000 * 60 * 60 * 22,
  });
  let builds: BuildRecord[] = [build1, build2, build3];
  let buildSeq = 1;

  function buildRecord(input: {
    id: string;
    name: string;
    primary: number;
    secondary: number;
    attributes: { attributeId: number; rank: number }[];
    skills: number[];
    notes: string;
    tags: string[];
    createdAgoMs: number;
    updatedAgoMs: number;
  }): BuildRecord {
    const attributes = normalizeAttributes(input.attributes);
    const skills = normalizeSkills(input.skills);
    return {
      id: input.id,
      name: input.name,
      primary: input.primary,
      secondary: input.secondary,
      attributes,
      skills,
      notes: input.notes,
      tags: input.tags,
      code: encodeBuild({ primary: input.primary, secondary: input.secondary, attributes, skills }),
      usedPoints: usedPoints(attributes),
      createdAt: iso(now0 - input.createdAgoMs),
      updatedAt: iso(now0 - input.updatedAgoMs),
    };
  }

  // ───────────────────────────── Sessions & game ─────────────────────────────
  const sessionSpecs: [number, number, number, string, PlaySession['reason']][] = [
    [0, 9, 52, 'Mira Sternenlied', 'normal'],
    [1, 20, 74, 'Mira Sternenlied', 'normal'],
    [1, 15, 41, 'Kael Schattenklinge', 'normal'],
    [2, 19, 96, 'Mira Sternenlied', 'normal'],
    [4, 21, 63, 'Mira Sternenlied', 'normal'],
    [4, 16, 35, 'Kael Schattenklinge', 'stopped'],
    [5, 18, 128, 'Mira Sternenlied', 'normal'],
    [6, 20, 58, 'Mira Sternenlied', 'normal'],
    [8, 17, 44, 'Bruder Aldric', 'normal'],
    [9, 21, 87, 'Mira Sternenlied', 'normal'],
    [9, 14, 29, 'Kael Schattenklinge', 'normal'],
    [10, 19, 112, 'Mira Sternenlied', 'normal'],
    [12, 20, 67, 'Mira Sternenlied', 'normal'],
    [13, 18, 51, 'Bruder Aldric', 'normal'],
    [13, 10, 38, 'Mira Sternenlied', 'normal'],
    [14, 21, 90, 'Mira Sternenlied', 'normal'],
    [17, 19, 120, 'Mira Sternenlied', 'crash'],
    [19, 20, 76, 'Kael Schattenklinge', 'normal'],
    [21, 18, 66, 'Mira Sternenlied', 'normal'],
    [22, 21, 45, 'Mira Sternenlied', 'normal'],
    [24, 19, 101, 'Mira Sternenlied', 'normal'],
    [27, 20, 54, 'Bruder Aldric', 'normal'],
  ];

  const initialSessions: PlaySession[] = sessionSpecs.map(([daysAgo, hour, minutes, character, reason], idx) => {
    const start = new Date(now0 - daysAgo * 86400000);
    start.setHours(hour, 12 + (idx % 5) * 7, 0, 0);
    const durationSeconds = minutes * 60 + ((idx * 37) % 60);
    const endedAt = start.getTime() + durationSeconds * 1000;
    return {
      id: `sess-demo-${idx + 1}`,
      startedAt: start.toISOString(),
      endedAt: iso(endedAt),
      durationSeconds,
      reason,
      exitCode: reason === 'crash' ? 1 : reason === 'normal' || reason === 'stopped' ? 0 : null,
      characterName: character,
    };
  });
  let sessions = initialSessions.slice().sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));

  let gameInstall: GameInstallInfo = {
    found: true,
    executablePath: GAME_EXE,
    directory: GAME_DIR,
    source: 'steam',
    version: '1.0.0',
    datSizeBytes: 4_082_319_360,
    datModifiedAt: iso(now0 - 1000 * 60 * 60 * 26),
    executableModifiedAt: iso(now0 - 1000 * 60 * 60 * 24 * 40),
    warnings: [],
  };

  let gameStatus: GameStatus = {
    state: 'stopped',
    pid: null,
    executablePath: gameInstall.executablePath,
    startedAt: null,
    external: false,
    characterName: null,
    autoRestarts: 0,
  };
  if (demoGameRunning) {
    gameStatus = {
      state: 'running',
      pid: 18240,
      executablePath: gameInstall.executablePath,
      startedAt: iso(now0 - 1000 * 60 * 12),
      external: true,
      characterName: 'Mira Sternenlied',
      autoRestarts: 0,
    };
  }
  let gameTimer: number | null = null;

  function setGameStatus(next: GameStatus): void {
    gameStatus = next;
    emit('game:status', next);
  }

  function pushNotification(n: Omit<AppNotification, 'id' | 'createdAt' | 'read'> & { createdAt?: string; read?: boolean }): void {
    const item: AppNotification = {
      id: `n-${Date.now()}-${randomHex(4)}`,
      createdAt: n.createdAt ?? iso(Date.now()),
      read: n.read ?? false,
      kind: n.kind,
      title: n.title,
      body: n.body,
      view: n.view ?? null,
    };
    notifications = [item, ...notifications].slice(0, 100);
    emit('notifications:changed', notifications);
  }

  // ───────────────────────────── Mods ─────────────────────────────
  const toolMeta: Record<ModId, { name: string; tagline: string; description: string; installMode: 'auto' | 'manual'; kind: 'loader' | 'proxy'; proxyTarget: string | null; sourceUrl: string; notes: string[] }> = {
    gwtoolbox: {
      name: 'GWToolbox++',
      tagline: 'Quest-Tracker, Overlays & Reise-Tools',
      description: 'Startet als eigenes Programm parallel zu Guild Wars und bringt Quest-Tracker, Timer, Reisefunktionen und Build-Werkzeuge mit.',
      installMode: 'auto',
      kind: 'loader',
      proxyTarget: null,
      sourceUrl: 'https://github.com/gwdevhub/GWToolboxpp',
      notes: ['Wird ca. 2,5 Sekunden nach Gw.exe gestartet.', 'Wird beim Beenden des Spiels automatisch mitgeschlossen.'],
    },
    gmod: {
      name: 'gMod',
      tagline: 'Textur-Mod-Loader (Nachfolger von uMod)',
      description: 'Lädt TPF-Texturmods aus deiner Bibliothek über modlist.txt und ersetzt d3d9.dll im Spielordner – erst beim Anwenden des Loadouts.',
      installMode: 'auto',
      kind: 'proxy',
      proxyTarget: 'd3d9.dll',
      sourceUrl: 'https://github.com/gwdevhub/gMod',
      notes: ['Nur ein d3d9-Proxy gleichzeitig aktiv.', 'gMod und ReShade ≥ 5.0.1 können je nach Version Konflikte verursachen.'],
    },
    dxvk: {
      name: 'DXVK',
      tagline: 'Vulkan-basiertes D3D9-Rendering',
      description: 'Übersetzt Direct3D 9 auf Vulkan und kann auf moderner Hardware für flüssigeres Bild und weniger Mikroruckler sorgen.',
      installMode: 'auto',
      kind: 'proxy',
      proxyTarget: 'd3d9.dll',
      sourceUrl: 'https://github.com/doitsujin/dxvk',
      notes: ['Erfordert eine Vulkan-fähige Grafikkarte.', 'Nur ein d3d9-Proxy gleichzeitig aktiv.'],
    },
    reshade: {
      name: 'ReShade',
      tagline: 'Post-Processing & Bildfilter',
      description: 'Ermöglicht Post-Processing-Effekte wie Schärfe, Farbkorrektur oder Ambient Occlusion über eine 32-Bit-DLL.',
      installMode: 'manual',
      kind: 'proxy',
      proxyTarget: 'd3d9.dll',
      sourceUrl: 'https://reshade.me',
      notes: ['32-Bit-ReShade32.dll von reshade.me herunterladen und importieren.', 'Nur ein d3d9-Proxy gleichzeitig aktiv.'],
    },
    dsoal: {
      name: 'DSOAL',
      tagline: 'OpenAL-Soft-Sound-Proxy',
      description: 'Leitet die DirectSound-Ausgabe über OpenAL Soft um – für 3D-Audio und HRTF auf geeigneten Kopfhörern.',
      installMode: 'manual',
      kind: 'proxy',
      proxyTarget: 'dsound.dll',
      sourceUrl: 'https://github.com/Themaister/dsoal',
      notes: ['32-Bit-dsound.dll (x86) importieren.'],
    },
  };

  const toolDefaults: Record<ModId, { installed: boolean; version: string | null; latestVersion: string | null; enabled: boolean; applied: boolean }> = {
    gwtoolbox: { installed: true, version: '8.34', latestVersion: '8.36', enabled: true, applied: true },
    gmod: { installed: true, version: '1.0.3', latestVersion: '1.0.3', enabled: true, applied: false },
    dxvk: { installed: false, version: null, latestVersion: '3.0.1', enabled: false, applied: false },
    reshade: { installed: true, version: 'manual', latestVersion: null, enabled: false, applied: false },
    dsoal: { installed: false, version: null, latestVersion: null, enabled: false, applied: false },
  };

  const modOrder: ModId[] = ['gwtoolbox', 'gmod', 'dxvk', 'reshade', 'dsoal'];
  const toolErrors: Partial<Record<ModId, string | null>> = {};

  function installPathFor(id: ModId): string | null {
    if (id === 'gwtoolbox') return `${USER_DATA}\\tools\\gwtoolbox`;
    if (id === 'gmod') return `${USER_DATA}\\tools\\gmod\\gMod.dll`;
    if (id === 'dxvk') return `${USER_DATA}\\tools\\dxvk\\x32\\d3d9.dll`;
    if (id === 'reshade') return `${USER_DATA}\\tools\\reshade\\ReShade32.dll`;
    return `${USER_DATA}\\tools\\dsoal\\dsound.dll`;
  }

  let needsApply = true;
  let appliedAt: string | null = iso(now0 - 1000 * 60 * 60 * 20);
  let tpfMods: TpfMod[] = [
    {
      id: 'tpf-1',
      name: 'Flammen-Rüstung HD',
      fileName: 'flammen-ruestung-hd.tpf',
      filePath: `${USER_DATA}\\mods\\tpf\\a1f4c9d2-4b1e-4b6f-9f2a-1c2d3e4f5a6b.tpf`,
      sizeBytes: 18_432_112,
      sha256: '9f2c41d8a7b3e6c05d1f8a2b4c6d8e0f1a3b5c7d9e1f2a4b6c8d0e2f4a6b8c0d',
      enabled: true,
      tags: ['Rüstung', 'HD'],
      importedAt: iso(now0 - 1000 * 60 * 60 * 24 * 6),
    },
    {
      id: 'tpf-2',
      name: 'Klareres HUD (Minimal)',
      fileName: 'klareres-hud-minimal.zip',
      filePath: `${USER_DATA}\\mods\\tpf\\b2e5d0e3-5c2f-4c70-8a3b-2d3e4f5a6b7c.zip`,
      sizeBytes: 2_214_880,
      sha256: '3a7e19c4b2d6f8a0c1e3d5f7a9b1c3d5e7f9a1b2c4d6e8f0a2b4c6d8e0f2a4b6',
      enabled: true,
      tags: ['UI', 'Minimal'],
      importedAt: iso(now0 - 1000 * 60 * 60 * 24 * 3),
    },
    {
      id: 'tpf-3',
      name: 'Wasser & Himmel 4K',
      fileName: 'wasser-himmel-4k.tpf',
      filePath: `${USER_DATA}\\mods\\tpf\\c3f6e1f4-6d30-4d81-9b4c-3e4f5a6b7c8d.tpf`,
      sizeBytes: 54_771_712,
      sha256: 'c4d8f2a6b0e4c8d2f6a0b4e8c2d6f0a4b8e2c6d0f4a8b2e6c0d4f8a2b6e0c4d8',
      enabled: false,
      tags: ['Welt', '4K'],
      importedAt: iso(now0 - 1000 * 60 * 60 * 24 * 1),
    },
  ];
  let backups = [
    {
      id: '20261221-183045-120',
      createdAt: iso(now0 - 1000 * 60 * 60 * 24 * 3),
      description: 'Loadout angewendet',
      files: ['d3d9.dll', 'modlist.txt'],
    },
    {
      id: '20261218-201512-480',
      createdAt: iso(now0 - 1000 * 60 * 60 * 24 * 6),
      description: 'Loadout angewendet',
      files: ['d3d9.dll', 'modlist.txt'],
    },
  ];

  function buildModsState(): BootstrapPayload['mods'] {
    const tools: ModToolInfo[] = modOrder.map((id) => {
      const d = toolDefaults[id];
      const meta = toolMeta[id];
      const updateAvailable = !!(d.installed && d.latestVersion && d.version && d.version !== 'manual' && d.latestVersion !== d.version);
      return {
        id,
        name: meta.name,
        tagline: meta.tagline,
        description: meta.description,
        installMode: meta.installMode,
        kind: meta.kind,
        proxyTarget: meta.proxyTarget,
        installed: d.installed,
        version: d.version,
        latestVersion: d.latestVersion,
        updateAvailable,
        installPath: d.installed ? installPathFor(id) : null,
        sourceUrl: meta.sourceUrl,
        enabled: d.enabled,
        applied: d.installed && d.enabled && d.applied,
        error: toolErrors[id] ?? null,
        notes: meta.notes,
        ...(id === 'gwtoolbox' && d.installed
          ? {
              signatureStatus: 'unsigned' as const,
              signerSubject: null,
              sha256: '4f1c0a9e7b2d6c8a5e3f1b0d9c7a6e4f2b8d0c1a3e5f7b9d2c4e6a8f0b1d3c5e',
              peValid: true,
            }
          : {}),
      };
    });
    const conflicts: BootstrapPayload['mods']['conflicts'] = [];
    const enabledTpf = tpfMods.filter((t) => t.enabled).length;
    if (gameStatus.state === 'running' && needsApply) {
      conflicts.push({
        severity: 'warning',
        kind: 'game-running',
        mods: [],
        message: 'Close the game before applying the loadout',
      });
    }
    if (toolDefaults.gmod.enabled && enabledTpf === 0) {
      conflicts.push({ severity: 'warning', kind: 'no-mods', mods: ['gmod'], message: 'gMod is enabled but no texture mods are active' });
    }
    return {
      gameDir: GAME_DIR,
      tools,
      tpfMods: tpfMods.map((t) => ({ ...t, tags: [...t.tags] })),
      conflicts,
      needsApply,
      appliedAt,
      appliedGameDir: appliedAt ? GAME_DIR : null,
      backups: backups.map((b) => ({ ...b, files: [...b.files] })),
    };
  }

  function emitMods(): void {
    emit('mods:state', buildModsState());
  }

  // ───────────────────────────── Trade ─────────────────────────────
  const channelStatus = (channel: TradeChannel, state: ChannelStatus['state'], lastMessageAt: number | null): ChannelStatus => ({
    channel,
    state,
    lastMessageAt,
    connectedAt: state === 'connected' ? now0 - 1000 * 60 * 60 * 2 : null,
    error: null,
  });

  let tradeStatus: TradeStatus = {
    channels: {
      kamadan: channelStatus('kamadan', 'connected', null),
      ascalon: channelStatus('ascalon', 'connected', null),
    },
    updatedAt: nowIso,
  };

  interface RawMsg {
    ch: TradeChannel;
    sender: string;
    text: string;
    minsAgo: number;
  }

  const initialRaw: RawMsg[] = [
    { ch: 'kamadan', sender: 'Trademaster Ryn', text: 'WTB 20 ectos 5.5k each – paying fast, whisper me!', minsAgo: 0.6 },
    { ch: 'kamadan', sender: 'Sylva Dawnblade', text: 'WTS Chaos Axe q9 15^50, 15k OBO', minsAgo: 1.8 },
    { ch: 'kamadan', sender: 'Koss Ironfist', text: 'WTT my Voltaic Spear (q9, 15^50) for Bone Dragon Staff', minsAgo: 3.1 },
    { ch: 'kamadan', sender: 'Mira Sternenlied', text: 'WTS 10x Glob of Ectoplasm 5k each', minsAgo: 4.5 },
    { ch: 'kamadan', sender: 'Vekk Sparkwire', text: 'Buying elite Tome of Fire Magic, paying 2k', minsAgo: 6.2 },
    { ch: 'kamadan', sender: 'Nalia Sunspear', text: 'WTS Dervish rune of minor scythe mastery 750g', minsAgo: 8.4 },
    { ch: 'kamadan', sender: 'Gwen Everwatch', text: 'WTB black dye 8k each, need 3', minsAgo: 10.9 },
    { ch: 'kamadan', sender: 'Dunkoro Sage', text: 'WTS undedicated mini Kuunavang 6 arms', minsAgo: 14.2 },
    { ch: 'kamadan', sender: 'Tahlkora Light', text: 'WTT 5 zkeys for 2 armbraces, quick trade', minsAgo: 17.8 },
    { ch: 'kamadan', sender: 'Olias Grim', text: 'Selling Bone Dragon Staff q9 12k', minsAgo: 21.3 },
    { ch: 'kamadan', sender: 'Razah Tidecaller', text: 'WTB Elite Necromancer Tome 1.5k', minsAgo: 25.6 },
    { ch: 'kamadan', sender: 'Mhenlo Healer', text: 'WTS (unded) Miniature Mad King Thorn – 4 arms', minsAgo: 29.9 },
    { ch: 'kamadan', sender: 'Acolyte Jin', text: 'wtb chaos axe +5e, paying well', minsAgo: 34.4 },
    { ch: 'kamadan', sender: 'Master Togo', text: 'Selling q8 Shield of the Condemned 20k OBO', minsAgo: 39.1 },
    { ch: 'kamadan', sender: 'Cynn Firestorm', text: 'WTS 10e each, have 40e in stock', minsAgo: 44.6 },
    { ch: 'kamadan', sender: 'Eve Songweaver', text: 'WTB Plant Fiber 1k per stack, need 4 stacks', minsAgo: 51.2 },
    { ch: 'ascalon', sender: 'Charr Scout', text: 'WTS Charr Salvage Kit 300g', minsAgo: 2.4 },
    { ch: 'ascalon', sender: 'Devona Shield', text: 'WTS q9 Ascalon Bow 900g, whisper', minsAgo: 5.3 },
    { ch: 'ascalon', sender: 'Prince Rurik', text: 'WTB red iris flower 2k each', minsAgo: 7.7 },
    { ch: 'ascalon', sender: 'Cynn', text: 'WTT my Charr bag for 2k', minsAgo: 12.1 },
    { ch: 'ascalon', sender: 'Norn Guard', text: 'WTS 3x leather hides 500g each', minsAgo: 16.4 },
    { ch: 'ascalon', sender: 'Mhenlo', text: 'WTB monk rune of minor healing prayers 800g', minsAgo: 22.9 },
  ];

  let msgCounter = 0;
  function makeMessage(ch: TradeChannel, sender: string, text: string, ts: number): TradeMessage {
    msgCounter += 1;
    return {
      id: `demo-${ch}-${msgCounter}-${randomHex(4)}`,
      channel: ch,
      sender,
      message: text,
      timestamp: ts,
    };
  }

  const initialMessages: TradeMessage[] = initialRaw
    .map((r) => makeMessage(r.ch, r.sender, r.text, now0 - Math.round(r.minsAgo * 60000 + (r.sender.length % 7) * 1300)))
    .sort((a, b) => b.timestamp - a.timestamp);

  for (const m of initialMessages) {
    const ch = tradeStatus.channels[m.channel];
    if (!ch.lastMessageAt || m.timestamp > ch.lastMessageAt) ch.lastMessageAt = m.timestamp;
  }

  let tradeMessages: TradeMessage[] = initialMessages.slice(0, 400);
  let historyCount = 264;
  const initialHits: TradeAlertHit[] = [];
  for (const m of initialMessages.slice().reverse()) {
    for (const alert of config.trade.alerts) {
      if (safeMatchesAlertRule(alert, m)) {
        initialHits.unshift({
          id: `hit-${alert.id}-${m.id}`,
          alertId: alert.id,
          alertName: alert.name,
          message: m,
          matchedAt: iso(m.timestamp + 400),
          actions: { ...alert.actions },
        });
      }
    }
  }
  let alertHits: TradeAlertHit[] = initialHits.slice(0, 50);

  // Trader quotes
  const quoteSpec: [string, number | null, number | null][] = [
    ['Glob of Ectoplasm', 5000, 5500],
    ['Obsidian Shard', 1250, 1500],
    ['Monstrous Claw', 420, 510],
    ['Monstrous Fang', 560, 680],
    ['Monstrous Eye', 1100, 1350],
    ['Bolt of Cloth', 190, 260],
    ['Bolt of Silk', 640, 780],
    ['Bolt of Damask', 1450, 1750],
    ['Bolt of Linen', 340, 420],
    ['Pile of Glittering Dust', 150, 210],
    ['Feather', 380, 470],
    ['Plant Fiber', 260, 330],
    ['Leather Square', 300, 380],
    ['Elonian Leather Square', 950, 1180],
    ['Spiritwood Plank', 1700, 2050],
    ['Deldrimor Steel Ingot', 2100, 2600],
    ['Amber Chunk', 2800, 3400],
    ['Jadeite Shard', 2600, 3200],
    ['Ruby', 900, 1100],
    ['Sapphire', 870, 1050],
    ['Diamond', 1400, null],
    ['Onyx Gemstone', 760, 920],
    ['Rune of Attunement', 1800, 2200],
    ['Rune of Minor Vigor', 2600, 3100],
    ['Rune of Major Vigor', 6800, null],
    ['Rune of Vitae', 900, 1150],
    ['Mesmer Rune of Minor Domination Magic', 520, 640],
    ['Elementalist Rune of Minor Fire Magic', 480, 600],
    ['Warrior Rune of Minor Swordsmanship', 450, 560],
    ['Monk Rune of Minor Healing Prayers', 560, 700],
    ['Vial of Dye [Black]', 8200, 9500],
    ['Vial of Dye [White]', 3900, 4700],
    ['Vial of Dye [Red]', 1800, 2300],
    ['Vial of Dye [Blue]', 900, null],
    ['Vial of Dye [Green]', 850, 1050],
    ['Vial of Dye [Pink]', 1200, 1500],
    ['Vial of Dye [Silver]', 700, 880],
    ['Survivor Insignia', 620, 750],
    ['Radiant Insignia', 410, 520],
    ['Blessed Insignia', 380, 470],
    ['Herald\'s Insignia', null, 640],
  ];

  function buildQuotes(ts: number): TraderQuotesSnapshot {
    const entries: TraderQuoteEntry[] = [];
    for (const [name, buy, sell] of quoteSpec) {
      const key = traderKeyByName(name);
      if (!key) continue;
      const group: TraderQuoteEntry['group'] = /rune/i.test(name) ? 'rune' : /^Vial of Dye/.test(name) ? 'dye' : /insignia/i.test(name) ? 'other' : 'material';
      entries.push({ key, name, group, buy, sell, updatedAt: ts });
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    return { updatedAt: iso(ts), entries, source: 'live', error: null };
  }
  let quotes: TraderQuotesSnapshot = buildQuotes(now0 - 1000 * 24);

  function tradeState(): TradeState {
    return {
      status: tradeStatus,
      messages: tradeMessages.slice(0, 400),
      quotes,
      alertHits: alertHits.slice(0, 50),
      historyCount,
    };
  }

  function channelLabel(ch: TradeChannel): string {
    return ch === 'kamadan' ? 'Kamadan' : 'Ascalon';
  }

  const incomingPool: RawMsg[] = [
    { ch: 'kamadan', sender: 'Trademaster Ryn', text: 'WTB 5 ectos 5.4k each, instant trade', minsAgo: 0 },
    { ch: 'kamadan', sender: 'Sylva Dawnblade', text: 'WTS q9 Voltaic Spear 15^50, 18k', minsAgo: 0 },
    { ch: 'kamadan', sender: 'Koss Ironfist', text: 'WTT 1 armbrace for 8 zkeys', minsAgo: 0 },
    { ch: 'kamadan', sender: 'Nalia Sunspear', text: 'WTS Vial of Dye [White] 4.5k', minsAgo: 0 },
    { ch: 'kamadan', sender: 'Acolyte Jin', text: 'WTB Chaos Axe q9, 14k – whisper offers', minsAgo: 0 },
    { ch: 'kamadan', sender: 'Vekk Sparkwire', text: 'Selling Ruby 1.2k each, have 6', minsAgo: 0 },
    { ch: 'ascalon', sender: 'Charr Scout', text: 'WTS q9 Flame Artifact 2k', minsAgo: 0 },
    { ch: 'ascalon', sender: 'Prince Rurik', text: 'WTB Charr Hide 400g each', minsAgo: 0 },
    { ch: 'kamadan', sender: 'Cynn Firestorm', text: 'WTB Obsidian Shard 1.4k each, need 10', minsAgo: 0 },
    { ch: 'ascalon', sender: 'Devona Shield', text: 'WTS red iris flower 2.5k', minsAgo: 0 },
    { ch: 'kamadan', sender: 'Gwen Everwatch', text: 'WTS Glob of Ectoplasm stack, 5.2k each', minsAgo: 0 },
    { ch: 'kamadan', sender: 'Tahlkora Light', text: 'WTB 2 ectos 5.6k each – paying fast', minsAgo: 0 },
  ];
  let poolIndex = 0;

  function simulateIncoming(): void {
    const template = incomingPool[poolIndex % incomingPool.length];
    poolIndex++;
    const chCfg = template.ch === 'kamadan' ? config.trade.kamadan : config.trade.ascalon;
    if (!config.trade.autoConnect || !chCfg) return;
    const ts = Date.now();
    const msg = makeMessage(template.ch, template.sender, template.text, ts);
    tradeMessages = [msg, ...tradeMessages.filter((m) => m.id !== msg.id)].slice(0, 400);
    historyCount += 1;
    tradeStatus = {
      ...tradeStatus,
      channels: { ...tradeStatus.channels, [template.ch]: { ...tradeStatus.channels[template.ch], lastMessageAt: ts } },
      updatedAt: iso(ts),
    };
    emit('trade:message', msg);
    emit('trade:status', tradeStatus);
    evaluateAlerts(msg);
  }

  function evaluateAlerts(msg: TradeMessage): void {
    for (const alert of config.trade.alerts) {
      if (!safeMatchesAlertRule(alert, msg)) continue;
      const hit: TradeAlertHit = {
        id: `hit-${Date.now()}-${randomHex(5)}`,
        alertId: alert.id,
        alertName: alert.name,
        message: msg,
        matchedAt: iso(Date.now()),
        actions: { ...alert.actions },
      };
      alertHits = [hit, ...alertHits].slice(0, 50);
      emit('trade:alert', hit);
      pushNotification({
        kind: 'trade',
        title: `${alert.name} · ${channelLabel(msg.channel)}`,
        body: `${msg.sender}: ${msg.message}`,
        view: 'trade',
      });
      break;
    }
  }

  // ───────────────────────────── Live core (bridge demo data) ─────────────────────────────
  const charMira: LiveCharacterInfo = {
    uuid: 'char-mira-0001',
    name: 'Mira Sternenlied',
    primary: 6,
    secondary: 3,
    campaign: 'Nightfall',
    mapId: 439,
    level: 20,
    pvp: false,
  };
  const charKael: LiveCharacterInfo = {
    uuid: 'char-kael-0002',
    name: 'Kael Schattenklinge',
    primary: 7,
    secondary: 4,
    campaign: 'Factions',
    mapId: 230,
    level: 20,
    pvp: false,
  };
  const charAldric: LiveCharacterInfo = {
    uuid: 'char-aldric-0003',
    name: 'Bruder Aldric',
    primary: 3,
    secondary: 1,
    campaign: 'Prophecies',
    mapId: 55,
    level: 14,
    pvp: false,
  };

  let currentChar: LiveCharacterInfo = charMira;

  function makePlayerState(character: LiveCharacterInfo, tickN: number): LiveCharacterState {
    const wave = Math.sin(tickN / 3);
    const baseHp = character.primary === 1 ? 640 : character.primary === 3 ? 520 : 560;
    const baseEnergy = character.primary === 6 ? 92 : character.primary === 7 ? 42 : 62;
    return {
      currentExperience: 4_382_100 + tickN * 120,
      level: character.level,
      currentLuxon: 128_450,
      currentKurzick: 64_200,
      currentImperial: 2_150_000,
      currentBalthazar: 184_500,
      maxLuxon: 250_000,
      maxKurzick: 250_000,
      maxImperial: 2_500_000,
      maxBalthazar: 250_000,
      totalLuxon: 1_842_000,
      totalKurzick: 902_400,
      totalImperial: 9_640_000,
      totalBalthazar: 1_260_800,
      // Like the real APIs (GWCA floats / mock), HP and energy are fractional and must be normalized by the UI.
      currentHp: baseHp - 52.3 + wave * 46,
      maxHp: baseHp,
      currentEnergy: baseEnergy - 14.2 + Math.cos(tickN / 2) * 9,
      maxEnergy: baseEnergy,
      primaryProfession: character.primary,
      secondaryProfession: character.secondary,
      posX: Math.round(12480 + Math.sin(tickN / 4) * 240),
      posY: Math.round(-6840 + Math.cos(tickN / 5) * 180),
    };
  }

  function partyFor(character: LiveCharacterInfo): LivePartyMember[] {
    const heroIds = character.uuid === 'char-mira-0001' ? [1, 2, 3, 4] : [5, 6];
    return heroIds.map((heroId, i) => ({
      heroId,
      // The last hero mirrors the raw "Undefined" enum seen from GWCA/mock to exercise localized fallback handling.
      heroBehavior: i === 0 ? 'Fight' : i === 1 ? 'Guard' : i === 2 ? 'Avoid Combat' : 'Undefined',
      build: {
        primary: [1, 5, 4, 3, 2, 8][i % 6],
        secondary: [3, 0, 0, 0, 6, 3][i % 6],
        attributes: [
          { id: 20, basePoints: 12, totalPoints: 12 + (i % 2) },
          { id: 17, basePoints: 10, totalPoints: 10 },
        ],
        skills: [382, 384, 385, 383, 348, 349, 1, 2].map((id, j) => (i === 1 && j === 0 ? 884 : id)),
      },
    }));
  }

  interface LiveCore {
    login: BridgeSnapshot['login'];
    currentCharacter: LiveCharacterInfo | null;
    characters: LiveCharacterInfo[];
    playerState: LiveCharacterState | null;
    info: BridgeSnapshot['info'];
    instance: BridgeSnapshot['instance'];
    title: BridgeSnapshot['title'];
    buildContext: BridgeSnapshot['buildContext'];
    questLog: BridgeSnapshot['questLog'];
    party: BridgeSnapshot['party'];
    inventory: BridgeSnapshot['inventory'];
  }

  // Shared Stufe-1 payload for the bridge snapshot.
  // Heavy fields are refreshed every 5 ticks; reset liveCoreRef to force an immediate refresh.
  let liveCoreRef: LiveCore | null = null;

  function makeLiveCore(tickN: number): LiveCore {
    const prev = liveCoreRef;
    const freshen = tickN % 5 === 0 || !prev;
    const foesKilled = Math.min(42, 18 + Math.floor(tickN / 2));
    const region = currentChar.uuid === 'char-kael-0002' ? 'Echovald Forest' : currentChar.uuid === 'char-aldric-0003' ? 'Old Ascalon' : 'Kourna';
    const campaign = String(currentChar.campaign);
    const core: LiveCore = {
      login: { email: 'mira@tyria-demo.de', characterName: currentChar.name },
      currentCharacter: currentChar,
      characters: [charMira, charKael, charAldric],
      playerState: makePlayerState(currentChar, tickN),
      info: freshen
        ? {
            uuid: 'account-demo-7f3a',
            email: 'mira@tyria-demo.de',
            characterName: currentChar.name,
            accountName: 'Mira.4271',
            wins: 184,
            losses: 121,
            rating: 1312,
            qualifierPoints: 42,
            rank: 4,
            tournamentRewardPoints: 118,
          }
        : prev!.info,
      instance: freshen
        ? {
            mapId: currentChar.mapId,
            districtNumber: 3,
            foesKilled,
            foesToKill: 42,
            type: 'Explorable',
            districtRegion: 'Europe',
            language: 'German',
            campaign,
            continent: campaign === 'Factions' ? 'Cantha' : campaign === 'Nightfall' ? 'Elona' : 'Tyria',
            region,
            difficulty: 'Normal',
          }
        : { ...(prev!.instance as NonNullable<BridgeSnapshot['instance']>), foesKilled },
      title: freshen
        ? {
            id: 13,
            titleName: 'Sunspear',
            isPercentage: false,
            currentPoints: 5480,
            pointsForCurrentRank: 4000,
            pointsForNextRank: 7000,
            tierNumber: 8,
            maxTierNumber: 10,
          }
        : prev!.title,
      buildContext: freshen
        ? {
            primaryProfessionId: currentChar.primary,
            unlockedProfessions: 10,
            unlockedCharacterSkills: [884, 1379, 845, 184, 192, 189, 190, 282, 2061, 1399, 382, 384, 385],
          }
        : prev!.buildContext,
      questLog: freshen
        ? {
            currentQuestId: 1042,
            quests: [
              { questId: 1042, mapFrom: 439 },
              { questId: 1038, mapFrom: 439 },
              { questId: 1015, mapFrom: 437 },
              { questId: 1009, mapFrom: 436 },
              { questId: 1002, mapFrom: 430 },
            ],
          }
        : prev!.questLog,
      party: freshen ? { entries: partyFor(currentChar) } : prev!.party,
      inventory: freshen
        ? {
            bagCount: 5,
            itemCount: 38,
            bags: [
              { type: 'Backpack', itemCount: 12 },
              { type: 'Belt Pouch', itemCount: 5 },
              { type: 'Bag', itemCount: 8 },
              { type: 'Bag', itemCount: 7 },
              { type: 'Equipment Pack', itemCount: 6 },
            ],
          }
        : prev!.inventory,
    };
    liveCoreRef = core;
    return core;
  }

  /* ───────────────────────────── ReforgedBridge (demo "Eigene API") ───────────────────────────── */

  // v1.1 native bridge: chat is advertised natively; skillbar/social/metrics stay Electron-side extras.
  const BRIDGE_CAPS: BridgeCapability[] = demoCapsNative
    ? ['state', 'character-select', 'build', 'party', 'inventory', 'entities', 'target', 'chat', 'events', 'actions']
    : ['state', 'character-select', 'build', 'party', 'inventory', 'entities', 'target', 'skillbar', 'events', 'chat', 'social', 'metrics', 'actions'];
  const BRIDGE_PORT = 5181;
  const BRIDGE_PID = 18432;
  const BRIDGE_STARTED_AT = iso(now0 - (2 * 3600 + 14 * 60 + 8) * 1000);
  const BRIDGE_URL = `http://127.0.0.1:${BRIDGE_PORT}`;
  let bridgeAllowed = config.api.mode === 'bridge' && config.api.bridge.enabled;
  let bridgeConnected = bridgeAllowed && !demoBridgeOff;
  let bridgeConnectTimer: number | null = null;
  let bridgeTick = 0;
  let bridgeActionStep = 0;
  let bridgeVarietyStep = 0;
  let bridgeTargetId: number | null = 6;

  function makeBridgeStatus(): BridgeStatus {
    const ts = Date.now();
    if (!bridgeConnected) {
      return {
        state: 'unavailable',
        baseUrl: null,
        port: null,
        pid: null,
        protocol: null,
        bridgeVersion: null,
        gwcaVersion: null,
        capabilities: [],
        lastCheckedAt: iso(ts),
        error: null,
      };
    }
    return {
      state: 'connected',
      baseUrl: BRIDGE_URL,
      port: BRIDGE_PORT,
      pid: BRIDGE_PID,
      protocol: 1,
      bridgeVersion: '1.0.0',
      gwcaVersion: '4.13.1',
      capabilities: [...BRIDGE_CAPS],
      lastCheckedAt: iso(ts),
      error: null,
    };
  }

  function makeBridgeHealth(): BridgeHealth {
    return {
      processId: BRIDGE_PID,
      protocol: 1,
      bridgeVersion: '1.0.0',
      gwcaVersion: '4.13.1',
      capabilities: [...BRIDGE_CAPS],
      startedAt: BRIDGE_STARTED_AT,
    };
  }

  interface EntitySeed {
    id: number;
    type: BridgeEntityType;
    name: string | null;
    primary: number | null;
    secondary: number | null;
    level: number | null;
    maxHp: number | null;
    hpFrac: number | null;
    dist: number;
    angle: number;
    alive: boolean;
    effects: { skillId: number; remainingMs: number | null }[];
  }

  const ENTITY_SEEDS: EntitySeed[] = [
    { id: 2, type: 'ally', name: 'Koss Ironfist', primary: 1, secondary: 10, level: 20, maxHp: 640, hpFrac: 0.96, dist: 84, angle: -0.6, alive: true, effects: [{ skillId: 348, remainingMs: 3200 }] },
    { id: 3, type: 'ally', name: 'Dunkoro Sage', primary: 3, secondary: 5, level: 20, maxHp: 520, hpFrac: 0.9, dist: 128, angle: 0.4, alive: true, effects: [{ skillId: 1399, remainingMs: 5400 }] },
    { id: 4, type: 'ally', name: 'Tahlkora Light', primary: 3, secondary: 6, level: 20, maxHp: 540, hpFrac: 0.92, dist: 176, angle: -1.2, alive: true, effects: [{ skillId: 290, remainingMs: null }] },
    { id: 5, type: 'ally', name: 'Melonni Rush', primary: 10, secondary: 1, level: 20, maxHp: 640, hpFrac: 0.82, dist: 214, angle: 1.1, alive: true, effects: [{ skillId: 1399, remainingMs: 5100 }] },
    { id: 6, type: 'enemy', name: 'Kournan Taskmaster', primary: 9, secondary: 1, level: 22, maxHp: 900, hpFrac: 0.82, dist: 336, angle: -0.35, alive: true, effects: [{ skillId: 190, remainingMs: 6400 }, { skillId: 189, remainingMs: null }] },
    { id: 7, type: 'enemy', name: 'Kournan Bowman', primary: 2, secondary: 10, level: 20, maxHp: 600, hpFrac: 0.86, dist: 472, angle: 0.7, alive: true, effects: [{ skillId: 190, remainingMs: 2900 }] },
    { id: 8, type: 'enemy', name: 'Kournan Guard', primary: 1, secondary: 9, level: 21, maxHp: 660, hpFrac: 0.9, dist: 534, angle: -0.8, alive: true, effects: [{ skillId: 191, remainingMs: null }] },
    { id: 9, type: 'enemy', name: 'Kournan Guard', primary: 1, secondary: 9, level: 21, maxHp: 660, hpFrac: 0, dist: 592, angle: 1.5, alive: false, effects: [] },
    { id: 10, type: 'item', name: 'Glob of Ectoplasm', primary: null, secondary: null, level: null, maxHp: null, hpFrac: null, dist: 648, angle: 0.15, alive: true, effects: [] },
    { id: 11, type: 'npc', name: 'Dorfältester Nahlah', primary: null, secondary: null, level: 12, maxHp: null, hpFrac: null, dist: 742, angle: -1.45, alive: true, effects: [] },
    { id: 12, type: 'npc', name: 'Händler Rasheed', primary: null, secondary: null, level: 15, maxHp: null, hpFrac: null, dist: 964, angle: 1.05, alive: true, effects: [] },
    { id: 13, type: 'item', name: 'Runensplitter', primary: null, secondary: null, level: null, maxHp: null, hpFrac: null, dist: 1042, angle: -0.05, alive: true, effects: [] },
    { id: 14, type: 'player', name: 'Sylva Dawnblade', primary: 2, secondary: 6, level: 20, maxHp: 560, hpFrac: 1, dist: 1180, angle: 2.3, alive: true, effects: [] },
    // Unnamed entity: bridges may report null names (hookless / unreadable memory) → placeholder "(Name nicht lesbar)".
    { id: 15, type: 'enemy', name: null, primary: null, secondary: null, level: 18, maxHp: 480, hpFrac: 0.74, dist: 410, angle: 2.7, alive: true, effects: [] },
  ];

  function makeBridgeEntities(tickN: number, player: LiveCharacterState | null): BridgeEntities {
    const px = player?.posX ?? 12480;
    const py = player?.posY ?? -6840;
    const range = Math.min(5000, Math.max(200, Math.round(Number(config.api.bridge.entityRange) || 1500)));
    const maxEntities = Math.min(500, Math.max(10, Math.round(Number(config.api.bridge.maxEntities) || 200)));
    const inRange: BridgeEntity[] = [];
    for (let i = 0; i < ENTITY_SEEDS.length; i++) {
      const seed = ENTITY_SEEDS[i];
      const dist = Math.max(12, Math.round(seed.dist + Math.sin(tickN / 7 + i * 1.3) * 5));
      if (dist > range) continue;
      const x = Math.round(px + Math.cos(seed.angle) * dist);
      const y = Math.round(py + Math.sin(seed.angle) * dist);
      let hp: number | null = null;
      if (seed.maxHp !== null) {
        if (!seed.alive) hp = 0;
        else if (seed.type === 'ally' || seed.type === 'player') hp = Math.round(seed.maxHp * (seed.hpFrac ?? 1));
        else {
          const frac = Math.max(0.12, Math.min(1, (seed.hpFrac ?? 1) + Math.sin(tickN / 5 + i) * 0.03));
          hp = Math.round(seed.maxHp * frac);
        }
      }
      const effects = seed.effects.map((fx) => ({
        skillId: fx.skillId,
        remainingMs: fx.remainingMs === null ? null : Math.max(400, Math.round(fx.remainingMs + Math.sin(tickN / 6 + fx.skillId) * 900)),
      }));
      inRange.push({
        id: seed.id,
        type: seed.type,
        name: seed.name,
        primary: seed.primary,
        secondary: seed.secondary,
        level: seed.level,
        hp,
        maxHp: seed.maxHp,
        x,
        y,
        distance: dist,
        alive: seed.alive,
        effects,
      });
    }
    inRange.sort((a, b) => a.distance - b.distance || a.id - b.id);
    return {
      targetId: bridgeTargetId,
      entities: inRange.slice(0, maxEntities),
      totalCount: inRange.length,
      range,
      updatedAt: iso(Date.now()),
    };
  }

  const BRIDGE_SKILL_IDS = [884, 1379, 845, 184, 192, 189, 190, 2];
  const BRIDGE_RECHARGE_MS: (number | null)[] = BRIDGE_SKILL_IDS.map((id) => {
    const s = catalog.skills.find((x) => x.id === id);
    return s && s.recharge ? s.recharge * 1000 : null;
  });
  let bridgeCooldowns: (number | null)[] = [600, 5200, 11800, 22400, 43800, null, 9100, null];

  function makeBridgeSkillbar(): BridgeSkillbar {
    return {
      slots: BRIDGE_SKILL_IDS.map((skillId, i) => ({
        slot: i + 1,
        skillId,
        rechargeRemainingMs: bridgeCooldowns[i] === null ? null : Math.max(0, Math.round(bridgeCooldowns[i] as number)),
      })),
      updatedAt: iso(Date.now()),
    };
  }

  let bridgeEvents: BridgeEvent[] = [];
  let bridgeChat: BridgeChatMessage[] = [];
  let bridgeEventSeq = 0;
  let bridgeChatSeq = 0;

  function seedBridgeEvent(type: BridgeEventType, data: BridgeEvent['data'], secondsAgo: number): void {
    bridgeEventSeq += 1;
    bridgeEvents.push({ seq: bridgeEventSeq, type, timestampMs: now0 - Math.round(secondsAgo * 1000), data });
  }

  function pushBridgeEvent(type: BridgeEventType, data: BridgeEvent['data'] = {}, ts = Date.now()): BridgeEvent {
    bridgeEventSeq += 1;
    const ev: BridgeEvent = { seq: bridgeEventSeq, type, timestampMs: ts, data };
    bridgeEvents = [...bridgeEvents, ev].slice(-200);
    emit('bridge:event', ev);
    return ev;
  }

  function seedBridgeChat(channel: string, sender: string, message: string, secondsAgo: number): void {
    bridgeChatSeq += 1;
    bridgeChat.push({ seq: bridgeChatSeq, channel, sender, message, timestampMs: now0 - Math.round(secondsAgo * 1000) });
  }

  function pushBridgeChat(channel: string, sender: string, message: string, ts = Date.now()): BridgeChatMessage {
    bridgeChatSeq += 1;
    const msg: BridgeChatMessage = { seq: bridgeChatSeq, channel, sender, message, timestampMs: ts };
    bridgeChat = [...bridgeChat, msg].slice(-200);
    emit('bridge:chat', msg);
    return msg;
  }

  // Initial rings (ascending by seq/timestamp; the UI shows newest first).
  seedBridgeEvent('level_up', { level: 20 }, 780);
  seedBridgeEvent('map_change', { mapId: 439 }, 560);
  seedBridgeEvent('instance_start', { mapId: 439 }, 558);
  seedBridgeEvent('player_died', {}, 410);
  seedBridgeEvent('player_respawned', {}, 402);
  seedBridgeEvent('dialogue', { dialogId: 3 }, 330);
  seedBridgeEvent('target_changed', { targetId: 6 }, 250);
  seedBridgeEvent('skill_used', { skillId: 190, targetId: 6 }, 188);
  seedBridgeEvent('loot', { itemId: 22279, name: 'Glob of Ectoplasm' }, 142);
  seedBridgeEvent('chat_message', { channel: 'guild', sender: 'Aylin Morgenrot', message: 'Viel Glück da draußen!' }, 96);
  seedBridgeEvent('skill_used', { skillId: 884, targetId: 6 }, 52);
  seedBridgeEvent('target_changed', { targetId: 6 }, 28);
  seedBridgeEvent('skill_used', { skillId: 1379, targetId: 6 }, 9);

  seedBridgeChat('system', 'System', 'Ihr habt 420 Gold und 1 Fertigkeitspunkt erhalten.', 700);
  seedBridgeChat('local', 'Dunkoro Sage', 'Passt auf die Bogenschützen auf den Klippen auf.', 560);
  seedBridgeChat('alliance', 'Bruder Cedric', 'Gruppen für die Fissure suchen noch einen Heiler.', 480);
  seedBridgeChat('guild', 'Aylin Morgenrot', 'Wer ist heute Abend für die Unterwelt zu haben?', 390);
  seedBridgeChat('trade', 'Trademaster Ryn', 'WTB 10 Ectos 5.4k each – paying fast!', 300);
  seedBridgeChat('team', 'Tahlkora Light', 'Ich halte die Schutzzauber bereit.', 220);
  seedBridgeChat('all', 'Nalia Sunspear', 'Suche noch zwei für die Mission in Kourna.', 165);
  seedBridgeChat('local', 'Koss Ironfist', 'Da vorn – kournanische Wachen!', 120);
  seedBridgeChat('whisper', 'Sylva Dawnblade', 'Treffen wir uns nachher in Kamadan?', 84);
  seedBridgeChat('guild', 'Mira Sternenlied', 'Bin gleich zurück – erst noch diese Patrouille.', 58);
  seedBridgeChat('emote', 'Koss Ironfist', '*schwingt seine Axt*', 34);
  seedBridgeChat('team', 'Melonni Rush', 'Ich halte den Taskmaster in Schach.', 11);

  const bridgeChatPool: [string, string, string][] = [
    ['local', 'Koss Ironfist', 'Der Taskmaster zieht sich zurück!'],
    ['team', 'Tahlkora Light', 'Energie ist gleich wieder da.'],
    ['guild', 'Aylin Morgenrot', 'Starke Runde – Glückwunsch!'],
    ['trade', 'Sylva Dawnblade', 'WTS Chaos Axe q9 15^50, 15k OBO'],
    ['local', 'Dunkoro Sage', 'Zielwechsel – konzentriert das Feuer!'],
    ['alliance', 'Bruder Cedric', 'Fissure-Gruppe hat noch einen Platz frei.'],
    ['whisper', 'Sylva Dawnblade', 'Bin in fünf Minuten in Kamadan.'],
    ['all', 'Nalia Sunspear', 'WTB Elite-Tome Feuer 2k'],
    ['team', 'Koss Ironfist', 'Der lag ja sofort!'],
    ['emote', 'Koss Ironfist', '*lacht*'],
    ['local', 'Tahlkora Light', 'Passt auf, gleich kommt Verstärkung.'],
    ['guild', 'Bruder Cedric', 'Wer kommt mit zur Unterwelt?'],
  ];
  let bridgeChatPoolIndex = 0;

  const bridgeSocialRef: BridgeSocial = {
    guild: { name: 'Die Sternenwacht', tag: '[LUX]' },
    members: [
      { name: 'Mira Sternenlied', rank: 1, online: true },
      { name: 'Aylin Morgenrot', rank: 2, online: true },
      { name: 'Bruder Cedric', rank: 3, online: true },
      { name: 'Sylva Dawnblade', rank: 4, online: true },
      { name: 'Joran Firn', rank: 4, online: true },
      { name: 'Nalia Sunspear', rank: 4, online: false },
      { name: 'Elara Windruf', rank: 5, online: false },
      { name: 'Taro Eisenhand', rank: 5, online: false },
      { name: 'Fen Nebelsohn', rank: 5, online: false },
    ],
    friends: [
      { name: 'Sylva Dawnblade', online: true },
      { name: 'Nalia Sunspear', online: true },
      { name: 'Acolyte Jin', online: true },
      { name: 'Trademaster Ryn', online: false },
      { name: 'Gwen Everwatch', online: false },
      { name: 'Vekk Sparkwire', online: false },
    ],
    updatedAt: iso(now0),
  };

  let bridgePing = 46;
  let bridgeHz = 60;
  let bridgeSocialUpdatedAt = now0;

  function makeBridgeMetrics(): BridgeMetrics {
    return {
      pingMs: Math.round(bridgePing * 10) / 10,
      gameThreadHz: Math.round(bridgeHz * 10) / 10,
      uptimeSeconds: Math.max(0, Math.round((Date.now() - new Date(BRIDGE_STARTED_AT).getTime()) / 1000)),
      updatedAt: iso(Date.now()),
    };
  }

  // Named inventory items (v1.1): shown as a compact list beneath the inventory summary (14 entries → "Alle anzeigen").
  const DEMO_INVENTORY_ITEMS: BridgeInventoryItem[] = [
    { name: 'Glob of Ectoplasm', quantity: 12 },
    { name: 'Obsidian Shard', quantity: 48 },
    { name: 'Monstrous Claw', quantity: 5 },
    { name: 'Vial of Dye [Black]', quantity: 2 },
    { name: 'Rune of Minor Vigor', quantity: 1 },
    { name: 'Bolt of Damask', quantity: 20 },
    { name: 'Feather', quantity: 120 },
    { name: 'Plant Fiber', quantity: 60 },
    { name: 'Leather Square', quantity: 34 },
    { name: 'Spiritwood Plank', quantity: 8 },
    { name: 'Deldrimor Steel Ingot', quantity: 4 },
    { name: 'Amber Chunk', quantity: 3 },
    { name: 'Elite Tome of Fire Magic', quantity: 1 },
    { name: 'Zaishen Key', quantity: 6 },
    // Slot with an unreadable name: exercises the localized "(Name nicht lesbar)" placeholder.
    { name: null, quantity: 3 },
  ];

  let bridgeRef: BridgeSnapshot | null = null;

  function makeBridgeSnapshot(): BridgeSnapshot {
    const status = makeBridgeStatus();
    if (!bridgeConnected) return createEmptyBridgeSnapshot(status);
    const core = makeLiveCore(bridgeTick);
    if (Date.now() - bridgeSocialUpdatedAt > 5000) bridgeSocialUpdatedAt = Date.now();
    return {
      status,
      health: makeBridgeHealth(),
      ...core,
      inventoryItems: demoInventoryOff || !core.inventory ? null : DEMO_INVENTORY_ITEMS.map((it) => ({ ...it })),
      entities: makeBridgeEntities(bridgeTick, core.playerState),
      skillbar: makeBridgeSkillbar(),
      events: bridgeEvents.slice(),
      chat: bridgeChat.slice(),
      social: { ...bridgeSocialRef, members: bridgeSocialRef.members.map((m) => ({ ...m })), friends: bridgeSocialRef.friends.map((f) => ({ ...f })), updatedAt: iso(bridgeSocialUpdatedAt) },
      metrics: makeBridgeMetrics(),
      updatedAt: iso(Date.now()),
    };
  }

  function emitBridgeStatus(status: BridgeStatus = makeBridgeStatus()): void {
    emit('bridge:status', status);
  }

  function emitBridgeSnapshot(): BridgeSnapshot {
    bridgeRef = makeBridgeSnapshot();
    emit('bridge:snapshot', bridgeRef);
    return bridgeRef;
  }

  /** Reacts to `config.api` changes: disables/enables the bridge simulation like the real service. */
  function syncDemoApiMode(): void {
    const mode = config.api.mode;
    const wantBridge = mode === 'bridge' && config.api.bridge.enabled;

    const bridgeNeedsReconnect = wantBridge && !bridgeConnected && bridgeConnectTimer === null && !demoBridgeOff;
    if (wantBridge !== bridgeAllowed || bridgeNeedsReconnect) {
      bridgeAllowed = wantBridge;
      if (!wantBridge) {
        if (bridgeConnectTimer !== null) {
          window.clearTimeout(bridgeConnectTimer);
          bridgeConnectTimer = null;
        }
        if (bridgeConnected) {
          bridgeConnected = false;
          emitBridgeStatus();
          emitBridgeSnapshot();
        }
      } else if (!bridgeConnected) {
        // Simulate a short discovery + connect so mode switches feel real in the preview.
        emitBridgeStatus({ ...makeBridgeStatus(), state: 'scanning' });
        bridgeConnectTimer = window.setTimeout(() => {
          bridgeConnectTimer = null;
          if (!bridgeAllowed) return;
          bridgeConnected = true;
          bridgeTick++;
          emitBridgeStatus();
          emitBridgeSnapshot();
        }, 750);
      } else {
        emitBridgeStatus();
      }
    }
  }

  bridgeRef = makeBridgeSnapshot();

  /** Switches the simulated character in the bridge snapshot after a launcher-based restart. */
  function applyDemoCharacter(name: string): void {
    const known = [charMira, charKael, charAldric].find((c) => c.name === name);
    currentChar = known ?? { ...currentChar, uuid: `char-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, name };
    liveCoreRef = null;
    bridgeTick++;
    if (bridgeConnected) emitBridgeSnapshot();
  }

  // ───────────────────────────── Notifications, logs, checks ─────────────────────────────
  let notifications: AppNotification[] = [
    {
      id: 'n-demo-1',
      kind: 'trade',
      title: 'Ecto gesucht · Kamadan',
      body: 'Trademaster Ryn: WTB 20 ectos 5.5k each – paying fast, whisper me!',
      createdAt: iso(now0 - 1000 * 60 * 4),
      read: false,
      view: 'trade',
    },
    {
      id: 'n-demo-2',
      kind: 'event',
      title: 'Wintersday läuft',
      body: 'Das Winterfest ist aktiv – festliche Belohnungen warten bis zum 31. Dezember.',
      createdAt: iso(now0 - 1000 * 60 * 60 * 2),
      read: false,
      view: 'events',
    },
    {
      id: 'n-demo-3',
      kind: 'game',
      title: 'Spiel aktualisiert',
      body: 'Gw.dat wurde aktualisiert (3,8 GB). Dein Loadout bleibt unverändert.',
      createdAt: iso(now0 - 1000 * 60 * 60 * 26),
      read: true,
      view: 'game',
    },
    {
      id: 'n-demo-4',
      kind: 'info',
      title: 'Backup empfohlen',
      body: 'Sichere Konfiguration und Builds regelmäßig über Einstellungen → Daten & Sicherung.',
      createdAt: iso(now0 - 1000 * 60 * 60 * 24 * 2),
      read: true,
      view: 'settings',
    },
  ];

  let autostart = false;
  let logCounter = 0;

  function makeLogs(): string[] {
    const lines: string[] = [];
    const t0 = Date.now() - 1000 * 60 * 18;
    const push = (offsetSec: number, level: string, area: string, msg: string) => {
      const ts = new Date(t0 + offsetSec * 1000).toISOString();
      lines.push(`${ts} ${level.padEnd(5)} [${area}] ${msg}`);
    };
    push(0, 'INFO', 'app', 'GW Reforged Tool 1.0.0 starting (demo preview bridge)');
    push(1, 'INFO', 'config', 'Configuration loaded (version 1)');
    push(1, 'INFO', 'secrets', 'Secret store ready (encryption available)');
    push(2, 'INFO', 'mods', 'Mods state loaded: 3 tools installed, 2 TPF mods enabled, needsApply=true');
    push(2, 'INFO', 'builds', 'Builds loaded: 3 records');
    push(3, 'INFO', 'game', 'Install detected via steam: E:\\Guild Wars Reforged\\Gw.exe');
    push(3, 'INFO', 'events', 'Events computed: 14 definitions, Wintersday active');
    push(4, 'INFO', 'trade', 'Trade history loaded: 264 messages');
    push(4, 'INFO', 'quotes', 'Trader quote cache loaded: 41 entries');
    push(5, 'INFO', 'bridge', `ReforgedBridge discovered at ${BRIDGE_URL}`);
    push(6, 'INFO', 'bridge', 'Health OK: Game, MemoryReader, HttpApi, MainPlayer connected');
    push(7, 'INFO', 'trade', 'Kamadan WebSocket connected');
    push(7, 'INFO', 'trade', 'Ascalon WebSocket connected');
    push(9, 'INFO', 'trade', 'Alert "Ecto gesucht" matched a message from Trademaster Ryn');
    push(12, 'INFO', 'bridge', 'Character synced: Mira Sternenlied (Level 20, Elementalist/Monk)');
    push(14, 'DEBUG', 'bridge', 'Poll cycle 7 completed in 38 ms');
    push(15, 'INFO', 'trade', 'Alert "Chaos-Axt" matched a message from Sylva Dawnblade');
    push(16, 'DEBUG', 'bridge', 'Instance info refreshed: map 439, Kourna (Explorable)');
    push(18, 'INFO', 'quotes', 'Trader quotes refreshed from kamadan.gwtoolbox.com (41 entries)');
    return lines;
  }
  let logs = makeLogs();

  function makeDiagnostics(): DiagnosticsReport {
    const ts = Date.now();
    const checks: DiagnosticCheck[] = [
      { id: 'game-install', ok: true, detail: `Guild Wars Reforged gefunden (${GAME_EXE})` },
      { id: 'game-executable', ok: true, detail: 'Gw.exe ist lesbar und ausführbar' },
      { id: 'encryption', ok: true, detail: 'safeStorage-Verschlüsselung verfügbar (DPAPI)' },
      {
        id: 'trade-kamadan',
        ok: tradeStatus.channels.kamadan.state === 'connected',
        detail: `Kamadan: ${tradeStatus.channels.kamadan.state}`,
      },
      {
        id: 'trade-ascalon',
        ok: tradeStatus.channels.ascalon.state === 'connected',
        detail: `Ascalon: ${tradeStatus.channels.ascalon.state}`,
      },
      { id: 'refbridge',
        ok: bridgeConnected,
        detail: bridgeConnected ? `Verbunden mit ${BRIDGE_URL} · ${BRIDGE_CAPS.length} Fähigkeiten` : bridgeAllowed ? 'Nicht erkannt' : 'Deaktiviert',
      },
      {
        id: 'mods-state',
        ok: !needsApply && buildModsState().conflicts.every((c) => c.severity !== 'error'),
        detail: needsApply ? 'Loadout-Änderungen warten auf Anwendung' : 'Loadout ist angewendet',
      },
      { id: 'config-writable', ok: true, detail: `${paths.config} ist beschreibbar` },
      { id: 'autostart', ok: autostart, detail: autostart ? 'Autostart aktiv' : 'Autostart deaktiviert' },
    ];
    return { generatedAt: iso(ts), checks, paths };
  }

  // ───────────────────────────── Wiki ─────────────────────────────
  const wikiCorpus: WikiResult[] = [
    {
      title: 'Wintersday',
      snippet:
        'Wintersday is a special seasonal event that takes place in December and January. Players can participate in snowball fights, deliver presents and collect festive rewards in Kamadan and Lion’s Arch.',
      url: 'https://wiki.guildwars.com/wiki/Wintersday',
    },
    {
      title: 'Wintersday 2026',
      snippet:
        'The 2026 Wintersday celebration runs from 19 December 2026 to 31 December 2026 (19:00 UTC), followed by the January finale. Visit the festival coordinators for quests and hats.',
      url: 'https://wiki.guildwars.com/wiki/Wintersday',
    },
    {
      title: 'Searing Flames',
      snippet:
        'Searing Flames is an elite Elementalist Fire Magic skill. Target foe and all nearby foes are struck for fire damage; foes already burning are knocked down.',
      url: 'https://wiki.guildwars.com/wiki/Searing_Flames',
    },
    {
      title: 'Chaos Axe',
      snippet:
        'The Chaos Axe is a rare axe with a distinctive double-bladed appearance. It is a popular trading item in Kamadan and can drop with various inscriptions.',
      url: 'https://wiki.guildwars.com/wiki/Chaos_Axe',
    },
    {
      title: 'Kamadan, Jewel of Istan',
      snippet:
        'Kamadan is the capital of Istan and the primary trading hub of Guild Wars. Players gather in the international districts to trade items and form parties.',
      url: 'https://wiki.guildwars.com/wiki/Kamadan',
    },
    {
      title: 'Dervish',
      snippet:
        'The Dervish is a melee profession introduced in Nightfall. Dervishes wield scythes, channel the power of the gods through Mysticism and excel at hitting multiple foes.',
      url: 'https://wiki.guildwars.com/wiki/Dervish',
    },
    {
      title: 'Hard mode',
      snippet:
        'Hard mode is a difficulty setting available after completing a campaign. Enemies have more health, deal more damage and use improved AI; rewards include extra experience and loot.',
      url: 'https://wiki.guildwars.com/wiki/Hard_mode',
    },
    {
      title: 'Elite skill',
      snippet:
        'Elite skills are powerful skills that can only be captured from elite monsters or learned from elite skill tomes. A build may normally equip only one elite skill per profession set.',
      url: 'https://wiki.guildwars.com/wiki/Elite_skill',
    },
    {
      title: 'Glob of Ectoplasm',
      snippet:
        'Globs of Ectoplasm are rare crafting materials dropped by creatures in the Underworld and other high-level areas. They are widely used as currency in player trading.',
      url: 'https://wiki.guildwars.com/wiki/Glob_of_Ectoplasm',
    },
    {
      title: 'Guild Wars Reforged',
      snippet:
        'Guild Wars Reforged is a remaster of the original Guild Wars campaign experience, featuring updated rendering, modern display support and quality-of-life improvements.',
      url: 'https://wiki.guildwars.com/wiki/Guild_Wars',
    },
    {
      title: 'GWToolbox++',
      snippet:
        'GWToolbox++ is an open-source companion overlay for Guild Wars offering quest tracking, travel tools, timers, build management and trading helpers.',
      url: 'https://wiki.guildwars.com/wiki/GWToolbox%2B%2B',
    },
  ];

  function wikiSearch(query: string): WikiResult[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const terms = q.split(/\s+/);
    const scored = wikiCorpus
      .map((r) => {
        const hay = `${r.title} ${r.snippet}`.toLowerCase();
        let score = 0;
        for (const term of terms) {
          if (r.title.toLowerCase().includes(term)) score += 5;
          if (hay.includes(term)) score += 2;
        }
        return { r, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.r);
    if (scored.length) return scored.slice(0, 8);
    const pretty = query.trim().replace(/^\w/, (c) => c.toUpperCase());
    return [
      {
        title: pretty,
        snippet: `No exact match in the demo knowledge base for „${query.trim()}“. In the real app this search runs live against wiki.guildwars.com.`,
        url: `https://wiki.guildwars.com/index.php?search=${encodeURIComponent(query.trim())}`,
      },
      {
        title: `${pretty} (Guild Wars Wiki search)`,
        snippet: 'Open the full wiki search results in your browser to explore related articles, builds and item pages.',
        url: `https://wiki.guildwars.com/index.php?search=${encodeURIComponent(query.trim())}&fulltext=1`,
      },
    ];
  }

  // ───────────────────────────── Game helpers ─────────────────────────────
  const KNOWN_FLAGS = new Set([
    '-clientport', '-port', '-windowed', '-fullscreen', '-nosound', '-dx8', '-dx9', '-noshaders', '-fps', '-bpp',
    '-screen', '-geom', '-repair', '-image', '-update', '-email', '-password', '-character', '-verbose', '-verify',
    '-uninstall', '-mute', '-nojoystick', '-nosplash', '-lua',
  ]);
  const VALUE_FLAGS = new Set(['-clientport', '-port', '-fps', '-bpp', '-screen', '-geom', '-email', '-password', '-character']);
  const MANAGED_FLAGS = new Set(['-email', '-password', '-character']);

  function validateArgs(args: string): ArgsValidation {
    const warnings: { token: string; message: string }[] = [];
    const tokens: string[] = [];
    let cur = '';
    let inQuote = false;
    let quoteClosed = true;
    for (let i = 0; i < args.length; i++) {
      const ch = args[i];
      if (inQuote) {
        if (ch === '\\' && args[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') {
          inQuote = false;
        } else {
          cur += ch;
        }
      } else if (ch === '"') {
        inQuote = true;
        quoteClosed = false;
      } else if (/\s/.test(ch)) {
        if (cur) {
          tokens.push(cur);
          cur = '';
        }
      } else {
        cur += ch;
      }
    }
    if (inQuote) {
      return { ok: false, warnings: [{ token: '"', message: 'Unterminated quote in arguments' }], normalized: args.trim() };
    }
    void quoteClosed;
    if (cur) tokens.push(cur);
    let expectValue = false;
    for (const tok of tokens) {
      if (expectValue) {
        expectValue = false;
        if (!tok.startsWith('-')) continue;
      }
      if (tok.startsWith('-')) {
        const flag = tok.toLowerCase();
        if (MANAGED_FLAGS.has(flag)) {
          warnings.push({ token: tok, message: 'is managed by the tool; enable auto-login or set the character in the launcher instead' });
        } else if (!KNOWN_FLAGS.has(flag)) {
          warnings.push({ token: tok, message: 'unknown argument (passed through)' });
        }
        if (VALUE_FLAGS.has(flag)) expectValue = true;
      } else {
        warnings.push({ token: tok, message: 'unexpected value without a preceding argument' });
      }
    }
    if (expectValue) {
      warnings.push({ token: tokens[tokens.length - 1] ?? '', message: 'missing value for argument' });
    }
    const normalized = tokens.map((t) => (/\s/.test(t) ? `"${t.replace(/"/g, '\\"')}"` : t)).join(' ');
    return { ok: true, warnings, normalized };
  }

  function emitSessions(): void {
    /* sessions are returned via game:sessions; no dedicated event */
  }

  // ───────────────────────────── Timers (simulated live events) ─────────────────────────────
  window.setInterval(() => {
    const ts = Date.now();
    logCounter++;
    if (logCounter % 3 === 0) {
      logs = [...logs.slice(-180), `${iso(ts)} DEBUG [bridge] Poll cycle completed in ${30 + (logCounter % 12)} ms`];
    }
    if (logCounter % 7 === 0) {
      logs = [...logs.slice(-180), `${iso(ts)} INFO  [trade] Message received on kamadan (demo simulation)`];
    }
  }, 1000);

  window.setInterval(() => {
    simulateIncoming();
  }, 9000);

  // ReforgedBridge simulated tick: cooldowns, skills, target rotation, metrics jitter, snapshot emission.
  window.setInterval(() => {
    if (!bridgeConnected) return;
    bridgeTick++;
    bridgeCooldowns = bridgeCooldowns.map((ms) => (ms === null ? null : ms <= 0 ? null : Math.max(0, ms - 500)));

    // Trigger a ready skill every ~3.5 s → cooldown + skill_used event.
    if (bridgeTick % 7 === 0) {
      const cycle = [0, 1, 0, 5, 0, 2, 0, 6, 1, 0, 3, 5, 0, 2, 6, 0, 7, 1, 0, 4];
      const slotIdx = cycle[bridgeActionStep % cycle.length];
      bridgeActionStep++;
      if (bridgeCooldowns[slotIdx] === null && BRIDGE_RECHARGE_MS[slotIdx] !== null) {
        bridgeCooldowns[slotIdx] = BRIDGE_RECHARGE_MS[slotIdx] as number;
        pushBridgeEvent('skill_used', { skillId: BRIDGE_SKILL_IDS[slotIdx], targetId: bridgeTargetId });
      }
    }

    // Rotate the target every ~13 s → target_changed event + highlighted row moves.
    if (bridgeTick % 26 === 0) {
      bridgeTargetId = bridgeTargetId === 6 ? 7 : 6;
      pushBridgeEvent('target_changed', { targetId: bridgeTargetId });
    }

    // Metrics jitter (mean-reverting).
    bridgePing = Math.max(28, Math.min(86, bridgePing + (Math.random() - 0.5) * 7 + (48 - bridgePing) * 0.12));
    bridgeHz = Math.max(59.3, Math.min(60.6, bridgeHz + (Math.random() - 0.5) * 0.25 + (60 - bridgeHz) * 0.2));

    // Emit snapshots at the configured poll cadence (default 1000 ms → every second tick).
    const everyTicks = Math.max(1, Math.round(Math.min(5000, Math.max(500, config.api.bridge.pollIntervalMs)) / 500));
    if (bridgeTick % everyTicks === 0) emitBridgeSnapshot();
  }, 500);

  window.setInterval(() => {
    if (!bridgeConnected) return;
    const [channel, sender, message] = bridgeChatPool[bridgeChatPoolIndex % bridgeChatPool.length];
    bridgeChatPoolIndex++;
    const msg = pushBridgeChat(channel, sender, message);
    // Roughly every third chat line also shows up in the event feed.
    if (bridgeChatPoolIndex % 3 === 0) pushBridgeEvent('chat_message', { channel, sender, message }, msg.timestampMs);
  }, 8500);

  window.setInterval(() => {
    if (!bridgeConnected) return;
    const variety: [BridgeEventType, BridgeEvent['data']][] = [
      ['loot', { itemId: 22279, name: 'Glob of Ectoplasm' }],
      ['dialogue', { dialogId: 7 }],
      ['loot', { itemId: 948, name: 'Monstrous Fang' }],
      ['dialogue', { dialogId: 12 }],
      ['loot', { itemId: 1245, name: 'Vial of Dye [Black]' }],
    ];
    const [type, data] = variety[bridgeVarietyStep % variety.length];
    bridgeVarietyStep++;
    pushBridgeEvent(type, data);
  }, 6500);

  window.setInterval(() => {
    const ts = Date.now();
    quotes = {
      ...buildQuotes(ts),
      entries: quotes.entries.map((e) => {
        if (e.buy === null && e.sell === null) return e;
        const jitter = 1 + (Math.random() - 0.5) * 0.012;
        return {
          ...e,
          buy: e.buy === null ? null : Math.max(1, Math.round((e.buy * jitter) / 5) * 5),
          sell: e.sell === null ? null : Math.max(1, Math.round((e.sell * jitter) / 5) * 5),
          updatedAt: ts,
        };
      }),
    };
    emit('trade:quotes', quotes);
    quotesTick++;
    if (quotesTick % 2 === 0) emitDemoQuoteAlert();
  }, 25000);

  // ───────────────────────────── GWToolbox plugins (demo data) ─────────────────────────────
  let demoGwtoolboxPlugins: GWToolboxPluginInfo[] = [
    { fileName: 'QuestTracker.dll', sizeBytes: 96256, modifiedAt: iso(now0 - 86_400_000 * 5), enabled: true, hasConfig: false },
    { fileName: 'Timer.dll', sizeBytes: 65536, modifiedAt: iso(now0 - 86_400_000 * 6), enabled: false, hasConfig: false },
    { fileName: 'Travel.dll', sizeBytes: 148480, modifiedAt: iso(now0 - 86_400_000 * 2), enabled: false, hasConfig: true },
    { fileName: 'WorldCompletion.dll', sizeBytes: 184320, modifiedAt: iso(now0 - 86_400_000 * 3), enabled: true, hasConfig: true },
  ];
  let demoGwtoolboxWc: WorldCompletionSettings = { optimizationQuality: 1, randomizedRestarts: 12, relaxationPasses: 8 };

  function demoGwtoolboxState(): GWToolboxPluginsState {
    const profileDir = `${USER_DATA}\\GWToolboxpp\\demo-host`;
    return {
      available: true,
      profileDir,
      pluginsDir: `${profileDir}\\plugins`,
      configPath: `${profileDir}\\configs\\default\\modules\\Plugins.json`,
      running: gameStatus.state === 'running',
      plugins: demoGwtoolboxPlugins.map((p) => ({ ...p })),
      worldCompletion: { ...demoGwtoolboxWc },
      error: null,
    };
  }

  // ───────────────────────────── System check (demo data) ─────────────────────────────
  function makeSystemCheckReport(): SystemCheckReport {
    const ts = Date.now();
    const bridgeState = bridgeConnected ? 'connected' : 'unavailable';
    const gwt = demoGwtoolboxState();
    const groups: SystemCheckGroup[] = [
      {
        id: 'app',
        title: 'App',
        checks: [
          { id: 'app-version', label: 'Version', status: 'ok', value: `${info.version} · Demo` },
          { id: 'app-platform', label: 'Plattform', status: 'ok', value: `${info.platform} · Electron ${info.electron}` },
        ],
      },
      {
        id: 'system',
        title: 'System',
        checks: [
          { id: 'os', label: 'Betriebssystem', status: 'ok', value: 'Windows 11 (Demo)' },
          { id: 'encryption', label: 'Verschlüsselung', status: secrets.encryptionAvailable ? 'ok' : 'warn', value: secrets.encryptionAvailable ? 'DPAPI verfügbar' : 'Nicht verfügbar' },
          { id: 'autostart', label: 'Autostart', status: autostart ? 'ok' : 'info', value: autostart ? 'Aktiv' : 'Deaktiviert' },
        ],
      },
      {
        id: 'storage',
        title: 'Storage',
        checks: [{ id: 'user-data', label: 'Datenordner', status: 'ok', value: USER_DATA, detail: 'Beschreibbar' }],
      },
      {
        id: 'game',
        title: 'Game',
        checks: [{ id: 'game-install', label: 'Installation', status: gameInstall.found ? 'ok' : 'error', value: gameInstall.executablePath ?? GAME_EXE }],
      },
      {
        id: 'mods',
        title: 'Mods',
        checks: [{ id: 'mods-loadout', label: 'Loadout', status: needsApply ? 'warn' : 'ok', value: needsApply ? 'Änderungen warten auf Anwendung' : 'Loadout ist angewendet' }],
      },
      {
        id: 'bridge',
        title: 'ReforgedBridge',
        checks: [
          {
            id: 'bridge-connection',
            label: 'Verbindung',
            status: bridgeState === 'connected' ? 'ok' : config.api.mode === 'off' || !config.api.bridge.enabled ? 'info' : 'warn',
            value: bridgeState === 'connected' ? BRIDGE_URL : 'Offline',
          },
        ],
      },
      {
        id: 'gwtoolbox',
        title: 'GWToolbox',
        checks: [
          { id: 'gwtoolbox-profile', label: 'Profil', status: gwt.available ? 'ok' : 'info', value: gwt.profileDir ?? '–' },
          { id: 'gwtoolbox-plugins', label: 'Plugins', status: 'ok', value: `${gwt.plugins.filter((p) => p.enabled).length} / ${gwt.plugins.length} aktiv` },
        ],
      },
      {
        id: 'trade',
        title: 'Trade',
        checks: [
          { id: 'trade-kamadan', label: 'Kamadan', status: tradeStatus.channels.kamadan.state === 'connected' ? 'ok' : 'warn', value: tradeStatus.channels.kamadan.state },
          { id: 'trade-ascalon', label: 'Ascalon', status: tradeStatus.channels.ascalon.state === 'connected' ? 'ok' : 'warn', value: tradeStatus.channels.ascalon.state },
        ],
      },
    ];
    return { generatedAt: iso(ts), groups };
  }

  let quotesTick = 0;

  /** Focus-HUD options mirror (demo): persisted fields of `config.window` shaped as HudOptionsState. */
  function demoHudState(): HudOptionsState {
    const raw = Number(config.window.hudOpacity);
    return {
      open: config.window.hudOpen === true,
      opacity: Math.round(Math.min(1, Math.max(0.3, Number.isFinite(raw) ? raw : 1)) * 100) / 100,
      clickThrough: config.window.hudClickThrough === true,
      bounds: config.window.hudBounds ?? null,
    };
  }

  /** Simulates a trader price-alert hit for the first enabled alert (demo only). */
  function emitDemoQuoteAlert(): void {
    const enabled = (config.trade.quoteAlerts ?? []).filter((a) => a.enabled);
    if (enabled.length === 0) return;
    const alert = enabled[0];
    const entry = quotes.entries.find((e) => e.key === alert.key);
    if (!entry) return;
    const price = entry.sell ?? entry.buy;
    if (price === null || price === undefined) return;
    const resolved: TradeQuoteAlert = { ...alert, name: alert.name || entry.name, actions: { ...alert.actions } };
    emit('trade:quoteAlert', { alert: resolved, entry: { ...entry }, price, at: iso(Date.now()) });
  }

  // ───────────────────────────── RPC implementation ─────────────────────────────
  async function handle(channel: string, req: any): Promise<unknown> {
    switch (channel) {
      case 'app:bootstrap': {
        await sleep(40);
        const payload: BootstrapPayload = {
          info,
          paths,
          config: deepMerge(config, {}),
          secrets: { ...secrets },
          gameStatus: { ...gameStatus },
          gameInstall: { ...gameInstall, warnings: [...gameInstall.warnings] },
          mods: buildModsState(),
          trade: tradeState(),
          bridge: bridgeRef ?? makeBridgeSnapshot(),
          updateStatus: copyUpdateStatus(),
          events: { events: computeEvents(new Date()), config: { ...config.events }, now: iso(Date.now()) },
          builds: { builds: builds.map((b) => ({ ...b })), catalog, maxPoints: 200 },
          notifications: notifications.map((n) => ({ ...n })),
        };
        return payload;
      }

      case 'config:update': {
        const prev = config;
        const next = deepMerge(config, req ?? {}) as AppConfig;
        next.version = 1;
        if (next.locale !== 'de' && next.locale !== 'en') next.locale = prev.locale;
        if (!['dark', 'light', 'system'].includes(next.theme.mode)) next.theme.mode = prev.theme.mode;
        if (!['gold', 'violet', 'crimson', 'jade', 'azure'].includes(next.theme.accent)) next.theme.accent = prev.theme.accent;
        if (!['comfortable', 'compact'].includes(next.theme.density)) next.theme.density = prev.theme.density;
        if (typeof next.theme.fontScale !== 'number' || !Number.isFinite(next.theme.fontScale)) next.theme.fontScale = prev.theme.fontScale ?? 1;
        next.theme.fontScale = Math.round(Math.min(1.3, Math.max(0.85, next.theme.fontScale)) * 100) / 100;
        next.game.maxAutoRestarts = Math.min(5, Math.max(0, Math.round(Number(next.game.maxAutoRestarts) || 0)));
        // Validate / clamp the api subtree like the real config service.
        if (!['bridge', 'off'].includes(next.api.mode)) next.api.mode = prev.api.mode;
        next.window.hudOpen = !!next.window.hudOpen;
        next.window.hudClickThrough = !!next.window.hudClickThrough;
        const rawHudOpacity = Number(next.window.hudOpacity);
        next.window.hudOpacity = Math.round(Math.min(1, Math.max(0.3, Number.isFinite(rawHudOpacity) ? rawHudOpacity : 1)) * 100) / 100;
        next.api.bridge.enabled = !!next.api.bridge.enabled;
        next.api.bridge.injectOnLaunch = !!next.api.bridge.injectOnLaunch;
        next.api.bridge.pollIntervalMs = Math.min(10000, Math.max(1000, Math.round(Number(next.api.bridge.pollIntervalMs) || 1000)));
        next.api.bridge.entityRange = Math.min(5000, Math.max(200, Math.round(Number(next.api.bridge.entityRange) || 1500)));
        next.api.bridge.maxEntities = Math.min(500, Math.max(10, Math.round(Number(next.api.bridge.maxEntities) || 200)));
        next.discord.hasWebhook = secrets.discordWebhook;
        // Validate the update subtree like the real config service (UPDATE_SPEC §1).
        const prevUpdate = normalizeUpdateConfig(prev.update);
        const updateInput = (req?.update ?? {}) as Partial<UpdateConfig>;
        const candidateUpdate: UpdateConfig = {
          autoCheck: typeof updateInput.autoCheck === 'boolean' ? updateInput.autoCheck : prevUpdate.autoCheck,
          feedUrl: typeof updateInput.feedUrl === 'string' ? updateInput.feedUrl.trim() : prevUpdate.feedUrl,
          repo: typeof updateInput.repo === 'string' ? updateInput.repo.trim() : prevUpdate.repo,
          installOnQuit: typeof updateInput.installOnQuit === 'boolean' ? updateInput.installOnQuit : (prevUpdate.installOnQuit ?? false),
        };
        const feedCheck = checkUpdateFeedUrl(candidateUpdate.feedUrl);
        if (!feedCheck.ok) throw new Error('Invalid update manifest URL (http/https required, max 500 characters)');
        const repoCheck = checkUpdateRepo(candidateUpdate.repo);
        if (!repoCheck.ok) throw new Error('Invalid GitHub repository (expected owner/name)');
        next.update = {
          autoCheck: candidateUpdate.autoCheck,
          feedUrl: feedCheck.value,
          repo: repoCheck.value,
          installOnQuit: candidateUpdate.installOnQuit === true,
        };
        config = next;
        emit('config:changed', deepMerge(config, {}));
        if (prevUpdate.feedUrl !== config.update.feedUrl || prevUpdate.repo !== config.update.repo) {
          resetUpdateToIdle();
        }
        syncDemoApiMode();
        if (JSON.stringify(prev.events) !== JSON.stringify(config.events) || JSON.stringify(prev.trade.alerts) !== JSON.stringify(config.trade.alerts)) {
          emit('events:state', { events: computeEvents(new Date()), config: { ...config.events }, now: iso(Date.now()) });
        }
        // Channel toggles → simulate connect/disconnect.
        let statusChanged = false;
        for (const ch of ['kamadan', 'ascalon'] as TradeChannel[]) {
          const enabled = config.trade.autoConnect && config.trade[ch];
          const cur = tradeStatus.channels[ch];
          if (!enabled && cur.state !== 'disabled') {
            tradeStatus = {
              ...tradeStatus,
              channels: { ...tradeStatus.channels, [ch]: { ...cur, state: 'disabled', connectedAt: null } },
              updatedAt: iso(Date.now()),
            };
            statusChanged = true;
          } else if (enabled && cur.state === 'disabled') {
            tradeStatus = {
              ...tradeStatus,
              channels: { ...tradeStatus.channels, [ch]: { ...cur, state: 'connecting' } },
              updatedAt: iso(Date.now()),
            };
            statusChanged = true;
            window.setTimeout(() => {
              const stillEnabled = config.trade.autoConnect && config.trade[ch];
              if (!stillEnabled) return;
              tradeStatus = {
                ...tradeStatus,
                channels: { ...tradeStatus.channels, [ch]: { ...tradeStatus.channels[ch], state: 'connected', connectedAt: Date.now() } },
                updatedAt: iso(Date.now()),
              };
              emit('trade:status', tradeStatus);
            }, 700);
          }
        }
        if (statusChanged) emit('trade:status', tradeStatus);
        return deepMerge(config, {});
      }

      case 'secrets:status':
        return { ...secrets };

      case 'secrets:set': {
        const key = req?.key;
        const value = req?.value;
        if (key === 'gamePassword') {
          secrets = { ...secrets, gamePassword: typeof value === 'string' && value.length > 0 };
        } else if (key === 'discordWebhook') {
          secrets = { ...secrets, discordWebhook: typeof value === 'string' && value.length > 0 };
          config = { ...config, discord: { ...config.discord, hasWebhook: secrets.discordWebhook } };
          emit('config:changed', deepMerge(config, {}));
        }
        emit('secrets:changed', { ...secrets });
        return { ...secrets };
      }

      case 'app:openExternal': {
        const url = String(req?.url ?? '');
        if (!/^https?:\/\//i.test(url)) throw new Error('Only http(s) URLs are allowed');
        console.info('[demoBridge] openExternal:', url);
        return undefined;
      }

      case 'app:openPath': {
        const target = req?.target;
        if (target === 'gameDir' && !gameInstall.found) return { ok: false, error: 'Game installation not found' };
        console.info('[demoBridge] openPath:', target);
        return { ok: true };
      }

      case 'app:logs': {
        const lines = Math.min(2000, Math.max(1, Number(req?.lines) || 200));
        return logs.slice(-lines);
      }

      case 'app:diagnostics':
        return makeDiagnostics();

      case 'app:systemCheck': {
        await sleep(420);
        return makeSystemCheckReport();
      }

      case 'diagnostics:exportPackage': {
        await sleep(650);
        if (demoDiagExport === 'cancel') return { ok: false, canceled: true };
        if (demoDiagExport === 'error') return { ok: false, error: 'Diagnose-Paket konnte nicht geschrieben werden (Demo).' };
        const d = new Date();
        const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
        return {
          ok: true,
          path: `${USER_DATA}\\diagnostics\\gw-reforged-diagnostics-${stamp}.zip`,
          bytes: 48213,
          entries: ['summary.txt', 'config.redacted.json', 'app.log', 'system-check.json', 'diagnostics.json'],
        };
      }

      case 'gwtoolbox:getState': {
        await sleep(140);
        return demoGwtoolboxState();
      }

      case 'gwtoolbox:setPluginEnabled': {
        await sleep(220);
        const fileName = String(req?.fileName ?? '');
        const enabled = req?.enabled === true;
        const before = demoGwtoolboxState();
        if (before.running) return { ok: false, error: 'GWToolbox/Spiel läuft – bitte schließen', state: before };
        if (!before.plugins.some((p) => p.fileName === fileName)) return { ok: false, error: 'Plugin not found', state: before };
        demoGwtoolboxPlugins = demoGwtoolboxPlugins.map((p) => (p.fileName === fileName ? { ...p, enabled } : p));
        return { ok: true, state: demoGwtoolboxState() };
      }

      case 'gwtoolbox:setWorldCompletionSettings': {
        await sleep(220);
        const before = demoGwtoolboxState();
        if (before.running) return { ok: false, error: 'GWToolbox/Spiel läuft – bitte schließen', state: before };
        const q = Number(req?.optimizationQuality);
        const r = Number(req?.randomizedRestarts);
        const p = Number(req?.relaxationPasses);
        if (!Number.isInteger(q) || !Number.isInteger(r) || !Number.isInteger(p)) {
          return { ok: false, error: 'Invalid World Completion settings', state: before };
        }
        demoGwtoolboxWc = {
          optimizationQuality: Math.min(2, Math.max(0, q)) as 0 | 1 | 2,
          randomizedRestarts: Math.min(64, Math.max(0, r)),
          relaxationPasses: Math.min(32, Math.max(0, p)),
        };
        return { ok: true, state: demoGwtoolboxState() };
      }

      case 'backup:export': {
        await sleep(350);
        const d = new Date();
        const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
        return { ok: true, path: `C:\\Users\\Demo\\Documents\\gw-reforged-backup-${stamp}.json` };
      }

      case 'backup:import': {
        await sleep(500);
        return { ok: true, config: deepMerge(config, {}) };
      }

      case 'autostart:get':
        return autostart;

      case 'autostart:set': {
        autostart = !!req?.enabled;
        return autostart;
      }

      case 'dialog:pickFile': {
        const exts: string[] = Array.isArray(req?.filters?.[0]?.extensions) ? req.filters[0].extensions.map((e: string) => e.toLowerCase()) : [];
        if (exts.includes('exe')) return [GAME_EXE];
        if (exts.includes('dll')) {
          const lower = String(req?.title ?? '').toLowerCase();
          if (lower.includes('dsound') || lower.includes('dsoal')) return [`${DEMO_DOWNLOADS}\\dsound.dll`];
          return [`${DEMO_DOWNLOADS}\\ReShade32.dll`];
        }
        return [];
      }

      case 'dialog:pickDirectory':
        return GAME_DIR;

      case 'app:quit':
      case 'app:showMain':
        return undefined;

      case 'game:getStatus':
        return { ...gameStatus };

      case 'game:detectInstall': {
        await sleep(650);
        gameInstall = {
          ...gameInstall,
          datModifiedAt: gameInstall.datModifiedAt,
          warnings: [],
        };
        emit('game:install', { ...gameInstall, warnings: [...gameInstall.warnings] });
        return { ...gameInstall };
      }

      case 'game:validateArgs':
        return validateArgs(String(req?.args ?? ''));

      case 'game:launch': {
        if (gameStatus.state !== 'stopped') {
          return { ok: false, code: 'already_running', error: 'Game is already running' };
        }
        if (!gameInstall.found || !gameInstall.executablePath) {
          return { ok: false, code: 'not_found', error: 'Guild Wars executable not found' };
        }
        const pid = 18000 + Math.floor(Math.random() * 900);
        setGameStatus({
          state: 'starting',
          pid: null,
          executablePath: gameInstall.executablePath,
          startedAt: null,
          external: false,
          characterName: null,
          autoRestarts: 0,
        });
        await sleep(1400);
        // Read through a function so TypeScript does not keep the pre-await narrowing.
        const stateAfterSpawn = (): GameStatus['state'] => gameStatus.state;
        if (stateAfterSpawn() !== 'starting') {
          return { ok: false, code: 'aborted', error: 'Launch aborted' };
        }
        const resolvedCharacter =
          (typeof req?.characterOverride === 'string' && req.characterOverride) || config.game.characterName || 'Mira Sternenlied';
        setGameStatus({
          state: 'running',
          pid,
          executablePath: gameInstall.executablePath,
          startedAt: iso(Date.now()),
          external: false,
          characterName: resolvedCharacter,
          autoRestarts: 0,
        });
        return { ok: true, pid };
      }

      case 'game:stop': {
        if (gameStatus.state !== 'running' && gameStatus.state !== 'starting') {
          return { ok: false, error: 'Game is not running' };
        }
        const startedAt = gameStatus.startedAt ?? iso(Date.now());
        const character = gameStatus.characterName;
        setGameStatus({ ...gameStatus, state: 'stopping' });
        if (gameTimer) window.clearTimeout(gameTimer);
        gameTimer = window.setTimeout(() => {
          const endedAt = Date.now();
          const durationSeconds = Math.max(1, Math.round((endedAt - new Date(startedAt).getTime()) / 1000));
          const session: PlaySession = {
            id: `sess-${endedAt}-${randomHex(4)}`,
            startedAt,
            endedAt: iso(endedAt),
            durationSeconds,
            reason: 'stopped',
            exitCode: 0,
            characterName: character,
          };
          sessions = [session, ...sessions].slice(0, 500);
          emitSessions();
          setGameStatus({
            state: 'stopped',
            pid: null,
            executablePath: gameInstall.executablePath,
            startedAt: null,
            external: false,
            characterName: null,
            autoRestarts: 0,
          });
          emit('game:session-ended', session);
          pushNotification({
            kind: 'game',
            title: 'Session beendet',
            body: `${formatDuration(durationSeconds, config.locale)} gespielt${character ? ` · ${character}` : ''}`,
            view: 'game',
          });
        }, 950);
        return { ok: true };
      }

      case 'game:sessions': {
        const limit = Math.min(500, Math.max(1, Number(req?.limit) || 50));
        return sessions.slice(0, limit).map((s) => ({ ...s }));
      }

      // v1.1 launcher-based character switch: stop a running game (if any), then relaunch with -character "<name>".
      case 'game:restartWithCharacter': {
        const rawName = typeof req?.characterName === 'string' ? req.characterName : '';
        const name = rawName.trim();
        if (!name) return { ok: false, error: 'Character name is required' };
        if (name.length > 64) return { ok: false, error: 'Character name must be 64 characters or fewer' };
        if (/[\u0000-\u001f\u007f]/.test(name)) return { ok: false, error: 'Character name contains invalid characters' };
        if (!gameInstall.found || !gameInstall.executablePath) return { ok: false, error: 'Guild Wars executable not found' };
        if (gameStatus.state === 'starting' || gameStatus.state === 'stopping') {
          return { ok: false, error: 'The game is already starting or stopping' };
        }
        const wasRunning = gameStatus.state === 'running';
        if (wasRunning) {
          const startedAt = gameStatus.startedAt ?? iso(Date.now());
          const prevCharacter = gameStatus.characterName;
          setGameStatus({ ...gameStatus, state: 'stopping' });
          await sleep(700);
          const endedAt = Date.now();
          const durationSeconds = Math.max(1, Math.round((endedAt - new Date(startedAt).getTime()) / 1000));
          const session: PlaySession = {
            id: `sess-${endedAt}-${randomHex(4)}`,
            startedAt,
            endedAt: iso(endedAt),
            durationSeconds,
            reason: 'stopped',
            exitCode: 0,
            characterName: prevCharacter,
          };
          sessions = [session, ...sessions].slice(0, 500);
          emitSessions();
          setGameStatus({
            state: 'stopped',
            pid: null,
            executablePath: gameInstall.executablePath,
            startedAt: null,
            external: false,
            characterName: null,
            autoRestarts: 0,
          });
          emit('game:session-ended', session);
          pushNotification({
            kind: 'game',
            title: 'Session beendet',
            body: `${formatDuration(durationSeconds, config.locale)} gespielt${prevCharacter ? ` · ${prevCharacter}` : ''}`,
            view: 'game',
          });
          await sleep(200);
        }
        setGameStatus({
          state: 'starting',
          pid: null,
          executablePath: gameInstall.executablePath,
          startedAt: null,
          external: false,
          characterName: null,
          autoRestarts: 0,
        });
        await sleep(900);
        // Read through a function so TypeScript does not keep the pre-await narrowing.
        if (((): GameStatus['state'] => gameStatus.state)() !== 'starting') {
          return { ok: false, error: 'Launch aborted' };
        }
        const pid = 18000 + Math.floor(Math.random() * 900);
        setGameStatus({
          state: 'running',
          pid,
          executablePath: gameInstall.executablePath,
          startedAt: iso(Date.now()),
          external: false,
          characterName: name,
          autoRestarts: 0,
        });
        applyDemoCharacter(name);
        logs = [...logs.slice(-180), `${iso(Date.now())} INFO  [game] Game restarted with -character "${name}" (demo simulation, pid ${pid})`];
        return { ok: true, pid };
      }

      case 'mods:getState':
        return buildModsState();

      case 'mods:refresh': {
        await sleep(350);
        emitMods();
        return buildModsState();
      }

      case 'mods:action': {
        const modId = req?.modId as ModId;
        const action = req?.action as string;
        if (!modOrder.includes(modId)) return { ok: false, error: 'Unknown mod' };
        const d = toolDefaults[modId];
        const meta = toolMeta[modId];
        if (action === 'install' || action === 'update') {
          if (meta.installMode === 'manual') return { ok: false, error: 'Manual install: import the DLL file' };
          if (action === 'update' && !d.installed) return { ok: false, error: 'Not installed' };
          const jobId = `job-${modId}-${Date.now()}`;
          const targetVersion = d.latestVersion ?? d.version ?? '1.0.0';
          emit('mods:progress', { jobId, modId, action: 'resolve', percent: null, message: 'Release wird ermittelt…' });
          await sleep(380);
          for (const pct of [8, 24, 47, 68, 86, 100]) {
            emit('mods:progress', { jobId, modId, action: 'download', percent: pct, message: `${meta.name} ${targetVersion} wird heruntergeladen…` });
            await sleep(140);
          }
          emit('mods:progress', { jobId, modId, action: 'extract', percent: null, message: 'Archiv wird entpackt…' });
          await sleep(320);
          emit('mods:progress', { jobId, modId, action: 'install', percent: null, message: 'Dateien werden installiert…' });
          await sleep(300);
          d.installed = true;
          d.version = targetVersion;
          if (d.latestVersion === null) d.latestVersion = targetVersion;
          toolErrors[modId] = null;
          emit('mods:progress', { jobId, modId, action: 'done', percent: 100, message: 'Installation abgeschlossen.' });
          emitMods();
          return { ok: true };
        }
        if (action === 'uninstall') {
          if (!d.installed) return { ok: false, error: 'Not installed' };
          const wasEnabled = d.enabled;
          d.installed = false;
          d.version = null;
          d.enabled = false;
          d.applied = false;
          if (wasEnabled) needsApply = true;
          emitMods();
          return { ok: true };
        }
        if (action === 'enable') {
          if (!d.installed) return { ok: false, error: 'Install the tool first' };
          if (meta.kind === 'proxy' && meta.proxyTarget === 'd3d9.dll') {
            for (const other of ['gmod', 'dxvk', 'reshade'] as ModId[]) {
              if (other !== modId) {
                if (toolDefaults[other].enabled) toolDefaults[other].applied = false;
                toolDefaults[other].enabled = false;
              }
            }
          }
          if (!d.enabled) {
            d.enabled = true;
            needsApply = true;
          }
          emitMods();
          return { ok: true };
        }
        if (action === 'disable') {
          if (d.enabled) {
            d.enabled = false;
            d.applied = false;
            needsApply = true;
          }
          emitMods();
          return { ok: true };
        }
        if (action === 'openFolder') {
          return { ok: true };
        }
        return { ok: false, error: 'Unknown action' };
      }

      case 'mods:installFromFile': {
        const modId = req?.modId as ModId;
        const filePath = String(req?.filePath ?? '');
        if (modId !== 'reshade' && modId !== 'dsoal') return { ok: false, error: 'This tool is installed automatically' };
        if (!/\.dll$/i.test(filePath)) return { ok: false, error: 'Select a 32-bit DLL file' };
        toolDefaults[modId].installed = true;
        toolDefaults[modId].version = 'manual';
        toolDefaults[modId].latestVersion = null;
        toolErrors[modId] = null;
        await sleep(300);
        emitMods();
        return { ok: true };
      }

      case 'mods:importTpf': {
        await sleep(500);
        const pool: [string, string, number, string[]][] = [
          ['Sonnenuntergang in Kourna', 'sonnenuntergang-kourna.tpf', 31_457_280, ['Welt', 'Skybox']],
          ['Alternativ: Goldene UI', 'goldene-ui.zip', 1_048_576, ['UI']],
          ['Kristallwasser', 'kristallwasser.tpf', 22_020_096, ['Welt']],
        ];
        const existingNames = new Set(tpfMods.map((t) => t.name));
        let imported = 0;
        for (const [name, fileName, size, tags] of pool) {
          if (existingNames.has(name)) continue;
          tpfMods = [
            ...tpfMods,
            {
              id: `tpf-${Date.now()}-${imported}`,
              name,
              fileName,
              filePath: `${USER_DATA}\\mods\\tpf\\${randomHex(8)}-${randomHex(4)}-4${randomHex(3)}-9${randomHex(3)}-${randomHex(12)}.${fileName.split('.').pop()}`,
              sizeBytes: size,
              sha256: randomHex(32) + randomHex(32),
              enabled: true,
              tags,
              importedAt: iso(Date.now()),
            },
          ];
          imported++;
          break;
        }
        if (imported > 0) {
          needsApply = true;
          emitMods();
        }
        return { ok: true, imported };
      }

      case 'mods:updateTpf': {
        const id = req?.id;
        const patch = req?.patch ?? {};
        let enabledChanged = false;
        tpfMods = tpfMods.map((t) => {
          if (t.id !== id) return t;
          const next = { ...t };
          if (typeof patch.enabled === 'boolean') {
            if (next.enabled !== patch.enabled) enabledChanged = true;
            next.enabled = patch.enabled;
          }
          if (typeof patch.name === 'string' && patch.name.trim()) next.name = patch.name.trim().slice(0, 80);
          if (Array.isArray(patch.tags)) {
            const rawTags: unknown[] = patch.tags;
            const tags: string[] = Array.from(new Set<string>(rawTags.map((x) => String(x).trim()).filter((x) => x.length > 0))).slice(0, 8);
            next.tags = tags;
          }
          return next;
        });
        if (enabledChanged) needsApply = true;
        emitMods();
        return buildModsState();
      }

      case 'mods:removeTpf': {
        const id = req?.id;
        const before = tpfMods.length;
        tpfMods = tpfMods.filter((t) => t.id !== id);
        if (tpfMods.length !== before) needsApply = true;
        emitMods();
        return buildModsState();
      }

      case 'mods:applyLoadout': {
        if (gameStatus.state !== 'stopped') {
          return { ok: false, error: 'Close the game before applying the loadout' };
        }
        if (!gameInstall.directory) return { ok: false, error: 'Game directory not found' };
        await sleep(1100);
        for (const id of modOrder) {
          const d = toolDefaults[id];
          d.applied = d.installed && d.enabled;
        }
        needsApply = false;
        appliedAt = iso(Date.now());
        const stamp = new Date();
        const pad = (n: number) => String(n).padStart(2, '0');
        const backupId = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}-${String(stamp.getMilliseconds()).padStart(3, '0')}`;
        backups = [
          {
            id: backupId,
            createdAt: iso(Date.now()),
            description: 'Loadout angewendet',
            files: ['d3d9.dll', 'modlist.txt'],
          },
          ...backups,
        ].slice(0, 20);
        emitMods();
        return { ok: true };
      }

      case 'mods:restoreBackup': {
        const id = req?.id;
        if (!backups.some((b) => b.id === id)) return { ok: false, error: 'Backup not found' };
        await sleep(600);
        appliedAt = null;
        needsApply = true;
        for (const tid of modOrder) toolDefaults[tid].applied = false;
        emitMods();
        return { ok: true };
      }

      case 'trade:getState':
        return tradeState();

      case 'trade:history': {
        const ch = req?.channel ?? 'all';
        const limit = Math.min(1000, Math.max(1, Number(req?.limit) || 200));
        const q = String(req?.query ?? '').trim().toLowerCase();
        const filtered = tradeMessages.filter((m) => {
          if (ch !== 'all' && m.channel !== ch) return false;
          if (q && !m.sender.toLowerCase().includes(q) && !m.message.toLowerCase().includes(q)) return false;
          return true;
        });
        return filtered.slice(0, limit);
      }

      case 'trade:refreshQuotes': {
        await sleep(550);
        const ts = Date.now();
        quotes = {
          ...quotes,
          updatedAt: iso(ts),
          source: 'live',
          error: null,
          entries: quotes.entries.map((e) => ({
            ...e,
            buy: e.buy === null ? null : Math.max(1, Math.round((e.buy * (1 + (Math.random() - 0.5) * 0.02)) / 5) * 5),
            sell: e.sell === null ? null : Math.max(1, Math.round((e.sell * (1 + (Math.random() - 0.5) * 0.02)) / 5) * 5),
            updatedAt: ts,
          })),
        };
        emit('trade:quotes', quotes);
        return quotes;
      }

      case 'trade:priceHistory': {
        await sleep(90);
        const days = Math.min(14, Math.max(1, Math.round(Number(req?.days ?? 7)) || 7));
        const requested: string[] = Array.isArray(req?.keys) ? req.keys.map((k: unknown) => String(k)) : [];
        const series: Record<string, { t: number; price: number }[]> = {};
        const now = Date.now();
        const points = 2 * days + 1;
        for (const e of quotes.entries) {
          if (requested.length > 0 && !requested.includes(e.key)) continue;
          const base = e.sell ?? e.buy;
          if (base === null || !Number.isFinite(base) || base <= 0) continue;
          const seed = Array.from(e.key).reduce((a, ch) => a + ch.charCodeAt(0), 0);
          const arr: { t: number; price: number }[] = [];
          for (let i = 0; i < points; i++) {
            const t = now - (points - 1 - i) * ((days * 86_400_000) / (points - 1));
            const wave = Math.sin((i + (seed % 7)) * 0.55) * 0.035 + Math.sin((i + seed) * 0.21) * 0.02;
            arr.push({ t: Math.round(t), price: Math.max(1, Math.round(base * (1 + wave) * 100) / 100) });
          }
          series[e.key] = arr;
        }
        return { generatedAt: now, days, series };
      }

      case 'trade:exportCsv':
        await sleep(200);
        // Browser demo has no native save dialog/file system access — behave like a cancelled dialog.
        return { canceled: true };

      case 'trade:clearHistory': {
        tradeMessages = [];
        historyCount = 0;
        return tradeState();
      }

      case 'events:getState':
        return { events: computeEvents(new Date()), config: { ...config.events }, now: iso(Date.now()) };

      case 'wiki:search': {
        const query = String(req?.query ?? '').trim();
        await sleep(520);
        return { query, results: wikiSearch(query), error: null };
      }

      case 'builds:getState':
        return { builds: builds.map((b) => ({ ...b })), catalog, maxPoints: 200 };

      case 'builds:save': {
        const input = req?.build ?? {};
        const name = String(input.name ?? '').trim();
        if (!name) return { ok: false, error: 'Name is required' };
        if (name.length > 80) return { ok: false, error: 'Name must be 80 characters or fewer' };
        const primary = Number(input.primary);
        const secondary = Number(input.secondary ?? 0);
        if (!Number.isInteger(primary) || primary < 1 || primary > 10) return { ok: false, error: 'Invalid primary profession' };
        if (!Number.isInteger(secondary) || secondary < 0 || secondary > 10) return { ok: false, error: 'Invalid secondary profession' };
        if (secondary === primary) return { ok: false, error: 'Secondary profession must differ from primary' };
        const rawSkills: unknown[] = Array.isArray(input.skills) ? input.skills : [];
        if (rawSkills.length !== 8) return { ok: false, error: 'A build needs exactly 8 skill slots' };
        const skills = normalizeSkills(rawSkills.map((x) => Number(x)));
        const validSkillIds = new Set(catalog.skills.map((s) => s.id));
        for (const id of skills) {
          if (id !== 0 && !validSkillIds.has(id)) return { ok: false, error: `Unknown skill id ${id}` };
        }
        const validAttrIds = new Set(catalog.attributes.map((a) => a.id));
        const rawAttrs: { attributeId: number; rank: number }[] = Array.isArray(input.attributes) ? input.attributes : [];
        for (const a of rawAttrs) {
          if (!Number.isFinite(Number(a.attributeId)) || !validAttrIds.has(Number(a.attributeId))) {
            return { ok: false, error: `Unknown attribute id ${String(a.attributeId)}` };
          }
          if (Number(a.rank) < 0 || Number(a.rank) > 12) return { ok: false, error: 'Attribute ranks must be between 0 and 12' };
        }
        const attributes = normalizeAttributes(rawAttrs);
        const points = usedPoints(attributes);
        if (points > 200) return { ok: false, error: `Too many attribute points (${points}/200)` };
        const rawTags: unknown[] = Array.isArray(input.tags) ? input.tags : [];
        const tags: string[] = Array.from(new Set<string>(rawTags.map((x) => String(x).trim()).filter((x) => x.length > 0))).slice(0, 8);
        const notes = String(input.notes ?? '').trim().slice(0, 4000);
        const code = encodeBuild({ primary, secondary, attributes, skills });
        const existing = builds.find((b) => b.id === input.id);
        const now = iso(Date.now());
        const record: BuildRecord = {
          id: existing ? existing.id : `build-${Date.now()}-${buildSeq++}`,
          name,
          primary,
          secondary,
          attributes,
          skills,
          notes,
          tags,
          code,
          usedPoints: points,
          createdAt: existing ? existing.createdAt : now,
          updatedAt: now,
        };
        builds = [record, ...builds.filter((b) => b.id !== record.id)].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
        // Like the real backend, state events omit the catalog (renderer keeps its cached one).
        const state: BootstrapPayload['builds'] = { builds: builds.map((b) => ({ ...b })), catalog: [] as unknown as BuildCatalog, maxPoints: 200 };
        emit('builds:state', state);
        return { ok: true, build: { ...record } };
      }

      case 'builds:delete': {
        const id = req?.id;
        builds = builds.filter((b) => b.id !== id);
        const state: BootstrapPayload['builds'] = { builds: builds.map((b) => ({ ...b })), catalog: [] as unknown as BuildCatalog, maxPoints: 200 };
        emit('builds:state', state);
        return state;
      }

      case 'hud:setOpen': {
        const open = !!req?.open;
        config = { ...config, window: { ...config.window, hudOpen: open } };
        emit('config:changed', deepMerge(config, {}));
        return { open };
      }

      case 'hud:getOptions':
        await sleep(120);
        return demoHudState();

      case 'hud:setOptions': {
        await sleep(160);
        if (!req || typeof req !== 'object') throw new Error('Invalid HUD options.');
        const patch = req as { opacity?: unknown; clickThrough?: unknown };
        const nextWindow = { ...config.window };
        let changed = false;
        if (patch.opacity !== undefined) {
          if (typeof patch.opacity !== 'number' || !Number.isFinite(patch.opacity)) throw new Error('Invalid HUD options.');
          nextWindow.hudOpacity = Math.round(Math.min(1, Math.max(0.3, patch.opacity)) * 100) / 100;
          changed = true;
        }
        if (patch.clickThrough !== undefined) {
          if (typeof patch.clickThrough !== 'boolean') throw new Error('Invalid HUD options.');
          nextWindow.hudClickThrough = patch.clickThrough;
          changed = true;
        }
        if (changed) {
          config = { ...config, window: nextWindow };
          emit('config:changed', deepMerge(config, {}));
        }
        return demoHudState();
      }

      case 'hud:resetPosition': {
        await sleep(140);
        config = { ...config, window: { ...config.window, hudBounds: null } };
        emit('config:changed', deepMerge(config, {}));
        return demoHudState();
      }

      case 'bridge:getSnapshot':
        return makeBridgeSnapshot();

      case 'bridge:rescan': {
        await sleep(380);
        if (bridgeAllowed && !bridgeConnected) {
          if (bridgeConnectTimer !== null) {
            window.clearTimeout(bridgeConnectTimer);
            bridgeConnectTimer = null;
          }
          bridgeConnected = true;
          bridgeTick++;
        }
        if (bridgeConnected) emitBridgeStatus();
        return emitBridgeSnapshot();
      }

      case 'bridge:inject': {
        if (!bridgeAllowed) return { ok: false, error: 'disabled' };
        if (bridgeConnected) return { ok: true };
        if (gameStatus.state !== 'running') return { ok: false, error: 'no_game' };
        await sleep(900);
        if (!bridgeAllowed) return { ok: false, error: 'disabled' };
        if (bridgeConnectTimer !== null) {
          window.clearTimeout(bridgeConnectTimer);
          bridgeConnectTimer = null;
        }
        bridgeConnected = true;
        bridgeTick++;
        emitBridgeStatus();
        emitBridgeSnapshot();
        return { ok: true };
      }

      case 'bridge:applyBuild': {
        if (!bridgeConnected) return { ok: false, error: 'not_connected' };
        const code = String(req?.code ?? '');
        if (!decodeBuild(code)) return { ok: false, error: 'invalid_code' };
        await sleep(420);
        const build = builds.find((b) => b.code === code);
        pushNotification({
          kind: 'success',
          title: 'Build über ReforgedBridge angewendet',
          body: build ? `„${build.name}“ wurde an ReforgedBridge gesendet.` : `Template ${code} wurde an ReforgedBridge gesendet.`,
          view: 'live',
        });
        return { ok: true };
      }

      case 'bridge:setCharacter': {
        if (!bridgeConnected) return { ok: false, error: 'not_connected' };
        const identifier = String(req?.identifier ?? '');
        const found = [charMira, charKael, charAldric].find((c) => c.uuid === identifier || c.name === identifier);
        if (!found) return { ok: false, error: 'not_found' };
        await sleep(380);
        currentChar = found;
        liveCoreRef = null;
        bridgeTick++;
        emitBridgeStatus();
        emitBridgeSnapshot();
        return { ok: true };
      }

      case 'bridge:setPartyLoadout': {
        if (!bridgeConnected) return { ok: false, error: 'not_connected' };
        await sleep(260);
        return { ok: true };
      }

      // ── Auto-updater (demo simulation, UPDATE_SPEC §4–§6) ──
      case 'update:getStatus':
        return copyUpdateStatus();

      case 'update:check': {
        if (updateStatus.state === 'checking' || updateStatus.state === 'downloading' || updateStatus.state === 'installing') {
          return copyUpdateStatus();
        }
        const token = ++updateRunToken;
        const source: UpdateStatus['source'] = config.update.feedUrl.trim() ? 'custom' : 'github';
        updateStatus = {
          ...createEmptyUpdateStatus({ currentVersion: UPDATE_CURRENT_VERSION }),
          state: 'checking',
          source,
          installKind: updateStatus.installKind,
        };
        emitUpdateStatus();
        await sleep(1100);
        if (token !== updateRunToken) return copyUpdateStatus();
        const checkedAt = iso(Date.now());
        if (updateMode === 'unsupported') {
          updateStatus = {
            ...createEmptyUpdateStatus({ currentVersion: UPDATE_CURRENT_VERSION }),
            state: 'unsupported',
            source: 'none',
            installKind: updateStatus.installKind,
          };
          emitUpdateStatus();
          return copyUpdateStatus();
        }
        if (updateMode === 'error' || updateMode === 'error-download') {
          if (!updateRetriedOnce) {
            // First retry keeps failing; the second one recovers so the retry path can be previewed.
            updateRetriedOnce = true;
            updateStatus = {
              ...demoUpdateBase(),
              state: 'error',
              latestVersion: null,
              notes: null,
              publishedAt: null,
              asset: null,
              download: null,
              downloadedPath: null,
              lastCheckedAt: checkedAt,
              error: 'network: getaddrinfo ENOTFOUND api.github.com',
              source,
              canInstall: false,
            };
            emitUpdateStatus();
            return copyUpdateStatus();
          }
          updateMode = 'available';
        }
        if (updateMode === 'up_to_date') {
          updateStatus = {
            ...demoUpdateBase(),
            state: 'up_to_date',
            latestVersion: UPDATE_CURRENT_VERSION,
            lastCheckedAt: checkedAt,
            source,
            canInstall: false,
          };
          emitUpdateStatus();
          return copyUpdateStatus();
        }
        updateStatus = {
          ...demoUpdateBase(),
          state: 'available',
          asset: { ...DEMO_INSTALLER_ASSET },
          installKind: 'installer',
          lastCheckedAt: checkedAt,
          source: config.update.feedUrl.trim() ? 'custom' : 'github',
          canInstall: false,
        };
        emitUpdateStatus();
        return copyUpdateStatus();
      }

      case 'update:download': {
        if (updateStatus.state === 'downloading' || updateStatus.state === 'installing') return copyUpdateStatus();
        if (updateStatus.state !== 'available' || !updateStatus.asset) return copyUpdateStatus();
        const asset = { ...updateStatus.asset };
        const total = asset.sizeBytes ?? 120_000_000;
        const token = ++updateRunToken;
        updateStatus = {
          ...updateStatus,
          state: 'downloading',
          canInstall: false,
          error: null,
          download: { receivedBytes: 0, totalBytes: total, percent: 0 },
        };
        emitUpdateStatus();
        for (const pct of [4, 11, 19, 28, 37, 47, 58, 69, 79, 88, 95, 100]) {
          await sleep(170);
          if (token !== updateRunToken) return copyUpdateStatus();
          updateStatus = { ...updateStatus, download: { receivedBytes: Math.round((total * pct) / 100), totalBytes: total, percent: pct } };
          emitUpdateStatus();
        }
        if (token !== updateRunToken) return copyUpdateStatus();
        const canInstall =
          (updateStatus.installKind === 'portable' && asset.kind === 'portable') ||
          (updateStatus.installKind === 'installer' && asset.kind === 'installer');
        updateStatus = {
          ...updateStatus,
          state: 'downloaded',
          canInstall,
          downloadedPath: `${USER_DATA}\\updates\\${asset.fileName}`,
          download: { receivedBytes: total, totalBytes: total, percent: 100 },
          error: null,
        };
        logs = [...logs.slice(-180), `${iso(Date.now())} INFO  [updater] Downloaded and verified ${asset.fileName} (SHA-256 ok)`];
        emitUpdateStatus();
        return copyUpdateStatus();
      }

      case 'update:install': {
        if (updateStatus.state !== 'downloaded') return { ok: false, error: 'No downloaded update to install' };
        if (updateStatus.installKind === 'dev') return { ok: false, error: 'Updates cannot be installed in development mode' };
        if (updateStatus.installKind === 'portable' && updateStatus.asset?.kind !== 'portable') {
          return { ok: false, error: 'Installer must be run manually on portable builds' };
        }
        if (updateStatus.installKind === 'installer' && updateStatus.asset?.kind !== 'installer') {
          return { ok: false, error: 'Portable file must be started manually on installed builds' };
        }
        if (!updateStatus.canInstall) return { ok: false, error: 'Update cannot be installed' };
        updateStatus = { ...updateStatus, state: 'installing' };
        logs = [
          ...logs.slice(-180),
          `${iso(Date.now())} INFO  [updater] Installing ${updateStatus.asset?.fileName ?? 'update'} (${updateStatus.installKind}); the demo app would quit now`,
        ];
        emitUpdateStatus();
        return { ok: true };
      }

      case 'notifications:list':
        return notifications.map((n) => ({ ...n }));

      case 'notifications:markRead': {
        const id = req?.id;
        notifications = notifications.map((n) => (id ? (n.id === id ? { ...n, read: true } : n) : { ...n, read: true }));
        emit('notifications:changed', notifications);
        return notifications.map((n) => ({ ...n }));
      }

      case 'notifications:clear': {
        notifications = [];
        emit('notifications:changed', notifications);
        return [];
      }

      case 'notifications:test': {
        await sleep(150);
        pushNotification({
          kind: 'info',
          title: req?.title ?? (config.locale === 'de' ? 'Testbenachrichtigung' : 'Test notification'),
          body:
            req?.body ??
            (config.locale === 'de'
              ? 'Benachrichtigungen funktionieren – so meldet sich der GW Reforged Tool.'
              : 'Notifications are working – this is how GW Reforged Tool will reach you.'),
          view: 'settings',
        });
        return undefined;
      }

      default:
        throw new Error(`Unknown channel: ${channel}`);
    }
  }

  const bridge = {
    invoke: (async (channel: string, ...args: unknown[]) => handle(channel, args[0])) as GwBridge['invoke'],
    on: ((event: string, listener: Listener) => {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
      };
    }) as GwBridge['on'],
  };
  return bridge;
}
