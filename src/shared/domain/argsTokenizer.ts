/**
 * Argument tokenizer / quoting helpers (shared, pure).
 *
 * Rules (IPC contract §3.2): whitespace splits tokens, double quotes group text,
 * `\"` escapes a quote inside quotes and `\\` escapes a backslash inside quotes.
 * Backslashes outside quotes (e.g. Windows paths) are literal.
 */

export interface TokenizeArgsResult {
  ok: boolean;
  tokens: string[];
  error?: { token: string; message: string };
}

export interface TokenizeArgsDetailedResult extends TokenizeArgsResult {
  /** Per-token quote provenance: true when any part of the token was inside double quotes. */
  quoted: boolean[];
}

/**
 * Full tokenizer result including per-token quote provenance (used by argument validation to
 * treat a quoted token after `-password` as a value even when it starts with `-`).
 */
export function tokenizeArgsDetailed(input: string): TokenizeArgsDetailedResult {
  const source = typeof input === 'string' ? input : '';
  const tokens: string[] = [];
  const quoted: boolean[] = [];
  let current = '';
  let tokenStarted = false;
  let tokenQuoted = false;
  let inQuotes = false;
  const pushToken = (): void => {
    tokens.push(current);
    quoted.push(tokenQuoted);
    current = '';
    tokenStarted = false;
    tokenQuoted = false;
  };

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '\\') {
        const next = source[i + 1];
        if (next === '"' || next === '\\') {
          current += next;
          i++;
        } else {
          current += '\\';
        }
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      tokenStarted = true;
      tokenQuoted = true;
    } else if (/\s/.test(ch)) {
      if (tokenStarted) pushToken();
    } else {
      current += ch;
      tokenStarted = true;
    }
  }

  if (inQuotes) {
    // Incomplete token is discarded; completed tokens so far are returned.
    return { ok: false, tokens, quoted, error: { token: '"', message: 'Unterminated quote' } };
  }
  if (tokenStarted) pushToken();
  return { ok: true, tokens, quoted };
}

export function tokenizeArgs(input: string): TokenizeArgsResult {
  const detailed = tokenizeArgsDetailed(input);
  const result: TokenizeArgsResult = { ok: detailed.ok, tokens: detailed.tokens };
  if (detailed.error) result.error = detailed.error;
  return result;
}

/** Quote a single argument token when it is empty or contains whitespace/quotes. */
export function quoteArg(token: string): string {
  const value = typeof token === 'string' ? token : String(token ?? '');
  if (value.length === 0) return '""';
  if (/[\s"]/.test(value)) {
    return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return value;
}

/** Join tokens into a normalized argument line (round-trips through `tokenizeArgs`). */
export function normalizeArgs(tokens: readonly string[]): string {
  if (!Array.isArray(tokens)) return '';
  return tokens.map(quoteArg).join(' ');
}
