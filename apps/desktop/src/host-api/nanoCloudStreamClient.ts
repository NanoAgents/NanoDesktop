import { hostRemote, hostInvoke, type HostInvoke } from './transport';
import { createNanoCloudClient, NanoCloudOperationError, type NanoCloudClient, type NanoCloudSendInput } from './nanoCloudClient';
import { nanoCloudCloseStreamRequest, nanoCloudSendRequest, nanoCloudTurnEventsRequest } from './nanoCloudWire';
import {
  NANO_CLOUD_COMMANDS_V2,
  decodeNanoCloudStreamAnswer,
  decodeNanoCloudStreamError,
  nanoCloudReadStreamRequest,
  type NanoCloudStreamAnswersV2,
  type NanoCloudStreamCommandV2,
} from './nanoCloudStreamWire';
import type { RequestFenceV1 } from '../../../../contracts/work-location-v1';
import { cloudAgentTurn, NANO_CLOUD_CATALOG_COMMANDS_V1 } from '../../../../contracts/nano-cloud-catalog-v1';

export type * from './nanoCloudStreamWire';

/**
 * Client of the consumer-driven stream commands of the Nano cloud
 * conversations family (ADR-084 decision 10, contracts/nano-cloud-v2.ts).
 * There is no event channel: a `streaming` answer names a host reader, and
 * every frame of it is the answer of one {@link NanoCloudStreamClient.readStream}
 * call. Nothing arrives that this window did not ask for, so nothing can
 * arrive before the answer that names its stream.
 *
 * Requests are the v1 requests (`nanoCloudWire.ts`) plus the read; answers and
 * refusals are decoded strictly by `nanoCloudStreamWire.ts`. An answer outside
 * the contract is refused as `invalid-answer`, a refusal outside it is
 * `unknown`, and a request this client would not send is a local `invalid`.
 * Checking the fence an answer repeats is the caller's job
 * (`acceptNanoCloudFence`).
 */
export interface NanoCloudStreamClient {
  /** Sends one message, once. `streaming` names a reader. */
  send(fence: RequestFenceV1, send: NanoCloudSendInput, agentId?: number): Promise<NanoCloudStreamAnswersV2['send']>;
  /** The explicit reconnect after the cursor (the last accepted `seq`). */
  turnEvents(fence: RequestFenceV1, turnId: string, after: number): Promise<NanoCloudStreamAnswersV2['turnEvents']>;
  /**
   * The next frame of one stream. Refused with `read-pending` while another
   * read of it is outstanding: the caller keeps at most one.
   */
  readStream(fence: RequestFenceV1, streamId: string): Promise<NanoCloudStreamAnswersV2['readStream']>;
  /** Host-local: drops the reader of one stream; its outstanding read answers the `closed` end. The server turn continues. */
  closeStream(fence: RequestFenceV1, streamId: string): Promise<NanoCloudStreamAnswersV2['closeStream']>;
}

/** What the cloud shell uses: the unchanged v1 reads and actions, and the v2 streams. */
export type NanoCloudShellClient = Pick<NanoCloudClient, 'context' | 'conversations' | 'history' | 'turns' | 'stop' | 'approval'> & NanoCloudStreamClient;

/** A rejected v2 invoke as a typed error: a host `{ code }` the v2 contract names, else `unknown`. */
export function nanoCloudStreamError(cause: unknown): NanoCloudOperationError {
  if (cause instanceof NanoCloudOperationError) return cause;
  let value: unknown = cause;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      value = undefined;
    }
  }
  return new NanoCloudOperationError(decodeNanoCloudStreamError(value)?.code ?? 'unknown');
}

export function createNanoCloudStreamClient(invoke: HostInvoke): NanoCloudStreamClient {
  async function call<C extends NanoCloudStreamCommandV2>(command: C, request: () => unknown, selected = false): Promise<NanoCloudStreamAnswersV2[C]> {
    if (hostRemote) throw new NanoCloudOperationError('stale-fence');
    let built: unknown;
    try {
      built = request();
    } catch {
      throw new NanoCloudOperationError('invalid');
    }
    let raw: unknown;
    try {
      raw = await invoke<unknown>(selected ? NANO_CLOUD_CATALOG_COMMANDS_V1.send : NANO_CLOUD_COMMANDS_V2[command], { request: built });
    } catch (error) {
      throw nanoCloudStreamError(error);
    }
    const decoded = decodeNanoCloudStreamAnswer(command, raw);
    if (decoded === undefined) throw new NanoCloudOperationError('invalid-answer');
    return decoded;
  }

  return {
    send: (fence, send, agentId) => call('send', () => {
      const turn = nanoCloudSendRequest(fence, send);
      return agentId === undefined ? turn : cloudAgentTurn(agentId, turn);
    }, agentId !== undefined),
    turnEvents: (fence, turnId, after) => call('turnEvents', () => nanoCloudTurnEventsRequest(fence, turnId, after)),
    readStream: (fence, streamId) => call('readStream', () => nanoCloudReadStreamRequest(fence, streamId)),
    closeStream: (fence, streamId) => call('closeStream', () => nanoCloudCloseStreamRequest(fence, streamId)),
  };
}

/** The v1 reads of `createNanoCloudClient` and the v2 streams over one invoke. No event is ever listened to. */
export function createNanoCloudShellClient(invoke: HostInvoke): NanoCloudShellClient {
  const reads = createNanoCloudClient(invoke, () => Promise.reject(new Error('The v2 stream transport has no event channel.')));
  return {
    context: reads.context,
    conversations: reads.conversations,
    history: reads.history,
    turns: reads.turns,
    stop: reads.stop,
    approval: reads.approval,
    ...createNanoCloudStreamClient(invoke),
  };
}

export const nanoCloudShellHost: NanoCloudShellClient = createNanoCloudShellClient(hostInvoke);
