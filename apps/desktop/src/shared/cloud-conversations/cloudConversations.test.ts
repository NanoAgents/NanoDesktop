import { describe, expect, it } from 'vitest';
import fixture from '../../../../../contracts/fixtures/unified-shell/nano-cloud-rich-v1.json';
import type { NanoCloudFileRefV1, NanoCloudLinkedV1 } from '../../../../../contracts/nano-cloud-rich-v1';
import type { NanoCloudHistoryMessageV1, NanoCloudHistoryPageV1 } from '../../../../../contracts/nano-cloud-v1';
import type { NanoEntitlementsV1 } from '../../../../../contracts/nano-server-v1';
import { PortFailure, failureCode, type FileTransferPort } from '../cloud-transfer/transferPort';
import { collectFullHistory, downloadHistoryFile, HistoryFileIndex, withServerFiles } from './historyFiles';
import { createLinkedModel, decisionsFor } from './linked';
import { createMessageControls, type ControlItem, type ControlOptions } from './messageControls';
import { withFreshContext, type CloudConversationPort, type OutgoingMessageV1, type SendResult } from './richPort';
import { createSearchModel, trimLikeHost } from './search';
import { TEMPORARY_QUEUE_KEEPS, createTemporaryModel, type TemporaryQueueStore } from './temporary';
import { createBranchModel, createOutgoing, createSteerModel, modeForSend, modeOptions, modeTabStop, nextMode } from './turnTools';

const SEARCH = fixture.policy.host.search;
const STEER = fixture.policy.host.steer;
const SESSION = fixture.steer.answerWire.sessionId;
const TURN = fixture.steer.answerWire.turnId;
const [HANDLE, OTHER] = fixture.handles.valid;

/** A deferred answer the test resolves when it wants. */
function later<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe('search', () => {
  it('sends a trimmed query once and nothing for one outside the policy', async () => {
    const queries: string[] = [];
    const search = createSearchModel({
      async search(query) {
        queries.push(query);
        return fixture.search.hostAnswer;
      },
    }, SEARCH);
    await search.submit(fixture.search.input);
    expect(queries).toEqual([fixture.search.wire.query]);
    expect(search.get()).toMatchObject({ status: 'done', query: 'quarterly report', indexing: true });
    expect(search.get().hits).toEqual(fixture.search.hostAnswer.hits);
    await search.submit('x'.repeat(SEARCH.minQueryLength - 1));
    await search.submit('x'.repeat(SEARCH.maxQueryLength + 1));
    expect(queries).toHaveLength(1);
    expect(search.get().status).toBe('too-long');
  });

  it('trims exactly what the host and the server trim: Unicode White_Space, U+0085 included and U+FEFF kept', async () => {
    // Rust `str::trim` (`char::is_whitespace`) and .NET `string.Trim()` (`char.IsWhiteSpace`): the same 25 characters.
    const whiteSpace = '\t\n\v\f\r \u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000';
    expect(whiteSpace).toHaveLength(25);
    expect(trimLikeHost(`${whiteSpace}report${whiteSpace}`)).toBe('report');
    expect(trimLikeHost('report\u0085')).toBe('report');
    // Not White_Space, though `String.prototype.trim` removes U+FEFF; a zero-width space stays too.
    expect(trimLikeHost('\ufeffreport\u200b')).toBe('\ufeffreport\u200b');
    expect('report\u0085'.trim(), 'the JavaScript trim this replaces').toBe('report\u0085');
    expect(trimLikeHost('quarterly \u0085 report')).toBe('quarterly \u0085 report');
    expect(trimLikeHost(whiteSpace)).toBe('');

    const queries: string[] = [];
    const search = createSearchModel({
      async search(query) {
        queries.push(query);
        // The host answers the query it searched: its own trim of what it received.
        return { query, hits: [], indexing: false };
      },
    }, SEARCH);
    const padded = 'x'.repeat(SEARCH.minQueryLength);
    await search.submit(`${padded}\u0085`);
    expect(queries).toEqual([padded]);
    expect(search.get()).toMatchObject({ status: 'done', query: padded, failure: null });
    // A query of only U+0085 is blank to the host: nothing is sent.
    await search.submit('\u0085\u0085');
    expect(queries).toHaveLength(1);
    expect(search.get().status).toBe('idle');
    // U+FEFF counts as a character, as the server counts it.
    await search.submit(`\ufeff${'x'.repeat(SEARCH.minQueryLength - 1)}`);
    expect(queries).toEqual([padded, `\ufeff${'x'.repeat(SEARCH.minQueryLength - 1)}`]);
  });

  it('never lets a late answer replace a newer list, an answer to another query or another owner', async () => {
    const first = later<{ query: string; hits: never[]; indexing: boolean }>();
    const second = later<{ query: string; hits: { sessionId: string; snippet: string }[]; indexing: boolean }>();
    const answers = [first.promise, second.promise];
    const search = createSearchModel({ search: () => answers.shift()! }, SEARCH);
    const a = search.submit('quarterly');
    const b = search.submit('report');
    second.resolve({ query: 'report', hits: [{ sessionId: SESSION, snippet: 'report' }], indexing: false });
    await b;
    first.resolve({ query: 'quarterly', hits: [], indexing: false });
    await a;
    expect(search.get()).toMatchObject({ status: 'done', query: 'report' });
    expect(search.get().hits).toHaveLength(1);

    const echo = createSearchModel({ search: async () => ({ query: 'other', hits: [], indexing: false }) }, SEARCH);
    await echo.submit('report');
    expect(echo.get()).toMatchObject({ status: 'failed', failure: 'invalid-answer', hits: [] });

    const gone = later<{ query: string; hits: never[]; indexing: boolean }>();
    const disposed = createSearchModel({ search: () => gone.promise }, SEARCH);
    const pending = disposed.submit('report');
    disposed.dispose();
    gone.resolve({ query: 'report', hits: [], indexing: false });
    await pending;
    expect(disposed.get().status).toBe('searching');
  });

  it('ends a search refused stale while its model lives instead of leaving it pending; only an explicit submission searches again', async () => {
    const queries: string[] = [];
    const answers: (Error | { query: string; hits: never[]; indexing: boolean })[] = [new PortFailure('stale'), { query: 'report', hits: [], indexing: false }];
    const search = createSearchModel({
      async search(query) {
        queries.push(query);
        const next = answers.shift()!;
        if (next instanceof Error) throw next;
        return next;
      },
    }, SEARCH);
    await search.submit('report');
    // The host refused the owner's fence: the search is over, and nothing is asked again by itself.
    expect(search.get()).toMatchObject({ status: 'failed', query: 'report', failure: 'stale', hits: [] });
    expect(queries).toEqual(['report']);
    await search.submit('report');
    expect(search.get()).toMatchObject({ status: 'done', query: 'report', failure: null });
    expect(queries).toEqual(['report', 'report']);
  });
});

describe('fresh context', () => {
  /** A port whose every call is refused `unknown` unless the test answers it. */
  function portOf(answers: Partial<Omit<CloudConversationPort, 'owner' | 'transfer'>> & { readonly transfer?: Partial<FileTransferPort> } = {}): CloudConversationPort {
    const refuse = async (): Promise<never> => Promise.reject(new PortFailure('unknown'));
    const { transfer, ...calls } = answers;
    return {
      owner: 'owner-a',
      policy: refuse,
      steer: refuse,
      search: refuse,
      deleteConversation: refuse,
      branch: refuse,
      linked: refuse,
      decideLinked: refuse,
      history: refuse,
      send: refuse,
      ...calls,
      transfer: { pick: refuse, uploadStep: refuse, cancelUpload: refuse, release: refuse, save: refuse, ...transfer },
    };
  }
  const codeOf = (call: Promise<unknown>): Promise<string> => call.then(() => 'answered', failureCode);

  it('asks its owner for a fresh context once for each call refused stale, and passes every answer and other refusal unchanged', async () => {
    let asked = 0;
    const answer = { query: 'report', hits: [], indexing: false };
    const port = withFreshContext(portOf({
      search: async () => answer,
      linked: async () => Promise.reject(new PortFailure('stale')),
      decideLinked: async () => Promise.reject(new PortFailure('proposal-closed')),
      transfer: { pick: async () => Promise.reject(new PortFailure('stale')), release: async () => 2 },
    }), () => {
      asked += 1;
    });
    expect(port.owner).toBe('owner-a');
    await expect(port.search('report', null)).resolves.toBe(answer);
    expect(await codeOf(port.decideLinked(1, 'accept'))).toBe('proposal-closed');
    expect(await codeOf(port.policy())).toBe('unknown');
    expect(asked, 'no refusal of the owner\'s fence yet').toBe(0);
    // The refusal still reaches the caller as `stale`: nothing is retried, the fresh context is only asked for.
    expect(await codeOf(port.linked())).toBe('stale');
    expect(asked).toBe(1);
    expect(await codeOf(port.transfer.pick())).toBe('stale');
    expect(asked).toBe(2);
    await expect(port.transfer.release(['a', 'b'])).resolves.toBe(2);
    expect(asked).toBe(2);
  });
});

describe('temporary conversations', () => {
  function memory(): TemporaryQueueStore & { readonly data: Map<string, readonly string[]> } {
    const data = new Map<string, readonly string[]>();
    return { data, read: (key) => data.get(key) ?? [], write: (key, ids) => void data.set(key, [...ids]) };
  }
  const empty = { sessionId: null, replyRunning: false, hasDraft: false, available: true };

  function setup(outcomes: (string | Error)[] = []) {
    const deleted: string[] = [];
    const stopped: string[] = [];
    const store = memory();
    const model = createTemporaryModel({
      port: {
        async deleteConversation(sessionId) {
          deleted.push(sessionId);
          const next = outcomes.shift() ?? 'deleted';
          if (next instanceof Error) throw next;
          return next as 'deleted';
        },
      },
      store,
      key: 'owner:0',
      stopReply: async (sessionId) => void stopped.push(sessionId),
    });
    return { deleted, stopped, store, model };
  }

  it('starts only in a new empty conversation', () => {
    const { model } = setup();
    for (const context of [{ ...empty, sessionId: SESSION }, { ...empty, replyRunning: true }, { ...empty, hasDraft: true }, { ...empty, available: false }]) {
      expect(model.start(context)).toBe(false);
    }
    expect(model.start(empty)).toBe(true);
    expect(model.canStart(empty)).toBe(false);
  });

  it('queues the session before anything else, hides it, and deletes it on leaving', async () => {
    const { model, store, deleted } = setup();
    model.start(empty);
    const conversation = model.conversation()!;
    expect(model.remember(SESSION, conversation)).toBe('kept');
    expect(model.remember(SESSION.toUpperCase(), conversation)).toBe('known');
    expect(store.data.get('owner:0')).toEqual([SESSION]);
    expect(model.isHidden(SESSION)).toBe(true);
    await expect(model.leave(false)).resolves.toBe('deleted');
    expect(deleted).toEqual([SESSION]);
    expect(store.data.get('owner:0')).toEqual([]);
    expect(model.isHidden(SESSION)).toBe(true);
    await expect(model.leave(false)).resolves.toBe('none');
  });

  it('stops a running reply and keeps the id queued instead of deleting a busy session', async () => {
    const { model, store, deleted, stopped } = setup();
    model.start(empty);
    model.remember(SESSION, model.conversation()!);
    await expect(model.leave(true)).resolves.toBe('queued');
    expect(stopped).toEqual([SESSION]);
    expect(deleted).toEqual([]);
    expect(store.data.get('owner:0')).toEqual([SESSION]);
  });

  it('keeps an unconfirmed or refused delete queued and deletes leftovers once at the next entry', async () => {
    const { model, store, deleted } = setup(['unconfirmed', new PortFailure('turn-busy'), 'already-gone', 'deleted']);
    store.write('owner:0', ['sess_left01', 'sess_left02']);
    model.start(empty);
    model.remember(SESSION, model.conversation()!);
    await expect(model.leave(false)).resolves.toBe('queued');
    expect(store.data.get('owner:0')).toEqual(['sess_left01', 'sess_left02', SESSION]);
    await model.cleanUpLeftovers();
    await model.cleanUpLeftovers();
    expect(deleted).toEqual([SESSION, 'sess_left01', 'sess_left02', SESSION]);
    expect(store.data.get('owner:0')).toEqual(['sess_left01']);
  });

  it('skips the current temporary session among leftovers and keeps the web bound of the queue', async () => {
    const { model, store, deleted } = setup();
    store.write('owner:0', Array.from({ length: TEMPORARY_QUEUE_KEEPS }, (_, index) => `sess_old${index}`));
    model.start(empty);
    model.remember(SESSION, model.conversation()!);
    expect(store.data.get('owner:0')).toHaveLength(TEMPORARY_QUEUE_KEEPS);
    expect(store.data.get('owner:0')?.at(-1)).toBe(SESSION);
    const ids = store.data.get('owner:0')!;
    store.write('owner:0', [SESSION]);
    await model.cleanUpLeftovers();
    expect(deleted).toEqual([]);
    expect(ids[0]).toBe('sess_old1');
  });

  it('dispatches nothing once its owner is gone', async () => {
    const { model, deleted } = setup();
    model.start(empty);
    model.remember(SESSION, model.conversation()!);
    model.dispose();
    await expect(model.leave(false)).resolves.toBe('none');
    await model.cleanUpLeftovers();
    expect(deleted).toEqual([]);
    expect(model.remember('sess_late01', 1)).toBe('known');
  });

  it('keeps the obligation of a first send left before its session was named, and gives that session to no later start', async () => {
    const { model, store, deleted, stopped } = setup();
    model.start(empty);
    const first = model.conversation()!;
    // Left while the first send still waits for its session: nothing to delete yet.
    await expect(model.leave(false)).resolves.toBe('none');
    expect(model.conversation()).toBeNull();
    // A later temporary conversation is another conversation.
    model.start(empty);
    const second = model.conversation()!;
    expect(second).not.toBe(first);

    // The first send's answer names its session now: queued and hidden at once, and not the open conversation's.
    expect(model.remember(SESSION, first)).toBe('left');
    expect(store.data.get('owner:0')).toEqual([SESSION]);
    expect(model.isHidden(SESSION)).toBe(true);
    expect(model.get()).toMatchObject({ active: true, sessionId: null });
    expect(model.remember(SESSION, first)).toBe('known');
    expect(model.remember(SESSION, second), 'a left session never becomes a later conversation\'s').toBe('known');

    // Left as a conversation is left: its running reply is stopped and the id stays queued, once.
    await expect(model.leaveNamed(SESSION, true)).resolves.toBe('queued');
    expect(stopped).toEqual([SESSION]);
    expect(deleted).toEqual([]);
    expect(store.data.get('owner:0')).toEqual([SESSION]);
    await expect(model.leaveNamed(SESSION, false)).resolves.toBe('none');
    await expect(model.leaveNamed('sess_other01', false), 'only a session `remember` found left').resolves.toBe('none');
    expect(deleted).toEqual([]);
  });

  it('deletes a left first send\'s session when its reply is not running, also after the person left every temporary conversation', async () => {
    const { model, store, deleted } = setup();
    model.start(empty);
    const first = model.conversation()!;
    await model.leave(false);
    expect(model.remember(SESSION, first)).toBe('left');
    expect(model.get()).toMatchObject({ active: false, sessionId: null });
    await expect(model.leaveNamed(SESSION, false)).resolves.toBe('deleted');
    expect(deleted).toEqual([SESSION]);
    expect(store.data.get('owner:0')).toEqual([]);
    expect(model.isHidden(SESSION)).toBe(true);
  });

  it('hides every queued session at once, before the first deletion is answered', async () => {
    const held = later<'deleted'>();
    const deleted: string[] = [];
    const store = memory();
    const leftovers = ['sess_left01', 'sess_left02', 'sess_left03'];
    store.write('owner:0', leftovers);
    const model = createTemporaryModel({
      port: {
        deleteConversation(sessionId) {
          deleted.push(sessionId);
          return sessionId === 'sess_left01' ? held.promise : Promise.resolve('deleted' as const);
        },
      },
      store,
      key: 'owner:0',
      stopReply: async () => undefined,
    });
    const views: (readonly string[])[] = [];
    model.subscribe((view) => views.push([...view.hidden]));
    views.length = 0;

    const cleaning = model.cleanUpLeftovers();
    // The first deletion waits for its answer; every queued session already left the list, in one change.
    expect(deleted).toEqual(['sess_left01']);
    expect(leftovers.map((id) => model.isHidden(id))).toEqual([true, true, true]);
    expect(views).toEqual([leftovers]);
    held.resolve('deleted');
    await cleaning;
    expect(deleted).toEqual(leftovers);
    expect(store.data.get('owner:0')).toEqual([]);
  });

  it('writes nothing for a deletion answered after its owner was disposed: an erased queue is not written again', async () => {
    const held = later<'deleted'>();
    const data = new Map<string, readonly string[]>([['owner:0', ['sess_left01', 'sess_left02']]]);
    const writes: (readonly string[])[] = [];
    const model = createTemporaryModel({
      port: { deleteConversation: () => held.promise },
      store: { read: (key) => data.get(key) ?? [], write: (key, ids) => void (writes.push([...ids]), data.set(key, [...ids])) },
      key: 'owner:0',
      stopReply: async () => undefined,
    });
    const cleaning = model.cleanUpLeftovers();
    model.dispose();
    // The account's verified sign-out erased the queue while the deletion was waiting.
    data.delete('owner:0');
    held.resolve('deleted');
    await cleaning;
    expect(data.has('owner:0')).toBe(false);
    expect(writes, 'the late answer of a disposed model is dropped').toEqual([]);
  });
});

describe('message controls', () => {
  const user: ControlItem = { blockId: 'b1', kind: 'user', text: 'Here is the table', messageId: 41, interrupted: false, undelivered: false };
  const answer: ControlItem = { blockId: 'b2', kind: 'assistant', text: 'Done', messageId: 42, interrupted: false, undelivered: false };
  const options: ControlOptions = { sending: false, replyCanStart: true, canBranch: true, branchingBlockId: null, copiedBlockId: null };
  const kinds = (controls: { actions: { kind: string }[] }[]) => controls.map((control) => control.actions.map((action) => action.kind));

  it('offers the web footer actions', () => {
    const controls = createMessageControls();
    expect(kinds(controls.controlsFor([user, answer], options))).toEqual([['copy', 'edit', 'branch'], ['copy', 'branch', 'repeat']]);
    expect(kinds(controls.controlsFor([user, answer], { ...options, sending: true }))).toEqual([['copy', 'branch']]);
    expect(kinds(controls.controlsFor([user, { ...answer, interrupted: true }], options))).toEqual([['copy', 'edit', 'branch'], ['copy', 'branch', 'refresh']]);
    expect(kinds(controls.controlsFor([user, { ...answer, kind: 'error', text: '' }], { ...options, canBranch: false }))).toEqual([['copy', 'edit'], ['repeat']]);
    expect(kinds(controls.controlsFor([user, { ...answer, undelivered: true, messageId: null }], options))).toEqual([['copy', 'edit', 'branch'], ['copy']]);
    expect(kinds(controls.controlsFor([{ ...user, kind: 'tool' }], options))).toEqual([]);
    const branching = controls.controlsFor([user, answer], { ...options, branchingBlockId: 'b2' });
    expect(branching[0].actions.find((action) => action.kind === 'branch')).toEqual({ kind: 'branch', disabled: true, busy: false });
    expect(branching[1].actions.find((action) => action.kind === 'branch')).toEqual({ kind: 'branch', disabled: true, busy: true });
  });

  it('binds ids to the exact message and resolves only what is offered now', () => {
    const controls = createMessageControls();
    const [first] = controls.controlsFor([user, answer], options);
    expect(controls.controlsFor([user, answer], options)[0].id).toBe(first.id);
    const changed = { ...user, text: 'Here is the new table' };
    const [second] = controls.controlsFor([changed, answer], options);
    expect(second.id).not.toBe(first.id);
    expect(controls.resolve(first.id, 'edit', [changed, answer], options)).toBeUndefined();
    expect(controls.resolve(second.id, 'edit', [changed, answer], options)).toEqual({ kind: 'edit', text: 'Here is the new table' });
    const repeat = controls.controlsFor([changed, answer], options)[1];
    expect(controls.resolve(repeat.id, 'repeat', [changed, answer], options)).toEqual({ kind: 'repeat', prompt: 'Here is the new table' });
    expect(controls.resolve(repeat.id, 'branch', [changed, answer], { ...options, branchingBlockId: 'b1' })).toBeUndefined();
    expect(controls.resolve(repeat.id, 'branch', [changed, answer], options)).toEqual({ kind: 'branch', blockId: 'b2', messageId: 42 });
    expect(controls.resolve(repeat.id, 'repeat', [changed, answer], { ...options, replyCanStart: false })).toBeUndefined();
  });
});

describe('linked suggestions', () => {
  const [proposal, child] = fixture.linked.hostAnswer.linked as NanoCloudLinkedV1[];
  const live = { ...child, id: 9, state: 'running' };

  it('offers accept or dismiss for a proposal, stop for a live conversation and nothing by default', () => {
    expect(decisionsFor(proposal)).toEqual(['accept', 'dismiss']);
    expect(decisionsFor(live)).toEqual(['stop']);
    expect(decisionsFor(child)).toEqual([]);
  });

  it('decides only explicitly, once at a time, and never repeats an unconfirmed decision', async () => {
    const decided: string[] = [];
    let reads = 0;
    const decision = later<{ outcome: 'unconfirmed' }>();
    const model = createLinkedModel({
      async linked() {
        reads += 1;
        return reads === 1
          ? { linked: [proposal, child, live], activeSessionIds: [SESSION], wakePending: false }
          : { linked: [{ ...proposal, state: 'queued' }, child, live], activeSessionIds: [SESSION], wakePending: false };
      },
      decideLinked(id, value) {
        decided.push(`${id}:${value}`);
        return decision.promise;
      },
    });
    await model.refresh();
    expect(reads).toBe(1);
    expect(model.suggestionsOf(SESSION)).toHaveLength(3);
    await expect(model.decide(child.id, 'accept')).resolves.toBe(false);
    const pending = model.decide(proposal.id, 'accept');
    await expect(model.decide(proposal.id, 'dismiss')).resolves.toBe(false);
    expect(model.get().deciding.get(proposal.id)).toBe('accept');
    decision.resolve({ outcome: 'unconfirmed' });
    await pending;
    expect(decided).toEqual([`${proposal.id}:accept`]);
    expect(reads).toBe(2);
    expect(model.get().unconfirmed.size).toBe(0);
    expect(model.get().items[0].state).toBe('queued');
  });

  it('shows a refusal and reads the list again when the proposal is closed', async () => {
    let reads = 0;
    const model = createLinkedModel({
      linked: async () => ({ linked: reads++ === 0 ? [proposal] : [], activeSessionIds: [], wakePending: false }),
      decideLinked: async () => Promise.reject(new PortFailure('proposal-closed')),
    });
    await model.refresh();
    await model.decide(proposal.id, 'dismiss');
    expect(model.get().refused.get(proposal.id)).toBe('proposal-closed');
    expect(model.get().items).toEqual([]);
  });

  it('ends a read or a decision refused stale while the model lives instead of leaving it pending; the decision can be made again', async () => {
    const decided: string[] = [];
    let reads = 0;
    const model = createLinkedModel({
      async linked() {
        reads += 1;
        if (reads === 2) throw new PortFailure('stale');
        return { linked: [proposal], activeSessionIds: [], wakePending: false };
      },
      async decideLinked(id, value) {
        decided.push(`${id}:${value}`);
        throw new PortFailure('stale');
      },
    });
    await model.refresh();
    await model.decide(proposal.id, 'accept');
    // The host refused the fence before any request: nothing was decided, and the buttons are offered again.
    expect(model.get().deciding.has(proposal.id)).toBe(false);
    expect(model.get().refused.get(proposal.id)).toBe('stale');
    expect(decided).toEqual([`${proposal.id}:accept`]);
    expect(reads, 'a refused decision reads nothing by itself').toBe(1);
    await model.refresh();
    expect(model.get()).toMatchObject({ loading: false, failure: 'stale' });
    expect(model.get().items).toEqual([proposal]);
    await expect(model.decide(proposal.id, 'accept')).resolves.toBe(true);
    expect(decided).toHaveLength(2);
  });
});

describe('modes, corrections, branches and one outgoing message', () => {
  const entitlements = {
    modes: [
      { id: 'auto', name: 'Auto', tier: 'mixed', available: true, lockedReason: null, costHint: '≈ 2', contextWindow: null },
      { id: 'smart', name: 'Smart', tier: 'paid', available: false, lockedReason: 'plan', costHint: '$', contextWindow: null },
    ],
  } as unknown as NanoEntitlementsV1;

  it('offers only the modes of the entitlements and never a price', () => {
    expect(modeOptions(null, null)).toEqual([]);
    const options = modeOptions(entitlements, 'auto');
    expect(options).toEqual([
      { id: 'auto', name: 'Auto', available: true, lockedReason: null, selected: true },
      { id: 'smart', name: 'Smart', available: false, lockedReason: 'plan', selected: false },
    ]);
    expect(JSON.stringify(options)).not.toContain('costHint');
    expect(modeForSend(entitlements, null)).toEqual({ ok: true, model: null });
    expect(modeForSend(entitlements, 'auto')).toEqual({ ok: true, model: 'auto' });
    expect(modeForSend(entitlements, 'smart')).toEqual({ ok: false, code: 'mode-locked' });
    expect(modeForSend(null, 'auto')).toEqual({ ok: false, code: 'mode-locked' });
  });

  it('keeps one keyboard stop among the modes: the selected one while available, else an available one, and selects nothing by itself', () => {
    const three = {
      modes: [
        { id: 'auto', name: 'Auto', tier: 'mixed', available: true, lockedReason: null, costHint: null, contextWindow: null },
        { id: 'smart', name: 'Smart', tier: 'paid', available: false, lockedReason: 'credits', costHint: null, contextWindow: null },
        { id: 'fast', name: 'Fast', tier: 'paid', available: true, lockedReason: null, costHint: null, contextWindow: null },
      ],
    } as unknown as NanoEntitlementsV1;
    // Smart was picked, then the entitlements locked it: it stays selected, and a send naming it is refused.
    const locked = modeOptions(three, 'smart');
    expect(locked.filter((mode) => mode.selected).map((mode) => mode.id)).toEqual(['smart']);
    expect(modeForSend(three, 'smart')).toEqual({ ok: false, code: 'mode-locked' });
    expect(modeTabStop(locked), 'the keyboard reaches an available mode').toBe('auto');
    expect(locked.filter((mode) => mode.selected).map((mode) => mode.id), 'reaching it selects nothing').toEqual(['smart']);
    expect(modeTabStop(modeOptions(three, 'fast'))).toBe('fast');
    expect(modeTabStop(modeOptions(three, null))).toBe('auto');
    const none = { modes: three.modes.map((mode) => ({ ...mode, available: false, lockedReason: 'credits' })) } as unknown as NanoEntitlementsV1;
    expect(modeTabStop(modeOptions(none, 'smart'))).toBeUndefined();
    expect(modeTabStop([])).toBeUndefined();

    // An arrow key moves among the available modes from the focused one; a locked mode is passed over.
    expect(nextMode(locked, 'auto', 1)).toBe('fast');
    expect(nextMode(locked, 'fast', 1)).toBe('auto');
    expect(nextMode(locked, 'auto', -1)).toBe('fast');
    // From no focused mode (or the locked one) it starts at the keyboard stop.
    expect(nextMode(locked, undefined, 1)).toBe('fast');
    expect(nextMode(locked, 'smart', -1)).toBe('fast');
    expect(nextMode(modeOptions(none, 'smart'), 'smart', 1)).toBeUndefined();
  });

  it('steers once and keeps an unconfirmed or refused correction for the user', async () => {
    const sent: string[] = [];
    const outcomes: unknown[] = [{ outcome: 'unconfirmed' }, new PortFailure('steer-not-accepted'), fixture.steer.hostAnswer];
    const steer = createSteerModel({
      async steer(turnId, text) {
        sent.push(`${turnId}:${text}`);
        const next = outcomes.shift();
        if (next instanceof Error) throw next;
        return next as never;
      },
    }, STEER);
    steer.setText(fixture.steer.input);
    await steer.submit(TURN);
    expect(steer.get()).toMatchObject({ result: 'unconfirmed', text: fixture.steer.input });
    await steer.submit(TURN);
    expect(steer.get()).toMatchObject({ failure: 'steer-not-accepted', text: fixture.steer.input });
    await steer.submit(TURN);
    expect(steer.get()).toMatchObject({ result: 'steered', text: '' });
    expect(sent).toHaveLength(3);
    steer.setText('x'.repeat(STEER.maxTextLength + 1));
    await steer.submit(TURN);
    expect(steer.get().failure).toBe('too-long');
    expect(sent).toHaveLength(3);
  });

  it('branches once per owner, leaves the source alone and does not create an unconfirmed branch again', async () => {
    const calls: string[] = [];
    const answer = later<{ outcome: 'branched'; branch: typeof fixture.branch.hostAnswer.branch }>();
    const port: Pick<CloudConversationPort, 'branch'> = {
      branch(sessionId, messageId) {
        calls.push(`${sessionId}:${messageId}`);
        return calls.length === 1 ? answer.promise : Promise.resolve({ outcome: 'unconfirmed' as const });
      },
    };
    const branches = createBranchModel(port);
    const first = branches.branch(SESSION, 'b1', 41);
    expect(branches.get()).toBe('b1');
    await expect(branches.branch(SESSION, 'b2', 42)).resolves.toEqual({ kind: 'not-sent' });
    answer.resolve({ outcome: 'branched', branch: fixture.branch.hostAnswer.branch });
    await expect(first).resolves.toEqual({ kind: 'branched', branch: fixture.branch.hostAnswer.branch });
    expect(fixture.branch.hostAnswer.branch.parentSessionId).toBe(SESSION);
    await expect(branches.branch(SESSION, 'b1', 41)).resolves.toEqual({ kind: 'unconfirmed' });
    expect(calls).toEqual([`${SESSION}:41`, `${SESSION}:41`]);
    expect(branches.get()).toBeNull();
  });

  it('keeps one identity for every explicit retry and releases the files once the server has the message', async () => {
    const released: string[][] = [];
    const sends: OutgoingMessageV1[] = [];
    const outcomes: (SendResult | Error)[] = [
      { outcome: 'interrupted' },
      { outcome: 'busy' },
      { outcome: 'streaming', streamId: 'str_synthetic01', turnId: TURN, sessionId: null },
    ];
    const transfer = { release: async (files: readonly string[]) => released.push([...files]) } as unknown as FileTransferPort;
    const message: OutgoingMessageV1 = { clientMessageId: 'cm_synthetic01', sessionId: null, message: 'Here is the table', model: null, files: [HANDLE, OTHER] };
    const outgoing = createOutgoing({
      async send(sent) {
        sends.push(sent);
        const next = outcomes.shift()!;
        if (next instanceof Error) throw next;
        return next;
      },
      transfer,
    }, message);
    await outgoing.send();
    expect(outgoing.get()).toMatchObject({ status: 'interrupted', retryable: true });
    await outgoing.send();
    await outgoing.send();
    await outgoing.send();
    expect(sends).toEqual([message, message, message]);
    expect(released).toEqual([[HANDLE, OTHER]]);
    expect(outgoing.get()).toMatchObject({ status: 'streaming', retryable: false });
  });

  it('discard during a send releases after the reply and cannot revive a retry', async () => {
    const released: string[][] = [];
    const transfer = { release: async (files: readonly string[]) => released.push([...files]) } as unknown as FileTransferPort;
    const message: OutgoingMessageV1 = { clientMessageId: 'cm_late', sessionId: SESSION, message: '', model: 'auto', files: [HANDLE] };
    let settle!: () => void;
    const wait = new Promise<void>((resolve) => { settle = resolve; });
    const outgoing = createOutgoing({ send: async () => { await wait; throw new PortFailure('offline'); }, transfer }, message);
    const sending = outgoing.send();
    await outgoing.discard();
    expect(released).toEqual([]);
    settle();
    await sending;
    expect(released).toEqual([[HANDLE]]);
    expect(outgoing.get().retryable).toBe(false);
    await expect(outgoing.send()).resolves.toBeUndefined();
  });

  it('ends an identity whose files changed and releases them only when discarded', async () => {
    const released: string[][] = [];
    const transfer = { release: async (files: readonly string[]) => released.push([...files]) } as unknown as FileTransferPort;
    const message: OutgoingMessageV1 = { clientMessageId: 'cm_synthetic02', sessionId: SESSION, message: '', model: 'auto', files: [HANDLE] };
    const outgoing = createOutgoing({ send: async () => Promise.reject(new PortFailure('attachment-changed')), transfer }, message);
    await outgoing.send();
    expect(outgoing.get()).toMatchObject({ status: 'refused', failure: 'attachment-changed', retryable: false });
    await expect(outgoing.send()).resolves.toBeUndefined();
    expect(released).toEqual([]);
    await outgoing.discard();
    await outgoing.discard();
    expect(released).toEqual([[HANDLE]]);
  });
});

describe('full history and history files', () => {
  const message = (id: number): NanoCloudHistoryMessageV1 => ({
    id, role: id % 2 === 0 ? 'assistant' : 'user', content: `m${id}`, reasoning: null, timestampUtc: null, finishReason: null, toolName: null, toolSteps: [], attachments: [],
  });
  const page = (offset: number, ids: number[], hasOlder: boolean, sessionId = SESSION): NanoCloudHistoryPageV1 => ({ sessionId, offset, hasOlder, messages: ids.map(message) });

  it('reads every page backwards, keeps each message once and leaves the order oldest first', async () => {
    const requests: unknown[] = [];
    const pages = [page(4, [5, 6, 7], true), page(2, [3, 4, 5], true), page(0, [1, 2], false)];
    const refs: NanoCloudFileRefV1[] = [{ message: 1, attachment: 0, file: HANDLE, document: null, source: null }];
    const collected = await collectFullHistory({
      async history(sessionId, request) {
        requests.push(request);
        return { page: pages.shift()!, files: pages.length === 2 ? refs : [] };
      },
    }, SESSION, 2, () => true);
    expect(requests).toEqual([{}, { offset: 2, limit: 2 }, { offset: 0, limit: 2 }]);
    expect(collected.map((entry) => entry.message.id)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(collected.find((entry) => entry.message.id === 6)?.files).toEqual(refs);
  });

  it('stops when the owner changes, the page is of another session or paging does not advance', async () => {
    let current = true;
    const owner = collectFullHistory({
      async history() {
        current = false;
        return { page: page(2, [3], true), files: [] };
      },
    }, SESSION, 2, () => current);
    await expect(owner).rejects.toMatchObject({ code: 'stale' });
    await expect(collectFullHistory({ history: async () => ({ page: page(0, [1], false, 'sess_other01'), files: [] }) }, SESSION, 2, () => true))
      .rejects.toMatchObject({ code: 'invalid-answer' });
    await expect(collectFullHistory({ history: async () => ({ page: page(4, [5], true), files: [] }) }, SESSION, 2, () => true))
      .rejects.toMatchObject({ code: 'invalid-answer' });
    const aborted = new AbortController();
    aborted.abort();
    await expect(collectFullHistory({ history: async () => ({ page: page(0, [1], false), files: [] }) }, SESSION, 2, () => true, aborted.signal))
      .rejects.toBeDefined();
  });

  it('offers a download only for an attachment with a server file and saves through the transfer port', async () => {
    const index = new HistoryFileIndex().add(
      [
        { message: 0, attachment: 0, file: HANDLE, document: OTHER, source: 'Hermes workspace' },
        { message: 0, attachment: 1, file: null, document: null, source: null },
      ],
      (m, a) => JSON.stringify(['attachment', m, a]),
    );
    const shown = [
      { id: JSON.stringify(['attachment', 0, 0]), blockId: 'b', label: 'report.docx', detail: 'Cannot be opened yet', unavailable: true, downloadable: false },
      { id: JSON.stringify(['attachment', 0, 1]), blockId: 'b', label: 'remote.png', presentation: 'image' as const },
    ];
    expect(withServerFiles(shown, index)).toEqual([{ id: shown[0].id, blockId: 'b', label: 'report.docx', downloadable: true }, shown[1]]);
    expect(index.documentOf(shown[0].id)).toBe(OTHER);
    const saved: string[] = [];
    const transfer = { save: async (file: string) => (saved.push(file), { outcome: 'saved' as const, bytes: 3 }) };
    await expect(downloadHistoryFile(transfer, index, shown[0].id)).resolves.toEqual({ outcome: 'saved', bytes: 3 });
    await expect(downloadHistoryFile(transfer, index, shown[1].id)).rejects.toMatchObject({ code: 'file-not-found' });
    expect(saved).toEqual([HANDLE]);
  });
});
