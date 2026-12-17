/**
 * Nano cloud rich v1 (ADR-084): the full personal
 * conversations of the cloud location on top of the conversations family.
 * Not group chats, team or task automation.
 *
 * What it adds to nano-cloud-v1/v2: the live policy of attachments and
 * steering, steering a running turn, search, deletion (the end of a temporary
 * conversation), a branch from a message, linked conversations that change
 * only by the user's explicit decision, files picked through the system
 * dialog and uploaded with the existing resumable protocol, a send with
 * attachments whose stream is read with `nano_cloud_read_stream_v2`, history
 * pages whose attachments carry owner-bound file handles, and saving a file
 * to a path the system save dialog granted.
 *
 * Discovery
 * - The server declares `{ id: 'conversations', version: 2 }` in
 *   `GET .../cloud/context` next to version 1 (which old hosts keep reading,
 *   byte-identical) exactly when it serves every route of
 *   {@link NANO_CLOUD_RICH_ROUTES_V1}. The host's one cloud location state
 *   keeps the declared pairs with the custody and location it read them
 *   under, and the WebView learns them from `nano_cloud_context_v2`
 *   (work-location-v2). This contract owns no context: every command here is
 *   admitted only when the admitted location declared this pair, else it is
 *   refused with `feature-unavailable` before any request, and the WebView
 *   keeps the v1/v2 subset.
 * - `nano_cloud_rich_policy_v1` reads the live policy
 *   (`GET .../cloud/chat/policy`) once per call. Limits come from that policy
 *   (the server's `HermesChatAttachmentPolicy`,
 *   `HermesRuntimeProxyService.MaxSteerTextLength` and
 *   `HermesSessionSearchRequest`), never from a copy in the host or WebView.
 *
 * Fences and ownership (unchanged from nano-cloud-v1)
 * - Every command takes `fence` ({@link HostFenceV1}) and is admitted only
 *   under the host's current location and generation in the custody it was
 *   read under. Safe mode refuses `safe-mode`, a stale or signed-out fence
 *   `stale-fence`: no Nano request, and no dialog opens.
 * - Every server request names the location's profile in
 *   `X-Nano-Cloud-Profile`; `409 profile_changed` ends the location.
 * - No path, URL, token, header or server text reaches the WebView. Picked
 *   files and server files are opaque handles: 128 random bits, base64url
 *   (22 characters), registered under the custody and location epoch of the
 *   command that created them. A custody change (sign-out, device
 *   revocation, another generation, workspace or entitlement), a replaced or
 *   cleared location, and a replaced main-window document drop every handle:
 *   a later command naming one is refused with `handle-unknown`, and no
 *   delayed write of an ended custody completes (a save in progress removes
 *   its partial file and never replaces the target).
 *
 * Unknown outcomes
 * - Reads are refused like v1 reads.
 * - An effect whose acceptance is not established (no answer, a refusal that
 *   does not prove non-acceptance, an answer after its custody ended) answers
 *   `unconfirmed` and keeps its identity: the WebView shows the outcome as
 *   unknown and re-reads. Nothing here repeats an effect by itself; only an
 *   explicit user retry does, and only with the same identity where the
 *   server deduplicates (a send's `clientMessageId` with the same message and
 *   attachments, an upload's start key, idempotent chunks).
 * - A rich send is the v1 send with attachments: the same outcomes
 *   (`streaming`, `answered`, `busy`, `interrupted`) and stream readers.
 *
 * Uploads (consumer-driven, no background task)
 * - A picked file routes by the policy: an image extension, or any extension
 *   that is not a document, goes inside the turn (`inline`: the server decides
 *   the type from its bytes, `HermesChatAttachmentForm.ResolveContentType`);
 *   a document uploads first (`upload`). The WebView renders neither.
 * - `nano_cloud_upload_step_v1` performs exactly one request of the
 *   resumable protocol of the web chat and answers the state: start (with an
 *   idempotency key the host keeps until an answer arrives), or one chunk of
 *   the server's hinted size from the server's offset. The first chunk's
 *   signature is checked by the server. A lost answer pauses the upload with
 *   its identity (`paused: interrupted`); the next step is an explicit resume
 *   that reads the server's offset first. `busy` and `upload_offset` adopt
 *   the server's offset. When the runtime has no resumable uploads
 *   (`503 runtime_outdated`), the step uploads the whole file in one
 *   streamed request instead. At most one step per file is outstanding
 *   (`step-pending`). The file is never sent through IPC.
 * - Before and after every read of a picked file (a chunk, a whole-file
 *   upload, the inline files of a send) the host checks that the file still
 *   has its size and modification time (`file-changed`, no request); a body
 *   whose file changes while it streams is broken off before it is complete,
 *   so the server never receives it whole. An uploaded file is not read again
 *   by a send: the server holds its bytes. For an inline file the host keeps,
 *   per `clientMessageId`, the SHA-256 of the bytes a send that may have
 *   reached the server carried: an explicit retry whose inline bytes differ is
 *   refused with `attachment-changed` (the server would take it for the
 *   message it already has).
 */

import type {
  HostFenceV1,
  NanoCloudErrorCodeV1,
  NanoCloudHistoryPageV1,
  NanoCloudSendAnswerV1,
  NanoCloudTurnStateV1,
} from './nano-cloud-v1';
import type { NanoModeIdV1 } from './nano-server-v1';

export type { HostFenceV1 };

/** `protocol` of every answer of this contract. */
export const NANO_CLOUD_RICH_PROTOCOL = 1 as const;

/** The server family version that carries the routes of this contract (`NanoDesktopCloudRichProtocol.RichFamilyVersion`). */
export const NANO_CLOUD_RICH_FAMILY = { id: 'conversations', version: 2 } as const;

/** Host commands. */
export const NANO_CLOUD_RICH_COMMANDS_V1 = {
  policy: 'nano_cloud_rich_policy_v1',
  steer: 'nano_cloud_steer_v1',
  search: 'nano_cloud_search_v1',
  delete: 'nano_cloud_delete_v1',
  branch: 'nano_cloud_branch_v1',
  linked: 'nano_cloud_linked_v1',
  decideLinked: 'nano_cloud_decide_linked_v1',
  history: 'nano_cloud_rich_history_v1',
  pickFiles: 'nano_cloud_pick_files_v1',
  releaseFiles: 'nano_cloud_release_files_v1',
  uploadStep: 'nano_cloud_upload_step_v1',
  cancelUpload: 'nano_cloud_cancel_upload_v1',
  send: 'nano_cloud_send_rich_v1',
  saveFile: 'nano_cloud_save_file_v1',
} as const;

export type NanoCloudRichCommandV1 = (typeof NANO_CLOUD_RICH_COMMANDS_V1)[keyof typeof NANO_CLOUD_RICH_COMMANDS_V1];

/** An opaque host handle: 128 random bits as unpadded base64url. */
export const NANO_CLOUD_HANDLE = /^[A-Za-z0-9_-]{22}$/;

export function isNanoCloudHandle(value: string): boolean {
  return NANO_CLOUD_HANDLE.test(value);
}

// ---------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------

/** mirrors `HermesChatAttachmentPolicy` (one copy on the server; the runtime patch keeps the third). */
export interface NanoCloudAttachmentPolicyV1 {
  /** Attachments of one message. */
  readonly maxCount: number;
  /** One uploaded document. */
  readonly maxFileBytes: number;
  /** All attachments of one message. */
  readonly maxTotalBytes: number;
  /** Files inside the turn (images), together. */
  readonly maxInlineBytes: number;
  /** The chunk size the web chat sends; the start answer may name another (`chunkBytes`). */
  readonly uploadChunkBytes: number;
  /** The largest chunk the server accepts. */
  readonly maxUploadChunkBytes: number;
  /** Lower-case, with the dot. These go inside the turn. */
  readonly imageExtensions: readonly string[];
  /** Lower-case, with the dot, and the MIME type the server assigns. These upload first. */
  readonly documents: readonly { readonly extension: string; readonly mimeType: string }[];
}

export interface NanoCloudRichPolicyV1 {
  readonly attachments: NanoCloudAttachmentPolicyV1;
  /** mirrors `HermesRuntimeProxyService.MaxSteerTextLength` (characters after trimming). */
  readonly steer: { readonly maxTextLength: number };
  /** mirrors `HermesSessionSearchRequest` (characters after trimming). */
  readonly search: { readonly minQueryLength: number; readonly maxQueryLength: number };
}

// ---------------------------------------------------------------------------
// Requests (WebView -> host); every request rejects unknown fields
// ---------------------------------------------------------------------------

export interface NanoCloudRichFencedRequestV1 {
  readonly fence: HostFenceV1;
}

/** `nano_cloud_rich_policy_v1`. */
export type NanoCloudRichPolicyRequestV1 = NanoCloudRichFencedRequestV1;

/** `nano_cloud_steer_v1`: mirrors `POST api/hermes/chat/turns/{turnId}/steer`. */
export interface NanoCloudSteerRequestV1 extends NanoCloudRichFencedRequestV1 {
  /** `NANO_CLOUD_TURN_ID`. */
  readonly turnId: string;
  /** Not blank after trimming and within `policy.steer.maxTextLength`. */
  readonly text: string;
}

/** `nano_cloud_search_v1`: mirrors `POST api/hermes/sessions/search`. */
export interface NanoCloudSearchRequestV1 extends NanoCloudRichFencedRequestV1 {
  /** Within `policy.search` after trimming. */
  readonly query: string;
  /** `null`: every conversation of the profile; else only these ({@link isNanoCloudSessionId} each). */
  readonly sessionIds: readonly string[] | null;
}

/** `nano_cloud_delete_v1`: mirrors `DELETE api/hermes/sessions/{sessionId}`. */
export interface NanoCloudDeleteRequestV1 extends NanoCloudRichFencedRequestV1 {
  readonly sessionId: string;
}

/** `nano_cloud_branch_v1`: mirrors `POST api/hermes/sessions/{sessionId}/branch`. */
export interface NanoCloudBranchRequestV1 extends NanoCloudRichFencedRequestV1 {
  readonly sessionId: string;
  /** The runtime id of the message (`NanoCloudHistoryMessageV1.id`), a positive safe integer. */
  readonly messageId: number;
}

/** `nano_cloud_linked_v1`: mirrors `GET api/hermes/sub-sessions`. */
export type NanoCloudLinkedRequestV1 = NanoCloudRichFencedRequestV1;

/** The user's decisions on a linked conversation; there is no default. */
export type NanoCloudLinkedDecisionV1 = 'accept' | 'dismiss' | 'stop';

/** `nano_cloud_decide_linked_v1`: mirrors `POST api/hermes/sub-sessions/{id}/{accept|dismiss|stop}`. */
export interface NanoCloudDecideLinkedRequestV1 extends NanoCloudRichFencedRequestV1 {
  /** A positive 32-bit integer. */
  readonly id: number;
  readonly decision: NanoCloudLinkedDecisionV1;
}

/** `nano_cloud_rich_history_v1`: the v1 history page with file handles. Same rules as `NanoCloudHistoryRequestV1`. */
export interface NanoCloudRichHistoryRequestV1 extends NanoCloudRichFencedRequestV1 {
  readonly sessionId: string;
  readonly offset?: number;
  readonly limit?: number;
}

/** `nano_cloud_pick_files_v1`: opens the system file dialog of the main window. */
export type NanoCloudPickFilesRequestV1 = NanoCloudRichFencedRequestV1;

/** `nano_cloud_release_files_v1`: host-local; forgets picked files (a removed attachment, a discarded draft). */
export interface NanoCloudReleaseFilesRequestV1 extends NanoCloudRichFencedRequestV1 {
  /** {@link isNanoCloudHandle} each: the files of one draft. A handle that is not a picked file of the current scope is skipped. */
  readonly files: readonly string[];
}

/** `nano_cloud_upload_step_v1`: one request of the upload of one picked `upload` file. */
export interface NanoCloudUploadStepRequestV1 extends NanoCloudRichFencedRequestV1 {
  readonly file: string;
}

/** `nano_cloud_cancel_upload_v1`: drops the server's partial upload of one picked file; the file stays picked. */
export interface NanoCloudCancelUploadRequestV1 extends NanoCloudRichFencedRequestV1 {
  readonly file: string;
}

/**
 * `nano_cloud_send_rich_v1`: `nano_cloud_send_v1` with attachments, mirroring
 * `POST api/hermes/chat/with-attachments` (`Accept: text/event-stream`).
 * `message` may be blank when there is at least one attachment.
 */
export interface NanoCloudSendRichRequestV1 extends NanoCloudRichFencedRequestV1 {
  readonly clientMessageId: string;
  readonly sessionId: string | null;
  readonly message: string;
  /** Only a mode the account's entitlements mark available (`nanoModeAvailable`); `null`: the server default. */
  readonly model: NanoModeIdV1 | null;
  /** Picked files in the order they are attached, each once: uploaded `upload` files and `inline` files. */
  readonly files: readonly string[];
}

/** `nano_cloud_save_file_v1`: opens the system save dialog and streams one server file to the granted path. */
export interface NanoCloudSaveFileRequestV1 extends NanoCloudRichFencedRequestV1 {
  /** A `file` handle of {@link NanoCloudFileRefV1}. */
  readonly file: string;
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

/** mirrors `HermesSessionSearchHit`. */
export interface NanoCloudSearchHitV1 {
  readonly sessionId: string;
  /** The message text that matched (user data, plain text). */
  readonly snippet: string;
}

/** mirrors `HermesSessionBranchResponse`. */
export interface NanoCloudBranchV1 {
  readonly sessionId: string;
  readonly parentSessionId: string;
  readonly title: string;
  /** `0`: the place's main agent. */
  readonly agentId: number;
  /** The user's own message the branch started from goes back into the composer; `null` otherwise. */
  readonly draft: string | null;
}

/** mirrors `HermesSubSessionView`. Not passed: `isProposal`, `isLive`, `isBranch` (derived). */
export interface NanoCloudLinkedV1 {
  readonly id: number;
  readonly parentSessionId: string;
  readonly sessionId: string;
  readonly title: string;
  /** Runtime-defined (open string; today proposed, queued, running, idle, failed, stopped, interrupted). */
  readonly state: string;
  /** Open string; today user_asked, offer, own_initiative, branch. */
  readonly initiation: string;
  /** What the agent proposes to do; only for a proposal. */
  readonly prompt: string | null;
  readonly createdAtUtc: string;
  readonly finishedAtUtc: string | null;
}

/**
 * The server file of one history attachment (`HermesRuntimeMessageAttachment`
 * `url`/`fileId`, `documentKey`, `source`), at `page.messages[message]
 * .attachments[attachment]`, whose name, type and caption the v1 record has.
 */
export interface NanoCloudFileRefV1 {
  readonly message: number;
  readonly attachment: number;
  /** A handle for `nano_cloud_save_file_v1`; `null` when the attachment has no server file. */
  readonly file: string | null;
  /** A handle of the delivered document this attachment is a snapshot of; the data family presents it. */
  readonly document: string | null;
  /** Runtime-defined (open string, `null` when absent). */
  readonly source: string | null;
}

export type NanoCloudFileRouteV1 = 'inline' | 'upload';

/** A file the user picked in the system dialog. No path. */
export interface NanoCloudLocalFileV1 {
  readonly file: string;
  /** The file name without any directory. */
  readonly name: string;
  readonly size: number;
  readonly route: NanoCloudFileRouteV1;
  /** The policy's MIME type of an `upload` document; `null` for `inline` (the server reads it from the bytes). */
  readonly mimeType: string | null;
}

/**
 * The upload of one picked file.
 * - `inline`: travels inside the turn; nothing to upload.
 * - `pending`: an `upload` file nothing was sent for yet.
 * - `uploading`: `sent` bytes are on the server (its offset).
 * - `uploaded`: the server holds the whole file; it can be sent.
 * - `paused`: the last step's answer was lost (`interrupted`) or another
 *   request is writing it (`busy`); `sent` is the last offset the server
 *   reported (`null` before any). Only an explicit step continues it.
 */
export type NanoCloudUploadStateV1 =
  | { readonly state: 'inline'; readonly size: number }
  | { readonly state: 'pending'; readonly size: number }
  | { readonly state: 'uploading'; readonly sent: number; readonly size: number }
  | { readonly state: 'uploaded'; readonly size: number }
  | { readonly state: 'paused'; readonly reason: 'interrupted' | 'busy'; readonly sent: number | null; readonly size: number };

// ---------------------------------------------------------------------------
// Answers (host -> WebView)
// ---------------------------------------------------------------------------

interface Answer {
  readonly protocol: typeof NANO_CLOUD_RICH_PROTOCOL;
  readonly fence: HostFenceV1;
}

export interface NanoCloudRichPolicyAnswerV1 extends Answer {
  readonly policy: NanoCloudRichPolicyV1;
}

export type NanoCloudSteerAnswerV1 = Answer & ({ readonly outcome: 'steered'; readonly turn: NanoCloudTurnStateV1 } | { readonly outcome: 'unconfirmed' });

export interface NanoCloudSearchAnswerV1 extends Answer {
  /** The trimmed query the server searched: a late answer of another query is dropped by the WebView. */
  readonly query: string;
  readonly hits: readonly NanoCloudSearchHitV1[];
  /** The index is still being built: more results may follow later. */
  readonly indexing: boolean;
}

/** `deleted`; `already-gone`: the server did not know it (a repeated cleanup); `unconfirmed`. */
export type NanoCloudDeleteAnswerV1 = Answer & { readonly outcome: 'deleted' | 'already-gone' | 'unconfirmed' };

export type NanoCloudBranchAnswerV1 = Answer & ({ readonly outcome: 'branched'; readonly branch: NanoCloudBranchV1 } | { readonly outcome: 'unconfirmed' });

export interface NanoCloudLinkedAnswerV1 extends Answer {
  readonly linked: readonly NanoCloudLinkedV1[];
  /** Conversations with a running turn. */
  readonly activeSessionIds: readonly string[];
  readonly wakePending: boolean;
}

export type NanoCloudDecideLinkedAnswerV1 = Answer & ({ readonly outcome: 'decided'; readonly linked: NanoCloudLinkedV1 } | { readonly outcome: 'unconfirmed' });

export interface NanoCloudRichHistoryAnswerV1 extends Answer {
  readonly page: NanoCloudHistoryPageV1;
  readonly files: readonly NanoCloudFileRefV1[];
}

export type NanoCloudPickFilesAnswerV1 = Answer & ({ readonly outcome: 'picked'; readonly files: readonly NanoCloudLocalFileV1[] } | { readonly outcome: 'cancelled' });

export interface NanoCloudReleaseFilesAnswerV1 extends Answer {
  readonly released: number;
}

export interface NanoCloudUploadStepAnswerV1 extends Answer {
  readonly file: string;
  readonly upload: NanoCloudUploadStateV1;
}

export type NanoCloudCancelUploadAnswerV1 = Answer & { readonly file: string; readonly outcome: 'cancelled' | 'unconfirmed' };

/**
 * The outcomes of `nano_cloud_send_v1` with this protocol. A `streaming`
 * answer names a v2 reader (`nano_cloud_read_stream_v2`).
 */
export type NanoCloudSendRichAnswerV1 = Answer & WithoutEnvelope<NanoCloudSendAnswerV1>;

/** Each member of a union without its protocol and fence (`Omit` of a union would keep only the common members). */
type WithoutEnvelope<T> = T extends unknown ? Omit<T, 'protocol' | 'fence'> : never;

/** `saved`: the whole file is at the granted path; `cancelled`: the dialog was closed (no request); `interrupted`: the transfer broke and nothing was written. */
export type NanoCloudSaveFileAnswerV1 = Answer & ({ readonly outcome: 'saved'; readonly bytes: number } | { readonly outcome: 'cancelled' | 'interrupted' });

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

/**
 * The v1 codes and:
 * - `turn-busy`: a reply still runs in the conversation; nothing was deleted.
 * - `steer-not-accepted`: the agent cannot take a correction now; send it as a message.
 * - `session-rejected`: the runtime refused the operation on this conversation (a messenger conversation, a group chat, a message that is gone).
 * - `attachment-format`, `attachment-count`, `attachment-too-large`: the policy refused the file(s); nothing was sent.
 * - `attachment-empty`: an empty file (host-local).
 * - `attachment-pending`: an `upload` file of the send is not `uploaded` (host-local).
 * - `attachment-changed`: an inline file differs from what this message first sent (host-local).
 * - `upload-not-found`: the server does not know an upload of the send; upload it again.
 * - `upload-gone`: the server dropped the partial upload; it starts again only explicitly.
 * - `storage-quota`: the profile's storage is full.
 * - `file-changed`, `file-unavailable`: the picked file changed or cannot be read (host-local).
 * - `file-not-found`: the server file is gone or not this profile's.
 * - `handle-unknown`: the handle is not in the current custody (host-local).
 * - `step-pending`: another step or send of this file is outstanding (host-local).
 * - `proposal-closed`, `linked-limit`, `linked-disabled`, `linked-not-found`, `linked-rejected`: the linked-conversation refusals of the server.
 * - `dialog-unavailable`: the system dialog could not open (host-local).
 */
export type NanoCloudRichErrorCodeV1 =
  | NanoCloudErrorCodeV1
  | 'turn-busy'
  | 'steer-not-accepted'
  | 'session-rejected'
  | 'attachment-format'
  | 'attachment-count'
  | 'attachment-too-large'
  | 'attachment-empty'
  | 'attachment-pending'
  | 'attachment-changed'
  | 'upload-not-found'
  | 'upload-gone'
  | 'storage-quota'
  | 'file-changed'
  | 'file-unavailable'
  | 'file-not-found'
  | 'handle-unknown'
  | 'step-pending'
  | 'proposal-closed'
  | 'linked-limit'
  | 'linked-disabled'
  | 'linked-not-found'
  | 'linked-rejected'
  | 'dialog-unavailable';

export interface NanoCloudRichErrorV1 {
  readonly code: NanoCloudRichErrorCodeV1;
}

// ---------------------------------------------------------------------------
// Server wire the host consumes (desktop facade, `NanoDesktopCloudRichController`)
// ---------------------------------------------------------------------------

/**
 * Routes under `/api/desktop/v1/workspaces/{workspaceId}/cloud/`, one per
 * existing cookie operation of `HermesSubdomainController*.cs`, called with
 * the device access token and `X-Nano-Cloud-Profile`.
 */
export const NANO_CLOUD_RICH_ROUTES_V1 = {
  policy: 'GET chat/policy',
  steer: 'POST chat/turns/{turnId}/steer',
  search: 'POST sessions/search',
  delete: 'DELETE sessions/{sessionId}',
  branch: 'POST sessions/{sessionId}/branch',
  linked: 'GET sub-sessions',
  acceptLinked: 'POST sub-sessions/{id}/accept',
  dismissLinked: 'POST sub-sessions/{id}/dismiss',
  stopLinked: 'POST sub-sessions/{id}/stop',
  startUpload: 'POST chat/uploads/sessions?name&size&key',
  uploadState: 'GET chat/uploads/sessions/{uploadSessionId}',
  uploadChunk: 'PUT chat/uploads/sessions/{uploadSessionId}?offset',
  cancelUpload: 'DELETE chat/uploads/sessions/{uploadSessionId}',
  uploadWhole: 'POST chat/uploads?name',
  send: 'POST chat/with-attachments',
  file: 'GET files/{token}',
} as const;

/** mirrors `HermesChatUploadSession` as System.Text.Json writes it (web defaults). */
export interface NanoCloudUploadSessionWireV1 {
  readonly sessionId: string;
  readonly name: string;
  readonly size: number;
  readonly offset: number;
  readonly chunkBytes: number;
  readonly done: boolean;
  /** Set once `done`: the reference a turn sends in `uploadIds`. */
  readonly uploadId: string | null;
  readonly chunks: number;
  readonly seconds: number;
}

/** mirrors `HermesChatUploadResult` (the whole-file route). */
export interface NanoCloudUploadResultWireV1 {
  readonly uploadId: string;
  readonly name: string;
  readonly size: number;
}

/**
 * The family's server codes (`NanoDesktopCloudRichErrorCodes`), each at its
 * status; `upload_offset` and `upload_busy` carry a top-level `offset`.
 */
export type NanoCloudRichServerErrorCodeV1 =
  | 'steer_not_accepted'
  | 'session_rejected'
  | 'attachment_format'
  | 'attachment_count'
  | 'attachment_too_large'
  | 'upload_not_found'
  | 'upload_gone'
  | 'upload_offset'
  | 'upload_busy'
  | 'runtime_outdated'
  | 'storage_quota'
  | 'proposal_closed'
  | 'linked_limit'
  | 'linked_disabled'
  | 'linked_not_found'
  | 'linked_rejected'
  | 'file_not_found';
