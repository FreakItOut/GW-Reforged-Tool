/**
 * Build validation / normalization (shared, pure). Used by the builds service on save and import,
 * and by the renderer for live validation.
 */
import type { BuildAttribute, BuildCatalog } from '../contracts';
import { MAX_ATTRIBUTE_POINTS, MAX_RANK, encodeSkillTemplate, getUsedAttributePoints } from './buildCodec';
import { isPlainObject } from './util';

export interface NormalizedBuildInput {
  name: string;
  primary: number;
  secondary: number;
  attributes: BuildAttribute[];
  skills: number[];
  notes: string;
  tags: string[];
  usedPoints: number;
  code: string;
}

export type BuildValidationResult =
  | { ok: true; build: NormalizedBuildInput }
  | { ok: false; error: string };

export const MAX_BUILD_NAME_LENGTH = 80;
export const MAX_BUILD_NOTES_LENGTH = 4000;
export const MAX_BUILD_TAGS = 8;
export const MAX_BUILD_ATTRIBUTES = 15;

interface CatalogLookup {
  skillIds: Set<number>;
  attributeIds: Set<number>;
}

const lookupCache = new WeakMap<BuildCatalog, CatalogLookup>();

function getLookup(catalog: BuildCatalog): CatalogLookup {
  let lookup = lookupCache.get(catalog);
  if (!lookup) {
    lookup = {
      skillIds: new Set<number>(catalog.skills.map((s) => s.id)),
      attributeIds: new Set<number>(catalog.attributes.map((a) => a.id)),
    };
    lookupCache.set(catalog, lookup);
  }
  return lookup;
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

/**
 * Validate and normalize raw build input (IPC contract §7.2).
 * - name trimmed, 1..80 chars
 * - primary 1..10, secondary 0..10 (must differ from primary when non-zero)
 * - attributes: valid catalog ids, integer ranks 0..12, no duplicates, rank 0 dropped, sorted by id
 * - used points ≤ 200
 * - exactly 8 skill slots, 0 = empty, otherwise valid catalog ids
 * - notes trimmed ≤ 4000, tags trimmed/deduped (max 8)
 */
export function validateBuildInput(input: unknown, catalog: BuildCatalog): BuildValidationResult {
  if (!isPlainObject(input)) return { ok: false, error: 'Build data must be an object' };
  if (!catalog || !Array.isArray(catalog.skills) || !Array.isArray(catalog.attributes)) {
    return { ok: false, error: 'Build catalog is unavailable' };
  }
  const lookup = getLookup(catalog);

  if (typeof input.name !== 'string') return { ok: false, error: 'Build name is required' };
  const name = input.name.trim();
  if (name.length < 1 || name.length > MAX_BUILD_NAME_LENGTH) {
    return { ok: false, error: `Build name must be between 1 and ${MAX_BUILD_NAME_LENGTH} characters` };
  }

  const primary = input.primary;
  if (!isInteger(primary) || primary < 1 || primary > 10) {
    return { ok: false, error: 'Primary profession must be between 1 and 10' };
  }
  const secondary = input.secondary;
  if (!isInteger(secondary) || secondary < 0 || secondary > 10) {
    return { ok: false, error: 'Secondary profession must be between 0 and 10' };
  }
  if (secondary !== 0 && secondary === primary) {
    return { ok: false, error: 'Secondary profession must differ from the primary profession' };
  }

  if (input.attributes !== undefined && !Array.isArray(input.attributes)) {
    return { ok: false, error: 'Attributes must be a list' };
  }
  const rawAttributes = Array.isArray(input.attributes) ? input.attributes : [];
  const seenAttributes = new Set<number>();
  const keptAttributes: BuildAttribute[] = [];
  for (const raw of rawAttributes) {
    if (!isPlainObject(raw)) return { ok: false, error: 'Invalid attribute entry' };
    const id = raw.attributeId;
    const rank = raw.rank;
    if (!isInteger(id) || !lookup.attributeIds.has(id)) {
      return { ok: false, error: `Unknown attribute id: ${String(id)}` };
    }
    if (!isInteger(rank) || rank < 0 || rank > MAX_RANK) {
      return { ok: false, error: `Attribute rank must be between 0 and ${MAX_RANK}` };
    }
    if (seenAttributes.has(id)) return { ok: false, error: `Duplicate attribute id: ${id}` };
    seenAttributes.add(id);
    if (rank > 0) keptAttributes.push({ attributeId: id, rank });
  }
  keptAttributes.sort((a, b) => a.attributeId - b.attributeId);
  if (keptAttributes.length > MAX_BUILD_ATTRIBUTES) {
    return { ok: false, error: `A build can use at most ${MAX_BUILD_ATTRIBUTES} attributes` };
  }
  const usedPoints = getUsedAttributePoints(keptAttributes);
  if (usedPoints > MAX_ATTRIBUTE_POINTS) {
    return {
      ok: false,
      error: `Attribute points exceed the limit (${usedPoints} / ${MAX_ATTRIBUTE_POINTS})`,
    };
  }

  if (!Array.isArray(input.skills)) return { ok: false, error: 'Skills must be a list of 8 slots' };
  if (input.skills.length !== 8) return { ok: false, error: 'Exactly 8 skill slots are required' };
  const skills: number[] = [];
  for (let i = 0; i < 8; i++) {
    const skill = input.skills[i];
    if (!isInteger(skill) || skill < 0) {
      return { ok: false, error: `Skill slot ${i + 1} must be a valid skill id or 0` };
    }
    if (skill !== 0 && !lookup.skillIds.has(skill)) {
      return { ok: false, error: `Unknown skill id: ${skill}` };
    }
    skills.push(skill);
  }

  if (input.notes !== undefined && typeof input.notes !== 'string') {
    return { ok: false, error: 'Notes must be text' };
  }
  const notes = typeof input.notes === 'string' ? input.notes.trim() : '';
  if (notes.length > MAX_BUILD_NOTES_LENGTH) {
    return { ok: false, error: `Notes must be at most ${MAX_BUILD_NOTES_LENGTH} characters` };
  }

  if (input.tags !== undefined && !Array.isArray(input.tags)) {
    return { ok: false, error: 'Tags must be a list' };
  }
  const tags: string[] = [];
  const seenTags = new Set<string>();
  if (Array.isArray(input.tags)) {
    for (const rawTag of input.tags) {
      if (typeof rawTag !== 'string') return { ok: false, error: 'Tags must be text' };
      const tag = rawTag.trim();
      if (tag.length === 0) continue;
      const key = tag.toLowerCase();
      if (seenTags.has(key)) continue;
      seenTags.add(key);
      tags.push(tag);
    }
  }
  if (tags.length > MAX_BUILD_TAGS) {
    return { ok: false, error: `At most ${MAX_BUILD_TAGS} tags are allowed` };
  }

  let code: string;
  try {
    code = encodeSkillTemplate({ primary, secondary, attributes: keptAttributes, skills });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to encode build template' };
  }

  return {
    ok: true,
    build: {
      name,
      primary,
      secondary,
      attributes: keptAttributes,
      skills,
      notes,
      tags,
      usedPoints,
      code,
    },
  };
}
