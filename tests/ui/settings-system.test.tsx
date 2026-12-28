// @vitest-environment jsdom
/**
 * SettingsView v1.0.0 → System section + diagnostics package export:
 * - nav: 8 sections, "System" right after "Eigene API"
 * - Auto-minimize toggle bound to window.autoMinimizeOnGameStart via config:update
 * - "System prüfen" (app:systemCheck): groups, status icons/badges (ok/warn/error/info), detail,
 *   generatedAt, re-run, loading + error states
 * - "Diagnose-Paket exportieren" (diagnostics:exportPackage): success toast with path/size/entries,
 *   silent on cancel, error toast on error/throw, loading state
 * - the same export action is available in Settings → Daten → Diagnose
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import type { AppConfig, BootstrapPayload, DiagnosticsExportResult, GwBridge, SystemCheckReport } from '@shared/contracts';
import { translate } from '@renderer/i18n';
import { createEmptyBridgeSnapshot } from '@renderer/lib/live';
import { formatDateTime, formatBytes } from '@renderer/lib/format';
import { useAppStore } from '@renderer/store';

const tDe = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('de', key, vars);

type InvokeImpl = (channel: string, arg: unknown) => Promise<unknown>;
let invokeImpl: InvokeImpl;
const invokeSpy = vi.fn((channel: string, ...args: unknown[]) => invokeImpl(channel, args[0]));

const fakeBridge: GwBridge = {
  invoke: invokeSpy as unknown as GwBridge['invoke'],
  on: (() => () => undefined) as unknown as GwBridge['on'],
};
window.gw = fakeBridge;

const { SettingsView } = await import('@renderer/views/SettingsView');

const GENERATED_AT = '2026-12-28T12:34:00.000Z';

function systemReport(over: Partial<SystemCheckReport> = {}): SystemCheckReport {
  return {
    generatedAt: GENERATED_AT,
    groups: [
      {
        id: 'app',
        title: 'App',
        checks: [{ id: 'app-version', label: 'Version', status: 'ok', value: '1.2.7', detail: 'Demo build' }],
      },
      {
        id: 'system',
        title: 'System',
        checks: [
          { id: 'os', label: 'Betriebssystem', status: 'ok', value: 'Windows 11' },
          { id: 'autostart', label: 'Autostart', status: 'info', value: 'Deaktiviert' },
          { id: 'encryption', label: 'Verschlüsselung', status: 'warn', value: 'Nicht verfügbar', detail: 'Nur obfusziert' },
          { id: 'storage', label: 'Datenordner', status: 'error', value: '0 MB frei' },
        ],
      },
    ],
    ...over,
  };
}

function bootstrapStore(section: string, autoMinimize = false) {
  const base = createEmptyBridgeSnapshot({
    state: 'unavailable',
    baseUrl: null,
    port: null,
    pid: null,
    protocol: null,
    bridgeVersion: null,
    gwcaVersion: null,
    capabilities: [],
    lastCheckedAt: null,
    error: null,
  });
  const payload = {
    info: { version: '1.2.7' },
    paths: {},
    config: {
      locale: 'de',
      window: { lastView: 'settings', hudOpen: false, autoMinimizeOnGameStart: autoMinimize },
      events: { notifyOnStart: true },
      api: {
        mode: 'bridge',
        bridge: { enabled: true, injectOnLaunch: true, pollIntervalMs: 1000, entityRange: 1500, maxEntities: 200 },
      },
    },
    secrets: {},
    gameStatus: {},
    gameInstall: {},
    mods: {},
    trade: {},
    bridge: base,
    events: {},
    builds: {},
    notifications: [],
    updateStatus: {},
  } as unknown as BootstrapPayload;
  useAppStore.setState({ toasts: [] });
  useAppStore.getState().bootstrap(payload, 'demo');
  useAppStore.getState().setSettingsSection(section);
}

interface Harness {
  configPatches: Array<{ window?: { autoMinimizeOnGameStart?: boolean } }>;
  checkCalls: () => number;
  exportCalls: () => number;
  setCheckImpl: (impl: () => Promise<SystemCheckReport>) => void;
  setExportImpl: (impl: () => Promise<DiagnosticsExportResult>) => void;
}

function installRpc(): Harness {
  const configPatches: Array<{ window?: { autoMinimizeOnGameStart?: boolean } }> = [];
  let checkCount = 0;
  let exportCount = 0;
  let checkImpl: () => Promise<SystemCheckReport> = async () => systemReport();
  let exportImpl: () => Promise<DiagnosticsExportResult> = async () => ({ ok: false, canceled: true });
  invokeImpl = async (channel, arg) => {
    if (channel === 'config:update') {
      const patch = arg as { window?: { autoMinimizeOnGameStart?: boolean } };
      configPatches.push(patch);
      const prev = useAppStore.getState().config as AppConfig;
      const next: AppConfig = { ...prev, window: { ...prev.window, ...(patch.window ?? {}) } };
      useAppStore.getState().setConfig(next);
      return next;
    }
    if (channel === 'app:systemCheck') {
      checkCount += 1;
      return checkImpl();
    }
    if (channel === 'diagnostics:exportPackage') {
      exportCount += 1;
      return exportImpl();
    }
    if (channel === 'app:logs') return [];
    if (channel === 'app:diagnostics') return { generatedAt: GENERATED_AT, checks: [], paths: {} };
    throw new Error(`unexpected rpc: ${channel}`);
  };
  return {
    configPatches,
    checkCalls: () => checkCount,
    exportCalls: () => exportCount,
    setCheckImpl: (impl) => {
      checkImpl = impl;
    },
    setExportImpl: (impl) => {
      exportImpl = impl;
    },
  };
}

const toasts = () => useAppStore.getState().toasts;

beforeEach(() => {
  invokeSpy.mockClear();
});

afterEach(() => cleanup());

describe('SettingsView System section', () => {
  it('adds the System nav entry directly after the own-API section (8 sections total)', () => {
    installRpc();
    bootstrapStore('system');
    const { container } = render(<SettingsView />);
    const labels = Array.from(container.querySelectorAll('.settings-nav-item')).map((b) => b.textContent?.trim());
    expect(labels).toEqual([
      tDe('settings.nav.appearance'),
      tDe('settings.nav.notifications'),
      tDe('settings.nav.autostart'),
      tDe('settings.nav.api'),
      tDe('settings.nav.system'),
      tDe('settings.nav.updates'),
      tDe('settings.nav.data'),
      tDe('settings.nav.about'),
    ]);
  });

  it('persists the auto-minimize toggle via config:update { window: { autoMinimizeOnGameStart } } with explanation', async () => {
    const rpc = installRpc();
    bootstrapStore('system', false);
    const { getByRole, getByText } = render(<SettingsView />);
    const toggle = getByRole('switch', { name: tDe('settings.system.autoMinTitle') });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(getByText(tDe('settings.system.autoMinText'))).not.toBeNull();

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    expect(rpc.configPatches).toEqual([{ window: { autoMinimizeOnGameStart: true } }]);
    expect(useAppStore.getState().config?.window.autoMinimizeOnGameStart).toBe(true);

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(rpc.configPatches).toEqual([{ window: { autoMinimizeOnGameStart: true } }, { window: { autoMinimizeOnGameStart: false } }]);
    expect(useAppStore.getState().config?.window.autoMinimizeOnGameStart).toBe(false);
  });

  it('renders an already enabled auto-minimize setting as checked', () => {
    installRpc();
    bootstrapStore('system', true);
    const { getByRole } = render(<SettingsView />);
    expect(getByRole('switch', { name: tDe('settings.system.autoMinTitle') }).getAttribute('aria-checked')).toBe('true');
  });

  it('runs app:systemCheck on mount and renders groups, checks, status styles and summary', async () => {
    const rpc = installRpc();
    bootstrapStore('system');
    const { container, getByText, getByRole } = render(<SettingsView />);

    await waitFor(() => expect(container.querySelectorAll('.system-check-row')).toHaveLength(5));
    expect(rpc.checkCalls()).toBe(1);
    expect(getByText(tDe('settings.system.checkTitle'))).not.toBeNull();
    const expectedSub = tDe('settings.system.checkSub', { time: formatDateTime(GENERATED_AT, 'de', { hour: '2-digit', minute: '2-digit' }) });
    expect(getByText(expectedSub)).not.toBeNull();

    expect(container.querySelectorAll('.system-check-group')).toHaveLength(2);
    const rows = Array.from(container.querySelectorAll('.system-check-row'));
    expect(rows.map((r) => r.className)).toEqual([
      expect.stringContaining('is-ok'),
      expect.stringContaining('is-ok'),
      expect.stringContaining('is-info'),
      expect.stringContaining('is-warn'),
      expect.stringContaining('is-error'),
    ]);
    expect(rows[0].textContent).toContain('Version');
    expect(rows[0].textContent).toContain('1.2.7');
    expect(rows[0].textContent).toContain('Demo build');
    expect(rows[0].textContent).toContain(tDe('settings.system.status.ok'));
    expect(rows[2].textContent).toContain(tDe('settings.system.status.info'));
    expect(rows[3].textContent).toContain('Nur obfusziert');
    expect(rows[3].textContent).toContain(tDe('settings.system.status.warn'));
    expect(rows[4].textContent).toContain(tDe('settings.system.status.error'));
    // Summary badges: 5 checks total, 2 ok, 1 warn, 1 error, 1 info.
    expect(container.querySelector('.system-check-summary')?.textContent).toContain(tDe('settings.system.summaryOk', { ok: 2, total: 5 }));
    expect(container.querySelector('.system-check-summary')?.textContent).toContain(tDe('settings.system.summaryWarn', { count: 1 }));
    expect(container.querySelector('.system-check-summary')?.textContent).toContain(tDe('settings.system.summaryError', { count: 1 }));
    expect(container.querySelector('.system-check-summary')?.textContent).toContain(tDe('settings.system.summaryInfo', { count: 1 }));

    // Re-run button triggers a second check and adopts the new report.
    const updated = systemReport({ generatedAt: '2026-12-28T13:00:00.000Z' });
    updated.groups = [{ id: 'app', title: 'App', checks: [{ id: 'app-version', label: 'Version', status: 'ok', value: '1.2.7' }] }];
    rpc.setCheckImpl(async () => updated);
    fireEvent.click(getByRole('button', { name: tDe('settings.system.rerun') }));
    await waitFor(() => expect(container.querySelectorAll('.system-check-row')).toHaveLength(1));
    expect(rpc.checkCalls()).toBe(2);
    expect(container.querySelector('.system-check-groups')?.textContent).not.toContain('Autostart');
    expect(container.querySelector('.system-check-groups')?.textContent).toContain('Version');
  });

  it('shows an error state (and retries successfully) when app:systemCheck fails', async () => {
    const rpc = installRpc();
    rpc.setCheckImpl(async () => {
      throw new Error('system check exploded');
    });
    bootstrapStore('system');
    const { container, getByText, getByRole } = render(<SettingsView />);

    await waitFor(() => expect(container.querySelector('.system-check-error')).not.toBeNull());
    expect(getByText('system check exploded')).not.toBeNull();
    expect(toasts().some((x) => x.kind === 'error' && x.title === tDe('settings.system.checkFailed') && x.message === 'system check exploded')).toBe(true);

    rpc.setCheckImpl(async () => systemReport());
    fireEvent.click(getByRole('button', { name: tDe('settings.system.run') }));
    await waitFor(() => expect(container.querySelectorAll('.system-check-row')).toHaveLength(5));
    expect(container.querySelector('.system-check-error')).toBeNull();
    expect(getByRole('button', { name: tDe('settings.system.rerun') })).not.toBeNull();
  });
});

describe('SettingsView diagnostics package export', () => {
  const exportButtonName = () => tDe('settings.diag.export');

  it('exports from the System section: success toast carries path, size and entry count', async () => {
    const rpc = installRpc();
    rpc.setExportImpl(async () => ({
      ok: true,
      path: 'C:\\Users\\Demo\\AppData\\Roaming\\GW Reforged Tool\\diagnostics\\diag.zip',
      bytes: 20480,
      entries: ['summary.txt', 'config.redacted.json', 'app.log'],
    }));
    bootstrapStore('system');
    const { getByRole, getByText } = render(<SettingsView />);
    await waitFor(() => expect(rpc.checkCalls()).toBe(1));

    // Hint copy is visible in the System section's export card.
    expect(getByText(tDe('settings.diag.exportHint'))).not.toBeNull();
    fireEvent.click(getByRole('button', { name: exportButtonName() }));

    await waitFor(() => expect(toasts().some((x) => x.kind === 'success' && x.title === tDe('settings.diag.exportDone'))).toBe(true));
    const toast = toasts().find((x) => x.title === tDe('settings.diag.exportDone'))!;
    expect(rpc.exportCalls()).toBe(1);
    expect(toast.message).toContain('diagnostics\\diag.zip');
    expect(toast.message).toContain(formatBytes(20480, 'de'));
    expect(toast.message).toContain(tDe('settings.diag.exportEntries', { count: 3 }));
    // Hint about redaction is part of the UI.
    expect(tDe('settings.diag.exportHint')).toMatch(/Passwörter/);
    expect(tDe('settings.diag.exportHint')).toMatch(/E-Mail/);
  });

  it('stays silent when the save dialog is canceled', async () => {
    const rpc = installRpc();
    rpc.setExportImpl(async () => ({ ok: false, canceled: true }));
    bootstrapStore('system');
    const { getByRole } = render(<SettingsView />);
    await waitFor(() => expect(rpc.checkCalls()).toBe(1));

    fireEvent.click(getByRole('button', { name: exportButtonName() }));
    await waitFor(() => expect(rpc.exportCalls()).toBe(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(toasts()).toEqual([]);
  });

  it('shows an error toast on ok:false with error and on rejected IPC calls', async () => {
    const rpc = installRpc();
    rpc.setExportImpl(async () => ({ ok: false, error: 'ZIP could not be written' }));
    bootstrapStore('system');
    const { getByRole } = render(<SettingsView />);
    await waitFor(() => expect(rpc.checkCalls()).toBe(1));

    fireEvent.click(getByRole('button', { name: exportButtonName() }));
    await waitFor(() =>
      expect(toasts().some((x) => x.kind === 'error' && x.title === tDe('settings.diag.exportFailed') && x.message === 'ZIP could not be written')).toBe(true),
    );

    useAppStore.setState({ toasts: [] });
    rpc.setExportImpl(async () => {
      throw new Error('IPC channel closed');
    });
    fireEvent.click(getByRole('button', { name: exportButtonName() }));
    await waitFor(() =>
      expect(toasts().some((x) => x.kind === 'error' && x.title === tDe('settings.diag.exportFailed') && x.message === 'IPC channel closed')).toBe(true),
    );
  });

  it('disables the button while the export is running', async () => {
    const rpc = installRpc();
    let resolveExport!: (value: DiagnosticsExportResult) => void;
    rpc.setExportImpl(() => new Promise<DiagnosticsExportResult>((resolve) => (resolveExport = resolve)));
    bootstrapStore('system');
    const { getByRole } = render(<SettingsView />);
    await waitFor(() => expect(rpc.checkCalls()).toBe(1));

    const button = getByRole('button', { name: exportButtonName() }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(rpc.exportCalls()).toBe(1));
    expect(button.disabled).toBe(true);

    resolveExport({ ok: false, canceled: true });
    await waitFor(() => expect(button.disabled).toBe(false));
  });

  it('is also available in Settings → Daten → Diagnose and uses the same export flow', async () => {
    const rpc = installRpc();
    rpc.setExportImpl(async () => ({ ok: true, path: 'C:\\diag\\data-export.zip', bytes: 1024, entries: ['a.log'] }));
    bootstrapStore('data');
    const { container, getByRole } = render(<SettingsView />);
    await waitFor(() => expect(container.querySelectorAll('.diag-row')).toHaveLength(0));

    const diagCard = Array.from(container.querySelectorAll('.settings-content .card')).find((c) => c.textContent?.includes(tDe('settings.data.diagTitle')))!;
    expect(diagCard).toBeTruthy();
    expect(diagCard.textContent).toContain(tDe('settings.diag.exportHint'));
    fireEvent.click(within(diagCard as HTMLElement).getByRole('button', { name: exportButtonName() }));

    await waitFor(() => expect(toasts().some((x) => x.kind === 'success' && x.title === tDe('settings.diag.exportDone'))).toBe(true));
    expect(toasts().find((x) => x.title === tDe('settings.diag.exportDone'))?.message).toContain('C:\\diag\\data-export.zip');
    expect(rpc.exportCalls()).toBe(1);
    // The regular re-run diagnostics button is still there next to it.
    expect(within(diagCard as HTMLElement).getByRole('button', { name: tDe('settings.data.runChecks') })).not.toBeNull();
  });
});
