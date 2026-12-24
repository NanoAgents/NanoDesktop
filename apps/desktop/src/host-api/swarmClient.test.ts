import { describe, expect, it } from 'vitest';
import fixture from '../../../../contracts/fixtures/swarm-v1.json';
import type { SwarmCommandV1, SwarmRecipeV1 } from '../../../../contracts/swarm-v1';
import { createSwarmClient, decodeSwarmChanged, decodeSwarmResult, swarmError, swarmErrorText, SWARM_ERROR_CODES } from './swarmClient';

const summary = { id: 'r1', workspaceId: 'w', title: 'T', status: 'working', createdAt: 'a', updatedAt: 'a', done: 0, total: 1 };
const run = {
  ...summary, revision: 1, goal: 'g', recipe: { work: [], strong: [], check: [] },
  tasks: [{ id: 't', title: 'x', status: 'queued', attempts: 0, verified: false }], rows: [], running: 0,
};

describe('swarm client', () => {
  it('decodes well formed results and drops malformed ones', () => {
    expect(decodeSwarmResult({ type: 'run', run })).toEqual({ type: 'run', run });
    expect(decodeSwarmResult({ type: 'runs', runs: [summary] })).toBeDefined();
    expect(decodeSwarmResult({ type: 'ok' })).toEqual({ type: 'ok' });
    expect(decodeSwarmResult({ type: 'run', run: { ...run, tasks: [{}] } })).toBeUndefined();
    expect(decodeSwarmResult({ type: 'check', problems: [{}] })).toBeUndefined();
    expect(decodeSwarmResult({ type: 'bogus' })).toBeUndefined();
    expect(decodeSwarmChanged({ protocol: 1, runId: 'r', workspaceId: 'w', revision: 2 })).toBeDefined();
    expect(decodeSwarmChanged({ protocol: 2, runId: 'r', workspaceId: 'w', revision: 2 })).toBeUndefined();
  });

  it('agrees with the host on the shared fixture', () => {
    const recipe: SwarmRecipeV1 = {
      lead: { harness: 'claude-code', model: { id: 'lead-model', name: 'Lead model', thinkingLevels: ['low', 'high'] }, thinkingLevel: 'high' },
      work: [
        { id: 'w1', share: 60, harness: 'codex', model: { id: 'work-model', name: 'Work model' }, serviceTier: 'fast' },
        { id: 'w2', share: 40, harness: 'acp:opencode', model: { id: 'any', provider: 'some-provider', name: 'Any' } },
        { id: 'w3', share: 0, harness: 'pi' },
      ],
      strong: [],
      check: [{ id: 'c1', share: 100, harness: 'claude-code' }],
      access: 'full', concurrent: 12, maxTasks: 50, attempts: 3, onLimit: 'others', checkCommand: 'pnpm test',
    };
    const runId = 'run-1';
    const commands: SwarmCommandV1[] = [
      { type: 'recipes' },
      { type: 'saveRecipe', name: 'Pair', recipe },
      { type: 'saveRecipe', id: 'recipe-1', name: 'Pair', recipe },
      { type: 'deleteRecipe', id: 'recipe-1' },
      { type: 'check', workspaceId: 'ws', recipe },
      { type: 'start', workspaceId: 'ws', recipe, goal: 'Port the widgets' },
      { type: 'start', workspaceId: 'ws', recipe, goal: 'Port', items: ['a', 'b'], title: 'Port widgets' },
      { type: 'runs' },
      { type: 'runs', workspaceId: 'ws' },
      { type: 'run', runId },
      { type: 'task', runId, taskId: 't1' },
      { type: 'pause', runId },
      { type: 'resume', runId },
      { type: 'stop', runId },
      { type: 'retry', runId },
      { type: 'retry', runId, taskIds: ['t1'] },
      { type: 'setConcurrent', runId, concurrent: 8 },
      { type: 'setRows', runId, level: 'work', rows: recipe.work },
      { type: 'apply', runId },
      { type: 'deleteRun', runId },
    ];
    expect(commands).toEqual(fixture.commands);
    for (const result of fixture.results) expect(decodeSwarmResult(result)).toEqual(result);
    expect(decodeSwarmChanged(fixture.changed)).toEqual(fixture.changed);
    expect(SWARM_ERROR_CODES.filter((code) => code !== 'unknown')).toEqual(fixture.errorCodes);
  });

  it('maps host failures to codes with a sentence each', async () => {
    expect(swarmError({ code: 'SAFE_MODE', message: 'host text' }).code).toBe('SAFE_MODE');
    expect(swarmError('{"code":"APPLY_CONFLICT"}').code).toBe('APPLY_CONFLICT');
    expect(swarmError(new Error('x')).code).toBe('unknown');
    expect(new Set(SWARM_ERROR_CODES.map((code) => swarmErrorText({ code }))).size).toBe(SWARM_ERROR_CODES.length);
    const refusing = createSwarmClient(() => Promise.reject({ code: 'NOT_FOUND' }), () => Promise.resolve(() => {}));
    await expect(refusing.request({ type: 'run', runId: 'r' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const malformed = createSwarmClient(<T>() => Promise.resolve({ type: 'bogus' } as T), () => Promise.resolve(() => {}));
    await expect(malformed.request({ type: 'recipes' })).rejects.toMatchObject({ code: 'unknown' });
  });
});
