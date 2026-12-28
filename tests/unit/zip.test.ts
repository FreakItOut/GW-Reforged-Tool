import { describe, expect, it } from 'vitest';
import { createZip, crc32, readZipEntries } from '../../src/main/services/zip';

describe('zip writer/reader', () => {
  it('computes standard CRC-32 values', () => {
    expect(crc32(Buffer.from(''))).toBe(0);
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
    expect(crc32(Buffer.from('hello'))).toBe(0x3610a686);
  });

  it('round-trips stored and deflated entries with UTF-8 names', () => {
    const big = 'Zeile mit Umlauten äöüß\n'.repeat(200);
    const buf = createZip(
      [
        { name: 'manifest.json', data: '{"a":1}\n' },
        { name: 'logs/app.log.txt', data: big },
        { name: 'empty.txt', data: '' },
        { name: 'ordner/datei-ü.txt', data: Buffer.from([0, 1, 2, 3, 255]) },
      ],
      { now: new Date('2026-12-24T12:00:00.000Z') },
    );
    // Local file header signature at the start, EOCD signature at the end.
    expect(buf.readUInt32LE(0)).toBe(0x04034b50);
    expect(buf.readUInt32LE(buf.length - 22)).toBe(0x06054b50);

    const entries = readZipEntries(buf);
    expect(entries.map((e) => e.name)).toEqual(['manifest.json', 'logs/app.log.txt', 'empty.txt', 'ordner/datei-ü.txt']);
    const byName = Object.fromEntries(entries.map((e) => [e.name, e]));
    expect(byName['manifest.json'].data.toString('utf8')).toBe('{"a":1}\n');
    expect(byName['logs/app.log.txt'].data.toString('utf8')).toBe(big);
    expect(byName['empty.txt'].data.length).toBe(0);
    expect([...byName['ordner/datei-ü.txt'].data]).toEqual([0, 1, 2, 3, 255]);

    // Repetitive text is deflated (archive is much smaller than the raw payload), tiny content is stored.
    expect(byName['logs/app.log.txt'].method).toBe(8);
    expect(byName['manifest.json'].method).toBe(0);
    expect(byName['empty.txt'].method).toBe(0);
    expect(buf.length).toBeLessThan(Buffer.byteLength(big));
  });

  it('stores the timestamp in the DOS date/time fields', () => {
    const buf = createZip([{ name: 'a.txt', data: 'x' }], { now: new Date('2026-12-24T12:34:56.000Z') });
    // Local file header: time at offset 10, date at offset 12.
    const time = buf.readUInt16LE(10);
    const date = buf.readUInt16LE(12);
    expect((date >> 9) + 1980).toBe(2026);
    expect((date >> 5) & 0x0f).toBe(12);
    expect(date & 0x1f).toBe(24);
    expect(time >> 11).toBe(12);
    expect((time >> 5) & 0x3f).toBe(34);
    expect((time & 0x1f) * 2).toBe(56);
  });

  it('enforces reader bounds and inflation limits on untrusted archives (P3)', () => {
    const buf = createZip([
      { name: 'big.txt', data: 'A'.repeat(5000) },
      { name: 'small.txt', data: 'hello' },
    ]);
    const eocd = buf.length - 22;
    const centralOffset = buf.readUInt32LE(eocd + 16);

    // Per-entry uncompressed size limit (declared size checked before inflating).
    expect(() => readZipEntries(buf, { maxEntryBytes: 1000 })).toThrow(/exceeds size limit/);
    // Cumulative limit.
    expect(() => readZipEntries(buf, { maxTotalBytes: 100 })).toThrow(/total size limit/);
    // Entry count limit.
    expect(() => readZipEntries(buf, { maxEntries: 1 })).toThrow(/too many entries/);
    // Default limits accept the archive.
    expect(readZipEntries(buf)).toHaveLength(2);

    // Forged compressed size pointing past the buffer → bounds error, no crash.
    const forgedSize = Buffer.from(buf);
    forgedSize.writeUInt32LE(0x7fffffff, centralOffset + 20);
    expect(() => readZipEntries(forgedSize)).toThrow(/out of bounds/);

    // Declared uncompressed size lies (smaller than the real deflate output): rejected by the
    // inflate output cap / size check instead of inflating unbounded memory.
    const lied = Buffer.from(buf);
    lied.writeUInt32LE(100, centralOffset + 24);
    expect(() => readZipEntries(lied)).toThrow(/size mismatch|oversized/);
    expect(() => readZipEntries(lied, { maxEntryBytes: 1000 })).toThrow(/oversized/);

    // Truncated archives are rejected (missing EOCD / central directory).
    expect(() => readZipEntries(buf.subarray(0, buf.length - 30))).toThrow();
    expect(() => readZipEntries(buf.subarray(0, 40))).toThrow();
  });

  it('rejects duplicates, empty names and corrupt archives', () => {
    expect(() => createZip([{ name: 'a.txt', data: '1' }, { name: 'a.txt', data: '2' }])).toThrow(/Duplicate ZIP entry/);
    expect(() => createZip([{ name: '', data: '1' }])).toThrow(/must not be empty/);
    expect(() => readZipEntries(Buffer.from('not a zip'))).toThrow();
    const buf = createZip([{ name: 'a.txt', data: 'hello world' }]);
    // Flip one byte in the payload → CRC mismatch on read.
    const corrupted = Buffer.from(buf);
    const dataAt = 30 + Buffer.byteLength('a.txt');
    corrupted[dataAt] ^= 0xff;
    expect(() => readZipEntries(corrupted)).toThrow(/CRC mismatch/);
  });
});
