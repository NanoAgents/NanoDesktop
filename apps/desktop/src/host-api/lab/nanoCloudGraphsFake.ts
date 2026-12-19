import {
  NANO_CLOUD_GRAPHS_COMMANDS_V1 as G,
  NANO_CLOUD_GRAPHS_DOCUMENT_BODY_LIMIT_V1,
  NANO_CLOUD_GRAPHS_FAMILY,
  NANO_CLOUD_GRAPHS_PROTOCOL,
  isNanoCloudGraphId,
  isNanoCloudGraphRevision,
  type NanoCloudGraphCapabilitiesV1,
  type NanoCloudGraphKernelProtocolV1,
  type NanoCloudGraphPreflightV1,
  type NanoCloudGraphRefusalV1,
  type NanoCloudGraphRunUsageV1,
  type NanoCloudGraphRunV1,
  type NanoCloudGraphTaskResultV1,
  type NanoCloudGraphTaskV1,
} from '../../../../../contracts/nano-cloud-graphs-v1';
import type { GraphRunStatusV1, GraphTaskStatusV1 } from '../../../../../contracts/graph-execution-v1';
import type { HostFenceV1 } from '../../../../../contracts/work-location-v1';
import { HOUR, MINUTE, seededIso, type LabClock } from './labClock';
import { LabDecodeFailure } from './labErrors';
import type { LabArgs, LabHandlers } from './labHandlers';
import { decodeArgument, enumOf, json, mapOf, object, option, string, u64, type Schema } from './labSchema';

/**
 * Cloud pipelines (family `graphs` 1, contracts/nano-cloud-graphs-v1.ts) in the
 * UI Lab: a synthetic Nano graph owner and the Rust host's rules in front of
 * it. Everything here is synthetic: no server, kernel, model, account or
 * credit is real, and nothing leaves the browser. Its answers are exactly the
 * host's answers (`graph-execution-v1.ts` shapes: `contractVersion: 1`,
 * `createdAtUtc`, `features.executors`, `usage` only on a read of one
 * top-level run), so the product's decoder, owner and shared views run on
 * them unchanged. It is never part of the product build: only the Lab host
 * (`nanoCloudFake.ts`) mounts it.
 *
 * Pick a server with `?cloudGraphs=` (absent: the family is not declared, as
 * on a server before D35):
 * - `ready`: kernel protocol 2 (the server flag `KernelProtocol2` on). The
 *   first workspace has a saved pipeline with runs: a running protocol 2 run
 *   with a nested run and a partly priced summary, a succeeded run with
 *   fractional confirmed credits, and an old protocol 1 run whose records are
 *   incomplete. A second pipeline has a Codex step the cloud admission
 *   refuses. The second workspace has no pipelines.
 * - `v1`: the same pipelines on a protocol 1 server: no structured check, no
 *   executors or nested runs; every run is protocol 1.
 * - `empty`: protocol 2 and no saved pipeline anywhere.
 * - `unavailable`: pipelines can be edited and saved, nothing can run
 *   (`graph_worker_unconfigured`).
 *
 * Host rules mirrored, in the host's order: the request is decoded as serde
 * decodes it (unknown fields, a missing required-nullable member, an action
 * other than `cancel`: `invalid`); ids, revisions and step ids outside their
 * rules: `invalid`; a request body above
 * {@link NANO_CLOUD_GRAPHS_DOCUMENT_BODY_LIMIT_V1}: `invalid`, never sent;
 * then the location: `safe-mode`, a fence that is not the current location
 * and generation `stale-fence`, a location that does not declare the family
 * `feature-unavailable`. Nothing is retried; every effect is applied at most
 * once per identity (receipts), and there is no delete command.
 *
 * Owner rules mirrored (`HermesGraphExecutionService`, draft CAS): saves are
 * compare-and-swap with replay of an identical acknowledged save; a start is
 * admitted only for the exact saved revision and replays its receipt for the
 * same identity (`command_identity_reused` for another body,
 * `run_identity_exists` for another command of the same run); a command is
 * receipt-backed, revision-bound (`run_revision_changed`) and only `cancel`.
 *
 * Probes for the browser smoke (`activeGraphsLab()`), all synthetic:
 * `unconfirm(kind)` applies the next save, start or stop and loses its answer
 * (`unconfirmed`, as the host answers a lost effect); `advance()` moves every
 * running run one step; `editElsewhere(draftId)` saves another revision as
 * the web would; `revokeMembership()` makes the owner refuse the profile
 * (`409 profile_changed`: the host answers `stale-fence` and the context no
 * longer declares the family).
 */
export const LAB_GRAPHS_SCENARIOS = ['ready', 'v1', 'empty', 'unavailable'] as const;
export type LabGraphsScenario = (typeof LAB_GRAPHS_SCENARIOS)[number];

export function graphsScenarioFromSearch(search: string): LabGraphsScenario | null {
  const requested = new URLSearchParams(search).get('cloudGraphs');
  return LAB_GRAPHS_SCENARIOS.find((name) => name === requested) ?? null;
}

/** Synthetic ids of the seeded first workspace (canonical lowercase UUIDs, as the server writes them). */
export const LAB_GRAPH_IDS = {
  research: '7c1f3a52-6b0e-4d8a-9f21-3e5d4c6b7a80',
  codexImport: '2b9e4d17-0c6a-4f3b-8e52-1d7a6c9b0f43',
  nested: '5a0c2e94-8d1b-4e6f-a3c7-9b2d0f4e6a15',
  runRunning: 'a3e5c7b9-1d2f-4a6b-8c0e-2f4a6c8e0b1d',
  runChild: 'b4f6d8a0-2e3a-4b7c-9d1f-3a5b7d9f1c2e',
  runSucceeded: 'c5a7e9b1-3f4b-4c8d-ae2a-4b6c8eaa2d3f',
  runOld: 'd6b8fac2-4a5c-4d9e-bf3b-5c7d9fbb3e4a',
} as const;

type Json = Record<string, unknown>;

interface LabGraphDraft {
  readonly id: string;
  revision: number;
  document: string;
}

interface LabGraphTask {
  readonly stepId: string;
  readonly name: string;
  revision: number;
  status: GraphTaskStatusV1;
  failureCode: string | null;
  resultAvailable: boolean;
  readonly executor: string | null;
  readonly childRunId: string | null;
}

interface LabGraphRun {
  readonly id: string;
  readonly draftId: string;
  readonly draftRevision: number;
  revision: number;
  status: GraphRunStatusV1;
  cancelRequested: boolean;
  readonly createdAtUtc: string;
  paused: boolean;
  readonly tasks: LabGraphTask[];
  readonly kernelProtocol: NanoCloudGraphKernelProtocolV1;
  pauseCode: string | null;
  readonly parentRunId: string | null;
  readonly parentStepId: string | null;
  /** A seeded summary as the server reads it; a started run's summary is derived from its tasks. */
  usage?: NanoCloudGraphRunUsageV1;
  /** A started run's attempts are priced once it settled (synthetic). */
  priced: boolean;
}

interface LabGraphReceipt {
  readonly hash: string;
  readonly answer: Json;
}

interface LabGraphPlace {
  readonly drafts: Map<string, LabGraphDraft>;
  readonly runs: Map<string, LabGraphRun>;
  /** `runId/commandId` → the stored outcome (start: accepted only; command: every decided outcome). */
  readonly receipts: Map<string, LabGraphReceipt>;
}

export type LabGraphsEffect = 'save' | 'start' | 'command';

export interface LabGraphsProbe {
  /** The next effect of `kind` is applied and its answer lost: the host answers `unconfirmed`. */
  unconfirm(kind: LabGraphsEffect): void;
  /** Every running run of every place moves one step (a running step succeeds, the next one starts). */
  advance(): void;
  /** The same person saves the draft in the web: its revision moves on. */
  editElsewhere(draftId: string): void;
  /** The owner no longer admits this person (`409 profile_changed`); the context stops declaring `graphs`. */
  revokeMembership(): void;
  /** Effects the synthetic owner applied (a replay is not an effect). */
  readonly applied: Readonly<Record<LabGraphsEffect, number>>;
  /** Top-level runs of a draft in the current place, newest first. */
  runIds(draftId: string): readonly string[];
}

let last: LabGraphsProbe | undefined;
/** The probe of the latest Lab graphs host, for E2E probes that import this module from the dev server. */
export const activeGraphsLab = (): LabGraphsProbe | undefined => last;

export interface LabGraphsOptions {
  readonly clock: LabClock;
  /** The cloud host's gate: logs the call and holds it while `hold(command)` is set. */
  readonly gate: (command: string) => Promise<void>;
  /** The cloud host's location admission: `safe-mode`, then `stale-fence`; the current fence. */
  readonly admit: (request: { fence: { location: string; accountGeneration: number | null; custodyStamp?: string | null } }) => HostFenceV1;
}

export interface LabCloudGraphs {
  readonly handlers: LabHandlers;
  /** Whether the current context declares `graphs` 1. */
  declared(): boolean;
  readonly probe: LabGraphsProbe;
}

const refusal = (code: string): { readonly code: string } => ({ code });

// ---- host decoding -------------------------------------------------------------------

const FENCE = object({ location: string, accountGeneration: option(u64), custodyStamp: option(string) });
const SCHEMAS = {
  fenced: object({ fence: FENCE }),
  read: object({ fence: FENCE, draftId: string }),
  save: object({ fence: FENCE, draftId: string, expectedRevision: option(u64), document: string }),
  preflight: object({ fence: FENCE, draftId: string, draftRevision: u64 }),
  runs: object({ fence: FENCE, draftId: string }),
  run: object({ fence: FENCE, runId: string }),
  start: object({ fence: FENCE, runId: string, commandId: string, draftId: string, draftRevision: u64, inputs: mapOf(json) }),
  command: object({ fence: FENCE, runId: string, commandId: string, expectedRevision: u64, action: enumOf(['cancel']) }),
  result: object({ fence: FENCE, runId: string, stepId: string, taskRevision: u64 }),
} as const satisfies Record<string, Schema>;

/** Members serde requires although their value may be null. */
const PRESENT: { readonly [K in keyof typeof SCHEMAS]?: readonly string[] } = { save: ['expectedRevision'] };

type Fence = { location: string; accountGeneration: number | null; custodyStamp?: string | null };

function decodeRequest<T extends { fence: Fence }>(args: LabArgs, schema: keyof typeof SCHEMAS): T {
  let request: T;
  try {
    request = decodeArgument<T>(args, 'request', SCHEMAS[schema]);
  } catch (error) {
    if (error instanceof LabDecodeFailure) throw refusal('invalid');
    throw error;
  }
  const fields = request as unknown as Readonly<Record<string, unknown>>;
  if (!Object.hasOwn(request.fence, 'accountGeneration') || !(PRESENT[schema] ?? []).every((key) => Object.hasOwn(fields, key))) {
    throw refusal('invalid');
  }
  return request;
}

/** A host check before admission: `invalid`, no request. */
function valid(ok: boolean): void {
  if (!ok) throw refusal('invalid');
}

const isStep = (value: string): boolean => value.trim().length > 0;

/** `RunInputValue`: text, a finite number or a flag (serde's untagged enum refuses everything else). */
const isInput = (value: unknown): boolean => typeof value === 'string' || typeof value === 'boolean'
  || (typeof value === 'number' && Number.isFinite(value));

const utf8 = new TextEncoder();
/** The facade request body (`serde_json::to_vec`) within the owner's request limit; above it the host never sends. */
function sendable(body: unknown): void {
  valid(utf8.encode(JSON.stringify(body)).length <= NANO_CLOUD_GRAPHS_DOCUMENT_BODY_LIMIT_V1);
}

function sortedInputs(inputs: Readonly<Record<string, unknown>>): Json {
  return Object.fromEntries(Object.entries(inputs).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

// ---- synthetic documents -----------------------------------------------------------------

function profile(name: string, harness: string): Json {
  return harness === 'hermes'
    ? { name, harness, model: 'auto', permissionMode: 'native', instructions: '', toolPolicy: { rules: [] } }
    : { name, harness, model: 'native-model', permissionMode: 'read-only', instructions: 'Synthetic instructions.', toolPolicy: { rules: [] } };
}

/** The server's own test document shape (`HermesGraphExecutionTests.Document`), with synthetic text. */
function researchDocument(name: string): string {
  return `${JSON.stringify({ format: 'piui-system', version: 5, name, agents: [
    { id: 'collect', task: 'Synthetic task: collect three sources.', profile: profile('Collector', 'hermes') },
    { id: 'summarize', task: 'Synthetic task: summarize the sources.', profile: profile('Writer', 'hermes') },
  ], connections: [{ from: 'collect', to: 'summarize', kind: 'result' }] })}\n`;
}

function codexDocument(): string {
  return `${JSON.stringify({ format: 'piui-system', version: 5, name: 'Synthetic local import', agents: [
    { id: 'review', task: 'Synthetic task: review the change.', profile: profile('Reviewer', 'codex') },
    { id: 'report', task: 'Synthetic task: write the report.', profile: profile('Reporter', 'hermes') },
  ], connections: [{ from: 'review', to: 'report', kind: 'result' }] })}\n`;
}

interface ParsedDocument {
  readonly name: string;
  readonly agents: readonly { readonly id: string; readonly name: string; readonly harness: string }[];
}

/** The owner's document check (synthetic): a piui-system 5 document with agents and connections. */
function parse(document: string): ParsedDocument | undefined {
  let value: unknown;
  try {
    value = JSON.parse(document);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const file = value as Json;
  if (file.format !== 'piui-system' || file.version !== 5 || typeof file.name !== 'string'
    || !Array.isArray(file.agents) || !Array.isArray(file.connections)) return undefined;
  const agents: { id: string; name: string; harness: string }[] = [];
  for (const item of file.agents as unknown[]) {
    if (typeof item !== 'object' || item === null) return undefined;
    const agent = item as Json;
    const own = (typeof agent.profile === 'object' && agent.profile !== null ? agent.profile : {}) as Json;
    if (typeof agent.id !== 'string' || !isStep(agent.id)) return undefined;
    agents.push({
      id: agent.id,
      name: typeof own.name === 'string' && own.name.trim() ? own.name : agent.id,
      harness: typeof own.harness === 'string' ? own.harness : '',
    });
  }
  return { name: file.name, agents };
}

// ---- views (exactly the host's answers) -----------------------------------------------

function taskView(task: LabGraphTask): NanoCloudGraphTaskV1 {
  return {
    stepId: task.stepId, name: task.name, revision: task.revision, status: task.status, failureCode: task.failureCode,
    resultAvailable: task.resultAvailable, executor: task.executor, childRunId: task.childRunId,
  };
}

/** A run as the host writes it; `usage` only when asked for (a read of one top-level run). */
function runView(run: LabGraphRun, withUsage: boolean): NanoCloudGraphRunV1 {
  const view: NanoCloudGraphRunV1 = {
    contractVersion: 1, id: run.id, draftId: run.draftId, draftRevision: run.draftRevision, revision: run.revision,
    status: run.status, cancelRequested: run.cancelRequested, createdAtUtc: run.createdAtUtc, paused: run.paused,
    tasks: run.tasks.map(taskView), kernelProtocol: run.kernelProtocol, pauseCode: run.pauseCode,
    parentRunId: run.parentRunId, parentStepId: run.parentStepId,
  };
  if (!withUsage || run.parentRunId !== null) return view;
  const usage = summary(run);
  return usage === undefined ? view : { ...view, usage };
}

const STARTED = new Set<GraphTaskStatusV1>(['running', 'succeeded', 'failed', 'cancelled', 'uncertain', 'awaitingApproval']);

/**
 * A started run's summary, as the server derives it from its attempts: every
 * started step is one attempt without a token report; the price is confirmed
 * only once the run settled (synthetic: 0.125 credits per attempt). Before
 * that the cost is unknown, never zero.
 */
function summary(run: LabGraphRun): NanoCloudGraphRunUsageV1 | undefined {
  if (run.usage !== undefined) return run.usage;
  const attempts = run.tasks.filter((task) => STARTED.has(task.status)).length;
  const priced = run.priced && attempts > 0;
  return {
    kind: 'recorded', attempts, unpriced: priced ? 0 : attempts,
    // Integer thousandths, so the decimal is exactly the one the server would state.
    confirmedCredits: priced ? (attempts * 125) / 1000 : null,
    inputTokens: null, outputTokens: null, withoutTokens: attempts,
  };
}

const settled = (status: GraphRunStatusV1): boolean => status !== 'running' && status !== 'uncertain';

// ---- seeds ---------------------------------------------------------------------------------

function task(stepId: string, name: string, revision: number, status: GraphTaskStatusV1, protocol: NanoCloudGraphKernelProtocolV1,
  extra: Partial<Pick<LabGraphTask, 'failureCode' | 'resultAvailable' | 'childRunId'>> & { executor?: string } = {}): LabGraphTask {
  return {
    stepId, name, revision, status,
    failureCode: extra.failureCode ?? null,
    resultAvailable: extra.resultAvailable ?? false,
    executor: protocol === 2 ? (extra.executor ?? 'agent') : null,
    childRunId: protocol === 2 ? (extra.childRunId ?? null) : null,
  };
}

function seed(scenario: LabGraphsScenario, workspaceId: string | undefined): LabGraphPlace {
  const place: LabGraphPlace = { drafts: new Map(), runs: new Map(), receipts: new Map() };
  if (scenario === 'empty' || workspaceId !== 'ws_synthetic01') return place;
  const { research, codexImport, nested, runRunning, runChild, runSucceeded, runOld } = LAB_GRAPH_IDS;
  place.drafts.set(research, { id: research, revision: 3, document: researchDocument('Synthetic research') });
  place.drafts.set(codexImport, { id: codexImport, revision: 1, document: codexDocument() });
  const p: NanoCloudGraphKernelProtocolV1 = scenario === 'v1' ? 1 : 2;
  const add = (run: Omit<LabGraphRun, 'priced'>): void => void place.runs.set(run.id, { ...run, priced: true });
  add({
    id: runRunning, draftId: research, draftRevision: 3, revision: 4, status: 'running', cancelRequested: false,
    createdAtUtc: seededIso(-20 * MINUTE), paused: false, kernelProtocol: p, pauseCode: null, parentRunId: null, parentStepId: null,
    tasks: [
      task('collect', 'Collector', 2, 'succeeded', p, { resultAvailable: true }),
      p === 2
        ? task('summarize', 'Writer', 1, 'running', p, { executor: 'pipeline', childRunId: runChild })
        : task('summarize', 'Writer', 1, 'running', p),
    ],
    // Known tokens, one attempt without a confirmed price: the cost stays unknown.
    usage: { kind: 'recorded', attempts: 2, unpriced: 1, confirmedCredits: null, inputTokens: 1200, outputTokens: null, withoutTokens: 1 },
  });
  if (p === 2) {
    add({
      id: runChild, draftId: nested, draftRevision: 4, revision: 2, status: 'running', cancelRequested: false,
      createdAtUtc: seededIso(-19 * MINUTE), paused: false, kernelProtocol: 2, pauseCode: null, parentRunId: runRunning, parentStepId: 'summarize',
      tasks: [task('inner', 'Synthetic nested step', 1, 'running', 2)],
    });
  }
  add({
    id: runSucceeded, draftId: research, draftRevision: 2, revision: 9, status: 'succeeded', cancelRequested: false,
    createdAtUtc: seededIso(-2 * HOUR), paused: false, kernelProtocol: p, pauseCode: null, parentRunId: null, parentStepId: null,
    tasks: [
      task('collect', 'Collector', 2, 'succeeded', p, { resultAvailable: true }),
      task('summarize', 'Writer', 2, 'succeeded', p, { resultAvailable: true }),
    ],
    // Every attempt priced: fractional credits exactly as the server states them.
    usage: { kind: 'recorded', attempts: 3, unpriced: 0, confirmedCredits: 0.125, inputTokens: 1200, outputTokens: 340, withoutTokens: 1 },
  });
  add({
    // A run of an earlier session, before the server switched to protocol 2.
    id: runOld, draftId: research, draftRevision: 1, revision: 5, status: 'failed', cancelRequested: false,
    createdAtUtc: seededIso(-26 * HOUR), paused: false, kernelProtocol: 1, pauseCode: null, parentRunId: null, parentStepId: null,
    tasks: [
      task('collect', 'Collector', 2, 'succeeded', 1, { resultAvailable: true }),
      task('summarize', 'Writer', 1, 'failed', 1, { failureCode: 'native_turn_failed' }),
    ],
    usage: { kind: 'partial', attempts: null, unpriced: null, confirmedCredits: null, inputTokens: null, outputTokens: null, withoutTokens: null },
  });
  return place;
}

/** The workspace of a cloud location key (`["cloud", account, workspace, profile]`). */
function workspaceOf(location: string): string | undefined {
  try {
    const parts: unknown = JSON.parse(location);
    return Array.isArray(parts) && typeof parts[2] === 'string' ? parts[2] : undefined;
  } catch {
    return undefined;
  }
}

// ---- the synthetic owner -------------------------------------------------------------------

export function createLabCloudGraphs(scenario: LabGraphsScenario, options: LabGraphsOptions): LabCloudGraphs {
  const { clock, gate } = options;
  const places = new Map<string, LabGraphPlace>();
  const lose = new Set<LabGraphsEffect>();
  const applied: Record<LabGraphsEffect, number> = { save: 0, start: 0, command: 0 };
  let member = true;
  let current: string | undefined;

  const protocol: NanoCloudGraphKernelProtocolV1 = scenario === 'v1' ? 1 : 2;

  function placeOf(location: string): LabGraphPlace {
    let found = places.get(location);
    if (found === undefined) {
      found = seed(scenario, workspaceOf(location));
      places.set(location, found);
    }
    return found;
  }

  /** The host's order after decoding and its own checks: the location, the family, then the owner's profile check. */
  function admit(request: { fence: Fence }): { fence: HostFenceV1; place: LabGraphPlace } {
    const fence = options.admit(request);
    if (!member) {
      // 409 profile_changed: the host refuses `stale-fence` and ends the location.
      throw refusal('stale-fence');
    }
    current = fence.location;
    return { fence, place: placeOf(fence.location) };
  }

  const answer = <T extends object>(fence: HostFenceV1, rest: T) => ({ protocol: NANO_CLOUD_GRAPHS_PROTOCOL, fence, ...rest });

  /** One effect: `unconfirmed` when its answer is set to be lost, after it was applied. */
  function lost(kind: LabGraphsEffect): boolean {
    if (!lose.has(kind)) return false;
    lose.delete(kind);
    return true;
  }

  function capabilities(): NanoCloudGraphCapabilitiesV1 {
    if (scenario === 'unavailable') return { contractVersion: 1, kind: 'unavailable', code: 'graph_worker_unconfigured' };
    return {
      contractVersion: 1,
      kind: 'available',
      kernelProtocol: protocol,
      profiles: [{ harness: 'hermes', permissionModes: ['native'], models: ['auto', 'fast', 'smart'] }],
      defaultProfile: { harness: 'hermes', permissionMode: 'native', model: 'auto' },
      features: protocol === 2 ? { subpipelines: true, coordinatorTools: [], executors: ['agent', 'llm', 'pipeline'] } : null,
    };
  }

  /** The cloud admission (synthetic): a step whose profile is not the offered cloud profile is refused. */
  function refusals(document: string): NanoCloudGraphRefusalV1[] {
    // Every stored document passed the save check; nothing else reaches admission.
    return (parse(document)?.agents ?? [])
      .filter((agent) => agent.harness !== 'hermes')
      .map((agent): NanoCloudGraphRefusalV1 => ({ code: 'unsupported_cloud_profile', subject: { kind: 'profile', id: agent.id }, pipelineId: null }));
  }

  function preflight(place: LabGraphPlace, draftId: string, draftRevision: number): NanoCloudGraphPreflightV1 {
    if (protocol === 1) return { contractVersion: 1, kind: 'unavailable', kernelProtocol: 1, refusals: [], code: 'kernel_protocol_2_disabled' };
    if (scenario === 'unavailable') return { contractVersion: 1, kind: 'unavailable', kernelProtocol: 2, refusals: [], code: 'graph_worker_unconfigured' };
    const draft = place.drafts.get(draftId);
    if (draft === undefined || draft.revision !== draftRevision) return { contractVersion: 1, kind: 'conflict', kernelProtocol: 2, refusals: [], code: 'draft_revision_changed' };
    const refused = refusals(draft.document);
    return refused.length
      ? { contractVersion: 1, kind: 'refused', kernelProtocol: 2, refusals: refused, code: 'admission_refused' }
      : { contractVersion: 1, kind: 'admitted', kernelProtocol: 2, refusals: [], code: null };
  }

  /** Cancels a run and its nested runs; the run's revision moves on only when its state changed. */
  function cancel(place: LabGraphPlace, run: LabGraphRun): void {
    const changed = !run.cancelRequested || !settled(run.status);
    run.cancelRequested = true;
    if (!settled(run.status)) {
      run.status = 'cancelled';
      for (const item of run.tasks) {
        if (item.status === 'running' || item.status === 'ready' || item.status === 'awaitingApproval' || item.status === 'uncertain') {
          item.status = 'cancelled';
          item.revision += 1;
        }
        if (item.childRunId !== null) {
          const child = place.runs.get(item.childRunId);
          if (child !== undefined) cancel(place, child);
        }
      }
      run.priced = true;
    }
    if (changed) run.revision += 1;
  }

  /** One step of a running run (`advance`): a running step succeeds, the next ready step starts. */
  function step(place: LabGraphPlace, run: LabGraphRun): void {
    if (run.status !== 'running' || run.cancelRequested || run.paused) return;
    const running = run.tasks.find((item) => item.status === 'running');
    if (running !== undefined) {
      const child = running.childRunId === null ? undefined : place.runs.get(running.childRunId);
      if (child !== undefined && child.status === 'running') return;
      running.status = child === undefined || child.status === 'succeeded' ? 'succeeded' : 'failed';
      running.revision += 1;
      running.resultAvailable = running.status === 'succeeded';
    }
    const next = run.tasks.find((item) => item.status === 'ready');
    if (next !== undefined) {
      next.status = 'running';
      next.revision += 1;
    } else if (!run.tasks.some((item) => item.status === 'running')) {
      run.status = run.tasks.some((item) => item.status === 'failed') ? 'failed' : 'succeeded';
      run.priced = true;
      if (run.usage?.kind === 'recorded') {
        // A seeded summary is priced as well once its run settled.
        const attempts = run.usage.attempts + 1;
        run.usage = { ...run.usage, attempts, unpriced: 0, confirmedCredits: (attempts * 125) / 1000 };
      }
    }
    run.revision += 1;
  }

  const handlers: LabHandlers = {
    [G.capabilities]: async (args) => {
      await gate(G.capabilities);
      const request = decodeRequest<{ fence: Fence }>(args, 'fenced');
      const { fence } = admit(request);
      return answer(fence, { capabilities: capabilities() });
    },
    [G.list]: async (args) => {
      await gate(G.list);
      const request = decodeRequest<{ fence: Fence }>(args, 'fenced');
      const { fence, place } = admit(request);
      const drafts = [...place.drafts.values()].map((draft) => ({ id: draft.id, name: parse(draft.document)?.name ?? '', revision: draft.revision }));
      return answer(fence, { drafts });
    },
    [G.read]: async (args) => {
      await gate(G.read);
      const request = decodeRequest<{ fence: Fence; draftId: string }>(args, 'read');
      valid(isNanoCloudGraphId(request.draftId));
      const { fence, place } = admit(request);
      const draft = place.drafts.get(request.draftId);
      return answer(fence, { draft: draft === undefined ? null : { contractVersion: 1, id: draft.id, revision: draft.revision, document: draft.document } });
    },
    [G.save]: async (args) => {
      await gate(G.save);
      const request = decodeRequest<{ fence: Fence; draftId: string; expectedRevision: number | null; document: string }>(args, 'save');
      const { draftId, expectedRevision, document } = request;
      valid(isNanoCloudGraphId(draftId) && (expectedRevision === null || isNanoCloudGraphRevision(expectedRevision)));
      sendable({ contractVersion: 1, id: draftId, expectedRevision, document });
      const { fence, place } = admit(request);
      const stored = place.drafts.get(draftId);
      const next = (expectedRevision ?? 0) + 1;
      const saved = (revision: number) => answer(fence, { outcome: 'saved' as const, snapshot: { contractVersion: 1, id: draftId, revision, document } });
      // A replay of an acknowledged save: the same snapshot, no second effect.
      if (stored !== undefined && stored.revision === next && stored.document === document) return lost('save') ? answer(fence, { outcome: 'unconfirmed' }) : saved(next);
      if (parse(document) === undefined) return answer(fence, { outcome: 'rejected', reason: 'invalid-document' });
      if (expectedRevision === null ? stored !== undefined : stored === undefined || stored.revision !== expectedRevision) {
        return answer(fence, { outcome: 'conflict' });
      }
      place.drafts.set(draftId, { id: draftId, revision: next, document });
      applied.save += 1;
      return lost('save') ? answer(fence, { outcome: 'unconfirmed' }) : saved(next);
    },
    [G.preflight]: async (args) => {
      await gate(G.preflight);
      const request = decodeRequest<{ fence: Fence; draftId: string; draftRevision: number }>(args, 'preflight');
      valid(isNanoCloudGraphId(request.draftId) && isNanoCloudGraphRevision(request.draftRevision));
      const { fence, place } = admit(request);
      return answer(fence, { preflight: preflight(place, request.draftId, request.draftRevision) });
    },
    [G.runs]: async (args) => {
      await gate(G.runs);
      const request = decodeRequest<{ fence: Fence; draftId: string }>(args, 'runs');
      valid(isNanoCloudGraphId(request.draftId));
      const { fence, place } = admit(request);
      const runs = [...place.runs.values()]
        .filter((run) => run.parentRunId === null && run.draftId === request.draftId)
        .sort((a, b) => (a.createdAtUtc < b.createdAtUtc ? 1 : a.createdAtUtc > b.createdAtUtc ? -1 : 0))
        // A list never carries summaries.
        .map((run) => runView(run, false));
      return answer(fence, { runs });
    },
    [G.run]: async (args) => {
      await gate(G.run);
      const request = decodeRequest<{ fence: Fence; runId: string }>(args, 'run');
      valid(isNanoCloudGraphId(request.runId));
      const { fence, place } = admit(request);
      const run = place.runs.get(request.runId);
      return answer(fence, { run: run === undefined ? null : runView(run, true) });
    },
    [G.start]: async (args) => {
      await gate(G.start);
      const request = decodeRequest<{ fence: Fence; runId: string; commandId: string; draftId: string; draftRevision: number; inputs: Json }>(args, 'start');
      const { runId, commandId, draftId, draftRevision } = request;
      valid(isNanoCloudGraphId(runId) && isNanoCloudGraphId(commandId) && isNanoCloudGraphId(draftId) && isNanoCloudGraphRevision(draftRevision)
        && Object.entries(request.inputs).every(([name, value]) => isStep(name) && isInput(value)));
      const inputs = sortedInputs(request.inputs);
      // The host sets the execution authority itself; the browser never does.
      sendable({ contractVersion: 1, runId, commandId, draftId, draftRevision, inputs, usePinnedData: false });
      const { fence, place } = admit(request);
      const hash = JSON.stringify({ runId, commandId, draftId, draftRevision, inputs });
      const receipt = place.receipts.get(`${runId}/${commandId}`);
      if (receipt !== undefined) {
        const replay = receipt.hash === hash ? receipt.answer : { outcome: 'conflict', code: 'command_identity_reused' };
        return lost('start') ? answer(fence, { outcome: 'unconfirmed' }) : answer(fence, replay);
      }
      if (place.runs.has(runId)) return answer(fence, { outcome: 'conflict', code: 'run_identity_exists' });
      if (scenario === 'unavailable') return answer(fence, { outcome: 'rejected', code: 'graph_worker_unconfigured', refusals: [] });
      const draft = place.drafts.get(draftId);
      if (draft === undefined || draft.revision !== draftRevision) return answer(fence, { outcome: 'conflict', code: 'draft_revision_changed' });
      const parsed = parse(draft.document);
      if (protocol === 2) {
        const refused = refusals(draft.document);
        if (refused.length) return answer(fence, { outcome: 'rejected', code: 'admission_refused', refusals: refused });
      }
      const agents = parsed?.agents ?? [];
      const run: LabGraphRun = {
        id: runId, draftId, draftRevision, revision: 1, status: agents.length ? 'running' : 'succeeded', cancelRequested: false,
        createdAtUtc: clock.iso(), paused: false, kernelProtocol: protocol, pauseCode: null, parentRunId: null, parentStepId: null,
        tasks: agents.map((agent, index) => task(agent.id, agent.name, index === 0 ? 1 : 0, index === 0 ? 'running' : 'ready', protocol)),
        priced: false,
      };
      place.runs.set(runId, run);
      applied.start += 1;
      // A start's receipt is its accepted outcome (the run as it was then, without a summary).
      const accepted = { outcome: 'accepted', run: runView(run, false) };
      place.receipts.set(`${runId}/${commandId}`, { hash, answer: accepted });
      return lost('start') ? answer(fence, { outcome: 'unconfirmed' }) : answer(fence, accepted);
    },
    [G.command]: async (args) => {
      await gate(G.command);
      const request = decodeRequest<{ fence: Fence; runId: string; commandId: string; expectedRevision: number; action: 'cancel' }>(args, 'command');
      const { runId, commandId, expectedRevision, action } = request;
      valid(isNanoCloudGraphId(runId) && isNanoCloudGraphId(commandId) && isNanoCloudGraphRevision(expectedRevision));
      const { fence, place } = admit(request);
      const run = place.runs.get(runId);
      if (run === undefined) return answer(fence, { outcome: 'not-found' });
      const hash = JSON.stringify({ commandId, expectedRevision, action });
      const receipt = place.receipts.get(`${runId}/${commandId}`);
      if (receipt !== undefined) {
        const replay = receipt.hash === hash ? receipt.answer : { outcome: 'conflict', code: 'command_identity_reused' };
        return lost('command') ? answer(fence, { outcome: 'unconfirmed' }) : answer(fence, replay);
      }
      let outcome: Json;
      if (run.revision !== expectedRevision) outcome = { outcome: 'conflict', code: 'run_revision_changed' };
      else {
        cancel(place, run);
        applied.command += 1;
        outcome = { outcome: 'accepted', run: runView(run, false) };
      }
      place.receipts.set(`${runId}/${commandId}`, { hash, answer: outcome });
      return lost('command') ? answer(fence, { outcome: 'unconfirmed' }) : answer(fence, outcome);
    },
    [G.result]: async (args) => {
      await gate(G.result);
      const request = decodeRequest<{ fence: Fence; runId: string; stepId: string; taskRevision: number }>(args, 'result');
      const { runId, stepId, taskRevision } = request;
      // A result is asked for at task revision >= 1 only, as the host and the owner require.
      valid(isNanoCloudGraphId(runId) && isStep(stepId) && isNanoCloudGraphRevision(taskRevision));
      const { fence, place } = admit(request);
      const item = place.runs.get(runId)?.tasks.find((entry) => entry.stepId === stepId);
      if (item === undefined) return answer(fence, { result: null });
      const identity = { contractVersion: 1 as const, runId, stepId, taskRevision };
      const result: NanoCloudGraphTaskResultV1 = item.revision !== taskRevision
        ? { ...identity, kind: 'unavailable', text: null, outputs: [], code: 'task_revision_changed' }
        : item.resultAvailable
          ? { ...identity, kind: 'available', text: `Synthetic result of the step “${item.name}”.`, outputs: [], code: null }
          : { ...identity, kind: 'unavailable', text: null, outputs: [], code: 'native_result_unavailable' };
      return answer(fence, { result });
    },
  };

  const probe: LabGraphsProbe = {
    unconfirm: (kind) => void lose.add(kind),
    advance() {
      for (const place of places.values()) {
        // Nested runs first, so a parent step sees its child's outcome.
        const runs = [...place.runs.values()].sort((a, b) => Number(a.parentRunId === null) - Number(b.parentRunId === null));
        for (const run of runs) step(place, run);
      }
    },
    editElsewhere(draftId) {
      const draft = current === undefined ? undefined : places.get(current)?.drafts.get(draftId);
      if (draft === undefined) return;
      const parsed = parse(draft.document);
      draft.document = researchDocument(`${parsed?.name ?? 'Synthetic'} (edited in the web)`);
      draft.revision += 1;
    },
    revokeMembership: () => void (member = false),
    get applied() {
      return { ...applied };
    },
    runIds(draftId) {
      const place = current === undefined ? undefined : places.get(current);
      return [...(place?.runs.values() ?? [])]
        .filter((run) => run.parentRunId === null && run.draftId === draftId)
        .sort((a, b) => (a.createdAtUtc < b.createdAtUtc ? 1 : a.createdAtUtc > b.createdAtUtc ? -1 : 0))
        .map((run) => run.id);
    },
  };
  last = probe;

  return {
    handlers,
    declared: () => member,
    probe,
  };
}

/** The family pair this Lab host declares in the v2 context while the owner admits this person. */
export const LAB_GRAPHS_FAMILY = NANO_CLOUD_GRAPHS_FAMILY;
