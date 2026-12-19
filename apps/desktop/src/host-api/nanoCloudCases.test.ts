import { describe, expect, it } from 'vitest';
import { NANO_CLOUD_CASES_COMMANDS_V1 as commands } from '../../../../contracts/nano-cloud-cases-v1';
import { hostFence, LOCAL_LOCATION, requestFence } from '../shared/location/workLocation';
import { cloudCaseClient } from './nanoCloudCases';
import type { HostInvoke } from './transport';

const fence = hostFence({ kind: 'cloud', accountId: 'usr_synthetic01', workspaceId: 'ws_synthetic01', profileId: 'prf_101' }, 7, 'AAAAAAAAAAAAAAAAAAAAAA');
const id = '3367985b-9dc7-41fa-9215-4b85622bc031';
const card = {
  id, title: 'Invoice', version: 1, revision: 1, state: 'review', canDecide: false, independent: false, updatedAtUtc: '2026-12-17T09:00:00Z',
};
const detail = { card, history: [], files: [], summary: null, question: null, receiptId: null };
const transferId = 'ctr_1234567890abcdefghIJKL';

function setup(reply: Record<string, unknown>) {
  const calls: unknown[] = [];
  let generation = 2;
  const invoke: HostInvoke = async <T>(command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    return { protocol: 1, fence, ...reply } as T;
  };
  const client = cloudCaseClient(() => requestFence(fence, generation), invoke);
  return { client, calls, move: () => generation++ };
}

describe('company cases IPC', () => {
  it('reads only the requested case and keeps decimal precision', async () => {
    const summary = { billed: '11009007199254740993.10', verifiedBilled: '10.00', expected: '0', difference: '-10.00', unresolved: 1, currency: 'RUB' };
    const { client, calls } = setup({ detail: { ...detail, summary } });
    expect(await client.read(id)).toEqual({ ...detail, summary });
    expect(calls).toEqual([{ command: commands.detail, args: { request: { fence, id } } }]);
    await expect(client.read('3367985b-9dc7-41fa-9215-4b85622bc032')).rejects.toMatchObject({ code: 'invalid-answer' });
  });

  it('rejects duplicate and malformed receipts, unknown fields, launch URLs and returning to the same profile under another owner', async () => {
    for (const cases of [[card, card], [{ ...card, version: -1 }], [{ ...card, fileKey: 'forbidden' }]]) {
      await expect(setup({ cases }).client.list()).rejects.toMatchObject({ code: 'invalid-answer' });
    }
    await expect(setup({ url: 'https://invalid.example/' }).client.open('business', id)).rejects.toMatchObject({ code: 'invalid-answer' });
    const { client, move } = setup({ cases: [card] });
    const pending = client.list();
    move();
    await expect(pending).rejects.toMatchObject({ code: 'stale-fence' });
  });

  it('refuses a local fence before crossing IPC', async () => {
    const local = cloudCaseClient(() => requestFence(hostFence(LOCAL_LOCATION, null), 1));
    await expect(local.list()).rejects.toMatchObject({ code: 'stale-fence' });
  });

  it('only sends an opaque case or transfer ID and the host fence', async () => {
    const { client, calls } = setup({});
    for (const raw of ['https://invalid.example/', '../file', id + '/secret', '', '00000000-0000-0000-0000-000000000000']) {
      await expect(client.open('business', raw)).rejects.toMatchObject({ code: 'invalid' });
      await expect(client.open('context', raw)).rejects.toMatchObject({ code: 'invalid' });
    }
    expect(calls).toEqual([]);
    await client.open('business', id);
    await client.open('context', transferId);
    expect(calls).toEqual([
      { command: commands.openTarget, args: { request: { fence, kind: 'business', id } } },
      { command: commands.openTarget, args: { request: { fence, kind: 'context', id: transferId } } },
    ]);
  });
});
