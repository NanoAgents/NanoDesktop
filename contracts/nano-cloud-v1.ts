/**
 * Nano cloud v1 (ADR-084): the cloud conversations family between the WebView
 * and the Rust host, and the server wire the host consumes.
 *
 * The types cover device-authenticated calls to the desktop API and their
 * projection in the local window. Host tests use a synthetic server.
 *
 * Boundary rules (AGENTS.md "Nano account and Nano harness", ADR-084):
 * - The WebView never talks to a Nano server. It calls the named host
 *   commands below; the Rust host calls the server with the device access
 *   token. Tokens, headers, URLs and server error text never enter a request,
 *   an answer or an event of this contract.
 * - Every command but the context read carries a {@link HostFenceV1}. The
 *   host refuses it with `stale-fence`, before any request, unless it is the
 *   host's current cloud location and account generation and the account
 *   still holds the custody that location was read under (below). Every
 *   answer and every stream event repeats the fence; the WebView drops one
 *   whose fence is not its current {@link RequestFenceV1}
 *   (`acceptNanoCloudFence` in `apps/desktop/src/host-api/nanoCloudWire.ts`).
 * - Context protocol 3 (`NANO_CLOUD_CONTEXT_PROTOCOL_V3`, work-location-v1.ts):
 *   the context answer carries the host's opaque `custodyStamp` and every
 *   cloud fence repeats it. A fence without the current stamp, such as one
 *   from a WebView before protocol 3, still decodes and is refused with
 *   `stale-fence` before admission or any request. The other answers of this
 *   family keep `protocol: 1`.
 * - No Nano request is made in safe mode (the context is `null`, every other
 *   command is refused with `safe-mode`), while not signed in or for a stale
 *   fence (`stale-fence`), while the selected workspace's entitlements do not
 *   include `cloud` (`stale-fence`), or for a request outside its rules
 *   (`invalid`). The context read contacts the server only while signed in
 *   with a selected workspace whose entitlements include `cloud`: it reads
 *   the public meta document once per account generation and asks for the
 *   context only when {@link NanoCloudCapabilitiesV1} offers the family, so a
 *   server upgraded meanwhile is seen after the next sign-in or restart.
 * - Custody (host-internal, never on this wire). A location is read under the
 *   account's cloud custody: the account generation and an epoch the host
 *   advances whenever the generation, the selected workspace or its `cloud`
 *   entitlement changes, also when it changes back. Every replaced or
 *   cleared location is a new custody as well, although a location that
 *   comes back (A -> none -> A, profile A -> B -> A) has the same key and
 *   fence. A fence is admitted only in its custody; an answer that arrives
 *   after its custody ended is not delivered (reads, stop and approval
 *   answer `stale-fence`, send and reconnect `interrupted`), and a stream of
 *   an ended custody is revoked. A transient failure (account `offline`)
 *   ends no custody: while it lasts nothing is admitted and open streams end
 *   `revoked` like every stream of an account that is not signed in; once
 *   signed in again the same fence is admitted (and a stream reconnects
 *   explicitly from its cursor). Drafts are the WebView owner's.
 * - Every facade request but the context read names the admitted location's
 *   profile in {@link NANO_CLOUD_PROFILE_HEADER}, taken from the context the
 *   host read itself, never from a WebView request. The server refuses
 *   another profile before any read or effect (`409 profile_changed`); the
 *   host answers `stale-fence` and ends that location, so the WebView reads
 *   the context again.
 * - No new history or chat format: the host passes the server's own records
 *   with their own field names and known fields only. The WebView's cloud
 *   owner maps them onto `conversation-presentation-v1.ts`; the reference
 *   mapping is `NanoAgentProject.HermesWebApp/Models/HermesConversationPresentation.cs`.
 * - Values defined by the runtime (message `role`, `finishReason`, approval
 *   `kind` and `outcome`, step `tool`, session `source` and `endReason`,
 *   attachment `type`) are open strings: a value the WebView does not know
 *   gets the generic presentation, never a guess.
 *
 * Fixtures: `fixtures/unified-shell/nano-cloud-conversations-v1.json`
 * (synthetic), consumed by `crates/piui-nano/src/cloud/tests.rs` and
 * `apps/desktop/src/host-api/nanoCloudWire.test.ts`.
 *
 * Server obligations (unit tests use synthetic inputs):
 * - The server serves {@link NANO_CLOUD_ROUTES_V1} with the device access
 *   token, resolves the profile exactly as the cookie routes do, compares it
 *   with {@link NANO_CLOUD_PROFILE_HEADER} before any read or effect (`409
 *   profile_changed` when they differ, `400 invalid_request` when the header
 *   is missing or not canonical; it never runs a request under another
 *   profile), answers the
 *   error bodies of {@link NanoCloudServerErrorBodyV1} (the cookie history
 *   route answers `502` for an unknown session today; the facade answers
 *   `404 session_not_found`), and adds `capabilities.cloudConversations` to
 *   the meta document. The host then reads it from the account's discovery
 *   instead of a second meta read, without changing `nano-account-v1`.
 * - A send's refusal is definite only as the typed `(status, code)` pairs of
 *   the fixture's `sendAcceptance`; the server answers those before the turn
 *   hub accepts the message and nothing else after it. Everything else is an
 *   unknown outcome to the host (`interrupted`).
 * - Server-side revocation: the host cuts its own reader when the account
 *   generation, the workspace or the location changes, but a stream the
 *   server keeps writing to after a device revocation or token expiry must be
 *   closed by the server (an HTTP request is authorized once, when it starts).
 * - The facade authenticates device bearer credentials with the nano.desktop scope.
 * - Idempotency survives a server restart only with durable deduplication;
 *   until then a lost turn stays `turn-lost` and nothing is resent.
 * - The host command layer: Tauri commands, a stream registry keyed by
 *   `streamId` for `nano_cloud_close_stream_v1`, the event emitter of
 *   {@link NANO_CLOUD_EVENT_V1}, and the WebView owner that maps records onto
 *   `conversation-presentation-v1.ts`. The host library revokes a stream
 *   only when it is pulled: a pending pull wakes at once, but a stream nobody
 *   pulls keeps its response until it is pulled or dropped (nothing runs in
 *   the background). The registry must drop such idle responses itself on
 *   every account, location or entitlement revocation (or keep a pull
 *   pending on every open stream), so no response outlives its custody.
 */
import type { NanoModeIdV1, NanoServerErrorCodeV1 } from './nano-server-v1';
import type { CloudLocationContextV1, HostFenceV1, RequestFenceV1 } from './work-location-v1';

export type { CloudLocationContextV1, HostFenceV1, RequestFenceV1 };

export const NANO_CLOUD_PROTOCOL = 1 as const;

/**
 * the event channel of host stream frames ({@link NanoCloudStreamEventV1}).
 * Frozen `piui://` scheme (AGENTS.md, ADR-046).
 */
export const NANO_CLOUD_EVENT_V1 = 'piui://nano-cloud-v1' as const;

/** the host commands. Requests reject unknown fields. */
export const NANO_CLOUD_COMMANDS_V1 = {
  context: 'nano_cloud_context_v1',
  conversations: 'nano_cloud_conversations_v1',
  history: 'nano_cloud_history_v1',
  send: 'nano_cloud_send_v1',
  turnEvents: 'nano_cloud_turn_events_v1',
  turns: 'nano_cloud_turns_v1',
  stop: 'nano_cloud_stop_v1',
  approval: 'nano_cloud_approval_v1',
  closeStream: 'nano_cloud_close_stream_v1',
} as const;
export type NanoCloudCommandV1 = (typeof NANO_CLOUD_COMMANDS_V1)[keyof typeof NANO_CLOUD_COMMANDS_V1];

// ---------------------------------------------------------------------------
// Identifiers and bounds (each mirrors a server rule; nothing here is a new limit)
// ---------------------------------------------------------------------------
//
// Identifier patterns match the whole value, to its absolute end: a trailing
// line feed or carriage return is not part of any identifier (the fixture's
// trailing LF/CR/CRLF vectors). In JavaScript `$` without the `m` flag is the
// absolute end. A port must anchor at the absolute end as well (`\z` in .NET
// and PCRE, `\Z` in Python), never with a `$` that admits a final line feed.

/**
 * mirrors `HermesSubdomainController.Turns.cs` `NormalizeClientMessageId`:
 * ASCII letters, digits, `-` and `_`, 1-64 characters. The server silently
 * drops any other value and then deduplicates nothing, so the host refuses it
 * (`invalid`) instead of sending it.
 */
export const NANO_CLOUD_CLIENT_MESSAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** mirrors `Services/Hermes/HermesChatTurnHub.cs` `HermesChatTurn.Id` (`Guid.ToString("N")`). */
export const NANO_CLOUD_TURN_ID = /^[0-9a-f]{32}$/;

/**
 * mirrors `Services/Hermes/HermesRuntimeProxyService.cs` `MaxSessionHistoryPageSize`:
 * the server clamps a history `limit` to 1..500 (`HermesSubdomainController.cs`
 * `GetSessionMessages`); the host refuses a value outside that range.
 */
export const NANO_CLOUD_HISTORY_PAGE_MAX = 500 as const;

/**
 * the profile id of the facade, `prf_` and the decimal server
 * profile id (`HermesProfileDb.Id`, a positive `int`) without sign or leading
 * zero — the same form as `NanoDesktopProtocol.FormatWorkspaceId` gives `ws_`
 * ids. One profile has exactly one spelling, so equal location keys mean
 * equal owners. The location contract keeps `profileId` opaque; this is the
 * rule the host applies to what the server names.
 */
export const NANO_CLOUD_PROFILE_ID = /^prf_[1-9][0-9]{0,9}$/;

/** `HermesProfileDb.Id` is an `int`. */
const NANO_CLOUD_PROFILE_ID_MAX = 2_147_483_647;

/** Unicode White_Space, as Rust's `str::trim` (`String.prototype.trim` differs). */
const BLANK = /^\p{White_Space}*$/u;
const EDGE_SPACE = /^\p{White_Space}|\p{White_Space}$/u;
/** Control characters, `%`, `/`, `\` and lone surrogates. */
const UNSAFE_SEGMENT = /[\p{Cc}%/\\]|\p{Cs}/u;

export function isNanoCloudClientMessageId(value: string): boolean {
  return typeof value === 'string' && NANO_CLOUD_CLIENT_MESSAGE_ID.test(value);
}

export function isNanoCloudTurnId(value: string): boolean {
  return typeof value === 'string' && NANO_CLOUD_TURN_ID.test(value);
}

export function isNanoCloudProfileId(value: string): boolean {
  return typeof value === 'string' && NANO_CLOUD_PROFILE_ID.test(value) && Number(value.slice(4)) <= NANO_CLOUD_PROFILE_ID_MAX;
}

/**
 * A conversation id the host puts into a request path: not blank, without
 * surrounding white space (the server trims it), not `.` or `..` (URL
 * building drops those segments) and without control characters, `%`, `/` or
 * `\` (they could address another path). The host refuses any other value
 * (`invalid`) instead of sending it.
 */
export function isNanoCloudSessionId(value: string): boolean {
  return !BLANK.test(value) && !EDGE_SPACE.test(value) && value !== '.' && value !== '..' && !UNSAFE_SEGMENT.test(value);
}

/** Blank as Rust's `str::trim` sees it: a message the host refuses (`invalid`). */
export function isNanoCloudBlank(value: string): boolean {
  return BLANK.test(value);
}

// ---------------------------------------------------------------------------
// Requests (WebView -> host)
// ---------------------------------------------------------------------------

/** `nano_cloud_context_v1` takes no fence; it is how the WebView learns one. */
export type NanoCloudContextRequestV1 = Record<string, never>;

export interface NanoCloudFencedRequestV1 {
  readonly fence: HostFenceV1;
}

/** `nano_cloud_conversations_v1`, mirrors `GET api/hermes/sessions`. */
export type NanoCloudConversationsRequestV1 = NanoCloudFencedRequestV1;

/** `nano_cloud_history_v1`, mirrors `GET api/hermes/sessions/{sessionId}/messages`. */
export interface NanoCloudHistoryRequestV1 extends NanoCloudFencedRequestV1 {
  /** {@link isNanoCloudSessionId}. */
  readonly sessionId: string;
  /** Absent: the latest page (the server's `latest: !offset.HasValue`); else 0..2147483647 (an `int`). */
  readonly offset?: number;
  /** 1..{@link NANO_CLOUD_HISTORY_PAGE_MAX}; absent: the server's page size. */
  readonly limit?: number;
}

/**
 * `nano_cloud_send_v1`, mirrors `POST api/hermes/chat/stream`
 * (`ChatRequest` without `projectId` and `source`, which stay pending).
 */
export interface NanoCloudSendRequestV1 extends NanoCloudFencedRequestV1 {
  /**
   * Created by the WebView once per user send and reused for every explicit
   * retry of that send ({@link NANO_CLOUD_CLIENT_MESSAGE_ID}). The server
   * combines it with a fingerprint of session, project, model, message and
   * attachments (`BuildClientMessageKey`), so the same id with another
   * message is another message. Deduplication lives only in the memory of the
   * server process that accepted the send (`HermesChatTurnHub`): a running or
   * retained turn resumes, an answered one answers `answered` for
   * `AnsweredMessageRetention` (24 hours today) after its journal expired, and
   * after that or after a server restart the same id is not recognised. Never
   * retry automatically.
   */
  readonly clientMessageId: string;
  /**
   * Required; `null`: a new conversation; the server reports its id in the
   * `turn` frame or later events. Else {@link isNanoCloudSessionId}. A request
   * without this member is refused (`invalid`) before any request.
   */
  readonly sessionId: string | null;
  /** Not blank ({@link isNanoCloudBlank}). */
  readonly message: string;
  /**
   * Required; mirrors `Services/Hermes/HermesModelModes.cs` codes; `null`:
   * the server default (`auto`). A request without this member is refused
   * (`invalid`) before any request.
   */
  readonly model: NanoModeIdV1 | null;
}

/** `nano_cloud_turn_events_v1`, mirrors `GET api/hermes/chat/turns/{turnId}/events?after=`. */
export interface NanoCloudTurnEventsRequestV1 extends NanoCloudFencedRequestV1 {
  readonly turnId: string;
  /** The cursor: the last accepted `seq` of this turn, `0` for none; at most `Number.MAX_SAFE_INTEGER`. */
  readonly after: number;
}

/** `nano_cloud_turns_v1`, mirrors `GET api/hermes/chat/turns`. */
export type NanoCloudTurnsRequestV1 = NanoCloudFencedRequestV1;

/** `nano_cloud_stop_v1`, mirrors `POST api/hermes/chat/turns/{turnId}/stop`. */
export interface NanoCloudStopRequestV1 extends NanoCloudFencedRequestV1 {
  readonly turnId: string;
}

/** mirrors `NanoAgentProject.Shared/Hermes/HermesAccessModeModels.cs` `HermesApprovalChoices`. */
export type NanoCloudApprovalChoiceV1 = 'once' | 'deny';

/** `nano_cloud_approval_v1`, mirrors `POST api/hermes/chat/turns/{turnId}/approval`. No default decision exists. */
export interface NanoCloudApprovalRequestV1 extends NanoCloudFencedRequestV1 {
  readonly turnId: string;
  /** Not blank: the `requestId` of the pending approval message. */
  readonly requestId: string;
  readonly choice: NanoCloudApprovalChoiceV1;
}

/**
 * `nano_cloud_close_stream_v1`, host-local. It drops the host's
 * reader of one stream and makes no server request: the server turn
 * continues (`PumpChatTurnAsync`: a reader leaving does not touch the turn)
 * and an explicit `nano_cloud_turn_events_v1` resumes it from the cursor.
 */
export interface NanoCloudCloseStreamRequestV1 extends NanoCloudFencedRequestV1 {
  readonly streamId: string;
}

// ---------------------------------------------------------------------------
// Server records as the host passes them (known fields only, server names)
// ---------------------------------------------------------------------------

/**
 * mirrors `Services/Hermes/IHermesRuntimeProxyService.cs`
 * `HermesRuntimeSessionSummary` as `GET api/hermes/sessions` fills it.
 * Not passed: `model` (whether it is a Nano mode or a provider model is not
 * verified, and a provider model is never shown) and `canDelete` (delete is
 * pending).
 */
export interface NanoCloudConversationV1 {
  readonly id: string;
  readonly title: string | null;
  readonly preview: string | null;
  /** Runtime-defined origin of the conversation (open string). */
  readonly source: string | null;
  readonly messageCount: number;
  readonly startedAtUtc: string | null;
  readonly lastActiveAtUtc: string | null;
  readonly endedAtUtc: string | null;
  /** Runtime-defined (open string). */
  readonly endReason: string | null;
  readonly pinned: boolean;
  /** `0`: the place's main agent (`HermesAgentRules.PrimaryAgentId`). */
  readonly agentId: number;
  /** The conversation an agent started this one from, else `null`. */
  readonly parentSessionId: string | null;
  /** Set when the conversation moved into a group chat (groups are pending). */
  readonly groupChatId: number | null;
}

/**
 * mirrors `HermesRuntimeMessageAttachment`. Not passed: `url`, `fileId`,
 * `source`, `documentKey` — opening, downloading and documents are pending,
 * and a resource URL never reaches the WebView.
 */
export interface NanoCloudAttachmentV1 {
  /** Runtime-defined (open string; the server default is `file`). */
  readonly type: string;
  readonly name: string | null;
  readonly mimeType: string | null;
  readonly caption: string | null;
}

/** mirrors `HermesRuntimeToolStep`. */
export interface NanoCloudToolStepV1 {
  readonly id: string;
  readonly name: string;
  readonly label: string | null;
  readonly result: string | null;
  readonly failed: boolean;
}

/** mirrors `HermesRuntimeSessionMessage`. Not passed: `sessionId` (the page has it), `tokenCount`. */
export interface NanoCloudHistoryMessageV1 {
  readonly id: number | null;
  /** Runtime-defined (open string). */
  readonly role: string;
  readonly content: string;
  readonly reasoning: string | null;
  readonly timestampUtc: string | null;
  /** Runtime-defined (open string). */
  readonly finishReason: string | null;
  readonly toolName: string | null;
  readonly toolSteps: readonly NanoCloudToolStepV1[];
  readonly attachments: readonly NanoCloudAttachmentV1[];
}

/** mirrors the answer of `GET api/hermes/sessions/{sessionId}/messages`. */
export interface NanoCloudHistoryPageV1 {
  readonly sessionId: string;
  readonly messages: readonly NanoCloudHistoryMessageV1[];
  readonly offset: number;
  readonly hasOlder: boolean;
}

/**
 * mirrors `HermesSubdomainController.Turns.cs` `HermesChatTurnState`.
 * Not passed: `costCredits`, `costShared` (costs are pending; the server
 * rounds them to tenths, the desktop shows whole credits only).
 */
export interface NanoCloudTurnStateV1 {
  readonly turnId: string;
  readonly sessionId: string | null;
  readonly startedAtUtc: string;
  readonly completedAtUtc: string | null;
  /** `null` while the turn runs. */
  readonly outcome: 'completed' | 'error' | 'stopped' | null;
}

// ---------------------------------------------------------------------------
// Turn journal events (mirrors `PumpChatTurnAsync` and `CustomerChatStreamEvent`)
// ---------------------------------------------------------------------------

/** mirrors `HermesSubdomainController.cs` `CustomerChatStep`. */
export interface NanoCloudStepV1 {
  readonly id: string | null;
  readonly tool: string;
  readonly label: string | null;
  readonly emoji: string | null;
  readonly status: 'running' | 'completed';
}

/** mirrors `NanoAgentProject.Shared/Hermes/HermesAccessModeModels.cs` `HermesApprovalInfo`. */
export interface NanoCloudApprovalV1 {
  readonly requestId: string;
  /** Runtime-defined (open string; today command, code, suspicious_command, tool). */
  readonly kind: string;
  readonly command: string | null;
  readonly description: string | null;
  readonly timeoutSeconds: number | null;
  readonly expiresAtUtc: string | null;
  /** `null` while pending; runtime-defined result otherwise (open string). */
  readonly outcome: string | null;
}

/** mirrors `HermesDocumentEvent`. Not passed: `url`, `changes` (documents are pending). */
export interface NanoCloudDocumentV1 {
  readonly key: string;
  readonly name: string;
  readonly revision: string | null;
}

/**
 * One `message` journal event: `CustomerChatStreamEvent` by `type`, known
 * fields only. Text the server writes itself (`error`, `progress`, `stopped`
 * and the `step` caption) is not passed: the WebView shows its own copy.
 * `unknown` is the generic fallback for a type this version does not know or
 * a known type whose payload does not have its known shape.
 */
export type NanoCloudMessageV1 =
  | { readonly type: 'text'; readonly sessionId: string | null; readonly text: string | null }
  | {
      readonly type: 'final';
      readonly sessionId: string | null;
      readonly text: string | null;
      readonly answerText: string | null;
      readonly attachments: readonly NanoCloudAttachmentV1[];
    }
  | { readonly type: 'error'; readonly sessionId: string | null }
  | { readonly type: 'step'; readonly sessionId: string | null; readonly step: NanoCloudStepV1 }
  | { readonly type: 'approval'; readonly sessionId: string | null; readonly approval: NanoCloudApprovalV1 }
  | { readonly type: 'break'; readonly sessionId: string | null }
  | { readonly type: 'document'; readonly sessionId: string | null; readonly document: NanoCloudDocumentV1 }
  | { readonly type: 'progress'; readonly sessionId: string | null }
  | { readonly type: 'steer'; readonly sessionId: string | null; readonly text: string | null }
  | { readonly type: 'stopped'; readonly sessionId: string | null }
  | { readonly type: 'unknown'; readonly sessionId: string | null };

/**
 * One numbered event of a turn journal. `seq` is the event's position in the
 * server journal (`HermesChatTurn.Append`, from 1). `complete` is the SSE
 * event the server appends after the final or stopped message; `unknown` is
 * an SSE event name this version does not know.
 */
export type NanoCloudJournalEventV1 =
  | { readonly seq: number; readonly name: 'message'; readonly message: NanoCloudMessageV1 }
  | { readonly seq: number; readonly name: 'complete' }
  | { readonly seq: number; readonly name: 'unknown' };

/**
 * Why a stream ended. None of them is a turn outcome by itself except
 * `complete` and `failed`; for every other reason the outcome is unknown and
 * the WebView re-reads (`nano_cloud_turns_v1`, history) or reconnects
 * explicitly. The host never reconnects or resends by itself.
 *
 * - `complete`: the server's `complete` event was accepted (completed or stopped).
 * - `failed`: the stream ended after an accepted `error` message (outcome error).
 * - `ended`: the server closed the stream without an outcome (for instance a
 *   graceful shutdown); any partial frame was discarded.
 * - `interrupted`: the transport failed (reset, truncated body, the existing
 *   read timeout of `crates/piui-nano/src/net.rs`).
 * - `revoked`: the custody of the stream ended — the account generation, the
 *   selected workspace, its `cloud` entitlement, or the host's cloud location
 *   (replaced, cleared or `profile_changed`), also when it changed back — or
 *   the account is not signed in (also a transient `offline`, after which the
 *   same fence may reconnect). The host cut the upstream request before
 *   delivering anything more. It is seen when the stream is pulled: at once
 *   for a pending pull, otherwise at the next pull.
 * - `closed`: `nano_cloud_close_stream_v1`; the server turn continues.
 * - `protocol-error`: the stream broke this contract; nothing after the
 *   offending frame was delivered and the cursor stayed at the last accepted
 *   event.
 */
export type NanoCloudStreamEndV1 =
  | { readonly reason: 'complete' }
  | { readonly reason: 'failed' }
  | { readonly reason: 'ended' }
  | { readonly reason: 'interrupted' }
  | { readonly reason: 'revoked' }
  | { readonly reason: 'closed' }
  | { readonly reason: 'protocol-error'; readonly problem: NanoCloudProtocolProblemV1 };

/**
 * - `missing-turn`: the first frame was not the unnumbered `turn` frame.
 * - `turn-mismatch`: the `turn` frame names another turn than the one asked for.
 * - `unnumbered`: an event frame without `id:` after the `turn` frame.
 * - `bad-sequence`: an `id:` that is not a decimal integer from 1.
 * - `gap`: a sequence greater than the cursor plus one (never accepted silently).
 * - `invalid-frame`: `data:` that is not a JSON object.
 * - `frame-too-large`: one frame over `MAX_API_BODY` of `crates/piui-nano/src/net.rs`.
 * - `invalid-utf8`: a line that is not UTF-8.
 */
export type NanoCloudProtocolProblemV1 =
  | 'missing-turn'
  | 'turn-mismatch'
  | 'unnumbered'
  | 'bad-sequence'
  | 'gap'
  | 'invalid-frame'
  | 'frame-too-large'
  | 'invalid-utf8';

/** one frame of one host stream. `cursor` of `end` is the last accepted `seq`. */
export type NanoCloudStreamFrameV1 =
  | { readonly type: 'event'; readonly event: NanoCloudJournalEventV1 }
  | { readonly type: 'end'; readonly end: NanoCloudStreamEndV1; readonly cursor: number };

/** the payload of {@link NANO_CLOUD_EVENT_V1}. */
export interface NanoCloudStreamEventV1 {
  readonly protocol: 1;
  readonly fence: HostFenceV1;
  /** Host-issued and opaque; one per opened stream. */
  readonly streamId: string;
  readonly turnId: string;
  readonly frame: NanoCloudStreamFrameV1;
}

// ---------------------------------------------------------------------------
// The cursor rule
// ---------------------------------------------------------------------------

/**
 * The cursor of a turn is its last accepted `seq` (`0` before the first).
 * The server replays the journal after a given sequence without holes
 * (`HermesChatTurn.Read`), and a resumed send replays it from the start
 * (`StreamChatThroughTurnAsync`), so for each numbered event:
 * - `seq <= cursor`: a duplicate, dropped;
 * - `seq === cursor + 1`: accepted, the cursor becomes `seq`;
 * - otherwise: a gap, a protocol error. It is never accepted silently.
 */
export type NanoCloudCursorVerdictV1 = 'accept' | 'drop' | 'gap';

export function nanoCloudCursorVerdict(cursor: number, seq: number): NanoCloudCursorVerdictV1 {
  if (seq <= cursor) return 'drop';
  return seq === cursor + 1 ? 'accept' : 'gap';
}

// ---------------------------------------------------------------------------
// Answers (host -> WebView); failures reject with `{ code }`
// ---------------------------------------------------------------------------

/** `nano_cloud_context_v1`. `null` while there is no cloud location (see the module notes). */
export interface NanoCloudContextAnswerV1 {
  /** Context protocol 3 (`NANO_CLOUD_CONTEXT_PROTOCOL_V3`); 1 was the answer before custody stamps. */
  readonly protocol: 3;
  readonly context: CloudLocationContextV1 | null;
}

export interface NanoCloudConversationsAnswerV1 {
  readonly protocol: 1;
  readonly fence: HostFenceV1;
  readonly conversations: readonly NanoCloudConversationV1[];
}

export interface NanoCloudHistoryAnswerV1 {
  readonly protocol: 1;
  readonly fence: HostFenceV1;
  readonly page: NanoCloudHistoryPageV1;
}

/** the stream is open; its frames arrive as {@link NANO_CLOUD_EVENT_V1}. */
export interface NanoCloudStreamingV1 {
  readonly outcome: 'streaming';
  readonly streamId: string;
  readonly turnId: string;
  /**
   * The `turn` frame's conversation; `null` until the runtime named a new
   * one. The server writes `string.Empty` for none in places: the host
   * reports every blank session id as `null`, here and in every record.
   */
  readonly sessionId: string | null;
}

/**
 * `nano_cloud_send_v1`.
 * - `streaming`: the server answered with the turn's stream. A new turn and
 *   a resumed one look the same on the wire (both stream from `seq` 1); the
 *   WebView drops events at or below its cursor of that `turnId`.
 * - `answered`: mirrors `409 message_answered` — the journal of this send is
 *   gone; the answer is in `sessionId`'s history.
 * - `busy`: mirrors `409 turn_busy` — another turn runs in this conversation,
 *   the conversation is being moved to a group chat, or the profile runs
 *   `HermesChatTurnHub.MaxActiveTurnsPerProfile` turns.
 * - `interrupted`: the outcome is unknown and the server may have accepted
 *   the send: no answer arrived (or the token refresh before it failed), a
 *   refusal that does not establish that the message was not accepted (a
 *   proxy's page or any body outside the envelope, no or an unknown code, a
 *   known code at another status, `internal`, `upstream_unavailable`, any
 *   other status — the fixture's `sendAcceptance`), a `2xx` answer that was
 *   not the turn's event stream, the stream ended or broke this contract
 *   before its `turn` frame, or the custody ended while waiting for the
 *   answer (an account, workspace, entitlement or location change, also one
 *   that changed back). The WebView re-reads (`nano_cloud_turns_v1`,
 *   history). An explicit retry reuses the `clientMessageId`; the host never
 *   retries by itself.
 *
 * Refusals (`{ code }`) mean the server did not accept the message: a typed
 * refusal of the facade at its contract status (`sendAcceptance`),
 * `stale-fence` (refused by the host before any request, or `409
 * profile_changed` before any effect), or `sign-in-required`/`device-revoked`
 * when the account refused both the request and its one retry with a new
 * token.
 */
export type NanoCloudSendAnswerV1 = { readonly protocol: 1; readonly fence: HostFenceV1 } & (
  | NanoCloudStreamingV1
  | { readonly outcome: 'answered'; readonly sessionId: string | null }
  | { readonly outcome: 'busy' }
  | { readonly outcome: 'interrupted' }
);

/**
 * `nano_cloud_turn_events_v1` (reconnect).
 * - `turn-lost`: mirrors `404` for a turn the server does not know — after a
 *   server restart (turns live in process memory) or once a finished turn's
 *   journal expired (`CompletedTurnRetention`). The outcome is unknown: the
 *   WebView re-reads the history and shows the outcome as unknown when the
 *   answer is absent. It never resends: after a restart the server would run
 *   the same `clientMessageId` again.
 * - `interrupted`: no answer arrived, the stream ended before its `turn`
 *   frame, or the custody ended while waiting for the answer or the `turn`
 *   frame; reconnect again explicitly.
 *
 * A `2xx` answer that is not this turn's event stream, or that breaks this
 * contract before its `turn` frame (another turn, a numbered first frame), is
 * refused with `unsupported-server`: a reconnect costs nothing, so the host
 * does not invite another one.
 */
export type NanoCloudTurnEventsAnswerV1 = { readonly protocol: 1; readonly fence: HostFenceV1 } & (
  | NanoCloudStreamingV1
  | { readonly outcome: 'turn-lost' }
  | { readonly outcome: 'interrupted' }
);

/** running turns first, then finished ones the server still keeps. Group-chat turns are excluded (mirrors `ListChatTurns`). */
export interface NanoCloudTurnsAnswerV1 {
  readonly protocol: 1;
  readonly fence: HostFenceV1;
  readonly turns: readonly NanoCloudTurnStateV1[];
}

/** `nano_cloud_stop_v1` (mirrors `202` with the state, also for a finished turn) and `nano_cloud_approval_v1` (mirrors `200`). */
export interface NanoCloudTurnAnswerV1 {
  readonly protocol: 1;
  readonly fence: HostFenceV1;
  readonly turn: NanoCloudTurnStateV1;
}

/** `closed` is false when no such stream was open. */
export interface NanoCloudCloseStreamAnswerV1 {
  readonly protocol: 1;
  readonly fence: HostFenceV1;
  readonly closed: boolean;
}

/**
 * the `{ code }` of a refused command.
 * - `invalid`: a request outside its rules (identifier shapes, page bounds, empty message).
 * - `safe-mode`: safe mode is on; nothing was sent.
 * - `stale-fence`: not the host's current cloud location and generation in
 *   the custody it was read under (also while not signed in and without the
 *   `cloud` entitlement): nothing was sent. Also the server's `409
 *   profile_changed`: refused before any read or effect, and the location is
 *   over. For a read, stop or approval also an answer that arrived after its
 *   custody ended and is not delivered; a stop or approval may then have
 *   been applied (stopping again is answered with the turn's state, a second
 *   decision with `approval-not-pending`). Read the context again.
 * - `sign-in-required`, `device-revoked`, `client-too-old`, `scope-missing`,
 *   `credits-exhausted`, `rate-limited`, `workspace-not-found`: the desktop
 *   API refusals of `docs/NANO_DESKTOP_API.md` section 6.
 * - `feature-unavailable`: the plan or the server does not offer the family.
 * - `mode-locked`: the requested Nano mode is not in the plan (`mode_not_in_plan`).
 * - `profile-unavailable`: the account has no active profile in the workspace.
 * - `not-found`: the conversation or its agent is unknown to the server.
 * - `turn-not-found`: stop or approval for a turn the server does not know (see `turn-lost`).
 * - `turn-not-running`, `approval-not-pending`: mirrors the cookie API's `409` codes.
 * - `offline`: no answer from the server.
 * - `upstream-unavailable`: the server answered that the cloud runtime is unavailable.
 * - `unsupported-server`: an answer outside this contract.
 */
export type NanoCloudErrorCodeV1 =
  | 'invalid'
  | 'safe-mode'
  | 'stale-fence'
  | 'sign-in-required'
  | 'device-revoked'
  | 'client-too-old'
  | 'scope-missing'
  | 'feature-unavailable'
  | 'mode-locked'
  | 'workspace-not-found'
  | 'profile-unavailable'
  | 'not-found'
  | 'turn-not-found'
  | 'turn-not-running'
  | 'approval-not-pending'
  | 'credits-exhausted'
  | 'rate-limited'
  | 'offline'
  | 'upstream-unavailable'
  | 'unsupported-server';

export interface NanoCloudErrorV1 {
  readonly code: NanoCloudErrorCodeV1;
}

// ---------------------------------------------------------------------------
// Server wire the host consumes (desktop facade)
// ---------------------------------------------------------------------------

/**
 * an additive key of `meta.capabilities` (docs/NANO_DESKTOP_API.md
 * section 9), read from the public meta document once per account
 * generation. Absent or `false`: the host makes no cloud conversation
 * request. Every other key is ignored; a `cloudConversations` of another type
 * is `unsupported-server`.
 */
export interface NanoCloudCapabilitiesV1 {
  readonly cloudConversations?: boolean;
}

/**
 * routes under `/api/desktop/v1/workspaces/{workspaceId}/`, one per
 * existing cookie operation of `HermesSubdomainController*.cs`, called with
 * the device access token. `{sessionId}` ({@link isNanoCloudSessionId}) and
 * `{turnId}` ({@link NANO_CLOUD_TURN_ID}) are single percent-encoded path
 * segments. JSON reads carry `Accept: application/json` and the existing
 * request timeout of `crates/piui-nano/src/net.rs`; `send` and `turnEvents`
 * carry `Accept: text/event-stream` and only its read timeout. Every route but
 * `context` carries {@link NANO_CLOUD_PROFILE_HEADER}. Every body is read
 * within `MAX_API_BODY`, an error body within `MAX_ERROR_BODY`.
 */
export const NANO_CLOUD_ROUTES_V1 = {
  /** GET; mirrors the owner resolution of every turn route and `GET api/hermes/profile`. */
  context: 'cloud/context',
  /** GET; mirrors `GET api/hermes/sessions`. */
  conversations: 'cloud/sessions',
  /** GET `?offset=&limit=`; mirrors `GET api/hermes/sessions/{sessionId}/messages`. */
  history: 'cloud/sessions/{sessionId}/messages',
  /** POST, `text/event-stream`; mirrors `POST api/hermes/chat/stream`. */
  send: 'cloud/chat/stream',
  /** GET; mirrors `GET api/hermes/chat/turns`. */
  turns: 'cloud/chat/turns',
  /** GET `?after=`, `text/event-stream`; mirrors `GET api/hermes/chat/turns/{turnId}/events`. */
  turnEvents: 'cloud/chat/turns/{turnId}/events',
  /** POST; mirrors `POST api/hermes/chat/turns/{turnId}/stop`. */
  stop: 'cloud/chat/turns/{turnId}/stop',
  /** POST; mirrors `POST api/hermes/chat/turns/{turnId}/approval`. */
  approval: 'cloud/chat/turns/{turnId}/approval',
} as const;

/**
 * the host-owned request header that names the profile the host
 * admitted the request for, on every route of {@link NANO_CLOUD_ROUTES_V1}
 * but `context`. Its value is the `profileId` of the context answer the host
 * read itself ({@link NANO_CLOUD_PROFILE_ID}); it is never taken from a
 * WebView request, which carries no header at all. The server resolves the
 * owner (`ResolveChatTurnOwnerAsync`) and compares its profile with this one
 * before any read or effect: another profile answers `409 profile_changed`,
 * a missing or non-canonical value `400 invalid_request`, and nothing runs
 * under another profile. Header names are case-insensitive.
 */
export const NANO_CLOUD_PROFILE_HEADER = 'X-Nano-Cloud-Profile' as const;

/**
 * the context answer. `accountId` is `NanoUserV1.id` (the host does
 * not keep it in the account status, so this answer is its source; it is
 * adopted only while the account still holds the custody it was read under,
 * so not after a workspace or entitlement change that changed back).
 * `workspaceId` must be the selected workspace.
 * `profileId` is the server profile that owns the account's data in the
 * workspace (the cookie API's `ResolveCurrentProfileAsync`) in the form
 * {@link NANO_CLOUD_PROFILE_ID}. The host reports only families named in
 * `CloudFamilyIdV1` (work-location-v1.ts) and ignores others; the same family
 * and version twice, or any other rule broken, is `unsupported-server`; no
 * supported family is a `null` context.
 */
export interface NanoCloudContextWireV1 {
  readonly accountId: string;
  readonly workspaceId: string;
  readonly profileId: string;
  readonly families: readonly { readonly id: string; readonly version: number }[];
}

/** the body of `send`; mirrors `ChatRequest` of `HermesSubdomainController.cs`. */
export interface NanoCloudSendWireV1 {
  readonly message: string;
  readonly model: NanoModeIdV1 | null;
  readonly sessionId: string | null;
  readonly clientMessageId: string;
}

/** the body of `approval`; mirrors `HermesApprovalDecisionRequest`. */
export interface NanoCloudApprovalWireV1 {
  readonly requestId: string;
  readonly choice: NanoCloudApprovalChoiceV1;
}

/**
 * mirrors `HermesSubdomainController.cs` `CustomerChatStreamEvent` as
 * `WriteCustomerSseEventAsync` serializes it (System.Text.Json web
 * defaults: camelCase, `null` written, non-ASCII escaped). The host ignores
 * fields it does not know.
 */
export interface NanoCloudServerStreamEventV1 {
  readonly type: string;
  readonly text: string | null;
  readonly answerText: string | null;
  readonly sessionId: string | null;
  readonly turnId: string | null;
  readonly step: (NanoCloudStepV1 & { readonly status: string }) | null;
  readonly approval: NanoCloudApprovalV1 | null;
  readonly document: (NanoCloudDocumentV1 & { readonly url: string; readonly changes: readonly unknown[] }) | null;
  readonly attachments: readonly (NanoCloudAttachmentV1 & { readonly url?: string | null; readonly fileId?: string | null })[];
}

/**
 * The event-stream framing the server emits (mirrors `PumpChatTurnAsync`):
 * - first an unnumbered `event: message` whose data has `type: "turn"`,
 *   `turnId` and `sessionId`;
 * - then each journal event as `id: <seq>`, `event: message|complete`,
 *   `data: <json>` and a blank line, LF line endings;
 * - `: keepalive` comments while the turn is silent (every 20 seconds today);
 * - the response ends after the journal of a finished turn was written.
 * The host decodes it with the WHATWG event-stream line rules (LF, CR, CRLF;
 * never Unicode line separators) but reads `id` per frame instead of
 * inheriting the previous one, so an unnumbered frame cannot pass for a
 * duplicate.
 */
export const NANO_CLOUD_SSE_EVENTS = ['message', 'complete'] as const;

/**
 * codes of the family's error bodies, in the envelope of
 * docs/NANO_DESKTOP_API.md section 1 (`{ "error": { code, message, retryable } }`).
 * Only clients that see `cloudConversations` call these routes, so the
 * closed `error.code` set of the existing endpoints does not change.
 * `message_answered` adds a top-level `sessionId` (mirrors the cookie body).
 * `profile_changed` (`409`, every route but `context`): the account's profile
 * in the workspace is not the one {@link NANO_CLOUD_PROFILE_HEADER} names;
 * answered before any read or effect. The host answers `stale-fence`.
 */
export type NanoCloudServerErrorCodeV1 =
  | 'message_answered'
  | 'turn_busy'
  | 'turn_not_found'
  | 'turn_not_running'
  | 'approval_not_pending'
  | 'session_not_found'
  | 'agent_not_found'
  | 'profile_unavailable'
  | 'profile_changed';

export interface NanoCloudServerErrorBodyV1 {
  readonly error: {
    readonly code: NanoCloudServerErrorCodeV1 | NanoServerErrorCodeV1;
    /** Server text: the host never passes it on. */
    readonly message: string;
    readonly retryable: boolean;
  };
  readonly sessionId?: string | null;
}
