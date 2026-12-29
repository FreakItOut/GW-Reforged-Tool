import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeftRight,
  ArrowUpRight,
  Bell,
  Check,
  CornerDownLeft,
  FolderOpen,
  Moon,
  Play,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Square,
  Sun,
  Swords,
  Wrench,
} from 'lucide-react';
import { useAppStore } from '@renderer/store';
import { useT } from '@renderer/i18n';
import { rpc } from '@renderer/lib/bridge';
import { ALL_NAV, navItemFor } from '@renderer/lib/nav';
import { useFocusTrap } from '@renderer/lib/hooks';
import { useGameControl } from '@renderer/lib/useGame';
import { localizeModError, localizeBackendError } from '@renderer/lib/errors';
import { cx } from './ui';

interface CommandItem {
  id: string;
  group: 'nav' | 'actions' | 'builds';
  label: string;
  hint?: string;
  keywords: string;
  icon: ReactNode;
  run: () => void | Promise<void>;
}

interface Scored {
  item: CommandItem;
  score: number;
  indices: number[];
  labelIndices: number[];
}

function fuzzyScore(query: string, text: string): { score: number; indices: number[] } | null {
  const q = query.toLowerCase().trim();
  const t = text.toLowerCase();
  if (!q) return { score: 0, indices: [] };
  let qi = 0;
  let last = -2;
  let score = 0;
  const indices: number[] = [];
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      indices.push(ti);
      score += 2;
      if (ti === last + 1) score += 4;
      if (ti === 0 || /[\s\-_/·:(]/.test(t[ti - 1])) score += 3;
      last = ti;
      qi++;
    }
  }
  if (qi < q.length) return null;
  score -= Math.floor(t.length / 14);
  return { score, indices };
}

function Highlight({ text, indices }: { text: string; indices: number[] }) {
  if (!indices.length) return <>{text}</>;
  const set = new Set(indices);
  const out: ReactNode[] = [];
  let buf = '';
  let key = 0;
  for (let i = 0; i < text.length; i++) {
    if (set.has(i)) {
      if (buf) {
        out.push(<span key={key++}>{buf}</span>);
        buf = '';
      }
      out.push(
        <mark key={key++} className="pal-mark">
          {text[i]}
        </mark>,
      );
    } else {
      buf += text[i];
    }
  }
  if (buf) out.push(<span key={key++}>{buf}</span>);
  return <>{out}</>;
}

export function CommandPalette() {
  const t = useT();
  const closePalette = useAppStore((s) => s.closePalette);
  const navigate = useAppStore((s) => s.navigate);
  const pushToast = useAppStore((s) => s.pushToast);
  const activeView = useAppStore((s) => s.activeView);
  const gameState = useAppStore((s) => s.gameStatus.state);
  const config = useAppStore((s) => s.config);
  const systemDark = useAppStore((s) => s.systemDark);
  const builds = useAppStore((s) => s.builds?.builds ?? []);
  const catalog = useAppStore((s) => s.builds?.catalog);
  const requestOpenBuild = useAppStore((s) => s.requestOpenBuild);
  const requestNewBuild = useAppStore((s) => s.requestNewBuild);
  const requestImportBuild = useAppStore((s) => s.requestImportBuild);
  const setConfig = useAppStore((s) => s.setConfig);
  const { launch, stop } = useGameControl();

  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useFocusTrap(panelRef, true);

  const resolvedTheme = config?.theme.mode === 'system' ? (systemDark ? 'dark' : 'light') : (config?.theme.mode ?? 'dark');

  const withToast = (fn: () => Promise<void>, okTitle?: string) => async () => {
    try {
      await fn();
      if (okTitle) pushToast({ kind: 'success', title: okTitle });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  const commands = useMemo<CommandItem[]>(() => {
    const nav: CommandItem[] = ALL_NAV.map((item) => {
      const Icon = item.icon;
      return {
        id: `nav-${item.id}`,
        group: 'nav',
        label: t(item.labelKey),
        hint: t(item.descKey),
        keywords: `${item.keywords} ${item.id}`,
        icon: <Icon size={17} aria-hidden="true" />,
        run: () => navigate(item.id),
      };
    });

    const running = gameState === 'running' || gameState === 'starting' || gameState === 'stopping';
    const actions: CommandItem[] = [
      running
        ? {
            id: 'act-stop',
            group: 'actions',
            label: t('palette.cmd.stop'),
            hint: t('palette.cmd.stopHint'),
            keywords: 'spiel stoppen beenden stop game',
            icon: <Square size={16} aria-hidden="true" />,
            run: () => void stop(),
          }
        : {
            id: 'act-launch',
            group: 'actions',
            label: t('palette.cmd.launch'),
            hint: t('palette.cmd.launchHint'),
            keywords: 'spiel starten launch play game',
            icon: <Play size={16} aria-hidden="true" />,
            run: () => void launch({}),
          },
      {
        id: 'act-apply-mods',
        group: 'actions',
        label: t('palette.cmd.applyMods'),
        hint: t('palette.cmd.applyModsHint'),
        keywords: 'mods loadout anwenden apply',
        icon: <Wrench size={16} aria-hidden="true" />,
        run: async () => {
          if (useAppStore.getState().gameStatus.state !== 'stopped') {
            pushToast({ kind: 'warning', title: t('mods.applyBlockedRunning') });
            navigate('mods');
            return;
          }
          try {
            const res = await rpc('mods:applyLoadout');
            if (res.ok) pushToast({ kind: 'success', title: t('mods.applied') });
            else pushToast({ kind: 'error', title: t('mods.applyFailed'), message: localizeModError(res.error, t) });
          } catch (err) {
            pushToast({ kind: 'error', title: t('mods.applyFailed'), message: localizeBackendError(err, t) });
          }
        },
      },
      {
        id: 'act-theme',
        group: 'actions',
        label: resolvedTheme === 'dark' ? t('palette.cmd.themeLight') : t('palette.cmd.themeDark'),
        hint: t('palette.cmd.themeHint'),
        keywords: 'theme design dunkel hell dark light umschalten',
        icon: resolvedTheme === 'dark' ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />,
        run: withToast(async () => {
          const mode = resolvedTheme === 'dark' ? 'light' : 'dark';
          const cfg = await rpc('config:update', { theme: { mode } });
          setConfig(cfg);
        }),
      },
      {
        id: 'act-new-build',
        group: 'actions',
        label: t('palette.cmd.newBuild'),
        hint: t('palette.cmd.newBuildHint'),
        keywords: 'build neu erstellen anlegen new',
        icon: <Plus size={16} aria-hidden="true" />,
        run: () => requestNewBuild(),
      },
      {
        id: 'act-import-build',
        group: 'actions',
        label: t('palette.cmd.importBuild'),
        hint: t('palette.cmd.importBuildHint'),
        keywords: 'build template importieren code einfügen',
        icon: <ArrowUpRight size={16} aria-hidden="true" />,
        run: () => requestImportBuild(),
      },
      {
        id: 'act-hud',
        group: 'actions',
        label: config?.window.hudOpen ? t('palette.cmd.hudClose') : t('palette.cmd.hudOpen'),
        hint: t('palette.cmd.hudHint'),
        keywords: 'hud fokus overlay',
        icon: <Radar size={16} aria-hidden="true" />,
        run: withToast(async () => {
          const res = await rpc('hud:setOpen', { open: !(config?.window.hudOpen ?? false) });
          const latest = useAppStore.getState().config;
          if (latest) setConfig({ ...latest, window: { ...latest.window, hudOpen: res.open } });
        }),
      },
      {
        id: 'act-rescan',
        group: 'actions',
        label: t('palette.cmd.rescan'),
        hint: t('palette.cmd.rescanHint'),
        keywords: 'bridge api suchen scan rescan kompass',
        icon: <RefreshCw size={16} aria-hidden="true" />,
        run: async () => {
          navigate('live');
          await withToast(async () => {
            const snap = await rpc('bridge:rescan');
            useAppStore.getState().setBridgeSnapshot(snap);
          })();
        },
      },
      {
        id: 'act-data-folder',
        group: 'actions',
        label: t('palette.cmd.openData'),
        hint: t('palette.cmd.openDataHint'),
        keywords: 'ordner daten userdata öffnen explorer',
        icon: <FolderOpen size={16} aria-hidden="true" />,
        run: withToast(async () => {
          const res = await rpc('app:openPath', { target: 'userData' });
          if (!res.ok) throw new Error(res.error ?? 'Could not open folder');
        }),
      },
      {
        id: 'act-test-notif',
        group: 'actions',
        label: t('palette.cmd.testNotif'),
        hint: t('palette.cmd.testNotifHint'),
        keywords: 'benachrichtigung test notification',
        icon: <Bell size={16} aria-hidden="true" />,
        run: withToast(async () => {
          await rpc('notifications:test');
        }),
      },
      {
        id: 'act-export-backup',
        group: 'actions',
        label: t('palette.cmd.exportBackup'),
        hint: t('palette.cmd.exportBackupHint'),
        keywords: 'backup export sichern',
        icon: <Check size={16} aria-hidden="true" />,
        run: withToast(async () => {
          const res = await rpc('backup:export');
          if (!res.ok) return;
          pushToast({ kind: 'success', title: t('settings.data.exportDone'), message: res.path });
        }),
      },
      {
        id: 'act-trade',
        group: 'actions',
        label: t('palette.cmd.tradeFeed'),
        hint: t('palette.cmd.tradeFeedHint'),
        keywords: 'handel trade feed nachrichten kamadan',
        icon: <ArrowLeftRight size={16} aria-hidden="true" />,
        run: () => navigate('trade'),
      },
    ];

    const profById = new Map((catalog?.professions ?? []).map((p) => [p.id, p]));
    const buildCmds: CommandItem[] = builds.map((b) => {
      const p = profById.get(b.primary);
      const s = b.secondary ? profById.get(b.secondary) : null;
      const prof = s ? `${p?.alias ?? '?'}/${s.alias}` : (p?.alias ?? '');
      return {
        id: `build-${b.id}`,
        group: 'builds' as const,
        label: b.name,
        hint: [prof, ...b.tags].filter(Boolean).join(' · '),
        keywords: `build ${b.name} ${b.tags.join(' ')} ${b.code}`,
        icon: <Swords size={16} aria-hidden="true" />,
        run: () => requestOpenBuild(b.id),
      };
    });

    return [...nav, ...actions, ...buildCmds];
  }, [t, navigate, gameState, config, resolvedTheme, catalog, builds, launch, stop, pushToast, requestNewBuild, requestImportBuild, requestOpenBuild, setConfig, systemDark]);

  const groups = useMemo(() => {
    const q = query.trim();
    const scored: Scored[] = [];
    for (const item of commands) {
      const haystack = `${item.label} ${item.keywords} ${item.hint ?? ''}`;
      const match = fuzzyScore(q, haystack);
      if (!match) continue;
      const labelOnly = fuzzyScore(q, item.label);
      scored.push({
        item,
        score: match.score + (labelOnly ? 30 : 0),
        indices: match.indices,
        labelIndices: labelOnly ? labelOnly.indices : [],
      });
    }
    if (q) scored.sort((a, b) => b.score - a.score);
    const order: CommandItem['group'][] = ['nav', 'actions', 'builds'];
    return order
      .map((g) => ({ group: g, items: scored.filter((s) => s.item.group === g) }))
      .filter((g) => g.items.length > 0);
  }, [commands, query]);

  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);

  useEffect(() => {
    setSelected(0);
  }, [query]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${selected}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const execute = (entry: Scored | undefined) => {
    if (!entry) return;
    closePalette();
    try {
      const result = entry.item.run();
      if (result && typeof (result as Promise<void>).catch === 'function') {
        (result as Promise<void>).catch((err) => {
          pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
        });
      }
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelected((s) => (flat.length ? (s + 1) % flat.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelected((s) => (flat.length ? (s - 1 + flat.length) % flat.length : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      execute(flat[selected]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closePalette();
    }
  };

  const groupLabels: Record<CommandItem['group'], string> = {
    nav: t('palette.group.nav'),
    actions: t('palette.group.actions'),
    builds: t('palette.group.builds'),
  };

  let flatIndex = -1;
  const currentItem = flat[selected]?.item;
  const currentNavHint = currentItem ? activeView === currentItem.id.replace('nav-', '') : false;
  void currentNavHint;

  return createPortal(
    <div
      className="palette-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closePalette();
      }}
    >
      <div ref={panelRef} className="palette" role="dialog" aria-modal="true" aria-label={t('palette.title')}>
        <div className="palette-input-row">
          <Search size={18} className="palette-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            data-autofocus
            className="palette-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={t('palette.placeholder')}
            aria-label={t('palette.placeholder')}
            aria-controls="palette-results"
            aria-activedescendant={flat[selected] ? `pal-${selected}` : undefined}
            autoComplete="off"
            spellCheck={false}
          />
          <kbd className="kbd">Esc</kbd>
        </div>
        <div className="palette-results" id="palette-results" role="listbox" ref={listRef} aria-label={t('palette.title')}>
          {flat.length === 0 ? (
            <div className="palette-empty">
              <div className="palette-empty-icon">
                <Search size={18} aria-hidden="true" />
              </div>
              <div className="empty-title">{t('palette.noResults')}</div>
              <div className="empty-text">{t('palette.noResultsHint', { query: query.trim() })}</div>
            </div>
          ) : (
            groups.map((g) => (
              <div className="palette-group" key={g.group}>
                <div className="palette-group-label eyebrow">{groupLabels[g.group]}</div>
                {g.items.map((entry) => {
                  flatIndex++;
                  const idx = flatIndex;
                  const active = idx === selected;
                  const isCurrentView = entry.item.id === `nav-${activeView}`;
                  return (
                    <div
                      key={entry.item.id}
                      id={`pal-${idx}`}
                      data-idx={idx}
                      role="option"
                      aria-selected={active}
                      className={cx('palette-item', active && 'is-active')}
                      onMouseMove={() => {
                        if (selected !== idx) setSelected(idx);
                      }}
                      onClick={() => execute(entry)}
                    >
                      <span className="palette-item-icon">{entry.item.icon}</span>
                      <span className="palette-item-text">
                        <span className="palette-item-label">
                          <Highlight text={entry.item.label} indices={entry.labelIndices} />
                        </span>
                        {entry.item.hint && <span className="palette-item-hint">{entry.item.hint}</span>}
                      </span>
                      {isCurrentView && <span className="palette-item-current">{t('palette.current')}</span>}
                      {active && <CornerDownLeft size={14} className="palette-item-enter" aria-hidden="true" />}
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </div>
        <div className="palette-footer">
          <span className="palette-foot-hint">
            <kbd className="kbd">↑</kbd>
            <kbd className="kbd">↓</kbd>
            {t('palette.hintNavigate')}
          </span>
          <span className="palette-foot-hint">
            <kbd className="kbd">↵</kbd>
            {t('palette.hintOpen')}
          </span>
          <span className="palette-foot-hint">
            <kbd className="kbd">Esc</kbd>
            {t('palette.hintClose')}
          </span>
          <span className="palette-foot-spacer" />
          <span className="palette-foot-brand">
            {navItemFor(activeView) ? t('app.name') : ''}
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
