import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig, BuildRecord, BuildsState } from '@shared/contracts';
import { BuildsService } from '../../src/main/services/buildsService';
import { captureEmit, fakeLogger, makeTempDir, removeTempDir } from './helpers';

let dir: string;

beforeEach(() => {
  dir = makeTempDir('gwrt-builds-');
});

afterEach(() => {
  removeTempDir(dir);
});

function setup() {
  let now = new Date('2026-12-24T12:00:00.000Z');
  let idCounter = 0;
  const log = fakeLogger();
  const { events, emit } = captureEmit();
  const service = new BuildsService({
    userDataPath: dir,
    emit,
    logger: log,
    now: () => now,
    newId: () => `id-${++idCounter}`,
  });
  service.init();
  return {
    service,
    events,
    log,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    nowIso: () => now.toISOString(),
  };
}

const assassinBuild = {
  name: '  Assassin Box  ',
  primary: 7,
  secondary: 1,
  attributes: [
    { attributeId: 35, rank: 12 },
    { attributeId: 29, rank: 12 },
    { attributeId: 31, rank: 3 },
  ],
  skills: [782, 780, 775, 1954, 952, 2356, 1649, 1018],
  notes: '  notes  ',
  tags: ['pve', ' PvE ', 'fast'],
};

describe('BuildsService – state', () => {
  it('starts empty with the full catalog and maxPoints 200', () => {
    const { service, events } = setup();
    const state = service.getState();
    expect(state.builds).toEqual([]);
    expect(state.maxPoints).toBe(200);
    expect(state.catalog.skills).toHaveLength(2100);
    expect(state.catalog.professions).toHaveLength(10);
    expect(state.catalog.attributes).toHaveLength(42);
    // Light state carries an empty catalog.
    expect(service.getStateForEvent().catalog).toEqual([]);
    expect(events).toEqual([]);
  });
});

describe('BuildsService – save', () => {
  it('creates a build with id, timestamps, canonical code and points', () => {
    const { service, events, nowIso } = setup();
    const result = service.save(assassinBuild);
    expect(result.ok).toBe(true);
    const build = result.build as BuildRecord;
    expect(build.id).toBe('id-1');
    expect(build.name).toBe('Assassin Box');
    expect(build.createdAt).toBe(nowIso());
    expect(build.updatedAt).toBe(nowIso());
    expect(build.attributes).toEqual([
      { attributeId: 29, rank: 12 },
      { attributeId: 31, rank: 3 },
      { attributeId: 35, rank: 12 },
    ]);
    expect(build.usedPoints).toBe(200);
    expect(build.code).toBe('OwFj0xfzITOMMMHMie4O0kxZ6PA');
    expect(build.notes).toBe('notes');
    expect(build.tags).toEqual(['pve', 'fast']);

    // Event carries catalog: [] while getState keeps the full catalog.
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe('builds:state');
    const eventState = events[0].payload as BuildsState;
    expect(eventState.builds).toHaveLength(1);
    expect(eventState.catalog).toEqual([]);
    expect(service.getState().catalog.skills).toHaveLength(2100);
    expect(JSON.parse(readFileSync(join(dir, 'builds.json'), 'utf8'))).toHaveLength(1);
  });

  it('updates an existing build, preserving createdAt and the id', () => {
    const { service, events, advance, nowIso } = setup();
    const created = service.save(assassinBuild).build as BuildRecord;
    advance(60_000);
    const updated = service.save({
      ...assassinBuild,
      id: created.id,
      name: 'Renamed',
      skills: [0, 0, 0, 0, 0, 0, 0, 0],
      attributes: [],
    });
    expect(updated.ok).toBe(true);
    expect(updated.build?.id).toBe(created.id);
    expect(updated.build?.createdAt).toBe(created.createdAt);
    expect(updated.build?.updatedAt).toBe(nowIso());
    expect(updated.build?.updatedAt).not.toBe(created.updatedAt);
    expect(updated.build?.name).toBe('Renamed');
    expect(updated.build?.usedPoints).toBe(0);
    expect(service.getState().builds).toHaveLength(1);
    expect(events).toHaveLength(2);
  });

  it('assigns a new id when an unknown id is supplied', () => {
    const { service } = setup();
    const result = service.save({ ...assassinBuild, id: 'does-not-exist' });
    expect(result.ok).toBe(true);
    expect(result.build?.id).toBe('id-1');
  });

  it('rejects invalid builds without writing or emitting', () => {
    const { service, events, log } = setup();
    const result = service.save({ ...assassinBuild, skills: [1, 2, 3] });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/8 skill slots/i);
    expect(result.build).toBeUndefined();
    expect(events).toEqual([]);
    expect(existsSync(join(dir, 'builds.json'))).toBe(false);
    expect(log.errors).toEqual([]);

    const tooManyPoints = service.save({
      ...assassinBuild,
      attributes: [
        { attributeId: 0, rank: 12 },
        { attributeId: 2, rank: 12 },
        { attributeId: 3, rank: 12 },
      ],
    });
    expect(tooManyPoints.ok).toBe(false);
    expect(tooManyPoints.error).toMatch(/exceed the limit/);
    const unknownSkill = service.save({ ...assassinBuild, skills: [999999, 0, 0, 0, 0, 0, 0, 0] });
    expect(unknownSkill.ok).toBe(false);
    expect(unknownSkill.error).toMatch(/Unknown skill/);
    expect(service.save(null).ok).toBe(false);
    expect(service.save('garbage').ok).toBe(false);
    expect(service.getState().builds).toEqual([]);
  });

  it('sorts builds by updatedAt descending', () => {
    const { service, advance } = setup();
    const first = service.save({ ...assassinBuild, name: 'First' }).build as BuildRecord;
    advance(1000);
    const second = service.save({ ...assassinBuild, name: 'Second' }).build as BuildRecord;
    expect(service.getState().builds.map((b) => b.name)).toEqual(['Second', 'First']);
    advance(1000);
    service.save({ ...assassinBuild, id: first.id, name: 'First edited' });
    expect(service.getState().builds.map((b) => b.name)).toEqual(['First edited', 'Second']);
    expect(second.id).not.toBe(first.id);
  });
});

describe('BuildsService – delete', () => {
  it('deletes builds idempotently and returns/emits state with an empty catalog', () => {
    const { service, events } = setup();
    const a = service.save({ ...assassinBuild, name: 'A' }).build as BuildRecord;
    const b = service.save({ ...assassinBuild, name: 'B' }).build as BuildRecord;
    events.length = 0;

    const state = service.delete(a.id);
    expect(state.builds.map((x) => x.id)).toEqual([b.id]);
    expect(state.catalog).toEqual([]);
    expect(events).toHaveLength(1);
    expect((events[0].payload as BuildsState).catalog).toEqual([]);

    service.delete(a.id); // idempotent → no extra event
    expect(events).toHaveLength(1);
    service.delete('');
    service.delete(null);
    expect(events).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(dir, 'builds.json'), 'utf8'))).toHaveLength(1);
  });
});

describe('BuildsService – persistence & import', () => {
  it('reloads persisted builds and skips invalid entries', () => {
    const first = setup();
    const valid = first.service.save(assassinBuild).build as BuildRecord;
    const stored = JSON.parse(readFileSync(join(dir, 'builds.json'), 'utf8')) as unknown[];
    stored.push({ id: 'bad', name: 'Broken', primary: 99, secondary: 0, attributes: [], skills: [], notes: '', tags: [] });
    writeFileSync(join(dir, 'builds.json'), JSON.stringify(stored), 'utf8');

    const log = fakeLogger();
    const second = new BuildsService({ userDataPath: dir, logger: log });
    second.init();
    const state = second.getState();
    expect(state.builds).toHaveLength(1);
    expect(state.builds[0]).toMatchObject({ id: valid.id, name: 'Assassin Box', code: valid.code });
    expect(log.warns.some((w) => /invalid build/i.test(w))).toBe(true);
  });

  it('tolerates corrupt builds.json', () => {
    writeFileSync(join(dir, 'builds.json'), '{ not json', 'utf8');
    const log = fakeLogger();
    const service = new BuildsService({ userDataPath: dir, logger: log });
    service.init();
    expect(service.getState().builds).toEqual([]);
    expect(log.warns.length).toBeGreaterThan(0);
  });

  it('importBuilds replaces the library, keeps valid ids/timestamps and skips invalid entries', () => {
    const { service, events } = setup();
    service.save({ ...assassinBuild, name: 'Old' });
    events.length = 0;
    const result = service.importBuilds([
      {
        id: 'keep-me',
        ...assassinBuild,
        name: 'Imported',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-02-01T00:00:00.000Z',
      },
      { id: 'bad', name: '', primary: 1, secondary: 0, attributes: [], skills: [0, 0, 0, 0, 0, 0, 0, 0], notes: '', tags: [] },
      { ...assassinBuild, id: 'keep-me', name: 'Duplicate id' },
    ]);
    expect(result).toEqual({ imported: 2, skipped: 1 });
    const builds = service.getState().builds;
    expect(builds).toHaveLength(2);
    const imported = builds.find((b) => b.name === 'Imported');
    expect(imported?.id).toBe('keep-me');
    expect(imported?.createdAt).toBe('2026-01-01T00:00:00.000Z');
    expect(imported?.updatedAt).toBe('2026-02-01T00:00:00.000Z');
    const dup = builds.find((b) => b.name === 'Duplicate id');
    expect(dup?.id).not.toBe('keep-me');
    expect(events).toHaveLength(1);
    expect((events[0].payload as BuildsState).catalog).toEqual([]);

    // Non-array input clears builds and counts one skipped.
    const cleared = service.importBuilds('garbage');
    expect(cleared.imported).toBe(0);
    expect(service.getState().builds).toEqual([]);
  });
});
