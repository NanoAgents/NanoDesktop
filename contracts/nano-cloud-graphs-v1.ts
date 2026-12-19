/**
 * Nano cloud graphs v1 (ADR-060 family `graphs`, D35): the pipeline drafts and
 * runs of the cloud work location, served to the SAME pipeline editor
 * (`GraphEditor.svelte`, graph-drafts-v1.ts) and run presentation
 * (`GraphExecution.svelte`, graph-execution-v1.ts) the web uses. Desktop has
 * no second engine, editor or run view of its own.
 *
 * What the location chooses
 * - A typed port, never a second scheduler. The cloud graph owner is the Nano
 *   server's existing one: `IHermesGraphDraftService` (drafts, CAS revisions,
 *   replay of a lost acknowledgement) and `HermesGraphExecutionService`
 *   (capabilities, preflight, the packaged kernel's admission, runs, command
 *   receipts, task results, the business meter). Nothing here schedules,
 *   compiles, admits or prices a graph in C#, Rust or TypeScript; the host
 *   forwards and classifies.
 * - Cloud and local identifiers are never converted into each other.
 *   Caches, drafts and selected ids are scoped by the location key
 *   (work-location-v1.ts) and never shared, even when names match.
 *
 * One TypeScript contract for runs
 * - Every value a host answer carries IS the shape of graph-execution-v1.ts
 *   (or graph-drafts-v1.ts), narrowed: each interface below `extends` its
 *   shared type, so a host answer goes into `GraphExecutionStateV1` without an
 *   adapter. The host always writes every member (nullable ones as `null`),
 *   except `usage`, which it writes only when it has a valid summary.
 * - Kernel protocols 1 and 2 are both carried; which one new runs use is the
 *   server's decision (`KernelProtocol2`, never set from here). Protocol 1 has
 *   no structured preflight; its runs have no executors or children.
 * - Run and task statuses are the closed sets of graph-execution-v1.ts; a
 *   status outside them is outside this version (`unsupported-server` on the
 *   host, refused as a whole by the WebView decoder).
 * - Revisions: a draft and a run revision is >= 1; a TASK revision is >= 0
 *   (the kernel creates tasks at revision 0, `cloudExecution.ts` accepts it).
 *   A task RESULT is asked for, and answered, only at a task revision >= 1:
 *   the owner's route refuses anything else (`taskRevision < 1` is `400` in
 *   `HermesSubdomainController.GraphExecution.cs` and `invalid_request` in
 *   the facade), and a result exists only for a `succeeded` or
 *   `awaitingApproval` task with `resultAvailable`, which the kernel has
 *   revised at least once. The host refuses a result request at revision 0
 *   with `invalid` and never sends it. All revisions are safe integers.
 *
 * Run usage (`usage`, graph-execution-v1.ts `GraphCloudRunUsageV1`)
 * - Only a fresh read of ONE top-level run carries it (`nano_cloud_graphs_run_v1`
 *   of a run whose `parentRunId` is null). Lists, children, start and command
 *   receipts never do; their absence means "not read", never zero.
 * - Every number is `null` unless `kind` is `recorded`. `confirmedCredits` is
 *   `null` while any attempt is unpriced: an unknown price is never zero.
 *   Credits may be fractional and are forwarded exactly as the server wrote
 *   them: the host omits the whole summary rather than round a value it
 *   cannot represent exactly ({@link NANO_CLOUD_GRAPH_CREDIT_DIGITS_V1}),
 *   and counts that are not non-negative safe integers likewise. No money,
 *   provider or model is part of it.
 * - A summary outside these rules is omitted by the host and dropped by the
 *   WebView decoder; the run itself is kept (exactly the shared panel's rule:
 *   an invalid summary hides the summary, not its run).
 *
 * Discovery (work-location-v1 stays closed)
 * - work-location-v1.ts and `nano_cloud_context_v1` are unchanged. The family
 *   is discovered only through the v2 location context (`work-location-v2.ts`
 *   `CLOUD_FAMILY_VERSIONS_V2.graphs = [1]`, `nano_cloud_context_v2`, parsed by
 *   `shared/location/cloudFamilies.ts`). This contract adds no context read,
 *   context state, location manager or second discovery protocol.
 * - The server declares `{ id: 'graphs', version: 1 }`
 *   ({@link NANO_CLOUD_GRAPHS_FAMILY}) in `GET .../cloud/context` exactly when
 *   it serves every route of {@link NANO_CLOUD_GRAPHS_ROUTES_V1}. The host
 *   reports it in the v2 context only as the intersection of that declaration
 *   with the families it implements.
 * - Every command is admitted only when the admitted location's intersected
 *   families contain {@link NANO_CLOUD_GRAPHS_FAMILY}; otherwise it is refused
 *   with `feature-unavailable` before any request.
 * - Whether the location can RUN graphs is not discovery: it is the answer of
 *   `nano_cloud_graphs_capabilities_v1` (`graph-capabilities`).
 *
 * Fences, account and devices (unchanged from nano-cloud-v1)
 * - Every command takes `fence` ({@link HostFenceV1}: location key and account
 *   generation) and is admitted only under the host's current location and
 *   generation. Safe mode refuses `safe-mode`, a stale or signed-out fence
 *   `stale-fence`: no request at all. Every server request names the
 *   location's profile; `409 profile_changed` ends the location.
 * - A revoked device, a lost membership or a changed profile ends the
 *   location; answers issued under it are refused (`stale-fence`) or, for an
 *   effect, `unconfirmed`. The WebView applies an answer only when
 *   `accepts(current, issued, answer.fence)` (workLocation.ts) holds, so an
 *   answer of an earlier account, workspace or profile never changes the
 *   screen of the current one.
 * - Remote access (ADR-062) never reaches this family: no command is in
 *   `nano-remote-v1.ts`, and the WebView client refuses in a remote bundle
 *   before any call. The cloud window (`nano-cloud`) has no IPC.
 * - No URL, token, header or server error text reaches the WebView. Draft
 *   documents, names, task names and step results are the account's own data
 *   and pass unchanged.
 *
 * What the native client may do with a run (deliberately small)
 * - Read capabilities, drafts, runs, one run, one task result; save a draft;
 *   preflight a saved revision; start one explicitly; and `cancel` a run
 *   ({@link NANO_CLOUD_GRAPH_ACTIONS_V1}). Decisions, `repeat`,
 *   `retryUncertain`, `reconcile`, pause and resume create attempts or need
 *   the duplicate-effect warning of the web panel: they stay in the web
 *   window. Deleting a draft has a server route (parity with the owner) but
 *   no host command: nothing destructive is offered here.
 *
 * Unknown outcomes and request identity
 * - Reads are refused with typed codes; a missing draft, run or result is
 *   `null`.
 * - An effect (save, start, command) answers its outcome when the server
 *   established it, and `unconfirmed` otherwise. The host answers an effect
 *   with a typed error only when this request certainly applied nothing: the
 *   host or the account boundary refused it before it was accepted, or the
 *   server refused it with an exact pair of
 *   {@link NANO_CLOUD_GRAPHS_CERTAIN_REFUSALS_V1}.
 * - The WebView does not rely on that: it classifies an effect's typed error
 *   by {@link NANO_CLOUD_GRAPHS_EFFECT_ERRORS_V1}; an invoke failure, an
 *   answer it cannot decode, an answer to another request and an answer for
 *   a fence that is no longer current all leave the outcome unknown.
 * - Effect identities are immutable and minted once per user action (a
 *   save's: draft id, expected revision, exact document; a start's and a
 *   command's: run id, command id, exact input). Nothing here repeats an
 *   effect by itself: there is no automatic retry anywhere; an explicit user
 *   retry sends the identical request. A lost start answer is resolved by
 *   reading the draft's runs, never by a second start of a new identity.
 * - What a retry's answer proves follows the owner's receipts: a typed error
 *   proves nothing about the earlier attempt; `saved` and `accepted` settle
 *   the identity; a command's `rejected`, `conflict` and `not-found` settle
 *   it; a start's `rejected`/`conflict` and a save's `conflict`/`rejected`
 *   prove only that this attempt applied nothing.
 * - The browser never supplies execution authority: the host sets
 *   `contractVersion: 1` and `usePinnedData: false` on every start.
 *
 * Fixtures: `fixtures/unified-shell/nano-cloud-graphs-v1.json` (all values
 * synthetic): server wire records, host answers and the classification
 * vectors both the Rust host and the WebView decoder read.
 */

import type { GraphDraftSnapshot, GraphDraftSummary } from './graph-drafts-v1';
import type {
  GraphCloudCapabilitiesV1,
  GraphCloudPreflightV1,
  GraphCloudRefusalV1,
  GraphCloudResultV1,
  GraphCloudRunV1,
  GraphCloudTaskV1,
  GraphRunStatusV1,
  GraphTaskStatusV1,
} from './graph-execution-v1';
import type { HostFenceV1, NanoCloudErrorCodeV1 } from './nano-cloud-v1';
import type { RunInputValue } from './orchestration-v6';

export type { HostFenceV1 };

/** `protocol` of every answer of this contract. */
export const NANO_CLOUD_GRAPHS_PROTOCOL = 1 as const;

/** The server family that carries the routes of this contract (`NanoDesktopCloudGraphsProtocol.FamilyDto`). */
export const NANO_CLOUD_GRAPHS_FAMILY = { id: 'graphs', version: 1 } as const;

/** Host commands. There is deliberately no delete command (see the header). */
export const NANO_CLOUD_GRAPHS_COMMANDS_V1 = {
  capabilities: 'nano_cloud_graphs_capabilities_v1',
  list: 'nano_cloud_graphs_list_v1',
  read: 'nano_cloud_graphs_read_v1',
  save: 'nano_cloud_graphs_save_v1',
  preflight: 'nano_cloud_graphs_preflight_v1',
  runs: 'nano_cloud_graphs_runs_v1',
  run: 'nano_cloud_graphs_run_v1',
  start: 'nano_cloud_graphs_start_v1',
  command: 'nano_cloud_graphs_command_v1',
  result: 'nano_cloud_graphs_result_v1',
} as const;

export type NanoCloudGraphsCommandV1 = (typeof NANO_CLOUD_GRAPHS_COMMANDS_V1)[keyof typeof NANO_CLOUD_GRAPHS_COMMANDS_V1];

/**
 * A server draft, run or command id: a canonical lowercase UUID that is not
 * the nil UUID (the spelling System.Text.Json writes for `Guid`). The WebView
 * mints run and command ids with `crypto.randomUUID()`; the host refuses any
 * other spelling with `invalid` before a request.
 */
export const NANO_CLOUD_GRAPH_ID = /^(?!0{8}-0{4}-0{4}-0{4}-0{12}$)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isNanoCloudGraphId(value: unknown): value is string {
  return typeof value === 'string' && NANO_CLOUD_GRAPH_ID.test(value);
}

/** A draft or run revision: a positive safe integer. */
export function isNanoCloudGraphRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

/** A task revision: a non-negative safe integer (the kernel creates tasks at 0). */
export function isNanoCloudGraphTaskRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The kernel protocols this version carries. */
export type NanoCloudGraphKernelProtocolV1 = 1 | 2;

export const NANO_CLOUD_GRAPH_KERNEL_PROTOCOLS_V1: readonly NanoCloudGraphKernelProtocolV1[] = [1, 2];

/** Run statuses (graph-execution-v1.ts `GraphRunStatusV1`), every one named. */
export const NANO_CLOUD_GRAPH_RUN_STATUSES_V1 = ['running', 'succeeded', 'failed', 'cancelled', 'uncertain'] as const satisfies readonly GraphRunStatusV1[];

/** Task statuses (graph-execution-v1.ts `GraphTaskStatusV1`), every one named. */
export const NANO_CLOUD_GRAPH_TASK_STATUSES_V1 = [
  ...NANO_CLOUD_GRAPH_RUN_STATUSES_V1, 'awaitingApproval', 'ready', 'skipped',
] as const satisfies readonly GraphTaskStatusV1[];

/**
 * The largest number of significant digits a credit amount may have to be
 * forwarded. Where the rule comes from:
 * - the server writes `HermesGraphRunUsage.ConfirmedCredits`, a .NET
 *   `decimal?` (up to 28-29 significant digits, smallest non-zero step
 *   1e-28), as System.Text.Json's decimal text, scale included (`0.1250`);
 * - the WebView reads JSON numbers as ECMAScript Numbers (IEEE 754
 *   binary64): every decimal of at most 15 significant digits in binary64's
 *   normal range (DBL_DIG) maps to the one Number whose shortest round-trip
 *   spelling (`Number::toString`) is those digits again, so it is shown
 *   exactly as stated, never rounded;
 * - the shared run panel shows credits with at most 15 significant digits
 *   (`formatCredits`, `shared/graph/cloudExecution.ts`).
 * An amount with more digits, or a non-zero one outside binary64's normal
 * range (it would round, possibly to 0), cannot be forwarded exactly: the
 * host omits the whole summary and the WebView decoder drops it. Every
 * non-zero .NET `decimal` (1e-28 to about 7.9e28) lies in that normal range,
 * so the range rule never drops an amount the server can write; it only
 * keeps a malformed one from being read as 0.
 */
export const NANO_CLOUD_GRAPH_CREDIT_DIGITS_V1 = 15 as const;

// ---------------------------------------------------------------------------
// Requests (WebView -> host). Every field is required unless marked optional;
// the host refuses unknown fields with `invalid`.
// ---------------------------------------------------------------------------

export interface NanoCloudGraphsFencedRequestV1 {
  readonly fence: HostFenceV1;
}

export type NanoCloudGraphsCapabilitiesRequestV1 = NanoCloudGraphsFencedRequestV1;
export type NanoCloudGraphsListRequestV1 = NanoCloudGraphsFencedRequestV1;

export interface NanoCloudGraphsReadRequestV1 extends NanoCloudGraphsFencedRequestV1 {
  readonly draftId: string;
}

/** The whole portable document; `expectedRevision: null` creates the draft `draftId`. */
export interface NanoCloudGraphsSaveRequestV1 extends NanoCloudGraphsFencedRequestV1 {
  readonly draftId: string;
  readonly expectedRevision: number | null;
  /** Exact piui-system text; the host never parses, normalizes or re-serializes it. */
  readonly document: string;
}

/** Admission of one SAVED revision; an unsaved edit has no preflight. */
export interface NanoCloudGraphsPreflightRequestV1 extends NanoCloudGraphsFencedRequestV1 {
  readonly draftId: string;
  readonly draftRevision: number;
}

export interface NanoCloudGraphsRunsRequestV1 extends NanoCloudGraphsFencedRequestV1 {
  readonly draftId: string;
}

export interface NanoCloudGraphsRunRequestV1 extends NanoCloudGraphsFencedRequestV1 {
  readonly runId: string;
}

/** Ids minted once per user start and kept unchanged for every explicit retry. */
export interface NanoCloudGraphsStartRequestV1 extends NanoCloudGraphsFencedRequestV1 {
  readonly runId: string;
  readonly commandId: string;
  readonly draftId: string;
  readonly draftRevision: number;
  /** Run input values by declared name, sorted by name; the server's kernel checks them against the frozen declaration. */
  readonly inputs: Readonly<Record<string, RunInputValue>>;
}

/**
 * The one action the native client sends for a running process. Every other
 * `HermesGraphCommandRequest.Action` stays in the web window (see the header);
 * the host refuses it with `invalid` before a request.
 */
export type NanoCloudGraphActionV1 = 'cancel';

export const NANO_CLOUD_GRAPH_ACTIONS_V1: readonly NanoCloudGraphActionV1[] = ['cancel'];

export interface NanoCloudGraphsCommandRequestV1 extends NanoCloudGraphsFencedRequestV1 {
  readonly runId: string;
  readonly commandId: string;
  /** The run revision the person acted on; another answers `conflict` (`run_revision_changed`). */
  readonly expectedRevision: number;
  readonly action: NanoCloudGraphActionV1;
}

export interface NanoCloudGraphsResultRequestV1 extends NanoCloudGraphsFencedRequestV1 {
  readonly runId: string;
  readonly stepId: string;
  /**
   * The revision of a task that has a result: >= 1 ({@link isNanoCloudGraphRevision}).
   * A task at revision 0 has none; the owner refuses the request (see "Revisions").
   */
  readonly taskRevision: number;
}

// ---------------------------------------------------------------------------
// Values: graph-execution-v1.ts shapes, narrowed to what the host writes
// ---------------------------------------------------------------------------

/** One cloud profile offer of `HermesGraphCapabilities.profiles`. */
export interface NanoCloudGraphProfileOfferV1 {
  readonly harness: string;
  readonly permissionModes: readonly string[];
  readonly models: readonly string[];
}

/** Protocol 2 only: what admission accepts now. Open sets, read by name. */
export interface NanoCloudGraphFeaturesV1 {
  readonly subpipelines: boolean;
  readonly coordinatorTools: readonly string[];
  /** `agent`, `llm`, `script`, `pipeline`, ... Required: a missing list is never read as "none". */
  readonly executors: readonly string[];
}

export interface NanoCloudGraphAvailableCapabilitiesV1 extends GraphCloudCapabilitiesV1 {
  readonly contractVersion: 1;
  readonly kind: 'available';
  /** The kernel protocol new runs are created on. */
  readonly kernelProtocol: NanoCloudGraphKernelProtocolV1;
  readonly profiles: readonly NanoCloudGraphProfileOfferV1[];
  /** The profile the editor gives new nodes, or `null`. */
  readonly defaultProfile: { readonly harness: string; readonly permissionMode: string; readonly model: string } | null;
  /** `null` under protocol 1. */
  readonly features: NanoCloudGraphFeaturesV1 | null;
}

export interface NanoCloudGraphUnavailableCapabilitiesV1 extends GraphCloudCapabilitiesV1 {
  readonly contractVersion: 1;
  readonly kind: 'unavailable';
  /** `graph_worker_unconfigured`, `graph_runtime_unavailable`, a plan code, ... (open set). */
  readonly code: string;
}

/** mirrors `HermesGraphCapabilities` (without `supportsSchedules`: Desktop only reads schedules elsewhere). */
export type NanoCloudGraphCapabilitiesV1 = NanoCloudGraphAvailableCapabilitiesV1 | NanoCloudGraphUnavailableCapabilitiesV1;

/**
 * The subject of a refusal, as the kernel and the host profile checks name
 * it. `profile`, `step` and edge member ids are the document's agent ids;
 * `team` and `pipeline` ids are draft ids.
 */
export type NanoCloudGraphRefusalSubjectV1 =
  | { readonly kind: 'profile' | 'step' | 'team' | 'pipeline'; readonly id: string }
  | { readonly kind: 'sendEdge' | 'observeEdge'; readonly fromMemberId: string; readonly toMemberId: string }
  /** A subject kind this contract does not name: shown with its name and id, never dropped. */
  | { readonly kind: 'other'; readonly name: string; readonly id: string | null };

/** mirrors `HermesGraphAdmissionRefusal`. */
export interface NanoCloudGraphRefusalV1 extends GraphCloudRefusalV1 {
  /** Kernel admission, compile refusals or host checks: open set. */
  readonly code: string;
  readonly subject: NanoCloudGraphRefusalSubjectV1;
  /** The frozen sub-pipeline draft the refusal belongs to; `null` is the started draft. */
  readonly pipelineId: string | null;
}

/** mirrors `HermesGraphPreflightResult`. */
export interface NanoCloudGraphPreflightV1 extends GraphCloudPreflightV1 {
  readonly contractVersion: 1;
  readonly kernelProtocol: NanoCloudGraphKernelProtocolV1;
  readonly refusals: readonly NanoCloudGraphRefusalV1[];
  readonly code: string | null;
}

/** mirrors `HermesGraphTaskView`. */
export interface NanoCloudGraphTaskV1 extends GraphCloudTaskV1 {
  /** Non-empty, unique within its run. */
  readonly stepId: string;
  /** >= 0. */
  readonly revision: number;
  readonly failureCode: string | null;
  readonly resultAvailable: boolean;
  /** Protocol 2: the frozen executor; `null` under protocol 1. */
  readonly executor: string | null;
  /** A sub-pipeline step's child run, readable with `nano_cloud_graphs_run_v1`. */
  readonly childRunId: string | null;
}

/** mirrors `HermesGraphRunUsage`: see "Run usage" in the header. */
export type NanoCloudGraphRunUsageV1 =
  | {
      readonly kind: 'recorded';
      readonly attempts: number;
      /** <= attempts. */
      readonly unpriced: number;
      /** Only when `attempts > 0 && unpriced === 0`; else `null`, never 0 for "unknown". */
      readonly confirmedCredits: number | null;
      readonly inputTokens: number | null;
      readonly outputTokens: number | null;
      /** <= attempts. */
      readonly withoutTokens: number;
    }
  | {
      readonly kind: 'partial' | 'unmetered';
      readonly attempts: null;
      readonly unpriced: null;
      readonly confirmedCredits: null;
      readonly inputTokens: null;
      readonly outputTokens: null;
      readonly withoutTokens: null;
    };

/** mirrors `HermesGraphRunView`: graph-execution-v1.ts `GraphCloudRunV1` with every member written. */
export interface NanoCloudGraphRunV1 extends GraphCloudRunV1 {
  readonly contractVersion: 1;
  /** The frozen draft revision the run executes. */
  readonly draftRevision: number;
  /** The run revision a command names as `expectedRevision`. */
  readonly revision: number;
  /** As the server wrote it (ISO 8601); shown, never compared. */
  readonly createdAtUtc: string;
  readonly tasks: readonly NanoCloudGraphTaskV1[];
  readonly kernelProtocol: NanoCloudGraphKernelProtocolV1;
  /** A host pause the kernel cannot record: shown as its reason. */
  readonly pauseCode: string | null;
  readonly parentRunId: string | null;
  readonly parentStepId: string | null;
  /** Only on a `run` read of a top-level run, and only when valid; absent otherwise. */
  readonly usage?: NanoCloudGraphRunUsageV1;
}

interface NanoCloudGraphResultIdentityV1 {
  readonly contractVersion: 1;
  readonly runId: string;
  readonly stepId: string;
  /** The request's own task revision, so >= 1. */
  readonly taskRevision: number;
}

/** mirrors `HermesGraphTaskResult`: graph-execution-v1.ts `GraphCloudResultV1` with every member written. */
export type NanoCloudGraphTaskResultV1 =
  | (NanoCloudGraphResultIdentityV1 & GraphCloudResultV1 & {
      readonly kind: 'available';
      readonly text: string;
      readonly outputs: readonly { readonly name: string; readonly text: string }[];
      readonly code: null;
    })
  | (NanoCloudGraphResultIdentityV1 & GraphCloudResultV1 & {
      readonly kind: 'unavailable';
      readonly text: null;
      readonly outputs: readonly [];
      /** `task_revision_changed`, `native_result_unavailable`, ... (open set). */
      readonly code: string;
    });

// ---------------------------------------------------------------------------
// Answers (host -> WebView)
// ---------------------------------------------------------------------------

interface Answer {
  readonly protocol: typeof NANO_CLOUD_GRAPHS_PROTOCOL;
  readonly fence: HostFenceV1;
}

export interface NanoCloudGraphsCapabilitiesAnswerV1 extends Answer {
  readonly capabilities: NanoCloudGraphCapabilitiesV1;
}

export interface NanoCloudGraphsListAnswerV1 extends Answer {
  /** Each id once. */
  readonly drafts: readonly GraphDraftSummary[];
}

export interface NanoCloudGraphsReadAnswerV1 extends Answer {
  /** `null`: no such draft of this profile. */
  readonly draft: GraphDraftSnapshot | null;
}

/**
 * `saved`: the stored snapshot (also the answer to an identical repeat whose
 * first answer was lost); its revision is the expected one plus one (1 for a
 * new draft) and its document the request's own. `conflict`: another
 * revision is stored and nothing changed; `rejected`: the server's document
 * check refused it, nothing changed; `unconfirmed`: unknown.
 */
export type NanoCloudGraphsSaveAnswerV1 = Answer & (
  | { readonly outcome: 'saved'; readonly snapshot: GraphDraftSnapshot }
  | { readonly outcome: 'conflict' }
  | { readonly outcome: 'rejected'; readonly reason: 'invalid-document' }
  | { readonly outcome: 'unconfirmed' }
);

export interface NanoCloudGraphsPreflightAnswerV1 extends Answer {
  readonly preflight: NanoCloudGraphPreflightV1;
}

export interface NanoCloudGraphsRunsAnswerV1 extends Answer {
  /** The draft's top-level runs, each id once, without `usage`. */
  readonly runs: readonly NanoCloudGraphRunV1[];
}

export interface NanoCloudGraphsRunAnswerV1 extends Answer {
  /** `null`: no such run of this owner. */
  readonly run: NanoCloudGraphRunV1 | null;
}

/**
 * mirrors `HermesGraphExecutionResult` of a start: `accepted` (also a replay
 * of the same identity; a top-level run without `usage`), `rejected` (a
 * definitive refusal before anything was stored, with every unsupported part
 * when admission refused), `conflict` (`draft_revision_changed`,
 * `command_identity_reused`, `run_identity_exists`) or `unconfirmed`.
 */
export type NanoCloudGraphsStartAnswerV1 = Answer & (
  | { readonly outcome: 'accepted'; readonly run: NanoCloudGraphRunV1 }
  | { readonly outcome: 'rejected'; readonly code: string; readonly refusals: readonly NanoCloudGraphRefusalV1[] }
  | { readonly outcome: 'conflict'; readonly code: string }
  | { readonly outcome: 'unconfirmed' }
);

/** A command's receipt-backed outcome (its run without `usage`); `not-found`: no such run of this owner. */
export type NanoCloudGraphsCommandAnswerV1 = Answer & (
  | { readonly outcome: 'accepted'; readonly run: NanoCloudGraphRunV1 }
  | { readonly outcome: 'rejected' | 'conflict'; readonly code: string }
  | { readonly outcome: 'not-found' | 'unconfirmed' }
);

export interface NanoCloudGraphsResultAnswerV1 extends Answer {
  /** `null`: no such run or step of this owner. */
  readonly result: NanoCloudGraphTaskResultV1 | null;
}

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

/**
 * The v1 codes that apply to this family, read exactly as nano-cloud-v1 reads
 * the facade's error codes. `feature-unavailable`: the admitted location's
 * families do not contain {@link NANO_CLOUD_GRAPHS_FAMILY} (or the plan has
 * no cloud); `invalid`: a request the host refuses before any request, or
 * the server's `invalid_request`.
 */
export type NanoCloudGraphsErrorCodeV1 = Extract<
  NanoCloudErrorCodeV1,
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
  | 'credits-exhausted'
  | 'rate-limited'
  | 'offline'
  | 'upstream-unavailable'
  | 'unsupported-server'
>;

export interface NanoCloudGraphsErrorV1 {
  readonly code: NanoCloudGraphsErrorCodeV1;
}

/**
 * What a typed error of an effect (save, start, command) proves. `refused`:
 * this request applied nothing. `unknown`: it may have been applied, exactly
 * like `unconfirmed`. A conforming host never answers an effect with an
 * `unknown` code; it answers `unconfirmed`. Reads have no such distinction.
 */
export const NANO_CLOUD_GRAPHS_EFFECT_ERRORS_V1 = {
  invalid: 'refused',
  'safe-mode': 'refused',
  'stale-fence': 'refused',
  'sign-in-required': 'refused',
  'device-revoked': 'refused',
  'client-too-old': 'refused',
  'scope-missing': 'refused',
  'feature-unavailable': 'refused',
  'mode-locked': 'refused',
  'workspace-not-found': 'refused',
  'profile-unavailable': 'refused',
  'credits-exhausted': 'refused',
  'rate-limited': 'refused',
  // The request may have been sent and applied.
  offline: 'unknown',
  'upstream-unavailable': 'unknown',
  // Only the account boundary answers an effect with it, before the request was accepted.
  'unsupported-server': 'refused',
} as const satisfies Readonly<Record<NanoCloudGraphsErrorCodeV1, 'refused' | 'unknown'>>;

// ---------------------------------------------------------------------------
// Server wire the host consumes (`NanoDesktopCloudGraphsController`)
// ---------------------------------------------------------------------------

/**
 * Routes under `/api/desktop/v1/workspaces/{workspaceId}/cloud/`, one per
 * existing cookie operation of `HermesSubdomainController.Graphs.cs` /
 * `.GraphExecution.cs`, called with the device access token and
 * `X-Nano-Cloud-Profile`. Domain outcomes are `200` bodies; error bodies are
 * `{ error: { code, message, retryable } }` and mean transport or fence.
 *
 * `delete` is served by the server (the owner's `DeleteAsync`, so the family
 * declaration covers the whole owner) but no host command calls it.
 *
 * No answer carries a draft document back as escaped JSON: `read` answers the
 * stored text itself as its body, with its revision in
 * {@link NANO_CLOUD_GRAPHS_REVISION_HEADER_V1}; `save` answers
 * {@link NanoCloudGraphSavedWireV1} without the document.
 */
export const NANO_CLOUD_GRAPHS_ROUTES_V1 = {
  capabilities: 'GET graph-capabilities',
  list: 'GET graphs',
  read: 'GET graphs/{draftId}',
  save: 'PUT graphs/{draftId}',
  delete: 'DELETE graphs/{draftId}?expectedRevision',
  preflight: 'POST graphs/{draftId}/preflight',
  runs: 'GET graphs/{draftId}/runs',
  start: 'POST graph-runs',
  run: 'GET graph-runs/{runId}',
  command: 'POST graph-runs/{runId}/commands',
  result: 'GET graph-runs/{runId}/tasks/result?stepId&taskRevision',
} as const;

/** `404` codes of this family that mean "no such item of this owner": the read answers `null`. */
export type NanoCloudGraphsServerNotFoundCodeV1 = 'graph_draft_not_found' | 'graph_run_not_found' | 'graph_result_not_found';

/**
 * The revision header of a `read` answer: a canonical positive decimal
 * (no sign, no leading zero). The body is the stored document, exactly as
 * stored, as `application/json; charset=utf-8` with `Content-Length`.
 */
export const NANO_CLOUD_GRAPHS_REVISION_HEADER_V1 = 'x-nano-graph-revision' as const;

/**
 * The owner's existing request limit: Kestrel's default `MaxRequestBodySize`,
 * which no graph route, startup, configuration or proxy (`ops/caddy`)
 * narrows, pinned by the server's `NanoDesktopCloudGraphsProtocol.DocumentBodyLimit`.
 * A request body larger than this (a `save` of a larger document, a `start`
 * with larger inputs) is refused `invalid` by the host before admission and
 * never sent; the stored document a `read` carries is never larger. It is not
 * a format cap. A server that raises its request limit raises this value in
 * the same release. No other limit is introduced by this family.
 */
export const NANO_CLOUD_GRAPHS_DOCUMENT_BODY_LIMIT_V1 = 30_000_000 as const;

/**
 * The `saved` acknowledgement, which mirrors `NanoDesktopCloudGraphSavedDto`:
 * the snapshot without its document. `revision` is always the request's
 * expected revision plus one (1 for a new draft); any other value
 * establishes nothing (`unconfirmed`).
 */
export interface NanoCloudGraphSavedWireV1 {
  readonly contractVersion: 1;
  readonly id: string;
  readonly revision: number;
}

/** mirrors `NanoDesktopCloudGraphSaveDto`. */
export type NanoCloudGraphSaveWireV1 =
  | { readonly kind: 'saved'; readonly snapshot: NanoCloudGraphSavedWireV1 }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'rejected'; readonly code: 'invalid_document' };

/**
 * The exact error statuses and codes that establish that an effect was NOT
 * accepted: the device scheme, its filters or the owner resolution refused it
 * before any read or effect. Every other error answer of an effect
 * (`internal`, `upstream_unavailable`, a body outside the envelope, an
 * unknown code, a known code at another status) is `unconfirmed`. A `401`
 * never gets here: the account boundary answers it (one refresh and one
 * retry of the same request); its refusal (`sign-in-required`,
 * `device-revoked`) is certain, a broken connection (`offline`) is
 * `unconfirmed`.
 */
export const NANO_CLOUD_GRAPHS_CERTAIN_REFUSALS_V1 = [
  { status: 400, code: 'invalid_request', error: 'invalid' },
  { status: 400, code: 'profile_unavailable', error: 'profile-unavailable' },
  { status: 402, code: 'credits_exhausted', error: 'credits-exhausted' },
  { status: 402, code: 'subscription_expired', error: 'credits-exhausted' },
  { status: 403, code: 'scope_missing', error: 'scope-missing' },
  { status: 403, code: 'mode_not_in_plan', error: 'mode-locked' },
  { status: 403, code: 'feature_not_in_plan', error: 'feature-unavailable' },
  { status: 403, code: 'desktop_local_disabled', error: 'feature-unavailable' },
  { status: 404, code: 'workspace_not_found', error: 'workspace-not-found' },
  { status: 409, code: 'profile_changed', error: 'stale-fence' },
  { status: 413, code: 'payload_too_large', error: 'invalid' },
  { status: 426, code: 'client_too_old', error: 'client-too-old' },
  { status: 429, code: 'rate_limited', error: 'rate-limited' },
] as const satisfies readonly { status: number; code: string; error: NanoCloudGraphsErrorCodeV1 }[];
