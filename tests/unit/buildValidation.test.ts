import { describe, expect, it } from 'vitest';
import catalogJson from '@shared/data/skills.json';
import type { BuildCatalog } from '@shared/contracts';
import { validateBuildInput } from '@shared/domain/buildValidation';
import { encodeSkillTemplate } from '@shared/domain/buildCodec';

const catalog = catalogJson as unknown as BuildCatalog;

function validInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'My Build',
    primary: 1,
    secondary: 0,
    attributes: [],
    skills: [0, 0, 0, 0, 0, 0, 0, 0],
    notes: '',
    tags: [],
    ...overrides,
  };
}

describe('validateBuildInput – valid builds', () => {
  it('accepts a complete build and computes code + points', () => {
    const result = validateBuildInput(
      validInput({
        name: '  Assassin Box  ',
        primary: 7,
        secondary: 1,
        attributes: [
          { attributeId: 35, rank: 12 },
          { attributeId: 29, rank: 12 },
          { attributeId: 31, rank: 3 },
        ],
        skills: [782, 780, 775, 1954, 952, 2356, 1649, 1018],
        notes: '  note text  ',
        tags: [' pve ', 'PvE', 'fast', '', 'fast'],
      }),
      catalog,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.build.name).toBe('Assassin Box');
    expect(result.build.attributes).toEqual([
      { attributeId: 29, rank: 12 },
      { attributeId: 31, rank: 3 },
      { attributeId: 35, rank: 12 },
    ]);
    expect(result.build.usedPoints).toBe(97 + 6 + 97);
    expect(result.build.notes).toBe('note text');
    expect(result.build.tags).toEqual(['pve', 'fast']);
    expect(result.build.code).toBe('OwFj0xfzITOMMMHMie4O0kxZ6PA');
  });

  it('drops rank-0 attributes and sorts ascending', () => {
    const result = validateBuildInput(
      validInput({
        attributes: [
          { attributeId: 40, rank: 12 },
          { attributeId: 3, rank: 0 },
          { attributeId: 37, rank: 9 },
          { attributeId: 39, rank: 9 },
        ],
        skills: [2209, 2233, 1585, 1566, 1769, 343, 2112, 2097],
      }),
      catalog,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.build.attributes.map((a) => a.attributeId)).toEqual([37, 39, 40]);
    expect(result.build.usedPoints).toBe(97 + 48 + 48);
    // Input order [40, 37, 39] is canonicalized to [37, 39, 40]; the original unsorted code differs.
    expect(result.build.code).toBe('OQAjUmnJKThi5ixYeYpbXFAhxgA');
    expect(result.build.code).toBe(
      encodeSkillTemplate({
        primary: 1,
        secondary: 0,
        attributes: result.build.attributes,
        skills: result.build.skills,
      }),
    );
  });

  it('accepts a build at exactly 200 points', () => {
    // 12 (97) + 9 (48) + 7 (28) + 5 (15) + 3 (6) + 2 (3) + 1 (1) = 198; add another rank 1 → 199,
    // and another rank 1 → 200 (all distinct valid attribute ids).
    const ids = catalog.attributes.map((a) => a.id);
    const ranks = [12, 9, 7, 5, 3, 2, 1, 1, 1]; // 97+48+28+15+6+3+1+1+1 = 200
    const attributes = ranks.map((rank, i) => ({ attributeId: ids[i], rank }));
    const result = validateBuildInput(validInput({ attributes }), catalog);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.build.usedPoints).toBe(200);
  });

  it('treats omitted notes/tags/attributes as empty', () => {
    const result = validateBuildInput(
      { name: 'Minimal', primary: 3, secondary: 0, skills: [0, 0, 0, 0, 0, 0, 0, 0] },
      catalog,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.build.notes).toBe('');
    expect(result.build.tags).toEqual([]);
    expect(result.build.attributes).toEqual([]);
    expect(result.build.usedPoints).toBe(0);
  });
});

describe('validateBuildInput – rejections', () => {
  const cases: Array<[string, Record<string, unknown>, RegExp]> = [
    ['bad name type', validInput({ name: 5 }), /name/i],
    ['empty name', validInput({ name: '   ' }), /name/i],
    ['name too long', validInput({ name: 'x'.repeat(81) }), /name/i],
    ['primary out of range (0)', validInput({ primary: 0 }), /Primary profession/i],
    ['primary out of range (11)', validInput({ primary: 11 }), /Primary profession/i],
    ['primary not integer', validInput({ primary: 1.5 }), /Primary profession/i],
    ['secondary out of range', validInput({ secondary: 11 }), /Secondary profession/i],
    ['secondary equals primary', validInput({ primary: 3, secondary: 3 }), /Secondary profession/i],
    ['attributes not a list', validInput({ attributes: 'nope' }), /Attributes/i],
    ['unknown attribute id', validInput({ attributes: [{ attributeId: 999, rank: 3 }] }), /Unknown attribute/i],
    ['rank above 12', validInput({ attributes: [{ attributeId: 21, rank: 13 }] }), /rank/i],
    ['negative rank', validInput({ attributes: [{ attributeId: 21, rank: -1 }] }), /rank/i],
    ['fractional rank', validInput({ attributes: [{ attributeId: 21, rank: 2.5 }] }), /rank/i],
    [
      'duplicate attribute',
      validInput({ attributes: [{ attributeId: 21, rank: 3 }, { attributeId: 21, rank: 4 }] }),
      /Duplicate attribute/i,
    ],
    ['skills not a list', validInput({ skills: 'abc' }), /Skills/i],
    ['too few skills', validInput({ skills: [1, 2, 3] }), /8 skill slots/i],
    ['too many skills', validInput({ skills: [0, 0, 0, 0, 0, 0, 0, 0, 0] }), /8 skill slots/i],
    ['unknown skill id', validInput({ skills: [999999, 0, 0, 0, 0, 0, 0, 0] }), /Unknown skill/i],
    ['negative skill id', validInput({ skills: [-1, 0, 0, 0, 0, 0, 0, 0] }), /Skill slot 1/i],
    ['fractional skill id', validInput({ skills: [1.5, 0, 0, 0, 0, 0, 0, 0] }), /Skill slot 1/i],
    ['notes not a string', validInput({ notes: 42 }), /Notes/i],
    ['notes too long', validInput({ notes: 'n'.repeat(4001) }), /Notes/i],
    ['tags not a list', validInput({ tags: 'pve' }), /Tags/i],
    ['tags with non-string', validInput({ tags: [1] }), /Tags/i],
    ['too many tags', validInput({ tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'] }), /tags/i],
  ];

  for (const [label, input, pattern] of cases) {
    it(`rejects: ${label}`, () => {
      const result = validateBuildInput(input, catalog);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(pattern);
    });
  }

  it('rejects builds over the 200 point budget', () => {
    const result = validateBuildInput(
      validInput({
        attributes: [
          { attributeId: 0, rank: 12 },
          { attributeId: 2, rank: 12 },
          { attributeId: 3, rank: 12 },
        ],
      }),
      catalog,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/exceed the limit \(291 \/ 200\)/);
  });

  it('rejects null and garbage inputs without throwing', () => {
    expect(validateBuildInput(null, catalog).ok).toBe(false);
    expect(validateBuildInput(undefined, catalog).ok).toBe(false);
    expect(validateBuildInput('build', catalog).ok).toBe(false);
    expect(validateBuildInput([], catalog).ok).toBe(false);
    expect(validateBuildInput(validInput(), null as unknown as BuildCatalog).ok).toBe(false);
  });
});
