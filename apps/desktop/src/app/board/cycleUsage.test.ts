import { describe, expect, it } from 'vitest';
import type { BoardV1, CardV1 } from '../../host-api/boardClient';
import { cycleRuns, cycleSpending, runTokens } from './cycleUsage';

const card = (id: string, assignee: string, runs: [string, string | undefined][], ended = runs.length): CardV1 => ({
  id, assignee, parentId: id.startsWith('automation-') ? null : 'automation-schedule-1',
  links: runs.map(([runId, teammateId]) => ({ kind: 'run', runId, since: '', ...(teammateId ? { teammateId } : {}) })),
  activity: runs.slice(0, ended).map(([runId]) => ({ id: runId, actor: { kind: 'host' }, at: '', change: { type: 'runFinished', runId, outcome: 'succeeded' } })),
}) as unknown as CardV1;

describe('what a cycle spent', () => {
  const root = card('automation-schedule-1', 'lead', [['schedule-1', 'lead'], ['board-review-schedule-1', undefined]]);
  const board = { cards: [root, card('a', 'ann', [['a1', 'ann'], ['a2', 'ann']]), card('b', 'bob', [['b1', 'bob']], 0), card('x', 'eve', [['x1', 'eve']])] } as unknown as BoardV1;
  (board.cards[3] as { parentId: string | null }).parentId = null;

  it('counts the ended runs of the cycle and gives the review to its director', () => {
    expect(cycleRuns(board, root)).toEqual([
      { runId: 'schedule-1', teammateId: 'lead' },
      { runId: 'board-review-schedule-1', teammateId: 'lead' },
      { runId: 'a1', teammateId: 'ann' },
      { runId: 'a2', teammateId: 'ann' },
    ]);
  });

  it('sums tokens and says when a run did not report them', () => {
    const known = (tokens: number) => runTokens({ s: [{ id: 'r', totalTokens: tokens }] });
    const result = cycleSpending(cycleRuns(board, root), { 'schedule-1': known(10), 'board-review-schedule-1': known(5), a1: known(100), a2: runTokens({ s: [] }) });
    expect(result.total).toEqual({ runs: 4, tokens: 115, exact: false });
    expect(result.rows).toEqual([
      { teammateId: 'ann', runs: 2, tokens: 100, exact: false },
      { teammateId: 'lead', runs: 2, tokens: 15, exact: true },
    ]);
  });
});
