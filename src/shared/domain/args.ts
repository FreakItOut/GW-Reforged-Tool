/**
 * Game launch argument helpers (shared, pure): tokenizer, validation and launch-arg composition.
 *
 * Flags are accepted both in the classic `-flag value` form and the `-flag=value` form, with an
 * optional double dash (`--flag`, `--flag=value`, e.g. `-password=secret` / `--password=secret`).
 * Password values are masked in every display/validation/log output.
 */
import type { ArgsValidation } from '../contracts';
import { tokenizeArgs, tokenizeArgsDetailed, quoteArg, normalizeArgs } from './argsTokenizer';

export { tokenizeArgs, tokenizeArgsDetailed, quoteArg, normalizeArgs };
export type { TokenizeArgsResult, TokenizeArgsDetailedResult } from './argsTokenizer';

/** Flags owned by the tool (auto-login / character settings). */
export const TOOL_MANAGED_FLAGS: readonly string[] = Object.freeze(['-email', '-password', '-character']);

/**
 * Placeholder passed as `-character <value>` when auto-login is active but no character is
 * configured/overridden and the base args have no `-character`. Guild Wars only performs
 * `-email`/`-password` auto-login when `-character` is also present; any non-empty value enables
 * login, and a non-matching name simply lands on the character-select screen.
 */
export const AUTO_LOGIN_CHARACTER_PLACEHOLDER = 'Reforged';

/** Known Guild Wars command line flags (no warning). */
export const KNOWN_GW_FLAGS: readonly string[] = Object.freeze([
  '-clientport',
  '-port',
  '-windowed',
  '-fullscreen',
  '-nosound',
  '-dx8',
  '-dx9',
  '-noshaders',
  '-fps',
  '-bpp',
  '-screen',
  '-geom',
  '-repair',
  '-image',
  '-update',
  '-email',
  '-password',
  '-character',
  '-verbose',
  '-verify',
  '-uninstall',
  '-mute',
  '-nojoystick',
  '-nosplash',
  '-allowmultipleinstances',
  '-lua',
  '-autologin',
]);

/** Flags that take a following value token. */
export const VALUE_FLAGS: readonly string[] = Object.freeze([
  '-clientport',
  '-port',
  '-fps',
  '-bpp',
  '-screen',
  '-geom',
  '-email',
  '-password',
  '-character',
]);

const KNOWN_SET = new Set(KNOWN_GW_FLAGS);
const VALUE_SET = new Set(VALUE_FLAGS);
const TOOL_SET = new Set(TOOL_MANAGED_FLAGS);
const INLINE_FLAG_RE = /^(--?[A-Za-z][A-Za-z0-9_-]*)=(.*)$/s;
const MANAGED_FLAG_MESSAGE =
  'This flag is managed by the tool; enable auto-login or set the character in the launcher instead';

/** Canonical (single-dash, lowercase) flag name for parsing/matching; `--flag` → `-flag`. */
function canonicalFlag(rawFlag: string): string {
  const body = rawFlag.startsWith('--') ? rawFlag.slice(2) : rawFlag.slice(1);
  return `-${body.toLowerCase()}`;
}

/** True for tokens that look like a flag (`-x...` / `--x...`), not for negative numbers or bare `-`. */
export function isFlagToken(token: string): boolean {
  return typeof token === 'string' && /^--?[A-Za-z]/.test(token);
}

export interface ParsedFlagToken {
  /** Canonical lowercase flag name (e.g. `-password` for `-password`, `--Password`). */
  flag: string;
  /** Value of the `-flag=value` / `--flag=value` form, or null for plain `-flag` / `-flag value`. */
  inlineValue: string | null;
  /** Original token as typed. */
  raw: string;
}

/**
 * Parse a flag token. Recognizes `-flag=value`, `--flag=value` (inline value) as well as plain
 * `-flag` / `--flag` tokens. Returns null for non-flag tokens (values, negative numbers, bare `-`).
 */
export function parseFlagToken(token: string): ParsedFlagToken | null {
  if (!isFlagToken(token)) return null;
  const match = INLINE_FLAG_RE.exec(token);
  if (match) return { flag: canonicalFlag(match[1]), inlineValue: match[2], raw: token };
  return { flag: canonicalFlag(token), inlineValue: null, raw: token };
}

/** True when `token` is a recognised GW/tool flag (known flag form, not an arbitrary `-value`). */
function isKnownFlagToken(token: string): boolean {
  const info = parseFlagToken(token);
  return info !== null && KNOWN_SET.has(info.flag);
}

function maskInlinePassword(token: string): string {
  const match = INLINE_FLAG_RE.exec(token);
  if (!match) return token;
  return canonicalFlag(match[1]) === '-password' ? `${match[1]}=***` : token;
}

function redactInlinePassword(token: string): string {
  const match = INLINE_FLAG_RE.exec(token);
  if (!match) return token;
  return canonicalFlag(match[1]) === '-password' ? `${match[1]}=[REDACTED]` : token;
}

/**
 * Validate an argument string according to IPC contract §3.2 / Addendum A.1 / P2-1.
 * Only quote syntax errors set `ok:false`; tool-managed flags (classic or `flag=value` form),
 * unknown flags, stray values and missing values produce warnings. `normalized` masks any
 * `-password` value as `***` (both `-password value` and `-password=value`); warnings never echo
 * a password value.
 */
export function validateArgs(input: string): ArgsValidation {
  const source = typeof input === 'string' ? input : '';
  const parsed = tokenizeArgsDetailed(source);
  const warnings: { token: string; message: string }[] = [];

  if (!parsed.ok && parsed.error) {
    warnings.push({ token: parsed.error.token, message: parsed.error.message });
  }

  const tokens = parsed.tokens;
  const quoted = parsed.quoted;
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    const flagInfo = parseFlagToken(token);
    if (!flagInfo) {
      warnings.push({ token, message: 'Unexpected value without a preceding flag' });
      i++;
      continue;
    }
    const flag = flagInfo.flag;
    if (flagInfo.inlineValue !== null) {
      // `-flag=value` form: the value is part of the token, so no separate value token follows.
      if (VALUE_SET.has(flag)) {
        if (TOOL_SET.has(flag)) {
          warnings.push({ token: maskInlinePassword(token), message: MANAGED_FLAG_MESSAGE });
        }
      } else {
        warnings.push({ token: maskInlinePassword(token), message: 'Unknown argument (passed through)' });
      }
      i++;
      continue;
    }
    if (VALUE_SET.has(flag)) {
      if (TOOL_SET.has(flag)) {
        warnings.push({ token, message: MANAGED_FLAG_MESSAGE });
      }
      const next = tokens[i + 1];
      if (flag === '-password') {
        // Password values may start with `-` (e.g. `"-hunter2"` / stored `-secret`). An immediate
        // token is the sensitive value unless it is an unquoted recognised flag (which means the
        // value was omitted). A quoted token is always a value even when it looks like a flag.
        const nextIsValue = next !== undefined && (quoted[i + 1] === true || !isKnownFlagToken(next));
        if (!nextIsValue) {
          warnings.push({ token, message: `Missing value for ${token}` });
          i++;
        } else {
          i += 2;
        }
        continue;
      }
      if (next === undefined || isFlagToken(next)) {
        warnings.push({ token, message: `Missing value for ${token}` });
        i++;
      } else {
        i += 2;
      }
      continue;
    }
    if (KNOWN_SET.has(flag)) {
      i++;
      continue;
    }
    warnings.push({ token: maskInlinePassword(token), message: 'Unknown argument (passed through)' });
    i++;
  }

  return {
    ok: parsed.ok,
    warnings,
    normalized: normalizeArgs(maskPasswordValueTokens(tokens, quoted, true, false)),
  };
}

export interface ComposeLaunchArgsInput {
  /** Raw argument string (preset args or extra args). */
  baseArgs: string;
  autoLogin: boolean;
  email: string;
  /** Decrypted password from the secrets store, or null when not set. */
  password: string | null;
  characterName: string;
  characterOverride?: string | null;
}

export interface ComposeLaunchArgsResult {
  ok: boolean;
  tokens: string[];
  /** Normalized, shell-quoted argument line (contains the password when auto-login applies — never log this). */
  argsLine: string;
  error?: string;
}

/**
 * Build the final token list for spawning Gw.exe:
 * base args → optional auto-login (`-email`, `-password` when neither `-email` nor `-password` is
 * already present in the base args, in either `-flag value` or `-flag=value` form) →
 * optional `-character`.
 *
 * Character handling:
 * - Without an explicit non-empty `characterOverride`, the configured name is appended only when
 *   the base args do not already contain `-character` (existing behaviour, incl. `-character=`
 *   and `--character` forms; the preset/extra args value wins).
 * - Auto-login placeholder: Guild Wars only applies `-email`/`-password` when `-character` is also
 *   present. When auto-login is active (credentials appended here or both `-email` and `-password`
 *   already in base args, with `autoLogin` enabled), no configured character, no override and no
 *   base `-character`, `-character <AUTO_LOGIN_CHARACTER_PLACEHOLDER>` is appended (any non-empty
 *   name enables login; a non-matching name lands on character select). `autoLogin=false` never
 *   adds the placeholder.
 * - With an explicit non-empty `characterOverride`, any `-character` occurrence in the base args
 *   is stripped first (`-character` + following value token, or inline `-character=...`, in any
 *   dash/case form recognized by the parser; unknown/other tokens are preserved) and the override
 *   is appended exactly once, so restartWithCharacter cannot be silently overridden by a preset.
 */
export function composeLaunchArgs(input: ComposeLaunchArgsInput): ComposeLaunchArgsResult {
  const parsed = tokenizeArgsDetailed(typeof input.baseArgs === 'string' ? input.baseArgs : '');
  if (!parsed.ok) {
    return { ok: false, tokens: [], argsLine: '', error: 'Unbalanced quotes in launch arguments' };
  }
  let tokens = [...parsed.tokens];
  const quoted = parsed.quoted;
  const has = (flag: string): boolean =>
    tokens.some((t) => {
      const info = parseFlagToken(t);
      return info !== null && info.flag === flag;
    });

  const email = typeof input.email === 'string' ? input.email.trim() : '';
  const password = typeof input.password === 'string' ? input.password : '';
  const override = typeof input.characterOverride === 'string' ? input.characterOverride.trim() : '';
  const configured = typeof input.characterName === 'string' ? input.characterName.trim() : '';

  if (override.length > 0) {
    // Position-aware strip: only top-level `-character` occurrences are removed. Tokens that are
    // the value of another value-taking flag (e.g. `-password "-character"`) are preserved.
    // For `-character` itself, a quoted next token is always its value (even when it starts with
    // a dash, e.g. `-character "-Old"`); an unquoted following token is its value only when it
    // is not a flag token (same semantics as validation for the missing-value case).
    const stripped: string[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      const info = parseFlagToken(token);
      if (info !== null && info.inlineValue === null && VALUE_SET.has(info.flag)) {
        if (info.flag === '-character') {
          const next = tokens[i + 1];
          const nextIsValue = next !== undefined && (quoted[i + 1] === true || !isFlagToken(next));
          if (nextIsValue) i += 1;
          continue;
        }
        // Other value-taking flag: preserve the flag and its value token so a literal value such
        // as `-character` is never mistaken for a character flag.
        stripped.push(token);
        const next = tokens[i + 1];
        if (next !== undefined) {
          const nextIsValue =
            info.flag === '-password'
              ? quoted[i + 1] === true || !isKnownFlagToken(next)
              : quoted[i + 1] === true || !isFlagToken(next);
          if (nextIsValue) {
            stripped.push(next);
            i += 1;
          }
        }
        continue;
      }
      if (info !== null && info.flag === '-character') {
        // Inline `-character=...` / `--character=...` form.
        continue;
      }
      stripped.push(token);
    }
    tokens = stripped;
  }

  // If the base args already carry credentials (in either form), never append a duplicate pair.
  const baseHasEmail = has('-email');
  const baseHasPassword = has('-password');
  let appendedCredentials = false;
  if (input.autoLogin && email.length > 0 && password.length > 0 && !baseHasEmail && !baseHasPassword) {
    tokens.push('-email', email, '-password', password);
    appendedCredentials = true;
  }
  // Guild Wars requires `-character` alongside `-email`/`-password` to actually auto-login.
  const autoLoginActive =
    input.autoLogin === true && (appendedCredentials || (baseHasEmail && baseHasPassword));

  if (override.length > 0) {
    tokens.push('-character', override);
  } else if (configured.length > 0 && !has('-character')) {
    tokens.push('-character', configured);
  } else if (autoLoginActive && configured.length === 0 && !has('-character')) {
    tokens.push('-character', AUTO_LOGIN_CHARACTER_PLACEHOLDER);
  }

  return { ok: true, tokens, argsLine: normalizeArgs(tokens) };
}

/**
 * Internal token-list masker. Any immediate token after a bare password flag is treated as the
 * sensitive value and replaced, even when it starts with `-` (e.g. a quoted `"-hunter2"` or a
 * stored auto-login password like `-secret`). With `knownAware` (validation output), a quoted
 * next token is always a value, while an unquoted next token that is a recognised flag is left
 * alone so genuine flags / missing-value warnings keep working.
 */
function maskPasswordValueTokens(
  tokens: readonly string[],
  quoted: readonly boolean[] | undefined,
  knownAware: boolean,
  redact: boolean,
): string[] {
  const replacement = redact ? '[REDACTED]' : '***';
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const info = parseFlagToken(token);
    if (info && info.inlineValue !== null) {
      out.push(redact ? redactInlinePassword(token) : maskInlinePassword(token));
      continue;
    }
    out.push(token);
    if (info && info.flag === '-password') {
      const next = tokens[i + 1];
      if (next !== undefined) {
        const nextQuoted = quoted !== undefined && quoted[i + 1] === true;
        const treatAsValue = !knownAware || nextQuoted || !isKnownFlagToken(next);
        if (treatAsValue) {
          out.push(replacement);
          i += 1;
        }
      }
    }
  }
  return out;
}

/**
 * Copy of the token list safe for logs: values of `-password` (the following token — even if it
 * starts with `-` — and the `-password=value` form) are replaced by `[REDACTED]`.
 */
export function redactArgsForLog(tokens: readonly string[]): string[] {
  return maskPasswordValueTokens(Array.isArray(tokens) ? tokens : [], undefined, false, true);
}

/**
 * Copy of the token list safe for display/validation output: values of `-password` (following
 * token — even if it starts with `-` — or `-password=value` form) are replaced by `***`.
 */
export function maskSensitiveArgs(tokens: readonly string[]): string[] {
  return maskPasswordValueTokens(Array.isArray(tokens) ? tokens : [], undefined, false, false);
}

/** Normalized, log-safe argument line (masks `-password value` and `-password=value`). */
export function formatArgsForLog(tokens: readonly string[]): string {
  return normalizeArgs(redactArgsForLog(tokens));
}
