import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StateStore } from '../../src/main/services/stateStore';
import { fakeLogger, makeTempDir, removeTempDir } from './helpers';

let dir: string;

beforeEach(() => {
  dir = makeTempDir('gwrt-state-');
});

afterEach(() => {
  removeTempDir(dir);
});

describe('StateStore', () => {
  it('initializes with empty defaults and persists updates atomically', () => {
    const store = new StateStore({ userDataPath: dir });
    store.init();
    expect(store.get()).toEqual({ version: 1, eventNotifications: {} });

    const updated = store.update((draft) => {
      draft.gameBaseline = { exePath: 'C:\\GW\\Gw.exe', datModifiedAt: null, datSizeBytes: 5 };
      draft.eventNotifications['a:2026-01-01T19:00:00.000Z'] = '2026-01-01T18:45:00.000Z';
    });
    expect(updated.gameBaseline?.datSizeBytes).toBe(5);
    const onDisk = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) as Record<string, unknown>;
    expect(onDisk.version).toBe(1);
    expect((onDisk.gameBaseline as Record<string, unknown>).exePath).toBe('C:\\GW\\Gw.exe');

    // get() returns a clone.
    const snapshot = store.get();
    snapshot.eventNotifications.x = 'y';
    expect(store.get().eventNotifications.x).toBeUndefined();

    // patch() deletes keys set to undefined.
    store.patch({ gameBaseline: undefined });
    expect(store.get().gameBaseline).toBeUndefined();

    // Reload from disk.
    const reloaded = new StateStore({ userDataPath: dir });
    reloaded.init();
    expect(reloaded.get().eventNotifications['a:2026-01-01T19:00:00.000Z']).toBe('2026-01-01T18:45:00.000Z');
  });

  it('resets corrupt state.json to defaults with a warning', () => {
    writeFileSync(join(dir, 'state.json'), '{ broken json', 'utf8');
    const logger = fakeLogger();
    const store = new StateStore({ userDataPath: dir, logger });
    store.init();
    expect(store.get()).toEqual({ version: 1, eventNotifications: {} });
    expect(logger.warns.some((w) => /state\.json is corrupt/.test(w))).toBe(true);
  });

  it('normalizes non-object / malformed state files', () => {
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ eventNotifications: ['bad'], activeSession: { pid: 1 } }), 'utf8');
    const store = new StateStore({ userDataPath: dir });
    store.init();
    expect(store.get().eventNotifications).toEqual({});
    expect(store.get().version).toBe(1);
  });

  it('update() rethrows write errors without changing in-memory state', () => {
    const store = new StateStore({ userDataPath: dir });
    store.init();
    const before = store.get();
    mkdirSync(join(dir, 'state.json')); // a directory blocks the atomic rename
    expect(() =>
      store.update((draft) => {
        draft.eventNotifications.a = 'b';
      }),
    ).toThrow();
    expect(store.get()).toEqual(before);
  });
});
