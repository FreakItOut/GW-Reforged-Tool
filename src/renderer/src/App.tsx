import { lazy, Suspense, useEffect, useRef } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { useAppStore } from '@renderer/store';
import { translate, useT } from '@renderer/i18n';
import { bridgeMode, errorMessage, hasBridge, on, rpc } from '@renderer/lib/bridge';
import { applyFontScale } from '@renderer/lib/fontScale';
import { playChime } from '@renderer/lib/sound';
import { quoteAlertEventEffects, shouldPlayQuoteAlertSound } from '@renderer/lib/trade';
import { AppShell } from '@renderer/components/AppShell';
import { ConfirmHost } from '@renderer/components/Modal';
import { ToastViewport } from '@renderer/components/Toasts';
import { Onboarding } from '@renderer/components/Onboarding';
import { CommandPalette } from '@renderer/components/CommandPalette';
import { LogoMark } from '@renderer/components/Logo';
import { Button } from '@renderer/components/ui';

// Views are code-split and loaded on demand so the shell (sidebar, topbar, bootstrap) paints first.
const DashboardView = lazy(() => import('@renderer/views/DashboardView'));
const GameView = lazy(() => import('@renderer/views/GameView'));
const ModsView = lazy(() => import('@renderer/views/ModsView'));
const TradeView = lazy(() => import('@renderer/views/TradeView'));
const EventsView = lazy(() => import('@renderer/views/EventsView'));
const BuildsView = lazy(() => import('@renderer/views/BuildsView'));
const LiveView = lazy(() => import('@renderer/views/LiveView'));
const WikiView = lazy(() => import('@renderer/views/WikiView'));
const SettingsView = lazy(() => import('@renderer/views/SettingsView'));

/** Subtle placeholder shown while a lazily loaded view chunk is fetched (fills the content area, no layout jump). */
function ViewLoading() {
  const t = useT();
  return (
    <div className="view-loading" role="status" aria-live="polite" aria-label={t('view.loading')}>
      <div className="view-loading-inner">
        <span className="dot-loader" aria-hidden="true" />
        <span className="view-loading-text">{t('view.loading')}</span>
      </div>
    </div>
  );
}

function SplashScreen() {
  return (
    <div className="splash" role="status" aria-live="polite">
      <div className="splash-glow" aria-hidden="true" />
      <LogoMark size={58} />
      <div className="splash-name">REFORGED</div>
      <div className="splash-sub">Guild Wars Companion</div>
      <div className="splash-loader" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    </div>
  );
}

function FatalScreen({ message }: { message: string }) {
  const t = useT();
  return (
    <div className="fatal-screen" role="alert">
      <div className="fatal-card">
        <div className="confirm-icon tone-danger">
          <AlertTriangle size={22} aria-hidden="true" />
        </div>
        <h1 className="fatal-title">{t('fatal.title')}</h1>
        <p className="fatal-text">{message}</p>
        <Button variant="primary" icon={<RefreshCw size={15} aria-hidden="true" />} onClick={() => window.location.reload()}>
          {t('fatal.retry')}
        </Button>
      </div>
    </div>
  );
}

function ViewRouter() {
  const activeView = useAppStore((s) => s.activeView);
  switch (activeView) {
    case 'dashboard':
      return <DashboardView />;
    case 'game':
      return <GameView />;
    case 'mods':
      return <ModsView />;
    case 'trade':
      return <TradeView />;
    case 'events':
      return <EventsView />;
    case 'builds':
      return <BuildsView />;
    case 'live':
      return <LiveView />;
    case 'wiki':
      return <WikiView />;
    case 'settings':
      return <SettingsView />;
    default:
      return <DashboardView />;
  }
}

export default function App() {
  const ready = useAppStore((s) => s.ready);
  const fatal = useAppStore((s) => s.fatal);
  const config = useAppStore((s) => s.config);
  const systemDark = useAppStore((s) => s.systemDark);
  const activeView = useAppStore((s) => s.activeView);
  const paletteOpen = useAppStore((s) => s.paletteOpen);
  const onboardingDone = config?.window.onboardingDone;
  const onboardingShown = useRef(false);

  // ── Subscribe to bridge events BEFORE bootstrap; buffer events until hydrated ──
  useEffect(() => {
    if (!hasBridge()) {
      useAppStore.getState().setFatal(translateFatal());
      return;
    }
    let disposed = false;
    let hydrated = false;
    const queue: Array<() => void> = [];
    const store = () => useAppStore.getState();
    const run = (fn: () => void) => {
      if (hydrated) fn();
      else queue.push(fn);
    };

    const unsubs = [
      on('config:changed', (cfg) => run(() => store().setConfig(cfg))),
      on('secrets:changed', (s) => run(() => store().setSecrets(s))),
      on('game:status', (s) => run(() => store().setGameStatus(s))),
      on('game:install', (i) => run(() => store().setGameInstall(i))),
      on('game:session-ended', (session) => run(() => store().addSessionEnded(session))),
      on('mods:state', (m) => run(() => store().setMods(m))),
      on('mods:progress', (p) => run(() => store().setModProgress(p))),
      on('trade:message', (m) => run(() => store().receiveTradeMessage(m))),
      on('trade:remove', (r) => run(() => store().removeTradeMessage(r.channel, r.timestamp))),
      on('trade:status', (s) => run(() => store().setTradeStatus(s))),
      on('trade:alert', (hit) => {
        run(() => {
          store().receiveTradeAlert(hit);
          const cfg = store().config;
          if (hit.actions.sound && cfg?.notifications.sound) playChime();
        });
      }),
      on('trade:quoteAlert', (hit) => {
        run(() => {
          const state = store();
          state.receiveQuoteAlert(hit);
          const cfg = state.config;
          const locale = cfg?.locale ?? 'de';
          // Always surface an in-app toast, independent of the alert's sound/desktop actions.
          const effects = quoteAlertEventEffects(hit, {
            t: (key, vars) => translate(locale, key, vars),
            locale,
            notificationsSound: cfg?.notifications.sound,
          });
          state.pushToast(effects.toast);
          if (effects.playSound) playChime();
        });
      }),
      on('trade:quotes', (q) => run(() => store().setQuotes(q))),
      on('events:state', (e) => run(() => store().setEvents(e))),
      on('bridge:status', (s) => run(() => store().setBridgeStatus(s))),
      on('bridge:snapshot', (s) => run(() => store().setBridgeSnapshot(s))),
      on('bridge:event', (e) => run(() => store().receiveBridgeEvent(e))),
      on('bridge:chat', (m) => run(() => store().receiveBridgeChat(m))),
      on('update:status', (s) => run(() => store().receiveUpdateStatus(s))),
      on('builds:state', (b) => run(() => store().setBuilds(b))),
      on('notifications:changed', (n) => run(() => store().setNotifications(n))),
      on('navigate', (view) => run(() => store().navigateFromMain(view))),
    ];

    (async () => {
      try {
        const payload = await rpc('app:bootstrap');
        if (disposed) return;
        store().bootstrap(payload, bridgeMode);
        hydrated = true;
        for (const fn of queue.splice(0)) fn();
        // Re-fetch volatile status after subscribing to close the startup race window.
        rpc('game:getStatus')
          .then((st) => !disposed && store().setGameStatus(st))
          .catch(() => undefined);
        rpc('bridge:getSnapshot')
          .then((snap) => {
            if (disposed) return;
            const cur = store().bridge;
            // A newer snapshot only wins while both sides are in the same state; state changes always apply.
            if (!cur || cur.status.state !== snap.status.state || (snap.updatedAt ?? '') >= (cur.updatedAt ?? '')) {
              store().setBridgeSnapshot(snap);
            }
          })
          .catch(() => undefined);
        rpc('notifications:list')
          .then((list) => !disposed && store().setNotifications(list))
          .catch(() => undefined);
        rpc('game:sessions', { limit: 500 })
          .then((list) => !disposed && store().setSessions(list))
          .catch(() => undefined);
      } catch (err) {
        if (!disposed) store().setFatal(errorMessage(err));
      }
    })();

    return () => {
      disposed = true;
      for (const u of unsubs) u();
    };
  }, []);

  // ── System colour scheme ──
  useEffect(() => {
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => useAppStore.getState().setSystemDark(mql.matches);
    apply();
    mql.addEventListener('change', apply);
    return () => mql.removeEventListener('change', apply);
  }, []);

  // ── Theme attributes ──
  const resolvedTheme = config?.theme.mode === 'system' ? (systemDark ? 'dark' : 'light') : (config?.theme.mode ?? 'dark');
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = resolvedTheme;
    root.dataset.accent = config?.theme.accent ?? 'gold';
    root.dataset.density = config?.theme.density ?? 'comfortable';
    root.lang = config?.locale ?? 'de';
    applyFontScale(config?.theme.fontScale, root);
  }, [resolvedTheme, config?.theme.accent, config?.theme.density, config?.locale, config?.theme.fontScale]);

  // ── 30s clock for relative times ──
  useEffect(() => {
    const id = window.setInterval(() => useAppStore.getState().tick(), 30000);
    return () => window.clearInterval(id);
  }, []);

  // ── Global keyboard: Strg/Cmd+K opens command palette ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const s = useAppStore.getState();
        if (!s.ready || s.modal) return;
        s.togglePalette();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ── Persist last view (debounced ~500 ms, never for HUD) ──
  const lastView = config?.window.lastView;
  useEffect(() => {
    if (!ready || !lastView || lastView === activeView) return;
    const id = window.setTimeout(() => {
      rpc('config:update', { window: { lastView: activeView } })
        .then((cfg) => useAppStore.getState().setConfig(cfg))
        .catch(() => undefined);
    }, 500);
    return () => window.clearTimeout(id);
  }, [ready, activeView, lastView]);

  // ── First-run onboarding (once per session) ──
  useEffect(() => {
    if (ready && onboardingDone === false && !onboardingShown.current) {
      onboardingShown.current = true;
      useAppStore.getState().openOnboarding();
    }
  }, [ready, onboardingDone]);

  if (fatal) return <FatalScreen message={fatal} />;
  if (bridgeMode === 'none' && !ready) return <FatalScreen message={translateFatal()} />;
  if (!ready || !config) return <SplashScreen />;

  return (
    <>
      <AppShell>
        <Suspense fallback={<ViewLoading />}>
          <ViewRouter />
        </Suspense>
      </AppShell>
      <Onboarding />
      <ConfirmHost />
      {paletteOpen && <CommandPalette />}
      <ToastViewport />
    </>
  );
}

function translateFatal(): string {
  const locale = useAppStore.getState().config?.locale ?? 'de';
  return translate(locale, 'fatal.noBridge');
}
