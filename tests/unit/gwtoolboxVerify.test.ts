import { createHash } from 'node:crypto';
import { mkdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createGWToolboxVerifier,
  inspectToolPe,
  mapAuthenticodeStatus,
  sha256FileHex,
  verifyGWToolboxBinary,
  type AuthenticodeRunner,
} from '../../src/main/services/gwtoolboxSignature';
import { makeTempDir, removeTempDir } from './helpers';

let dir: string;

beforeEach(() => {
  dir = makeTempDir('gwrt-gwt-verify-');
});

afterEach(() => {
  removeTempDir(dir);
});

interface PeFixtureOptions {
  machine?: number;
  magic?: number;
  optionalSize?: number;
  cert?: { offset: number; size: number } | null;
  extra?: number;
  marker?: number;
}

/** Build a synthetic PE image header (DOS + PE + COFF + optional header). */
function peFixture(options: PeFixtureOptions = {}): Buffer {
  const optionalSize = options.optionalSize ?? 224;
  const peOffset = 0x80;
  const optOffset = peOffset + 24;
  const end = optOffset + optionalSize + (options.extra ?? 0);
  const buf = Buffer.alloc(Math.max(0x200, end), 0);
  buf.write('MZ', 0, 'ascii');
  buf.writeUInt32LE(peOffset, 0x3c);
  buf.write('PE\0\0', peOffset, 'ascii');
  buf.writeUInt16LE(options.machine ?? 0x014c, peOffset + 4);
  buf.writeUInt16LE(optionalSize, peOffset + 20);
  if (optionalSize >= 96) {
    buf.writeUInt16LE(options.magic ?? 0x10b, optOffset);
    buf.writeUInt32LE(16, optOffset + 92); // NumberOfRvaAndSizes
  }
  if (optionalSize >= 136 && options.cert) {
    buf.writeUInt32LE(options.cert.offset, optOffset + 96 + 4 * 8);
    buf.writeUInt32LE(options.cert.size, optOffset + 96 + 4 * 8 + 4);
  }
  if (options.marker !== undefined) {
    // Payload bytes after the headers (never touches header fields / data directories).
    buf.fill(options.marker, end, buf.length);
  }
  return buf;
}

function writeFile(name: string, data: Buffer | string): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, data);
  return path;
}

describe('PE inspection for GWToolbox.exe', () => {
  it('accepts PE32/x86 images with and without optional header and detects the certificate table', () => {
    const stub = writeFile('stub.exe', peFixture({ optionalSize: 0 }));
    expect(inspectToolPe(stub)).toEqual({ peValid: true, peError: null, hasEmbeddedSignature: false });

    const plain = writeFile('plain.exe', peFixture());
    expect(inspectToolPe(plain)).toEqual({ peValid: true, peError: null, hasEmbeddedSignature: false });

    const certZero = writeFile('cert-zero.exe', peFixture({ cert: { offset: 0, size: 0 } }));
    expect(inspectToolPe(certZero)).toEqual({ peValid: true, peError: null, hasEmbeddedSignature: false });

    const signed = writeFile('signed.exe', peFixture({ cert: { offset: 0x400, size: 0x800 } }));
    expect(inspectToolPe(signed)).toEqual({ peValid: true, peError: null, hasEmbeddedSignature: true });
  });

  it('rejects x64, PE32+, non-PE, truncated and missing files with clear errors', () => {
    const x64 = writeFile('x64.exe', peFixture({ machine: 0x8664 }));
    expect(inspectToolPe(x64)).toMatchObject({ peValid: false, peError: expect.stringMatching(/64-bit/) });
    expect(inspectToolPe(x64).hasEmbeddedSignature).toBe(false);

    const pe32plus = writeFile('plus.exe', peFixture({ magic: 0x20b }));
    expect(inspectToolPe(pe32plus)).toMatchObject({ peValid: false, peError: expect.stringMatching(/PE32\+/) });

    const badMagic = writeFile('magic.exe', peFixture({ magic: 0x1234 }));
    expect(inspectToolPe(badMagic)).toMatchObject({ peValid: false, peError: expect.stringMatching(/magic/) });

    const arm = writeFile('arm.exe', peFixture({ machine: 0x01c0 }));
    expect(inspectToolPe(arm)).toMatchObject({ peValid: false, peError: expect.stringMatching(/machine/) });

    const text = writeFile('text.exe', Buffer.from('this is not a PE file at all, just some text padding'.padEnd(128, '!')));
    expect(inspectToolPe(text)).toMatchObject({ peValid: false, peError: expect.stringMatching(/MZ header/) });

    const tiny = writeFile('tiny.exe', 'MZ');
    expect(inspectToolPe(tiny)).toMatchObject({ peValid: false, peError: expect.stringMatching(/too small/) });

    const noPe = Buffer.alloc(0x200, 0);
    noPe.write('MZ', 0, 'ascii');
    noPe.writeUInt32LE(0x80, 0x3c);
    expect(inspectToolPe(writeFile('nope.exe', noPe))).toMatchObject({
      peValid: false,
      peError: expect.stringMatching(/PE signature/),
    });

    expect(inspectToolPe(join(dir, 'missing.exe'))).toEqual({
      peValid: false,
      peError: 'File not found',
      hasEmbeddedSignature: false,
    });
  });

  it('computes the SHA-256 of the file contents', () => {
    const data = Buffer.from('gwtoolbox-test-binary');
    const path = writeFile('hash.exe', data);
    expect(sha256FileHex(path)).toBe(createHash('sha256').update(data).digest('hex'));
    expect(sha256FileHex(join(dir, 'missing.exe'))).toBeNull();
  });
});

describe('Authenticode status mapping', () => {
  it('maps PowerShell Get-AuthenticodeSignature statuses to the UI union', () => {
    expect(mapAuthenticodeStatus('Valid')).toBe('valid');
    expect(mapAuthenticodeStatus(' valid ')).toBe('valid');
    expect(mapAuthenticodeStatus('NotSigned')).toBe('unsigned');
    expect(mapAuthenticodeStatus('HashMismatch')).toBe('invalid');
    expect(mapAuthenticodeStatus('NotTrusted')).toBe('invalid');
    expect(mapAuthenticodeStatus('UnknownError')).toBe('unknown');
    expect(mapAuthenticodeStatus('Incompatible')).toBe('unknown');
    expect(mapAuthenticodeStatus('')).toBe('unknown');
    expect(mapAuthenticodeStatus(null)).toBe('unknown');
  });
});

describe('verifyGWToolboxBinary', () => {
  it('reports unsigned directly (no PowerShell spawn) for a valid PE32 without certificate table', () => {
    const data = peFixture({ marker: 0x41 });
    const path = writeFile('unsigned.exe', data);
    const runner = vi.fn<AuthenticodeRunner>(() => ({ status: 'Valid', subject: 'CN=Should not run' }));
    const result = verifyGWToolboxBinary(path, { platform: 'win32', runAuthenticode: runner });
    expect(result).toEqual({
      sha256: createHash('sha256').update(data).digest('hex'),
      peValid: true,
      peError: null,
      signatureStatus: 'unsigned',
      signerSubject: null,
    });
    expect(runner).not.toHaveBeenCalled();

    // Default runner (no injection) behaves the same and never spawns for unsigned files.
    expect(verifyGWToolboxBinary(path).signatureStatus).toBe('unsigned');
  });

  it('uses the Authenticode runner for signed images and maps valid/invalid/unsigned/unknown', () => {
    const path = writeFile('signed.exe', peFixture({ cert: { offset: 0x400, size: 0x800 }, extra: 0x100 }));
    const run = (status: string, subject: string | null = null) =>
      verifyGWToolboxBinary(path, {
        platform: 'win32',
        runAuthenticode: () => ({ status, subject }),
      });
    expect(run('Valid', 'CN=GWToolbox++, O=GWToolbox')).toMatchObject({
      peValid: true,
      signatureStatus: 'valid',
      signerSubject: 'CN=GWToolbox++, O=GWToolbox',
      peError: null,
    });
    expect(run('NotSigned')).toMatchObject({ signatureStatus: 'unsigned', signerSubject: null });
    expect(run('HashMismatch')).toMatchObject({ signatureStatus: 'invalid' });
    expect(run('NotTrusted')).toMatchObject({ signatureStatus: 'invalid' });
    expect(run('UnknownError')).toMatchObject({ signatureStatus: 'unknown' });
  });

  it('never throws when PowerShell is missing/times out (runner returns null or throws)', () => {
    const path = writeFile('signed-null.exe', peFixture({ cert: { offset: 0x400, size: 0x800 } }));
    expect(
      verifyGWToolboxBinary(path, { platform: 'win32', runAuthenticode: () => null }),
    ).toMatchObject({ peValid: true, signatureStatus: 'unknown', signerSubject: null });
    expect(
      verifyGWToolboxBinary(path, {
        platform: 'win32',
        runAuthenticode: () => {
          throw new Error('spawn ENOENT');
        },
      }),
    ).toMatchObject({ peValid: true, signatureStatus: 'unknown' });
    expect(verifyGWToolboxBinary(path, { platform: 'win32', runAuthenticode: null })).toMatchObject({
      signatureStatus: 'unknown',
    });
  });

  it('does not spawn PowerShell on non-Windows; unsigned stays unsigned, signed is unknown', () => {
    const runner = vi.fn<AuthenticodeRunner>(() => ({ status: 'Valid', subject: 'CN=X' }));
    const unsigned = writeFile('unsigned-linux.exe', peFixture({ optionalSize: 224 }));
    expect(verifyGWToolboxBinary(unsigned, { platform: 'linux', runAuthenticode: runner })).toMatchObject({
      signatureStatus: 'unsigned',
    });
    const signed = writeFile('signed-linux.exe', peFixture({ cert: { offset: 0x400, size: 0x800 } }));
    expect(verifyGWToolboxBinary(signed, { platform: 'linux', runAuthenticode: runner })).toMatchObject({
      peValid: true,
      signatureStatus: 'unknown',
      signerSubject: null,
    });
    expect(runner).not.toHaveBeenCalled();
  });

  it('flags invalid PE (non-x86 / x64 / garbage) with peValid=false while still hashing the file', () => {
    const garbage = Buffer.from('definitely not a windows executable'.padEnd(128, '!'));
    const path = writeFile('bad.exe', garbage);
    const runner = vi.fn<AuthenticodeRunner>(() => ({ status: 'Valid', subject: 'CN=X' }));
    const result = verifyGWToolboxBinary(path, { platform: 'win32', runAuthenticode: runner });
    expect(result.peValid).toBe(false);
    expect(result.peError).toMatch(/MZ header/);
    expect(result.signatureStatus).toBe('unknown');
    expect(result.sha256).toBe(createHash('sha256').update(garbage).digest('hex'));
    expect(runner).not.toHaveBeenCalled();

    const x64 = writeFile('bad-x64.exe', peFixture({ machine: 0x8664 }));
    expect(verifyGWToolboxBinary(x64, { platform: 'win32', runAuthenticode: runner })).toMatchObject({
      peValid: false,
      peError: expect.stringMatching(/64-bit/),
      signatureStatus: 'unknown',
    });
  });
});

describe('createGWToolboxVerifier cache (path + mtime + size)', () => {
  it('reuses the result while the file is unchanged and re-verifies after it changes', () => {
    const path = writeFile('cached.exe', peFixture({ cert: { offset: 0x400, size: 0x800 }, extra: 8 }));
    const runner = vi.fn<AuthenticodeRunner>(() => ({ status: 'Valid', subject: 'CN=GW' }));
    const verify = createGWToolboxVerifier({ platform: 'win32', runAuthenticode: runner });

    const first = verify(path);
    const second = verify(path);
    const third = verify(path);
    expect(first).toEqual(second);
    expect(third.signatureStatus).toBe('valid');
    expect(runner).toHaveBeenCalledTimes(1);

    // Rewrite with different content/size AND explicitly advance mtime past filesystem timestamp
    // granularity (a rapid same-size rewrite can keep the same mtime tick, which would hit the
    // path+mtime+size cache deterministically instead of testing re-verification).
    const beforeStat = statSync(path);
    writeFileSync(path, peFixture({ cert: { offset: 0x400, size: 0x800 }, extra: 512, marker: 0x55 }));
    const bumped = new Date(Math.max(Date.now() + 5000, beforeStat.mtimeMs + 5000));
    utimesSync(path, bumped, bumped);
    const afterStat = statSync(path);
    expect(afterStat.size).not.toBe(beforeStat.size);
    expect(afterStat.mtimeMs).toBeGreaterThan(beforeStat.mtimeMs);
    const changed = verify(path);
    expect(runner).toHaveBeenCalledTimes(2);
    expect(changed.sha256).not.toBe(first.sha256);

    // Fresh verifier instance starts with an empty cache.
    const fresh = createGWToolboxVerifier({ platform: 'win32', runAuthenticode: () => ({ status: 'NotTrusted', subject: null }) });
    expect(fresh(path).signatureStatus).toBe('invalid');
  });

  it('returns a not-found result for missing files without caching or throwing', () => {
    const runner = vi.fn<AuthenticodeRunner>(() => ({ status: 'Valid', subject: 'CN=GW' }));
    const verify = createGWToolboxVerifier({ platform: 'win32', runAuthenticode: runner });
    expect(verify(join(dir, 'nope.exe'))).toEqual({
      sha256: null,
      peValid: false,
      peError: 'File not found',
      signatureStatus: 'unknown',
      signerSubject: null,
    });
    expect(runner).not.toHaveBeenCalled();
  });
});
