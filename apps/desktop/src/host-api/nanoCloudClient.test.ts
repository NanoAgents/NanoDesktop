import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NANO_CLOUD_COMMANDS_V1, NANO_CLOUD_EVENT_V1 } from '../../../../contracts/nano-cloud-v1';
import type { RequestFenceV1 } from '../../../../contracts/work-location-v1';
import { hostFence, requestFence } from '../shared/location/workLocation';
import { labHost } from './lab/labTestKit';
import type { LabCloudScenario } from './lab/nanoCloudFake';
import type { LabNanoScenario } from './lab/nanoAccountFake';
import {
  NANO_CLOUD_ERROR_COPY,
  NanoCloudOperationError,
  createNanoCloudClient,
  nanoCloudError,
  type NanoCloudStreamEventV1,
} from './nanoCloudClient';
import type { HostInvoke, HostListen } from './transport';

interface Call {
  readonly command: string;
  readonly args: Record<string, unknown> | undefined;
}

/** The typed client on the synthetic Lab host; every host call is recorded. */
function setup(nano: LabNanoScenario = 'signed-in', cloud: LabCloudScenario = 'ready') {
  const host = labHost('demo', { nano, cloud });
  const calls: Call[] = [];
  const invoke: HostInvoke = (command, args) => {
    calls.push({ command, args });
    return host.invoke(command, args);
  };
  const listen: HostListen = (channel, handler) => host.listen(channel, handler);
  return { host, calls, client: createNanoCloudClient(invoke, listen) };
}

async function fenceOf(client: ReturnType<typeof setup>['client'], ownerGeneration = 7): Promise<RequestFenceV1> {
  const context = await client.context();
  if (context === null) throw new Error('The Lab offers no cloud context.');
  return requestFence(hostFence(context.location, context.accountGeneration), ownerGeneration);
}

describe('nano cloud client', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reads the context with the named command and no arguments', async () => {
    const { client, calls } = setup();
    const context = await client.context();
    expect(context).toEqual({
      location: { kind: 'cloud', accountId: 'usr_synthetic01', workspaceId: 'ws_synthetic01', profileId: 'prf_101' },
      accountGeneration: 0,
      families: [{ id: 'conversations', version: 1 }],
    });
    expect(calls).toEqual([{ command: NANO_CLOUD_COMMANDS_V1.context, args: undefined }]);
  });

  it('offers no context while signed out, for a server without the family, an older host or an answer outside the contract', async () => {
    expect(await setup('signed-out').client.context()).toBeNull();
    expect(await setup('signed-in', 'none').client.context()).toBeNull();
    const missing = createNanoCloudClient(() => Promise.reject(new Error('command nano_cloud_context_v1 not found')), () => Promise.resolve(() => undefined));
    expect(await missing.context()).toBeNull();
    const foreign = createNanoCloudClient(<T,>() => Promise.resolve({ protocol: 1, context: { location: { kind: 'cloud' } } } as T), () => Promise.resolve(() => undefined));
    expect(await foreign.context()).toBeNull();
  });

  it('sends the host part of the fence inside `request`; the owner generation never leaves the WebView', async () => {
    const { client, calls } = setup();
    const fence = await fenceOf(client, 41);
    const answer = await client.conversations(fence);
    expect(calls.at(-1)).toEqual({
      command: NANO_CLOUD_COMMANDS_V1.conversations,
      args: { request: { fence: { location: fence.location, accountGeneration: 0 } } },
    });
    expect(JSON.stringify(calls)).not.toContain('ownerGeneration');
    expect(answer.fence).toEqual({ location: fence.location, accountGeneration: 0 });
    expect(answer.conversations.map((item) => item.id)).toEqual(['cs-porto-01', 'cs-meals-02']);
  });

  it('reads a history page with its bounds', async () => {
    const { client, calls } = setup();
    const fence = await fenceOf(client);
    const answer = await client.history(fence, 'cs-meals-02', { offset: 1, limit: 2 });
    expect(calls.at(-1)?.args).toEqual({ request: { fence: { location: fence.location, accountGeneration: 0 }, sessionId: 'cs-meals-02', offset: 1, limit: 2 } });
    expect(answer.page).toMatchObject({ sessionId: 'cs-meals-02', offset: 1, hasOlder: true });
    expect(answer.page.messages.map((message) => message.id)).toEqual([22, 23]);
  });

  it('turns a host refusal into its code and never shows host text', async () => {
    const { client, host } = setup();
    const fence = await fenceOf(client);
    // Sign-out ends the account generation: the old fence is refused before anything is sent.
    await host.invoke('nano_account_sign_out_v1');
    const refusal = await client.conversations(fence).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(NanoCloudOperationError);
    expect((refusal as NanoCloudOperationError).code).toBe('stale-fence');
    expect((refusal as NanoCloudOperationError).message).toBe(NANO_CLOUD_ERROR_COPY['stale-fence']);
  });

  it('refuses an answer outside the contract and a request outside its rules without a host call', async () => {
    const foreign = createNanoCloudClient(<T,>() => Promise.resolve({ protocol: 1, conversations: [] } as T), () => Promise.resolve(() => undefined));
    const fence = requestFence({ location: '["cloud","usr_synthetic01","ws_synthetic01","prf_101"]', accountGeneration: 0 }, 1);
    await expect(foreign.conversations(fence)).rejects.toMatchObject({ code: 'invalid-answer' });

    const { client, calls } = setup();
    const before = calls.length;
    await expect(client.turnEvents(fence, 'not-a-turn', 0)).rejects.toMatchObject({ code: 'invalid' });
    await expect(client.send(fence, { clientMessageId: 'id with spaces', sessionId: null, message: 'Hello', model: null })).rejects.toMatchObject({ code: 'invalid' });
    expect(calls.length).toBe(before);
  });

  it('decodes stream frames of the host', async () => {
    const { client } = setup();
    const fence = await fenceOf(client);
    const frames: NanoCloudStreamEventV1[] = [];
    const stop = await client.subscribe((event) => frames.push(event));
    const sent = await client.send(fence, { clientMessageId: 'msg-1', sessionId: 'cs-porto-01', message: 'Synthetic question', model: null });
    expect(sent.outcome).toBe('streaming');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(frames.length).toBeGreaterThan(3);
    expect(frames.every((frame) => frame.fence.location === fence.location && frame.fence.accountGeneration === 0)).toBe(true);
    expect(frames.at(-1)?.frame).toEqual({ type: 'end', end: { reason: 'complete' }, cursor: expect.any(Number) });
    stop();
  });

  it('drops a payload on the stream channel that is outside the contract', async () => {
    let raw: ((payload: unknown) => void) | undefined;
    const listen: HostListen = <T,>(channel: string, handler: (payload: T) => void) => {
      expect(channel).toBe(NANO_CLOUD_EVENT_V1);
      raw = handler as (payload: unknown) => void;
      return Promise.resolve(() => undefined);
    };
    const client = createNanoCloudClient(() => Promise.reject(new Error('unused')), listen);
    const frames: NanoCloudStreamEventV1[] = [];
    await client.subscribe((event) => frames.push(event));
    const fence = { location: '["cloud","usr_synthetic01","ws_synthetic01","prf_101"]', accountGeneration: 0 };
    const valid = { protocol: 1, fence, streamId: 'str_1', turnId: '0'.repeat(31) + '1', frame: { type: 'end', end: { reason: 'closed' }, cursor: 0 } };
    raw?.({ ...valid, token: 'secret' });
    raw?.({ ...valid, frame: { type: 'event', event: { seq: 0, name: 'complete' } } });
    raw?.('not an event');
    expect(frames).toEqual([]);
    raw?.(valid);
    expect(frames).toEqual([valid]);
  });

  it('reads a rejected invoke as a typed error', () => {
    expect(nanoCloudError({ code: 'offline' }).code).toBe('offline');
    expect(nanoCloudError('{"code":"rate-limited"}').code).toBe('rate-limited');
    expect(nanoCloudError({ code: 'secret-host-code', message: 'token=abc' }).code).toBe('unknown');
    expect(nanoCloudError(new Error('boom')).message).toBe(NANO_CLOUD_ERROR_COPY.unknown);
    expect(NANO_CLOUD_EVENT_V1).toBe('piui://nano-cloud-v1');
  });
});
