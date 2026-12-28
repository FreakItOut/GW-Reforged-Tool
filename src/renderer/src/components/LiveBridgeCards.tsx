import { useCallback, useMemo, useState } from 'react';
import {
  CircleDot,
  CircleHelp,
  CircleSlash,
  Cog,
  Crosshair,
  DoorOpen,
  Gauge,
  HeartPulse,
  Layers,
  Lock,
  MapPin,
  MessageCircle,
  MessageSquare,
  Package,
  Radio,
  Radar,
  Search,
  Shield,
  Skull,
  Sparkles,
  Swords,
  Timer,
  User,
  Users,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import type {
  BridgeChatMessage,
  BridgeEntity,
  BridgeEntityType,
  BridgeEvent,
  BridgeEventType,
  BridgeSnapshot,
  CatalogSkill,
} from '@shared/contracts';
import { useAppStore } from '@renderer/store';
import { useT, useLocale } from '@renderer/i18n';
import {
  CHAT_CHANNEL_KEYS,
  ENTITY_FILTERS,
  ENTITY_TYPE_KEYS,
  countEntitiesByType,
  describeBridgeEvent,
  entityLabel,
  filterEntities,
  formatCooldownSeconds,
  formatDistance,
  formatEffectTime,
  formatMeters,
  normalizeChatChannel,
  normalizeEntityType,
  normalizeEventType,
  type EntityFilter,
} from '@renderer/lib/live';
import {
  formatClock,
  formatDateTime,
  formatNumber,
  formatRelativeTime,
  formatTime,
} from '@renderer/lib/format';
import { useLiveNow } from '@renderer/lib/hooks';
import { profColorVar, profCombo } from '@renderer/lib/professions';
import { SkillIcon } from './SkillIcon';
import { Badge, Button, Card, EmptyState, Input, SectionHeader, cx } from './ui';

/* ───────────────────────────── Shared helpers ───────────────────────────── */

/** Maximum rows rendered in the "In der Nähe" list (the full data set can hold up to 500 entities). */
export const MAX_NEARBY_RENDERED = 80;
export const MAX_EVENTS_VISIBLE = 30;
export const MAX_CHAT_VISIBLE = 30;

function useSkillMap() {
  const catalog = useAppStore((s) => s.builds?.catalog);
  return useMemo(() => {
    const map = new Map<number, CatalogSkill>();
    for (const s of catalog?.skills ?? []) map.set(s.id, s);
    return map;
  }, [catalog]);
}

function CardNoData({ text }: { text: string }) {
  return <div className="live-nodata">{text}</div>;
}

function useFreshNow(intervalMs = 15000) {
  return useLiveNow(true, intervalMs);
}

/* ───────────────────────────── a) In der Nähe ───────────────────────────── */

const ENTITY_ICONS: Record<BridgeEntityType, typeof User> = {
  player: User,
  ally: Users,
  enemy: Swords,
  npc: MessageSquare,
  item: Package,
  gadget: Cog,
  unknown: CircleHelp,
};

const ENTITY_FILTER_ICON: Record<EntityFilter, typeof User> = {
  all: Layers,
  player: User,
  ally: Users,
  enemy: Swords,
  npc: MessageSquare,
  item: Package,
  gadget: Cog,
  unknown: CircleHelp,
};

function NearbyRow({
  entity,
  isTarget,
  skillsById,
}: {
  entity: BridgeEntity;
  isTarget: boolean;
  skillsById: ReturnType<typeof useSkillMap>;
}) {
  const t = useT();
  const locale = useLocale();
  const type = normalizeEntityType(entity.type);
  const Icon = ENTITY_ICONS[type];
  const rawName = entityLabel(entity);
  const name = rawName ?? t('live.nameUnreadable');
  const hasProfs = entity.primary !== null && entity.primary > 0;
  const hasHp = entity.maxHp !== null && entity.maxHp > 0;
  const hpPct = hasHp ? Math.max(0, Math.min(1, (entity.hp ?? 0) / (entity.maxHp as number))) : null;
  const effects = entity.effects ?? [];
  const shownEffects = effects.slice(0, 3);
  const showKind = !hasHp && effects.length === 0;

  return (
    <li
      className={cx('nearby-row', `ent-${type}`, isTarget && 'is-target', !entity.alive && 'is-dead')}
      aria-current={isTarget ? 'true' : undefined}
    >
      <span className="nearby-icon" aria-hidden="true">
        <Icon size={15} />
      </span>
      <div className="nearby-main">
        <div className="nearby-line1">
          <span className={cx('nearby-name truncate', !rawName && 'is-placeholder')} title={name}>
            {name}
          </span>
          {!rawName && <span className="nearby-id mono dim">#{entity.id}</span>}
          {isTarget && (
            <span className="nearby-target-tag">
              <Crosshair size={11} aria-hidden="true" />
              {t('live.nearby.target')}
            </span>
          )}
          {entity.level !== null && entity.level > 0 && (
            <span className="nearby-lv mono">{t('live.character.level', { level: entity.level })}</span>
          )}
          {hasProfs && (
            <span className="nearby-profs" title={profCombo(entity.primary, entity.secondary)}>
              <span className="prof-dot" style={{ background: profColorVar(entity.primary) }} aria-hidden="true" />
              {entity.secondary ? (
                <span className="prof-dot prof-dot-stack" style={{ background: profColorVar(entity.secondary) }} aria-hidden="true" />
              ) : null}
              <span className="nearby-prof-text">{profCombo(entity.primary, entity.secondary)}</span>
            </span>
          )}
          {!entity.alive && <span className="nearby-dead-tag">{t('live.nearby.dead')}</span>}
        </div>
        <div className="nearby-line2">
          {hpPct !== null && (
            <span className="nearby-hp">
              <span
                className="nearby-hp-bar"
                role="progressbar"
                aria-label={t('live.nearby.hpAria', { name })}
                aria-valuemin={0}
                aria-valuemax={Math.round(entity.maxHp as number)}
                aria-valuenow={Math.max(0, Math.round(entity.hp ?? 0))}
              >
                <span className={cx(hpPct < 0.3 && 'is-low')} style={{ width: `${hpPct * 100}%` }} />
              </span>
              <span className="nearby-hp-num mono">
                {formatNumber(Math.max(0, Math.round(entity.hp ?? 0)), locale)} / {formatNumber(Math.round(entity.maxHp as number), locale)}
              </span>
            </span>
          )}
          {shownEffects.map((fx, i) => {
            const skill = skillsById.get(fx.skillId);
            const skillLabel = skill?.name ?? `#${fx.skillId}`;
            // v1.1: show the bridge-reported remaining time ("2,3 s") when available; null/NaN → name only.
            const time = formatEffectTime(fx.remainingMs, locale);
            return (
              <span
                key={`${fx.skillId}-${i}`}
                className="effect-chip"
                title={time ? `${skillLabel} · ${time}` : skillLabel}
              >
                <span className="effect-chip-name truncate">{skillLabel}</span>
                {time && <span className="effect-chip-time mono">{time}</span>}
              </span>
            );
          })}
          {effects.length > 3 && <span className="effect-more mono">+{effects.length - 3}</span>}
          {showKind && <span className="nearby-kind">{t(ENTITY_TYPE_KEYS[type])}</span>}
        </div>
      </div>
      <span className="nearby-dist mono">{formatDistance(entity.distance, locale)}</span>
    </li>
  );
}

export function NearbyCard({ snap, targetCapable }: { snap: BridgeSnapshot; targetCapable: boolean }) {
  const t = useT();
  const locale = useLocale();
  const skillsById = useSkillMap();
  const [query, setQuery] = useState('');
  const [type, setType] = useState<EntityFilter>('all');

  const data = snap.entities;
  const list = useMemo(() => data?.entities ?? [], [data]);
  const counts = useMemo(() => countEntitiesByType(list), [list]);
  const filtered = useMemo(() => filterEntities(list, { query, type }), [list, query, type]);
  const rendered = filtered.slice(0, MAX_NEARBY_RENDERED);
  const targetId = targetCapable ? (data?.targetId ?? null) : null;
  const totalInRange = Math.max(data?.totalCount ?? 0, list.length);
  const rangeText = formatMeters(data?.range ?? 0, locale);
  const hiddenByCap = filtered.length - rendered.length;
  const hasFilter = query.trim().length > 0 || type !== 'all';

  const resetFilters = () => {
    setQuery('');
    setType('all');
  };

  return (
    <Card className="live-card lc-nearby nearby-card" as="section">
      <SectionHeader
        title={t('live.nearby.title')}
        icon={<Radar size={16} aria-hidden="true" />}
        subtitle={data ? t('live.nearby.sub', { total: totalInRange, range: rangeText }) : undefined}
        actions={<Badge tone="neutral" mono title={t('live.nearby.sort')}>{list.length}</Badge>}
      />
      {!data ? (
        <CardNoData text={t('live.nearby.noData')} />
      ) : (
        <>
          <div className="nearby-toolbar">
            <Input
              inputSize="sm"
              icon={<Search size={14} aria-hidden="true" />}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('live.nearby.searchPlaceholder')}
              aria-label={t('live.nearby.searchPlaceholder')}
              spellCheck={false}
              autoComplete="off"
              suffix={
                query ? (
                  <button
                    type="button"
                    className="nearby-search-clear"
                    aria-label={t('live.nearby.searchClear')}
                    title={t('live.nearby.searchClear')}
                    onClick={() => setQuery('')}
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                ) : undefined
              }
            />
          </div>
          <div className="nearby-chips" role="group" aria-label={t('live.nearby.title')}>
            {ENTITY_FILTERS.map((f) => {
              const Icon = ENTITY_FILTER_ICON[f];
              const count = f === 'all' ? list.length : counts[f as BridgeEntityType];
              const active = type === f;
              return (
                <button
                  key={f}
                  type="button"
                  className={cx('nearby-chip', f === 'all' ? 'ent-all' : `ent-${f}`, active && 'is-active')}
                  aria-pressed={active}
                  onClick={() => setType(f)}
                >
                  <Icon size={13} aria-hidden="true" />
                  <span>{t(f === 'all' ? 'live.nearby.filter.all' : ENTITY_TYPE_KEYS[f as BridgeEntityType])}</span>
                  <span className="nearby-chip-count mono">{count}</span>
                </button>
              );
            })}
          </div>

          {list.length === 0 ? (
            <EmptyState
              compact
              icon={<Radar size={20} aria-hidden="true" />}
              title={t('live.nearby.emptyTitle')}
              text={t('live.nearby.emptyText', { range: rangeText })}
            />
          ) : filtered.length === 0 ? (
            <EmptyState
              compact
              icon={<Search size={20} aria-hidden="true" />}
              title={t('live.nearby.noMatchTitle')}
              text={t('live.nearby.noMatchText')}
              action={
                <Button variant="secondary" size="sm" onClick={resetFilters}>
                  {t('live.nearby.reset')}
                </Button>
              }
            />
          ) : (
            <ul className="nearby-list" role="list" aria-label={t('live.nearby.title')}>
              {rendered.map((e) => (
                <NearbyRow key={e.id} entity={e} isTarget={targetId !== null && e.id === targetId} skillsById={skillsById} />
              ))}
            </ul>
          )}

          {list.length > 0 && (
            <div className="nearby-foot">
              <span>
                {t('live.nearby.footer', {
                  shown: rendered.length,
                  total: totalInRange,
                  range: rangeText,
                })}
              </span>
              {hiddenByCap > 0 && (
                <>
                  <span className="nearby-foot-sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="nearby-foot-more">{t('live.nearby.more', { count: hiddenByCap })}</span>
                </>
              )}
              {hasFilter && filtered.length > 0 && hiddenByCap === 0 && (
                <>
                  <span className="nearby-foot-sep" aria-hidden="true">
                    ·
                  </span>
                  <span>{t('live.nearby.sort')}</span>
                </>
              )}
            </div>
          )}
        </>
      )}
    </Card>
  );
}

/* ───────────────────────────── b) Skillleiste ───────────────────────────── */

interface SkillbarViewSlot {
  slot: number;
  skillId: number;
  skill: CatalogSkill | null;
  name: string;
  remaining: number | null;
  cdPct: number;
  cdSeconds: string | null;
  label: string;
}

export function SkillbarCard({ snap }: { snap: BridgeSnapshot }) {
  const t = useT();
  const locale = useLocale();
  const skillsById = useSkillMap();
  const bar = snap.skillbar;
  const slotsIn = bar?.slots ?? [];
  const anyKnownCooldown = slotsIn.some((s) => s.rechargeRemainingMs !== null && s.rechargeRemainingMs !== undefined);
  const hasActiveCooldown = slotsIn.some((s) => (s.rechargeRemainingMs ?? 0) > 0);
  // Smooth local countdown between snapshots; relative to the snapshot's update timestamp.
  const now = useLiveNow(hasActiveCooldown, 200);
  const updatedMs = bar?.updatedAt ? Date.parse(bar.updatedAt) : NaN;
  const elapsed = Number.isFinite(updatedMs) ? Math.max(0, Math.min(now - updatedMs, 5000)) : 0;

  const bySlot = new Map<number, (typeof slotsIn)[number]>();
  for (const s of slotsIn) bySlot.set(s.slot, s);

  const slots: SkillbarViewSlot[] = Array.from({ length: 8 }, (_, i) => {
    const slotNo = i + 1;
    const raw = bySlot.get(slotNo);
    const skillId = raw && raw.skillId > 0 ? raw.skillId : 0;
    const skill = skillId ? (skillsById.get(skillId) ?? null) : null;
    const name = skillId ? (skill?.name ?? t('live.skillbar.unknownSkill', { id: skillId })) : '';
    const base = raw?.rechargeRemainingMs;
    const remaining = base !== null && base !== undefined && base > 0 ? Math.max(0, base - elapsed) : null;
    const totalMs = skill?.recharge ? skill.recharge * 1000 : Math.max(base ?? 0, remaining ?? 0, 1000);
    const cdPct = remaining !== null ? Math.max(0, Math.min(1, remaining / totalMs)) : 0;
    const cdSeconds = remaining !== null ? formatCooldownSeconds(remaining, locale) : null;
    let label: string;
    if (!skillId) label = t('live.skillbar.slotLabelEmpty', { slot: slotNo });
    else if (cdSeconds !== null) label = t('live.skillbar.slotLabelCooldown', { slot: slotNo, name, seconds: cdSeconds });
    else label = t('live.skillbar.slotLabel', { slot: slotNo, name });
    return { slot: slotNo, skillId, skill, name, remaining, cdPct, cdSeconds, label };
  });

  return (
    <Card className="live-card lc-skillbar skillbar-card" as="section">
      <SectionHeader
        title={t('live.card.skillbar')}
        icon={<Sparkles size={16} aria-hidden="true" />}
        subtitle={bar ? (anyKnownCooldown ? t('live.skillbar.sub') : t('live.skillbar.subNoCooldowns')) : undefined}
      />
      {!bar ? (
        <CardNoData text={t('live.skillbar.empty')} />
      ) : (
        <div className="skillbar" role="list" aria-label={t('live.card.skillbar')}>
          {slots.map((s) => (
            <div
              key={s.slot}
              role="listitem"
              tabIndex={0}
              className={cx('skillbar-slot', !s.skillId && 'is-empty', s.remaining !== null && 'is-cooling')}
              aria-label={s.label}
              title={s.label}
            >
              <span className="skillbar-slot-no mono" aria-hidden="true">
                {s.slot}
              </span>
              {s.skillId ? (
                <>
                  <span className="skillbar-icon">
                    {s.skill ? (
                      <SkillIcon skill={s.skill} size={38} className="skillbar-img" />
                    ) : (
                      <span className="skillbar-unknown mono" aria-hidden="true">
                        #{s.skillId}
                      </span>
                    )}
                    {s.remaining !== null && (
                      <span className="skillbar-cd" aria-hidden="true">
                        <span className="skillbar-cd-fill" style={{ height: `${s.cdPct * 100}%` }} />
                        <span className="skillbar-cd-text mono">{s.cdSeconds}</span>
                      </span>
                    )}
                  </span>
                  <span className="skillbar-name">{s.name}</span>
                </>
              ) : (
                <>
                  <span className="skillbar-icon skillbar-icon-empty" aria-hidden="true">
                    <CircleSlash size={18} />
                  </span>
                  <span className="skillbar-name is-empty">{t('live.skillbar.emptySlot')}</span>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

/* ───────────────────────────── c) Ereignis-Feed ───────────────────────────── */

const EVENT_ICONS: Record<BridgeEventType, typeof MapPin> = {
  map_change: MapPin,
  instance_start: DoorOpen,
  instance_end: DoorOpen,
  player_died: Skull,
  player_respawned: HeartPulse,
  target_changed: Crosshair,
  level_up: Sparkles,
  skill_used: Zap,
  chat_message: MessageSquare,
  dialogue: MessageCircle,
  loot: Package,
  other: CircleDot,
};

export function EventsFeedCard({ snap }: { snap: BridgeSnapshot }) {
  const t = useT();
  const locale = useLocale();
  const now = useFreshNow(15000);
  const skillsById = useSkillMap();
  const events = snap.events ?? [];
  const entities = snap.entities?.entities;

  const sorted = useMemo(
    () => events.slice().sort((a, b) => b.timestampMs - a.timestampMs || b.seq - a.seq).slice(0, MAX_EVENTS_VISIBLE),
    [events],
  );

  const entityName = useCallback(
    (id: number) => {
      const e = entities?.find((x) => x.id === id);
      if (!e) return null;
      return entityLabel(e) ?? t('live.nameUnreadable');
    },
    [entities, t],
  );
  const skillName = useCallback((id: number) => skillsById.get(id)?.name ?? null, [skillsById]);

  return (
    <Card className="live-card lc-events events-card" as="section">
      <SectionHeader
        title={t('live.card.events')}
        icon={<Radio size={16} aria-hidden="true" />}
        subtitle={t('live.events.sub')}
        actions={<Badge tone="neutral" mono>{events.length}</Badge>}
      />
      {sorted.length === 0 ? (
        <EmptyState
          compact
          icon={<Radio size={20} aria-hidden="true" />}
          title={t('live.events.emptyTitle')}
          text={t('live.events.emptyText')}
        />
      ) : (
        <>
          <ul className="event-feed" role="list" aria-label={t('live.card.events')}>
            {sorted.map((ev: BridgeEvent) => {
              const type = normalizeEventType(ev.type);
              const Icon = EVENT_ICONS[type];
              const text = describeBridgeEvent(ev, { t, skillName, entityName });
              return (
                <li key={ev.seq} className={cx('event-feed-row', `evt-${type}`)}>
                  <span className="event-feed-icon" aria-hidden="true">
                    <Icon size={14} />
                  </span>
                  <span className="event-feed-text" title={text}>
                    {text}
                  </span>
                  <span className="event-feed-time" title={formatDateTime(ev.timestampMs, locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })}>
                    {formatRelativeTime(ev.timestampMs, locale, now)}
                  </span>
                </li>
              );
            })}
          </ul>
          {events.length > MAX_EVENTS_VISIBLE && (
            <div className="feed-foot tiny dim">{t('live.events.capped', { shown: sorted.length, total: events.length })}</div>
          )}
        </>
      )}
    </Card>
  );
}

/* ───────────────────────────── d) Chat (lokal) ───────────────────────────── */

export function ChatCard({ snap }: { snap: BridgeSnapshot }) {
  const t = useT();
  const locale = useLocale();
  const chat = snap.chat ?? [];
  const sorted = useMemo(
    () => chat.slice().sort((a, b) => b.timestampMs - a.timestampMs || b.seq - a.seq).slice(0, MAX_CHAT_VISIBLE),
    [chat],
  );

  return (
    <Card className="live-card lc-chat chat-card" as="section">
      <SectionHeader
        title={t('live.card.chat')}
        icon={<MessageSquare size={16} aria-hidden="true" />}
        subtitle={t('live.chat.sub')}
        actions={
          <Badge tone="neutral" icon={<Lock size={11} aria-hidden="true" />}>
            {t('live.chat.readOnly')}
          </Badge>
        }
      />
      {sorted.length === 0 ? (
        <EmptyState
          compact
          icon={<MessageSquare size={20} aria-hidden="true" />}
          title={t('live.chat.emptyTitle')}
          text={t('live.chat.emptyText')}
        />
      ) : (
        <>
          <ul className="chat-feed" role="list" aria-label={t('live.card.chat')}>
            {sorted.map((msg: BridgeChatMessage) => {
              const ch = normalizeChatChannel(msg.channel);
              const sender = (msg.sender ?? '').trim() || '–';
              const message = msg.message ?? '';
              return (
                <li key={msg.seq} className={cx('chat-feed-row', `chat-ch-${ch}`, ch === 'emote' && 'is-emote')}>
                  <div className="chat-feed-meta">
                    <span className="chat-ch-chip">{t(CHAT_CHANNEL_KEYS[ch])}</span>
                    <span className="chat-feed-sender truncate" title={sender}>
                      {sender}
                    </span>
                    <span
                      className="chat-feed-time mono"
                      title={formatDateTime(msg.timestampMs, locale, {
                        day: '2-digit',
                        month: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    >
                      {formatTime(msg.timestampMs, locale)}
                    </span>
                  </div>
                  <div className="chat-feed-msg">{message}</div>
                </li>
              );
            })}
          </ul>
          {chat.length > MAX_CHAT_VISIBLE && (
            <div className="feed-foot tiny dim">{t('live.chat.capped', { shown: sorted.length, total: chat.length })}</div>
          )}
        </>
      )}
    </Card>
  );
}

/* ───────────────────────────── e) Gilde & Freunde ───────────────────────────── */

export function SocialCard({ snap }: { snap: BridgeSnapshot }) {
  const t = useT();
  const locale = useLocale();
  const now = useFreshNow(30000);
  const social = snap.social;
  if (!social) {
    return (
      <Card className="live-card lc-social social-card" as="section">
        <SectionHeader
          title={t('live.card.social')}
          icon={<Users size={16} aria-hidden="true" />}
          subtitle={t('live.social.sub')}
        />
        <CardNoData text={t('live.social.noData')} />
      </Card>
    );
  }
  const guild = social.guild;
  const members = social.members ?? [];
  const friends = social.friends ?? [];
  const onlineMembers = members.filter((m) => m.online === true).length;
  const onlineFriends = friends.filter((f) => f.online === true).length;

  return (
    <Card className="live-card lc-social social-card" as="section">
      <SectionHeader
        title={t('live.card.social')}
        icon={<Users size={16} aria-hidden="true" />}
        subtitle={t('live.social.sub')}
        actions={
          social.updatedAt ? (
            <span className="social-updated tiny dim" title={formatDateTime(social.updatedAt, locale)}>
              {t('live.social.updated', { time: formatRelativeTime(social.updatedAt, locale, now) })}
            </span>
          ) : undefined
        }
      />
      <div className={cx('social-guild', !guild && 'is-empty')}>
        <span className="social-guild-crest" aria-hidden="true">
          <Shield size={18} />
        </span>
        <div className="social-guild-text">
          <div className="social-guild-name truncate" title={guild?.name ?? undefined}>
            {guild?.name?.trim() || t('live.social.noGuild')}
          </div>
          {guild?.tag?.trim() && <span className="social-guild-tag mono">{guild.tag.trim()}</span>}
        </div>
        {members.length > 0 && (
          <span className="social-guild-meta tiny dim">{t('live.social.online', { online: onlineMembers, total: members.length })}</span>
        )}
      </div>

      <div className="social-cols">
        <div className="social-col">
          <div className="social-col-head">
            <span className="eyebrow">{t('live.social.members')}</span>
            {members.length > 0 && (
              <span className="social-col-count mono">
                {onlineMembers}/{members.length}
              </span>
            )}
          </div>
          {members.length === 0 ? (
            <div className="social-empty tiny dim">{t('live.social.emptyMembers')}</div>
          ) : (
            <ul className="social-list" role="list">
              {members.map((m, i) => {
                const online = m.online === true;
                return (
                  <li key={`${m.name}-${i}`} className={cx('social-row', online && 'is-online', m.online === null && 'is-unknown')}>
                    <span
                      className={cx('social-dot', online && 'is-online')}
                      aria-label={online ? t('status.online') : t('status.offline')}
                      role="img"
                    />
                    <span className="social-name truncate" title={m.name}>
                      {m.name}
                    </span>
                    {m.rank !== null && m.rank !== undefined && (
                      <span className="social-rank tiny dim">{t('live.social.rank', { rank: m.rank })}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="social-col">
          <div className="social-col-head">
            <span className="eyebrow">{t('live.social.friends')}</span>
            {friends.length > 0 && (
              <span className="social-col-count mono">
                {onlineFriends}/{friends.length}
              </span>
            )}
          </div>
          {friends.length === 0 ? (
            <div className="social-empty tiny dim">{t('live.social.emptyFriends')}</div>
          ) : (
            <ul className="social-list" role="list">
              {friends.map((f, i) => {
                const online = f.online === true;
                return (
                  <li key={`${f.name}-${i}`} className={cx('social-row', online && 'is-online')}>
                    <span
                      className={cx('social-dot', online && 'is-online')}
                      aria-label={online ? t('status.online') : t('status.offline')}
                      role="img"
                    />
                    <span className="social-name truncate" title={f.name}>
                      {f.name}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </Card>
  );
}

/* ───────────────────────────── f) Metriken ───────────────────────────── */

export function MetricsCard({ snap }: { snap: BridgeSnapshot }) {
  const t = useT();
  const locale = useLocale();
  const m = snap.metrics;
  if (!m) {
    return (
      <Card className="live-card lc-metrics metrics-card" as="section">
        <SectionHeader
          title={t('live.card.metrics')}
          icon={<Gauge size={16} aria-hidden="true" />}
          subtitle={t('live.metrics.sub')}
        />
        <CardNoData text={t('live.metrics.noData')} />
      </Card>
    );
  }
  const ping = m.pingMs;
  const pingAvailable = ping !== null && Number.isFinite(ping);
  const pingTone = !pingAvailable ? 'none' : (ping as number) < 80 ? 'good' : (ping as number) < 150 ? 'warn' : 'bad';
  // No safe ping source (hookless / GWToolbox mode): show a neutral "n/v" instead of a dash or a fake value.
  const pingNaHint = t('live.metrics.pingNaHint');
  const pingSub = !pingAvailable
    ? t('live.metrics.pingNaSub')
    : pingTone === 'good'
      ? t('live.metrics.pingGood')
      : pingTone === 'warn'
        ? t('live.metrics.pingOk')
        : t('live.metrics.pingBad');
  const hz = m.gameThreadHz;
  const uptime = Math.max(0, m.uptimeSeconds);

  return (
    <Card className="live-card lc-metrics metrics-card" as="section">
      <SectionHeader
        title={t('live.card.metrics')}
        icon={<Gauge size={16} aria-hidden="true" />}
        subtitle={t('live.metrics.sub')}
      />
      <div className="metric-grid">
        <div
          className={cx('metric-tile', pingTone === 'warn' && 'is-warn', pingTone === 'bad' && 'is-bad', pingTone === 'good' && 'is-good', !pingAvailable && 'is-na')}
          title={pingAvailable ? undefined : pingNaHint}
        >
          <div className="metric-head">
            <span className="eyebrow">{t('live.metrics.ping')}</span>
            <span className="metric-icon" aria-hidden="true">
              <Wifi size={14} />
            </span>
          </div>
          <div className="metric-value mono">
            {pingAvailable ? t('live.metrics.pingValue', { value: formatNumber(Math.round(ping as number), locale) }) : t('live.metrics.pingNa')}
          </div>
          <div className="metric-sub truncate" title={pingAvailable ? pingSub : pingNaHint}>
            {pingSub}
          </div>
        </div>
        <div className="metric-tile">
          <div className="metric-head">
            <span className="eyebrow">{t('live.metrics.hz')}</span>
            <span className="metric-icon" aria-hidden="true">
              <Gauge size={14} />
            </span>
          </div>
          <div className="metric-value mono">
            {hz !== null && Number.isFinite(hz)
              ? t('live.metrics.hzValue', {
                  value: formatNumber(hz, locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
                })
              : '–'}
          </div>
          <div className="metric-sub truncate" title={hz !== null && Number.isFinite(hz) ? t('live.metrics.hzSub') : undefined}>
            {hz !== null && Number.isFinite(hz) ? t('live.metrics.hzSub') : t('live.metrics.hzNone')}
          </div>
        </div>
        <div className="metric-tile">
          <div className="metric-head">
            <span className="eyebrow">{t('live.metrics.uptime')}</span>
            <span className="metric-icon" aria-hidden="true">
              <Timer size={14} />
            </span>
          </div>
          <div className="metric-value mono">{formatClock(uptime)}</div>
          <div className="metric-sub truncate">{t('live.metrics.uptimeSub')}</div>
        </div>
      </div>
    </Card>
  );
}
