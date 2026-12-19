import { describe, expect, it } from 'vitest';
import fixture from '../../../../../contracts/fixtures/unified-shell/nano-cloud-rich-v1.json';
import type { HostFenceV1, RequestFenceV1 } from '../../../../../contracts/work-location-v1';
import type { NanoCloudRichClient } from '../../host-api/nanoCloudRichClient';
import { hostPart, requestFence } from '../../shared/location/workLocation';
import { createDesktopRichPort, storageTemporaryQueue } from './desktopRichPort';
import { forgetTemporaryQueueMemory } from './temporaryQueueMemory';

const STAMP = 'drpStamp00000000000001';
const OTHER_STAMP = 'drpStamp00000000000002';
const HOST: HostFenceV1 = hostPart({ ...(fixture.fence as HostFenceV1), custodyStamp: STAMP });
const stamped = <T extends { readonly fence: unknown }>(answer: T, fence: HostFenceV1 = HOST): T => ({ ...answer, fence });
const [HANDLE, OTHER] = fixture.handles.valid;

/** A client whose every command answers `answer(command, fence)`. */
function client(answer: (command: string, fence: RequestFenceV1) => unknown): NanoCloudRichClient {
  return new Proxy({} as NanoCloudRichClient, {
    get: (_, command: string) => async (fence: RequestFenceV1) => {
      const value = answer(command, fence);
      if (value instanceof Error) throw value;
      return value;
    },
  });
}

describe('desktop rich port', () => {
  it('applies an answer of the issuing owner without its protocol and fence', async () => {
    let fence: RequestFenceV1 | undefined = requestFence(HOST, 1);
    const port = createDesktopRichPort(client(() => stamped(fixture.search.hostAnswer)), { key: 'owner', fence: () => fence });
    await expect(port.search('quarterly report', null)).resolves.toEqual({ query: 'quarterly report', hits: fixture.search.hostAnswer.hits, indexing: true });
    expect(port.owner).toBe('owner');
    fence = undefined;
    await expect(port.search('quarterly report', null)).rejects.toMatchObject({ code: 'stale' });
  });

  it('drops an answer or refusal that arrives for another owner', async () => {
    let fence: RequestFenceV1 = requestFence(HOST, 1);
    const moved = createDesktopRichPort(client(() => {
      fence = requestFence(HOST, 2);
      return { protocol: 1, fence: HOST, outcome: 'deleted' };
    }), { key: 'owner', fence: () => fence });
    await expect(moved.deleteConversation('sess_synthetic01')).rejects.toMatchObject({ code: 'stale' });
    const echo = createDesktopRichPort(client(() => ({ protocol: 1, fence: { ...HOST, accountGeneration: 4 }, outcome: 'deleted' })), { key: 'owner', fence: () => requestFence(HOST, 1) });
    await expect(echo.deleteConversation('sess_synthetic01')).rejects.toMatchObject({ code: 'stale' });
    const unstamped = createDesktopRichPort(client(() => ({ protocol: 1, fence: fixture.fence, outcome: 'deleted' })), { key: 'owner', fence: () => requestFence(HOST, 1) });
    await expect(unstamped.deleteConversation('sess_synthetic01')).rejects.toMatchObject({ code: 'stale' });
    const rotated = createDesktopRichPort(client(() => ({ protocol: 1, fence: { ...HOST, custodyStamp: OTHER_STAMP }, outcome: 'deleted' })), { key: 'owner', fence: () => requestFence(HOST, 1) });
    await expect(rotated.deleteConversation('sess_synthetic01')).rejects.toMatchObject({ code: 'stale' });
    let rotatedOwner: RequestFenceV1 = requestFence(HOST, 1);
    const movedStamp = createDesktopRichPort(client(() => {
      rotatedOwner = requestFence(hostPart({ ...HOST, custodyStamp: OTHER_STAMP }), 1);
      return { protocol: 1, fence: HOST, outcome: 'deleted' };
    }), { key: 'owner', fence: () => rotatedOwner });
    await expect(movedStamp.deleteConversation('sess_synthetic01')).rejects.toMatchObject({ code: 'stale' });
    const refused = createDesktopRichPort(client(() => Object.assign(new Error('x'), { code: 'turn-busy' })), { key: 'owner', fence: () => requestFence(HOST, 1) });
    await expect(refused.deleteConversation('sess_synthetic01')).rejects.toMatchObject({ code: 'turn-busy' });
    const fenced = createDesktopRichPort(client(() => Object.assign(new Error('x'), { code: 'stale-fence' })), { key: 'owner', fence: () => requestFence(HOST, 1) });
    await expect(fenced.deleteConversation('sess_synthetic01')).rejects.toMatchObject({ code: 'stale' });
  });

  it('refuses replies about another resource under the same owner', async () => {
    const port = createDesktopRichPort(client(() => ({
      protocol: 1, fence: HOST, outcome: 'steered', turn: { turnId: 'other' }, page: { sessionId: 'other' },
    })), { key: 'owner', fence: () => requestFence(HOST, 1) });
    await expect(port.steer('asked', 'correction')).rejects.toMatchObject({ code: 'invalid-answer' });
    await expect(port.history('asked', {})).rejects.toMatchObject({ code: 'invalid-answer' });
    const decisions = createDesktopRichPort(client((command) => command === 'branch'
      ? { protocol: 1, fence: HOST, outcome: 'branched', branch: { parentSessionId: 'other' } }
      : { protocol: 1, fence: HOST, outcome: 'decided', linked: { id: 4 } }), { key: 'owner', fence: () => requestFence(HOST, 1) });
    await expect(decisions.branch('asked', 1)).rejects.toMatchObject({ code: 'invalid-answer' });
    await expect(decisions.decideLinked(9, 'accept')).rejects.toMatchObject({ code: 'invalid-answer' });
  });

  it('takes a file answer only for the file it asked about', async () => {
    const port = createDesktopRichPort(client((command) => (command === 'uploadStep'
      ? { protocol: 1, fence: HOST, file: OTHER, upload: { state: 'uploaded', size: 1 } }
      : { protocol: 1, fence: HOST, file: HANDLE, outcome: 'cancelled' })), { key: 'owner', fence: () => requestFence(HOST, 1) });
    await expect(port.transfer.uploadStep(HANDLE)).rejects.toMatchObject({ code: 'invalid-answer' });
    await expect(port.transfer.cancelUpload(HANDLE)).resolves.toBe('cancelled');
  });

  it('rejects sends naming another existing chat and closes the unexpected reader', async () => {
    const issued = requestFence(HOST, 1);
    const closed: string[] = [];
    for (const outcome of ['streaming', 'answered']) {
      const port = createDesktopRichPort(client(() => ({
        protocol: 1, fence: HOST, outcome, turnId: 'turn-1', sessionId: 'sess_other', streamId: 'reader-1',
      })), { key: 'owner', fence: () => issued, abandonStream: (_at, id) => closed.push(id) });
      await expect(port.send({ clientMessageId: 'msg-1', sessionId: 'sess_asked', message: 'x', model: null, files: [HANDLE] }))
        .rejects.toMatchObject({ code: 'invalid-answer' });
    }
    expect(closed).toEqual(['reader-1']);
  });

  it('closes the reader of a streaming send answer it does not deliver', async () => {
    const closed: [RequestFenceV1, string][] = [];
    let fence: RequestFenceV1 | undefined = requestFence(HOST, 1);
    const issued = fence;
    const port = createDesktopRichPort(client(() => {
      fence = requestFence(HOST, 2);
      return { protocol: 1, fence: HOST, outcome: 'streaming', turnId: 'turn-1', sessionId: 'sess_synthetic01', streamId: 'stream-1' };
    }), { key: 'owner', fence: () => fence, abandonStream: (at, streamId) => void closed.push([at, streamId]) });
    await expect(port.send({ clientMessageId: 'msg-1', sessionId: null, message: 'x', model: null, files: [HANDLE] })).rejects.toMatchObject({ code: 'stale' });
    expect(closed).toEqual([[issued, 'stream-1']]);
    // A refusal names no reader: nothing is closed.
    const refused = createDesktopRichPort(client(() => Object.assign(new Error('x'), { code: 'attachment-changed' })),
      { key: 'owner', fence: () => requestFence(HOST, 1), abandonStream: () => void closed.push([issued, 'never']) });
    await expect(refused.send({ clientMessageId: 'msg-1', sessionId: null, message: 'x', model: null, files: [HANDLE] })).rejects.toMatchObject({ code: 'attachment-changed' });
    expect(closed).toHaveLength(1);
  });

  it('keeps the temporary queue as session ids only, under the location key a sign-out removes', () => {
    const data = new Map<string, string>();
    const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value), removeItem: (key: string) => void data.delete(key) };
    const queue = storageTemporaryQueue(() => storage);
    const location = '["cloud","acc_1","ws_1","prf_1"]';
    queue.write(`${location}:0`, ['sess_a']);
    expect([...data.keys()]).toEqual([`piui.location.v1:cloud.temporary-chats.0:${location}`]);
    expect(queue.read(`${location}:0`)).toEqual(['sess_a']);
    data.set(`piui.location.v1:cloud.temporary-chats.0:${location}`, '{"not":"a list"}');
    expect(queue.read(`${location}:0`)).toEqual([]);
    queue.write(`${location}:0`, []);
    expect(data.size).toBe(0);
  });

  it('keeps the queue in memory for the run when storage cannot be reached', () => {
    const denied = storageTemporaryQueue(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    denied.write('["cloud","acc_1","ws_1","prf_1"]:0', ['sess_a']);
    expect(denied.read('["cloud","acc_1","ws_1","prf_1"]:0')).toEqual(['sess_a']);
    denied.write('["cloud","acc_1","ws_1","prf_1"]:0', []);
    expect(denied.read('["cloud","acc_1","ws_1","prf_1"]:0')).toEqual([]);
    // A store that breaks while it is used switches to memory as well: one authority at a time.
    let broken = false;
    const data = new Map<string, string>();
    const flaky = storageTemporaryQueue(() => ({
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (broken) throw new DOMException('full', 'QuotaExceededError');
        data.set(key, value);
      },
      removeItem: (key: string) => void data.delete(key),
    }));
    flaky.write('loc:0', ['sess_a']);
    broken = true;
    flaky.write('loc:0', ['sess_a', 'sess_b']);
    expect(flaky.read('loc:0')).toEqual(['sess_a', 'sess_b']);
  });

  it('forgets the queues it keeps in memory for exactly the locations the verified cleanup names', () => {
    const denied = () => {
      throw new DOMException('denied', 'SecurityError');
    };
    const one = storageTemporaryQueue(denied);
    const other = storageTemporaryQueue(denied);
    const mine = '["cloud","acc_1","ws_1","prf_1"]';
    const mineToo = '["cloud","acc_1","ws_2","prf_9"]';
    const theirs = '["cloud","acc_2","ws_1","prf_1"]';
    one.write(`${mine}:0`, ['sess_a']);
    one.write(`${mineToo}:3`, ['sess_b']);
    other.write(`${mine}:0`, ['sess_c']);
    other.write(`${theirs}:0`, ['sess_d']);
    // The predicate sees the location part of each key (the agent after the last colon is not part of it).
    const asked: string[] = [];
    forgetTemporaryQueueMemory((location) => {
      asked.push(location);
      return location.startsWith('["cloud","acc_1",');
    });
    expect(asked).toEqual(expect.arrayContaining([mine, mineToo, theirs]));
    expect(one.read(`${mine}:0`)).toEqual([]);
    expect(one.read(`${mineToo}:3`)).toEqual([]);
    expect(other.read(`${mine}:0`)).toEqual([]);
    expect(other.read(`${theirs}:0`), 'another account keeps its queue').toEqual(['sess_d']);
    // Forgotten means gone, not emptied: the next write of this run starts a new queue.
    one.write(`${mine}:0`, ['sess_e']);
    expect(one.read(`${mine}:0`)).toEqual(['sess_e']);
  });
});
