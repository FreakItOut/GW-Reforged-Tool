// @vitest-environment jsdom
/**
 * Frontend Batch 2b — GWToolbox++ verification badge in the Mods view tool card (Addendum F.3):
 * - Badge `[data-testid="gwtoolbox-verification"]` with `data-status="valid|unsigned|invalid|unknown"`
 * - valid → green "Signiert" (signer in tooltip); unsigned → neutral "Nicht signiert";
 *   invalid → danger "Signatur ungültig"; unknown → neutral "Nicht geprüft"
 * - short SHA-256 (first 12 hex + …) and informational hint ("blockiert den Start nicht")
 * - no badge when `signatureStatus` is missing (older state)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import type { BootstrapPayload, GWToolboxPluginsState, GwBridge, ModsState, ModToolInfo } from '@shared/contracts';
import { translate } from '@renderer/i18n';
import { createEmptyBridgeSnapshot } from '@renderer/lib/live';
import { useAppStore } from '@renderer/store';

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

const { ModsView } = await import('@renderer/views/ModsView');

const SHA = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const SIGNER = 'CN=GWToolbox++, O=GWToolbox Contributors, L=Example';

function gwtTool(over: Partial<ModToolInfo> = {}): ModToolInfo {
  return {
    id: 'gwtoolbox',
    name: 'GWToolbox++',
    tagline: 'Quest-Tracker, Overlays & Reise-Tools',
    description: 'desc',
    installMode: 'auto',
    kind: 'loader',
    proxyTarget: null,
    installed: true,
    version: '8.34',
    latestVersion: '8.36',
    updateAvailable: true,
    installPath: 'C:\\Users\\Demo\\AppData\\Roaming\\GW Reforged Tool\\tools\\gwtoolbox',
    sourceUrl: 'https://github.com/gwdevhub/GWToolboxpp',
    enabled: true,
    applied: true,
    error: null,
    notes: [],
    ...over,
  };
}

function modsState(tool: ModToolInfo): ModsState {
  return {
    gameDir: 'C:\\Games\\GW',
    tools: [tool],
    tpfMods: [],
    conflicts: [],
    needsApply: false,
    appliedAt: '2026-12-29T09:00:00.000Z',
    appliedGameDir: 'C:\\Games\\GW',
    backups: [],
  };
}

function gwtPlugins(): GWToolboxPluginsState {
  return {
    available: true,
    profileDir: 'C:\\Users\\Demo\\Documents\\GWToolboxpp\\host',
    pluginsDir: 'C:\\Users\\Demo\\Documents\\GWToolboxpp\\host\\plugins',
    configPath: 'C:\\Users\\Demo\\Documents\\GWToolboxpp\\host\\configs\\default\\modules\\Plugins.json',
    running: false,
    plugins: [],
    worldCompletion: null,
    error: null,
  };
}

function bootstrapStore(mods: ModsState) {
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
    info: { version: '1.0.1' },
    paths: {},
    config: { locale: 'de', theme: { mode: 'dark', accent: 'gold', density: 'comfortable', fontScale: 1 }, window: { lastView: 'mods' }, events: { notifyOnStart: true } },
    secrets: { gamePassword: false, discordWebhook: false, encryptionAvailable: true },
    gameStatus: { state: 'stopped' },
    gameInstall: { found: true, source: 'config', warnings: [], candidates: [] },
    mods,
    trade: null,
    bridge: base,
    events: {},
    builds: {},
    notifications: [],
    updateStatus: {},
  } as unknown as BootstrapPayload;
  useAppStore.setState({ toasts: [], modProgress: {}, modJobs: {} });
  useAppStore.getState().bootstrap(payload, 'demo');
}

function installRpc(mods: ModsState) {
  invokeImpl = async (channel) => {
    if (channel === 'mods:getState') return mods;
    if (channel === 'gwtoolbox:getState') return gwtPlugins();
    if (channel === 'mods:applyLoadout') return { ok: true };
    throw new Error(`unexpected rpc: ${channel}`);
  };
}

async function renderToolCard(over: Partial<ModToolInfo>) {
  const mods = modsState(gwtTool(over));
  installRpc(mods);
  bootstrapStore(mods);
  const { container } = render(<ModsView />);
  await waitFor(() => expect(container.querySelector('.mod-card')).not.toBeNull());
  // Let the GWToolbox plugins card load too (it calls gwtoolbox:getState on mount).
  await waitFor(() => expect(invokeSpy).toHaveBeenCalledWith('gwtoolbox:getState'));
  return container;
}

const badgeOf = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-testid="gwtoolbox-verification"]');

beforeEach(() => {
  invokeSpy.mockClear();
});

afterEach(() => cleanup());

describe('ModsView: GWToolbox++ verification badge', () => {
  it('valid signature → green "Signiert" badge with signer + full SHA in tooltip, short SHA and hint visible', async () => {
    const container = await renderToolCard({ signatureStatus: 'valid', signerSubject: SIGNER, sha256: SHA, peValid: true });
    const badge = badgeOf(container)!;
    expect(badge).not.toBeNull();
    expect(badge.getAttribute('data-status')).toBe('valid');
    expect(badge.textContent).toBe('Signiert');
    expect(badge.className).toContain('badge-success');
    expect(badge.getAttribute('title')).toContain(tDe('mods.verify.signer', { signer: SIGNER }));
    expect(badge.getAttribute('title')).toContain(`SHA-256: ${SHA}`);
    expect(badge.getAttribute('title')).toContain('Rein informativ – blockiert den Start nicht.');

    const verify = container.querySelector('.mod-verify')!;
    expect(verify.getAttribute('data-verify')).toBe('valid');
    expect(verify.querySelector('.mod-verify-sha')?.textContent).toBe('SHA-256: 0123456789ab…');
    expect(verify.querySelector('.mod-verify-sha')?.getAttribute('title')).toBe(`SHA-256: ${SHA}`);
    expect(verify.querySelector('.mod-verify-hint')?.textContent).toBe('Rein informativ – blockiert den Start nicht.');

    // Purely informational: the mod card actions stay available (nothing is blocked).
    const primary = container.querySelector<HTMLButtonElement>('.mod-card .mod-actions .btn-primary');
    expect(primary).not.toBeNull();
    expect(primary!.disabled).toBe(false);

    // English parity.
    expect(tEn('mods.verify.valid')).toBe('Signed');
    expect(tEn('mods.verify.signer', { signer: 'CN=X' })).toBe('Signed by: CN=X');
    expect(tEn('mods.verify.hint')).toBe('Informational only – does not block launching.');
  });

  it('unsigned → neutral "Nicht signiert"', async () => {
    const container = await renderToolCard({ signatureStatus: 'unsigned', signerSubject: null, sha256: SHA, peValid: true });
    const badge = badgeOf(container)!;
    expect(badge.getAttribute('data-status')).toBe('unsigned');
    expect(badge.textContent).toBe('Nicht signiert');
    expect(badge.className).toContain('badge-neutral');
    expect(badge.getAttribute('title')).not.toContain('Signiert von');
    expect(tEn('mods.verify.unsigned')).toBe('Unsigned');
  });

  it('invalid signature → danger "Signatur ungültig" (and PE note in tooltip when peValid is false)', async () => {
    const container = await renderToolCard({ signatureStatus: 'invalid', signerSubject: 'CN=Evil', sha256: 'ABCDEF0123456789'.padEnd(64, 'f'), peValid: false });
    const badge = badgeOf(container)!;
    expect(badge.getAttribute('data-status')).toBe('invalid');
    expect(badge.textContent).toBe('Signatur ungültig');
    expect(badge.className).toContain('badge-danger');
    expect(badge.getAttribute('title')).toContain('Keine gültige 32-Bit-PE-Datei');
    // Hash is shown lowercase and shortened to 12 hex + ellipsis in the detail line.
    expect(container.querySelector('.mod-verify-sha')?.textContent).toBe('SHA-256: abcdef012345…');
    expect(container.querySelector('.mod-verify-hint')?.textContent).toBe(tDe('mods.verify.hint'));
    expect(tEn('mods.verify.invalid')).toBe('Invalid signature');
    expect(tEn('mods.verify.peInvalid')).toBe('Not a valid 32-bit PE file');
  });

  it('unknown verification → neutral "Nicht geprüft"', async () => {
    const container = await renderToolCard({ signatureStatus: 'unknown', signerSubject: null, sha256: null, peValid: true });
    const badge = badgeOf(container)!;
    expect(badge.getAttribute('data-status')).toBe('unknown');
    expect(badge.textContent).toBe('Nicht geprüft');
    expect(badge.className).toContain('badge-neutral');
    expect(container.querySelector('.mod-verify-sha')).toBeNull();
    expect(badge.getAttribute('title')).toContain('Rein informativ – blockiert den Start nicht.');
    expect(tEn('mods.verify.unknown')).toBe('Not verified');
  });

  it('older state without signatureStatus renders no verification badge at all', async () => {
    const container = await renderToolCard({});
    expect(container.querySelector('.mod-card')).not.toBeNull();
    expect(badgeOf(container)).toBeNull();
    expect(container.querySelector('.mod-verify')).toBeNull();
  });
});
