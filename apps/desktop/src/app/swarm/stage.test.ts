import { describe, expect, it } from 'vitest';
import type { SwarmAgentV2, SwarmRecipeV2, SwarmRunV2, SwarmTaskStatusV2, SwarmTaskV2 } from '../../../../../contracts/swarm-v2';
import { flightsBetween, pack, spread, stageOf, stageOfRecipe } from './stage';

const recipe: SwarmRecipeV2 = {
  lead: { harness: 'claude-code' },
  work: [{ id: 'a', harness: 'claude-code', share: 75 }, { id: 'b', harness: 'codex', share: 25 }],
  strong: [],
  check: [{ id: 'c', harness: 'claude-code', share: 100 }],
  concurrent: 8, attempts: 2, maxTasks: 100, onLimit: 'wait', access: 'read',
};
const task = (id: string, status: SwarmTaskStatusV2): SwarmTaskV2 => ({ id, title: id, status, attempts: 1, verified: false });
const agent = (role: SwarmAgentV2['role'], number: number, over: Partial<SwarmAgentV2> = {}): SwarmAgentV2 => ({
  role, number, busy: true, done: 0, attemptId: `${role}-${number}-1`, level: role, rowId: role === 'check' ? 'c' : 'a',
  harness: 'claude-code', sessionId: `s-${role}-${number}`, outcome: 'running', startedAt: '2026-12-25T10:00:00Z', ...over,
});
const run = (over: Partial<SwarmRunV2>): SwarmRunV2 => ({
  id: 'r', workspaceId: 'w', title: 'T', goal: 'T', status: 'working', createdAt: '', updatedAt: '', done: 0, total: 0, revision: 1,
  recipe, tasks: [], rows: [], running: 0, agents: [], lastSeq: 1, ...over,
});

describe('swarm stage', () => {
  it('gives every place a figure and no more places than work', () => {
    const planning = stageOf(run({ status: 'planning', agents: [agent('lead', 1)] }), 0);
    expect(planning.lead?.mood).toBe('busy');
    expect(planning.work).toHaveLength(8);
    expect(planning.work.every((figure) => figure.mood === 'idle')).toBe(true);

    const tasks = [task('1', 'running'), task('2', 'queued'), task('3', 'done')];
    const working = stageOf(run({ tasks, agents: [agent('work', 1, { taskId: '1' }), agent('work', 2, { busy: false, rowId: 'b', harness: 'codex' })] }), 0);
    expect(working.work.map((figure) => [figure.id, figure.mood, figure.harness])).toEqual([['work-1', 'busy', 'claude-code'], ['work-2', 'idle', 'codex']]);
    expect(working.result).toEqual({ done: 1, failed: 0, total: 3, queued: 1, checking: 0 });
  });

  it('keeps places already taken when fewer may work', () => {
    const stage = stageOf(run({ recipe: { ...recipe, concurrent: 1 }, tasks: [task('1', 'queued')], agents: [agent('work', 5)] }), 0);
    expect(stage.work.map((figure) => figure.agent !== undefined)).toEqual([false, false, false, false, true]);
  });

  it('sleeps at a limit, a pause and rejoices at the end', () => {
    const rest = [agent('work', 1, { busy: false })];
    const rows = [{ level: 'work' as const, rowId: 'a', started: 1, running: 0, done: 0, failed: 0, limitedUntil: 100 }];
    const tasks = [task('1', 'queued')];
    expect(stageOf(run({ agents: rest, rows, tasks }), 50).work[0]?.mood).toBe('asleep');
    expect(stageOf(run({ agents: rest, rows, tasks }), 150).work[0]?.mood).toBe('idle');
    expect(stageOf(run({ agents: rest, tasks, status: 'paused' }), 0).work[0]?.mood).toBe('asleep');
    expect(stageOf(run({ agents: rest, tasks: [task('1', 'done')], status: 'done' }), 0).work[0]?.mood).toBe('happy');
  });

  it('draws the settings: shares become colours, a missing lead leaves the person', () => {
    const stage = stageOfRecipe(recipe);
    expect(stage.work.filter((figure) => figure.harness === 'codex')).toHaveLength(2);
    expect(stage.check).toHaveLength(1);
    expect(stage.result).toBeUndefined();
    const { lead: _lead, ...own } = recipe;
    expect(stageOfRecipe(own).lead).toBeUndefined();
  });

  it('deals places by share', () => {
    expect(spread([50, 50], 4)).toEqual([0, 1, 0, 1]);
    expect(spread([0, 0], 2)).toEqual([0, 0]);
    expect(spread([90, 10], 100).filter((row) => row === 1)).toHaveLength(10);
  });

  it.each([1, 2, 8, 24, 100])('packs %i figures inside the box without overlap', (count) => {
    const { size, points } = pack(count, 420, 200);
    expect(points).toHaveLength(count);
    for (const point of points) {
      expect(Math.abs(point.x) + size / 2).toBeLessThanOrEqual(210);
      expect(Math.abs(point.y) + size / 2).toBeLessThanOrEqual(100);
    }
    points.forEach((a, i) => points.slice(i + 1).forEach((b) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(size * 0.95)));
  });

  it('answers an empty box with nothing', () => {
    expect(pack(5, 0, 100)).toEqual({ size: 0, points: [] });
  });

  it('sends a task out, its result to a reviewer and the verdict on', () => {
    const start = run({ tasks: [task('1', 'queued')] });
    const working = run({ revision: 2, tasks: [task('1', 'running')], agents: [agent('work', 1, { taskId: '1' })] });
    expect(flightsBetween(start, working)).toEqual([{ from: 'source', to: 'work-1', harness: 'claude-code' }]);

    const worked = agent('work', 1, { taskId: '1', busy: false, outcome: 'answer' });
    const checking = run({ revision: 3, tasks: [task('1', 'checking')], agents: [worked, agent('check', 1, { taskId: '1' })] });
    expect(flightsBetween(working, checking)).toEqual([{ from: 'work-1', to: 'check-1', harness: 'claude-code' }]);

    const judged = agent('check', 1, { taskId: '1', busy: false, outcome: 'answer' });
    expect(flightsBetween(checking, run({ tasks: [task('1', 'done')], agents: [worked, judged] }))).toEqual([{ from: 'check-1', to: 'result', harness: 'claude-code' }]);
    expect(flightsBetween(checking, run({ tasks: [task('1', 'queued')], agents: [worked, judged] }))).toEqual([{ from: 'check-1', to: 'work', harness: 'claude-code', bad: true }]);
  });

  it('sends a result straight to the end without reviewers', () => {
    const plain = { ...recipe, check: [] };
    const before = run({ recipe: plain, agents: [agent('work', 1)] });
    expect(flightsBetween(before, run({ recipe: plain, agents: [agent('work', 1, { busy: false, outcome: 'answer' })] }))).toEqual([{ from: 'work-1', to: 'result', harness: 'claude-code' }]);
    expect(flightsBetween(before, run({ recipe: plain, agents: [agent('work', 1, { busy: false, outcome: 'failed' })] }))).toEqual([]);
  });
});
