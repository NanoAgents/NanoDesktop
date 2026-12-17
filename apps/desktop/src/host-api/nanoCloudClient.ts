import { hostRemote, hostInvoke, hostListen, type HostInvoke, type HostListen } from './transport';
import {
  NANO_CLOUD_COMMANDS_V1,
  NANO_CLOUD_EVENT_V1,
  decodeNanoCloudAnswer,
  decodeNanoCloudStreamEvent,
  nanoCloudApprovalRequest,
  nanoCloudCloseStreamRequest,
  nanoCloudFencedRequest,
  nanoCloudHistoryRequest,
  nanoCloudSendRequest,
  nanoCloudStopRequest,
  nanoCloudTurnEventsRequest,
  type NanoCloudAnswerCommandV1,
  type NanoCloudAnswersV1,
  type NanoCloudApprovalChoiceV1,
  type NanoCloudStreamEventV1,
} from './nanoCloudWire';
import type { NanoModeIdV1 } from '../../../../contracts/nano-server-v1';
import type { CloudLocationContextV1, RequestFenceV1 } from '../../../../contracts/work-location-v1';

import { NANO_CLOUD_ERROR_COPY, NanoCloudOperationError, nanoCloudError, type NanoCloudClientErrorCode } from './nanoCloudErrors';

export type * from './nanoCloudWire';
// The codes and their copy are pure (nanoCloudErrors.ts): the browser shell bundles them without this client.
export { NANO_CLOUD_ERROR_COPY, NanoCloudOperationError, nanoCloudError, type NanoCloudClientErrorCode };

/**
 * Client of the Nano cloud conversations family (ADR-084,
 * contracts/nano-cloud-v1.ts). Every call is one named host command through
 * `hostInvoke`; stream frames arrive on `piui://nano-cloud-v1` through
 * `hostListen`. The host calls the server with the device token: no token,
 * header, URL or server text ever reaches this client.
 *
 * Requests travel as `{ request: {...} }`, the convention of the account
 * commands (`nano_account_select_workspace_v1`); the context read takes no
 * arguments. Every answer and event is decoded strictly by `nanoCloudWire.ts`:
 * an answer outside the contract is refused as `invalid-answer` and an event
 * outside it is dropped. Checking the fence an answer repeats against the
 * current owner is the caller's job (`acceptNanoCloudFence`).
 *
 * The error codes and their copy are pure: `nanoCloudErrors.ts`.
 */
export interface NanoCloudSendInput {
  /** Created once per user send ({@link createNanoCloudClientMessageId}) and kept for every explicit retry. */
  readonly clientMessageId: string;
  readonly sessionId: string | null;
  readonly message: string;
  readonly model: NanoModeIdV1 | null;
}

export interface NanoCloudClient {
  /** `null` while there is no cloud location; never throws for an absent command. */
  context(): Promise<CloudLocationContextV1 | null>;
  conversations(fence: RequestFenceV1): Promise<NanoCloudAnswersV1['conversations']>;
  history(fence: RequestFenceV1, sessionId: string, page?: { readonly offset?: number; readonly limit?: number }): Promise<NanoCloudAnswersV1['history']>;
  send(fence: RequestFenceV1, send: NanoCloudSendInput): Promise<NanoCloudAnswersV1['send']>;
  /** Explicit reconnect after the cursor (the last accepted `seq`). */
  turnEvents(fence: RequestFenceV1, turnId: string, after: number): Promise<NanoCloudAnswersV1['turnEvents']>;
  turns(fence: RequestFenceV1): Promise<NanoCloudAnswersV1['turns']>;
  stop(fence: RequestFenceV1, turnId: string): Promise<NanoCloudAnswersV1['stop']>;
  approval(fence: RequestFenceV1, turnId: string, requestId: string, choice: NanoCloudApprovalChoiceV1): Promise<NanoCloudAnswersV1['approval']>;
  /** Host-local: drops the reader of one stream. The server turn continues. */
  closeStream(fence: RequestFenceV1, streamId: string): Promise<NanoCloudAnswersV1['closeStream']>;
  /** Decoded frames of every open stream; a payload outside the contract is dropped. */
  subscribe(handler: (event: NanoCloudStreamEventV1) => void): Promise<() => void>;
}

export function createNanoCloudClient(invoke: HostInvoke, listen: HostListen): NanoCloudClient {
  async function call<C extends NanoCloudAnswerCommandV1>(command: C, request: unknown): Promise<NanoCloudAnswersV1[C]> {
    if (hostRemote) throw new NanoCloudOperationError('stale-fence');
    let raw: unknown;
    try {
      raw = await invoke<unknown>(NANO_CLOUD_COMMANDS_V1[command], request === undefined ? undefined : { request });
    } catch (error) {
      throw nanoCloudError(error);
    }
    const decoded = decodeNanoCloudAnswer(command, raw);
    if (decoded === undefined) throw new NanoCloudOperationError('invalid-answer');
    return decoded;
  }

  /** A request this client would refuse to send is a local `invalid`, never a host call. */
  function build<T>(make: () => T): T {
    try {
      return make();
    } catch {
      throw new NanoCloudOperationError('invalid');
    }
  }

  return {
    async context() {
      try {
        return (await call('context', undefined)).context;
      } catch {
        // No command (an older host), a refusal or an answer outside the
        // contract: no cloud location is offered, and nothing is retried.
        return null;
      }
    },
    // Async, so a request this client refuses rejects like a host refusal instead of throwing.
    conversations: async (fence) => call('conversations', build(() => nanoCloudFencedRequest(fence))),
    history: async (fence, sessionId, page = {}) => call('history', build(() => nanoCloudHistoryRequest(fence, sessionId, page))),
    send: async (fence, send) => call('send', build(() => nanoCloudSendRequest(fence, send))),
    turnEvents: async (fence, turnId, after) => call('turnEvents', build(() => nanoCloudTurnEventsRequest(fence, turnId, after))),
    turns: async (fence) => call('turns', build(() => nanoCloudFencedRequest(fence))),
    stop: async (fence, turnId) => call('stop', build(() => nanoCloudStopRequest(fence, turnId))),
    approval: async (fence, turnId, requestId, choice) => call('approval', build(() => nanoCloudApprovalRequest(fence, turnId, requestId, choice))),
    closeStream: async (fence, streamId) => call('closeStream', build(() => nanoCloudCloseStreamRequest(fence, streamId))),
    subscribe: (handler) => hostRemote ? Promise.reject(new NanoCloudOperationError('stale-fence')) :
      listen<unknown>(NANO_CLOUD_EVENT_V1, (payload) => {
        const event = decodeNanoCloudStreamEvent(payload);
        if (event !== undefined) handler(event);
      }),
  };
}

export const nanoCloudHost: NanoCloudClient = createNanoCloudClient(hostInvoke, hostListen);
