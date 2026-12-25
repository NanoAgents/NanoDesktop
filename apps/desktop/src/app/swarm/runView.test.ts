import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SwarmRowFactV2, SwarmRunV2, SwarmTaskStatusV2, SwarmTaskV2 } from '../../../../../contracts/swarm-v2';
import { canApply, canPause, canResume, canRetry, canStop, groupTasks, rowActual, throttle } from './runView';

const task = (id: string, status: SwarmTaskStatusV2): SwarmTaskV2 => ({ id, title: id, status, attempts: 1, verified: false });
const fact = (rowId: string, started: number): SwarmRowFactV2 => ({ level: 'work', rowId, started, running: 0, done: 0, failed: 0 });

describe('swarm run view', () => {
  afterEach(() => vi.useRealTimers());

  it('groups tasks by what needs a person first', () => {
    const tasks = [task('a', 'done'), task('b', 'queued'), task('c', 'merging'), task('d', 'uncertain'), task('e', 'failed')];
    expect(groupTasks(tasks).map((group) => [group.kind, group.tasks.map((item) => item.id)])).toEqual([
      ['attention', ['d', 'e']],
      ['active', ['c']],
      ['queued', ['b']],
      ['done', ['a']],
    ]);
    expect(groupTasks([])).toEqual([]);
  });

  it('rounds the real shares to a sum of 100', () => {
    expect(Object.values(rowActual([fact('a', 1), fact('b', 1), fact('c', 1)], 'work'))).toEqual([34, 33, 33]);
    expect(rowActual([fact('a', 47), fact('b', 53)], 'work')).toEqual({ a: 47, b: 53 });
    expect(rowActual([fact('a', 0)], 'work')).toEqual({ a: 0 });
    expect(rowActual([fact('a', 3)], 'check')).toEqual({});
  });

  it('allows only the actions of the current state', () => {
    const run = (status: SwarmRunV2['status'], tasks: SwarmTaskV2[] = []) => ({ status, tasks });
    expect([canPause(run('working')), canResume(run('working')), canStop(run('working'))]).toEqual([true, false, true]);
    expect([canPause(run('paused')), canResume(run('paused')), canStop(run('paused'))]).toEqual([false, true, true]);
    expect([canPause(run('stopped')), canResume(run('stopped')), canStop(run('stopped'))]).toEqual([false, true, false]);
    expect([canResume(run('failed')), canResume(run('done')), canStop(run('done'))]).toEqual([true, false, false]);
    expect(canRetry(run('working', [task('a', 'failed')]))).toBe(false);
    expect(canRetry(run('done', [task('a', 'failed')]))).toBe(true);
    expect(canRetry(run('done', [task('a', 'done')]))).toBe(false);
    const changes = { branch: 'swarm', files: 2, applied: false };
    expect(canApply({ status: 'done', changes })).toBe(true);
    expect(canApply({ status: 'working', changes })).toBe(false);
    expect(canApply({ status: 'done', changes: { ...changes, applied: true } })).toBe(false);
    expect(canApply({ status: 'done' })).toBe(false);
  });

  it('throttles with a trailing call', () => {
    vi.useFakeTimers();
    const action = vi.fn();
    const call = throttle(action, 250);
    call();
    call();
    call();
    expect(action).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(250);
    expect(action).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1000);
    expect(action).toHaveBeenCalledTimes(2);
  });
});
