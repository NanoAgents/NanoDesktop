import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NANO_CLOUD_CATALOG_COMMANDS_V1 as commands } from '../../../../../contracts/nano-cloud-catalog-v1';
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

async function lab() {
  const host = labHost('demo', { nano: 'signed-in', cloud: 'ready' });
  const sent: { command: string; agentId: number; turn: Record<string, unknown> }[] = [];
  const invoked: string[] = [];
  let interrupt = false;
  let agents: unknown = [main, editor];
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
    if (command === commands.schedules) return { protocol: 1, fence: request.fence, items: [
      { id: 'daily', name: 'Digest', enabled: false, scheduleKind: 'cron', intervalMinutes: null,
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
  function enable() {
    store.bind({ ...context, families: [
      ...context.families, { id: 'personas', version: 1 }, { id: 'skills', version: 1 }, { id: 'automation', version: 1 },
    ] });
  }
  store.bind(context);
  store.setShown(true);
  await flush();
  expect(store.catalog).toBeUndefined();
  enable();
  await flush();
  return { store, sent, client, invoked, enable, context, loseAnswer: () => { interrupt = true; }, override: (value: unknown) => { agents = value; } };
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
