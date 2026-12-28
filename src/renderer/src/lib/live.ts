/**
 * Live helpers for the own injected API (ReforgedBridge).
 *
 * Pure functions only (no store / React imports) so they can be shared by the store, views, HUD and tests.
 * Mode rules:
 *   bridge → ReforgedBridge active (subject to `config.api.bridge.enabled`)
 *   off    → live API disabled
 * `config.api.bridge.enabled === false` additionally marks the bridge as unavailable in every mode.
 */
import type {
  ApiMode,
  BridgeCapability,
  BridgeEntity,
  BridgeEntityType,
  BridgeEvent,
  BridgeEventType,
  BridgeInventoryItem,
  BridgeSnapshot,
  BridgeState,
  BridgeStatus,
  Locale,
} from '@shared/contracts';
import type { TranslationKey } from '@renderer/i18n';
import { formatNumber, intlLocale } from './format';

/* ───────────────────────────── Provider selection ───────────────────────────── */

export type LiveProviderId = 'bridge' | 'none';

export interface LiveProviderSelection {
  mode: ApiMode;
  /** Currently active (connected) provider. */
  provider: LiveProviderId;
  bridgeAllowed: boolean;
  bridgeConnected: boolean;
}

function normalizeApiMode(mode: ApiMode | string | null | undefined): ApiMode {
  return mode === 'off' ? 'off' : 'bridge';
}

export function selectLiveProvider(
  mode: ApiMode | string | null | undefined,
  bridgeState: BridgeState | null | undefined,
  /** `config.api.bridge.enabled`: when false the bridge is unavailable even if a stale status says `connected`. */
  bridgeEnabled: boolean = true,
): LiveProviderSelection {
  const m = normalizeApiMode(mode);
  const bridgeAllowed = m === 'bridge' && bridgeEnabled !== false;
  const bridgeConnected = bridgeAllowed && bridgeState === 'connected';
  const provider: LiveProviderId = bridgeConnected ? 'bridge' : 'none';

  return { mode: m, provider, bridgeAllowed, bridgeConnected };
}

/* ───────────────────────────── Bridge capabilities ───────────────────────────── */

export const BRIDGE_STUFE1_CAPS: BridgeCapability[] = ['state', 'character-select', 'build', 'party', 'inventory', 'actions'];
export const BRIDGE_STUFE2_CAPS: BridgeCapability[] = ['entities', 'target', 'skillbar', 'events', 'chat', 'social', 'metrics'];
export const BRIDGE_ALL_CAPS: BridgeCapability[] = [...BRIDGE_STUFE1_CAPS, ...BRIDGE_STUFE2_CAPS];

export const BRIDGE_CAPABILITY_KEYS: Record<BridgeCapability, TranslationKey> = {
  state: 'live.caps.state',
  'character-select': 'live.caps.characterSelect',
  build: 'live.caps.build',
  party: 'live.caps.party',
  inventory: 'live.caps.inventory',
  entities: 'live.caps.entities',
  target: 'live.caps.target',
  skillbar: 'live.caps.skillbar',
  events: 'live.caps.events',
  chat: 'live.caps.chat',
  social: 'live.caps.social',
  metrics: 'live.caps.metrics',
  actions: 'live.caps.actions',
};

export function hasCapability(
  status: Pick<BridgeStatus, 'capabilities'> | null | undefined,
  cap: BridgeCapability,
): boolean {
  return !!status && Array.isArray(status.capabilities) && status.capabilities.includes(cap);
}

export function countCapabilities(caps: BridgeCapability[] | null | undefined, wanted: BridgeCapability[]): number {
  if (!Array.isArray(caps) || caps.length === 0) return 0;
  return wanted.reduce((n, cap) => n + (caps.includes(cap) ? 1 : 0), 0);
}

/** Stufe-2 cards in display order. */
export type LiveCardId = 'skillbar' | 'metrics' | 'entities' | 'events' | 'chat' | 'social';
export const LIVE_CARD_ORDER: LiveCardId[] = ['skillbar', 'metrics', 'entities', 'events', 'chat', 'social'];
export const LIVE_CARD_CAPABILITY: Record<LiveCardId, BridgeCapability> = {
  skillbar: 'skillbar',
  metrics: 'metrics',
  entities: 'entities',
  events: 'events',
  chat: 'chat',
  social: 'social',
};

/** Capability-gated Stufe-2 cards: only cards advertised by the connected bridge are rendered. */
export function visibleLiveCards(caps: BridgeCapability[] | null | undefined): LiveCardId[] {
  const list = Array.isArray(caps) ? caps : [];
  return LIVE_CARD_ORDER.filter((id) => list.includes(LIVE_CARD_CAPABILITY[id]));
}

/** Stufe-2 cards that the connected bridge does not advertise (used for the subtle gating note). */
export function missingLiveCards(caps: BridgeCapability[] | null | undefined): LiveCardId[] {
  const list = Array.isArray(caps) ? caps : [];
  return LIVE_CARD_ORDER.filter((id) => !list.includes(LIVE_CARD_CAPABILITY[id]));
}

export const LIVE_CARD_LABEL_KEYS: Record<LiveCardId, TranslationKey> = {
  skillbar: 'live.card.skillbar',
  metrics: 'live.card.metrics',
  entities: 'live.card.entities',
  events: 'live.card.events',
  chat: 'live.card.chat',
  social: 'live.card.social',
};

/* ───────────────────────────── Enum / party helpers ───────────────────────────── */

/**
 * Cleans enum-like strings coming from the live APIs: case-insensitive placeholder values
 * ("Undefined", "UNKNOWN", "null", "0", …) collapse to an empty string, real values keep their text.
 */
export function cleanEnum(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const s = String(value).trim();
  if (!s || s === '0') return '';
  const lower = s.toLowerCase();
  if (lower === 'unknown' || lower === 'undefined' || lower === 'null') return '';
  return s;
}

const BEHAVIOR_KEY: Record<string, TranslationKey> = {
  fight: 'live.behavior.fight',
  guard: 'live.behavior.guard',
  'avoid combat': 'live.behavior.avoid',
  avoid: 'live.behavior.avoid',
  aggressive: 'live.behavior.aggressive',
  defensive: 'live.behavior.defensive',
  passive: 'live.behavior.passive',
  follow: 'live.behavior.follow',
};

/** Numeric hero-behavior enum fallback (0 = none, 1..3 Fight/Guard/Avoid). */
const BEHAVIOR_NUMERIC: Record<string, TranslationKey> = {
  '1': 'live.behavior.fight',
  '2': 'live.behavior.guard',
  '3': 'live.behavior.avoid',
};

/**
 * Localized hero behavior label. Match is case-insensitive; unknown / "Undefined" values map to the
 * localized fallback ("Unbekannt" / "Unknown") instead of leaking the raw enum text.
 */
export function behaviorLabel(value: string | number | null | undefined, t: (k: TranslationKey) => string): string {
  const raw = cleanEnum(value);
  if (!raw) return t('live.unknown');
  const lower = raw.toLowerCase();
  const key = BEHAVIOR_KEY[lower] ?? BEHAVIOR_NUMERIC[lower];
  return key ? t(key) : raw;
}

/* ───────────────────────────── Empty snapshots ───────────────────────────── */

export const EMPTY_BRIDGE_STATUS: BridgeStatus = {
  state: 'unavailable',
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

export function createEmptyBridgeSnapshot(status: BridgeStatus): BridgeSnapshot {
  return {
    status,
    health: null,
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
    updatedAt: null,
  };
}

/** Max named inventory items the backend exposes (BRIDGE_SPEC §9). */
export const MAX_INVENTORY_ITEMS = 100;
/** Named items shown in the inventory card before "Alle anzeigen" expands the full list. */
export const INVENTORY_PREVIEW_COUNT = 8;

/**
 * Sanitises `BridgeSnapshot.inventoryItems`: keeps named AND unnamed slots (unnamed entries keep
 * `name: null` and are rendered with a localized placeholder), trims names, coerces quantities to
 * positive integers, caps to 100 entries. Returns `null` for null/undefined/empty/invalid input.
 */
export function normalizeInventoryItems(items: BridgeInventoryItem[] | null | undefined): BridgeInventoryItem[] | null {
  if (!Array.isArray(items) || items.length === 0) return null;
  const out: BridgeInventoryItem[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const name = typeof raw.name === 'string' && raw.name.trim().length > 0 ? raw.name.trim().slice(0, 80) : null;
    const qtyRaw = Number(raw.quantity);
    const quantity = Number.isFinite(qtyRaw) && qtyRaw > 0 ? Math.round(qtyRaw) : 1;
    out.push({ name, quantity });
    if (out.length >= MAX_INVENTORY_ITEMS) break;
  }
  return out.length > 0 ? out : null;
}

/**
 * Backwards-safe `BridgeSnapshot` normalizer: older snapshots/mocks may miss v1.1 fields
 * (`inventoryItems`) or carry null rings. Unknown fields are kept as-is.
 */
export function normalizeBridgeSnapshot(snapshot: BridgeSnapshot): BridgeSnapshot {
  return {
    ...snapshot,
    inventoryItems: normalizeInventoryItems(snapshot.inventoryItems),
    events: Array.isArray(snapshot.events) ? snapshot.events : [],
    chat: Array.isArray(snapshot.chat) ? snapshot.chat : [],
    characters: Array.isArray(snapshot.characters) ? snapshot.characters : [],
  };
}

/** Documentation link for ReforgedBridge (GWCA from GWToolbox++, MIT). */
export const BRIDGE_DOCS_URL = 'https://github.com/gwdevhub/GWToolboxpp';

/* ───────────────────────────── Entity helpers ("In der Nähe") ───────────────────────────── */

export type EntityFilter = 'all' | BridgeEntityType;
/** Filter chips shown in the "In der Nähe" toolbar (gadget/unknown stay reachable via "Alle"). */
export const ENTITY_FILTERS: EntityFilter[] = ['all', 'player', 'ally', 'enemy', 'npc', 'item'];
export const ENTITY_TYPES: BridgeEntityType[] = ['player', 'ally', 'enemy', 'npc', 'item', 'gadget', 'unknown'];

export function normalizeEntityType(type: string | null | undefined): BridgeEntityType {
  return typeof type === 'string' && (ENTITY_TYPES as string[]).includes(type) ? (type as BridgeEntityType) : 'unknown';
}

export const ENTITY_TYPE_KEYS: Record<BridgeEntityType, TranslationKey> = {
  player: 'live.entity.player',
  ally: 'live.entity.ally',
  enemy: 'live.entity.enemy',
  npc: 'live.entity.npc',
  item: 'live.entity.item',
  gadget: 'live.entity.gadget',
  unknown: 'live.entity.unknown',
};

export function countEntitiesByType(entities: BridgeEntity[] | null | undefined): Record<BridgeEntityType, number> {
  const counts: Record<BridgeEntityType, number> = { player: 0, ally: 0, enemy: 0, npc: 0, item: 0, gadget: 0, unknown: 0 };
  for (const e of entities ?? []) counts[normalizeEntityType(e.type)] += 1;
  return counts;
}

/** Defensive distance sort (backend already sorts; keeps UI stable when list order is off). */
export function sortEntitiesByDistance(entities: BridgeEntity[] | null | undefined): BridgeEntity[] {
  return (entities ?? []).slice().sort((a, b) => a.distance - b.distance || a.id - b.id);
}

export function filterEntities(
  entities: BridgeEntity[] | null | undefined,
  opts: { query?: string; type?: EntityFilter },
): BridgeEntity[] {
  const q = (opts.query ?? '').trim().toLowerCase();
  const type = opts.type ?? 'all';
  const out: BridgeEntity[] = [];
  for (const e of sortEntitiesByDistance(entities)) {
    if (type !== 'all' && normalizeEntityType(e.type) !== type) continue;
    if (q) {
      const name = (e.name ?? '').toLowerCase();
      const idText = `#${e.id}`;
      if (!name.includes(q) && !idText.includes(q) && String(e.id) !== q) continue;
    }
    out.push(e);
  }
  return out;
}

export function entityLabel(entity: Pick<BridgeEntity, 'id' | 'name'>): string | null {
  const name = (entity.name ?? '').trim();
  return name.length > 0 ? name : null;
}

/**
 * Localized display name for an entity: the real name, or the "(Name nicht lesbar)" placeholder when
 * the bridge could not read it (render `#id` separately as secondary info where useful).
 */
export function entityDisplayName(entity: Pick<BridgeEntity, 'id' | 'name'>, t: (key: TranslationKey) => string): string {
  return entityLabel(entity) ?? t('live.nameUnreadable');
}

export function formatDistance(distance: number, locale: Locale): string {
  if (!Number.isFinite(distance)) return '–';
  return `${formatNumber(Math.round(Math.max(0, distance)), locale)} m`;
}

export function formatMeters(range: number, locale: Locale): string {
  if (!Number.isFinite(range)) return '–';
  return `${formatNumber(Math.round(Math.max(0, range)), locale)} m`;
}

/* ───────────────────────────── Skillbar helpers ───────────────────────────── */

/** Cooldown seconds formatted for overlays: "4,2" under 10 s, rounded above ("12"). */
export function formatCooldownSeconds(ms: number, locale: Locale): string {
  const seconds = Math.max(0, ms) / 1000;
  const digits = seconds >= 9.95 ? 0 : 1;
  return new Intl.NumberFormat(intlLocale(locale), {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(seconds);
}

/**
 * Remaining time of an entity effect chip: "2,3 s" (de) / "2.3 s" (en), "12 s" above 9.95 s, and
 * `null` when the bridge reported no usable remaining time (`remainingMs: null`, missing or NaN).
 */
export function formatEffectTime(remainingMs: number | null | undefined, locale: Locale): string | null {
  if (remainingMs === null || remainingMs === undefined || typeof remainingMs !== 'number' || !Number.isFinite(remainingMs)) {
    return null;
  }
  return `${formatCooldownSeconds(remainingMs, locale)} s`;
}

/* ───────────────────────────── Character switch (launcher restart) ───────────────────────────── */

export interface CharacterSwitchDialog {
  titleKey: TranslationKey;
  body: string;
  /** Extra hint shown when auto-login is disabled; null when auto-login is on. */
  note: string | null;
  confirmLabel: string;
}

/**
 * Confirm-dialog content for the character switch (`game:restartWithCharacter`):
 * the game is closed and relaunched with `-character "<name>"`; without auto-login the user may have
 * to sign in manually.
 */
export function characterSwitchConfirm(
  characterName: string,
  autoLogin: boolean,
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string,
): CharacterSwitchDialog {
  const name = (characterName ?? '').trim();
  return {
    titleKey: 'live.character.switchConfirmTitle',
    body: t('live.character.switchConfirmBody', { name }),
    note: autoLogin ? null : t('live.character.switchConfirmLogin'),
    confirmLabel: t('live.character.switchConfirmAction'),
  };
}

/** Toast title after a successful `game:restartWithCharacter` (restart vs. fresh launch when stopped). */
export function characterSwitchSuccessKey(wasRunning: boolean): TranslationKey {
  return wasRunning ? 'live.character.switchSuccessRunning' : 'live.character.switchSuccessLaunch';
}

/* ───────────────────────────── Chat helpers ───────────────────────────── */

export type BridgeChatChannel = 'all' | 'trade' | 'team' | 'guild' | 'alliance' | 'whisper' | 'local' | 'emote' | 'system' | 'other';
export const CHAT_CHANNELS: BridgeChatChannel[] = ['all', 'trade', 'team', 'guild', 'alliance', 'whisper', 'local', 'emote', 'system', 'other'];

export function normalizeChatChannel(channel: string | null | undefined): BridgeChatChannel {
  const c = String(channel ?? '').toLowerCase();
  return (CHAT_CHANNELS as string[]).includes(c) ? (c as BridgeChatChannel) : 'other';
}

export const CHAT_CHANNEL_KEYS: Record<BridgeChatChannel, TranslationKey> = {
  all: 'live.chat.ch.all',
  trade: 'live.chat.ch.trade',
  team: 'live.chat.ch.team',
  guild: 'live.chat.ch.guild',
  alliance: 'live.chat.ch.alliance',
  whisper: 'live.chat.ch.whisper',
  local: 'live.chat.ch.local',
  emote: 'live.chat.ch.emote',
  system: 'live.chat.ch.system',
  other: 'live.chat.ch.other',
};

/* ───────────────────────────── Event helpers ───────────────────────────── */

export const BRIDGE_EVENT_TYPES: BridgeEventType[] = [
  'map_change',
  'instance_start',
  'instance_end',
  'player_died',
  'player_respawned',
  'target_changed',
  'level_up',
  'skill_used',
  'chat_message',
  'dialogue',
  'loot',
  'other',
];

export function normalizeEventType(type: string | null | undefined): BridgeEventType {
  return typeof type === 'string' && (BRIDGE_EVENT_TYPES as string[]).includes(type) ? (type as BridgeEventType) : 'other';
}

export interface BridgeEventTextContext {
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  skillName?: (skillId: number) => string | null | undefined;
  entityName?: (entityId: number) => string | null | undefined;
}

function asNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function asText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

/**
 * Localized one-line description for a bridge event. Never throws on unknown types or missing fields.
 * Known skill ids resolve to catalog names; missing names fall back to "#<id>".
 */
export function describeBridgeEvent(ev: Pick<BridgeEvent, 'type' | 'data'>, ctx: BridgeEventTextContext): string {
  const { t } = ctx;
  const data = (ev.data ?? {}) as Record<string, unknown>;
  const type = normalizeEventType(ev.type);

  const targetLabel = (id: number | null): string => {
    if (id === null) return '';
    const resolved = ctx.entityName?.(id);
    return resolved && resolved.trim().length > 0 ? resolved.trim() : `#${id}`;
  };
  const skillLabel = (id: number | null): string => {
    if (id === null) return '';
    const resolved = ctx.skillName?.(id);
    return resolved && resolved.trim().length > 0 ? resolved.trim() : `#${id}`;
  };

  switch (type) {
    case 'map_change': {
      const mapId = asNumber(data.mapId);
      return mapId === null ? t('live.events.mapChangePlain') : t('live.events.mapChange', { mapId });
    }
    case 'instance_start': {
      const mapId = asNumber(data.mapId);
      return mapId === null ? t('live.events.instanceStartPlain') : t('live.events.instanceStart', { mapId });
    }
    case 'instance_end': {
      const mapId = asNumber(data.mapId);
      return mapId === null ? t('live.events.instanceEndPlain') : t('live.events.instanceEnd', { mapId });
    }
    case 'player_died':
      return t('live.events.playerDied');
    case 'player_respawned':
      return t('live.events.playerRespawned');
    case 'target_changed': {
      const targetId = asNumber(data.targetId);
      if (targetId === null) return t('live.events.targetCleared');
      return t('live.events.targetChanged', { name: targetLabel(targetId) });
    }
    case 'level_up': {
      const level = asNumber(data.level);
      return level === null ? t('live.events.levelUpPlain') : t('live.events.levelUp', { level });
    }
    case 'skill_used': {
      const skillId = asNumber(data.skillId);
      const targetId = asNumber(data.targetId);
      if (skillId === null) return t('live.events.skillUsedPlain');
      if (targetId !== null) {
        return t('live.events.skillUsedOn', { skill: skillLabel(skillId), target: targetLabel(targetId) });
      }
      return t('live.events.skillUsed', { skill: skillLabel(skillId) });
    }
    case 'chat_message': {
      const sender = asText(data.sender);
      const message = asText(data.message);
      if (sender && message) return t('live.events.chatMessage', { sender, message });
      if (message) return message;
      return t('live.events.chatMessagePlain');
    }
    case 'dialogue': {
      const dialogId = asNumber(data.dialogId);
      return dialogId === null ? t('live.events.dialoguePlain') : t('live.events.dialogue', { dialogId });
    }
    case 'loot': {
      const name = asText(data.name);
      const itemId = asNumber(data.itemId);
      if (name) return t('live.events.lootName', { name });
      if (itemId !== null) return t('live.events.lootId', { itemId });
      return t('live.events.lootPlain');
    }
    case 'other':
    default: {
      const kind = asText(data.kind);
      return kind ? t('live.events.otherKind', { kind }) : t('live.events.other');
    }
  }
}
