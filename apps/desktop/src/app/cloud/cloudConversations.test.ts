import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import type { CloudLocationContextV1 } from '../../../../../contracts/work-location-v1';
import { workLocationKeyV1 } from '../../../../../contracts/work-location-v1';
import { labHost } from '../../host-api/lab/labTestKit';
import { LAB_CLOUD_APPROVAL_TRIGGER, LAB_CLOUD_REPLY, currentLabNanoCloud, type LabCloudScenario } from '../../host-api/lab/nanoCloudFake';
import { NanoCloudOperationError, type NanoCloudConversationV1 } from '../../host-api/nanoCloudClient';
import { createNanoCloudShellClient, type NanoCloudReadStreamAnswerV2, type NanoCloudShellClient } from '../../host-api/nanoCloudStreamClient';
import { hostFence, hostPart } from '../../shared/location/workLocation';
import CloudComposer from './CloudComposer.svelte';
import { CloudConversations, NEW_CONVERSATION } from './cloudConversations.svelte';
import { cloudWorkStatus } from './cloudWorkStatus';
import type { CloudCopy } from './cloudPresentation';

const COPY: CloudCopy = { attachmentUnavailable: 'Unavailable', working: 'Working…', failed: 'Failed', stopped: 'Stopped' };
const SEND = 'nano_cloud_send_v2';
const STOP = 'nano_cloud_stop_v1';
const CLOSE = 'nano_cloud_close_stream_v2';
const READ = 'nano_cloud_read_stream_v2';
const HISTORY = 'nano_cloud_history_v1';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, String(value)),
  };
}

const flush = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};
const count = (calls: readonly string[], command: string): number => calls.filter((call) => call === command).length;
const blocks = (store: CloudConversations, sessionId: string) => store.snapshot(sessionId, COPY)?.blocks ?? [];

/** The cloud owner on the synthetic Lab server, bound to a fresh context and shown. */
async function lab(scenario: LabCloudScenario = 'ready') {
  const host = labHost('demo', { nano: 'signed-in', cloud: scenario });
  const server = currentLabNanoCloud!;
  const client = createNanoCloudShellClient((command, args) => host.invoke(command, args));
  const onStale = vi.fn();
  const store = new CloudConversations(client, { onStale });
  expect(await store.start()).toBe(true);
  const context = (await client.context())!;
  store.bind(context);
  store.setShown(true);
  await flush();
  return { host, server, client, store, context, onStale };
}

describe('cloud conversations on the synthetic server', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', memoryStorage());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('shows the owner list and history after a fresh context, and sends nothing', async () => {
    const { store, server } = await lab();
    expect(store.conversations.map((item) => item.id)).toEqual(['cs-porto-01', 'cs-meals-02']);
    store.open({ name: 'conversation', sessionId: 'cs-porto-01' });
    await flush();
    expect(blocks(store, 'cs-porto-01').map((block) => block.kind)).toEqual(['user', 'assistant', 'tool']);
    expect(store.snapshot('cs-porto-01', COPY)?.connection).toBe('connected');
    expect(count(server.calls, SEND)).toBe(0);
    expect(count(server.calls, 'nano_cloud_turns_v1')).toBe(1);
  });

  it('sends once, streams the reply, settles into the history and clears the draft only after acceptance', async () => {
    const { store, server } = await lab();
    store.open({ name: 'conversation', sessionId: 'cs-meals-02' });
    await flush();
    const message = 'Synthetic: add a dessert';
    store.setDraft('cs-meals-02', message);
    const sending = store.send('cs-meals-02', message);
    expect(store.status('cs-meals-02')?.phase).toBe('sending');
    expect(store.draft('cs-meals-02')).toBe(message);
    // A second Enter before the answer sends nothing.
    await store.send('cs-meals-02', message);
    await sending;
    expect(store.status('cs-meals-02')?.phase).toBe('streaming');
    expect(store.draft('cs-meals-02')).toBe('');

    await vi.advanceTimersByTimeAsync(400);
    const live = blocks(store, 'cs-meals-02');
    expect(live.filter((block) => block.kind === 'user' && block.text === message)).toHaveLength(1);
    expect(live.at(-1)?.status).toBe('streaming');

    await vi.advanceTimersByTimeAsync(2_000);
    expect(store.status('cs-meals-02')).toBeUndefined();
    const settled = blocks(store, 'cs-meals-02');
    expect(settled.filter((block) => block.kind === 'user' && block.text === message)).toHaveLength(1);
    expect(settled.at(-1)).toMatchObject({ kind: 'assistant', text: LAB_CLOUD_REPLY, status: 'complete' });
    expect(count(server.calls, SEND)).toBe(1);
  });

  it('binds the Stop control to its displayed turn without promising that this computer can shut down', async () => {
    const { store, server } = await lab();
    const id = 'cs-meals-02';
    store.open({ name: 'conversation', sessionId: id });
    await flush();
    await store.send(id, 'First');
    const old = store.stopAction(id);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(store.status(id)).toBeUndefined();
    await store.send(id, 'Synthetic long question');
    expect(cloudWorkStatus(store.status(id))).toEqual({ host: 'managed', state: 'running', dependency: 'unknown' });
    old();
    await flush();
    expect(count(server.calls, STOP)).toBe(0);
    const current = store.stopAction(id);
    server.hold(STOP);
    current();
    current();
    await flush();
    expect(count(server.calls, STOP)).toBe(1);
    expect(cloudWorkStatus(store.status(id)).state).toBe('stopping');
    server.release(STOP);
    await flush();
    expect(count(server.calls, STOP)).toBe(1);
  });

  it('starts a new conversation and opens it once the server names it', async () => {
    const { store } = await lab();
    await store.send(NEW_CONVERSATION, 'Synthetic: name three rivers');
    expect(store.route).toEqual({ name: 'conversation', sessionId: expect.stringMatching(/^cs-lab-/) });
    const sessionId = (store.route as { sessionId: string }).sessionId;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(store.conversations[0]?.id).toBe(sessionId);
    const shown = blocks(store, sessionId);
    expect(shown.map((block) => block.kind)).toEqual(['user', 'assistant']);
    expect(shown[0]?.text).toBe('Synthetic: name three rivers');
  });

  it('showing this computer keeps following the reply: its reader stays open and is read to its end; nothing is sent, stopped, closed or reconnected', async () => {
    const { store, server, client } = await lab();
    store.open({ name: 'conversation', sessionId: 'cs-porto-01' });
    await flush();
    await store.send('cs-porto-01', 'Synthetic long question');
    await vi.advanceTimersByTimeAsync(1_300);
    const followed = blocks(store, 'cs-porto-01').at(-1)?.text ?? '';
    expect(followed).toContain('Synthetic part 1.');
    const turnEvents = vi.spyOn(client, 'turnEvents');

    store.setShown(false);
    await flush();
    expect(server.openStreams(), 'the reader stays open').toBe(1);
    expect(count(server.calls, CLOSE)).toBe(0);
    // The reply keeps being read while another location is shown.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(store.status('cs-porto-01')).toMatchObject({ phase: 'streaming', detached: undefined, mayRun: true });
    expect((blocks(store, 'cs-porto-01').at(-1)?.text ?? '').length).toBeGreaterThan(followed.length);
    // It ends while this computer is still shown, and settles into the history.
    await vi.advanceTimersByTimeAsync(8_000);
    expect(store.status('cs-porto-01')).toBeUndefined();
    expect(server.openStreams()).toBe(0);

    store.setShown(true);
    await flush();
    expect(store.snapshot('cs-porto-01', COPY)?.connection).toBe('connected');
    expect(blocks(store, 'cs-porto-01').at(-1)?.text).toContain('Synthetic part 16.');
    expect(count(server.calls, SEND)).toBe(1);
    expect(count(server.calls, STOP)).toBe(0);
    expect(count(server.calls, CLOSE)).toBe(0);
    expect(turnEvents, 'nothing to reconnect').not.toHaveBeenCalled();
  });

  it('a reconnect to a turn the server forgot re-reads the history, says so and resends nothing', async () => {
    const { store: before, server, client, context } = await lab('lost');
    before.open({ name: 'conversation', sessionId: 'cs-porto-01' });
    await flush();
    await before.send('cs-porto-01', 'Synthetic long question');
    await vi.advanceTimersByTimeAsync(900);
    // A reload: the next window finds the running turn and follows it only when asked.
    before.dispose();
    const store = new CloudConversations(client, { onStale: vi.fn() });
    expect(await store.start()).toBe(true);
    store.bind(context);
    store.setShown(true);
    await flush();
    expect(store.status('cs-porto-01')).toMatchObject({ phase: 'detached', detached: 'found', mayRun: true });
    const reads = count(server.calls, HISTORY);
    await store.reconnect('cs-porto-01');
    await flush();
    expect(store.notice('cs-porto-01')).toEqual({ kind: 'lost' });
    expect(store.status('cs-porto-01')).toBeUndefined();
    expect(count(server.calls, HISTORY)).toBe(reads + 1);
    expect(blocks(store, 'cs-porto-01').at(-1)).toMatchObject({ kind: 'user', text: 'Synthetic long question' });
    expect(count(server.calls, SEND)).toBe(1);
  });

  it('a busy conversation does not take the message, and the draft stays', async () => {
    const { store } = await lab('busy');
    store.open({ name: 'conversation', sessionId: 'cs-meals-02' });
    await flush();
    store.setDraft('cs-meals-02', 'Synthetic: one more');
    await store.send('cs-meals-02', 'Synthetic: one more');
    expect(store.notice('cs-meals-02')).toEqual({ kind: 'busy' });
    expect(store.status('cs-meals-02')).toBeUndefined();
    expect(store.draft('cs-meals-02')).toBe('Synthetic: one more');
  });

  it('never resends a send of unknown outcome; Send again repeats it with the same client message id', async () => {
    const { store, client } = await lab('interrupted');
    const send = vi.spyOn(client, 'send');
    const message = 'Synthetic: plan a picnic';
    store.setDraft(NEW_CONVERSATION, message);
    await store.send(NEW_CONVERSATION, message);
    expect(store.notice(NEW_CONVERSATION)).toEqual({ kind: 'unconfirmed' });
    expect(store.draft(NEW_CONVERSATION)).toBe(message);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(send).toHaveBeenCalledTimes(1);

    await store.retry(NEW_CONVERSATION);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]?.[1].clientMessageId).toBe(send.mock.calls[0]?.[1].clientMessageId);
    // The server knows the send: its turn is streamed again and the conversation opens.
    expect(store.route).toEqual({ name: 'conversation', sessionId: expect.stringMatching(/^cs-lab-/) });
    expect(store.draft(NEW_CONVERSATION)).toBe('');
    await vi.advanceTimersByTimeAsync(2_000);
    const sessionId = (store.route as { sessionId: string }).sessionId;
    expect(blocks(store, sessionId).filter((block) => block.kind === 'user')).toHaveLength(1);
  });

  it('a send answer this window cannot read after the server took the message is never sent again as a new message', async () => {
    const host = labHost('demo', { nano: 'signed-in', cloud: 'ready' });
    let garble = true;
    // The host answers, but the answer reaching this window is outside the contract (the client refuses it as
    // `invalid-answer`). The synthetic server has taken the send and runs its turn.
    const client = createNanoCloudShellClient(async <T,>(command: string, args?: Record<string, unknown>): Promise<T> => {
      const answer = await host.invoke<T>(command, args);
      return command === 'nano_cloud_send_v2' && garble ? ({ ...(answer as object), outcome: 'garbled' } as T) : answer;
    });
    const store = new CloudConversations(client, { onStale: vi.fn() });
    await store.start();
    store.bind((await client.context())!);
    store.setShown(true);
    await flush();
    const send = vi.spyOn(client, 'send');
    const message = 'Synthetic: name three rivers';
    store.setDraft(NEW_CONVERSATION, message);
    await store.send(NEW_CONVERSATION, message);
    // Soft: each consequence is reported, up to the duplicate turn a new id would start.
    expect.soft(store.notice(NEW_CONVERSATION)).toEqual({ kind: 'unconfirmed' });
    expect.soft(store.draft(NEW_CONVERSATION)).toBe(message);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(send, 'nothing is resent by itself').toHaveBeenCalledTimes(1);

    // The person sends the same text again: the same client message id, so the server streams the same turn.
    garble = false;
    await store.send(NEW_CONVERSATION, message);
    expect.soft(send.mock.calls[1]?.[1].clientMessageId).toBe(send.mock.calls[0]?.[1].clientMessageId);
    await vi.advanceTimersByTimeAsync(2_000);
    store.refreshList();
    await flush();
    const started = store.conversations.filter((item) => item.id.startsWith('cs-lab-'));
    expect(started, 'one conversation, one runtime turn').toHaveLength(1);
    expect(blocks(store, started[0]!.id).filter((block) => block.kind === 'user' && block.text === message)).toHaveLength(1);
    expect(store.draft(NEW_CONVERSATION)).toBe('');
  });

  it('a history that shows the message does not settle a send of unknown outcome; only Send again does, with the same id', async () => {
    const { store, client, server } = await lab('interrupted');
    store.open({ name: 'conversation', sessionId: 'cs-meals-02' });
    await flush();
    const send = vi.spyOn(client, 'send');
    const message = 'Synthetic: and a starter';
    store.setDraft('cs-meals-02', message);
    await store.send('cs-meals-02', message);
    await flush();
    // The server took it and its history shows it, but the history names no client message id: it proves nothing.
    expect(blocks(store, 'cs-meals-02').filter((block) => block.kind === 'user' && block.text === message)).toHaveLength(1);
    expect(store.notice('cs-meals-02')).toEqual({ kind: 'unconfirmed' });
    expect(store.status('cs-meals-02')?.phase).toBe('unconfirmed');
    expect(store.draft('cs-meals-02')).toBe(message);
    await store.check('cs-meals-02');
    expect(store.notice('cs-meals-02'), 'Check reads and settles nothing').toEqual({ kind: 'unconfirmed' });
    expect(send).toHaveBeenCalledTimes(1);

    await store.retry('cs-meals-02');
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]?.[1].clientMessageId).toBe(send.mock.calls[0]?.[1].clientMessageId);
    expect(store.notice('cs-meals-02')).toBeUndefined();
    expect(store.draft('cs-meals-02')).toBe('');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(blocks(store, 'cs-meals-02').filter((block) => block.kind === 'user' && block.text === message), 'one message, no second turn').toHaveLength(1);
    expect(count(server.calls, SEND)).toBe(2);
  });

  it('answers an approval once, and the reply continues', async () => {
    const { store, server } = await lab();
    store.open({ name: 'conversation', sessionId: 'cs-porto-01' });
    await flush();
    await store.send('cs-porto-01', `Synthetic: this ${LAB_CLOUD_APPROVAL_TRIGGER}`);
    await vi.advanceTimersByTimeAsync(400);
    const [approval] = store.snapshot('cs-porto-01', COPY)?.approvals ?? [];
    expect(approval).toMatchObject({ title: 'echo synthetic', kind: 'command', decisions: ['deny', 'approve-once'], sessionId: 'cs-porto-01' });
    expect(store.activity('cs-porto-01')).toBe('waiting');
    await store.respond('cs-porto-01', approval!.id, 'once');
    expect(store.snapshot('cs-porto-01', COPY)?.approvals).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(blocks(store, 'cs-porto-01').at(-1)).toMatchObject({ kind: 'assistant', text: LAB_CLOUD_REPLY });
    expect(count(server.calls, 'nano_cloud_approval_v1')).toBe(1);
  });

  it('stops a reply only when asked, once', async () => {
    const { store, server } = await lab();
    store.open({ name: 'conversation', sessionId: 'cs-porto-01' });
    await flush();
    await store.send('cs-porto-01', 'Synthetic long question');
    await vi.advanceTimersByTimeAsync(900);
    await store.stop('cs-porto-01');
    await vi.advanceTimersByTimeAsync(500);
    expect(count(server.calls, STOP)).toBe(1);
    expect(store.status('cs-porto-01')).toBeUndefined();
    expect(blocks(store, 'cs-porto-01').at(-1)).toMatchObject({ kind: 'assistant', text: expect.stringContaining('Synthetic part 1.') });
  });

  it('keeps each history with its own conversation when answers arrive late', async () => {
    const { store, server } = await lab();
    server.hold(HISTORY);
    store.open({ name: 'conversation', sessionId: 'cs-porto-01' });
    store.open({ name: 'conversation', sessionId: 'cs-meals-02' });
    await flush();
    server.release(HISTORY);
    await flush();
    expect(blocks(store, 'cs-meals-02').map((block) => block.text)).toEqual([
      'Synthetic request: plan five dinners.',
      'Synthetic plan: soup, pasta, curry, salad and tacos.',
      'Synthetic follow-up: make Friday vegetarian.',
      'Synthetic update: Friday is now vegetable tacos.',
    ]);
    expect(blocks(store, 'cs-porto-01')[0]?.text).toBe('Synthetic question: what should I see in Porto in two days?');
  });

  it('a refused stale fence asks for a fresh context and is never retried', async () => {
    const { store, host, server, onStale } = await lab();
    await host.invoke('nano_account_sign_out_v1');
    const before = count(server.calls, 'nano_cloud_conversations_v1');
    store.refreshList();
    await flush();
    expect(onStale).toHaveBeenCalledTimes(1);
    expect(store.listError).toBe('stale-fence');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(count(server.calls, 'nano_cloud_conversations_v1')).toBe(before + 1);
  });

  it('restores drafts only for a fresh context of exactly their owner, and the sign-out teardown writes and deletes nothing', async () => {
    const { store, client, context, host } = await lab();
    const key = `piui.location.v1:cloud.drafts:${workLocationKeyV1(context.location)}`;
    store.setDraft(NEW_CONVERSATION, 'Synthetic draft');
    await vi.advanceTimersByTimeAsync(500);
    expect(JSON.parse(localStorage.getItem(key) ?? 'null')).toEqual({ [NEW_CONVERSATION]: 'Synthetic draft' });

    // A reload: nothing is shown before the host reported this owner again.
    const next = new CloudConversations(client, { onStale: vi.fn() });
    await next.start();
    expect(next.draft(NEW_CONVERSATION)).toBe('');
    next.setDraft(NEW_CONVERSATION, 'Written before the context');
    expect(next.draft(NEW_CONVERSATION), 'a write without a context is refused').toBe('');
    next.bind(context);
    expect(next.draft(NEW_CONVERSATION)).toBe('Synthetic draft');

    // Another workspace is another owner.
    await host.invoke('nano_account_select_workspace_v1', { request: { workspaceId: 'ws_synthetic02' } });
    const other = (await client.context())!;
    next.bind(other);
    expect(next.draft(NEW_CONVERSATION)).toBe('');
    next.bind(context);
    expect(next.draft(NEW_CONVERSATION)).toBe('Synthetic draft');

    // Sign-out teardown: a pending write is never made, and the stored drafts are left to the account cleanup.
    next.setDraft(NEW_CONVERSATION, 'Late text');
    next.forgetAll();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(JSON.parse(localStorage.getItem(key) ?? 'null')).toEqual({ [NEW_CONVERSATION]: 'Synthetic draft' });
    expect(next.draft(NEW_CONVERSATION)).toBe('');
  });

  it('reads a reply only as fast as it asks: while a read is held nothing is shown or asked, and the reply continues in order', async () => {
    const { store, server } = await lab();
    store.open({ name: 'conversation', sessionId: 'cs-porto-01' });
    await flush();
    await store.send('cs-porto-01', 'Synthetic long question');
    await vi.advanceTimersByTimeAsync(900);
    expect(blocks(store, 'cs-porto-01').at(-1)?.text).toContain('Synthetic part 1.');
    server.hold(READ);
    // The read already outstanding answers the next part; the read asked after it waits at the host
    // while the synthetic runtime keeps writing.
    await vi.advanceTimersByTimeAsync(400);
    const shown = blocks(store, 'cs-porto-01').at(-1)?.text;
    const asked = count(server.calls, READ);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(count(server.calls, READ), 'no second read while one is outstanding').toBe(asked);
    expect(blocks(store, 'cs-porto-01').at(-1)?.text, 'nothing arrives unasked').toBe(shown);
    server.release(READ);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(store.status('cs-porto-01')).toBeUndefined();
    const text = blocks(store, 'cs-porto-01').at(-1)?.text ?? '';
    expect(text).toContain('Synthetic part 16.');
    expect(text.indexOf('Synthetic part 2.')).toBeLessThan(text.indexOf('Synthetic part 9.'));
    expect(server.openStreams()).toBe(0);
    expect(count(server.calls, SEND)).toBe(1);
  });

  it('a workspace switch while a reply streams ends the outstanding read revoked; nothing is stopped, resent or read after it', async () => {
    const { store, server, host } = await lab();
    store.open({ name: 'conversation', sessionId: 'cs-porto-01' });
    await flush();
    await store.send('cs-porto-01', 'Synthetic long question');
    await vi.advanceTimersByTimeAsync(900);
    expect(server.openStreams()).toBe(1);
    await host.invoke('nano_account_select_workspace_v1', { request: { workspaceId: 'ws_synthetic02' } });
    await flush();
    expect(server.openStreams()).toBe(0);
    expect(store.status('cs-porto-01')).toMatchObject({ phase: 'detached', detached: 'connection' });
    const reads = count(server.calls, READ);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(count(server.calls, READ)).toBe(reads);
    expect(count(server.calls, SEND)).toBe(1);
    expect(count(server.calls, STOP)).toBe(0);
    expect(count(server.calls, CLOSE), 'the host dropped the reader itself').toBe(0);
  });

  it('a device revoked halfway through a reply ends the read revoked and no cloud location is offered; nothing is resent or stopped', async () => {
    const { store, server, client } = await lab('revoked');
    store.open({ name: 'conversation', sessionId: 'cs-porto-01' });
    await flush();
    await store.send('cs-porto-01', 'Synthetic long question');
    store.setDraft('cs-porto-01', 'Synthetic draft kept');
    await vi.advanceTimersByTimeAsync(1_300);
    expect(store.status('cs-porto-01')).toMatchObject({ phase: 'detached', detached: 'connection' });
    expect(blocks(store, 'cs-porto-01').at(-1)?.text).toBe('Synthetic part 1. ');
    expect(server.openStreams()).toBe(0);
    expect(await client.context(), 'the expired account offers no cloud location').toBeNull();
    const reads = count(server.calls, READ);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(count(server.calls, READ)).toBe(reads);
    expect(count(server.calls, SEND)).toBe(1);
    expect(count(server.calls, STOP)).toBe(0);
    expect(count(server.calls, CLOSE)).toBe(0);
    expect(store.draft('cs-porto-01'), 'an expiry is not a sign-out').toBe('Synthetic draft kept');
  });

  it('a connection dropped halfway through a reply keeps the account and the draft; only Reconnect follows the turn again', async () => {
    const { store, server, client, context } = await lab('dropped');
    store.open({ name: 'conversation', sessionId: 'cs-porto-01' });
    await flush();
    await store.send('cs-porto-01', 'Synthetic long question');
    store.setDraft('cs-porto-01', 'Synthetic next question');
    await vi.advanceTimersByTimeAsync(1_300);
    expect(store.status('cs-porto-01')).toMatchObject({ phase: 'detached', detached: 'connection', mayRun: true });
    expect(store.snapshot('cs-porto-01', COPY)?.connection).toBe('disconnected');
    expect(server.openStreams()).toBe(0);
    expect(await client.context()).toEqual(context);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(count(server.calls, 'nano_cloud_turn_events_v2'), 'nothing reconnects by itself').toBe(0);
    await store.reconnect('cs-porto-01');
    await vi.advanceTimersByTimeAsync(8_000);
    expect(store.status('cs-porto-01')).toBeUndefined();
    expect(blocks(store, 'cs-porto-01').at(-1)?.text).toContain('Synthetic part 16.');
    expect(store.draft('cs-porto-01')).toBe('Synthetic next question');
    expect(count(server.calls, SEND)).toBe(1);
    expect(count(server.calls, 'nano_cloud_turn_events_v2')).toBe(1);
  });

  it('disposal closes every reader, and a send answered after it closes the reader it names and reads nothing', async () => {
    const { store, server } = await lab();
    store.open({ name: 'conversation', sessionId: 'cs-porto-01' });
    await flush();
    server.hold(SEND);
    const sending = store.send('cs-porto-01', 'Synthetic long question');
    await flush();
    store.dispose();
    server.release(SEND);
    await sending;
    await flush();
    expect(count(server.calls, CLOSE)).toBe(1);
    expect(count(server.calls, READ)).toBe(0);
    expect(server.openStreams()).toBe(0);
    expect(count(server.calls, STOP)).toBe(0);
  });
});

// ---- exact timing with a scripted client ----------------------------------------

const STAMP_A = 'convStamp0000000000001';
const STAMP_B = 'convStamp0000000000002';
const STAMP_A2 = 'convStamp0000000000003';
const A: CloudLocationContextV1 = {
  location: { kind: 'cloud', accountId: 'usr_a', workspaceId: 'ws_a', profileId: 'prf_1' },
  accountGeneration: 3,
  families: [{ id: 'conversations', version: 1 }],
  custodyStamp: STAMP_A,
};
const B: CloudLocationContextV1 = { ...A, location: { ...A.location, workspaceId: 'ws_b', profileId: 'prf_2' }, custodyStamp: STAMP_B };
const A2: CloudLocationContextV1 = { ...A, custodyStamp: STAMP_A2 };
const TURN = `${'0'.repeat(31)}a`;
const fenceOf = (context: CloudLocationContextV1) => hostFence(context.location, context.accountGeneration, context.custodyStamp);
const row = (id: string): NanoCloudConversationV1 => ({
  id,
  title: id,
  preview: null,
  source: null,
  messageCount: 0,
  startedAtUtc: null,
  lastActiveAtUtc: null,
  endedAtUtc: null,
  endReason: null,
  pinned: false,
  agentId: 0,
  parentSessionId: null,
  groupChatId: null,
});

interface Pending {
  readonly args: unknown[];
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

function scripted() {
  const pending: Record<string, Pending[]> = {};
  const held = (name: string) =>
    vi.fn((...args: unknown[]) => new Promise((resolve, reject) => void (pending[name] ??= []).push({ args, resolve, reject })));
  const client = {
    context: vi.fn(async () => null),
    conversations: held('conversations'),
    history: held('history'),
    send: held('send'),
    turnEvents: held('turnEvents'),
    readStream: held('readStream'),
    stop: held('stop'),
    approval: held('approval'),
    turns: vi.fn(async (fence: Parameters<NanoCloudShellClient['turns']>[0]) => ({ protocol: 1, fence: hostPart(fence), turns: [] })),
    closeStream: vi.fn(async (fence: Parameters<NanoCloudShellClient['closeStream']>[0]) => ({ protocol: 2, fence: hostPart(fence), closed: true })),
  };
  /** Answers the one outstanding read. */
  const answerRead = async (value: NanoCloudReadStreamAnswerV2 | { readonly reject: unknown }): Promise<void> => {
    const read = pending.readStream?.shift();
    expect(read, 'a read is outstanding').toBeDefined();
    if ('reject' in value) read!.reject(value.reject);
    else read!.resolve(value);
    await flush();
  };
  return { client: client as unknown as NanoCloudShellClient, spies: client, pending, answerRead, reads: () => client.readStream.mock.calls.length };
}

const frame = (seq: number, value: string, context = A, streamId = 'str_1'): NanoCloudReadStreamAnswerV2 => ({
  protocol: 2,
  fence: fenceOf(context),
  streamId,
  outcome: 'frame',
  turnId: TURN,
  frame: { type: 'event', event: { seq, name: 'message', message: { type: 'text', sessionId: 'cs-a', text: value } } },
});
const end = (reason: 'complete' | 'closed' | 'revoked' | 'interrupted', cursor: number, streamId = 'str_1'): NanoCloudReadStreamAnswerV2 => ({
  protocol: 2,
  fence: fenceOf(A),
  streamId,
  outcome: 'frame',
  turnId: TURN,
  frame: { type: 'end', end: { reason }, cursor },
});
const notOpen = (streamId = 'str_1'): NanoCloudReadStreamAnswerV2 => ({ protocol: 2, fence: fenceOf(A), streamId, outcome: 'not-open' });

async function streaming(script: ReturnType<typeof scripted>, store: CloudConversations, streamId = 'str_1'): Promise<void> {
  store.open({ name: 'conversation', sessionId: 'cs-a' });
  script.pending.history?.at(-1)?.resolve({ protocol: 1, fence: fenceOf(A), page: { sessionId: 'cs-a', messages: [], offset: 0, hasOlder: false } });
  await flush();
  const sent = store.send('cs-a', 'Hello');
  await flush();
  script.pending.send?.at(-1)?.resolve({ protocol: 2, fence: fenceOf(A), outcome: 'streaming', streamId, turnId: TURN, sessionId: 'cs-a' });
  await sent;
  await flush();
}

async function shownStore(script: ReturnType<typeof scripted>, onStale = vi.fn()): Promise<CloudConversations> {
  const store = new CloudConversations(script.client, { onStale });
  await store.start();
  store.setShown(true);
  store.bind(A);
  return store;
}

describe('cloud conversations with exact timing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', memoryStorage());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('never shows a late list of an earlier owner or an answer that repeats another fence', async () => {
    const script = scripted();
    const store = new CloudConversations(script.client, { onStale: vi.fn() });
    await store.start();
    store.setShown(true);
    store.bind(A);
    store.bind(B);
    expect(script.pending.conversations).toHaveLength(2);
    script.pending.conversations![1]!.resolve({ protocol: 1, fence: fenceOf(B), conversations: [row('cs-b')] });
    script.pending.conversations![0]!.resolve({ protocol: 1, fence: fenceOf(A), conversations: [row('cs-a')] });
    await flush();
    expect(store.conversations.map((item) => item.id)).toEqual(['cs-b']);

    store.refreshList();
    script.pending.conversations![2]!.resolve({ protocol: 1, fence: fenceOf(A), conversations: [row('cs-a')] });
    await flush();
    expect(store.listError).toBe('invalid-answer');
    expect(store.conversations.map((item) => item.id)).toEqual(['cs-b']);

    store.bind(A2);
    expect(script.pending.conversations).toHaveLength(4);
    script.pending.conversations![3]!.resolve({ protocol: 1, fence: fenceOf(A), conversations: [row('cs-a1-stale')] });
    await flush();
    expect(store.listError).toBe('invalid-answer');
    expect(store.conversations).toEqual([]);

    store.refreshList();
    expect(script.pending.conversations).toHaveLength(5);
    script.pending.conversations![4]!.resolve({ protocol: 1, fence: fenceOf(A2), conversations: [row('cs-a2-fresh')] });
    await flush();
    expect(store.listError).toBeUndefined();
    expect(store.conversations.map((item) => item.id)).toEqual(['cs-a2-fresh']);
  });

  it('reads nothing before the answer names the stream, then keeps exactly one read outstanding', async () => {
    const script = scripted();
    const store = await shownStore(script);
    store.open({ name: 'conversation', sessionId: 'cs-a' });
    script.pending.history![0]!.resolve({ protocol: 1, fence: fenceOf(A), page: { sessionId: 'cs-a', messages: [], offset: 0, hasOlder: false } });
    await flush();
    const sent = store.send('cs-a', 'Hello');
    await flush();
    // Early frames cannot exist: until the answer names the stream there is nothing to read.
    expect(script.reads()).toBe(0);
    script.pending.send![0]!.resolve({ protocol: 2, fence: fenceOf(A), outcome: 'streaming', streamId: 'str_9', turnId: TURN, sessionId: 'cs-a' });
    await sent;
    await flush();
    expect(script.spies.readStream).toHaveBeenCalledTimes(1);
    expect(script.spies.readStream).toHaveBeenLastCalledWith(expect.objectContaining({ ownerGeneration: 1 }), 'str_9');

    // A slow host: however long the read waits, nothing more is asked.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(script.reads()).toBe(1);
    await script.answerRead(frame(1, 'One', A, 'str_9'));
    expect(blocks(store, 'cs-a').at(-1)).toMatchObject({ kind: 'assistant', text: 'One' });
    expect(script.reads()).toBe(2);
    await script.answerRead(frame(2, ' two', A, 'str_9'));
    expect(script.reads()).toBe(3);
    await script.answerRead(end('complete', 2, 'str_9'));
    expect(script.reads(), 'nothing is read after the end').toBe(3);
    expect(store.status('cs-a')?.phase).toBe('finished');
    expect(script.spies.closeStream, 'the host dropped the reader with its end').not.toHaveBeenCalled();
  });

  it('a gap stops following the stream; a reconnect continues from the last accepted event', async () => {
    const script = scripted();
    const store = await shownStore(script);
    await streaming(script, store);
    await script.answerRead(frame(1, 'Hi'));
    await script.answerRead(frame(1, 'Hi'));
    await script.answerRead(frame(3, ' there'));
    expect(store.status('cs-a')).toMatchObject({ phase: 'detached', detached: 'connection' });
    expect(script.spies.closeStream).toHaveBeenCalledWith(expect.anything(), 'str_1');
    expect(blocks(store, 'cs-a').at(-1)).toMatchObject({ kind: 'assistant', text: 'Hi' });
    expect(script.reads()).toBe(3);

    void store.reconnect('cs-a');
    await flush();
    expect(script.spies.turnEvents).toHaveBeenCalledWith(expect.anything(), TURN, 1);
    script.pending.turnEvents![0]!.resolve({ protocol: 2, fence: fenceOf(A), outcome: 'streaming', streamId: 'str_2', turnId: TURN, sessionId: 'cs-a' });
    await flush();
    expect(script.spies.readStream).toHaveBeenLastCalledWith(expect.anything(), 'str_2');
    await script.answerRead(frame(2, ' there', A, 'str_2'));
    expect(blocks(store, 'cs-a').at(-1)).toMatchObject({ kind: 'assistant', text: 'Hi there', status: 'streaming' });
  });

  it('applies nothing of an answer that repeats another fence, stops following and closes the reader', async () => {
    const script = scripted();
    const store = await shownStore(script);
    await streaming(script, store);
    await script.answerRead(frame(1, 'Mine'));
    await script.answerRead(frame(2, ' foreign', B));
    expect(blocks(store, 'cs-a').at(-1)?.text).toBe('Mine');
    expect(store.status('cs-a')).toMatchObject({ phase: 'detached', detached: 'connection' });
    expect(script.spies.closeStream).toHaveBeenCalledTimes(1);
    expect(script.reads()).toBe(2);
  });

  it('showing this computer closes nothing: the outstanding read is answered and applied, and the next one is asked', async () => {
    const script = scripted();
    const store = await shownStore(script);
    await streaming(script, store);
    await script.answerRead(frame(1, 'Before'));
    store.setShown(false);
    expect(script.spies.closeStream).not.toHaveBeenCalled();
    expect(store.status('cs-a')).toMatchObject({ phase: 'streaming', detached: undefined });
    // The read outstanding at the switch is answered and applied; exactly one read stays outstanding.
    await script.answerRead(frame(2, ' while hidden'));
    expect(script.reads()).toBe(3);
    expect(blocks(store, 'cs-a').at(-1)).toMatchObject({ kind: 'assistant', text: 'Before while hidden' });
    store.setShown(true);
    await script.answerRead(end('complete', 2));
    expect(store.status('cs-a')?.phase).toBe('finished');
    expect(script.reads()).toBe(3);
    expect(script.spies.closeStream).not.toHaveBeenCalled();
    expect(script.spies.stop).not.toHaveBeenCalled();
    expect(script.spies.send).toHaveBeenCalledTimes(1);
  });

  it('a reader the host dropped is not closed again; any other failed read closes it', async () => {
    const dropped = scripted();
    const first = await shownStore(dropped);
    await streaming(dropped, first);
    await dropped.answerRead(notOpen());
    expect(first.status('cs-a')).toMatchObject({ phase: 'detached', detached: 'connection' });
    expect(dropped.spies.closeStream).not.toHaveBeenCalled();

    const onStale = vi.fn();
    const refused = scripted();
    const second = await shownStore(refused, onStale);
    await streaming(refused, second);
    await refused.answerRead({ reject: { code: 'stale-fence' } });
    expect(onStale).toHaveBeenCalledTimes(1);
    expect(refused.spies.closeStream).not.toHaveBeenCalled();
    expect(refused.reads()).toBe(1);

    const failed = scripted();
    const third = await shownStore(failed);
    await streaming(failed, third);
    await failed.answerRead({ reject: { code: 'upstream-unavailable' } });
    expect(third.status('cs-a')).toMatchObject({ phase: 'detached', detached: 'connection' });
    expect(failed.spies.closeStream).toHaveBeenCalledWith(expect.anything(), 'str_1');
    expect(failed.reads()).toBe(1);
  });

  it('a revoked, interrupted or closed end (this window closed nothing) detaches for the connection and asks nothing more', async () => {
    for (const reason of ['revoked', 'interrupted', 'closed'] as const) {
      const script = scripted();
      const store = await shownStore(script);
      await streaming(script, store);
      await script.answerRead(frame(1, 'Partial'));
      await script.answerRead(end(reason, 1));
      expect(store.status('cs-a')).toMatchObject({ phase: 'detached', detached: 'connection', mayRun: true });
      expect(script.reads()).toBe(2);
      expect(script.spies.closeStream).not.toHaveBeenCalled();
      expect(script.spies.send).toHaveBeenCalledTimes(1);
    }
  });

  it('retires a stream and its answer when the owner changes; the server turn is never stopped', async () => {
    const script = scripted();
    const store = await shownStore(script);
    await streaming(script, store);
    await script.answerRead(frame(1, 'Hi'));
    store.bind(B);
    expect(script.spies.closeStream).toHaveBeenCalledTimes(1);
    await script.answerRead(frame(2, ' late'));
    expect(store.status('cs-a')).toBeUndefined();
    expect(blocks(store, 'cs-a')).toEqual([]);
    expect(script.reads()).toBe(2);
    expect(script.spies.stop).not.toHaveBeenCalled();
    expect(script.spies.send).toHaveBeenCalledTimes(1);
  });

  it('a streaming answer that arrives after disposal closes the reader it names, once, and reads nothing', async () => {
    const script = scripted();
    const store = await shownStore(script);
    store.open({ name: 'conversation', sessionId: 'cs-a' });
    script.pending.history![0]!.resolve({ protocol: 1, fence: fenceOf(A), page: { sessionId: 'cs-a', messages: [], offset: 0, hasOlder: false } });
    await flush();
    const sent = store.send('cs-a', 'Hello');
    await flush();
    store.dispose();
    script.pending.send![0]!.resolve({ protocol: 2, fence: fenceOf(A), outcome: 'streaming', streamId: 'str_5', turnId: TURN, sessionId: 'cs-a' });
    await sent;
    await flush();
    expect(script.spies.closeStream).toHaveBeenCalledTimes(1);
    expect(script.spies.closeStream).toHaveBeenCalledWith(expect.objectContaining({ ownerGeneration: 1 }), 'str_5');
    expect(script.reads()).toBe(0);
  });

  it('a reconnect answered while this computer is shown is followed from the cursor; only the reader of the gap was closed', async () => {
    const script = scripted();
    const store = await shownStore(script);
    await streaming(script, store);
    await script.answerRead(frame(1, 'Hi'));
    await script.answerRead(frame(3, ' gap'));
    expect(store.status('cs-a')).toMatchObject({ phase: 'detached', detached: 'connection' });
    expect(script.spies.closeStream).toHaveBeenCalledTimes(1);
    void store.reconnect('cs-a');
    await flush();
    expect(script.spies.turnEvents).toHaveBeenLastCalledWith(expect.anything(), TURN, 1);
    store.setShown(false);
    script.pending.turnEvents![0]!.resolve({ protocol: 2, fence: fenceOf(A), outcome: 'streaming', streamId: 'str_2', turnId: TURN, sessionId: 'cs-a' });
    await flush();
    expect(store.status('cs-a')).toMatchObject({ phase: 'streaming', detached: undefined });
    expect(script.reads()).toBe(3);
    expect(script.spies.readStream).toHaveBeenLastCalledWith(expect.anything(), 'str_2');
    expect(script.spies.closeStream).toHaveBeenCalledTimes(1);
    expect(script.spies.closeStream).toHaveBeenLastCalledWith(expect.anything(), 'str_1');
    await script.answerRead(frame(2, ' again', A, 'str_2'));
    expect(blocks(store, 'cs-a').at(-1)).toMatchObject({ kind: 'assistant', text: 'Hi again' });
  });
});

// ---- a reply that may still run, and a send of unknown outcome --------------------

const turnAnswer = (outcome: 'completed' | 'error' | 'stopped' | null) => ({
  protocol: 1,
  fence: fenceOf(A),
  turn: { turnId: TURN, sessionId: 'cs-a', startedAtUtc: '2026-11-15T00:00:00Z', completedAtUtc: outcome === null ? null : '2026-11-15T00:01:00Z', outcome },
});
const clientMessageIdOf = (script: ReturnType<typeof scripted>, call: number): string | undefined =>
  (script.spies.send.mock.calls[call]?.[1] as { clientMessageId?: string } | undefined)?.clientMessageId;

/** A followed reply whose stream ended without its outcome (the transport failed): it may still run. */
async function detached(script: ReturnType<typeof scripted>, store: CloudConversations): Promise<void> {
  await streaming(script, store);
  await script.answerRead(frame(1, 'Partial'));
  await script.answerRead(end('interrupted', 1));
  await flush();
}

/** One history message of the scripted server. */
const said = (role: 'user' | 'assistant', content: string, id: number) => ({
  id,
  role,
  content,
  reasoning: null,
  timestampUtc: null,
  finishReason: role === 'assistant' ? 'stop' : null,
  toolName: null,
  toolSteps: [],
  attachments: [],
});

/** Answers every send the store made after the first one (the real server answers `busy` while the first reply runs). */
async function busyAfterFirst(script: ReturnType<typeof scripted>): Promise<void> {
  for (const pending of script.pending.send?.slice(1) ?? []) pending.resolve({ protocol: 2, fence: fenceOf(A), outcome: 'busy' });
  await flush();
}

describe('a reply that may still run, and a send of unknown outcome', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', memoryStorage());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('sends nothing over a reply this window does not follow: its turn, cursor, Reconnect and Stop stay until it is reconciled', async () => {
    const script = scripted();
    const store = await shownStore(script);
    await detached(script, store);
    expect(store.status('cs-a')).toMatchObject({ phase: 'detached', detached: 'connection', mayRun: true });

    store.setDraft('cs-a', 'Another question');
    const attempt = store.send('cs-a', 'Another question');
    await flush();
    await busyAfterFirst(script);
    await attempt;
    expect(script.spies.send, 'nothing is sent while the reply may still run').toHaveBeenCalledTimes(1);
    expect(store.status('cs-a')).toMatchObject({ phase: 'detached', detached: 'connection', mayRun: true, stopping: false });
    expect(store.notice('cs-a')).toBeUndefined();
    expect(store.draft('cs-a')).toBe('Another question');
    expect(blocks(store, 'cs-a').at(-1)).toMatchObject({ kind: 'assistant', text: 'Partial' });
    expect(store.canSend('cs-a'), 'the composer offers no Send').toBe(false);

    // Reconnect follows the same turn from its cursor; Send returns once the reply finished.
    void store.reconnect('cs-a');
    await flush();
    expect(script.spies.turnEvents).toHaveBeenCalledWith(expect.anything(), TURN, 1);
    script.pending.turnEvents![0]!.resolve({ protocol: 2, fence: fenceOf(A), outcome: 'streaming', streamId: 'str_2', turnId: TURN, sessionId: 'cs-a' });
    await flush();
    expect(store.canSend('cs-a')).toBe(false);
    await script.answerRead(end('complete', 1, 'str_2'));
    expect(store.status('cs-a')?.phase).toBe('finished');
    expect(store.canSend('cs-a')).toBe(true);
    expect(script.spies.send).toHaveBeenCalledTimes(1);
  });

  it('the composer offers no Send while a reply this window does not follow may still run, and Stop stays offered', async () => {
    const script = scripted();
    const store = await shownStore(script);
    await detached(script, store);
    store.setDraft('cs-a', 'Another question');
    // The views pass exactly these props for a detached reply (CloudConversation.svelte); Stop's tooltip needs
    // the shell's tooltip provider, so it is not rendered here: its condition is the store's `mayRun`.
    const sendButton = (): string => {
      const body = render(CloudComposer, {
        props: { cloud: store, conversation: 'cs-a', placeholder: 'Reply', sending: false, running: false, canStop: false, stopping: false, onStop: () => undefined },
      }).body;
      return /<button[^>]*data-nano-composer="send"[^>]*>/.exec(body)?.[0] ?? '';
    };
    expect(sendButton()).toMatch(/\sdisabled/);
    expect(store.status('cs-a')).toMatchObject({ mayRun: true, stopping: false });

    void store.reconnect('cs-a');
    await flush();
    script.pending.turnEvents![0]!.resolve({ protocol: 2, fence: fenceOf(A), outcome: 'streaming', streamId: 'str_2', turnId: TURN, sessionId: 'cs-a' });
    await flush();
    await script.answerRead(end('complete', 1, 'str_2'));
    expect(sendButton()).not.toMatch(/\sdisabled/);
  });

  it('the stop shortcut reaches the displayed reply before it has a conversation id', async () => {
    const script = scripted();
    const store = await shownStore(script);
    const sent = store.send(NEW_CONVERSATION, 'Start something');
    await flush();
    script.pending.send![0]!.resolve({ protocol: 2, fence: fenceOf(A), outcome: 'streaming', streamId: 'str_1', turnId: TURN, sessionId: null });
    await sent;
    store.setShown(false);
    expect(store.stopShown()).toBe(false);
    store.setShown(true);
    expect(store.stopShown()).toBe(true);
    await flush();
    expect(script.spies.stop).toHaveBeenCalledWith(expect.anything(), TURN);
    script.pending.stop![0]!.resolve(turnAnswer(null));
    await flush();
    expect(store.status(NEW_CONVERSATION)?.stopping).toBe(true);
  });

  it('a new conversation whose reply may still run before the server named it also waits; Stop stays offered', async () => {
    const script = scripted();
    const store = await shownStore(script);
    const sent = store.send(NEW_CONVERSATION, 'Start something');
    await flush();
    script.pending.send![0]!.resolve({ protocol: 2, fence: fenceOf(A), outcome: 'streaming', streamId: 'str_1', turnId: TURN, sessionId: null });
    await sent;
    await flush();
    store.setShown(false);
    await script.answerRead(end('closed', 0));
    store.setShown(true);
    expect(store.status(NEW_CONVERSATION)).toMatchObject({ phase: 'detached', mayRun: true });

    const attempt = store.send(NEW_CONVERSATION, 'Something else');
    await flush();
    await busyAfterFirst(script);
    await attempt;
    expect(script.spies.send).toHaveBeenCalledTimes(1);
    expect(store.status(NEW_CONVERSATION)).toMatchObject({ phase: 'detached', mayRun: true });
    expect(store.canSend(NEW_CONVERSATION)).toBe(false);
  });

  it('an answer the window could not read, or a failure outside the contract, leaves the send unconfirmed with its id; nothing is resent', async () => {
    for (const failure of [new NanoCloudOperationError('invalid-answer'), new Error('The IPC answer was lost.')]) {
      const script = scripted();
      const store = await shownStore(script);
      store.setDraft(NEW_CONVERSATION, 'Plan a picnic');
      const sent = store.send(NEW_CONVERSATION, 'Plan a picnic');
      await flush();
      script.pending.send![0]!.reject(failure);
      await sent;
      expect(store.notice(NEW_CONVERSATION), String(failure)).toEqual({ kind: 'unconfirmed' });
      expect(store.status(NEW_CONVERSATION)?.phase).toBe('unconfirmed');
      expect(store.draft(NEW_CONVERSATION), 'the draft stays').toBe('Plan a picnic');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(script.spies.send, 'nothing is resent by itself').toHaveBeenCalledTimes(1);

      // Send again (the notice's action, or the same text sent again) repeats it with the same client message id.
      const again = store.send(NEW_CONVERSATION, 'Plan a picnic');
      await flush();
      expect(script.spies.send).toHaveBeenCalledTimes(2);
      expect(clientMessageIdOf(script, 1)).toBe(clientMessageIdOf(script, 0));
      script.pending.send![1]!.resolve({ protocol: 2, fence: fenceOf(A), outcome: 'answered', sessionId: 'cs-new' });
      await again;
      expect(store.draft(NEW_CONVERSATION)).toBe('');
    }
  });

  it('a refused or busy send never ends an earlier send of unknown outcome: its id is kept and it is said again once the refusal is read', async () => {
    const script = scripted();
    const store = await shownStore(script);
    store.open({ name: 'conversation', sessionId: 'cs-a' });
    script.pending.history![0]!.resolve({ protocol: 1, fence: fenceOf(A), page: { sessionId: 'cs-a', messages: [], offset: 0, hasOlder: false } });
    await flush();
    store.setDraft('cs-a', 'Hello');
    const first = store.send('cs-a', 'Hello');
    await flush();
    script.pending.send![0]!.reject(new Error('The IPC answer was lost.'));
    await first;
    expect(store.status('cs-a')?.phase).toBe('unconfirmed');
    const id = clientMessageIdOf(script, 0);

    // Send again, answered `busy`: the server did not take it, and the send of unknown outcome stays.
    const busy = store.retry('cs-a');
    await flush();
    expect(clientMessageIdOf(script, 1)).toBe(id);
    script.pending.send![1]!.resolve({ protocol: 2, fence: fenceOf(A), outcome: 'busy' });
    await busy;
    expect(store.notice('cs-a')).toEqual({ kind: 'busy' });
    expect(store.status('cs-a')?.phase).toBe('unconfirmed');
    store.dismiss('cs-a');
    expect(store.notice('cs-a'), 'said again once the refusal was read').toEqual({ kind: 'unconfirmed' });

    // Send again, refused: the same.
    const refused = store.retry('cs-a');
    await flush();
    expect(clientMessageIdOf(script, 2)).toBe(id);
    script.pending.send![2]!.reject({ code: 'offline' });
    await refused;
    expect(store.notice('cs-a')).toEqual({ kind: 'failed', code: 'offline' });
    expect(store.status('cs-a')?.phase).toBe('unconfirmed');
    store.dismiss('cs-a');
    expect(store.notice('cs-a')).toEqual({ kind: 'unconfirmed' });

    // Another message, refused: it was not taken, so the earlier send keeps its identity too.
    store.setDraft('cs-a', 'Something else');
    const other = store.send('cs-a', 'Something else');
    await flush();
    expect(clientMessageIdOf(script, 3)).not.toBe(id);
    script.pending.send![3]!.reject({ code: 'rate-limited' });
    await other;
    expect(store.status('cs-a')?.phase).toBe('unconfirmed');
    expect(store.draft('cs-a')).toBe('Something else');

    // Send again still sends the first message with its id, whatever the composer holds, and its draft
    // acknowledgement leaves the newer text alone.
    const again = store.retry('cs-a');
    await flush();
    expect(clientMessageIdOf(script, 4)).toBe(id);
    expect(script.spies.send.mock.calls[4]?.[1]).toMatchObject({ message: 'Hello', sessionId: 'cs-a' });
    script.pending.send![4]!.resolve({ protocol: 2, fence: fenceOf(A), outcome: 'answered', sessionId: 'CS-A' });
    await again;
    expect(store.status('cs-a')).toBeUndefined();
    expect(store.notice('cs-a')).toBeUndefined();
    expect(store.draft('cs-a')).toBe('Something else');
    expect(script.spies.send).toHaveBeenCalledTimes(5);
  });

  it('an older message with the same text in the history settles no send of unknown outcome', async () => {
    const script = scripted();
    const store = await shownStore(script);
    // The history of the conversation has not been read when the message is sent.
    store.open({ name: 'conversation', sessionId: 'cs-a' });
    store.setDraft('cs-a', 'Hello');
    const sent = store.send('cs-a', 'Hello');
    await flush();
    script.pending.send![0]!.reject(new Error('The IPC answer was lost.'));
    await sent;
    expect(store.status('cs-a')?.phase).toBe('unconfirmed');
    // What the server has: the same text, said yesterday (or by another client), and its answer.
    const page = { protocol: 1, fence: fenceOf(A), page: { sessionId: 'cs-a', messages: [said('user', 'Hello', 1), said('assistant', 'Hi there', 2)], offset: 0, hasOlder: false } };
    for (const read of script.pending.history?.splice(0) ?? []) read.resolve(page);
    await flush();
    expect(store.notice('cs-a')).toEqual({ kind: 'unconfirmed' });
    expect(store.status('cs-a')?.phase).toBe('unconfirmed');
    expect(store.draft('cs-a'), 'nothing was acknowledged').toBe('Hello');
    const checked = store.check('cs-a');
    await flush();
    for (const read of script.pending.history?.splice(0) ?? []) read.resolve(page);
    await checked;
    expect(store.notice('cs-a')).toEqual({ kind: 'unconfirmed' });
    expect(script.spies.send).toHaveBeenCalledTimes(1);
  });

  it('a typed refusal of the send is definite: the turn goes, the refusal is shown and the draft stays', async () => {
    const script = scripted();
    const store = await shownStore(script);
    store.setDraft(NEW_CONVERSATION, 'Plan a picnic');
    const sent = store.send(NEW_CONVERSATION, 'Plan a picnic');
    await flush();
    script.pending.send![0]!.reject({ code: 'credits-exhausted' });
    await sent;
    expect(store.notice(NEW_CONVERSATION)).toEqual({ kind: 'failed', code: 'credits-exhausted' });
    expect(store.status(NEW_CONVERSATION)).toBeUndefined();
    expect(store.draft(NEW_CONVERSATION)).toBe('Plan a picnic');
  });

  it('a stop the server took for a reply nobody follows ends the request; nothing claims it stopped, and Reconnect or Stop reconcile it', async () => {
    const script = scripted();
    const store = await shownStore(script);
    await detached(script, store);
    const stopping = store.stop('cs-a');
    await flush();
    expect(store.status('cs-a')?.stopping).toBe(true);
    // The server requested the stop; the turn has not ended yet (`HermesChatTurn.Stop` only cancels).
    script.pending.stop![0]!.resolve(turnAnswer(null));
    await stopping;
    expect(store.status('cs-a')).toMatchObject({ phase: 'detached', mayRun: true, stopping: false });
    expect(blocks(store, 'cs-a').every((block) => block.status !== 'interrupted'), 'not shown as stopped').toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(script.spies.turnEvents, 'nothing reconnects by itself').not.toHaveBeenCalled();
    expect(script.spies.send).toHaveBeenCalledTimes(1);

    // Stop again is an explicit reconciliation: the server answers the turn's state.
    const again = store.stop('cs-a');
    await flush();
    expect(script.spies.stop).toHaveBeenCalledTimes(2);
    script.pending.stop![1]!.resolve(turnAnswer('stopped'));
    await again;
    expect(store.status('cs-a')).toMatchObject({ phase: 'finished', stopping: false });
  });

  it('a stop answered while the reply is followed waits for the stream; a stream that ends first leaves nothing pending', async () => {
    const script = scripted();
    const store = await shownStore(script);
    await streaming(script, store);
    await script.answerRead(frame(1, 'Partial'));
    const stopping = store.stop('cs-a');
    await flush();
    script.pending.stop![0]!.resolve(turnAnswer(null));
    await stopping;
    expect(store.status('cs-a'), 'the followed stream reports the stop').toMatchObject({ phase: 'streaming', stopping: true });
    await script.answerRead({ reject: { code: 'upstream-unavailable' } });
    expect(store.status('cs-a')).toMatchObject({ phase: 'detached', detached: 'connection', mayRun: true, stopping: false });
  });

  it('a stop still waiting for its answer when the stream ends keeps Stop pending until that answer arrives', async () => {
    for (const outcome of [null, 'stopped'] as const) {
      const script = scripted();
      const store = await shownStore(script);
      await streaming(script, store);
      await script.answerRead(frame(1, 'Partial'));
      const stopping = store.stop('cs-a');
      await flush();
      await script.answerRead(end('interrupted', 1));
      expect(store.status('cs-a')).toMatchObject({ phase: 'detached', stopping: true });
      await store.stop('cs-a');
      expect(script.spies.stop, 'one request at a time').toHaveBeenCalledTimes(1);
      script.pending.stop![0]!.resolve(turnAnswer(outcome));
      await stopping;
      expect(store.status('cs-a')).toMatchObject(outcome === null ? { phase: 'detached', stopping: false, mayRun: true } : { phase: 'finished', stopping: false });
    }
  });
});
