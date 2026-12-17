/**
 * The port of one personal cloud conversation owner. The models of this directory depend only on it, so the desktop
 * (`app/cloud-rich/desktopRichPort.ts`, over the host commands of
 * `contracts/nano-cloud-rich-v1.ts`) and a browser host can supply the same
 * models; neither the models nor their components know Tauri or a transport.
 *
 * A port instance belongs to exactly one owner: account, location and owner
 * generation. Its calls carry no fence because the implementation binds it,
 * checks the fence every answer repeats and rejects with
 * `PortFailure('stale')` when the answer belongs to an owner that is gone,
 * or when the host refused the owner's fence (`stale-fence`): either way
 * that fence is not the host's current one, and the owner reads its context
 * again ({@link withFreshContext}). Signed out, in safe mode or without the
 * family the implementation refuses without a Nano request (the host does;
 * the port never falls back).
 */
import type {
  NanoCloudBranchV1,
  NanoCloudFileRefV1,
  NanoCloudLinkedDecisionV1,
  NanoCloudLinkedV1,
  NanoCloudRichPolicyV1,
  NanoCloudSearchHitV1,
  NanoCloudSendRichAnswerV1,
} from '../../../../../contracts/nano-cloud-rich-v1';
import type { NanoCloudHistoryPageV1, NanoCloudTurnStateV1 } from '../../../../../contracts/nano-cloud-v1';
import type { NanoModeIdV1 } from '../../../../../contracts/nano-server-v1';
import type { RequestFenceV1 } from '../../../../../contracts/work-location-v1';
import { failureCode, type FileTransferPort } from '../cloud-transfer/transferPort';

/**
 * The owner a port is opened for, as the conversation store binds it: a
 * stable identity of the location and its fence while it is the store's
 * owner. A port implementation (the desktop host's, a browser's) issues
 * every call under that fence and drops answers for an owner that is gone.
 */
export interface RichOwner {
  /** The location's stable key (`workLocationKeyV1`): equal keys are the same owner across runs. */
  readonly key: string;
  /** The owner's fence now; `undefined` once it is not the store's owner any more. */
  fence(): RequestFenceV1 | undefined;
  /**
   * A `streaming` send answer the port does not deliver (its owner is gone,
   * or it repeats another fence) names a host reader nobody reads: the
   * stream's read owner closes it under the fence the send was issued with.
   * Without this the reader stays until the host drops it with its custody.
   */
  abandonStream?(issued: RequestFenceV1, streamId: string): void;
}

/** How a host opens the port of one owner. Injected: shared code never reaches a host singleton. */
export type CloudConversationPortFactory = (owner: RichOwner) => CloudConversationPort;

/** An answer without the protocol and fence its port already checked. */
export type Body<T> = T extends unknown ? Omit<T, 'protocol' | 'fence'> : never;

export type SteerResult = { readonly outcome: 'steered'; readonly turn: NanoCloudTurnStateV1 } | { readonly outcome: 'unconfirmed' };
export interface SearchResult {
  /** The query as the host sent it (trimmed); an answer to another query is not this one's. */
  readonly query: string;
  readonly hits: readonly NanoCloudSearchHitV1[];
  readonly indexing: boolean;
}
export type DeleteResult = 'deleted' | 'already-gone' | 'unconfirmed';
export type BranchResult = { readonly outcome: 'branched'; readonly branch: NanoCloudBranchV1 } | { readonly outcome: 'unconfirmed' };
export interface LinkedResult {
  readonly linked: readonly NanoCloudLinkedV1[];
  readonly activeSessionIds: readonly string[];
  readonly wakePending: boolean;
}
export type DecideResult = { readonly outcome: 'decided'; readonly linked: NanoCloudLinkedV1 } | { readonly outcome: 'unconfirmed' };
export interface HistoryResult {
  readonly page: NanoCloudHistoryPageV1;
  readonly files: readonly NanoCloudFileRefV1[];
}
export type SendResult = Body<NanoCloudSendRichAnswerV1>;

/** A new conversation can be named later. An existing one cannot be retargeted. */
export function sameCloudSession(expected: string | null, actual: string | null): boolean {
  return expected === null || actual === null || expected.toLowerCase() === actual.toLowerCase();
}

/** One user message: created once, kept for every explicit retry. */
export interface OutgoingMessageV1 {
  /** Only for the first turn with an advertised additional cloud agent. */
  readonly agentId?: number;
  readonly clientMessageId: string;
  readonly sessionId: string | null;
  readonly message: string;
  readonly model: NanoModeIdV1 | null;
  readonly files: readonly string[];
}

export interface CloudConversationPort {
  /** The owner's opaque identity; equal strings are the same owner. Keys local stores (the temporary queue). */
  readonly owner: string;
  policy(): Promise<NanoCloudRichPolicyV1>;
  steer(turnId: string, text: string): Promise<SteerResult>;
  search(query: string, sessionIds: readonly string[] | null): Promise<SearchResult>;
  deleteConversation(sessionId: string): Promise<DeleteResult>;
  branch(sessionId: string, messageId: number): Promise<BranchResult>;
  linked(): Promise<LinkedResult>;
  decideLinked(id: number, decision: NanoCloudLinkedDecisionV1): Promise<DecideResult>;
  history(sessionId: string, page: { readonly offset?: number; readonly limit?: number }): Promise<HistoryResult>;
  /** One send of `message`, once; a retry is a new explicit call with the same message. */
  send(message: OutgoingMessageV1): Promise<SendResult>;
  readonly transfer: FileTransferPort;
}

/**
 * The port as the models of one owner use it. A call refused `stale` asks
 * that owner for a fresh context (`stale`), once for each refused call, and
 * stays refused for its caller, which never repeats it: nano-cloud-v1 has the
 * host refuse a fence that is not its current location, generation and
 * custody with `stale-fence`, "so the WebView reads the context again", and
 * an answer under another fence tells the same. `stale` decides whether the
 * owner is still current: an answer of an owner that is gone asks for
 * nothing (a newer owner has its own context). Every answer and every other
 * refusal passes unchanged.
 */
export function withFreshContext(port: CloudConversationPort, stale: () => void): CloudConversationPort {
  const guard = <A extends readonly unknown[], R>(call: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    try {
      return await call(...args);
    } catch (error) {
      if (failureCode(error) === 'stale') stale();
      throw error;
    }
  };
  const transfer = port.transfer;
  return {
    owner: port.owner,
    policy: guard(() => port.policy()),
    steer: guard((turnId: string, text: string) => port.steer(turnId, text)),
    search: guard((query: string, sessionIds: readonly string[] | null) => port.search(query, sessionIds)),
    deleteConversation: guard((sessionId: string) => port.deleteConversation(sessionId)),
    branch: guard((sessionId: string, messageId: number) => port.branch(sessionId, messageId)),
    linked: guard(() => port.linked()),
    decideLinked: guard((id: number, decision: NanoCloudLinkedDecisionV1) => port.decideLinked(id, decision)),
    history: guard((sessionId: string, page: { readonly offset?: number; readonly limit?: number }) => port.history(sessionId, page)),
    send: guard((message: OutgoingMessageV1) => port.send(message)),
    transfer: {
      pick: guard(() => transfer.pick()),
      uploadStep: guard((file: string) => transfer.uploadStep(file)),
      cancelUpload: guard((file: string) => transfer.cancelUpload(file)),
      release: guard((files: readonly string[]) => transfer.release(files)),
      save: guard((file: string) => transfer.save(file)),
    },
  };
}
