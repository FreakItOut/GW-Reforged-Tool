import { describe, expect, it } from 'vitest';
import {
  getCi,
  isHealthResponse,
  normalizeBuildContext,
  normalizeCharacter,
  normalizeCharacterSelect,
  normalizeHealth,
  normalizeInstance,
  normalizeInventory,
  normalizeLogin,
  normalizePartyLoadout,
  normalizePlayerInfo,
  normalizePlayerState,
  normalizeQuestLog,
  normalizeTitle,
  toEnumString,
} from '../../src/main/services/liveNormalize';

describe('live normalization helpers', () => {
  it('looks up keys case-insensitively and stringifies enums null-safely', () => {
    expect(getCi({ CurrentHp: 5, currentEnergy: 6 }, 'currentHp')).toBe(5);
    expect(getCi({ currentEnergy: 6 }, 'CURRENTENERGY')).toBe(6);
    expect(getCi(null, 'x')).toBeUndefined();
    expect(getCi({ a: 1 }, 'b')).toBeUndefined();
    expect(toEnumString('Healthy')).toBe('Healthy');
    expect(toEnumString(2)).toBe('2');
    expect(toEnumString(0)).toBe('0');
    expect(toEnumString(null)).toBe('unknown');
    expect(toEnumString(undefined)).toBe('unknown');
    expect(toEnumString('')).toBe('unknown');
    expect(toEnumString({ a: 1 })).toBe('unknown');
  });

  it('validates the health response shape ({processId} + entries/status)', () => {
    expect(isHealthResponse({ processId: 1, status: 'Healthy', entries: {} })).toBe(true);
    expect(isHealthResponse({ ProcessId: 1, Entries: {} })).toBe(true);
    expect(isHealthResponse({ processId: 1 })).toBe(false);
    expect(isHealthResponse({ entries: {} })).toBe(false);
    expect(isHealthResponse({ hello: 'world' })).toBe(false);
    expect(isHealthResponse([1, 2])).toBe(false);
    expect(isHealthResponse(null)).toBe(false);
  });

  it('normalizes health (entries dict → named entries)', () => {
    const health = normalizeHealth({
      processId: 4242,
      status: 'Unhealthy',
      entries: {
        game: { status: 'Unhealthy', description: 'No game' },
        empty: null,
      },
    });
    expect(health).toEqual({
      processId: 4242,
      status: 'Unhealthy',
      entries: [
        { name: 'game', status: 'Unhealthy', description: 'No game' },
        { name: 'empty', status: 'unknown', description: '' },
      ],
    });
    expect(normalizeHealth({ ProcessId: '12', Status: null }).entries).toEqual([]);
    expect(normalizeHealth({ processId: 1, entries: [{ name: 'a', status: 'Healthy' }] }).entries).toEqual([
      { name: 'a', status: 'Healthy', description: '' },
    ]);
  });

  it('normalizes player state regardless of casing and defaults missing fields to 0', () => {
    const state = normalizePlayerState({
      CurrentHp: 480.5,
      MAXHP: 600,
      currentEnergy: 32.5,
      MaxEnergy: 42,
      CurrentExperience: 1000,
      Level: 20,
      currentLuxon: 1,
      currentKurzick: 2,
      currentImperial: 3,
      currentBalthazar: 4,
      maxLuxon: 5,
      maxKurzick: 6,
      maxImperial: 7,
      maxBalthazar: 8,
      totalLuxon: 9,
      totalKurzick: 10,
      totalImperial: 11,
      totalBalthazar: 12,
      primaryProfession: 1,
      secondaryProfession: 3,
      posX: -1.5,
      posY: 2.25,
    });
    expect(state.currentHp).toBe(480.5);
    expect(state.maxHp).toBe(600);
    expect(state.currentEnergy).toBe(32.5);
    expect(state.posY).toBe(2.25);
    const sparse = normalizePlayerState({ level: 5 });
    expect(sparse.level).toBe(5);
    expect(sparse.currentHp).toBe(0);
    expect(sparse.totalBalthazar).toBe(0);
    expect(Object.keys(sparse)).toHaveLength(22);
  });

  it('normalizes characters: `map` → mapId with mapId fallback, campaign, pvp', () => {
    expect(
      normalizeCharacter({ Uuid: 'u-1', Name: 'Hero', Primary: 1, Secondary: 3, Campaign: 0, Map: 140, Level: 20, Pvp: false }),
    ).toEqual({ uuid: 'u-1', name: 'Hero', primary: 1, secondary: 3, campaign: 0, mapId: 140, level: 20, pvp: false });
    expect(normalizeCharacter({ uuid: 'u-2', name: 'Alt', mapId: 777, campaign: 'Nightfall' })).toMatchObject({
      mapId: 777,
      campaign: 'Nightfall',
      pvp: false,
    });
    // map wins over mapId when both are present
    expect(normalizeCharacter({ uuid: 'u-3', name: 'X', map: 5, mapId: 999 })?.mapId).toBe(5);
    // missing campaign → 'unknown'
    expect(normalizeCharacter({ uuid: 'u-4', name: 'Y' })?.campaign).toBe('unknown');
    expect(normalizeCharacter(null)).toBeNull();
    expect(normalizeCharacter('nope')).toBeNull();
  });

  it('normalizes character-select with currentCharacter and characterNames', () => {
    const parsed = normalizeCharacterSelect({
      currentCharacter: { uuid: 'u-1', name: 'Hero', map: 140 },
      characterNames: [
        { uuid: 'u-1', name: 'Hero', map: 140 },
        { uuid: 'u-2', name: 'Alt' },
      ],
    });
    expect(parsed.currentCharacter?.name).toBe('Hero');
    expect(parsed.characters.map((c) => c.uuid)).toEqual(['u-1', 'u-2']);

    // currentCharacter given as a uuid string resolves from the list.
    const byId = normalizeCharacterSelect({ currentCharacter: 'u-2', characterNames: [{ uuid: 'u-2', name: 'Alt' }] });
    expect(byId.currentCharacter?.name).toBe('Alt');
    expect(normalizeCharacterSelect({}).currentCharacter).toBeNull();
    expect(normalizeCharacterSelect({ currentCharacter: 'missing', characterNames: [] }).currentCharacter).toBeNull();
  });

  it('normalizes title: titleName stays null unless a non-empty name is supplied', () => {
    const base = { id: 7, isPercentage: true, currentPoints: 100, pointsForCurrentRank: 50, pointsForNextRank: 200, tierNumber: 2, maxTierNumber: 5 };
    expect(normalizeTitle(base)).toEqual({
      id: 7,
      titleName: null,
      isPercentage: true,
      currentPoints: 100,
      pointsForCurrentRank: 50,
      pointsForNextRank: 200,
      tierNumber: 2,
      maxTierNumber: 5,
    });
    expect(normalizeTitle({ ...base, titleName: '  Kind of a Big Deal  ' }).titleName).toBe('Kind of a Big Deal');
    expect(normalizeTitle({ ...base, name: 'Legendary' }).titleName).toBe('Legendary');
    expect(normalizeTitle({ ...base, titleName: '   ' }).titleName).toBeNull();
    expect(normalizeTitle({ ...base, titleName: 42 }).titleName).toBeNull();
  });

  it('normalizes instance info with null-safe enum strings', () => {
    const info = normalizeInstance({
      MapId: 140,
      DistrictNumber: 2,
      FoesKilled: 5,
      FoesToKill: 10,
      Type: 3,
      DistrictRegion: 'America',
      Language: null,
      Campaign: 'Prophecies',
      Continent: undefined,
      Region: 'Kryta',
      Difficulty: 0,
    });
    expect(info).toEqual({
      mapId: 140,
      districtNumber: 2,
      foesKilled: 5,
      foesToKill: 10,
      type: '3',
      districtRegion: 'America',
      language: 'unknown',
      campaign: 'Prophecies',
      continent: 'unknown',
      region: 'Kryta',
      difficulty: '0',
    });
  });

  it('normalizes build context, quest log, party loadout, inventory, info and login', () => {
    expect(normalizeBuildContext({ primaryProfessionId: 1, unlockedProfessions: 5, unlockedCharacterSkills: [1, 2, '3', 'x'] })).toEqual({
      primaryProfessionId: 1,
      unlockedProfessions: 5,
      unlockedCharacterSkills: [1, 2, 3],
    });
    expect(normalizeQuestLog({ currentQuestId: 42, quests: [{ questId: 1, mapFrom: 10 }, 'bad', { questId: '2', mapFrom: 20 }] })).toEqual({
      currentQuestId: 42,
      quests: [{ questId: 1, mapFrom: 10 }, { questId: 2, mapFrom: 20 }],
    });
    expect(
      normalizePartyLoadout({
        entries: [{ heroId: 1, heroBehavior: 2, build: { primary: 2, secondary: 1, attributes: [{ id: 17, basePoints: 10, totalPoints: 12 }], skills: [1, 2, 3] } }, { heroId: 5, heroBehavior: null, build: null }],
      }),
    ).toEqual({
      entries: [
        { heroId: 1, heroBehavior: '2', build: { primary: 2, secondary: 1, attributes: [{ id: 17, basePoints: 10, totalPoints: 12 }], skills: [1, 2, 3] } },
        { heroId: 5, heroBehavior: 'unknown', build: { primary: 0, secondary: 0, attributes: [], skills: [] } },
      ],
    });
    expect(normalizePartyLoadout({})).toEqual({ entries: [] });
    expect(
      normalizeInventory({
        bags: [
          { bagType: 'Inventory', items: [{}, {}] },
          { bagType: null, items: [{}] },
          { bagType: 'X', itemCount: 4 },
        ],
      }),
    ).toEqual({
      bagCount: 3,
      itemCount: 7,
      bags: [
        { type: 'Inventory', itemCount: 2 },
        { type: 'unknown', itemCount: 1 },
        { type: 'X', itemCount: 4 },
      ],
    });
    expect(normalizeInventory({})).toEqual({ bagCount: 0, itemCount: 0, bags: [] });
    expect(normalizePlayerInfo({ Uuid: 'p', Email: 'e', CharacterName: 'C', AccountName: 'A', Wins: 1, Losses: 2, Rating: 3, QualifierPoints: 4, Rank: 5, TournamentRewardPoints: 6 })).toEqual({
      uuid: 'p',
      email: 'e',
      characterName: 'C',
      accountName: 'A',
      wins: 1,
      losses: 2,
      rating: 3,
      qualifierPoints: 4,
      rank: 5,
      tournamentRewardPoints: 6,
    });
    expect(normalizeLogin({ Email: 'a@b.c', CharacterName: 'Hero' })).toEqual({ email: 'a@b.c', characterName: 'Hero' });
    expect(normalizeLogin({})).toEqual({ email: '', characterName: '' });
  });
});
