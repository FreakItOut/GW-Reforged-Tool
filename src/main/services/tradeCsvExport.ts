import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TradeCsvExportResult } from '@shared/contracts';
import { errorMessage, isPlainObject } from '@shared/domain/util';
import { writeFileSyncAtomic } from './fsUtil';

/** CSV columns (in order) derived from the persisted `TradeMessage` model. */
export const TRADE_CSV_COLUMNS = Object.freeze(['timestamp', 'channel', 'sender', 'message', 'id'] as const);
/** UTF-8 BOM so Excel detects the encoding (messages may contain umlauts/emojis). */
export const UTF8_BOM = '\uFEFF';

export interface TradeCsvSaveDialogOptions {
  title: string;
  defaultPath: string;
  filters: { name: string; extensions: string[] }[];
}

export interface TradeCsvExportOptions {
  historyPath: string;
  documentsDir: string;
  pickSavePath: (options: TradeCsvSaveDialogOptions) => Promise<{ canceled: boolean; filePath?: string }>;
  /** Injected writer (tests); defaults to atomic UTF-8 write. */
  writeFile?: (filePath: string, data: string) => void;
  /** Injected reader (tests); defaults to reading `historyPath` if it exists. */
  readFile?: (historyPath: string) => string;
  now?: () => Date;
}

/** RFC 4180 field quoting: wrap in `"` and double embedded quotes when needed. */
export function csvEscapeField(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

/** Default export file name using the UTC date: `gw-reforged-trade-history-YYYY-MM-DD.csv`. */
export function defaultTradeCsvFileName(now: Date = new Date()): string {
  const date = Number.isFinite(now.getTime()) ? now.toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
  return `gw-reforged-trade-history-${date}.csv`;
}

interface CsvRow {
  id: string;
  channel: 'kamadan' | 'ascalon';
  sender: string;
  message: string;
  timestamp: number;
}

function parseHistoryLine(line: string): CsvRow | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== 'string' || raw.id.length === 0) return null;
  if (raw.channel !== 'kamadan' && raw.channel !== 'ascalon') return null;
  if (typeof raw.sender !== 'string' || raw.sender.length === 0) return null;
  if (typeof raw.message !== 'string' || raw.message.length === 0) return null;
  if (typeof raw.timestamp !== 'number' || !Number.isFinite(raw.timestamp) || raw.timestamp <= 0) return null;
  return {
    id: raw.id,
    channel: raw.channel,
    sender: raw.sender,
    message: raw.message,
    timestamp: raw.timestamp,
  };
}

/**
 * Convert persisted `trade-history.jsonl` text to CSV (RFC 4180, CRLF, UTF-8 BOM).
 * Malformed/corrupt/partial lines are skipped and counted in `skipped`; valid rows keep file
 * order. `timestamp` is rendered as an ISO-8601 UTC string. Note: `TradeMessage` has no
 * direction/intent/price fields, so those columns do not exist; `id` is included last.
 */
export function convertTradeHistoryToCsv(raw: string): { csv: string; rows: number; skipped: number } {
  const lines = raw.split(/\r?\n/);
  const out: string[] = [TRADE_CSV_COLUMNS.join(',')];
  let rows = 0;
  let skipped = 0;
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    const row = parseHistoryLine(line);
    if (!row) {
      skipped += 1;
      continue;
    }
    const iso = new Date(row.timestamp).toISOString();
    out.push(
      [iso, row.channel, row.sender, row.message, row.id].map((v) => csvEscapeField(String(v))).join(','),
    );
    rows += 1;
  }
  const csv = `${UTF8_BOM}${out.join('\r\n')}\r\n`;
  return { csv, rows, skipped };
}

/**
 * Export the trade history via a native save dialog. Missing history exports a header-only CSV.
 * Cancel returns `{ canceled: true }`; dialog/read/write failures throw clear Error messages.
 */
export async function exportTradeHistoryCsv(options: TradeCsvExportOptions): Promise<TradeCsvExportResult> {
  let raw = '';
  if (options.readFile) {
    try {
      raw = options.readFile(options.historyPath);
    } catch (err) {
      throw new Error(`Could not read trade history: ${errorMessage(err)}`);
    }
  } else if (existsSync(options.historyPath)) {
    try {
      raw = readFileSync(options.historyPath, 'utf8');
    } catch (err) {
      throw new Error(`Could not read trade history: ${errorMessage(err)}`);
    }
  }
  const converted = convertTradeHistoryToCsv(raw);
  const now = options.now ? options.now() : new Date();
  const defaultPath = join(options.documentsDir || '', defaultTradeCsvFileName(now));
  let picked: { canceled: boolean; filePath?: string };
  try {
    picked = await options.pickSavePath({
      title: 'Export trade history as CSV',
      defaultPath,
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
  } catch (err) {
    throw new Error(`Could not open save dialog: ${errorMessage(err)}`);
  }
  if (picked.canceled || typeof picked.filePath !== 'string' || picked.filePath.length === 0) {
    return { canceled: true };
  }
  const write = options.writeFile ?? ((filePath: string, data: string) => writeFileSyncAtomic(filePath, data));
  try {
    write(picked.filePath, converted.csv);
  } catch (err) {
    throw new Error(`Could not write CSV file: ${errorMessage(err)}`);
  }
  return { canceled: false, path: picked.filePath, rows: converted.rows, skipped: converted.skipped };
}
