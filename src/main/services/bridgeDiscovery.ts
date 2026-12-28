import { readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { BridgeHealth } from '@shared/contracts';
import { isPlainObject } from '@shared/domain/util';
import { normalizeBridgeHealth } from './bridgeNormalize';

export interface BridgeDiscoveryInfo {
  path: string;
  fileName: string;
  pid: number;
  port: number;
  token: string;
  protocol: number;
  bridgeVersion: string;
  gwcaVersion: string | null;
  startedAt: string | null;
}

export interface BridgeDiscoveryFile {
  path: string;
  info: BridgeDiscoveryInfo | null;
  /** A well-formed discovery file from a newer bridge protocol: keep it, but do not use/delete it. */
  unsupported?: boolean;
}

const DISCOVERY_FILE_RE = /^bridge-(\d+)\.json$/i;
const DISCOVERY_TMP_RE = /^\.?bridge-\d+\.[0-9a-f]+\.tmp$/i;

/** Age after which leftover atomic-write temp files (crashed writers) are considered stale. */
export const STALE_DISCOVERY_TMP_MS = 60_000;

/** Resolve the bridge discovery directory (`GW_REFORGED_BRIDGE_DIR` or default LOCALAPPDATA path). */
export function resolveBridgeDiscoveryDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.GW_REFORGED_BRIDGE_DIR;
  if (typeof override === 'string' && override.trim().length > 0) return override.trim();
  const local = env.LOCALAPPDATA;
  if (typeof local === 'string' && local.trim().length > 0) {
    return join(local.trim(), 'GW Reforged Tool', 'bridge');
  }
  const home = env.HOME ?? env.USERPROFILE;
  if (typeof home === 'string' && home.trim().length > 0) {
    return join(home.trim(), '.gw-reforged-tool', 'bridge');
  }
  return join(process.cwd(), 'bridge');
}

/** Parse and validate a discovery JSON object. Returns null for invalid shapes. */
export function parseBridgeDiscovery(raw: unknown, path: string, fileName: string): BridgeDiscoveryInfo | null {
  if (!isPlainObject(raw)) return null;
  const pid = raw.pid;
  const port = raw.port;
  const token = raw.token;
  const protocol = raw.protocol;
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return null;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (typeof token !== 'string' || token.trim().length === 0) return null;
  if (protocol !== 1) return null;
  const bridgeVersion = typeof raw.bridgeVersion === 'string' && raw.bridgeVersion.length > 0 ? raw.bridgeVersion : 'unknown';
  const gwcaVersion = typeof raw.gwcaVersion === 'string' && raw.gwcaVersion.length > 0 ? raw.gwcaVersion : null;
  const startedAt = typeof raw.startedAt === 'string' && raw.startedAt.length > 0 ? raw.startedAt : null;
  return { path, fileName, pid, port, token, protocol, bridgeVersion, gwcaVersion, startedAt };
}

/**
 * Read discovery candidates from `dir` (only `bridge-*.json` files). Invalid/malformed files are
 * reported with `info:null` so callers can ignore or clean them.
 */
export function readBridgeDiscoveryFiles(dir: string): BridgeDiscoveryFile[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  const files: BridgeDiscoveryFile[] = [];
  for (const fileName of entries) {
    if (!DISCOVERY_FILE_RE.test(fileName)) continue;
    const path = join(dir, fileName);
    try {
      const text = readFileSync(path, 'utf8');
      const raw: unknown = JSON.parse(text);
      if (isPlainObject(raw) && typeof raw.protocol === 'number' && Number.isInteger(raw.protocol) && raw.protocol > 1) {
        // Future protocol: never delete it as stale; simply ignore it until the client supports it.
        files.push({ path, info: null, unsupported: true });
        continue;
      }
      files.push({ path, info: parseBridgeDiscovery(raw, path, fileName) });
    } catch {
      files.push({ path, info: null });
    }
  }
  return files;
}

/**
 * Remove stale `.bridge-<pid>.<hex>.tmp` leftovers from crashed atomic discovery writes.
 * These temp files can contain the discovery token; they are deleted without being read or logged.
 * Fresh temp files are kept so an in-progress write of another bridge instance is not disturbed.
 */
export function cleanupStaleDiscoveryTemps(
  dir: string,
  maxAgeMs = STALE_DISCOVERY_TMP_MS,
  nowMs = Date.now(),
): number {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const fileName of entries) {
    if (!DISCOVERY_TMP_RE.test(fileName)) continue;
    const path = join(dir, fileName);
    try {
      const modified = statSync(path).mtimeMs;
      if (nowMs - modified >= maxAgeMs) {
        unlinkSync(path);
        removed += 1;
      }
    } catch {
      /* ignore transient/stat errors */
    }
  }
  return removed;
}

/** Best-effort removal of a stale discovery file (never throws). */
export function removeDiscoveryFile(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    /* ignore */
  }
}

/** Validate a `/api/v1/health` response; preserves `ok:false` + error for the status error state. */
export function parseBridgeHealthResponse(raw: unknown): (BridgeHealth & { ok: boolean; error: string | null }) | null {
  const health = normalizeBridgeHealth(raw);
  if (!health) return null;
  if (health.protocol !== 1) return null;
  return health;
}
