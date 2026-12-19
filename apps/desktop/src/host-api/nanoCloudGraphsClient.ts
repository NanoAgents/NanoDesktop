import { hostInvoke, hostRemote, type HostInvoke } from './transport';
import {
  NANO_CLOUD_GRAPHS_COMMANDS_V1,
  decodeNanoCloudGraphsAnswer,
  nanoCloudGraphsCommandRequest,
  nanoCloudGraphsFencedRequest,
  nanoCloudGraphsPreflightRequest,
  nanoCloudGraphsReadRequest,
  nanoCloudGraphsResultRequest,
  nanoCloudGraphsRunRequest,
  nanoCloudGraphsRunsRequest,
  nanoCloudGraphsSaveRequest,
  nanoCloudGraphsStartRequest,
  type NanoCloudGraphsAnswerCommandV1,
  type NanoCloudGraphsAnswersV1,
} from './nanoCloudGraphsWire';
import { NanoCloudGraphsOperationError, nanoCloudGraphsError, type NanoCloudGraphsPort } from './nanoCloudGraphsPort';

export type * from './nanoCloudGraphsWire';
export {
  NANO_CLOUD_GRAPHS_ERROR_COPY,
  NanoCloudGraphsOperationError,
  fencedNanoCloudGraphsPort,
  nanoCloudGraphsError,
  refusedForCertain,
  type NanoCloudGraphsClientErrorCode,
  type NanoCloudGraphsPort,
} from './nanoCloudGraphsPort';

/**
 * The Desktop implementation of the graphs port (`nanoCloudGraphsPort.ts`,
 * contracts/nano-cloud-graphs-v1.ts). Every call is one named host command;
 * the host calls the server's existing graph owner with the device token. No
 * token, header, URL or server text reaches this client.
 *
 * - Requests travel as `{ request: {...} }`, like every Nano cloud command. A
 *   request the builders refuse is a local `invalid`: no host call.
 * - In a remote bundle (`hostRemote`, ADR-062) every call is refused with
 *   `feature-unavailable` before any host call: the cloud family is never
 *   reachable from a remote viewer.
 * - Answers are decoded strictly (`nanoCloudGraphsWire.ts`) and must answer
 *   THIS request (the draft, run, task revision, saved document it names);
 *   anything else is `invalid-answer`. Whether the answer may be applied is
 *   `fencedNanoCloudGraphsPort`'s job.
 * - Nothing is retried here.
 */
export type NanoCloudGraphsClient = NanoCloudGraphsPort;

type Answers = NanoCloudGraphsAnswersV1;

export function createNanoCloudGraphsClient(invoke: HostInvoke, remote: boolean = hostRemote): NanoCloudGraphsPort {
  async function call<C extends NanoCloudGraphsAnswerCommandV1>(command: C, request: unknown): Promise<Answers[C]> {
    let raw: unknown;
    try {
      raw = await invoke<unknown>(NANO_CLOUD_GRAPHS_COMMANDS_V1[command], { request });
    } catch (error) {
      throw nanoCloudGraphsError(error);
    }
    const decoded = decodeNanoCloudGraphsAnswer(command, raw);
    if (decoded === undefined) throw new NanoCloudGraphsOperationError('invalid-answer');
    return decoded;
  }

  /** A request this client refuses to send is a certain local refusal, never a host call. */
  function build<T>(make: () => T): T {
    if (remote) throw new NanoCloudGraphsOperationError('feature-unavailable');
    try {
      return make();
    } catch {
      throw new NanoCloudGraphsOperationError('invalid');
    }
  }

  /** The answer, when it answers this request; else `invalid-answer`. */
  function answering<T>(answer: T, ok: (answer: T) => boolean): T {
    if (!ok(answer)) throw new NanoCloudGraphsOperationError('invalid-answer');
    return answer;
  }

  return Object.freeze({
    // Async, so a request this client refuses rejects like a host refusal instead of throwing.
    capabilities: async (fence) => call('capabilities', build(() => nanoCloudGraphsFencedRequest(fence))),
    list: async (fence) => call('list', build(() => nanoCloudGraphsFencedRequest(fence))),
    async read(fence, draftId) {
      const request = build(() => nanoCloudGraphsReadRequest(fence, draftId));
      return answering(await call('read', request), (a) => a.draft === null || a.draft.id === request.draftId);
    },
    async save(fence, draftId, expectedRevision, document) {
      const request = build(() => nanoCloudGraphsSaveRequest(fence, draftId, expectedRevision, document));
      return answering(await call('save', request), (a) => a.outcome !== 'saved'
        || (a.snapshot.id === request.draftId && a.snapshot.document === request.document
          && a.snapshot.revision === (request.expectedRevision ?? 0) + 1));
    },
    preflight: async (fence, draftId, draftRevision) => call('preflight', build(() => nanoCloudGraphsPreflightRequest(fence, draftId, draftRevision))),
    async runs(fence, draftId) {
      const request = build(() => nanoCloudGraphsRunsRequest(fence, draftId));
      return answering(await call('runs', request), (a) => a.runs.every((run) => run.draftId === request.draftId));
    },
    async run(fence, runId) {
      const request = build(() => nanoCloudGraphsRunRequest(fence, runId));
      return answering(await call('run', request), (a) => a.run === null || a.run.id === request.runId);
    },
    async start(fence, start) {
      const request = build(() => nanoCloudGraphsStartRequest(fence, start));
      return answering(await call('start', request), (a) => a.outcome !== 'accepted'
        || (a.run.id === request.runId && a.run.draftId === request.draftId && a.run.draftRevision === request.draftRevision));
    },
    async command(fence, command) {
      const request = build(() => nanoCloudGraphsCommandRequest(fence, command));
      return answering(await call('command', request), (a) => a.outcome !== 'accepted' || a.run.id === request.runId);
    },
    async result(fence, runId, stepId, taskRevision) {
      const request = build(() => nanoCloudGraphsResultRequest(fence, runId, stepId, taskRevision));
      return answering(await call('result', request), (a) => a.result === null
        || (a.result.runId === request.runId && a.result.stepId === request.stepId && a.result.taskRevision === request.taskRevision));
    },
  } satisfies NanoCloudGraphsPort);
}

export const nanoCloudGraphsHost: NanoCloudGraphsPort = createNanoCloudGraphsClient(hostInvoke);
