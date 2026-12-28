import { deflateRawSync, inflateRawSync } from 'node:zlib';

/**
 * Tiny dependency-free ZIP writer/reader (PKZIP 2.0 subset: store + deflate, UTF-8 names,
 * no encryption, no ZIP64). Sufficient for diagnostics packages.
 */

export interface ZipEntryInput {
  name: string;
  data: Buffer | Uint8Array | string;
  /** Last-modified time used for the DOS timestamp (defaults to the writer's `now`). */
  mtime?: Date;
}

export interface ZipReadEntry {
  name: string;
  data: Buffer;
  method: number;
}

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const FLAG_UTF8 = 0x0800;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
const MAX_U16 = 0xffff;
const MAX_U32 = 0xffffffff;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/** Standard CRC-32 (IEEE 802.3, polynomial 0xEDB88320). */
export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date: Date): { time: number; date: number } {
  const d = Number.isFinite(date.getTime()) ? date : new Date(0);
  const year = Math.min(2107, Math.max(1980, d.getUTCFullYear()));
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hours = d.getUTCHours();
  const minutes = d.getUTCMinutes();
  const seconds = Math.floor(d.getUTCSeconds() / 2);
  return {
    time: (hours << 11) | (minutes << 5) | seconds,
    date: ((year - 1980) << 9) | (month << 5) | day,
  };
}

/** Build a ZIP archive from entries. Entry names are stored as UTF-8 POSIX paths (caller-normalized). */
export function createZip(entries: readonly ZipEntryInput[], options: { now?: Date } = {}): Buffer {
  const fallbackDate = options.now ?? new Date();
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  const seen = new Set<string>();
  for (const entry of entries) {
    if (typeof entry.name !== 'string' || entry.name.length === 0) throw new Error('ZIP entry name must not be empty');
    if (seen.has(entry.name)) throw new Error(`Duplicate ZIP entry: ${entry.name}`);
    seen.add(entry.name);
    const name = Buffer.from(entry.name, 'utf8');
    if (name.length > MAX_U16) throw new Error('ZIP entry name is too long');
    const raw = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    if (raw.length > MAX_U32) throw new Error('ZIP entry is too large');
    const crc = crc32(raw);
    let method = METHOD_STORE;
    let payload: Buffer = raw;
    if (raw.length > 0) {
      const deflated = deflateRawSync(raw, { level: 9 });
      if (deflated.length < raw.length) {
        method = METHOD_DEFLATE;
        payload = deflated;
      }
    }
    const { time, date } = dosDateTime(entry.mtime ?? fallbackDate);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_SIG, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(FLAG_UTF8, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28); // extra length

    const headerOffset = offset;
    parts.push(local, name, payload);
    offset += local.length + name.length + payload.length;

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(CENTRAL_SIG, 0);
    cd.writeUInt16LE(20, 4); // version made by
    cd.writeUInt16LE(20, 6); // version needed
    cd.writeUInt16LE(FLAG_UTF8, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt16LE(0, 30); // extra
    cd.writeUInt16LE(0, 32); // comment
    cd.writeUInt16LE(0, 34); // disk number start
    cd.writeUInt16LE(0, 36); // internal attrs
    cd.writeUInt32LE(0, 38); // external attrs
    cd.writeUInt32LE(headerOffset, 42);
    central.push(cd, name);
  }

  if (seen.size > MAX_U16) throw new Error('Too many ZIP entries');
  const centralSize = central.reduce((sum, b) => sum + b.length, 0);
  const centralOffset = offset;
  if (centralOffset > MAX_U32) throw new Error('ZIP archive is too large');

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(0, 4); // this disk
  eocd.writeUInt16LE(0, 6); // central directory disk
  eocd.writeUInt16LE(seen.size, 8);
  eocd.writeUInt16LE(seen.size, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralOffset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...parts, ...central, eocd]);
}

/** Default limits for {@link readZipEntries}: bounds decompression of untrusted archives. */
export const ZIP_READ_MAX_ENTRY_BYTES = 64 * 1024 * 1024;
export const ZIP_READ_MAX_TOTAL_BYTES = 256 * 1024 * 1024;
export const ZIP_READ_MAX_ENTRIES = 10_000;

export interface ZipReadOptions {
  /** Maximum uncompressed size per entry (default 64 MB). */
  maxEntryBytes?: number;
  /** Maximum cumulative uncompressed size (default 256 MB). */
  maxTotalBytes?: number;
  /** Maximum number of entries (default 10000). */
  maxEntries?: number;
}

/**
 * Minimal reader for archives produced by {@link createZip} (used by tests and verification).
 * All offsets/sizes are bounds-checked against the buffer, and inflation is capped
 * (`maxEntryBytes` per entry via `maxOutputLength`, cumulative `maxTotalBytes`, `maxEntries`).
 */
export function readZipEntries(buffer: Buffer, options: ZipReadOptions = {}): ZipReadEntry[] {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) throw new Error('Not a ZIP archive');
  const maxEntryBytes = Math.max(1, Math.floor(options.maxEntryBytes ?? ZIP_READ_MAX_ENTRY_BYTES));
  const maxTotalBytes = Math.max(1, Math.floor(options.maxTotalBytes ?? ZIP_READ_MAX_TOTAL_BYTES));
  const maxEntries = Math.max(1, Math.floor(options.maxEntries ?? ZIP_READ_MAX_ENTRIES));
  // Locate the end-of-central-directory record (no comment supported, so it is the last 22 bytes).
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - MAX_U16); i--) {
    if (buffer.readUInt32LE(i) === EOCD_SIG) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('ZIP end-of-central-directory record not found');
  const total = buffer.readUInt16LE(eocdOffset + 10);
  if (total > maxEntries) throw new Error(`ZIP contains too many entries (${total} > ${maxEntries})`);
  const centralOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (centralOffset > buffer.length) throw new Error('ZIP central directory offset out of bounds');
  const out: ZipReadEntry[] = [];
  let totalUncompressed = 0;
  let pos = centralOffset;
  for (let i = 0; i < total; i++) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== CENTRAL_SIG) throw new Error('Invalid ZIP central directory');
    const method = buffer.readUInt16LE(pos + 10);
    const crc = buffer.readUInt32LE(pos + 16);
    const compSize = buffer.readUInt32LE(pos + 20);
    const uncompSize = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localOffset = buffer.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen + extraLen + commentLen > buffer.length) throw new Error('ZIP central directory entry out of bounds');
    const name = buffer.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    if (uncompSize > maxEntryBytes) throw new Error(`ZIP entry exceeds size limit (${uncompSize} > ${maxEntryBytes}): ${name}`);
    totalUncompressed += uncompSize;
    if (totalUncompressed > maxTotalBytes) throw new Error('ZIP archive exceeds total size limit');
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL_SIG) throw new Error('Invalid ZIP local header');
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart > buffer.length || dataStart + compSize > buffer.length) throw new Error(`ZIP entry data out of bounds: ${name}`);
    const compressed = buffer.subarray(dataStart, dataStart + compSize);
    let data: Buffer;
    if (method === METHOD_STORE) {
      if (compSize !== uncompSize) throw new Error(`ZIP size mismatch for ${name}`);
      data = Buffer.from(compressed);
    } else if (method === METHOD_DEFLATE) {
      try {
        data = inflateRawSync(compressed, { maxOutputLength: maxEntryBytes });
      } catch (err) {
        throw new Error(`Invalid or oversized ZIP entry data for ${name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      throw new Error(`Unsupported ZIP compression method: ${method}`);
    }
    if (data.length !== uncompSize) throw new Error(`ZIP size mismatch for ${name}`);
    if (crc32(data) !== crc) throw new Error(`ZIP CRC mismatch for ${name}`);
    out.push({ name, data, method });
  }
  return out;
}
