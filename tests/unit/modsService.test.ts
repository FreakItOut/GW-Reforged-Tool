import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { c as tarCreate } from 'tar';
import type { GameInstallInfo, GameState, ModId, ModProgress, ModsState } from '@shared/contracts';
import { StateStore } from '../../src/main/services/stateStore';
import {
  ModsService,
  TOOL_DEFINITIONS,
  inspectPeHeader,
  normalizeGameDirPath,
  normalizeVersion,
  validatePe32File,
  type ManagedTarget,
  type ModsInstallProvider,
} from '../../src/main/services/modsService';
import { captureEmit, fakeLogger, makeTempDir, removeTempDir } from './helpers';

const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

/** Minimal valid PE32 (x86) image header. */
function pe32(extra = 0, marker = 'x'): Buffer {
  const buf = Buffer.alloc(0x200 + extra, 0);
  buf.write('MZ', 0, 'ascii');
  buf.writeUInt32LE(0x80, 0x3c);
  buf.write('PE\0\0', 0x80, 'ascii');
  buf.writeUInt16LE(0x014c, 0x84);
  if (extra > 0) buf.fill(marker.charCodeAt(0), 0x200);
  return buf;
}

function pe64(): Buffer {
  const buf = Buffer.alloc(0x200, 0);
  buf.write('MZ', 0, 'ascii');
  buf.writeUInt32LE(0x80, 0x3c);
  buf.write('PE\0\0', 0x80, 'ascii');
  buf.writeUInt16LE(0x8664, 0x84);
  return buf;
}

let root: string;

beforeEach(() => {
  root = makeTempDir('gwrt-mods-');
});

afterEach(() => {
  vi.useRealTimers();
  removeTempDir(root);
});

interface ReleaseSpec {
  tag: string;
  assets: Record<string, Buffer>;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function createGitHubMock(releases: Record<string, ReleaseSpec>, options: { failRepos?: Set<string> } = {}) {
  const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
  const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, method: init?.method ?? 'GET', headers });
    const repoMatch = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases\/(?:tags\/([^/?]+)|(latest))$/.exec(url);
    if (repoMatch) {
      const repo = repoMatch[1];
      const requestedTag = repoMatch[2] ? decodeURIComponent(repoMatch[2]) : null;
      if (options.failRepos?.has(repo) || !releases[repo]) return jsonResponse({ message: 'Not Found' }, 404);
      const spec = releases[repo];
      if (requestedTag !== null && spec.tag !== requestedTag) return jsonResponse({ message: 'Not Found' }, 404);
      return jsonResponse({
        tag_name: spec.tag,
        assets: Object.entries(spec.assets).map(([name, buf]) => ({
          name,
          browser_download_url: `https://downloads.test/${repo}/${name}`,
          size: buf.length,
        })),
      });
    }
    const downloadMatch = /^https:\/\/downloads\.test\/([^/]+\/[^/]+)\/(.+)$/.exec(url);
    if (downloadMatch) {
      const spec = releases[downloadMatch[1]];
      const buf = spec?.assets[decodeURIComponent(downloadMatch[2])];
      if (!buf) return new Response('not found', { status: 404 });
      return new Response(new Uint8Array(buf), { status: 200, headers: { 'Content-Length': String(buf.length) } });
    }
    return new Response('unexpected url', { status: 500 });
  };
  return { fetchFn: fetchFn as unknown as typeof fetch, calls };
}

const GMOD_DLL = pe32(64, 'G');
const DXVK_DLL = pe32(80, 'D');
const TOOLBOX_EXE = pe32(16, 'E');
const TOOLBOX_DLL = pe32(32, 'L');

async function dxvkArchive(tag = 'v3.2.1', dll: Buffer = DXVK_DLL, includeX64 = true): Promise<Buffer> {
  const src = join(root, `dxvk-src-${tag}-${Math.random().toString(36).slice(2)}`);
  const inner = join(src, `dxvk-${tag.replace(/^v/, '')}`, 'x32');
  mkdirSync(inner, { recursive: true });
  writeFileSync(join(inner, 'd3d9.dll'), dll);
  if (includeX64) {
    const x64 = join(src, `dxvk-${tag.replace(/^v/, '')}`, 'x64');
    mkdirSync(x64, { recursive: true });
    writeFileSync(join(x64, 'd3d9.dll'), pe64());
    writeFileSync(join(x64, 'other.txt'), 'other');
  }
  const archive = join(root, `dxvk-${tag}.tar.gz`);
  await tarCreate({ gzip: true, cwd: src, file: archive }, [`dxvk-${tag.replace(/^v/, '')}`]);
  return readFileSync(archive);
}

function createHarness(options: {
  gameDir?: string | null;
  fetchFn?: typeof fetch;
  pickTpfFiles?: () => Promise<string[]>;
  beforeArchiveCopy?: (target: ManagedTarget, archiveDir: string) => void;
  verifyGWToolbox?: (filePath: string) => {
    sha256: string | null;
    peValid: boolean;
    peError: string | null;
    signatureStatus: 'valid' | 'unsigned' | 'invalid' | 'unknown';
    signerSubject: string | null;
  };
} = {}) {
  const userData = join(root, 'userData');
  mkdirSync(userData, { recursive: true });
  let gameDir: string | null = options.gameDir === undefined ? join(root, 'game') : options.gameDir;
  if (gameDir && !existsSync(gameDir)) mkdirSync(gameDir, { recursive: true });
  const toolsDir = join(userData, 'tools');
  mkdirSync(toolsDir, { recursive: true });

  const log = fakeLogger();
  const { events, emit } = captureEmit();
  const stateStore = new StateStore({ userDataPath: userData, logger: log });
  stateStore.init();

  const installInfo = (): GameInstallInfo => ({
    found: gameDir !== null,
    executablePath: gameDir ? join(gameDir, 'Gw.exe') : null,
    directory: gameDir,
    source: gameDir ? 'config' : 'none',
    version: null,
    datSizeBytes: null,
    datModifiedAt: null,
    executableModifiedAt: null,
    warnings: [],
  });
  const detect: ModsInstallProvider = {
    getCached: () => installInfo(),
    detectInstall: () => installInfo(),
  };
  let gameState: GameState = 'stopped';
  let processRunning: boolean | null = false;
  let probeThrows = false;
  let nowMs = Date.parse('2026-12-24T12:00:00.000Z');
  let idCounter = 0;
  let failTarget: ManagedTarget | null = null;
  let beforeTargetHook: ((target: ManagedTarget) => void) | null = null;
  let beforeArchiveHook: ((target: ManagedTarget, archiveDir: string) => void) | null = options.beforeArchiveCopy ?? null;
  const openPathCalls: string[] = [];
  const pickTpfFiles = options.pickTpfFiles ?? (async () => []);
  const realStateUpdate = stateStore.update.bind(stateStore);

  const service = new ModsService({
    userDataPath: userData,
    stateStore,
    detect,
    getGameStatus: () => ({
      state: gameState,
      pid: null,
      executablePath: null,
      startedAt: null,
      external: false,
      characterName: null,
      autoRestarts: 0,
    }),
    isGameProcessRunning: () => {
      if (probeThrows) throw new Error('process probe exploded');
      return processRunning;
    },
    emit,
    logger: log,
    fetchFn: options.fetchFn,
    pickTpfFiles: async () => pickTpfFiles(),
    openPath: async (dir) => {
      openPathCalls.push(dir);
      return '';
    },
    now: () => new Date(nowMs),
    newId: () => `id-${++idCounter}`,
    beforeTargetReplace: (target) => {
      beforeTargetHook?.(target);
      if (failTarget === target) throw new Error('simulated failure');
    },
    beforeArchiveCopy: (target, archiveDir) => {
      beforeArchiveHook?.(target, archiveDir);
    },
    verifyGWToolbox: options.verifyGWToolbox,
  });
  service.init();

  return {
    service,
    userData,
    stateStore,
    log,
    events,
    openPathCalls,
    get gameDir() {
      return gameDir;
    },
    setGameDir: (dir: string | null) => {
      gameDir = dir;
      if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true });
    },
    setGameState: (state: GameState) => {
      gameState = state;
    },
    setProcessRunning: (running: boolean | null) => {
      processRunning = running;
    },
    setProbeThrows: (value: boolean) => {
      probeThrows = value;
    },
    /**
     * Simulate a state.json persist failure: the predicate inspects the resulting draft before
     * StateStore.update would commit it; returning true makes that update throw.
     */
    setPersistFailure(predicate: ((draft: { mods?: Record<string, unknown> }) => boolean) | null) {
      if (predicate === null) {
        stateStore.update = realStateUpdate;
        return;
      }
      stateStore.update = ((mutator: Parameters<typeof realStateUpdate>[0]) => {
        const probeDraft = stateStore.get();
        mutator(probeDraft);
        if (predicate(probeDraft as { mods?: Record<string, unknown> })) {
          throw new Error('simulated disk full');
        }
        return realStateUpdate(mutator);
      }) as typeof stateStore.update;
    },
    setFailTarget: (target: ManagedTarget | null) => {
      failTarget = target;
    },
    setBeforeTargetHook: (hook: ((target: ManagedTarget) => void) | null) => {
      beforeTargetHook = hook;
    },
    setBeforeArchiveCopy: (hook: ((target: ManagedTarget, archiveDir: string) => void) | null) => {
      beforeArchiveHook = hook;
    },
    advanceClock: (ms: number) => {
      nowMs += ms;
    },
    seedTool(id: ModId, files: Record<string, Buffer | string>, version: Record<string, unknown> | null = { version: '1.0.0', installedAt: '2026-01-01T00:00:00.000Z', source: 'test' }) {
      const dir = join(toolsDir, id);
      mkdirSync(dir, { recursive: true });
      for (const [rel, content] of Object.entries(files)) {
        const dest = join(dir, rel);
        mkdirSync(join(dest, '..'), { recursive: true });
        writeFileSync(dest, content);
      }
      if (version) writeFileSync(join(dir, 'version.json'), JSON.stringify(version), 'utf8');
    },
    setPersistedMods(mods: unknown) {
      stateStore.update((draft) => {
        draft.mods = mods as Record<string, unknown>;
      });
    },
    readModsState(): Record<string, unknown> {
      return (stateStore.get().mods ?? {}) as Record<string, unknown>;
    },
    modsStateEvents(): ModsState[] {
      return events.filter((e) => e.event === 'mods:state').map((e) => e.payload as ModsState);
    },
    progressEvents(): ModProgress[] {
      return events.filter((e) => e.event === 'mods:progress').map((e) => e.payload as ModProgress);
    },
    tool(id: ModId): ModsState['tools'][number] {
      return service.getState().tools.find((t) => t.id === id)!;
    },
  };
}

type Harness = ReturnType<typeof createHarness>;

describe('modsService â€“ pure helpers', () => {
  it('normalizes tool versions (v prefix, _Release suffix)', () => {
    expect(normalizeVersion('v1.10.4.0')).toBe('1.10.4.0');
    expect(normalizeVersion('8.34_Release')).toBe('8.34');
    expect(normalizeVersion('V3.2.1_Release')).toBe('3.2.1');
    expect(normalizeVersion('  v2.0 ')).toBe('2.0');
    expect(normalizeVersion(null)).toBe('');
  });

  it('validates PE32 headers and rejects x64 / invalid files', () => {
    expect(validatePe32File(join(root, 'missing.dll'))).toEqual({ ok: false, error: 'File not found' });

    const validPath = join(root, 'valid32.dll');
    writeFileSync(validPath, pe32(16));
    expect(validatePe32File(validPath)).toEqual({ ok: true });

    const invalid64 = join(root, 'valid64.dll');
    writeFileSync(invalid64, pe64());
    expect(validatePe32File(invalid64)).toMatchObject({ ok: false });
    expect(validatePe32File(invalid64).ok === false && validatePe32File(invalid64)).toMatchObject({ error: expect.stringMatching(/64-bit/) });

    const notPe = join(root, 'text.dll');
    writeFileSync(notPe, Buffer.alloc(0x100, 0x41)); // 256 bytes of 'A', no MZ header
    const notPeResult = validatePe32File(notPe);
    expect(notPeResult.ok).toBe(false);
    if (!notPeResult.ok) expect(notPeResult.error).toMatch(/MZ header/);

    const tiny = join(root, 'tiny.dll');
    writeFileSync(tiny, 'MZ');
    const tinyResult = validatePe32File(tiny);
    expect(tinyResult.ok).toBe(false);
    if (!tinyResult.ok) expect(tinyResult.error).toMatch(/too small/);

    const badOffset = Buffer.alloc(0x200, 0);
    badOffset.write('MZ', 0, 'ascii');
    badOffset.writeUInt32LE(0x5000, 0x3c);
    const badOffsetPath = join(root, 'badoffset.dll');
    writeFileSync(badOffsetPath, badOffset);
    const offResult = validatePe32File(badOffsetPath);
    expect(offResult.ok).toBe(false);
    if (!offResult.ok) expect(offResult.error).toMatch(/offset/);

    const badSig = pe32();
    badSig.write('XX', 0x80, 'ascii');
    const badSigPath = join(root, 'badsig.dll');
    writeFileSync(badSigPath, badSig);
    const sigResult = validatePe32File(badSigPath);
    expect(sigResult.ok).toBe(false);
    if (!sigResult.ok) expect(sigResult.error).toMatch(/PE signature/);

    const otherMachine = pe32();
    otherMachine.writeUInt16LE(0x1234, 0x84);
    const otherPath = join(root, 'other.dll');
    writeFileSync(otherPath, otherMachine);
    const machineResult = validatePe32File(otherPath);
    expect(machineResult.ok).toBe(false);
    if (!machineResult.ok) expect(machineResult.error).toMatch(/machine type/);
  });

  it('inspectPeHeader can read the PE header via the readAt callback', () => {
    const full = pe32(0);
    const dosOnly = full.subarray(0, 0x40);
    // Header not inside the first 64 bytes â†’ readAt is used.
    expect(inspectPeHeader(dosOnly, full.length)).toMatchObject({ ok: false });
    expect(inspectPeHeader(dosOnly, full.length, (offset, length) => full.subarray(offset, offset + length))).toEqual({ ok: true });
    // Out-of-bounds e_lfanew
    expect(inspectPeHeader(dosOnly, 0x90, () => null).ok).toBe(false);
  });
});

describe('modsService â€“ registry & initial state', () => {
  it('exposes the five tools in the documented order and shape', () => {
    const h = createHarness();
    const state = h.service.getState();
    expect(state.tools.map((t) => t.id)).toEqual(['gwtoolbox', 'gmod', 'dxvk', 'reshade', 'dsoal']);
    expect(state.needsApply).toBe(false);
    expect(state.appliedAt).toBeNull();
    expect(state.backups).toEqual([]);
    expect(state.conflicts).toEqual([]);
    expect(state.tpfMods).toEqual([]);
    expect(state.gameDir).toBe(join(root, 'game'));

    const byId = Object.fromEntries(state.tools.map((t) => [t.id, t]));
    expect(byId.gwtoolbox).toMatchObject({ name: 'GWToolbox++', installMode: 'auto', kind: 'loader', proxyTarget: null, installed: false, enabled: false, applied: false, error: null, latestVersion: null, updateAvailable: false, installPath: null });
    expect(byId.gmod).toMatchObject({ installMode: 'auto', kind: 'proxy', proxyTarget: 'd3d9.dll' });
    expect(byId.dxvk).toMatchObject({ installMode: 'auto', kind: 'proxy', proxyTarget: 'd3d9.dll' });
    expect(byId.reshade).toMatchObject({ installMode: 'manual', kind: 'proxy', proxyTarget: 'd3d9.dll', sourceUrl: 'https://reshade.me' });
    expect(byId.dsoal).toMatchObject({ installMode: 'manual', kind: 'proxy', proxyTarget: 'dsound.dll' });
    expect(TOOL_DEFINITIONS.gwtoolbox.repo).toBe('gwdevhub/GWToolboxpp');
    expect(TOOL_DEFINITIONS.gmod.repo).toBe('gwdevhub/gMod');
    expect(TOOL_DEFINITIONS.dxvk.repo).toBe('doitsujin/dxvk');
  });
});

describe('modsService â€“ manual import', () => {
  it('rejects manual import for auto tools and invalid payloads', async () => {
    const h = createHarness();
    expect(await h.service.installFromFile({ modId: 'gmod', filePath: 'x.dll' })).toMatchObject({ ok: false, error: expect.stringMatching(/ReShade and DSOAL/) });
    expect(await h.service.installFromFile({ modId: 'bogus', filePath: 'x.dll' })).toMatchObject({ ok: false });
    expect(await h.service.installFromFile(null)).toMatchObject({ ok: false });
    expect(await h.service.installFromFile({ modId: 'reshade', filePath: join(root, 'missing.dll') })).toMatchObject({ ok: false, error: expect.stringMatching(/does not exist/) });

    const textFile = join(root, 'notdll.txt');
    writeFileSync(textFile, 'x');
    expect(await h.service.installFromFile({ modId: 'reshade', filePath: textFile })).toMatchObject({ ok: false, error: expect.stringMatching(/\.dll/) });

    const x64 = join(root, 'reshade64.dll');
    writeFileSync(x64, pe64());
    const res64 = await h.service.installFromFile({ modId: 'reshade', filePath: x64 });
    expect(res64.ok).toBe(false);
    expect(res64.error).toMatch(/64-bit/);
    expect(h.tool('reshade').error).toMatch(/64-bit/);
    expect(h.tool('reshade').installed).toBe(false);
  });

  it('imports a valid 32-bit DLL to the canonical path and writes version.json', async () => {
    const h = createHarness();
    const source = join(root, 'My ReShade Build.dll');
    writeFileSync(source, pe32(100, 'R'));
    const result = await h.service.installFromFile({ modId: 'reshade', filePath: source });
    expect(result).toEqual({ ok: true });
    const dest = join(h.userData, 'tools', 'reshade', 'ReShade32.dll');
    expect(readFileSync(dest).equals(readFileSync(source))).toBe(true);
    const version = JSON.parse(readFileSync(join(h.userData, 'tools', 'reshade', 'version.json'), 'utf8')) as Record<string, unknown>;
    expect(version).toMatchObject({ version: 'manual', source: 'import', importedFrom: 'My ReShade Build.dll' });
    const tool = h.tool('reshade');
    expect(tool).toMatchObject({ installed: true, version: 'manual', installPath: join(h.userData, 'tools', 'reshade'), error: null });
    expect(h.modsStateEvents()).toHaveLength(1);

    // DSOAL import
    const dsound = join(root, 'dsound.dll');
    writeFileSync(dsound, pe32(20, 'S'));
    expect(await h.service.installFromFile({ modId: 'dsoal', filePath: dsound })).toEqual({ ok: true });
    expect(existsSync(join(h.userData, 'tools', 'dsoal', 'dsound.dll'))).toBe(true);
  });

  it('marks needsApply when importing while the manual tool is enabled', async () => {
    const h = createHarness();
    const source = join(root, 'reshade.dll');
    writeFileSync(source, pe32(10));
    await h.service.installFromFile({ modId: 'reshade', filePath: source });
    expect(await h.service.action({ modId: 'reshade', action: 'enable' })).toEqual({ ok: true });
    expect(h.service.getState().needsApply).toBe(true);
    await h.service.applyLoadout();
    expect(h.service.getState().needsApply).toBe(false);
    writeFileSync(source, pe32(40, 'N'));
    expect(await h.service.installFromFile({ modId: 'reshade', filePath: source })).toEqual({ ok: true });
    expect(h.service.getState().needsApply).toBe(true);
    expect(h.tool('reshade').applied).toBe(false); // payload changed, game dir still has the old one
  });
});

describe('modsService â€“ staging actions', () => {
  it('enable requires installation and auto-disables the other d3d9 proxies', async () => {
    const h = createHarness();
    expect(await h.service.action({ modId: 'gmod', action: 'enable' })).toMatchObject({ ok: false, error: expect.stringMatching(/not installed/) });
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    h.seedTool('dxvk', { 'x32/d3d9.dll': DXVK_DLL });
    h.seedTool('reshade', { 'ReShade32.dll': pe32(5, 'R') });
    h.seedTool('dsoal', { 'dsound.dll': pe32(6, 'S') });
    h.seedTool('gwtoolbox', { 'GWToolbox.exe': TOOLBOX_EXE, 'GWToolboxdll.dll': TOOLBOX_DLL });

    expect(await h.service.action({ modId: 'gmod', action: 'enable' })).toEqual({ ok: true });
    let state = h.service.getState();
    expect(state.tools.filter((t) => t.enabled).map((t) => t.id)).toEqual(['gmod']);
    expect(state.needsApply).toBe(true);

    expect(await h.service.action({ modId: 'dxvk', action: 'enable' })).toEqual({ ok: true });
    state = h.service.getState();
    expect(state.tools.filter((t) => t.enabled).map((t) => t.id)).toEqual(['dxvk']);

    expect(await h.service.action({ modId: 'reshade', action: 'enable' })).toEqual({ ok: true });
    state = h.service.getState();
    expect(state.tools.filter((t) => t.enabled).map((t) => t.id)).toEqual(['reshade']);

    expect(await h.service.action({ modId: 'dsoal', action: 'enable' })).toEqual({ ok: true });
    expect(await h.service.action({ modId: 'gwtoolbox', action: 'enable' })).toEqual({ ok: true });
    state = h.service.getState();
    expect(state.tools.filter((t) => t.enabled).map((t) => t.id)).toEqual(['gwtoolbox', 'reshade', 'dsoal']);

    expect(await h.service.action({ modId: 'reshade', action: 'disable' })).toEqual({ ok: true });
    state = h.service.getState();
    expect(state.tools.filter((t) => t.enabled).map((t) => t.id)).toEqual(['gwtoolbox', 'dsoal']);

    // Invalid payloads
    expect(await h.service.action(null)).toMatchObject({ ok: false });
    expect(await h.service.action({ modId: 'nope', action: 'enable' })).toMatchObject({ ok: false });
    expect(await h.service.action({ modId: 'gmod', action: 'boom' })).toMatchObject({ ok: false });
  });

  it('uninstall removes the tool dir and disables an enabled tool (needsApply)', async () => {
    const h = createHarness();
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    await h.service.applyLoadout();
    h.events.length = 0;

    expect(await h.service.action({ modId: 'gmod', action: 'uninstall' })).toEqual({ ok: true });
    expect(existsSync(join(h.userData, 'tools', 'gmod'))).toBe(false);
    const state = h.service.getState();
    expect(state.tools.find((t) => t.id === 'gmod')).toMatchObject({ installed: false, enabled: false, applied: false });
    expect(state.needsApply).toBe(true);
    expect(h.modsStateEvents()).toHaveLength(1);
    // Game dir still has the old proxy until the next apply.
    expect(readFileSync(join(h.gameDir as string, 'd3d9.dll')).equals(GMOD_DLL)).toBe(true);

    expect(await h.service.action({ modId: 'gmod', action: 'uninstall' })).toEqual({ ok: true });
  });

  it('openFolder ensures the directory and opens it', async () => {
    const h = createHarness();
    const result = await h.service.action({ modId: 'gmod', action: 'openFolder' });
    expect(result).toEqual({ ok: true });
    expect(h.openPathCalls).toEqual([join(h.userData, 'tools', 'gmod')]);
    expect(existsSync(join(h.userData, 'tools', 'gmod'))).toBe(true);
  });
});

describe('modsService â€“ apply loadout (basic + originals)', () => {
  it('applies gMod: writes d3d9.dll + modlist.txt, sets applied/needsApply, preserves original', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    const originalProxy = Buffer.from('ORIGINAL-D3D9-CONTENT');
    writeFileSync(join(game, 'd3d9.dll'), originalProxy);
    writeFileSync(join(game, 'Gw.exe'), 'exe-bytes');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });

    // TPF entry (stored under mods/tpf, as produced by the real import path)
    const tpfDir = join(h.userData, 'mods', 'tpf');
    mkdirSync(tpfDir, { recursive: true });
    const tpfFile = join(tpfDir, 'texture-one.tpf');
    writeFileSync(tpfFile, 'tpf-content-1');
    const persisted = h.readModsState();
    h.setPersistedMods({
      ...persisted,
      tpfMods: [
        { id: 't1', name: 'Texture One', fileName: 'texture-one.tpf', filePath: tpfFile, sizeBytes: 13, sha256: 'abc', enabled: true, tags: [], importedAt: '2026-01-01T00:00:00.000Z' },
      ],
    });

    // Snapshot state before apply
    expect(h.service.getState().conflicts.map((c) => c.kind)).toEqual([]);
    const result = await h.service.applyLoadout();
    expect(result).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(GMOD_DLL)).toBe(true);
    const modlist = readFileSync(join(game, 'modlist.txt'));
    expect(modlist.toString('utf8')).toBe(`${tpfFile}\n`);
    expect(modlist[0] === 0xef).toBe(false); // no BOM
    expect(readFileSync(join(game, 'Gw.exe'), 'utf8')).toBe('exe-bytes'); // untouched

    const state = h.service.getState();
    expect(state.needsApply).toBe(false);
    expect(state.appliedAt).toBe('2026-12-24T12:00:00.000Z');
    expect(state.tools.find((t) => t.id === 'gmod')).toMatchObject({ enabled: true, applied: true });
    expect(state.backups).toHaveLength(1);
    expect(state.backups[0]).toMatchObject({
      id: '20261224-120000-000',
      createdAt: '2026-12-24T12:00:00.000Z',
      description: 'Loadout 2026-12-24 12:00',
      files: ['d3d9.dll'],
    });
    expect(existsSync(join(h.userData, 'backups', 'mods', '20261224-120000-000', 'manifest.json'))).toBe(true);

    // Originals stored
    const originals = JSON.parse(readFileSync(join(h.userData, 'mods', 'originals', 'originals.json'), 'utf8')) as { targets: Record<string, unknown> };
    expect(originals.targets['d3d9.dll']).toMatchObject({ existed: true, hash: sha256(originalProxy), backupFile: 'original' });
    expect(originals.targets['modlist.txt']).toEqual({ existed: false });
    expect(readFileSync(join(h.userData, 'mods', 'originals', 'd3d9.dll.orig')).equals(originalProxy)).toBe(true);

    // Persisted applied metadata
    const persistedState = h.readModsState();
    expect(persistedState.needsApply).toBe(false);
    expect((persistedState.appliedHashes as Record<string, string>)['d3d9.dll']).toBe(sha256(GMOD_DLL));
    expect((persistedState.appliedHashes as Record<string, string>)['modlist.txt']).toBe(sha256(`${tpfFile}\n`));

    // Disable gMod â†’ apply restores original d3d9.dll and removes modlist.txt
    await h.service.action({ modId: 'gmod', action: 'disable' });
    expect(h.service.getState().needsApply).toBe(true);
    expect(h.service.getState().tools.find((t) => t.id === 'gmod')?.applied).toBe(false);
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(originalProxy)).toBe(true);
    expect(existsSync(join(game, 'modlist.txt'))).toBe(false);
    const after = h.service.getState();
    expect(after.tools.find((t) => t.id === 'gmod')?.applied).toBe(false);
    expect(after.appliedAt).toBe('2026-12-24T12:00:00.000Z');
  });

  it('deletes previously applied files when no original existed', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(GMOD_DLL)).toBe(true);
    expect(readFileSync(join(game, 'modlist.txt')).length).toBe(0);
    const conflictKinds = h.service.getState().conflicts.map((c) => c.kind);
    expect(conflictKinds).toContain('no-mods');

    await h.service.action({ modId: 'gmod', action: 'disable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(existsSync(join(game, 'd3d9.dll'))).toBe(false);
    expect(existsSync(join(game, 'modlist.txt'))).toBe(false);
  });

  it('supports DXVK, ReShade and DSOAL payloads and reports multiple applied proxies correctly', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    h.seedTool('dxvk', { 'x32/d3d9.dll': DXVK_DLL });
    h.seedTool('dsoal', { 'dsound.dll': pe32(7, 'S') });
    await h.service.action({ modId: 'dxvk', action: 'enable' });
    await h.service.action({ modId: 'dsoal', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(DXVK_DLL)).toBe(true);
    expect(readFileSync(join(game, 'dsound.dll')).length).toBeGreaterThan(0);
    let state = h.service.getState();
    expect(state.tools.find((t) => t.id === 'dxvk')?.applied).toBe(true);
    expect(state.tools.find((t) => t.id === 'dsoal')?.applied).toBe(true);

    // Swap to ReShade: d3d9.dll changes, DXVK no longer applied
    h.seedTool('reshade', { 'ReShade32.dll': pe32(9, 'R') });
    await h.service.action({ modId: 'reshade', action: 'enable' });
    expect(h.service.getState().tools.find((t) => t.id === 'dxvk')?.enabled).toBe(false);
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    state = h.service.getState();
    expect(state.tools.find((t) => t.id === 'reshade')?.applied).toBe(true);
    expect(state.tools.find((t) => t.id === 'dxvk')?.applied).toBe(false);
    expect(state.tools.find((t) => t.id === 'dsoal')?.applied).toBe(true);

    // Disable DSOAL: dsound.dll removed (no original)
    await h.service.action({ modId: 'dsoal', action: 'disable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(existsSync(join(game, 'dsound.dll'))).toBe(false);
  });

  it('drops missing TPF files from modlist with a warning conflict (not fatal)', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    const tpfDir = join(h.userData, 'mods', 'tpf');
    mkdirSync(tpfDir, { recursive: true });
    const existing = join(tpfDir, 'present.tpf');
    const missing = join(tpfDir, 'gone.tpf');
    writeFileSync(existing, 'present');
    // missing is never created
    const persisted = h.readModsState();
    h.setPersistedMods({
      ...persisted,
      tpfMods: [
        { id: 't1', name: 'Present', fileName: 'present.tpf', filePath: existing, sizeBytes: 7, sha256: 'h1', enabled: true, tags: [], importedAt: '2026-01-01T00:00:00.000Z' },
        { id: 't2', name: 'Gone', fileName: 'gone.tpf', filePath: missing, sizeBytes: 4, sha256: 'h2', enabled: true, tags: [], importedAt: '2026-01-01T00:00:00.000Z' },
      ],
    });
    const conflicts = h.service.getState().conflicts;
    expect(conflicts.map((c) => c.kind)).toContain('missing-tpf');
    expect(conflicts.find((c) => c.kind === 'missing-tpf')).toMatchObject({ severity: 'warning', mods: [] });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'modlist.txt'), 'utf8')).toBe(`${existing}\n`);
  });
});

describe('modsService â€“ ownership-aware originals', () => {
  it('treats externally changed content as the new original and restores it on disable', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    writeFileSync(join(game, 'd3d9.dll'), 'ORIGINAL-V1');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });

    // Game patch replaces d3d9.dll while the mod is applied.
    writeFileSync(join(game, 'd3d9.dll'), 'PATCHED-BY-GAME-V2');
    // Re-applying with gmod enabled refreshes the stored original to the patched file.
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(GMOD_DLL)).toBe(true);
    expect(readFileSync(join(h.userData, 'mods', 'originals', 'd3d9.dll.orig'), 'utf8')).toBe('PATCHED-BY-GAME-V2');

    // Disabling restores the refreshed original, not the stale V1.
    await h.service.action({ modId: 'gmod', action: 'disable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll'), 'utf8')).toBe('PATCHED-BY-GAME-V2');
  });

  it('does not delete an externally added file when disabling a mod that never had an original', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });

    // Someone else replaces the applied payload with a different file while still enabled.
    writeFileSync(join(game, 'd3d9.dll'), 'USER-SUPPLIED-PROXY');
    await h.service.action({ modId: 'gmod', action: 'disable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    // The external file is preserved as the new original.
    expect(readFileSync(join(game, 'd3d9.dll'), 'utf8')).toBe('USER-SUPPLIED-PROXY');
    expect(existsSync(join(game, 'modlist.txt'))).toBe(false);
  });

  it('restores a user-provided original when modlist.txt existed before gMod was enabled', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    writeFileSync(join(game, 'modlist.txt'), 'USER-LIST\n');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'modlist.txt'), 'utf8')).toBe('');
    await h.service.action({ modId: 'gmod', action: 'disable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'modlist.txt'), 'utf8')).toBe('USER-LIST\n');
  });
});

describe('modsService â€“ apply preconditions & conflicts', () => {
  it('refuses to apply without a game folder and reports missing-game', async () => {
    const h = createHarness({ gameDir: null });
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    const state = h.service.getState();
    expect(state.gameDir).toBeNull();
    expect(state.conflicts).toContainEqual(
      expect.objectContaining({ severity: 'error', kind: 'missing-game', mods: ['gmod'] }),
    );
    const result = await h.service.applyLoadout();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Game folder was not found/);
  });

  it('does not report missing-game when nothing is staged', () => {
    const h = createHarness({ gameDir: null });
    expect(h.service.getState().conflicts).toEqual([]);
  });

  it('refuses while game state is running or stopping, and reports game-running only when pending', async () => {
    const h = createHarness();
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    h.setGameState('running');
    expect(h.service.getState().conflicts).toContainEqual(
      expect.objectContaining({ severity: 'warning', kind: 'game-running', mods: [] }),
    );
    const res = await h.service.applyLoadout();
    expect(res).toEqual({ ok: false, error: 'Close the game before applying the loadout' });
    expect(existsSync(join(h.gameDir as string, 'd3d9.dll'))).toBe(false);

    h.setGameState('stopping');
    expect((await h.service.applyLoadout()).ok).toBe(false);
    h.setGameState('stopped');
    expect(h.service.getState().conflicts.some((c) => c.kind === 'game-running')).toBe(false);
  });

  it('refuses when the synchronous process probe finds Gw.exe even if state is stopped', async () => {
    const h = createHarness();
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    h.setProcessRunning(true);
    const res = await h.service.applyLoadout();
    expect(res).toEqual({ ok: false, error: 'Close the game before applying the loadout' });
    expect(existsSync(join(h.gameDir as string, 'd3d9.dll'))).toBe(false);
    h.setProcessRunning(false);
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
  });

  it('fails cleanly when enabled tools are not installed or the state has a proxy conflict', async () => {
    const h = createHarness();
    h.setPersistedMods({ enabled: { gmod: true }, tpfMods: [], appliedAt: null, needsApply: true, appliedHashes: {}, modlistHash: null });
    expect(h.service.getState().conflicts).toContainEqual(
      expect.objectContaining({ severity: 'error', kind: 'missing-install', mods: ['gmod'] }),
    );
    const res1 = await h.service.applyLoadout();
    expect(res1.ok).toBe(false);
    expect(res1.error).toMatch(/not installed/);

    // Corrupted state with two d3d9 proxies enabled
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    h.seedTool('dxvk', { 'x32/d3d9.dll': DXVK_DLL });
    h.setPersistedMods({
      enabled: { gmod: true, dxvk: true },
      tpfMods: [],
      appliedAt: null,
      needsApply: true,
      appliedHashes: {},
      modlistHash: null,
    });
    expect(h.service.getState().conflicts).toContainEqual(
      expect.objectContaining({ severity: 'error', kind: 'proxy-conflict', mods: ['gmod', 'dxvk'] }),
    );
    const res2 = await h.service.applyLoadout();
    expect(res2.ok).toBe(false);
    expect(res2.error).toMatch(/Only one d3d9 proxy/);
    expect(existsSync(join(h.gameDir as string, 'd3d9.dll'))).toBe(false);
  });

  it('fails the write preflight before touching any files when the game folder is not writable', async () => {
    const blocker = join(root, 'not-a-directory');
    writeFileSync(blocker, 'file');
    const h = createHarness({ gameDir: blocker });
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    const res = await h.service.applyLoadout();
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not writable/);
    expect(h.readModsState().needsApply).toBe(true);
    expect(existsSync(join(blocker))).toBe(true);
    expect(readFileSync(blocker, 'utf8')).toBe('file');
  });

  it('returns a clean error when an enabled proxy payload is missing', async () => {
    const h = createHarness();
    h.setPersistedMods({
      enabled: { gmod: true },
      tpfMods: [],
      appliedAt: null,
      needsApply: true,
      appliedHashes: {},
      modlistHash: null,
    });
    // gmod dir exists with version.json but no gMod.dll
    mkdirSync(join(h.userData, 'tools', 'gmod'), { recursive: true });
    const res = await h.service.applyLoadout();
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not installed/);
  });
});

describe('modsService â€“ atomic swap & rollback', () => {
  it('rolls back already replaced targets when a later target fails', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    writeFileSync(join(game, 'd3d9.dll'), 'ORIG-D3D9');
    writeFileSync(join(game, 'dsound.dll'), 'ORIG-DSOUND');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    h.seedTool('dsoal', { 'dsound.dll': pe32(7, 'S') });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    await h.service.action({ modId: 'dsoal', action: 'enable' });

    h.setFailTarget('dsound.dll');
    const failed = await h.service.applyLoadout();
    expect(failed.ok).toBe(false);
    expect(failed.error).toMatch(/Failed to apply the loadout: simulated failure/);
    // d3d9.dll was replaced first, then rolled back to the exact previous content.
    expect(readFileSync(join(game, 'd3d9.dll'), 'utf8')).toBe('ORIG-D3D9');
    expect(readFileSync(join(game, 'dsound.dll'), 'utf8')).toBe('ORIG-DSOUND');
    expect(existsSync(join(game, 'modlist.txt'))).toBe(false); // not reached yet
    // No temp files remain.
    expect(readdirSync(game).filter((f) => f.startsWith('.gwrt-'))).toEqual([]);
    // State unchanged: still pending, no applied hashes.
    const persisted = h.readModsState();
    expect(persisted.needsApply).toBe(true);
    expect(persisted.appliedAt).toBeNull();
    expect(persisted.appliedHashes).toEqual({});
    expect(h.service.getState().tools.find((t) => t.id === 'gmod')?.applied).toBe(false);

    h.setFailTarget(null);
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(GMOD_DLL)).toBe(true);
    expect(readFileSync(join(game, 'dsound.dll')).length).toBeGreaterThan(0);
    expect(existsSync(join(game, 'modlist.txt'))).toBe(true);
  });

  it('rolls back by deleting newly created targets when they did not exist before', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    h.seedTool('dsoal', { 'dsound.dll': pe32(7, 'S') });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    await h.service.action({ modId: 'dsoal', action: 'enable' });
    h.setFailTarget('dsound.dll');
    const failed = await h.service.applyLoadout();
    expect(failed.ok).toBe(false);
    expect(existsSync(join(game, 'd3d9.dll'))).toBe(false);
    expect(readdirSync(game).filter((f) => f.startsWith('.gwrt-'))).toEqual([]);
    expect(h.readModsState().needsApply).toBe(true);
  });

  it('re-checks the game process right before replacing and aborts without writing', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    writeFileSync(join(game, 'd3d9.dll'), 'ORIG');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    // The hook runs right before the first replace; flip the process probe to "running" there so
    // the synchronous recheck inside the swap loop aborts the apply.
    h.setBeforeTargetHook(() => h.setProcessRunning(true));
    const res = await h.service.applyLoadout();
    expect(res).toEqual({ ok: false, error: expect.stringMatching(/Close the game before applying the loadout/) });
    expect(readFileSync(join(game, 'd3d9.dll'), 'utf8')).toBe('ORIG');
    expect(readdirSync(game).filter((f) => f.startsWith('.gwrt-'))).toEqual([]);
    expect(h.readModsState().needsApply).toBe(true);
    h.setBeforeTargetHook(null);
    h.setProcessRunning(false);
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(GMOD_DLL)).toBe(true);
  });
});

describe('modsService â€“ backups & restoreBackup', () => {
  it('creates snapshots and restores them (restoring only the three managed targets)', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    writeFileSync(join(game, 'd3d9.dll'), 'ORIG-D3D9');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    const backupId = h.service.getState().backups[0].id;
    expect(readFileSync(join(game, 'd3d9.dll')).equals(GMOD_DLL)).toBe(true);

    const res = await h.service.restoreBackup({ id: backupId });
    expect(res).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll'), 'utf8')).toBe('ORIG-D3D9');
    expect(existsSync(join(game, 'modlist.txt'))).toBe(false);
    const state = h.service.getState();
    expect(state.appliedAt).toBeNull();
    expect(state.needsApply).toBe(true);
    expect(state.tools.find((t) => t.id === 'gmod')).toMatchObject({ enabled: true, applied: false }); // staging kept
    expect(h.readModsState().appliedHashes).toEqual({});
    // Backups remain listed.
    expect(state.backups.map((b) => b.id)).toContain(backupId);
  });

  it('rejects unknown or unsafe backup ids, and refuses while the game is running', async () => {
    const h = createHarness();
    expect(await h.service.restoreBackup({ id: 'does-not-exist' })).toMatchObject({ ok: false, error: 'Backup not found' });
    expect(await h.service.restoreBackup({ id: '../escape' })).toMatchObject({ ok: false, error: 'Backup not found' });
    expect(await h.service.restoreBackup(null)).toMatchObject({ ok: false });
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    await h.service.applyLoadout();
    const id = h.service.getState().backups[0].id;
    h.setGameState('running');
    expect(await h.service.restoreBackup({ id })).toMatchObject({ ok: false, error: expect.stringMatching(/Close the game/) });
  });

  it('prunes backups to the newest 20', async () => {
    const h = createHarness();
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    for (let i = 0; i < 22; i++) {
      h.advanceClock(1000);
      const res = await h.service.applyLoadout();
      expect(res.ok).toBe(true);
    }
    const backups = h.service.getState().backups;
    expect(backups).toHaveLength(20);
    // Newest first (ids sort chronologically)
    expect(backups[0].id > backups[19].id).toBe(true);
    const dirs = readdirSync(join(h.userData, 'backups', 'mods'));
    expect(dirs).toHaveLength(20);
    expect(dirs).not.toContain('20261224-120000-000'); // the oldest ones were pruned
  });

  it('restores only the managed targets from a crafted manifest (never other files)', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    writeFileSync(join(game, 'Gw.exe'), 'GAME-EXE');
    const backupDir = join(h.userData, 'backups', 'mods', 'crafted-1');
    mkdirSync(backupDir, { recursive: true });
    writeFileSync(join(backupDir, 'd3d9.dll'), 'RESTORED-D3D9');
    writeFileSync(join(backupDir, 'Gw.exe'), 'EVIL-OVERWRITE');
    writeFileSync(
      join(backupDir, 'manifest.json'),
      JSON.stringify({ id: 'crafted-1', createdAt: '2026-12-24T12:00:00.000Z', files: ['d3d9.dll', 'Gw.exe'], existed: { 'd3d9.dll': true, 'dsound.dll': false, 'modlist.txt': false, 'Gw.exe': true } }),
      'utf8',
    );
    writeFileSync(join(game, 'dsound.dll'), 'CURRENT-DSOUND');
    const res = await h.service.restoreBackup({ id: 'crafted-1' });
    expect(res).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll'), 'utf8')).toBe('RESTORED-D3D9');
    expect(readFileSync(join(game, 'Gw.exe'), 'utf8')).toBe('GAME-EXE'); // untouched
    expect(existsSync(join(game, 'dsound.dll'))).toBe(false); // existed:false â†’ removed
  });
});

describe('modsService â€“ TPF library', () => {
  it('imports tpf/zip files with SHA-256, skips duplicates and invalid files, reports partial success', async () => {
    const a = join(root, 'Alpha Texture.tpf');
    const b = join(root, 'Beta Pack.zip');
    const dup = join(root, 'Alpha Copy.tpf');
    const txt = join(root, 'notes.txt');
    writeFileSync(a, 'alpha-content');
    writeFileSync(b, 'beta-content');
    writeFileSync(dup, 'alpha-content');
    writeFileSync(txt, 'not a texture mod');
    const missing = join(root, 'missing.tpf');
    const h = createHarness({ pickTpfFiles: async () => [a, b, dup, txt, missing] });

    const result = await h.service.importTpf();
    expect(result).toEqual({ ok: true, imported: 2 });
    const state = h.service.getState();
    expect(state.tpfMods).toHaveLength(2);
    expect(state.needsApply).toBe(true);
    expect(state.tpfMods.map((t) => t.name).sort()).toEqual(['Alpha Texture', 'Beta Pack']);
    const alpha = state.tpfMods.find((t) => t.name === 'Alpha Texture')!;
    expect(alpha).toMatchObject({ enabled: true, tags: [], sizeBytes: 13, sha256: sha256('alpha-content'), fileName: 'id-1.tpf' });
    expect(alpha.filePath.startsWith(join(h.userData, 'mods', 'tpf'))).toBe(true);
    expect(readFileSync(alpha.filePath, 'utf8')).toBe('alpha-content');
    const beta = state.tpfMods.find((t) => t.name === 'Beta Pack')!;
    expect(beta.fileName).toBe('id-2.zip');
    expect(h.modsStateEvents().length).toBeGreaterThanOrEqual(1);

    // Importing the same files again skips every duplicate by hash.
    expect(await h.service.importTpf()).toEqual({ ok: true, imported: 0 });
    expect(h.service.getState().tpfMods).toHaveLength(2);
  });

  it('skips a duplicate of an already imported file in a later import', async () => {
    const a = join(root, 'First.tpf');
    writeFileSync(a, 'first-content');
    let picks = [a];
    const userData = join(root, 'userData-dup');
    mkdirSync(userData, { recursive: true });
    const stateStore = new StateStore({ userDataPath: userData });
    stateStore.init();
    const service = new ModsService({
      userDataPath: userData,
      stateStore,
      detect: {
        getCached: () => null,
        detectInstall: () => ({ found: false, executablePath: null, directory: null, source: 'none', version: null, datSizeBytes: null, datModifiedAt: null, executableModifiedAt: null, warnings: [] }),
      },
      getGameStatus: () => ({ state: 'stopped', pid: null, executablePath: null, startedAt: null, external: false, characterName: null, autoRestarts: 0 }),
      pickTpfFiles: async () => picks,
      newId: () => `dup-${Math.random().toString(36).slice(2)}`,
    });
    service.init();
    expect(await service.importTpf()).toEqual({ ok: true, imported: 1 });
    const other = join(root, 'Second Copy.zip');
    writeFileSync(other, 'first-content');
    picks = [other];
    expect(await service.importTpf()).toEqual({ ok: true, imported: 0 });
    expect(service.getState().tpfMods).toHaveLength(1);
  });

  it('returns {ok:true, imported:0} when the dialog is cancelled', async () => {
    const h = createHarness({ pickTpfFiles: async () => [] });
    const eventsBefore = h.events.length;
    expect(await h.service.importTpf()).toEqual({ ok: true, imported: 0 });
    expect(h.events.length).toBe(eventsBefore);
    expect(h.service.getState().tpfMods).toEqual([]);
  });

  it('updateTpf edits enabled/name/tags, trims and dedupes, and ignores unknown ids', async () => {
    const file = join(root, 'Tex.tpf');
    writeFileSync(file, 'texture-data');
    const h = createHarness({ pickTpfFiles: async () => [file] });
    await h.service.importTpf();
    const id = h.service.getState().tpfMods[0].id;
    await h.service.applyLoadout(); // no tools enabled, only clears needsApply
    expect(h.service.getState().needsApply).toBe(false);

    const updated = await h.service.updateTpf({
      id,
      patch: {
        name: '  Renamed  ',
        tags: ['  pve ', 'PVE', 'night', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'x'.repeat(40), ''],
        enabled: false,
      },
    });
    const tpf = updated.tpfMods[0];
    expect(tpf.name).toBe('Renamed');
    expect(tpf.enabled).toBe(false);
    expect(tpf.tags).toHaveLength(8);
    expect(tpf.tags[0]).toBe('pve');
    expect(tpf.tags).toContain('night');
    expect(tpf.tags.some((t) => t.length > 24)).toBe(false);
    expect(updated.needsApply).toBe(true); // enabled changed

    await h.service.applyLoadout();
    expect(h.service.getState().needsApply).toBe(false);
    const eventsBefore = h.events.length;
    const unchanged = await h.service.updateTpf({ id, patch: { name: 'Renamed' } });
    expect(unchanged.needsApply).toBe(false);
    expect(h.events.length).toBe(eventsBefore); // no change â†’ no event

    const unknown = await h.service.updateTpf({ id: 'nope', patch: { enabled: true } });
    expect(unknown.tpfMods).toHaveLength(1);
    expect(unknown.tpfMods[0].name).toBe('Renamed');
    expect(await h.service.updateTpf(null)).toMatchObject({ tpfMods: expect.any(Array) });
  });

  it('removeTpf deletes the file and entry and marks needsApply', async () => {
    const file = join(root, 'Remove Me.zip');
    writeFileSync(file, 'zip-bytes');
    const h = createHarness({ pickTpfFiles: async () => [file] });
    await h.service.importTpf();
    const mod = h.service.getState().tpfMods[0];
    expect(existsSync(mod.filePath)).toBe(true);
    const state = await h.service.removeTpf({ id: mod.id });
    expect(state.tpfMods).toEqual([]);
    expect(state.needsApply).toBe(true);
    expect(existsSync(mod.filePath)).toBe(false);
    // Unknown id is a no-op.
    const again = await h.service.removeTpf({ id: mod.id });
    expect(again.tpfMods).toEqual([]);
  });
});

describe('modsService â€“ GitHub release install/update (mocked fetch)', () => {
  async function githubHarness(releases: Record<string, ReleaseSpec>, opts: { failRepos?: Set<string> } = {}) {
    const mock = createGitHubMock(releases, opts);
    const h = createHarness({ fetchFn: mock.fetchFn });
    return { h, mock };
  }

  function defaultReleases(dxvkBytes: Buffer): Record<string, ReleaseSpec> {
    return {
      'gwdevhub/gMod': { tag: 'v1.10.4.0', assets: { 'gMod.dll': GMOD_DLL } },
      'gwdevhub/GWToolboxpp': {
        tag: '8.34_Release',
        assets: { 'GWToolbox.exe': TOOLBOX_EXE, 'GWToolboxdll.dll': TOOLBOX_DLL, 'extra.pdb': Buffer.from('pdb') },
      },
      'doitsujin/dxvk': { tag: 'v3.2.1', assets: { 'dxvk-3.2.1.tar.gz': dxvkBytes } },
    };
  }

  it('refresh() resolves latest versions (cached 10 min, User-Agent header) and computes updateAvailable', async () => {
    const releases = defaultReleases(await dxvkArchive());
    const { h, mock } = await githubHarness(releases);
    await h.service.refresh();
    expect(mock.calls.filter((c) => c.url.includes('api.github.com'))).toHaveLength(3);
    for (const call of mock.calls) expect(call.headers['User-Agent']).toBe('GW-Reforged-Tool');

    const state = h.service.getState();
    const byId = Object.fromEntries(state.tools.map((t) => [t.id, t]));
    expect(byId.gwtoolbox.latestVersion).toBe('8.34');
    expect(byId.gmod.latestVersion).toBe('1.10.4.0');
    expect(byId.dxvk.latestVersion).toBe('3.2.1');
    expect(byId.reshade.latestVersion).toBeNull();
    expect(byId.dsoal.latestVersion).toBeNull();
    expect(byId.gmod.updateAvailable).toBe(false);

    // Cached: a second refresh does not hit the API again.
    await h.service.refresh();
    expect(mock.calls.filter((c) => c.url.includes('api.github.com'))).toHaveLength(3);

    // Installed older version + cache populated â†’ updateAvailable true; normalized equal â†’ false.
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL }, { version: '1.10.3.0', installedAt: 'x', source: 'github' });
    h.seedTool('gwtoolbox', { 'GWToolbox.exe': TOOLBOX_EXE }, { version: '8.34', installedAt: 'x', source: 'github' });
    const after = Object.fromEntries(h.service.getState().tools.map((t) => [t.id, t]));
    expect(after.gmod).toMatchObject({ installed: true, version: '1.10.3.0', latestVersion: '1.10.4.0', updateAvailable: true });
    expect(after.gwtoolbox).toMatchObject({ installed: true, version: '8.34', latestVersion: '8.34', updateAvailable: false, applied: false });
  });

  it('installs gMod from the latest release with progress events and metadata', async () => {
    const { h } = await githubHarness(defaultReleases(await dxvkArchive()));
    const result = await h.service.action({ modId: 'gmod', action: 'install' });
    expect(result).toEqual({ ok: true });
    const dllPath = join(h.userData, 'tools', 'gmod', 'gMod.dll');
    expect(readFileSync(dllPath).equals(GMOD_DLL)).toBe(true);
    const version = JSON.parse(readFileSync(join(h.userData, 'tools', 'gmod', 'version.json'), 'utf8')) as Record<string, unknown>;
    expect(version).toMatchObject({ version: '1.10.4.0', source: 'github', tag: 'v1.10.4.0' });
    expect(existsSync(join(h.userData, 'tools', 'gmod.tmp'))).toBe(false);
    const actions = h.progressEvents().map((p) => p.action);
    expect(actions).toEqual(expect.arrayContaining(['resolve', 'download', 'install', 'done']));
    expect(h.progressEvents().every((p) => p.modId === 'gmod' && typeof p.jobId === 'string')).toBe(true);
    const tool = h.tool('gmod');
    expect(tool).toMatchObject({ installed: true, version: '1.10.4.0', latestVersion: '1.10.4.0', updateAvailable: false, error: null });
    expect(h.modsStateEvents().at(-1)?.tools.find((t) => t.id === 'gmod')?.installed).toBe(true);
  });

  it('installs GWToolbox++ (both assets) and DXVK (extracts only x32/d3d9.dll)', async () => {
    const archive = await dxvkArchive();
    const { h, mock } = await githubHarness(defaultReleases(archive));

    expect(await h.service.action({ modId: 'gwtoolbox', action: 'install' })).toEqual({ ok: true });
    // Pinned GWToolbox release: the install resolves the exact 8.34_Release tag endpoint, never latest.
    expect(mock.calls.some((c) => c.url === 'https://api.github.com/repos/gwdevhub/GWToolboxpp/releases/tags/8.34_Release')).toBe(true);
    expect(mock.calls.some((c) => c.url === 'https://api.github.com/repos/gwdevhub/GWToolboxpp/releases/latest')).toBe(false);
    const gwtVersion = JSON.parse(readFileSync(join(h.userData, 'tools', 'gwtoolbox', 'version.json'), 'utf8')) as Record<string, unknown>;
    expect(gwtVersion).toMatchObject({ version: '8.34', tag: '8.34_Release', source: 'github' });
    expect(readFileSync(join(h.userData, 'tools', 'gwtoolbox', 'GWToolbox.exe')).equals(TOOLBOX_EXE)).toBe(true);
    expect(readFileSync(join(h.userData, 'tools', 'gwtoolbox', 'GWToolboxdll.dll')).equals(TOOLBOX_DLL)).toBe(true);
    expect(existsSync(join(h.userData, 'tools', 'gwtoolbox', 'extra.pdb'))).toBe(false);
    expect(h.tool('gwtoolbox')).toMatchObject({ installed: true, version: '8.34', installPath: join(h.userData, 'tools', 'gwtoolbox') });

    const dxvkResult = await h.service.action({ modId: 'dxvk', action: 'install' });
    expect(dxvkResult).toEqual({ ok: true });
    expect(readFileSync(join(h.userData, 'tools', 'dxvk', 'x32', 'd3d9.dll')).equals(DXVK_DLL)).toBe(true);
    expect(existsSync(join(h.userData, 'tools', 'dxvk', 'x64'))).toBe(false);
    expect(existsSync(join(h.userData, 'tools', 'dxvk', 'x64', 'other.txt'))).toBe(false);
    expect(h.progressEvents().filter((p) => p.modId === 'dxvk').map((p) => p.action)).toContain('extract');
    expect(h.tool('dxvk')).toMatchObject({ installed: true, version: '3.2.1' });
  });

  it('pins GWToolbox++ to 8.34_Release even when upstream latest is broken 8.35 (force/caching)', async () => {
    const calls: string[] = [];
    const fetchFn = async (input: string | URL | Request): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (url === 'https://api.github.com/repos/gwdevhub/GWToolboxpp/releases/latest') {
        return jsonResponse({
          tag_name: '8.35_Release',
          assets: [
            { name: 'GWToolbox.exe', browser_download_url: 'https://downloads.test/gwdevhub/GWToolboxpp/GWToolbox-8.35.exe', size: 1 },
          ],
        });
      }
      if (url === 'https://api.github.com/repos/gwdevhub/GWToolboxpp/releases/tags/8.34_Release') {
        return jsonResponse({
          tag_name: '8.34_Release',
          assets: [
            { name: 'GWToolbox.exe', browser_download_url: 'https://downloads.test/gwdevhub/GWToolboxpp/GWToolbox.exe', size: TOOLBOX_EXE.length },
            { name: 'GWToolboxdll.dll', browser_download_url: 'https://downloads.test/gwdevhub/GWToolboxpp/GWToolboxdll.dll', size: TOOLBOX_DLL.length },
          ],
        });
      }
      if (url === 'https://downloads.test/gwdevhub/GWToolboxpp/GWToolbox.exe') {
        return new Response(new Uint8Array(TOOLBOX_EXE), { status: 200, headers: { 'Content-Length': String(TOOLBOX_EXE.length) } });
      }
      if (url === 'https://downloads.test/gwdevhub/GWToolboxpp/GWToolboxdll.dll') {
        return new Response(new Uint8Array(TOOLBOX_DLL), { status: 200, headers: { 'Content-Length': String(TOOLBOX_DLL.length) } });
      }
      return new Response('not found', { status: 404 });
    };
    const h = createHarness({ fetchFn: fetchFn as unknown as typeof fetch });

    // Passive refresh resolves the pinned tag (cached after the first API call).
    await h.service.refresh();
    await h.service.refresh();
    expect(calls.filter((u) => u.includes('/repos/gwdevhub/GWToolboxpp/'))).toEqual([
      'https://api.github.com/repos/gwdevhub/GWToolboxpp/releases/tags/8.34_Release',
    ]);
    expect(h.tool('gwtoolbox').latestVersion).toBe('8.34');

    // Install (force refresh) downloads 8.34 exe + dll and records version.json 8.34 / tag 8.34_Release.
    expect(await h.service.action({ modId: 'gwtoolbox', action: 'install' })).toEqual({ ok: true });
    expect(readFileSync(join(h.userData, 'tools', 'gwtoolbox', 'GWToolbox.exe')).equals(TOOLBOX_EXE)).toBe(true);
    expect(readFileSync(join(h.userData, 'tools', 'gwtoolbox', 'GWToolboxdll.dll')).equals(TOOLBOX_DLL)).toBe(true);
    const version = JSON.parse(readFileSync(join(h.userData, 'tools', 'gwtoolbox', 'version.json'), 'utf8')) as Record<string, unknown>;
    expect(version).toMatchObject({ version: '8.34', tag: '8.34_Release', source: 'github' });
    expect(h.tool('gwtoolbox')).toMatchObject({ installed: true, version: '8.34', latestVersion: '8.34', updateAvailable: false });
    const gwtLatestCalls = () => calls.filter((u) => u.includes('/repos/gwdevhub/GWToolboxpp/releases/latest'));
    expect(gwtLatestCalls()).toEqual([]);
    expect(calls.filter((u) => u.endsWith('/releases/tags/8.34_Release'))).toHaveLength(2);

    // Update forces another pinned-tag lookup (no 8.35 request) and keeps 8.34 files.
    expect(await h.service.action({ modId: 'gwtoolbox', action: 'update' })).toEqual({ ok: true });
    expect(calls.filter((u) => u.endsWith('/releases/tags/8.34_Release'))).toHaveLength(3);
    expect(gwtLatestCalls()).toEqual([]);
    expect(h.tool('gwtoolbox')).toMatchObject({ version: '8.34', updateAvailable: false });
  });

  it('fails gracefully when the pinned GWToolbox release tag is missing', async () => {
    const calls: string[] = [];
    const fetchFn = async (input: string | URL | Request): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    };
    const h = createHarness({ fetchFn: fetchFn as unknown as typeof fetch });
    await expect(h.service.refresh()).resolves.toBeDefined();
    expect(h.tool('gwtoolbox').latestVersion).toBeNull();
    expect(h.tool('gwtoolbox').installed).toBe(false);

    const result = await h.service.action({ modId: 'gwtoolbox', action: 'install' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Could not resolve the pinned GitHub release 8\.34_Release for GWToolbox\+\+/);
    expect(h.tool('gwtoolbox').error).toMatch(/Could not resolve the pinned GitHub release/);
    expect(calls.filter((u) => u.includes('/repos/gwdevhub/GWToolboxpp/releases/latest'))).toEqual([]);
    expect(calls.some((u) => u.endsWith('/releases/tags/8.34_Release'))).toBe(true);
    expect(h.progressEvents().map((p) => p.action)).toContain('error');
    expect(existsSync(join(h.userData, 'tools', 'gwtoolbox.tmp'))).toBe(false);
  });

  it('rejects DXVK archives whose x32/d3d9.dll is not a 32-bit PE file', async () => {
    const badArchive = await dxvkArchive('v3.2.1', pe64());
    const { h } = await githubHarness(defaultReleases(badArchive));
    const result = await h.service.action({ modId: 'dxvk', action: 'install' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/invalid/i);
    expect(h.tool('dxvk').installed).toBe(false);
    expect(h.tool('dxvk').error).toBeTruthy();
    expect(h.progressEvents().map((p) => p.action)).toContain('error');
    expect(existsSync(join(h.userData, 'tools', 'dxvk.tmp'))).toBe(false);
  });

  it('manual tools reject install/update actions', async () => {
    const { h } = await githubHarness(defaultReleases(await dxvkArchive()));
    const res = await h.service.action({ modId: 'reshade', action: 'install' });
    expect(res).toEqual({ ok: false, error: 'Manual install: import the DLL file' });
    const res2 = await h.service.action({ modId: 'dsoal', action: 'update' });
    expect(res2).toEqual({ ok: false, error: 'Manual install: import the DLL file' });
  });

  it('surfaces GitHub failures without breaking existing installs', async () => {
    const releases = defaultReleases(await dxvkArchive());
    const h = createHarness({ fetchFn: createGitHubMock(releases, { failRepos: new Set(['gwdevhub/gMod']) }).fetchFn });
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL }, { version: '1.10.3.0', installedAt: 'x', source: 'github' });
    const result = await h.service.action({ modId: 'gmod', action: 'install' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/Could not resolve the latest GitHub release for gMod/);
    const tool = h.tool('gmod');
    expect(tool.installed).toBe(true); // still shows installed state
    expect(tool.version).toBe('1.10.3.0');
    expect(tool.latestVersion).toBeNull();
    expect(tool.updateAvailable).toBe(false);
    expect(tool.error).toMatch(/Could not resolve/);
    expect(h.progressEvents().at(-1)?.action).toBe('error');

    // Passive refresh with failing network does not set errors or throw.
    const h2 = createHarness({
      fetchFn: (async () => {
        throw new Error('offline');
      }) as unknown as typeof fetch,
    });
    await expect(h2.service.refresh()).resolves.toBeTruthy();
    expect(h2.tool('gmod').error).toBeNull();
    expect(h2.tool('gmod').latestVersion).toBeNull();
  });

  it('updates an installed enabled tool (new payload â†’ needsApply, version bumped, applied false)', async () => {
    const releases = defaultReleases(await dxvkArchive());
    const { h, mock } = await githubHarness(releases);
    expect(await h.service.action({ modId: 'gmod', action: 'install' })).toEqual({ ok: true });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(h.tool('gmod').applied).toBe(true);

    // Publish a newer release with a different DLL payload and let the 10-minute cache expire.
    const newDll = pe32(120, 'N');
    releases['gwdevhub/gMod'] = { tag: 'v1.11.0', assets: { 'gMod.dll': newDll } };
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
    const refresh = await h.service.refresh();
    vi.useRealTimers();
    void mock;
    expect(refresh.tools.find((t) => t.id === 'gmod')).toMatchObject({ latestVersion: '1.11.0', updateAvailable: true });
    expect(refresh.tools.find((t) => t.id === 'gmod')?.applied).toBe(true); // old payload still applied on disk

    const updateResult = await h.service.action({ modId: 'gmod', action: 'update' });
    expect(updateResult).toEqual({ ok: true });
    expect(readFileSync(join(h.userData, 'tools', 'gmod', 'gMod.dll')).equals(newDll)).toBe(true);
    const state = h.service.getState();
    expect(state.tools.find((t) => t.id === 'gmod')).toMatchObject({ version: '1.11.0', latestVersion: '1.11.0', updateAvailable: false, applied: false });
    expect(state.needsApply).toBe(true);
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(h.gameDir as string, 'd3d9.dll')).equals(newDll)).toBe(true);
    expect(h.tool('gmod').applied).toBe(true);
  });

  it('allows installing tools while the game is running', async () => {
    const { h } = await githubHarness(defaultReleases(await dxvkArchive()));
    h.setGameState('running');
    expect(await h.service.action({ modId: 'gmod', action: 'install' })).toEqual({ ok: true });
    expect(h.tool('gmod').installed).toBe(true);
  });

  it('fails the install cleanly when a release asset is missing', async () => {
    const releases = defaultReleases(await dxvkArchive());
    releases['gwdevhub/gMod'] = { tag: 'v1.11.0', assets: { 'other.dll': GMOD_DLL } };
    const { h } = await githubHarness(releases);
    const result = await h.service.action({ modId: 'gmod', action: 'install' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/gMod\.dll was not found/);
    expect(h.tool('gmod').installed).toBe(false);
    expect(existsSync(join(h.userData, 'tools', 'gmod.tmp'))).toBe(false);
  });
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Review regressions (P1-1, P2-2, P2-3, P2-6, download guards)
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function addTpfEntry(h: Harness, id: string, content: string): string {
  const tpfDir = join(h.userData, 'mods', 'tpf');
  mkdirSync(tpfDir, { recursive: true });
  const file = join(tpfDir, `${id}.tpf`);
  writeFileSync(file, content);
  const persisted = h.readModsState();
  const existing = Array.isArray(persisted.tpfMods) ? (persisted.tpfMods as Array<Record<string, unknown>>) : [];
  h.setPersistedMods({
    ...persisted,
    tpfMods: [
      ...existing,
      {
        id,
        name: id,
        fileName: `${id}.tpf`,
        filePath: file,
        sizeBytes: content.length,
        sha256: sha256(content),
        enabled: true,
        tags: [],
        importedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  });
  return file;
}

describe('modsService â€“ P1-1 restoreBackup â†” originals ownership regression', () => {
  it('restoring an applied-state snapshot keeps the pristine original; disable + apply restores it and removes the proxy', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    const pristine = Buffer.from('PRISTINE-ORIGINAL-D3D9');
    writeFileSync(join(game, 'd3d9.dll'), pristine);
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    const origBackupPath = join(h.userData, 'mods', 'originals', 'd3d9.dll.orig');

    await h.service.action({ modId: 'gmod', action: 'enable' });
    // Apply #1 captures the pristine state; apply #2 captures a snapshot while the mod is applied.
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    h.advanceClock(1000);
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    const backups = h.service.getState().backups;
    expect(backups).toHaveLength(2);
    const appliedSnapshot = backups[0]; // newest snapshot = captured with gMod applied
    expect(readFileSync(join(h.userData, 'backups', 'mods', appliedSnapshot.id, 'd3d9.dll')).equals(GMOD_DLL)).toBe(true);
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);

    // Step 3: restore the applied-state snapshot.
    expect(await h.service.restoreBackup({ id: appliedSnapshot.id })).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(GMOD_DLL)).toBe(true);
    expect(readFileSync(join(game, 'modlist.txt'), 'utf8')).toBe('');
    // Ownership re-derivation: stored pristine original untouched, applied hashes re-derived.
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);
    const originalsAfterRestore = JSON.parse(readFileSync(join(h.userData, 'mods', 'originals', 'originals.json'), 'utf8')) as {
      targets: Record<string, unknown>;
    };
    expect(originalsAfterRestore.targets['d3d9.dll']).toMatchObject({ existed: true, hash: sha256(pristine), backupFile: 'original' });
    expect(originalsAfterRestore.targets['modlist.txt']).toEqual({ existed: false });
    const persistedAfterRestore = h.readModsState();
    expect((persistedAfterRestore.appliedHashes as Record<string, string>)['d3d9.dll']).toBe(sha256(GMOD_DLL));
    expect((persistedAfterRestore.appliedHashes as Record<string, string>)['modlist.txt']).toBe(sha256(''));
    expect(persistedAfterRestore.modlistHash).toBe(sha256(''));
    expect(persistedAfterRestore.needsApply).toBe(true);
    expect(persistedAfterRestore.appliedAt).toBeNull();

    // Step 4a: re-applying with gMod still enabled must NOT destroy the stored pristine original.
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);
    expect(readFileSync(join(game, 'd3d9.dll')).equals(GMOD_DLL)).toBe(true);
    expect((h.readModsState().appliedHashes as Record<string, string>)['d3d9.dll']).toBe(sha256(GMOD_DLL));

    // Step 4b: disable gMod + apply â†’ pristine original restored, stored original unchanged, proxy gone.
    await h.service.action({ modId: 'gmod', action: 'disable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(pristine)).toBe(true);
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);
    expect(existsSync(join(game, 'modlist.txt'))).toBe(false);
    const finalOriginals = JSON.parse(readFileSync(join(h.userData, 'mods', 'originals', 'originals.json'), 'utf8')) as {
      targets: Record<string, unknown>;
    };
    expect(finalOriginals.targets['d3d9.dll']).toMatchObject({ existed: true, hash: sha256(pristine), backupFile: 'original' });
    expect(finalOriginals.targets['modlist.txt']).toEqual({ existed: false });
    const finalState = h.service.getState();
    expect(finalState.tools.find((t) => t.id === 'gmod')?.applied).toBe(false);
    expect(readFileSync(join(h.userData, 'mods', 'originals', 'd3d9.dll.orig')).equals(pristine)).toBe(true);
  });

  it('restoring a pristine snapshot and applying again re-applies the loadout correctly', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    const pristine = Buffer.from('ORIG-PRISTINE-SNAPSHOT');
    writeFileSync(join(game, 'd3d9.dll'), pristine);
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    const origBackupPath = join(h.userData, 'mods', 'originals', 'd3d9.dll.orig');
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true }); // backup #1 (pristine)
    h.advanceClock(1000);
    expect(await h.service.applyLoadout()).toEqual({ ok: true }); // backup #2 (applied payload)
    const pristineSnapshot = h.service.getState().backups.find((b) => b.id === '20261224-120000-000')!;
    expect(readFileSync(join(h.userData, 'backups', 'mods', pristineSnapshot.id, 'd3d9.dll')).equals(pristine)).toBe(true);

    // Restore the pristine snapshot.
    expect(await h.service.restoreBackup({ id: pristineSnapshot.id })).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(pristine)).toBe(true);
    expect(existsSync(join(game, 'modlist.txt'))).toBe(false);
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);
    const afterRestore = h.readModsState();
    expect(afterRestore.appliedHashes).toEqual({});
    expect(afterRestore.modlistHash).toBeNull();
    expect(afterRestore.needsApply).toBe(true);
    expect(h.service.getState().tools.find((t) => t.id === 'gmod')?.applied).toBe(false);

    // Apply again (gMod still staged) â†’ payload back, original still pristine.
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(GMOD_DLL)).toBe(true);
    expect(readFileSync(join(game, 'modlist.txt'), 'utf8')).toBe('');
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);
    expect((h.readModsState().appliedHashes as Record<string, string>)['d3d9.dll']).toBe(sha256(GMOD_DLL));
    expect(h.service.getState().tools.find((t) => t.id === 'gmod')?.applied).toBe(true);

    // Disable + apply â†’ pristine restored again.
    await h.service.action({ modId: 'gmod', action: 'disable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(pristine)).toBe(true);
    expect(existsSync(join(game, 'modlist.txt'))).toBe(false);
    expect(h.service.getState().tools.find((t) => t.id === 'gmod')?.applied).toBe(false);
  });

  it('lost appliedHashes metadata never overwrites the stored original (defence in depth, incl. modlist)', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    const pristine = Buffer.from('PRISTINE-LOST-HASHES');
    writeFileSync(join(game, 'd3d9.dll'), pristine);
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    const tpfFile = addTpfEntry(h, 'tex', 'texture-bytes');
    const origBackupPath = join(h.userData, 'mods', 'originals', 'd3d9.dll.orig');
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'modlist.txt'), 'utf8')).toBe(`${tpfFile}\n`);
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);

    // Simulate the crash window: appliedHashes/modlistHash missing while our payload is on disk.
    const persisted = h.readModsState();
    h.setPersistedMods({ ...persisted, appliedHashes: {}, modlistHash: null, needsApply: true });

    // Re-applying with gMod enabled keeps the pristine original (payload recognised as ours).
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);
    expect(readFileSync(join(game, 'modlist.txt'), 'utf8')).toBe(`${tpfFile}\n`);
    const repaired = h.readModsState();
    expect((repaired.appliedHashes as Record<string, string>)['d3d9.dll']).toBe(sha256(GMOD_DLL));
    expect(repaired.modlistHash).toBe(sha256(`${tpfFile}\n`));

    // Lose the metadata again, then disable + apply â†’ pristine restored, modlist removed.
    h.setPersistedMods({ ...repaired, appliedHashes: {}, modlistHash: null, needsApply: true });
    await h.service.action({ modId: 'gmod', action: 'disable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(pristine)).toBe(true);
    expect(existsSync(join(game, 'modlist.txt'))).toBe(false);
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);
    const originals = JSON.parse(readFileSync(join(h.userData, 'mods', 'originals', 'originals.json'), 'utf8')) as {
      targets: Record<string, unknown>;
    };
    expect(originals.targets['d3d9.dll']).toMatchObject({ existed: true, hash: sha256(pristine) });
    expect(originals.targets['modlist.txt']).toEqual({ existed: false });
    expect(h.service.getState().tools.find((t) => t.id === 'gmod')?.applied).toBe(false);
  });

  it('restoring a snapshot that contains our payload without prior originals metadata records nothing-existed and keeps ownership', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    const backup = h.service.getState().backups[0];
    // Wipe the originals store (simulating lost originals.json) and keep only the applied-state snapshot.
    h.advanceClock(1000);
    expect(await h.service.applyLoadout()).toEqual({ ok: true }); // backup while applied
    const appliedSnapshot = h.service.getState().backups[0];
    rmSync(join(h.userData, 'mods', 'originals'), { recursive: true, force: true });
    expect(await h.service.restoreBackup({ id: appliedSnapshot.id })).toEqual({ ok: true });
    const originals = JSON.parse(readFileSync(join(h.userData, 'mods', 'originals', 'originals.json'), 'utf8')) as {
      targets: Record<string, unknown>;
    };
    // Restored payload recognised as ours â†’ nothing existed before us (not stored as an original).
    expect(originals.targets['d3d9.dll']).toEqual({ existed: false });
    expect(originals.targets['modlist.txt']).toEqual({ existed: false });
    await h.service.action({ modId: 'gmod', action: 'disable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(existsSync(join(game, 'd3d9.dll'))).toBe(false);
    expect(existsSync(join(game, 'modlist.txt'))).toBe(false);
    void backup;
  });
});

describe('modsService â€“ hardening residuals (older-payload snapshot, empty modlist)', () => {
  it('restoring an older applied-state snapshot (v1 payload after payload upgrade to v2) keeps the pristine original; re-apply + disable keeps/restores it', async () => {
    const GMOD_V1 = GMOD_DLL;
    const GMOD_V2 = pe32(96, 'N');
    const h = createHarness();
    const game = h.gameDir as string;
    const pristine = Buffer.from('PRISTINE-V1-V2-REGRESSION');
    writeFileSync(join(game, 'd3d9.dll'), pristine);
    h.seedTool('gmod', { 'gMod.dll': GMOD_V1 }, { version: '1.0.0', installedAt: '2026-01-01T00:00:00.000Z', source: 'test' });
    const origBackupPath = join(h.userData, 'mods', 'originals', 'd3d9.dll.orig');
    const originalsPath = join(h.userData, 'mods', 'originals', 'originals.json');
    const readOriginals = (): Record<string, unknown> =>
      (JSON.parse(readFileSync(originalsPath, 'utf8')) as { targets: Record<string, unknown> }).targets;

    // v1 installed + enabled + applied (zero TPF â†’ 0-byte modlist.txt).
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(GMOD_V1)).toBe(true);
    expect(readFileSync(join(game, 'modlist.txt'), 'utf8')).toBe('');
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);

    // Tool payload upgraded to v2 â†’ apply #2 snapshots the on-disk v1 payload before swapping.
    h.advanceClock(1000);
    h.seedTool('gmod', { 'gMod.dll': GMOD_V2 }, { version: '2.0.0', installedAt: '2026-01-02T00:00:00.000Z', source: 'test' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(GMOD_V2)).toBe(true);
    const v1SnapshotId = '20261224-120001-000';
    const snapshotDir = join(h.userData, 'backups', 'mods', v1SnapshotId);
    expect(readFileSync(join(snapshotDir, 'd3d9.dll')).equals(GMOD_V1)).toBe(true);
    const manifest = JSON.parse(readFileSync(join(snapshotDir, 'manifest.json'), 'utf8')) as {
      appliedHashes?: Record<string, string>;
      modlistHash?: string | null;
      ownedHashes?: Record<string, string>;
    };
    expect(manifest.appliedHashes?.['d3d9.dll']).toBe(sha256(GMOD_V1));
    expect(manifest.modlistHash).toBe(sha256(''));
    expect(manifest.ownedHashes?.['d3d9.dll']).toBe(sha256(GMOD_V1));
    expect(manifest.ownedHashes?.['modlist.txt']).toBe(sha256(''));

    // Restore the older applied-state snapshot containing the v1 payload.
    expect(await h.service.restoreBackup({ id: v1SnapshotId })).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(GMOD_V1)).toBe(true);
    expect(readFileSync(join(game, 'modlist.txt'), 'utf8')).toBe('');
    // The v1 payload is recognised as ours through the snapshot metadata: pristine .orig untouched.
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);
    expect(readOriginals()['d3d9.dll']).toMatchObject({ existed: true, hash: sha256(pristine), backupFile: 'original' });
    expect(readOriginals()['modlist.txt']).toEqual({ existed: false });
    const afterRestore = h.readModsState();
    expect((afterRestore.appliedHashes as Record<string, string>)['d3d9.dll']).toBe(sha256(GMOD_V1));
    expect((afterRestore.appliedHashes as Record<string, string>)['modlist.txt']).toBe(sha256(''));
    expect(afterRestore.modlistHash).toBe(sha256(''));
    expect(afterRestore.needsApply).toBe(true);
    expect(afterRestore.appliedAt).toBeNull();

    // Re-apply with the mod enabled (current payload v2): pristine original stays pristine.
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(GMOD_V2)).toBe(true);
    expect(readFileSync(join(game, 'modlist.txt'), 'utf8')).toBe('');
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);
    expect(readOriginals()['d3d9.dll']).toMatchObject({ existed: true, hash: sha256(pristine) });
    expect((h.readModsState().appliedHashes as Record<string, string>)['d3d9.dll']).toBe(sha256(GMOD_V2));

    // Disable + apply: pristine original restored, stored original unchanged, old proxy/modlist gone.
    await h.service.action({ modId: 'gmod', action: 'disable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(pristine)).toBe(true);
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);
    expect(existsSync(join(game, 'modlist.txt'))).toBe(false);
    expect(readOriginals()['d3d9.dll']).toMatchObject({ existed: true, hash: sha256(pristine), backupFile: 'original' });
    expect(readOriginals()['modlist.txt']).toEqual({ existed: false });
    expect(h.service.getState().tools.find((t) => t.id === 'gmod')?.applied).toBe(false);
    const finalState = h.readModsState();
    expect((finalState.appliedHashes as Record<string, string>)['d3d9.dll']).toBeUndefined();
    expect(finalState.modlistHash).toBeNull();
  });

  it('derives ownership for an older backup manifest that predates snapshot metadata from applied-hash history', async () => {
    const GMOD_V1 = GMOD_DLL;
    const GMOD_V2 = pe32(112, 'M');
    const h = createHarness();
    const game = h.gameDir as string;
    const pristine = Buffer.from('PRISTINE-OLD-MANIFEST');
    writeFileSync(join(game, 'd3d9.dll'), pristine);
    h.seedTool('gmod', { 'gMod.dll': GMOD_V1 });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    h.advanceClock(1000);
    h.seedTool('gmod', { 'gMod.dll': GMOD_V2 });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });

    // Simulate a backup created by an older app version: no ownership metadata fields at all.
    const snapshotId = '20261224-120001-000';
    const manifestPath = join(h.userData, 'backups', 'mods', snapshotId, 'manifest.json');
    const legacy = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    delete legacy.appliedHashes;
    delete legacy.modlistHash;
    delete legacy.ownedHashes;
    writeFileSync(manifestPath, JSON.stringify(legacy), 'utf8');

    expect(await h.service.restoreBackup({ id: snapshotId })).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(GMOD_V1)).toBe(true);
    expect(readFileSync(join(game, 'modlist.txt'), 'utf8')).toBe('');
    const origBackupPath = join(h.userData, 'mods', 'originals', 'd3d9.dll.orig');
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);
    const originals = JSON.parse(readFileSync(join(h.userData, 'mods', 'originals', 'originals.json'), 'utf8')) as {
      targets: Record<string, unknown>;
    };
    expect(originals.targets['d3d9.dll']).toMatchObject({ existed: true, hash: sha256(pristine) });
    expect(originals.targets['modlist.txt']).toEqual({ existed: false });
    const persisted = h.readModsState();
    expect((persisted.appliedHashes as Record<string, string>)['d3d9.dll']).toBe(sha256(GMOD_V1));
    expect((persisted.appliedHashes as Record<string, string>)['modlist.txt']).toBe(sha256(''));
    // History remains bounded/deduplicated.
    const history = persisted.appliedHistory as Record<string, string[]>;
    expect(history['d3d9.dll']).toContain(sha256(GMOD_V1));
    expect(history['d3d9.dll']).toContain(sha256(GMOD_V2));
    expect(history['modlist.txt']).toContain(sha256(''));
  });

  it('recognises a 0-byte modlist.txt we wrote with zero TPF mods even after ownership metadata loss; disable + apply removes it', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    const pristine = Buffer.from('PRISTINE-EMPTY-MODLIST');
    writeFileSync(join(game, 'd3d9.dll'), pristine);
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    const originalsPath = join(h.userData, 'mods', 'originals', 'originals.json');
    const readOriginals = (): Record<string, unknown> =>
      (JSON.parse(readFileSync(originalsPath, 'utf8')) as { targets: Record<string, unknown> }).targets;
    const origBackupPath = join(h.userData, 'mods', 'originals', 'd3d9.dll.orig');

    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(existsSync(join(game, 'modlist.txt'))).toBe(true);
    expect(readFileSync(join(game, 'modlist.txt')).length).toBe(0);
    expect(readOriginals()['modlist.txt']).toEqual({ existed: false });
    expect((h.readModsState().appliedHashes as Record<string, string>)['modlist.txt']).toBe(sha256(''));
    expect(h.readModsState().modlistHash).toBe(sha256(''));

    // Simulate total ownership metadata loss (appliedHashes/modlistHash/appliedHistory gone).
    const persisted = h.readModsState();
    h.setPersistedMods({ ...persisted, appliedHashes: {}, modlistHash: null, appliedHistory: {}, needsApply: true });

    // Re-applying while enabled recognises the empty modlist as ours: original stays "not existed",
    // metadata is repaired, and nothing is recorded as an original file.
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readOriginals()['modlist.txt']).toEqual({ existed: false });
    expect(readOriginals()['d3d9.dll']).toMatchObject({ existed: true, hash: sha256(pristine) });
    expect(existsSync(join(h.userData, 'mods', 'originals', 'modlist.txt.orig'))).toBe(false);
    const repaired = h.readModsState();
    expect((repaired.appliedHashes as Record<string, string>)['modlist.txt']).toBe(sha256(''));
    expect(repaired.modlistHash).toBe(sha256(''));

    // Lose appliedHashes/modlistHash again (history still carries the empty-list hash from the
    // applies above), then disable + apply: the 0-byte modlist must be removed and the stored
    // originals manifest stays existed:false (no phantom original).
    h.setPersistedMods({ ...repaired, appliedHashes: {}, modlistHash: null, needsApply: true });
    await h.service.action({ modId: 'gmod', action: 'disable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(existsSync(join(game, 'modlist.txt'))).toBe(false);
    expect(readOriginals()['modlist.txt']).toEqual({ existed: false });
    expect(existsSync(join(h.userData, 'mods', 'originals', 'modlist.txt.orig'))).toBe(false);
    expect(readFileSync(join(game, 'd3d9.dll')).equals(pristine)).toBe(true);
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);
    expect(readOriginals()['d3d9.dll']).toMatchObject({ existed: true, hash: sha256(pristine) });
    expect(h.service.getState().tools.find((t) => t.id === 'gmod')?.applied).toBe(false);
  });

  it('legacy manifest fail-safe: unrecognised old payload does not overwrite a stored pristine original; disable + apply restores it', async () => {
    const GMOD_V1 = GMOD_DLL;
    const GMOD_V2 = pe32(128, 'L');
    const h = createHarness();
    const game = h.gameDir as string;
    const pristine = Buffer.from('PRISTINE-LEGACY-MANIFEST');
    writeFileSync(join(game, 'd3d9.dll'), pristine);
    h.seedTool('gmod', { 'gMod.dll': GMOD_V1 });
    const originalsPath = join(h.userData, 'mods', 'originals', 'originals.json');
    const origBackupPath = join(h.userData, 'mods', 'originals', 'd3d9.dll.orig');
    const readOriginals = (): Record<string, unknown> =>
      (JSON.parse(readFileSync(originalsPath, 'utf8')) as { targets: Record<string, unknown> }).targets;

    // v1 applied, then old-version payload upgrade to v2 and apply (snapshot #2 captures v1).
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    h.advanceClock(1000);
    h.seedTool('gmod', { 'gMod.dll': GMOD_V2 });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    const snapshotId = '20261224-120001-000';
    const manifestPath = join(h.userData, 'backups', 'mods', snapshotId, 'manifest.json');

    // Simulate the old-version state: it knows only the current v2 applied hash, no appliedHistory
    // for v1; and the backup manifest is legacy (no ownedHashes/appliedHashes/modlistHash).
    const current = h.readModsState();
    h.setPersistedMods({
      ...current,
      appliedHashes: { 'd3d9.dll': sha256(GMOD_V2), 'modlist.txt': sha256('') },
      modlistHash: sha256(''),
      appliedHistory: {},
    });
    const legacy = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    delete legacy.appliedHashes;
    delete legacy.modlistHash;
    delete legacy.ownedHashes;
    writeFileSync(manifestPath, JSON.stringify(legacy), 'utf8');

    // Restore the legacy v1 snapshot: fail-safe keeps the stored pristine original untouched and
    // records the restored v1 hash as known applied content.
    expect(await h.service.restoreBackup({ id: snapshotId })).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(GMOD_V1)).toBe(true);
    expect(readFileSync(join(game, 'modlist.txt'), 'utf8')).toBe('');
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);
    expect(readOriginals()['d3d9.dll']).toMatchObject({ existed: true, hash: sha256(pristine), backupFile: 'original' });
    expect(readOriginals()['modlist.txt']).toEqual({ existed: false });
    const afterRestore = h.readModsState();
    expect((afterRestore.appliedHashes as Record<string, string>)['d3d9.dll']).toBe(sha256(GMOD_V1));
    expect((afterRestore.appliedHistory as Record<string, string[]>)['d3d9.dll']).toContain(sha256(GMOD_V1));
    expect(afterRestore.needsApply).toBe(true);
    expect(afterRestore.appliedAt).toBeNull();

    // Re-apply with the mod enabled â†’ current v2 payload, stored original still pristine.
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(GMOD_V2)).toBe(true);
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);
    expect(readOriginals()['d3d9.dll']).toMatchObject({ existed: true, hash: sha256(pristine) });

    // Disable + apply â†’ pristine original restored, stored .orig unchanged, old proxy gone.
    await h.service.action({ modId: 'gmod', action: 'disable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(pristine)).toBe(true);
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);
    expect(existsSync(join(game, 'modlist.txt'))).toBe(false);
    expect(readOriginals()['d3d9.dll']).toMatchObject({ existed: true, hash: sha256(pristine), backupFile: 'original' });
    expect(readOriginals()['modlist.txt']).toEqual({ existed: false });
    expect(h.service.getState().tools.find((t) => t.id === 'gmod')?.applied).toBe(false);
  });
});

describe('modsService â€“ P3 empty modlist false-positive narrowing', () => {
  it('preserves a genuinely pre-existing external 0-byte modlist.txt through enable â†’ apply â†’ disable â†’ apply', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    const pristine = Buffer.from('PRISTINE-EXTERNAL-EMPTY-MODLIST');
    writeFileSync(join(game, 'd3d9.dll'), pristine);
    writeFileSync(join(game, 'modlist.txt'), '');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    const originalsPath = join(h.userData, 'mods', 'originals', 'originals.json');
    const readOriginals = (): Record<string, unknown> =>
      (JSON.parse(readFileSync(originalsPath, 'utf8')) as { targets: Record<string, unknown> }).targets;
    const origBackupPath = join(h.userData, 'mods', 'originals', 'd3d9.dll.orig');

    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'modlist.txt')).length).toBe(0);
    expect(readOriginals()['modlist.txt']).toEqual({ existed: true, hash: sha256(''), backupFile: 'original' });
    expect(existsSync(join(h.userData, 'mods', 'originals', 'modlist.txt.orig'))).toBe(true);
    expect((h.readModsState().appliedHistory as Record<string, string[]>)['modlist.txt']).toBeUndefined(); // original hash is not payload history

    await h.service.action({ modId: 'gmod', action: 'disable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    // The user's pre-existing empty modlist is restored, not deleted.
    expect(existsSync(join(game, 'modlist.txt'))).toBe(true);
    expect(readFileSync(join(game, 'modlist.txt')).length).toBe(0);
    expect(readOriginals()['modlist.txt']).toEqual({ existed: true, hash: sha256(''), backupFile: 'original' });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(pristine)).toBe(true);
    expect(readFileSync(origBackupPath).equals(pristine)).toBe(true);

    // Even with ownership metadata lost, the stored original is recognised and preserved.
    const persisted = h.readModsState();
    h.setPersistedMods({ ...persisted, appliedHashes: {}, modlistHash: null, appliedHistory: {}, needsApply: true });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(existsSync(join(game, 'modlist.txt'))).toBe(true);
    expect(readFileSync(join(game, 'modlist.txt')).length).toBe(0);
    expect(readOriginals()['modlist.txt']).toEqual({ existed: true, hash: sha256(''), backupFile: 'original' });
  });

  it('does not remove a later external 0-byte modlist.txt without history evidence when gMod is not enabled', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    writeFileSync(join(game, 'd3d9.dll'), 'PRISTINE-P3');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    const originalsPath = join(h.userData, 'mods', 'originals', 'originals.json');
    const readOriginals = (): Record<string, unknown> =>
      (JSON.parse(readFileSync(originalsPath, 'utf8')) as { targets: Record<string, unknown> }).targets;

    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readOriginals()['modlist.txt']).toEqual({ existed: false });

    // Baseline says nothing existed. Later an external tool creates a 0-byte modlist while gMod is
    // disabled and all ownership metadata/history is lost: it must not be classified as ours.
    await h.service.action({ modId: 'gmod', action: 'disable' });
    const persisted = h.readModsState();
    h.setPersistedMods({ ...persisted, appliedHashes: {}, modlistHash: null, appliedHistory: {}, needsApply: true });
    writeFileSync(join(game, 'modlist.txt'), '');
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(existsSync(join(game, 'modlist.txt'))).toBe(true);
    expect(readFileSync(join(game, 'modlist.txt')).length).toBe(0);
    expect(readOriginals()['modlist.txt']).toEqual({ existed: true, hash: sha256(''), backupFile: 'original' });
  });
});

describe('modsService â€“ P2-2 state write failure after swap', () => {
  it('rolls back swapped game-dir targets when persisting applied metadata fails', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    writeFileSync(join(game, 'd3d9.dll'), 'ORIG-D3D9');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });

    h.setPersistFailure((draft) => draft.mods?.needsApply === false);
    const failed = await h.service.applyLoadout();
    expect(failed.ok).toBe(false);
    expect(failed.error).toMatch(/Failed to save the loadout state: simulated disk full/);

    // Game dir rolled back to the exact previous content; no temp files left behind.
    expect(readFileSync(join(game, 'd3d9.dll'), 'utf8')).toBe('ORIG-D3D9');
    expect(existsSync(join(game, 'modlist.txt'))).toBe(false);
    expect(readdirSync(game).filter((f) => f.startsWith('.gwrt-'))).toEqual([]);

    // Persisted state still describes the pre-apply state (pending, no applied hashes).
    const persisted = h.readModsState();
    expect(persisted.needsApply).toBe(true);
    expect(persisted.appliedAt).toBeNull();
    expect(persisted.appliedHashes).toEqual({});
    expect(persisted.modlistHash).toBeNull();
    const state = h.service.getState();
    expect(state.appliedAt).toBeNull();
    expect(state.needsApply).toBe(true);
    expect(state.tools.find((t) => t.id === 'gmod')?.applied).toBe(false);

    // A later apply without the failure produces consistent files + state.
    h.setPersistFailure(null);
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll')).equals(GMOD_DLL)).toBe(true);
    expect(readFileSync(join(game, 'modlist.txt'), 'utf8')).toBe('');
    const okState = h.readModsState();
    expect(okState.needsApply).toBe(false);
    expect(okState.appliedAt).not.toBeNull();
    expect((okState.appliedHashes as Record<string, string>)['d3d9.dll']).toBe(sha256(GMOD_DLL));
    expect(h.service.getState().tools.find((t) => t.id === 'gmod')?.applied).toBe(true);
  });

  it('also rolls back newly created targets when the state write fails', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    h.setPersistFailure((draft) => draft.mods?.needsApply === false);
    const failed = await h.service.applyLoadout();
    expect(failed.ok).toBe(false);
    expect(existsSync(join(game, 'd3d9.dll'))).toBe(false);
    expect(existsSync(join(game, 'modlist.txt'))).toBe(false);
    expect(readdirSync(game).filter((f) => f.startsWith('.gwrt-'))).toEqual([]);
    expect(h.readModsState().needsApply).toBe(true);
  });
});

describe('modsService â€“ P2-3 fail-closed process probe', () => {
  it('refuses to apply or restore when the synchronous process probe is unavailable (null)', async () => {
    const h = createHarness();
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    h.setProcessRunning(null);
    const res = await h.service.applyLoadout();
    expect(res).toEqual({ ok: false, error: 'Could not verify that the game is closed' });
    expect(existsSync(join(h.gameDir as string, 'd3d9.dll'))).toBe(false);
    expect(h.readModsState().needsApply).toBe(true);

    // Once the probe works again the apply succeeds; restoreBackup fails closed the same way.
    h.setProcessRunning(false);
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    const backupId = h.service.getState().backups[0].id;
    h.setProcessRunning(null);
    expect(await h.service.restoreBackup({ id: backupId })).toEqual({ ok: false, error: 'Could not verify that the game is closed' });
    expect(readFileSync(join(h.gameDir as string, 'd3d9.dll')).equals(GMOD_DLL)).toBe(true); // untouched
    h.setProcessRunning(false);
    expect(await h.service.restoreBackup({ id: backupId })).toEqual({ ok: true });
  });

  it('treats a throwing probe as unknown, including the mid-swap recheck', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    writeFileSync(join(game, 'd3d9.dll'), 'ORIG');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    h.setProbeThrows(true);
    expect(await h.service.applyLoadout()).toEqual({ ok: false, error: 'Could not verify that the game is closed' });
    expect(readFileSync(join(game, 'd3d9.dll'), 'utf8')).toBe('ORIG');

    // Probe becomes unknown only when the swap loop starts â†’ abort before touching any file.
    h.setProbeThrows(false);
    h.setBeforeTargetHook(() => h.setProcessRunning(null));
    const mid = await h.service.applyLoadout();
    expect(mid.ok).toBe(false);
    expect(mid.error).toMatch(/Failed to apply the loadout: Could not verify that the game is closed/);
    expect(readFileSync(join(game, 'd3d9.dll'), 'utf8')).toBe('ORIG');
    expect(readdirSync(game).filter((f) => f.startsWith('.gwrt-'))).toEqual([]);
    expect(h.service.getState().tools.find((t) => t.id === 'gmod')?.applied).toBe(false);

    h.setBeforeTargetHook(null);
    h.setProcessRunning(false);
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
  });
});

describe('modsService â€“ P2-6 removeTpf containment', () => {
  it('never deletes files outside mods/tpf when state.filePath is tampered', async () => {
    const first = join(root, 'First.tpf');
    const second = join(root, 'Second.tpf');
    writeFileSync(first, 'first-tpf-content');
    writeFileSync(second, 'second-tpf-content');
    const h = createHarness({ pickTpfFiles: async () => [first, second] });
    await h.service.importTpf();
    const mods = h.service.getState().tpfMods;
    expect(mods).toHaveLength(2);
    const managedPaths = mods.map((m) => m.filePath);
    for (const p of managedPaths) expect(existsSync(p)).toBe(true);

    // Files outside the managed directory, including a sibling with a misleading prefix.
    const outside = join(root, 'outside-important.txt');
    writeFileSync(outside, 'do-not-delete');
    const siblingDir = join(h.userData, 'mods', 'tpf-evil');
    mkdirSync(siblingDir, { recursive: true });
    const sibling = join(siblingDir, 'evil.tpf');
    writeFileSync(sibling, 'sibling-file');

    const persisted = h.readModsState();
    const tampered = (persisted.tpfMods as Array<Record<string, unknown>>).map((t, i) => ({
      ...t,
      filePath: i === 0 ? outside : sibling,
    }));
    h.setPersistedMods({ ...persisted, tpfMods: tampered });

    const state1 = await h.service.removeTpf({ id: mods[0].id });
    expect(state1.tpfMods.map((t) => t.id)).toEqual([mods[1].id]);
    expect(existsSync(outside)).toBe(true);
    expect(readFileSync(outside, 'utf8')).toBe('do-not-delete');
    expect(existsSync(managedPaths[0])).toBe(false); // fallback by sanitized fileName inside tpfDir

    // Second entry points at the sibling directory; tampered fileName is rejected too â†’ sibling survives.
    const persisted2 = h.readModsState();
    const tampered2 = (persisted2.tpfMods as Array<Record<string, unknown>>).map((t) => ({
      ...t,
      fileName: '..\\tpf-evil\\evil.tpf',
    }));
    h.setPersistedMods({ ...persisted2, tpfMods: tampered2 });
    const state2 = await h.service.removeTpf({ id: mods[1].id });
    expect(state2.tpfMods).toEqual([]);
    expect(existsSync(sibling)).toBe(true);
    expect(readFileSync(sibling, 'utf8')).toBe('sibling-file');
    expect(state2.needsApply).toBe(true);
  });
});

describe('modsService â€“ download guards (P2/test-credibility)', () => {
  function releaseJson(tag: string, name: string, url: string, size: number): Response {
    return jsonResponse({ tag_name: tag, assets: [{ name, browser_download_url: url, size }] });
  }

  it('rejects downloads whose declared size exceeds the cap before writing anything', async () => {
    const fetchFn = (async (input: string | URL | Request): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/releases/latest')) return releaseJson('v1.10.4.0', 'gMod.dll', 'https://downloads.test/big/gMod.dll', 300 * 1024 * 1024);
      if (url === 'https://downloads.test/big/gMod.dll') {
        return new Response(null, { status: 200, headers: { 'content-length': String(300 * 1024 * 1024) } });
      }
      return new Response('nf', { status: 404 });
    }) as unknown as typeof fetch;
    const h = createHarness({ fetchFn });
    const result = await h.service.action({ modId: 'gmod', action: 'install' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/exceeds the size limit/);
    expect(h.progressEvents().at(-1)?.action).toBe('error');
    expect(h.tool('gmod').installed).toBe(false);
    expect(existsSync(join(h.userData, 'tools', 'gmod.tmp'))).toBe(false);
    expect(existsSync(join(h.userData, 'tools', 'gmod'))).toBe(false);
  });

  it('aborts a stalled download after the 20 s idle deadline and cleans up the temp dir', async () => {
    vi.useFakeTimers();
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/releases/latest')) return releaseJson('v1.10.4.0', 'gMod.dll', 'https://downloads.test/stall/gMod.dll', 1024);
      if (url === 'https://downloads.test/stall/gMod.dll') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const onAbort = (): void => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              controller.error(err);
            };
            if (init?.signal?.aborted) onAbort();
            else init?.signal?.addEventListener('abort', onAbort);
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-length': '1024' } });
      }
      return new Response('nf', { status: 404 });
    }) as unknown as typeof fetch;
    const h = createHarness({ fetchFn });
    let settled = false;
    const pending = h.service.action({ modId: 'gmod', action: 'install' });
    void pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.progressEvents().some((p) => p.action === 'download')).toBe(true);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/stalled|timed out/i);
    expect(h.progressEvents().at(-1)?.action).toBe('error');
    expect(existsSync(join(h.userData, 'tools', 'gmod.tmp'))).toBe(false);
    expect(h.tool('gmod').installed).toBe(false);
  });

  it('aborts a trickling download at the 5 minute overall deadline', async () => {
    vi.useFakeTimers();
    let chunks = 0;
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/releases/latest')) return releaseJson('v1.10.4.0', 'gMod.dll', 'https://downloads.test/trickle/gMod.dll', 50_000_000);
      if (url === 'https://downloads.test/trickle/gMod.dll') {
        const signal = init?.signal;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            let closed = false;
            const schedule = (): void => {
              const timer = setTimeout(() => {
                if (closed) return;
                try {
                  controller.enqueue(new Uint8Array(8));
                  chunks += 1;
                  schedule();
                } catch {
                  closed = true;
                }
              }, 1000);
              timer.unref?.();
            };
            signal?.addEventListener('abort', () => {
              closed = true;
              try {
                const err = new Error('aborted');
                err.name = 'AbortError';
                controller.error(err);
              } catch {
                /* already closed */
              }
            });
            schedule();
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-length': '50000000' } });
      }
      return new Response('nf', { status: 404 });
    }) as unknown as typeof fetch;
    const h = createHarness({ fetchFn });
    let settled = false;
    const pending = h.service.action({ modId: 'gmod', action: 'install' });
    void pending.then(() => {
      settled = true;
    });
    for (let i = 0; i < 310 && !settled; i++) {
      await vi.advanceTimersByTimeAsync(1000);
    }
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/timed out/i);
    expect(chunks).toBeGreaterThanOrEqual(295);
    expect(chunks).toBeLessThan(310);
    expect(existsSync(join(h.userData, 'tools', 'gmod.tmp'))).toBe(false);
    expect(h.tool('gmod').installed).toBe(false);
  });
});

describe('modsService â€“ game folder move / appliedGameDir', () => {
  it('records the normalized appliedGameDir in state, originals manifest and backup manifest', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    writeFileSync(join(game, 'd3d9.dll'), 'A-ORIG');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });

    const expectedDir = game.replace(/[\\/]+$/, '').toLowerCase();
    const state = h.service.getState();
    expect(state.appliedGameDir).toBe(expectedDir);
    expect(state.appliedGameDir).not.toMatch(/[\\/]$/);
    expect(h.readModsState().appliedGameDir).toBe(expectedDir);

    const originals = JSON.parse(readFileSync(join(h.userData, 'mods', 'originals', 'originals.json'), 'utf8')) as {
      gameDir?: string;
      targets: Record<string, unknown>;
    };
    expect(originals.gameDir).toBe(expectedDir);
    expect(originals.targets['d3d9.dll']).toMatchObject({ existed: true, hash: sha256('A-ORIG') });

    const backupId = state.backups[0].id;
    const manifest = JSON.parse(readFileSync(join(h.userData, 'backups', 'mods', backupId, 'manifest.json'), 'utf8')) as {
      gameDir?: string;
    };
    expect(manifest.gameDir).toBe(expectedDir);
    expect(state.backups[0].gameDir).toBe(expectedDir);
  });

  it('moving to a fresh folder without mods flags needsApply + game-dir-changed and emits mods:state', async () => {
    const h = createHarness();
    const dirA = h.gameDir as string;
    const dirB = join(root, 'moved-game');
    mkdirSync(dirB, { recursive: true });
    writeFileSync(join(dirA, 'd3d9.dll'), 'A-ORIG');
    writeFileSync(join(dirB, 'd3d9.dll'), 'B-PRISTINE');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(h.service.getState().needsApply).toBe(false);
    expect(h.service.getState().tools.find((t) => t.id === 'gmod')?.applied).toBe(true);

    h.setGameDir(dirB);
    const eventsBefore = h.modsStateEvents().length;
    h.service.onGameDirChanged();
    expect(h.modsStateEvents().length).toBe(eventsBefore + 1);

    const state = h.service.getState();
    expect(state.needsApply).toBe(true);
    expect(state.tools.find((t) => t.id === 'gmod')?.applied).toBe(false);
    const conflict = state.conflicts.find((c) => c.kind === 'game-dir-changed');
    expect(conflict).toBeDefined();
    expect(conflict?.severity).toBe('warning');
    expect(conflict?.message).toContain(dirA.replace(/[\\/]+$/, '').toLowerCase());
    expect(conflict?.message).toContain(dirB.replace(/[\\/]+$/, '').toLowerCase());
    expect(state.appliedGameDir).toBe(dirA.replace(/[\\/]+$/, '').toLowerCase());

    // Calling again is idempotent (no extra state event).
    const eventsAfterFirst = h.modsStateEvents().length;
    h.service.onGameDirChanged();
    expect(h.modsStateEvents().length).toBe(eventsAfterFirst);
    expect(h.service.getState().needsApply).toBe(true);

    // Applying in the new folder: fresh originals for dirB, dirA originals archived (not overwritten),
    // dirA files untouched, appliedGameDir updated, conflict cleared.
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    const after = h.service.getState();
    expect(after.needsApply).toBe(false);
    expect(after.appliedGameDir).toBe(dirB.replace(/[\\/]+$/, '').toLowerCase());
    expect(after.conflicts.some((c) => c.kind === 'game-dir-changed')).toBe(false);
    expect(after.tools.find((t) => t.id === 'gmod')?.applied).toBe(true);
    expect(readFileSync(join(dirB, 'd3d9.dll')).equals(GMOD_DLL)).toBe(true);
    expect(readFileSync(join(dirA, 'd3d9.dll')).equals(GMOD_DLL)).toBe(true); // dirA untouched since its apply

    const originalsB = JSON.parse(readFileSync(join(h.userData, 'mods', 'originals', 'originals.json'), 'utf8')) as {
      gameDir?: string;
      targets: Record<string, { existed: boolean; hash?: string }>;
    };
    expect(originalsB.gameDir).toBe(dirB.replace(/[\\/]+$/, '').toLowerCase());
    expect(originalsB.targets['d3d9.dll']).toMatchObject({ existed: true, hash: sha256('B-PRISTINE') });
    expect(readFileSync(join(h.userData, 'mods', 'originals', 'd3d9.dll.orig'), 'utf8')).toBe('B-PRISTINE');

    // Old originals were archived, not overwritten.
    const archiveRoot = join(h.userData, 'mods', 'originals', 'archive');
    const archiveKeys = readdirSync(archiveRoot);
    expect(archiveKeys).toHaveLength(1);
    const archivedManifest = JSON.parse(readFileSync(join(archiveRoot, archiveKeys[0], 'originals.json'), 'utf8')) as {
      gameDir?: string;
      targets: Record<string, { existed: boolean; hash?: string }>;
    };
    expect(archivedManifest.gameDir).toBe(dirA.replace(/[\\/]+$/, '').toLowerCase());
    expect(archivedManifest.targets['d3d9.dll']).toMatchObject({ existed: true, hash: sha256('A-ORIG') });
    expect(readFileSync(join(archiveRoot, archiveKeys[0], 'd3d9.dll.orig'), 'utf8')).toBe('A-ORIG');

    // Disabling + applying in dirB restores dirB's pristine original (never dirA's).
    await h.service.action({ modId: 'gmod', action: 'disable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(dirB, 'd3d9.dll'), 'utf8')).toBe('B-PRISTINE');
    expect(existsSync(join(dirB, 'modlist.txt'))).toBe(false);
  });

  it('never writes originals from the old folder into a new folder (disable + apply after move)', async () => {
    const h = createHarness();
    const dirA = h.gameDir as string;
    const dirB = join(root, 'fresh-empty');
    mkdirSync(dirB, { recursive: true });
    writeFileSync(join(dirA, 'd3d9.dll'), 'A-ORIG');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });

    h.setGameDir(dirB);
    await h.service.action({ modId: 'gmod', action: 'disable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    // dirA's original must not appear in dirB; dirB simply has no d3d9.dll.
    expect(existsSync(join(dirB, 'd3d9.dll'))).toBe(false);
    expect(existsSync(join(dirB, 'modlist.txt'))).toBe(false);
    const originals = JSON.parse(readFileSync(join(h.userData, 'mods', 'originals', 'originals.json'), 'utf8')) as {
      gameDir?: string;
      targets: Record<string, { existed: boolean }>;
    };
    expect(originals.gameDir).toBe(dirB.replace(/[\\/]+$/, '').toLowerCase());
    expect(originals.targets['d3d9.dll']).toEqual({ existed: false });
    expect(h.service.getState().appliedGameDir).toBe(dirB.replace(/[\\/]+$/, '').toLowerCase());
  });

  it('legacy state without appliedGameDir: matching files in the current folder are adopted (stays applied)', async () => {
    const h = createHarness();
    const dirA = h.gameDir as string;
    const dirB = join(root, 'copied-game');
    mkdirSync(dirB, { recursive: true });
    writeFileSync(join(dirA, 'd3d9.dll'), 'A-ORIG');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    // Copy the applied game folder to dirB (identical hashes) and simulate legacy state (no appliedGameDir).
    writeFileSync(join(dirB, 'd3d9.dll'), readFileSync(join(dirA, 'd3d9.dll')));
    writeFileSync(join(dirB, 'modlist.txt'), readFileSync(join(dirA, 'modlist.txt')));
    const legacy: Record<string, unknown> = { ...h.readModsState(), needsApply: false };
    delete legacy.appliedGameDir;
    h.setPersistedMods(legacy);

    h.setGameDir(dirB);
    const state = h.service.getState();
    expect(state.appliedGameDir).toBe(dirB.replace(/[\\/]+$/, '').toLowerCase());
    expect(state.needsApply).toBe(false);
    expect(state.conflicts.some((c) => c.kind === 'game-dir-changed')).toBe(false);
    expect(state.tools.find((t) => t.id === 'gmod')?.applied).toBe(true);
    // Backfill is persisted.
    expect(h.readModsState().appliedGameDir).toBe(dirB.replace(/[\\/]+$/, '').toLowerCase());

    // onGameDirChanged is also happy afterwards (no needsApply flip, no extra event).
    const eventsBefore = h.modsStateEvents().length;
    h.service.onGameDirChanged();
    expect(h.service.getState().needsApply).toBe(false);
    expect(h.modsStateEvents().length).toBe(eventsBefore);
  });

  it('legacy state without appliedGameDir: non-matching files are treated as not applied and flagged', async () => {
    const h = createHarness();
    const dirA = h.gameDir as string;
    const dirB = join(root, 'other-game');
    mkdirSync(dirB, { recursive: true });
    writeFileSync(join(dirA, 'd3d9.dll'), 'A-ORIG');
    writeFileSync(join(dirB, 'd3d9.dll'), 'B-PRISTINE');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    const legacy: Record<string, unknown> = { ...h.readModsState(), needsApply: false };
    delete legacy.appliedGameDir;
    h.setPersistedMods(legacy);

    h.setGameDir(dirB);
    const before = h.service.getState();
    expect(before.appliedGameDir).toBeNull();
    expect(before.tools.find((t) => t.id === 'gmod')?.applied).toBe(false);
    expect(before.conflicts.some((c) => c.kind === 'game-dir-changed')).toBe(true);

    h.service.onGameDirChanged();
    const after = h.service.getState();
    expect(after.needsApply).toBe(true);
    expect(after.conflicts.find((c) => c.kind === 'game-dir-changed')?.message).toMatch(/current: /);
  });

  it('isApplied requires the appliedGameDir to match the current normalized folder (never another folder)', async () => {
    const h = createHarness();
    const dirA = h.gameDir as string;
    const dirB = join(root, 'same-content-other-dir');
    mkdirSync(dirB, { recursive: true });
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    // Identical applied files exist in dirB, but the loadout was applied to dirA.
    writeFileSync(join(dirB, 'd3d9.dll'), readFileSync(join(dirA, 'd3d9.dll')));
    writeFileSync(join(dirB, 'modlist.txt'), readFileSync(join(dirA, 'modlist.txt')));
    h.setGameDir(dirB);
    const state = h.service.getState();
    expect(state.tools.find((t) => t.id === 'gmod')?.applied).toBe(false);
    expect(state.conflicts.some((c) => c.kind === 'game-dir-changed')).toBe(true);
    h.service.onGameDirChanged();
    expect(h.service.getState().needsApply).toBe(true);
  });

  it('restoreBackup rejects backups created for another game folder with game_dir_mismatch', async () => {
    const h = createHarness();
    const dirA = h.gameDir as string;
    const dirB = join(root, 'restore-target');
    mkdirSync(dirB, { recursive: true });
    writeFileSync(join(dirA, 'd3d9.dll'), 'A-ORIG');
    writeFileSync(join(dirB, 'd3d9.dll'), 'B-PRISTINE');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    const backupId = h.service.getState().backups[0].id;

    h.setGameDir(dirB);
    const res = await h.service.restoreBackup({ id: backupId });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('game_dir_mismatch');
    // dirB files are untouched, state unchanged.
    expect(readFileSync(join(dirB, 'd3d9.dll'), 'utf8')).toBe('B-PRISTINE');
    expect(existsSync(join(dirB, 'modlist.txt'))).toBe(false);

    // The same backup restores fine once the game folder is back to dirA.
    h.setGameDir(dirA);
    expect(await h.service.restoreBackup({ id: backupId })).toEqual({ ok: true });
    expect(readFileSync(join(dirA, 'd3d9.dll'), 'utf8')).toBe('A-ORIG');
    expect(h.readModsState().appliedGameDir).toBeNull();
    expect(h.service.getState().appliedGameDir).toBeNull();
  });

  it('normalizes game folder paths (absolute, lowercase, no trailing slash)', () => {
    const a = normalizeGameDirPath(join(root, 'Games', 'Guild Wars'));
    expect(a).toBe(join(root, 'Games', 'Guild Wars').replace(/[\\/]+$/, '').toLowerCase());
    expect(normalizeGameDirPath(`${join(root, 'Games', 'Guild Wars')}${'/'}`)).toBe(a);
    expect(a).not.toMatch(/[\\/]$/);
    expect(normalizeGameDirPath('')).toBe('');
  });
});

describe('modsService - review regressions (game folder ownership)', () => {
  function restartService(h: Harness, gameDir: string) {
    const log = fakeLogger();
    const { events, emit } = captureEmit();
    const stateStore = new StateStore({ userDataPath: h.userData, logger: log });
    stateStore.init();
    const info: GameInstallInfo = {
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
    const service = new ModsService({
      userDataPath: h.userData,
      stateStore,
      detect: { getCached: () => info, detectInstall: () => info },
      getGameStatus: () => ({
        state: 'stopped',
        pid: null,
        executablePath: null,
        startedAt: null,
        external: false,
        characterName: null,
        autoRestarts: 0,
      }),
      isGameProcessRunning: () => false,
      emit,
      logger: log,
      now: () => new Date('2026-12-24T12:05:00.000Z'),
    });
    service.init();
    return { service, events, stateStore };
  }

  it('P1-1: applies with no file-writing mods never flag game-dir-changed, not even on next startup', async () => {
    // (a) No mods enabled at all.
    const h = createHarness();
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    let state = h.service.getState();
    expect(state.needsApply).toBe(false);
    expect(state.conflicts.some((c) => c.kind === 'game-dir-changed')).toBe(false);
    expect(state.appliedGameDir).toBe((h.gameDir as string).replace(/[\\/]+$/, '').toLowerCase());
    expect(h.readModsState().appliedHashes).toEqual({});

    const restart1 = restartService(h, h.gameDir as string);
    restart1.service.onGameDirChanged();
    expect(restart1.service.getState().needsApply).toBe(false);
    expect(restart1.service.getState().conflicts.some((c) => c.kind === 'game-dir-changed')).toBe(false);

    // (b) Disabling the last proxy + Apply (restores the original, writes no owned payload).
    const h2 = createHarness();
    writeFileSync(join(h2.gameDir as string, 'd3d9.dll'), 'ORIG');
    h2.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h2.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h2.service.applyLoadout()).toEqual({ ok: true });
    await h2.service.action({ modId: 'gmod', action: 'disable' });
    expect(await h2.service.applyLoadout()).toEqual({ ok: true });
    const afterDisable = h2.readModsState();
    expect(afterDisable.appliedHashes).toEqual({});
    expect(afterDisable.modlistHash).toBeNull();
    expect(afterDisable.needsApply).toBe(false);
    expect(h2.service.getState().conflicts.some((c) => c.kind === 'game-dir-changed')).toBe(false);
    const restart2 = restartService(h2, h2.gameDir as string);
    restart2.service.onGameDirChanged();
    expect(restart2.service.getState().needsApply).toBe(false);
    expect(restart2.service.getState().conflicts.some((c) => c.kind === 'game-dir-changed')).toBe(false);

    // (c) GWToolbox-only apply (loader needs no managed files).
    const h3 = createHarness();
    h3.seedTool('gwtoolbox', { [TOOL_DEFINITIONS.gwtoolbox.payloadFile]: pe32(16, 'T') });
    await h3.service.action({ modId: 'gwtoolbox', action: 'enable' });
    expect(await h3.service.applyLoadout()).toEqual({ ok: true });
    expect(h3.service.getState().conflicts.some((c) => c.kind === 'game-dir-changed')).toBe(false);
    expect(h3.readModsState().appliedGameDir).toBe((h3.gameDir as string).replace(/[\\/]+$/, '').toLowerCase());
    h3.service.onGameDirChanged();
    expect(h3.service.getState().needsApply).toBe(false);
    const restart3 = restartService(h3, h3.gameDir as string);
    restart3.service.onGameDirChanged();
    expect(restart3.service.getState().needsApply).toBe(false);
    expect(restart3.service.getState().conflicts.some((c) => c.kind === 'game-dir-changed')).toBe(false);
  });

  it('P1-2: archive failure aborts Apply before originals or game files are replaced', async () => {
    const h = createHarness();
    const dirA = h.gameDir as string;
    const dirB = join(root, 'new-game');
    mkdirSync(dirB, { recursive: true });
    writeFileSync(join(dirA, 'd3d9.dll'), 'A-ORIG');
    writeFileSync(join(dirB, 'd3d9.dll'), 'B-ORIG');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    const origsPath = join(h.userData, 'mods', 'originals', 'originals.json');
    const origFile = join(h.userData, 'mods', 'originals', 'd3d9.dll.orig');
    const origManifestBefore = readFileSync(origsPath, 'utf8');
    expect(readFileSync(origFile, 'utf8')).toBe('A-ORIG');

    h.setGameDir(dirB);
    h.setBeforeArchiveCopy(() => {
      throw new Error('disk full (archive)');
    });
    const applyRes = await h.service.applyLoadout();
    expect(applyRes.ok).toBe(false);
    expect(applyRes.error).toMatch(/Failed to archive existing originals: .*disk full/);
    // dirB untouched, dirA's live originals/manifest untouched, state still points at dirA.
    expect(readFileSync(join(dirB, 'd3d9.dll'), 'utf8')).toBe('B-ORIG');
    expect(existsSync(join(dirB, 'modlist.txt'))).toBe(false);
    expect(readFileSync(origsPath, 'utf8')).toBe(origManifestBefore);
    expect(readFileSync(origFile, 'utf8')).toBe('A-ORIG');
    expect(existsSync(join(h.userData, 'backups', 'mods'))).toBe(true);
    expect(h.readModsState().appliedGameDir).toBe(dirA.replace(/[\\/]+$/, '').toLowerCase());

    // Once archiving works again the apply succeeds: dirA originals archived, dirB captured fresh.
    h.setBeforeArchiveCopy(null);
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(readFileSync(join(dirB, 'd3d9.dll')).equals(GMOD_DLL)).toBe(true);
    const archiveRoot = join(h.userData, 'mods', 'originals', 'archive');
    expect(readdirSync(archiveRoot)).toHaveLength(1);
    expect(readFileSync(join(h.userData, 'mods', 'originals', 'd3d9.dll.orig'), 'utf8')).toBe('B-ORIG');
  });

  it('P1-2: archive failure aborts restoreBackup before game files or originals are touched', async () => {
    const h = createHarness();
    const dirA = h.gameDir as string;
    const dirB = join(root, 'stage-b');
    mkdirSync(dirB, { recursive: true });
    writeFileSync(join(dirA, 'd3d9.dll'), 'A-ORIG');
    writeFileSync(join(dirB, 'd3d9.dll'), 'B-ORIG');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    const backupId = h.service.getState().backups[0].id; // backup from dirA

    // Apply in dirB -> active originals now belong to dirB (dirA originals archived).
    h.setGameDir(dirB);
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    h.advanceClock(1000);
    const origsPath = join(h.userData, 'mods', 'originals', 'originals.json');
    const origFile = join(h.userData, 'mods', 'originals', 'd3d9.dll.orig');
    const origManifestBefore = readFileSync(origsPath, 'utf8');
    expect(readFileSync(origFile, 'utf8')).toBe('B-ORIG');
    const dirAGameBefore = readFileSync(join(dirA, 'd3d9.dll'));
    const dirAModlistBefore = existsSync(join(dirA, 'modlist.txt')) ? readFileSync(join(dirA, 'modlist.txt')) : null;
    const stateBefore = JSON.stringify(h.readModsState());

    // Back to dirA: the dirA backup matches the folder, but dirB's originals must be archived first.
    h.setGameDir(dirA);
    h.setBeforeArchiveCopy(() => {
      throw new Error('archive locked');
    });
    const res = await h.service.restoreBackup({ id: backupId });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Failed to archive existing originals: .*archive locked/);
    expect(readFileSync(join(dirA, 'd3d9.dll')).equals(dirAGameBefore)).toBe(true);
    expect(existsSync(join(dirA, 'modlist.txt'))).toBe(dirAModlistBefore !== null);
    if (dirAModlistBefore !== null) expect(readFileSync(join(dirA, 'modlist.txt')).equals(dirAModlistBefore)).toBe(true);
    expect(readFileSync(origsPath, 'utf8')).toBe(origManifestBefore);
    expect(readFileSync(origFile, 'utf8')).toBe('B-ORIG');
    expect(JSON.stringify(h.readModsState())).toBe(stateBefore);

    // With archiving working the restore completes.
    h.setBeforeArchiveCopy(null);
    expect(await h.service.restoreBackup({ id: backupId })).toEqual({ ok: true });
    expect(readFileSync(join(dirA, 'd3d9.dll'), 'utf8')).toBe('A-ORIG');
  });

  it('P2-5: legacy backup without gameDir is rejected after a folder change, still restorable in the unchanged folder', async () => {
    const h = createHarness();
    const dirA = h.gameDir as string;
    const dirB = join(root, 'moved-legacy');
    mkdirSync(dirB, { recursive: true });
    writeFileSync(join(dirA, 'd3d9.dll'), 'A-ORIG');
    writeFileSync(join(dirB, 'd3d9.dll'), 'B-PRISTINE');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    const backupId = h.service.getState().backups[0].id;
    // Pre-upgrade copy of the snapshot: same files, manifest without gameDir.
    const legacyId = 'legacy-backup-1';
    const srcDir = join(h.userData, 'backups', 'mods', backupId);
    const legacyDir = join(h.userData, 'backups', 'mods', legacyId);
    mkdirSync(legacyDir, { recursive: true });
    const manifest = JSON.parse(readFileSync(join(srcDir, 'manifest.json'), 'utf8')) as Record<string, unknown>;
    for (const file of Array.isArray(manifest.files) ? (manifest.files as string[]) : []) {
      if (existsSync(join(srcDir, file))) writeFileSync(join(legacyDir, file), readFileSync(join(srcDir, file)));
    }
    delete manifest.gameDir;
    manifest.id = legacyId;
    writeFileSync(join(legacyDir, 'manifest.json'), JSON.stringify(manifest), 'utf8');

    // Folder changed -> the legacy snapshot is rejected with the same game_dir_mismatch code.
    h.setGameDir(dirB);
    const rejected = await h.service.restoreBackup({ id: legacyId });
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toContain('game_dir_mismatch');
    expect(readFileSync(join(dirB, 'd3d9.dll'), 'utf8')).toBe('B-PRISTINE');
    expect(existsSync(join(dirB, 'modlist.txt'))).toBe(false);

    // Also rejected for legacy applied state (no appliedGameDir) whose files do not match dirB.
    const legacyState: Record<string, unknown> = { ...h.readModsState(), needsApply: false };
    delete legacyState.appliedGameDir;
    h.setPersistedMods(legacyState);
    expect((await h.service.restoreBackup({ id: legacyId })).ok).toBe(false);
    expect(readFileSync(join(dirB, 'd3d9.dll'), 'utf8')).toBe('B-PRISTINE');

    // Restore the real applied state, go back to dirA (unchanged folder) -> legacy snapshot restores.
    const applied = { ...legacyState, appliedGameDir: dirA.replace(/[\\/]+$/, '').toLowerCase(), needsApply: false };
    h.setPersistedMods(applied);
    h.setGameDir(dirA);
    expect(await h.service.restoreBackup({ id: legacyId })).toEqual({ ok: true });
    expect(readFileSync(join(dirA, 'd3d9.dll'), 'utf8')).toBe('A-ORIG');
  });

  it('P2-6: moving to a folder that already contains an identical proxy DLL captures it as original', async () => {
    const h = createHarness();
    const dirA = h.gameDir as string;
    const dirB = join(root, 'preloaded-game');
    mkdirSync(dirB, { recursive: true });
    writeFileSync(join(dirA, 'd3d9.dll'), 'A-ORIG');
    writeFileSync(join(dirB, 'd3d9.dll'), GMOD_DLL); // identical bytes to the proxy payload
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });

    h.setGameDir(dirB);
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    const originals = JSON.parse(readFileSync(join(h.userData, 'mods', 'originals', 'originals.json'), 'utf8')) as {
      gameDir?: string;
      targets: Record<string, { existed: boolean; hash?: string; backupFile?: string }>;
    };
    expect(originals.gameDir).toBe(dirB.replace(/[\\/]+$/, '').toLowerCase());
    // The pre-existing DLL in the new folder is recorded as that folder's original (existed: true).
    expect(originals.targets['d3d9.dll']).toMatchObject({ existed: true, hash: sha256(GMOD_DLL), backupFile: 'original' });
    expect(readFileSync(join(h.userData, 'mods', 'originals', 'd3d9.dll.orig')).equals(GMOD_DLL)).toBe(true);

    // Disabling restores/preserves the captured original instead of deleting the file.
    await h.service.action({ modId: 'gmod', action: 'disable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });
    expect(existsSync(join(dirB, 'd3d9.dll'))).toBe(true);
    expect(readFileSync(join(dirB, 'd3d9.dll')).equals(GMOD_DLL)).toBe(true);
    expect(existsSync(join(dirB, 'modlist.txt'))).toBe(false);
  });

  it('P2-7: failed restore persistence rolls back .orig bytes, manifest, game files and state', async () => {
    const h = createHarness();
    const game = h.gameDir as string;
    writeFileSync(join(game, 'd3d9.dll'), 'ORIG-D3D9');
    h.seedTool('gmod', { 'gMod.dll': GMOD_DLL });
    await h.service.action({ modId: 'gmod', action: 'enable' });
    expect(await h.service.applyLoadout()).toEqual({ ok: true });

    const addBackup = (id: string, d3d9: string, dsound: string): void => {
      const backupDir = join(h.userData, 'backups', 'mods', id);
      mkdirSync(backupDir, { recursive: true });
      writeFileSync(join(backupDir, 'd3d9.dll'), d3d9);
      writeFileSync(join(backupDir, 'dsound.dll'), dsound);
      writeFileSync(
        join(backupDir, 'manifest.json'),
        JSON.stringify({
          id,
          createdAt: '2026-12-24T12:00:00.000Z',
          files: ['d3d9.dll', 'dsound.dll'],
          existed: { 'd3d9.dll': true, 'dsound.dll': true, 'modlist.txt': false },
          // Hardened-style manifest (no legacy fail-safe): restored files become the new originals.
          ownedHashes: {},
        }),
        'utf8',
      );
    };
    // First restore establishes dsound.dll.orig = DSOUND-A (its first captured original).
    addBackup('crafted-a', 'A-D3D9', 'DSOUND-A');
    expect(await h.service.restoreBackup({ id: 'crafted-a' })).toEqual({ ok: true });
    const origDir = join(h.userData, 'mods', 'originals');
    expect(readFileSync(join(origDir, 'dsound.dll.orig'), 'utf8')).toBe('DSOUND-A');
    expect(readFileSync(join(game, 'd3d9.dll'), 'utf8')).toBe('A-D3D9');
    expect(readFileSync(join(game, 'dsound.dll'), 'utf8')).toBe('DSOUND-A');

    const origManifestBefore = readFileSync(join(origDir, 'originals.json'), 'utf8');
    const origD3dBefore = readFileSync(join(origDir, 'd3d9.dll.orig'));
    const origDsoundBefore = readFileSync(join(origDir, 'dsound.dll.orig'));
    const gameD3dBefore = readFileSync(join(game, 'd3d9.dll'));
    const gameDsoundBefore = readFileSync(join(game, 'dsound.dll'));
    const stateBefore = JSON.stringify(h.readModsState());

    // Second restore would overwrite d3d9.dll (game) and dsound.dll.orig (new original) — fail the
    // state.json persist step after the originals were rebuilt.
    addBackup('crafted-b', 'B-D3D9', 'DSOUND-B');
    h.setPersistFailure(() => true);
    const res = await h.service.restoreBackup({ id: 'crafted-b' });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Failed to restore backup/);
    h.setPersistFailure(null);

    // Game files, .orig bytes, manifest and state are all exactly as before the failed restore.
    expect(readFileSync(join(game, 'd3d9.dll')).equals(gameD3dBefore)).toBe(true);
    expect(readFileSync(join(game, 'dsound.dll')).equals(gameDsoundBefore)).toBe(true);
    expect(existsSync(join(game, 'modlist.txt'))).toBe(false);
    expect(readFileSync(join(origDir, 'originals.json'), 'utf8')).toBe(origManifestBefore);
    expect(readFileSync(join(origDir, 'd3d9.dll.orig')).equals(origD3dBefore)).toBe(true);
    expect(readFileSync(join(origDir, 'dsound.dll.orig')).equals(origDsoundBefore)).toBe(true);
    expect(JSON.stringify(h.readModsState())).toBe(stateBefore);

    // Without the injected failure the restore succeeds and captures the restored dsound as original.
    expect(await h.service.restoreBackup({ id: 'crafted-b' })).toEqual({ ok: true });
    expect(readFileSync(join(game, 'd3d9.dll'), 'utf8')).toBe('B-D3D9');
    expect(readFileSync(join(game, 'dsound.dll'), 'utf8')).toBe('DSOUND-B');
    expect(readFileSync(join(origDir, 'dsound.dll.orig'), 'utf8')).toBe('DSOUND-B');
  });
});

describe('modsService - GWToolbox.exe binary verification status', () => {
  it('verifies an installed GWToolbox.exe with the default verifier (unsigned fake PE32 fixture)', () => {
    const h = createHarness();
    h.seedTool('gwtoolbox', { 'GWToolbox.exe': TOOLBOX_EXE });
    const tool = h.tool('gwtoolbox');
    expect(tool.installed).toBe(true);
    expect(tool.peValid).toBe(true);
    expect(tool.signatureStatus).toBe('unsigned');
    expect(tool.signerSubject).toBeNull();
    expect(tool.sha256).toBe(sha256(TOOLBOX_EXE));
    expect(tool.error).toBeNull();
    // Fields stay limited to the gwtoolbox tool entry.
    expect(h.tool('reshade').signatureStatus).toBeUndefined();
    expect(h.tool('reshade').sha256).toBeUndefined();
  });

  it('reports an invalid PE through ModToolInfo.error and still hashes the file (unsigned/unknown never error)', () => {
    const h = createHarness();
    const bad = Buffer.from('not a PE executable at all'.padEnd(128, '!'));
    h.seedTool('gwtoolbox', { 'GWToolbox.exe': bad });
    const tool = h.tool('gwtoolbox');
    expect(tool.peValid).toBe(false);
    expect(tool.signatureStatus).toBe('unknown');
    expect(tool.sha256).toBe(sha256(bad));
    expect(tool.error).toMatch(/^GWToolbox\.exe verification failed: /);
    expect(tool.error).toMatch(/MZ header/);
    // The tool still reports installed=true; nothing crashes or blocks the rest of the state.
    expect(tool.installed).toBe(true);

    // x64 binary is reported as invalid too.
    const h2 = createHarness();
    h2.seedTool('gwtoolbox', { 'GWToolbox.exe': pe64() });
    const x64Tool = h2.tool('gwtoolbox');
    expect(x64Tool.peValid).toBe(false);
    expect(x64Tool.error).toMatch(/64-bit/);
  });

  it('surfaces injected verification results (signatureStatus, signerSubject, sha256) and never errors for unsigned/unknown/invalid signature status', () => {
    const cases: Array<{ status: 'valid' | 'unsigned' | 'invalid' | 'unknown'; subject: string | null }> = [
      { status: 'valid', subject: 'CN=GWToolbox++, O=GWToolbox' },
      { status: 'unsigned', subject: null },
      { status: 'invalid', subject: null },
      { status: 'unknown', subject: null },
    ];
    for (const c of cases) {
      const h = createHarness({
        verifyGWToolbox: () => ({
          sha256: 'ab'.repeat(32),
          peValid: true,
          peError: null,
          signatureStatus: c.status,
          signerSubject: c.subject,
        }),
      });
      h.seedTool('gwtoolbox', { 'GWToolbox.exe': TOOLBOX_EXE });
      const tool = h.tool('gwtoolbox');
      expect(tool).toMatchObject({
        signatureStatus: c.status,
        signerSubject: c.subject,
        sha256: 'ab'.repeat(32),
        peValid: true,
        error: null,
      });
    }
  });

  it('keeps an existing action error when verification also fails, and wraps verifier exceptions safely', () => {
    const h = createHarness({
      verifyGWToolbox: () => {
        throw new Error('verifier blew up');
      },
    });
    h.seedTool('gwtoolbox', { 'GWToolbox.exe': TOOLBOX_EXE });
    const tool = h.tool('gwtoolbox');
    expect(tool.peValid).toBe(false);
    expect(tool.signatureStatus).toBe('unknown');
    expect(tool.sha256).toBeNull();
    expect(tool.error).toContain('Unable to verify GWToolbox.exe: verifier blew up');
    // getState keeps working for repeated polls.
    expect(h.service.getState().tools).toHaveLength(5);
  });
});
