import { trimLikeHost } from '../shared/cloud-conversations/cloudText';
/**
 * The WebView side of the Nano cloud rich family (ADR-084, contracts/nano-cloud-rich-v1.ts): strict decoders of what the host
 * answers and the requests the host accepts.
 *
 * It is pure (no Svelte state, transport, timers, storage or network).
 *
 * The decoders are strict like those of `nanoCloudWire.ts`: an unknown or
 * missing field, outcome, route or state refuses the whole answer
 * (`undefined`). The records the v1 family already decodes (a history page,
 * a turn state, a send outcome) go through the v1 decoders, so each record
 * has one decoder. Values the runtime defines (a linked conversation's
 * `state` and `initiation`, an attachment `source`) stay open strings.
 *
 * Fences have one implementation: `hostPart` of
 * `shared/location/workLocation.ts`, as in `nanoCloudWire.ts`.
 */
import {
  NANO_CLOUD_RICH_PROTOCOL,
  isNanoCloudHandle,
  type NanoCloudAttachmentPolicyV1,
  type NanoCloudBranchAnswerV1,
  type NanoCloudBranchRequestV1,
  type NanoCloudBranchV1,
  type NanoCloudCancelUploadAnswerV1,
  type NanoCloudDecideLinkedAnswerV1,
  type NanoCloudDecideLinkedRequestV1,
  type NanoCloudDeleteAnswerV1,
  type NanoCloudDeleteRequestV1,
  type NanoCloudFileRefV1,
  type NanoCloudLinkedAnswerV1,
  type NanoCloudLinkedDecisionV1,
  type NanoCloudLinkedV1,
  type NanoCloudLocalFileV1,
  type NanoCloudPickFilesAnswerV1,
  type NanoCloudReleaseFilesAnswerV1,
  type NanoCloudReleaseFilesRequestV1,
  type NanoCloudRichErrorCodeV1,
  type NanoCloudRichErrorV1,
  type NanoCloudRichFencedRequestV1,
  type NanoCloudRichHistoryAnswerV1,
  type NanoCloudRichHistoryRequestV1,
  type NanoCloudRichPolicyAnswerV1,
  type NanoCloudRichPolicyV1,
  type NanoCloudSaveFileAnswerV1,
  type NanoCloudSearchAnswerV1,
  type NanoCloudSearchHitV1,
  type NanoCloudSearchRequestV1,
  type NanoCloudSendRichAnswerV1,
  type NanoCloudSendRichRequestV1,
  type NanoCloudSteerAnswerV1,
  type NanoCloudSteerRequestV1,
  type NanoCloudUploadStateV1,
  type NanoCloudUploadStepAnswerV1,
  type NanoCloudUploadStepRequestV1,
} from '../../../../contracts/nano-cloud-rich-v1';
import {
  isNanoCloudBlank,
  isNanoCloudClientMessageId,
  isNanoCloudSessionId,
  isNanoCloudTurnId,
  type NanoCloudErrorCodeV1,
} from '../../../../contracts/nano-cloud-v1';
import { NANO_MODE_IDS, type NanoModeIdV1 } from '../../../../contracts/nano-server-v1';
import type { HostFenceV1, RequestFenceV1 } from '../../../../contracts/work-location-v1';
import { hostPart } from '../shared/location/workLocation';
import { decodeNanoCloudAnswer, decodeNanoCloudError, nanoCloudFencedRequest, nanoCloudHistoryRequest } from './nanoCloudWire';

export type * from '../../../../contracts/nano-cloud-rich-v1';
export {
  NANO_CLOUD_HANDLE,
  NANO_CLOUD_RICH_COMMANDS_V1,
  NANO_CLOUD_RICH_FAMILY,
  NANO_CLOUD_RICH_PROTOCOL,
  isNanoCloudHandle,
} from '../../../../contracts/nano-cloud-rich-v1';

// ---- closed sets (each fails to compile when the contract changes) ---------

/** The codes this contract adds to the v1 codes. */
const RICH_CODES = {
  'turn-busy': true,
  'steer-not-accepted': true,
  'session-rejected': true,
  'attachment-format': true,
  'attachment-count': true,
  'attachment-too-large': true,
  'attachment-empty': true,
  'attachment-pending': true,
  'attachment-changed': true,
  'upload-not-found': true,
  'upload-gone': true,
  'storage-quota': true,
  'file-changed': true,
  'file-unavailable': true,
  'file-not-found': true,
  'handle-unknown': true,
  'step-pending': true,
  'proposal-closed': true,
  'linked-limit': true,
  'linked-disabled': true,
  'linked-not-found': true,
  'linked-rejected': true,
  'dialog-unavailable': true,
} as const satisfies Record<Exclude<NanoCloudRichErrorCodeV1, NanoCloudErrorCodeV1>, true>;

/** Every code of this contract, in contract order. */
export const NANO_CLOUD_RICH_CODES = Object.freeze(Object.keys(RICH_CODES)) as readonly (keyof typeof RICH_CODES)[];

const DECISIONS = { accept: true, dismiss: true, stop: true } as const satisfies Record<NanoCloudLinkedDecisionV1, true>;
const ROUTES = { inline: true, upload: true } as const satisfies Record<NanoCloudLocalFileV1['route'], true>;
const PAUSE_REASONS = { interrupted: true, busy: true } as const satisfies Record<Extract<NanoCloudUploadStateV1, { state: 'paused' }>['reason'], true>;
const DELETE_OUTCOMES = { deleted: true, 'already-gone': true, unconfirmed: true } as const satisfies Record<NanoCloudDeleteAnswerV1['outcome'], true>;
const CANCEL_OUTCOMES = { cancelled: true, unconfirmed: true } as const satisfies Record<NanoCloudCancelUploadAnswerV1['outcome'], true>;

const isMember = <T extends string>(set: Readonly<Record<T, true>>, value: unknown): value is T =>
  typeof value === 'string' && Object.hasOwn(set, value);

// ---- strict shapes ---------------------------------------------------------

type Fields = Readonly<Record<string, unknown>>;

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
const isId = (value: unknown): value is string => isText(value) && !isNanoCloudBlank(value);
const isSession = (value: unknown): value is string => typeof value === 'string' && isNanoCloudSessionId(value);
const isInteger = (value: unknown): value is number => Number.isSafeInteger(value);
const isCount = (value: unknown): value is number => isInteger(value) && value >= 0;
const isPositive = (value: unknown): value is number => isInteger(value) && value >= 1;
const isHandle = (value: unknown): value is string => typeof value === 'string' && isNanoCloudHandle(value);
const isOptionalHandle = (value: unknown): value is string | null => value === null || isHandle(value);
const MAX_INT32 = 2_147_483_647;
/** `.` and lower-case letters or digits, as the policy writes an extension. */
const EXTENSION = /^\.[a-z0-9]+$/;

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

/** `{ protocol, fence, ...rest }` with exactly the `rest` keys, the fence decoded. */
function fenced(value: unknown, rest: readonly string[]): { readonly fence: HostFenceV1; readonly rawFence: unknown; readonly fields: Fields } | undefined {
  const fields = exact(value, ['protocol', 'fence', ...rest]);
  if (fields === undefined || fields.protocol !== NANO_CLOUD_RICH_PROTOCOL) return undefined;
  const fence = decodeFence(fields.fence);
  return fence === undefined ? undefined : { fence, rawFence: fields.fence, fields };
}

const answer = <T extends object>(fence: HostFenceV1, rest: T) => Object.freeze({ protocol: NANO_CLOUD_RICH_PROTOCOL, fence, ...rest });

// ---- records ---------------------------------------------------------------------

function decodeDocumentFormat(value: unknown): { readonly extension: string; readonly mimeType: string } | undefined {
  const f = exact(value, ['extension', 'mimeType']);
  return f !== undefined && typeof f.extension === 'string' && EXTENSION.test(f.extension) && isId(f.mimeType)
    ? Object.freeze({ extension: f.extension, mimeType: f.mimeType })
    : undefined;
}

function decodeAttachmentPolicy(value: unknown): NanoCloudAttachmentPolicyV1 | undefined {
  const f = exact(value, [
    'maxCount', 'maxFileBytes', 'maxTotalBytes', 'maxInlineBytes', 'uploadChunkBytes', 'maxUploadChunkBytes', 'imageExtensions', 'documents',
  ]);
  if (f === undefined) return undefined;
  const { maxCount, maxFileBytes, maxTotalBytes, maxInlineBytes, uploadChunkBytes, maxUploadChunkBytes } = f;
  const imageExtensions = items(f.imageExtensions, (item) => (typeof item === 'string' && EXTENSION.test(item) ? item : undefined));
  const documents = items(f.documents, decodeDocumentFormat);
  if (!isPositive(maxCount) || !isPositive(maxFileBytes) || !isPositive(maxTotalBytes) || !isPositive(maxInlineBytes)
    || !isPositive(uploadChunkBytes) || !isPositive(maxUploadChunkBytes) || uploadChunkBytes > maxUploadChunkBytes
    || imageExtensions === undefined || documents === undefined) return undefined;
  const extensions = [...imageExtensions, ...documents.map((document) => document.extension)];
  if (new Set(extensions).size !== extensions.length) return undefined;
  return Object.freeze({ maxCount, maxFileBytes, maxTotalBytes, maxInlineBytes, uploadChunkBytes, maxUploadChunkBytes, imageExtensions, documents });
}

function decodePolicy(value: unknown): NanoCloudRichPolicyV1 | undefined {
  const f = exact(value, ['attachments', 'steer', 'search']);
  if (f === undefined) return undefined;
  const attachments = decodeAttachmentPolicy(f.attachments);
  const steer = exact(f.steer, ['maxTextLength']);
  const search = exact(f.search, ['minQueryLength', 'maxQueryLength']);
  if (attachments === undefined || steer === undefined || search === undefined || !isPositive(steer.maxTextLength)
    || !isPositive(search.minQueryLength) || !isPositive(search.maxQueryLength) || search.minQueryLength > search.maxQueryLength) return undefined;
  return Object.freeze({
    attachments,
    steer: Object.freeze({ maxTextLength: steer.maxTextLength }),
    search: Object.freeze({ minQueryLength: search.minQueryLength, maxQueryLength: search.maxQueryLength }),
  });
}

function decodeHit(value: unknown): NanoCloudSearchHitV1 | undefined {
  const f = exact(value, ['sessionId', 'snippet']);
  return f !== undefined && isSession(f.sessionId) && isText(f.snippet) ? Object.freeze({ sessionId: f.sessionId, snippet: f.snippet }) : undefined;
}

function decodeBranch(value: unknown): NanoCloudBranchV1 | undefined {
  const f = exact(value, ['sessionId', 'parentSessionId', 'title', 'agentId', 'draft']);
  if (f === undefined) return undefined;
  const { sessionId, parentSessionId, title, agentId, draft } = f;
  return isSession(sessionId) && isSession(parentSessionId) && isText(title) && isCount(agentId) && isOptionalText(draft)
    ? Object.freeze({ sessionId, parentSessionId, title, agentId, draft })
    : undefined;
}

function decodeLinked(value: unknown): NanoCloudLinkedV1 | undefined {
  const f = exact(value, ['id', 'parentSessionId', 'sessionId', 'title', 'state', 'initiation', 'prompt', 'createdAtUtc', 'finishedAtUtc']);
  if (f === undefined) return undefined;
  const { id, parentSessionId, sessionId, title, state, initiation, prompt, createdAtUtc, finishedAtUtc } = f;
  // `sessionId` is empty while a proposal has no conversation yet.
  return isPositive(id) && id <= MAX_INT32 && isSession(parentSessionId) && (sessionId === '' || isSession(sessionId)) && isText(title)
    && isId(state) && isText(initiation) && isOptionalText(prompt) && isText(createdAtUtc) && isOptionalText(finishedAtUtc)
    ? Object.freeze({ id, parentSessionId, sessionId, title, state, initiation, prompt, createdAtUtc, finishedAtUtc })
    : undefined;
}

function decodeFileRef(value: unknown): NanoCloudFileRefV1 | undefined {
  const f = exact(value, ['message', 'attachment', 'file', 'document', 'source']);
  if (f === undefined) return undefined;
  const { message, attachment, file, document, source } = f;
  return isCount(message) && isCount(attachment) && isOptionalHandle(file) && isOptionalHandle(document) && isOptionalText(source)
    ? Object.freeze({ message, attachment, file, document, source })
    : undefined;
}

function decodeLocalFile(value: unknown): NanoCloudLocalFileV1 | undefined {
  const f = exact(value, ['file', 'name', 'size', 'route', 'mimeType']);
  if (f === undefined) return undefined;
  const { file, name, size, route, mimeType } = f;
  if (!isHandle(file) || !isId(name) || /[\\/]/.test(name) || !isCount(size) || !isMember(ROUTES, route)) return undefined;
  // An `upload` document has the policy's MIME type; an `inline` file none.
  const typed = route === 'upload' ? (isId(mimeType) ? mimeType : undefined) : mimeType === null ? null : undefined;
  return typed === undefined ? undefined : Object.freeze({ file, name, size, route, mimeType: typed });
}

function decodeUploadState(value: unknown): NanoCloudUploadStateV1 | undefined {
  const state = typeof value === 'object' && value !== null ? Object.getOwnPropertyDescriptor(value, 'state')?.value : undefined;
  switch (state) {
    case 'inline':
    case 'pending':
    case 'uploaded': {
      const f = exact(value, ['state', 'size']);
      return f !== undefined && isCount(f.size) ? Object.freeze({ state, size: f.size }) : undefined;
    }
    case 'uploading': {
      const f = exact(value, ['state', 'sent', 'size']);
      return f !== undefined && isCount(f.size) && isCount(f.sent) && f.sent < f.size
        ? Object.freeze({ state, sent: f.sent, size: f.size })
        : undefined;
    }
    case 'paused': {
      const f = exact(value, ['state', 'reason', 'sent', 'size']);
      return f !== undefined && isMember(PAUSE_REASONS, f.reason) && isCount(f.size) && (f.sent === null || (isCount(f.sent) && f.sent <= f.size))
        ? Object.freeze({ state, reason: f.reason, sent: f.sent, size: f.size })
        : undefined;
    }
    default:
      return undefined;
  }
}

// ---- answers -----------------------------------------------------------------------

/** What each command answers. */
export interface NanoCloudRichAnswersV1 {
  readonly policy: NanoCloudRichPolicyAnswerV1;
  readonly steer: NanoCloudSteerAnswerV1;
  readonly search: NanoCloudSearchAnswerV1;
  readonly delete: NanoCloudDeleteAnswerV1;
  readonly branch: NanoCloudBranchAnswerV1;
  readonly linked: NanoCloudLinkedAnswerV1;
  readonly decideLinked: NanoCloudDecideLinkedAnswerV1;
  readonly history: NanoCloudRichHistoryAnswerV1;
  readonly pickFiles: NanoCloudPickFilesAnswerV1;
  readonly releaseFiles: NanoCloudReleaseFilesAnswerV1;
  readonly uploadStep: NanoCloudUploadStepAnswerV1;
  readonly cancelUpload: NanoCloudCancelUploadAnswerV1;
  readonly send: NanoCloudSendRichAnswerV1;
  readonly saveFile: NanoCloudSaveFileAnswerV1;
}

export type NanoCloudRichCommandKeyV1 = keyof NanoCloudRichAnswersV1;

/** An outcome without fields of its own. */
function bareOutcome<O extends string>(value: unknown, outcomes: Readonly<Record<O, true>>): { readonly fence: HostFenceV1; readonly outcome: O } | undefined {
  const decoded = fenced(value, ['outcome']);
  const outcome = decoded?.fields.outcome;
  return decoded !== undefined && isMember(outcomes, outcome) ? { fence: decoded.fence, outcome } : undefined;
}

const DECODERS: { readonly [C in NanoCloudRichCommandKeyV1]: (value: unknown) => NanoCloudRichAnswersV1[C] | undefined } = {
  policy(value) {
    const decoded = fenced(value, ['policy']);
    const policy = decoded === undefined ? undefined : decodePolicy(decoded.fields.policy);
    return decoded !== undefined && policy !== undefined ? answer(decoded.fence, { policy }) : undefined;
  },
  steer(value) {
    const steered = fenced(value, ['outcome', 'turn']);
    if (steered !== undefined) {
      if (steered.fields.outcome !== 'steered') return undefined;
      // The v1 decoder of a turn state, through the v1 turn answer of the same fence.
      const turn = decodeNanoCloudAnswer('stop', { protocol: NANO_CLOUD_RICH_PROTOCOL, fence: steered.rawFence, turn: steered.fields.turn })?.turn;
      return turn === undefined ? undefined : answer(steered.fence, { outcome: 'steered' as const, turn });
    }
    const bare = bareOutcome(value, { unconfirmed: true } as const);
    return bare === undefined ? undefined : answer(bare.fence, { outcome: bare.outcome });
  },
  search(value) {
    const decoded = fenced(value, ['query', 'hits', 'indexing']);
    if (decoded === undefined) return undefined;
    const { query, indexing } = decoded.fields;
    const hits = items(decoded.fields.hits, decodeHit);
    return isId(query) && trimLikeHost(query) === query && hits !== undefined && typeof indexing === 'boolean'
      ? answer(decoded.fence, { query, hits, indexing })
      : undefined;
  },
  delete(value) {
    const bare = bareOutcome(value, DELETE_OUTCOMES);
    return bare === undefined ? undefined : answer(bare.fence, { outcome: bare.outcome });
  },
  branch(value) {
    const branched = fenced(value, ['outcome', 'branch']);
    if (branched !== undefined) {
      const branch = branched.fields.outcome === 'branched' ? decodeBranch(branched.fields.branch) : undefined;
      return branch === undefined ? undefined : answer(branched.fence, { outcome: 'branched' as const, branch });
    }
    const bare = bareOutcome(value, { unconfirmed: true } as const);
    return bare === undefined ? undefined : answer(bare.fence, { outcome: bare.outcome });
  },
  linked(value) {
    const decoded = fenced(value, ['linked', 'activeSessionIds', 'wakePending']);
    if (decoded === undefined) return undefined;
    const linked = items(decoded.fields.linked, decodeLinked);
    const activeSessionIds = items(decoded.fields.activeSessionIds, (item) => (isSession(item) ? item : undefined));
    const { wakePending } = decoded.fields;
    return linked !== undefined && activeSessionIds !== undefined && typeof wakePending === 'boolean'
      ? answer(decoded.fence, { linked, activeSessionIds, wakePending })
      : undefined;
  },
  decideLinked(value) {
    const decided = fenced(value, ['outcome', 'linked']);
    if (decided !== undefined) {
      const linked = decided.fields.outcome === 'decided' ? decodeLinked(decided.fields.linked) : undefined;
      return linked === undefined ? undefined : answer(decided.fence, { outcome: 'decided' as const, linked });
    }
    const bare = bareOutcome(value, { unconfirmed: true } as const);
    return bare === undefined ? undefined : answer(bare.fence, { outcome: bare.outcome });
  },
  history(value) {
    const decoded = fenced(value, ['page', 'files']);
    if (decoded === undefined) return undefined;
    // The v1 decoder of a history page, through the v1 history answer of the same fence.
    const page = decodeNanoCloudAnswer('history', { protocol: NANO_CLOUD_RICH_PROTOCOL, fence: decoded.rawFence, page: decoded.fields.page })?.page;
    const files = items(decoded.fields.files, decodeFileRef);
    if (page === undefined || files === undefined) return undefined;
    // Each reference names an attachment of the page, once.
    const seen = new Set<string>();
    for (const ref of files) {
      const key = `${ref.message}:${ref.attachment}`;
      if (seen.has(key) || ref.attachment >= (page.messages[ref.message]?.attachments.length ?? 0)) return undefined;
      seen.add(key);
    }
    return answer(decoded.fence, { page, files });
  },
  pickFiles(value) {
    const picked = fenced(value, ['outcome', 'files']);
    if (picked !== undefined) {
      const files = picked.fields.outcome === 'picked' ? items(picked.fields.files, decodeLocalFile) : undefined;
      if (files === undefined || files.length === 0 || new Set(files.map((file) => file.file)).size !== files.length) return undefined;
      return answer(picked.fence, { outcome: 'picked' as const, files });
    }
    const bare = bareOutcome(value, { cancelled: true } as const);
    return bare === undefined ? undefined : answer(bare.fence, { outcome: bare.outcome });
  },
  releaseFiles(value) {
    const decoded = fenced(value, ['released']);
    return decoded !== undefined && isCount(decoded.fields.released) ? answer(decoded.fence, { released: decoded.fields.released }) : undefined;
  },
  uploadStep(value) {
    const decoded = fenced(value, ['file', 'upload']);
    if (decoded === undefined) return undefined;
    const upload = decodeUploadState(decoded.fields.upload);
    const { file } = decoded.fields;
    return isHandle(file) && upload !== undefined ? answer(decoded.fence, { file, upload }) : undefined;
  },
  cancelUpload(value) {
    const decoded = fenced(value, ['file', 'outcome']);
    if (decoded === undefined) return undefined;
    const { file, outcome } = decoded.fields;
    return isHandle(file) && isMember(CANCEL_OUTCOMES, outcome) ? answer(decoded.fence, { file, outcome }) : undefined;
  },
  send(value) {
    // The v1 send outcomes under this family's protocol literal (the same `1`).
    const decoded = decodeNanoCloudAnswer('send', value);
    return decoded === undefined ? undefined : (decoded as NanoCloudSendRichAnswerV1);
  },
  saveFile(value) {
    const saved = fenced(value, ['outcome', 'bytes']);
    if (saved !== undefined) {
      const { outcome, bytes } = saved.fields;
      return outcome === 'saved' && isCount(bytes) ? answer(saved.fence, { outcome: 'saved' as const, bytes }) : undefined;
    }
    const bare = bareOutcome(value, { cancelled: true, interrupted: true } as const);
    return bare === undefined ? undefined : answer(bare.fence, { outcome: bare.outcome });
  },
};

/** The answer of `command`, or undefined. Its fence is checked by `acceptNanoCloudFence`. */
export function decodeNanoCloudRichAnswer<C extends NanoCloudRichCommandKeyV1>(command: C, value: unknown): NanoCloudRichAnswersV1[C] | undefined {
  return DECODERS[command](value);
}

/** The `{ code }` of a refused command (a v1 code or one of this contract), or undefined for anything else. */
export function decodeNanoCloudRichError(value: unknown): NanoCloudRichErrorV1 | undefined {
  const v1 = decodeNanoCloudError(value);
  if (v1 !== undefined) return v1;
  const f = exact(value, ['code']);
  return f !== undefined && isMember(RICH_CODES, f.code) ? Object.freeze({ code: f.code }) : undefined;
}

// ---- requests ----------------------------------------------------------------------

function invalid(rule: string): never {
  throw new TypeError(rule);
}

/** The host part of a cloud request fence (`nanoCloudFencedRequest` of v1). */
export function nanoCloudRichFencedRequest(fence: RequestFenceV1): NanoCloudRichFencedRequestV1 {
  return nanoCloudFencedRequest(fence);
}

const fenceOf = (fence: RequestFenceV1): HostFenceV1 => nanoCloudFencedRequest(fence).fence;
const checkSession = (sessionId: string): string => (isNanoCloudSessionId(sessionId) ? sessionId : invalid('The session id is not one the host sends.'));
const checkHandle = (file: string): string => (isNanoCloudHandle(file) ? file : invalid('A file is a handle the host issued.'));

export function nanoCloudSteerRequest(fence: RequestFenceV1, turnId: string, text: string): NanoCloudSteerRequestV1 {
  if (!isNanoCloudTurnId(turnId)) invalid('A turn id is 32 lowercase hex digits.');
  if (typeof text !== 'string' || isNanoCloudBlank(text)) invalid('A correction is not blank.');
  return Object.freeze({ fence: fenceOf(fence), turnId, text });
}

export function nanoCloudSearchRequest(fence: RequestFenceV1, query: string, sessionIds: readonly string[] | null): NanoCloudSearchRequestV1 {
  if (typeof query !== 'string' || isNanoCloudBlank(query)) invalid('A search query is not blank.');
  if (sessionIds !== null && !(Array.isArray(sessionIds) && sessionIds.every((id) => typeof id === 'string' && isNanoCloudSessionId(id)))) {
    invalid('Search conversations are null or session ids the host sends.');
  }
  return Object.freeze({ fence: fenceOf(fence), query, sessionIds: sessionIds === null ? null : Object.freeze([...sessionIds]) });
}

export function nanoCloudDeleteRequest(fence: RequestFenceV1, sessionId: string): NanoCloudDeleteRequestV1 {
  return Object.freeze({ fence: fenceOf(fence), sessionId: checkSession(sessionId) });
}

export function nanoCloudBranchRequest(fence: RequestFenceV1, sessionId: string, messageId: number): NanoCloudBranchRequestV1 {
  if (!isPositive(messageId)) invalid('A message id is a positive safe integer.');
  return Object.freeze({ fence: fenceOf(fence), sessionId: checkSession(sessionId), messageId });
}

/** The user's explicit decision; there is no default. */
export function nanoCloudDecideLinkedRequest(fence: RequestFenceV1, id: number, decision: NanoCloudLinkedDecisionV1): NanoCloudDecideLinkedRequestV1 {
  if (!(isPositive(id) && id <= MAX_INT32)) invalid('A linked conversation id is a positive 32-bit integer.');
  if (!isMember(DECISIONS, decision)) invalid('A decision is accept, dismiss or stop.');
  return Object.freeze({ fence: fenceOf(fence), id, decision });
}

/** The rules of the v1 history request. */
export function nanoCloudRichHistoryRequest(
  fence: RequestFenceV1,
  sessionId: string,
  page: { readonly offset?: number; readonly limit?: number } = {},
): NanoCloudRichHistoryRequestV1 {
  return nanoCloudHistoryRequest(fence, sessionId, page);
}

export function nanoCloudReleaseFilesRequest(fence: RequestFenceV1, files: readonly string[]): NanoCloudReleaseFilesRequestV1 {
  if (!Array.isArray(files)) invalid('Files are a list of handles.');
  return Object.freeze({ fence: fenceOf(fence), files: Object.freeze(files.map(checkHandle)) });
}

/** `nano_cloud_upload_step_v1`, `nano_cloud_cancel_upload_v1` and `nano_cloud_save_file_v1`. */
export function nanoCloudFileRequest(fence: RequestFenceV1, file: string): NanoCloudUploadStepRequestV1 {
  return Object.freeze({ fence: fenceOf(fence), file: checkHandle(file) });
}

/**
 * `sessionId` and `model` are required members whose value may be `null`. A
 * message may be blank only with at least one file; each file once.
 */
export function nanoCloudSendRichRequest(
  fence: RequestFenceV1,
  send: {
    readonly clientMessageId: string;
    readonly sessionId: string | null;
    readonly message: string;
    readonly model: NanoModeIdV1 | null;
    readonly files: readonly string[];
  },
): NanoCloudSendRichRequestV1 {
  const { clientMessageId, sessionId, message, model, files } = send;
  if (!isNanoCloudClientMessageId(clientMessageId)) invalid('A client message id is 1-64 ASCII letters, digits, - or _.');
  if (sessionId !== null && !(typeof sessionId === 'string' && isNanoCloudSessionId(sessionId))) invalid('The session id is null or one the host sends.');
  if (typeof message !== 'string') invalid('A message is text.');
  if (!Array.isArray(files)) invalid('Files are a list of handles.');
  const handles = files.map(checkHandle);
  if (new Set(handles).size !== handles.length) invalid('Each file is attached once.');
  if (isNanoCloudBlank(message) && handles.length === 0) invalid('A message without files is not blank.');
  if (model !== null && !NANO_MODE_IDS.includes(model)) invalid('The model is not a Nano mode.');
  return Object.freeze({ fence: fenceOf(fence), clientMessageId, sessionId, message, model, files: Object.freeze(handles) });
}
