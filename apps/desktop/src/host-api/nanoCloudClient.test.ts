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
// D35 · cloud graphs client (graphs@1): the contract tests of nanoCloudGraphs{Client,Port,Wire}, kept with
// the cloud client's existing test instead of a new test file.
import fixture from '../../../../contracts/fixtures/unified-shell/nano-cloud-graphs-v1.json';
import type { GraphCloudRunV1, GraphExecutionStateV1 } from '../../../../contracts/graph-execution-v1';
import type { HostFenceV1 } from '../../../../contracts/work-location-v1';
import { projectExecution } from '../shared/graph/cloudExecution';
import { accepts } from '../shared/location/workLocation';
import {
  NANO_CLOUD_GRAPHS_ERROR_COPY,
  NanoCloudGraphsOperationError,
  createNanoCloudGraphsClient,
  fencedNanoCloudGraphsPort,
  refusedForCertain,
  type NanoCloudGraphsClient,
  type NanoCloudGraphsPort,
} from './nanoCloudGraphsClient';
import {
  NANO_CLOUD_GRAPHS_COMMANDS_V1,
  NANO_CLOUD_GRAPHS_EFFECT_ERRORS_V1,
  NANO_CLOUD_GRAPH_ACTIONS_V1,
  createNanoCloudGraphIdentity,
  decodeNanoCloudGraphsAnswer,
  decodeNanoCloudGraphsError,
  isNanoCloudGraphId,
  type NanoCloudGraphsAnswerCommandV1,
} from './nanoCloudGraphsWire';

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
  return requestFence(hostFence(context.location, context.accountGeneration, context.custodyStamp), ownerGeneration);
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
      custodyStamp: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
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
      args: { request: { fence: { location: fence.location, accountGeneration: 0, custodyStamp: fence.custodyStamp } } },
    });
    expect(JSON.stringify(calls)).not.toContain('ownerGeneration');
    expect(answer.fence).toEqual({ location: fence.location, accountGeneration: 0, custodyStamp: fence.custodyStamp });
    expect(answer.conversations.map((item) => item.id)).toEqual(['cs-porto-01', 'cs-meals-02']);
  });

  it('reads a history page with its bounds', async () => {
    const { client, calls } = setup();
    const fence = await fenceOf(client);
    const answer = await client.history(fence, 'cs-meals-02', { offset: 1, limit: 2 });
    expect(calls.at(-1)?.args).toEqual({ request: { fence: { location: fence.location, accountGeneration: 0, custodyStamp: fence.custodyStamp }, sessionId: 'cs-meals-02', offset: 1, limit: 2 } });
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
    const fence = requestFence({ location: '["cloud","usr_synthetic01","ws_synthetic01","prf_101"]', accountGeneration: 0, custodyStamp: 'AAAAAAAAAAAAAAAAAAAAAA' }, 1);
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
    expect(frames.every((frame) => frame.fence.location === fence.location && frame.fence.accountGeneration === 0 && frame.fence.custodyStamp === fence.custodyStamp)).toBe(true);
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
    const fence = { location: '["cloud","usr_synthetic01","ws_synthetic01","prf_101"]', accountGeneration: 0, custodyStamp: 'AAAAAAAAAAAAAAAAAAAAAA' };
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

// ---------------------------------------------------------------------------------------------------
// D35 · cloud graphs client (contracts/nano-cloud-graphs-v1.ts and its shared fixture with Rust).
// One outer block keeps its helpers apart from the cloud client's helpers above.
// ---------------------------------------------------------------------------------------------------

describe('nano cloud graphs client (graphs@1)', () => {
  type Command = NanoCloudGraphsAnswerCommandV1;
  type Request = Record<string, unknown>;
  type Exchange = (typeof fixture.exchanges)[number];

  const STAMP = 'AAAAAAAAAAAAAAAAAAAAAA';
  const HOST: HostFenceV1 = { ...(fixture.fence as HostFenceV1), custodyStamp: STAMP };
  const FENCE: RequestFenceV1 = requestFence(HOST, 7);
  const COMMANDS = Object.keys(NANO_CLOUD_GRAPHS_COMMANDS_V1) as Command[];
  const OTHER_ACCOUNT: HostFenceV1 = { location: '["cloud","usr_synthetic02","ws_synthetic01","prf_synthetic01"]', accountGeneration: 4, custodyStamp: 'BBBBBBBBBBBBBBBBBBBBBB' };
  const OTHER_WORKSPACE: HostFenceV1 = { location: '["cloud","usr_synthetic01","ws_synthetic02","prf_synthetic01"]', accountGeneration: 3, custodyStamp: 'CCCCCCCCCCCCCCCCCCCCCC' };

  /** The request keys a WebView caller can express for each command (the fence is added by the builder). */
  const INPUT_KEYS: Readonly<Record<Command, readonly string[]>> = {
    capabilities: [],
    list: [],
    read: ['draftId'],
    save: ['draftId', 'expectedRevision', 'document'],
    preflight: ['draftId', 'draftRevision'],
    runs: ['draftId'],
    run: ['runId'],
    start: ['runId', 'commandId', 'draftId', 'draftRevision', 'inputs'],
    command: ['runId', 'commandId', 'expectedRevision', 'action'],
    result: ['runId', 'stepId', 'taskRevision'],
  };

  const EFFECTS: readonly Command[] = ['save', 'start', 'command'];

  /** One client call with the arguments a WebView caller passes for `request`. */
  function callFor(client: NanoCloudGraphsPort, command: Command, request: Request, fence: RequestFenceV1 = FENCE): Promise<unknown> {
    const r = request as Record<string, never>;
    switch (command) {
      case 'capabilities': return client.capabilities(fence);
      case 'list': return client.list(fence);
      case 'read': return client.read(fence, r.draftId);
      case 'save': return client.save(fence, r.draftId, r.expectedRevision, r.document);
      case 'preflight': return client.preflight(fence, r.draftId, r.draftRevision);
      case 'runs': return client.runs(fence, r.draftId);
      case 'run': return client.run(fence, r.runId);
      case 'start': return client.start(fence, request as never);
      case 'command': return client.command(fence, request as never);
      case 'result': return client.result(fence, r.runId, r.stepId, r.taskRevision);
      default: {
        const never: never = command;
        throw new Error(`unknown command ${String(never)}`);
      }
    }
  }

  interface Recorded { readonly command: string; readonly args: unknown }

  function host(reply: (command: string, args: unknown) => unknown, remote = false): { client: NanoCloudGraphsClient; calls: Recorded[] } {
    const calls: Recorded[] = [];
    const invoke: HostInvoke = async <T,>(command: string, args?: unknown) => {
      calls.push({ command, args });
      return reply(command, args) as T;
    };
    return { client: createNanoCloudGraphsClient(invoke, remote), calls };
  }

  const full = (answer: object, fence: HostFenceV1 = HOST) => ({ protocol: 1, fence, ...answer });

  async function refusal(promise: Promise<unknown>): Promise<NanoCloudGraphsOperationError> {
    const error = await promise.then(() => undefined, (cause: unknown) => cause);
    expect(error).toBeInstanceOf(NanoCloudGraphsOperationError);
    return error as NanoCloudGraphsOperationError;
  }

  const exchange = (name: string): Exchange => {
    const found = fixture.exchanges.find((item) => item.name === name);
    if (found === undefined) throw new Error(`fixture exchange ${name}`);
    return found;
  };

  const answerOf = (name: string): Record<string, unknown> => {
    const found = exchange(name);
    if (!('answer' in found)) throw new Error(`fixture exchange ${name} has no answer`);
    return found.answer as Record<string, unknown>;
  };

  /** A deferred host reply, so the custody can change while a call is outstanding. */
  function deferred(): { invoke: HostInvoke; calls: Recorded[]; settle: (value: unknown) => void; fail: (cause: unknown) => void } {
    const calls: Recorded[] = [];
    let settle: (value: unknown) => void = () => undefined;
    let fail: (cause: unknown) => void = () => undefined;
    const invoke: HostInvoke = <T,>(command: string, args?: unknown) => {
      calls.push({ command, args });
      return new Promise<T>((resolve, reject) => {
        settle = (value) => resolve(value as T);
        fail = reject;
      });
    };
    return { invoke, calls, settle: (value) => settle(value), fail: (cause) => fail(cause) };
  }

  describe('cloud graphs WebView contract', () => {
    it('names one host command and one decoder per operation, and no delete', () => {
      expect(COMMANDS).toHaveLength(10);
      expect(COMMANDS).not.toContain('delete');
      for (const command of COMMANDS) {
        expect(NANO_CLOUD_GRAPHS_COMMANDS_V1[command]).toBe(`nano_cloud_graphs_${command}_v1`);
        expect(decodeNanoCloudGraphsAnswer(command, undefined)).toBeUndefined();
      }
      expect(decodeNanoCloudGraphsAnswer('delete' as Command, full({ outcome: 'deleted' }))).toBeUndefined();
      expect(NANO_CLOUD_GRAPH_ACTIONS_V1).toEqual(['cancel']);
    });

    it('reads graph ids exactly as the host and the server spell them', () => {
      for (const id of fixture.ids.valid) expect(isNanoCloudGraphId(id), id).toBe(true);
      for (const id of fixture.ids.invalid) expect(isNanoCloudGraphId(id), JSON.stringify(id)).toBe(false);
      expect(createNanoCloudGraphIdentity(() => fixture.ids.valid[0]!)).toBe(fixture.ids.valid[0]);
      for (const id of fixture.ids.invalid) expect(() => createNanoCloudGraphIdentity(() => id)).toThrow(TypeError);
    });

    it('covers every operation, outcome and refusal the contract names, not a count of vectors', () => {
      const fields = (value: unknown): Record<string, unknown> => value as Record<string, unknown>;
      // Each host command, and nothing else (no delete).
      expect(new Set(fixture.exchanges.map((item) => item.command))).toEqual(new Set(COMMANDS));
      // Both kernel protocols.
      const protocols = new Set(fixture.exchanges
        .filter((item) => item.command === 'capabilities' && 'answer' in item)
        .map((item) => fields(fields('answer' in item ? item.answer : undefined).capabilities).kernelProtocol));
      expect([protocols.has(1), protocols.has(2)]).toEqual([true, true]);
      // Each outcome an effect answers (`NanoCloudGraphs{Save,Start,Command}AnswerV1`).
      const outcomes = (command: Command) => new Set(fixture.exchanges
        .filter((item) => item.command === command && 'answer' in item)
        .map((item) => fields('answer' in item ? item.answer : undefined).outcome));
      expect(outcomes('save')).toEqual(new Set(['saved', 'conflict', 'rejected', 'unconfirmed']));
      expect(outcomes('start')).toEqual(new Set(['accepted', 'rejected', 'conflict', 'unconfirmed']));
      expect(outcomes('command')).toEqual(new Set(['accepted', 'rejected', 'conflict', 'not-found', 'unconfirmed']));
      // A missing draft, run or result is `null`.
      for (const [command, key] of [['read', 'draft'], ['run', 'run'], ['result', 'result']] as const) {
        const missing = fixture.exchanges.some((item) => item.command === command && 'answer' in item
          && fields(item.answer)[key] === null);
        expect(missing, command).toBe(true);
      }
      // A server refusal ends the location exactly when it names another or a lost profile or membership
      // (`profile_changed`, `profile_unavailable`, `workspace_not_found`: D34 `NanoCloud::fenced`).
      const ending = new Set(['stale-fence', 'workspace-not-found', 'profile-unavailable']);
      for (const item of fixture.exchanges) {
        const exchange = fields(item);
        const ends = 'reply' in exchange && typeof exchange.error === 'string' && ending.has(exchange.error);
        expect(exchange.endsLocation === true, item.name).toBe(ends);
      }
      // Every run action that stays in the web window, and a result of a task at revision 0, are refused by the host.
      const actions = new Set(fixture.hostRefuses
        .filter((refused) => refused.command === 'command')
        .map((refused) => fields(refused.request).action));
      for (const action of ['pause', 'resume', 'decide', 'repeat', 'retryUncertain', 'reconcile']) expect(actions.has(action), action).toBe(true);
      expect(fixture.hostRefuses.some((refused) => refused.command === 'result' && fields(refused.request).taskRevision === 0)).toBe(true);
      // The decoder refuses an answer of each command, and of the delete this host does not offer.
      expect(new Set(fixture.webViewRejects.map((reject) => reject.command))).toEqual(new Set([...COMMANDS, 'delete']));
    });

    it('sends every fixture request exactly once with only the host fence and accepts exactly its answer', async () => {
      for (const item of fixture.exchanges) {
        const command = item.command as Command;
        const { client, calls } = host(() => {
          if ('error' in item) throw { code: item.error };
          return full(item.answer as object);
        });
        const outcome = callFor(client, command, item.request);
        if ('error' in item) {
          expect((await refusal(outcome)).code, item.name).toBe(item.error);
        } else {
          const answer = await outcome;
          expect(answer, item.name).toEqual(full(item.answer as object));
          expect(accepts(FENCE, FENCE, (answer as { fence: unknown }).fence), item.name).toBe(true);
        }
        expect(calls, item.name).toEqual([{ command: NANO_CLOUD_GRAPHS_COMMANDS_V1[command], args: { request: { fence: HOST, ...item.request } } }]);
        const sent = (calls[0]!.args as { request: { fence: object } }).request.fence;
        expect(Object.keys(sent), item.name).toEqual(['location', 'accountGeneration', 'custodyStamp']);
      }
    });

    it('names every error the host answers for this family and nothing else', () => {
      for (const item of fixture.exchanges) {
        if ('error' in item) expect(decodeNanoCloudGraphsError({ code: item.error }), item.name).toEqual({ code: item.error });
      }
      for (const code of ['not-found', 'turn-not-found', 'approval-not-pending', 'Offline', '', 1]) {
        expect(decodeNanoCloudGraphsError({ code })).toBeUndefined();
      }
      expect(decodeNanoCloudGraphsError({ code: 'offline', message: 'x' })).toBeUndefined();
    });

    it('refuses every answer outside the contract as a whole', () => {
      for (const reject of fixture.webViewRejects) {
        const command = reject.command as Command;
        expect(decodeNanoCloudGraphsAnswer(command, full(reject.answer)), JSON.stringify(reject.answer)).toBeUndefined();
      }
      const answer = full(answerOf('the runs of a draft, without summaries'));
      expect(decodeNanoCloudGraphsAnswer('runs', answer)).toEqual(answer);
      expect(decodeNanoCloudGraphsAnswer('runs', { ...answer, protocol: 2 })).toBeUndefined();
      expect(decodeNanoCloudGraphsAnswer('runs', { ...answer, extra: true })).toBeUndefined();
      expect(decodeNanoCloudGraphsAnswer('runs', { ...answer, fence: { ...HOST, ownerGeneration: 7 } })).toBeUndefined();
      expect(decodeNanoCloudGraphsAnswer('runs', { ...answer, fence: { location: '["local"]', accountGeneration: null } })).toBeUndefined();
      expect(decodeNanoCloudGraphsAnswer('runs', { ...answer, fence: { location: HOST.location, accountGeneration: HOST.accountGeneration } })).toBeUndefined();
      const getter = { protocol: 1, fence: HOST, get runs() { return []; } };
      expect(decodeNanoCloudGraphsAnswer('runs', getter)).toBeUndefined();
      expect(decodeNanoCloudGraphsAnswer('runs', Object.assign(Object.create({ inherited: true }) as object, answer))).toBeUndefined();
    });

    it('drops a run summary outside its rules, never reads it as zero, and keeps the run', () => {
      const recorded = answerOf('a root read carries its recorded summary with fractional credits exactly');
      const run = recorded.run as Record<string, unknown>;
      const { usage: _kept, ...bare } = run;
      expect(fixture.webViewDropsUsage).not.toHaveLength(0);
      for (const drop of fixture.webViewDropsUsage) {
        const decoded = decodeNanoCloudGraphsAnswer('run', full({ run: { ...run, usage: drop.usage } }));
        expect(decoded, drop.name).toEqual(full({ run: bare }));
        expect(decoded?.run, drop.name).not.toHaveProperty('usage');
      }
      // Fractional credits pass exactly; an unknown amount stays null.
      expect(decodeNanoCloudGraphsAnswer('run', full(recorded))?.run?.usage?.confirmedCredits).toBe(0.125);
      // A tiny amount stays itself, never 0; a confirmed zero (scripts only) stays a figure, never unknown.
      const tiny = answerOf('a tiny decimal amount is forwarded exactly, never as zero');
      expect(decodeNanoCloudGraphsAnswer('run', full(tiny))?.run?.usage?.confirmedCredits).toBe(1e-22);
      // The smallest step a .NET decimal has.
      const step = { kind: 'recorded', attempts: 1, unpriced: 0, confirmedCredits: 1e-28, inputTokens: 1, outputTokens: 1, withoutTokens: 0 };
      const stepRun = { ...(tiny.run as Record<string, unknown>), usage: step };
      expect(decodeNanoCloudGraphsAnswer('run', full({ run: stepRun }))?.run?.usage?.confirmedCredits).toBe(1e-28);
      const scripts = full(answerOf('a graph of scripts only has a confirmed zero, which is a figure'));
      expect(decodeNanoCloudGraphsAnswer('run', scripts)?.run?.usage?.confirmedCredits).toBe(0);
      const unpriced = decodeNanoCloudGraphsAnswer('run', full(answerOf('an unpriced attempt keeps the cost unknown, never zero')));
      expect(unpriced?.run?.usage).toMatchObject({ kind: 'recorded', unpriced: 1, confirmedCredits: null });
      // A child never carries its tree's summary.
      const child = answerOf('a child run never carries a summary').run as Record<string, unknown>;
      const withUsage = { ...child, usage: (run.usage as object) };
      expect(decodeNanoCloudGraphsAnswer('run', full({ run: withUsage }))?.run).toEqual(child);
    });

    it('decodes values the shared run panel accepts as they are, for both kernel protocols', () => {
      const capabilities = decodeNanoCloudGraphsAnswer('capabilities', full(answerOf('capabilities of a protocol 2 location')))!.capabilities;
      const preflight = decodeNanoCloudGraphsAnswer('preflight', full(answerOf('admission lists every unsupported part before a launch')))!.preflight;
      const root = decodeNanoCloudGraphsAnswer('run', full(answerOf('a root read carries its recorded summary with fractional credits exactly')))!.run!;
      const typed: GraphCloudRunV1 = root;
      const state: GraphExecutionStateV1 = {
        protocol: 1, draftId: root.draftId, draftRevision: root.draftRevision, capabilities, preflight, root: typed,
        descendants: [], results: [], busy: false, pending: false, disconnected: false,
      };
      const view = projectExecution(state);
      expect(view).not.toBeNull();
      expect(view?.checked).toEqual(preflight);
      expect(view?.usage).toEqual({ kind: 'recorded', attempts: 3, unpriced: 0, confirmedCredits: 0.125, inputTokens: 1200, outputTokens: 340, withoutTokens: 1 });

      const running = decodeNanoCloudGraphsAnswer('runs', full(answerOf('the runs of a draft, without summaries')))!.runs;
      const protocol2 = projectExecution({ ...state, preflight: null, root: running[0]! });
      expect(protocol2?.stop).toEqual({ protocol: 1, type: 'cancel', rootId: running[0]!.id, expectedRevision: running[0]!.revision });
      // A protocol 1 run is accepted too; its stop is the owner's own control.
      const protocol1 = projectExecution({ ...state, draftRevision: running[1]!.draftRevision, preflight: null, root: running[1]! });
      expect(protocol1).not.toBeNull();
      expect(protocol1?.stop).toBeUndefined();
    });

    it('refuses locally, without a host call, every request the host refuses that a caller can express', async () => {
      for (const refused of fixture.hostRefuses) {
        const command = refused.command as Command;
        const { client, calls } = host(() => { throw new Error('no host call expected'); });
        const expressible = Object.keys(refused.request).every((key) => INPUT_KEYS[command].includes(key));
        if (expressible) {
          expect((await refusal(callFor(client, command, refused.request))).code, JSON.stringify(refused.request)).toBe('invalid');
          expect(calls).toEqual([]);
        } else {
          // A field outside the caller's input (`extra`, `usePinnedData`, a step decision) is never sent.
          const sent = await callFor(client, command, refused.request).then(() => calls, () => calls);
          for (const call of sent) {
            const request = (call.args as { request: Request }).request;
            for (const key of Object.keys(request)) expect(['fence', ...INPUT_KEYS[command]]).toContain(key);
          }
        }
      }
    });

    it('offers only cancel for a running process and never sends a step decision', async () => {
      for (const action of ['pause', 'resume', 'decide', 'repeat', 'retryUncertain', 'reconcile']) {
        const { client, calls } = host(() => { throw new Error('no host call expected'); });
        const request = { runId: fixture.ids.valid[0]!, commandId: fixture.ids.valid[1]!, expectedRevision: 1, action } as never;
        expect((await refusal(client.command(FENCE, request))).code, action).toBe('invalid');
        expect(calls, action).toEqual([]);
      }
      const { client, calls } = host(() => { throw new Error('no host call expected'); });
      const decide = { runId: fixture.ids.valid[0]!, commandId: fixture.ids.valid[1]!, expectedRevision: 1, action: 'cancel', stepId: 'one', approved: true } as never;
      expect((await refusal(client.command(FENCE, decide))).code).toBe('invalid');
      expect(calls).toEqual([]);
    });

    it('refuses in a remote bundle before any host call', async () => {
      for (const item of fixture.exchanges) {
        const { client, calls } = host(() => { throw new Error('no host call expected'); }, true);
        const error = await refusal(callFor(client, item.command as Command, item.request));
        expect(error.code, item.name).toBe('feature-unavailable');
        expect(refusedForCertain(error), item.name).toBe(true);
        expect(calls, item.name).toEqual([]);
      }
    });

    it('refuses a local fence and an answer that answers another request', async () => {
      const local = requestFence({ location: '["local"]', accountGeneration: null } as HostFenceV1, 1);
      const none = host(() => { throw new Error('no host call expected'); });
      expect((await refusal(none.client.list(local))).code).toBe('invalid');
      expect(none.calls).toEqual([]);

      const other = fixture.ids.valid[1]!;
      const read = host(() => full(answerOf('a draft is read exactly: the body is the stored text, the revision its header')));
      expect((await refusal(read.client.read(FENCE, other))).code).toBe('invalid-answer');

      const start = exchange('a start is accepted with the host\'s fixed members');
      const replayed = host(() => full(answerOf(start.name)));
      expect((await refusal(replayed.client.start(FENCE, { ...(start.request as Request), runId: other } as never))).code).toBe('invalid-answer');

      const cancel = exchange('a cancel is accepted with the run it produced');
      const otherRun = host(() => full(answerOf(cancel.name)));
      expect((await refusal(otherRun.client.command(FENCE, { ...(cancel.request as Request), runId: other } as never))).code).toBe('invalid-answer');

      const result = exchange('a task result with its declared outputs');
      const stale = host(() => full(answerOf(result.name)));
      const r = result.request as { runId: string; stepId: string; taskRevision: number };
      expect((await refusal(stale.client.result(FENCE, r.runId, r.stepId, r.taskRevision + 1))).code).toBe('invalid-answer');

      const created = exchange('a new draft is created with the exact document');
      const s = created.request as { draftId: string; expectedRevision: null; document: string };
      const saved = answerOf(created.name) as { snapshot: Record<string, unknown> };
      const otherDocument = host(() => full({ outcome: 'saved', snapshot: { ...saved.snapshot, document: '{}' } }));
      expect(refusedForCertain(await refusal(otherDocument.client.save(FENCE, s.draftId, s.expectedRevision, s.document)))).toBe(false);
      const otherRevision = host(() => full({ outcome: 'saved', snapshot: { ...saved.snapshot, revision: 2 } }));
      expect((await refusal(otherRevision.client.save(FENCE, s.draftId, s.expectedRevision, s.document))).code).toBe('invalid-answer');
    });

    it('keeps an effect unknown unless its refusal is certain', async () => {
      const save = exchange('a new draft is created with the exact document');
      const r = save.request as { draftId: string; expectedRevision: number | null; document: string };
      for (const thrown of [{ code: 'offline' }, { code: 'upstream-unavailable' }, 'not json', new Error('ipc'), { code: 'invented' }]) {
        const { client } = host(() => { throw thrown; });
        expect(refusedForCertain(await refusal(client.save(FENCE, r.draftId, r.expectedRevision, r.document))), JSON.stringify(thrown)).toBe(false);
      }
      const broken = host(() => full({ outcome: 'saved' }));
      expect(refusedForCertain(await refusal(broken.client.save(FENCE, r.draftId, r.expectedRevision, r.document)))).toBe(false);
      for (const code of ['rate-limited', 'stale-fence', 'invalid', 'feature-unavailable', 'sign-in-required', 'device-revoked', 'workspace-not-found']) {
        const { client } = host(() => { throw JSON.stringify({ code }); });
        const error = await refusal(client.save(FENCE, r.draftId, r.expectedRevision, r.document));
        expect(error.code).toBe(code);
        expect(refusedForCertain(error)).toBe(true);
        expect(error.message).toBe(NANO_CLOUD_GRAPHS_ERROR_COPY[error.code]);
      }
    });

    it('classifies every effect error by the contract table, and only the transport codes as unknown', () => {
      const unknown = Object.entries(NANO_CLOUD_GRAPHS_EFFECT_ERRORS_V1).filter(([, proves]) => proves === 'unknown').map(([code]) => code);
      expect(unknown.sort()).toEqual(['offline', 'upstream-unavailable']);
      const local = ['invalid-answer', 'dropped', 'unknown'];
      expect(Object.keys(NANO_CLOUD_GRAPHS_EFFECT_ERRORS_V1).sort()).toEqual(Object.keys(NANO_CLOUD_GRAPHS_ERROR_COPY).filter((code) => !local.includes(code)).sort());
      for (const [code, proves] of Object.entries(NANO_CLOUD_GRAPHS_EFFECT_ERRORS_V1)) {
        expect(refusedForCertain(new NanoCloudGraphsOperationError(code as keyof typeof NANO_CLOUD_GRAPHS_EFFECT_ERRORS_V1)), code).toBe(proves === 'refused');
      }
      for (const code of local) expect(refusedForCertain(new NanoCloudGraphsOperationError(code as 'dropped')), code).toBe(false);
      expect(refusedForCertain({ code: 'invalid' })).toBe(false);
    });

    it('sends the identical start request for an explicit retry, whatever order the inputs came in', async () => {
      const start = exchange('a start is accepted with the host\'s fixed members');
      const { client, calls } = host(() => full({ outcome: 'unconfirmed' }));
      const input = start.request as { inputs: Record<string, unknown> };
      expect(Object.keys(input.inputs).length).toBeGreaterThan(1);
      await client.start(FENCE, input as never);
      const reversed = Object.fromEntries(Object.entries(input.inputs).reverse());
      await client.start(FENCE, { ...input, inputs: reversed } as never);
      expect(calls).toHaveLength(2);
      const [first, second] = calls.map((call) => (call.args as { request: Request }).request);
      expect(JSON.stringify(second)).toBe(JSON.stringify(first));
      expect(first).not.toHaveProperty('usePinnedData');
      expect(first).not.toHaveProperty('contractVersion');
    });
  });

  describe('fenced port of one custody', () => {
    const list = answerOf('the drafts of the profile');
    const cancel = exchange('a cancel is accepted with the run it produced');

    it('delivers an answer while its custody is current', async () => {
      const { client } = host(() => full(list));
      const port = fencedNanoCloudGraphsPort(client, () => FENCE);
      expect(await port.list(FENCE)).toEqual(full(list));
    });

    it('sends nothing for a custody that is not current: signed out, another account, workspace or owner', async () => {
      for (const current of [undefined, requestFence(OTHER_ACCOUNT, 7), requestFence(OTHER_WORKSPACE, 7), requestFence(HOST, 8)]) {
        for (const item of fixture.exchanges) {
          const { client, calls } = host(() => { throw new Error('no host call expected'); });
          const port = fencedNanoCloudGraphsPort(client, () => current);
          const error = await refusal(callFor(port, item.command as Command, item.request));
          expect(error.code, item.name).toBe('stale-fence');
          expect(refusedForCertain(error), item.name).toBe(true);
          expect(calls, item.name).toEqual([]);
        }
      }
    });

    it('drops a late answer after a switch of account, workspace or owner, for reads and effects alike', async () => {
      for (const next of [requestFence(OTHER_ACCOUNT, 7), requestFence(OTHER_WORKSPACE, 7), requestFence(HOST, 8), undefined]) {
        for (const command of ['list', 'command'] as const) {
          let current: RequestFenceV1 | undefined = FENCE;
          const pending = deferred();
          const port = fencedNanoCloudGraphsPort(createNanoCloudGraphsClient(pending.invoke, false), () => current);
          const call = command === 'list' ? port.list(FENCE) : port.command(FENCE, cancel.request as never);
          await Promise.resolve();
          expect(pending.calls).toHaveLength(1);
          current = next;
          pending.settle(full(command === 'list' ? list : answerOf(cancel.name)));
          const error = await refusal(call);
          expect(error.code).toBe('dropped');
          // A dropped effect may have been applied under the old custody.
          expect(refusedForCertain(error)).toBe(false);
        }
      }
    });

    it('drops a late failure too, so an earlier custody never shows its refusal on the current screen', async () => {
      let current: RequestFenceV1 | undefined = FENCE;
      const pending = deferred();
      const port = fencedNanoCloudGraphsPort(createNanoCloudGraphsClient(pending.invoke, false), () => current);
      const call = port.list(FENCE);
      await Promise.resolve();
      current = requestFence(OTHER_ACCOUNT, 1);
      pending.fail({ code: 'workspace-not-found' });
      expect((await refusal(call)).code).toBe('dropped');
    });

    it('drops an answer of account A that arrives after A, B and A again: the owner generation changed', async () => {
      let current: RequestFenceV1 | undefined = FENCE;
      const pending = deferred();
      const port = fencedNanoCloudGraphsPort(createNanoCloudGraphsClient(pending.invoke, false), () => current);
      const call = port.list(FENCE);
      await Promise.resolve();
      current = requestFence(OTHER_ACCOUNT, 8);
      current = requestFence(HOST, 9);
      pending.settle(full(list));
      expect((await refusal(call)).code).toBe('dropped');
    });

    it('drops an answer the host repeated for another fence', async () => {
      const { client } = host(() => full(list, OTHER_WORKSPACE));
      const port = fencedNanoCloudGraphsPort(client, () => FENCE);
      expect((await refusal(port.list(FENCE))).code).toBe('dropped');
    });

    it('reports a revoked device as a certain refusal and then sends nothing once signed out', async () => {
      let current: RequestFenceV1 | undefined = FENCE;
      const revoked = host(() => { throw { code: 'device-revoked' }; });
      const port = fencedNanoCloudGraphsPort(revoked.client, () => current);
      const error = await refusal(port.command(FENCE, cancel.request as never));
      expect(error.code).toBe('device-revoked');
      expect(refusedForCertain(error)).toBe(true);
      current = undefined;
      expect((await refusal(port.list(FENCE))).code).toBe('stale-fence');
      expect(revoked.calls).toHaveLength(1);
    });

    it('never retries: one call is one host request, whatever the outcome', async () => {
      for (const command of EFFECTS) {
        const item = fixture.exchanges.find((candidate) => candidate.command === command && 'answer' in candidate)!;
        const { client, calls } = host(() => { throw { code: 'offline' }; });
        const port = fencedNanoCloudGraphsPort(client, () => FENCE);
        await callFor(port, command, item.request).catch(() => undefined);
        expect(calls, command).toHaveLength(1);
      }
    });
  });
});
