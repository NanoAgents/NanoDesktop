import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NANO_CLOUD_CATALOG_COMMANDS_V1 as commands, type NanoCloudScheduleV1 } from '../../../../../contracts/nano-cloud-catalog-v1';
import { NANO_CLOUD_SCHEDULES_V2, type NanoCloudGraphScheduleV2 } from '../../../../../contracts/nano-cloud-schedules-v2';
import { cloudCatalogRu } from '../../features/locale/ru/cloudCatalog';
import { NANO_CLOUD_OPEN_CATALOG_V1, NANO_CLOUD_SCHEDULES_V3 } from '../../../../../contracts/nano-cloud-schedules-v3';
import { NANO_CLOUD_RICH_COMMANDS_V1 as richCommands } from '../../../../../contracts/nano-cloud-rich-v1';
import { labHost } from '../../host-api/lab/labTestKit';
import { currentLabNanoCloudRich } from '../../host-api/lab/nanoCloudRichFake';
import { createNanoCloudContextClient } from '../../host-api/nanoCloudContextClient';
import { createNanoCloudRichClient } from '../../host-api/nanoCloudRichClient';
import { createNanoCloudShellClient } from '../../host-api/nanoCloudStreamClient';
import { cloudCatalogClient } from '../../host-api/nanoCloudCatalog';
import { desktopCloudRich } from '../cloud-rich/desktopCloudRich';
import { CloudConversations, NEW_CONVERSATION as fresh } from './cloudConversations.svelte';
import { catalogRows, insertSkill } from './cloudCatalog';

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
