import { hostRemote, hostInvoke, type HostInvoke } from './transport';
import {
  NANO_CLOUD_RICH_COMMANDS_V1,
  decodeNanoCloudRichAnswer,
  nanoCloudBranchRequest,
  nanoCloudDecideLinkedRequest,
  nanoCloudDeleteRequest,
  nanoCloudFileRequest,
  nanoCloudReleaseFilesRequest,
  nanoCloudRichFencedRequest,
  nanoCloudRichHistoryRequest,
  nanoCloudSearchRequest,
  nanoCloudSendRichRequest,
  nanoCloudSteerRequest,
  type NanoCloudLinkedDecisionV1,
  type NanoCloudRichAnswersV1,
  type NanoCloudRichCommandKeyV1,
} from './nanoCloudRichWire';
import type { NanoModeIdV1 } from '../../../../contracts/nano-server-v1';
import type { RequestFenceV1 } from '../../../../contracts/work-location-v1';
import { cloudAgentTurn, NANO_CLOUD_CATALOG_COMMANDS_V1 } from '../../../../contracts/nano-cloud-catalog-v1';

import { NANO_CLOUD_RICH_ERROR_COPY, NanoCloudRichOperationError, nanoCloudRichError, nanoCloudRichErrorCopy, type NanoCloudRichClientErrorCode } from './nanoCloudRichErrors';

export type * from './nanoCloudRichWire';
// The codes and their copy are pure (nanoCloudRichErrors.ts): the browser shell bundles them without this client.
export { NANO_CLOUD_RICH_ERROR_COPY, NanoCloudRichOperationError, nanoCloudRichError, nanoCloudRichErrorCopy, type NanoCloudRichClientErrorCode };

/**
 * Client of the Nano cloud rich family (ADR-084,
 * contracts/nano-cloud-rich-v1.ts). The desktop opens one port per cloud
 * owner over it (`app/cloud-rich/desktopRichPort.ts`).
 *
 * Every call is one named host command through `hostInvoke` with
 * `{ request: {...} }`, the convention of the v1 cloud commands. Every answer
 * is decoded strictly by `nanoCloudRichWire.ts`: an answer outside the
 * contract is `invalid-answer`, a refusal outside it `unknown`, and a request
 * this client would not send is a local `invalid` without a host call.
 * Checking the fence an answer repeats against the current owner is the
 * caller's job (`acceptNanoCloudFence`; the shared port of
 * `shared/cloud-conversations/richPort.ts` does it).
 *
 * No file goes through this client: the host opens the system dialogs, keeps
 * the paths and streams the bytes. This client sees opaque handles, names,
 * sizes and states only.
 */
export interface NanoCloudSendRichInput {
  /** Created once per user send and kept for every explicit retry (with the same files). */
  readonly clientMessageId: string;
  readonly sessionId: string | null;
  readonly message: string;
  /** Only a mode the account's entitlements mark available; `null`: the server default. */
  readonly model: NanoModeIdV1 | null;
  /** Picked files in attachment order. */
  readonly files: readonly string[];
}

export interface NanoCloudRichClient {
  policy(fence: RequestFenceV1): Promise<NanoCloudRichAnswersV1['policy']>;
  /** One correction into a running turn, once. */
  steer(fence: RequestFenceV1, turnId: string, text: string): Promise<NanoCloudRichAnswersV1['steer']>;
  search(fence: RequestFenceV1, query: string, sessionIds: readonly string[] | null): Promise<NanoCloudRichAnswersV1['search']>;
  deleteConversation(fence: RequestFenceV1, sessionId: string): Promise<NanoCloudRichAnswersV1['delete']>;
  /** A new conversation with the talk up to `messageId`; the source stays. Never repeated by itself. */
  branch(fence: RequestFenceV1, sessionId: string, messageId: number): Promise<NanoCloudRichAnswersV1['branch']>;
  linked(fence: RequestFenceV1): Promise<NanoCloudRichAnswersV1['linked']>;
  /** The user's explicit decision. */
  decideLinked(fence: RequestFenceV1, id: number, decision: NanoCloudLinkedDecisionV1): Promise<NanoCloudRichAnswersV1['decideLinked']>;
  history(fence: RequestFenceV1, sessionId: string, page?: { readonly offset?: number; readonly limit?: number }): Promise<NanoCloudRichAnswersV1['history']>;
  /** Opens the system file dialog in the host. */
  pickFiles(fence: RequestFenceV1): Promise<NanoCloudRichAnswersV1['pickFiles']>;
  releaseFiles(fence: RequestFenceV1, files: readonly string[]): Promise<NanoCloudRichAnswersV1['releaseFiles']>;
  /** Exactly one request of the resumable upload of one picked file. */
  uploadStep(fence: RequestFenceV1, file: string): Promise<NanoCloudRichAnswersV1['uploadStep']>;
  cancelUpload(fence: RequestFenceV1, file: string): Promise<NanoCloudRichAnswersV1['cancelUpload']>;
  /** One message with attachments, once; `streaming` names a v2 reader. */
  send(fence: RequestFenceV1, send: NanoCloudSendRichInput, agentId?: number): Promise<NanoCloudRichAnswersV1['send']>;
  /** Opens the system save dialog in the host and streams the file to the granted path. */
  saveFile(fence: RequestFenceV1, file: string): Promise<NanoCloudRichAnswersV1['saveFile']>;
}

export function createNanoCloudRichClient(invoke: HostInvoke): NanoCloudRichClient {
  async function call<C extends NanoCloudRichCommandKeyV1>(command: C, request: unknown, selected = false): Promise<NanoCloudRichAnswersV1[C]> {
    if (hostRemote) throw new NanoCloudRichOperationError('stale-fence');
    let raw: unknown;
    try {
      // Each decoder key is a command of the contract (indexing fails to compile otherwise).
      raw = await invoke<unknown>(selected ? NANO_CLOUD_CATALOG_COMMANDS_V1.sendRich : NANO_CLOUD_RICH_COMMANDS_V1[command], { request });
    } catch (error) {
      throw nanoCloudRichError(error);
    }
    const decoded = decodeNanoCloudRichAnswer(command, raw);
    if (decoded === undefined) throw new NanoCloudRichOperationError('invalid-answer');
    return decoded;
  }

  /** A request this client would refuse to send is a local `invalid`, never a host call. */
  function build<T>(make: () => T): T {
    try {
      return make();
    } catch {
      throw new NanoCloudRichOperationError('invalid');
    }
  }

  // Async, so a request this client refuses rejects like a host refusal instead of throwing.
  return {
    policy: async (fence) => call('policy', build(() => nanoCloudRichFencedRequest(fence))),
    steer: async (fence, turnId, text) => call('steer', build(() => nanoCloudSteerRequest(fence, turnId, text))),
    search: async (fence, query, sessionIds) => call('search', build(() => nanoCloudSearchRequest(fence, query, sessionIds))),
    deleteConversation: async (fence, sessionId) => call('delete', build(() => nanoCloudDeleteRequest(fence, sessionId))),
    branch: async (fence, sessionId, messageId) => call('branch', build(() => nanoCloudBranchRequest(fence, sessionId, messageId))),
    linked: async (fence) => call('linked', build(() => nanoCloudRichFencedRequest(fence))),
    decideLinked: async (fence, id, decision) => call('decideLinked', build(() => nanoCloudDecideLinkedRequest(fence, id, decision))),
    history: async (fence, sessionId, page = {}) => call('history', build(() => nanoCloudRichHistoryRequest(fence, sessionId, page))),
    pickFiles: async (fence) => call('pickFiles', build(() => nanoCloudRichFencedRequest(fence))),
    releaseFiles: async (fence, files) => call('releaseFiles', build(() => nanoCloudReleaseFilesRequest(fence, files))),
    uploadStep: async (fence, file) => call('uploadStep', build(() => nanoCloudFileRequest(fence, file))),
    cancelUpload: async (fence, file) => call('cancelUpload', build(() => nanoCloudFileRequest(fence, file))),
    send: async (fence, send, agentId) => call('send', build(() => {
      const turn = nanoCloudSendRichRequest(fence, send);
      return agentId === undefined ? turn : cloudAgentTurn(agentId, turn);
    }), agentId !== undefined),
    saveFile: async (fence, file) => call('saveFile', build(() => nanoCloudFileRequest(fence, file))),
  };
}

/** The host client of the main window. Not imported by the shell yet. */
export const nanoCloudRichHost: NanoCloudRichClient = createNanoCloudRichClient(hostInvoke);
