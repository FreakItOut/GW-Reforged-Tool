import type {
  LiveBuildContext,
  LiveBuildEntry,
  LiveCharacterInfo,
  LiveCharacterState,
  LiveHealth,
  LiveHealthEntry,
  LiveInstanceInfo,
  LiveInventoryInfo,
  LivePartyLoadout,
  LivePartyMember,
  LivePlayerInformation,
  LiveQuestLog,
  LiveTitleInfo,
} from '@shared/contracts';
import { isPlainObject } from '@shared/domain/util';

// ─────────────────────────────────────────────────────────────────────────────
// Normalization helpers for live game state payloads (exported for tests)
// ─────────────────────────────────────────────────────────────────────────────

function ciMap(obj: Record<string, unknown>): Map<string, unknown> {
  const map = new Map<string, unknown>();
  for (const key of Object.keys(obj)) map.set(key.toLowerCase(), obj[key]);
  return map;
}

/** Case-insensitive property lookup. */
export function getCi(obj: unknown, key: string): unknown {
  if (!isPlainObject(obj)) return undefined;
  const wanted = key.toLowerCase();
  for (const k of Object.keys(obj)) {
    if (k.toLowerCase() === wanted) return obj[k];
  }
  return undefined;
}

export function toNum(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return fallback;
}

export function toBool(value: unknown): boolean {
  return value === true;
}

export function toStr(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  return fallback;
}

/** Null-safe enum string: null/undefined/objects → `'unknown'` (never "null"/"undefined"). */
export function toEnumString(value: unknown): string {
  if (value === null || value === undefined) return 'unknown';
  if (typeof value === 'string') return value.length > 0 ? value : 'unknown';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'unknown';
  if (typeof value === 'boolean') return String(value);
  return 'unknown';
}

/** Validate the health endpoint response shape (`processId` + `entries`/`status`). */
export function isHealthResponse(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false;
  const m = ciMap(value);
  if (!m.has('processid')) return false;
  const entries = m.get('entries');
  const status = m.get('status');
  return isPlainObject(entries) || typeof status === 'string';
}

export function normalizeHealth(raw: Record<string, unknown>): LiveHealth {
  const m = ciMap(raw);
  const entries: LiveHealthEntry[] = [];
  const rawEntries = m.get('entries');
  if (isPlainObject(rawEntries)) {
    for (const [name, value] of Object.entries(rawEntries)) {
      if (!isPlainObject(value)) {
        entries.push({ name, status: 'unknown', description: '' });
        continue;
      }
      const vm = ciMap(value);
      entries.push({
        name,
        status: toEnumString(vm.get('status')),
        description: typeof vm.get('description') === 'string' ? (vm.get('description') as string) : '',
      });
    }
  } else if (Array.isArray(rawEntries)) {
    for (const entry of rawEntries) {
      if (!isPlainObject(entry)) continue;
      const em = ciMap(entry);
      entries.push({
        name: toStr(em.get('name'), 'unknown'),
        status: toEnumString(em.get('status')),
        description: typeof em.get('description') === 'string' ? (em.get('description') as string) : '',
      });
    }
  }
  return {
    processId: toNum(m.get('processid'), 0),
    status: toEnumString(m.get('status')),
    entries,
  };
}

const CHARACTER_STATE_NUMBER_KEYS: readonly (keyof LiveCharacterState)[] = [
  'currentExperience',
  'level',
  'currentLuxon',
  'currentKurzick',
  'currentImperial',
  'currentBalthazar',
  'maxLuxon',
  'maxKurzick',
  'maxImperial',
  'maxBalthazar',
  'totalLuxon',
  'totalKurzick',
  'totalImperial',
  'totalBalthazar',
  'currentHp',
  'maxHp',
  'currentEnergy',
  'maxEnergy',
  'primaryProfession',
  'secondaryProfession',
  'posX',
  'posY',
];

export function normalizePlayerState(raw: Record<string, unknown>): LiveCharacterState {
  const m = ciMap(raw);
  const state = {} as Record<keyof LiveCharacterState, number>;
  for (const key of CHARACTER_STATE_NUMBER_KEYS) {
    state[key] = toNum(m.get(key.toLowerCase()), 0);
  }
  return state as LiveCharacterState;
}

export function normalizeCharacter(raw: unknown): LiveCharacterInfo | null {
  if (!isPlainObject(raw)) return null;
  const m = ciMap(raw);
  const campaignRaw = m.get('campaign');
  const campaign: string | number =
    typeof campaignRaw === 'number' && Number.isFinite(campaignRaw)
      ? campaignRaw
      : typeof campaignRaw === 'string'
        ? campaignRaw
        : 'unknown';
  const mapRaw = m.get('map');
  const mapId = mapRaw !== undefined && mapRaw !== null ? toNum(mapRaw, 0) : toNum(m.get('mapid'), 0);
  return {
    uuid: toStr(m.get('uuid')),
    name: toStr(m.get('name')),
    primary: toNum(m.get('primary'), 0),
    secondary: toNum(m.get('secondary'), 0),
    campaign,
    mapId,
    level: toNum(m.get('level'), 0),
    pvp: toBool(m.get('pvp')),
  };
}

export function normalizeCharacterSelect(raw: Record<string, unknown>): {
  currentCharacter: LiveCharacterInfo | null;
  characters: LiveCharacterInfo[];
} {
  const m = ciMap(raw);
  const listRaw = m.get('characternames');
  const characters: LiveCharacterInfo[] = [];
  if (Array.isArray(listRaw)) {
    for (const item of listRaw) {
      const parsed = normalizeCharacter(item);
      if (parsed) characters.push(parsed);
    }
  }
  const currentRaw = m.get('currentcharacter');
  let currentCharacter: LiveCharacterInfo | null = null;
  if (isPlainObject(currentRaw)) {
    currentCharacter = normalizeCharacter(currentRaw);
  } else if (typeof currentRaw === 'string' && currentRaw.length > 0) {
    currentCharacter = characters.find((c) => c.uuid === currentRaw || c.name === currentRaw) ?? null;
  }
  return { currentCharacter, characters };
}

export function normalizePlayerInfo(raw: Record<string, unknown>): LivePlayerInformation {
  const m = ciMap(raw);
  return {
    uuid: toStr(m.get('uuid')),
    email: toStr(m.get('email')),
    characterName: toStr(m.get('charactername')),
    accountName: toStr(m.get('accountname')),
    wins: toNum(m.get('wins')),
    losses: toNum(m.get('losses')),
    rating: toNum(m.get('rating')),
    qualifierPoints: toNum(m.get('qualifierpoints')),
    rank: toNum(m.get('rank')),
    tournamentRewardPoints: toNum(m.get('tournamentrewardpoints')),
  };
}

export function normalizeLogin(raw: Record<string, unknown>): { email: string; characterName: string } {
  const m = ciMap(raw);
  return { email: toStr(m.get('email')), characterName: toStr(m.get('charactername')) };
}

export function normalizeInstance(raw: Record<string, unknown>): LiveInstanceInfo {
  const m = ciMap(raw);
  return {
    mapId: toNum(m.get('mapid')),
    districtNumber: toNum(m.get('districtnumber')),
    foesKilled: toNum(m.get('foeskilled')),
    foesToKill: toNum(m.get('foestokill')),
    type: toEnumString(m.get('type')),
    districtRegion: toEnumString(m.get('districtregion')),
    language: toEnumString(m.get('language')),
    campaign: toEnumString(m.get('campaign')),
    continent: toEnumString(m.get('continent')),
    region: toEnumString(m.get('region')),
    difficulty: toEnumString(m.get('difficulty')),
  };
}

export function normalizeTitle(raw: Record<string, unknown>): LiveTitleInfo {
  const m = ciMap(raw);
  const nameCandidate = m.get('titlename') ?? m.get('name');
  const titleName = typeof nameCandidate === 'string' && nameCandidate.trim().length > 0 ? nameCandidate.trim() : null;
  return {
    id: toNum(m.get('id')),
    titleName,
    isPercentage: toBool(m.get('ispercentage')),
    currentPoints: toNum(m.get('currentpoints')),
    pointsForCurrentRank: toNum(m.get('pointsforcurrentrank')),
    pointsForNextRank: toNum(m.get('pointsfornextrank')),
    tierNumber: toNum(m.get('tiernumber')),
    maxTierNumber: toNum(m.get('maxtiernumber')),
  };
}

export function normalizeBuildContext(raw: Record<string, unknown>): LiveBuildContext {
  const m = ciMap(raw);
  const skillsRaw = m.get('unlockedcharacterskills');
  const skills: number[] = [];
  if (Array.isArray(skillsRaw)) {
    for (const entry of skillsRaw) {
      if (typeof entry === 'number' && Number.isFinite(entry)) skills.push(entry);
      else if (typeof entry === 'string' && entry.trim() !== '' && Number.isFinite(Number(entry))) skills.push(Number(entry));
    }
  }
  return {
    primaryProfessionId: toNum(m.get('primaryprofessionid')),
    unlockedProfessions: toNum(m.get('unlockedprofessions')),
    unlockedCharacterSkills: skills,
  };
}

export function normalizeQuestLog(raw: Record<string, unknown>): LiveQuestLog {
  const m = ciMap(raw);
  const questsRaw = m.get('quests');
  const quests: { questId: number; mapFrom: number }[] = [];
  if (Array.isArray(questsRaw)) {
    for (const quest of questsRaw) {
      if (!isPlainObject(quest)) continue;
      const qm = ciMap(quest);
      quests.push({ questId: toNum(qm.get('questid')), mapFrom: toNum(qm.get('mapfrom')) });
    }
  }
  return { currentQuestId: toNum(m.get('currentquestid')), quests };
}

export function normalizeBuildEntry(raw: unknown): LiveBuildEntry {
  if (!isPlainObject(raw)) return { primary: 0, secondary: 0, attributes: [], skills: [] };
  const m = ciMap(raw);
  const attrsRaw = m.get('attributes');
  const attributes: { id: number; basePoints: number; totalPoints: number }[] = [];
  if (Array.isArray(attrsRaw)) {
    for (const attr of attrsRaw) {
      if (!isPlainObject(attr)) continue;
      const am = ciMap(attr);
      attributes.push({
        id: toNum(am.get('id')),
        basePoints: toNum(am.get('basepoints')),
        totalPoints: toNum(am.get('totalpoints')),
      });
    }
  }
  const skillsRaw = m.get('skills');
  const skills: number[] = [];
  if (Array.isArray(skillsRaw)) {
    for (const skill of skillsRaw) {
      if (typeof skill === 'number' && Number.isFinite(skill)) skills.push(skill);
      else if (typeof skill === 'string' && skill.trim() !== '' && Number.isFinite(Number(skill))) skills.push(Number(skill));
    }
  }
  return {
    primary: toNum(m.get('primary')),
    secondary: toNum(m.get('secondary')),
    attributes,
    skills,
  };
}

export function normalizePartyLoadout(raw: Record<string, unknown>): LivePartyLoadout {
  const m = ciMap(raw);
  const entriesRaw = m.get('entries');
  const entries: LivePartyMember[] = [];
  if (Array.isArray(entriesRaw)) {
    for (const entry of entriesRaw) {
      if (!isPlainObject(entry)) continue;
      const em = ciMap(entry);
      entries.push({
        heroId: toNum(em.get('heroid')),
        heroBehavior: toEnumString(em.get('herobehavior')),
        build: normalizeBuildEntry(em.get('build')),
      });
    }
  }
  return { entries };
}

export function normalizeInventory(raw: Record<string, unknown>): LiveInventoryInfo {
  const m = ciMap(raw);
  const bagsRaw = m.get('bags');
  const bags: { type: string; itemCount: number }[] = [];
  let itemCount = 0;
  if (Array.isArray(bagsRaw)) {
    for (const bag of bagsRaw) {
      if (!isPlainObject(bag)) continue;
      const bm = ciMap(bag);
      const items = bm.get('items');
      const count = Array.isArray(items) ? items.length : toNum(bm.get('itemcount'), 0);
      itemCount += count;
      bags.push({ type: toEnumString(bm.get('bagtype') ?? bm.get('type')), itemCount: count });
    }
  }
  return { bagCount: bags.length, itemCount, bags };
}
