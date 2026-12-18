import type {
  GraphCloudCapabilitiesV1, GraphCloudPreflightV1, GraphCloudResultV1, GraphCloudRunUsageV1, GraphCloudRunV1,
  GraphCloudTaskV1, GraphExecutionActionV1, GraphExecutionStateV1, GraphTaskStatusV1,
} from '../../../../../contracts/graph-execution-v1';

type Request<T extends GraphExecutionActionV1['type']> = Extract<GraphExecutionActionV1, { type: T }>;
export interface ExecutionStep {
  task: GraphCloudTaskV1;
  child?: Request<'child'>;
  loaded?: boolean;
  result?: GraphCloudResultV1;
  read?: Request<'result'>;
}
export interface ExecutionRow {
  run: GraphCloudRunV1;
  via: string;
  depth: number;
  steps: ExecutionStep[];
}
/**
 * One member per `kind`, so that every check of `kind` narrows the summary: a member whose `kind` is itself a union
 * would survive `kind !== 'partial'` and leave the recorded figures unreachable without a cast.
 */
export type ExecutionUsage =
  | { kind: 'partial' }
  | { kind: 'unmetered' }
  /** A recorded summary with no attempt yet: nothing counted and no price, never a zero cost. */
  | { kind: 'none' }
  | {
    /** At least one attempt. `confirmedCredits` is a figure exactly when `unpriced` is 0. */
    kind: 'recorded'; attempts: number; unpriced: number; confirmedCredits: number | null;
    inputTokens: number | null; outputTokens: number | null; withoutTokens: number;
  };
export interface ExecutionProjection {
  draftId: string;
  capabilities: GraphCloudCapabilitiesV1 | null;
  revision: number | null;
  check?: Request<'preflight'>;
  checked?: GraphCloudPreflightV1;
  checkFailure?: string;
  stop?: Request<'cancel'>;
  /** Only of the selected top-level run, only as the server reported it. */
  usage?: ExecutionUsage;
  rows: ExecutionRow[];
  disabled: boolean;
  pending: boolean;
  disconnected: boolean;
}

const uuid = (value: string) => typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)
  && value !== '00000000-0000-0000-0000-000000000000';
const text = (value: string) => typeof value === 'string' && !!value.trim();
const optional = (value?: string | null) => value == null || typeof value === 'string';
const revision = (value: number) => Number.isSafeInteger(value) && value > 0;
const statuses = new Set(['running', 'succeeded', 'failed', 'cancelled', 'uncertain']);
const tasks = new Set([...statuses, 'ready', 'skipped', 'awaitingApproval']);

function validRun(run: GraphCloudRunV1): boolean {
  const ids = new Set<string>();
  return run?.contractVersion === 1 && (run.kernelProtocol === 1 || run.kernelProtocol === 2 || run.kernelProtocol === undefined)
    && uuid(run.id) && uuid(run.draftId) && revision(run.draftRevision) && revision(run.revision)
    && statuses.has(run.status) && typeof run.paused === 'boolean' && optional(run.pauseCode)
    && typeof run.cancelRequested === 'boolean' && Array.isArray(run.tasks)
    && run.tasks.every(task => {
      if (!task || !text(task.stepId) || ids.has(task.stepId)) return false;
      ids.add(task.stepId);
      return typeof task.name === 'string' && Number.isSafeInteger(task.revision) && task.revision >= 0
        && tasks.has(task.status) && optional(task.failureCode) && optional(task.executor)
        && (task.childRunId == null || uuid(task.childRunId));
    });
}

function validCheck(check: GraphCloudPreflightV1): boolean {
  return check?.contractVersion === 1 && check.kernelProtocol === 2 && optional(check.code)
    && ['admitted', 'refused', 'conflict', 'unavailable', 'rejected'].includes(check.kind)
    && Array.isArray(check.refusals)
    && (check.kind !== 'admitted' || (!check.code && !check.refusals.length))
    && check.refusals.every(item => text(item?.code) && text(item?.subject?.kind)
      && optional(item.subject.id) && optional(item.subject.fromMemberId) && optional(item.subject.toMemberId)
      && (item.pipelineId == null || uuid(item.pipelineId)));
}

const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** The significant digits `formatCredits` shows; a decimal of at most this many survives a JSON number exactly. */
const CREDIT_DIGITS = 15;
const MIN_NORMAL = 2.2250738585072014e-308;
/**
 * A server decimal that a JSON number kept exactly: finite, not negative, in binary64's normal range and at most
 * {@link CREDIT_DIGITS} significant digits in its shortest spelling. A longer one was already rounded on the way
 * (the server writes a .NET `decimal`, up to 28 digits), so it is not shown as if it were the stated figure; an
 * embedding host keeps its own exact line instead. Same rule as the Desktop wire decoder (`nanoCloudGraphsWire.ts`).
 */
function credits(value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (value !== 0 && value < MIN_NORMAL)) return false;
  return (value.toExponential().split('e')[0] ?? '').replace('.', '').length <= CREDIT_DIGITS;
}

/**
 * The one reading of a run usage summary for every surface that draws it (the shared execution panel and a host's
 * own line for a run that panel does not draw). A server summary as sent, never derived here: undefined hides the
 * summary, never its run. Only the combinations the server (`GraphRunUsageAsync`) actually sends are accepted:
 * - `partial` and `unmetered` carry no figure at all;
 * - `recorded` with no attempt is exactly `0, 0, null, null, null, 0` and reads as `none`, never as a zero cost;
 * - a token sum exists only when some attempt reported tokens, and that attempt is not counted in `withoutTokens`;
 * - `confirmedCredits` is a figure exactly when every attempt is priced, and null otherwise. A sum next to an unpriced
 *   attempt, a missing sum next to priced ones, or a sum that is not an exact non-negative decimal contradicts the
 *   counts, so the whole summary is hidden rather than shown with a figure dropped or invented.
 * Absent nullable fields read as null (an older or hand-built summary), never as zero.
 */
export function readRunUsage(usage: GraphCloudRunUsageV1 | null | undefined): ExecutionUsage | undefined {
  if (!usage || typeof usage !== 'object') return undefined;
  const { kind, attempts, unpriced, confirmedCredits, inputTokens, outputTokens, withoutTokens } = usage;
  if (kind === 'partial' || kind === 'unmetered') {
    return [attempts, unpriced, confirmedCredits, inputTokens, outputTokens, withoutTokens].every(value => value == null)
      ? { kind } : undefined;
  }
  if (kind !== 'recorded' || !count(attempts) || !count(unpriced) || !count(withoutTokens)
    || unpriced > attempts || withoutTokens > attempts
    || !(inputTokens == null || count(inputTokens)) || !(outputTokens == null || count(outputTokens))) return undefined;
  if ((inputTokens != null || outputTokens != null) && withoutTokens >= attempts) return undefined;
  const priced = attempts > 0 && unpriced === 0;
  let sum: number | null = null;
  if (priced) {
    if (!credits(confirmedCredits)) return undefined;
    sum = confirmedCredits === 0 ? 0 : confirmedCredits; // never "-0"
  } else if (confirmedCredits != null) return undefined;
  // Here no attempt also means no unpriced one, no silent one, no tokens and no sum.
  if (attempts === 0) return { kind: 'none' };
  return {
    kind, attempts, unpriced, withoutTokens, confirmedCredits: sum,
    inputTokens: inputTokens ?? null, outputTokens: outputTokens ?? null,
  };
}

/**
 * Credits as the server stated them, in the panel language: at most 15 significant digits, which a decimal read as a
 * JSON number always keeps exactly, so neither rounding to whole credits nor binary noise such as 0.1000000000000000055.
 * Digit groups and the decimal sign follow the language, as `caseCredits` does for a decimal string.
 */
export function formatCredits(value: number, language: string): string {
  try {
    return new Intl.NumberFormat(language, { maximumSignificantDigits: CREDIT_DIGITS }).format(value);
  } catch {
    return new Intl.NumberFormat('en', { maximumSignificantDigits: CREDIT_DIGITS }).format(value);
  }
}

function validResult(result: GraphCloudResultV1): boolean {
  return result?.contractVersion === 1 && (result.kind === 'available' || result.kind === 'unavailable')
    && Array.isArray(result.outputs) && result.outputs.every(output => typeof output?.name === 'string' && typeof output.text === 'string')
    && optional(result.text) && optional(result.code);
}

// Duplicate identities are ambiguous. Never pick a payload by arrival order.
function unique<T>(values: readonly T[], key: (value: T) => string): Map<string, T | undefined> {
  const map = new Map<string, T | undefined>();
  for (const value of values) {
    if (!value || typeof value !== 'object') continue;
    const id = key(value);
    map.set(id, map.has(id) ? undefined : value);
  }
  return map;
}

const resultId = (run: string, step: string, revision: number) => JSON.stringify([run, step, revision]);

/** A view, never an execution authority. Only follow a confirmed, bidirectional edge from the selected root. */
function tree(state: GraphExecutionStateV1, root: GraphCloudRunV1): ExecutionRow[] {
  const children = unique(state.descendants, run => run.id);
  const results = unique(state.results, item => resultId(item.runId, item.stepId, item.taskRevision));
  const visited = new Set([root.id]);
  const rows: ExecutionRow[] = [];
  const stack = [{ run: root, via: '', depth: 0 }];
  while (stack.length) {
    const row = stack.pop()!;
    const { run, depth } = row;
    const steps: ExecutionStep[] = [];
    const next: typeof stack = [];
    for (const task of run.tasks) {
      const step: ExecutionStep = { task };
      const request = { protocol: 1 as const, rootId: root.id, runId: run.id, stepId: task.stepId, taskRevision: task.revision };
      const id = task.executor === 'pipeline' && task.childRunId;
      if (id && !visited.has(id)) {
        step.child = { ...request, type: 'child', childRunId: id };
        const child = children.get(id);
        if (child && child.parentRunId === run.id && child.parentStepId === task.stepId
          && child.kernelProtocol === 2 && validRun(child)) {
          step.loaded = true;
          visited.add(id);
          next.push({ run: child, via: task.name || task.stepId, depth: depth + 1 });
        }
      }
      // Root results and approval already have a dedicated surface in the owner.
      if (depth > 0 && task.resultAvailable === true && (task.status === 'succeeded' || task.status === 'awaitingApproval')) {
        const result = results.get(resultId(run.id, task.stepId, task.revision));
        if (result && validResult(result) && !state.disconnected) step.result = result;
        if (step.result?.kind !== 'available') step.read = { ...request, type: 'result' };
      }
      if (depth || step.child) steps.push(step);
    }
    rows.push({ ...row, steps });
    stack.push(...next.reverse());
  }
  return rows;
}

/** Capture a detached snapshot. A host mutating the original cannot retarget a rendered click. */
export function projectExecution(input: GraphExecutionStateV1 | null): ExecutionProjection | null {
  if (!input) return null;
  try {
    const state = structuredClone(input);
    if (state.protocol !== 1 || !uuid(state.draftId) || !(state.draftRevision === null || revision(state.draftRevision))
      || ![state.pending, state.disconnected, state.busy].every(flag => typeof flag === 'boolean')
      || !Array.isArray(state.descendants) || !Array.isArray(state.results)) return null;
    const { capabilities: caps, root, preflight, draftRevision } = state;
    const features = caps?.features;
    if (caps && (!['available', 'unavailable'].includes(caps.kind) || !optional(caps.code)
      || (caps.contractVersion !== undefined && caps.contractVersion !== 1)
      || (features && (typeof features.subpipelines !== 'boolean' || !Array.isArray(features.coordinatorTools)
        || !Array.isArray(features.executors) || !features.coordinatorTools.every(text) || !features.executors.every(text))))) return null;
    if (root && (!validRun(root) || root.draftId !== state.draftId || root.parentRunId != null || root.parentStepId != null)) return null;
    const view: ExecutionProjection = {
      draftId: state.draftId, revision: draftRevision, capabilities: caps, rows: [], disconnected: state.disconnected,
      disabled: state.busy || state.pending || state.disconnected, pending: state.pending,
    };
    if (caps?.kind === 'available' && caps.kernelProtocol === 2 && draftRevision !== null) {
      view.check = { protocol: 1, type: 'preflight', draftId: state.draftId, draftRevision };
      if (preflight && !state.disconnected) {
        if (validCheck(preflight)) view.checked = preflight;
        else view.checkFailure = preflight.kernelProtocol === 1 ? 'kernel_protocol_2_disabled' : 'invalid_check';
      }
    }
    if (root?.kernelProtocol === 2) {
      view.rows = tree(state, root);
      // Descendants never carry their own summary: their attempts are counted under this root.
      const usage = readRunUsage(root.usage);
      if (usage) view.usage = usage;
      // A route or tool policy change for new runs must not hide the stop of an existing run.
      if (!root.cancelRequested && (root.status === 'running' || root.status === 'uncertain')) {
        view.stop = { protocol: 1, type: 'cancel', rootId: root.id, expectedRevision: root.revision };
      }
    } else if (root?.pauseCode) {
      view.rows = [{ run: root, via: '', depth: 0, steps: [] }];
    }
    return view;
  } catch {
    return null;
  }
}

export const executionStatus: Record<GraphTaskStatusV1, string> = {
  failed: 'Failed', cancelled: 'Stopped', succeeded: 'Completed', uncertain: 'Outcome unknown',
  running: 'Running', ready: 'Ready', skipped: 'Skipped', awaitingApproval: 'Waiting for approval',
};

const reasons = new Map([
  ['graph_route_restricted', 'Your organization does not allow this model or provider. Choose an approved route.'],
  ['graph_metered_route_required', 'Your organization requires a route that records usage. Choose a metered route.'],
  ['subpipeline-cycle', 'A nested pipeline calls itself, directly or indirectly. Remove the circular link.'],
  ['subpipeline-depth', 'The nesting exceeds the cloud limit. Reduce the number of levels.'],
  ['subpipeline-unavailable', 'A linked pipeline is missing or unavailable to this account.'],
  ['unsupported_cloud_profile', 'A step uses a profile that cannot run in the cloud.'],
  ['model_mode_unavailable', 'The selected model is unavailable to this account.'],
  ['unsupportedExecutor', 'The cloud cannot run this type of step.'],
  ['missingCapabilities', 'A required capability is missing.'],
  ['unsupportedCapability', 'The cloud cannot provide a required capability.'],
  ['delegationDenied', 'This delegation is not permitted.'],
  ['draft_revision_changed', 'The saved version changed. Reload it and check again.'],
  ['task_revision_changed', 'The step changed. Refresh the nested run.'],
  ['graph_worker_unconfigured', 'The cloud worker is unavailable.'],
  ['graph_runtime_unavailable', 'The cloud runtime is unavailable.'],
  ['kernel_protocol_unavailable', 'The required execution version is unavailable.'],
  ['kernel_protocol_2_disabled', 'This server does not support the cloud check.'],
  ['native_result_unavailable', 'The result is no longer available.'],
  ['admission_refused', 'Resolve the issues before starting.'],
]);

export const executionReason = (code?: string | null) => reasons.get(code ?? '') ?? 'The cloud could not confirm this operation.';
