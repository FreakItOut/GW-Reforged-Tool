// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { translate } from '@renderer/i18n';
// @ts-expect-error node builtin (tsconfig.web has no @types/node); runtime is Node inside vitest
import { readFileSync } from 'node:fs';
import appSource from '../../src/renderer/src/App.tsx?raw';

const shellCss = readFileSync('src/renderer/src/styles/shell.css', 'utf8') as string;

const VIEWS = ['BuildsView', 'DashboardView', 'EventsView', 'GameView', 'LiveView', 'ModsView', 'SettingsView', 'TradeView', 'WikiView'] as const;

/** Static, analysable dynamic imports (one chunk per view, like App.tsx). */
const VIEW_MODULES: Record<(typeof VIEWS)[number], () => Promise<Record<string, unknown>>> = {
  BuildsView: () => import('@renderer/views/BuildsView'),
  DashboardView: () => import('@renderer/views/DashboardView'),
  EventsView: () => import('@renderer/views/EventsView'),
  GameView: () => import('@renderer/views/GameView'),
  LiveView: () => import('@renderer/views/LiveView'),
  ModsView: () => import('@renderer/views/ModsView'),
  SettingsView: () => import('@renderer/views/SettingsView'),
  TradeView: () => import('@renderer/views/TradeView'),
  WikiView: () => import('@renderer/views/WikiView'),
};

describe('lazy-loaded views (start performance)', () => {
  it('App.tsx code-splits every view with React.lazy and has no static view imports left', () => {
    const src = appSource;
    for (const name of VIEWS) {
      expect(src, `${name} should be lazy`).toContain(`const ${name} = lazy(() => import('@renderer/views/${name}'));`);
    }
    // No static (eager) imports of view modules in App.tsx.
    expect(src).not.toMatch(/import\s+\{[^}]*\}\s+from\s+'@renderer\/views\//);
    expect(src).not.toMatch(/import\s+\w+\s+from\s+'@renderer\/views\//);
    // Single top-level Suspense inside the shell content area with a role=status fallback.
    expect(src).toContain('<AppShell>');
    expect(src).toContain('<Suspense fallback={<ViewLoading />}>');
    expect(src).toContain('function ViewLoading()');
    expect(src).toContain('className="view-loading"');
    expect(src).toContain('role="status"');
    expect(src).toContain("t('view.loading')");
    // HUD stays a separate entry and is not imported by App.
    expect(src).not.toContain('HudApp');
  });

  it('the lazy fallback styling and localised label exist for dark/light (design tokens only)', () => {
    expect(translate('de', 'view.loading')).toBe('Ansicht wird geladen …');
    expect(translate('en', 'view.loading')).toBe('Loading view …');
    expect(shellCss).toContain('.view-loading {');
    const start = shellCss.indexOf('.view-loading {');
    const block = shellCss.slice(start, start + 600);
    expect(block).toContain('min-height:');
    expect(block).not.toMatch(/#[0-9a-f]{3,6}/i); // only tokens/mixes, no hardcoded colours
  });

  it('every view module exposes both its named export and a default export (same component)', async () => {
    for (const name of VIEWS) {
      const mod = await VIEW_MODULES[name]();
      expect(typeof mod[name], `${name} named export`).toBe('function');
      expect(typeof mod.default, `${name} default export`).toBe('function');
      expect(mod.default, `${name} default === named`).toBe(mod[name]);
    }
  });
});
