import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSwarmClient,
  SWARM_ACTIVITY_EVENT_V2,
  SWARM_CHANGED_EVENT_V2,
  type SwarmActivityEventV2,
  type SwarmEntryV2,
  type SwarmChangedEventV2,
  type SwarmCommandV2,
  type SwarmRecipeV2,
  type SwarmRowV2,
  type SwarmRunV2,
} from '../swarmClient';
import type { LabHost } from './labHost';
import { labHost, snapshotOf } from './labTestKit';
import type { WorkspaceEvent } from './labContracts';
import { DEMO_PROJECTS } from './scenarios/demoChats';

const WS = DEMO_PROJECTS.piui;
const row = (id: string, harness: SwarmRowV2['harness'], share: number): SwarmRowV2 => ({ id, harness, share });
const recipe = (patch: Partial<SwarmRecipeV2> = {}): SwarmRecipeV2 => ({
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

async function run(host: LabHost, command: SwarmCommandV2): Promise<SwarmRunV2> {
  const result = await client(host).request(command);
  if (result.type !== 'run') throw new Error(`expected a run, got ${result.type}`);
  return result.run;
}

const start = (host: LabHost, patch: Partial<SwarmRecipeV2> = {}, items: string[] | undefined = undefined) =>
  run(host, { type: 'start', workspaceId: WS, recipe: recipe(patch), goal: 'Audit the project', ...(items ? { items } : {}) });

describe('swarm lab fake', () => {
  let host: LabHost;
  beforeEach(() => {
    vi.useFakeTimers();
    host = labHost('demo');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const feedOf = async (host: LabHost, runId: string, page: { before?: number; after?: number; limit?: number } = {}) => {
    const result = await client(host).request({ type: 'feed', runId, ...page });
    if (result.type !== 'feed') throw new Error('expected a feed');
    return result;
  };
  const wholeFeed = async (runId: string): Promise<SwarmEntryV2[]> => {
    const entries: SwarmEntryV2[] = [];
    for (;;) {
      const page = await feedOf(host, runId, { after: entries.at(-1)?.seq ?? 0, limit: 100 });
      entries.push(...page.entries);
      if (!page.more) return entries;
    }
  };
  const finished = async (runId: string): Promise<SwarmRunV2> => {
    for (let step = 0; step < 300; step += 1) {
      await vi.advanceTimersByTimeAsync(500);
      const current = await run(host, { type: 'run', runId });
      if (current.status === 'done') return current;
    }
    throw new Error('the run did not finish');
  };

  it('names what keeps a recipe from starting', async () => {
    const codes = async (patch: Partial<SwarmRecipeV2>) => {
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
    const events: SwarmChangedEventV2[] = [];
    await host.listen<SwarmChangedEventV2>(SWARM_CHANGED_EVENT_V2, (event) => events.push(event));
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
    // Two failures, three rejections by the reviewer, one limit.
    expect(current.tasks.filter((task) => task.attempts === 2)).toHaveLength(6);
    expect(current.tasks.every((task) => task.verified)).toBe(true);
    expect(events.map((event) => event.revision)).toEqual(events.map((_, index) => index + 1));
    expect((await run(host, { type: 'apply', runId: started.id })).changes?.applied).toBe(true);
    expect(await client(host).request({ type: 'deleteRun', runId: started.id })).toEqual({ type: 'ok' });
  });

  it('keeps agents in numbered places', async () => {
    const started = await start(host, { check: [row('c', 'codex', 100)], concurrent: 3 }, Array.from({ length: 9 }, (_, index) => `Task ${index}`));
    const places = (current: SwarmRunV2) => current.agents.map((agent) => `${agent.role}${agent.number}`);
    expect(places(started)).toEqual(['work1', 'work2', 'work3']);
    expect(started.agents.every((agent) => agent.busy && agent.outcome === 'running' && agent.taskId && agent.activity)).toBe(true);
    const done = await finished(started.id);
    // A number stays with its model, so there may be more of them than agents at once.
    const models = new Map<string, Set<string>>();
    for (const { from } of await wholeFeed(started.id)) if (from.role === 'work') models.set(String(from.number), (models.get(String(from.number)) ?? new Set()).add(`${from.harness} ${from.modelName ?? ''}`));
    expect(models.size).toBeGreaterThanOrEqual(3);
    expect([...models.values()].every((names) => names.size === 1)).toBe(true);
    expect(done.agents[0]).toMatchObject({ role: 'lead', number: 1, busy: false, done: 1, outcome: 'answer' });
    expect(done.agents.every((agent) => !agent.busy && agent.endedAt && !agent.activity)).toBe(true);
    expect(done.agents.filter((agent) => agent.role === 'work').reduce((sum, agent) => sum + agent.done, 0)).toBeGreaterThanOrEqual(9);
    const lead = await snapshotOf(host, done.agents[0]?.sessionId ?? '');
    expect(lead.blocks.at(-1)?.text).toBe(done.answer);
  });

  it('tells the run as a feed', async () => {
    const started = await run(host, { type: 'start', workspaceId: WS, recipe: recipe({ check: [row('c', 'codex', 100)] }), goal: 'Проверь проект' });
    const done = await finished(started.id);
    const entries = await wholeFeed(started.id);
    expect(entries.map((entry) => entry.seq)).toEqual(entries.map((_, index) => index + 1));
    expect(done.lastSeq).toBe(entries.length);
    expect(new Set(entries.map((entry) => entry.kind))).toEqual(new Set(['goal', 'plan', 'report', 'note', 'accepted', 'returned', 'failed', 'limited', 'answer', 'status']));
    expect(entries.find((entry) => entry.kind === 'plan')).toMatchObject({ count: 24, from: { role: 'lead', number: 1 } });
    expect(done.tasks[0]?.title).toBe('Проверить обработку ошибок в api/users.ts');
    expect(new Set(done.tasks.map((task) => task.title)).size).toBe(24);

    const long = entries.find((entry) => entry.cut);
    expect([...(long?.text ?? '')]).toHaveLength(2000);
    const whole = await client(host).request({ type: 'entry', runId: started.id, seq: long?.seq ?? 0 });
    expect(whole.type === 'entry' && (whole.entry.text?.length ?? 0) > 2000 && !whole.entry.cut).toBe(true);

    const latest = await feedOf(host, started.id);
    expect(latest.entries).toHaveLength(50);
    expect(latest.entries.at(-1)?.seq).toBe(done.lastSeq);
    const older = await feedOf(host, started.id, { before: latest.entries[0]?.seq ?? 0, limit: 100 });
    expect(older.entries.at(-1)?.seq).toBe((latest.entries[0]?.seq ?? 0) - 1);
    expect([latest.more, older.more]).toEqual([true, older.entries[0]?.seq !== 1]);
    for (const limit of [0, 101]) await expect(feedOf(host, started.id, { limit })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });

  it('answers what the person writes and goes on', async () => {
    const started = await start(host, {}, ['one', 'two']);
    const done = await finished(started.id);
    const talking = await run(host, { type: 'say', runId: started.id, text: 'How did it go?' });
    expect(talking.status).toBe('working');
    expect(talking.agents[0]).toMatchObject({ role: 'lead', busy: true });
    const answered = await finished(started.id);
    expect(answered).toMatchObject({ total: 2, answer: done.answer });
    const after = (await feedOf(host, started.id, { after: done.lastSeq })).entries;
    expect(after.map((entry) => `${entry.kind}:${entry.status ?? entry.from.role}`)).toEqual(['message:person', 'status:resumed', 'message:lead', 'status:done']);

    await run(host, { type: 'say', runId: started.id, text: 'Добавь проверки' });
    const more = await finished(started.id);
    expect(more).toMatchObject({ total: 5, done: 5 });
    expect(more.answer).toContain('5 of 5');
    await expect(run(host, { type: 'say', runId: started.id, text: ' ' })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });

    const { lead: _lead, ...leadless } = recipe();
    const own = await run(host, { type: 'start', workspaceId: WS, recipe: leadless, goal: '', items: ['a'] });
    await finished(own.id);
    expect((await run(host, { type: 'say', runId: own.id, text: 'b\n\nc' })).total).toBe(3);
    expect(await finished(own.id)).toMatchObject({ done: 3 });
    expect((await wholeFeed(own.id)).some((entry) => entry.kind === 'answer')).toBe(false);
  });

  it('reports what agents do now, in their open chats too', async () => {
    const activity: SwarmActivityEventV2[] = [];
    const events: WorkspaceEvent[] = [];
    await host.listen<SwarmActivityEventV2>(SWARM_ACTIVITY_EVENT_V2, (event) => activity.push(event));
    await host.listen<WorkspaceEvent>('piui://workspace-event', (event) => events.push(event));
    const started = await start(host, { concurrent: 2 }, ['one', 'two']);
    const sessionId = started.agents[0]?.sessionId ?? '';
    const opened = await snapshotOf(host, sessionId);
    expect(opened.session.status).toBe('running');
    await vi.advanceTimersByTimeAsync(1_600);
    expect(activity.length).toBeGreaterThan(1);
    expect(activity.flatMap((event) => event.items).some((item) => item.activity.kind === 'tool' && item.activity.title)).toBe(true);
    const own = events.filter((event) => event.sessionId === sessionId);
    expect(own.some((event) => event.event.type === 'block')).toBe(true);
    expect(own.map((event) => event.revision)).toEqual(own.map((_, index) => opened.revision + index + 1));
    expect(events.every((event) => event.sessionId === sessionId)).toBe(true);
    expect((await snapshotOf(host, sessionId)).blocks.some((block) => block.kind === 'tool')).toBe(true);
  });

  it('plays slowly on request', async () => {
    vi.stubGlobal('window', { location: { search: '?swarm=slow' } });
    const slow = labHost('demo');
    const started = await start(slow, {}, ['one']);
    await vi.advanceTimersByTimeAsync(4_000);
    expect((await run(slow, { type: 'run', runId: started.id })).done).toBe(0);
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
