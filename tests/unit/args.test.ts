import { describe, expect, it } from 'vitest';
import {
  AUTO_LOGIN_CHARACTER_PLACEHOLDER,
  composeLaunchArgs,
  formatArgsForLog,
  maskSensitiveArgs,
  normalizeArgs,
  parseFlagToken,
  quoteArg,
  redactArgsForLog,
  tokenizeArgs,
  tokenizeArgsDetailed,
  validateArgs,
} from '@shared/domain/args';

describe('tokenizeArgs', () => {
  it('splits on whitespace and groups double-quoted text', () => {
    expect(tokenizeArgs('-windowed -screen 1280x720')).toEqual({
      ok: true,
      tokens: ['-windowed', '-screen', '1280x720'],
    });
    expect(tokenizeArgs('-character "My Hero" -windowed').tokens).toEqual(['-character', 'My Hero', '-windowed']);
  });

  it('handles escaped quotes and backslashes inside quotes', () => {
    const result = tokenizeArgs('-name "A \\"B\\" C" -path "C:\\\\Games\\\\GW"');
    expect(result.ok).toBe(true);
    expect(result.tokens).toEqual(['-name', 'A "B" C', '-path', 'C:\\Games\\GW']);
  });

  it('keeps backslashes outside quotes literal (Windows paths)', () => {
    expect(tokenizeArgs('-path C:\\Guild\\Wars\\Gw.exe').tokens).toEqual(['-path', 'C:\\Guild\\Wars\\Gw.exe']);
  });

  it('joins adjacent quoted and unquoted segments and keeps empty quoted tokens', () => {
    expect(tokenizeArgs('abc"def ghi"jkl').tokens).toEqual(['abcdef ghijkl']);
    expect(tokenizeArgs('-character "" -windowed').tokens).toEqual(['-character', '', '-windowed']);
  });

  it('reports unterminated quotes and keeps completed tokens', () => {
    const result = tokenizeArgs('-windowed "unterminated value');
    expect(result.ok).toBe(false);
    expect(result.error).toEqual({ token: '"', message: 'Unterminated quote' });
    expect(result.tokens).toEqual(['-windowed']);
  });

  it('treats multiple spaces, tabs and newlines as separators', () => {
    expect(tokenizeArgs('  -a\t\t-b\n -c  ').tokens).toEqual(['-a', '-b', '-c']);
    expect(tokenizeArgs('').tokens).toEqual([]);
  });
});

describe('quoteArg / normalizeArgs', () => {
  it('quotes only when needed', () => {
    expect(quoteArg('-windowed')).toBe('-windowed');
    expect(quoteArg('My Hero')).toBe('"My Hero"');
    expect(quoteArg('')).toBe('""');
    expect(quoteArg('say "hi"')).toBe('"say \\"hi\\""');
    expect(quoteArg('C:\\Guild Wars\\Gw.exe')).toBe('"C:\\\\Guild Wars\\\\Gw.exe"');
  });

  it('round-trips arbitrary tokens through normalize → tokenize', () => {
    const tokens = ['-name', 'A "B" C', '-path', 'C:\\Program Files\\Guild Wars\\Gw.exe', 'plain', '', 'back\\slash"quote'];
    const line = normalizeArgs(tokens);
    const parsed = tokenizeArgs(line);
    expect(parsed.ok).toBe(true);
    expect(parsed.tokens).toEqual(tokens);
  });
});

describe('validateArgs', () => {
  it('accepts known flags without warnings', () => {
    const result = validateArgs('-windowed -nosound -screen 1280x720 -fps 60 -nosplash');
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(result.normalized).toBe('-windowed -nosound -screen 1280x720 -fps 60 -nosplash');
  });

  it('warns about tool-managed flags but keeps ok=true', () => {
    const result = validateArgs('-windowed -email me@example.com -password hunter2 -character "My Hero"');
    expect(result.ok).toBe(true);
    expect(result.warnings.filter((w) => /managed by the tool/i.test(w.message)).map((w) => w.token)).toEqual([
      '-email',
      '-password',
      '-character',
    ]);
    // Password value is masked in normalized output.
    expect(result.normalized).toBe('-windowed -email me@example.com -password *** -character "My Hero"');
    expect(result.normalized).not.toContain('hunter2');
  });

  it('warns about unknown flags and stray bare values but stays ok', () => {
    const result = validateArgs('-windowed -bogusflag strayvalue');
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([
      { token: '-bogusflag', message: 'Unknown argument (passed through)' },
      { token: 'strayvalue', message: 'Unexpected value without a preceding flag' },
    ]);
  });

  it('warns about missing values for value-taking flags', () => {
    const result = validateArgs('-screen -windowed');
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([{ token: '-screen', message: 'Missing value for -screen' }]);
    const trailing = validateArgs('-fps');
    expect(trailing.warnings).toEqual([{ token: '-fps', message: 'Missing value for -fps' }]);
    expect(trailing.ok).toBe(true);
  });

  it('sets ok=false only for quote syntax errors (with no extra warnings)', () => {
    const result = validateArgs('-windowed "broken');
    expect(result.ok).toBe(false);
    expect(result.warnings).toEqual([{ token: '"', message: 'Unterminated quote' }]);
    expect(result.normalized).toBe('-windowed');
  });

  it('consumes values for value flags without warning', () => {
    const result = validateArgs('-clientport 6112 -port 80 -bpp 32 -geom 800x600 -dx9 -lua');
    expect(result).toEqual({ ok: true, warnings: [], normalized: '-clientport 6112 -port 80 -bpp 32 -geom 800x600 -dx9 -lua' });
  });

  it('compares flags case-insensitively', () => {
    const result = validateArgs('-WINDOWED -Password secret');
    expect(result.ok).toBe(true);
    expect(result.warnings).toHaveLength(1);
    expect(result.normalized).toBe('-WINDOWED -Password ***');
  });

  it('handles non-string input defensively', () => {
    expect(validateArgs(undefined as unknown as string)).toEqual({ ok: true, warnings: [], normalized: '' });
  });
});

describe('composeLaunchArgs', () => {
  const base = { baseArgs: '-windowed -nosound', autoLogin: false, email: '', password: null, characterName: '' };

  it('keeps base args and appends nothing when optional features are off', () => {
    const result = composeLaunchArgs(base);
    expect(result).toEqual({ ok: true, tokens: ['-windowed', '-nosound'], argsLine: '-windowed -nosound' });
  });

  it('appends -email/-password plus the login placeholder -character when auto-login is enabled and a secret exists', () => {
    const result = composeLaunchArgs({
      ...base,
      autoLogin: true,
      email: 'hero@example.com',
      password: 's3cret pass',
    });
    expect(result.ok).toBe(true);
    expect(result.tokens).toEqual([
      '-windowed',
      '-nosound',
      '-email',
      'hero@example.com',
      '-password',
      's3cret pass',
      '-character',
      AUTO_LOGIN_CHARACTER_PLACEHOLDER,
    ]);
    expect(result.argsLine).toBe(
      `-windowed -nosound -email hero@example.com -password "s3cret pass" -character ${AUTO_LOGIN_CHARACTER_PLACEHOLDER}`,
    );
  });

  it('does not add auto-login when email or password is missing', () => {
    expect(composeLaunchArgs({ ...base, autoLogin: true, email: '', password: 'pw' }).tokens).toEqual(['-windowed', '-nosound']);
    expect(composeLaunchArgs({ ...base, autoLogin: true, email: 'a@b.c', password: null }).tokens).toEqual(['-windowed', '-nosound']);
    expect(composeLaunchArgs({ ...base, autoLogin: false, email: 'a@b.c', password: 'pw' }).tokens).toEqual(['-windowed', '-nosound']);
  });

  it('does not duplicate -email when it is already present in base args', () => {
    const result = composeLaunchArgs({
      ...base,
      baseArgs: '-windowed -email custom@example.com',
      autoLogin: true,
      email: 'hero@example.com',
      password: 'pw',
    });
    expect(result.tokens).toEqual(['-windowed', '-email', 'custom@example.com']);
  });

  it('appends -character from config or override and skips duplicates', () => {
    const configured = composeLaunchArgs({ ...base, characterName: 'My Hero' });
    expect(configured.tokens).toEqual(['-windowed', '-nosound', '-character', 'My Hero']);
    expect(configured.argsLine).toBe('-windowed -nosound -character "My Hero"');
    const overridden = composeLaunchArgs({ ...base, characterName: 'My Hero', characterOverride: 'Other' });
    expect(overridden.tokens.slice(-2)).toEqual(['-character', 'Other']);
    const existing = composeLaunchArgs({ ...base, baseArgs: '-character Predefined', characterName: 'My Hero' });
    expect(existing.tokens).toEqual(['-character', 'Predefined']);
  });

  it('quotes character names with spaces and passes umlauts through unchanged', () => {
    const spaced = composeLaunchArgs({ ...base, characterName: 'My Hero' });
    expect(spaced.argsLine).toBe('-windowed -nosound -character "My Hero"');
    const umlaut = composeLaunchArgs({ ...base, characterName: 'Müller Ärger' });
    expect(umlaut.ok).toBe(true);
    expect(umlaut.tokens).toEqual(['-windowed', '-nosound', '-character', 'Müller Ärger']);
    expect(umlaut.argsLine).toBe('-windowed -nosound -character "Müller Ärger"');
    expect(tokenizeArgs(umlaut.argsLine).tokens).toEqual(['-windowed', '-nosound', '-character', 'Müller Ärger']);
    // Only an explicit characterName/override is used; there is no roster-derived character argument.
    const noCharacter = composeLaunchArgs({ ...base });
    expect(noCharacter.tokens.filter((t) => /^--?character/i.test(t))).toEqual([]);
  });

  it('fails on unbalanced quotes in base args', () => {
    const result = composeLaunchArgs({ ...base, baseArgs: '-windowed "oops' });
    expect(result.ok).toBe(false);
    expect(result.tokens).toEqual([]);
    expect(result.error).toMatch(/unbalanced/i);
  });

  it('replaces existing -character entries when an explicit characterOverride is given (P2-4)', () => {
    const overrideBase = {
      autoLogin: false,
      email: '',
      password: null,
      characterName: 'Configured',
      characterOverride: 'New Hero',
    };
    // Two-token form with quotes in a preset/extraArgs string.
    const twoToken = composeLaunchArgs({ ...overrideBase, baseArgs: '-windowed -character "Old Hero" -nosound' });
    expect(twoToken.ok).toBe(true);
    expect(twoToken.tokens).toEqual(['-windowed', '-nosound', '-character', 'New Hero']);
    expect(twoToken.tokens.filter((t) => /^--?character(=|$)/i.test(t))).toHaveLength(1);
    expect(twoToken.tokens).not.toContain('Old Hero');
    expect(twoToken.argsLine).toBe('-windowed -nosound -character "New Hero"');

    // Inline form (`-character=Old`, `--character=Old`, any case).
    for (const inline of ['-character=Old', '--character=Old', '-Character=Old', '--CHARACTER=Old']) {
      const result = composeLaunchArgs({ ...overrideBase, baseArgs: `-windowed ${inline} -nosound` });
      expect(result.tokens, inline).toEqual(['-windowed', '-nosound', '-character', 'New Hero']);
    }

    // Spaced form, mixed case / double dash and value looking like a normal token.
    const spaced = composeLaunchArgs({ ...overrideBase, baseArgs: '-windowed --Character OldName -fps 60' });
    expect(spaced.tokens).toEqual(['-windowed', '-fps', '60', '-character', 'New Hero']);

    // Multiple occurrences (incl. bare flag at the end) are all stripped; unknown tokens preserved.
    const multiple = composeLaunchArgs({
      ...overrideBase,
      baseArgs: '-windowed -mystery value -character Old -character=Old2 -nosound -character',
    });
    expect(multiple.tokens).toEqual(['-windowed', '-mystery', 'value', '-nosound', '-character', 'New Hero']);

    // Bare -character followed by another flag does not consume that flag.
    const bareFollowedByFlag = composeLaunchArgs({
      ...overrideBase,
      baseArgs: '-windowed -character -nosound -fps 60',
    });
    expect(bareFollowedByFlag.tokens).toEqual(['-windowed', '-nosound', '-fps', '60', '-character', 'New Hero']);

    // Auto-login appends credentials and still ends with exactly one override character.
    const withLogin = composeLaunchArgs({
      ...overrideBase,
      baseArgs: '-windowed -character "Old Hero"',
      autoLogin: true,
      email: 'hero@example.com',
      password: 'pw',
    });
    expect(withLogin.tokens).toEqual([
      '-windowed',
      '-email',
      'hero@example.com',
      '-password',
      'pw',
      '-character',
      'New Hero',
    ]);
  });

  it('strips -character position-aware: values of other flags are preserved and quoted dash values consumed (N-P3-2)', () => {
    const overrideBase = {
      autoLogin: false,
      email: '',
      password: null,
      characterName: 'Configured',
      characterOverride: 'New Hero',
    };
    // Literal "-character" as the value of -password / -email / another value-taking flag is kept.
    const passwordValue = composeLaunchArgs({ ...overrideBase, baseArgs: '-windowed -password "-character"' });
    expect(passwordValue.tokens).toEqual([
      '-windowed',
      '-password',
      '-character',
      '-character',
      'New Hero',
    ]);
    expect(passwordValue.tokens.slice(0, 3)).toEqual(['-windowed', '-password', '-character']);
    expect(passwordValue.tokens.slice(-2)).toEqual(['-character', 'New Hero']);

    const emailValue = composeLaunchArgs({ ...overrideBase, baseArgs: '-email "-character" -windowed' });
    expect(emailValue.tokens).toEqual([
      '-email',
      '-character',
      '-windowed',
      '-character',
      'New Hero',
    ]);

    const fpsValue = composeLaunchArgs({ ...overrideBase, baseArgs: '-fps "-character" -windowed' });
    expect(fpsValue.tokens).toEqual(['-fps', '-character', '-windowed', '-character', 'New Hero']);

    // Inline forms of other flags are never touched even if the value looks like -character.
    const inlineOther = composeLaunchArgs({ ...overrideBase, baseArgs: '-password=-character -email=-character -windowed' });
    expect(inlineOther.tokens).toEqual([
      '-password=-character',
      '-email=-character',
      '-windowed',
      '-character',
      'New Hero',
    ]);

    // Quoted -character value starting with a dash ("-Old") is consumed with its flag, not orphaned.
    const quotedDashValue = composeLaunchArgs({
      ...overrideBase,
      baseArgs: '-windowed -character "-Old" -nosound',
    });
    expect(quotedDashValue.tokens).toEqual(['-windowed', '-nosound', '-character', 'New Hero']);
    expect(quotedDashValue.tokens).not.toContain('-Old');
    expect(quotedDashValue.tokens.filter((t) => /^--?character(=|$)/i.test(t))).toHaveLength(1);

    // Mixed: password literal value preserved, quoted dash character value stripped, override once.
    const mixed = composeLaunchArgs({
      ...overrideBase,
      baseArgs: '-windowed -password "-character" -character "-Old" -nosound',
    });
    expect(mixed.tokens).toEqual([
      '-windowed',
      '-password',
      '-character',
      '-nosound',
      '-character',
      'New Hero',
    ]);
    expect(mixed.tokens).not.toContain('-Old');

    // Inline character flag with a dash-leading value is stripped too.
    const inlineDash = composeLaunchArgs({ ...overrideBase, baseArgs: '-windowed -character=-Old -nosound' });
    expect(inlineDash.tokens).toEqual(['-windowed', '-nosound', '-character', 'New Hero']);
  });

  it('keeps the non-override -character behaviour unchanged (configured name and whitespace override)', () => {
    // Configured name is not appended when the base already has -character / -character=...
    expect(
      composeLaunchArgs({ ...base, baseArgs: '-windowed -character Old', characterName: 'Configured' }).tokens,
    ).toEqual(['-windowed', '-character', 'Old']);
    expect(
      composeLaunchArgs({ ...base, baseArgs: '-windowed -character=Old', characterName: 'Configured' }).tokens,
    ).toEqual(['-windowed', '-character=Old']);
    // Whitespace-only override counts as no override.
    expect(
      composeLaunchArgs({
        ...base,
        baseArgs: '-windowed -character Old',
        characterName: 'Configured',
        characterOverride: '   ',
      }).tokens,
    ).toEqual(['-windowed', '-character', 'Old']);
    expect(
      composeLaunchArgs({ ...base, characterName: 'Configured', characterOverride: '   ' }).tokens,
    ).toEqual(['-windowed', '-nosound', '-character', 'Configured']);
    expect(
      composeLaunchArgs({ ...base, characterName: 'Configured', characterOverride: '' }).tokens,
    ).toEqual(['-windowed', '-nosound', '-character', 'Configured']);
  });
});

describe('flag=value forms (P2-1: -password= / -email= etc.)', () => {
  it('masks -password=<value> in normalized output and warnings (repro: -password=supersecret)', () => {
    const result = validateArgs('OQARUhAAAAAAAAAAAB -password=supersecret');
    expect(result.ok).toBe(true);
    expect(result.normalized).toBe('OQARUhAAAAAAAAAAAB -password=***');
    expect(JSON.stringify(result)).not.toContain('supersecret');
    // The template code is a stray value token; the password token itself is reported masked.
    expect(result.warnings).toEqual([
      { token: 'OQARUhAAAAAAAAAAAB', message: 'Unexpected value without a preceding flag' },
      { token: '-password=***', message: expect.stringMatching(/managed by the tool/i) },
    ]);
    expect(result.warnings.some((w) => /Missing value/.test(w.message))).toBe(false);
  });

  it('preserves the key casing in masked inline passwords', () => {
    const result = validateArgs('-Windowed -Password=TopSecret');
    expect(result.ok).toBe(true);
    expect(result.normalized).toBe('-Windowed -Password=***');
    expect(JSON.stringify(result)).not.toContain('TopSecret');
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].token).toBe('-Password=***');
  });

  it('handles -email= and -character= as managed flags without missing-value warnings', () => {
    const result = validateArgs('-email=me@example.com -character=MyHero -windowed');
    expect(result.ok).toBe(true);
    expect(result.normalized).toBe('-email=me@example.com -character=MyHero -windowed');
    expect(result.warnings).toEqual([
      { token: '-email=me@example.com', message: expect.stringMatching(/managed by the tool/i) },
      { token: '-character=MyHero', message: expect.stringMatching(/managed by the tool/i) },
    ]);
  });

  it('treats inline values of other value flags as consumed values (no warnings)', () => {
    const result = validateArgs('-fps=60 -screen=1280x720 -password= -windowed');
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([{ token: '-password=***', message: expect.stringMatching(/managed by the tool/i) }]);
    expect(result.normalized).toBe('-fps=60 -screen=1280x720 -password=*** -windowed');
  });

  it('warns about =value on flags that do not take a value', () => {
    const result = validateArgs('-windowed=1 -mystery=2');
    expect(result.ok).toBe(true);
    expect(result.warnings.map((w) => w.token)).toEqual(['-windowed=1', '-mystery=2']);
    expect(result.warnings.every((w) => /Unknown argument/.test(w.message))).toBe(true);
  });

  it('still detects missing values in the classic form and does not leak the password value', () => {
    const result = validateArgs('-password -windowed');
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([
      { token: '-password', message: expect.stringMatching(/managed by the tool/i) },
      { token: '-password', message: 'Missing value for -password' },
    ]);
    const missing = validateArgs('-password -fps 60');
    expect(missing.warnings.some((w) => w.token === '-password' && /Missing value/.test(w.message))).toBe(true);
    expect(missing.normalized).toBe('-password -fps 60');
  });

  it('composeLaunchArgs never duplicates -email/-password when given in = form', () => {
    const base = { baseArgs: '-password=oldpw', autoLogin: true, email: 'hero@example.com', password: 'realpw', characterName: '' };
    const result = composeLaunchArgs(base);
    expect(result.tokens).toEqual(['-password=oldpw']);
    expect(result.tokens.filter((t) => /^-password/i.test(t))).toHaveLength(1);
    expect(result.tokens.some((t) => /^-email/i.test(t))).toBe(false);

    const withEmail = composeLaunchArgs({ ...base, baseArgs: '-email=custom@example.com -password=oldpw' });
    expect(withEmail.tokens).toEqual([
      '-email=custom@example.com',
      '-password=oldpw',
      '-character',
      AUTO_LOGIN_CHARACTER_PLACEHOLDER,
    ]);

    const emailOnly = composeLaunchArgs({ ...base, baseArgs: '-email=custom@example.com' });
    expect(emailOnly.tokens).toEqual(['-email=custom@example.com']); // has -email → append neither

    const emailInlineOnly = composeLaunchArgs({ ...base, baseArgs: '-email=custom@example.com -windowed' });
    expect(emailInlineOnly.tokens).toEqual(['-email=custom@example.com', '-windowed']);
  });

  it('composeLaunchArgs still appends credentials when the base has none, and respects -character= form', () => {
    const added = composeLaunchArgs({ baseArgs: '-windowed', autoLogin: true, email: 'hero@example.com', password: 'realpw', characterName: 'Hero' });
    expect(added.tokens).toEqual(['-windowed', '-email', 'hero@example.com', '-password', 'realpw', '-character', 'Hero']);
    const inlineChar = composeLaunchArgs({ baseArgs: '-windowed -character=PresetHero', autoLogin: false, email: '', password: null, characterName: 'Hero' });
    expect(inlineChar.tokens).toEqual(['-windowed', '-character=PresetHero']);
  });

  it('redactArgsForLog / maskSensitiveArgs / formatArgsForLog mask the = form', () => {
    const tokens = ['-windowed', '-password=supersecret', '-email=a@b.c', '-password', 'other', '-character=Hero'];
    expect(redactArgsForLog(tokens)).toEqual(['-windowed', '-password=[REDACTED]', '-email=a@b.c', '-password', '[REDACTED]', '-character=Hero']);
    expect(maskSensitiveArgs(tokens)).toEqual(['-windowed', '-password=***', '-email=a@b.c', '-password', '***', '-character=Hero']);
    const line = formatArgsForLog(tokens);
    expect(line).not.toContain('supersecret');
    expect(line).not.toContain('other');
    expect(line).toContain('-password=[REDACTED]');
    expect(maskSensitiveArgs(['-PASSWORD=secret'])).toEqual(['-PASSWORD=***']);
    expect(redactArgsForLog(['-PASSWORD=secret'])).toEqual(['-PASSWORD=[REDACTED]']);
  });

  it('parseFlagToken splits classic and inline forms', () => {
    expect(parseFlagToken('-password=abc')).toEqual({ flag: '-password', inlineValue: 'abc', raw: '-password=abc' });
    expect(parseFlagToken('-Screen=1280x720')).toEqual({ flag: '-screen', inlineValue: '1280x720', raw: '-Screen=1280x720' });
    expect(parseFlagToken('-password')).toEqual({ flag: '-password', inlineValue: null, raw: '-password' });
    expect(parseFlagToken('-12')).toBeNull();
    expect(parseFlagToken('value')).toBeNull();
    expect(parseFlagToken('-password=a=b')?.inlineValue).toBe('a=b');
  });
});

describe('log redaction helpers', () => {
  it('redacts values after -password (case-insensitive) for logs', () => {
    expect(redactArgsForLog(['-windowed', '-password', 'hunter2', '-character', 'Hero'])).toEqual([
      '-windowed',
      '-password',
      '[REDACTED]',
      '-character',
      'Hero',
    ]);
    const line = formatArgsForLog(['-email', 'a@b.c', '-password', 'hunter2', '-windowed']);
    expect(line).not.toContain('hunter2');
    expect(line).toBe('-email a@b.c -password [REDACTED] -windowed');
  });

  it('masks with *** for validation output', () => {
    expect(maskSensitiveArgs(['-PASSWORD', 'secret', '-x'])).toEqual(['-PASSWORD', '***', '-x']);
    expect(maskSensitiveArgs(['-password'])).toEqual(['-password']);
  });
});

describe('double-dash flag forms (hardening residual: --password=… display nit)', () => {
  it('masks --password=<value> and -password=<value> in normalized output and warnings', () => {
    for (const [input, expectedNormalized, expectedToken] of [
      ['--windowed --password=supersecret', '--windowed --password=***', '--password=***'],
      ['-windowed -password=supersecret', '-windowed -password=***', '-password=***'],
      ['--windowed --Password=TopSecret', '--windowed --Password=***', '--Password=***'],
    ] as const) {
      const result = validateArgs(input);
      expect(result.ok).toBe(true);
      expect(result.normalized).toBe(expectedNormalized);
      expect(JSON.stringify(result)).not.toContain('supersecret');
      expect(JSON.stringify(result)).not.toContain('TopSecret');
      expect(result.warnings).toEqual([
        { token: expectedToken, message: expect.stringMatching(/managed by the tool/i) },
      ]);
      expect(result.warnings.some((w) => /Missing value/.test(w.message))).toBe(false);
    }
  });

  it('masks --password <value> and -password <value> in normalized output without echoing the secret', () => {
    for (const [input, expectedNormalized] of [
      ['--windowed --password supersecret', '--windowed --password ***'],
      ['-windowed -password supersecret', '-windowed -password ***'],
    ] as const) {
      const result = validateArgs(input);
      expect(result.ok).toBe(true);
      expect(result.normalized).toBe(expectedNormalized);
      expect(JSON.stringify(result)).not.toContain('supersecret');
      expect(result.warnings).toEqual([{ token: expect.stringMatching(/^--?password$/), message: expect.stringMatching(/managed by the tool/i) }]);
    }
  });

  it('treats --email=/--email and --character=/--character as managed flag forms', () => {
    const inline = validateArgs('--email=me@example.com --character=MyHero --windowed');
    expect(inline.ok).toBe(true);
    expect(inline.normalized).toBe('--email=me@example.com --character=MyHero --windowed');
    expect(inline.warnings).toEqual([
      { token: '--email=me@example.com', message: expect.stringMatching(/managed by the tool/i) },
      { token: '--character=MyHero', message: expect.stringMatching(/managed by the tool/i) },
    ]);
    const spaced = validateArgs('--email me@example.com --character MyHero');
    expect(spaced.normalized).toBe('--email me@example.com --character MyHero');
    expect(spaced.warnings.map((w) => w.token)).toEqual(['--email', '--character']);
  });

  it('redacts and masks all four password forms in log/display helpers', () => {
    const tokens = [
      '--windowed',
      '--password=supersecret',
      '-password=supersecret',
      '--password',
      'spaced-secret',
      '-password',
      'other-secret',
      '-Password=MixedSecret',
      '--email=me@example.com',
    ];
    const masked = maskSensitiveArgs(tokens);
    expect(masked).toEqual([
      '--windowed',
      '--password=***',
      '-password=***',
      '--password',
      '***',
      '-password',
      '***',
      '-Password=***',
      '--email=me@example.com',
    ]);
    const redacted = redactArgsForLog(tokens);
    expect(redacted).toEqual([
      '--windowed',
      '--password=[REDACTED]',
      '-password=[REDACTED]',
      '--password',
      '[REDACTED]',
      '-password',
      '[REDACTED]',
      '-Password=[REDACTED]',
      '--email=me@example.com',
    ]);
    const line = formatArgsForLog(tokens);
    for (const secret of ['supersecret', 'spaced-secret', 'other-secret', 'MixedSecret']) {
      expect(line).not.toContain(secret);
      expect(JSON.stringify({ masked, redacted, line })).not.toContain(secret);
    }
    expect(line).toContain('--password=[REDACTED]');
    expect(line).toContain('-password [REDACTED]');
  });

  it('composeLaunchArgs recognises --password=/--email=/--password forms for duplicate prevention', () => {
    const base = { autoLogin: true, email: 'hero@example.com', password: 'realpw', characterName: '' };
    expect(composeLaunchArgs({ ...base, baseArgs: '-windowed --password=oldpw' }).tokens).toEqual([
      '-windowed',
      '--password=oldpw',
    ]);
    expect(composeLaunchArgs({ ...base, baseArgs: '-windowed --Password=oldpw' }).tokens).toEqual([
      '-windowed',
      '--Password=oldpw',
    ]);
    expect(composeLaunchArgs({ ...base, baseArgs: '-windowed --email=custom@example.com' }).tokens).toEqual([
      '-windowed',
      '--email=custom@example.com',
    ]);
    expect(composeLaunchArgs({ ...base, baseArgs: '-windowed --password oldpw' }).tokens).toEqual([
      '-windowed',
      '--password',
      'oldpw',
    ]);
    expect(composeLaunchArgs({ ...base, baseArgs: '-windowed --email custom@example.com --password oldpw' }).tokens).toEqual([
      '-windowed',
      '--email',
      'custom@example.com',
      '--password',
      'oldpw',
      '-character',
      AUTO_LOGIN_CHARACTER_PLACEHOLDER,
    ]);
    expect(composeLaunchArgs({ ...base, autoLogin: false, characterName: 'Hero', baseArgs: '-windowed --character=PresetHero' }).tokens).toEqual([
      '-windowed',
      '--character=PresetHero',
    ]);
    expect(composeLaunchArgs({ ...base, autoLogin: false, characterName: 'Hero', baseArgs: '-windowed --character PresetHero' }).tokens).toEqual([
      '-windowed',
      '--character',
      'PresetHero',
    ]);
  });

  it('parseFlagToken canonicalises double-dash flags while preserving the raw token', () => {
    expect(parseFlagToken('--password=abc')).toEqual({ flag: '-password', inlineValue: 'abc', raw: '--password=abc' });
    expect(parseFlagToken('--Screen=1280x720')).toEqual({ flag: '-screen', inlineValue: '1280x720', raw: '--Screen=1280x720' });
    expect(parseFlagToken('--password')).toEqual({ flag: '-password', inlineValue: null, raw: '--password' });
    expect(parseFlagToken('--12')).toBeNull();
  });
});

describe('auto-login requires -character (placeholder)', () => {
  it('appends the placeholder with autoLogin + credentials and no configured/override/base character', () => {
    const result = composeLaunchArgs({
      baseArgs: '-windowed -nosound',
      autoLogin: true,
      email: 'hero@example.com',
      password: 'pw',
      characterName: '',
    });
    expect(result.ok).toBe(true);
    expect(result.tokens).toEqual([
      '-windowed',
      '-nosound',
      '-email',
      'hero@example.com',
      '-password',
      'pw',
      '-character',
      AUTO_LOGIN_CHARACTER_PLACEHOLDER,
    ]);
    expect(AUTO_LOGIN_CHARACTER_PLACEHOLDER.length).toBeGreaterThan(0);
    expect(result.argsLine).toContain(`-character ${AUTO_LOGIN_CHARACTER_PLACEHOLDER}`);
    // Log helper redacts only the password; the character placeholder stays visible.
    expect(formatArgsForLog(result.tokens)).toBe(
      `-windowed -nosound -email hero@example.com -password [REDACTED] -character ${AUTO_LOGIN_CHARACTER_PLACEHOLDER}`,
    );
    expect(result.tokens.filter((t) => t === '-character')).toHaveLength(1);
  });

  it('keeps the configured character instead of the placeholder', () => {
    const result = composeLaunchArgs({
      baseArgs: '-windowed',
      autoLogin: true,
      email: 'hero@example.com',
      password: 'pw',
      characterName: '  My Hero  ',
    });
    expect(result.tokens).toEqual([
      '-windowed',
      '-email',
      'hero@example.com',
      '-password',
      'pw',
      '-character',
      'My Hero',
    ]);
    expect(result.tokens).not.toContain(AUTO_LOGIN_CHARACTER_PLACEHOLDER);
  });

  it('restart override replaces the placeholder/config with exactly one character token', () => {
    const result = composeLaunchArgs({
      baseArgs: '-windowed',
      autoLogin: true,
      email: 'hero@example.com',
      password: 'pw',
      characterName: '',
      characterOverride: '  Alt Hero ',
    });
    expect(result.tokens).toEqual([
      '-windowed',
      '-email',
      'hero@example.com',
      '-password',
      'pw',
      '-character',
      'Alt Hero',
    ]);
    expect(result.tokens.filter((t) => t === '-character')).toHaveLength(1);
    expect(result.tokens).not.toContain(AUTO_LOGIN_CHARACTER_PLACEHOLDER);
  });

  it('keeps a base-args -character (preset/extraArgs wins) and adds no placeholder', () => {
    for (const baseArgs of ['-windowed -character Preset', '-windowed -character=Preset', '-windowed --character Preset']) {
      const result = composeLaunchArgs({
        baseArgs,
        autoLogin: true,
        email: 'hero@example.com',
        password: 'pw',
        characterName: '',
      });
      expect(result.tokens, baseArgs).not.toContain(AUTO_LOGIN_CHARACTER_PLACEHOLDER);
      expect(result.tokens.join(' '), baseArgs).toContain('Preset');
      // If the base already has both credentials, no duplicate pair is added either.
      const withCreds = composeLaunchArgs({
        baseArgs: `${baseArgs} -email a@b.c -password basepw`,
        autoLogin: true,
        email: 'hero@example.com',
        password: 'pw',
        characterName: '',
      });
      expect(withCreds.tokens, baseArgs).not.toContain(AUTO_LOGIN_CHARACTER_PLACEHOLDER);
      expect(withCreds.tokens.filter((t) => t === '-email' || t === '-password')).toHaveLength(2);
    }
  });

  it('adds the placeholder when autoLogin is enabled and base args already contain both credentials', () => {
    const spaced = composeLaunchArgs({
      baseArgs: '-windowed -email base@example.com -password basepw',
      autoLogin: true,
      email: 'hero@example.com',
      password: 'pw',
      characterName: '',
    });
    expect(spaced.tokens).toEqual([
      '-windowed',
      '-email',
      'base@example.com',
      '-password',
      'basepw',
      '-character',
      AUTO_LOGIN_CHARACTER_PLACEHOLDER,
    ]);
    expect(spaced.tokens.filter((t) => t === '-email' || t === '-password')).toHaveLength(2);

    const inline = composeLaunchArgs({
      baseArgs: '-windowed -email=base@example.com -password=basepw',
      autoLogin: true,
      email: '',
      password: null,
      characterName: '',
    });
    expect(inline.tokens).toEqual([
      '-windowed',
      '-email=base@example.com',
      '-password=basepw',
      '-character',
      AUTO_LOGIN_CHARACTER_PLACEHOLDER,
    ]);
  });

  it('never adds credentials or the placeholder when autoLogin is false', () => {
    const blank = composeLaunchArgs({
      baseArgs: '-windowed',
      autoLogin: false,
      email: 'hero@example.com',
      password: 'pw',
      characterName: '',
    });
    expect(blank.tokens).toEqual(['-windowed']);

    const baseCreds = composeLaunchArgs({
      baseArgs: '-windowed -email a@b.c -password basepw',
      autoLogin: false,
      email: 'hero@example.com',
      password: 'pw',
      characterName: '',
    });
    expect(baseCreds.tokens).toEqual(['-windowed', '-email', 'a@b.c', '-password', 'basepw']);
    expect(baseCreds.tokens).not.toContain('-character');
    expect(baseCreds.tokens).not.toContain(AUTO_LOGIN_CHARACTER_PLACEHOLDER);
  });

  it('does not add the placeholder when credentials are incomplete', () => {
    const noEmail = composeLaunchArgs({
      baseArgs: '-windowed',
      autoLogin: true,
      email: '',
      password: 'pw',
      characterName: '',
    });
    expect(noEmail.tokens).toEqual(['-windowed']);
    const noPassword = composeLaunchArgs({
      baseArgs: '-windowed',
      autoLogin: true,
      email: 'hero@example.com',
      password: null,
      characterName: '',
    });
    expect(noPassword.tokens).toEqual(['-windowed']);
    // Base args with only one credential: existing duplicate-prevention keeps the base, no placeholder.
    const emailOnlyBase = composeLaunchArgs({
      baseArgs: '-windowed -email custom@example.com',
      autoLogin: true,
      email: 'hero@example.com',
      password: 'pw',
      characterName: '',
    });
    expect(emailOnlyBase.tokens).toEqual(['-windowed', '-email', 'custom@example.com']);
  });
});

describe('password values beginning with a dash (P2-3)', () => {
  it('masks quoted -password "-hunter2" in normalized output/warnings without any other warnings', () => {
    const result = validateArgs('-password "-hunter2"');
    expect(result.ok).toBe(true);
    expect(result.normalized).toBe('-password ***');
    expect(result.warnings).toEqual([{ token: '-password', message: expect.stringMatching(/managed by the tool/i) }]);
    expect(JSON.stringify(result)).not.toContain('hunter2');
    expect(result.warnings.some((w) => /Missing value|Unknown argument/.test(w.message))).toBe(false);
  });

  it('masks quoted --password "-x=y" in normalized output/warnings', () => {
    const result = validateArgs('--password "-x=y"');
    expect(result.ok).toBe(true);
    expect(result.normalized).toBe('--password ***');
    expect(result.warnings).toEqual([{ token: '--password', message: expect.stringMatching(/managed by the tool/i) }]);
    expect(JSON.stringify(result)).not.toContain('-x=y');
    expect(result.warnings.some((w) => /Missing value|Unknown argument/.test(w.message))).toBe(false);
  });

  it('treats unquoted unknown flag-like tokens after password as its sensitive value', () => {
    for (const [input, expected] of [
      ['-password -hunter2', '-password ***'],
      ['--password -x=y', '--password ***'],
      ['-windowed -password -secret', '-windowed -password ***'],
    ] as const) {
      const result = validateArgs(input);
      expect(result.ok).toBe(true);
      expect(result.normalized).toBe(expected);
      expect(result.warnings).toEqual([
        { token: expect.stringMatching(/^--?password$/), message: expect.stringMatching(/managed by the tool/i) },
      ]);
      const json = JSON.stringify(result);
      expect(json).not.toContain('hunter2');
      expect(json).not.toContain('-x=y');
      expect(json).not.toContain('-secret');
    }
  });

  it('keeps genuine known flags after a bare -password as missing-value flags (not password values)', () => {
    const result = validateArgs('-password -windowed');
    expect(result.ok).toBe(true);
    expect(result.normalized).toBe('-password -windowed');
    expect(result.warnings.map((w) => w.message)).toEqual([
      expect.stringMatching(/managed by the tool/i),
      'Missing value for -password',
    ]);
    // ...but a quoted known-flag-looking token IS the password value and is masked.
    const quoted = validateArgs('-password "-windowed"');
    expect(quoted.normalized).toBe('-password ***');
    expect(quoted.warnings).toEqual([{ token: '-password', message: expect.stringMatching(/managed by the tool/i) }]);
  });

  it('masks/redacts immediate password values starting with a dash in all helpers', () => {
    for (const tokens of [
      ['-windowed', '-password', '-hunter2'],
      ['--windowed', '--password', '-x=y'],
    ]) {
      const masked = maskSensitiveArgs(tokens);
      const redacted = redactArgsForLog(tokens);
      const line = formatArgsForLog(tokens);
      expect(masked.at(-1)).toBe('***');
      expect(redacted.at(-1)).toBe('[REDACTED]');
      expect(line).not.toContain('hunter2');
      expect(line).not.toContain('-x=y');
      expect(JSON.stringify({ masked, redacted, line })).not.toContain('hunter2');
      expect(JSON.stringify({ masked, redacted, line })).not.toContain('-x=y');
    }
    expect(maskSensitiveArgs(['-password', '-hunter2'])).toEqual(['-password', '***']);
    expect(redactArgsForLog(['-password', '-hunter2'])).toEqual(['-password', '[REDACTED]']);
    expect(formatArgsForLog(['-password', '-hunter2'])).toBe('-password [REDACTED]');
  });

  it('passes a stored auto-login password like -secret as one value token, masks it and never duplicates it', () => {
    const composed = composeLaunchArgs({
      baseArgs: '',
      autoLogin: true,
      email: 'hero@example.com',
      password: '-secret',
      characterName: '',
    });
    expect(composed.ok).toBe(true);
    expect(composed.tokens).toEqual([
      '-email',
      'hero@example.com',
      '-password',
      '-secret',
      '-character',
      AUTO_LOGIN_CHARACTER_PLACEHOLDER,
    ]);
    expect(formatArgsForLog(composed.tokens)).toBe(
      `-email hero@example.com -password [REDACTED] -character ${AUTO_LOGIN_CHARACTER_PLACEHOLDER}`,
    );
    expect(maskSensitiveArgs(composed.tokens)).toEqual([
      '-email',
      'hero@example.com',
      '-password',
      '***',
      '-character',
      AUTO_LOGIN_CHARACTER_PLACEHOLDER,
    ]);
    expect(redactArgsForLog(composed.tokens)).toEqual([
      '-email',
      'hero@example.com',
      '-password',
      '[REDACTED]',
      '-character',
      AUTO_LOGIN_CHARACTER_PLACEHOLDER,
    ]);
    const validated = validateArgs(composed.argsLine);
    expect(validated.ok).toBe(true);
    expect(validated.normalized).toBe(
      `-email hero@example.com -password *** -character ${AUTO_LOGIN_CHARACTER_PLACEHOLDER}`,
    );
    expect(JSON.stringify(validated)).not.toContain('-secret');
    expect(validated.warnings.map((w) => w.token)).toEqual(['-email', '-password', '-character']);
    expect(validated.warnings.some((w) => /Missing value|Unknown argument/.test(w.message))).toBe(false);

    // Base args that already carry a spaced password (even with a dash-leading value) block duplicates.
    const existing = composeLaunchArgs({
      baseArgs: '-windowed -password -secret',
      autoLogin: true,
      email: 'hero@example.com',
      password: '-secret',
      characterName: '',
    });
    expect(existing.tokens).toEqual(['-windowed', '-password', '-secret']);
    expect(existing.tokens.filter((t) => t === '-password')).toHaveLength(1);
    expect(formatArgsForLog(existing.tokens)).toBe('-windowed -password [REDACTED]');
  });

  it('tokenizer keeps the plain result shape and exposes quote provenance via tokenizeArgsDetailed', () => {
    expect(tokenizeArgsDetailed('-password "-hunter2" -windowed')).toEqual({
      ok: true,
      tokens: ['-password', '-hunter2', '-windowed'],
      quoted: [false, true, false],
    });
    expect(tokenizeArgs('-password "-hunter2"')).toEqual({ ok: true, tokens: ['-password', '-hunter2'] });
  });
});
