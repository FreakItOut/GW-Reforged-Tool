import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import type { GWToolboxSignatureStatus } from '@shared/contracts';

/** Result of verifying the installed `GWToolbox.exe`. */
export interface GWToolboxBinaryVerification {
  /** Lowercase hex SHA-256 of the file, or null when unreadable. */
  sha256: string | null;
  /** True when the file is a valid 32-bit (x86) PE32 image. */
  peValid: boolean;
  /** Human-readable PE problem when `peValid === false`. */
  peError: string | null;
  signatureStatus: GWToolboxSignatureStatus;
  signerSubject: string | null;
}

export interface AuthenticodeResult {
  status: string;
  subject: string | null;
}

export type AuthenticodeRunner = (filePath: string) => AuthenticodeResult | null;

export interface GWToolboxVerifierOptions {
  /** Platform override for tests (default `process.platform`). */
  platform?: string;
  /** Authenticode runner override; `null` disables PowerShell (always `unknown` for signed files). */
  runAuthenticode?: AuthenticodeRunner | null;
  /** PowerShell timeout (default 8000 ms). */
  timeoutMs?: number;
  /** Maximum cached path entries (default 32, LRU-ish insertion order eviction). */
  maxCacheEntries?: number;
}

export type GWToolboxBinaryVerifier = (filePath: string) => GWToolboxBinaryVerification;

function unknownVerification(peValid: boolean, peError: string | null, sha256: string | null): GWToolboxBinaryVerification {
  return { sha256, peValid, peError, signatureStatus: 'unknown', signerSubject: null };
}

/** Stream a file through SHA-256 (1 MiB chunks); null on any read error. */
export function sha256FileHex(filePath: string): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, 'r');
    const hash = createHash('sha256');
    const buf = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      hash.update(buf.subarray(0, n));
    }
    return hash.digest('hex');
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

export interface ToolPeInspection {
  peValid: boolean;
  peError: string | null;
  /** True when the PE32 optional header advertises a non-empty certificate table. */
  hasEmbeddedSignature: boolean;
}

/**
 * Inspect a Windows executable: MZ/PE headers, x86 machine (0x14c), PE32 magic (0x10b) and the
 * optional-header certificate-table entry (data directory index 4).
 */
export function inspectToolPe(filePath: string): ToolPeInspection {
  let fd: number | null = null;
  try {
    let size: number;
    try {
      size = statSync(filePath).size;
    } catch {
      return { peValid: false, peError: 'File not found', hasEmbeddedSignature: false };
    }
    if (size < 0x40) return { peValid: false, peError: 'File is too small to be a PE file', hasEmbeddedSignature: false };
    fd = openSync(filePath, 'r');
    const readAt = (offset: number, length: number): Buffer | null => {
      if (offset < 0 || length < 0 || offset + length > size) return null;
      const buf = Buffer.alloc(length);
      const n = readSync(fd as number, buf, 0, length, offset);
      return n === length ? buf : null;
    };
    const dos = readAt(0, 0x40);
    if (!dos) return { peValid: false, peError: 'Unable to read the DOS header', hasEmbeddedSignature: false };
    if (dos[0] !== 0x4d || dos[1] !== 0x5a) {
      return { peValid: false, peError: 'Not a valid Windows PE file (missing MZ header)', hasEmbeddedSignature: false };
    }
    const peOffset = dos.readUInt32LE(0x3c);
    if (peOffset < 0x40 || peOffset > 64 * 1024 * 1024) {
      return { peValid: false, peError: 'Invalid PE header offset', hasEmbeddedSignature: false };
    }
    if (peOffset + 24 > size) {
      return { peValid: false, peError: 'Invalid PE header offset (out of bounds)', hasEmbeddedSignature: false };
    }
    const pe = readAt(peOffset, 24);
    if (!pe) return { peValid: false, peError: 'Unable to read the PE header', hasEmbeddedSignature: false };
    if (pe[0] !== 0x50 || pe[1] !== 0x45 || pe[2] !== 0x00 || pe[3] !== 0x00) {
      return { peValid: false, peError: 'Not a valid Windows PE file (missing PE signature)', hasEmbeddedSignature: false };
    }
    const machine = pe.readUInt16LE(4);
    if (machine === 0x8664) {
      return {
        peValid: false,
        peError: '64-bit (x64) executable is not supported; GWToolbox++ requires a 32-bit (x86) executable',
        hasEmbeddedSignature: false,
      };
    }
    if (machine !== 0x014c) {
      return {
        peValid: false,
        peError: `Unsupported PE machine type 0x${machine.toString(16).padStart(4, '0')} (expected x86 0x014c)`,
        hasEmbeddedSignature: false,
      };
    }
    const optionalSize = pe.readUInt16LE(20);
    const optionalOffset = peOffset + 24;
    if (optionalSize < 2 || optionalOffset + optionalSize > size) {
      // Minimal/stub PE32 without a full optional header: valid x86 image, no certificate table.
      return { peValid: true, peError: null, hasEmbeddedSignature: false };
    }
    const opt = readAt(optionalOffset, Math.min(optionalSize, 256));
    if (!opt || opt.length < 2) return { peValid: true, peError: null, hasEmbeddedSignature: false };
    const magic = opt.readUInt16LE(0);
    if (magic === 0x20b) {
      return {
        peValid: false,
        peError: 'PE32+ (64-bit) executable is not supported; GWToolbox++ requires PE32 (x86)',
        hasEmbeddedSignature: false,
      };
    }
    if (magic !== 0x10b) {
      return {
        peValid: false,
        peError: `Unsupported optional header magic 0x${magic.toString(16)} (expected PE32 0x10b)`,
        hasEmbeddedSignature: false,
      };
    }
    let hasEmbeddedSignature = false;
    // PE32 data directories: NumberOfRvaAndSizes at +92, entries start at +96, security is #4.
    if (optionalSize >= 136 && opt.length >= 136) {
      const numberOfRvaAndSizes = opt.readUInt32LE(92);
      const securitySize = opt.readUInt32LE(96 + 4 * 8 + 4);
      const securityOffset = opt.readUInt32LE(96 + 4 * 8);
      hasEmbeddedSignature = numberOfRvaAndSizes > 4 && securityOffset > 0 && securitySize > 0;
    }
    return { peValid: true, peError: null, hasEmbeddedSignature };
  } catch (err) {
    return {
      peValid: false,
      peError: `Unable to read file: ${err instanceof Error ? err.message : String(err)}`,
      hasEmbeddedSignature: false,
    };
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

/** Map `Get-AuthenticodeSignature` Status strings to the UI-facing union. */
export function mapAuthenticodeStatus(status: string | null | undefined): GWToolboxSignatureStatus {
  if (typeof status !== 'string') return 'unknown';
  switch (status.trim().toLowerCase()) {
    case 'valid':
      return 'valid';
    case 'notsigned':
      return 'unsigned';
    case 'hashmismatch':
    case 'nottrusted':
      return 'invalid';
    default:
      return 'unknown';
  }
}

/**
 * Default Authenticode runner: Windows PowerShell `Get-AuthenticodeSignature` with a short
 * timeout and JSON output. The file path is passed via environment variable (no interpolation).
 * Returns null when PowerShell is missing, times out or emits unparsable output.
 */
export function createPowerShellAuthenticodeRunner(timeoutMs = 8000): AuthenticodeRunner {
  return (filePath: string): AuthenticodeResult | null => {
    try {
      const script =
        "$ErrorActionPreference='Stop'; $s = Get-AuthenticodeSignature -LiteralPath $env:GW_VERIFY_PATH; " +
        "[pscustomobject]@{ Status = [string]$s.Status; Subject = if ($s.SignerCertificate) { $s.SignerCertificate.Subject } else { $null } } | ConvertTo-Json -Compress";
      const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        timeout: typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 8000,
        windowsHide: true,
        encoding: 'utf8',
        env: { ...process.env, GW_VERIFY_PATH: filePath },
      });
      if (res.error || res.status !== 0) return null;
      const stdout = typeof res.stdout === 'string' ? res.stdout.trim() : '';
      if (stdout.length === 0) return null;
      const parsed: unknown = JSON.parse(stdout);
      if (!parsed || typeof parsed !== 'object') return null;
      const rec = parsed as { Status?: unknown; Subject?: unknown };
      const rawStatus = typeof rec.Status === 'string' ? rec.Status : '';
      const subject =
        typeof rec.Subject === 'string' && rec.Subject.trim().length > 0 ? rec.Subject.trim() : null;
      return { status: rawStatus, subject };
    } catch {
      return null;
    }
  };
}

/**
 * Verify `GWToolbox.exe`: SHA-256, PE32/x86 header and Authenticode status.
 * - Invalid PE → `peValid: false`, `signatureStatus: 'unknown'` (reported via ModToolInfo.error).
 * - Valid PE without a certificate table → `unsigned` (no PowerShell spawn needed).
 * - Valid PE with a certificate table → PowerShell Authenticode check on win32; `unknown` when
 *   unavailable (non-Windows, PowerShell missing/timeout/unparsable). Never throws.
 */
export function verifyGWToolboxBinary(
  filePath: string,
  options: GWToolboxVerifierOptions = {},
): GWToolboxBinaryVerification {
  const sha256 = sha256FileHex(filePath);
  const pe = inspectToolPe(filePath);
  if (!pe.peValid) {
    return { sha256, peValid: false, peError: pe.peError, signatureStatus: 'unknown', signerSubject: null };
  }
  if (!pe.hasEmbeddedSignature) {
    return { sha256, peValid: true, peError: null, signatureStatus: 'unsigned', signerSubject: null };
  }
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') {
    return unknownVerification(true, null, sha256);
  }
  const runner =
    options.runAuthenticode === undefined
      ? createPowerShellAuthenticodeRunner(options.timeoutMs)
      : options.runAuthenticode;
  if (!runner) return unknownVerification(true, null, sha256);
  let result: AuthenticodeResult | null = null;
  try {
    result = runner(filePath);
  } catch {
    result = null;
  }
  if (!result) return unknownVerification(true, null, sha256);
  return {
    sha256,
    peValid: true,
    peError: null,
    signatureStatus: mapAuthenticodeStatus(result.status),
    signerSubject: typeof result.subject === 'string' && result.subject.length > 0 ? result.subject : null,
  };
}

/**
 * Create a cached verifier keyed by file path + mtime + size so repeated `getState()` polls do
 * not re-hash or respawn PowerShell for an unchanged `GWToolbox.exe`.
 */
export function createGWToolboxVerifier(options: GWToolboxVerifierOptions = {}): GWToolboxBinaryVerifier {
  const cache = new Map<string, { mtimeMs: number; size: number; result: GWToolboxBinaryVerification }>();
  const maxEntries = Math.max(1, options.maxCacheEntries ?? 32);
  return (filePath: string): GWToolboxBinaryVerification => {
    let stat: { mtimeMs: number; size: number };
    try {
      const s = statSync(filePath);
      stat = { mtimeMs: s.mtimeMs, size: s.size };
    } catch {
      return {
        sha256: null,
        peValid: false,
        peError: 'File not found',
        signatureStatus: 'unknown',
        signerSubject: null,
      };
    }
    const key = process.platform === 'win32' ? filePath.toLowerCase() : filePath;
    const hit = cache.get(key);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
      return { ...hit.result };
    }
    const result = verifyGWToolboxBinary(filePath, options);
    cache.delete(key);
    cache.set(key, { mtimeMs: stat.mtimeMs, size: stat.size, result });
    if (cache.size > maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    return { ...result };
  };
}
