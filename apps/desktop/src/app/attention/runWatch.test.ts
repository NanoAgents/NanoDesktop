import { describe, expect, it } from 'vitest';
import { watchRuns } from './runWatch';

type Client = Parameters<typeof watchRuns>[0];
type Change = Parameters<Client['listen']>[0];

function setup(now = 0) {
  let run: Record<string, unknown> = {};
  let emit: Change = () => undefined;
  const heard: (string | undefined)[] = [];
  const client = { listen: async (handler: Change) => { emit = handler; return () => undefined; }, orchestration_get_run_v6: async () => run } as unknown as Client;
  watchRuns(client, (_run, kind) => heard.push(kind), () => now);
  let revision = 0;
  const change = async (next: Record<string, unknown>): Promise<void> => {
    revision += 1;
    run = { id: 'r', revision, tasks: [], ...next };
    emit({ protocol: 6, type: 'runChanged', workspaceId: 'w', runId: 'r', revision });
    await Promise.resolve();
    await Promise.resolve();
  };
  return { heard, change };
}

describe('attention of pipeline runs', () => {
  it('speaks once per outcome', async () => {
    const { heard, change } = setup();
    await change({ status: 'running' });
    await change({ status: 'running', tasks: [{ status: 'awaitingApproval' }] });
    await change({ status: 'running' });
    await change({ status: 'succeeded' });
    await change({ status: 'succeeded' });
    expect(heard).toEqual([undefined, 'decision', undefined, 'finished']);
  });

  it('names the run it speaks about', async () => {
    const names: (string | undefined)[] = [];
    let emit: Change = () => undefined;
    const client = {
      listen: async (handler: Change) => { emit = handler; return () => undefined; },
      orchestration_get_run_v6: async () => ({ id: 'r', revision: 1, tasks: [], status: 'failed', definition: { pipeline: { name: 'Nightly' } } }),
    } as unknown as Client;
    watchRuns(client, (_run, _kind, name) => names.push(name), () => 0);
    emit({ protocol: 6, type: 'runChanged', workspaceId: 'w', runId: 'r', revision: 1 });
    await Promise.resolve();
    await Promise.resolve();
    expect(names).toEqual(['Nightly']);
  });

  it('is silent about an old run and a sub-pipeline', async () => {
    const old = setup(Date.parse('2026-12-25T12:00:00Z'));
    await old.change({ status: 'failed', endedAt: '2026-12-25T09:00:00Z' });
    expect(old.heard).toEqual([]);
    const child = setup();
    await child.change({ status: 'failed', trigger: { kind: 'pipeline', parentRunId: 'p' } });
    expect(child.heard).toEqual([]);
  });
});
