import { describe, expect, it } from 'vitest';
import type {
  AppConfig,
  BootstrapPayload,
  BridgeCapability,
  BridgeChatMessage,
  BridgeEntity,
  BridgeEvent,
  BridgeSnapshot,
  BridgeStatus,
} from '@shared/contracts';
import { translate } from '@renderer/i18n';
import { de } from '@renderer/i18n/de';
import { en } from '@renderer/i18n/en';
import { formatWhole } from '@renderer/lib/format';
import {
  BRIDGE_STUFE1_CAPS,
  BRIDGE_STUFE2_CAPS,
  behaviorLabel,
  cleanEnum,
  countCapabilities,
  createEmptyBridgeSnapshot,
  describeBridgeEvent,
  filterEntities,
  formatCooldownSeconds,
  hasCapability,
  missingLiveCards,
  normalizeChatChannel,
  normalizeEventType,
  selectLiveProvider,
  sortEntitiesByDistance,
  visibleLiveCards,
} from '@renderer/lib/live';
import { MAX_BRIDGE_RING, appendBridgeRing, mergeBridgeRing, useAppStore } from '@renderer/store';

const tDe = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('de', key, vars);
const tEn = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);

const ALL_CAPS: BridgeCapability[] = [...BRIDGE_STUFE1_CAPS, ...BRIDGE_STUFE2_CAPS];

function status(state: BridgeStatus['state'], capabilities: BridgeCapability[] = []): BridgeStatus {
  return {
    state,
    baseUrl: state === 'connected' ? 'http://127.0.0.1:5181' : null,
    port: state === 'connected' ? 5181 : null,
    pid: state === 'connected' ? 4321 : null,
    protocol: state === 'connected' ? 1 : null,
    bridgeVersion: state === 'connected' ? '1.0.0' : null,
    gwcaVersion: state === 'connected' ? '4.13.1' : null,
    capabilities,
    lastCheckedAt: '2026-12-24T18:00:00.000Z',
    error: null,
  };
}

const SESSION_STARTED_AT = '2026-12-24T17:00:00.000Z';
const SESSION_STARTED_AT_RESTART = '2026-12-24T18:30:00.000Z';
/** Frame timestamps sit inside the default session (after its startedAt, before the restart time). */
const FRAME_BASE_MS = Date.parse('2026-12-24T17:05:00.000Z');

function bridgeSnapshot(opts: {
  state?: BridgeStatus['state'];
  processId?: number | null;
  /** `null` omits startedAt (legacy/partial health) so the store falls back to the pid. */
  startedAt?: string | null;
  events?: BridgeEvent[];
  chat?: BridgeChatMessage[];
  updatedAt?: string | null;
} = {}): BridgeSnapshot {
  const state = opts.state ?? 'connected';
  const base = createEmptyBridgeSnapshot(status(state, state === 'connected' ? ALL_CAPS : []));
  return {
    ...base,
    health:
      state === 'connected'
        ? {
            processId: opts.processId === undefined ? 4321 : (opts.processId as number),
            protocol: 1,
            bridgeVersion: '1.0.0',
            gwcaVersion: '4.13.1',
            capabilities: [...ALL_CAPS],
            startedAt: opts.startedAt === undefined ? SESSION_STARTED_AT : (opts.startedAt ?? ''),
          }
        : null,
    events: opts.events ?? [],
    chat: opts.chat ?? [],
    updatedAt: opts.updatedAt === undefined ? (state === 'connected' ? '2026-12-24T18:00:00.000Z' : null) : opts.updatedAt,
  };
}

const ev = (seq: number, type: BridgeEvent['type'] = 'other', data: BridgeEvent['data'] = {}, timestampMs = FRAME_BASE_MS + seq * 1000): BridgeEvent => ({
  seq,
  type,
  timestampMs,
  data,
});

const chat = (seq: number, message = `msg ${seq}`, timestampMs = FRAME_BASE_MS + seq * 1000): BridgeChatMessage => ({
  seq,
  channel: 'local',
  sender: 'Tester',
  message,
  timestampMs,
});

const ent = (id: number, type: BridgeEntity['type'], name: string | null, distance: number): BridgeEntity => ({
  id,
  type,
  name,
  primary: null,
  secondary: null,
  level: null,
  hp: null,
  maxHp: null,
  x: 0,
  y: 0,
  distance,
  alive: true,
  effects: [],
});

/** Built at runtime so the removed provider name never appears as a literal in tests. */
const LEGACY_PROVIDER = ['day', 'break'].join('');

/** Builders for the removed legacy provider ids (kept out of the type system on purpose). */
const legacyMode = (id: string) => id as never;

/* ───────────────────────────── Provider selection ───────────────────────────── */

describe('selectLiveProvider (api.mode rules)', () => {
  it('bridge mode uses ReforgedBridge when connected', () => {
    expect(selectLiveProvider('bridge', 'connected')).toEqual({
      mode: 'bridge',
      provider: 'bridge',
      bridgeAllowed: true,
      bridgeConnected: true,
    });
  });

  it('bridge mode stays offline for scanning/error/unavailable/unknown states', () => {
    for (const state of ['scanning', 'error', 'unavailable'] as const) {
      expect(selectLiveProvider('bridge', state)).toEqual({
        mode: 'bridge',
        provider: 'none',
        bridgeAllowed: true,
        bridgeConnected: false,
      });
    }
    expect(selectLiveProvider('bridge', undefined)).toEqual({ mode: 'bridge', provider: 'none', bridgeAllowed: true, bridgeConnected: false });
  });

  it('off disables the bridge even when the reported status says connected', () => {
    for (const state of ['connected', 'scanning', 'error', 'unavailable'] as const) {
      expect(selectLiveProvider('off', state)).toEqual({
        mode: 'off',
        provider: 'none',
        bridgeAllowed: false,
        bridgeConnected: false,
      });
    }
  });

  it('treats missing or unknown modes as bridge (legacy provider modes are gone)', () => {
    expect(selectLiveProvider(undefined, 'connected')).toEqual({ mode: 'bridge', provider: 'bridge', bridgeAllowed: true, bridgeConnected: true });
    expect(selectLiveProvider('nonsense' as never, 'connected').mode).toBe('bridge');
    expect(selectLiveProvider('nonsense' as never, 'connected').provider).toBe('bridge');
    // A legacy provider id no longer selects a separate data source; it degrades to the own-API bridge mode.
    expect(selectLiveProvider(legacyMode(LEGACY_PROVIDER), 'connected')).toMatchObject({ mode: 'bridge', provider: 'bridge', bridgeConnected: true });
    expect(selectLiveProvider(legacyMode(LEGACY_PROVIDER), 'unavailable')).toMatchObject({ mode: 'bridge', provider: 'none', bridgeConnected: false });
  });

  it('treats config.api.bridge.enabled === false as unavailable regardless of the reported bridge state', () => {
    for (const state of ['connected', 'scanning', 'error', 'unavailable'] as const) {
      expect(selectLiveProvider('bridge', state, false)).toEqual({
        mode: 'bridge',
        provider: 'none',
        bridgeAllowed: false,
        bridgeConnected: false,
      });
    }
    // Enabled (explicit or default) keeps the bridge preferred.
    expect(selectLiveProvider('bridge', 'connected', true)).toMatchObject({ provider: 'bridge', bridgeAllowed: true, bridgeConnected: true });
    expect(selectLiveProvider('bridge', 'connected').provider).toBe('bridge');
    // Mode off stays disabled regardless of the flag.
    expect(selectLiveProvider('off', 'connected', true).provider).toBe('none');
  });
});

/* ───────────────────────────── Capability gating ───────────────────────────── */

describe('capability gating', () => {
  it('checks capabilities null-safely', () => {
    expect(hasCapability(status('connected', ['chat', 'state']), 'chat')).toBe(true);
    expect(hasCapability(status('connected', ['chat', 'state']), 'social')).toBe(false);
    expect(hasCapability(null, 'chat')).toBe(false);
    expect(hasCapability({ capabilities: undefined as unknown as BridgeCapability[] }, 'chat')).toBe(false);
  });

  it('counts capabilities per tier', () => {
    expect(countCapabilities(ALL_CAPS, BRIDGE_STUFE1_CAPS)).toBe(6);
    expect(countCapabilities(ALL_CAPS, BRIDGE_STUFE2_CAPS)).toBe(7);
    expect(countCapabilities(['chat', 'state'], BRIDGE_STUFE1_CAPS)).toBe(1);
    expect(countCapabilities(null, BRIDGE_STUFE2_CAPS)).toBe(0);
  });

  it('shows only Stufe-2 cards advertised by the bridge', () => {
    expect(visibleLiveCards(ALL_CAPS)).toEqual(['skillbar', 'metrics', 'entities', 'events', 'chat', 'social']);
    expect(missingLiveCards(ALL_CAPS)).toEqual([]);

    // Native bridge subset without chat/social/metrics: those cards are hidden, not broken.
    const subset: BridgeCapability[] = ['state', 'character-select', 'build', 'party', 'inventory', 'entities', 'target', 'events', 'actions'];
    expect(visibleLiveCards(subset)).toEqual(['entities', 'events']);
    expect(missingLiveCards(subset)).toEqual(['skillbar', 'metrics', 'chat', 'social']);

    expect(visibleLiveCards([])).toEqual([]);
    expect(missingLiveCards([])).toHaveLength(6);
    expect(visibleLiveCards(undefined)).toEqual([]);
    expect(missingLiveCards(null)).toHaveLength(6);
  });
});

/* ───────────────────────────── Entity helpers ───────────────────────────── */

describe('entity helpers', () => {
  const list: BridgeEntity[] = [
    ent(6, 'enemy', 'Kournan Taskmaster', 336),
    ent(2, 'ally', 'Koss Ironfist', 84),
    ent(10, 'item', 'Glob of Ectoplasm', 648),
    ent(9, 'enemy', null, 590),
    ent(16, 'gadget', 'Trebuchet', 1200),
  ];

  it('sorts by distance without mutating the input', () => {
    const sorted = sortEntitiesByDistance(list);
    expect(sorted.map((e) => e.id)).toEqual([2, 6, 9, 10, 16]);
    expect(list[0].id).toBe(6);
    expect(sortEntitiesByDistance(null)).toEqual([]);
  });

  it('filters by type and search query (name, #id or plain id)', () => {
    expect(filterEntities(list, { type: 'enemy' }).map((e) => e.id)).toEqual([6, 9]);
    expect(filterEntities(list, { query: 'KOURNAN' }).map((e) => e.id)).toEqual([6]);
    expect(filterEntities(list, { query: '#9' }).map((e) => e.id)).toEqual([9]);
    expect(filterEntities(list, { query: '10' }).map((e) => e.id)).toEqual([10]);
    expect(filterEntities(list, { type: 'enemy', query: 'guard' })).toEqual([]);
    // "all" includes types without a dedicated chip.
    expect(filterEntities(list, { type: 'all' })).toHaveLength(5);
    expect(filterEntities(list, { type: 'gadget' }).map((e) => e.id)).toEqual([16]);
  });

  it('formats cooldown seconds for overlay labels', () => {
    expect(formatCooldownSeconds(4200, 'de')).toBe('4,2');
    expect(formatCooldownSeconds(4200, 'en')).toBe('4.2');
    expect(formatCooldownSeconds(12_000, 'de')).toBe('12');
    expect(formatCooldownSeconds(0, 'en')).toBe('0.0');
  });
});

/* ───────────────────────────── Event descriptions (DE/EN) ───────────────────────────── */

describe('describeBridgeEvent', () => {
  const skills = new Map<number, string>([[884, 'Searing Flames']]);
  const entities = new Map<number, string>([[6, 'Kournan Taskmaster']]);
  const ctxDe = { t: tDe, skillName: (id: number) => skills.get(id) ?? null, entityName: (id: number) => entities.get(id) ?? null };
  const ctxEn = { t: tEn, skillName: ctxDe.skillName, entityName: ctxDe.entityName };

  it('localizes every event type in German', () => {
    expect(describeBridgeEvent(ev(1, 'map_change', { mapId: 439 }), ctxDe)).toBe('Karte gewechselt · #439');
    expect(describeBridgeEvent(ev(1, 'map_change', {}), ctxDe)).toBe('Karte gewechselt');
    expect(describeBridgeEvent(ev(1, 'instance_start', { mapId: 439 }), ctxDe)).toBe('Instanz gestartet · Karte #439');
    expect(describeBridgeEvent(ev(1, 'instance_end', { mapId: 439 }), ctxDe)).toBe('Instanz verlassen · Karte #439');
    expect(describeBridgeEvent(ev(1, 'instance_end', {}), ctxDe)).toBe('Instanz verlassen');
    expect(describeBridgeEvent(ev(1, 'player_died', {}), ctxDe)).toBe('Spieler gestorben');
    expect(describeBridgeEvent(ev(1, 'player_respawned', {}), ctxDe)).toBe('Spieler wiederbelebt');
    expect(describeBridgeEvent(ev(1, 'target_changed', { targetId: 6 }), ctxDe)).toBe('Ziel gewechselt: Kournan Taskmaster');
    expect(describeBridgeEvent(ev(1, 'target_changed', { targetId: 99 }), ctxDe)).toBe('Ziel gewechselt: #99');
    expect(describeBridgeEvent(ev(1, 'target_changed', { targetId: null }), ctxDe)).toBe('Ziel abgewählt');
    expect(describeBridgeEvent(ev(1, 'level_up', { level: 21 }), ctxDe)).toBe('Levelaufstieg auf 21');
    expect(describeBridgeEvent(ev(1, 'skill_used', { skillId: 884, targetId: 6 }), ctxDe)).toBe('Searing Flames auf Kournan Taskmaster gewirkt');
    expect(describeBridgeEvent(ev(1, 'skill_used', { skillId: 884 }), ctxDe)).toBe('Searing Flames gewirkt');
    expect(describeBridgeEvent(ev(1, 'skill_used', { skillId: 999, targetId: 7 }), ctxDe)).toBe('#999 auf #7 gewirkt');
    expect(describeBridgeEvent(ev(1, 'skill_used', {}), ctxDe)).toBe('Fertigkeit gewirkt');
    expect(describeBridgeEvent(ev(1, 'chat_message', { sender: 'Koss', message: 'Hallo' }), ctxDe)).toBe('Koss: Hallo');
    expect(describeBridgeEvent(ev(1, 'chat_message', {}), ctxDe)).toBe('Chat-Nachricht');
    expect(describeBridgeEvent(ev(1, 'dialogue', { dialogId: 7 }), ctxDe)).toBe('Dialog gestartet · #7');
    expect(describeBridgeEvent(ev(1, 'dialogue', {}), ctxDe)).toBe('Dialog gestartet');
    expect(describeBridgeEvent(ev(1, 'loot', { name: 'Glob of Ectoplasm' }), ctxDe)).toBe('Beute erhalten: Glob of Ectoplasm');
    expect(describeBridgeEvent(ev(1, 'loot', { itemId: 948 }), ctxDe)).toBe('Beute erhalten · Item #948');
    expect(describeBridgeEvent(ev(1, 'loot', {}), ctxDe)).toBe('Beute erhalten');
    expect(describeBridgeEvent(ev(1, 'other', { kind: 'patrol' }), ctxDe)).toBe('Ereignis: patrol');
    expect(describeBridgeEvent(ev(1, 'other', {}), ctxDe)).toBe('Ereignis');
    // Unknown event types from a newer bridge degrade to "other" instead of throwing.
    expect(describeBridgeEvent({ type: 'future_event' as never, data: { kind: 'x' } }, ctxDe)).toBe('Ereignis: x');
  });

  it('localizes event types in English', () => {
    expect(describeBridgeEvent(ev(1, 'map_change', { mapId: 439 }), ctxEn)).toBe('Map changed · #439');
    expect(describeBridgeEvent(ev(1, 'player_died', {}), ctxEn)).toBe('Player died');
    expect(describeBridgeEvent(ev(1, 'target_changed', { targetId: 6 }), ctxEn)).toBe('Target changed: Kournan Taskmaster');
    expect(describeBridgeEvent(ev(1, 'target_changed', { targetId: null }), ctxEn)).toBe('Target cleared');
    expect(describeBridgeEvent(ev(1, 'skill_used', { skillId: 884, targetId: 6 }), ctxEn)).toBe('Searing Flames cast on Kournan Taskmaster');
    expect(describeBridgeEvent(ev(1, 'loot', { name: 'Glob of Ectoplasm' }), ctxEn)).toBe('Loot received: Glob of Ectoplasm');
    expect(describeBridgeEvent(ev(1, 'dialogue', { dialogId: 7 }), ctxEn)).toBe('Dialogue started · #7');
    expect(describeBridgeEvent(ev(1, 'level_up', { level: 20 }), ctxEn)).toBe('Level up to 20');
  });

  it('normalizes unknown chat channels and event types', () => {
    expect(normalizeChatChannel('guild')).toBe('guild');
    expect(normalizeChatChannel('WHISPER')).toBe('whisper');
    expect(normalizeChatChannel('party')).toBe('other');
    expect(normalizeChatChannel(null)).toBe('other');
    expect(normalizeEventType('loot')).toBe('loot');
    expect(normalizeEventType('weird')).toBe('other');
    expect(normalizeEventType(undefined)).toBe('other');
  });
});

/* ───────────────────────────── Party behavior + number normalization ───────────────────────────── */

describe('party behavior labels and enum cleaning', () => {
  it('cleans placeholder enums case-insensitively and keeps real values', () => {
    expect(cleanEnum('Undefined')).toBe('');
    expect(cleanEnum('UNDEFINED')).toBe('');
    expect(cleanEnum(' undefined ')).toBe('');
    expect(cleanEnum('Unknown')).toBe('');
    expect(cleanEnum('UNKNOWN')).toBe('');
    expect(cleanEnum('Null')).toBe('');
    expect(cleanEnum('null')).toBe('');
    expect(cleanEnum(0)).toBe('');
    expect(cleanEnum('0')).toBe('');
    expect(cleanEnum('')).toBe('');
    expect(cleanEnum(null)).toBe('');
    expect(cleanEnum(undefined)).toBe('');
    expect(cleanEnum('Nightfall')).toBe('Nightfall');
    expect(cleanEnum(439)).toBe('439');
  });

  it('localizes hero behaviors case-insensitively and never leaks "Undefined"', () => {
    // P3-2: "Undefined" from the bridge party payload maps to the localized fallback.
    expect(behaviorLabel('Undefined', tDe)).toBe('Unbekannt');
    expect(behaviorLabel('Undefined', tEn)).toBe('Unknown');
    expect(behaviorLabel('undefined', tDe)).toBe('Unbekannt');
    expect(behaviorLabel('  Undefined ', tDe)).toBe('Unbekannt');
    expect(behaviorLabel('UNKNOWN', tEn)).toBe('Unknown');
    expect(behaviorLabel(null, tDe)).toBe('Unbekannt');
    expect(behaviorLabel('', tDe)).toBe('Unbekannt');
    expect(behaviorLabel(0, tDe)).toBe('Unbekannt');

    expect(behaviorLabel('Fight', tDe)).toBe('Angriff');
    expect(behaviorLabel('FIGHT', tEn)).toBe('Fight');
    expect(behaviorLabel('Guard', tEn)).toBe('Guard');
    expect(behaviorLabel('guard', tDe)).toBe('Schützen');
    expect(behaviorLabel('Avoid Combat', tDe)).toBe('Kampf vermeiden');
    expect(behaviorLabel('avoid combat', tEn)).toBe('Avoid combat');
    // numeric enum fallback (1..3), 0 = none → fallback
    expect(behaviorLabel('1', tDe)).toBe('Angriff');
    expect(behaviorLabel('2', tEn)).toBe('Guard');
    expect(behaviorLabel('3', tDe)).toBe('Kampf vermeiden');
    // real custom values stay verbatim
    expect(behaviorLabel('Aggressive', tDe)).toBe('Aggressiv');
  });

  it('formats fractional live stats (HP/energy/XP) as whole numbers', () => {
    expect(formatWhole(30.35567855834961, 'de')).toBe('30');
    expect(formatWhole(31.96216583251953, 'en')).toBe('32');
    expect(formatWhole(482.0, 'de')).toBe('482');
    expect(formatWhole(1234.6, 'de')).toBe('1.235');
    expect(formatWhole(1234.6, 'en')).toBe('1,235');
    expect(formatWhole(0, 'de')).toBe('0');
    expect(formatWhole(null, 'de')).toBe('–');
    expect(formatWhole(undefined, 'en')).toBe('–');
    expect(formatWhole(Number.NaN, 'de')).toBe('–');
  });
});

/* ───────────────────────────── Ring helpers ───────────────────────────── */

describe('bridge ring helpers', () => {
  it('appends deduped by seq, sorted ascending, capped to the newest entries', () => {
    let ring = appendBridgeRing([], ev(2));
    ring = appendBridgeRing(ring, ev(1));
    expect(ring.map((e) => e.seq)).toEqual([1, 2]);
    const same = appendBridgeRing(ring, ev(2));
    expect(same).toBe(ring); // duplicate ignored (same reference)
    for (let i = 3; i <= MAX_BRIDGE_RING + 20; i++) ring = appendBridgeRing(ring, ev(i));
    expect(ring).toHaveLength(MAX_BRIDGE_RING);
    expect(ring[0].seq).toBe(21);
    expect(ring[ring.length - 1].seq).toBe(MAX_BRIDGE_RING + 20);
  });

  it('merges rings by seq with incoming winning and keeps ascending order', () => {
    const merged = mergeBridgeRing([ev(1), ev(2), ev(3)], [ev(2, 'player_died'), ev(4)]);
    expect(merged.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(merged[1].type).toBe('player_died');
    expect(mergeBridgeRing([ev(1)], [])).toEqual([ev(1)]);
    expect(mergeBridgeRing([ev(1)], undefined)).toEqual([ev(1)]);
  });
});

/* ───────────────────────────── Store reducers ───────────────────────────── */

describe('bridge store slice', () => {
  it('hydrates bridge + api config from bootstrap (bridge-only live slice)', () => {
    const snap = bridgeSnapshot({ events: [ev(1), ev(2)], chat: [chat(1)] });
    const cfg = { window: { lastView: 'live' }, events: { notifyOnStart: true }, api: { mode: 'bridge', bridge: { enabled: true, injectOnLaunch: true, pollIntervalMs: 1000, entityRange: 1500, maxEntities: 200 } } } as unknown as AppConfig;
    const payload = {
      info: {},
      paths: {},
      config: cfg,
      secrets: {},
      gameStatus: {},
      gameInstall: {},
      mods: {},
      trade: {},
      bridge: snap,
      events: {},
      builds: {},
      notifications: [],
    } as unknown as BootstrapPayload;
    useAppStore.getState().bootstrap(payload, 'demo');
    const st = useAppStore.getState();
    expect(st.bridge).toEqual(snap);
    expect(st.config?.api.mode).toBe('bridge');
    expect(st.activeView).toBe('live');
    // The removed legacy provider has no store slice or actions anymore.
    expect(Object.prototype.hasOwnProperty.call(st, LEGACY_PROVIDER)).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(st, `set${LEGACY_PROVIDER[0].toUpperCase()}${LEGACY_PROVIDER.slice(1)}Status`)).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(payload, LEGACY_PROVIDER)).toBe(false);

    // config:changed with a new api subtree replaces the config slice.
    const nextCfg = { ...cfg, api: { ...cfg.api, mode: 'off' } } as AppConfig;
    st.setConfig(nextCfg);
    expect(useAppStore.getState().config?.api.mode).toBe('off');

    // Bridge status reducer keeps the hydrated rings until a reset snapshot arrives.
    useAppStore.getState().setBridgeStatus(status('connected', ALL_CAPS));
    expect(useAppStore.getState().bridge?.events).toHaveLength(2);
  });

  it('setBridgeStatus creates an empty snapshot when none exists and updates status otherwise', () => {
    useAppStore.setState({ bridge: null });
    const st = () => useAppStore.getState();
    st().setBridgeStatus(status('scanning'));
    expect(st().bridge?.status.state).toBe('scanning');
    expect(st().bridge?.events).toEqual([]);
    expect(st().bridge?.entities).toBeNull();

    st().setBridgeSnapshot(bridgeSnapshot({ events: [ev(1), ev(2)] }));
    st().setBridgeStatus({ ...status('unavailable'), error: 'boom' });
    expect(st().bridge?.status.state).toBe('unavailable');
    expect(st().bridge?.status.error).toBe('boom');
    expect(st().bridge?.events.map((e) => e.seq)).toEqual([1, 2]); // data stays until the reset snapshot arrives
  });

  it('appends bridge:event / bridge:chat with dedupe by seq and caps at 200', () => {
    useAppStore.setState({ bridge: bridgeSnapshot({ events: [ev(2), ev(1)], chat: [chat(1)] }) });
    const st = () => useAppStore.getState();
    st().receiveBridgeEvent(ev(3));
    expect(st().bridge?.events.map((e) => e.seq)).toEqual([1, 2, 3]);
    const before = st().bridge;
    st().receiveBridgeEvent(ev(3)); // duplicate → no state change
    expect(st().bridge).toBe(before);

    st().receiveBridgeChat(chat(2));
    st().receiveBridgeChat(chat(2));
    expect(st().bridge?.chat.map((m) => m.seq)).toEqual([1, 2]);

    for (let i = 4; i <= MAX_BRIDGE_RING + 30; i++) st().receiveBridgeEvent(ev(i));
    expect(st().bridge?.events).toHaveLength(MAX_BRIDGE_RING);
    expect(st().bridge?.events[0].seq).toBe(31);
    expect(st().bridge?.events[st().bridge!.events.length - 1].seq).toBe(MAX_BRIDGE_RING + 30);

    for (let i = 3; i <= MAX_BRIDGE_RING + 15; i++) st().receiveBridgeChat(chat(i));
    expect(st().bridge?.chat).toHaveLength(MAX_BRIDGE_RING);
    expect(st().bridge?.chat[0].seq).toBe(16);
  });

  it('ignores event/chat frames while no bridge slice exists', () => {
    useAppStore.setState({ bridge: null });
    useAppStore.getState().receiveBridgeEvent(ev(1));
    useAppStore.getState().receiveBridgeChat(chat(1));
    expect(useAppStore.getState().bridge).toBeNull();
  });

  it('merges snapshot rings within the same bridge session (no duplicates, no loss)', () => {
    useAppStore.setState({ bridge: bridgeSnapshot({ processId: 4321, events: [ev(1), ev(2)], chat: [chat(1)] }) });
    const st = () => useAppStore.getState();

    // A frame arrives between snapshot generation and delivery.
    st().receiveBridgeEvent(ev(3));
    st().receiveBridgeChat(chat(2));

    // The slightly older snapshot still carries only seq 1..2 → ring keeps 3, no duplicates.
    st().setBridgeSnapshot(bridgeSnapshot({ processId: 4321, events: [ev(1), ev(2)], chat: [chat(1)] }));
    expect(st().bridge?.events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(st().bridge?.chat.map((c) => c.seq)).toEqual([1, 2]);

    // A newer snapshot with seq 1..4 unions cleanly.
    st().setBridgeSnapshot(bridgeSnapshot({ processId: 4321, events: [ev(1), ev(2), ev(3), ev(4)], chat: [chat(1), chat(2), chat(3)] }));
    expect(st().bridge?.events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(st().bridge?.chat.map((c) => c.seq)).toEqual([1, 2, 3]);
  });

  it('resets rings and seq cursors when the same pid restarts with a new health.startedAt', () => {
    useAppStore.setState({
      bridge: bridgeSnapshot({
        processId: 4321,
        startedAt: SESSION_STARTED_AT,
        events: [ev(1), ev(2), ev(3)],
        chat: [chat(1), chat(2)],
      }),
    });
    const st = () => useAppStore.getState();

    // Same pid, new startedAt, cleared rings with seq restarting at 1 → old entries must not be merged back in.
    st().setBridgeSnapshot(
      bridgeSnapshot({
        processId: 4321,
        startedAt: SESSION_STARTED_AT_RESTART,
        events: [ev(1, 'map_change', { mapId: 439 }, Date.parse('2026-12-24T18:30:01.000Z')), ev(2, 'skill_used', { skillId: 884 }, Date.parse('2026-12-24T18:30:03.000Z'))],
        chat: [chat(1, 'after restart', Date.parse('2026-12-24T18:30:02.000Z'))],
      }),
    );
    expect(st().bridge?.events.map((e) => e.seq)).toEqual([1, 2]);
    expect(st().bridge?.events[0].type).toBe('map_change');
    expect(st().bridge?.chat.map((c) => c.seq)).toEqual([1]);
    expect(st().bridge?.chat[0].message).toBe('after restart');

    // Subsequent snapshots within the new session (same startedAt) merge normally again.
    st().setBridgeSnapshot(
      bridgeSnapshot({
        processId: 4321,
        startedAt: SESSION_STARTED_AT_RESTART,
        events: [ev(1, 'map_change', { mapId: 439 }, Date.parse('2026-12-24T18:30:01.000Z')), ev(2, 'skill_used', { skillId: 884 }, Date.parse('2026-12-24T18:30:03.000Z')), ev(3, 'loot', { name: 'Glob of Ectoplasm' }, Date.parse('2026-12-24T18:30:05.000Z'))],
        chat: [chat(1, 'after restart', Date.parse('2026-12-24T18:30:02.000Z')), chat(2, 'second', Date.parse('2026-12-24T18:30:06.000Z'))],
      }),
    );
    st().receiveBridgeEvent(ev(4, 'player_died', {}, Date.parse('2026-12-24T18:30:07.000Z')));
    st().receiveBridgeChat(chat(3, 'third', Date.parse('2026-12-24T18:30:08.000Z')));
    expect(st().bridge?.events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(st().bridge?.chat.map((c) => c.seq)).toEqual([1, 2, 3]);

    // Late frames from the PREVIOUS session (timestamped before the new startedAt) are dropped even though
    // their seq does not exist in the reset ring yet.
    st().receiveBridgeEvent(ev(57, 'player_respawned', {}, Date.parse('2026-12-24T18:29:55.000Z')));
    st().receiveBridgeChat(chat(57, 'stale', Date.parse('2026-12-24T18:29:54.000Z')));
    expect(st().bridge?.events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(st().bridge?.chat.map((c) => c.seq)).toEqual([1, 2, 3]);
  });

  it('falls back to the pid for legacy snapshots without startedAt', () => {
    useAppStore.setState({ bridge: bridgeSnapshot({ processId: 4321, startedAt: null, events: [ev(1), ev(2)], chat: [chat(1)] }) });
    const st = () => useAppStore.getState();

    // Same pid, no startedAt → same session → merged.
    st().receiveBridgeEvent(ev(3));
    st().setBridgeSnapshot(bridgeSnapshot({ processId: 4321, startedAt: null, events: [ev(1), ev(2), ev(3)], chat: [chat(1)] }));
    expect(st().bridge?.events.map((e) => e.seq)).toEqual([1, 2, 3]);

    // Different pid, no startedAt → new session → replaced.
    st().setBridgeSnapshot(bridgeSnapshot({ processId: 5555, startedAt: null, events: [ev(1, 'level_up', { level: 20 })], chat: [] }));
    expect(st().bridge?.events.map((e) => e.seq)).toEqual([1]);
    expect(st().bridge?.events[0].type).toBe('level_up');
    expect(st().bridge?.chat).toEqual([]);
  });

  it('replaces rings for a new bridge process or after a disconnect (seq restarts)', () => {
    useAppStore.setState({ bridge: bridgeSnapshot({ processId: 4321, events: [ev(1), ev(2), ev(3)], chat: [chat(1), chat(2)] }) });
    const st = () => useAppStore.getState();

    // New bridge process (new pid): its sequence numbers start at 1 again.
    st().setBridgeSnapshot(bridgeSnapshot({ processId: 9999, events: [ev(1, 'map_change', { mapId: 55 })], chat: [chat(1, 'fresh')] }));
    expect(st().bridge?.events).toHaveLength(1);
    expect(st().bridge?.events[0].type).toBe('map_change');
    expect(st().bridge?.chat).toHaveLength(1);
    expect(st().bridge?.chat[0].message).toBe('fresh');

    // Disconnect snapshot resets the data.
    st().setBridgeSnapshot(bridgeSnapshot({ state: 'unavailable' }));
    expect(st().bridge?.status.state).toBe('unavailable');
    expect(st().bridge?.events).toEqual([]);
    expect(st().bridge?.chat).toEqual([]);
    expect(st().bridge?.health).toBeNull();
  });
});

/* ───────────────────────────── v1.0.0 provider cleanup ───────────────────────────── */

describe('own-API-only cleanup', () => {
  const deKeys = Object.keys(de) as (keyof typeof de)[];
  const enKeys = Object.keys(en) as (keyof typeof en)[];

  it('i18n dictionaries contain no legacy provider mentions in keys or values', () => {
    const needle = new RegExp(LEGACY_PROVIDER, 'i');
    for (const [label, dict] of [
      ['de', de],
      ['en', en],
    ] as const) {
      for (const [key, value] of Object.entries(dict as Record<string, string>)) {
        expect(key.toLowerCase(), `${label} key ${key}`).not.toContain(LEGACY_PROVIDER);
        expect(value, `${label} value ${key}`).not.toMatch(needle);
      }
    }
  });

  it('exposes exactly two API modes (ReforgedBridge / Off) and the HUD setting in the own-API section', () => {
    const modeKeys = deKeys.filter((k) => k.startsWith('settings.api.mode.'));
    expect(modeKeys).toEqual(['settings.api.mode.bridge', 'settings.api.mode.off']);
    const modeDescKeys = deKeys.filter((k) => k.startsWith('settings.api.modeDesc.'));
    expect(modeDescKeys).toEqual(['settings.api.modeDesc.bridge', 'settings.api.modeDesc.off']);
    expect(deKeys).toContain('settings.api.hudTitle');
    expect(deKeys).toContain('settings.api.hudText');
    expect(deKeys).toContain('settings.api.hudOpen');
    expect(enKeys).toContain('settings.api.hudTitle');
    // Legacy setup/fallback/settings groups are gone from both dictionaries.
    for (const k of deKeys) {
      expect(k.startsWith('settings.' + LEGACY_PROVIDER)).toBe(false);
      expect(k.startsWith('live.fallback.')).toBe(false);
      expect(k.startsWith('live.setup.fallback.')).toBe(false);
      expect(k.startsWith('dash.' + LEGACY_PROVIDER)).toBe(false);
      expect(k.startsWith('status.' + LEGACY_PROVIDER)).toBe(false);
      expect(k.startsWith('builds.' + LEGACY_PROVIDER)).toBe(false);
      expect(k.startsWith(`live.provider.${LEGACY_PROVIDER}`)).toBe(false);
    }
    expect(deKeys).toEqual(enKeys);
    expect(enKeys).not.toContain('builds.subtitle' as never);
    expect(enKeys).not.toContain(`wiki.link.${LEGACY_PROVIDER}` as never);
  });

  it('keeps the 9 diagnostics labels (no legacy provider check)', () => {
    const diagKeys = deKeys.filter((k) => k.startsWith('diag.'));
    expect(diagKeys).toHaveLength(9);
    expect(diagKeys).toEqual(
      expect.arrayContaining([
        'diag.gameInstall',
        'diag.gameExecutable',
        'diag.encryption',
        'diag.tradeKamadan',
        'diag.tradeAscalon',
        'diag.refbridge',
        'diag.modsState',
        'diag.configWritable',
        'diag.autostart',
      ]),
    );
    expect(de['diag.refbridge']).toBe('ReforgedBridge');
  });

  it('live provider badges only know the own API, disabled, scanning, error and offline states', () => {
    const providerKeys = deKeys.filter((k) => k.startsWith('live.provider.'));
    expect(providerKeys.sort()).toEqual(
      ['live.provider.bridge', 'live.provider.bridgeDisabled', 'live.provider.disabled', 'live.provider.error', 'live.provider.offline', 'live.provider.scanning'].sort(),
    );
    for (const k of providerKeys) expect(en[k]).toBeTruthy();
  });
});
