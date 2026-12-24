import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSwarmClient,
  SWARM_CHANGED_EVENT_V1,
  type SwarmChangedEventV1,
  type SwarmCommandV1,
  type SwarmRecipeV1,
  type SwarmRowV1,
  type SwarmRunV1,
} from '../swarmClient';
import type { LabHost } from './labHost';
import { labHost } from './labTestKit';
import { DEMO_PROJECTS } from './scenarios/demoChats';

const WS = DEMO_PROJECTS.piui;
const row = (id: string, harness: SwarmRowV1['harness'], share: number): SwarmRowV1 => ({ id, harness, share });
const recipe = (patch: Partial<SwarmRecipeV1> = {}): SwarmRecipeV1 => ({
  lead: { harness: 'codex' },
  work: [row('a', 'codex', 75), row('b', 'claude-code', 25)],
  strong: [],
  check: [],
  access: 'read',
  concurrent: 4,
  maxTasks: 50,
  attempts: 3,
  onLimit: 'others',
  ...patch,
});

const client = (host: LabHost) =>
  createSwarmClient(
    <T>(command: string, args?: Record<string, unknown>) => host.invoke<T>(command, args),
    <T>(channel: string, handler: (payload: T) => void) => host.listen<T>(channel, handler),
  );

async function run(host: LabHost, command: SwarmCommandV1): Promise<SwarmRunV1> {
  const result = await client(host).request(command);
  if (result.type !== 'run') throw new Error(`expected a run, got ${result.type}`);
  return result.run;
}

const start = (host: LabHost, patch: Partial<SwarmRecipeV1> = {}, items: string[] | undefined = undefined) =>
  run(host, { type: 'start', workspaceId: WS, recipe: recipe(patch), goal: 'Audit the project', ...(items ? { items } : {}) });

describe('swarm lab fake', () => {
  let host: LabHost;
  beforeEach(() => {
    vi.useFakeTimers();
    host = labHost('demo');
  });
  afterEach(() => vi.useRealTimers());

  it('names what keeps a recipe from starting', async () => {
    const codes = async (patch: Partial<SwarmRecipeV1>) => {
      const result = await client(host).request({ type: 'check', workspaceId: WS, recipe: recipe(patch) });
      return result.type === 'check' ? result.problems.map((problem) => problem.code) : [];
    };
    expect(await codes({})).toEqual([]);
    expect(await codes({ work: [] })).toEqual(['no-rows']);
    expect(await codes({ work: [row('a', 'codex', 0)] })).toEqual(['no-share']);
    expect(await codes({ work: [row('a', 'hermes', 100)] })).toEqual(['needs-full-access']);
    expect(await codes({ work: [row('a', 'pi', 100)], access: 'write' })).toEqual(['needs-full-access']);
    expect(await codes({ work: [row('a', 'codex', 100)], check: [row('b', 'pi', 100)], lead: { harness: 'pi' }, access: 'write' })).toEqual([]);
    expect(await codes({ work: [row('a', 'pi', 100)] })).toEqual([]);
    expect(await codes({ work: [row('a', 'nano', 100)] })).toEqual(['harness-unavailable']);
    expect(await codes({ checkCommand: 'pnpm test' })).toEqual(['command-needs-write']);
    await expect(run(host, { type: 'start', workspaceId: WS, recipe: { ...recipe(), work: [] }, goal: 'g' })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });

  it('plans, shares the queue, retries once, limits a row and sums up', async () => {
    const events: SwarmChangedEventV1[] = [];
    await host.listen<SwarmChangedEventV1>(SWARM_CHANGED_EVENT_V1, (event) => events.push(event));
    const started = await start(host, { access: 'write', check: [row('c', 'codex', 100)] });
    expect(started.status).toBe('planning');
    let limited = false;
    let current = started;
    for (let step = 0; step < 200 && current.status !== 'done'; step += 1) {
      await vi.advanceTimersByTimeAsync(500);
      current = await run(host, { type: 'run', runId: started.id });
      expect(current.running).toBeLessThanOrEqual(4);
      limited ||= current.rows.some((item) => item.limitedUntil !== undefined);
    }
    expect(current).toMatchObject({ status: 'done', total: 24, done: 24, changes: { applied: false } });
    expect(current.answer).toContain('24 of 24');
    expect(limited).toBe(true);
    expect(current.tasks.filter((task) => task.attempts === 2)).toHaveLength(2);
    expect(current.tasks.every((task) => task.verified)).toBe(true);
    expect(events.map((event) => event.revision)).toEqual(events.map((_, index) => index + 1));
    expect((await run(host, { type: 'apply', runId: started.id })).changes?.applied).toBe(true);
    expect(await client(host).request({ type: 'deleteRun', runId: started.id })).toEqual({ type: 'ok' });
  });

  it('takes one task per item and follows the shares', async () => {
    const items = Array.from({ length: 8 }, (_, index) => `Task ${index}`);
    const started = await start(host, { concurrent: 8 }, items);
    expect(started.status).toBe('working');
    expect(started.rows.map((item) => item.started)).toEqual([6, 2]);
    const detail = await client(host).request({ type: 'task', runId: started.id, taskId: started.tasks[0]?.id ?? '' });
    expect(detail.type === 'task' && detail.detail.attempts).toHaveLength(1);
    const { lead: _lead, ...leadless } = recipe();
    await expect(run(host, { type: 'start', workspaceId: WS, recipe: leadless, goal: 'g' })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });

  it('pauses, stops and resumes on request', async () => {
    const started = await start(host, {}, ['one', 'two', 'three', 'four', 'five']);
    expect((await run(host, { type: 'pause', runId: started.id })).pauseReason).toBe('person');
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await run(host, { type: 'run', runId: started.id })).done).toBe(4);
    expect((await run(host, { type: 'setConcurrent', runId: started.id, concurrent: 1 })).status).toBe('paused');
    expect((await run(host, { type: 'setRows', runId: started.id, level: 'work', rows: [row('z', 'pi', 100)] })).recipe.work).toHaveLength(1);
    expect((await run(host, { type: 'resume', runId: started.id })).running).toBe(1);
    const stopped = await run(host, { type: 'stop', runId: started.id });
    expect(stopped).toMatchObject({ status: 'stopped', running: 0 });
    expect((await run(host, { type: 'resume', runId: started.id })).status).toBe('working');
  });

  it('keeps recipes and refuses changes in safe mode', async () => {
    const saved = await client(host).request({ type: 'saveRecipe', name: 'Pair', recipe: recipe() });
    const id = saved.type === 'recipes' ? saved.recipes[0]?.id ?? '' : '';
    expect(await client(host).request({ type: 'deleteRecipe', id })).toEqual({ type: 'recipes', recipes: [] });
    host.state.safeMode = true;
    expect(await client(host).request({ type: 'runs' })).toEqual({ type: 'runs', runs: [] });
    await expect(start(host)).rejects.toMatchObject({ code: 'SAFE_MODE' });
  });
});
