/**
 * Nano cloud v2 (ADR-084): the consumer-driven stream transport of
 * the cloud conversations family between the WebView and the Rust host.
 *
 * Why a new version. In v1 a `streaming` answer starts a host pump that
 * emits every frame of the stream as a `piui://nano-cloud-v1` event as soon as
 * the host reads it. Two properties of that push cannot be repaired inside v1:
 * - an emitted event does not wait for the WebView, so the pump pulls the next
 *   frame at once and what the WebView has not handled yet is bounded only by
 *   the server's pace;
 * - Tauri answers a command over its IPC channel and delivers events by script
 *   evaluation, which are not ordered with each other, so frames can arrive
 *   before the `streaming` answer that names their stream and the WebView must
 *   keep frames it cannot attribute yet.
 * v2 has no event channel. The WebView asks for every frame.
 *
 * Commands (all mirror v1 requests; requests reject unknown fields)
 * - `nano_cloud_send_v2` and `nano_cloud_turn_events_v2` take exactly the v1
 *   requests ({@link NanoCloudSendRequestV1}, {@link NanoCloudTurnEventsRequestV1})
 *   and answer exactly the v1 outcomes with `protocol: 2`. A `streaming` answer
 *   names a host reader that was registered before the answer existed. The
 *   host delivers nothing by itself.
 * - `nano_cloud_read_stream_v2` answers the next frame of one stream: its next
 *   journal event, or its end and the final cursor. The host reads from the
 *   server only for an outstanding read and never ahead of it (bytes are read
 *   only while no decoded frame waits, as in v1), so for one stream the host
 *   holds at most the frames of one chunk and the WebView receives exactly the
 *   one frame it asked for. At most one read per stream is outstanding: a read
 *   while another read of that stream has not been answered is refused with
 *   `read-pending`. That is a protocol invariant, not a queue size.
 * - `nano_cloud_close_stream_v2` drops the reader without a server request: the
 *   server turn continues and only an explicit `nano_cloud_turn_events_v2`
 *   resumes it from the cursor. An outstanding read then answers the `closed`
 *   end frame.
 * - Every other command (`context`, `conversations`, `history`, `turns`,
 *   `stop`, `approval`) is unchanged: the WebView keeps calling its v1 command
 *   and decoding its v1 answer. The server routes and their wire are
 *   unchanged. The v1 stream commands and `piui://nano-cloud-v1` stay for
 *   compatibility; a stream opened by a v1 command is never readable through
 *   v2 and the reverse.
 *
 * Reader lifetime (host)
 * - A reader is registered before its `streaming` answer and leaves the host
 *   exactly once: with its end frame (the answer of a read), by close, when a
 *   read's answer could not be handed over (the read was cancelled), or
 *   unasked when its custody ended while no read was outstanding (ADR-084
 *   the account generation, the selected workspace, its `cloud`
 *   entitlement or the cloud location changed, also when it changed back, or
 *   the account is not signed in) or when the main window's document that
 *   opened it is replaced (a reload or navigation). A reader that leaves cuts
 *   its upstream request and keeps no record: a later read answers `not-open`,
 *   or `stale-fence` when its fence is not admitted any more.
 * - While a read is outstanding, every custody change wakes it: it answers the
 *   `revoked` end before anything it already read.
 * - An end without the turn's outcome (`ended`: the server closed the stream;
 *   `interrupted`: the transport failed) is answered only after the host
 *   checked the account once through its own authorized boundary (the `me`
 *   read of `docs/NANO_DESKTOP_API.md` with the account's one 401 retry). When
 *   that check ended the account's custody (a revoked device, a refused
 *   credential) the end is `revoked` and the account status the WebView
 *   observes is no longer signed in, so its cloud owner retires. When the
 *   check could not reach the server the end stays `interrupted` (or `ended`)
 *   and nothing else changes: an offline account keeps its drafts and its
 *   location. Nothing a stream carries takes part in that decision, so no
 *   runtime message can end or keep a custody. The host never resends,
 *   retries or reconnects by itself.
 *
 * Fences, safe mode and refusals are those of v1: every command carries a
 * {@link HostFenceV1}; the host refuses one that is not admitted (`stale-fence`)
 * before any request, refuses everything in safe mode (`safe-mode`), refuses a
 * request outside its rules (`invalid`), and repeats the admitted fence in
 * every answer. The WebView applies an answer only under `accepts` of
 * `apps/desktop/src/shared/location/workLocation.ts`.
 *
 * Fixtures: `fixtures/unified-shell/nano-cloud-streams-v2.json` (synthetic),
 * consumed by `crates/piui-nano/src/cloud/tests/readers.rs` and
 * `apps/desktop/src/host-api/nanoCloudStreamWire.test.ts`.
 */
import type {
  NanoCloudCloseStreamRequestV1,
  NanoCloudErrorCodeV1,
  NanoCloudSendAnswerV1,
  NanoCloudSendRequestV1,
  NanoCloudStreamFrameV1,
  NanoCloudTurnEventsAnswerV1,
  NanoCloudTurnEventsRequestV1,
} from './nano-cloud-v1';
import type { HostFenceV1 } from './work-location-v1';

export type {
  NanoCloudCloseStreamRequestV1,
  NanoCloudSendRequestV1,
  NanoCloudStreamFrameV1,
  NanoCloudTurnEventsRequestV1,
} from './nano-cloud-v1';

export const NANO_CLOUD_STREAM_PROTOCOL = 2 as const;

/** The v2 stream commands. The other commands of the family stay `NANO_CLOUD_COMMANDS_V1`. */
export const NANO_CLOUD_COMMANDS_V2 = {
  send: 'nano_cloud_send_v2',
  turnEvents: 'nano_cloud_turn_events_v2',
  readStream: 'nano_cloud_read_stream_v2',
  closeStream: 'nano_cloud_close_stream_v2',
} as const;
export type NanoCloudCommandV2 = (typeof NANO_CLOUD_COMMANDS_V2)[keyof typeof NANO_CLOUD_COMMANDS_V2];

// ---------------------------------------------------------------------------
// Requests (WebView -> host): the v1 shapes, plus the read
// ---------------------------------------------------------------------------

/** `nano_cloud_send_v2`: exactly {@link NanoCloudSendRequestV1}. */
export type NanoCloudSendRequestV2 = NanoCloudSendRequestV1;

/** `nano_cloud_turn_events_v2`: exactly {@link NanoCloudTurnEventsRequestV1}. */
export type NanoCloudTurnEventsRequestV2 = NanoCloudTurnEventsRequestV1;

/** `nano_cloud_close_stream_v2`: exactly {@link NanoCloudCloseStreamRequestV1}. */
export type NanoCloudCloseStreamRequestV2 = NanoCloudCloseStreamRequestV1;

/** `nano_cloud_read_stream_v2`: the next frame of a stream this fence opened. */
export interface NanoCloudReadStreamRequestV2 {
  readonly fence: HostFenceV1;
  /** The `streamId` of a `streaming` answer of a v2 command; not blank. */
  readonly streamId: string;
}

// ---------------------------------------------------------------------------
// Answers (host -> WebView); failures reject with `{ code }`
// ---------------------------------------------------------------------------

/** Replaces `protocol: 1` of a v1 answer with `protocol: 2`. */
type V2<T> = T extends { readonly protocol: 1 } ? Omit<T, 'protocol'> & { readonly protocol: 2 } : never;

/**
 * `nano_cloud_send_v2`: the outcomes of {@link NanoCloudSendAnswerV1} with
 * `protocol: 2`. `streaming` names a reader; its frames are read with
 * `nano_cloud_read_stream_v2` and nothing arrives otherwise.
 */
export type NanoCloudSendAnswerV2 = V2<NanoCloudSendAnswerV1>;

/** `nano_cloud_turn_events_v2`: the outcomes of {@link NanoCloudTurnEventsAnswerV1} with `protocol: 2`. */
export type NanoCloudTurnEventsAnswerV2 = V2<NanoCloudTurnEventsAnswerV1>;

/**
 * `nano_cloud_read_stream_v2`.
 * - `frame`: the next frame of the stream. After an `end` frame the stream is
 *   gone: a further read answers `not-open`.
 * - `not-open`: no reader of this id was opened under this fence, or it left
 *   (its end was answered, it was closed, its custody ended while nobody read,
 *   its document was replaced, or the answer of a cancelled read could not be
 *   handed over). The turn may still run: the history and
 *   `nano_cloud_turns_v1` say, and an explicit `nano_cloud_turn_events_v2`
 *   follows it again from the cursor.
 */
export type NanoCloudReadStreamAnswerV2 = { readonly protocol: 2; readonly fence: HostFenceV1; readonly streamId: string } & (
  | { readonly outcome: 'frame'; readonly turnId: string; readonly frame: NanoCloudStreamFrameV1 }
  | { readonly outcome: 'not-open' }
);

/** `nano_cloud_close_stream_v2`. `closed` is false when no such reader was open under this fence. */
export interface NanoCloudCloseStreamAnswerV2 {
  readonly protocol: 2;
  readonly fence: HostFenceV1;
  readonly closed: boolean;
}

/**
 * The `{ code }` of a refused v2 command: the v1 codes, plus
 * - `read-pending`: `nano_cloud_read_stream_v2` while another read of the
 *   same stream has not been answered. Nothing was read; the outstanding read
 *   still answers.
 */
export type NanoCloudErrorCodeV2 = NanoCloudErrorCodeV1 | 'read-pending';

export interface NanoCloudErrorV2 {
  readonly code: NanoCloudErrorCodeV2;
}
