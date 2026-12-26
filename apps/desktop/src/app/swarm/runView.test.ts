import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SwarmRowFactV2, SwarmRowV2, SwarmRunV2, SwarmTaskStatusV2, SwarmTaskV2 } from '../../../../../contracts/swarm-v2';
import { canApply, canPause, canResume, canRetry, canStop, groupTasks, rowParts, throttle } from './runView';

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

  const row = (id: string, share: number): SwarmRowV2 => ({ id, harness: 'codex', share });
  const parts = (work: SwarmRowV2[], rows: SwarmRowFactV2[], waiting: number, extra: Partial<SwarmRunV2['recipe']> = {}) =>
    rowParts({ recipe: { work, strong: [], check: [], onLimit: 'wait', ...extra } as unknown as SwarmRunV2['recipe'], rows, tasks: Array.from({ length: waiting }, (_, index) => ({ ...task(`t${index}`, 'queued'), attempts: 0 })) }, 'work');

  it('splits all tasks by the shares, not those at work', () => {
    expect(parts([row('claude', 50), row('codex', 50)], [fact('claude', 4), fact('codex', 8)], 4)).toEqual({ claude: { taken: 4, part: 8 }, codex: { taken: 8, part: 8 } });
    const three = parts([row('a', 1), row('b', 1), row('c', 1)], [], 16);
    expect(Object.values(three).map((item) => item.part)).toEqual([6, 5, 5]);
  });

  it('gives the part of a row that cannot work to the others', () => {
    expect(parts([row('a', 50), row('b', 50)], [{ ...fact('a', 2), blocked: 'sign-in' }, fact('b', 3)], 5)).toEqual({ a: { taken: 2, part: 2 }, b: { taken: 3, part: 8 } });
    expect(parts([row('a', 50), row('b', 50)], [fact('a', 9), fact('b', 0)], 1)).toEqual({ a: { taken: 9, part: 9 }, b: { taken: 0, part: 1 } });
    expect(parts([row('a', 100), row('spare', 0)], [], 3)).toEqual({ a: { taken: 0, part: 3 }, spare: { taken: 0, part: 0 } });
    expect(parts([row('a', 100)], [], 0)).toEqual({ a: { taken: 0, part: 0 } });
  });

  it('expects a review of every task that is not ready', () => {
    const run = { recipe: { work: [], strong: [], check: [row('r', 100)], onLimit: 'wait' } as unknown as SwarmRunV2['recipe'], rows: [{ ...fact('r', 2), level: 'check' as const, running: 1 }], tasks: [task('a', 'done'), task('b', 'checking'), task('c', 'running'), task('d', 'queued')] };
    expect(rowParts(run, 'check')).toEqual({ r: { taken: 2, part: 4 } });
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
