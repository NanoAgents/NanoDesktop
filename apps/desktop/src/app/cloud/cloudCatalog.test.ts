import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NANO_CLOUD_CATALOG_COMMANDS_V1 as commands, type NanoCloudScheduleV1 } from '../../../../../contracts/nano-cloud-catalog-v1';
import { NANO_CLOUD_SCHEDULES_V2, type NanoCloudGraphScheduleV2 } from '../../../../../contracts/nano-cloud-schedules-v2';
import { cloudCatalogRu } from '../../features/locale/ru/cloudCatalog';
import { NANO_CLOUD_OPEN_CATALOG_V1, NANO_CLOUD_SCHEDULES_V3 } from '../../../../../contracts/nano-cloud-schedules-v3';
import { NANO_CLOUD_RICH_COMMANDS_V1 as richCommands } from '../../../../../contracts/nano-cloud-rich-v1';
import type { RequestFenceV1 } from '../../../../../contracts/work-location-v1';
import type { CloudLocationContextV2 } from '../../../../../contracts/work-location-v2';
import { labHost } from '../../host-api/lab/labTestKit';
import { currentLabNanoCloudRich } from '../../host-api/lab/nanoCloudRichFake';
import { createNanoCloudContextClient } from '../../host-api/nanoCloudContextClient';
import { createNanoCloudRichClient } from '../../host-api/nanoCloudRichClient';
import { createNanoCloudShellClient } from '../../host-api/nanoCloudStreamClient';
import { cloudCatalogClient } from '../../host-api/nanoCloudCatalog';
import {
  NanoCloudGraphsOperationError, type NanoCloudGraphsClientErrorCode, type NanoCloudGraphsPort,
} from '../../host-api/nanoCloudGraphsPort';
import { hostPart } from '../../shared/location/workLocation';
import { desktopCloudRich } from '../cloud-rich/desktopCloudRich';
import { CloudConversations, NEW_CONVERSATION as fresh } from './cloudConversations.svelte';
import { catalogLists, catalogRows, insertSkill } from './cloudCatalog';

const main = { id: 0, name: 'Нано' };
const editor = { id: 9, name: 'Редактор' };
const flush = () => vi.advanceTimersByTimeAsync(0);
const graph: NanoCloudGraphScheduleV2 = {
  source: 'graph', id: 'bf0bb3ce-c528-4c40-8674-b295e62e9fba', draftId: 'cc5296d2-0cc0-4d95-a392-4c097253a5fa',
  draftRevision: 7, name: 'Digest', enabled: true, state: 'scheduled', scheduleKind: 'interval',
  intervalMinutes: 30, runAt: null, nextRunAt: '2026-12-17T16:30:00.0000001Z', lastRunAt: '2026-12-17T16:00:00Z', timeZone: 'UTC',
};

async function lab(runtimeJob?: NanoCloudScheduleV1) {
  const host = labHost('demo', { nano: 'signed-in', cloud: 'ready' });
  const sent: { command: string; agentId: number; turn: Record<string, unknown> }[] = [];
  const invoked: string[] = [];
  let interrupt = false;
  let agents: unknown = [main, editor];
  let graphs: unknown = [graph];
  let outcome: unknown = true;
  const pages: unknown[] = [];
  const invoke = async <T,>(command: string, args?: Record<string, unknown>): Promise<T> => {
    invoked.push(command);
    const request = args?.request as Record<string, unknown>;
    if (command === commands.send || command === commands.sendRich) {
      const { agentId, turn } = request as { agentId: number; turn: Record<string, unknown> };
      sent.push({ command, agentId, turn });
      const response = await host.invoke<T>(command === commands.send ? 'nano_cloud_send_v2' : richCommands.send, { request: turn });
      if (interrupt) {
        interrupt = false;
        return { ...(response as object), outcome: 'unreadable' } as T;
      }
      return response;
    }
    if (command === commands.agents) return { protocol: 1, fence: request.fence, items: agents } as T;
    if (command === commands.skills) return { protocol: 1, fence: request.fence, items: [
      { name: 'Table summary', description: null, category: 'Drafts' },
    ] } as T;
    if (command === commands.tasks) return { protocol: 1, fence: request.fence, items: [
      { id: 1, title: 'Report', state: 'Running', createdAtUtc: '2026-12-17T08:00:00Z', assignedAgentName: 'Editor', completedAtUtc: null },
    ] } as T;
    if (command === NANO_CLOUD_OPEN_CATALOG_V1) {
      pages.push(request.destination);
      return { protocol: 1, fence: request.fence } as T;
    }
    if (command === NANO_CLOUD_SCHEDULES_V3) return {
      protocol: 3, graphSchedules: graphs, fence: request.fence, items: [
        { id: 'daily', name: 'Digest', enabled: false, scheduleKind: 'cron', intervalMinutes: null, cronExpression: '0 9 * * *',
          runAt: null, state: 'scheduled', nextRunAt: null, lastRunAt: '2026-12-17T08:00:00Z', lastRunFailed: outcome },
      ],
    } as T;
    if (command === commands.schedules || command === NANO_CLOUD_SCHEDULES_V2) return {
      ...(command === NANO_CLOUD_SCHEDULES_V2 ? { protocol: 2, graphSchedules: graphs } : { protocol: 1 }),
      fence: request.fence, items: [
      runtimeJob ?? { id: 'daily', name: 'Digest', enabled: false, scheduleKind: 'cron', intervalMinutes: null,
        cronExpression: '0 9 * * *', runAt: null, state: 'scheduled', nextRunAt: '2026-12-17T08:00:00Z', lastRunAt: null },
    ] } as T;
    return host.invoke<T>(command, args);
  };
  const client = createNanoCloudShellClient(invoke);
  const onStale = vi.fn();
  const store = new CloudConversations(client, {
    onStale, rich: desktopCloudRich(createNanoCloudRichClient(invoke)), catalog: (current) => cloudCatalogClient(current, invoke),
  });
  await store.start();
  const context = (await createNanoCloudContextClient(invoke).context())!;
  function enable(v2 = false, v3 = false) {
    store.bind({ ...context, families: [
      ...context.families, { id: 'personas', version: 1 }, { id: 'skills', version: 1 }, { id: 'automation', version: 1 },
      ...(v2 ? [{ id: 'automation', version: 2 } as const] : []),
      ...(v3 ? [{ id: 'workcatalog', version: 1 } as const] : []),
    ] });
  }
  store.bind(context);
  store.setShown(true);
  await flush();
  expect(store.catalog).toBeUndefined();
  enable();
  await flush();
  return { store, sent, client, invoked, enable, context, pages, setOutcome: (value: unknown) => { outcome = value; }, loseAnswer: () => { interrupt = true; },
    override: (value: unknown) => { agents = value; }, setGraphs: (value: unknown) => { graphs = value; } };
}

describe('the lists of the Add menu', () => {
  const read = async () => ({}) as never;
  it('offers only what the account serves; another agent needs its own skills', () => {
    expect(catalogLists(undefined, 0)).toEqual([]);
    expect(catalogLists({}, 0)).toEqual([]);
    expect(catalogLists({ skills: read, tasks: read, schedulesV2: read }, 0)).toEqual(['skills', 'tasks', 'schedules']);
    expect(catalogLists({ skills: read, tasks: read }, undefined)).toEqual(['tasks']);
    expect(catalogLists({ skills: read }, 9)).toEqual([]);
    expect(catalogLists({ agents: read, skills: read }, 9)).toEqual(['skills']);
  });
});

describe('owner-bound cloud catalogs', () => {
  const saved = new Map<string, string>();
  beforeEach(() => {
    saved.clear();
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('reads only capabilities of the current host, rejects stale lists and never sends on selection', async () => {
    const { store, sent, context, enable, override } = await lab();
    const catalog = store.catalog!;
    expect(await catalog.agents!()).toEqual([main, editor]);
    const t = (key: string) => key;
    expect((await catalogRows(catalog, 'skills', 9, 'en', t))[0]?.skill).toBe('Table summary');
    expect(insertSkill(' Table   summary ', 'Keep this')).toBe('/Table-summary Keep this');
    expect((await catalogRows(catalog, 'tasks', 9, 'en', t))[0]?.detail).toContain('Editor');
    expect((await catalogRows(catalog, 'schedules', 9, 'en', t))[0]?.detail).toBe('Paused · 0 9 * * *');
    for (const broken of [[main, main], [editor], [main, { ...editor, instructions: 'private' }]]) {
      override(broken);
      await expect(catalog.agents!()).rejects.toMatchObject({ code: 'invalid-answer' });
    }
    override([main, editor]);
    const pending = catalog.agents!();
    store.bind(context);
    enable();
    await expect(pending).rejects.toMatchObject({ code: 'stale-fence' });
    expect(store.selectAgent(catalog, editor)).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('negotiates outcomes independently from graph access and retires page commands with the owner', async () => {
    const { store, enable, context, invoked, pages, setOutcome, sent } = await lab();
    const rows = () => catalogRows(store.catalog!, 'schedules', undefined, 'en', (key) => key);
    for (const graphs of [false, true]) {
      enable(graphs);
      expect(store.catalog?.open).toBeUndefined();
      expect(store.catalog?.schedulesV3).toBeUndefined();
      expect((await rows())[0]?.line?.previous).toBeNull();
      expect(invoked).not.toContain(NANO_CLOUD_SCHEDULES_V3);
    }
    enable(false, true);
    const catalog = store.catalog!;
    expect(await rows()).toHaveLength(1);
    const first = (await rows())[0]!;
    expect(first.line).toMatchObject({ title: 'Digest', state: 'Paused', previous: 'Last run failed' });
    setOutcome(null);
    expect((await rows())[0]?.line?.previous).toBeNull();
    setOutcome('failed');
    await expect(rows()).rejects.toMatchObject({ code: 'invalid-answer' });
    setOutcome(false);
    expect((await rows())[0]?.line?.previous).toBe('Last run succeeded');
    await expect(catalog.open!('graphs')).rejects.toMatchObject({ code: 'feature-unavailable' });
    expect(pages).toHaveLength(0);
    await catalog.open!('schedule');
    const launch = catalog.open!('skills');
    store.bind(context);
    enable(true, true);
    await expect(launch).rejects.toMatchObject({ code: 'stale-fence' });
    await expect(catalog.open!('tasks')).rejects.toMatchObject({ code: 'stale-fence' });
    const current = store.catalog!;
    await current.open!('tasks');
    await current.open!('graphs');
    expect(await rows()).toHaveLength(2);
    expect(pages).toEqual(['schedule', 'skills', 'tasks', 'graphs']);
    expect(sent).toHaveLength(0);
  });

  it('projects only visible labels, never a record, command or private state', async () => {
    const { store } = await lab();
    const catalog = store.catalog!;
    const rows = (kind: 'tasks' | 'skills') => catalogRows(catalog, kind, 9, 'en', (key) => key);
    expect((await rows('skills'))[0]?.line).toEqual({
      contractVersion: 1, kind: 'skill', title: 'Table summary', state: null, previous: null, detail: 'Drafts',
    });
    expect((await rows('tasks'))[0]?.line).toEqual({
      contractVersion: 1, kind: 'task', title: 'Report', state: 'Running', previous: null, detail: expect.stringContaining('Editor'),
    });
  });

  it('reads both schedule sources in one call only when v2 is available and retires the old reader', async () => {
    const { store, enable, invoked, setGraphs, sent } = await lab();
    const ru = (key: string, args?: readonly unknown[]) => (cloudCatalogRu[key] ?? key).replace('{0}', String(args?.[0]));
    const rows = () => catalogRows(store.catalog!, 'schedules', undefined, 'ru-RU', ru);
    expect(await rows()).toHaveLength(1);
    expect(invoked).not.toContain(NANO_CLOUD_SCHEDULES_V2);
    enable(true);
    const [runtime, rule] = await rows();
    expect(runtime?.title).toBe(rule?.title);
    expect(runtime?.sourceLabel).toBe('Облачное задание');
    expect(rule?.sourceLabel).toBe('Облачный граф · Версия 7');
    expect(rule?.graph).toEqual(graph);
    expect(rule?.detail).toContain('Каждые 30 мин');
    const time = new Intl.DateTimeFormat('ru-RU', {
      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
    });
    expect(rule?.detail).toContain('Следующий запуск · ' + time.format(new Date(graph.nextRunAt!)));
    expect(rule?.detail).toContain('Последний запуск · ' + time.format(new Date(graph.lastRunAt!)));
    expect(invoked.filter((cmd) => cmd === commands.schedules || cmd === NANO_CLOUD_SCHEDULES_V2))
      .toEqual([commands.schedules, NANO_CLOUD_SCHEDULES_V2]);
    const once = { ...graph, scheduleKind: 'once', intervalMinutes: null, nextRunAt: null, runAt: graph.nextRunAt };
    setGraphs([once]);
    expect((await rows())[1]?.detail).toContain('Однократно · Следующий запуск');
    for (const other of [{ ...graph, enabled: false }, { ...once, state: 'completed' }, { ...graph, state: 'blocked' }]) {
      setGraphs([other]);
      expect((await rows())[1]?.detail).not.toContain('Следующий запуск');
    }
    const pending = rows();
    enable();
    await expect(pending).rejects.toMatchObject({ code: 'stale-fence' });
    expect(store.catalog?.schedulesV2).toBeUndefined();
    expect(sent).toHaveLength(0);
  });

  it('shows equivalent runtime offsets and graph UTC instants in the same local zone', async () => {
    const job = {
      id: 'legacy', name: 'Digest', enabled: true, state: 'scheduled', scheduleKind: 'interval',
      intervalMinutes: 1, cronExpression: null, nextRunAt: '2026-12-17T19:30:00+03:00', runAt: null, lastRunAt: null,
    } satisfies NanoCloudScheduleV1;
    const { store, enable, setGraphs } = await lab(job);
    const ru = (key: string, args?: readonly unknown[]) => (cloudCatalogRu[key] ?? key).replace('{0}', String(args?.[0]));
    const rows = () => catalogRows(store.catalog!, 'schedules', undefined, 'ru-RU', ru);
    const legacy = (await rows())[0]!;
    expect(legacy.detail).toContain('Каждую минуту · Следующий запуск');
    enable(true);
    setGraphs([{ ...graph, state: 'Scheduled', intervalMinutes: 1, lastRunAt: null }]);
    const [jobRow, graphRow] = await rows();
    expect(jobRow?.detail).toBe(legacy.detail);
    expect(graphRow?.detail).toBe(legacy.detail);
    job.nextRunAt = '2026-12-17T19:30:00';
    expect((await rows())[0]?.detail).not.toContain('Следующий запуск');
  });

  it('treats a missing or malformed graph list as unavailable while preserving ordinary jobs', async () => {
    const { store, enable, setGraphs } = await lab();
    enable(true);
    const rows = () => catalogRows(store.catalog!, 'schedules', undefined, 'en', (key) => key);
    for (const invalid of [null, [graph, graph], [{ ...graph, prompt: 'private' }], [{ ...graph, id: 'other' }],
      [{ ...graph, draftRevision: 0 }], [{ ...graph, intervalMinutes: 0 }], [{ ...graph, source: 'runtime' }],
      [{ ...graph, nextRunAt: '2026-02-31T16:30:00Z' }], [{ ...graph, nextRunAt: '2026-12-17T16:30:00' }]]) {
      setGraphs(invalid);
      const [job, issue] = await rows();
      expect(job?.sourceLabel).toBe('Cloud job');
      expect(issue).toEqual({ title: 'Cloud graph schedules are unavailable.', detail: 'Check status in the web app' });
    }
    setGraphs([]);
    expect(await rows()).toHaveLength(1);
  });

  it('isolates drafts per agent and does not persist temporary text', async () => {
    const { store } = await lab();
    const catalog = store.catalog!;
    store.setDraft(fresh, 'primary');
    expect(store.selectAgent(catalog, editor)).toBe(true);
    expect(store.draft(fresh)).toBe('');
    store.setDraft(fresh, 'editor');
    store.flushDrafts();
    expect([...saved.values()].join(' ')).not.toContain('editor');
    expect([...saved.values()].join(' ')).toContain('primary');
    expect(store.selectAgent(catalog, main)).toBe(true);
    expect(store.draft(fresh)).toBe('primary');
    expect(store.selectAgent(catalog, editor)).toBe(true);
    expect(store.draft(fresh)).toBe('editor');
    store.setDraft(fresh, '');
    store.toggleTemporary();
    expect(store.rich!.temporaryActive).toBe(true);
    expect(store.selectAgent(catalog, main)).toBe(false);
    store.setDraft(fresh, 'temporary-secret');
    store.flushDrafts();
    expect([...saved.values()].join(' ')).not.toContain('temporary-secret');
  });

  it('freezes the agent and operation identity across an unknown outcome and explicit retry', async () => {
    const { store, sent, loseAnswer, invoked } = await lab();
    const catalog = store.catalog!;
    expect(store.selectAgent(catalog, editor)).toBe(true);
    loseAnswer();
    store.setDraft(fresh, 'Synthetic');
    await store.send(fresh, 'Synthetic');
    expect(store.selectAgent(catalog, main)).toBe(false);
    await store.retry(fresh);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0]).toMatchObject({ command: commands.send, agentId: 9, turn: { sessionId: null, message: 'Synthetic' } });
    expect(invoked).not.toContain('nano_cloud_send_v2');
  });

  it('cannot retarget picked files and uses only the dedicated rich command', async () => {
    const { store, sent, invoked } = await lab();
    const catalog = store.catalog!;
    expect(store.selectAgent(catalog, editor)).toBe(true);
    currentLabNanoCloudRich!.setPick([{ name: 'table.csv', size: 10 }]);
    await store.rich!.pick(fresh);
    await flush();
    expect(store.selectAgent(catalog, main)).toBe(false);
    await store.send(fresh, 'Check');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ command: commands.sendRich, agentId: 9, turn: { sessionId: null } });
    expect(sent[0]!.turn.files).toHaveLength(1);
    expect(invoked).not.toContain(richCommands.send);
  });

  it('uses the server session rather than overriding the agent on the next turn', async () => {
    const { store, sent, invoked } = await lab();
    expect(store.selectAgent(store.catalog!, editor)).toBe(true);
    await store.send(fresh, 'Synthetic entry');
    await vi.advanceTimersByTimeAsync(2_000);
    if (store.route.name !== 'conversation') throw new Error('No session');
    await store.send(store.route.sessionId, 'Follow up');
    expect(sent).toHaveLength(1);
    expect(invoked.filter((name) => name === 'nano_cloud_send_v2')).toHaveLength(1);
  });
});

// ---- cloud pipelines (family `graphs` 1) entered from the cloud location ----------------------

/** A synthetic graphs port: every answer repeats the fence it was asked under; nothing reaches a server. */
function graphsPort() {
  const calls: { readonly command: string; readonly args: readonly unknown[] }[] = [];
  let capabilities: unknown = { kind: 'available', kernelProtocol: 1, profiles: [], defaultProfile: null, features: null };
  let runs: unknown = [];
  let result: unknown = null;
  let failure: NanoCloudGraphsClientErrorCode | undefined;
  const holds = new Map<string, Promise<void>>();
  const answer = async (command: string, fence: RequestFenceV1, args: readonly unknown[], rest: () => object): Promise<unknown> => {
    calls.push({ command, args });
    const held = holds.get(command);
    if (held !== undefined) await held;
    if (command === 'result' && failure !== undefined) throw new NanoCloudGraphsOperationError(failure);
    return { protocol: 1, fence: hostPart(fence), ...rest() };
  };
  const hold = (command: string) => {
    let release = () => {};
    holds.set(command, new Promise<void>((resolve) => { release = resolve; }));
    return () => { holds.delete(command); release(); };
  };
  const port = {
    capabilities: (fence: RequestFenceV1) => answer('capabilities', fence, [], () => ({ capabilities })),
    list: (fence: RequestFenceV1) => answer('list', fence, [], () => ({ drafts: [] })),
    read: (fence: RequestFenceV1, ...args: unknown[]) => answer('read', fence, args, () => ({ draft: null })),
    save: (fence: RequestFenceV1, ...args: unknown[]) => answer('save', fence, args, () => ({ outcome: 'unconfirmed' })),
    preflight: (fence: RequestFenceV1, ...args: unknown[]) => answer('preflight', fence, args, () => ({
      preflight: { contractVersion: 1, kind: 'admitted', kernelProtocol: 2, refusals: [], code: null },
    })),
    runs: (fence: RequestFenceV1, ...args: unknown[]) => answer('runs', fence, args, () => ({ runs })),
    run: (fence: RequestFenceV1, ...args: unknown[]) => answer('run', fence, args, () => ({ run: null })),
    start: (fence: RequestFenceV1, ...args: unknown[]) => answer('start', fence, args, () => ({ outcome: 'unconfirmed' })),
    command: (fence: RequestFenceV1, ...args: unknown[]) => answer('command', fence, args, () => ({ outcome: 'unconfirmed' })),
    result: (fence: RequestFenceV1, ...args: unknown[]) => answer('result', fence, args, () => ({ result })),
  };
  return {
    port: port as unknown as NanoCloudGraphsPort,
    calls,
    named: (command: string) => calls.filter((call) => call.command === command),
    setCapabilities: (value: unknown) => { capabilities = value; },
    setRuns: (value: unknown) => { runs = value; },
    /** The answer of `result`, read when the (possibly held) call answers. */
    setResult: (value: unknown) => { result = value; },
    /** `result` rejects with this code until it is cleared. */
    failResult: (code: NanoCloudGraphsClientErrorCode | undefined) => { failure = code; },
    holdCapabilities: () => hold('capabilities'),
    hold,
  };
}

async function graphsLab(options: { readonly declared?: boolean; readonly port?: boolean } = {}) {
  const host = labHost('demo', { nano: 'signed-in', cloud: 'ready' });
  const invoke = <T,>(command: string, args?: Record<string, unknown>): Promise<T> => host.invoke<T>(command, args);
  const graphs = graphsPort();
  const store = new CloudConversations(createNanoCloudShellClient(invoke), {
    onStale: vi.fn(), ...(options.port === false ? {} : { graphs: graphs.port }),
  });
  await store.start();
  const base = (await createNanoCloudContextClient(invoke).context())!;
  // Independent of whether the Lab server itself declares the family.
  const others = base.families.filter((family) => family.id !== 'graphs');
  const context: CloudLocationContextV2 = options.declared === false
    ? { ...base, families: others }
    : { ...base, families: [...others, { id: 'graphs', version: 1 }] };
  store.bind(context);
  store.setShown(true);
  await flush();
  return { store, context, graphs };
}

describe('cloud pipelines in the cloud location', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('offers no pipelines on an older server or without the host port, and makes no graphs request', async () => {
    for (const options of [{ declared: false }, { port: false }]) {
      const { store, graphs } = await graphsLab(options);
      expect(store.graphs).toBeUndefined();
      store.open({ name: 'graphs' });
      expect(store.route.name).toBe('home');
      expect(store.stopShown()).toBe(false);
      expect(graphs.calls).toEqual([]);
    }
  });

  it('reads only when the pipelines are shown and drops a late answer of a previous owner', async () => {
    const { store, context, graphs } = await graphsLab();
    expect(graphs.calls).toEqual([]);
    const release = graphs.holdCapabilities();
    store.open({ name: 'graphs' });
    await flush();
    expect(graphs.named('capabilities')).toHaveLength(1);
    const previous = store.graphs!;
    store.bind({ ...context, accountGeneration: context.accountGeneration + 1 });
    expect(store.graphs).not.toBe(previous);
    expect(store.route.name).toBe('home');
    release();
    await flush();
    expect(previous.capabilities.kind).toBe('reading');
    expect(previous.executionState).toBeNull();
    expect(graphs.calls).toHaveLength(1);
  });

  it('waits for a choice before leaving unsaved pipeline changes, and discarding sends nothing', async () => {
    const { store, graphs } = await graphsLab();
    store.open({ name: 'graphs' });
    await flush();
    const model = store.graphs!;
    model.editor.rename('Synthetic draft');
    expect(model.dirty).toBe(true);
    store.open({ name: 'home' });
    expect(store.route.name).toBe('graphs');
    expect(store.leave?.route.name).toBe('home');
    await store.resolveLeave('keep');
    expect(store.route.name).toBe('graphs');
    expect(model.dirty).toBe(true);
    store.open({ name: 'home' });
    await store.resolveLeave('discard');
    expect(store.route.name).toBe('home');
    expect(model.dirty).toBe(false);
    expect(graphs.named('save')).toHaveLength(0);
  });

  it('closes unsaved changes with the owner and tells only the same account', async () => {
    const { store, context } = await graphsLab();
    store.open({ name: 'graphs' });
    await flush();
    store.graphs!.editor.rename('Synthetic draft');
    store.bind({ ...context, accountGeneration: context.accountGeneration + 1 });
    expect(store.graphsClosed).toBe('unsaved');
    expect(store.graphs!.dirty).toBe(false);
    store.dismissGraphsClosed();
    expect(store.graphsClosed).toBeUndefined();
  });

  it('starts only on an explicit call, keeps one identity for an explicit retry and never resends by itself', async () => {
    const { store, graphs } = await graphsLab();
    store.open({ name: 'graphs' });
    await flush();
    const model = store.graphs!;
    expect(model.runnable).toBe(true);
    const id = model.editor.graph.id;
    model.draftChanged({ id, revision: 1, dirty: false });
    await flush();
    expect(graphs.named('start')).toHaveLength(0);
    const form = { draftId: id, revision: 1, name: 'Synthetic', inputs: [] };
    expect(await model.start(form, { topic: 'synthetic' })).toBe(true);
    expect(model.pendingStart).not.toBeNull();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(graphs.named('start')).toHaveLength(1);
    await model.retryStart();
    const [first, second] = graphs.named('start');
    expect(second?.args).toEqual(first?.args);
    expect(await model.start(form, { topic: 'other' })).toBe(false);
    expect(graphs.named('start')).toHaveLength(2);
    model.forgetStart();
    expect(model.pendingStart).toBeNull();
  });

  it('never offers a start for unsaved changes or on a location that cannot run pipelines', async () => {
    const { store, graphs } = await graphsLab();
    graphs.setCapabilities({ kind: 'unavailable', code: 'graph_worker_unconfigured' });
    store.open({ name: 'graphs' });
    await flush();
    const model = store.graphs!;
    const id = model.editor.graph.id;
    model.draftChanged({ id, revision: 1, dirty: false });
    expect(model.startForm()).toBeUndefined();
    expect(await model.start({ draftId: id, revision: 1, name: 'x', inputs: [] }, {})).toBe(false);
    model.draftChanged({ id, revision: 1, dirty: true });
    expect(model.executionState?.draftRevision).toBeNull();
    expect(model.startBlocked).toBe('Save your changes first. A run uses only the saved version.');
    expect(graphs.named('start')).toHaveLength(0);
  });

  it('reads a top-level step result only on request, for exactly the shown step revision, and drops late answers', async () => {
    const { store, context, graphs } = await graphsLab();
    store.open({ name: 'graphs' });
    await flush();
    const model = store.graphs!;
    const id = model.editor.graph.id;
    const runId = '3d2c1b0a-9f8e-4d7c-b6a5-4f3e2d1c0b9a';
    const task = { name: null, failureCode: null, childRunId: null };
    graphs.setRuns([{
      id: runId, revision: 4, parentRunId: null, parentStepId: null, draftId: id, draftRevision: 1, kernelProtocol: 1,
      status: 'cancelled', paused: false, cancelRequested: true, createdAtUtc: '2026-12-17T08:00:00Z', usage: { kind: 'unmetered' },
      tasks: [
        { ...task, stepId: 'first', status: 'succeeded', revision: 2, resultAvailable: true },
        { ...task, stepId: 'second', status: 'cancelled', revision: 1, resultAvailable: false },
      ],
    }]);
    model.draftChanged({ id, revision: 1, dirty: false });
    await flush();
    expect(model.root?.id).toBe(runId);
    // Nothing is read by itself: no poll of a settled run and no result without a request.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(graphs.named('result')).toHaveLength(0);
    // A step without a result, an earlier revision or another run is never asked.
    await model.readRootResult(runId, 'second', 1);
    await model.readRootResult(runId, 'first', 1);
    await model.readRootResult('another-run', 'first', 2);
    expect(graphs.named('result')).toHaveLength(0);

    // No such result: said once, nothing shown, nothing repeated.
    await model.readRootResult(runId, 'first', 2);
    expect(graphs.named('result').map((call) => call.args)).toEqual([[runId, 'first', 2]]);
    expect(model.notice?.template).toBe('This run is no longer available.');
    expect(model.rootResults).toEqual([]);
    // An answer about another step is refused, never shown.
    graphs.setResult({ contractVersion: 1, runId, stepId: 'second', taskRevision: 2, kind: 'available', text: 'Other', outputs: [] });
    await expect(model.readRootResult(runId, 'first', 2)).rejects.toMatchObject({ code: 'invalid-answer' });
    expect(model.rootResults).toEqual([]);
    // A failure is reported to the caller and not retried by itself.
    graphs.failResult('offline');
    await expect(model.readRootResult(runId, 'first', 2)).rejects.toMatchObject({ code: 'offline' });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(graphs.named('result')).toHaveLength(3);
    graphs.failResult(undefined);
    const shown = { contractVersion: 1, runId, stepId: 'first', taskRevision: 2, kind: 'available', text: 'Done', outputs: [] };
    graphs.setResult(shown);
    await model.readRootResult(runId, 'first', 2);
    expect(model.rootResults).toEqual([shown]);
    // The shared panel keeps nested results only.
    expect(model.executionState?.results).toEqual([]);

    // Another saved version is another scope: cleared at once, and a late answer or failure of the old one is dropped.
    for (const code of [undefined, 'offline'] as const) {
      graphs.failResult(code);
      const release = graphs.hold('result');
      const late = model.readRootResult(runId, 'first', 2);
      await flush();
      model.draftChanged({ id, revision: model.scope!.revision! + 1, dirty: false });
      expect(model.rootResults).toEqual([]);
      await flush();
      expect(model.root?.id).toBe(runId);
      release();
      await expect(late).resolves.toBeUndefined();
      expect(model.rootResults).toEqual([]);
    }
    graphs.failResult(undefined);

    // Another account generation: the old owner applies nothing late.
    const release = graphs.hold('result');
    const late = model.readRootResult(runId, 'first', 2);
    await flush();
    store.bind({ ...context, accountGeneration: context.accountGeneration + 1 });
    release();
    await expect(late).resolves.toBeUndefined();
    expect(model.rootResults).toEqual([]);
    expect(model.executionState).toBeNull();
    // One request per explicit call: nothing was repeated by itself.
    expect(graphs.named('result')).toHaveLength(7);
  });
});
