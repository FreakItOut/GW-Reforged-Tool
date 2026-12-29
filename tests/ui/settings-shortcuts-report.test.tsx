// @vitest-environment jsdom
/**
 * Settings improvements (v1.0.x follow-up):
 * - Keyboard shortcuts overview card in Settings → Darstellung (read-only, DE/EN, real shortcuts only)
 * - "Problem melden": creates the redacted diagnostics ZIP, copies a concise redacted summary
 *   (version, OS, timestamp, ZIP path — no secrets), shows success toast, offers "GitHub Issue öffnen"
 *   via the existing app:openExternal RPC; cancel stays silent, errors surface as toast, clipboard
 *   failure falls back to an error toast and still offers the issue dialog.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { AppConfig, BootstrapPayload, DiagnosticsExportResult, GwBridge, SystemCheckReport } from '@shared/contracts';
import { translate } from '@renderer/i18n';
import { createEmptyBridgeSnapshot } from '@renderer/lib/live';
import { useAppStore } from '@renderer/store';
import { REPORT_ISSUE_URL, buildIssueSummary } from '@renderer/lib/report';

const tDe = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('de', key, vars);
const tEn = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);

type InvokeImpl = (channel: string, arg: unknown) => Promise<unknown>;
let invokeImpl: InvokeImpl;
const invokeSpy = vi.fn((channel: string, ...args: unknown[]) => invokeImpl(channel, args[0]));

const fakeBridge: GwBridge = {
  invoke: invokeSpy as unknown as GwBridge['invoke'],
  on: (() => () => undefined) as unknown as GwBridge['on'],
};
window.gw = fakeBridge;

const { SettingsView } = await import('@renderer/views/SettingsView');

const EXPORT_PATH = 'C:\\Users\\Demo\\AppData\\Roaming\\GW Reforged Tool\\diagnostics\\gw-reforged-diagnostics-20261229-1015.zip';

const emptyReport: SystemCheckReport = { generatedAt: '2026-12-29T10:15:00.000Z', groups: [] };

function bootstrapStore(section: string, locale: 'de' | 'en' = 'de') {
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
    info: { version: '1.2.7', electron: '45.8.2', chrome: '144.0.0.0', node: '22.20.0', platform: 'win32' },
    paths: {},
    config: {
      locale,
      theme: { mode: 'dark', accent: 'gold', density: 'comfortable' },
      window: { sidebarCollapsed: false, lastView: 'settings', onboardingDone: true },
      events: { notifyOnStart: true },
      api: {
        mode: 'bridge',
        bridge: { enabled: true, injectOnLaunch: true, pollIntervalMs: 1000, entityRange: 1500, maxEntities: 200 },
      },
    },
    secrets: { gamePassword: false, discordWebhook: false, encryptionAvailable: true },
    gameStatus: { state: 'stopped' },
    gameInstall: {},
    mods: {},
    trade: {},
    bridge: base,
    events: {},
    builds: {},
    notifications: [],
    updateStatus: {},
  } as unknown as BootstrapPayload;
  useAppStore.setState({ toasts: [], modal: null });
  useAppStore.getState().bootstrap(payload, 'demo');
  useAppStore.getState().setSettingsSection(section);
}

interface Harness {
  exportCalls: () => number;
  externalCalls: string[];
  setExportImpl: (impl: () => Promise<DiagnosticsExportResult>) => void;
}

function installRpc(): Harness {
  let exportCount = 0;
  let exportImpl: () => Promise<DiagnosticsExportResult> = async () => ({
    ok: true,
    path: EXPORT_PATH,
    bytes: 49_152,
    entries: ['summary.txt', 'config.redacted.json', 'app.log', 'system-check.json'],
  });
  const externalCalls: string[] = [];
  invokeImpl = async (channel, arg) => {
    if (channel === 'app:systemCheck') return emptyReport;
    if (channel === 'diagnostics:exportPackage') {
      exportCount += 1;
      return exportImpl();
    }
    if (channel === 'app:openExternal') {
      externalCalls.push((arg as { url: string }).url);
      return undefined;
    }
    if (channel === 'app:logs') return [];
    if (channel === 'app:diagnostics') return { generatedAt: '2026-12-29T10:15:00.000Z', checks: [], paths: {} };
    if (channel === 'config:update') {
      const prev = useAppStore.getState().config as AppConfig;
      return prev;
    }
    throw new Error(`unexpected rpc: ${channel}`);
  };
  return {
    exportCalls: () => exportCount,
    externalCalls,
    setExportImpl: (impl) => {
      exportImpl = impl;
    },
  };
}

function mockClipboard(ok: boolean) {
  const writeText = vi.fn(async () => {
    if (!ok) throw new Error('clipboard denied');
  });
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  return writeText;
}

function clearClipboard() {
  Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  // Make the legacy execCommand fallback deterministically unavailable in jsdom.
  Object.defineProperty(document, 'execCommand', { value: undefined, configurable: true });
}

const toasts = () => useAppStore.getState().toasts;

beforeEach(() => {
  invokeSpy.mockClear();
  clearClipboard();
});

afterEach(() => {
  cleanup();
  clearClipboard();
});

/* ───────────────────────────── Keyboard shortcuts overview ───────────────────────────── */

describe('Settings → Darstellung: keyboard shortcuts card', () => {
  it('lists all real shortcuts in German as a read-only overview', () => {
    installRpc();
    bootstrapStore('appearance', 'de');
    const { container, getByText } = render(<SettingsView />);
    const card = container.querySelector('.shortcuts-card')!;
    expect(card).not.toBeNull();
    expect(card.textContent).toContain('Tastenkürzel');
    expect(card.textContent).toContain(tDe('settings.shortcuts.sub'));
    // Still inside the existing Appearance section: 8 settings nav entries remain (no 9th section).
    expect(container.querySelectorAll('.settings-nav-item')).toHaveLength(8);

    const rows = Array.from(card.querySelectorAll('.shortcut-row'));
    expect(rows).toHaveLength(8);
    expect(rows.map((r) => r.getAttribute('data-shortcut'))).toEqual([
      'palette',
      'palette-nav',
      'palette-run',
      'close',
      'tags-add',
      'tags-remove',
      'wiki-search',
      'field-save',
    ]);
    const keysOf = (row: Element) => Array.from(row.querySelectorAll('.shortcut-kbd')).map((k) => k.textContent);
    expect(keysOf(rows[0])).toEqual(['Strg', 'K']);
    expect(rows[0].querySelector('.shortcut-joiner')?.textContent).toBe('+');
    expect(keysOf(rows[1])).toEqual(['↑', '↓']);
    expect(rows[1].querySelector('.shortcut-joiner')?.textContent).toBe('/');
    expect(keysOf(rows[2])).toEqual(['Enter']);
    expect(keysOf(rows[3])).toEqual(['Esc']);
    expect(keysOf(rows[4])).toEqual(['Enter']);
    expect(keysOf(rows[5])).toEqual(['Backspace']);
    expect(keysOf(rows[6])).toEqual(['Enter']);
    expect(keysOf(rows[7])).toEqual(['Enter']);

    expect(rows[0].querySelector('.shortcut-desc')?.textContent).toBe('Befehlspalette öffnen oder schließen');
    expect(rows[1].querySelector('.shortcut-desc')?.textContent).toContain('Befehlspalette');
    expect(rows[4].querySelector('.shortcut-desc')?.textContent).toContain('Enter oder Komma');
    expect(rows[5].querySelector('.shortcut-desc')?.textContent).toContain('Build-Editor');
    expect(rows[7].querySelector('.shortcut-desc')?.textContent).toBe('Passwort, Preisalarm oder Webhook im Eingabefeld speichern');
    // Read-only table: no buttons/inputs inside the list, accessible label.
    expect(card.querySelectorAll('.shortcut-list button, .shortcut-list input')).toHaveLength(0);
    expect(card.querySelector('.shortcut-list')?.getAttribute('aria-label')).toBe('Tastenkürzel');
    expect(getByText(tDe('settings.shortcuts.hint'))).not.toBeNull();
  });

  it('mirrors all shortcut texts in English (Ctrl instead of Strg, English descriptions)', () => {
    installRpc();
    bootstrapStore('appearance', 'en');
    const { container } = render(<SettingsView />);
    const card = container.querySelector('.shortcuts-card')!;
    expect(card.textContent).toContain('Keyboard shortcuts');
    expect(card.textContent).toContain(tEn('settings.shortcuts.sub'));
    const rows = Array.from(card.querySelectorAll('.shortcut-row'));
    expect(Array.from(rows[0].querySelectorAll('.shortcut-kbd')).map((k) => k.textContent)).toEqual(['Ctrl', 'K']);
    expect(rows[0].querySelector('.shortcut-desc')?.textContent).toBe('Open or close the command palette');
    expect(rows[1].querySelector('.shortcut-desc')?.textContent).toBe('Move the selection in the command palette and skill picker');
    expect(rows[4].querySelector('.shortcut-desc')?.textContent).toBe('Add a tag in the build editor (Enter or comma)');
    expect(rows[7].querySelector('.shortcut-desc')?.textContent).toBe('Save password, price alert or webhook from the input field');
    expect(card.querySelector('.shortcut-list')?.getAttribute('aria-label')).toBe('Keyboard shortcuts');
    expect(tEn('settings.shortcuts.title')).toBe('Keyboard shortcuts');
  });
});

/* ───────────────────────────── "Problem melden" ───────────────────────────── */

describe('Settings → System: "Problem melden" (Report issue)', () => {
  it('builds a redacted plain-text summary with only version, OS, timestamp and ZIP info', () => {
    const text = buildIssueSummary({
      appVersion: '1.2.7',
      platform: 'win32',
      electron: '45.8.2',
      generatedAt: '2026-12-29T10:15:00.000Z',
      packagePath: EXPORT_PATH,
      bytes: 49_152,
      entries: ['a', 'b', 'c'],
    });
    expect(text).toContain('GW Reforged Tool – issue summary');
    expect(text).toContain('Version: 1.2.7 (win32, Electron 45.8.2)');
    expect(text).toContain('Timestamp: 2026-12-29T10:15:00.000Z');
    expect(text).toContain(`Diagnostics ZIP: ${EXPORT_PATH} (48 KB, 3 files)`);
    expect(text).toContain('No config contents or secrets are included');
    // No secrets, tokens, e-mails or config values of any kind.
    const body = text.replace('No config contents or secrets are included in this summary.', '');
    expect(body).not.toMatch(/password|passwort|token|secret|@|webhook/i);
    expect(text.split('\n').filter(Boolean)).toHaveLength(5);
  });

  async function runReportFlow(locale: 'de' | 'en' = 'de') {
    installRpc();
    mockClipboard(true);
    bootstrapStore('system', locale);
    const { getByTestId, container } = render(<SettingsView />);
    const button = getByTestId('report-issue-button') as HTMLButtonElement;
    expect(button.textContent).toContain(locale === 'de' ? 'Problem melden' : 'Report issue');
    fireEvent.click(button);
    await waitFor(() => expect(toasts().some((x) => x.title === (locale === 'de' ? tDe('settings.report.copied') : tEn('settings.report.copied')))).toBe(true));
    return { getByTestId, container };
  }

  it('creates the ZIP, copies the redacted summary, shows a success toast and offers "GitHub Issue öffnen"', async () => {
    const rpc = installRpc();
    const writeText = mockClipboard(true);
    bootstrapStore('system', 'de');
    const { getByTestId, getByText } = render(<SettingsView />);
    await waitFor(() => expect(invokeSpy).toHaveBeenCalledWith('app:systemCheck'));

    // Button + hint are present in the Diagnose-Paket card of the System section.
    const button = getByTestId('report-issue-button') as HTMLButtonElement;
    expect(button.tagName).toBe('BUTTON');
    expect(button.textContent).toContain('Problem melden');
    expect(getByText(tDe('settings.report.hint'))).not.toBeNull();

    fireEvent.click(button);
    await waitFor(() => expect(rpc.exportCalls()).toBe(1));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));

    const copied = String((writeText.mock.calls[0] as unknown[])[0]);
    expect(copied).toContain('GW Reforged Tool – issue summary');
    expect(copied).toContain('Version: 1.2.7 (win32, Electron 45.8.2)');
    expect(copied).toContain('Diagnostics ZIP: ' + EXPORT_PATH + ' (48 KB, 4 files)');
    expect(copied).toMatch(/Timestamp: \d{4}-\d{2}-\d{2}T/);
    expect(copied).not.toContain('password');
    expect(copied).not.toContain('@');
    expect(copied).not.toContain('config.redacted.json'); // only counts, no file contents/names

    // Success toast with path.
    const ok = toasts().find((x) => x.title === tDe('settings.report.copied'))!;
    expect(ok.kind).toBe('success');
    expect(ok.message).toBe(EXPORT_PATH);

    // Confirm dialog offers opening the GitHub issue page.
    const modal = useAppStore.getState().modal;
    expect(modal?.kind).toBe('confirm');
    if (modal?.kind !== 'confirm') return;
    expect(modal.options.title).toBe('Problem melden');
    expect(modal.options.confirmLabel).toBe('GitHub Issue öffnen');
    expect(modal.options.body).toContain(EXPORT_PATH);
    expect(modal.options.note).toBe(copied);
    expect(modal.options.icon).toBe('info');

    await act(async () => {
      await modal.options.onConfirm();
    });
    expect(rpc.externalCalls).toEqual([REPORT_ISSUE_URL]);
    expect(REPORT_ISSUE_URL).toBe('https://github.com/FreakItOut/GW-Reforged-Tool/issues/new');
    // Never uploads anything by itself: only diagnostics:exportPackage + optional app:openExternal ran.
    const channels = invokeSpy.mock.calls.map((c) => c[0]);
    expect(channels.filter((c) => c !== 'app:systemCheck' && c !== 'app:openExternal')).toEqual(['diagnostics:exportPackage']);
  });

  it('uses English texts when the UI locale is English', async () => {
    await runReportFlow('en');
    const modal = useAppStore.getState().modal;
    expect(modal?.kind).toBe('confirm');
    if (modal?.kind !== 'confirm') return;
    expect(modal.options.title).toBe('Report issue');
    expect(modal.options.confirmLabel).toBe('Open GitHub issue');
    expect(modal.options.body).toContain('The redacted summary is in your clipboard.');
  });

  it('stays silent when the export dialog is canceled', async () => {
    const rpc = installRpc();
    rpc.setExportImpl(async () => ({ ok: false, canceled: true }));
    const writeText = mockClipboard(true);
    bootstrapStore('system', 'de');
    const { getByTestId } = render(<SettingsView />);
    await waitFor(() => expect(invokeSpy).toHaveBeenCalledWith('app:systemCheck'));

    fireEvent.click(getByTestId('report-issue-button'));
    await waitFor(() => expect(rpc.exportCalls()).toBe(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(toasts()).toEqual([]);
    expect(writeText).not.toHaveBeenCalled();
    expect(useAppStore.getState().modal).toBeNull();
  });

  it('shows an error toast when the export fails or rejects (no dialog, no clipboard write)', async () => {
    const rpc = installRpc();
    rpc.setExportImpl(async () => ({ ok: false, error: 'ZIP could not be written' }));
    const writeText = mockClipboard(true);
    bootstrapStore('system', 'de');
    const { getByTestId } = render(<SettingsView />);
    await waitFor(() => expect(invokeSpy).toHaveBeenCalledWith('app:systemCheck'));

    fireEvent.click(getByTestId('report-issue-button'));
    await waitFor(() =>
      expect(toasts().some((x) => x.kind === 'error' && x.title === tDe('settings.report.failed') && x.message === 'ZIP could not be written')).toBe(true),
    );
    expect(writeText).not.toHaveBeenCalled();
    expect(useAppStore.getState().modal).toBeNull();

    useAppStore.setState({ toasts: [] });
    rpc.setExportImpl(async () => {
      throw new Error('IPC exploded');
    });
    fireEvent.click(getByTestId('report-issue-button'));
    await waitFor(() =>
      expect(toasts().some((x) => x.kind === 'error' && x.title === tDe('settings.report.failed') && x.message === 'IPC exploded')).toBe(true),
    );
    expect(useAppStore.getState().modal).toBeNull();
  });

  it('shows an error toast when the clipboard is unavailable but still offers the issue dialog', async () => {
    const rpc = installRpc();
    clearClipboard();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    bootstrapStore('system', 'de');
    const { getByTestId } = render(<SettingsView />);
    await waitFor(() => expect(invokeSpy).toHaveBeenCalledWith('app:systemCheck'));

    fireEvent.click(getByTestId('report-issue-button'));
    await waitFor(() =>
      expect(toasts().some((x) => x.kind === 'error' && x.title === tDe('settings.report.copyFailed'))).toBe(true),
    );
    expect(rpc.exportCalls()).toBe(1);
    const modal = useAppStore.getState().modal;
    expect(modal?.kind).toBe('confirm');
    if (modal?.kind !== 'confirm') return;
    expect(modal.options.body).toBe(tDe('settings.report.copyFailedBody', { path: EXPORT_PATH }));
    expect(modal.options.confirmLabel).toBe('GitHub Issue öffnen');
    expect(modal.options.note).toContain('GW Reforged Tool – issue summary');
    consoleError.mockRestore();
  });

  it('shows an error toast if opening the GitHub issue page fails', async () => {
    const rpc = installRpc();
    bootstrapStore('system', 'de');
    const { getByTestId } = render(<SettingsView />);
    await waitFor(() => expect(invokeSpy).toHaveBeenCalledWith('app:systemCheck'));
    fireEvent.click(getByTestId('report-issue-button'));
    await waitFor(() => expect(useAppStore.getState().modal?.kind).toBe('confirm'));
    const modal = useAppStore.getState().modal;
    if (modal?.kind !== 'confirm') return;

    invokeImpl = async (channel) => {
      if (channel === 'app:openExternal') throw new Error('shell blocked');
      return undefined;
    };
    await act(async () => {
      await modal.options.onConfirm();
    });
    await waitFor(() =>
      expect(toasts().some((x) => x.kind === 'error' && x.title === tDe('settings.report.openFailed') && x.message === 'shell blocked')).toBe(true),
    );
    expect(rpc.externalCalls).toEqual([]);
  });
});
