/**
 * Cloud conversations in the current location (ADR-084): the list,
 * history, a send, the live turn, an explicit reconnect, stop and approvals.
 *
 * Owners and fences
 * - The store is bound to the host fence of the context the location store
 *   offers. Each binding is a new owner with its own memory and owner
 *   generation. Binding another location or account generation retires the
 *   old memory (list, history, turns) and its readers; server turns are never
 *   touched. Drafts and the route stay with their stable owner in storage.
 * - Every request is issued under `requestFence(host, ownerGeneration)`; its
 *   answer or stream frame is applied only when `acceptNanoCloudFence`
 *   accepts it for the current owner. History is kept per conversation, so a
 *   late answer of one conversation never shows in another.
 * - Showing another location changes the presentation only: while the shell
 *   shows this computer, every followed reader keeps being read, every draft
 *   stays, and nothing is sent or stopped. Only the owner's end (another
 *   location, account generation or family set, disposal) closes readers.
 *
 * Streams (the consumer-driven transport, contracts/nano-cloud-v2.ts)
 * - A `streaming` answer of a send or a reconnect names a host reader. This
 *   store is its read owner: one `readStream` is outstanding while the turn
 *   is followed, and the next is asked for only after the previous answer was
 *   applied. Nothing arrives unasked, so no frame can precede the answer that
 *   names its stream and nothing is buffered.
 * - An answer is applied only while its reader is still the one its turn
 *   follows under the current owner and repeats the fence it was asked under.
 *   A reader this window stops following (a gap, an answer it cannot trust,
 *   another owner, disposal, a streaming answer that arrives for nobody) is
 *   closed, unless the host already dropped it (its end, `not-open`, a
 *   refused fence). So no host reader waits for a read that never comes.
 *
 * Sends
 * - One `clientMessageId` per user send. The draft stays until the server
 *   accepted the send (`streaming` or `answered`); `busy` and the host's typed
 *   refusals mean the server did not take it. `interrupted`, an answer this
 *   window could not read (`invalid-answer`) and a failure outside the
 *   contract (`unknown`) mean the outcome is unknown: the send keeps its id
 *   and nothing is resent. Only the server's answer to an explicit retry
 *   settles it: the history names no client message id, so a message with
 *   the same text there (an older one, another client's) proves nothing.
 * - An explicit retry is the frozen send: its id, text, files and mode, and
 *   the draft acknowledgement it was sent with, whatever the composer holds
 *   now (Send again). Sending the same text, files and mode again from the
 *   composer is that retry too; anything else is a new message. A refused
 *   or `busy` send never ends the identity of an earlier send of unknown
 *   outcome: that send is said again once the refusal is read.
 * - Repeat sends a question the conversation already has as a new turn; it
 *   is not the composer's text, so the composer's draft stays.
 * - Nothing is sent to a conversation whose reply may still run: one being
 *   sent, followed or stopped, and one this window does not follow
 *   (`detached`). Sending then would replace that turn, whose id and cursor
 *   are the only way back to it; Reconnect follows it to its end and Stop
 *   ends it.
 * - A stop the server took for a reply nobody follows (its answered state
 *   has no outcome yet) only ends the request: the turn is not shown as
 *   stopped and may still run. Reconnect follows it to its end; Stop asks
 *   again.
 * - A reconnect that finds the turn gone (`turn-lost`) re-reads the history
 *   and says the reply may be incomplete; it never resends.
 *
 * No token, URL or server text reaches this store. The transcript is
 * projected by `cloudPresentation.ts` and never stored.
 *
 * Full personal conversations (contracts/nano-cloud-rich-v1.ts)
 * - Only a context that declares `conversations` 2, with the host's rich
 *   options, gives its owner a {@link CloudRichOwner}; its port is opened for
 *   exactly that owner and ends with it. Without either the store is the v1
 *   store above, request for request. Another family set is another owner.
 * - History pages then come with the owner-bound server files of their
 *   attachments; a send with files is the rich send (its stream is read like
 *   any v2 stream here), every other send stays the v2 send and names the
 *   picked mode only when the entitlements mark it available.
 * - The files of a send stay in the tray, like its draft, until the server
 *   accepted the send; an explicit retry is the same text, files and mode
 *   with the same client message id. Nothing is resent, branched, decided or
 *   deleted by itself.
 * - The linked conversations are read when the owner is shown and again when
 *   a turn of the owner ends with its outcome (a proposal may have come with
 *   it); a read, never a decision.
 *
 * Cloud pipelines (contracts/nano-cloud-graphs-v1.ts, `cloudGraphState.svelte.ts`)
 * - Only a context that declares `graphs` 1, with the host's graphs port
 *   (`options.graphs`), gives its owner a {@link CloudGraphs}; its requests
 *   are issued under the owner's fence and end with it. Without either, the
 *   cloud location is exactly as before: schedules stay a read and the
 *   separate cloud window stays the way to the graphs page.
 * - Leaving the pipelines with unsaved editor changes (another cloud route)
 *   waits for the person's choice (`leave`): save and continue, discard, or
 *   keep editing. Showing this computer keeps them in memory. Another
 *   location, account generation or family set closes them: they belong to
 *   that profile and are never carried into another one; the next owner says
 *   so (`graphsClosed`).
 */
import type { ConversationIdentity, ConversationMessageAction, ConversationSnapshot } from '../../../../../contracts/conversation-presentation-v1';
import type { CloudWorkLocationV1, HostFenceV1, RequestFenceV1 } from '../../../../../contracts/work-location-v1';
import { workLocationKeyV1 } from '../../../../../contracts/work-location-v1';
import type { CloudLocationContextV2 } from '../../../../../contracts/work-location-v2';
import type { NanoCloudAgentV1 } from '../../../../../contracts/nano-cloud-catalog-v1';
import type { CloudCatalogClient } from '../../host-api/nanoCloudCatalog';
import { CATALOG_GRAPHS_FALLBACK_GRANT, CATALOG_PAGE_GRANTS, type CatalogDestinationV1 } from '../../../../../contracts/nano-cloud-schedules-v3';
import { isNanoCloudBlank, isNanoCloudSessionId, type NanoCloudHistoryPageV1 } from '../../../../../contracts/nano-cloud-v1';
import { NANO_CLOUD_RICH_FAMILY, type NanoCloudFileRefV1 } from '../../../../../contracts/nano-cloud-rich-v1';
import type { NanoEntitlementsV1, NanoModeIdV1 } from '../../../../../contracts/nano-server-v1';
import { NANO_CLOUD_ERROR_COPY, NanoCloudOperationError, nanoCloudError, type NanoCloudClientErrorCode } from '../../host-api/nanoCloudErrors';
import { nanoCloudRichErrorCopy, type NanoCloudRichClientErrorCode } from '../../host-api/nanoCloudRichErrors';
import { collectFullHistory, downloadHistoryFile, HistoryFileIndex, withServerFiles } from '../../shared/cloud-conversations/historyFiles';
import type { ControlOptions } from '../../shared/cloud-conversations/messageControls';
import type { RememberOutcome } from '../../shared/cloud-conversations/temporary';
import { modeForSend, modeOptions, type ModeOption } from '../../shared/cloud-conversations/turnTools';
import { failureCode } from '../../shared/cloud-transfer/transferPort';
import { hasCloudFamily } from '../../shared/location/cloudFamilies';
import type {
  NanoCloudReadStreamAnswerV2,
  NanoCloudShellClient,
  NanoCloudTurnEventsAnswerV2,
} from '../../host-api/nanoCloudStreamClient';
import { sameCloudSession, type SendResult } from '../../shared/cloud-conversations/richPort';
import {
  acceptNanoCloudFence,
  createNanoCloudClientMessageId,
  stepNanoCloudCursor,
  type NanoCloudApprovalChoiceV1,
  type NanoCloudApprovalV1,
  type NanoCloudAttachmentV1,
  type NanoCloudConversationV1,
  type NanoCloudHistoryMessageV1,
  type NanoCloudJournalEventV1,
  type NanoCloudStreamEndV1,
} from '../../host-api/nanoCloudWire';
import { cloudConversationIdentity, hostFence, requestFence, sameHostFence } from '../../shared/location/workLocation';
import { locationStorageKey, readStoredJson, writeStoredJson } from '../location/locationStorage';
import { CloudDrafts, NEW_AGENT_PREFIX, NEW_CONVERSATION } from './cloudDrafts';
import type { cloudShortcutActions } from './cloudAssistants.svelte';
import { CloudLiveReply } from './cloudLiveReply';
import { cloudControlItems, cloudSnapshot, historyBlocks, historyMessageIds, type CloudCopy, type CloudLiveStep, type CloudLiveView } from './cloudPresentation';
import { CloudRichOwner, type CloudRichOptions } from './cloudRich.svelte';
import { CloudGraphs } from './cloudGraphState.svelte';
import { NANO_CLOUD_GRAPHS_FAMILY } from '../../../../../contracts/nano-cloud-graphs-v1';
import type { NanoCloudGraphsPort } from '../../host-api/nanoCloudGraphsPort';
import { staleCode } from '../cloudGraphs/cloudGraphPersistence';
import { appendToDraft } from '../review/review';

export { NEW_CONVERSATION } from './cloudDrafts';

/** Every code a cloud command of this store can be refused with: the v1/v2 codes and the rich family's. */
export type CloudErrorCode = NanoCloudClientErrorCode | NanoCloudRichClientErrorCode;

/** The English source string of a refusal (the locale catalog translates it); host text is never shown. */
export function cloudErrorCopy(code: CloudErrorCode): string {
  return Object.hasOwn(NANO_CLOUD_ERROR_COPY, code) ? NANO_CLOUD_ERROR_COPY[code as NanoCloudClientErrorCode] : nanoCloudRichErrorCopy(code as NanoCloudRichClientErrorCode);
}

/** What the cloud location shows: a new conversation, one server conversation, or the cloud pipelines. */
export type CloudRoute =
  | { readonly name: 'home' }
  | { readonly name: 'conversation'; readonly sessionId: string }
  | { readonly name: 'graphs' };

/** A route change that waits for the person's choice about unsaved pipeline changes. */
export interface CloudLeaveRequest {
  readonly route: CloudRoute;
  /** Open this saved pipeline once the choice is made (a schedule's pipeline). */
  readonly draftId?: string;
}

/** Why the pipelines of the previous owner were closed with something unfinished. */
export type CloudGraphsClosed = 'unsaved' | 'pending';

const HOME: CloudRoute = Object.freeze({ name: 'home' });
const GRAPHS: CloudRoute = Object.freeze({ name: 'graphs' });
const ROUTE = 'cloud.route';
const OLDER_PAGE = 50;

/**
 * - `sending`: the send was made and its answer has not arrived;
 * - `streaming`: this window follows the turn's stream;
 * - `detached`: the turn may still run, but this window does not follow it;
 * - `unconfirmed`: the send's outcome is unknown (`interrupted`);
 * - `finished`: the stream ended with the turn's outcome.
 */
export type CloudTurnPhase = 'sending' | 'streaming' | 'detached' | 'unconfirmed' | 'finished';

/** Why a turn that may still run is not followed: the connection to it ended, or the turn was found running. */
export type CloudDetachReason = 'connection' | 'found';

export interface CloudTurnStatus {
  readonly phase: CloudTurnPhase;
  readonly stopped: boolean;
  readonly failed: boolean;
  /** The server may still run the turn: stopping it is offered. */
  readonly mayRun: boolean;
  readonly stopping: boolean;
  readonly reconnecting: boolean;
  readonly detached: CloudDetachReason | undefined;
  /** A decision is pending. */
  readonly waiting: boolean;
}

/** What a conversation tells the person besides its transcript. */
export type CloudNotice =
  /** The send's outcome is unknown; nothing was resent. */
  | { readonly kind: 'unconfirmed' }
  /** Another reply runs in this conversation; the message was not sent. */
  | { readonly kind: 'busy' }
  /** Nano Cloud no longer knows the reply; the history shows what it saved. */
  | { readonly kind: 'lost' }
  /** A reconnect got no answer; the turn may still run. */
  | { readonly kind: 'reconnect-failed' }
  /** A branch was asked for and its outcome is unknown: it may appear in the list; it was not asked for again. */
  | { readonly kind: 'branch-unconfirmed' }
  /** A download broke off: the granted target is unchanged and nothing partial remains. */
  | { readonly kind: 'download-interrupted' }
  | { readonly kind: 'failed'; readonly code: CloudErrorCode };

export interface CloudConversationsOptions {
  /** The signed-in desktop shell supplies the native assistant launch port. */
  readonly shortcuts?: typeof cloudShortcutActions;
  /** Only the signed-in cloud shell supplies a native catalog port. */
  readonly catalog?: (current: () => RequestFenceV1 | undefined) => CloudCatalog;
  /** A command was refused as `stale-fence`: the location store reads the host's context again. */
  readonly onStale: () => void;
  /**
   * The host's full personal conversations: used for an owner whose context
   * declares `conversations` 2. Without it every owner is a v1 owner.
   */
  readonly rich?: CloudRichOptions;
  /**
   * The host's cloud graphs port (`nanoCloudGraphsHost`): used for an owner
   * whose context declares `graphs` 1. Without it no owner has pipelines.
   */
  readonly graphs?: NanoCloudGraphsPort;
}

/** The page size of a full-history read (print), as the web reads it. */
const FULL_HISTORY_PAGE = 50;

interface History {
  readonly sessionId: string;
  messages: readonly NanoCloudHistoryMessageV1[];
  offset: number;
  hasOlder: boolean;
  loaded: boolean;
  loading: boolean;
  loadingOlder: boolean;
  error: CloudErrorCode | undefined;
  request: number;
  /** The server files of the loaded messages (rich owners), by absolute message position. */
  files: ReadonlyMap<number, readonly NanoCloudFileRefV1[]>;
}

interface Turn {
  readonly agentId: number | undefined;
  /** The conversation it belongs to now: a session id, or {@link NEW_CONVERSATION} until the server names it. */
  conversation: string;
  /** Where it was sent from. */
  readonly origin: string;
  readonly clientMessageId: string;
  /** The text this window sent; empty for a turn found running. */
  readonly message: string;
  /** The picked files it carries (handles, in order); a send with files is the rich send. */
  readonly files: readonly string[];
  /** The mode it names; `null`: the server's default. */
  readonly model: NanoModeIdV1 | null;
  /** The temporary conversation it was sent in (`TemporaryModel.conversation()`): the session it names is temporary. */
  readonly temporary: number | null;
  /** Absolute history position of the first message that can belong to this turn. */
  readonly base: number;
  readonly issued: RequestFenceV1;
  turnId: string | undefined;
  sessionId: string | null;
  phase: CloudTurnPhase;
  detached: CloudDetachReason | undefined;
  /** The host reader this window follows the turn with; undefined while it is not followed. */
  reader: Reader | undefined;
  cursor: number;
  readonly reply: CloudLiveReply;
  steps: CloudLiveStep[];
  stepSerial: number;
  attachments: readonly NanoCloudAttachmentV1[];
  approval: NanoCloudApprovalV1 | undefined;
  progress: boolean;
  failed: boolean;
  stopped: boolean;
  /** Stop is pending: its request waits for its answer, or the server took it and the followed stream reports the end. */
  stopping: boolean;
  /** A stop request waits for its answer. */
  stopRequested: boolean;
  approving: boolean;
  reconnecting: boolean;
  /** A history read after the end has the turn's own messages; the live view is then retired. */
  settleRequest: number | undefined;
  /** Clears the draft this send came from, unless it was edited since; an explicit retry keeps it. */
  acknowledge: (() => void) | undefined;
}

/** What one send carries; an explicit retry carries the frozen send of its turn. */
interface Outgoing {
  readonly agentId: number | undefined;
  readonly conversation: string;
  readonly clientMessageId: string;
  readonly message: string;
  readonly files: readonly string[];
  readonly model: NanoModeIdV1 | null;
  readonly temporary: number | null;
}

/** One host reader of a turn's stream and its read owner (see "Streams"). */
interface Reader {
  readonly owner: Owner;
  readonly turn: Turn;
  readonly streamId: string;
  /** Cleared once this window stopped following it; a later answer is dropped. */
  following: boolean;
}

interface Conversation {
  history: History | undefined;
  turn: Turn | undefined;
  notice: CloudNotice | undefined;
}

interface Owner {
  shortcuts?: ReturnType<typeof cloudShortcutActions>;
  catalog?: CloudCatalog;
  selectedAgent?: NanoCloudAgentV1;
  readonly host: HostFenceV1;
  readonly location: CloudWorkLocationV1;
  readonly fence: RequestFenceV1;
  /** The declared family pairs of its context: another set is another owner. */
  readonly families: string;
  list: readonly NanoCloudConversationV1[] | undefined;
  listLoading: boolean;
  listError: NanoCloudClientErrorCode | undefined;
  listRequest: number;
  turnsChecked: boolean;
  readonly conversations: Map<string, Conversation>;
  /** The full personal conversations of a context that declares them. */
  rich: CloudRichOwner | undefined;
  /** The cloud pipelines of a context that declares them. */
  graphs: CloudGraphs | undefined;
  /** Whether the context declares the company sections (`business`): a company workspace. */
  readonly company: boolean;
}

/** The family pairs of a context, in a fixed order. */
function familiesKey(context: CloudLocationContextV2): string {
  return context.families.map((family) => `${family.id}:${family.version}`).sort().join(',');
}

const sameFiles = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((file, index) => file === b[index]);

/** The refs of one history page by absolute message position; a ref that names nothing in the page is not kept. */
function pageFiles(offset: number, messages: readonly NanoCloudHistoryMessageV1[], files: readonly NanoCloudFileRefV1[]): Map<number, NanoCloudFileRefV1[]> {
  const result = new Map<number, NanoCloudFileRefV1[]>();
  for (const ref of files) {
    const message = messages[ref.message];
    if (message === undefined || ref.attachment >= message.attachments.length) continue;
    const position = offset + ref.message;
    const list = result.get(position);
    if (list === undefined) result.set(position, [ref]);
    else list.push(ref);
  }
  return result;
}

function readRoute(owner: HostFenceV1): CloudRoute {
  const stored = readStoredJson(locationStorageKey(owner.location, ROUTE));
  if (typeof stored !== 'object' || stored === null) return HOME;
  const value = stored as { name?: unknown; sessionId?: unknown };
  return value.name === 'conversation' && typeof value.sessionId === 'string' && isNanoCloudSessionId(value.sessionId)
    ? { name: 'conversation', sessionId: value.sessionId }
    : HOME;
}

const role = (message: NanoCloudHistoryMessageV1): string => message.role.trim().toLowerCase();

/**
 * Whether a refused send establishes that the server did not take the
 * message (contracts/nano-cloud-v1.ts, `NanoCloudSendAnswerV1`): every typed
 * refusal of the host, and a request this client would not make. An answer
 * this window could not read (`invalid-answer`: the host may already have
 * sent the message), a failure outside the contract (`unknown`) and a code
 * the send command never answers (`read-pending`) leave the outcome unknown.
 */
function definiteSendRefusal(code: CloudErrorCode): boolean {
  switch (code) {
    case 'invalid':
    case 'safe-mode':
    case 'stale-fence':
    case 'sign-in-required':
    case 'device-revoked':
    case 'client-too-old':
    case 'scope-missing':
    case 'feature-unavailable':
    case 'mode-locked':
    case 'workspace-not-found':
    case 'profile-unavailable':
    case 'not-found':
    case 'turn-not-found':
    case 'turn-not-running':
    case 'approval-not-pending':
    case 'credits-exhausted':
    case 'rate-limited':
    case 'offline':
    case 'upstream-unavailable':
    case 'unsupported-server':
    // The rich send's refusals: the host or the server refused this message before taking it (an inline
    // body the host breaks off is never received whole, `contracts/nano-cloud-rich-v1.ts`).
    case 'turn-busy':
    case 'steer-not-accepted':
    case 'session-rejected':
    case 'attachment-format':
    case 'attachment-count':
    case 'attachment-too-large':
    case 'attachment-empty':
    case 'attachment-pending':
    case 'attachment-changed':
    case 'upload-not-found':
    case 'upload-gone':
    case 'storage-quota':
    case 'file-changed':
    case 'file-unavailable':
    case 'file-not-found':
    case 'handle-unknown':
    case 'step-pending':
    case 'proposal-closed':
    case 'linked-limit':
    case 'linked-disabled':
    case 'linked-not-found':
    case 'linked-rejected':
    case 'dialog-unavailable':
      return true;
    case 'read-pending':
    case 'invalid-answer':
    case 'unknown':
      return false;
    default: {
      const exhaustive: never = code;
      return exhaustive;
    }
  }
}

/** The turn may still be sent, followed, stopped or run: another send would replace it. */
function occupied(turn: Turn | undefined): boolean {
  return turn !== undefined && (turn.phase === 'sending' || turn.phase === 'streaming' || turn.phase === 'detached' || turn.stopping || turn.stopRequested);
}

export interface CloudCatalog {
  readonly agents?: CloudCatalogClient['agents'];
  readonly skills?: CloudCatalogClient['skills'];
  readonly tasks?: CloudCatalogClient['tasks'];
  readonly schedules?: CloudCatalogClient['schedules'];
  readonly schedulesV2?: CloudCatalogClient['schedulesV2'];
  readonly schedulesV3?: CloudCatalogClient['schedulesV3'];
  readonly open?: CloudCatalogClient['open'];
  readonly canOpen?: (destination: CatalogDestinationV1) => boolean;
}

/** Slash is forbidden in server session ids, so agent drafts cannot alias a session. */
function draftKey(owner: Owner | undefined, conversation: string): string {
  const id = owner?.selectedAgent?.id;
  return conversation === NEW_CONVERSATION && id ? NEW_AGENT_PREFIX + id : conversation;
}

/**
 * Whether the history already holds this turn's message (the last user
 * message at or after the turn's base with exactly its text) and an answer
 * after it. Only positions and equal text decide; nothing is guessed.
 */
function inHistory(history: History | undefined, turn: Turn): { readonly user: boolean; readonly reply: boolean } {
  if (history === undefined || !history.loaded || turn.message === '') return { user: false, reply: false };
  const messages = history.messages;
  let index = messages.length - 1;
  while (index >= 0 && role(messages[index]!) !== 'user') index -= 1;
  if (index < 0 || history.offset + index < turn.base || messages[index]!.content.trim() !== turn.message.trim()) return { user: false, reply: false };
  const reply = messages.slice(index + 1).some((message) => role(message) === 'assistant' && message.finishReason !== 'tool_calls' && message.content.trim() !== '');
  return { user: true, reply };
}

export class CloudConversations {
  /** What the cloud location shows. */
  route = $state.raw<CloudRoute>(HOME);
  /**
   * The account's entitlements as the shell has them (`setEntitlements`):
   * the only source of modes. Never read from the host here.
   */
  private entitlements = $state.raw<NanoEntitlementsV1 | null>(null);
  private version = $state(0);
  private draftVersion = $state(0);
  private owner: Owner | undefined;
  private shown = false;
  private generation = 0;
  private readonly drafts = new CloudDrafts();
  private disposed = false;
  /** A route change waiting for the person's choice about unsaved pipeline changes. */
  leave = $state.raw<CloudLeaveRequest | undefined>(undefined);
  /** The conversation whose composer takes the focus once it is on screen. */
  composerFocus = $state.raw<string | undefined>(undefined);
  /** Why the previous owner's pipelines were closed, and the account they belonged to. */
  private closedGraphs = $state.raw<{ readonly reason: CloudGraphsClosed; readonly accountId: string } | undefined>(undefined);

  /**
   * The previous owner's pipelines were closed with unsaved changes or an
   * unconfirmed request. Said only to the same account (another profile or
   * workspace of it); nothing about one account is told to another.
   */
  get graphsClosed(): CloudGraphsClosed | undefined {
    void this.version;
    const closed = this.closedGraphs;
    return closed !== undefined && this.owner?.location.accountId === closed.accountId ? closed.reason : undefined;
  }

  constructor(
    private readonly client: NanoCloudShellClient,
    private readonly options: CloudConversationsOptions,
  ) {}

  // ---- lifecycle ----------------------------------------------------------------

  /**
   * Starts the store. There is nothing to listen to: every stream frame is
   * the answer of a read this store makes. False once disposed.
   */
  start(): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    // A reload or a closed window right after typing keeps the draft (the write is otherwise delayed).
    if (typeof window !== 'undefined') window.addEventListener('pagehide', this.pageHidden);
    return Promise.resolve(true);
  }

  private readonly pageHidden = (): void => this.drafts.flush();

  /** Closes every reader of this store; answers that arrive later close the readers they name. */
  dispose(): void {
    if (this.disposed) return;
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', this.pageHidden);
    this.drafts.flush();
    this.retire();
    this.disposed = true;
  }

  /**
   * The context the location store offers now (undefined: none). Another
   * location, account generation or set of declared families is a new
   * owner; the same one keeps its memory.
   */
  bind(context: CloudLocationContextV2 | undefined): void {
    if (this.disposed) return;
    const host = context === undefined ? undefined : hostFence(context.location, context.accountGeneration, context.custodyStamp);
    const families = context === undefined ? '' : familiesKey(context);
    const current = this.owner;
    if (current !== undefined && host !== undefined && sameHostFence(current.host, host) && current.families === families) return;
    if (current === undefined && host === undefined) return;
    this.retire();
    if (context !== undefined && host !== undefined) {
      this.generation += 1;
      const owner: Owner = {
        host,
        location: context.location,
        fence: requestFence(host, this.generation),
        families,
        list: undefined,
        listLoading: false,
        listError: undefined,
        listRequest: 0,
        turnsChecked: false,
        conversations: new Map(),
        rich: undefined,
        graphs: undefined,
        company: hasCloudFamily(context, { id: 'business', version: 1 }) || hasCloudFamily(context, { id: 'business', version: 2 }),
      };
      owner.shortcuts = this.options.shortcuts?.(context, () => this.current(owner) ? owner.fence : undefined, this.options.onStale);
      const agent = hasCloudFamily(context, { id: 'personas', version: 1 });
      const skills = hasCloudFamily(context, { id: 'skills', version: 1 });
      const automation = hasCloudFamily(context, { id: 'automation', version: 1 });
      const graphPage = hasCloudFamily(context, CATALOG_GRAPHS_FALLBACK_GRANT);
      if (this.options.catalog && (agent || skills || automation || graphPage)) {
        const port = this.options.catalog(() => this.current(owner) ? owner.fence : undefined);
        const pages = hasCloudFamily(context, { id: 'workcatalog', version: 1 });
        const launch = port.open;
        const canOpenGraphs = pages && !!launch
          && ((automation && hasCloudFamily(context, CATALOG_PAGE_GRANTS.graphs)) || graphPage);
        const canOpen = (destination: CatalogDestinationV1): boolean => {
          if (!launch || !pages || typeof destination !== 'string' || !Object.hasOwn(CATALOG_PAGE_GRANTS, destination)) return false;
          if (destination === 'graphs') return canOpenGraphs;
          return hasCloudFamily(context, CATALOG_PAGE_GRANTS[destination]);
        };
        const open: CloudCatalogClient['open'] = async (destination) => {
          if (!this.current(owner)) throw new NanoCloudOperationError('stale-fence');
          if (!launch || !canOpen(destination)) throw new NanoCloudOperationError('feature-unavailable');
          await launch(destination);
        };
        owner.catalog = {
          ...(pages && launch && (skills || automation || canOpenGraphs) && { open, canOpen }),
          ...(pages && automation && port.schedulesV3 && { schedulesV3: port.schedulesV3 }),
          ...(agent && port.agents && { agents: port.agents }),
          ...(skills && port.skills && { skills: port.skills }),
          ...(automation && port.tasks && port.schedules && { tasks: port.tasks, schedules: port.schedules }),
          ...(automation && hasCloudFamily(context, { id: 'automation', version: 2 }) && port.schedulesV2
            && { schedulesV2: port.schedulesV2 }),
        };
      }
      const rich = this.options.rich;
      if (rich !== undefined && hasCloudFamily(context, NANO_CLOUD_RICH_FAMILY)) {
        const port = rich.port({
          key: workLocationKeyV1(context.location),
          // Only while it is this store's owner: a port call of an owner that is gone is refused before the host.
          fence: () => (this.current(owner) ? owner.fence : undefined),
          abandonStream: (issued, streamId) => void this.client.closeStream(issued, streamId).catch(() => undefined),
        });
        // A model's call refused `stale` while this is the owner: the location store reads the context again.
        owner.rich = new CloudRichOwner(port, rich, (sessionId) => this.stop(sessionId), () => {
          if (this.current(owner)) this.options.onStale();
        });
      }
      const graphs = this.options.graphs;
      if (graphs !== undefined && hasCloudFamily(context, NANO_CLOUD_GRAPHS_FAMILY)) {
        owner.graphs = new CloudGraphs(graphs, {
          fence: owner.fence,
          // Only while it is this store's owner: a call of an owner that is gone is refused before the host.
          current: () => (this.current(owner) ? owner.fence : undefined),
          // A refusal that means the location changed: the location store reads the context again.
          stale: (code) => {
            if (this.current(owner) && staleCode(code)) this.options.onStale();
          },
        }, {});
      }
      this.owner = owner;
      // The stable owner's drafts and route are restored only now, for this fresh context.
      this.drafts.bind(host);
      this.draftVersion += 1;
      const route = readRoute(host);
      // A temporary conversation an earlier visit left is never shown again; its owner deletes it.
      this.route = route.name === 'conversation' && owner.rich?.temporary.queued(route.sessionId) === true ? HOME : route;
      if (this.shown) this.reveal();
    }
    this.bump();
  }

  /** The account's entitlements (the shell's account status): the modes a send may name. */
  setEntitlements(entitlements: NanoEntitlementsV1 | null): void {
    this.entitlements = entitlements;
  }

  /** The modes a rich owner's send can name, from the entitlements only (none without them). */
  get modes(): readonly ModeOption[] {
    void this.version;
    const rich = this.owner?.rich;
    return rich === undefined ? [] : modeOptions(this.entitlements, rich.mode);
  }

  /** Picks the mode of the next sends; only one the entitlements mark available. */
  selectMode(mode: NanoModeIdV1, presented: CloudRichOwner | undefined = this.rich): void {
    const rich = this.owner?.rich;
    if (rich === undefined || presented !== rich) return;
    const matches = this.entitlements?.modes.filter((entry) => entry.id === mode);
    if (matches?.length !== 1 || !matches[0]?.available) return;
    rich.mode = mode;
  }

  /**
   * Whether the shell shows the cloud location. Hiding it changes the
   * presentation only: every followed reader keeps being read and nothing is
   * sent or stopped (see "Owners and fences").
   */
  setShown(shown: boolean): void {
    if (this.disposed || shown === this.shown) return;
    this.shown = shown;
    if (shown) this.reveal();
    this.showGraphs();
    this.bump();
  }

  /** The pipelines follow a running run only while they are on screen. */
  private showGraphs(): void {
    this.owner?.graphs?.setShown(this.shown && this.route.name === 'graphs');
  }

  /** Explicit sign-out: every draft and every value in memory goes; nothing is written later. */
  forgetAll(): void {
    this.drafts.forgetAll();
    this.draftVersion += 1;
    this.retire();
    // Nothing of the signed-out account is said to the next one.
    this.closedGraphs = undefined;
    this.bump();
  }

  private retire(): void {
    const owner = this.owner;
    if (owner === undefined) return;
    for (const conversation of owner.conversations.values()) {
      const reader = conversation.turn?.reader;
      // The host ends an old generation's readers itself and refuses this close then; it never reaches the server.
      if (reader !== undefined) this.unfollow(reader, undefined, true);
    }
    // Its port dispatches nothing more; a temporary session it left stays queued for the owner's next entry.
    owner.rich?.dispose();
    // Unsaved pipeline changes and unconfirmed requests belong to that profile: closed, never carried over.
    const graphs = owner.graphs;
    if (graphs !== undefined) {
      const accountId = owner.location.accountId;
      if (graphs.dirty) this.closedGraphs = { reason: 'unsaved', accountId };
      else if (graphs.pendingStart !== null || graphs.pendingStops.size > 0) this.closedGraphs = { reason: 'pending', accountId };
      graphs.dispose();
    }
    this.leave = undefined;
    this.composerFocus = undefined;
    this.drafts.unbind();
    this.draftVersion += 1;
    this.owner = undefined;
    this.route = HOME;
  }

  private current(owner: Owner): boolean {
    return !this.disposed && this.owner === owner;
  }

  private bump(): void {
    this.version += 1;
  }

  private reveal(): void {
    const owner = this.owner;
    if (owner === undefined) return;
    if (owner.list === undefined && !owner.listLoading) this.refreshList();
    if (this.route.name === 'conversation') void this.readHistory(this.route.sessionId);
    if (!owner.turnsChecked) void this.findRunningTurns(owner);
    owner.rich?.reveal();
    this.showGraphs();
  }

  private conversation(owner: Owner, key: string): Conversation {
    let found = owner.conversations.get(key);
    if (found === undefined) {
      found = { history: undefined, turn: undefined, notice: undefined };
      owner.conversations.set(key, found);
    }
    return found;
  }

  private failed(error: unknown): NanoCloudClientErrorCode {
    const code = nanoCloudError(error).code;
    if (code === 'stale-fence' || code === 'workspace-not-found' || code === 'profile-unavailable') this.options.onStale();
    return code;
  }

  /**
   * The code of a rich port call that failed while its owner is still this
   * store's owner. `stale` there is the host's fence refusal or an answer
   * under another fence: the location store reads the context again.
   */
  private richFailed(error: unknown): CloudErrorCode {
    return this.portCode(failureCode(error));
  }

  /** The full personal conversations of the current owner, when its context declares them. */
  get rich(): CloudRichOwner | undefined {
    void this.version;
    return this.owner?.rich;
  }

  /** The cloud pipelines of the current owner, when its context declares them and the host serves them. */
  get graphs(): CloudGraphs | undefined {
    void this.version;
    return this.owner?.graphs;
  }

  /** The current owner's workspace has the company sections: its pipelines are company work, not personal. */
  get company(): boolean {
    void this.version;
    return this.owner?.company ?? false;
  }

  // ---- reads --------------------------------------------------------------------

  get bound(): boolean {
    void this.version;
    return this.owner !== undefined;
  }

  get location(): CloudWorkLocationV1 | undefined {
    void this.version;
    return this.owner?.location;
  }

  /** The main agent's conversations, pinned first, else in the server's order; temporary ones are not listed. */
  get conversations(): readonly NanoCloudConversationV1[] {
    void this.version;
    const rich = this.owner?.rich;
    // The mirror is reactive: a session the temporary model hides leaves the list at once.
    const hidden = rich?.hidden;
    const list = (this.owner?.list ?? []).filter((item) => hidden === undefined || (hidden.size === 0 || !rich!.isHidden(item.id)));
    return [...list.filter((item) => item.pinned), ...list.filter((item) => !item.pinned)];
  }

  get listLoaded(): boolean {
    void this.version;
    return this.owner?.list !== undefined;
  }

  get listLoading(): boolean {
    void this.version;
    return this.owner?.listLoading ?? false;
  }

  get listError(): NanoCloudClientErrorCode | undefined {
    void this.version;
    return this.owner?.listError;
  }

  identity(sessionId: string): ConversationIdentity | undefined {
    void this.version;
    const owner = this.owner;
    return owner === undefined ? undefined : cloudConversationIdentity(owner.location, sessionId);
  }

  /** The history read of a conversation failed with this code (before anything was shown). */
  historyError(sessionId: string): CloudErrorCode | undefined {
    void this.version;
    const history = this.owner?.conversations.get(sessionId)?.history;
    return history !== undefined && !history.loaded ? history.error : undefined;
  }

  status(conversation: string): CloudTurnStatus | undefined {
    void this.version;
    const turn = this.owner?.conversations.get(conversation)?.turn;
    if (turn === undefined) return undefined;
    return {
      phase: turn.phase,
      stopped: turn.stopped,
      failed: turn.failed,
      mayRun: turn.turnId !== undefined && (turn.phase === 'streaming' || turn.phase === 'detached'),
      stopping: turn.stopping,
      reconnecting: turn.reconnecting,
      detached: turn.phase === 'detached' ? turn.detached : undefined,
      waiting: turn.approval !== undefined,
    };
  }

  notice(conversation: string): CloudNotice | undefined {
    void this.version;
    return this.owner?.conversations.get(conversation)?.notice;
  }

  /**
   * Whether a message can be sent to this conversation now (see "Sends"):
   * not while its reply may still run, also when this window does not follow
   * it. Its notice, Reconnect and Stop say why and lead back.
   */
  canSend(conversation: string): boolean {
    void this.version;
    const owner = this.owner;
    return owner !== undefined && this.shown && !occupied(owner.conversations.get(conversation)?.turn);
  }

  /**
   * The text of a send still waiting for its session (a new conversation the
   * server has not named yet). The first send of a temporary conversation the
   * person left belongs to no conversation shown here: its text is not shown.
   */
  pendingMessage(conversation: string): string | undefined {
    void this.version;
    const owner = this.owner;
    const turn = owner?.conversations.get(conversation)?.turn;
    if (turn === undefined || turn.phase === 'unconfirmed' || turn.phase === 'finished') return undefined;
    if (turn.temporary !== null && owner?.rich?.temporary.conversation() !== turn.temporary) return undefined;
    return turn.message;
  }

  /** The display snapshot of one server conversation; undefined without an owner. */
  snapshot(sessionId: string, copy: CloudCopy): ConversationSnapshot | undefined {
    void this.version;
    const owner = this.owner;
    if (owner === undefined || sessionId === NEW_CONVERSATION) return undefined;
    const memory = owner.conversations.get(sessionId);
    const history = memory?.history;
    const turn = memory?.turn;
    const live = turn === undefined || turn.phase === 'unconfirmed' ? undefined : this.liveView(turn, history);
    const following = turn !== undefined && (turn.phase === 'streaming' || turn.phase === 'sending');
    const snapshot = cloudSnapshot(
      {
        identity: cloudConversationIdentity(owner.location, sessionId),
        history: history?.messages ?? [],
        offset: history?.offset ?? 0,
        hasOlder: history?.hasOlder ?? false,
        loading: history === undefined || (!history.loaded && history.error === undefined),
        loadingOlder: history?.loadingOlder ?? false,
        historyFailed: history?.error !== undefined && history.loaded,
        live,
        // A decision can only be taken while this window follows the turn.
        approval: following ? turn.approval : undefined,
        connection: turn?.phase === 'detached' ? (turn.reconnecting ? 'reconnecting' : 'disconnected') : 'connected',
      },
      copy,
    );
    const rich = owner.rich;
    if (rich === undefined) return snapshot;
    const items = cloudControlItems({ history: history?.messages ?? [], offset: history?.offset ?? 0, live });
    const controls = rich.controls.controlsFor(items, this.controlOptions(owner, sessionId, turn))
      .map((control) => (rich.canCopy ? control : { ...control, actions: control.actions.filter((action) => action.kind !== 'copy') }))
      .filter((control) => control.actions.length > 0);
    return {
      ...snapshot,
      // An attachment with a server file can be downloaded; the others keep the generic card.
      attachments: withServerFiles(snapshot.attachments, this.fileIndex(history)),
      messageControls: controls,
    };
  }

  /** The rules of the message footer for one conversation now (`messageControls.ts`). */
  private controlOptions(owner: Owner, sessionId: string, turn: Turn | undefined): ControlOptions {
    const rich = owner.rich;
    return {
      sending: turn !== undefined && (turn.phase === 'sending' || turn.phase === 'streaming'),
      replyCanStart: this.shown && !occupied(turn),
      // As the web (`Home.Branch.cs` `CanBranchMessages`): a saved session while chat is available.
      canBranch: rich !== undefined && this.shown && isNanoCloudSessionId(sessionId),
      branchingBlockId: rich?.branching ?? null,
      copiedBlockId: rich?.copied ?? null,
    };
  }

  private liveView(turn: Turn, history: History | undefined): CloudLiveView {
    const seen = inHistory(history, turn);
    return {
      turnId: turn.turnId ?? turn.clientMessageId,
      userText: turn.message !== '' && !seen.user ? turn.message : null,
      replies: turn.reply.replies,
      steps: turn.steps,
      attachments: turn.attachments,
      running: turn.phase === 'sending' || turn.phase === 'streaming',
      progress: turn.progress,
      failed: turn.failed,
      stopped: turn.stopped,
      detached: turn.phase === 'detached',
      delivered: turn.phase !== 'sending',
    };
  }

  /** Sidebar state of a conversation: a decision is pending, or a reply is followed. */
  activity(sessionId: string): 'waiting' | 'running' | undefined {
    void this.version;
    const turn = this.owner?.conversations.get(sessionId)?.turn;
    if (turn?.approval !== undefined && turn.phase === 'streaming') return 'waiting';
    return turn !== undefined && (turn.phase === 'sending' || turn.phase === 'streaming') ? 'running' : undefined;
  }

  // ---- drafts -------------------------------------------------------------------

  get shortcuts(): ReturnType<typeof cloudShortcutActions> {
    void this.version;
    return this.owner?.shortcuts;
  }

  get catalog(): CloudCatalog | undefined {
    void this.version;
    return this.owner?.catalog;
  }

  get selectedAgent(): NanoCloudAgentV1 | undefined {
    void this.version;
    return this.owner?.selectedAgent;
  }

  catalogFailed(catalog: CloudCatalog, code: NanoCloudClientErrorCode): void {
    if (this.owner?.catalog === catalog && (code === 'stale-fence' || code === 'workspace-not-found' || code === 'profile-unavailable')) {
      this.options.onStale();
    }
  }

  agentId(conversation: string): number | undefined {
    if (conversation === NEW_CONVERSATION) return this.selectedAgent?.id ?? 0;
    return this.conversations.find((item) => item.id === conversation)?.agentId;
  }

  /** Switching never transfers a draft or an attachment to another recipient. */
  selectAgent(catalog: CloudCatalog, selected: NanoCloudAgentV1): boolean {
    const owner = this.owner;
    if (!owner || !catalog.agents || owner.catalog !== catalog || !this.shown || this.route.name !== 'home') return false;
    const turn = owner.conversations.get(NEW_CONVERSATION)?.turn;
    const rich = owner.rich;
    if (occupied(turn) || turn?.phase === 'unconfirmed' || rich?.temporaryActive || rich?.picking !== undefined
      || (rich?.existingTray(NEW_CONVERSATION)?.get().length ?? 0) > 0) return false;
    const memory = owner.conversations.get(NEW_CONVERSATION);
    if (memory && selected.id !== (owner.selectedAgent?.id ?? 0)) memory.notice = undefined;
    owner.selectedAgent = selected;
    this.draftVersion += 1;
    this.bump();
    return true;
  }

  draft(conversation: string): string {
    void this.draftVersion;
    return this.drafts.get(this.owner?.host, draftKey(this.owner, conversation));
  }

  setDraft(conversation: string, text: string): void {
    if (this.drafts.set(this.owner?.host, draftKey(this.owner, conversation), text)) this.draftVersion += 1;
  }

  /** Writes pending drafts now (the composer unmounts). */
  flushDrafts(): void {
    this.drafts.flush();
  }

  // ---- navigation ---------------------------------------------------------------

  /**
   * Shows a route. `draftId` (pipelines only) opens that saved pipeline of
   * this owner. Leaving unsaved pipeline changes, or replacing them with
   * another pipeline, waits for the person's choice (`leave`).
   */
  open(route: CloudRoute, draftId: string | undefined = undefined): void {
    const owner = this.owner;
    if (owner === undefined) return;
    const graphs = owner.graphs;
    if (route.name === 'graphs' && graphs === undefined) return;
    const next: CloudRoute = route.name === 'home' ? HOME : route.name === 'graphs' ? GRAPHS : { name: 'conversation', sessionId: route.sessionId };
    const target = next.name === 'graphs' ? draftId : undefined;
    const blocked = graphs?.dirty === true && (next.name === 'graphs'
      ? target !== undefined && target !== graphs.editor.graph.id
      : this.route.name === 'graphs');
    if (blocked) {
      this.leave = Object.freeze({ route: next, ...(target === undefined ? {} : { draftId: target }) });
      this.bump();
      return;
    }
    this.leave = undefined;
    this.go(owner, next, target);
  }

  /** The person's choice about unsaved pipeline changes before {@link leave} is followed. */
  async resolveLeave(choice: 'save' | 'discard' | 'keep'): Promise<void> {
    const request = this.leave;
    const owner = this.owner;
    const graphs = owner?.graphs;
    if (request === undefined || owner === undefined) return;
    if (choice === 'keep' || graphs === undefined) {
      this.leave = undefined;
      this.bump();
      return;
    }
    if (choice === 'save') {
      if (graphs.editor.busy) return;
      const saved = await graphs.editor.save();
      if (!this.current(owner) || this.leave !== request) return;
      // A refused or unconfirmed save stays on the pipeline with its reason.
      if (!saved) {
        this.leave = undefined;
        this.bump();
        return;
      }
    } else {
      graphs.discard();
    }
    this.leave = undefined;
    this.go(owner, request.route, request.draftId);
  }

  /** The closed-pipelines notice was read. */
  dismissGraphsClosed(): void {
    this.closedGraphs = undefined;
  }

  private go(owner: Owner, next: CloudRoute, draftId: string | undefined): void {
    // Another conversation or a new one leaves the temporary conversation (`temporary.ts`).
    const rich = owner.rich;
    const temporary = rich?.temporaryActive === true ? rich.temporarySession : undefined;
    if (temporary !== undefined && !(temporary !== null && next.name === 'conversation' && next.sessionId.toLowerCase() === temporary.toLowerCase())) {
      void this.leaveTemporary(owner);
    }
    this.route = next;
    writeStoredJson(locationStorageKey(owner.host.location, ROUTE), this.route);
    if (this.route.name === 'conversation' && this.shown) void this.readHistory(this.route.sessionId);
    this.showGraphs();
    const graphs = owner.graphs;
    // Never over unsaved changes of the same pipeline: `open` asked first for another one.
    if (next.name === 'graphs' && draftId !== undefined && graphs !== undefined && !graphs.dirty) void graphs.editor.open(draftId);
    this.bump();
  }

  // ---- the temporary conversation ---------------------------------------------------

  /** The temporary switch is offered: on in the new empty conversation, off while it is temporary. */
  get temporaryAvailable(): boolean {
    void this.version;
    void this.draftVersion;
    const owner = this.owner;
    const rich = owner?.rich;
    if (owner === undefined || rich === undefined) return false;
    return rich.temporaryActive || (this.route.name === 'home' && rich.temporary.canStart(this.temporaryContext(owner, rich)));
  }

  /** Turns the new empty conversation temporary, or leaves the temporary conversation (it is deleted). */
  toggleTemporary(): void {
    const owner = this.owner;
    const rich = owner?.rich;
    if (owner === undefined || rich === undefined) return;
    if (rich.temporaryActive) void this.leaveTemporary(owner);
    // Its text is kept in memory only, never written (`cloudDrafts.ts`).
    else if (this.route.name === 'home' && rich.temporary.start(this.temporaryContext(owner, rich))) this.drafts.keepUnwritten(owner.host, draftKey(owner, NEW_CONVERSATION));
    this.bump();
  }

  private temporaryContext(owner: Owner, rich: CloudRichOwner) {
    const tray = rich.existingTray(NEW_CONVERSATION);
    return {
      sessionId: null,
      replyRunning: occupied(owner.conversations.get(NEW_CONVERSATION)?.turn),
      hasDraft: this.drafts.get(owner.host, draftKey(owner, NEW_CONVERSATION)).trim() !== '' || (tray !== undefined && tray.get().length > 0),
      available: this.shown,
    };
  }

  /**
   * Leaves the temporary conversation: its texts, never written, go (they are
   * never kept as ordinary drafts); a running reply is stopped and the
   * session stays queued, otherwise it is deleted (`temporary.ts`). A first
   * send still waiting for its session keeps that obligation
   * (`nameTemporary`).
   */
  private async leaveTemporary(owner: Owner): Promise<void> {
    const rich = owner.rich;
    if (rich === undefined || !rich.temporaryActive) return;
    const conversation = rich.temporarySession ?? NEW_CONVERSATION;
    this.drafts.forgetUnwritten(owner.host);
    this.draftVersion += 1;
    const running = occupied(owner.conversations.get(conversation)?.turn);
    await rich.temporary.leave(running);
    if (this.current(owner)) this.bump();
  }

  /**
   * The server named the session of a temporary conversation's send
   * (`TemporaryModel.remember`): it is queued and hidden before anything
   * else. `kept`: the conversation's session, its text kept in memory only
   * as well; `left`: the person left that conversation, so it is never opened
   * and is left as the conversation was (`leaveNamed`).
   */
  private nameTemporary(owner: Owner, turn: Turn, sessionId: string): RememberOutcome | undefined {
    if (turn.temporary === null || owner.rich === undefined || !isNanoCloudSessionId(sessionId)) return undefined;
    const outcome = owner.rich.temporary.remember(sessionId, turn.temporary);
    if (outcome === 'kept') this.drafts.keepUnwritten(owner.host, sessionId);
    return outcome;
  }

  /** Leaves a session `nameTemporary` found left: a running reply is stopped, otherwise it is deleted. */
  private async leaveNamed(owner: Owner, sessionId: string, replyRunning: boolean): Promise<void> {
    await owner.rich?.temporary.leaveNamed(sessionId, replyRunning);
    if (this.current(owner)) this.bump();
  }

  // ---- the list -----------------------------------------------------------------

  refreshList(): void {
    const owner = this.owner;
    if (owner === undefined) return;
    const request = ++owner.listRequest;
    owner.listLoading = true;
    owner.listError = undefined;
    this.bump();
    void this.client.conversations(owner.fence).then(
      (answer) => {
        if (!this.current(owner) || owner.listRequest !== request) return;
        owner.listLoading = false;
        if (acceptNanoCloudFence(owner.fence, owner.fence, answer.fence)) {
          owner.list = answer.conversations.filter((item) => item.groupChatId === null && (item.agentId === 0 || !!owner.catalog?.agents));
        }
        else owner.listError = 'invalid-answer';
        this.bump();
      },
      (error: unknown) => {
        if (!this.current(owner) || owner.listRequest !== request) return;
        owner.listLoading = false;
        owner.listError = this.failed(error);
        this.bump();
      },
    );
  }

  // ---- history ------------------------------------------------------------------

  /** Reads the latest page; `force` reads it again even when it is loaded. */
  async readHistory(sessionId: string, force = false): Promise<void> {
    const owner = this.owner;
    if (owner === undefined || !isNanoCloudSessionId(sessionId)) return;
    const memory = this.conversation(owner, sessionId);
    const history = (memory.history ??= {
      sessionId,
      messages: [],
      offset: 0,
      hasOlder: false,
      loaded: false,
      loading: false,
      loadingOlder: false,
      error: undefined,
      request: 0,
      files: new Map(),
    });
    if (!force && (history.loading || (history.loaded && history.error === undefined))) return;
    const request = ++history.request;
    history.loading = true;
    history.error = undefined;
    this.bump();
    let answer: { readonly page: NanoCloudHistoryPageV1; readonly files: readonly NanoCloudFileRefV1[] } | undefined;
    try {
      answer = await this.readPage(owner, sessionId, {});
    } catch (error) {
      if (!this.current(owner) || history.request !== request) return;
      history.loading = false;
      history.error = owner.rich === undefined ? this.failed(error) : this.richFailed(error);
      this.bump();
      return;
    }
    // A newer read of this conversation, or another owner, replaced this one.
    if (!this.current(owner) || history.request !== request) return;
    history.loading = false;
    if (answer === undefined || answer.page.sessionId !== sessionId) {
      history.error = 'invalid-answer';
      this.bump();
      return;
    }
    const page = answer.page;
    const files = pageFiles(page.offset, page.messages, answer.files);
    if (history.loaded && page.offset > history.offset && page.offset <= history.offset + history.messages.length) {
      // Older pages this window loaded stay; the latest page replaces the rest.
      history.messages = [...history.messages.slice(0, page.offset - history.offset), ...page.messages];
      history.files = new Map([...[...history.files].filter(([position]) => position < page.offset), ...files]);
    } else {
      history.messages = page.messages;
      history.offset = page.offset;
      history.hasOlder = page.hasOlder;
      history.files = files;
    }
    history.loaded = true;
    this.settle(memory, request);
    this.bump();
  }

  /**
   * One history page under `owner`: through the rich port (with the
   * attachments' server files) when the owner has the rich family, else the
   * v1 read. `undefined`: an answer this owner cannot trust.
   */
  private async readPage(
    owner: Owner,
    sessionId: string,
    range: { readonly offset?: number; readonly limit?: number },
  ): Promise<{ readonly page: NanoCloudHistoryPageV1; readonly files: readonly NanoCloudFileRefV1[] } | undefined> {
    if (owner.rich !== undefined) return owner.rich.port.history(sessionId, range);
    const answer = range.offset === undefined ? await this.client.history(owner.fence, sessionId) : await this.client.history(owner.fence, sessionId, range);
    return acceptNanoCloudFence(owner.fence, owner.fence, answer.fence) ? { page: answer.page, files: [] } : undefined;
  }

  async loadOlder(sessionId: string): Promise<void> {
    const owner = this.owner;
    const history = owner?.conversations.get(sessionId)?.history;
    if (owner === undefined || history === undefined || !history.loaded || !history.hasOlder || history.loadingOlder || history.offset <= 0) return;
    const start = Math.max(0, history.offset - OLDER_PAGE);
    const end = history.offset;
    history.loadingOlder = true;
    this.bump();
    let answer;
    try {
      answer = await this.readPage(owner, sessionId, { offset: start, limit: end - start });
    } catch (error) {
      if (!this.current(owner)) return;
      history.loadingOlder = false;
      if (owner.rich === undefined) this.failed(error);
      else this.richFailed(error);
      this.bump();
      throw error;
    }
    if (!this.current(owner)) return;
    history.loadingOlder = false;
    const page = answer?.page;
    const fits = page !== undefined && page.sessionId === sessionId && page.offset === start && page.offset + page.messages.length === end;
    if (answer === undefined || page === undefined || !fits || history.offset !== end) {
      this.bump();
      throw new Error('The older page does not continue this history.');
    }
    history.messages = [...page.messages, ...history.messages];
    history.offset = page.offset;
    history.hasOlder = page.hasOlder;
    history.files = new Map([...pageFiles(page.offset, page.messages, answer.files), ...history.files]);
    this.bump();
  }

  /** The server files of the shown attachments of a history, by the presentation's attachment ids. */
  private fileIndex(history: History | undefined): HistoryFileIndex {
    const index = new HistoryFileIndex();
    if (history === undefined) return index;
    for (const [position, refs] of history.files) {
      const message = history.messages[position - history.offset];
      const ids = message === undefined ? undefined : historyMessageIds(message, position);
      if (ids !== undefined) index.add(refs, (_message, attachment) => ids.attachments[attachment]);
    }
    return index;
  }

  /**
   * A finished turn whose own messages the history now holds is shown by the
   * history alone. A send of unknown outcome is never settled here: the
   * history names no client message id, so a message with its text (an
   * older one, another client's) does not show that this send arrived.
   */
  private settle(memory: Conversation, request: number): void {
    const turn = memory.turn;
    if (turn === undefined || turn.phase !== 'finished' || turn.settleRequest === undefined || request < turn.settleRequest || turn.failed) return;
    if (turn.message === '' || inHistory(memory.history, turn).reply) memory.turn = undefined;
  }

  // ---- sending ------------------------------------------------------------------

  /**
   * Sends `text` from the composer of a conversation (or starts one), with
   * the files of its tray and the picked mode when the owner has the rich
   * family. Nothing is ever sent again without the person. `repeat`: a new
   * turn of a text the conversation already has (the message footer's
   * Repeat), never a retry; it is not the composer's text, so the draft stays.
   */
  async send(conversation: string, text: string, how: { readonly repeat?: boolean } = {}): Promise<void> {
    const owner = this.owner;
    if (owner === undefined || !this.shown) return;
    const memory = this.conversation(owner, conversation);
    const previous = memory.turn;
    // A reply that may still run keeps its turn: its id and cursor are the only way back to it.
    if (occupied(previous)) return;
    const repeat = how.repeat === true;
    const extras = this.sendExtras(owner, conversation, repeat);
    if (!extras.ok) {
      // Refused here, before any request: the draft and the tray stay.
      memory.notice = { kind: 'failed', code: extras.code };
      this.bump();
      return;
    }
    const { files, model } = extras;
    if (isNanoCloudBlank(text) && files.length === 0) return;
    const temporary = conversation === NEW_CONVERSATION ? (owner.rich?.temporary.conversation() ?? null) : null;
    // The same text, files and mode again, in the same conversation, after an unknown outcome is an explicit retry of that send.
    const agentId = conversation === NEW_CONVERSATION ? owner.selectedAgent?.id || undefined : undefined;
    const retry =
      !repeat && previous?.phase === 'unconfirmed' && previous.agentId === agentId && previous.message === text && sameFiles(previous.files, files) && previous.model === model && previous.temporary === temporary
        ? previous
        : undefined;
    // The composer's text is what is sent: its draft is acknowledged once the server took it.
    const capture = repeat ? () => undefined : this.drafts.captureAcknowledgement(owner.host, draftKey(owner, conversation));
    await this.dispatch(
      owner,
      memory,
      previous,
      { conversation, agentId, clientMessageId: retry?.clientMessageId ?? createNanoCloudClientMessageId(), message: text, files, model, temporary },
      this.acknowledgement(owner, conversation, files, capture),
    );
  }

  /**
   * Send again: the frozen send of unknown outcome, with its id, text, files,
   * mode and draft acknowledgement, whatever the composer holds now. A mode
   * the entitlements no longer mark available is refused before any request,
   * never replaced; the send keeps its identity either way.
   */
  async retry(conversation: string): Promise<void> {
    const owner = this.owner;
    if (owner === undefined || !this.shown) return;
    const memory = owner.conversations.get(conversation);
    const previous = memory?.turn;
    if (memory === undefined || previous === undefined || previous.phase !== 'unconfirmed') return;
    const mode = modeForSend(this.entitlements, previous.model);
    if (!mode.ok) {
      memory.notice = { kind: 'failed', code: mode.code };
      this.bump();
      return;
    }
    const frozen: Outgoing = {
      agentId: previous.agentId,
      conversation,
      clientMessageId: previous.clientMessageId,
      message: previous.message,
      files: previous.files,
      model: previous.model,
      temporary: previous.temporary,
    };
    await this.dispatch(owner, memory, previous, frozen, previous.acknowledge ?? this.acknowledgement(owner, conversation, previous.files, () => undefined));
  }

  /** What an accepted send acknowledges: the draft it came from (`capture`), and its files, which the server keeps now. */
  private acknowledgement(owner: Owner, conversation: string, files: readonly string[], capture: () => void): () => void {
    return () => {
      capture();
      this.draftVersion += 1;
      // The tray lets the files go and their handles are released.
      if (files.length > 0) owner.rich?.accepted(conversation, files);
    };
  }

  /**
   * Makes one send and applies its answer (see "Sends"). The turn is taken
   * synchronously: a second Enter before the answer finds it sending. A
   * refused or `busy` send gives the conversation back its earlier send of
   * unknown outcome.
   */
  private async dispatch(owner: Owner, memory: Conversation, previous: Turn | undefined, send: Outgoing, acknowledge: () => void): Promise<void> {
    const { conversation, clientMessageId, message, files, model } = send;
    const earlier = previous?.phase === 'unconfirmed' ? previous : undefined;
    const sessionId = conversation === NEW_CONVERSATION ? null : conversation;
    const history = memory.history;
    const rich = owner.rich;
    // A retry is the same send: its message, if the server took it, is at or after the first send's base.
    const base = earlier !== undefined && earlier.clientMessageId === clientMessageId ? earlier.base : history?.loaded ? history.offset + history.messages.length : 0;
    const turn = this.newTurn(owner, { conversation, agentId: send.agentId, clientMessageId, message, files, model, temporary: send.temporary, sessionId, base });
    turn.acknowledge = acknowledge;
    memory.turn = turn;
    memory.notice = undefined;
    this.bump();
    // A send with files is the rich send; its port applies the fence rule itself and delivers only an
    // answer of this owner (it closes the reader of a streaming answer it drops).
    const viaRich = files.length > 0 && rich !== undefined;
    let answer: SendResult;
    let trusted: boolean;
    try {
      if (viaRich) {
        answer = await rich.port.send({ clientMessageId, sessionId, message, model, files,
          ...(send.agentId !== undefined && { agentId: send.agentId }) });
        trusted = true;
      } else {
        const payload = { clientMessageId, sessionId, message, model };
        const sent = send.agentId === undefined
          ? await this.client.send(owner.fence, payload)
          : await this.client.send(owner.fence, payload, send.agentId);
        answer = sent;
        trusted = acceptNanoCloudFence(owner.fence, turn.issued, sent.fence)
          && (sent.outcome !== 'streaming' && sent.outcome !== 'answered' || sameCloudSession(sessionId, sent.sessionId));
      }
    } catch (error) {
      // `stale` of the port while this owner is current: the host refused the fence, or answered under
      // another one. Which of the two is not known here, so the outcome is unknown.
      const ambiguous = viaRich && failureCode(error) === 'stale';
      const code = this.current(owner) ? (viaRich ? this.richFailed(error) : this.failed(error)) : undefined;
      if (code !== undefined && this.owned(owner, turn)) {
        const target = this.conversation(owner, turn.conversation);
        if (!ambiguous && definiteSendRefusal(code)) {
          // A refusal: the server did not take this message. The draft and the tray stay, and an earlier
          // send of unknown outcome keeps its identity (a refused send does not make it known).
          target.turn = earlier;
          target.notice = { kind: 'failed', code };
        } else {
          // The host may have sent it: the outcome is unknown, the send keeps its id and nothing is resent.
          this.unconfirmed(owner, turn, target, sessionId);
        }
      }
      this.bump();
      return;
    }
    if (!this.owned(owner, turn)) {
      this.abandon(turn.issued, answer);
      return;
    }
    const target = this.conversation(owner, turn.conversation);
    if (!trusted) {
      // An answer this owner cannot trust: the outcome is unknown and nothing is resent.
      this.abandon(turn.issued, answer);
      turn.phase = 'unconfirmed';
      target.notice = { kind: 'unconfirmed' };
    } else if (answer.outcome === 'streaming') {
      acknowledge();
      turn.turnId = answer.turnId;
      turn.phase = 'streaming';
      if (answer.sessionId !== null) this.learnSession(owner, turn, answer.sessionId);
      this.follow(owner, turn, answer.streamId);
    } else if (answer.outcome === 'answered') {
      // The server answered this send earlier; its answer is in the history.
      acknowledge();
      target.turn = undefined;
      const answered = sessionId ?? answer.sessionId;
      // A temporary conversation's session is queued and hidden before the list can show it.
      const named = answered === null ? undefined : this.nameTemporary(owner, turn, answered);
      if (answered !== null && named === 'left') {
        // The person left that temporary conversation: it is never opened, and its reply has ended.
        void this.leaveNamed(owner, answered, false);
      } else if (answered !== null) {
        if (conversation === NEW_CONVERSATION && this.route.name === 'home') this.open({ name: 'conversation', sessionId: answered });
        void this.readHistory(answered, true);
      }
      this.refreshList();
      // The turn of this send has ended: a proposal may have come with it (a read, never a decision).
      void rich?.linked.refresh();
    } else if (answer.outcome === 'busy') {
      // Another reply runs: the server did not take this message.
      target.turn = earlier;
      target.notice = { kind: 'busy' };
    } else {
      this.unconfirmed(owner, turn, target, sessionId);
    }
    this.bump();
  }

  /** The send's outcome is unknown: it keeps its id for an explicit retry, and what Nano Cloud saved is read again (shown, never taken as its outcome). */
  private unconfirmed(owner: Owner, turn: Turn, target: Conversation, sessionId: string | null): void {
    turn.phase = 'unconfirmed';
    target.notice = { kind: 'unconfirmed' };
    this.refreshList();
    if (sessionId !== null && this.current(owner)) void this.readHistory(sessionId, true);
  }

  /**
   * The files and mode a send of `conversation` carries now, or why it is
   * refused before any request: a selected mode the entitlements no longer
   * mark available is refused, never replaced; the tray must be sendable
   * under the live policy. A repeat carries no files (they are attached
   * anew). A v1 owner sends neither.
   */
  private sendExtras(
    owner: Owner,
    conversation: string,
    repeat: boolean,
  ): { readonly ok: true; readonly files: readonly string[]; readonly model: NanoModeIdV1 | null } | { readonly ok: false; readonly code: CloudErrorCode } {
    const rich = owner.rich;
    if (rich === undefined) return { ok: true, files: [], model: null };
    const mode = modeForSend(this.entitlements, rich.mode);
    if (!mode.ok) return { ok: false, code: mode.code };
    const tray = repeat ? undefined : rich.existingTray(conversation);
    if (tray === undefined || tray.get().length === 0) return { ok: true, files: [], model: mode.model };
    const policy = rich.policy;
    if (policy === undefined) return { ok: false, code: 'attachment-pending' };
    const sendable = tray.sendable(policy.attachments);
    return sendable.ok ? { ok: true, files: sendable.files, model: mode.model } : { ok: false, code: sendable.code };
  }

  /**
   * Re-reads the list, the history and the running turns after an unknown
   * outcome, so the person sees what Nano Cloud saved. Sends nothing and
   * settles nothing: only the server's answer to Send again does.
   */
  async check(conversation: string): Promise<void> {
    const owner = this.owner;
    if (owner === undefined) return;
    this.refreshList();
    if (conversation !== NEW_CONVERSATION) await this.readHistory(conversation, true);
    if (this.current(owner)) await this.findRunningTurns(owner);
  }

  /**
   * Forgets a notice the person read. A send of unknown outcome keeps its
   * notice until it is settled or sent again, and it is said again once the
   * notice of something else (a refused later send, for one) was read.
   */
  dismiss(conversation: string): void {
    const memory = this.owner?.conversations.get(conversation);
    if (memory === undefined || memory.notice === undefined || memory.notice.kind === 'unconfirmed') return;
    memory.notice = memory.turn?.phase === 'unconfirmed' ? { kind: 'unconfirmed' } : undefined;
    this.bump();
  }

  // ---- message actions, files, print (rich owners) ------------------------------------

  /** The running reply of a conversation a correction can go into: followed or detached, with a known turn. */
  runningTurn(conversation: string): string | null {
    void this.version;
    const turn = this.owner?.conversations.get(conversation)?.turn;
    return turn?.turnId !== undefined && (turn.phase === 'streaming' || turn.phase === 'detached') && !turn.stopping ? turn.turnId : null;
  }

  /**
   * One footer action of a message, as `messageControls.ts` resolves it now
   * (a stale control or an action the rules no longer offer does nothing):
   * copy; edit puts the text into the composer; branch creates the branch
   * once and opens it; repeat sends the last own question as a new turn;
   * refresh follows an interrupted reply again. Rejects when it could not
   * be done (the surface says so); nothing is repeated by itself. Answers the
   * id of the branch this call created, else undefined.
   */
  async actOnMessage(sessionId: string, controlId: string, action: ConversationMessageAction): Promise<string | undefined> {
    const owner = this.owner;
    const rich = owner?.rich;
    if (owner === undefined || rich === undefined) throw new Error('Message actions are not available.');
    const memory = owner.conversations.get(sessionId);
    const history = memory?.history;
    const turn = memory?.turn;
    const live = turn === undefined || turn.phase === 'unconfirmed' ? undefined : this.liveView(turn, history);
    const items = cloudControlItems({ history: history?.messages ?? [], offset: history?.offset ?? 0, live });
    const options = this.controlOptions(owner, sessionId, turn);
    const intent = rich.controls.resolve(controlId, action, items, options);
    if (intent === undefined) throw new Error('This action is no longer available.');
    switch (intent.kind) {
      case 'copy': {
        const blockId = rich.controls.controlsFor(items, options).find((control) => control.id === controlId)?.blockId ?? null;
        if (blockId !== null) await rich.copy(blockId, intent.text);
        return;
      }
      case 'edit':
        this.setDraft(sessionId, intent.text);
        return;
      case 'repeat':
        await this.send(sessionId, intent.prompt, { repeat: true });
        return;
      case 'refresh':
        if (turn?.phase === 'detached') await this.reconnect(sessionId);
        else await this.check(sessionId);
        return;
      case 'branch':
        return this.branchAt(owner, rich, sessionId, intent.blockId, intent.messageId);
    }
  }

  /** A side question: branches at the message and quotes into that branch only. */
  async askInBranch(sessionId: string, controlId: string, quote: string): Promise<string | undefined> {
    const owner = this.owner;
    const branch = await this.actOnMessage(sessionId, controlId, 'branch');
    if (branch === undefined || owner === undefined || !this.current(owner)) return undefined;
    this.quoteInto(branch, quote);
    // Answers the branch only when it was not opened.
    return this.route.name === 'conversation' && this.route.sessionId === branch ? undefined : branch;
  }

  /** Appends a quote to a conversation's draft; its composer takes the focus when it is the one shown. */
  quoteInto(conversation: string, quote: string): void {
    this.setDraft(conversation, appendToDraft(this.draft(conversation), quote));
    if (this.route.name === 'conversation' && this.route.sessionId === conversation) this.composerFocus = conversation;
  }

  /**
   * Branches the conversation at a server message once; the source keeps
   * its history. The branch is listed, opened if the person is still in the
   * source, and its draft goes into an empty composer. An unknown outcome is said and never asked again.
   */
  private async branchAt(owner: Owner, rich: CloudRichOwner, sessionId: string, blockId: string, messageId: number): Promise<string | undefined> {
    const outcome = await rich.branch.branch(sessionId, blockId, messageId);
    if (!this.current(owner)) return;
    const source = this.conversation(owner, sessionId);
    switch (outcome.kind) {
      case 'branched': {
        const branch = outcome.branch;
        const list = owner.list;
        if (list !== undefined && !list.some((item) => item.id === branch.sessionId)) {
          owner.list = [{
            id: branch.sessionId,
            title: branch.title,
            preview: null,
            source: null,
            messageCount: 0,
            startedAtUtc: null,
            lastActiveAtUtc: null,
            endedAtUtc: null,
            endReason: null,
            pinned: false,
            agentId: branch.agentId,
            parentSessionId: branch.parentSessionId,
            groupChatId: null,
          } satisfies NanoCloudConversationV1, ...list];
        }
        this.refreshList();
        // Opening it from anywhere else would take the person away, and delete a temporary conversation.
        if (this.route.name === 'conversation' && this.route.sessionId === sessionId) this.open({ name: 'conversation', sessionId: branch.sessionId });
        if (branch.draft !== null && this.draft(branch.sessionId).trim() === '') this.setDraft(branch.sessionId, branch.draft);
        this.bump();
        return branch.sessionId;
      }
      case 'unconfirmed':
        source.notice = { kind: 'branch-unconfirmed' };
        this.refreshList();
        break;
      case 'refused':
        source.notice = { kind: 'failed', code: this.portCode(outcome.code) };
        break;
      case 'not-sent':
        break;
    }
    this.bump();
  }

  /** A refusal a shared model reported: `stale` while this owner is current asks for a fresh context. */
  private portCode(code: ReturnType<typeof failureCode>): CloudErrorCode {
    if (code === 'stale' || code === 'stale-fence' || code === 'workspace-not-found' || code === 'profile-unavailable') {
      this.options.onStale();
      return 'stale-fence';
    }
    return code;
  }

  /**
   * Saves the server file of a history attachment to the path the host's
   * save dialog grants. Cancelling the dialog does nothing; a broken
   * transfer leaves the target unchanged and says so.
   */
  async downloadAttachment(sessionId: string, attachmentId: string): Promise<void> {
    const owner = this.owner;
    const rich = owner?.rich;
    const memory = owner?.conversations.get(sessionId);
    if (owner === undefined || rich === undefined || memory === undefined) throw new Error('Downloads are not available.');
    let result;
    try {
      result = await downloadHistoryFile(rich.port.transfer, this.fileIndex(memory.history), attachmentId);
    } catch (error) {
      if (this.current(owner)) {
        memory.notice = { kind: 'failed', code: this.richFailed(error) };
        this.bump();
      }
      throw error;
    }
    if (!this.current(owner) || result.outcome !== 'interrupted') return;
    memory.notice = { kind: 'download-interrupted' };
    this.bump();
  }

  /**
   * The whole conversation as one immutable snapshot for printing: every
   * page from the server, oldest first (`collectFullHistory`), never the
   * live transcript's memory. Rejects when the owner changes meanwhile.
   */
  async printSnapshot(sessionId: string, copy: CloudCopy, signal?: AbortSignal): Promise<ConversationSnapshot> {
    const owner = this.owner;
    const rich = owner?.rich;
    if (owner === undefined || rich === undefined || !isNanoCloudSessionId(sessionId)) throw new Error('Printing is not available.');
    const collected = await collectFullHistory(rich.port, sessionId, FULL_HISTORY_PAGE, () => this.current(owner), signal);
    const blocks: ConversationSnapshot['blocks'] = [];
    const attachments: ConversationSnapshot['attachments'] = [];
    const index = new HistoryFileIndex();
    for (const entry of collected) {
      const shown = historyBlocks([entry.message], entry.position, copy);
      blocks.push(...shown.blocks);
      attachments.push(...shown.attachments);
      const ids = historyMessageIds(entry.message, entry.position);
      if (ids !== undefined) index.add(entry.files, (_message, attachment) => ids.attachments[attachment]);
    }
    return {
      blocks,
      approvals: [],
      attachments: withServerFiles(attachments, index),
      connection: 'connected',
      loading: false,
      olderAvailable: false,
      olderLoading: false,
    };
  }

  // ---- reconnect, stop, approvals ---------------------------------------------------

  /** Follows a detached turn again from its cursor, or reads a failed history again. */
  async reconnect(conversation: string): Promise<void> {
    const owner = this.owner;
    if (owner === undefined || !this.shown) return;
    const memory = owner.conversations.get(conversation);
    const turn = memory?.turn;
    if (memory === undefined) return;
    if (turn === undefined || turn.phase !== 'detached' || turn.turnId === undefined) {
      if (memory.history?.error !== undefined && conversation !== NEW_CONVERSATION) await this.readHistory(conversation, true);
      return;
    }
    if (turn.reconnecting) return;
    turn.reconnecting = true;
    memory.notice = undefined;
    this.bump();
    let answer: NanoCloudTurnEventsAnswerV2;
    try {
      answer = await this.client.turnEvents(owner.fence, turn.turnId, turn.cursor);
    } catch (error) {
      const code = this.current(owner) ? this.failed(error) : undefined;
      if (code !== undefined && this.owned(owner, turn)) {
        turn.reconnecting = false;
        this.conversation(owner, turn.conversation).notice = { kind: 'failed', code };
      }
      this.bump();
      return;
    }
    if (!this.owned(owner, turn) || turn.reader !== undefined) {
      this.abandon(owner.fence, answer);
      return;
    }
    turn.reconnecting = false;
    const target = this.conversation(owner, turn.conversation);
    if (!acceptNanoCloudFence(owner.fence, owner.fence, answer.fence)
        || (answer.outcome === 'streaming' && (answer.turnId !== turn.turnId || !sameCloudSession(turn.sessionId, answer.sessionId)))) {
      this.abandon(owner.fence, answer);
      target.notice = { kind: 'reconnect-failed' };
    } else if (answer.outcome === 'streaming') {
      turn.phase = 'streaming';
      turn.detached = undefined;
      if (answer.sessionId !== null) this.learnSession(owner, turn, answer.sessionId);
      this.follow(owner, turn, answer.streamId);
    } else if (answer.outcome === 'turn-lost') {
      this.lose(owner, turn);
    } else {
      target.notice = { kind: 'reconnect-failed' };
    }
    this.bump();
  }

  /** The first reply can have a turn id before the server assigns a conversation. */
  stopShown(): boolean {
    // The pipelines have no reply to stop: a shortcut there never reaches a conversation that is not shown.
    if (!this.shown || this.route.name === 'graphs') return false;
    const key = this.route.name === 'conversation' ? this.route.sessionId : NEW_CONVERSATION;
    if (!this.status(key)?.mayRun) return false;
    this.stopAction(key)();
    return true;
  }

  /** Bind the displayed control to the exact turn and owner. A queued click
   * from a replaced control must never retarget a later turn in this chat. */
  stopAction(conversation: string): () => void {
    void this.version;
    const owner = this.owner;
    const turn = owner?.conversations.get(conversation)?.turn;
    const id = turn?.turnId;
    return () => {
      if (owner === undefined || !this.current(owner) || id === undefined || turn?.turnId !== id
          || owner.conversations.get(conversation)?.turn !== turn) return;
      void this.stop(conversation);
    };
  }

  async stop(conversation: string): Promise<void> {
    const owner = this.owner;
    const turn = owner?.conversations.get(conversation)?.turn;
    if (owner === undefined || turn === undefined || turn.turnId === undefined || turn.stopping || turn.stopRequested) return;
    if (turn.phase !== 'streaming' && turn.phase !== 'detached') return;
    turn.stopping = true;
    turn.stopRequested = true;
    this.bump();
    let answer;
    try {
      answer = await this.client.stop(owner.fence, turn.turnId);
    } catch (error) {
      turn.stopRequested = false;
      const code = this.current(owner) ? this.failed(error) : undefined;
      if (code === undefined || !this.owned(owner, turn)) return;
      turn.stopping = false;
      if (code === 'turn-not-running') this.finishDetached(owner, turn);
      else if (code === 'turn-not-found') this.lose(owner, turn);
      else this.conversation(owner, turn.conversation).notice = { kind: 'failed', code };
      this.bump();
      return;
    }
    turn.stopRequested = false;
    if (!this.owned(owner, turn)) return;
    if (!acceptNanoCloudFence(owner.fence, owner.fence, answer.fence) || answer.turn.turnId !== turn.turnId) {
      // An answer this owner cannot trust: whether the server took the stop is unknown; the turn may still run.
      turn.stopping = false;
    } else if (turn.phase === 'detached') {
      if (answer.turn.outcome !== null && answer.turn.completedAtUtc !== null) {
        // Nobody follows the stream: the outcome is read from the history.
        turn.stopped = answer.turn.outcome === 'stopped';
        turn.failed = answer.turn.outcome === 'error';
        this.finishDetached(owner, turn);
      } else {
        // The server took the stop, but the turn has not ended (`HermesChatTurn.Stop` only cancels it), and no
        // stream here reports its end. The request is over and nothing is claimed: Reconnect follows the turn to
        // its end, and Stop asks again (answered with the turn's state).
        turn.stopping = false;
      }
    } else if (turn.phase !== 'streaming') {
      turn.stopping = false;
    }
    // A followed stream reports `stopped` and its end itself; `stopping` holds until then, or until it is no
    // longer followed (`unfollow`, `ended`).
    this.bump();
  }

  async respond(conversation: string, requestId: string, choice: NanoCloudApprovalChoiceV1): Promise<void> {
    const owner = this.owner;
    const turn = owner?.conversations.get(conversation)?.turn;
    if (owner === undefined || turn === undefined || turn.turnId === undefined || turn.approval?.requestId !== requestId || turn.approving) return;
    turn.approving = true;
    this.bump();
    let answer;
    try {
      answer = await this.client.approval(owner.fence, turn.turnId, requestId, choice);
    } catch (error) {
      const code = this.current(owner) ? this.failed(error) : undefined;
      if (code === undefined || !this.owned(owner, turn)) throw error;
      turn.approving = false;
      if (code === 'approval-not-pending' || code === 'turn-not-running') {
        // Already decided or finished: the request is not shown any more.
        if (turn.approval?.requestId === requestId) turn.approval = undefined;
        this.conversation(owner, turn.conversation).notice = { kind: 'failed', code };
        this.bump();
        return;
      }
      this.bump();
      throw error;
    }
    if (!this.owned(owner, turn)) return;
    turn.approving = false;
    // The server took the decision; the stream reports its outcome as well.
    if (acceptNanoCloudFence(owner.fence, owner.fence, answer.fence) && turn.approval?.requestId === requestId) turn.approval = undefined;
    this.bump();
  }

  // ---- running turns found on the server -------------------------------------------

  /** Turns that run on the server without this window (after a reload, or another client's) can be followed explicitly. */
  private async findRunningTurns(owner: Owner): Promise<void> {
    owner.turnsChecked = true;
    let answer;
    try {
      answer = await this.client.turns(owner.fence);
    } catch (error) {
      if (this.current(owner)) this.failed(error);
      return;
    }
    if (!this.current(owner) || !acceptNanoCloudFence(owner.fence, owner.fence, answer.fence)) return;
    const known = new Set<string>();
    for (const conversation of owner.conversations.values()) if (conversation.turn?.turnId !== undefined) known.add(conversation.turn.turnId);
    for (const state of answer.turns) {
      if (state.outcome !== null || state.sessionId === null || known.has(state.turnId)) continue;
      const memory = this.conversation(owner, state.sessionId);
      const previous = memory.turn;
      // A send of unknown outcome keeps its identity for an explicit retry; a running turn may be someone else's.
      if (previous !== undefined && previous.phase !== 'finished') continue;
      const turn = this.newTurn(owner, { conversation: state.sessionId, clientMessageId: `found-${state.turnId}`, message: '', sessionId: state.sessionId, base: 0 });
      turn.turnId = state.turnId;
      turn.phase = 'detached';
      turn.detached = 'found';
      memory.turn = turn;
    }
    this.bump();
  }

  // ---- streams --------------------------------------------------------------------

  private newTurn(
    owner: Owner,
    init: {
      conversation: string;
      agentId?: number | undefined;
      clientMessageId: string;
      message: string;
      files?: readonly string[];
      model?: NanoModeIdV1 | null;
      temporary?: number | null;
      sessionId: string | null;
      base: number;
    },
  ): Turn {
    return {
      conversation: init.conversation,
      origin: init.conversation,
      agentId: init.agentId,
      clientMessageId: init.clientMessageId,
      message: init.message,
      files: init.files ?? [],
      model: init.model ?? null,
      temporary: init.temporary ?? null,
      base: init.base,
      issued: owner.fence,
      turnId: undefined,
      sessionId: init.sessionId,
      phase: 'sending',
      detached: undefined,
      reader: undefined,
      cursor: 0,
      reply: new CloudLiveReply(),
      steps: [],
      stepSerial: 0,
      attachments: [],
      approval: undefined,
      progress: false,
      failed: false,
      stopped: false,
      stopping: false,
      stopRequested: false,
      approving: false,
      reconnecting: false,
      settleRequest: undefined,
      acknowledge: undefined,
    };
  }

  /** The turn is still the one its conversation shows under this owner. */
  private owned(owner: Owner, turn: Turn): boolean {
    return this.current(owner) && owner.conversations.get(turn.conversation)?.turn === turn;
  }

  /** This window follows `turn` through the reader `streamId` names, also while another location is shown. */
  private follow(owner: Owner, turn: Turn, streamId: string): void {
    const reader: Reader = { owner, turn, streamId, following: true };
    turn.reader = reader;
    void this.read(reader);
  }

  /** The reader is the one its turn is followed with, under the current owner. */
  private following(reader: Reader): boolean {
    return reader.following && reader.turn.reader === reader && this.owned(reader.owner, reader.turn);
  }

  /**
   * The read owner of one reader: one read is outstanding while it is
   * followed, the next is asked for only after the previous answer was
   * applied, and an answer for a reader this window no longer follows is
   * dropped (that reader was closed, or is closed now).
   */
  private async read(reader: Reader): Promise<void> {
    const { owner, turn, streamId } = reader;
    while (this.following(reader)) {
      let answer: NanoCloudReadStreamAnswerV2;
      try {
        answer = await this.client.readStream(owner.fence, streamId);
      } catch (error) {
        if (!this.following(reader)) {
          this.unfollow(reader, undefined, true);
          return;
        }
        // A refused fence: the host dropped the reader with its custody. Any other failure may leave it held.
        const code = this.failed(error);
        this.unfollow(reader, 'connection', code !== 'stale-fence');
        this.bump();
        return;
      }
      const gone = answer.outcome === 'not-open' || answer.frame.type === 'end';
      if (!this.following(reader)) {
        this.unfollow(reader, undefined, !gone);
        return;
      }
      if (!acceptNanoCloudFence(owner.fence, turn.issued, answer.fence) || answer.streamId !== streamId || (answer.outcome === 'frame' && answer.turnId !== turn.turnId)) {
        // An answer this owner cannot trust: nothing of it is applied; a reconnect continues from the cursor.
        this.unfollow(reader, 'connection', !gone);
        this.bump();
        return;
      }
      if (answer.outcome === 'not-open') {
        // The host dropped the reader (its custody ended while it was not read); the turn may still run.
        this.unfollow(reader, 'connection', false);
        this.bump();
        return;
      }
      const frame = answer.frame;
      if (frame.type === 'end') {
        this.ended(reader, frame.end);
        this.bump();
        return;
      }
      if (frame.event.name === 'message' && !sameCloudSession(turn.sessionId, frame.event.message.sessionId)) {
        this.unfollow(reader, 'connection', true);
        this.bump();
        return;
      }
      const step = stepNanoCloudCursor(turn.cursor, frame.event.seq);
      if (step.verdict === 'drop') continue;
      if (step.verdict === 'gap') {
        // Never accepted silently: stop following; a reconnect continues from the cursor.
        this.unfollow(reader, 'connection', true);
        this.bump();
        return;
      }
      turn.cursor = step.cursor;
      this.apply(owner, turn, frame.event);
      this.bump();
    }
  }

  /**
   * This window stops following `reader`. With a `reason`, a streaming turn
   * is detached for it. `held`: the host may still hold the reader, so it is
   * closed (host-local; its outstanding read answers the `closed` end, which
   * nobody applies, and the server turn continues).
   */
  private unfollow(reader: Reader, reason: CloudDetachReason | undefined, held: boolean): void {
    if (!reader.following) return;
    reader.following = false;
    const turn = reader.turn;
    if (turn.reader === reader) {
      turn.reader = undefined;
      if (reason !== undefined && turn.phase === 'streaming') {
        turn.phase = 'detached';
        turn.detached = reason;
        // No stream here reports a stop the server took; a stop still waiting for its answer settles it.
        if (!turn.stopRequested) turn.stopping = false;
      }
    }
    if (held) void this.client.closeStream(reader.owner.fence, reader.streamId).catch(() => undefined);
  }

  /** A streaming answer nobody here follows: the reader it names is closed at once. */
  private abandon(fence: RequestFenceV1, answer: SendResult | NanoCloudTurnEventsAnswerV2): void {
    if (answer.outcome === 'streaming') void this.client.closeStream(fence, answer.streamId).catch(() => undefined);
  }

  /** The stream's end frame: the host dropped its reader. */
  private ended(reader: Reader, end: NanoCloudStreamEndV1): void {
    const { owner, turn } = reader;
    reader.following = false;
    turn.reader = undefined;
    if (end.reason === 'complete' || end.reason === 'failed') {
      turn.phase = 'finished';
      turn.stopping = false;
      if (end.reason === 'failed') turn.failed = true;
      turn.approval = undefined;
      this.finished(owner, turn);
    } else if (turn.phase === 'streaming') {
      // Closed by another than this window, revoked, ended, interrupted or broken: the turn may still run.
      turn.phase = 'detached';
      turn.detached = 'connection';
      if (!turn.stopRequested) turn.stopping = false;
    }
  }

  /** The server no longer knows the turn: the history shows what it saved; the reply may be incomplete. */
  private lose(owner: Owner, turn: Turn): void {
    if (turn.reader !== undefined) this.unfollow(turn.reader, undefined, true);
    const memory = this.conversation(owner, turn.conversation);
    memory.turn = undefined;
    memory.notice = { kind: 'lost' };
    if (turn.sessionId !== null) void this.readHistory(turn.sessionId, true);
    this.refreshList();
  }

  /** The turn ended while nobody followed it: its outcome is read from the history. */
  private finishDetached(owner: Owner, turn: Turn): void {
    if (turn.reader !== undefined) this.unfollow(turn.reader, undefined, true);
    turn.phase = 'finished';
    turn.detached = undefined;
    turn.stopping = false;
    this.finished(owner, turn);
  }

  private finished(owner: Owner, turn: Turn): void {
    if (turn.sessionId !== null) {
      const memory = this.conversation(owner, turn.sessionId);
      const history = memory.history;
      turn.settleRequest = (history?.request ?? 0) + 1;
      void this.readHistory(turn.sessionId, true);
    }
    this.refreshList();
    // The turn ended with its outcome: a proposal may have come with it (a read, never a decision).
    void owner.rich?.linked.refresh();
  }

  /** The server named the conversation of a turn: a new conversation becomes that conversation. */
  private learnSession(owner: Owner, turn: Turn, sessionId: string): void {
    if (turn.sessionId === null) turn.sessionId = sessionId;
    if (turn.conversation !== NEW_CONVERSATION || !isNanoCloudSessionId(sessionId)) return;
    // A temporary conversation's session is queued and hidden before anything else (the list, the route).
    const named = this.nameTemporary(owner, turn, sessionId);
    const from = this.conversation(owner, NEW_CONVERSATION);
    const to = this.conversation(owner, sessionId);
    if (from.turn !== turn) return;
    from.turn = undefined;
    turn.conversation = sessionId;
    to.turn = turn;
    // A temporary conversation the person left is never opened: it is left now that its session holds the turn.
    if (named === 'left') void this.leaveNamed(owner, sessionId, occupied(turn));
    else if (turn.origin === NEW_CONVERSATION && this.route.name === 'home') this.open({ name: 'conversation', sessionId });
    this.refreshList();
  }

  private apply(owner: Owner, turn: Turn, event: NanoCloudJournalEventV1): void {
    if (event.name !== 'message') return;
    const message = event.message;
    if (message.sessionId !== null) this.learnSession(owner, turn, message.sessionId);
    switch (message.type) {
      case 'text':
        turn.reply.addText(message.text);
        break;
      case 'final':
        turn.reply.complete(message.text, message.answerText);
        turn.attachments = message.attachments;
        break;
      case 'error':
        turn.failed = true;
        break;
      case 'step': {
        turn.reply.closeOpenSegment();
        const step = message.step;
        const index = turn.steps.findIndex((item) =>
          step.id !== null ? item.step.id === step.id : item.step.id === null && item.step.tool === step.tool && item.step.status === 'running');
        if (index >= 0) {
          turn.steps = turn.steps.map((item, position) => (position === index ? { key: item.key, step } : item));
        } else {
          turn.stepSerial += 1;
          turn.steps = [...turn.steps, { key: step.id !== null ? `id:${step.id}` : `n:${turn.stepSerial}`, step }];
        }
        break;
      }
      case 'approval':
        if (message.approval.outcome === null) turn.approval = message.approval;
        else if (turn.approval?.requestId === message.approval.requestId) turn.approval = undefined;
        break;
      case 'break':
        turn.reply.closeOpenSegment();
        break;
      case 'progress':
        turn.progress = true;
        break;
      case 'stopped':
        turn.stopped = true;
        turn.approval = undefined;
        break;
      default:
        // Documents, steering and unknown messages have no presentation in v1.
        break;
    }
  }
}
