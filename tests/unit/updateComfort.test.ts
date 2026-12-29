import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppConfig, UpdateConfig, UpdateStatus } from '@shared/contracts';
import { resolveTrayUpdateHint } from '@shared/domain/updateHint';
import { createDefaultConfig } from '../../src/main/services/configValidation';
import {
  DEFAULT_UPDATE_CONFIG,
  UpdateService,
  shouldInstallUpdateOnQuit,
  type UpdateFetchFn,
  type UpdateFetchResponse,
  type UpdateSpawnFn,
  type UpdateSpawnOptions,
} from '../../src/main/services/updateService';
import { captureEmit, fakeLogger, makeTempDir, removeTempDir } from './helpers';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, timeoutMs = 2000, label = 'condition'): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await sleep(5);
  }
}

const cleanups: Array<() => void> = [];
const services: UpdateService[] = [];

afterEach(() => {
  for (const s of services.splice(0)) {
    try {
      s.dispose();
    } catch {
      /* ignore */
    }
  }
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
});

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function jsonRes(data: unknown): UpdateFetchResponse {
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    json: async () => data,
  };
}

function binaryRes(data: Buffer): UpdateFetchResponse {
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-length' ? String(data.length) : null) },
    body: null,
    arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer,
  };
}

function fakeChild() {
  const child = new EventEmitter() as EventEmitter & { unref: () => void; kill: () => void };
  child.unref = () => undefined;
  child.kill = () => undefined;
  queueMicrotask(() => child.emit('spawn'));
  return child;
}

function manifest(version: string, asset?: { url: string; sha256: string; sizeBytes: number }) {
  return {
    version,
    notes: 'Notes',
    publishedAt: '2026-12-28T00:00:00.000Z',
    assets: asset ? { installer: asset } : {},
  };
}

function createService(options: {
  config?: Partial<UpdateConfig>;
  runtime?: { isPackaged?: boolean; portableDir?: string | null };
  fetchFn: UpdateFetchFn;
  serviceOptions?: Partial<ConstructorParameters<typeof UpdateService>[0]>;
}) {
  const dir = makeTempDir('gwrt-update-comfort-');
  cleanups.push(() => removeTempDir(dir));
  const config: AppConfig = createDefaultConfig();
  config.update = { ...DEFAULT_UPDATE_CONFIG, ...(options.config ?? {}) };
  const { events, emit } = captureEmit();
  const spawnCalls: Array<{ command: string; args: string[]; options: UpdateSpawnOptions }> = [];
  let quitCount = 0;
  const spawnFn: UpdateSpawnFn = (command, args, spawnOptions) => {
    spawnCalls.push({ command, args, options: spawnOptions });
    return fakeChild();
  };
  const service = new UpdateService({
    getConfig: () => config,
    getAppVersion: () => '1.0.0',
    runtime: {
      isPackaged: false,
      portableDir: null,
      userDataPath: dir,
      platform: 'win32',
      ...(options.runtime ?? {}),
    },
    fetchFn: options.fetchFn,
    spawnFn,
    quitFn: () => {
      quitCount += 1;
    },
    emit,
    logger: fakeLogger(),
    now: () => new Date('2026-12-28T12:00:00.000Z'),
    ...(options.serviceOptions ?? {}),
  });
  services.push(service);
  return {
    service,
    config,
    dir,
    events,
    spawnCalls,
    getQuitCount: () => quitCount,
    statusEvents: (): UpdateStatus[] =>
      events.filter((e) => e.event === 'update:status').map((e) => e.payload as UpdateStatus),
  };
}

describe('tray update hint mapping (resolveTrayUpdateHint)', () => {
  it('shows a localized hint for available and downloaded states with a version', () => {
    expect(resolveTrayUpdateHint('de', { state: 'available', latestVersion: '1.2.0' })).toBe(
      'Update verfügbar: v1.2.0',
    );
    expect(resolveTrayUpdateHint('en', { state: 'available', latestVersion: '1.2.0' })).toBe(
      'Update available: v1.2.0',
    );
    expect(resolveTrayUpdateHint('de', { state: 'downloaded', latestVersion: '1.2.0' })).toBe(
      'Update verfügbar: v1.2.0',
    );
    expect(resolveTrayUpdateHint('en', { state: 'downloaded', latestVersion: 'v2.0.0' })).toBe(
      'Update available: v2.0.0',
    );
  });

  it('returns null for all non-actionable states, missing version or no status', () => {
    const states: UpdateStatus['state'][] = [
      'idle',
      'checking',
      'up_to_date',
      'downloading',
      'installing',
      'error',
      'unsupported',
    ];
    for (const state of states) {
      expect(resolveTrayUpdateHint('de', { state, latestVersion: '1.2.0' }), state).toBeNull();
    }
    expect(resolveTrayUpdateHint('de', { state: 'available', latestVersion: null })).toBeNull();
    expect(resolveTrayUpdateHint('en', { state: 'downloaded', latestVersion: '   ' })).toBeNull();
    expect(resolveTrayUpdateHint('de', null)).toBeNull();
    expect(resolveTrayUpdateHint('de', undefined)).toBeNull();
  });
});

describe('install-on-quit gate (shouldInstallUpdateOnQuit)', () => {
  const asset = {
    kind: 'installer' as const,
    fileName: 'app.exe',
    url: 'https://example.test/app.exe',
    sizeBytes: 10,
    sha256: 'a'.repeat(64),
  };
  const base = {
    installOnQuit: true,
    installKind: 'installer' as const,
    status: {
      state: 'downloaded' as UpdateStatus['state'],
      canInstall: true,
      asset,
      downloadedPath: 'C:\\data\\updates\\app.exe',
    },
  };

  it('is true only for option on + downloaded + installable + verified asset', () => {
    expect(shouldInstallUpdateOnQuit(base)).toBe(true);
    expect(shouldInstallUpdateOnQuit({ ...base, installKind: null })).toBe(true);
  });

  it('is false when the option is off/missing or the state is not downloaded', () => {
    expect(shouldInstallUpdateOnQuit({ ...base, installOnQuit: false })).toBe(false);
    expect(shouldInstallUpdateOnQuit({ ...base, installOnQuit: undefined })).toBe(false);
    for (const state of ['idle', 'checking', 'up_to_date', 'available', 'downloading', 'installing', 'error'] as const) {
      expect(shouldInstallUpdateOnQuit({ ...base, status: { ...base.status, state } }), state).toBe(false);
    }
  });

  it('is false when canInstall is false, the path is missing, the hash is missing/malformed or the kind mismatches', () => {
    expect(shouldInstallUpdateOnQuit({ ...base, status: { ...base.status, canInstall: false } })).toBe(false);
    expect(shouldInstallUpdateOnQuit({ ...base, status: { ...base.status, downloadedPath: null } })).toBe(false);
    expect(shouldInstallUpdateOnQuit({ ...base, status: { ...base.status, downloadedPath: '  ' } })).toBe(false);
    expect(shouldInstallUpdateOnQuit({ ...base, status: { ...base.status, asset: null } })).toBe(false);
    expect(
      shouldInstallUpdateOnQuit({ ...base, status: { ...base.status, asset: { ...asset, sha256: null } } }),
    ).toBe(false);
    expect(
      shouldInstallUpdateOnQuit({ ...base, status: { ...base.status, asset: { ...asset, sha256: 'not-a-hash' } } }),
    ).toBe(false);
    expect(shouldInstallUpdateOnQuit({ ...base, installKind: 'dev' })).toBe(false);
    expect(shouldInstallUpdateOnQuit({ ...base, installKind: 'portable' })).toBe(false);
    expect(shouldInstallUpdateOnQuit({ ...base, status: null })).toBe(false);
  });
});

describe('UpdateService periodic background checks', () => {
  it('re-runs the check every autoCheckIntervalMs while running and stops after dispose', async () => {
    const manifestUrl = 'https://updates.example.test/latest.json';
    let calls = 0;
    const fetchFn: UpdateFetchFn = async (url) => {
      if (url === manifestUrl) {
        calls += 1;
        return jsonRes(manifest('1.0.0'));
      }
      return { ok: false, status: 404, body: null };
    };
    const h = createService({
      config: { feedUrl: manifestUrl, autoCheck: true },
      fetchFn,
      serviceOptions: { minAutoCheckDelayMs: 10, autoCheckIntervalMs: 25 },
    });
    h.service.start();
    await waitFor(() => calls >= 3, 2000, 'three periodic checks');
    expect(h.service.getStatus().state).toBe('up_to_date');
    h.service.dispose();
    const afterDispose = calls;
    await sleep(80);
    expect(calls).toBe(afterDispose);
  });

  it('does not schedule periodic checks when disabled or ineligible (dev without feedUrl)', async () => {
    const manifestUrl = 'https://updates.example.test/latest.json';
    let calls = 0;
    const fetchFn: UpdateFetchFn = async () => {
      calls += 1;
      return jsonRes(manifest('1.0.0'));
    };
    const disabled = createService({
      config: { feedUrl: manifestUrl, autoCheck: false },
      fetchFn,
      serviceOptions: { minAutoCheckDelayMs: 5, autoCheckIntervalMs: 15 },
    });
    disabled.service.start();
    const ineligible = createService({
      config: { feedUrl: '', autoCheck: true },
      fetchFn,
      serviceOptions: { minAutoCheckDelayMs: 5, autoCheckIntervalMs: 15 },
    });
    ineligible.service.start();
    await sleep(70);
    expect(calls).toBe(0);
  });

  it('stops periodic checks when autoCheck is disabled via config change', async () => {
    const manifestUrl = 'https://updates.example.test/latest.json';
    let calls = 0;
    const fetchFn: UpdateFetchFn = async () => {
      calls += 1;
      return jsonRes(manifest('1.0.0'));
    };
    const h = createService({
      config: { feedUrl: manifestUrl, autoCheck: true },
      fetchFn,
      serviceOptions: { minAutoCheckDelayMs: 5, autoCheckIntervalMs: 30 },
    });
    h.service.start();
    await waitFor(() => calls >= 1, 2000, 'first auto check');
    h.config.update.autoCheck = false;
    h.service.onConfigChanged();
    const atDisable = calls;
    await sleep(90);
    expect(calls).toBe(atDisable);
  });
});

describe('UpdateService install-on-quit integration', () => {
  const manifestUrl = 'https://updates.example.test/latest.json';
  const assetUrl = 'https://updates.example.test/app.exe';
  const payload = Buffer.from('verified-update-binary');
  const setup = (options: { installOnQuit?: boolean; corruptAfterDownload?: boolean } = {}) => {
    const fetchFn: UpdateFetchFn = async (url) => {
      if (url === manifestUrl) {
        return jsonRes(
          manifest('1.2.0', { url: assetUrl, sha256: sha256(payload), sizeBytes: payload.length }),
        );
      }
      if (url === assetUrl) return binaryRes(payload);
      return { ok: false, status: 404, body: null };
    };
    const h = createService({
      config: { feedUrl: manifestUrl, autoCheck: false, installOnQuit: options.installOnQuit === true },
      runtime: { isPackaged: true },
      fetchFn,
      serviceOptions: { installerQuitDelayMs: 5 },
    });
    return h;
  };

  it('does nothing when the option is off, even with a verified downloaded update', async () => {
    const h = setup();
    await h.service.check();
    const downloaded = await h.service.download();
    expect(downloaded.state).toBe('downloaded');
    expect(downloaded.canInstall).toBe(true);
    expect(downloaded.installOnQuit).toBe(false);
    expect(h.service.shouldInstallOnQuit()).toBe(false);
    const res = await h.service.installOnQuit();
    expect(res.ok).toBe(false);
    expect(h.spawnCalls).toEqual([]);
    expect(h.getQuitCount()).toBe(0);
    expect(h.service.getStatus().state).toBe('downloaded');
  });

  it('does nothing when the option is on but the update is not downloaded/verified', async () => {
    const h = setup({ installOnQuit: true });
    await h.service.check();
    expect(h.service.getStatus().state).toBe('available');
    expect(h.service.shouldInstallOnQuit()).toBe(false);
    expect((await h.service.installOnQuit()).ok).toBe(false);
    expect(h.spawnCalls).toEqual([]);
    expect(h.getQuitCount()).toBe(0);
  });

  it('runs the validated installer flow on quit when enabled + downloaded + verified', async () => {
    const h = setup({ installOnQuit: true });
    await h.service.check();
    const downloaded = await h.service.download();
    expect(downloaded).toMatchObject({ state: 'downloaded', canInstall: true, installOnQuit: true });
    expect(h.service.shouldInstallOnQuit()).toBe(true);

    const res = await h.service.installOnQuit();
    expect(res).toEqual({ ok: true });
    expect(h.spawnCalls).toHaveLength(1);
    expect(h.spawnCalls[0].command).toBe(downloaded.downloadedPath);
    await waitFor(() => h.getQuitCount() === 1, 1000, 'quit after install-on-quit');
    expect(h.service.getStatus().state).toBe('installing');
    expect(h.service.shouldInstallOnQuit()).toBe(false);
  });

  it('never bypasses SHA-256 verification: a modified downloaded file aborts install-on-quit without quitting', async () => {
    const h = setup({ installOnQuit: true });
    await h.service.check();
    const downloaded = await h.service.download();
    expect(downloaded.downloadedPath).toBeTruthy();
    writeFileSync(downloaded.downloadedPath!, Buffer.from('tampered-update-binary'));
    const res = await h.service.installOnQuit();
    expect(res).toEqual({ ok: false, error: 'checksum_mismatch' });
    expect(h.spawnCalls).toEqual([]);
    await sleep(30);
    expect(h.getQuitCount()).toBe(0);
    expect(h.service.getStatus().state).toBe('error');
  });

  it('mirrors config.update.installOnQuit in status and emits update:status when toggled', async () => {
    const h = setup();
    await h.service.check();
    await h.service.download();
    expect(h.service.getStatus().installOnQuit).toBe(false);
    h.config.update.installOnQuit = true;
    h.service.onConfigChanged();
    expect(h.service.getStatus().installOnQuit).toBe(true);
    expect(h.statusEvents().at(-1)?.installOnQuit).toBe(true);
    expect(h.service.shouldInstallOnQuit()).toBe(true);

    h.config.update.installOnQuit = false;
    h.service.onConfigChanged();
    expect(h.service.shouldInstallOnQuit()).toBe(false);
    expect(h.statusEvents().at(-1)?.installOnQuit).toBe(false);
  });
});

describe('main wiring (source guards)', () => {
  it('index.ts wires install-on-quit into before-quit, tray quit and ipc quit, keeps portable cleanup', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const main = readFileSync(join(__dirname, '..', '..', 'src', 'main', 'index.ts'), 'utf8');
    expect(main).toContain('svc.shouldInstallOnQuit()');
    expect(main).toContain('svc');
    expect(main).toContain('.installOnQuit()');
    expect(main).toContain('tryInstallOnQuit?.()');
    expect(main).toContain('event.preventDefault();');
    expect(main).toContain('if (maybeInstallOnQuit()) return;');
    expect(main).toContain('cleanupPortableShortcutOnce();');
    expect(main).toContain("app.on('will-quit', () => {\n  cleanupPortableShortcutOnce();\n});");
    // Tray hint click focuses the main window and navigates to Settings.
    expect(main).toContain("broadcast('navigate', 'settings');");
    // First-run locale detection uses app.getLocale() + env override through ConfigService.
    expect(main).toContain('resolveFirstRunLocale(systemLocale, process.env)');
    expect(main).toContain('getFirstRunLocale:');
    // Update status is forwarded to the tray refresh.
    expect(main).toContain("(event as string) === 'update:status'");
    expect(main).toContain('windowManager.updateTray(config, game,');
    // HUD options/bounds wired to the window manager and persisted via controller.
    expect(main).toContain('onHudBoundsChanged: (bounds) =>');
    expect(main).toContain('setOptions: (options) => windowManager.setHudOptions(options)');
    expect(main).toContain('controller.syncFromConfig(configService.getConfig())');
  });
});
