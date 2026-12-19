/**
 * The WebView side of the Nano cloud conversations family (ADR-084,
 * contracts/nano-cloud-v1.ts): strict decoders of what the host answers and
 * emits, the requests the host accepts, the fence check of every answer and
 * stream event, and the cursor rule.
 *
 * Proposed: no host command or event of this family exists yet. Nothing here
 * invokes a command or listens to an event; it is pure (no Svelte state,
 * transport, timers, storage or network).
 *
 * The decoders are strict on purpose. The host emits exactly the fields the
 * contract names (crates/piui-nano/src/cloud), so an unknown or missing
 * field, family, frame type, journal name, message type, end reason, problem
 * or outcome refuses the whole value (`undefined`): nothing of it is shown,
 * stored or acted on. That is not the forward-compatible parsing of server
 * metadata, which the host does. Values the runtime defines (a message
 * `role`, `finishReason`, approval `kind` and `outcome`, step `tool`, session
 * `source` and `endReason`, attachment `type`) stay open strings: an unknown
 * one gets the generic presentation.
 *
 * Fences have one implementation: `hostPart`, `accepts` and
 * `parseCloudLocationContext` of `shared/location/workLocation.ts`.
 */
import {
  NANO_CLOUD_HISTORY_PAGE_MAX,
  NANO_CLOUD_PROTOCOL,
  isNanoCloudBlank,
  isNanoCloudClientMessageId,
  isNanoCloudProfileId,
  isNanoCloudSessionId,
  isNanoCloudTurnId,
  nanoCloudCursorVerdict,
  type NanoCloudApprovalChoiceV1,
  type NanoCloudApprovalRequestV1,
  type NanoCloudApprovalV1,
  type NanoCloudAttachmentV1,
  type NanoCloudCloseStreamAnswerV1,
  type NanoCloudCloseStreamRequestV1,
  type NanoCloudContextAnswerV1,
  type NanoCloudConversationV1,
  type NanoCloudConversationsAnswerV1,
  type NanoCloudCursorVerdictV1,
  type NanoCloudDocumentV1,
  type NanoCloudErrorCodeV1,
  type NanoCloudErrorV1,
  type NanoCloudFencedRequestV1,
  type NanoCloudHistoryAnswerV1,
  type NanoCloudHistoryMessageV1,
  type NanoCloudHistoryPageV1,
  type NanoCloudHistoryRequestV1,
  type NanoCloudJournalEventV1,
  type NanoCloudMessageV1,
  type NanoCloudProtocolProblemV1,
  type NanoCloudSendAnswerV1,
  type NanoCloudSendRequestV1,
  type NanoCloudStepV1,
  type NanoCloudStopRequestV1,
  type NanoCloudStreamEndV1,
  type NanoCloudStreamEventV1,
  type NanoCloudStreamFrameV1,
  type NanoCloudToolStepV1,
  type NanoCloudTurnAnswerV1,
  type NanoCloudTurnEventsAnswerV1,
  type NanoCloudTurnEventsRequestV1,
  type NanoCloudTurnStateV1,
  type NanoCloudTurnsAnswerV1,
} from '../../../../contracts/nano-cloud-v1';
import { NANO_MODE_IDS, type NanoModeIdV1 } from '../../../../contracts/nano-server-v1';
import { NANO_CLOUD_CONTEXT_PROTOCOL_V3, type HostFenceV1, type RequestFenceV1 } from '../../../../contracts/work-location-v1';
import { accepts, hostPart, parseCloudLocationContext } from '../shared/location/workLocation';

export type * from '../../../../contracts/nano-cloud-v1';
export {
  NANO_CLOUD_COMMANDS_V1,
  NANO_CLOUD_EVENT_V1,
  NANO_CLOUD_HISTORY_PAGE_MAX,
  NANO_CLOUD_PROTOCOL,
  nanoCloudCursorVerdict,
} from '../../../../contracts/nano-cloud-v1';

// ---- closed sets (each fails to compile when the contract changes) ---------

const ERROR_CODES = {
  invalid: true,
  'safe-mode': true,
  'stale-fence': true,
  'sign-in-required': true,
  'device-revoked': true,
  'client-too-old': true,
  'scope-missing': true,
  'feature-unavailable': true,
  'mode-locked': true,
  'workspace-not-found': true,
  'profile-unavailable': true,
  'not-found': true,
  'turn-not-found': true,
  'turn-not-running': true,
  'approval-not-pending': true,
  'credits-exhausted': true,
  'rate-limited': true,
  offline: true,
  'upstream-unavailable': true,
  'unsupported-server': true,
} as const satisfies Record<NanoCloudErrorCodeV1, true>;

const PROBLEMS = {
  'missing-turn': true,
  'turn-mismatch': true,
  unnumbered: true,
  'bad-sequence': true,
  gap: true,
  'invalid-frame': true,
  'frame-too-large': true,
  'invalid-utf8': true,
} as const satisfies Record<NanoCloudProtocolProblemV1, true>;

/** End reasons without a problem. */
const PLAIN_ENDS = {
  complete: true,
  failed: true,
  ended: true,
  interrupted: true,
  revoked: true,
  closed: true,
} as const satisfies Record<Exclude<NanoCloudStreamEndV1['reason'], 'protocol-error'>, true>;

const TURN_OUTCOMES = { completed: true, error: true, stopped: true } as const satisfies Record<
  NonNullable<NanoCloudTurnStateV1['outcome']>,
  true
>;

const STEP_STATUSES = { running: true, completed: true } as const satisfies Record<NanoCloudStepV1['status'], true>;

const APPROVAL_CHOICES = { once: true, deny: true } as const satisfies Record<NanoCloudApprovalChoiceV1, true>;

const isMember = <T extends string>(set: Readonly<Record<T, true>>, value: unknown): value is T =>
  typeof value === 'string' && Object.hasOwn(set, value);

// ---- strict shapes ---------------------------------------------------------

type Fields = Readonly<Record<string, unknown>>;

export { exact as cloudFields, items as cloudItems };

/** The values of a plain object with exactly `keys` as own data properties, else undefined. */
function exact(value: unknown, keys: readonly string[]): Fields | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  if (Reflect.ownKeys(value).length !== keys.length) return undefined;
  const fields: Record<string, unknown> = {};
  for (const key of keys) {
    const property = Object.getOwnPropertyDescriptor(value, key);
    // Each value is read once: an accessor could answer differently on every read.
    if (property === undefined || !('value' in property)) return undefined;
    fields[key] = property.value;
  }
  return fields;
}

/** The items of a dense plain array, each decoded, else undefined when any is refused. */
function items<T>(value: unknown, decode: (item: unknown) => T | undefined): readonly T[] | undefined {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype
    || Reflect.ownKeys(value).length !== value.length + 1) return undefined;
  const decoded: T[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const property = Object.getOwnPropertyDescriptor(value, index);
    const item = property !== undefined && 'value' in property ? decode(property.value) : undefined;
    if (item === undefined) return undefined;
    decoded.push(item);
  }
  return Object.freeze(decoded);
}

/** The host's strings are Rust strings: they never contain a lone UTF-16 surrogate. */
const LONE_SURROGATE = /\p{Cs}/u;

const isText = (value: unknown): value is string => typeof value === 'string' && !LONE_SURROGATE.test(value);
const isOptionalText = (value: unknown): value is string | null => value === null || isText(value);
/** An identifier the host reports: not blank. */
const isId = (value: unknown): value is string => isText(value) && !isNanoCloudBlank(value);
/** The host reports a blank session id as `null`. */
const isSession = (value: unknown): value is string | null => value === null || isId(value);
const isInteger = (value: unknown): value is number => Number.isSafeInteger(value);
const isCount = (value: unknown): value is number => isInteger(value) && value >= 0;
const isSeq = (value: unknown): value is number => isInteger(value) && value >= 1;
const isTurnId = (value: unknown): value is string => typeof value === 'string' && isNanoCloudTurnId(value);

/** A cloud host fence: canonical cloud key, account generation and custody stamp. */
function decodeFence(value: unknown): HostFenceV1 | undefined {
  const fields = exact(value, ['location', 'accountGeneration', 'custodyStamp']);
  if (fields === undefined || fields.accountGeneration === null) return undefined;
  try {
    return hostPart(fields as unknown as HostFenceV1);
  } catch {
    return undefined;
  }
}

// ---- server records ----------------------------------------------------------

function decodeConversation(value: unknown): NanoCloudConversationV1 | undefined {
  const f = exact(value, [
    'id', 'title', 'preview', 'source', 'messageCount', 'startedAtUtc', 'lastActiveAtUtc', 'endedAtUtc',
    'endReason', 'pinned', 'agentId', 'parentSessionId', 'groupChatId',
  ]);
  if (f === undefined) return undefined;
  const { id, title, preview, source, messageCount, startedAtUtc, lastActiveAtUtc, endedAtUtc, endReason, pinned, agentId,
    parentSessionId, groupChatId } = f;
  return isId(id) && isOptionalText(title) && isOptionalText(preview) && isOptionalText(source) && isCount(messageCount)
    && isOptionalText(startedAtUtc) && isOptionalText(lastActiveAtUtc) && isOptionalText(endedAtUtc)
    && isOptionalText(endReason) && typeof pinned === 'boolean' && isInteger(agentId) && isSession(parentSessionId)
    && (groupChatId === null || isInteger(groupChatId))
    ? Object.freeze({ id, title, preview, source, messageCount, startedAtUtc, lastActiveAtUtc, endedAtUtc, endReason, pinned,
      agentId, parentSessionId, groupChatId })
    : undefined;
}

function decodeAttachment(value: unknown): NanoCloudAttachmentV1 | undefined {
  const f = exact(value, ['type', 'name', 'mimeType', 'caption']);
  if (f === undefined) return undefined;
  const { type, name, mimeType, caption } = f;
  return isText(type) && isOptionalText(name) && isOptionalText(mimeType) && isOptionalText(caption)
    ? Object.freeze({ type, name, mimeType, caption })
    : undefined;
}

function decodeToolStep(value: unknown): NanoCloudToolStepV1 | undefined {
  const f = exact(value, ['id', 'name', 'label', 'result', 'failed']);
  if (f === undefined) return undefined;
  const { id, name, label, result, failed } = f;
  return isText(id) && isText(name) && isOptionalText(label) && isOptionalText(result) && typeof failed === 'boolean'
    ? Object.freeze({ id, name, label, result, failed })
    : undefined;
}

function decodeHistoryMessage(value: unknown): NanoCloudHistoryMessageV1 | undefined {
  const f = exact(value, [
    'id', 'role', 'content', 'reasoning', 'timestampUtc', 'finishReason', 'toolName', 'toolSteps', 'attachments',
  ]);
  if (f === undefined) return undefined;
  const { id, role, content, reasoning, timestampUtc, finishReason, toolName } = f;
  const toolSteps = items(f.toolSteps, decodeToolStep);
  const attachments = items(f.attachments, decodeAttachment);
  return (id === null || isInteger(id)) && isText(role) && isText(content) && isOptionalText(reasoning)
    && isOptionalText(timestampUtc) && isOptionalText(finishReason) && isOptionalText(toolName)
    && toolSteps !== undefined && attachments !== undefined
    ? Object.freeze({ id, role, content, reasoning, timestampUtc, finishReason, toolName, toolSteps, attachments })
    : undefined;
}

function decodeHistoryPage(value: unknown): NanoCloudHistoryPageV1 | undefined {
  const f = exact(value, ['sessionId', 'messages', 'offset', 'hasOlder']);
  if (f === undefined) return undefined;
  const { sessionId, offset, hasOlder } = f;
  const messages = items(f.messages, decodeHistoryMessage);
  return isId(sessionId) && messages !== undefined && isCount(offset) && typeof hasOlder === 'boolean'
    ? Object.freeze({ sessionId, messages, offset, hasOlder })
    : undefined;
}

function decodeTurnState(value: unknown): NanoCloudTurnStateV1 | undefined {
  const f = exact(value, ['turnId', 'sessionId', 'startedAtUtc', 'completedAtUtc', 'outcome']);
  if (f === undefined) return undefined;
  const { turnId, sessionId, startedAtUtc, completedAtUtc, outcome } = f;
  return isTurnId(turnId) && isSession(sessionId) && isText(startedAtUtc) && isOptionalText(completedAtUtc)
    && (outcome === null || isMember(TURN_OUTCOMES, outcome))
    ? Object.freeze({ turnId, sessionId, startedAtUtc, completedAtUtc, outcome })
    : undefined;
}

// ---- turn journal --------------------------------------------------------------

function decodeStep(value: unknown): NanoCloudStepV1 | undefined {
  const f = exact(value, ['id', 'tool', 'label', 'emoji', 'status']);
  if (f === undefined) return undefined;
  const { id, tool, label, emoji, status } = f;
  return isOptionalText(id) && isText(tool) && isOptionalText(label) && isOptionalText(emoji) && isMember(STEP_STATUSES, status)
    ? Object.freeze({ id, tool, label, emoji, status })
    : undefined;
}

function decodeApproval(value: unknown): NanoCloudApprovalV1 | undefined {
  const f = exact(value, ['requestId', 'kind', 'command', 'description', 'timeoutSeconds', 'expiresAtUtc', 'outcome']);
  if (f === undefined) return undefined;
  const { requestId, kind, command, description, timeoutSeconds, expiresAtUtc, outcome } = f;
  return isId(requestId) && isText(kind) && isOptionalText(command) && isOptionalText(description)
    && (timeoutSeconds === null || isInteger(timeoutSeconds)) && isOptionalText(expiresAtUtc) && isOptionalText(outcome)
    ? Object.freeze({ requestId, kind, command, description, timeoutSeconds, expiresAtUtc, outcome })
    : undefined;
}

function decodeDocument(value: unknown): NanoCloudDocumentV1 | undefined {
  const f = exact(value, ['key', 'name', 'revision']);
  if (f === undefined) return undefined;
  const { key, name, revision } = f;
  return isId(key) && isText(name) && isOptionalText(revision) ? Object.freeze({ key, name, revision }) : undefined;
}

/** The message types without a payload of their own. */
const BARE_MESSAGES = { error: true, break: true, progress: true, stopped: true, unknown: true } as const;

function decodeMessage(value: unknown): NanoCloudMessageV1 | undefined {
  const type = typeof value === 'object' && value !== null ? Object.getOwnPropertyDescriptor(value, 'type')?.value : undefined;
  if (isMember(BARE_MESSAGES, type)) {
    const f = exact(value, ['type', 'sessionId']);
    return f !== undefined && f.type === type && isSession(f.sessionId)
      ? Object.freeze({ type, sessionId: f.sessionId })
      : undefined;
  }
  switch (type) {
    case 'text':
    case 'steer': {
      const f = exact(value, ['type', 'sessionId', 'text']);
      return f !== undefined && f.type === type && isSession(f.sessionId) && isOptionalText(f.text)
        ? Object.freeze({ type, sessionId: f.sessionId, text: f.text })
        : undefined;
    }
    case 'final': {
      const f = exact(value, ['type', 'sessionId', 'text', 'answerText', 'attachments']);
      if (f === undefined || f.type !== type) return undefined;
      const attachments = items(f.attachments, decodeAttachment);
      const { sessionId, text, answerText } = f;
      return isSession(sessionId) && isOptionalText(text) && isOptionalText(answerText) && attachments !== undefined
        ? Object.freeze({ type, sessionId, text, answerText, attachments })
        : undefined;
    }
    case 'step': {
      const f = exact(value, ['type', 'sessionId', 'step']);
      const step = f === undefined ? undefined : decodeStep(f.step);
      return f !== undefined && f.type === type && isSession(f.sessionId) && step !== undefined
        ? Object.freeze({ type, sessionId: f.sessionId, step })
        : undefined;
    }
    case 'approval': {
      const f = exact(value, ['type', 'sessionId', 'approval']);
      const approval = f === undefined ? undefined : decodeApproval(f.approval);
      return f !== undefined && f.type === type && isSession(f.sessionId) && approval !== undefined
        ? Object.freeze({ type, sessionId: f.sessionId, approval })
        : undefined;
    }
    case 'document': {
      const f = exact(value, ['type', 'sessionId', 'document']);
      const document = f === undefined ? undefined : decodeDocument(f.document);
      return f !== undefined && f.type === type && isSession(f.sessionId) && document !== undefined
        ? Object.freeze({ type, sessionId: f.sessionId, document })
        : undefined;
    }
    default:
      return undefined;
  }
}

function decodeJournalEvent(value: unknown): NanoCloudJournalEventV1 | undefined {
  const named = exact(value, ['seq', 'name']);
  if (named !== undefined) {
    const { seq, name } = named;
    return isSeq(seq) && (name === 'complete' || name === 'unknown') ? Object.freeze({ seq, name }) : undefined;
  }
  const f = exact(value, ['seq', 'name', 'message']);
  if (f === undefined || f.name !== 'message' || !isSeq(f.seq)) return undefined;
  const message = decodeMessage(f.message);
  return message === undefined ? undefined : Object.freeze({ seq: f.seq, name: 'message', message });
}

function decodeEnd(value: unknown): NanoCloudStreamEndV1 | undefined {
  const plain = exact(value, ['reason']);
  if (plain !== undefined) return isMember(PLAIN_ENDS, plain.reason) ? Object.freeze({ reason: plain.reason }) : undefined;
  const f = exact(value, ['reason', 'problem']);
  return f !== undefined && f.reason === 'protocol-error' && isMember(PROBLEMS, f.problem)
    ? Object.freeze({ reason: 'protocol-error', problem: f.problem })
    : undefined;
}

function decodeFrame(value: unknown): NanoCloudStreamFrameV1 | undefined {
  const event = exact(value, ['type', 'event']);
  if (event !== undefined) {
    const decoded = event.type === 'event' ? decodeJournalEvent(event.event) : undefined;
    return decoded === undefined ? undefined : Object.freeze({ type: 'event', event: decoded });
  }
  const end = exact(value, ['type', 'end', 'cursor']);
  if (end === undefined || end.type !== 'end' || !isCount(end.cursor)) return undefined;
  const decoded = decodeEnd(end.end);
  return decoded === undefined ? undefined : Object.freeze({ type: 'end', end: decoded, cursor: end.cursor });
}

/** The payload of {@link NANO_CLOUD_EVENT_V1}, or undefined. Its fence is checked by {@link acceptNanoCloudFence}. */
export function decodeNanoCloudStreamEvent(value: unknown): NanoCloudStreamEventV1 | undefined {
  const f = exact(value, ['protocol', 'fence', 'streamId', 'turnId', 'frame']);
  if (f === undefined || f.protocol !== NANO_CLOUD_PROTOCOL) return undefined;
  const fence = decodeFence(f.fence);
  const frame = decodeFrame(f.frame);
  const { streamId, turnId } = f;
  return fence !== undefined && isId(streamId) && isTurnId(turnId) && frame !== undefined
    ? Object.freeze({ protocol: NANO_CLOUD_PROTOCOL, fence, streamId, turnId, frame })
    : undefined;
}

// ---- answers -------------------------------------------------------------------

/** What each command answers. */
export interface NanoCloudAnswersV1 {
  readonly context: NanoCloudContextAnswerV1;
  readonly conversations: NanoCloudConversationsAnswerV1;
  readonly history: NanoCloudHistoryAnswerV1;
  readonly send: NanoCloudSendAnswerV1;
  readonly turnEvents: NanoCloudTurnEventsAnswerV1;
  readonly turns: NanoCloudTurnsAnswerV1;
  readonly stop: NanoCloudTurnAnswerV1;
  readonly approval: NanoCloudTurnAnswerV1;
  readonly closeStream: NanoCloudCloseStreamAnswerV1;
}

export type NanoCloudAnswerCommandV1 = keyof NanoCloudAnswersV1;

/** `{ protocol, fence, ...rest }` with exactly the `rest` keys, the fence decoded. */
function fenced(value: unknown, rest: readonly string[]): { readonly fence: HostFenceV1; readonly fields: Fields } | undefined {
  const fields = exact(value, ['protocol', 'fence', ...rest]);
  if (fields === undefined || fields.protocol !== NANO_CLOUD_PROTOCOL) return undefined;
  const fence = decodeFence(fields.fence);
  return fence === undefined ? undefined : { fence, fields };
}

const answer = <T>(fence: HostFenceV1, rest: T) => Object.freeze({ protocol: NANO_CLOUD_PROTOCOL, fence, ...rest });

function decodeStreaming(value: unknown): { readonly fence: HostFenceV1; readonly streamId: string; readonly turnId: string; readonly sessionId: string | null } | undefined {
  const decoded = fenced(value, ['outcome', 'streamId', 'turnId', 'sessionId']);
  if (decoded === undefined || decoded.fields.outcome !== 'streaming') return undefined;
  const { streamId, turnId, sessionId } = decoded.fields;
  return isId(streamId) && isTurnId(turnId) && isSession(sessionId)
    ? { fence: decoded.fence, streamId, turnId, sessionId }
    : undefined;
}

/** An outcome without fields of its own. */
function decodeBareOutcome<O extends string>(value: unknown, outcomes: readonly O[]): { readonly fence: HostFenceV1; readonly outcome: O } | undefined {
  const decoded = fenced(value, ['outcome']);
  const outcome = decoded?.fields.outcome;
  return decoded !== undefined && outcomes.includes(outcome as O) ? { fence: decoded.fence, outcome: outcome as O } : undefined;
}

const DECODERS: { readonly [C in NanoCloudAnswerCommandV1]: (value: unknown) => NanoCloudAnswersV1[C] | undefined } = {
  context(value) {
    // Context protocol 3 only: a host answering another protocol (1 before
    // custody stamps) never yields a fence.
    const f = exact(value, ['protocol', 'context']);
    if (f === undefined || f.protocol !== NANO_CLOUD_CONTEXT_PROTOCOL_V3) return undefined;
    if (f.context === null) return Object.freeze({ protocol: NANO_CLOUD_CONTEXT_PROTOCOL_V3, context: null });
    const context = parseCloudLocationContext(f.context);
    return context !== undefined && isNanoCloudProfileId(context.location.profileId)
      ? Object.freeze({ protocol: NANO_CLOUD_CONTEXT_PROTOCOL_V3, context })
      : undefined;
  },
  conversations(value) {
    const decoded = fenced(value, ['conversations']);
    const conversations = decoded === undefined ? undefined : items(decoded.fields.conversations, decodeConversation);
    return decoded !== undefined && conversations !== undefined ? answer(decoded.fence, { conversations }) : undefined;
  },
  history(value) {
    const decoded = fenced(value, ['page']);
    const page = decoded === undefined ? undefined : decodeHistoryPage(decoded.fields.page);
    return decoded !== undefined && page !== undefined ? answer(decoded.fence, { page }) : undefined;
  },
  send(value) {
    const streaming = decodeStreaming(value);
    if (streaming !== undefined) {
      const { fence, streamId, turnId, sessionId } = streaming;
      return answer(fence, { outcome: 'streaming' as const, streamId, turnId, sessionId });
    }
    const answered = fenced(value, ['outcome', 'sessionId']);
    if (answered !== undefined) {
      const { outcome, sessionId } = answered.fields;
      return outcome === 'answered' && isSession(sessionId)
        ? answer(answered.fence, { outcome: 'answered' as const, sessionId })
        : undefined;
    }
    const bare = decodeBareOutcome(value, ['busy', 'interrupted'] as const);
    return bare === undefined ? undefined : answer(bare.fence, { outcome: bare.outcome });
  },
  turnEvents(value) {
    const streaming = decodeStreaming(value);
    if (streaming !== undefined) {
      const { fence, streamId, turnId, sessionId } = streaming;
      return answer(fence, { outcome: 'streaming' as const, streamId, turnId, sessionId });
    }
    const bare = decodeBareOutcome(value, ['turn-lost', 'interrupted'] as const);
    return bare === undefined ? undefined : answer(bare.fence, { outcome: bare.outcome });
  },
  turns(value) {
    const decoded = fenced(value, ['turns']);
    const turns = decoded === undefined ? undefined : items(decoded.fields.turns, decodeTurnState);
    return decoded !== undefined && turns !== undefined ? answer(decoded.fence, { turns }) : undefined;
  },
  stop: decodeTurnAnswer,
  approval: decodeTurnAnswer,
  closeStream(value) {
    const decoded = fenced(value, ['closed']);
    return decoded !== undefined && typeof decoded.fields.closed === 'boolean'
      ? answer(decoded.fence, { closed: decoded.fields.closed })
      : undefined;
  },
};

function decodeTurnAnswer(value: unknown): NanoCloudTurnAnswerV1 | undefined {
  const decoded = fenced(value, ['turn']);
  const turn = decoded === undefined ? undefined : decodeTurnState(decoded.fields.turn);
  return decoded !== undefined && turn !== undefined ? answer(decoded.fence, { turn }) : undefined;
}

/** The answer of `command`, or undefined. Its fence is checked by {@link acceptNanoCloudFence}. */
export function decodeNanoCloudAnswer<C extends NanoCloudAnswerCommandV1>(command: C, value: unknown): NanoCloudAnswersV1[C] | undefined {
  return DECODERS[command](value);
}

/** The `{ code }` of a refused command, or undefined for anything else. */
export function decodeNanoCloudError(value: unknown): NanoCloudErrorV1 | undefined {
  const f = exact(value, ['code']);
  return f !== undefined && isMember(ERROR_CODES, f.code) ? Object.freeze({ code: f.code }) : undefined;
}

/**
 * Whether an answer or stream event may be applied: `accepts` of
 * workLocation.ts with the fence it repeats (`echoed`). `issued` is the fence
 * the request was sent under, `current` the presentation owner's fence now.
 */
export function acceptNanoCloudFence(current: RequestFenceV1 | undefined, issued: RequestFenceV1, echoed: unknown): boolean {
  return accepts(current, issued, echoed);
}

// ---- the cursor ------------------------------------------------------------------

/** One step of the cursor rule: the verdict and the cursor after it. */
export function stepNanoCloudCursor(cursor: number, seq: number): { readonly verdict: NanoCloudCursorVerdictV1; readonly cursor: number } {
  if (!isCount(cursor) || !isSeq(seq)) throw new TypeError('A cursor is a non-negative and a seq a positive safe integer.');
  const verdict = nanoCloudCursorVerdict(cursor, seq);
  return Object.freeze({ verdict, cursor: verdict === 'accept' ? seq : cursor });
}

// ---- requests ----------------------------------------------------------------------

/**
 * A new `clientMessageId`: created once per user send and kept with that send
 * for every explicit retry. It is never derived from the message text.
 */
export function createNanoCloudClientMessageId(randomUUID: () => string = () => globalThis.crypto.randomUUID()): string {
  const id = randomUUID();
  if (!isNanoCloudClientMessageId(id)) throw new TypeError('A client message id is 1-64 ASCII letters, digits, - or _.');
  return id;
}

function invalid(rule: string): never {
  throw new TypeError(rule);
}

/** The host part of a request fence: the owner generation never leaves the WebView. */
const fenceOf = (fence: RequestFenceV1): HostFenceV1 => {
  const host = hostPart(fence);
  return host.accountGeneration === null ? invalid('A cloud request needs a cloud fence.') : host;
};

const checkTurn = (turnId: string): string => (isNanoCloudTurnId(turnId) ? turnId : invalid('A turn id is 32 lowercase hex digits.'));

/** `nano_cloud_conversations_v1` and `nano_cloud_turns_v1`. */
export function nanoCloudFencedRequest(fence: RequestFenceV1): NanoCloudFencedRequestV1 {
  return Object.freeze({ fence: fenceOf(fence) });
}

export function nanoCloudHistoryRequest(
  fence: RequestFenceV1,
  sessionId: string,
  page: { readonly offset?: number; readonly limit?: number } = {},
): NanoCloudHistoryRequestV1 {
  if (!isNanoCloudSessionId(sessionId)) invalid('The session id is not one the host sends.');
  const { offset, limit } = page;
  if (offset !== undefined && !(isCount(offset) && offset <= 2_147_483_647)) invalid('A history offset is 0..2147483647.');
  if (limit !== undefined && !(isInteger(limit) && limit >= 1 && limit <= NANO_CLOUD_HISTORY_PAGE_MAX)) {
    invalid(`A history limit is 1..${NANO_CLOUD_HISTORY_PAGE_MAX}.`);
  }
  return Object.freeze({
    fence: fenceOf(fence),
    sessionId,
    ...(offset === undefined ? {} : { offset }),
    ...(limit === undefined ? {} : { limit }),
  });
}

/**
 * `sessionId` and `model` are required members whose value may be `null`: the
 * request always has both (the host refuses a send without either, before any
 * request), and a missing one is refused here rather than sent.
 */
export function nanoCloudSendRequest(
  fence: RequestFenceV1,
  send: { readonly clientMessageId: string; readonly sessionId: string | null; readonly message: string; readonly model: NanoModeIdV1 | null },
): NanoCloudSendRequestV1 {
  const { clientMessageId, sessionId, message, model } = send;
  if (!isNanoCloudClientMessageId(clientMessageId)) invalid('A client message id is 1-64 ASCII letters, digits, - or _.');
  if (sessionId !== null && !(typeof sessionId === 'string' && isNanoCloudSessionId(sessionId))) {
    invalid('The session id is null or one the host sends.');
  }
  if (isNanoCloudBlank(message)) invalid('A message is not blank.');
  if (model !== null && !NANO_MODE_IDS.includes(model)) invalid('The model is not a Nano mode.');
  return Object.freeze({ fence: fenceOf(fence), clientMessageId, sessionId, message, model });
}

export function nanoCloudTurnEventsRequest(fence: RequestFenceV1, turnId: string, after: number): NanoCloudTurnEventsRequestV1 {
  if (!isCount(after)) invalid('A cursor is a non-negative safe integer.');
  return Object.freeze({ fence: fenceOf(fence), turnId: checkTurn(turnId), after });
}

export function nanoCloudStopRequest(fence: RequestFenceV1, turnId: string): NanoCloudStopRequestV1 {
  return Object.freeze({ fence: fenceOf(fence), turnId: checkTurn(turnId) });
}

/** The user's explicit decision; there is no default choice. */
export function nanoCloudApprovalRequest(
  fence: RequestFenceV1,
  turnId: string,
  requestId: string,
  choice: NanoCloudApprovalChoiceV1,
): NanoCloudApprovalRequestV1 {
  if (isNanoCloudBlank(requestId)) invalid('An approval request id is not blank.');
  if (!isMember(APPROVAL_CHOICES, choice)) invalid('An approval choice is once or deny.');
  return Object.freeze({ fence: fenceOf(fence), turnId: checkTurn(turnId), requestId, choice });
}

export function nanoCloudCloseStreamRequest(fence: RequestFenceV1, streamId: string): NanoCloudCloseStreamRequestV1 {
  if (!isId(streamId)) invalid('A stream id is the one the host issued.');
  return Object.freeze({ fence: fenceOf(fence), streamId });
}
