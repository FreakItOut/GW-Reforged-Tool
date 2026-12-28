import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { errorMessage } from '@shared/domain/util';

export type ReadJsonResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: 'missing' | 'corrupt'; error?: string };

/** Read and parse a JSON file; never throws. */
export function readJsonFile<T>(filePath: string): ReadJsonResult<T> {
  if (!existsSync(filePath)) return { ok: false, reason: 'missing' };
  try {
    const raw = readFileSync(filePath, 'utf8');
    return { ok: true, value: JSON.parse(raw) as T };
  } catch (err) {
    return { ok: false, reason: 'corrupt', error: errorMessage(err) };
  }
}

/** Read a UTF-8 text file; returns null when missing/unreadable. */
export function readTextFileSafe(filePath: string): string | null {
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

export function ensureDir(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true });
}

export function safeUnlink(filePath: string): void {
  try {
    if (existsSync(filePath)) unlinkSync(filePath);
  } catch {
    /* best effort */
  }
}

export interface AtomicWriteOptions {
  /** Copy the previous file to `<file>.bak` before replacing it. */
  backup?: boolean;
}

/**
 * Write a string or binary buffer atomically: write to a temp file in the same directory, then
 * rename over the target. Optionally keeps a `.bak` copy of the previous content. Cleans up on failure.
 */
export function writeFileSyncAtomic(
  filePath: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): void {
  ensureDir(dirname(filePath));
  if (options.backup && existsSync(filePath)) {
    try {
      copyFileSync(filePath, `${filePath}.bak`);
    } catch {
      /* backup failure must not block the save */
    }
  }
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  if (typeof data === 'string') writeFileSync(tmpPath, data, 'utf8');
  else writeFileSync(tmpPath, data);
  try {
    try {
      renameSync(tmpPath, filePath);
    } catch {
      // Windows can refuse to rename over a locked/existing target in rare cases.
      safeUnlink(filePath);
      renameSync(tmpPath, filePath);
    }
  } catch (err) {
    safeUnlink(tmpPath);
    throw err;
  }
}

/** Write a UTF-8 text file atomically (see writeFileSyncAtomic). */
export function writeFileAtomic(filePath: string, data: string, options: AtomicWriteOptions = {}): void {
  writeFileSyncAtomic(filePath, data, options);
}

/** Serialize `value` as pretty JSON and write it atomically. */
export function writeJsonAtomic(filePath: string, value: unknown, options: AtomicWriteOptions = {}): void {
  writeFileAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`, options);
}
