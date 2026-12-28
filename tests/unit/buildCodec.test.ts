import { describe, expect, it } from 'vitest';
import {
  ATTRIBUTE_RANK_COSTS,
  MAX_ATTRIBUTE_POINTS,
  MAX_RANK,
  decodeSkillTemplate,
  encodeSkillTemplate,
  getRankCost,
  getUsedAttributePoints,
  type SkillTemplateData,
} from '@shared/domain/buildCodec';

const EMPTY_SKILLS = [0, 0, 0, 0, 0, 0, 0, 0];

describe('buildCodec – constants & attribute points', () => {
  it('exposes the documented constants', () => {
    expect(MAX_ATTRIBUTE_POINTS).toBe(200);
    expect(MAX_RANK).toBe(12);
    expect([...ATTRIBUTE_RANK_COSTS]).toEqual([1, 2, 3, 4, 5, 6, 7, 9, 11, 13, 16, 20]);
    expect(ATTRIBUTE_RANK_COSTS).toHaveLength(12);
  });

  it('computes cumulative rank costs', () => {
    expect(getRankCost(0)).toBe(0);
    expect(getRankCost(1)).toBe(1);
    expect(getRankCost(2)).toBe(3);
    expect(getRankCost(3)).toBe(6);
    expect(getRankCost(12)).toBe(97);
    // clamped
    expect(getRankCost(-3)).toBe(0);
    expect(getRankCost(99)).toBe(97);
    expect(getRankCost(Number.NaN)).toBe(0);
  });

  it('sums used attribute points and clamps ranks above 12', () => {
    expect(getUsedAttributePoints([])).toBe(0);
    expect(getUsedAttributePoints([{ rank: 12 }, { rank: 12 }])).toBe(194);
    expect(getUsedAttributePoints([{ rank: 12 }, { rank: 10 }, { rank: 8 }])).toBe(195); // 97 + 61 + 37
    expect(getUsedAttributePoints([{ rank: 12 }, { rank: 12 }, { rank: 1 }])).toBe(195);
    // 12/11/10 = 97 + 77 + 61 = 235 (over budget)
    expect(getUsedAttributePoints([{ rank: 12 }, { rank: 11 }, { rank: 10 }])).toBe(235);
    expect(getUsedAttributePoints([{ rank: 30 }])).toBe(97);
    expect(getUsedAttributePoints([{ rank: Number.NaN }])).toBe(0);
    expect(getUsedAttributePoints([{ rank: 1.9 }])).toBe(1);
  });
});

describe('buildCodec – reference fixtures (independent cross-check)', () => {
  it('fixture 1: Assassin/Warrior – decode + byte-identical re-encode', () => {
    const code = 'OwFj0xfzITOMMMHMie4O0kxZ6PA';
    const expected: SkillTemplateData = {
      primary: 7,
      secondary: 1,
      attributes: [
        { attributeId: 29, rank: 12 },
        { attributeId: 31, rank: 3 },
        { attributeId: 35, rank: 12 },
      ],
      skills: [782, 780, 775, 1954, 952, 2356, 1649, 1018],
    };
    const decoded = decodeSkillTemplate(code);
    expect(decoded).toEqual(expected);
    expect(encodeSkillTemplate(decoded as SkillTemplateData)).toBe(code);
    expect(encodeSkillTemplate(expected)).toBe(code);
  });

  it('fixture 2: Mesmer/Elementalist – decode + byte-identical re-encode', () => {
    const code = 'OQZDAswzQqDuNmOTP2kBBiOwlA';
    const expected: SkillTemplateData = {
      primary: 5,
      secondary: 6,
      attributes: [
        { attributeId: 0, rank: 12 },
        { attributeId: 2, rank: 12 },
        { attributeId: 3, rank: 3 },
      ],
      skills: [234, 878, 934, 979, 2358, 65, 930, 2416],
    };
    const decoded = decodeSkillTemplate(code);
    expect(decoded).toEqual(expected);
    expect(encodeSkillTemplate(decoded as SkillTemplateData)).toBe(code);
  });

  it('real wiki template (already canonical): Elementalist/Monk round-trips byte-identically', () => {
    const code = 'OgNDwcb/OkEtY9YmcXl+1CaB';
    const decoded = decodeSkillTemplate(code);
    expect(decoded).not.toBeNull();
    expect(decoded?.primary).toBe(6);
    expect(decoded?.secondary).toBe(3);
    expect(encodeSkillTemplate(decoded as SkillTemplateData)).toBe(code);
  });

  it('real wiki template (already canonical): Mesmer/Monk round-trips byte-identically', () => {
    const code = 'OQRCA8w0PQempjt4UVL4DAPF';
    const decoded = decodeSkillTemplate(code);
    expect(decoded?.primary).toBe(5);
    expect(decoded?.secondary).toBe(4);
    expect(encodeSkillTemplate(decoded as SkillTemplateData)).toBe(code);
  });

  it('real wiki template with unsorted attributes: decode → encode is canonical (sorted)', () => {
    const code = 'OQGjgyl5ZShi5ixYeYpbXFAhxg'; // Paragon/Warrior Imbagon
    const decoded = decodeSkillTemplate(code);
    expect(decoded).toEqual({
      primary: 9,
      secondary: 1,
      attributes: [
        { attributeId: 40, rank: 12 },
        { attributeId: 37, rank: 9 },
        { attributeId: 39, rank: 9 },
      ],
      skills: [2209, 2233, 1585, 1566, 1769, 343, 2112, 2097],
    });
    const reencoded = encodeSkillTemplate(decoded as SkillTemplateData);
    expect(decodeSkillTemplate(reencoded)).toEqual({
      ...(decoded as SkillTemplateData),
      attributes: [
        { attributeId: 37, rank: 9 },
        { attributeId: 39, rank: 9 },
        { attributeId: 40, rank: 12 },
      ],
    });
    // Encoding is idempotent once canonical.
    expect(encodeSkillTemplate(decodeSkillTemplate(reencoded) as SkillTemplateData)).toBe(reencoded);
  });
});

describe('buildCodec – canonicalization, tail and edge cases', () => {
  it('drops rank-0 attributes, sorts ascending, clamps ranks and pads skills to 8', () => {
    const messy: SkillTemplateData = {
      primary: 2,
      secondary: 0,
      attributes: [
        { attributeId: 44, rank: 12 },
        { attributeId: 3, rank: 0 },
        { attributeId: 23, rank: 99 },
        { attributeId: 25, rank: 7 },
      ],
      skills: [100, 200, 300],
    };
    const canonical: SkillTemplateData = {
      primary: 2,
      secondary: 0,
      attributes: [
        { attributeId: 23, rank: 12 },
        { attributeId: 25, rank: 7 },
        { attributeId: 44, rank: 12 },
      ],
      skills: [100, 200, 300, 0, 0, 0, 0, 0],
    };
    expect(encodeSkillTemplate(messy)).toBe(encodeSkillTemplate(canonical));
    expect(decodeSkillTemplate(encodeSkillTemplate(messy))).toEqual(canonical);
  });

  it('writes a zero tail bit even when the pre-tail bit length is a multiple of 6', () => {
    // 4 header + 4 version + 2 prof code + 2×4 prof ids + 4 attr count + 4 attr len code
    // + 1×(4-bit attr id + 4 rank) + 4 skill len code + 8×8 skills = 102 bits before the tail.
    const data: SkillTemplateData = {
      primary: 1,
      secondary: 0,
      attributes: [{ attributeId: 3, rank: 12 }],
      skills: EMPTY_SKILLS,
    };
    const code = encodeSkillTemplate(data);
    expect(code).toHaveLength(18); // 103 bits → 18 chars (17 without the tail bit)
    expect(code.endsWith('A')).toBe(true); // last 6-bit group is only the zero tail
    expect(decodeSkillTemplate(code)).toEqual(data);
    // The decoder tolerates a missing tail (17 chars) but we always emit it.
    expect(code.slice(0, -1)).toHaveLength(17);
    expect(decodeSkillTemplate(code.slice(0, -1))).toEqual(data);
  });

  it('round-trips an empty build (0 attributes, all skills 0)', () => {
    const data: SkillTemplateData = { primary: 1, secondary: 0, attributes: [], skills: EMPTY_SKILLS };
    const code = encodeSkillTemplate(data);
    expect(decodeSkillTemplate(code)).toEqual(data);
    expect(encodeSkillTemplate(decodeSkillTemplate(code) as SkillTemplateData)).toBe(code);
  });

  it('round-trips a maximal build (many attributes, 4-digit skill ids)', () => {
    const data: SkillTemplateData = {
      primary: 10,
      secondary: 5,
      attributes: [
        { attributeId: 0, rank: 12 },
        { attributeId: 2, rank: 12 },
        { attributeId: 3, rank: 12 },
        { attributeId: 41, rank: 11 },
        { attributeId: 42, rank: 9 },
        { attributeId: 43, rank: 8 },
        { attributeId: 44, rank: 7 },
      ],
      skills: [1, 2, 3, 1500, 2100, 2100, 2356, 2416],
    };
    const code = encodeSkillTemplate(data);
    expect(code.length).toBeGreaterThan(30);
    expect(decodeSkillTemplate(code)).toEqual(data);
    expect(encodeSkillTemplate(decodeSkillTemplate(code) as SkillTemplateData)).toBe(code);
  });

  it('trims surrounding whitespace inside codes', () => {
    const code = encodeSkillTemplate({ primary: 3, secondary: 0, attributes: [], skills: [1, 2, 3] });
    expect(decodeSkillTemplate(`  ${code}\n`)).toEqual(decodeSkillTemplate(code));
    expect(decodeSkillTemplate(code.slice(0, 4) + ' ' + code.slice(4))).toEqual(decodeSkillTemplate(code));
  });

  it('rejects invalid codes gracefully', () => {
    expect(decodeSkillTemplate('')).toBeNull();
    expect(decodeSkillTemplate('   ')).toBeNull();
    expect(decodeSkillTemplate('not a template!')).toBeNull();
    expect(decodeSkillTemplate('OQARUhAAAAAAAAAAAB=')).toBeNull(); // '=' padding rejected
    expect(decodeSkillTemplate('OQARUhAAAAAAAAAAA=')).toBeNull(); // '=' rejected even at end
    expect(decodeSkillTemplate('AQARUhAAAAAAAAAAAB')).toBeNull(); // header 0 (legacy)
    expect(decodeSkillTemplate('OQARUhAAAA')).toBeNull(); // truncated
    expect(decodeSkillTemplate('A'.repeat(1025))).toBeNull(); // too long
    expect(decodeSkillTemplate(undefined as unknown as string)).toBeNull();
    expect(decodeSkillTemplate(null as unknown as string)).toBeNull();
  });

  it('rejects out-of-range professions on decode', () => {
    const zeroPrimary = encodeSkillTemplate({ primary: 0, secondary: 1, attributes: [], skills: EMPTY_SKILLS });
    expect(decodeSkillTemplate(zeroPrimary)).toBeNull();
    const eleven = encodeSkillTemplate({ primary: 11, secondary: 1, attributes: [], skills: EMPTY_SKILLS });
    expect(decodeSkillTemplate(eleven)).toBeNull();
    const badSecondary = encodeSkillTemplate({ primary: 1, secondary: 12, attributes: [], skills: EMPTY_SKILLS });
    expect(decodeSkillTemplate(badSecondary)).toBeNull();
  });

  it('rejects non-zero version bits', () => {
    // Take a valid code and set the 4 version bits (positions 4..7) to 1.
    const code = encodeSkillTemplate({ primary: 3, secondary: 0, attributes: [], skills: EMPTY_SKILLS });
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
    const bits: number[] = [];
    for (const ch of code) {
      const idx = alphabet.indexOf(ch);
      for (let i = 0; i < 6; i++) bits.push((idx >> i) & 1);
    }
    bits[4] = 1; // version bit 0 set → version 1
    const chars: string[] = [];
    for (let i = 0; i < bits.length; i += 6) {
      let idx = 0;
      for (let j = 0; j < 6; j++) idx |= (bits[i + j] ?? 0) << j;
      chars.push(alphabet[idx]);
    }
    expect(decodeSkillTemplate(chars.join(''))).toBeNull();
  });

  it('uses 6-bit profession ids for ids above 15 when encoding', () => {
    // Not a valid Guild Wars profession id, so decoding returns null (out of 1..10), but the bit
    // stream must use profession length code 1 (6-bit ids) rather than truncating to 4 bits.
    const data: SkillTemplateData = { primary: 33, secondary: 3, attributes: [], skills: EMPTY_SKILLS };
    const code = encodeSkillTemplate(data);
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
    const bits: number[] = [];
    for (const ch of code) {
      const idx = alphabet.indexOf(ch);
      for (let i = 0; i < 6; i++) bits.push((idx >> i) & 1);
    }
    const read = (start: number, count: number): number => {
      let v = 0;
      for (let i = 0; i < count; i++) v += bits[start + i] << i;
      return v;
    };
    expect(read(0, 4)).toBe(14);
    expect(read(8, 2)).toBe(1); // length code 1 → 6-bit profession ids
    expect(read(10, 6)).toBe(33);
    expect(read(16, 6)).toBe(3);
    expect(decodeSkillTemplate(code)).toBeNull();
  });

  it('does not silently map a skill id larger than the chosen bit length', () => {
    // Skills max 2100 needs 12 bits (code 4).
    const data: SkillTemplateData = { primary: 3, secondary: 0, attributes: [], skills: [2100, 0, 0, 0, 0, 0, 0, 0] };
    expect(decodeSkillTemplate(encodeSkillTemplate(data))?.skills[0]).toBe(2100);
    // Values needing more than 19 bits are rejected by the encoder.
    expect(() =>
      encodeSkillTemplate({ primary: 3, secondary: 0, attributes: [], skills: [1 << 28, 0, 0, 0, 0, 0, 0, 0] }),
    ).toThrow();
  });
});
