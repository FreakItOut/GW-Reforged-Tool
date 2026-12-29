import { useRef, useState, type ReactNode } from 'react';
import { Bell, ChevronDown, Languages, PanelLeftClose, PanelLeftOpen, Play, Search, Settings2, Square } from 'lucide-react';
import type { ViewId } from '@shared/contracts';
import { useAppStore } from '@renderer/store';
import { useT } from '@renderer/i18n';
import { rpc } from '@renderer/lib/bridge';
import { NAV_GROUPS, SETTINGS_NAV, navItemFor } from '@renderer/lib/nav';
import { selectLiveProvider } from '@renderer/lib/live';
import { useOnClickOutside } from '@renderer/lib/hooks';
import { useGameControl, useSessionSeconds } from '@renderer/lib/useGame';
import { formatClock } from '@renderer/lib/format';
import { apiStatusShape, gameStatusShape, tradeStatusShape, type ApiStatusKind, type StatusShape, type TradeStatusKind } from '@renderer/lib/status';
import { Logo } from './Logo';
import { Button, IconButton, Kbd, cx } from './ui';
import { NotificationPopover } from './NotificationPopover';
import { localizeBackendError } from '@renderer/lib/errors';

function useGameStatusLine(): { tone: 'success' | 'warning' | 'neutral'; label: string; running: boolean; shape: StatusShape } {
  const state = useAppStore((s) => s.gameStatus.state);
  const t = useT();
  const shape = gameStatusShape(state);
  if (state === 'running') return { tone: 'success', label: t('status.gameRunning'), running: true, shape };
  if (state === 'starting') return { tone: 'warning', label: t('status.gameStarting'), running: false, shape };
  if (state === 'stopping') return { tone: 'warning', label: t('status.gameStopping'), running: false, shape };
  return { tone: 'neutral', label: t('status.gameStopped'), running: false, shape };
}

function StatusFooter({ collapsed }: { collapsed: boolean }) {
  const t = useT();
  const game = useGameStatusLine();
  const sessionSeconds = useSessionSeconds();
  const bridgeState = useAppStore((s) => s.bridge?.status.state);
  const apiMode = useAppStore((s) => s.config?.api.mode ?? 'bridge');
  const bridgeEnabled = useAppStore((s) => s.config?.api.bridge.enabled ?? true);
  const tradeStatus = useAppStore((s) => s.trade?.status);
  const navigate = useAppStore((s) => s.navigate);
  const live = selectLiveProvider(apiMode, bridgeState, bridgeEnabled);

  let tradeTone: 'success' | 'warning' | 'danger' | 'neutral' = 'neutral';
  let tradeKind: TradeStatusKind = 'disabled';
  let tradeLabel = t('status.tradeDisabled');
  const chans = tradeStatus ? [tradeStatus.channels.kamadan, tradeStatus.channels.ascalon] : [];
  if (chans.length && chans.every((c) => c.state === 'disabled')) {
    tradeTone = 'neutral';
    tradeKind = 'disabled';
    tradeLabel = t('status.tradeDisabled');
  } else if (chans.some((c) => c.state === 'connected')) {
    const allConnected = chans.every((c) => c.state === 'connected');
    tradeTone = allConnected ? 'success' : 'warning';
    tradeKind = allConnected ? 'connected' : 'partial';
    tradeLabel = allConnected ? t('status.tradeConnected') : t('status.tradePartial');
  } else if (chans.some((c) => c.state === 'connecting' || c.state === 'reconnecting')) {
    tradeTone = 'warning';
    tradeKind = 'connecting';
    tradeLabel = t('status.tradeConnecting');
  } else if (chans.some((c) => c.state === 'error')) {
    tradeTone = 'danger';
    tradeKind = 'error';
    tradeLabel = t('status.tradeOffline');
  }
  const tradeShape = tradeStatusShape(tradeKind);

  // Own API (ReforgedBridge): connected, disabled via mode/toggle, or offline/scanning/error.
  let apiTone: 'success' | 'warning' | 'danger' | 'neutral' = 'neutral';
  let apiKind: ApiStatusKind = 'offline';
  let apiRowLabel = t('status.ownApi');
  let apiValue = t('status.offline');
  let apiFull = `ReforgedBridge: ${apiValue}`;
  if (live.provider === 'bridge') {
    apiTone = 'success';
    apiKind = 'online';
    apiRowLabel = t('status.ownApi');
    apiValue = t('status.online');
    apiFull = `ReforgedBridge ${t('status.online')}`;
  } else if (live.mode === 'off') {
    apiTone = 'neutral';
    apiKind = 'disabled';
    apiRowLabel = t('status.liveApi');
    apiValue = t('status.liveDisabled');
    apiFull = `${t('status.liveApi')}: ${t('status.liveDisabled')}`;
  } else if (!live.bridgeAllowed) {
    apiTone = 'neutral';
    apiKind = 'disabled';
    apiRowLabel = t('status.ownApi');
    apiValue = t('status.liveDisabled');
    apiFull = `ReforgedBridge: ${t('status.liveDisabled')}`;
  } else {
    const st = bridgeState ?? 'unavailable';
    apiRowLabel = t('status.ownApi');
    apiTone = st === 'scanning' ? 'warning' : st === 'error' ? 'danger' : 'neutral';
    apiKind = st === 'scanning' ? 'scanning' : st === 'error' ? 'error' : 'offline';
    apiValue = st === 'scanning' ? t('status.scanning') : st === 'error' ? t('status.error') : t('status.offline');
    apiFull = `ReforgedBridge: ${apiValue}`;
  }
  const apiShape = apiStatusShape(apiKind);

  // Ring states (starting/stopping/scanning/connecting) pulse; running/online keeps its gentle pulse too.
  const gamePulse = game.running || game.shape === 'activity';
  const apiPulse = apiShape === 'activity';
  const tradePulse = tradeShape === 'activity';

  if (collapsed) {
    return (
      <div className="status-cluster status-cluster-rail" role="group" aria-label={t('status.title')}>
        <button type="button" className={cx('status-dot-btn', `tone-${game.tone}`, gamePulse && 'is-pulsing')} title={`${t('status.game')}: ${game.label}`} aria-label={`${t('status.game')}: ${game.label}`} onClick={() => navigate('game')}>
          <span className="status-dot" data-shape={game.shape} aria-hidden="true" />
        </button>
        <button type="button" className={cx('status-dot-btn', `tone-${apiTone}`, apiPulse && 'is-pulsing')} title={apiFull} aria-label={apiFull} onClick={() => navigate('live')}>
          <span className="status-dot" data-shape={apiShape} aria-hidden="true" />
        </button>
        <button type="button" className={cx('status-dot-btn', `tone-${tradeTone}`, tradePulse && 'is-pulsing')} title={`${t('status.trade')}: ${tradeLabel}`} aria-label={`${t('status.trade')}: ${tradeLabel}`} onClick={() => navigate('trade')}>
          <span className="status-dot" data-shape={tradeShape} aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <div className="status-cluster" role="group" aria-label={t('status.title')}>
      <button type="button" className="status-row" onClick={() => navigate('game')}>
        <span className={cx('status-dot-wrap', `tone-${game.tone}`, gamePulse && 'is-pulsing')}>
          <span className="status-dot" data-shape={game.shape} aria-hidden="true" />
        </span>
        <span className="status-row-label">{game.running ? t('status.gameRunning') : t('status.game')}</span>
        <span className="status-row-value mono">{game.running ? formatClock(sessionSeconds) : game.label}</span>
      </button>
      <button type="button" className="status-row" title={apiFull} onClick={() => navigate('live')}>
        <span className={cx('status-dot-wrap', `tone-${apiTone}`, apiPulse && 'is-pulsing')}>
          <span className="status-dot" data-shape={apiShape} aria-hidden="true" />
        </span>
        <span className="status-row-label">{apiRowLabel}</span>
        <span className="status-row-value">{apiValue}</span>
      </button>
      <button type="button" className="status-row" onClick={() => navigate('trade')}>
        <span className={cx('status-dot-wrap', `tone-${tradeTone}`, tradePulse && 'is-pulsing')}>
          <span className="status-dot" data-shape={tradeShape} aria-hidden="true" />
        </span>
        <span className="status-row-label">{t('status.trade')}</span>
        <span className="status-row-value">{tradeTone === 'success' ? t('status.online') : tradeTone === 'warning' ? t('status.connecting') : t('status.offline')}</span>
      </button>
    </div>
  );
}

function Sidebar({ collapsed }: { collapsed: boolean }) {
  const t = useT();
  const activeView = useAppStore((s) => s.activeView);
  const navigate = useAppStore((s) => s.navigate);
  const pushToast = useAppStore((s) => s.pushToast);
  const alertHits = useAppStore((s) => s.trade?.alertHits.length ?? 0);
  const locale = useAppStore((s) => s.config?.locale ?? 'de');
  // Optimistic value while the config:update RPC is in flight; cleared afterwards so a failure
  // snaps the native <select> back to the persisted locale.
  const [pendingLocale, setPendingLocale] = useState<string | null>(null);
  const languageValue = pendingLocale ?? locale;

  const toggleCollapsed = async () => {
    try {
      const cfg = await rpc('config:update', { window: { sidebarCollapsed: !collapsed } });
      useAppStore.getState().setConfig(cfg);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  const changeLocale = async (next: string) => {
    if (next !== 'de' && next !== 'en') return;
    if (next === locale) {
      setPendingLocale(null);
      return;
    }
    setPendingLocale(next);
    try {
      const cfg = await rpc('config:update', { locale: next });
      useAppStore.getState().setConfig(cfg);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setPendingLocale(null);
    }
  };

  const renderNavItem = (item: (typeof NAV_GROUPS)[number]['items'][number]) => {
    const Icon = item.icon;
    const active = activeView === item.id;
    const badge = item.id === 'trade' && alertHits > 0 ? alertHits : null;
    return (
      <button
        key={item.id}
        type="button"
        className={cx('nav-item', active && 'is-active')}
        aria-current={active ? 'page' : undefined}
        aria-label={collapsed ? t(item.labelKey) : undefined}
        title={collapsed ? t(item.labelKey) : undefined}
        onClick={() => navigate(item.id)}
      >
        <span className="nav-icon">
          <Icon size={18} strokeWidth={1.9} aria-hidden="true" />
        </span>
        {!collapsed && <span className="nav-label">{t(item.labelKey)}</span>}
        {badge !== null && <span className={cx('nav-badge', collapsed && 'nav-badge-dot')}>{!collapsed && (badge > 9 ? '9+' : badge)}</span>}
      </button>
    );
  };

  const settingsActive = activeView === SETTINGS_NAV.id;
  const SettingsIcon = SETTINGS_NAV.icon;

  return (
    <aside className={cx('sidebar', collapsed && 'is-collapsed')} aria-label={t('nav.primary')}>
      <div className="sidebar-brand">
        <Logo collapsed={collapsed} />
      </div>

      <nav className="sidebar-nav" aria-label={t('nav.primary')}>
        {NAV_GROUPS.map((group, gi) => (
          <div className="nav-group" key={group.key}>
            {collapsed ? (
              gi > 0 && <div className="nav-separator" aria-hidden="true" />
            ) : (
              <div className="nav-group-label eyebrow">{t(group.labelKey)}</div>
            )}
            <div className="nav-group-items">{group.items.map(renderNavItem)}</div>
          </div>
        ))}
      </nav>

      <div className="sidebar-bottom">
        <div className={cx('sidebar-language', collapsed && 'is-collapsed')}>
          <label
            className="sidebar-language-label"
            htmlFor="sidebar-language-select"
            title={collapsed ? t('nav.language') : undefined}
          >
            <Languages size={15} strokeWidth={1.9} aria-hidden="true" />
            {!collapsed && <span>{t('nav.language')}</span>}
          </label>
          <div className="sidebar-language-field">
            <select
              id="sidebar-language-select"
              data-testid="sidebar-language"
              className="sidebar-language-select"
              value={languageValue}
              aria-label={t('nav.language')}
              title={collapsed ? t('nav.language') : undefined}
              onChange={(e) => void changeLocale(e.target.value)}
            >
              <option value="de">Deutsch</option>
              <option value="en">English</option>
            </select>
            <ChevronDown size={13} strokeWidth={2} aria-hidden="true" className="sidebar-language-chevron" />
          </div>
        </div>
        <StatusFooter collapsed={collapsed} />
        {collapsed && <div className="nav-separator" aria-hidden="true" />}
        <div className="sidebar-bottom-nav">
          <button
            type="button"
            className={cx('nav-item', settingsActive && 'is-active')}
            aria-current={settingsActive ? 'page' : undefined}
            aria-label={collapsed ? t('nav.settings') : undefined}
            title={collapsed ? t('nav.settings') : undefined}
            onClick={() => navigate('settings')}
          >
            <span className="nav-icon">
              <SettingsIcon size={18} strokeWidth={1.9} aria-hidden="true" />
            </span>
            {!collapsed && <span className="nav-label">{t('nav.settings')}</span>}
          </button>
          <button
            type="button"
            className="nav-item nav-collapse"
            aria-label={collapsed ? t('nav.expand') : t('nav.collapse')}
            title={collapsed ? t('nav.expand') : t('nav.collapse')}
            onClick={() => void toggleCollapsed()}
          >
            <span className="nav-icon">
              {collapsed ? <PanelLeftOpen size={18} strokeWidth={1.9} aria-hidden="true" /> : <PanelLeftClose size={18} strokeWidth={1.9} aria-hidden="true" />}
            </span>
            {!collapsed && <span className="nav-label">{t('nav.collapse')}</span>}
          </button>
        </div>
      </div>
    </aside>
  );
}

function QuickLaunch({ compact }: { compact?: boolean }) {
  const t = useT();
  const state = useAppStore((s) => s.gameStatus.state);
  const { launch, stop } = useGameControl();
  const seconds = useSessionSeconds();

  if (state === 'running') {
    return (
      <Button
        variant="danger-outline"
        size="sm"
        className={cx('quick-btn quick-stop', compact && 'quick-compact')}
        icon={<Square size={13} fill="currentColor" aria-hidden="true" />}
        onClick={() => void stop()}
      >
        {compact ? formatClock(seconds) : `${t('topbar.stop')} · ${formatClock(seconds)}`}
      </Button>
    );
  }
  if (state === 'starting') {
    return (
      <Button variant="primary" size="sm" className={cx('quick-btn', compact && 'quick-compact')} loading>
        {!compact && t('topbar.starting')}
      </Button>
    );
  }
  if (state === 'stopping') {
    return (
      <Button variant="danger-outline" size="sm" className={cx('quick-btn', compact && 'quick-compact')} loading>
        {!compact && t('topbar.stopping')}
      </Button>
    );
  }
  return (
    <Button
      variant="primary"
      size="sm"
      className={cx('quick-btn', compact && 'quick-compact')}
      icon={<Play size={14} fill="currentColor" aria-hidden="true" />}
      onClick={() => void launch({})}
    >
      {compact ? null : t('topbar.play')}
    </Button>
  );
}

function Topbar() {
  const t = useT();
  const activeView = useAppStore((s) => s.activeView);
  const bridgeMode = useAppStore((s) => s.bridgeMode);
  const paletteOpen = useAppStore((s) => s.paletteOpen);
  const notifOpen = useAppStore((s) => s.notifOpen);
  const togglePalette = useAppStore((s) => s.togglePalette);
  const setNotifOpen = useAppStore((s) => s.setNotifOpen);
  const unread = useAppStore((s) => s.notifications.filter((n) => !n.read).length);
  const notifWrapRef = useRef<HTMLDivElement>(null);

  useOnClickOutside(notifWrapRef, () => setNotifOpen(false), notifOpen);

  const item = navItemFor(activeView);
  const groupKey = activeView === 'settings' ? 'nav.group.system' : TOOL_IDS.has(activeView) ? 'nav.group.tools' : 'nav.group.play';

  return (
    <header className="topbar">
      <div className="topbar-title">
        <span className="topbar-eyebrow">{t(groupKey)}</span>
        <span className="topbar-view">{t(item.labelKey)}</span>
        {bridgeMode === 'demo' && <span className="demo-pill" title={t('demo.hint')}>{t('demo.label')}</span>}
      </div>
      <div className="topbar-actions">
        <button
          type="button"
          className={cx('palette-trigger', paletteOpen && 'is-active')}
          aria-label={t('palette.trigger')}
          onClick={togglePalette}
        >
          <Search size={15} aria-hidden="true" />
          <span className="palette-trigger-label">{t('palette.trigger')}</span>
          <Kbd>{t('palette.kbd')}</Kbd>
        </button>
        <div className="notif-wrap" ref={notifWrapRef}>
          <button
            type="button"
            className={cx('topbar-icon-btn', notifOpen && 'is-active')}
            aria-label={t('notif.title')}
            aria-expanded={notifOpen}
            aria-haspopup="dialog"
            title={t('notif.title')}
            onClick={() => setNotifOpen(!notifOpen)}
          >
            <Bell size={17} aria-hidden="true" />
            {unread > 0 && <span className="notif-badge">{unread > 9 ? '9+' : unread}</span>}
          </button>
          {notifOpen && <NotificationPopover />}
        </div>
        <QuickLaunch />
      </div>
    </header>
  );
}

const TOOL_IDS = new Set<ViewId>(['live', 'wiki']);

export function AppShell({ children }: { children: ReactNode }) {
  const collapsed = useAppStore((s) => s.config?.window.sidebarCollapsed ?? false);
  const activeView = useAppStore((s) => s.activeView);

  return (
    <div className={cx('app-shell', collapsed && 'sidebar-collapsed')}>
      <Sidebar collapsed={collapsed} />
      <div className="app-main">
        <Topbar />
        <main className="app-content" id="main-content" tabIndex={-1}>
          <div key={activeView} className="view-enter view-root">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
