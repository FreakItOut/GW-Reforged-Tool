import { describe, expect, it } from 'vitest';
import type {
  BootstrapPayload,
  BridgeSnapshot,
  UpdateConfig,
  UpdateState,
  UpdateStatus,
} from '@shared/contracts';
import { translate } from '@renderer/i18n';
import {
  DEFAULT_UPDATE_CONFIG,
  UPDATE_INSTALL_HINT_KEYS,
  UPDATE_REPO_DEFAULT,
  UPDATE_STATES,
  canCheckForUpdate,
  canDownloadUpdate,
  canInstallUpdate,
  checkUpdateFeedUrl,
  checkUpdateRepo,
  createEmptyUpdateStatus,
  decideUpdateTextCommit,
  flushUpdateTextPatches,
  formatUpdateBytes,
  formatUpdatePercent,
  isUpdateBusy,
  isUpdateStatusSnapshotFresh,
  normalizeUpdateConfig,
  normalizeUpdateStatus,
  updateAssetKindLabelKey,
  updateErrorText,
  updateInstallBehaviourKey,
  updateInstallButtonKey,
  updateInstallConfirmBodyKey,
  updateInstallHintKind,
  updateInstallKindLabelKey,
  updateNotesText,
  updateProgressPercent,
  updateReleasesUrl,
  updateStateLabelKey,
  updateStateTone,
} from '@renderer/lib/update';
import {
  INVENTORY_PREVIEW_COUNT,
  MAX_INVENTORY_ITEMS,
  characterSwitchConfirm,
  characterSwitchSuccessKey,
  createEmptyBridgeSnapshot,
  formatEffectTime,
  normalizeBridgeSnapshot,
  normalizeInventoryItems,
} from '@renderer/lib/live';
import { useAppStore } from '@renderer/store';

const tDe = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('de', key, vars);
const tEn = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);

function status(overrides: Partial<UpdateStatus> = {}): UpdateStatus {
  return { ...createEmptyUpdateStatus({ currentVersion: '1.1.0' }), installKind: 'installer', ...overrides };
}

/* ───────────────────────────── Config normalization & validation ───────────────────────────── */

describe('update config defaults and validation', () => {
  it('merges defaults into missing / partial update configs', () => {
    expect(normalizeUpdateConfig(undefined)).toEqual({ autoCheck: true, feedUrl: '', repo: 'FreakItOut/GW-Reforged-Tool', installOnQuit: false });
    expect(normalizeUpdateConfig({})).toEqual(DEFAULT_UPDATE_CONFIG);
    expect(normalizeUpdateConfig({ autoCheck: false })).toEqual({ ...DEFAULT_UPDATE_CONFIG, autoCheck: false });
    expect(normalizeUpdateConfig({ installOnQuit: true })).toEqual({ ...DEFAULT_UPDATE_CONFIG, installOnQuit: true });
    // non-boolean installOnQuit falls back to false
    expect(normalizeUpdateConfig({ installOnQuit: 'yes' as unknown as boolean })).toEqual(DEFAULT_UPDATE_CONFIG);
    expect(DEFAULT_UPDATE_CONFIG.installOnQuit).toBe(false);
    expect(normalizeUpdateConfig({ feedUrl: 'https://example.com/latest.json' }).feedUrl).toBe('https://example.com/latest.json');
    // invalid values fall back to defaults
    expect(normalizeUpdateConfig({ autoCheck: 'yes' as unknown as boolean, repo: '   ' })).toEqual(DEFAULT_UPDATE_CONFIG);
    expect(UPDATE_REPO_DEFAULT).toBe('FreakItOut/GW-Reforged-Tool');
  });

  it('validates the GitHub repo as owner/name (≤ 120 chars)', () => {
    expect(checkUpdateRepo('FreakItOut/GW-Reforged-Tool')).toEqual({ ok: true, value: 'FreakItOut/GW-Reforged-Tool', errorKey: null });
    expect(checkUpdateRepo('  some.user/repo_name-2  ')).toMatchObject({ ok: true, value: 'some.user/repo_name-2' });
    expect(checkUpdateRepo('')).toMatchObject({ ok: false, errorKey: 'settings.updates.repoRequired' });
    expect(checkUpdateRepo('   ')).toMatchObject({ ok: false, errorKey: 'settings.updates.repoRequired' });
    expect(checkUpdateRepo('owneronly')).toMatchObject({ ok: false, errorKey: 'settings.updates.repoInvalid' });
    expect(checkUpdateRepo('owner/name/extra')).toMatchObject({ ok: false, errorKey: 'settings.updates.repoInvalid' });
    expect(checkUpdateRepo('owner/na me')).toMatchObject({ ok: false, errorKey: 'settings.updates.repoInvalid' });
    expect(checkUpdateRepo('own(er)/name')).toMatchObject({ ok: false, errorKey: 'settings.updates.repoInvalid' });
    expect(checkUpdateRepo(`${'a'.repeat(60)}/${'b'.repeat(60)}`)).toMatchObject({ ok: false, errorKey: 'settings.updates.repoTooLong' });
    expect(checkUpdateRepo(`${'a'.repeat(60)}/${'b'.repeat(58)}`)).toMatchObject({ ok: true });
  });

  it('validates the optional custom manifest URL (empty allowed, http/https, ≤ 500 chars)', () => {
    expect(checkUpdateFeedUrl('')).toEqual({ ok: true, value: '', errorKey: null });
    expect(checkUpdateFeedUrl('   ')).toEqual({ ok: true, value: '', errorKey: null });
    expect(checkUpdateFeedUrl(' https://example.com/latest.json ')).toMatchObject({ ok: true, value: 'https://example.com/latest.json' });
    expect(checkUpdateFeedUrl('http://localhost:8080/latest.json')).toMatchObject({ ok: true });
    expect(checkUpdateFeedUrl('http://127.0.0.1:8080/latest.json')).toMatchObject({ ok: true });
    expect(checkUpdateFeedUrl('ftp://example.com/latest.json')).toMatchObject({ ok: false, errorKey: 'settings.updates.feedInvalid' });
    expect(checkUpdateFeedUrl('javascript:alert(1)')).toMatchObject({ ok: false, errorKey: 'settings.updates.feedInvalid' });
    expect(checkUpdateFeedUrl('not a url')).toMatchObject({ ok: false, errorKey: 'settings.updates.feedInvalid' });
    expect(checkUpdateFeedUrl(`https://example.com/${'a'.repeat(500)}`)).toMatchObject({ ok: false, errorKey: 'settings.updates.feedTooLong' });
  });

  it('builds the releases URL only for a valid repo', () => {
    expect(updateReleasesUrl('FreakItOut/GW-Reforged-Tool')).toBe('https://github.com/FreakItOut/GW-Reforged-Tool/releases');
    expect(updateReleasesUrl('bad repo')).toBeNull();
    expect(updateReleasesUrl('')).toBeNull();
  });
});

/* ───────────────────────────── Status normalization ───────────────────────────── */

describe('normalizeUpdateStatus', () => {
  it('returns an idle status for missing / invalid payloads', () => {
    const empty = normalizeUpdateStatus(undefined, '1.1.0');
    expect(empty).toMatchObject({ state: 'idle', currentVersion: '1.1.0', latestVersion: null, canInstall: false, installKind: null, source: 'none' });
    expect(empty.asset).toBeNull();
    expect(empty.download).toBeNull();
    expect(normalizeUpdateStatus(null).state).toBe('idle');
    // unknown state falls back to idle, unknown source to none
    expect(normalizeUpdateStatus({ state: 'exploded' as UpdateState, source: 'ftp' as never }).state).toBe('idle');
    expect(normalizeUpdateStatus({ source: 'ftp' as never }).source).toBe('none');
  });

  it('keeps valid fields, clamps download progress and filters invalid assets', () => {
    const raw = {
      state: 'downloading',
      currentVersion: '1.0.0',
      latestVersion: '1.1.0',
      notes: 'Notes',
      asset: { kind: 'installer', fileName: 'a.exe', url: 'https://x/a.exe', sizeBytes: 100, sha256: 'ab' },
      download: { receivedBytes: 50, totalBytes: 100, percent: 180 },
      source: 'github',
      installKind: 'installer',
      canInstall: false,
    } as unknown as Partial<UpdateStatus>;
    const norm = normalizeUpdateStatus(raw, '9.9.9');
    expect(norm.state).toBe('downloading');
    expect(norm.currentVersion).toBe('1.0.0');
    expect(norm.download).toEqual({ receivedBytes: 50, totalBytes: 100, percent: 100 });
    expect(norm.asset?.fileName).toBe('a.exe');
    const badAsset = normalizeUpdateStatus({ ...raw, asset: { kind: 'zip' } as never });
    expect(badAsset.asset).toBeNull();
    const badDownload = normalizeUpdateStatus({ ...raw, download: { receivedBytes: 'x', totalBytes: 0, percent: null } as never });
    expect(badDownload.download).toEqual({ receivedBytes: 0, totalBytes: null, percent: null });
  });
});

/* ───────────────────────────── State badges, hints & actions ───────────────────────────── */

describe('update state labels, tones and hints', () => {
  it('has a localized label and a tone for every state in DE and EN', () => {
    const tones: Record<UpdateState, string> = {
      idle: 'neutral',
      unsupported: 'neutral',
      checking: 'info',
      up_to_date: 'success',
      available: 'accent',
      downloading: 'info',
      downloaded: 'success',
      installing: 'warning',
      error: 'danger',
    };
    for (const state of UPDATE_STATES) {
      expect(updateStateTone(state)).toBe(tones[state]);
      const key = updateStateLabelKey(state);
      expect(tDe(key)).not.toBe(key);
      expect(tEn(key)).not.toBe(key);
      expect(tDe(key).length).toBeGreaterThan(1);
    }
    expect(updateStateLabelKey('available')).toBe('settings.updates.state.available');
    expect(tDe('settings.updates.state.available')).toBe('Update verfügbar');
    expect(tEn('settings.updates.state.available')).toBe('Update available');
    expect(tDe('settings.updates.state.up_to_date')).toBe('Aktuell');
    expect(tDe('settings.updates.state.downloaded')).toBe('Heruntergeladen');
  });

  it('blocks actions while an update operation is running', () => {
    for (const state of ['checking', 'downloading', 'installing'] as UpdateState[]) {
      expect(isUpdateBusy(state)).toBe(true);
      expect(canCheckForUpdate({ state })).toBe(false);
    }
    for (const state of ['idle', 'unsupported', 'up_to_date', 'available', 'downloaded', 'error'] as UpdateState[]) {
      expect(isUpdateBusy(state)).toBe(false);
      expect(canCheckForUpdate({ state })).toBe(true);
    }
    expect(canCheckForUpdate(null)).toBe(true);
    // download only from "available" with a usable asset
    expect(canDownloadUpdate(status({ state: 'available', asset: { kind: 'installer', fileName: 'a.exe', url: 'u', sizeBytes: 1, sha256: 'x' } }))).toBe(true);
    expect(canDownloadUpdate(status({ state: 'available', asset: null }))).toBe(false);
    expect(canDownloadUpdate(status({ state: 'downloaded', asset: { kind: 'installer', fileName: 'a.exe', url: 'u', sizeBytes: 1, sha256: 'x' } }))).toBe(false);
    // install only when downloaded + canInstall
    expect(canInstallUpdate(status({ state: 'downloaded', canInstall: true }))).toBe(true);
    expect(canInstallUpdate(status({ state: 'downloaded', canInstall: false }))).toBe(false);
    expect(canInstallUpdate(status({ state: 'available', canInstall: true }))).toBe(false);
  });

  it('explains why a downloaded update cannot be installed (dev / asset-kind mismatch)', () => {
    const installer = { kind: 'installer' as const, fileName: 'GW-Reforged-Tool-1.1.0-x64.exe', url: 'u', sizeBytes: 1, sha256: 'x' };
    const portable = { kind: 'portable' as const, fileName: 'GW-Reforged-Tool-1.1.0-portable.exe', url: 'u', sizeBytes: 1, sha256: 'x' };
    expect(updateInstallHintKind(status({ state: 'available', asset: installer }))).toBe('none');
    expect(updateInstallHintKind(status({ state: 'downloaded', canInstall: true, installKind: 'installer', asset: installer }))).toBe('none');
    expect(updateInstallHintKind(status({ state: 'downloaded', canInstall: true, installKind: 'portable', asset: portable }))).toBe('none');
    // dev runtime is never installable
    expect(updateInstallHintKind(status({ state: 'downloaded', canInstall: false, installKind: 'dev', asset: installer }))).toBe('dev');
    // portable runtime but only an installer asset → manual installer
    expect(updateInstallHintKind(status({ state: 'downloaded', canInstall: false, installKind: 'portable', asset: installer }))).toBe('manual-installer-on-portable');
    // installed runtime but only a portable asset → manual portable
    expect(updateInstallHintKind(status({ state: 'downloaded', canInstall: false, installKind: 'installer', asset: portable }))).toBe('manual-portable-on-installer');
    expect(updateInstallHintKind(status({ state: 'downloaded', canInstall: false, installKind: 'installer', asset: null }))).toBe('unavailable');

    // Every hint has a localized DE/EN text and carries the {file} placeholder where needed
    for (const key of Object.values(UPDATE_INSTALL_HINT_KEYS)) {
      expect(tDe(key)).not.toBe(key);
      expect(tEn(key)).not.toBe(key);
    }
    const devText = tDe(UPDATE_INSTALL_HINT_KEYS.dev);
    expect(devText).toContain('In der Entwicklungsversion nicht installierbar');
    expect(tEn(UPDATE_INSTALL_HINT_KEYS.dev)).toContain('Not installable in the development build');
    expect(tDe(UPDATE_INSTALL_HINT_KEYS['manual-installer-on-portable'], { file: 'GW-Reforged-Tool-1.1.0-x64.exe' })).toContain('GW-Reforged-Tool-1.1.0-x64.exe');
    expect(tDe(UPDATE_INSTALL_HINT_KEYS['manual-installer-on-portable'], { file: 'x.exe' })).toContain('manuell');
  });

  it('labels the install button and confirm dialog by install kind', () => {
    expect(updateInstallButtonKey({ installKind: 'installer' })).toBe('settings.updates.installInstaller');
    expect(updateInstallButtonKey({ installKind: 'portable' })).toBe('settings.updates.installPortable');
    expect(updateInstallButtonKey({ installKind: 'dev' })).toBe('settings.updates.installPortable');
    expect(tDe(updateInstallButtonKey({ installKind: 'installer' }))).toBe('Installer starten & App beenden');
    expect(tDe(updateInstallButtonKey({ installKind: 'portable' }))).toBe('Update installieren & neu starten');
    expect(tEn(updateInstallButtonKey({ installKind: 'installer' }))).toBe('Start installer & quit app');
    expect(tEn(updateInstallButtonKey({ installKind: 'portable' }))).toBe('Install update & restart');

    expect(tDe(updateInstallBehaviourKey({ installKind: 'installer' }))).toContain('Installer');
    expect(tDe(updateInstallBehaviourKey({ installKind: 'portable' }))).toContain('portable');
    expect(updateInstallConfirmBodyKey({ installKind: 'installer' })).toBe('settings.updates.confirmBodyInstaller');
    expect(updateInstallConfirmBodyKey({ installKind: 'portable' })).toBe('settings.updates.confirmBodyPortable');
    expect(updateInstallConfirmBodyKey({ installKind: 'dev' })).toBe('settings.updates.confirmBodyPortable');
    expect(tDe(updateInstallConfirmBodyKey({ installKind: 'installer' }), { file: 'setup.exe' })).toContain('setup.exe');
    expect(tEn(updateInstallConfirmBodyKey({ installKind: 'portable' }), { file: 'x' })).toContain('portable');

    expect(updateAssetKindLabelKey('installer')).toBe('settings.updates.assetInstaller');
    expect(updateAssetKindLabelKey('portable')).toBe('settings.updates.assetPortable');
    expect(updateAssetKindLabelKey(null)).toBeNull();
    expect(updateInstallKindLabelKey('dev')).toBe('settings.updates.kind.dev');
    expect(tDe(updateInstallKindLabelKey('installer')!)).toBe('Installer-Version');
    expect(updateInstallKindLabelKey(null)).toBeNull();
  });

  it('formats progress percent and bytes with the locale', () => {
    expect(updateProgressPercent(null)).toBeNull();
    expect(updateProgressPercent({ receivedBytes: 50, totalBytes: 200, percent: null })).toBe(25);
    expect(updateProgressPercent({ receivedBytes: 50, totalBytes: null, percent: null })).toBeNull();
    expect(updateProgressPercent({ receivedBytes: 50, totalBytes: 0, percent: null })).toBeNull();
    expect(updateProgressPercent({ receivedBytes: 50, totalBytes: 200, percent: 140 })).toBe(100);
    expect(updateProgressPercent({ receivedBytes: 50, totalBytes: 200, percent: -5 })).toBe(0);
    expect(formatUpdatePercent(42.4, 'de')).toBe('42 %');
    expect(formatUpdatePercent(42.4, 'en')).toBe('42%');
    expect(formatUpdatePercent(120, 'en')).toBe('100%');
    expect(formatUpdateBytes(1536, 3072, 'en')).toBe('1.5 KB / 3 KB');
    expect(formatUpdateBytes(1024, null, 'de')).toBe('1 KB');
    expect(formatUpdateBytes(null, 100, 'de')).toBeNull();
  });

  it('maps updater error codes to localized descriptions', () => {
    expect(updateErrorText('no_release', tDe)).toContain('Kein veröffentlichtes Release');
    expect(updateErrorText('NO_RELEASE', tEn)).toContain('No published release');
    expect(updateErrorText('no_checksum', tDe)).toContain('SHA-256');
    expect(updateErrorText('invalid_version', tEn)).toContain('Invalid version');
    expect(updateErrorText('invalid_feed', tDe)).toContain('Update-Manifest');
    expect(updateErrorText('file_too_large', tEn)).toContain('512 MB');
    expect(updateErrorText('download failed', tDe)).toContain('Download fehlgeschlagen');
    expect(updateErrorText('checksum_mismatch', tDe)).toContain('SHA-256-Prüfsumme');
    expect(updateErrorText('checksum_mismatch', tEn)).toContain('checksum mismatch');
    expect(updateErrorText('unsupported', tDe)).toContain('nicht unterstützt');
    expect(updateErrorText('http 404', tDe)).toContain('HTTP 404');
    expect(updateErrorText('http 403', tEn)).toContain('rate limit');
    expect(updateErrorText('http 403 (rate limit)', tDe)).toContain('Zugriff verweigert');
    expect(updateErrorText('http 500', tDe)).toContain('HTTP 500');
    expect(updateErrorText('network: getaddrinfo ENOTFOUND', tDe)).toBe('Netzwerkfehler: getaddrinfo ENOTFOUND');
    expect(updateErrorText('network', tEn)).toContain('Network error');
    expect(updateErrorText('', tEn)).toBe('Unknown error.');
    expect(updateErrorText('something odd', tEn)).toBe('something odd');
  });

  it('normalizes release notes line endings and caps overly long notes', () => {
    expect(updateNotesText('  a\r\nb\rc  ')).toBe('a\nb\nc');
    expect(updateNotesText(null)).toBe('');
    expect(updateNotesText('x'.repeat(7000))).toHaveLength(6001);
  });
});

/* ───────────────────────────── Character switch dialog helper ───────────────────────────── */

describe('characterSwitchConfirm (bridge provider launcher switch)', () => {
  it('names the character and warns about unsaved progress', () => {
    const de = characterSwitchConfirm('Kael Schattenklinge', true, tDe);
    expect(de.titleKey).toBe('live.character.switchConfirmTitle');
    expect(de.body).toBe('Spiel wird beendet und mit Kael Schattenklinge neu gestartet. Nicht gespeicherten Fortschritt beachten.');
    expect(de.confirmLabel).toBe('Wechseln & neu starten');
    expect(de.note).toBeNull();

    const en = characterSwitchConfirm('Kael Schattenklinge', true, tEn);
    expect(en.body).toBe('The game will be closed and restarted with Kael Schattenklinge. Mind any unsaved progress.');
    expect(en.note).toBeNull();
    expect(tDe(en.titleKey)).toBe('Charakter wechseln?');
  });

  it('adds a login hint when auto-login is disabled', () => {
    const de = characterSwitchConfirm('Mira Sternenlied', false, tDe);
    expect(de.note).toContain('Auto-Login');
    expect(de.note).toContain('manuell');
    const en = characterSwitchConfirm('Mira Sternenlied', false, tEn);
    expect(en.note).toContain('log in manually');
    // trimming keeps the dialog clean
    expect(characterSwitchConfirm('  Mira  ', false, tDe).body).toContain('mit Mira neu');
  });

  it('picks the success toast for restart vs. fresh launch', () => {
    expect(characterSwitchSuccessKey(true)).toBe('live.character.switchSuccessRunning');
    expect(characterSwitchSuccessKey(false)).toBe('live.character.switchSuccessLaunch');
    expect(tDe(characterSwitchSuccessKey(true), { name: 'Kael' })).toBe('Spiel mit Kael neu gestartet');
    expect(tDe(characterSwitchSuccessKey(false), { name: 'Kael' })).toBe('Spiel mit Kael gestartet');
    expect(tEn(characterSwitchSuccessKey(true), { name: 'Kael' })).toBe('Game restarted with Kael');
    expect(tEn(characterSwitchSuccessKey(false), { name: 'Kael' })).toBe('Game started with Kael');
  });
});

/* ───────────────────────────── Effects & inventory data helpers ───────────────────────────── */

describe('effects remaining time', () => {
  it('formats remaining milliseconds as locale seconds and hides missing values', () => {
    expect(formatEffectTime(2300, 'de')).toBe('2,3 s');
    expect(formatEffectTime(2300, 'en')).toBe('2.3 s');
    expect(formatEffectTime(12300, 'de')).toBe('12 s');
    expect(formatEffectTime(0, 'en')).toBe('0.0 s');
    expect(formatEffectTime(-400, 'de')).toBe('0,0 s');
    expect(formatEffectTime(null, 'de')).toBeNull();
    expect(formatEffectTime(undefined, 'de')).toBeNull();
    expect(formatEffectTime(Number.NaN, 'de')).toBeNull();
    expect(formatEffectTime(Number.POSITIVE_INFINITY, 'de')).toBeNull();
  });
});

describe('inventory items (v1.1+, placeholders for unnamed slots)', () => {
  it('sanitises items: trims names, keeps unnamed slots as name:null, clamps quantities, caps at 100', () => {
    expect(normalizeInventoryItems(null)).toBeNull();
    expect(normalizeInventoryItems(undefined)).toBeNull();
    expect(normalizeInventoryItems([])).toBeNull();
    // Only non-object entries are dropped; arrays with no usable entry degrade to null.
    expect(normalizeInventoryItems([null as never, 'x' as never])).toBeNull();
    // Unnamed / whitespace-only names stay in the list as null so the UI can render "(Name nicht lesbar)".
    expect(normalizeInventoryItems([{ name: '   ', quantity: 2 }, { name: null, quantity: 3 }])).toEqual([
      { name: null, quantity: 2 },
      { name: null, quantity: 3 },
    ]);
    const clean = normalizeInventoryItems([
      { name: '  Glob of Ectoplasm ', quantity: 12 },
      { name: 'Feather', quantity: 0 },
      { name: 'Plant Fiber', quantity: 3.4 },
      { name: '', quantity: 5 },
      { name: null, quantity: -2 },
      { name: 'Rune of Minor Vigor', quantity: '2' as unknown as number },
    ]);
    expect(clean).toEqual([
      { name: 'Glob of Ectoplasm', quantity: 12 },
      { name: 'Feather', quantity: 1 },
      { name: 'Plant Fiber', quantity: 3 },
      { name: null, quantity: 5 },
      { name: null, quantity: 1 },
      { name: 'Rune of Minor Vigor', quantity: 2 },
    ]);
    const many = Array.from({ length: 130 }, (_, i) => ({ name: i === 0 ? null : `Item ${i}`, quantity: 1 }));
    const capped = normalizeInventoryItems(many);
    expect(capped).toHaveLength(MAX_INVENTORY_ITEMS);
    expect(capped?.[0]).toEqual({ name: null, quantity: 1 });
    expect(MAX_INVENTORY_ITEMS).toBe(100);
    expect(INVENTORY_PREVIEW_COUNT).toBeGreaterThanOrEqual(6);
    expect(INVENTORY_PREVIEW_COUNT).toBeLessThanOrEqual(12);
  });

  it('normalizes legacy bridge snapshots without inventoryItems and keeps valid items', () => {
    const base = createEmptyBridgeSnapshot({
      state: 'connected',
      baseUrl: 'http://127.0.0.1:5181',
      port: 5181,
      pid: 1,
      protocol: 1,
      bridgeVersion: '1.0.0',
      gwcaVersion: null,
      capabilities: ['inventory'],
      lastCheckedAt: null,
      error: null,
    });
    expect(base.inventoryItems).toBeNull();
    // Legacy snapshot shape: field missing entirely, rings null.
    const legacy = { ...base, inventoryItems: undefined, events: null, chat: undefined } as unknown as BridgeSnapshot;
    const norm = normalizeBridgeSnapshot(legacy);
    expect(norm.inventoryItems).toBeNull();
    expect(norm.events).toEqual([]);
    expect(norm.chat).toEqual([]);

    const withItems = normalizeBridgeSnapshot({ ...base, inventoryItems: [{ name: 'Obsidian Shard', quantity: 48 }] });
    expect(withItems.inventoryItems).toEqual([{ name: 'Obsidian Shard', quantity: 48 }]);
    // empty/invalid arrays degrade to null so the inventory card hides the block
    expect(normalizeBridgeSnapshot({ ...base, inventoryItems: [] }).inventoryItems).toBeNull();
    // unnamed slots are kept with name:null (rendered with a localized placeholder)
    expect(normalizeBridgeSnapshot({ ...base, inventoryItems: [{ name: '', quantity: 1 }] }).inventoryItems).toEqual([{ name: null, quantity: 1 }]);
  });
});

/* ───────────────────────────── P3-7: stale getStatus guard ───────────────────────────── */

describe('update status snapshot freshness (P3-7 race guard)', () => {
  it('is fresh only while the captured revision matches the current one', () => {
    expect(isUpdateStatusSnapshotFresh(0, 0)).toBe(true);
    expect(isUpdateStatusSnapshotFresh(4, 4)).toBe(true);
    expect(isUpdateStatusSnapshotFresh(0, 1)).toBe(false);
    expect(isUpdateStatusSnapshotFresh(3, 4)).toBe(false);
  });

  it('ignores a stale getStatus response once an update:status event advanced the revision', () => {
    useAppStore.getState().bootstrap(minimalPayload({ updateStatus: status({ state: 'idle' }) }), 'demo');
    const st = () => useAppStore.getState();

    // Section mount: capture revision, request update:getStatus (still in flight).
    const captured = st().updateStatusEventSeq;
    // Newer event (e.g. checking → available) arrives before the snapshot response.
    st().receiveUpdateStatus(status({ state: 'available', latestVersion: '1.2.0' }));
    expect(st().updateStatusEventSeq).toBe(captured + 1);
    expect(st().updateStatus.state).toBe('available');

    // Older snapshot resolves afterwards → must be ignored and must not bump the revision again.
    const applied = st().applyUpdateStatusSnapshot(status({ state: 'checking' }), captured);
    expect(applied).toBe(false);
    expect(st().updateStatus.state).toBe('available');
    expect(st().updateStatus.latestVersion).toBe('1.2.0');
    expect(st().updateStatusEventSeq).toBe(captured + 1);

    // A snapshot requested at the current revision is still applied.
    const appliedFresh = st().applyUpdateStatusSnapshot(status({ state: 'up_to_date', latestVersion: '1.2.0' }), st().updateStatusEventSeq);
    expect(appliedFresh).toBe(true);
    expect(st().updateStatus.state).toBe('up_to_date');
  });

  it('applies a getStatus response when no event or action arrived in between', () => {
    useAppStore.getState().bootstrap(minimalPayload({ updateStatus: status({ state: 'idle' }) }), 'demo');
    const st = () => useAppStore.getState();
    const captured = st().updateStatusEventSeq;
    expect(st().applyUpdateStatusSnapshot(status({ state: 'checking' }), captured)).toBe(true);
    expect(st().updateStatus.state).toBe('checking');
    expect(st().updateStatusEventSeq).toBe(captured);
  });

  it('invalidates in-flight getStatus snapshots when an update action starts or applies its result', () => {
    useAppStore.getState().bootstrap(minimalPayload({ updateStatus: status({ state: 'idle' }) }), 'demo');
    const st = () => useAppStore.getState();
    const captured = st().updateStatusEventSeq;

    // Action starts (runCheck/runDownload/runInstall call bumpUpdateStatusSeq).
    st().bumpUpdateStatusSeq();
    expect(st().updateStatusEventSeq).toBe(captured + 1);
    expect(st().applyUpdateStatusSnapshot(status({ state: 'idle' }), captured)).toBe(false);
    expect(st().updateStatus.state).toBe('idle');

    // RPC result applied via bump + setUpdateStatus: newer state wins, older snapshot still stale.
    st().bumpUpdateStatusSeq();
    st().setUpdateStatus(status({ state: 'downloaded', canInstall: true }));
    expect(st().updateStatus).toMatchObject({ state: 'downloaded', canInstall: true });
    expect(st().applyUpdateStatusSnapshot(status({ state: 'checking' }), captured)).toBe(false);
    expect(st().updateStatus.state).toBe('downloaded');

    // bump-less setUpdateStatus keeps its plain-replace semantics (does not advance the revision itself).
    const seq = st().updateStatusEventSeq;
    st().setUpdateStatus(status({ state: 'error', error: 'network' }));
    expect(st().updateStatusEventSeq).toBe(seq);
    expect(st().updateStatus.state).toBe('error');
  });

  it('keeps multiple getStatus responses from the same revision applying in order without looping', () => {
    useAppStore.getState().bootstrap(minimalPayload({ updateStatus: status({ state: 'available', latestVersion: '1.2.0' }) }), 'demo');
    const st = () => useAppStore.getState();
    st().receiveUpdateStatus(status({ state: 'available', latestVersion: '1.2.0' }));
    const seq = st().updateStatusEventSeq;
    // Re-applying snapshots does not advance the revision, so nothing retriggers requests.
    expect(st().applyUpdateStatusSnapshot(status({ state: 'available', latestVersion: '1.2.0' }), seq)).toBe(true);
    expect(st().applyUpdateStatusSnapshot(status({ state: 'available', latestVersion: '1.2.0' }), seq)).toBe(true);
    expect(st().updateStatusEventSeq).toBe(seq);
  });
});

/* ───────────────────────────── P3-7: debounced repo/feed commit logic ───────────────────────────── */

describe('debounced repo/feed commits (P3-7 unmount flush)', () => {
  const persisted = { repo: 'FreakItOut/GW-Reforged-Tool', feedUrl: '' };

  it('saves only valid drafts whose trimmed value differs from the persisted value', () => {
    expect(decideUpdateTextCommit('repo', '  NewOwner/NewRepo  ', persisted.repo)).toEqual({ ok: true, value: 'NewOwner/NewRepo', shouldSave: true });
    expect(decideUpdateTextCommit('repo', persisted.repo, persisted.repo)).toEqual({ ok: true, value: persisted.repo, shouldSave: false });
    expect(decideUpdateTextCommit('repo', `  ${persisted.repo}  `, persisted.repo)).toMatchObject({ ok: true, shouldSave: false });
    expect(decideUpdateTextCommit('repo', 'not a repo', persisted.repo)).toMatchObject({ ok: false, shouldSave: false });
    expect(decideUpdateTextCommit('repo', '', persisted.repo)).toMatchObject({ ok: false, shouldSave: false });
    expect(decideUpdateTextCommit('repo', 'owner/name/extra', persisted.repo)).toMatchObject({ ok: false, shouldSave: false });

    expect(decideUpdateTextCommit('feedUrl', ' https://example.com/latest.json ', '')).toEqual({
      ok: true,
      value: 'https://example.com/latest.json',
      shouldSave: true,
    });
    // clearing a custom feed back to GitHub Releases is a valid, dirty edit
    expect(decideUpdateTextCommit('feedUrl', '   ', 'https://example.com/latest.json')).toEqual({ ok: true, value: '', shouldSave: true });
    expect(decideUpdateTextCommit('feedUrl', 'https://example.com/latest.json', 'https://example.com/latest.json')).toMatchObject({
      ok: true,
      shouldSave: false,
    });
    expect(decideUpdateTextCommit('feedUrl', 'ftp://example.com/latest.json', '')).toMatchObject({ ok: false, shouldSave: false });
    expect(decideUpdateTextCommit('feedUrl', 'not a url', '')).toMatchObject({ ok: false, shouldSave: false });
  });

  it('flushes only valid dirty pending drafts on unmount', () => {
    expect(flushUpdateTextPatches([], persisted)).toEqual({});
    // both pending drafts valid + dirty → one combined patch (single serialized save)
    expect(
      flushUpdateTextPatches(
        [
          { field: 'repo', raw: ' owner/new ' },
          { field: 'feedUrl', raw: 'https://example.com/latest.json' },
        ],
        persisted,
      ),
    ).toEqual({ repo: 'owner/new', feedUrl: 'https://example.com/latest.json' });
    // invalid repo draft is not saved; a valid feed draft alongside it still is
    expect(
      flushUpdateTextPatches(
        [
          { field: 'repo', raw: 'bad repo' },
          { field: 'feedUrl', raw: 'https://example.com/new.json' },
        ],
        persisted,
      ),
    ).toEqual({ feedUrl: 'https://example.com/new.json' });
    // unchanged / whitespace-only drafts produce no save at all
    expect(
      flushUpdateTextPatches(
        [
          { field: 'repo', raw: persisted.repo },
          { field: 'feedUrl', raw: '   ' },
        ],
        persisted,
      ),
    ).toEqual({});
    // empty repo is never valid, even if the persisted fallback were somehow empty
    expect(flushUpdateTextPatches([{ field: 'repo', raw: '   ' }], { repo: '', feedUrl: '' })).toEqual({});
    // clearing a custom feed is flushed
    expect(flushUpdateTextPatches([{ field: 'feedUrl', raw: '' }], { repo: 'a/b', feedUrl: 'https://example.com/latest.json' })).toEqual({
      feedUrl: '',
    });
  });

  it('matches the config validators (server-side patch stays valid for every flushed patch)', () => {
    const patch = flushUpdateTextPatches(
      [
        { field: 'repo', raw: '  Some.User/repo_name-2  ' },
        { field: 'feedUrl', raw: 'http://localhost:8080/latest.json' },
      ],
      persisted,
    );
    expect(checkUpdateRepo(patch.repo ?? '')).toMatchObject({ ok: true, value: 'Some.User/repo_name-2' });
    expect(checkUpdateFeedUrl(patch.feedUrl ?? '')).toMatchObject({ ok: true, value: 'http://localhost:8080/latest.json' });
  });
});

/* ───────────────────────────── Store hydration (v1.1) ───────────────────────────── */

function minimalPayload(overrides: Record<string, unknown> = {}): BootstrapPayload {
  const base = createEmptyBridgeSnapshot({
    state: 'connected',
    baseUrl: 'http://127.0.0.1:5181',
    port: 5181,
    pid: 4321,
    protocol: 1,
    bridgeVersion: '1.0.0',
    gwcaVersion: null,
    capabilities: ['inventory'],
    lastCheckedAt: null,
    error: null,
  });
  return {
    info: { version: '1.1.0' },
    paths: {},
    config: {
      window: { lastView: 'live' },
      events: { notifyOnStart: true },
      api: { mode: 'bridge', bridge: { enabled: true, injectOnLaunch: true, pollIntervalMs: 1000, entityRange: 1500, maxEntities: 200 } },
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
    ...overrides,
  } as unknown as BootstrapPayload;
}

describe('store v1.1 hydration', () => {
  it('hydrates updateStatus from bootstrap', () => {
    const update = status({
      state: 'available',
      currentVersion: '1.0.0',
      latestVersion: '1.1.0',
      asset: { kind: 'installer', fileName: 'GW-Reforged-Tool-1.1.0-x64.exe', url: 'https://x/a.exe', sizeBytes: 1024, sha256: 'ab' },
      source: 'github',
      installKind: 'installer',
    });
    useAppStore.getState().bootstrap(minimalPayload({ updateStatus: update }), 'demo');
    const st = useAppStore.getState();
    expect(st.updateStatus).toEqual(update);
    expect(st.bridge?.inventoryItems).toBeNull();
  });

  it('is backwards-safe: missing updateStatus → idle, missing config.update → defaults', () => {
    useAppStore.getState().bootstrap(minimalPayload(), 'demo');
    const st = useAppStore.getState();
    expect(st.updateStatus.state).toBe('idle');
    expect(st.updateStatus.currentVersion).toBe('1.1.0');
    expect(st.updateStatus.canInstall).toBe(false);
    expect(st.config?.update).toEqual({ autoCheck: true, feedUrl: '', repo: 'FreakItOut/GW-Reforged-Tool', installOnQuit: false });
    // existing slices are still hydrated
    expect(st.activeView).toBe('live');
    expect(st.config?.api.mode).toBe('bridge');
  });

  it('merges update config defaults on setConfig (config:changed) without dropping existing values', () => {
    useAppStore.getState().bootstrap(minimalPayload({ updateStatus: status({ state: 'idle' }) }), 'demo');
    const cfg = useAppStore.getState().config!;
    // config:changed from an older/partial payload without `update`
    const { update: _drop, ...withoutUpdate } = cfg;
    void _drop;
    useAppStore.getState().setConfig(withoutUpdate as never);
    expect(useAppStore.getState().config?.update).toEqual({ autoCheck: true, feedUrl: '', repo: 'FreakItOut/GW-Reforged-Tool', installOnQuit: false });
    // config:changed with a real update subtree keeps it
    const next: UpdateConfig = { autoCheck: false, feedUrl: 'https://example.com/latest.json', repo: 'some/repo', installOnQuit: true };
    useAppStore.getState().setConfig({ ...cfg, update: next });
    expect(useAppStore.getState().config?.update).toEqual(next);
  });

  it('setUpdateStatus replaces the slice (backwards-compatible plain semantics for RPC results)', () => {
    useAppStore.getState().bootstrap(minimalPayload(), 'demo');
    const st = () => useAppStore.getState();
    st().setUpdateStatus(status({ state: 'checking' }));
    expect(st().updateStatus.state).toBe('checking');
    st().setUpdateStatus(status({ state: 'downloading', download: { receivedBytes: 10, totalBytes: 100, percent: 10 } }));
    expect(st().updateStatus.download?.percent).toBe(10);
    st().setUpdateStatus(status({ state: 'downloaded', canInstall: true, latestVersion: '1.1.0' }));
    expect(st().updateStatus).toMatchObject({ state: 'downloaded', canInstall: true, latestVersion: '1.1.0' });
  });

  it('normalizes bridge snapshots in bootstrap and snapshots events (inventoryItems)', () => {
    const base = createEmptyBridgeSnapshot({
      state: 'connected',
      baseUrl: 'http://127.0.0.1:5181',
      port: 5181,
      pid: 4321,
      protocol: 1,
      bridgeVersion: '1.0.0',
      gwcaVersion: null,
      capabilities: ['inventory'],
      lastCheckedAt: null,
      error: null,
    });
    // bootstrap snapshot without inventoryItems (older shape)
    const legacy = { ...base, inventoryItems: undefined } as unknown as BridgeSnapshot;
    useAppStore.getState().bootstrap(minimalPayload({ bridge: legacy }), 'demo');
    expect(useAppStore.getState().bridge?.inventoryItems).toBeNull();

    // snapshot event with named items
    const st = () => useAppStore.getState();
    st().setBridgeSnapshot({ ...base, inventoryItems: [{ name: 'Glob of Ectoplasm', quantity: 12 }, { name: '', quantity: 1 }] });
    expect(st().bridge?.inventoryItems).toEqual([
      { name: 'Glob of Ectoplasm', quantity: 12 },
      { name: null, quantity: 1 },
    ]);

    // next snapshot without the field (legacy frame) → null again, no crash
    st().setBridgeSnapshot({ ...base, inventoryItems: undefined } as unknown as BridgeSnapshot);
    expect(st().bridge?.inventoryItems).toBeNull();
    // status-only update keeps the snapshot untouched
    st().setBridgeStatus({ ...base.status, capabilities: ['inventory', 'chat'] });
    expect(st().bridge?.status.capabilities).toContain('chat');
  });
});
