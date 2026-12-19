import {
  NANO_CLOUD_GRAPHS_PROTOCOL,
  NANO_CLOUD_GRAPH_ACTIONS_V1,
  NANO_CLOUD_GRAPH_CREDIT_DIGITS_V1,
  NANO_CLOUD_GRAPH_KERNEL_PROTOCOLS_V1,
  NANO_CLOUD_GRAPH_RUN_STATUSES_V1,
  NANO_CLOUD_GRAPH_TASK_STATUSES_V1,
  isNanoCloudGraphId,
  isNanoCloudGraphRevision,
  isNanoCloudGraphTaskRevision,
  type NanoCloudGraphActionV1,
  type NanoCloudGraphCapabilitiesV1,
  type NanoCloudGraphFeaturesV1,
  type NanoCloudGraphKernelProtocolV1,
  type NanoCloudGraphPreflightV1,
  type NanoCloudGraphProfileOfferV1,
  type NanoCloudGraphRefusalSubjectV1,
  type NanoCloudGraphRefusalV1,
  type NanoCloudGraphRunUsageV1,
  type NanoCloudGraphRunV1,
  type NanoCloudGraphTaskResultV1,
  type NanoCloudGraphTaskV1,
  type NanoCloudGraphsCapabilitiesAnswerV1,
  type NanoCloudGraphsCommandAnswerV1,
  type NanoCloudGraphsCommandRequestV1,
  type NanoCloudGraphsErrorCodeV1,
  type NanoCloudGraphsErrorV1,
  type NanoCloudGraphsFencedRequestV1,
  type NanoCloudGraphsListAnswerV1,
  type NanoCloudGraphsPreflightAnswerV1,
  type NanoCloudGraphsPreflightRequestV1,
  type NanoCloudGraphsReadAnswerV1,
  type NanoCloudGraphsReadRequestV1,
  type NanoCloudGraphsResultAnswerV1,
  type NanoCloudGraphsResultRequestV1,
  type NanoCloudGraphsRunAnswerV1,
  type NanoCloudGraphsRunRequestV1,
  type NanoCloudGraphsRunsAnswerV1,
  type NanoCloudGraphsRunsRequestV1,
  type NanoCloudGraphsSaveAnswerV1,
  type NanoCloudGraphsSaveRequestV1,
  type NanoCloudGraphsStartAnswerV1,
  type NanoCloudGraphsStartRequestV1,
} from '../../../../contracts/nano-cloud-graphs-v1';
import type { GraphDraftSnapshot, GraphDraftSummary } from '../../../../contracts/graph-drafts-v1';
import type { GraphRunStatusV1, GraphTaskStatusV1 } from '../../../../contracts/graph-execution-v1';
import type { RunInputValue } from '../../../../contracts/orchestration-v6';
import type { HostFenceV1, RequestFenceV1 } from '../../../../contracts/work-location-v1';
import { hostPart } from '../shared/location/workLocation';

/**
 * WebView side of the cloud graphs family (contracts/nano-cloud-graphs-v1.ts):
 * strict decoding of host answers and the requests this WebView may send.
 *
 * - An answer is accepted only as the host writes it: exactly the contract's
 *   keys, plain data properties (no getters, no prototypes), every value in
 *   its rule. Anything else is refused as a whole (`undefined`); nothing is
 *   repaired or partially adopted. The one documented exception is a run's
 *   additive `usage`: a summary outside its rules is dropped and the run kept,
 *   exactly as the shared run panel does (`cloudExecution.ts`).
 * - Decoded values ARE the shared graph-execution-v1.ts shapes: they go into
 *   `GraphExecutionStateV1` unchanged.
 * - Whether an answer may be applied is the fence rule (`accepts` of
 *   shared/location/workLocation.ts with the issued request fence), applied by
 *   `fencedNanoCloudGraphsPort` (nanoCloudGraphsPort.ts). The owner
 *   generation never leaves the WebView.
 * - Builders throw `TypeError` for a request the host would refuse with
 *   `invalid`; the client turns that into a local `invalid` without a call.
 */

export type * from '../../../../contracts/nano-cloud-graphs-v1';
export {
  NANO_CLOUD_GRAPHS_COMMANDS_V1,
  NANO_CLOUD_GRAPHS_EFFECT_ERRORS_V1,
  NANO_CLOUD_GRAPHS_FAMILY,
  NANO_CLOUD_GRAPHS_PROTOCOL,
  NANO_CLOUD_GRAPH_ACTIONS_V1,
  isNanoCloudGraphId,
  isNanoCloudGraphRevision,
  isNanoCloudGraphTaskRevision,
} from '../../../../contracts/nano-cloud-graphs-v1';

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
  'credits-exhausted': true,
  'rate-limited': true,
  offline: true,
  'upstream-unavailable': true,
  'unsupported-server': true,
} as const satisfies Record<NanoCloudGraphsErrorCodeV1, true>;

const PREFLIGHT_KINDS = { admitted: true, refused: true, unavailable: true, conflict: true, rejected: true } as const satisfies Record<
  NanoCloudGraphPreflightV1['kind'],
  true
>;

const RUN_STATUSES = new Set<string>(NANO_CLOUD_GRAPH_RUN_STATUSES_V1);
const TASK_STATUSES = new Set<string>(NANO_CLOUD_GRAPH_TASK_STATUSES_V1);
const KERNEL_PROTOCOLS = new Set<unknown>(NANO_CLOUD_GRAPH_KERNEL_PROTOCOLS_V1);

const ID_SUBJECTS = { profile: true, step: true, team: true, pipeline: true } as const;
const EDGE_SUBJECTS = { sendEdge: true, observeEdge: true } as const;

const isMember = <T extends string>(set: Readonly<Record<T, true>>, value: unknown): value is T =>
  typeof value === 'string' && Object.hasOwn(set, value);

const isRunStatus = (value: unknown): value is GraphRunStatusV1 => typeof value === 'string' && RUN_STATUSES.has(value);
const isTaskStatus = (value: unknown): value is GraphTaskStatusV1 => typeof value === 'string' && TASK_STATUSES.has(value);
const isKernelProtocol = (value: unknown): value is NanoCloudGraphKernelProtocolV1 => KERNEL_PROTOCOLS.has(value);

// ---- plain data ----------------------------------------------------------------

type Fields = Readonly<Record<string, unknown>>;

/** Exactly `keys` as own plain data properties of a plain object, else undefined. */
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

/** `exact` with `keys`, or with `keys` plus `optional` when that own data property is present. */
function exactWith(value: unknown, keys: readonly string[], optional: string): Fields | undefined {
  return typeof value === 'object' && value !== null && Object.hasOwn(value, optional)
    ? exact(value, [...keys, optional])
    : exact(value, keys);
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

/** `items` whose `key` is unique: a repeated identity is ambiguous and refused as a whole. */
function uniqueItems<T>(value: unknown, decode: (item: unknown) => T | undefined, key: (item: T) => string): readonly T[] | undefined {
  const decoded = items(value, decode);
  return decoded !== undefined && new Set(decoded.map(key)).size === decoded.length ? decoded : undefined;
}

const LONE_SURROGATE = /\p{Cs}/u;

/** Any text the host can write (it writes UTF-8 only). */
const isText = (value: unknown): value is string => typeof value === 'string' && !LONE_SURROGATE.test(value);
/** A code, id or name that is not blank: the shared run panel refuses blank ones (`cloudExecution.ts`). */
const isCode = (value: unknown): value is string => isText(value) && value.trim().length > 0;
const isOptionalCode = (value: unknown): value is string | null => value === null || isCode(value);
const isOptionalId = (value: unknown): value is string | null => value === null || isNanoCloudGraphId(value);
const isTexts = (value: unknown): readonly string[] | undefined => items(value, (item) => (isText(item) ? item : undefined));
const isCodes = (value: unknown): readonly string[] | undefined => items(value, (item) => (isCode(item) ? item : undefined));
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** The smallest positive normal binary64 value (DBL_MIN): below it, 15 digits no longer round-trip. */
const MIN_NORMAL = 2.2250738585072014e-308;

/**
 * A credit amount the host forwarded exactly: finite, non-negative, zero or
 * in binary64's normal range, and with at most
 * {@link NANO_CLOUD_GRAPH_CREDIT_DIGITS_V1} significant digits in its
 * shortest round-trip spelling, so it is the decimal the server stated
 * (see the contract constant for where the rule comes from).
 */
function isCredits(value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return false;
  if (value !== 0 && value < MIN_NORMAL) return false;
  const mantissa = value.toExponential().split('e')[0] ?? '';
  return mantissa.replace('.', '').length <= NANO_CLOUD_GRAPH_CREDIT_DIGITS_V1;
}

function decodeFence(value: unknown): HostFenceV1 | undefined {
  const fields = exact(value, ['location', 'accountGeneration', 'custodyStamp']);
  if (fields === undefined || fields.accountGeneration === null) return undefined;
  try {
    return hostPart(fields as unknown as HostFenceV1);
  } catch {
    return undefined;
  }
}

// ---- values ------------------------------------------------------------------------

function decodeOffer(value: unknown): NanoCloudGraphProfileOfferV1 | undefined {
  const f = exact(value, ['harness', 'permissionModes', 'models']);
  if (f === undefined || !isText(f.harness)) return undefined;
  const permissionModes = isTexts(f.permissionModes);
  const models = isTexts(f.models);
  return permissionModes !== undefined && models !== undefined
    ? Object.freeze({ harness: f.harness, permissionModes, models })
    : undefined;
}

function decodeFeatures(value: unknown): NanoCloudGraphFeaturesV1 | null | undefined {
  if (value === null) return null;
  const f = exact(value, ['subpipelines', 'coordinatorTools', 'executors']);
  if (f === undefined || typeof f.subpipelines !== 'boolean') return undefined;
  const coordinatorTools = isCodes(f.coordinatorTools);
  const executors = isCodes(f.executors);
  return coordinatorTools !== undefined && executors !== undefined
    ? Object.freeze({ subpipelines: f.subpipelines, coordinatorTools, executors })
    : undefined;
}

function decodeCapabilities(value: unknown): NanoCloudGraphCapabilitiesV1 | undefined {
  const unavailable = exact(value, ['contractVersion', 'kind', 'code']);
  if (unavailable !== undefined) {
    return unavailable.contractVersion === 1 && unavailable.kind === 'unavailable' && isCode(unavailable.code)
      ? Object.freeze({ contractVersion: 1 as const, kind: 'unavailable' as const, code: unavailable.code })
      : undefined;
  }
  const f = exact(value, ['contractVersion', 'kind', 'kernelProtocol', 'profiles', 'defaultProfile', 'features']);
  if (f === undefined || f.contractVersion !== 1 || f.kind !== 'available' || !isKernelProtocol(f.kernelProtocol)) return undefined;
  const profiles = items(f.profiles, decodeOffer);
  const features = decodeFeatures(f.features);
  if (profiles === undefined || features === undefined) return undefined;
  let defaultProfile: { readonly harness: string; readonly permissionMode: string; readonly model: string } | null = null;
  if (f.defaultProfile !== null) {
    const d = exact(f.defaultProfile, ['harness', 'permissionMode', 'model']);
    if (d === undefined || !isText(d.harness) || !isText(d.permissionMode) || !isText(d.model)) return undefined;
    defaultProfile = Object.freeze({ harness: d.harness, permissionMode: d.permissionMode, model: d.model });
  }
  return Object.freeze({
    contractVersion: 1 as const, kind: 'available' as const, kernelProtocol: f.kernelProtocol, profiles, defaultProfile, features,
  });
}

function decodeSummary(value: unknown): GraphDraftSummary | undefined {
  const f = exact(value, ['id', 'name', 'revision']);
  return f !== undefined && isNanoCloudGraphId(f.id) && isText(f.name) && isNanoCloudGraphRevision(f.revision)
    ? Object.freeze({ id: f.id, name: f.name, revision: f.revision })
    : undefined;
}

function decodeSnapshot(value: unknown): GraphDraftSnapshot | undefined {
  const f = exact(value, ['contractVersion', 'id', 'revision', 'document']);
  return f !== undefined && f.contractVersion === 1 && isNanoCloudGraphId(f.id) && isNanoCloudGraphRevision(f.revision) && isText(f.document)
    ? Object.freeze({ contractVersion: 1 as const, id: f.id, revision: f.revision, document: f.document })
    : undefined;
}

function decodeSubject(value: unknown): NanoCloudGraphRefusalSubjectV1 | undefined {
  const byId = exact(value, ['kind', 'id']);
  if (byId !== undefined) {
    return isMember(ID_SUBJECTS, byId.kind) && isCode(byId.id) ? Object.freeze({ kind: byId.kind, id: byId.id }) : undefined;
  }
  const edge = exact(value, ['kind', 'fromMemberId', 'toMemberId']);
  if (edge !== undefined) {
    return isMember(EDGE_SUBJECTS, edge.kind) && isCode(edge.fromMemberId) && isCode(edge.toMemberId)
      ? Object.freeze({ kind: edge.kind, fromMemberId: edge.fromMemberId, toMemberId: edge.toMemberId })
      : undefined;
  }
  const other = exact(value, ['kind', 'name', 'id']);
  if (other === undefined || other.kind !== 'other' || !isCode(other.name)) return undefined;
  // The host names a known kind with its own shape, never as `other`.
  if (isMember(ID_SUBJECTS, other.name) || isMember(EDGE_SUBJECTS, other.name)) return undefined;
  return other.id === null || isText(other.id) ? Object.freeze({ kind: 'other' as const, name: other.name, id: other.id }) : undefined;
}

function decodeRefusal(value: unknown): NanoCloudGraphRefusalV1 | undefined {
  const f = exact(value, ['code', 'subject', 'pipelineId']);
  if (f === undefined || !isCode(f.code) || !isOptionalId(f.pipelineId)) return undefined;
  const subject = decodeSubject(f.subject);
  return subject === undefined ? undefined : Object.freeze({ code: f.code, subject, pipelineId: f.pipelineId });
}

function decodePreflight(value: unknown): NanoCloudGraphPreflightV1 | undefined {
  const f = exact(value, ['contractVersion', 'kind', 'kernelProtocol', 'refusals', 'code']);
  if (f === undefined || f.contractVersion !== 1 || !isMember(PREFLIGHT_KINDS, f.kind) || !isKernelProtocol(f.kernelProtocol)
    || !isOptionalCode(f.code)) return undefined;
  const refusals = items(f.refusals, decodeRefusal);
  if (refusals === undefined) return undefined;
  // An admission names nothing it refused (the shared panel's rule).
  if (f.kind === 'admitted' && (f.code !== null || refusals.length > 0)) return undefined;
  return Object.freeze({ contractVersion: 1 as const, kind: f.kind, kernelProtocol: f.kernelProtocol, refusals, code: f.code });
}

const TASK_KEYS = ['stepId', 'name', 'revision', 'status', 'failureCode', 'resultAvailable', 'executor', 'childRunId'] as const;

function decodeTask(value: unknown): NanoCloudGraphTaskV1 | undefined {
  const f = exact(value, TASK_KEYS);
  if (f === undefined || !isCode(f.stepId) || !isText(f.name) || !isNanoCloudGraphTaskRevision(f.revision) || !isTaskStatus(f.status)
    || !isOptionalCode(f.failureCode) || typeof f.resultAvailable !== 'boolean' || !isOptionalCode(f.executor)
    || !isOptionalId(f.childRunId)) return undefined;
  return Object.freeze({
    stepId: f.stepId, name: f.name, revision: f.revision, status: f.status, failureCode: f.failureCode,
    resultAvailable: f.resultAvailable, executor: f.executor, childRunId: f.childRunId,
  });
}

const USAGE_KEYS = ['kind', 'attempts', 'unpriced', 'confirmedCredits', 'inputTokens', 'outputTokens', 'withoutTokens'] as const;

/** A run summary as the host forwards it, or undefined when it is outside its rules (then it is dropped, never zeroed). */
function decodeUsage(value: unknown): NanoCloudGraphRunUsageV1 | undefined {
  const f = exact(value, USAGE_KEYS);
  if (f === undefined) return undefined;
  const { kind, attempts, unpriced, confirmedCredits, inputTokens, outputTokens, withoutTokens } = f;
  if (kind === 'partial' || kind === 'unmetered') {
    return [attempts, unpriced, confirmedCredits, inputTokens, outputTokens, withoutTokens].every((item) => item === null)
      ? Object.freeze({
        kind, attempts: null, unpriced: null, confirmedCredits: null, inputTokens: null, outputTokens: null, withoutTokens: null,
      })
      : undefined;
  }
  if (kind !== 'recorded' || !isCount(attempts) || !isCount(unpriced) || !isCount(withoutTokens)
    || unpriced > attempts || withoutTokens > attempts
    || !(inputTokens === null || isCount(inputTokens)) || !(outputTokens === null || isCount(outputTokens))) return undefined;
  // A confirmed amount exists only when every attempt is priced; an amount otherwise is a contradiction, not a figure.
  const priced = attempts > 0 && unpriced === 0;
  if (!(confirmedCredits === null || (priced && isCredits(confirmedCredits)))) return undefined;
  return Object.freeze({
    kind, attempts, unpriced, confirmedCredits: confirmedCredits === null ? null : confirmedCredits === 0 ? 0 : confirmedCredits,
    inputTokens, outputTokens, withoutTokens,
  });
}

const RUN_KEYS = [
  'contractVersion', 'id', 'draftId', 'draftRevision', 'revision', 'status', 'cancelRequested', 'createdAtUtc', 'paused',
  'tasks', 'kernelProtocol', 'pauseCode', 'parentRunId', 'parentStepId',
] as const;

function decodeRun(value: unknown): NanoCloudGraphRunV1 | undefined {
  const f = exactWith(value, RUN_KEYS, 'usage');
  if (f === undefined || f.contractVersion !== 1 || !isNanoCloudGraphId(f.id) || !isNanoCloudGraphId(f.draftId)
    || !isNanoCloudGraphRevision(f.draftRevision) || !isNanoCloudGraphRevision(f.revision) || !isRunStatus(f.status)
    || typeof f.cancelRequested !== 'boolean' || !isCode(f.createdAtUtc) || typeof f.paused !== 'boolean'
    || !isKernelProtocol(f.kernelProtocol) || !isOptionalCode(f.pauseCode) || !isOptionalId(f.parentRunId)
    || !isOptionalCode(f.parentStepId) || (f.parentRunId === null) !== (f.parentStepId === null)) return undefined;
  const tasks = uniqueItems(f.tasks, decodeTask, (task) => task.stepId);
  if (tasks === undefined) return undefined;
  // Only a top-level run carries its tree's summary; an invalid one is dropped, the run kept.
  const usage = Object.hasOwn(f, 'usage') && f.parentRunId === null ? decodeUsage(f.usage) : undefined;
  return Object.freeze({
    contractVersion: 1 as const, id: f.id, draftId: f.draftId, draftRevision: f.draftRevision, revision: f.revision,
    status: f.status, cancelRequested: f.cancelRequested, createdAtUtc: f.createdAtUtc, paused: f.paused, tasks,
    kernelProtocol: f.kernelProtocol, pauseCode: f.pauseCode, parentRunId: f.parentRunId, parentStepId: f.parentStepId,
    ...(usage === undefined ? {} : { usage }),
  });
}

function decodeOutput(value: unknown): { readonly name: string; readonly text: string } | undefined {
  const f = exact(value, ['name', 'text']);
  return f !== undefined && isText(f.name) && isText(f.text) ? Object.freeze({ name: f.name, text: f.text }) : undefined;
}

function decodeTaskResult(value: unknown): NanoCloudGraphTaskResultV1 | undefined {
  const f = exact(value, ['contractVersion', 'runId', 'stepId', 'taskRevision', 'kind', 'outputs', 'text', 'code']);
  // A result exists only at a task revision >= 1 (the owner refuses 0): the contract's "Revisions".
  if (f === undefined || f.contractVersion !== 1 || !isNanoCloudGraphId(f.runId) || !isCode(f.stepId)
    || !isNanoCloudGraphRevision(f.taskRevision)) return undefined;
  const identity = { contractVersion: 1 as const, runId: f.runId, stepId: f.stepId, taskRevision: f.taskRevision };
  const outputs = items(f.outputs, decodeOutput);
  if (outputs === undefined) return undefined;
  if (f.kind === 'available') {
    return isText(f.text) && f.code === null
      ? Object.freeze({ ...identity, kind: 'available' as const, text: f.text, outputs, code: null })
      : undefined;
  }
  return f.kind === 'unavailable' && f.text === null && isCode(f.code) && outputs.length === 0
    ? Object.freeze({ ...identity, kind: 'unavailable' as const, text: null, outputs: Object.freeze([]) as readonly [], code: f.code })
    : undefined;
}

// ---- answers -------------------------------------------------------------------------

export interface NanoCloudGraphsAnswersV1 {
  readonly capabilities: NanoCloudGraphsCapabilitiesAnswerV1;
  readonly list: NanoCloudGraphsListAnswerV1;
  readonly read: NanoCloudGraphsReadAnswerV1;
  readonly save: NanoCloudGraphsSaveAnswerV1;
  readonly preflight: NanoCloudGraphsPreflightAnswerV1;
  readonly runs: NanoCloudGraphsRunsAnswerV1;
  readonly run: NanoCloudGraphsRunAnswerV1;
  readonly start: NanoCloudGraphsStartAnswerV1;
  readonly command: NanoCloudGraphsCommandAnswerV1;
  readonly result: NanoCloudGraphsResultAnswerV1;
}

export type NanoCloudGraphsAnswerCommandV1 = keyof NanoCloudGraphsAnswersV1;

/** `{ protocol, fence, ...rest }` with exactly the `rest` keys, the fence decoded. */
function fenced(value: unknown, rest: readonly string[]): { readonly fence: HostFenceV1; readonly fields: Fields } | undefined {
  const fields = exact(value, ['protocol', 'fence', ...rest]);
  if (fields === undefined || fields.protocol !== NANO_CLOUD_GRAPHS_PROTOCOL) return undefined;
  const fence = decodeFence(fields.fence);
  return fence === undefined ? undefined : { fence, fields };
}

const answer = <T extends object>(fence: HostFenceV1, rest: T) => Object.freeze({ protocol: NANO_CLOUD_GRAPHS_PROTOCOL, fence, ...rest });

/** An answer whose only field is `outcome`, one of `outcomes`. */
function bare<O extends string>(value: unknown, outcomes: readonly O[]): { readonly fence: HostFenceV1; readonly outcome: O } | undefined {
  const decoded = fenced(value, ['outcome']);
  const outcome = decoded?.fields.outcome;
  return decoded !== undefined && outcomes.includes(outcome as O) ? { fence: decoded.fence, outcome: outcome as O } : undefined;
}

/** An answer with `outcome` and one more field that `decode` accepts. */
function withField<T>(value: unknown, outcome: string, key: string, decode: (value: unknown) => T | undefined):
  { readonly fence: HostFenceV1; readonly value: T } | undefined {
  const decoded = fenced(value, ['outcome', key]);
  if (decoded === undefined || decoded.fields.outcome !== outcome) return undefined;
  const field = decode(decoded.fields[key]);
  return field === undefined ? undefined : { fence: decoded.fence, value: field };
}

const nullable = <T>(decode: (value: unknown) => T | undefined) => (value: unknown): T | null | undefined =>
  value === null ? null : decode(value);

const code = (value: unknown): string | undefined => (isCode(value) ? value : undefined);

/** A receipt's run: top-level, never with a summary (receipts are stored, a summary would be stale). */
const receiptRun = (value: unknown): NanoCloudGraphRunV1 | undefined => {
  const run = decodeRun(value);
  return run !== undefined && run.parentRunId === null && run.usage === undefined
    && !(typeof value === 'object' && value !== null && Object.hasOwn(value, 'usage')) ? run : undefined;
};

const DECODERS: { readonly [C in NanoCloudGraphsAnswerCommandV1]: (value: unknown) => NanoCloudGraphsAnswersV1[C] | undefined } = {
  capabilities(value) {
    const decoded = fenced(value, ['capabilities']);
    const capabilities = decoded === undefined ? undefined : decodeCapabilities(decoded.fields.capabilities);
    return decoded !== undefined && capabilities !== undefined ? answer(decoded.fence, { capabilities }) : undefined;
  },
  list(value) {
    const decoded = fenced(value, ['drafts']);
    const drafts = decoded === undefined ? undefined : uniqueItems(decoded.fields.drafts, decodeSummary, (draft) => draft.id);
    return decoded !== undefined && drafts !== undefined ? answer(decoded.fence, { drafts }) : undefined;
  },
  read(value) {
    const decoded = fenced(value, ['draft']);
    const draft = decoded === undefined ? undefined : nullable(decodeSnapshot)(decoded.fields.draft);
    return decoded !== undefined && draft !== undefined ? answer(decoded.fence, { draft }) : undefined;
  },
  save(value) {
    const saved = withField(value, 'saved', 'snapshot', decodeSnapshot);
    if (saved !== undefined) return answer(saved.fence, { outcome: 'saved' as const, snapshot: saved.value });
    const rejected = withField(value, 'rejected', 'reason', (reason) => (reason === 'invalid-document' ? ('invalid-document' as const) : undefined));
    if (rejected !== undefined) return answer(rejected.fence, { outcome: 'rejected' as const, reason: rejected.value });
    const other = bare(value, ['conflict', 'unconfirmed'] as const);
    return other === undefined ? undefined : answer(other.fence, { outcome: other.outcome });
  },
  preflight(value) {
    const decoded = fenced(value, ['preflight']);
    const preflight = decoded === undefined ? undefined : decodePreflight(decoded.fields.preflight);
    return decoded !== undefined && preflight !== undefined ? answer(decoded.fence, { preflight }) : undefined;
  },
  runs(value) {
    const decoded = fenced(value, ['runs']);
    // A list never carries summaries: they are read for one root only.
    const runs = decoded === undefined ? undefined : uniqueItems(decoded.fields.runs, receiptRun, (run) => run.id);
    return decoded !== undefined && runs !== undefined ? answer(decoded.fence, { runs }) : undefined;
  },
  run(value) {
    const decoded = fenced(value, ['run']);
    const run = decoded === undefined ? undefined : nullable(decodeRun)(decoded.fields.run);
    return decoded !== undefined && run !== undefined ? answer(decoded.fence, { run }) : undefined;
  },
  start(value) {
    const accepted = withField(value, 'accepted', 'run', receiptRun);
    if (accepted !== undefined) return answer(accepted.fence, { outcome: 'accepted' as const, run: accepted.value });
    const rejected = fenced(value, ['outcome', 'code', 'refusals']);
    if (rejected !== undefined) {
      const refusals = items(rejected.fields.refusals, decodeRefusal);
      return rejected.fields.outcome === 'rejected' && isCode(rejected.fields.code) && refusals !== undefined
        ? answer(rejected.fence, { outcome: 'rejected' as const, code: rejected.fields.code, refusals })
        : undefined;
    }
    const conflict = withField(value, 'conflict', 'code', code);
    if (conflict !== undefined) return answer(conflict.fence, { outcome: 'conflict' as const, code: conflict.value });
    const other = bare(value, ['unconfirmed'] as const);
    return other === undefined ? undefined : answer(other.fence, { outcome: other.outcome });
  },
  command(value) {
    const accepted = withField(value, 'accepted', 'run', receiptRun);
    if (accepted !== undefined) return answer(accepted.fence, { outcome: 'accepted' as const, run: accepted.value });
    const coded = fenced(value, ['outcome', 'code']);
    if (coded !== undefined) {
      const { outcome } = coded.fields;
      return (outcome === 'rejected' || outcome === 'conflict') && isCode(coded.fields.code)
        ? answer(coded.fence, { outcome, code: coded.fields.code })
        : undefined;
    }
    const other = bare(value, ['not-found', 'unconfirmed'] as const);
    return other === undefined ? undefined : answer(other.fence, { outcome: other.outcome });
  },
  result(value) {
    const decoded = fenced(value, ['result']);
    const result = decoded === undefined ? undefined : nullable(decodeTaskResult)(decoded.fields.result);
    return decoded !== undefined && result !== undefined ? answer(decoded.fence, { result }) : undefined;
  },
};

/** The answer of `command`, or undefined. Its fence is checked by `fencedNanoCloudGraphsPort` (`accepts`). */
export function decodeNanoCloudGraphsAnswer<C extends NanoCloudGraphsAnswerCommandV1>(command: C, value: unknown): NanoCloudGraphsAnswersV1[C] | undefined {
  return Object.hasOwn(DECODERS, command) ? DECODERS[command](value) : undefined;
}

/** The `{ code }` of a refused command, or undefined for anything else. */
export function decodeNanoCloudGraphsError(value: unknown): NanoCloudGraphsErrorV1 | undefined {
  const f = exact(value, ['code']);
  return f !== undefined && isMember(ERROR_CODES, f.code) ? Object.freeze({ code: f.code }) : undefined;
}

// ---- requests ------------------------------------------------------------------------

function invalid(rule: string): never {
  throw new TypeError(rule);
}

/** The host part of a request fence: the owner generation never leaves the WebView. */
const fenceOf = (fence: RequestFenceV1): HostFenceV1 => {
  const host = hostPart(fence);
  return host.accountGeneration === null ? invalid('A cloud graph request needs a cloud fence.') : host;
};

const graphId = (value: unknown, what: string): string =>
  (isNanoCloudGraphId(value) ? value : invalid(`${what} is a canonical lowercase UUID other than the nil UUID.`));

const revision = (value: unknown, what: string): number =>
  (isNanoCloudGraphRevision(value) ? value : invalid(`${what} is a positive safe integer.`));

const stepId = (value: unknown): string => (isCode(value) ? value : invalid('A step id is non-empty text.'));

/**
 * A new run or command identity: minted once per user action and kept with
 * that action for every explicit retry. Never derived from content.
 */
export function createNanoCloudGraphIdentity(randomUUID: () => string = () => globalThis.crypto.randomUUID()): string {
  return graphId(randomUUID(), 'A run or command id');
}

/** `capabilities` and `list`. */
export function nanoCloudGraphsFencedRequest(fence: RequestFenceV1): NanoCloudGraphsFencedRequestV1 {
  return Object.freeze({ fence: fenceOf(fence) });
}

export function nanoCloudGraphsReadRequest(fence: RequestFenceV1, draftId: string): NanoCloudGraphsReadRequestV1 {
  return Object.freeze({ fence: fenceOf(fence), draftId: graphId(draftId, 'A draft id') });
}

/** The exact document text; `expectedRevision: null` creates `draftId`. */
export function nanoCloudGraphsSaveRequest(fence: RequestFenceV1, draftId: string, expectedRevision: number | null, document: string): NanoCloudGraphsSaveRequestV1 {
  if (!isText(document)) invalid('A document is text.');
  return Object.freeze({
    fence: fenceOf(fence),
    draftId: graphId(draftId, 'A draft id'),
    expectedRevision: expectedRevision === null ? null : revision(expectedRevision, 'An expected revision'),
    document,
  });
}

export function nanoCloudGraphsPreflightRequest(fence: RequestFenceV1, draftId: string, draftRevision: number): NanoCloudGraphsPreflightRequestV1 {
  return Object.freeze({
    fence: fenceOf(fence),
    draftId: graphId(draftId, 'A draft id'),
    draftRevision: revision(draftRevision, 'A draft revision'),
  });
}

export function nanoCloudGraphsRunsRequest(fence: RequestFenceV1, draftId: string): NanoCloudGraphsRunsRequestV1 {
  return Object.freeze({ fence: fenceOf(fence), draftId: graphId(draftId, 'A draft id') });
}

export function nanoCloudGraphsRunRequest(fence: RequestFenceV1, runId: string): NanoCloudGraphsRunRequestV1 {
  return Object.freeze({ fence: fenceOf(fence), runId: graphId(runId, 'A run id') });
}

/** What a person starts: the identity is minted once and kept for every retry. */
export interface NanoCloudGraphStartInput {
  readonly runId: string;
  readonly commandId: string;
  readonly draftId: string;
  readonly draftRevision: number;
  readonly inputs: Readonly<Record<string, RunInputValue>>;
}

function runInputs(value: Readonly<Record<string, RunInputValue>>): Readonly<Record<string, RunInputValue>> {
  if (typeof value !== 'object' || value === null) invalid('Run inputs are a plain object of plain values.');
  const fields = exact(value, Reflect.ownKeys(value).filter((key): key is string => typeof key === 'string'));
  if (fields === undefined || Reflect.ownKeys(value).some((key) => typeof key !== 'string')) {
    invalid('Run inputs are a plain object of plain values.');
  }
  const entries = Object.entries(fields).map(([name, input]): [string, RunInputValue] => {
    if (!isCode(name)) invalid('A run input name is non-empty text.');
    const ok = typeof input === 'boolean' || (typeof input === 'number' && Number.isFinite(input)) || isText(input);
    return ok ? [name, input] : invalid('A run input value is text, a finite number or a boolean.');
  });
  // One spelling per value set: an explicit retry serializes exactly like its first attempt.
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.freeze(Object.fromEntries(entries));
}

export function nanoCloudGraphsStartRequest(fence: RequestFenceV1, start: NanoCloudGraphStartInput): NanoCloudGraphsStartRequestV1 {
  return Object.freeze({
    fence: fenceOf(fence),
    runId: graphId(start.runId, 'A run id'),
    commandId: graphId(start.commandId, 'A command id'),
    draftId: graphId(start.draftId, 'A draft id'),
    draftRevision: revision(start.draftRevision, 'A draft revision'),
    inputs: runInputs(start.inputs),
  });
}

/** What a person commands: the command id is minted once and kept for every retry. Only `cancel` (see the contract). */
export interface NanoCloudGraphCommandInput {
  readonly runId: string;
  readonly commandId: string;
  readonly expectedRevision: number;
  readonly action: NanoCloudGraphActionV1;
}

export function nanoCloudGraphsCommandRequest(fence: RequestFenceV1, command: NanoCloudGraphCommandInput): NanoCloudGraphsCommandRequestV1 {
  if (!NANO_CLOUD_GRAPH_ACTIONS_V1.includes(command.action)) invalid('The native client only cancels a run.');
  const extra = command as unknown as Readonly<Record<string, unknown>>;
  if (extra.stepId !== undefined || extra.taskRevision !== undefined || extra.approved !== undefined) {
    invalid('Step decisions and retries stay in the web window.');
  }
  return Object.freeze({
    fence: fenceOf(fence),
    runId: graphId(command.runId, 'A run id'),
    commandId: graphId(command.commandId, 'A command id'),
    expectedRevision: revision(command.expectedRevision, 'An expected run revision'),
    action: command.action,
  });
}

/** The result of one task revision. A task at revision 0 has none: the owner refuses it, so it is never sent. */
export function nanoCloudGraphsResultRequest(fence: RequestFenceV1, runId: string, step: string, revisionOfTask: number): NanoCloudGraphsResultRequestV1 {
  return Object.freeze({
    fence: fenceOf(fence),
    runId: graphId(runId, 'A run id'),
    stepId: stepId(step),
    taskRevision: revision(revisionOfTask, 'The task revision of a result'),
  });
}
