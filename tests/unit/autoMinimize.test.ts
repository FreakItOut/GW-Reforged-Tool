import { describe, expect, it } from 'vitest';
import { shouldAutoMinimize } from '@shared/domain/autoMinimize';
import type { GameState } from '@shared/contracts';

describe('shouldAutoMinimize', () => {
  const states: GameState[] = ['stopped', 'starting', 'running', 'stopping'];

  it('triggers only on the owned-launch transition starting → running while enabled', () => {
    expect(shouldAutoMinimize('starting', 'running', true)).toBe(true);
    for (const prev of states) {
      for (const next of states) {
        const expected = prev === 'starting' && next === 'running';
        expect(shouldAutoMinimize(prev, next, true), `${prev} → ${next}`).toBe(expected);
      }
    }
  });

  it('never triggers for externally adopted or reconciled sessions (stopped → running), repeated running, or when disabled', () => {
    expect(shouldAutoMinimize('stopped', 'running', true)).toBe(false); // external adoption / resume
    expect(shouldAutoMinimize(null, 'running', true)).toBe(false);
    expect(shouldAutoMinimize(undefined, 'running', true)).toBe(false);
    expect(shouldAutoMinimize('running', 'running', true)).toBe(false);
    expect(shouldAutoMinimize('starting', 'running', false)).toBe(false);
    expect(shouldAutoMinimize('starting', 'running', undefined as unknown as boolean)).toBe(false);
    expect(shouldAutoMinimize('stopped', 'starting', true)).toBe(false);
    expect(shouldAutoMinimize('running', 'stopped', true)).toBe(false);
    expect(shouldAutoMinimize('starting', 'stopped', true)).toBe(false);
  });
});
