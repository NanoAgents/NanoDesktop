import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostFence, LOCAL_LOCATION, requestFence } from '../shared/location/workLocation';
import { cloudCaseActions, validReceipt } from './nanoCloudCasesV2';
import { caseJournal, blockedByPending } from '../app/cloud/caseJournal';
import { forgetCloudStorage } from '../app/location/cloudStorageCleanup';
import type { CasePost, CaseView } from '../../../../contracts/nano-cloud-cases-v2';
import type { HostInvoke } from './transport';

const fence = hostFence({ kind: 'cloud', accountId: 'usr_synthetic01', workspaceId: 'ws_synthetic01', profileId: 'prf_101' }, 7);
const other = hostFence({ kind: 'cloud', accountId: 'usr_synthetic01', workspaceId: 'ws_synthetic01', profileId: 'prf_102' }, 7);
const id = '3367985b-9dc7-41fa-9215-4b85622bc031';
const requestId = 'd77a60d5-14a7-4000-959a-5ba95e28e910';
const atUtc = '2026-12-17T09:00:00Z';
const card = { id, title: 'Invoice', version: 1, revision: 1, state: 'running', canDecide: false, independent: false, updatedAtUtc: atUtc };
const item = { version: 1, revision: 1, action: 'created', atUtc, note: 'Hello' };
const view: CaseView = { card, deskVersion: 7, actions: ['comment', 'stop'], history: [item], files: [], summary: null,
  decisionId: null, question: null, receiptId: null, untilUtc: null, credits: null, rows: null };
const receipt = { caseId: id, requestId, version: 2, state: 'running', receiptId: null };
const command: CasePost = { id, version: 1, deskVersion: 7, action: 'comment', requestId, note: 'Private draft' };

function setup(data: unknown) {
  let generation = 2;
  const calls: string[] = [];
  const invoke: HostInvoke = async <T>(key: string) => {
    calls.push(key);
    return { protocol: 2, fence, data } as T;
  };
  return { calls, client: cloudCaseActions(() => requestFence(fence, generation), invoke), move: () => generation++ };
}

describe('native case actions', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('rejects untrusted fields and does not create a decision out of missing data', async () => {
    expect(await setup(view).client.view(id)).toEqual(view);
    for (const data of [{ ...view, decisionToken: 'no' }, { ...view, actions: ['approve'] },
      { ...view, history: [] }, { ...view, credits: 2 }, { ...view, untilUtc: 'yesterday' }]) {
      await expect(setup(data).client.view(id)).rejects.toMatchObject({ code: 'invalid-answer' });
    }
    const local = cloudCaseActions(() => requestFence(hostFence(LOCAL_LOCATION, null), 1));
    await expect(local.post(command)).rejects.toMatchObject({ code: 'stale-fence' });
  });

  it('accepts continuous comments only, under the exact authorization stamp', async () => {
    const data = { caseId: id, afterVersion: 1, version: 2, revision: 1, deskVersion: 7, reload: false,
      entries: [{ ...item, version: 2, action: 'comment' }] };
    expect(await setup(data).client.changes(view)).toEqual(data);
    for (const bad of [{ ...data, entries: [] }, { ...data, entries: [{ ...item, version: 2, action: 'transfer' }] },
      { ...data, deskVersion: 8 }, { ...data, caseId: requestId }]) {
      await expect(setup(bad).client.changes(view)).rejects.toMatchObject({ code: 'invalid-answer' });
    }
    const { client, move } = setup(data);
    const waiting = client.changes(view);
    move();
    await expect(waiting).rejects.toMatchObject({ code: 'stale-fence' });
  });

  it('matches the original request, case, version and decision outcome', async () => {
    const { client, calls } = setup(receipt);
    expect(await client.post(command)).toEqual(receipt);
    expect(await client.receipt(requestId)).toEqual(receipt);
    expect(calls).toEqual(['nano_cloud_case_post_v2', 'nano_cloud_case_receipt_v2']);
    for (const wrong of [{ ...receipt, caseId: requestId }, { ...receipt, requestId: id }, { ...receipt, version: 1 }]) {
      await expect(setup(wrong).client.post(command)).rejects.toMatchObject({ code: 'unconfirmed' });
    }
    expect(validReceipt({ ...command, action: 'approve' }, receipt)).toBe(false);
    expect(validReceipt({ ...command, action: 'approve' }, { ...receipt, state: 'approved', receiptId: id })).toBe(true);
  });

  it('disposes only the original selection after teardown, including a late picker result', async () => {
    const handle = 'a'.repeat(22);
    let mounted = true;
    const calls: string[] = [];
    const invoke: HostInvoke = async <T>(key: string) => {
      calls.push(key);
      const data = key === 'nano_cloud_case_pick_v2' ? { handle, name: 'invoice.csv', size: 10 } : null;
      return { protocol: 2, fence, data } as T;
    };
    const client = cloudCaseActions(() => mounted ? requestFence(fence, 2) : undefined, invoke);
    await client.pick('invoices');
    mounted = false;
    await client.release('arbitrary');
    await client.release(handle);
    await client.release(handle);
    mounted = true;
    const late = client.pick('tariffs');
    mounted = false;
    await expect(late).rejects.toMatchObject({ code: 'stale-fence' });
    expect(calls).toEqual(['nano_cloud_case_pick_v2', 'nano_cloud_case_release_v2', 'nano_cloud_case_pick_v2', 'nano_cloud_case_release_v2']);
  });

  it('persists only recovery identifiers for this owner and keeps stop independent', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      get length() { return values.size; },
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
      key: (i: number) => Array.from(values.keys())[i] ?? null,
    });
    const journal = caseJournal(fence.location);
    const saved = journal.reserve(command);
    expect(saved).toEqual([{ requestId, action: 'comment', id, version: 1 }]);
    expect(JSON.stringify([...values])).not.toContain(command.note);
    expect(caseJournal(fence.location).read()).toEqual(saved);
    expect(caseJournal(other.location).read()).toEqual([]);
    expect(journal.reserve({ ...command, requestId: id })).toBeUndefined();
    expect(blockedByPending(saved!, 'stop', id)).toBe(false);
    forgetCloudStorage('usr_synthetic01');
    expect(journal.read()).toEqual([]);
    vi.stubGlobal('localStorage', undefined);
    expect(journal.reserve(command)).toBeUndefined();
  });
});
