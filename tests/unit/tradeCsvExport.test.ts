import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TRADE_CSV_COLUMNS,
  UTF8_BOM,
  convertTradeHistoryToCsv,
  csvEscapeField,
  defaultTradeCsvFileName,
  exportTradeHistoryCsv,
  type TradeCsvSaveDialogOptions,
} from '../../src/main/services/tradeCsvExport';
import { makeTempDir, removeTempDir } from './helpers';

let dir: string;

beforeEach(() => {
  dir = makeTempDir('gwrt-trade-csv-');
});

afterEach(() => {
  removeTempDir(dir);
});

function msg(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'kamadan:abc123',
    channel: 'kamadan',
    sender: 'Seller',
    message: 'WTS Ecto 5k',
    timestamp: Date.parse('2026-12-28T12:34:56.789Z'),
    ...overrides,
  };
}

describe('CSV escaping and conversion', () => {
  it('escapes RFC 4180 fields with quotes, commas and line breaks', () => {
    expect(csvEscapeField('plain')).toBe('plain');
    expect(csvEscapeField('a,b')).toBe('"a,b"');
    expect(csvEscapeField('say "hi"')).toBe('"say ""hi"""');
    expect(csvEscapeField('line1\nline2')).toBe('"line1\nline2"');
    expect(csvEscapeField('cr\rhere')).toBe('"cr\rhere"');
    expect(csvEscapeField('"both, and\nmore"')).toBe('"""both, and\nmore"""');
  });

  it('produces a UTF-8 BOM, header row, CRLF endings and ISO-8601 timestamps', () => {
    const raw = `${JSON.stringify(msg())}\n${JSON.stringify(msg({ id: 'ascalon:def', channel: 'ascalon', sender: 'Käufer', message: 'WTB "Ecto", 5k\n/me trades' }))}\n`;
    const out = convertTradeHistoryToCsv(raw);
    expect(out.rows).toBe(2);
    expect(out.skipped).toBe(0);
    expect(out.csv.startsWith(UTF8_BOM)).toBe(true);
    const withoutBom = out.csv.slice(1);
    expect(withoutBom.startsWith('timestamp,channel,sender,message,id\r\n')).toBe(true);
    expect(TRADE_CSV_COLUMNS).toEqual(['timestamp', 'channel', 'sender', 'message', 'id']);
    const lines = withoutBom.split('\r\n');
    expect(lines[1]).toBe('2026-12-28T12:34:56.789Z,kamadan,Seller,WTS Ecto 5k,kamadan:abc123');
    // Field with comma+quotes and embedded newline stays inside quotes (record spans 2 physical lines).
    expect(lines[2]).toBe('2026-12-28T12:34:56.789Z,ascalon,Käufer,"WTB ""Ecto"", 5k\n/me trades",ascalon:def');
    expect(lines[3]).toBe('');
    expect(withoutBom.endsWith('\r\n')).toBe(true);
  });

  it('skips corrupt, partial and invalid lines and counts them; blank lines are ignored', () => {
    const raw = [
      JSON.stringify(msg()),
      '',
      '   ',
      '{"id":"broken"',
      'not json',
      JSON.stringify(msg({ id: '' })),
      JSON.stringify(msg({ channel: 'trade' })),
      JSON.stringify(msg({ sender: '' })),
      JSON.stringify(msg({ message: '' })),
      JSON.stringify(msg({ timestamp: 'yesterday' })),
      JSON.stringify(msg({ timestamp: 0 })),
      JSON.stringify([1, 2, 3]),
      JSON.stringify(msg({ id: 'ascalon:second', channel: 'ascalon', timestamp: 1700000000000 })),
    ].join('\n'); // no trailing newline (partial-tail tolerance)
    const out = convertTradeHistoryToCsv(raw);
    expect(out.rows).toBe(2);
    expect(out.skipped).toBe(9);
    const rows = out.csv.slice(1).trimEnd().split('\r\n');
    expect(rows).toHaveLength(3); // header + 2 rows
    expect(rows[2]).toBe('2023-11-14T22:13:20.000Z,ascalon,Seller,WTS Ecto 5k,ascalon:second');
  });

  it('handles empty input with a header-only CSV', () => {
    const out = convertTradeHistoryToCsv('');
    expect(out.rows).toBe(0);
    expect(out.skipped).toBe(0);
    expect(out.csv).toBe(`${UTF8_BOM}timestamp,channel,sender,message,id\r\n`);
  });

  it('derives the default file name from the UTC date', () => {
    expect(defaultTradeCsvFileName(new Date('2026-12-28T23:59:59.000Z'))).toBe(
      'gw-reforged-trade-history-2026-12-28.csv',
    );
    expect(defaultTradeCsvFileName(new Date('invalid'))).toMatch(/^gw-reforged-trade-history-\d{4}-\d{2}-\d{2}\.csv$/);
  });
});

describe('exportTradeHistoryCsv (injected ports)', () => {
  const historyPath = () => join(dir, 'trade-history.jsonl');

  it('offers the default Documents path and CSV filter, writes BOM CSV, returns rows/skipped/path', async () => {
    writeFileSync(
      historyPath(),
      `${JSON.stringify(msg())}\ncorrupt line\n${JSON.stringify(msg({ id: 'k2', message: 'hello, "world"' }))}\n`,
      'utf8',
    );
    const dialogs: TradeCsvSaveDialogOptions[] = [];
    const writeFile = vi.fn();
    const target = join(dir, 'out.csv');
    const res = await exportTradeHistoryCsv({
      historyPath: historyPath(),
      documentsDir: join(dir, 'Docs'),
      now: () => new Date('2026-12-28T10:00:00.000Z'),
      pickSavePath: async (options) => {
        dialogs.push(options);
        return { canceled: false, filePath: target };
      },
      writeFile,
    });
    expect(res).toEqual({ canceled: false, path: target, rows: 2, skipped: 1 });
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]).toEqual({
      title: 'Export trade history as CSV',
      defaultPath: join(dir, 'Docs', 'gw-reforged-trade-history-2026-12-28.csv'),
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(writeFile.mock.calls[0][0]).toBe(target);
    const csv = writeFile.mock.calls[0][1] as string;
    expect(csv.startsWith(UTF8_BOM + 'timestamp,channel,sender,message,id\r\n')).toBe(true);
    expect(csv).toContain('"hello, ""world"""');
  });

  it('writes atomically by default when no writer is injected', async () => {
    writeFileSync(historyPath(), `${JSON.stringify(msg())}\n`, 'utf8');
    const target = join(dir, 'nested', 'history.csv');
    const res = await exportTradeHistoryCsv({
      historyPath: historyPath(),
      documentsDir: dir,
      pickSavePath: async () => ({ canceled: false, filePath: target }),
    });
    expect(res).toMatchObject({ canceled: false, path: target, rows: 1, skipped: 0 });
    const written = readFileSync(target, 'utf8');
    expect(written.startsWith(UTF8_BOM)).toBe(true);
    expect(written).toContain('kamadan:abc123');
  });

  it('returns canceled and does not write when the dialog is canceled or returns no path', async () => {
    const writeFile = vi.fn();
    const res = await exportTradeHistoryCsv({
      historyPath: historyPath(), // missing history file is fine
      documentsDir: dir,
      pickSavePath: async () => ({ canceled: true }),
      writeFile,
    });
    expect(res).toEqual({ canceled: true });
    const res2 = await exportTradeHistoryCsv({
      historyPath: historyPath(),
      documentsDir: dir,
      pickSavePath: async () => ({ canceled: false, filePath: '' }),
      writeFile,
    });
    expect(res2).toEqual({ canceled: true });
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('exports header-only when the history file is missing and reports skipped corrupt lines from disk', async () => {
    const writeFile = vi.fn();
    const res = await exportTradeHistoryCsv({
      historyPath: historyPath(),
      documentsDir: dir,
      pickSavePath: async () => ({ canceled: false, filePath: join(dir, 'empty.csv') }),
      writeFile,
    });
    expect(res).toEqual({ canceled: false, path: join(dir, 'empty.csv'), rows: 0, skipped: 0 });
    expect(writeFile.mock.calls[0][1]).toBe(`${UTF8_BOM}timestamp,channel,sender,message,id\r\n`);
  });

  it('wires trade:priceHistory and trade:exportCsv through contracts, preload, ipc and index', () => {
    const root = join(__dirname, '..', '..');
    const contracts = readFileSync(join(root, 'src/shared/contracts.ts'), 'utf8');
    const preload = readFileSync(join(root, 'src/preload/index.ts'), 'utf8');
    const ipc = readFileSync(join(root, 'src/main/ipc.ts'), 'utf8');
    const main = readFileSync(join(root, 'src/main/index.ts'), 'utf8');
    for (const channel of ['trade:priceHistory', 'trade:exportCsv']) {
      expect(contracts).toContain(`'${channel}':`);
      // appears in both RPC map and IPC_CHANNELS list in ipc.ts, and in the preload allow-list
      expect(ipc.split(`'${channel}'`).length - 1).toBeGreaterThanOrEqual(2); // handler key + IPC_CHANNELS
      expect(preload).toContain(`'${channel}'`);
    }
    expect(ipc).toMatch(/'trade:priceHistory':\s*\(payload\)\s*=>/);
    expect(ipc).toMatch(/'trade:exportCsv':\s*\(\)\s*=>/);
    expect(ipc).toContain('exportTradeHistoryCsv({');
    expect(ipc).toContain("historyPath: join(ctx.userDataPath, 'trade-history.jsonl')");
    expect(ipc).toContain('pickSavePath: (options) => saveDialog(options)');
    expect(main).toContain('getPriceHistory: (payload) => quotes.getPriceHistory(payload)');
    expect(contracts).toContain('export interface TradePriceHistory');
    expect(contracts).toContain('export interface TradeCsvExportResult');
  });

  it('rejects with clear errors for dialog, read and write failures', async () => {
    await expect(
      exportTradeHistoryCsv({
        historyPath: historyPath(),
        documentsDir: dir,
        pickSavePath: async () => {
          throw new Error('dialog exploded');
        },
      }),
    ).rejects.toThrow('Could not open save dialog: dialog exploded');

    await expect(
      exportTradeHistoryCsv({
        historyPath: historyPath(),
        documentsDir: dir,
        pickSavePath: async () => ({ canceled: false, filePath: join(dir, 'x.csv') }),
        writeFile: () => {
          throw new Error('disk full');
        },
      }),
    ).rejects.toThrow('Could not write CSV file: disk full');

    await expect(
      exportTradeHistoryCsv({
        historyPath: historyPath(),
        documentsDir: dir,
        pickSavePath: async () => ({ canceled: false, filePath: join(dir, 'x.csv') }),
        readFile: () => {
          throw new Error('EACCES');
        },
      }),
    ).rejects.toThrow('Could not read trade history: EACCES');
  });
});
