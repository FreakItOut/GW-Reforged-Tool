import { describe, expect, it } from 'vitest';
import type { NotificationConfig, TradeAlert, TradeMessage } from '@shared/contracts';
import {
  formatGold,
  isQuietHours,
  matchAlertRule,
  matchesAlertRule,
  parsePriceHints,
  parseTradeIntent,
  stripWikiHtml,
} from '@shared/domain/trade';

const alertBase: TradeAlert = {
  id: 'a1',
  name: 'Ectos',
  enabled: true,
  channels: [],
  direction: 'any',
  mode: 'contains',
  pattern: 'ecto',
  caseSensitive: false,
  actions: { desktop: true, sound: false, discord: false },
  createdAt: '2026-01-01T00:00:00.000Z',
};

function msg(overrides: Partial<TradeMessage> = {}): TradeMessage {
  return {
    id: 'kamadan:1',
    channel: 'kamadan',
    sender: 'Seller',
    message: 'WTS 5 ectos 5k',
    timestamp: 1_700_000_000_000,
    ...overrides,
  };
}

describe('parseTradeIntent', () => {
  it('detects selling keywords', () => {
    expect(parseTradeIntent('WTS 5 arms')).toBe('wts');
    expect(parseTradeIntent('wts: 10e')).toBe('wts');
    expect(parseTradeIntent('Selling 20 ectos')).toBe('wts');
    expect(parseTradeIntent('s> 5k')).toBe('wts');
    expect(parseTradeIntent('S > osrs gold')).toBe('wts');
  });

  it('detects buying keywords', () => {
    expect(parseTradeIntent('WTB 10e')).toBe('wtb');
    expect(parseTradeIntent('wtb: zkeys')).toBe('wtb');
    expect(parseTradeIntent('Buying 5 arms')).toBe('wtb');
    expect(parseTradeIntent('B> 2k')).toBe('wtb');
  });

  it('returns other for WTT, neutral text and empty input', () => {
    expect(parseTradeIntent('WTT 5 arms for ectos')).toBe('other');
    expect(parseTradeIntent('WTT/WTT barter only')).toBe('other');
    expect(parseTradeIntent('hello world')).toBe('other');
    expect(parseTradeIntent('')).toBe('other');
  });

  it('uses the first occurrence when both WTS and WTB appear', () => {
    expect(parseTradeIntent('WTS/WTB 5k')).toBe('wts');
    expect(parseTradeIntent('WTB/WTS 5k')).toBe('wtb');
    expect(parseTradeIntent('wtb 2e wts 3e')).toBe('wtb');
    expect(parseTradeIntent('selling and buying')).toBe('wts');
  });

  it('does not treat words containing the tokens as flags', () => {
    expect(parseTradeIntent('newts are cute')).toBe('other'); // "newts" contains "wts" but no word boundary
    expect(parseTradeIntent('this is a wts-like test')).toBe('wts'); // hyphen is a boundary
  });
});

describe('matchesAlertRule', () => {
  it('matches enabled substring rules case-insensitively by default', () => {
    expect(matchesAlertRule(alertBase, msg({ message: 'WTS 5 ECTOS' }))).toBe(true);
    expect(matchesAlertRule(alertBase, msg({ message: 'WTS 5 arms' }))).toBe(false);
    expect(matchAlertRule).toBe(matchesAlertRule);
  });

  it('respects case sensitivity', () => {
    const rule: TradeAlert = { ...alertBase, pattern: 'Ecto', caseSensitive: true };
    expect(matchesAlertRule(rule, msg({ message: 'WTS 5 Ectos' }))).toBe(true);
    expect(matchesAlertRule(rule, msg({ message: 'WTS 5 ectos' }))).toBe(false);
  });

  it('never matches disabled rules or empty patterns', () => {
    expect(matchesAlertRule({ ...alertBase, enabled: false }, msg())).toBe(false);
    expect(matchesAlertRule({ ...alertBase, pattern: '' }, msg())).toBe(false);
  });

  it('filters by channel (empty array = both)', () => {
    const kamadanOnly: TradeAlert = { ...alertBase, channels: ['kamadan'] };
    expect(matchesAlertRule(kamadanOnly, msg({ channel: 'kamadan' }))).toBe(true);
    expect(matchesAlertRule(kamadanOnly, msg({ channel: 'ascalon' }))).toBe(false);
    expect(matchesAlertRule(alertBase, msg({ channel: 'ascalon' }))).toBe(true);
  });

  it('filters by direction using message intent', () => {
    const wtsRule: TradeAlert = { ...alertBase, direction: 'wts' };
    const wtbRule: TradeAlert = { ...alertBase, direction: 'wtb' };
    expect(matchesAlertRule(wtsRule, msg({ message: 'WTS ectos' }))).toBe(true);
    expect(matchesAlertRule(wtsRule, msg({ message: 'WTB ectos' }))).toBe(false);
    expect(matchesAlertRule(wtsRule, msg({ message: 'WTT ectos' }))).toBe(false);
    expect(matchesAlertRule(wtbRule, msg({ message: 'WTB ectos' }))).toBe(true);
    expect(matchesAlertRule(wtbRule, msg({ message: 'WTS ectos' }))).toBe(false);
  });

  it('only searches the message body, not the sender', () => {
    const rule: TradeAlert = { ...alertBase, pattern: 'EctoKing' };
    expect(matchesAlertRule(rule, msg({ sender: 'EctoKing', message: 'WTS 5 arms' }))).toBe(false);
    expect(matchesAlertRule(rule, msg({ sender: 'someone', message: 'WTS 5 ectoking' }))).toBe(true);
  });

  it('supports regex mode with case flag and never throws on invalid regex', () => {
    const regexRule: TradeAlert = { ...alertBase, mode: 'regex', pattern: '\\b\\d+\\s*ectos?\\b' };
    expect(matchesAlertRule(regexRule, msg({ message: 'WTS 20 Ectos' }))).toBe(true);
    expect(matchesAlertRule(regexRule, msg({ message: 'WTS ectos' }))).toBe(false);
    const sensitive: TradeAlert = { ...regexRule, pattern: 'WTS', caseSensitive: true };
    expect(matchesAlertRule(sensitive, msg({ message: 'wts 5e' }))).toBe(false);
    expect(matchesAlertRule({ ...alertBase, mode: 'regex', pattern: '([unclosed' }, msg())).toBe(false);
    expect(() => matchesAlertRule({ ...alertBase, mode: 'regex', pattern: '[' }, msg())).not.toThrow();
  });
});

describe('parsePriceHints', () => {
  it('parses common gold tokens', () => {
    expect(parsePriceHints('WTS 5k')).toEqual([{ raw: '5k', amount: 5, unit: 'k', goldEstimate: 5000 }]);
    expect(parsePriceHints('750g')).toEqual([{ raw: '750g', amount: 750, unit: 'gold', goldEstimate: 750 }]);
    expect(parsePriceHints('2 plat')).toEqual([{ raw: '2 plat', amount: 2, unit: 'plat', goldEstimate: 2000 }]);
    expect(parsePriceHints('1 platinum')).toEqual([{ raw: '1 platinum', amount: 1, unit: 'plat', goldEstimate: 1000 }]);
  });

  it('parses ectos, arms and zkeys without a gold estimate', () => {
    const hints = parsePriceHints('WTS 20 ectos 5 arms 3 zkeys 1e 1z');
    expect(hints.map((h) => [h.amount, h.unit])).toEqual([
      [20, 'ecto'],
      [5, 'arms'],
      [3, 'zkeys'],
      [1, 'ecto'],
      [1, 'zkeys'],
    ]);
    expect(hints.every((h) => h.goldEstimate === undefined)).toBe(true);
    expect(hints[0].raw).toBe('20 ectos');
    expect(parsePriceHints('2 ecto')[0]).toMatchObject({ amount: 2, unit: 'ecto' });
    expect(parsePriceHints('1 arm')[0]).toMatchObject({ amount: 1, unit: 'arms' });
    expect(parsePriceHints('2 zkey')[0]).toMatchObject({ amount: 2, unit: 'zkeys' });
  });

  it('supports decimal points and commas', () => {
    expect(parsePriceHints('1.5k')[0]).toMatchObject({ amount: 1.5, unit: 'k', goldEstimate: 1500 });
    expect(parsePriceHints('1,5k')[0]).toMatchObject({ amount: 1.5, unit: 'k', goldEstimate: 1500 });
    expect(parsePriceHints('2.25 plat')[0]).toMatchObject({ amount: 2.25, unit: 'plat', goldEstimate: 2250 });
  });

  it('returns multiple hints sorted by position', () => {
    const hints = parsePriceHints('WTS 5k + 20e + 750g or 2 plat');
    expect(hints.map((h) => h.raw)).toEqual(['5k', '20e', '750g', '2 plat']);
    expect(hints.map((h) => h.amount)).toEqual([5, 20, 750, 2]);
  });

  it('does not match inside words or when a unit boundary is missing', () => {
    expect(parsePriceHints('5keys')).toEqual([]);
    expect(parsePriceHints('abc5k')).toEqual([]);
    expect(parsePriceHints('5kg')).toEqual([]);
    expect(parsePriceHints('x2e')).toEqual([]);
    expect(parsePriceHints('')).toEqual([]);
    expect(parsePriceHints('no prices here')).toEqual([]);
  });

  it('handles large amounts and sentence punctuation', () => {
    expect(parsePriceHints('buying 100k.')[0]).toMatchObject({ amount: 100, unit: 'k', goldEstimate: 100000 });
    expect(parsePriceHints('12345g,')[0]).toMatchObject({ amount: 12345, unit: 'gold', goldEstimate: 12345 });
  });
});

describe('formatGold', () => {
  it('formats values below 1000 as rounded gold', () => {
    expect(formatGold(600)).toBe('600g');
    expect(formatGold(500)).toBe('500g');
    expect(formatGold(0)).toBe('0g');
    expect(formatGold(12.6)).toBe('13g');
    expect(formatGold(999.4)).toBe('999g');
  });

  it('formats values at or above 1000 as trimmed thousands', () => {
    expect(formatGold(1000)).toBe('1k');
    expect(formatGold(1500)).toBe('1.5k');
    expect(formatGold(5250)).toBe('5.25k');
    expect(formatGold(10000)).toBe('10k');
    expect(formatGold(1234)).toBe('1.23k');
    expect(formatGold(1250)).toBe('1.25k');
    expect(formatGold(123456)).toBe('123.46k');
  });

  it('handles non-finite input defensively', () => {
    expect(formatGold(Number.NaN)).toBe('0g');
    expect(formatGold(Number.POSITIVE_INFINITY)).toBe('0g');
  });
});

describe('isQuietHours', () => {
  const base: NotificationConfig = {
    desktop: true,
    sound: true,
    quietHoursEnabled: true,
    quietFrom: '22:00',
    quietTo: '08:00',
  };
  const local = (h: number, m = 0): Date => new Date(2026, 11, 24, h, m, 0);

  it('is false when quiet hours are disabled', () => {
    expect(isQuietHours({ ...base, quietHoursEnabled: false }, local(23, 30))).toBe(false);
  });

  it('handles ranges wrapping midnight', () => {
    expect(isQuietHours(base, local(22, 0))).toBe(true);
    expect(isQuietHours(base, local(23, 30))).toBe(true);
    expect(isQuietHours(base, local(0, 0))).toBe(true);
    expect(isQuietHours(base, local(7, 59))).toBe(true);
    expect(isQuietHours(base, local(8, 0))).toBe(false);
    expect(isQuietHours(base, local(21, 59))).toBe(false);
    expect(isQuietHours(base, local(12, 0))).toBe(false);
  });

  it('handles same-day ranges', () => {
    const day: NotificationConfig = { ...base, quietFrom: '09:00', quietTo: '17:30' };
    expect(isQuietHours(day, local(8, 59))).toBe(false);
    expect(isQuietHours(day, local(9, 0))).toBe(true);
    expect(isQuietHours(day, local(17, 29))).toBe(true);
    expect(isQuietHours(day, local(17, 30))).toBe(false);
  });

  it('treats equal from/to as no quiet window and malformed values as not quiet', () => {
    expect(isQuietHours({ ...base, quietFrom: '10:00', quietTo: '10:00' }, local(10, 0))).toBe(false);
    expect(isQuietHours({ ...base, quietFrom: '25:00', quietTo: '08:00' }, local(2, 0))).toBe(false);
  });
});

describe('stripWikiHtml', () => {
  it('removes tags, decodes entities and collapses whitespace', () => {
    expect(stripWikiHtml('<span class="searchmatch">Guild</span>  <b>Wars</b>')).toBe('Guild Wars');
    expect(stripWikiHtml('A &amp; B &lt;3 &quot;quoted&quot; &#39;x&#39;')).toBe('A & B <3 "quoted" \'x\'');
    expect(stripWikiHtml('caf&#233; &#x2014; ok')).toBe('café — ok');
    expect(stripWikiHtml('  line\n  break\t ')).toBe('line break');
    expect(stripWikiHtml('')).toBe('');
  });
});
