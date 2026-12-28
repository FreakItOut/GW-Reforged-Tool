/**
 * Guild Wars skill template codec (shared, pure).
 *
 * A template string encodes a build as an LSB-first bit stream packed into 6-bit character
 * groups using the alphabet `ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=`
 * (no `=` padding is emitted). The stream carries a 4-bit header (14), a 4-bit version (0),
 * the primary/secondary profession, attributes, 8 skill slots and a trailing 1-bit zero
 * terminator.
 */

export const SKILL_TEMPLATE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';

/** Cost (in attribute points) of raising a rank from index → index + 1. Length = MAX_RANK. */
export const ATTRIBUTE_RANK_COSTS: readonly number[] = Object.freeze([
  1, 2, 3, 4, 5, 6, 7, 9, 11, 13, 16, 20,
]);

export const MAX_ATTRIBUTE_POINTS = 200;
export const MAX_RANK = 12;

export const SKILL_TEMPLATE_HEADER = 14;
export const SKILL_TEMPLATE_VERSION = 0;

export interface SkillTemplateAttribute {
  attributeId: number;
  rank: number;
}

export interface SkillTemplateData {
  primary: number;
  secondary: number;
  attributes: { attributeId: number; rank: number }[];
  skills: number[];
}

/** Number of bits required to represent `value` (0 → 1). */
export function bitLength(value: number): number {
  let v = Math.floor(Number.isFinite(value) ? value : 0);
  if (v <= 0) return 1;
  let bits = 1;
  v = Math.floor(v / 2);
  while (v > 0) {
    bits++;
    v = Math.floor(v / 2);
  }
  return bits;
}

/** Total attribute points needed to reach `rank` (0..12). Ranks outside the range are clamped. */
export function getRankCost(rank: number): number {
  const r = Math.min(MAX_RANK, Math.max(0, Math.floor(Number.isFinite(rank) ? rank : 0)));
  let total = 0;
  for (let i = 0; i < r; i++) total += ATTRIBUTE_RANK_COSTS[i];
  return total;
}

/**
 * Attribute points spent by a list of attributes (`{ rank }` entries, e.g. `BuildAttribute`).
 * Ranks are clamped to 0..12; non-finite values count as 0.
 */
export function getUsedAttributePoints(attributes: ReadonlyArray<{ rank: number }>): number {
  if (!Array.isArray(attributes)) return 0;
  let total = 0;
  for (const entry of attributes) {
    const rank = entry && typeof entry === 'object' ? entry.rank : 0;
    total += getRankCost(rank);
  }
  return total;
}

function toNonNegInt(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

class BitWriter {
  private readonly bits: number[] = [];

  write(value: number, count: number): void {
    let v = value;
    for (let i = 0; i < count; i++) {
      this.bits.push(v & 1);
      v = Math.floor(v / 2);
    }
  }

  toCode(): string {
    const out: string[] = [];
    for (let i = 0; i < this.bits.length; i += 6) {
      let index = 0;
      for (let j = 0; j < 6; j++) {
        const bit = i + j < this.bits.length ? this.bits[i + j] : 0;
        index |= bit << j;
      }
      out.push(SKILL_TEMPLATE_ALPHABET[index]);
    }
    return out.join('');
  }
}

/** Maximum accepted template code length (characters) on decode. */
export const MAX_TEMPLATE_CODE_LENGTH = 1024;

function compareAttributes(a: { attributeId: number; rank: number }, b: { attributeId: number; rank: number }): number {
  return a.attributeId - b.attributeId;
}

/**
 * Encode a single skill template to its canonical code.
 * Canonicalization: attributes with rank <= 0 are dropped, ranks are clamped to 0..12 and
 * attributes are sorted ascending by attribute id; skills are padded/truncated to 8 entries.
 * A 1-bit zero tail is always written after the skills.
 */
export function encodeSkillTemplate(t: SkillTemplateData): string {
  const primary = toNonNegInt(t.primary);
  const secondary = toNonNegInt(t.secondary);
  const rawAttributes = Array.isArray(t.attributes) ? t.attributes : [];
  const rawSkills = Array.isArray(t.skills) ? t.skills : [];
  const attributes = rawAttributes
    .map((a) => ({
      attributeId: toNonNegInt(a.attributeId),
      rank: Math.min(MAX_RANK, toNonNegInt(a.rank)),
    }))
    .filter((a) => a.rank > 0)
    .sort(compareAttributes);
  if (attributes.length > 15) {
    throw new Error('A skill template can encode at most 15 attributes');
  }
  const skills: number[] = [];
  for (let i = 0; i < 8; i++) skills.push(toNonNegInt(rawSkills[i] ?? 0));

  const w = new BitWriter();
  w.write(SKILL_TEMPLATE_HEADER, 4);
  w.write(SKILL_TEMPLATE_VERSION, 4);

  // Professions: 2-bit code, id length = code * 2 + 4
  const maxProfession = Math.max(primary, secondary);
  const professionLengthCode = Math.max(0, Math.floor((bitLength(maxProfession) - 4) / 2));
  if (professionLengthCode > 3) throw new Error('Profession id out of range for skill templates');
  const professionIdLength = professionLengthCode * 2 + 4;
  if (primary >= 1 << professionIdLength || secondary >= 1 << professionIdLength) {
    throw new Error('Profession id out of range for skill templates');
  }
  w.write(professionLengthCode, 2);
  w.write(primary, professionIdLength);
  w.write(secondary, professionIdLength);

  // Attributes
  w.write(attributes.length, 4);
  const maxAttributeId = attributes.reduce((m, a) => Math.max(m, a.attributeId), 0);
  const attributeLengthCode = Math.max(0, bitLength(maxAttributeId) - 4);
  const attributeIdLength = attributeLengthCode + 4;
  if (attributeLengthCode > 15 || maxAttributeId >= 1 << attributeIdLength) {
    throw new Error('Attribute id out of range for skill templates');
  }
  w.write(attributeLengthCode, 4);
  for (const attribute of attributes) {
    w.write(attribute.attributeId, attributeIdLength);
    w.write(attribute.rank, 4);
  }

  // Skills (always 8 entries)
  const maxSkillId = skills.reduce((m, s) => Math.max(m, s), 0);
  const skillLengthCode = Math.max(0, bitLength(maxSkillId) - 8);
  const skillIdLength = skillLengthCode + 8;
  if (skillLengthCode > 15 || maxSkillId >= 1 << skillIdLength) {
    throw new Error('Skill id out of range for skill templates');
  }
  w.write(skillLengthCode, 4);
  for (const skill of skills) w.write(skill, skillIdLength);

  // Non-optional zero tail bit
  w.write(0, 1);

  return w.toCode();
}

/**
 * Decode a skill template code. Returns null for invalid characters (including `=`), codes longer
 * than 1024 chars, wrong header/version, truncated data or out-of-range professions. Trailing
 * padding bits are ignored and decoded rank-0 attributes are kept.
 */
export function decodeSkillTemplate(code: string): SkillTemplateData | null {
  if (typeof code !== 'string') return null;
  const cleaned = code.replace(/\s+/g, '');
  if (cleaned.length === 0 || cleaned.length > MAX_TEMPLATE_CODE_LENGTH) return null;

  const bits: number[] = [];
  for (const ch of cleaned) {
    const index = SKILL_TEMPLATE_ALPHABET.indexOf(ch);
    // Index 64 ('=') is a padding character, not a valid 6-bit value.
    if (index < 0 || index >= 64) return null;
    for (let i = 0; i < 6; i++) bits.push((index >> i) & 1);
  }

  let pos = 0;
  const read = (count: number): number | null => {
    if (count < 0 || bits.length - pos < count) return null;
    let value = 0;
    for (let i = 0; i < count; i++) {
      value += bits[pos + i] << i;
    }
    pos += count;
    return value;
  };

  const header = read(4);
  if (header !== SKILL_TEMPLATE_HEADER) return null;
  const version = read(4);
  if (version !== SKILL_TEMPLATE_VERSION) return null;

  const professionLengthCode = read(2);
  if (professionLengthCode === null) return null;
  const professionIdLength = professionLengthCode * 2 + 4;
  const primary = read(professionIdLength);
  const secondary = read(professionIdLength);
  if (primary === null || secondary === null) return null;
  if (primary < 1 || primary > 10) return null;
  if (secondary < 0 || secondary > 10) return null;

  const attributeCount = read(4);
  const attributeLengthCode = read(4);
  if (attributeCount === null || attributeLengthCode === null) return null;
  if (attributeCount > 15) return null;
  const attributeIdLength = attributeLengthCode + 4;
  const attributes: { attributeId: number; rank: number }[] = [];
  for (let i = 0; i < attributeCount; i++) {
    const attributeId = read(attributeIdLength);
    const rank = read(4);
    if (attributeId === null || rank === null) return null;
    attributes.push({ attributeId, rank });
  }

  const skillLengthCode = read(4);
  if (skillLengthCode === null) return null;
  const skillIdLength = skillLengthCode + 8;
  const skills: number[] = [];
  for (let i = 0; i < 8; i++) {
    const skillId = read(skillIdLength);
    if (skillId === null) return null;
    skills.push(skillId);
  }

  return { primary, secondary, attributes, skills };
}
