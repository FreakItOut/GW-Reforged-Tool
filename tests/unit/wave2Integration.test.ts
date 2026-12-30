import { EventEmitter } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import type { AppConfig, GameInstallInfo, ModsState, TradeState } from '@shared/contracts';
import { createDefaultConfig } from '../../src/main/services/configValidation';
import { StateStore } from '../../src/main/services/stateStore';
import { ConfigService } from '../../src/main/services/configService';
import { NotificationService, type DesktopNotificationRequest } from '../../src/main/services/notificationService';
import { GameLauncher } from '../../src/main/services/gameLauncher';
import { ModsService } from '../../src/main/services/modsService';
import { QuotesService } from '../../src/main/services/quotesService';
import { TradeService, type WebSocketLike } from '../../src/main/services/tradeService';
import { captureEmit, fakeLogger, makeTempDir, removeTempDir } from './helpers';

let root: string;

beforeEach(() => {
  root = makeTempDir('gwrt-int2-');
});

afterEach(() => {
  vi.useRealTimers();
  removeTempDir(root);
});

function pe32(marker: string): Buffer {
  const buf = Buffer.alloc(0x240, 0);
  buf.write('MZ', 0, 'ascii');
  buf.writeUInt32LE(0x80, 0x3c);
  buf.write('PE\0\0', 0x80, 'ascii');
  buf.writeUInt16LE(0x014c, 0x84);
  buf.fill(marker.charCodeAt(0), 0x200);
  return buf;
}

class FakeChild extends EventEmitter {
  pid: number;
  unrefCalled = false;
  constructor(pid: number) {
    super();
    this.pid = pid;
  }
  unref(): void {
    this.unrefCalled = true;
  }
  kill(): boolean {
    return true;
  }
  emitExit(code: number | null): void {
    this.emit('exit', code, null);
  }
}

describe('wave 2 integration – launcher ↔ mods (auto-apply + GWToolbox)', () => {
  it('applies pending mods before spawning Gw.exe, then side-launches GWToolbox after 2.5 s', async () => {
    vi.useFakeTimers();
    const userData = join(root, 'userData');
    const gameDir = join(root, 'game');
    mkdirSync(userData, { recursive: true });
    mkdirSync(gameDir, { recursive: true });
    writeFileSync(join(gameDir, 'Gw.exe'), 'fake-game-exe');
    writeFileSync(join(gameDir, 'd3d9.dll'), 'ORIGINAL-D3D9');

    const stateStore = new StateStore({ userDataPath: userData });
    stateStore.init();
    const config = createDefaultConfig();
    const log = fakeLogger();
    const { events, emit } = captureEmit();

    const install: GameInstallInfo = {
      found: true,
      executablePath: join(gameDir, 'Gw.exe'),
      directory: gameDir,
      source: 'config',
      version: null,
      datSizeBytes: null,
      datModifiedAt: null,
      executableModifiedAt: null,
      warnings: [],
    };
    const detect = {
      getCached: () => install,
      detectInstall: () => install,
      recheck: () => install,
    };

    const spawnCalls: Array<{
      command: string;
      args: string[];
      cwd?: string;
      detached?: boolean;
      env?: NodeJS.ProcessEnv;
    }> = [];
    let nextPid = 7000;
    const children: FakeChild[] = [];
    const spawnFn = ((
      command: string,
      args: readonly string[],
      options: { cwd?: string; detached?: boolean; env?: NodeJS.ProcessEnv },
    ) => {
      spawnCalls.push({ command, args: [...args], cwd: options.cwd, detached: options.detached, env: options.env });
      const child = new FakeChild(nextPid++);
      children.push(child);
      queueMicrotask(() => child.emit('spawn'));
      return child as unknown as ChildProcess;
    }) as unknown as typeof import('node:child_process').spawn;

    const mods: ModsService = new ModsService({
      userDataPath: userData,
      stateStore,
      detect,
      getGameStatus: () => launcher.getStatus(),
      isGameProcessRunning: () => false,
      emit,
      logger: log,
    });
    mods.init();

    // Seed gMod + GWToolbox installs directly on disk (same layout as the real installer).
    const gmodDll = pe32('G');
    mkdirSync(join(userData, 'tools', 'gmod'), { recursive: true });
    writeFileSync(join(userData, 'tools', 'gmod', 'gMod.dll'), gmodDll);
    writeFileSync(join(userData, 'tools', 'gmod', 'version.json'), JSON.stringify({ version: '1.10.4.0', installedAt: 'x', source: 'github' }));
    mkdirSync(join(userData, 'tools', 'gwtoolbox'), { recursive: true });
    writeFileSync(join(userData, 'tools', 'gwtoolbox', 'GWToolbox.exe'), pe32('E'));
    writeFileSync(join(userData, 'tools', 'gwtoolbox', 'GWToolboxdll.dll'), pe32('L'));
    writeFileSync(join(userData, 'tools', 'gwtoolbox', 'version.json'), JSON.stringify({ version: '8.34', installedAt: 'x', source: 'github' }));

    const launcher: GameLauncher = new GameLauncher({
      userDataPath: userData,
      getConfig: () => config,
      stateStore,
      detect,
      getGamePassword: () => null,
      emit,
      logger: log,
      // Mirrors src/main/index.ts wiring.
      onBeforeLaunch: async () => {
        const modsState = mods.getState();
        if (!modsState.needsApply || !modsState.gameDir) return { ok: true };
        return mods.applyLoadout({ forLaunch: true });
      },
      toolbox: () => {
        const modsState = mods.getState();
        const tool = modsState.tools.find((t) => t.id === 'gwtoolbox');
        if (!tool || !tool.installed || !tool.enabled) return null;
        const baseDir = tool.installPath ?? join(userData, 'tools', 'gwtoolbox');
        return { installed: true, enabled: true, exePath: join(baseDir, 'GWToolbox.exe') };
      },
      spawnFn,
      platform: 'win32',
      env: { GW_REFORGED_DISABLE_EXTERNAL: '1' },
      now: () => new Date('2026-12-24T12:00:00.000Z'),
    });

    await mods.action({ modId: 'gmod', action: 'enable' });
    await mods.action({ modId: 'gwtoolbox', action: 'enable' });
    expect(mods.getState().needsApply).toBe(true);
    expect(mods.getState().conflicts.map((c) => c.kind)).toContain('no-mods'); // gmod without TPF (warning only)

    launcher.init();
    const result = await launcher.launch();
    expect(result).toEqual({ ok: true, pid: 7000 });

    // Mods were applied automatically before Gw.exe spawned.
    expect(readFileSync(join(gameDir, 'd3d9.dll')).equals(gmodDll)).toBe(true);
    expect(readFileSync(join(gameDir, 'modlist.txt')).length).toBe(0);
    const modsState = mods.getState() as ModsState;
    expect(modsState.needsApply).toBe(false);
    expect(typeof modsState.appliedAt).toBe('string');
    expect(Number.isFinite(Date.parse(modsState.appliedAt as string))).toBe(true);
    expect(modsState.backups).toHaveLength(1);
    expect(modsState.tools.find((t) => t.id === 'gmod')?.applied).toBe(true);
    expect(modsState.tools.find((t) => t.id === 'gwtoolbox')?.applied).toBe(true);

    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0]).toMatchObject({ command: join(gameDir, 'Gw.exe'), cwd: gameDir });
    expect(spawnCalls[0].env?.REFBRIDGE_NO_HOOKS).toBe('1');

    // GWToolbox side-launch happens 2.5 s after the game started.
    await vi.advanceTimersByTimeAsync(2_499);
    expect(spawnCalls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(spawnCalls).toHaveLength(2);
    expect(spawnCalls[1]).toMatchObject({
      command: join(userData, 'tools', 'gwtoolbox', 'GWToolbox.exe'),
      args: ['/localdll', '/pid', '7000'],
      cwd: join(userData, 'tools', 'gwtoolbox'),
      detached: true,
    });

    // Second launch after exit: nothing pending → no re-apply side effects, still works.
    children[0].emitExit(0);
    const stateEventsBefore = events.filter((e) => e.event === 'mods:state').length;
    const second = await launcher.launch();
    expect(second.ok).toBe(true);
    expect(events.filter((e) => e.event === 'mods:state').length).toBe(stateEventsBefore);
    launcher.stop();
    children[1].emitExit(0);
    launcher.dispose();
    mods.getState();
  });

  it('aborts the launch with mods_apply_failed when the pending loadout cannot be applied', async () => {
    vi.useFakeTimers();
    const userData = join(root, 'userData');
    const gameDir = join(root, 'game');
    mkdirSync(userData, { recursive: true });
    mkdirSync(gameDir, { recursive: true });
    writeFileSync(join(gameDir, 'Gw.exe'), 'exe');
    const stateStore = new StateStore({ userDataPath: userData });
    stateStore.init();
    const config = createDefaultConfig();
    const log = fakeLogger();
    const { emit } = captureEmit();
    const install: GameInstallInfo = {
      found: true,
      executablePath: join(gameDir, 'Gw.exe'),
      directory: gameDir,
      source: 'config',
      version: null,
      datSizeBytes: null,
      datModifiedAt: null,
      executableModifiedAt: null,
      warnings: [],
    };
    const detect = { getCached: () => install, detectInstall: () => install, recheck: () => install };
    const spawnCalls: string[] = [];
    const spawnFn = ((command: string) => {
      spawnCalls.push(command);
      return new FakeChild(8000) as unknown as ChildProcess;
    }) as unknown as typeof import('node:child_process').spawn;

    const mods: ModsService = new ModsService({
      userDataPath: userData,
      stateStore,
      detect,
      getGameStatus: () => launcher.getStatus(),
      isGameProcessRunning: () => false,
      emit,
      logger: log,
    });
    mods.init();
    // State says gmod is enabled, but its files were never installed → apply fails.
    stateStore.update((draft) => {
      draft.mods = { enabled: { gmod: true }, tpfMods: [], appliedAt: null, needsApply: true, appliedHashes: {}, modlistHash: null };
    });

    const launcher: GameLauncher = new GameLauncher({
      userDataPath: userData,
      getConfig: () => config,
      stateStore,
      detect,
      getGamePassword: () => null,
      emit,
      logger: log,
      onBeforeLaunch: async () => {
        const modsState = mods.getState();
        if (!modsState.needsApply || !modsState.gameDir) return { ok: true };
        return mods.applyLoadout({ forLaunch: true });
      },
      spawnFn,
      platform: 'win32',
      env: { GW_REFORGED_DISABLE_EXTERNAL: '1' },
    });
    launcher.init();
    const result = await launcher.launch();
    expect(result.ok).toBe(false);
    expect(result.code).toBe('mods_apply_failed');
    expect(result.error).toMatch(/not installed/);
    expect(spawnCalls).toHaveLength(0);
    expect(launcher.getStatus().state).toBe('stopped');
    expect(mods.getState().needsApply).toBe(true);
    launcher.dispose();
  });
});

describe('wave 2 integration – trade alerts → notification center + desktop + quotes', () => {
  it('creates notification-center entries, respects quiet hours for desktop toasts, and exposes live quotes', async () => {
    const userData = join(root, 'userData');
    mkdirSync(userData, { recursive: true });
    let nowMs = Date.parse('2026-12-24T12:00:00.000Z');
    const now = (): Date => new Date(nowMs);
    const log = fakeLogger();
    const { events, emit } = captureEmit();

    const configService = new ConfigService({
      userDataPath: userData,
      logger: log,
      emit,
      getHasWebhook: () => true,
    });
    configService.init();
    configService.update({
      discord: { enabled: true },
      trade: {
        alerts: [
          {
            id: 'alert-ecto',
            name: 'Ecto deal',
            enabled: true,
            channels: [],
            direction: 'any',
            mode: 'contains',
            pattern: 'ecto',
            caseSensitive: false,
            actions: { desktop: true, sound: true, discord: true },
            createdAt: '2026-12-24T00:00:00.000Z',
          },
        ],
      },
    });

    const desktopShown: DesktopNotificationRequest[] = [];
    const notifications = new NotificationService({
      userDataPath: userData,
      logger: log,
      emit,
      getConfig: () => configService.getConfig(),
      desktop: { show: (req) => desktopShown.push(req) },
      focusMain: () => undefined,
      now,
    });
    notifications.init();

    let quotesRefreshCount = 0;
    const quotes = new QuotesService({
      userDataPath: userData,
      getConfig: () => configService.getConfig(),
      emit,
      logger: log,
      now,
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            buy: { '08038225300423': { t: 1798121868, p: 4000, m: '08038225300423' } },
            sell: { '08038225300423': { t: 1798121868, p: 5000, m: '08038225300423' } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as unknown as typeof fetch,
    });
    quotes.init();

    const webhookPosts: Array<{ url: string; body: string }> = [];
    class FakeWs implements WebSocketLike {
      onopen: ((e: unknown) => void) | null = null;
      onmessage: ((e: { data: unknown }) => void) | null = null;
      onclose: ((e: unknown) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      close(): void {
        /* noop */
      }
    }
    const trade = new TradeService({
      userDataPath: userData,
      getConfig: () => configService.getConfig(),
      getQuotes: () => quotes.getSnapshot(),
      refreshQuotesFn: async () => {
        quotesRefreshCount += 1;
        return quotes.refresh();
      },
      getDiscordWebhook: () => 'https://discord.com/api/webhooks/1/test-token',
      notificationService: notifications,
      emit,
      logger: log,
      now,
      discordMinIntervalMs: 0,
      webSocketFactory: () => new FakeWs(),
      fetchFn: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (init?.method === 'POST') {
          webhookPosts.push({ url, body: String(init.body ?? '') });
          return new Response(null, { status: 204 });
        }
        if (url === 'https://kamadan.gwtoolbox.com/m') return new Response('[]', { status: 200 });
        return new Response('[]', { status: 200 });
      }) as unknown as typeof fetch,
    });
    trade.init();

    // Quotes refresh via the trade port → state carries the live snapshot.
    const snapshot = await trade.refreshQuotes();
    expect(quotesRefreshCount).toBe(1);
    expect(snapshot.source).toBe('live');
    const tradeState = trade.getState() as TradeState;
    expect(tradeState.quotes.source).toBe('live');
    expect(tradeState.quotes.entries[0]).toMatchObject({ key: '08038225300423', name: 'Rune of Attunement', group: 'rune', buy: 4000, sell: 5000 });
    expect(tradeState.quotes.updatedAt).toBe(new Date(1798121868 * 1000).toISOString());

    // Live alert during the day → center entry + desktop toast + Discord post.
    await trade.ingest('kamadan', { t: 1_798_121_900_000, s: 'Seller', m: 'WTS 5 ectos 5k' }, { live: true });
    await trade.whenIdle();
    let center = notifications.list();
    expect(center).toHaveLength(1);
    expect(center[0]).toMatchObject({ kind: 'trade', title: 'Ecto deal · Kamadan', body: 'Seller: WTS 5 ectos 5k', view: 'trade', read: false });
    expect(desktopShown).toHaveLength(1);
    expect(desktopShown[0]).toMatchObject({ title: 'Ecto deal · Kamadan', body: 'Seller: WTS 5 ectos 5k' });
    expect(webhookPosts).toHaveLength(1);
    expect(webhookPosts[0].url).toBe('https://discord.com/api/webhooks/1/test-token');
    expect(JSON.parse(webhookPosts[0].body).embeds[0]).toMatchObject({ title: 'Trade alert: Ecto deal', description: 'WTS 5 ectos 5k' });
    expect(events.filter((e) => e.event === 'trade:alert')).toHaveLength(1);
    expect(trade.getState().alertHits).toHaveLength(1);

    // Quiet hours: center entry is still created, desktop toast is suppressed, Discord still posts.
    configService.update({ notifications: { quietHoursEnabled: true, quietFrom: '22:00', quietTo: '08:00' } });
    nowMs = Date.parse('2026-12-24T23:00:00.000Z');
    await trade.ingest('ascalon', { t: nowMs, s: 'NightOwl', m: 'WTB ectos' }, { live: true });
    await trade.whenIdle();
    center = notifications.list();
    expect(center).toHaveLength(2);
    expect(center[0]).toMatchObject({ kind: 'trade', title: 'Ecto deal · Ascalon' });
    expect(desktopShown).toHaveLength(1); // suppressed by quiet hours
    expect(webhookPosts).toHaveLength(2);

    // History backfill never creates notifications or webhook posts.
    await trade.ingest('kamadan', { t: nowMs + 1000, s: 'Old', m: 'WTS ectos old' }, { live: false });
    await trade.whenIdle();
    expect(notifications.list()).toHaveLength(2);
    expect(webhookPosts).toHaveLength(2);

    trade.dispose();
    quotes.dispose();
  });
});
