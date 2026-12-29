import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Activity,
  Armchair,
  Coins,
  ExternalLink,
  HeartPulse,
  Info,
  MapPin,
  MonitorUp,
  Package,
  PlugZap,
  Power,
  RefreshCw,
  ScrollText,
  Settings2,
  Swords,
  Syringe,
  TriangleAlert,
  Trophy,
  Users,
  Wrench,
  Zap,
} from 'lucide-react';
import type {
  BridgeCapability,
  BridgeSnapshot,
  BridgeStatus,
  LiveCharacterInfo,
  LivePartyMember,
  TraderQuoteEntry,
} from '@shared/contracts';
import { useAppStore } from '@renderer/store';
import { useT, useLocale, type TranslationKey } from '@renderer/i18n';
import { rpc } from '@renderer/lib/bridge';
import {
  BRIDGE_ALL_CAPS,
  BRIDGE_CAPABILITY_KEYS,
  BRIDGE_DOCS_URL,
  BRIDGE_STUFE1_CAPS,
  BRIDGE_STUFE2_CAPS,
  INVENTORY_PREVIEW_COUNT,
  LIVE_CARD_LABEL_KEYS,
  behaviorLabel,
  characterSwitchConfirm,
  characterSwitchSuccessKey,
  cleanEnum,
  countCapabilities,
  hasCapability,
  missingLiveCards,
  normalizeInventoryItems,
  visibleLiveCards,
} from '@renderer/lib/live';
import { useLiveProvider } from '@renderer/lib/useLive';
import { formatGold } from '@renderer/lib/domain';
import { valueInventory } from '@renderer/lib/valuation';
import { formatNumber, formatPercent, formatRelativeTime, formatWhole } from '@renderer/lib/format';
import { useClock } from '@renderer/lib/hooks';
import { initials, profColorVar, profCombo, profName } from '@renderer/lib/professions';
import { Badge, Button, Card, PageHeader, ProgressBar, SectionHeader, cx } from '@renderer/components/ui';
import {
  ChatCard,
  EventsFeedCard,
  MetricsCard,
  NearbyCard,
  SkillbarCard,
  SocialCard,
} from '@renderer/components/LiveBridgeCards';
import { localizeBackendError } from '@renderer/lib/errors';

type Stufe1Snapshot = BridgeSnapshot;

/** Stable empty quote list (avoids re-render loops when no trader snapshot is loaded). */
const NO_QUOTE_ENTRIES: TraderQuoteEntry[] = [];

function NoData({ text }: { text: string }) {
  return <div className="live-nodata">{text}</div>;
}

/* ───────────────────────────── Provider strip ───────────────────────────── */

function ProviderStrip({ clock, bridge }: { clock: number; bridge: BridgeSnapshot | null }) {
  const t = useT();
  const locale = useLocale();

  if (bridge && bridge.status.state === 'connected') {
    const st = bridge.status;
    const caps = st.capabilities ?? [];
    const ordered: BridgeCapability[] = [
      ...BRIDGE_ALL_CAPS.filter((c) => caps.includes(c)),
      ...caps.filter((c) => !BRIDGE_ALL_CAPS.includes(c)),
    ];
    const url = st.baseUrl ?? (st.port !== null ? `http://127.0.0.1:${st.port}` : '–');
    return (
      <div className="live-provider-strip is-bridge">
        <div className="live-provider-row">
          <span className="status-dot-wrap tone-success" aria-hidden="true">
            <span className="status-dot" />
          </span>
          <span className="live-status-text">{t('live.strip.bridgeUrl', { url })}</span>
          {st.port !== null && <span className="provider-chip mono">{t('live.strip.port', { port: st.port })}</span>}
          {st.bridgeVersion && <span className="provider-chip mono">{t('live.strip.bridgeVersion', { version: st.bridgeVersion })}</span>}
          {st.gwcaVersion && <span className="provider-chip mono">{t('live.strip.gwcaVersion', { version: st.gwcaVersion })}</span>}
          {st.pid !== null && <span className="provider-chip mono">{t('live.strip.pid', { pid: st.pid })}</span>}
          <span className="grow" />
          {bridge.updatedAt && (
            <span className="dim tiny">{t('live.status.updated', { time: formatRelativeTime(bridge.updatedAt, locale, clock) })}</span>
          )}
        </div>
        <div className="live-provider-caps">
          <span className="eyebrow live-caps-label">{t('live.strip.capabilities')}</span>
          <div className="live-caps-list">
            {ordered.length === 0 ? (
              <span className="dim tiny">{t('live.strip.noCaps')}</span>
            ) : (
              ordered.map((c) => (
                <span key={c} className="cap-chip" title={c}>
                  {BRIDGE_ALL_CAPS.includes(c) ? t(BRIDGE_CAPABILITY_KEYS[c]) : c}
                </span>
              ))
            )}
          </div>
        </div>
        {st.error && <div className="live-status-error">{st.error}</div>}
      </div>
    );
  }

  return null;
}

/* ───────────────────────────── ReforgedBridge setup ───────────────────────────── */

function bridgeInjectError(raw: string, t: (k: TranslationKey) => string): string {
  if (/disabled|mode|deaktiv/i.test(raw)) return t('live.setup.bridge.injectDisabled');
  if (/no[_ ]?(game|process|gw)|not[_ ]?running|kein|gw\.exe|läuft nicht|not found/i.test(raw)) {
    return t('live.setup.bridge.injectNoGame');
  }
  return raw || t('common.unknownError');
}

function BridgeSetup({
  compact,
  rescanning,
  onRescan,
  onOpenSettings,
}: {
  compact?: boolean;
  rescanning: boolean;
  onRescan: () => void;
  onOpenSettings: () => void;
}) {
  const t = useT();
  const config = useAppStore((s) => s.config);
  const bridge = useAppStore((s) => s.bridge);
  const gameStatus = useAppStore((s) => s.gameStatus);
  const setBridgeSnapshot = useAppStore((s) => s.setBridgeSnapshot);
  const pushToast = useAppStore((s) => s.pushToast);
  const [injecting, setInjecting] = useState(false);

  const status = bridge?.status;
  const mode = config?.api.mode ?? 'bridge';
  const enabled = config?.api.bridge.enabled ?? true;
  const bridgeDisabled = mode === 'off' || !enabled;
  const scanning = status?.state === 'scanning';
  const running = gameStatus.state === 'running';
  const pid = gameStatus.pid;

  const refreshSnapshot = () => {
    rpc('bridge:getSnapshot')
      .then((snap) => useAppStore.getState().setBridgeSnapshot(snap))
      .catch(() => undefined);
  };

  const inject = async () => {
    if (injecting) return;
    setInjecting(true);
    try {
      const res = await rpc('bridge:inject');
      if (res.ok) {
        pushToast({ kind: 'success', title: t('live.setup.bridge.injectOk') });
      } else {
        pushToast({ kind: 'error', title: t('live.setup.bridge.injectFailed'), message: bridgeInjectError(res.error ?? '', t) });
      }
      refreshSnapshot();
    } catch (err) {
      pushToast({ kind: 'error', title: t('live.setup.bridge.injectFailed'), message: localizeBackendError(err, t) });
    } finally {
      setInjecting(false);
    }
  };

  const openDocs = async () => {
    try {
      await rpc('app:openExternal', { url: BRIDGE_DOCS_URL });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  // While a scan is running, refresh the snapshot once shortly after so the UI catches up quickly.
  useEffect(() => {
    if (!scanning) return;
    const id = window.setTimeout(() => {
      rpc('bridge:getSnapshot')
        .then((snap) => useAppStore.getState().setBridgeSnapshot(snap))
        .catch(() => undefined);
    }, 1200);
    return () => window.clearTimeout(id);
  }, [scanning]);

  const steps = [
    t('live.setup.bridge.step1'),
    t('live.setup.bridge.step2'),
    t('live.setup.bridge.step3'),
    t('live.setup.bridge.step4'),
  ];

  return (
    <div className={cx('live-setup-wrap', compact && 'is-compact')}>
      <div className={cx('card live-setup live-setup-bridge', compact && 'live-setup-compact')}>
        {!compact && (
          <div className="live-setup-art" aria-hidden="true">
            <div className="live-radar live-radar-bridge">
              <span className="live-radar-sweep" />
              <span className="live-radar-ring live-radar-ring-1" />
              <span className="live-radar-ring live-radar-ring-2" />
              <span className="live-radar-ring live-radar-ring-3" />
              <PlugZap size={32} className="live-radar-icon" />
            </div>
          </div>
        )}
        <Badge tone={scanning ? 'warning' : status?.state === 'error' ? 'danger' : bridgeDisabled ? 'neutral' : 'accent'} dot>
          {scanning
            ? t('live.setup.scanning')
            : status?.state === 'error'
              ? t('live.provider.error')
              : bridgeDisabled
                ? t('live.provider.disabled')
                : t('live.setup.offline')}
        </Badge>
        <h2 className="live-setup-title">{t('live.setup.bridge.title')}</h2>
        <p className="live-setup-text">{t('live.setup.bridge.text')}</p>

        <ol className="live-setup-steps live-setup-steps-4">
          {steps.map((s, i) => (
            <li key={i}>
              <span className="live-step-num mono">{i + 1}</span>
              <span>{s}</span>
            </li>
          ))}
        </ol>

        {status?.state === 'error' && status.error && (
          <div className="live-callout is-error" role="alert">
            <TriangleAlert size={14} aria-hidden="true" />
            <span>
              {t('live.setup.bridge.errorPrefix')}: {status.error}
            </span>
          </div>
        )}

        {bridgeDisabled && (
          <div className="live-callout is-warning">
            <Info size={14} aria-hidden="true" />
            <span>{t('live.setup.bridge.disabledText')}</span>
            <button type="button" className="link-btn" onClick={onOpenSettings}>
              {t('live.setup.bridge.openSettings')}
            </button>
          </div>
        )}

        <div className={cx('live-setup-gamehint', running && 'is-running')}>
          <span className={cx('status-dot-wrap', running ? 'tone-success' : 'tone-neutral')} aria-hidden="true">
            <span className="status-dot" />
          </span>
          <span>{running ? t('live.setup.bridge.gameRunning', { pid: pid ?? '–' }) : t('live.setup.bridge.gameNotRunning')}</span>
        </div>

        <div className="live-setup-actions">
          <Button
            variant="primary"
            icon={<Syringe size={15} aria-hidden="true" />}
            loading={injecting}
            disabled={scanning || bridgeDisabled || injecting}
            onClick={() => void inject()}
          >
            {t('live.setup.bridge.inject')}
          </Button>
          <Button
            variant="secondary"
            icon={<RefreshCw size={15} className={cx((rescanning || scanning) && 'spin')} aria-hidden="true" />}
            loading={rescanning}
            disabled={scanning || bridgeDisabled}
            onClick={onRescan}
          >
            {t('live.rescan')}
          </Button>
          <Button variant="ghost" icon={<ExternalLink size={14} aria-hidden="true" />} onClick={() => void openDocs()}>
            {t('live.setup.bridge.docs')}
          </Button>
        </div>

        <div className="live-setup-manual">
          <div className="live-setup-manual-title">
            <Wrench size={13} aria-hidden="true" /> {t('live.setup.bridge.manualTitle')}
          </div>
          <p>{t('live.setup.bridge.manualText')}</p>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────────── Live off ───────────────────────────── */

function LiveOff({ onOpenSettings }: { onOpenSettings: () => void }) {
  const t = useT();
  return (
    <div className="live-setup-wrap">
      <div className="card live-setup live-setup-off">
        <div className="live-setup-art" aria-hidden="true">
          <div className="live-radar live-radar-off">
            <span className="live-radar-ring live-radar-ring-1" />
            <span className="live-radar-ring live-radar-ring-2" />
            <span className="live-radar-ring live-radar-ring-3" />
            <Power size={30} className="live-radar-icon" />
          </div>
        </div>
        <Badge tone="neutral" dot>
          {t('live.provider.disabled')}
        </Badge>
        <h2 className="live-setup-title">{t('live.off.title')}</h2>
        <p className="live-setup-text">{t('live.off.text')}</p>
        <div className="live-setup-actions">
          <Button variant="primary" icon={<Settings2 size={15} aria-hidden="true" />} onClick={onOpenSettings}>
            {t('live.off.openSettings')}
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────────── Stufe-1 connected cards ───────────────────────────── */

function CharacterCard({
  snap,
  onSwitch,
  canSwitch = true,
  switching = null,
  headingKey = 'live.character.switch',
  hintKey = null,
}: {
  snap: Stufe1Snapshot;
  /** Launcher-based switch: confirm + `game:restartWithCharacter` (restarts Gw.exe with the character). */
  onSwitch: (character: LiveCharacterInfo) => void;
  canSwitch?: boolean;
  /** UUID of the character currently being switched (row shows a spinner, other buttons are disabled). */
  switching?: string | null;
  headingKey?: TranslationKey;
  hintKey?: TranslationKey | null;
}) {
  const t = useT();
  const ch = snap.currentCharacter;
  const ps = snap.playerState;
  const login = snap.login;
  const info = snap.info;
  const primary = ch?.primary ?? ps?.primaryProfession ?? 0;
  const secondary = ch?.secondary ?? ps?.secondaryProfession ?? 0;
  const name = ch?.name ?? login?.characterName ?? t('live.character.none');
  const others = (snap.characters ?? []).filter((c) => c.uuid !== ch?.uuid);
  const maxChars = 6;

  return (
    <Card className="live-card lc-char span-4 char-card" as="section">
      <SectionHeader title={t('live.character.title')} icon={<Armchair size={16} aria-hidden="true" />} />
      <div className="char-main">
        <div
          className="char-avatar"
          style={{
            background: `linear-gradient(145deg, ${profColorVar(primary)}, color-mix(in srgb, ${profColorVar(primary)} 30%, var(--bg-surface)))`,
          }}
          aria-hidden="true"
        >
          <span>{initials(name)}</span>
        </div>
        <div className="char-text">
          <div className="char-name truncate" title={name}>
            {name}
          </div>
          <div className="char-sub">
            {ch?.level ? `${t('live.character.level', { level: ch.level })} · ` : ''}
            {profName(primary) || t('live.unknown')}
            {secondary ? ` / ${profName(secondary)}` : ''}
          </div>
          <div className="char-badges">
            {cleanEnum(ch?.campaign) && <Badge tone="neutral">{cleanEnum(ch?.campaign)}</Badge>}
            {ch?.pvp && <Badge tone="violet">PvP</Badge>}
            {ch && <Badge tone="accent">{profCombo(primary, secondary)}</Badge>}
          </div>
        </div>
      </div>
      <dl className="char-meta">
        <div>
          <dt>{t('live.character.account')}</dt>
          <dd className="truncate" title={info?.accountName ?? undefined}>
            {info?.accountName || '–'}
          </dd>
        </div>
        <div>
          <dt>{t('live.character.email')}</dt>
          <dd className="truncate" title={login?.email ?? undefined}>
            {login?.email || '–'}
          </dd>
        </div>
        <div className="char-meta-wide">
          <dt>{t('live.character.uuid')}</dt>
          <dd className="mono truncate" title={ch?.uuid ?? undefined}>
            {ch?.uuid ?? '–'}
          </dd>
        </div>
      </dl>
      {others.length > 0 && (
        <div className="char-switch">
          <div className="eyebrow">{t(headingKey)}</div>
          <ul>
            {others.slice(0, maxChars).map((c) => (
              <li key={c.uuid} className={cx(switching === c.uuid && 'is-switching')}>
                <span className="prof-dot" style={{ background: profColorVar(c.primary) }} aria-hidden="true" />
                <span className="char-switch-name truncate" title={c.name}>
                  {c.name}
                </span>
                <span className="char-switch-meta tiny dim">
                  {t('live.character.level', { level: c.level })} · {profCombo(c.primary, c.secondary)}
                </span>
                {canSwitch && (
                  <Button
                    variant="secondary"
                    size="xs"
                    loading={switching === c.uuid}
                    disabled={switching !== null && switching !== c.uuid}
                    aria-label={`${t('live.character.switchAction')} – ${c.name}`}
                    title={`${t('live.character.switchAction')} – ${c.name}`}
                    onClick={() => onSwitch(c)}
                  >
                    {t('live.character.switchAction')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {!canSwitch && (
            <div className="char-switch-hint">
              <Info size={12} aria-hidden="true" /> {t('live.character.switchHint')}
            </div>
          )}
          {canSwitch && hintKey && (
            <div className="char-switch-hint">
              <Info size={12} aria-hidden="true" /> {t(hintKey)}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function VitalityCard({ snap }: { snap: Stufe1Snapshot }) {
  const t = useT();
  const locale = useLocale();
  const ps = snap.playerState;
  const hpPct = ps && ps.maxHp > 0 ? Math.max(0, Math.min(1, ps.currentHp / ps.maxHp)) : 0;
  const enPct = ps && ps.maxEnergy > 0 ? Math.max(0, Math.min(1, ps.currentEnergy / ps.maxEnergy)) : 0;

  return (
    <Card className="live-card lc-vitals span-4 vitals-card" as="section">
      <SectionHeader title={t('live.vitals.title')} icon={<HeartPulse size={16} aria-hidden="true" />} />
      {ps ? (
        <>
          <div className="vital-big">
            <div className="vital-big-head">
              <span className="vital-big-label">
                <HeartPulse size={14} aria-hidden="true" /> {t('live.vitals.health')}
              </span>
              <span className="mono vital-big-num">
                {formatWhole(ps.currentHp, locale)} <span className="dim">/ {formatWhole(ps.maxHp, locale)}</span>
              </span>
            </div>
            <ProgressBar value={hpPct} tone={hpPct < 0.3 ? 'danger' : 'success'} height={10} label={t('live.vitals.health')} />
          </div>
          <div className="vital-big">
            <div className="vital-big-head">
              <span className="vital-big-label">
                <Zap size={14} aria-hidden="true" /> {t('live.vitals.energy')}
              </span>
              <span className="mono vital-big-num">
                {formatWhole(ps.currentEnergy, locale)} <span className="dim">/ {formatWhole(ps.maxEnergy, locale)}</span>
              </span>
            </div>
            <ProgressBar value={enPct} tone="info" height={10} label={t('live.vitals.energy')} />
          </div>
          <dl className="vitals-meta">
            <div>
              <dt>{t('live.vitals.level')}</dt>
              <dd className="mono">{ps.level ? formatWhole(ps.level, locale) : snap.currentCharacter?.level || '–'}</dd>
            </div>
            <div>
              <dt>{t('live.vitals.xp')}</dt>
              <dd className="mono">{formatWhole(ps.currentExperience, locale)}</dd>
            </div>
            <div>
              <dt>{t('live.vitals.position')}</dt>
              <dd className="mono">
                {Math.round(ps.posX)} / {Math.round(ps.posY)}
              </dd>
            </div>
          </dl>
        </>
      ) : (
        <NoData text={t('live.noData')} />
      )}
    </Card>
  );
}

function MapCard({ snap }: { snap: Stufe1Snapshot }) {
  const t = useT();
  const inst = snap.instance;
  const ch = snap.currentCharacter;
  if (!inst && !ch) {
    return (
      <Card className="live-card lc-map span-4" as="section">
        <SectionHeader title={t('live.map.title')} icon={<MapPin size={16} aria-hidden="true" />} />
        <NoData text={t('live.noData')} />
      </Card>
    );
  }
  const region = cleanEnum(inst?.region) || t('live.unknown');
  const campaign = cleanEnum(inst?.campaign);
  const continent = cleanEnum(inst?.continent);
  const difficulty = cleanEnum(inst?.difficulty);
  const type = cleanEnum(inst?.type);
  const language = cleanEnum(inst?.language);
  const foes = inst ? Math.max(0, inst.foesKilled) : 0;
  const toKill = inst ? Math.max(0, inst.foesToKill) : 0;
  const foesPct = toKill > 0 ? Math.min(1, foes / toKill) : 0;

  return (
    <Card className="live-card lc-map span-4 map-card" as="section">
      <SectionHeader
        title={t('live.map.title')}
        icon={<MapPin size={16} aria-hidden="true" />}
        actions={<span className="mono map-id-chip">#{inst?.mapId ?? ch?.mapId ?? '–'}</span>}
      />
      <div className="map-region">{region}</div>
      <div className="map-badges">
        {type && <Badge tone="accent">{type}</Badge>}
        {difficulty && <Badge tone={difficulty.toLowerCase().includes('hard') ? 'danger' : 'neutral'}>{difficulty}</Badge>}
        {inst && inst.districtNumber > 0 && <Badge tone="neutral">{t('live.map.district', { n: inst.districtNumber })}</Badge>}
        {inst?.districtRegion && <Badge tone="neutral">{cleanEnum(inst.districtRegion) || t('live.unknown')}</Badge>}
      </div>
      {inst && toKill > 0 && (
        <div className="map-foes">
          <div className="map-foes-head">
            <span className="eyebrow">{t('live.map.foes')}</span>
            <span className="mono">
              {foes} / {toKill}
            </span>
          </div>
          <ProgressBar value={foesPct} tone={foesPct >= 1 ? 'success' : 'accent'} height={7} label={t('live.map.foes')} />
        </div>
      )}
      <dl className="map-meta">
        <div>
          <dt>{t('live.map.campaign')}</dt>
          <dd>{campaign || t('live.unknown')}</dd>
        </div>
        <div>
          <dt>{t('live.map.continent')}</dt>
          <dd>{continent || t('live.unknown')}</dd>
        </div>
        <div>
          <dt>{t('live.map.language')}</dt>
          <dd>{language || t('live.unknown')}</dd>
        </div>
      </dl>
    </Card>
  );
}

const CURRENCIES: { key: keyof NonNullable<Stufe1Snapshot['playerState']>; maxKey: keyof NonNullable<Stufe1Snapshot['playerState']>; totalKey: keyof NonNullable<Stufe1Snapshot['playerState']>; labelKey: TranslationKey; color: string }[] = [
  { key: 'currentLuxon', maxKey: 'maxLuxon', totalKey: 'totalLuxon', labelKey: 'live.currency.luxon', color: '#38d6c8' },
  { key: 'currentKurzick', maxKey: 'maxKurzick', totalKey: 'totalKurzick', labelKey: 'live.currency.kurzick', color: '#b78bff' },
  { key: 'currentImperial', maxKey: 'maxImperial', totalKey: 'totalImperial', labelKey: 'live.currency.imperial', color: '#ff7f6e' },
  { key: 'currentBalthazar', maxKey: 'maxBalthazar', totalKey: 'totalBalthazar', labelKey: 'live.currency.balthazar', color: '#e4b45e' },
];

function CurrenciesCard({ snap }: { snap: Stufe1Snapshot }) {
  const t = useT();
  const locale = useLocale();
  const ps = snap.playerState;
  return (
    <Card className="live-card lc-currency span-5 currencies-card" as="section">
      <SectionHeader title={t('live.currency.title')} icon={<Coins size={16} aria-hidden="true" />} subtitle={t('live.currency.sub')} />
      {ps ? (
        <div className="currency-grid">
          {CURRENCIES.map((c) => {
            const cur = Number(ps[c.key]) || 0;
            const max = Number(ps[c.maxKey]) || 0;
            const total = Number(ps[c.totalKey]) || 0;
            const pct = max > 0 ? Math.min(1, cur / max) : 0;
            return (
              <div className="currency-tile" key={c.key} style={{ ['--cur-color' as string]: c.color }}>
                <div className="currency-head">
                  <span className="currency-name">{t(c.labelKey)}</span>
                  {max > 0 && <span className="currency-pct mono">{formatPercent(pct, locale)}</span>}
                </div>
                <div className="currency-value mono">
                  {formatNumber(cur, locale)}
                  {max > 0 && <span className="dim"> / {formatNumber(max, locale)}</span>}
                </div>
                <ProgressBar value={pct} tone="accent" height={5} className="currency-bar" label={t(c.labelKey)} />
                <div className="currency-total tiny dim">{t('live.currency.total', { total: formatNumber(total, locale) })}</div>
              </div>
            );
          })}
        </div>
      ) : (
        <NoData text={t('live.noData')} />
      )}
    </Card>
  );
}

function TitleCard({ snap }: { snap: Stufe1Snapshot }) {
  const t = useT();
  const locale = useLocale();
  const title = snap.title;
  if (!title) {
    return (
      <Card className="live-card lc-title span-4" as="section">
        <SectionHeader title={t('live.title.title')} icon={<Trophy size={16} aria-hidden="true" />} />
        <NoData text={t('live.title.noTitle')} />
      </Card>
    );
  }
  const name = title.titleName && title.titleName.trim() ? title.titleName.trim() : t('live.title.fallback', { id: title.id });
  const cur = Math.max(0, title.currentPoints);
  const from = Math.max(0, title.pointsForCurrentRank);
  const to = Math.max(0, title.pointsForNextRank);
  let ratio: number;
  if (title.isPercentage) {
    ratio = Math.max(0, Math.min(1, cur / (to > 0 ? to : 100)));
  } else if (to > from) {
    ratio = Math.max(0, Math.min(1, (cur - from) / (to - from)));
  } else {
    ratio = title.tierNumber >= title.maxTierNumber ? 1 : 0;
  }
  return (
    <Card className="live-card lc-title span-4 title-card" as="section">
      <SectionHeader
        title={t('live.title.title')}
        icon={<Trophy size={16} aria-hidden="true" />}
        actions={title.isPercentage ? <Badge tone="violet">{t('live.title.percentage')}</Badge> : undefined}
      />
      <div className="title-name">{name}</div>
      <div className="title-tier">
        <span className="eyebrow">{t('live.title.tier')}</span>
        <span className="mono title-tier-value">
          {title.tierNumber} <span className="dim">/ {title.maxTierNumber}</span>
        </span>
      </div>
      <ProgressBar value={ratio} tone="accent" height={8} label={t('live.title.progress')} />
      <div className="title-points">
        <span className="mono">{formatNumber(cur, locale)}</span>
        {!title.isPercentage && (
          <span className="dim mono tiny">
            {formatNumber(from, locale)} → {formatNumber(to, locale)}
          </span>
        )}
      </div>
      <div className="title-pips" aria-hidden="true">
        {Array.from({ length: Math.max(1, Math.min(20, title.maxTierNumber)) }, (_, i) => (
          <span key={i} className={cx('title-pip', i < title.tierNumber && 'is-on')} />
        ))}
      </div>
    </Card>
  );
}

interface HealthRowView {
  key: string;
  name: string;
  desc: string;
  status: string;
  ok: boolean;
  /** Multi-line rows (e.g. localized capability lists) wrap instead of truncating with an ellipsis. */
  wrap?: boolean;
}

function bridgeStateLabel(state: BridgeStatus['state'], t: (k: TranslationKey) => string): string {
  if (state === 'connected') return t('live.health.stateConnected');
  if (state === 'scanning') return t('live.status.scanning');
  if (state === 'error') return t('live.status.error');
  return t('live.status.unavailable');
}

function HealthCard({ snap }: { snap: BridgeSnapshot }) {
  const t = useT();
  const locale = useLocale();
  const clock = useClock();

  const st = snap.status;
  const h = snap.health;
  const caps = (st.capabilities && st.capabilities.length > 0 ? st.capabilities : h?.capabilities) ?? [];
  const t1 = countCapabilities(caps, BRIDGE_STUFE1_CAPS);
  const t2 = countCapabilities(caps, BRIDGE_STUFE2_CAPS);
  const pid = h?.processId ?? st.pid;
  const protocol = h?.protocol ?? st.protocol;
  const bridgeVersion = h?.bridgeVersion ?? st.bridgeVersion;
  const gwcaVersion = h?.gwcaVersion ?? st.gwcaVersion;
  const healthy = st.state === 'connected';
  const title = t('live.health.title');
  const statusText = bridgeStateLabel(st.state, t);
  const rows: HealthRowView[] = [
      {
        key: 'process',
        name: t('live.health.bridgeProcess'),
        desc: t('live.health.bridgeProcessDesc', { pid: pid ?? '–', protocol: protocol ?? '–' }),
        status: healthy ? t('live.health.stateConnected') : statusText,
        ok: healthy,
      },
      {
        key: 'bridge',
        name: t('live.health.bridgeVersion'),
        desc: t('live.health.bridgeVersionDesc', { version: bridgeVersion ?? '–' }),
        status: t('live.health.stateActive'),
        ok: !!bridgeVersion,
      },
      {
        key: 'gwca',
        name: t('live.health.gwca'),
        desc: gwcaVersion ? t('live.health.gwcaDesc', { version: gwcaVersion }) : '–',
        status: t(gwcaVersion ? 'live.health.stateLoaded' : 'live.health.gwcaMissing'),
        ok: !!gwcaVersion,
      },
      {
        key: 'tier1',
        name: t('live.health.tier1'),
        // Localized labels (no raw English capability ids) and wrapped so nothing is cut off in the narrow card.
        desc: BRIDGE_STUFE1_CAPS.map((c) => t(BRIDGE_CAPABILITY_KEYS[c])).join(' · '),
        status: t('live.health.capsValue', { have: t1, total: BRIDGE_STUFE1_CAPS.length }),
        ok: t1 === BRIDGE_STUFE1_CAPS.length,
        wrap: true,
      },
      {
        key: 'tier2',
        name: t('live.health.tier2'),
        desc: BRIDGE_STUFE2_CAPS.map((c) => t(BRIDGE_CAPABILITY_KEYS[c])).join(' · '),
        status: t('live.health.capsValue', { have: t2, total: BRIDGE_STUFE2_CAPS.length }),
        ok: t2 === BRIDGE_STUFE2_CAPS.length,
        wrap: true,
      },
  ];
  const footer: ReactNode = (
    <>
      PID <span className="mono">{pid ?? '–'}</span> · v<span className="mono">{protocol ?? '–'}</span>
      {st.lastCheckedAt && <> · {formatRelativeTime(st.lastCheckedAt, locale, clock)}</>}
    </>
  );

  return (
    <Card className="live-card lc-health span-3 health-card" as="section">
      <SectionHeader
        title={title}
        icon={<Activity size={16} aria-hidden="true" />}
        actions={
          <Badge tone={healthy ? 'success' : 'warning'} dot>
            {statusText}
          </Badge>
        }
      />
      <ul className="health-list">
        {rows.map((r, i) => (
          <li key={`${r.key}-${i}`} className={cx('health-row', r.wrap && 'is-wrap')} title={r.desc || undefined}>
            <span className={cx('health-dot', r.ok ? 'is-ok' : 'is-warn')} aria-hidden="true" />
            <div className="health-text">
              <div className="health-name">{r.name}</div>
              {r.desc && <div className={cx('health-desc', r.wrap ? 'is-wrap' : 'truncate')}>{r.desc}</div>}
            </div>
            <span className={cx('health-status tiny', r.ok ? 'is-ok' : 'is-warn')}>{r.status}</span>
          </li>
        ))}
      </ul>
      <div className="health-foot tiny dim">{footer}</div>
    </Card>
  );
}

function PartyCard({ snap }: { snap: Stufe1Snapshot }) {
  const t = useT();
  const catalog = useAppStore((s) => s.builds?.catalog);
  const { skillsById, attrById } = useMemo(() => {
    const skills = new Map<number, string>();
    const attrs = new Map<number, string>();
    for (const s of catalog?.skills ?? []) skills.set(s.id, s.name);
    for (const a of catalog?.attributes ?? []) attrs.set(a.id, a.shortName || a.name);
    return { skillsById: skills, attrById: attrs };
  }, [catalog]);
  const entries: LivePartyMember[] = snap.party?.entries ?? [];
  return (
    <Card className="live-card lc-party span-5 party-card" as="section">
      <SectionHeader title={t('live.party.title')} icon={<Users size={16} aria-hidden="true" />} subtitle={t('live.party.sub', { count: entries.length })} />
      {entries.length === 0 ? (
        <NoData text={t('live.party.empty')} />
      ) : (
        <ul className="party-list">
          {entries.map((m) => {
            const skills = (m.build?.skills ?? []).filter((id) => id > 0);
            const names = skills.map((id) => skillsById.get(id)).filter((n): n is string => !!n);
            const attrs = (m.build?.attributes ?? []).filter((a) => (a.basePoints ?? a.totalPoints ?? 0) > 0);
            return (
              <li key={m.heroId} className="party-row">
                <span className="party-hero-id mono">{t('live.party.hero', { id: m.heroId })}</span>
                <div className="party-main">
                  <div className="party-top">
                    <span className="prof-dot" style={{ background: profColorVar(m.build?.primary) }} aria-hidden="true" />
                    {m.build?.secondary ? <span className="prof-dot prof-dot-stack" style={{ background: profColorVar(m.build.secondary) }} aria-hidden="true" /> : null}
                    <span className="party-prof">{profCombo(m.build?.primary, m.build?.secondary)}</span>
                    <Badge tone="accent">{behaviorLabel(m.heroBehavior, t)}</Badge>
                    <span className="grow" />
                    <span className="party-skill-count tiny dim">{t('live.party.skills', { count: names.length })}</span>
                  </div>
                  <div className="party-skills" title={names.join(', ')}>
                    {names.length > 0 ? names.join(' · ') : t('live.party.noSkills')}
                  </div>
                  {attrs.length > 0 && (
                    <div className="party-attrs tiny dim">
                      {attrs.slice(0, 3).map((a) => (
                        <span key={a.id} className="mono">
                          {attrById.get(a.id) ?? `#${a.id}`} {a.totalPoints ?? a.basePoints}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function QuestCard({ snap }: { snap: Stufe1Snapshot }) {
  const t = useT();
  const q = snap.questLog;
  const quests = q?.quests ?? [];
  return (
    <Card className="live-card lc-quest span-4 quest-card" as="section">
      <SectionHeader
        title={t('live.quest.title')}
        icon={<ScrollText size={16} aria-hidden="true" />}
        actions={q && q.currentQuestId > 0 ? <Badge tone="accent" mono>{t('live.quest.current', { id: q.currentQuestId })}</Badge> : undefined}
      />
      {quests.length === 0 ? (
        <NoData text={t('live.quest.empty')} />
      ) : (
        <ul className="quest-list">
          {quests.slice(0, 12).map((it, i) => (
            <li key={`${it.questId}-${i}`} className={cx('quest-row', q?.currentQuestId === it.questId && 'is-current')}>
              <span className="quest-dot" aria-hidden="true" />
              <span className="quest-id mono">{t('live.quest.quest', { id: it.questId })}</span>
              <span className="grow" />
              <span className="quest-map tiny dim mono">{t('live.quest.map', { id: it.mapFrom })}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function InventoryCard({ snap }: { snap: Stufe1Snapshot }) {
  const t = useT();
  const locale = useLocale();
  const inv = snap.inventory;
  // ReforgedBridge exposes named inventory items (capped and sanitised client-side).
  const items = normalizeInventoryItems(snap.inventoryItems) ?? [];
  const quoteEntries = useAppStore((s) => s.trade?.quotes?.entries ?? NO_QUOTE_ENTRIES);
  const valuation = useMemo(() => valueInventory(items, quoteEntries), [items, quoteEntries]);
  const [expanded, setExpanded] = useState(false);
  if (!inv && items.length === 0) {
    return (
      <Card className="live-card lc-inventory span-3" as="section">
        <SectionHeader title={t('live.inventory.title')} icon={<Package size={16} aria-hidden="true" />} />
        <NoData text={t('live.noData')} />
      </Card>
    );
  }
  const bags = inv?.bags ?? [];
  const maxItems = Math.max(1, ...bags.map((b) => b.itemCount));
  const preview = expanded ? items : items.slice(0, INVENTORY_PREVIEW_COUNT);
  const collapsible = items.length > INVENTORY_PREVIEW_COUNT;
  return (
    <Card className="live-card lc-inventory span-3 inventory-card" as="section">
      <SectionHeader
        title={t('live.inventory.title')}
        icon={<Package size={16} aria-hidden="true" />}
        actions={
          <span className="mono inv-total">
            {inv ? t('live.inventory.items', { count: inv.itemCount }) : t('live.inventory.namedTitle')}
          </span>
        }
      />
      {inv && (
        <div className="inv-summary">
          <span>{t('live.inventory.bags', { count: inv.bagCount })}</span>
          <span className="mono">
            {inv.itemCount} {t('live.inventory.itemsShort')}
          </span>
        </div>
      )}
      {items.length > 0 && (
        <div
          className="inv-valuation"
          data-testid="inventory-valuation"
          data-valued={valuation.valuedUnits}
          data-total={valuation.totalUnits}
        >
          <div className="inv-valuation-head">
            <span className="eyebrow">{t('live.valuation.title')}</span>
            {valuation.valuedUnits > 0 ? (
              <span
                className="mono inv-valuation-total"
                title={t('live.valuation.totalTitle', { gold: formatNumber(valuation.totalGold, locale) })}
              >
                {formatGold(valuation.totalGold)}
              </span>
            ) : (
              <span className="inv-valuation-empty">{t('live.valuation.none')}</span>
            )}
          </div>
          <div className="inv-valuation-meta">
            <span className="inv-valuation-count">
              {t('live.valuation.count', {
                valued: formatNumber(valuation.valuedUnits, locale),
                total: formatNumber(valuation.totalUnits, locale),
              })}
            </span>
            <span className="inv-valuation-note tiny dim">{t('live.valuation.note')}</span>
          </div>
        </div>
      )}
      {items.length > 0 && (
        <div className="inv-items">
          <div className="inv-items-head">
            <span className="eyebrow">{t('live.inventory.namedTitle')}</span>
            <span className="inv-items-count mono">{items.length}</span>
          </div>
          <ul className={cx('inv-item-list', expanded && 'is-expanded')} role="list" aria-label={t('live.inventory.namedTitle')}>
            {preview.map((it, i) => {
              const label = it.name ?? t('live.nameUnreadable');
              return (
                <li
                  key={`${it.name ?? 'unnamed'}-${i}`}
                  className={cx('inv-item-row', !it.name && 'is-unnamed')}
                  title={t('live.inventory.itemTitle', { name: label, count: it.quantity })}
                >
                  <span className={cx('inv-item-name truncate', !it.name && 'is-placeholder')}>{label}</span>
                  <span className="inv-item-qty mono">×{formatNumber(it.quantity, locale)}</span>
                </li>
              );
            })}
          </ul>
          {collapsible && (
            <button
              type="button"
              className="link-btn inv-items-toggle"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? t('live.inventory.showLess') : t('live.inventory.showAll', { count: items.length })}
            </button>
          )}
        </div>
      )}
      {inv && (bags.length === 0 ? (
        <NoData text={t('live.noData')} />
      ) : bags.length > 0 ? (
        <ul className="bag-list">
          {bags.map((b, i) => (
            <li key={`${b.type}-${i}`} className="bag-row">
              <span className="bag-name truncate">{b.type || t('live.unknown')}</span>
              <div className="bag-bar" aria-hidden="true">
                <span style={{ width: `${(b.itemCount / maxItems) * 100}%` }} />
              </div>
              <span className="bag-count mono">{b.itemCount}</span>
            </li>
          ))}
        </ul>
      ) : null)}
    </Card>
  );
}

function AccountCard({ snap }: { snap: Stufe1Snapshot }) {
  const t = useT();
  const locale = useLocale();
  const info = snap.info;
  if (!info) return null;
  const total = info.wins + info.losses;
  const winrate = total > 0 ? info.wins / total : 0;
  return (
    <Card className="live-card lc-account span-12 account-card" as="section">
      <SectionHeader
        title={t('live.account.title')}
        icon={<Swords size={16} aria-hidden="true" />}
        subtitle={t('live.account.subBridge')}
      />
      <div className="account-grid">
        <div className="account-stat">
          <span className="eyebrow">{t('live.account.wins')}</span>
          <span className="account-val mono">{formatNumber(info.wins, locale)}</span>
        </div>
        <div className="account-stat">
          <span className="eyebrow">{t('live.account.losses')}</span>
          <span className="account-val mono">{formatNumber(info.losses, locale)}</span>
        </div>
        <div className="account-stat">
          <span className="eyebrow">{t('live.account.winrate')}</span>
          <span className="account-val mono">{formatPercent(winrate, locale)}</span>
        </div>
        <div className="account-stat">
          <span className="eyebrow">{t('live.account.rating')}</span>
          <span className="account-val mono">{formatNumber(info.rating, locale)}</span>
        </div>
        <div className="account-stat">
          <span className="eyebrow">{t('live.account.rank')}</span>
          <span className="account-val mono">{formatNumber(info.rank, locale)}</span>
        </div>
        <div className="account-stat">
          <span className="eyebrow">{t('live.account.qp')}</span>
          <span className="account-val mono">{formatNumber(info.qualifierPoints, locale)}</span>
        </div>
        <div className="account-stat">
          <span className="eyebrow">{t('live.account.trp')}</span>
          <span className="account-val mono">{formatNumber(info.tournamentRewardPoints, locale)}</span>
        </div>
      </div>
    </Card>
  );
}

/* ───────────────────────────── Live view ───────────────────────────── */

export function LiveView() {
  const t = useT();
  const clock = useClock();
  const live = useLiveProvider();
  const config = useAppStore((s) => s.config);
  const setBridgeSnapshot = useAppStore((s) => s.setBridgeSnapshot);
  const setSettingsSection = useAppStore((s) => s.setSettingsSection);
  const navigate = useAppStore((s) => s.navigate);
  const pushToast = useAppStore((s) => s.pushToast);
  const openConfirm = useAppStore((s) => s.openConfirm);

  const [rescanning, setRescanning] = useState(false);
  const [hudBusy, setHudBusy] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);

  const hudOpen = config?.window.hudOpen ?? false;
  const bridge = live.bridge;

  const rescan = async () => {
    if (rescanning || live.mode === 'off') return;
    setRescanning(true);
    try {
      const snap = await rpc('bridge:rescan');
      setBridgeSnapshot(snap);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setRescanning(false);
    }
  };

  const toggleHud = async () => {
    if (hudBusy) return;
    setHudBusy(true);
    try {
      const next = !hudOpen;
      const res = await rpc('hud:setOpen', { open: next });
      if (next && !res.open) pushToast({ kind: 'warning', title: t('live.hud.unavailable') });
      else if (res.open) pushToast({ kind: 'success', title: t('live.hud.opened') });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setHudBusy(false);
    }
  };

  /**
   * Character switch: native in-game switching is not available, so the launcher stops a running game
   * and relaunches it with `-character "<name>"` (`game:restartWithCharacter`). A confirm dialog warns
   * about losing unsaved progress; without auto-login it adds a hint that signing in may be manual.
   */
  const switchCharacter = (character: LiveCharacterInfo) => {
    if (switching) return;
    const name = character.name.trim();
    if (!name) return;
    const gameState = useAppStore.getState().gameStatus.state;
    const wasRunning = gameState !== 'stopped';
    const dialog = characterSwitchConfirm(name, !!config?.game.autoLogin, t);
    openConfirm({
      title: t(dialog.titleKey),
      body: dialog.body,
      note: dialog.note ?? undefined,
      confirmLabel: dialog.confirmLabel,
      cancelLabel: t('common.cancel'),
      tone: 'primary',
      icon: 'warning',
      onConfirm: () => {
        // Run after the dialog closes so the chosen row shows its busy spinner while the game restarts.
        setSwitching(character.uuid);
        void (async () => {
          try {
            const res = await rpc('game:restartWithCharacter', { characterName: name });
            if (res.ok) {
              const autoEnter = useAppStore.getState().config?.game.autoEnterCharacter === true;
              pushToast({
                kind: 'success',
                title: t(characterSwitchSuccessKey(wasRunning), { name }),
                message: autoEnter ? t('live.character.switchAutoEnterNote') : undefined,
              });
              // Give the bridge a moment to reconnect to the relaunched game, then refresh the snapshot.
              window.setTimeout(() => {
                rpc('bridge:getSnapshot')
                  .then((snap) => useAppStore.getState().setBridgeSnapshot(snap))
                  .catch(() => undefined);
              }, 1600);
            } else {
              pushToast({
                kind: 'error',
                title: t('live.character.switchFailed'),
                message: res.error || t('common.unknownError'),
              });
            }
          } catch (err) {
            pushToast({ kind: 'error', title: t('live.character.switchFailed'), message: localizeBackendError(err, t) });
          } finally {
            setSwitching(null);
          }
        })();
      },
    });
  };

  const openSettings = () => {
    setSettingsSection('api');
    navigate('settings');
  };

  const bridgeIsDisabled = config?.api.bridge.enabled === false;
  const rescanDisabled = live.mode === 'off' || (live.provider === 'none' && bridgeIsDisabled);

  const providerBadge = (() => {
    if (live.provider === 'bridge') {
      return (
        <Badge tone="success" dot>
          {t('live.provider.bridge')}
        </Badge>
      );
    }
    if (live.mode === 'off') {
      return (
        <Badge tone="neutral" dot>
          {t('live.provider.disabled')}
        </Badge>
      );
    }
    if (bridgeIsDisabled) {
      return (
        <Badge tone="neutral" dot>
          {t('live.provider.bridgeDisabled')}
        </Badge>
      );
    }
    const targetState = bridge?.status.state;
    if (targetState === 'scanning') {
      return (
        <Badge tone="warning" dot>
          {t('live.provider.scanning')}
        </Badge>
      );
    }
    if (targetState === 'error') {
      return (
        <Badge tone="danger" dot>
          {t('live.provider.error')}
        </Badge>
      );
    }
    return (
      <Badge tone="neutral" dot>
        {t('live.provider.offline')}
      </Badge>
    );
  })();

  const bridgeCaps = bridge?.status.capabilities ?? [];
  const cards = visibleLiveCards(bridgeCaps);
  const missingCards = missingLiveCards(bridgeCaps);
  const showCard = (id: (typeof cards)[number]) => cards.includes(id);

  const bridgeConnectedView = live.provider === 'bridge' && !!bridge;

  return (
    <div className="view live-view">
      <PageHeader
        eyebrow={t('nav.group.tools')}
        title={t('live.title')}
        subtitle={t('live.subtitle')}
        actions={
          <>
            {providerBadge}
            <Button
              variant="secondary"
              icon={<RefreshCw size={15} className={cx((rescanning || (live.mode !== 'off' && bridge?.status.state === 'scanning')) && 'spin')} aria-hidden="true" />}
              loading={rescanning}
              disabled={rescanDisabled}
              onClick={() => void rescan()}
            >
              {t('live.rescan')}
            </Button>
            <Button
              variant={hudOpen ? 'primary' : 'secondary'}
              icon={<MonitorUp size={15} aria-hidden="true" />}
              loading={hudBusy}
              aria-pressed={hudOpen}
              onClick={() => void toggleHud()}
            >
              {hudOpen ? t('live.hud.on') : t('live.hud.off')}
            </Button>
          </>
        }
      />

      {/* ── Mode off ── */}
      {live.mode === 'off' && <LiveOff onOpenSettings={openSettings} />}

      {/* ── Connected: ReforgedBridge ── */}
      {live.mode !== 'off' && bridgeConnectedView && bridge && (
        <>
          <ProviderStrip clock={clock} bridge={bridge} />
          <div className="live-grid is-bridge">
            <CharacterCard
              snap={bridge}
              onSwitch={switchCharacter}
              switching={switching}
              headingKey="live.character.roster"
              hintKey="live.character.switchLauncherHint"
            />
            <VitalityCard snap={bridge} />
            <MapCard snap={bridge} />

            {cards.length > 0 && (
              <div className="live-section">
                <div className="live-section-title">
                  <span className="live-section-dot" aria-hidden="true" />
                  <span className="eyebrow">{t('live.section.live')}</span>
                  <span className="live-section-sub">{t('live.section.liveSub')}</span>
                </div>
                {missingCards.length > 0 && (
                  <span className="live-section-missing tiny dim">
                    {t('live.section.missing', { list: missingCards.map((id) => t(LIVE_CARD_LABEL_KEYS[id])).join(', ') })}
                  </span>
                )}
              </div>
            )}

            {showCard('skillbar') && <SkillbarCard snap={bridge} />}
            {showCard('metrics') && <MetricsCard snap={bridge} />}
            {showCard('entities') && <NearbyCard snap={bridge} targetCapable={hasCapability(bridge.status, 'target')} />}
            {showCard('events') && <EventsFeedCard snap={bridge} />}
            {showCard('chat') && <ChatCard snap={bridge} />}
            {showCard('social') && <SocialCard snap={bridge} />}

            <CurrenciesCard snap={bridge} />
            <TitleCard snap={bridge} />
            <HealthCard snap={bridge} />
            <PartyCard snap={bridge} />
            <QuestCard snap={bridge} />
            <InventoryCard snap={bridge} />
            <AccountCard snap={bridge} />
          </div>
        </>
      )}

      {/* ── Disconnected: bridge setup ── */}
      {live.mode !== 'off' && live.provider === 'none' && (
        <BridgeSetup rescanning={rescanning} onRescan={() => void rescan()} onOpenSettings={openSettings} />
      )}
    </div>
  );
}

export default LiveView;
