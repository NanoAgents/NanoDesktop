import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NANO_CLOUD_COMMANDS_V1 } from '../../../../contracts/nano-cloud-v1';
import { NANO_CLOUD_COMMANDS_V2 } from '../../../../contracts/nano-cloud-v2';
import type { RequestFenceV1 } from '../../../../contracts/work-location-v1';
import { LOCAL_LOCATION, hostFence, hostPart, requestFence } from '../shared/location/workLocation';
import { labHost } from './lab/labTestKit';
import { currentLabNanoCloud } from './lab/nanoCloudFake';
import { NANO_CLOUD_ERROR_COPY, createNanoCloudClient } from './nanoCloudClient';
import { createNanoCloudShellClient, createNanoCloudStreamClient, nanoCloudStreamError, type NanoCloudReadStreamAnswerV2 } from './nanoCloudStreamClient';
import type { HostInvoke } from './transport';

/** The v2 client on the synthetic Lab host; every host call is recorded. */
function setup() {
  const host = labHost('demo', { nano: 'signed-in', cloud: 'ready' });
  const server = currentLabNanoCloud!;
  const calls: string[] = [];
  const invoke: HostInvoke = (command, args) => {
    calls.push(command);
    return host.invoke(command, args);
  };
  return { host, server, calls, client: createNanoCloudShellClient(invoke), raw: (command: string, request: unknown) => host.invoke(command, { request }) };
}

async function fenceOf(client: ReturnType<typeof setup>['client'], ownerGeneration = 4): Promise<RequestFenceV1> {
  const context = await client.context();
  if (context === null) throw new Error('The Lab offers no cloud context.');
  return requestFence(hostFence(context.location, context.accountGeneration, context.custodyStamp), ownerGeneration);
}

const SEND = { clientMessageId: 'v2-client-test', sessionId: 'cs-porto-01', message: 'Synthetic question', model: null } as const;

/** Reads until the end frame; the seqs of the events and the end. */
async function readToEnd(client: ReturnType<typeof setup>['client'], fence: RequestFenceV1, streamId: string): Promise<{ seqs: number[]; end: string }> {
  const seqs: number[] = [];
  for (;;) {
    const answer = await client.readStream(fence, streamId);
    if (answer.outcome !== 'frame') throw new Error(`unexpected ${answer.outcome}`);
    if (answer.frame.type === 'end') return { seqs, end: answer.frame.end.reason };
    seqs.push(answer.frame.event.seq);
  }
}

const flush = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

describe('nano cloud stream client (v2)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('streams a reply only as answers of reads, in order, and the reader is gone after its end', async () => {
    const { client, server, calls } = setup();
    const fence = await fenceOf(client);
    const sent = await client.send(fence, SEND);
    expect(sent).toMatchObject({ protocol: 2, fence: hostPart(fence), outcome: 'streaming' });
    if (sent.outcome !== 'streaming') throw new Error('not streaming');
    expect(server.openStreams()).toBe(1);
    const reading = readToEnd(client, fence, sent.streamId);
    await vi.advanceTimersByTimeAsync(2_000);
    const { seqs, end } = await reading;
    expect(seqs).toEqual(seqs.map((_, index) => index + 1));
    expect(seqs.length).toBeGreaterThan(3);
    expect(end).toBe('complete');
    expect(server.openStreams()).toBe(0);
    expect(await client.readStream(fence, sent.streamId)).toMatchObject({ outcome: 'not-open', streamId: sent.streamId });
    expect(calls.filter((call) => call === NANO_CLOUD_COMMANDS_V2.send)).toHaveLength(1);
    expect(calls).not.toContain(NANO_CLOUD_COMMANDS_V1.send);
  });

  it('refuses a second outstanding read with read-pending; the first still answers', async () => {
    const { client } = setup();
    const fence = await fenceOf(client);
    const sent = await client.send(fence, SEND);
    if (sent.outcome !== 'streaming') throw new Error('not streaming');
    const first = client.readStream(fence, sent.streamId);
    const second = client.readStream(fence, sent.streamId).catch((error: unknown) => error);
    await flush();
    expect(await second).toMatchObject({ code: 'read-pending', message: NANO_CLOUD_ERROR_COPY['read-pending'] });
    await vi.advanceTimersByTimeAsync(500);
    expect(await first).toMatchObject({ outcome: 'frame', frame: { type: 'event', event: { seq: 1 } } });
  });

  it('a close drops the reader and answers its outstanding read with the closed end; the turn keeps running', async () => {
    const { client, server, calls } = setup();
    const fence = await fenceOf(client);
    const sent = await client.send(fence, { ...SEND, message: 'Synthetic long question' });
    if (sent.outcome !== 'streaming') throw new Error('not streaming');
    const outstanding = client.readStream(fence, sent.streamId);
    await flush();
    expect(await client.closeStream(fence, sent.streamId)).toEqual({ protocol: 2, fence: hostPart(fence), closed: true });
    expect(await outstanding).toMatchObject({ outcome: 'frame', frame: { type: 'end', end: { reason: 'closed' }, cursor: 0 } });
    expect(server.openStreams()).toBe(0);
    expect(await client.closeStream(fence, sent.streamId)).toMatchObject({ closed: false });
    expect(calls).not.toContain(NANO_CLOUD_COMMANDS_V1.stop);
    // The turn continues: an explicit reconnect follows it from the cursor.
    await vi.advanceTimersByTimeAsync(1_000);
    const again = await client.turnEvents(fence, sent.turnId, 0);
    expect(again).toMatchObject({ protocol: 2, outcome: 'streaming', turnId: sent.turnId });
  });

  it('a custody change answers an outstanding read revoked and drops an idle reader without a frame', async () => {
    const { client, host, server } = setup();
    const fence = await fenceOf(client);
    const reading = await client.send(fence, { ...SEND, message: 'Synthetic long question' });
    const idle = await client.send(fence, { clientMessageId: 'v2-idle', sessionId: 'cs-meals-02', message: 'Synthetic long question', model: null });
    if (reading.outcome !== 'streaming' || idle.outcome !== 'streaming') throw new Error('not streaming');
    const outstanding = client.readStream(fence, reading.streamId);
    await flush();
    expect(server.openStreams()).toBe(2);
    await host.invoke('nano_account_select_workspace_v1', { request: { workspaceId: 'ws_synthetic02' } });
    await flush();
    expect(await outstanding).toMatchObject({ outcome: 'frame', frame: { type: 'end', end: { reason: 'revoked' } } });
    expect(server.openStreams()).toBe(0);
    await expect(client.readStream(fence, idle.streamId)).rejects.toMatchObject({ code: 'stale-fence' });
    // Back in the first workspace the custody is a new one (new custodyStamp): the old fence stays stale and the idle reader did not come back.
    await host.invoke('nano_account_select_workspace_v1', { request: { workspaceId: 'ws_synthetic01' } });
    await flush();
    const current = await fenceOf(client);
    expect(current.custodyStamp).not.toBe(fence.custodyStamp);
    await expect(client.readStream(fence, idle.streamId)).rejects.toMatchObject({ code: 'stale-fence' });
    expect(await client.readStream(current, idle.streamId)).toMatchObject({ outcome: 'not-open' });
  });

  it('decodes requests as the host does: required members that may be null, unknown fields and blank ids are invalid', async () => {
    const { client, raw } = setup();
    const fence = hostPart(await fenceOf(client));
    const send = { fence, clientMessageId: 'v2-rules', sessionId: null, message: 'Synthetic', model: null };
    await expect(raw(NANO_CLOUD_COMMANDS_V2.send, { ...send, fence: { location: fence.location } })).rejects.toEqual({ code: 'invalid' });
    const noSession = { fence, clientMessageId: 'v2-rules', message: 'Synthetic', model: null };
    await expect(raw(NANO_CLOUD_COMMANDS_V2.send, noSession)).rejects.toEqual({ code: 'invalid' });
    const noModel = { fence, clientMessageId: 'v2-rules', sessionId: null, message: 'Synthetic' };
    await expect(raw(NANO_CLOUD_COMMANDS_V2.send, noModel)).rejects.toEqual({ code: 'invalid' });
    await expect(raw(NANO_CLOUD_COMMANDS_V1.send, noModel), 'v1 keeps the same rules').rejects.toEqual({ code: 'invalid' });
    await expect(raw(NANO_CLOUD_COMMANDS_V2.send, { ...send, extra: true })).rejects.toEqual({ code: 'invalid' });
    await expect(raw(NANO_CLOUD_COMMANDS_V2.readStream, { fence: { location: fence.location }, streamId: 'str_lab_1' })).rejects.toEqual({ code: 'invalid' });
    // A blank stream id is refused before the fence is looked at.
    await expect(raw(NANO_CLOUD_COMMANDS_V2.readStream, { fence: { location: 'cloud:other', accountGeneration: 9 }, streamId: '  ' })).rejects.toEqual({ code: 'invalid' });
    await expect(raw(NANO_CLOUD_COMMANDS_V2.readStream, { fence: { location: 'cloud:other', accountGeneration: 9 }, streamId: 'str_lab_1' })).rejects.toEqual({ code: 'stale-fence' });
    await expect(raw(NANO_CLOUD_COMMANDS_V2.readStream, { fence: { location: fence.location, accountGeneration: fence.accountGeneration }, streamId: 'str_lab_1' })).rejects.toEqual({ code: 'stale-fence' });
    await expect(raw(NANO_CLOUD_COMMANDS_V2.closeStream, { fence, streamId: '' })).rejects.toEqual({ code: 'invalid' });
    // Null where null is allowed is a valid send.
    expect(await raw(NANO_CLOUD_COMMANDS_V2.send, send)).toMatchObject({ protocol: 2, outcome: 'streaming' });
    expect(await raw(NANO_CLOUD_COMMANDS_V1.conversations, { fence: { ...fence } })).toMatchObject({ protocol: 1 });
    await expect(raw(NANO_CLOUD_COMMANDS_V1.conversations, { fence: { location: fence.location } })).rejects.toEqual({ code: 'invalid' });
  });

  it('never crosses v1 and v2 streams', async () => {
    const { host, client } = setup();
    const fence = await fenceOf(client);
    const v1 = createNanoCloudClient((command, args) => host.invoke(command, args), (channel, handler) => host.listen(channel, handler));
    const old = await v1.send(fence, SEND);
    if (old.outcome !== 'streaming') throw new Error('not streaming');
    expect(await client.readStream(fence, old.streamId)).toMatchObject({ outcome: 'not-open' });
    expect(await client.closeStream(fence, old.streamId)).toMatchObject({ closed: false });
    const fresh = await client.send(fence, { ...SEND, clientMessageId: 'v2-fresh', sessionId: 'cs-meals-02' });
    if (fresh.outcome !== 'streaming') throw new Error('not streaming');
    expect(await v1.closeStream(fence, fresh.streamId)).toMatchObject({ protocol: 1, closed: false });
  });

  it('refuses a request it would not send locally, an answer outside the contract and a refusal it does not know', async () => {
    const invoke = vi.fn(async () => ({ protocol: 1, fence: { location: 'x', accountGeneration: 1 }, closed: true }));
    const client = createNanoCloudStreamClient(invoke as unknown as HostInvoke);
    const fence = requestFence(hostFence({ kind: 'cloud', accountId: 'usr_a', workspaceId: 'ws_a', profileId: 'prf_1' }, 1, 'AAAAAAAAAAAAAAAAAAAAAA'), 1);
    await expect(client.readStream(fence, ' ')).rejects.toMatchObject({ code: 'invalid' });
    await expect(client.readStream(requestFence(hostFence(LOCAL_LOCATION, null), 1), 'str_1')).rejects.toMatchObject({ code: 'invalid' });
    expect(invoke).not.toHaveBeenCalled();
    await expect(client.closeStream(fence, 'str_1'), 'a v1 answer is not a v2 answer').rejects.toMatchObject({ code: 'invalid-answer' });
    expect(nanoCloudStreamError({ code: 'read-pending' }).code).toBe('read-pending');
    expect(nanoCloudStreamError(JSON.stringify({ code: 'stale-fence' })).code).toBe('stale-fence');
    expect(nanoCloudStreamError({ code: 'secret-host-code', message: 'token=abc' }).code).toBe('unknown');
    expect(nanoCloudStreamError('invalid args `request` for command').code).toBe('unknown');
  });

  it('the answers it hands out are frozen v2 answers', async () => {
    const { client } = setup();
    const fence = await fenceOf(client);
    const sent = await client.send(fence, SEND);
    if (sent.outcome !== 'streaming') throw new Error('not streaming');
    const reading = client.readStream(fence, sent.streamId);
    await vi.advanceTimersByTimeAsync(500);
    const answer: NanoCloudReadStreamAnswerV2 = await reading;
    expect(Object.isFrozen(answer)).toBe(true);
    expect(answer.protocol).toBe(2);
  });
});
