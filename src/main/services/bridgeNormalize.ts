import type {
  BridgeCapability,
  BridgeChatMessage,
  BridgeEntities,
  BridgeInventoryItem,
  BridgeEntity,
  BridgeEntityEffect,
  BridgeEntityType,
  BridgeEvent,
  BridgeEventType,
  BridgeFriend,
  BridgeGuildMember,
  BridgeHealth,
  BridgeMetrics,
  BridgeSkillSlot,
  BridgeSkillbar,
  BridgeSnapshot,
  BridgeSocial,
  LiveCharacterInfo,
  LivePartyLoadout,
} from '@shared/contracts';
import { isPlainObject } from '@shared/domain/util';
import {
  normalizeBuildEntry,
  normalizeBuildContext,
  normalizeCharacter,
  normalizeCharacterSelect,
  normalizeInstance,
  normalizeInventory,
  normalizeLogin,
  normalizePartyLoadout,
  normalizePlayerInfo,
  normalizePlayerState,
  normalizeQuestLog,
  normalizeTitle,
  toBool,
  toEnumString,
  toNum,
  toStr,
} from './liveNormalize';

export const BRIDGE_CAPABILITIES: readonly BridgeCapability[] = Object.freeze([
  'state',
  'character-select',
  'build',
  'party',
  'inventory',
  'entities',
  'target',
  'skillbar',
  'events',
  'chat',
  'social',
  'metrics',
  'actions',
]);

export const BRIDGE_EVENT_TYPES: readonly BridgeEventType[] = Object.freeze([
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
]);

export const BRIDGE_ENTITY_TYPES: readonly BridgeEntityType[] = Object.freeze([
  'player',
  'ally',
  'enemy',
  'npc',
  'item',
  'gadget',
  'unknown',
]);

export function normalizeBridgeCapabilities(raw: unknown): BridgeCapability[] {
  if (!Array.isArray(raw)) return [];
  const out: BridgeCapability[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    if ((BRIDGE_CAPABILITIES as readonly string[]).includes(item) && !out.includes(item as BridgeCapability)) {
      out.push(item as BridgeCapability);
    }
  }
  return out;
}

export function normalizeBridgeHealth(raw: unknown): (BridgeHealth & { ok: boolean; error: string | null }) | null {
  if (!isPlainObject(raw)) return null;
  const ok = raw.ok === true;
  const capabilities = normalizeBridgeCapabilities(raw.capabilities);
  const health = {
    ok,
    processId: toNum(raw.processId, 0),
    protocol: toNum(raw.protocol, 0),
    bridgeVersion: toStr(raw.bridgeVersion),
    gwcaVersion: typeof raw.gwcaVersion === 'string' && raw.gwcaVersion.length > 0 ? raw.gwcaVersion : null,
    capabilities,
    startedAt: toStr(raw.startedAt),
    error: typeof raw.error === 'string' && raw.error.length > 0 ? raw.error : null,
  };
  return health;
}

export function normalizeBridgeCharacterSelect(raw: Record<string, unknown>): {
  currentCharacter: LiveCharacterInfo | null;
  characters: LiveCharacterInfo[];
} {
  // Bridge wire shape uses `characters`; accept the `characterNames` alias as a fallback.
  const listRaw = Array.isArray(raw.characters) ? raw.characters : Array.isArray(raw.characterNames) ? raw.characterNames : [];
  const characters: LiveCharacterInfo[] = [];
  for (const item of listRaw) {
    const parsed = normalizeCharacter(item);
    if (parsed) characters.push(parsed);
  }
  const currentRaw = raw.currentCharacter;
  let currentCharacter: LiveCharacterInfo | null = null;
  if (isPlainObject(currentRaw)) currentCharacter = normalizeCharacter(currentRaw);
  else if (typeof currentRaw === 'string' && currentRaw.length > 0) {
    currentCharacter = characters.find((c) => c.uuid === currentRaw || c.name === currentRaw) ?? null;
  }
  return { currentCharacter, characters };
}

function optionalNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

export function normalizeBridgeEntity(raw: unknown): BridgeEntity | null {
  if (!isPlainObject(raw)) return null;
  const id = toNum(raw.id, -1);
  if (!Number.isFinite(id) || id < 0) return null;
  const typeRaw = typeof raw.type === 'string' ? raw.type : 'unknown';
  const entityType: BridgeEntityType = (BRIDGE_ENTITY_TYPES as readonly string[]).includes(typeRaw)
    ? (typeRaw as BridgeEntityType)
    : 'unknown';
  const effects: BridgeEntityEffect[] = [];
  if (Array.isArray(raw.effects)) {
    for (const eff of raw.effects) {
      if (!isPlainObject(eff)) continue;
      const skillId = optionalNumber(eff.skillId);
      if (skillId === null) continue;
      effects.push({ skillId, remainingMs: optionalNumber(eff.remainingMs) });
    }
  }
  return {
    id,
    type: entityType,
    name: typeof raw.name === 'string' && raw.name.length > 0 ? raw.name : null,
    primary: optionalNumber(raw.primary),
    secondary: optionalNumber(raw.secondary),
    level: optionalNumber(raw.level),
    hp: optionalNumber(raw.hp),
    maxHp: optionalNumber(raw.maxHp),
    x: toNum(raw.x, 0),
    y: toNum(raw.y, 0),
    distance: Math.max(0, toNum(raw.distance, 0)),
    alive: toBool(raw.alive),
    effects: effects.slice(0, 32),
  };
}

export function normalizeBridgeEntities(raw: unknown, fallbackRange: number, nowIso: string): BridgeEntities | null {
  if (!isPlainObject(raw)) return null;
  const entitiesRaw = Array.isArray(raw.entities) ? raw.entities : [];
  const entities: BridgeEntity[] = [];
  for (const item of entitiesRaw) {
    const parsed = normalizeBridgeEntity(item);
    if (parsed) entities.push(parsed);
  }
  const targetRaw = optionalNumber(raw.targetId);
  return {
    targetId: targetRaw !== null && targetRaw > 0 ? targetRaw : null,
    entities,
    totalCount: Math.max(0, toNum(raw.totalCount, entities.length)),
    range: Math.max(0, toNum(raw.range, fallbackRange)),
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt.length > 0 ? raw.updatedAt : nowIso,
  };
}

export function normalizeBridgeSkillbar(raw: unknown, nowIso: string): BridgeSkillbar | null {
  if (!isPlainObject(raw)) return null;
  if (!Array.isArray(raw.slots)) return null;
  const slots: BridgeSkillSlot[] = [];
  for (const item of raw.slots) {
    if (!isPlainObject(item)) continue;
    const slot = optionalNumber(item.slot);
    if (slot === null || slot < 1 || slot > 8) continue;
    slots.push({
      slot,
      skillId: Math.max(0, toNum(item.skillId, 0)),
      rechargeRemainingMs: optionalNumber(item.rechargeRemainingMs),
    });
  }
  slots.sort((a, b) => a.slot - b.slot);
  return {
    slots: slots.slice(0, 8),
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt.length > 0 ? raw.updatedAt : nowIso,
  };
}

export function normalizeBridgeMetrics(raw: unknown, nowIso: string): BridgeMetrics | null {
  if (!isPlainObject(raw)) return null;
  return {
    pingMs: optionalNumber(raw.pingMs),
    gameThreadHz: optionalNumber(raw.gameThreadHz),
    uptimeSeconds: Math.max(0, toNum(raw.uptimeSeconds, 0)),
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt.length > 0 ? raw.updatedAt : nowIso,
  };
}

export function normalizeBridgeSocial(raw: unknown, nowIso: string): BridgeSocial | null {
  if (!isPlainObject(raw)) return null;
  let guild: { name: string; tag: string } | null = null;
  if (isPlainObject(raw.guild)) {
    guild = { name: toStr(raw.guild.name), tag: toStr(raw.guild.tag) };
  }
  const members: BridgeGuildMember[] = [];
  if (Array.isArray(raw.members)) {
    for (const item of raw.members) {
      if (!isPlainObject(item)) continue;
      members.push({
        name: toStr(item.name),
        rank: optionalNumber(item.rank),
        online: typeof item.online === 'boolean' ? item.online : null,
      });
      if (members.length >= 200) break;
    }
  }
  const friends: BridgeFriend[] = [];
  if (Array.isArray(raw.friends)) {
    for (const item of raw.friends) {
      if (!isPlainObject(item)) continue;
      friends.push({ name: toStr(item.name), online: toBool(item.online) });
      if (friends.length >= 200) break;
    }
  }
  return {
    guild,
    members,
    friends,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt.length > 0 ? raw.updatedAt : nowIso,
  };
}

export function normalizeBridgeEvent(raw: unknown): BridgeEvent | null {
  if (!isPlainObject(raw)) return null;
  const seq = optionalNumber(raw.seq);
  if (seq === null || seq < 0) return null;
  const typeRaw = toStr(raw.type, 'other');
  const type: BridgeEventType = (BRIDGE_EVENT_TYPES as readonly string[]).includes(typeRaw)
    ? (typeRaw as BridgeEventType)
    : 'other';
  const data: BridgeEvent['data'] = {};
  if (isPlainObject(raw.data)) {
    for (const [key, value] of Object.entries(raw.data)) {
      if (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean' || value === null) {
        data[key] = value;
      }
    }
  }
  return {
    seq,
    type,
    timestampMs: Math.max(0, toNum(raw.timestampMs, 0)),
    data,
  };
}

export function normalizeBridgeChat(raw: unknown): BridgeChatMessage | null {
  if (!isPlainObject(raw)) return null;
  const seq = optionalNumber(raw.seq);
  if (seq === null || seq < 0) return null;
  return {
    seq,
    channel: toStr(raw.channel, 'other') || 'other',
    sender: toStr(raw.sender),
    message: toStr(raw.message),
    timestampMs: Math.max(0, toNum(raw.timestampMs, 0)),
  };
}

/** Shared live-state normalisers used for bridge Stufe-1 payloads. */
export const bridgeNormalizers = {
  playerState: normalizePlayerState,
  login: normalizeLogin,
  characterSelectFallback: normalizeCharacterSelect,
  playerInfo: normalizePlayerInfo,
  instance: normalizeInstance,
  title: normalizeTitle,
  buildContext: normalizeBuildContext,
  buildEntry: normalizeBuildEntry,
  questLog: normalizeQuestLog,
  party: normalizePartyLoadout,
  inventory: normalizeInventory,
  toEnumString,
};

export type BridgeRawParty = Record<string, unknown>;

export function normalizeBridgeParty(raw: unknown): LivePartyLoadout | null {
  if (!isPlainObject(raw)) return null;
  return normalizePartyLoadout(raw);
}

/**
 * Inventory items from the bridge `/inventory` wire shape. Every item slot becomes
 * `{ name, quantity }`; items without a usable name are kept with `name: null` so the UI can
 * show a placeholder instead of losing the slot. Plain names are trimmed, quantities default to
 * 1 and positive fractions are truncated. The list is capped at 100 items; returns null when the
 * payload has no usable items (keeps the summary shape in `inventory` unchanged).
 */
export function normalizeBridgeInventoryItems(raw: unknown): BridgeInventoryItem[] | null {
  if (!isPlainObject(raw) || !Array.isArray(raw.bags)) return null;
  const items: BridgeInventoryItem[] = [];
  for (const bag of raw.bags) {
    if (!isPlainObject(bag) || !Array.isArray(bag.items)) continue;
    for (const item of bag.items) {
      if (!isPlainObject(item)) continue;
      const rawName = typeof item.name === 'string' ? item.name.trim() : '';
      const name = rawName.length > 0 ? rawName : null;
      const qtyRaw = optionalNumber(item.quantity);
      const quantity = qtyRaw !== null && qtyRaw > 0 ? Math.max(1, Math.trunc(qtyRaw)) : 1;
      items.push({ name, quantity });
      if (items.length >= 100) return items;
    }
  }
  return items.length > 0 ? items : null;
}

export function emptyBridgeSnapshotData(): Omit<BridgeSnapshot, 'status' | 'health' | 'updatedAt'> {
  return {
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
  };
}
