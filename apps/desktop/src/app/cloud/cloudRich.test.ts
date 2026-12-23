import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { labHost } from '../../host-api/lab/labTestKit';
import { currentLabNanoCloud } from '../../host-api/lab/nanoCloudFake';
import { currentLabNanoCloudRich } from '../../host-api/lab/nanoCloudRichFake';
import { createNanoCloudContextClient } from '../../host-api/nanoCloudContextClient';
import { NANO_CLOUD_RICH_COMMANDS_V1 } from '../../../../../contracts/nano-cloud-rich-v1';
import type { NanoEntitlementsV1 } from '../../../../../contracts/nano-server-v1';
import { workLocationKeyV1 } from '../../../../../contracts/work-location-v1';
import { createNanoCloudRichClient } from '../../host-api/nanoCloudRichClient';
import { createNanoCloudShellClient } from '../../host-api/nanoCloudStreamClient';
import { desktopCloudRich } from '../cloud-rich/desktopCloudRich';
import { CloudConversations, NEW_CONVERSATION } from './cloudConversations.svelte';
import type { CloudCopy } from './cloudPresentation';

const COPY: CloudCopy = { attachmentUnavailable: 'Unavailable', working: 'Working…', failed: 'Failed', stopped: 'Stopped' };
const SEND_RICH = NANO_CLOUD_RICH_COMMANDS_V1.send;
const SEND = 'nano_cloud_send_v2';
/** The two modes the store may name, as the shell's account status marks them (the Lab account has them all). */
const ENTITLEMENTS = { modes: [{ id: 'fast', available: true }, { id: 'smart', available: true }] } as unknown as NanoEntitlementsV1;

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

/** The real store, its desktop rich options and the real clients over the synthetic Lab host. */
async function lab(options: { readonly cloudRich?: boolean; readonly scenario?: 'demo' | 'safe' } = {}) {
  const host = labHost(options.scenario ?? 'demo', { nano: 'signed-in', cloud: 'ready', ...(options.cloudRich === undefined ? {} : { cloudRich: options.cloudRich }) });
  const server = currentLabNanoCloud!;
  const rich = currentLabNanoCloudRich!;
  /** Every host command this window made, with a copy of its arguments. */
  const invocations: { readonly command: string; readonly args: Record<string, unknown> | undefined }[] = [];
  const invoke = <T,>(command: string, args?: Record<string, unknown>) => {
    invocations.push({ command, args: args === undefined ? undefined : structuredClone(args) });
    return host.invoke<T>(command, args);
  };
  const client = createNanoCloudShellClient(invoke);
  const onStale = vi.fn();
  const store = new CloudConversations(client, { onStale, rich: desktopCloudRich(createNanoCloudRichClient(invoke)) });
  expect(await store.start()).toBe(true);
  const context = await createNanoCloudContextClient(invoke).context();
  store.bind(context ?? undefined);
  store.setShown(true);
  await flush();
  return { host, server, rich, store, context, onStale, invoke, invocations };
}

/** What each rich send carried, without its fence. */
const richSends = (invocations: readonly { readonly command: string; readonly args: Record<string, unknown> | undefined }[]) =>
  invocations
    .filter((call) => call.command === SEND_RICH)
    .map((call) => {
      const { fence: _fence, ...sent } = call.args?.request as Record<string, unknown>;
      return sent;
    });

async function pickAndUpload(store: CloudConversations, conversation: string) {
  const owner = store.rich!;
  await owner.pick(conversation);
  await flush();
  return owner.existingTray(conversation)!;
}

describe('rich cloud conversations in the store', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', memoryStorage());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('an owner without the rich family stays the v1 store, request for request', async () => {
    const { store, rich, server } = await lab({ cloudRich: false });
    expect(store.rich).toBeUndefined();
    store.open({ name: 'conversation', sessionId: 'cs-meals-02' });
    await flush();
    await store.send('cs-meals-02', 'Synthetic: plain');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(rich.calls).toEqual([]);
    expect(count(server.calls, 'nano_cloud_send_v2')).toBe(1);
    expect(store.snapshot('cs-meals-02', COPY)?.messageControls).toBeUndefined();
  });

  it('uploads picked files, sends them once with the rich send, follows the v2 stream and downloads the server file', async () => {
    const { store, rich, server } = await lab();
    expect(store.rich?.policy).toBeDefined();
    store.open({ name: 'conversation', sessionId: 'cs-meals-02' });
    await flush();
    rich.setPick([{ name: 'table.csv', size: 10 }]);
    const tray = await pickAndUpload(store, 'cs-meals-02');
    expect(tray.get().map((item) => [item.file.name, item.upload.state])).toEqual([['table.csv', 'uploaded']]);

    const text = 'Synthetic: read the table';
    store.setDraft('cs-meals-02', text);
    await store.send('cs-meals-02', text);
    expect(store.status('cs-meals-02')?.phase).toBe('streaming');
    // Accepted: the draft and the tray let go, and the handles are released.
    expect(store.draft('cs-meals-02')).toBe('');
    expect(tray.get()).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(store.status('cs-meals-02')).toBeUndefined();
    expect(count(rich.calls, SEND_RICH)).toBe(1);
    expect(count(server.calls, 'nano_cloud_send_v2')).toBe(0);
    expect(server.openStreams()).toBe(0);

    const snapshot = store.snapshot('cs-meals-02', COPY)!;
    const file = snapshot.attachments.find((attachment) => attachment.label === 'table.csv');
    expect(file).toMatchObject({ downloadable: true });
    expect(file?.unavailable).toBeUndefined();
    await store.downloadAttachment('cs-meals-02', file!.id);
    expect(rich.saved).toEqual([expect.objectContaining({ bytes: 10 })]);
  });

  it('a lost answer the history has not settled keeps the message, its files and its id; the explicit retry is answered without a second message', async () => {
    const { store, rich, server } = await lab();
    store.open({ name: 'conversation', sessionId: 'cs-meals-02' });
    await flush();
    rich.setPick([{ name: 'table.csv', size: 10 }]);
    const tray = await pickAndUpload(store, 'cs-meals-02');
    const text = 'Synthetic: lost answer';
    store.setDraft('cs-meals-02', text);
    // The history read after the lost answer arrives late: until then nothing shows that the message arrived.
    rich.hold('history');
    rich.loseNextAnswer('send');
    await store.send('cs-meals-02', text);
    await flush();
    expect(store.notice('cs-meals-02')).toEqual({ kind: 'unconfirmed' });
    expect(store.draft('cs-meals-02')).toBe(text);
    expect(tray.get()).toHaveLength(1);
    // The host had no reader of the lost answer; nothing was resent by itself.
    expect(server.openStreams()).toBe(0);
    expect(count(rich.calls, SEND_RICH)).toBe(1);

    await store.retry('cs-meals-02');
    rich.release('history');
    await vi.advanceTimersByTimeAsync(2_500);
    expect(count(rich.calls, SEND_RICH)).toBe(2);
    const users = rich.messagesOf('cs-meals-02')?.filter((message) => message.role === 'user' && message.content === text) ?? [];
    expect(users).toHaveLength(1);
    expect(store.notice('cs-meals-02')).toBeUndefined();
    expect(store.draft('cs-meals-02')).toBe('');
    expect(tray.get()).toEqual([]);
  });

  it('a lost answer is not settled by a history that shows its message: the notice, the draft, the files and the id stay until Send again', async () => {
    const { store, rich } = await lab();
    store.open({ name: 'conversation', sessionId: 'cs-meals-02' });
    await flush();
    rich.setPick([{ name: 'table.csv', size: 10 }]);
    const tray = await pickAndUpload(store, 'cs-meals-02');
    const text = 'Synthetic: lost answer, then read';
    store.setDraft('cs-meals-02', text);
    rich.loseNextAnswer('send');
    await store.send('cs-meals-02', text);
    await flush();
    // The history read after the lost answer shows the message, which names no client message id.
    expect(store.snapshot('cs-meals-02', COPY)?.attachments.filter((attachment) => attachment.label === 'table.csv')).toHaveLength(1);
    expect(store.notice('cs-meals-02')).toEqual({ kind: 'unconfirmed' });
    expect(store.draft('cs-meals-02')).toBe(text);
    expect(tray.get()).toHaveLength(1);
    expect(count(rich.calls, SEND_RICH)).toBe(1);

    await store.retry('cs-meals-02');
    await vi.advanceTimersByTimeAsync(2_500);
    expect(count(rich.calls, SEND_RICH)).toBe(2);
    expect(store.notice('cs-meals-02')).toBeUndefined();
    expect(store.draft('cs-meals-02')).toBe('');
    expect(tray.get()).toEqual([]);
    const users = rich.messagesOf('cs-meals-02')?.filter((message) => message.role === 'user' && message.content === text) ?? [];
    expect(users).toHaveLength(1);
  });

  it('Send again is the frozen send: its id, text, files and mode, whatever the composer holds now; a refused one keeps it', async () => {
    const { store, rich, invocations } = await lab();
    store.setEntitlements(ENTITLEMENTS);
    store.selectMode('fast');
    store.open({ name: 'conversation', sessionId: 'cs-meals-02' });
    await flush();
    rich.setPick([{ name: 'table.csv', size: 10 }]);
    const tray = await pickAndUpload(store, 'cs-meals-02');
    const text = 'Synthetic: the frozen send';
    store.setDraft('cs-meals-02', text);
    rich.loseNextAnswer('send');
    await store.send('cs-meals-02', text);
    await flush();
    expect(store.status('cs-meals-02')?.phase).toBe('unconfirmed');
    const [first] = richSends(invocations);
    expect(first).toMatchObject({ message: text, model: 'fast', sessionId: 'cs-meals-02', files: [expect.any(String)] });

    // The person writes something else, picks another file and another mode.
    store.setDraft('cs-meals-02', 'Synthetic: a newer thought');
    rich.setPick([{ name: 'notes.txt', size: 4 }]);
    await pickAndUpload(store, 'cs-meals-02');
    store.selectMode('smart');
    expect(tray.get().map((item) => item.file.name)).toEqual(['table.csv', 'notes.txt']);

    // Send again, refused: the server took nothing and the send of unknown outcome stays.
    rich.refuseNext('send', 'upstream-unavailable');
    await store.retry('cs-meals-02');
    expect(store.notice('cs-meals-02')).toEqual({ kind: 'failed', code: 'upstream-unavailable' });
    expect(store.status('cs-meals-02')?.phase).toBe('unconfirmed');
    store.dismiss('cs-meals-02');
    expect(store.notice('cs-meals-02')).toEqual({ kind: 'unconfirmed' });

    await store.retry('cs-meals-02');
    await vi.advanceTimersByTimeAsync(2_500);
    const sent = richSends(invocations);
    expect(sent).toHaveLength(3);
    for (const again of sent.slice(1)) expect(again, 'every Send again repeats the frozen send').toEqual(first);
    expect(store.notice('cs-meals-02')).toBeUndefined();
    // The frozen files went to the server; the newer file, text and mode stay with the composer.
    expect(tray.get().map((item) => item.file.name)).toEqual(['notes.txt']);
    expect(store.draft('cs-meals-02')).toBe('Synthetic: a newer thought');
    expect(store.rich?.mode).toBe('smart');
    const users = rich.messagesOf('cs-meals-02')?.filter((message) => message.role === 'user' && message.content === text) ?? [];
    expect(users, 'one message, one turn').toHaveLength(1);
  });

  it('Send again refuses, before any request, a frozen mode the entitlements no longer mark available, and keeps the send', async () => {
    const { store, rich, invocations } = await lab();
    store.setEntitlements(ENTITLEMENTS);
    store.selectMode('smart');
    store.open({ name: 'conversation', sessionId: 'cs-meals-02' });
    await flush();
    rich.setPick([{ name: 'table.csv', size: 10 }]);
    await pickAndUpload(store, 'cs-meals-02');
    rich.loseNextAnswer('send');
    await store.send('cs-meals-02', 'Synthetic: a smart question');
    await flush();
    store.setEntitlements({ modes: [{ id: 'smart', available: false }] } as unknown as NanoEntitlementsV1);
    await store.retry('cs-meals-02');
    expect(richSends(invocations)).toHaveLength(1);
    expect(store.notice('cs-meals-02')).toEqual({ kind: 'failed', code: 'mode-locked' });
    expect(store.status('cs-meals-02')?.phase).toBe('unconfirmed');
    store.dismiss('cs-meals-02');
    expect(store.notice('cs-meals-02')).toEqual({ kind: 'unconfirmed' });
  });

  it('Repeat sends the last question as a new turn and leaves the composer\'s unrelated draft alone', async () => {
    const { store, server } = await lab();
    store.open({ name: 'conversation', sessionId: 'cs-porto-01' });
    await flush();
    store.setDraft('cs-porto-01', 'Synthetic: an unrelated draft');
    const control = store.snapshot('cs-porto-01', COPY)?.messageControls?.find((item) => item.actions.some((action) => action.kind === 'repeat'));
    expect(control, 'Repeat is offered').toBeDefined();
    await store.actOnMessage('cs-porto-01', control!.id, 'repeat');
    expect(store.status('cs-porto-01')?.phase).toBe('streaming');
    expect(count(server.calls, SEND)).toBe(1);
    expect(store.draft('cs-porto-01')).toBe('Synthetic: an unrelated draft');
    await vi.advanceTimersByTimeAsync(2_500);
    expect(store.status('cs-porto-01')).toBeUndefined();
    expect(store.draft('cs-porto-01')).toBe('Synthetic: an unrelated draft');
  });

  it('reads the linked conversations again when a reply ends with its outcome, not while it runs', async () => {
    const { store, rich } = await lab();
    store.open({ name: 'conversation', sessionId: 'cs-meals-02' });
    await flush();
    const linked = () => count(rich.calls, NANO_CLOUD_RICH_COMMANDS_V1.linked);
    const before = linked();
    await store.send('cs-meals-02', 'Synthetic: anything to follow up?');
    await vi.advanceTimersByTimeAsync(400);
    expect(store.status('cs-meals-02')?.phase).toBe('streaming');
    expect(linked(), 'nothing is read while the reply runs').toBe(before);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(store.status('cs-meals-02')).toBeUndefined();
    expect(linked()).toBe(before + 1);
  });

  it.each(['stale-fence', 'workspace-not-found', 'profile-unavailable'] as const)(
    'a rich call refused as %s asks for a fresh context without retrying the operation', async (reason) => {
    const { store, rich, onStale } = await lab();
    const owner = store.rich!;
    const search = owner.search;
    if (search === undefined) throw new Error('the policy was read');
    expect(onStale).not.toHaveBeenCalled();
    rich.refuseNext('search', reason);
    await search.submit('tacos');
    await flush();
    expect(onStale).toHaveBeenCalledTimes(1);
    expect(search.get()).toMatchObject({ status: 'failed', query: 'tacos', failure: 'stale' });
    expect(count(rich.calls, NANO_CLOUD_RICH_COMMANDS_V1.search), 'nothing is retried').toBe(1);
    // The file dialog's command is refused the same way: one more fresh context, the refusal is said, no dialog.
    rich.refuseNext('pickFiles', reason);
    await owner.pick('cs-meals-02');
    await flush();
    expect(onStale).toHaveBeenCalledTimes(2);
    expect(owner.pickFailure).toBe('stale');
    expect(owner.picking).toBeUndefined();
  });

  it('an answer of an owner that is gone asks for no fresh context: a newer owner has its own', async () => {
    const { store, rich, onStale, context } = await lab();
    const search = store.rich!.search!;
    rich.hold('search');
    const pending = search.submit('tacos');
    await flush();
    store.bind(undefined);
    rich.release('search');
    await pending;
    await flush();
    store.bind(context ?? undefined);
    await flush();
    expect(onStale).not.toHaveBeenCalled();
    expect(store.rich).toBeDefined();
  });

  it('a refused policy read stays the owner\'s failure until the person asks again; only that explicit read brings attachments and search back', async () => {
    const { store, rich, context } = await lab();
    const policies = () => count(rich.calls, NANO_CLOUD_RICH_COMMANDS_V1.policy);
    // A fresh owner of the same location, whose first policy read is refused.
    rich.refuseNext('policy', 'upstream-unavailable');
    store.bind(undefined);
    store.bind(context ?? undefined);
    await flush();
    const owner = store.rich!;
    const before = policies();
    expect(owner.policyFailure).toBe('upstream-unavailable');
    expect(owner.policy).toBeUndefined();
    expect(owner.search).toBeUndefined();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(policies(), 'never read again by itself').toBe(before);
    owner.loadPolicy();
    await flush();
    expect(policies()).toBe(before + 1);
    expect(owner.policyFailure).toBeUndefined();
    expect(owner.policy).toBeDefined();
    expect(owner.search).toBeDefined();
  });

  it('a correction outlives its running reply: after the reply ended the owner still has it with its text, and makes none by itself', async () => {
    const { store, rich } = await lab();
    store.open({ name: 'conversation', sessionId: 'cs-meals-02' });
    await flush();
    const owner = store.rich!;
    expect(owner.existingSteer('cs-meals-02'), 'nothing before a correction is started').toBeUndefined();
    await store.send('cs-meals-02', 'Synthetic: a reply to correct');
    await vi.advanceTimersByTimeAsync(300);
    const turnId = store.runningTurn('cs-meals-02');
    if (turnId === null) throw new Error('the reply runs');
    const steer = owner.steer('cs-meals-02')!;
    steer.setText('Synthetic: shorter, please');
    rich.refuseNext('steer', 'steer-not-accepted');
    await steer.submit(turnId);
    expect(steer.get()).toMatchObject({ failure: 'steer-not-accepted', text: 'Synthetic: shorter, please' });
    await vi.advanceTimersByTimeAsync(2_500);
    expect(store.runningTurn('cs-meals-02')).toBeNull();
    expect(owner.existingSteer('cs-meals-02')).toBe(steer);
    expect(steer.get().text).toBe('Synthetic: shorter, please');
    expect(owner.existingSteer('cs-porto-01')).toBeUndefined();
  });

  it('a refused attachment keeps the draft and the tray, and names the refusal', async () => {
    const { store, rich } = await lab();
    store.open({ name: 'conversation', sessionId: 'cs-meals-02' });
    await flush();
    rich.setPick([{ name: 'table.csv', size: 10 }]);
    const tray = await pickAndUpload(store, 'cs-meals-02');
    store.setDraft('cs-meals-02', 'Synthetic: refused');
    rich.refuseNext('send', 'attachment-format');
    await store.send('cs-meals-02', 'Synthetic: refused');
    expect(store.notice('cs-meals-02')).toEqual({ kind: 'failed', code: 'attachment-format' });
    expect(store.status('cs-meals-02')).toBeUndefined();
    expect(store.draft('cs-meals-02')).toBe('Synthetic: refused');
    expect(tray.get()).toHaveLength(1);
  });

  it('a temporary conversation is hidden at once and deleted when it is left', async () => {
    const { store, rich } = await lab();
    expect(store.temporaryAvailable).toBe(true);
    store.toggleTemporary();
    expect(store.rich?.temporaryActive).toBe(true);
    await store.send(NEW_CONVERSATION, 'Synthetic: temporary question');
    const route = store.route;
    if (route.name !== 'conversation') throw new Error('the temporary conversation opens');
    const temporary = route.sessionId;
    // Queued (under the location key a sign-out removes) and hidden before the list could show it.
    const queue = `piui.location.v1:cloud.temporary-chats.0:${workLocationKeyV1(store.location!)}`;
    expect(JSON.parse(localStorage.getItem(queue) ?? '[]')).toEqual([temporary]);
    expect(store.conversations.some((item) => item.id === temporary)).toBe(false);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(store.conversations.some((item) => item.id === temporary)).toBe(false);

    store.setDraft(temporary, 'Synthetic: a temporary follow-up');
    store.open({ name: 'conversation', sessionId: 'cs-meals-02' });
    await flush();
    expect(count(rich.calls, NANO_CLOUD_RICH_COMMANDS_V1.delete)).toBe(1);
    expect(rich.messagesOf(temporary)).toBeUndefined();
    expect(store.rich?.temporaryActive).toBe(false);
    expect(localStorage.getItem(queue)).toBeNull();
    // Its text goes with it, and never becomes an ordinary draft.
    expect(store.draft(temporary)).toBe('');
    expect(store.draft(NEW_CONVERSATION)).toBe('');
  });

  it('a temporary conversation\'s text is never written: a reload shows none of it, and an ordinary draft is kept', async () => {
    const { store, invoke, context } = await lab();
    const drafts = `piui.location.v1:cloud.drafts:${workLocationKeyV1(store.location!)}`;
    const stored = () => JSON.parse(localStorage.getItem(drafts) ?? '{}') as Record<string, string>;
    store.setDraft('cs-meals-02', 'Synthetic: an ordinary draft');
    store.toggleTemporary();
    store.setDraft(NEW_CONVERSATION, 'Synthetic: a temporary line');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stored()).toEqual({ 'cs-meals-02': 'Synthetic: an ordinary draft' });
    await store.send(NEW_CONVERSATION, 'Synthetic: a temporary line');
    const route = store.route;
    if (route.name !== 'conversation') throw new Error('the temporary conversation opens');
    store.setDraft(route.sessionId, 'Synthetic: a temporary follow-up');
    store.setDraft(NEW_CONVERSATION, 'Synthetic: typed in the temporary new conversation');
    store.flushDrafts();
    expect(stored()).toEqual({ 'cs-meals-02': 'Synthetic: an ordinary draft' });

    // A reload while the conversation is temporary: none of its text comes back, as an ordinary draft or otherwise.
    store.dispose();
    expect(stored()).toEqual({ 'cs-meals-02': 'Synthetic: an ordinary draft' });
    const next = new CloudConversations(createNanoCloudShellClient(invoke), { onStale: vi.fn(), rich: desktopCloudRich(createNanoCloudRichClient(invoke)) });
    expect(await next.start()).toBe(true);
    next.bind(context ?? undefined);
    next.setShown(true);
    await flush();
    expect(next.route).toEqual({ name: 'home' });
    expect(next.draft(NEW_CONVERSATION)).toBe('');
    expect(next.draft(route.sessionId)).toBe('');
    expect(next.draft('cs-meals-02')).toBe('Synthetic: an ordinary draft');
    next.dispose();
  });

  it('leaving a temporary conversation whose first send waits for its session keeps the obligation: never opened or listed, its reply stopped, deleted at the next entry', async () => {
    const { store, rich, server, context } = await lab();
    store.toggleTemporary();
    server.hold(SEND);
    const sending = store.send(NEW_CONVERSATION, 'Synthetic long question');
    await flush();
    expect(store.pendingMessage(NEW_CONVERSATION)).toBe('Synthetic long question');
    // The person leaves before the server named the session: there is nothing to delete yet.
    store.toggleTemporary();
    await flush();
    expect(store.rich?.temporaryActive).toBe(false);
    expect(store.pendingMessage(NEW_CONVERSATION), 'its text is not shown in the ordinary new conversation').toBeUndefined();
    expect(count(rich.calls, NANO_CLOUD_RICH_COMMANDS_V1.delete)).toBe(0);

    server.release(SEND);
    await sending;
    await flush();
    const queue = `piui.location.v1:cloud.temporary-chats.0:${workLocationKeyV1(store.location!)}`;
    const ids = JSON.parse(localStorage.getItem(queue) ?? '[]') as string[];
    expect(ids).toEqual([expect.stringMatching(/^cs-lab-/)]);
    const left = ids[0]!;
    expect(store.route, 'never opened').toEqual({ name: 'home' });
    expect(store.conversations.some((item) => item.id === left)).toBe(false);
    // Its reply runs: it is stopped, and the runtime does not delete a busy session.
    expect(count(server.calls, 'nano_cloud_stop_v1')).toBe(1);
    expect(count(rich.calls, NANO_CLOUD_RICH_COMMANDS_V1.delete)).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    store.refreshList();
    await flush();
    expect(store.conversations.some((item) => item.id === left)).toBe(false);
    expect(store.route).toEqual({ name: 'home' });
    expect(store.canSend(NEW_CONVERSATION)).toBe(true);

    // The next entry of the same owner deletes it.
    store.bind(undefined);
    store.bind(context ?? undefined);
    await flush();
    expect(count(rich.calls, NANO_CLOUD_RICH_COMMANDS_V1.delete)).toBe(1);
    expect(rich.messagesOf(left)).toBeUndefined();
    expect(localStorage.getItem(queue)).toBeNull();
  });

  it('leaving a temporary conversation while its reply runs stops it and the next entry deletes it', async () => {
    const { store, rich, context } = await lab();
    store.toggleTemporary();
    await store.send(NEW_CONVERSATION, 'Synthetic long question');
    const route = store.route;
    if (route.name !== 'conversation') throw new Error('the temporary conversation opens');
    const temporary = route.sessionId;
    await vi.advanceTimersByTimeAsync(300);
    store.open({ name: 'home' });
    await flush();
    // The runtime does not delete a busy session: the reply is stopped and the id stays queued.
    expect(count(rich.calls, NANO_CLOUD_RICH_COMMANDS_V1.delete)).toBe(0);
    await vi.advanceTimersByTimeAsync(2_500);
    // The next entry of the same owner (another binding of the same location) deletes what is queued.
    store.bind(undefined);
    store.bind(context ?? undefined);
    await flush();
    expect(count(rich.calls, NANO_CLOUD_RICH_COMMANDS_V1.delete)).toBe(1);
    expect(rich.messagesOf(temporary)).toBeUndefined();
  });

  it('branches at a server message: the branch opens and the source keeps its history', async () => {
    const { store, rich } = await lab();
    store.open({ name: 'conversation', sessionId: 'cs-porto-01' });
    await flush();
    const before = rich.messagesOf('cs-porto-01')!.length;
    const snapshot = store.snapshot('cs-porto-01', COPY)!;
    const control = snapshot.messageControls?.find((item) => item.actions.some((action) => action.kind === 'branch'));
    expect(control).toBeDefined();
    await store.actOnMessage('cs-porto-01', control!.id, 'branch');
    await flush();
    const route = store.route;
    if (route.name !== 'conversation') throw new Error('the branch opens');
    expect(route.sessionId).toMatch(/^sess_lab_branch/);
    expect(rich.messagesOf('cs-porto-01')).toHaveLength(before);
    expect(store.conversations.some((item) => item.id === route.sessionId)).toBe(true);
  });

  it('a side question quotes into the branch it made and opens it only from its source', async () => {
    const { store, rich } = await lab();
    store.open({ name: 'conversation', sessionId: 'cs-porto-01' });
    await flush();
    store.setDraft('cs-porto-01', 'Source draft');
    store.setDraft('cs-meals-02', 'Other draft');
    const control = () => store.snapshot('cs-porto-01', COPY)!.messageControls!.find((item) => item.actions.some((action) => action.kind === 'branch'))!.id;

    rich.refuseNext('branch', 'session-rejected');
    await store.askInBranch('cs-porto-01', control(), '> quote\n\n');
    expect(store.draft('cs-porto-01')).toBe('Source draft');
    expect(store.composerFocus).toBeUndefined();

    rich.hold('branch');
    const asked = store.askInBranch('cs-porto-01', control(), '> quote\n\n');
    await flush();
    store.open({ name: 'conversation', sessionId: 'cs-meals-02' });
    rich.release('branch');
    const unopened = (await asked)!;
    expect(unopened).toMatch(/^sess_lab_branch/);
    expect(store.route).toEqual({ name: 'conversation', sessionId: 'cs-meals-02' });
    expect(store.draft('cs-meals-02')).toBe('Other draft');
    expect(store.draft('cs-porto-01')).toBe('Source draft');
    expect(store.draft(unopened)).toContain('> quote');
    expect(store.conversations.some((item) => item.id === unopened)).toBe(true);
    expect(store.composerFocus).toBeUndefined();

    store.open({ name: 'conversation', sessionId: 'cs-porto-01' });
    await flush();
    expect(await store.askInBranch('cs-porto-01', control(), '> quote\n\n')).toBeUndefined();
    const route = store.route;
    if (route.name !== 'conversation') throw new Error('the branch opens');
    expect(route.sessionId).toMatch(/^sess_lab_branch/);
    expect(store.composerFocus).toBe(route.sessionId);
  });

  it('safe mode refuses every rich command before any Nano request', async () => {
    const { store, rich, host } = await lab();
    const requests = rich.requests.length;
    host.state.safeMode = true;
    store.open({ name: 'conversation', sessionId: 'cs-meals-02' });
    await store.rich?.pick('cs-meals-02');
    await flush();
    expect(rich.requests.length).toBe(requests);
    expect(store.rich?.pickFailure).toBe('safe-mode');
  });

  it('a desktop bootstrap whose storage is denied still binds and uses the cloud (the queue lives in memory)', async () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('denied', 'SecurityError');
      },
    });
    try {
      const { store } = await lab();
      expect(store.bound).toBe(true);
      expect(store.rich).toBeDefined();
      store.toggleTemporary();
      await store.send(NEW_CONVERSATION, 'Synthetic: denied storage');
      expect(store.route.name).toBe('conversation');
    } finally {
      Reflect.deleteProperty(globalThis, 'localStorage');
    }
  });
});
