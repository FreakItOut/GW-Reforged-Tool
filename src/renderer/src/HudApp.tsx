import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Clock, HeartPulse, RotateCw, X, Zap } from 'lucide-react';
import type { AppConfig, BridgeSnapshot, GameStatus, TradeAlertHit } from '@shared/contracts';
import { computeEvents } from '@shared/domain/events';
import { bridgeMode, errorMessage, hasBridge, on, rpc } from '@renderer/lib/bridge';
import { applyFontScale } from '@renderer/lib/fontScale';
import { createEmptyBridgeSnapshot } from '@renderer/lib/live';
import { translate } from '@renderer/i18n';
import { formatClock, formatDuration } from '@renderer/lib/format';
import { useLiveNow } from '@renderer/lib/hooks';

const PROF_ALIAS: Record<number, string> = {
  1: 'W',
  2: 'R',
  3: 'Mo',
  4: 'N',
  5: 'Me',
  6: 'E',
  7: 'A',
  8: 'Rt',
  9: 'P',
  10: 'D',
};

interface HudState {
  ready: boolean;
  fatal: string | null;
  config: AppConfig | null;
  gameStatus: GameStatus;
  bridge: BridgeSnapshot | null;
  lastAlert: TradeAlertHit | null;
  alertSeenAt: number;
}

const INITIAL: HudState = {
  ready: false,
  fatal: null,
  config: null,
  gameStatus: {
    state: 'stopped',
    pid: null,
    executablePath: null,
    startedAt: null,
    external: false,
    characterName: null,
    autoRestarts: 0,
  },
  bridge: null,
  lastAlert: null,
  alertSeenAt: 0,
};

export function HudApp() {
  const [state, setState] = useState<HudState>(INITIAL);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [retrying, setRetrying] = useState(false);
  const [clock, setClock] = useState(() => Date.now());

  useEffect(() => {
    if (!hasBridge()) {
      setState((s) => ({ ...s, fatal: 'bridge' }));
      return;
    }
    let disposed = false;
    let hydrated = false;
    const queue: Array<() => void> = [];
    const run = (fn: () => void) => (hydrated ? fn() : queue.push(fn));
    const patch = (p: Partial<HudState>) => setState((s) => ({ ...s, ...p }));

    const unsubs = [
      on('config:changed', (cfg) => run(() => patch({ config: cfg }))),
      on('game:status', (gs) => run(() => patch({ gameStatus: gs }))),
      on('bridge:status', (st) =>
        run(() =>
          setState((s) => ({
            ...s,
            bridge: s.bridge ? { ...s.bridge, status: st } : createEmptyBridgeSnapshot(st),
          })),
        ),
      ),
      on('bridge:snapshot', (snap) => run(() => patch({ bridge: snap }))),
      on('trade:alert', (hit) => run(() => patch({ lastAlert: hit, alertSeenAt: Date.now() }))),
    ];

    (async () => {
      try {
        const payload = await rpc('app:bootstrap');
        if (disposed) return;
        // HUD is bootstrap-lite: keep only config, game status, the bridge snapshot and alert metadata.
        setState((s) => ({
          ...s,
          ready: true,
          fatal: null,
          config: payload.config,
          gameStatus: payload.gameStatus,
          bridge: payload.bridge ?? null,
          lastAlert: s.lastAlert ?? payload.trade.alertHits[0] ?? null,
          alertSeenAt: s.alertSeenAt || (payload.trade.alertHits[0] ? Date.now() - 60000 : 0),
        }));
        hydrated = true;
        for (const fn of queue.splice(0)) fn();
        // Re-fetch volatile state after subscribing so nothing is missed in the startup race.
        rpc('game:getStatus')
          .then((gs) => !disposed && setState((s) => ({ ...s, gameStatus: gs })))
          .catch(() => undefined);
        rpc('bridge:getSnapshot')
          .then((snap) => {
            if (disposed) return;
            setState((s) => {
              const curT = s.bridge?.updatedAt ?? '';
              const nextT = snap.updatedAt ?? '';
              if (!s.bridge || s.bridge.status.state !== snap.status.state || nextT >= curT) return { ...s, bridge: snap };
              return s;
            });
          })
          .catch(() => undefined);
      } catch (err) {
        if (!disposed) setState((s) => ({ ...s, fatal: errorMessage(err) }));
      }
    })();

    return () => {
      disposed = true;
      for (const u of unsubs) u();
    };
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setClock(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  const locale = state.config?.locale ?? 'de';
  const accent = state.config?.theme.accent ?? 'gold';

  useEffect(() => {
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.dataset.accent = accent;
    document.documentElement.lang = locale;
    applyFontScale(state.config?.theme.fontScale);
  }, [accent, locale, state.config?.theme.fontScale]);

  const running = state.gameStatus.state === 'running' && !!state.gameStatus.startedAt;
  const now = useLiveNow(running, 1000);
  const sessionSeconds =
    running && state.gameStatus.startedAt
      ? Math.max(0, Math.floor((now - new Date(state.gameStatus.startedAt).getTime()) / 1000))
      : 0;

  const activeEvent = useMemo(() => {
    try {
      const events = computeEvents(new Date(clock));
      return events.find((e) => e.active) ?? events.find((e) => !e.active) ?? null;
    } catch {
      return null;
    }
  }, [clock]);

  const closeHud = async () => {
    try {
      await rpc('hud:setOpen', { open: false });
      window.close();
    } catch {
      /* main closes the window via RPC */
    }
  };

  // Own API only: `api.mode = off` or `bridge.enabled = false` disable the live data source.
  const mode = state.config?.api.mode ?? 'bridge';
  const off = mode === 'off';
  const bridgeDisabled = !off && state.config?.api.bridge.enabled === false;
  const snap: BridgeSnapshot | null = state.bridge;
  const connected = !off && !bridgeDisabled && snap?.status.state === 'connected';

  const retry = async () => {
    if (retrying || off || bridgeDisabled) return;
    setRetrying(true);
    try {
      const next = await rpc('bridge:rescan');
      setState((s) => ({ ...s, bridge: next }));
    } catch {
      /* stay offline */
    } finally {
      setRetrying(false);
    }
  };

  const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate(locale, key, vars);

  if (state.fatal || bridgeMode === 'none') {
    return (
      <div className="hud-card hud-offline">
        <div className="hud-row hud-row-main">
          <span className="hud-offline-text">{t('hud.bridgeMissing')}</span>
          <button type="button" className="hud-icon-btn" aria-label={t('common.close')} onClick={() => void closeHud()}>
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  const ps = snap?.playerState ?? null;
  const ch = snap?.currentCharacter ?? null;
  const inst = snap?.instance ?? null;

  const hpPct = ps && ps.maxHp > 0 ? Math.max(0, Math.min(1, ps.currentHp / ps.maxHp)) : 0;
  const enPct = ps && ps.maxEnergy > 0 ? Math.max(0, Math.min(1, ps.currentEnergy / ps.maxEnergy)) : 0;

  const alertFresh = state.lastAlert && state.alertSeenAt && clock - state.alertSeenAt < 10 * 60 * 1000;
  const ticker = alertFresh
    ? `${state.lastAlert!.alertName} · ${state.lastAlert!.message.sender}: ${state.lastAlert!.message.message}`
    : activeEvent
      ? `${activeEvent.active ? t('hud.tickerActive') : t('hud.tickerUpcoming')} ${activeEvent.title} · ${formatDuration(
          Math.max(0, (activeEvent.active ? activeEvent.endsInSeconds : activeEvent.startsInSeconds) ?? 0),
          locale,
        )}`
      : null;

  if (!connected) {
    const disabled = off || bridgeDisabled;
    const offlineText = disabled ? t('hud.offlineDisabled') : t('hud.offlineBridge');
    const offlineHint = disabled ? t('hud.offlineHintDisabled') : t('hud.offlineHintBridge');
    return (
      <div className="hud-card hud-offline">
        <div className="hud-row hud-row-main">
          <span className="hud-api-dot tone-warning" data-shape="idle" aria-hidden="true" />
          <span className="hud-offline-text">{offlineText}</span>
          <span className="hud-spacer" />
          {running && (
            <span className="hud-session mono">
              <Clock size={12} aria-hidden="true" /> {formatClock(sessionSeconds)}
            </span>
          )}
          {!disabled && (
            <button type="button" className="hud-icon-btn" aria-label={t('hud.retry')} title={t('hud.retry')} onClick={() => void retry()} disabled={retrying}>
              <RotateCw size={14} className={retrying ? 'spin' : undefined} aria-hidden="true" />
            </button>
          )}
          <button type="button" className="hud-icon-btn" aria-label={t('common.close')} title={t('common.close')} onClick={() => void closeHud()}>
            <X size={15} aria-hidden="true" />
          </button>
        </div>
        <div className="hud-offline-hint">{offlineHint}</div>
      </div>
    );
  }

  const charName = ch?.name ?? snap?.login?.characterName ?? t('hud.noCharacter');
  const primary = ch?.primary ?? ps?.primaryProfession ?? 0;
  const secondary = ch?.secondary ?? ps?.secondaryProfession ?? 0;
  const region = inst?.region && inst.region !== 'unknown' ? inst.region : t('live.unknown');
  const mapText = inst ? `${region} · #${inst.mapId}` : ch ? `#${ch.mapId}` : t('live.unknown');
  const apiOnlineLabel = t('hud.apiOnlineBridge');

  return (
    <div className="hud-card">
      <div className="hud-row hud-row-main">
        <span className={`hud-prof-dot prof-${primary || 1}`} aria-hidden="true" />
        <span className="hud-name">{charName}</span>
        {primary > 0 && (
          <span className="hud-prof-chip">
            {PROF_ALIAS[primary] ?? '?'}
            {secondary > 0 ? `/${PROF_ALIAS[secondary] ?? '?'}` : ''}
          </span>
        )}
        {ch?.level ? <span className="hud-level">Lv {ch.level}</span> : null}
        <span className="hud-spacer" />
        <button type="button" className="hud-icon-btn" aria-label={t('common.close')} title={t('common.close')} onClick={() => void closeHud()}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="hud-vitals">
        <div className="hud-vital">
          <span className="hud-vital-label">
            <HeartPulse size={12} aria-hidden="true" /> HP
          </span>
          <div className="hud-bar hud-bar-hp" role="progressbar" aria-label="HP" aria-valuemin={0} aria-valuemax={ps ? Math.round(ps.maxHp) : 0} aria-valuenow={ps ? Math.round(ps.currentHp) : 0}>
            <span style={{ width: `${hpPct * 100}%` }} />
          </div>
          {/* Bridge payloads may report fractional HP/energy → whole numbers only in the compact HUD. */}
          <span className="hud-vital-num mono">{ps ? `${Math.round(ps.currentHp)}/${Math.round(ps.maxHp)}` : '–'}</span>
        </div>
        <div className="hud-vital">
          <span className="hud-vital-label">
            <Zap size={12} aria-hidden="true" /> EN
          </span>
          <div className="hud-bar hud-bar-en" role="progressbar" aria-label="Energy" aria-valuemin={0} aria-valuemax={ps ? Math.round(ps.maxEnergy) : 0} aria-valuenow={ps ? Math.round(ps.currentEnergy) : 0}>
            <span style={{ width: `${enPct * 100}%` }} />
          </div>
          <span className="hud-vital-num mono">{ps ? `${Math.round(ps.currentEnergy)}/${Math.round(ps.maxEnergy)}` : '–'}</span>
        </div>
      </div>

      <div className="hud-row hud-row-meta">
        <span className="hud-meta-item hud-map" title={inst?.campaign ? `${inst.campaign} · ${inst.districtRegion}` : undefined}>
          <Activity size={12} aria-hidden="true" />
          <span className="truncate">{mapText}</span>
        </span>
        <span className="hud-spacer" />
        {running && (
          <span className="hud-session mono" title={t('hud.session')}>
            <Clock size={12} aria-hidden="true" /> {formatClock(sessionSeconds)}
          </span>
        )}
        <span className="hud-api-dot tone-success" data-shape="online" title={apiOnlineLabel} aria-label={apiOnlineLabel} />
      </div>

      {ticker && (
        <div className="hud-ticker" title={ticker}>
          <span className="hud-ticker-label">{alertFresh ? t('hud.tickerAlert') : t('hud.tickerEvent')}</span>
          <span className="hud-ticker-text">{ticker}</span>
        </div>
      )}
    </div>
  );
}
