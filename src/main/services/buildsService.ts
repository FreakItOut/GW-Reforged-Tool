import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import catalogJson from '@shared/data/skills.json';
import type { BuildCatalog, BuildRecord, BuildsState } from '@shared/contracts';
import { isPlainObject } from '@shared/domain/util';
import { MAX_ATTRIBUTE_POINTS } from '@shared/domain/buildCodec';
import { validateBuildInput } from '@shared/domain/buildValidation';
import type { EmitFn, LoggerLike } from './common';
import { noopEmit } from './common';
import { readJsonFile, writeJsonAtomic } from './fsUtil';

const BUNDLED_CATALOG = catalogJson as unknown as BuildCatalog;

export interface BuildsServiceOptions {
  userDataPath: string;
  emit?: EmitFn;
  logger?: LoggerLike;
  catalog?: BuildCatalog;
  now?: () => Date;
  newId?: () => string;
}

export interface BuildSaveResult {
  ok: boolean;
  build?: BuildRecord;
  error?: string;
}

function validIsoOr(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value))) return value;
  return fallback;
}

/**
 * Build library persisted in `builds.json`. Validation uses the shared build codec/catalog;
 * canonical template code + used points are recomputed on every save.
 *
 * Per Addendum A.1: `getState()` returns the full catalog (used by `builds:getState` and
 * `app:bootstrap`), while `builds:state` events and `builds:delete` results carry `catalog: []`.
 */
export class BuildsService {
  readonly filePath: string;
  private readonly emit: EmitFn;
  private readonly logger?: LoggerLike;
  private readonly catalog: BuildCatalog;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private builds: BuildRecord[] = [];
  private initialized = false;

  constructor(options: BuildsServiceOptions) {
    this.filePath = join(options.userDataPath, 'builds.json');
    this.emit = options.emit ?? noopEmit;
    this.logger = options.logger;
    this.catalog = options.catalog ?? BUNDLED_CATALOG;
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? (() => randomUUID());
  }

  init(): void {
    if (this.initialized) return;
    this.initialized = true;
    const result = readJsonFile<unknown>(this.filePath);
    if (!result.ok) {
      if (result.reason === 'corrupt') this.logger?.warn('builds.json is corrupt and was ignored');
      this.builds = [];
      return;
    }
    if (!Array.isArray(result.value)) {
      this.logger?.warn('builds.json does not contain a list; ignored');
      this.builds = [];
      return;
    }
    const records: BuildRecord[] = [];
    const seenIds = new Set<string>();
    for (const raw of result.value) {
      const record = this.sanitizeStoredRecord(raw);
      if (!record) {
        this.logger?.warn('Skipped an invalid build entry in builds.json');
        continue;
      }
      if (seenIds.has(record.id)) {
        this.logger?.warn(`Skipped duplicate build id "${record.id}" in builds.json`);
        continue;
      }
      seenIds.add(record.id);
      records.push(record);
    }
    this.builds = records;
  }

  /** Full state including the bundled skill catalog (for builds:getState + app:bootstrap). */
  getState(): BuildsState {
    this.ensureInit();
    return {
      builds: this.sortedBuilds(),
      catalog: this.catalog,
      maxPoints: MAX_ATTRIBUTE_POINTS,
    };
  }

  /** Light state for `builds:state` events and `builds:delete` results (`catalog: []`). */
  getStateForEvent(): BuildsState {
    this.ensureInit();
    return {
      builds: this.sortedBuilds(),
      // Events/delete results carry an empty catalog (Addendum A.1); renderers keep their cached one.
      catalog: [] as unknown as BuildCatalog,
      maxPoints: MAX_ATTRIBUTE_POINTS,
    };
  }

  /** All records (sorted newest-updated first). */
  getRecords(): BuildRecord[] {
    this.ensureInit();
    return this.sortedBuilds();
  }

  /** Create or update a build. Invalid input returns `{ok:false,error}` without writing. */
  save(input: unknown): BuildSaveResult {
    this.ensureInit();
    const validation = validateBuildInput(input, this.catalog);
    if (!validation.ok) return { ok: false, error: validation.error };

    const inputId = isPlainObject(input) && typeof input.id === 'string' && input.id.trim().length > 0 ? input.id.trim() : null;
    const existingIndex = inputId ? this.builds.findIndex((b) => b.id === inputId) : -1;
    const nowIso = this.now().toISOString();
    const existing = existingIndex >= 0 ? this.builds[existingIndex] : null;
    const record: BuildRecord = {
      id: existing ? existing.id : this.newId(),
      ...validation.build,
      createdAt: existing ? existing.createdAt : nowIso,
      updatedAt: nowIso,
    };
    const next = existing
      ? this.builds.map((b, i) => (i === existingIndex ? record : b))
      : [...this.builds, record];
    try {
      writeJsonAtomic(this.filePath, next);
    } catch (err) {
      this.logger?.error('Failed to persist builds.json', err instanceof Error ? err.message : undefined);
      return { ok: false, error: 'Failed to save the build to disk' };
    }
    this.builds = next;
    this.emit('builds:state', this.getStateForEvent());
    return { ok: true, build: { ...record, attributes: record.attributes.map((a) => ({ ...a })), skills: [...record.skills], tags: [...record.tags] } };
  }

  /** Delete a build by id (idempotent). Returns the light state (`catalog: []`). */
  delete(id: unknown): BuildsState {
    this.ensureInit();
    if (typeof id !== 'string' || id.length === 0) return this.getStateForEvent();
    const next = this.builds.filter((b) => b.id !== id);
    if (next.length !== this.builds.length) {
      try {
        writeJsonAtomic(this.filePath, next);
        this.builds = next;
        this.emit('builds:state', this.getStateForEvent());
      } catch (err) {
        this.logger?.error('Failed to persist builds.json', err instanceof Error ? err.message : undefined);
        throw new Error('Failed to delete the build from disk');
      }
    }
    return this.getStateForEvent();
  }

  /**
   * Replace the library from a backup: validates every entry via the save rules, skips invalid
   * entries, keeps valid stored ids/timestamps when possible. Emits `builds:state`.
   */
  importBuilds(raw: unknown): { imported: number; skipped: number } {
    this.ensureInit();
    const list = Array.isArray(raw) ? raw : [];
    const skipped = Array.isArray(raw) ? 0 : 1;
    const nowIso = this.now().toISOString();
    const next: BuildRecord[] = [];
    const seen = new Set<string>();
    let invalid = 0;
    for (const item of list) {
      const validation = validateBuildInput(item, this.catalog);
      if (!validation.ok) {
        invalid += 1;
        continue;
      }
      const rawId = isPlainObject(item) && typeof item.id === 'string' && item.id.trim().length > 0 ? item.id.trim() : null;
      let id = rawId ?? this.newId();
      if (seen.has(id)) id = this.newId();
      seen.add(id);
      const createdAt = validIsoOr(isPlainObject(item) ? item.createdAt : undefined, nowIso);
      const updatedAt = validIsoOr(isPlainObject(item) ? item.updatedAt : undefined, nowIso);
      next.push({ id, ...validation.build, createdAt, updatedAt });
    }
    try {
      writeJsonAtomic(this.filePath, next);
    } catch (err) {
      this.logger?.error('Failed to persist imported builds', err instanceof Error ? err.message : undefined);
      throw new Error('Failed to save imported builds');
    }
    this.builds = next;
    this.emit('builds:state', this.getStateForEvent());
    return { imported: next.length, skipped: skipped + invalid };
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private ensureInit(): void {
    if (!this.initialized) this.init();
  }

  private sanitizeStoredRecord(raw: unknown): BuildRecord | null {
    if (!isPlainObject(raw)) return null;
    if (typeof raw.id !== 'string' || raw.id.trim().length === 0) return null;
    const validation = validateBuildInput(raw, this.catalog);
    if (!validation.ok) return null;
    const nowIso = this.now().toISOString();
    return {
      id: raw.id.trim(),
      ...validation.build,
      createdAt: validIsoOr(raw.createdAt, nowIso),
      updatedAt: validIsoOr(raw.updatedAt, nowIso),
    };
  }

  private sortedBuilds(): BuildRecord[] {
    return [...this.builds]
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map((b) => ({
        ...b,
        attributes: b.attributes.map((a) => ({ ...a })),
        skills: [...b.skills],
        tags: [...b.tags],
      }));
  }
}
