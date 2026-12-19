/**
 * Cloud pipelines of one cloud location owner (family `graphs` 1,
 * contracts/nano-cloud-graphs-v1.ts): the one shared editor
 * (`GraphEditor.svelte` over `PortableGraphDraft`) and the one shared run view
 * (`GraphExecution.svelte` over `projectExecution`), served by the Nano
 * server's existing graph owner. Nothing here compiles, schedules, admits or
 * runs a graph, and there is no second engine: the server does all of it.
 *
 * Owners and fences
 * - One instance per `CloudConversations` owner (location key, account
 *   generation, family set). Another profile or account is another instance;
 *   the previous one is disposed and its late answers are dropped
 *   (`ownedCall`), so an old session never changes the new screen.
 * - Inside one owner, the run view follows one scope: the saved draft the
 *   editor shows (`id`, `revision`) and a scope generation. A read issued
 *   for an earlier scope is dropped when it answers.
 *
 * Effects (ADR-092, "Recovery")
 * - A start or a stop is sent only on the person's explicit action. Its run
 *   and command ids are minted once and frozen with the exact input; an
 *   explicit retry sends the identical request. Nothing is repeated by itself.
 * - An answer the owner established settles it. No answer, an answer this
 *   window cannot trust, or one for an owner that is gone leaves it pending:
 *   the person checks the run (a read), sends the same request again, or
 *   forgets it with a confirmation that says its effect may remain.
 * - Only `cancel` acts on a running run here. Approvals, a paid retry of an
 *   uncertain step, a repeat or a reconcile stay in the Nano web window.
 *
 * Reads
 * - The selected top-level run is read again every 20 seconds while the
 *   pipelines are shown and the run may still run. A poll never marks the
 *   view busy or pending, so Stop stays available; a failed poll only marks
 *   it disconnected until the next successful read.
 */
import type { GraphCreationProfile, GraphEditorDraftState } from '../../../../../contracts/graph-drafts-v1';
import type {
  GraphCloudCapabilitiesV1,
  GraphCloudPreflightV1,
  GraphCloudResultV1,
  GraphCloudRunV1,
  GraphExecutionActionV1,
  GraphExecutionStateV1,
} from '../../../../../contracts/graph-execution-v1';
import type { RunInputValue } from '../../../../../contracts/orchestration-v6';
import type { PipelineInput } from '../../host-api/orchestrationClient';
import {
  NanoCloudGraphsOperationError,
  refusedForCertain,
  type NanoCloudGraphCommandInput,
  type NanoCloudGraphStartInput,
  type NanoCloudGraphsAnswersV1,
  type NanoCloudGraphsPort,
} from '../../host-api/nanoCloudGraphsPort';
import { createNanoCloudGraphIdentity } from '../../host-api/nanoCloudGraphsWire';
import { checkedCreationProfile } from '../../shared/graph/cloudCreationProfile';
import { PortableGraphDraft } from '../../shared/graph/portableGraphDraft.svelte';
import { cloudGraphPersistence, failureCopy, ownedCall, type CloudGraphOwner } from '../cloudGraphs/cloudGraphPersistence';

type Answers = NanoCloudGraphsAnswersV1;
type Capabilities = Answers['capabilities']['capabilities'];
type StartAnswer = Answers['start'];
type CommandAnswer = Answers['command'];
type Refusal = Extract<StartAnswer, { readonly outcome: 'rejected' }>['refusals'][number];

/** How often a run that may still run is read again while it is shown (ADR-092). */
export const CLOUD_GRAPH_POLL_MS = 20_000;

/** English catalog source strings (features/locale/ru/cloudGraphs.ts); `{0}` is a pipeline name. */
export const CLOUD_GRAPHS_COPY = {
  startAccepted: 'Nano Cloud accepted the start of “{0}”.',
  startConfirmed: 'Nano Cloud confirmed the earlier start.',
  startPending: 'A start is not confirmed yet. Check it or forget it before starting again.',
  startUnconfirmed: 'Nano Cloud did not confirm the start. Check the run: sending the same start again never runs it twice.',
  startRejected: 'Nano Cloud refused to start this pipeline. Nothing was started.',
  startConflict: 'Nano Cloud did not start this pipeline because it changed. Reload it and try again.',
  retryRefused: 'This retry was refused. Whether the first attempt arrived is still unknown.',
  runAbsent: 'Nano Cloud has no run of this start yet. If it does not appear, you can forget the start.',
  forgotten: 'Forgotten here. If the request reached Nano Cloud, its effect remains.',
  stopAccepted: 'Nano Cloud accepted the stop.',
  stopRefused: 'Nano Cloud did not stop this run.',
  stopUnconfirmed: 'Nano Cloud did not confirm the stop. Refresh the run; stopping again sends the same request.',
  notFound: 'This run is no longer available.',
  revisionChanged: 'The saved version changed. Reload it and try again.',
  saveFirst: 'Save your changes first. A run uses only the saved version.',
} as const;

export type CloudGraphsCapabilityState =
  | { readonly kind: 'unread' | 'reading' }
  | { readonly kind: 'failed'; readonly copy: string }
  | { readonly kind: 'read'; readonly value: Capabilities };

/** What the person is shown besides the shared views: an English template, a server code and a tone. */
export interface CloudGraphsNotice {
  readonly template: string;
  readonly args: readonly string[];
  /** A server code (open set), shown with its generic reason; never translated by itself. */
  readonly code: string | null;
  readonly tone: 'status' | 'alert';
}

export interface CloudGraphPendingStart {
  readonly input: NanoCloudGraphStartInput;
  readonly name: string;
  readonly attempts: number;
  readonly sending: boolean;
  /** A run read did not find it yet. */
  readonly absent: boolean;
}

interface PendingStop {
  readonly input: NanoCloudGraphCommandInput;
  readonly attempts: number;
  readonly sending: boolean;
}

export interface CloudGraphStartRefusal {
  readonly draftId: string;
  readonly revision: number;
  readonly code: string;
  readonly refusals: readonly Refusal[];
}

/** The start form's frozen subject: exactly the saved revision the person confirmed. */
export interface CloudGraphStartForm {
  readonly draftId: string;
  readonly revision: number;
  readonly name: string;
  readonly inputs: readonly PipelineInput[];
}

export interface CloudGraphsOptions {
  /** Mints run and command ids; tests pass a deterministic one. */
  readonly mint?: () => string;
  /**
   * Builds the editor model. The cloud editor keeps no block positions on
   * this computer (`storageScope: null`, the shared editor's explicit
   * opt-out), so nothing of one profile's layout reaches another.
   */
  readonly editor?: (owner: CloudGraphOwner, port: NanoCloudGraphsPort) => PortableGraphDraft;
}

interface Scope {
  readonly id: string;
  readonly revision: number | null;
  readonly dirty: boolean;
}

const mayRun = (run: GraphCloudRunV1 | null): boolean => run !== null && (run.status === 'running' || run.status === 'uncertain');

/** The creation profile of new steps, exactly as the web panel derives it (`HermesGraphPanel.razor.cs`). */
export function cloudCreationProfileOf(capabilities: Capabilities | null): GraphCreationProfile | null {
  if (capabilities === null || capabilities.kind !== 'available') return null;
  // The offers are the server's (`HermesGraphCapabilities`); the shared view does not name them.
  const offered = capabilities as unknown as {
    readonly defaultProfile?: { readonly harness: string; readonly permissionMode: string; readonly model: string } | null;
    readonly profiles?: readonly { readonly harness: string; readonly permissionModes: readonly string[]; readonly models: readonly string[] }[];
  };
  const profile = offered.defaultProfile;
  if (profile == null || !Array.isArray(offered.profiles)) return null;
  const offer = offered.profiles.find((item) => item.harness === profile.harness
    && item.permissionModes.includes(profile.permissionMode) && item.models.includes(profile.model));
  if (offer === undefined) return null;
  try {
    return checkedCreationProfile({ harness: profile.harness, permissionMode: profile.permissionMode, model: profile.model, models: offer.models } as GraphCreationProfile);
  } catch {
    return null;
  }
}

/** The shared editor without local block positions (see `CloudGraphsOptions.editor`). */
function cloudEditor(owner: CloudGraphOwner, port: NanoCloudGraphsPort): PortableGraphDraft {
  return new PortableGraphDraft(cloudGraphPersistence(port, owner), null, null);
}

export class CloudGraphs {
  /** The one editor model of this owner; replaced only by an explicit discard. */
  editor = $state.raw<PortableGraphDraft>(undefined as unknown as PortableGraphDraft);
  capabilities = $state.raw<CloudGraphsCapabilityState>({ kind: 'unread' });
  scope = $state.raw<Scope | null>(null);
  runs = $state.raw<readonly GraphCloudRunV1[]>([]);
  runsLoading = $state(false);
  runsError = $state.raw<string | null>(null);
  root = $state.raw<GraphCloudRunV1 | null>(null);
  descendants = $state.raw<readonly GraphCloudRunV1[]>([]);
  results = $state.raw<readonly GraphCloudResultV1[]>([]);
  /**
   * Results of the shown top-level run's own steps, read on request. This host presents them itself
   * (ADR-089): the shared view's `results` carry nested steps only, so these never reach it.
   */
  rootResults = $state.raw<readonly GraphCloudResultV1[]>([]);
  preflight = $state.raw<GraphCloudPreflightV1 | null>(null);
  disconnected = $state(false);
  /** A start or stop request of this window is in flight; reads never set it. */
  busy = $state(false);
  pendingStart = $state.raw<CloudGraphPendingStart | null>(null);
  pendingStops = $state.raw<ReadonlyMap<string, PendingStop>>(new Map());
  startRefusal = $state.raw<CloudGraphStartRefusal | null>(null);
  notice = $state.raw<CloudGraphsNotice | null>(null);

  private shown = false;
  private closed = false;
  private generation = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly mint: () => string;
  private readonly makeEditor: (owner: CloudGraphOwner, port: NanoCloudGraphsPort) => PortableGraphDraft;

  constructor(
    private readonly port: NanoCloudGraphsPort,
    private readonly owner: CloudGraphOwner,
    options: CloudGraphsOptions = {},
  ) {
    this.mint = options.mint ?? createNanoCloudGraphIdentity;
    this.makeEditor = options.editor ?? cloudEditor;
    this.editor = this.makeEditor(owner, port);
  }

  // ---- lifecycle -----------------------------------------------------------------

  get dirty(): boolean {
    return !this.closed && this.editor.dirty;
  }

  /** Whether the pipelines are on screen: only then capabilities are read and a running run is followed. */
  setShown(shown: boolean): void {
    if (this.closed || shown === this.shown) return;
    this.shown = shown;
    if (shown) this.reveal();
    else this.unschedule();
  }

  /** Reads what the screen needs once (again after a failure or on Refresh); never starts anything. */
  reveal(): void {
    if (this.closed || !this.shown) return;
    if (this.capabilities.kind === 'unread' || this.capabilities.kind === 'failed') void this.readCapabilities();
    this.schedule();
  }

  /** The owner ended (another location, account, profile or family set): nothing is sent or applied later. */
  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.unschedule();
    this.editor.dispose();
  }

  /**
   * Leaves the open draft without saving (the person chose Discard): a fresh
   * editor model of the same owner; nothing is sent and nothing is deleted.
   */
  discard(): void {
    if (this.closed || this.editor.busy) return;
    const previous = this.editor;
    this.editor = this.makeEditor(this.owner, this.port);
    this.editor.setCreationProfile(this.creationProfile());
    previous.dispose();
    this.enterScope(null);
  }

  // ---- capabilities ---------------------------------------------------------------

  async readCapabilities(): Promise<void> {
    if (this.closed || this.capabilities.kind === 'reading') return;
    this.capabilities = { kind: 'reading' };
    try {
      const answer = await ownedCall(this.owner, (fence) => this.port.capabilities(fence));
      if (this.closed) return;
      this.capabilities = { kind: 'read', value: answer.capabilities };
      // A changed route policy or model grant drops an earlier check.
      this.preflight = null;
      this.editor.setCreationProfile(this.creationProfile());
    } catch (error) {
      if (!this.closed) this.capabilities = { kind: 'failed', copy: failureCopy(error) };
    }
  }

  private creationProfile(): GraphCreationProfile | null {
    return cloudCreationProfileOf(this.capabilities.kind === 'read' ? this.capabilities.value : null);
  }

  /** The location can run pipelines now, as its owner said. */
  get runnable(): boolean {
    return this.capabilities.kind === 'read' && this.capabilities.value.kind === 'available';
  }

  /** The kernel protocol new runs are created on (1 or 2); null before it is read or when unavailable. */
  get kernelProtocol(): number | null {
    if (this.capabilities.kind !== 'read' || this.capabilities.value.kind !== 'available') return null;
    const value = (this.capabilities.value as GraphCloudCapabilitiesV1).kernelProtocol;
    return typeof value === 'number' ? value : null;
  }

  // ---- scope ----------------------------------------------------------------------

  /** The editor's draft state (`GraphEditor` `onDraftState`): another draft or revision is another scope. */
  draftChanged(state: GraphEditorDraftState): void {
    if (this.closed) return;
    const current = this.scope;
    if (current !== null && current.id === state.id && current.revision === state.revision) {
      if (current.dirty !== state.dirty) {
        this.scope = { id: state.id, revision: state.revision, dirty: state.dirty };
        // Any edit drops the check of the saved revision.
        if (state.dirty) this.preflight = null;
      }
      return;
    }
    this.enterScope({ id: state.id, revision: state.revision, dirty: state.dirty });
  }

  private enterScope(scope: Scope | null): void {
    this.generation += 1;
    this.scope = scope;
    this.runs = [];
    this.runsError = null;
    this.runsLoading = false;
    this.root = null;
    this.descendants = [];
    this.results = [];
    this.rootResults = [];
    this.preflight = null;
    this.disconnected = false;
    if (this.notice?.tone === 'status') this.notice = null;
    this.unschedule();
    if (scope !== null && scope.revision !== null) void this.refreshRuns();
  }

  private sameScope(generation: number): boolean {
    return !this.closed && this.generation === generation;
  }

  private say(template: string, tone: CloudGraphsNotice['tone'], code: string | null = null, args: readonly string[] = []): void {
    if (!this.closed) this.notice = { template, args, code, tone };
  }

  dismissNotice(): void {
    this.notice = null;
  }

  // ---- runs -----------------------------------------------------------------------

  /** Refresh: the capabilities and the runs of the shown saved draft. */
  async refresh(): Promise<void> {
    if (this.closed) return;
    await Promise.all([this.readCapabilities(), this.refreshRuns()]);
  }

  async refreshRuns(): Promise<void> {
    const scope = this.scope;
    if (this.closed || scope === null || scope.revision === null) return;
    const generation = this.generation;
    this.runsLoading = true;
    this.runsError = null;
    try {
      const answer = await ownedCall(this.owner, (fence) => this.port.runs(fence, scope.id));
      if (!this.sameScope(generation)) return;
      const previous = new Map(this.runs.map((run) => [run.id, run]));
      // A list read older than a run this window already has never takes that run back.
      this.runs = answer.runs.map((run) => {
        const known = previous.get(run.id);
        return known !== undefined && known.revision > run.revision ? known : run;
      });
      this.settleListedStart();
      const selected = this.root === null ? (this.runs[0] ?? null) : (this.runs.find((run) => run.id === this.root?.id) ?? null);
      if (selected === null) this.selectRoot(null);
      else if (selected.id !== this.root?.id) this.selectRoot(selected);
      else this.adopt(selected);
      this.disconnected = false;
      // The list may come without a usage summary: one read of the selected run brings it.
      if (this.root !== null && this.root.usage === undefined && !mayRun(this.root)) void this.readRoot(generation);
    } catch (error) {
      if (this.sameScope(generation)) this.runsError = failureCopy(error);
    } finally {
      if (this.sameScope(generation)) this.runsLoading = false;
    }
  }

  /** A listed run of a pending start proves that the start was accepted. */
  private settleListedStart(): void {
    const pending = this.pendingStart;
    if (pending === null || pending.sending) return;
    const { runId, draftId, draftRevision } = pending.input;
    if (this.runs.some((run) => run.id === runId && run.draftId === draftId && run.draftRevision === draftRevision)) {
      this.pendingStart = null;
      this.say(CLOUD_GRAPHS_COPY.startConfirmed, 'status');
    }
  }

  /** Shows another top-level run of the shown draft. */
  selectRun(runId: string): void {
    if (this.closed) return;
    const run = this.runs.find((item) => item.id === runId);
    if (run === undefined || run.id === this.root?.id) return;
    this.selectRoot(run);
    if (run.usage === undefined || mayRun(run)) void this.readRoot(this.generation);
  }

  private selectRoot(run: GraphCloudRunV1 | null): void {
    this.root = run;
    this.descendants = [];
    this.results = [];
    this.rootResults = [];
    this.disconnected = false;
    this.schedule();
  }

  /** A newer run revision replaces the shown one; a usage summary is kept only for the same revision. */
  private adopt(run: GraphCloudRunV1): void {
    const index = this.runs.findIndex((item) => item.id === run.id);
    const known = index < 0 ? undefined : this.runs[index];
    const current = this.root?.id === run.id ? this.root : known;
    if (current !== undefined && current !== null && current.revision > run.revision) return;
    const kept = run.usage === undefined && current !== undefined && current !== null && current.revision === run.revision && current.usage !== undefined
      ? { ...run, usage: current.usage }
      : run;
    if (run.parentRunId == null && run.draftId === this.scope?.id) {
      this.runs = index < 0 ? [kept, ...this.runs] : this.runs.map((item, at) => (at === index ? kept : item));
    }
    if (this.root?.id === run.id) this.root = kept;
    this.schedule();
  }

  /** One read of the selected top-level run (Refresh run, usage, a poll). */
  async readRoot(generation: number = this.generation, poll = false): Promise<void> {
    const root = this.root;
    if (!this.sameScope(generation) || root === null) return;
    try {
      const answer = await ownedCall(this.owner, (fence) => this.port.run(fence, root.id));
      if (!this.sameScope(generation) || this.root?.id !== root.id) return;
      this.disconnected = false;
      if (answer.run === null) {
        this.runs = this.runs.filter((run) => run.id !== root.id);
        this.selectRoot(null);
        this.say(CLOUD_GRAPHS_COPY.notFound, 'alert');
        return;
      }
      this.adopt(answer.run);
    } catch (error) {
      if (!this.sameScope(generation) || this.root?.id !== root.id) return;
      if (poll) this.disconnected = true;
      else this.say(failureCopy(error), 'alert');
    }
  }

  private schedule(): void {
    this.unschedule();
    if (this.closed || !this.shown || !mayRun(this.root)) return;
    const generation = this.generation;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.readRoot(generation, true).finally(() => {
        if (this.sameScope(generation) && this.timer === undefined) this.schedule();
      });
    }, CLOUD_GRAPH_POLL_MS);
  }

  private unschedule(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  // ---- the shared run view --------------------------------------------------------

  /** The state `projectExecution` reads; a plain, detached snapshot. Null while no draft is shown. */
  get executionState(): GraphExecutionStateV1 | null {
    const scope = this.scope;
    if (this.closed || scope === null) return null;
    const capabilities: GraphCloudCapabilitiesV1 | null = this.capabilities.kind === 'read' ? this.capabilities.value : null;
    return {
      protocol: 1,
      draftId: scope.id,
      draftRevision: scope.dirty ? null : scope.revision,
      capabilities,
      preflight: scope.dirty ? null : this.preflight,
      root: this.root,
      descendants: this.descendants,
      results: this.results,
      busy: this.busy,
      // Reads are never `pending`: Stop must stay available while a run is read.
      pending: false,
      disconnected: this.disconnected,
    };
  }

  /** An action of the shared run view, checked again against this owner and scope. Throws when unconfirmed. */
  async act(action: GraphExecutionActionV1): Promise<void> {
    if (this.closed) throw new NanoCloudGraphsOperationError('stale-fence');
    switch (action.type) {
      case 'preflight': return this.check(action.draftId, action.draftRevision);
      case 'child': return this.readChild(action.rootId, action.runId, action.stepId, action.childRunId);
      case 'result': return this.readResult(action.rootId, action.runId, action.stepId, action.taskRevision);
      case 'cancel': return this.stop(action.rootId, action.expectedRevision);
      default: {
        const exhaustive: never = action;
        return exhaustive;
      }
    }
  }

  /** The owner's admission of the shown SAVED revision; nothing is started. */
  private async check(draftId: string, revision: number): Promise<void> {
    const scope = this.scope;
    if (scope === null || scope.dirty || scope.id !== draftId || scope.revision !== revision) throw new Error(CLOUD_GRAPHS_COPY.revisionChanged);
    const generation = this.generation;
    const answer = await ownedCall(this.owner, (fence) => this.port.preflight(fence, draftId, revision));
    if (!this.sameScope(generation) || this.scope?.dirty !== false) return;
    this.preflight = answer.preflight;
  }

  private async readChild(rootId: string, parentId: string, stepId: string, childRunId: string): Promise<void> {
    const generation = this.generation;
    if (this.root?.id !== rootId) return;
    const answer = await ownedCall(this.owner, (fence) => this.port.run(fence, childRunId));
    if (!this.sameScope(generation) || this.root?.id !== rootId) return;
    const child = answer.run;
    if (child === null) {
      this.say(CLOUD_GRAPHS_COPY.notFound, 'alert');
      return;
    }
    // The view follows only a confirmed edge; anything else is not shown.
    if (child.id !== childRunId || child.parentRunId !== parentId || child.parentStepId !== stepId) throw new NanoCloudGraphsOperationError('invalid-answer');
    this.descendants = [...this.descendants.filter((run) => run.id !== child.id), child];
  }

  private async readResult(rootId: string, runId: string, stepId: string, taskRevision: number): Promise<void> {
    const generation = this.generation;
    if (this.root?.id !== rootId) return;
    const answer = await ownedCall(this.owner, (fence) => this.port.result(fence, runId, stepId, taskRevision));
    if (!this.sameScope(generation) || this.root?.id !== rootId) return;
    const result = answer.result;
    if (result === null) {
      this.say(CLOUD_GRAPHS_COPY.notFound, 'alert');
      return;
    }
    this.results = [
      ...this.results.filter((item) => !(item.runId === runId && item.stepId === stepId && item.taskRevision === taskRevision)),
      result,
    ];
  }

  /**
   * The result of one of the shown top-level run's own steps, on the person's request only (never polled or
   * repeated). Asked only for a step that reports a result at exactly this revision. Throws when unconfirmed;
   * an answer or a failure of a read issued for an earlier scope or another shown run is dropped silently.
   */
  async readRootResult(runId: string, stepId: string, taskRevision: number): Promise<void> {
    const root = this.root;
    if (this.closed || root === null || root.id !== runId) return;
    const task = root.tasks.find((item) => item.stepId === stepId);
    if (task === undefined || task.revision !== taskRevision || taskRevision < 1 || task.resultAvailable !== true
      || (task.status !== 'succeeded' && task.status !== 'awaitingApproval')) return;
    const generation = this.generation;
    let answer: Answers['result'];
    try {
      answer = await ownedCall(this.owner, (fence) => this.port.result(fence, runId, stepId, taskRevision));
    } catch (error) {
      if (!this.sameScope(generation) || this.root?.id !== runId) return;
      throw error;
    }
    if (!this.sameScope(generation) || this.root?.id !== runId) return;
    const result = answer.result;
    if (result === null) {
      this.say(CLOUD_GRAPHS_COPY.notFound, 'alert');
      return;
    }
    if (result.runId !== runId || result.stepId !== stepId || result.taskRevision !== taskRevision) {
      throw new NanoCloudGraphsOperationError('invalid-answer');
    }
    this.rootResults = [
      ...this.rootResults.filter((item) => !(item.stepId === stepId && item.taskRevision === taskRevision)),
      result,
    ];
  }

  // ---- stop -------------------------------------------------------------------------

  /** A stop of this top-level run is waiting for an outcome this window does not know. */
  stopPending(rootId: string): boolean {
    return this.pendingStops.has(rootId);
  }

  /**
   * Stops the shown top-level run on the revision the person saw. A stop of
   * unknown outcome is sent again with its frozen identity, never a new one.
   * Throws when the outcome is unknown, so the shared view says so.
   */
  async stop(rootId: string, expectedRevision: number): Promise<void> {
    const root = this.root;
    if (this.closed || root === null || root.id !== rootId || root.parentRunId != null) return;
    let pending = this.pendingStops.get(rootId);
    if (pending?.sending) return;
    if (pending === undefined) {
      pending = Object.freeze({
        input: Object.freeze({ runId: rootId, commandId: this.mint(), expectedRevision, action: 'cancel' as const }),
        attempts: 0,
        sending: false,
      });
    }
    const attempt = pending.attempts + 1;
    this.setStop(rootId, Object.freeze({ ...pending, attempts: attempt, sending: true }));
    this.busy = true;
    const frozen = pending.input;
    let answer: CommandAnswer | undefined;
    let failure: unknown;
    try {
      answer = await ownedCall(this.owner, (fence) => this.port.command(fence, frozen));
    } catch (error) {
      failure = error;
    } finally {
      this.busy = false;
    }
    if (this.closed) return;
    if (answer !== undefined) {
      switch (answer.outcome) {
        case 'accepted':
          this.setStop(rootId, undefined);
          this.adopt(answer.run);
          this.say(CLOUD_GRAPHS_COPY.stopAccepted, 'status');
          // A receipt carries no usage summary; a settled run is not polled, so read it once.
          if (!mayRun(answer.run)) void this.readRoot();
          return;
        // The owner keeps a receipt of every decided outcome of a command: these settle it.
        case 'rejected':
        case 'conflict':
          this.setStop(rootId, undefined);
          this.say(CLOUD_GRAPHS_COPY.stopRefused, 'alert', answer.code);
          return;
        case 'not-found':
          this.setStop(rootId, undefined);
          this.say(CLOUD_GRAPHS_COPY.notFound, 'alert');
          return;
        case 'unconfirmed':
          break;
        default: {
          const exhaustive: never = answer;
          return exhaustive;
        }
      }
    } else if (attempt === 1 && refusedForCertain(failure)) {
      this.setStop(rootId, undefined);
      this.say(failureCopy(failure), 'alert');
      return;
    }
    this.setStop(rootId, Object.freeze({ input: frozen, attempts: attempt, sending: false }));
    this.say(CLOUD_GRAPHS_COPY.stopUnconfirmed, 'alert');
    throw new Error(CLOUD_GRAPHS_COPY.stopUnconfirmed);
  }

  private setStop(rootId: string, value: PendingStop | undefined): void {
    const next = new Map(this.pendingStops);
    if (value === undefined) next.delete(rootId);
    else next.set(rootId, value);
    this.pendingStops = next;
  }

  // ---- start ------------------------------------------------------------------------

  /** Why a start cannot be offered now; null when it can. English source strings. */
  get startBlocked(): string | null {
    const scope = this.scope;
    if (this.closed) return CLOUD_GRAPHS_COPY.revisionChanged;
    if (scope === null || scope.revision === null || scope.dirty || this.editor.dirty) return CLOUD_GRAPHS_COPY.saveFirst;
    if (this.pendingStart !== null) return CLOUD_GRAPHS_COPY.startPending;
    return null;
  }

  /** The saved revision the start form is opened for; undefined when no start can be offered. */
  startForm(): CloudGraphStartForm | undefined {
    const scope = this.scope;
    if (!this.runnable || this.busy || this.editor.busy || this.startBlocked !== null || scope === null || scope.revision === null) return undefined;
    if (this.editor.graph.id !== scope.id) return undefined;
    return Object.freeze({
      draftId: scope.id,
      revision: scope.revision,
      name: this.editor.graph.name,
      inputs: Object.freeze([...(this.editor.graph.inputs ?? [])]),
    });
  }

  /**
   * The person confirmed the start form: one start of exactly that saved
   * revision with these values, a new identity sent once. False when the
   * form no longer describes what is shown (nothing was sent).
   */
  async start(form: CloudGraphStartForm, values: Readonly<Record<string, RunInputValue>>): Promise<boolean> {
    const scope = this.scope;
    if (this.closed || !this.runnable || this.busy || this.pendingStart !== null || scope === null
      || scope.dirty || this.editor.dirty || scope.id !== form.draftId || scope.revision !== form.revision) {
      this.say(this.pendingStart !== null ? CLOUD_GRAPHS_COPY.startPending : CLOUD_GRAPHS_COPY.revisionChanged, 'alert');
      return false;
    }
    const input: NanoCloudGraphStartInput = Object.freeze({
      runId: this.mint(),
      commandId: this.mint(),
      draftId: form.draftId,
      draftRevision: form.revision,
      inputs: Object.freeze({ ...values }),
    });
    this.startRefusal = null;
    this.pendingStart = Object.freeze({ input, name: form.name, attempts: 0, sending: false, absent: false });
    await this.attemptStart();
    return true;
  }

  /** Sends the pending start again: the identical request. */
  async retryStart(): Promise<void> {
    if (this.closed || this.busy || this.pendingStart === null || this.pendingStart.sending) return;
    await this.attemptStart();
  }

  /** Reads the pending start's run: a run found proves the start; none found yet proves nothing. */
  async inspectStart(): Promise<void> {
    const pending = this.pendingStart;
    if (this.closed || pending === null || pending.sending) return;
    try {
      const answer = await ownedCall(this.owner, (fence) => this.port.run(fence, pending.input.runId));
      if (this.closed || this.pendingStart?.input !== pending.input) return;
      const run = answer.run;
      if (run !== null && run.draftId === pending.input.draftId && run.draftRevision === pending.input.draftRevision) {
        this.pendingStart = null;
        this.say(CLOUD_GRAPHS_COPY.startConfirmed, 'status');
        if (run.draftId === this.scope?.id) {
          this.adopt(run);
          this.selectRoot(this.runs.find((item) => item.id === run.id) ?? run);
        }
        return;
      }
      this.pendingStart = Object.freeze({ ...pending, absent: true });
      this.say(CLOUD_GRAPHS_COPY.runAbsent, 'status');
    } catch (error) {
      if (!this.closed) this.say(failureCopy(error), 'alert');
    }
  }

  /** Forgets the pending start here, only after the person confirmed; its effect, if any, remains. */
  forgetStart(): void {
    if (this.closed || this.pendingStart === null || this.pendingStart.sending) return;
    this.pendingStart = null;
    this.say(CLOUD_GRAPHS_COPY.forgotten, 'status');
  }

  private async attemptStart(): Promise<void> {
    const pending = this.pendingStart;
    if (pending === null || pending.sending) return;
    const attempt = pending.attempts + 1;
    const frozen = pending.input;
    this.pendingStart = Object.freeze({ ...pending, attempts: attempt, sending: true, absent: false });
    this.busy = true;
    let answer: StartAnswer | undefined;
    let failure: unknown;
    try {
      answer = await ownedCall(this.owner, (fence) => this.port.start(fence, frozen));
    } catch (error) {
      failure = error;
    } finally {
      this.busy = false;
    }
    if (this.closed || this.pendingStart?.input !== frozen) return;
    const keep = (template: string, code: string | null): void => {
      this.pendingStart = Object.freeze({ input: frozen, name: pending.name, attempts: attempt, sending: false, absent: false });
      this.say(template, 'alert', code);
    };
    if (answer === undefined) {
      // A refusal proves nothing about an earlier attempt of the same identity.
      if (attempt === 1 && refusedForCertain(failure)) {
        this.pendingStart = null;
        this.say(failureCopy(failure), 'alert');
      } else if (attempt > 1 && refusedForCertain(failure)) keep(CLOUD_GRAPHS_COPY.retryRefused, failure.code);
      else keep(CLOUD_GRAPHS_COPY.startUnconfirmed, null);
      return;
    }
    switch (answer.outcome) {
      case 'accepted': {
        this.pendingStart = null;
        this.say(CLOUD_GRAPHS_COPY.startAccepted, 'status', null, [pending.name]);
        const run = answer.run;
        if (run.draftId === this.scope?.id) {
          this.adopt(run);
          this.selectRoot(this.runs.find((item) => item.id === run.id) ?? run);
        }
        return;
      }
      // The owner keeps receipts only of accepted starts: a retry's refusal does not settle the first attempt.
      case 'rejected':
        if (attempt > 1) return keep(CLOUD_GRAPHS_COPY.retryRefused, answer.code);
        this.pendingStart = null;
        this.startRefusal = { draftId: frozen.draftId, revision: frozen.draftRevision, code: answer.code, refusals: answer.refusals };
        this.say(CLOUD_GRAPHS_COPY.startRejected, 'alert', answer.code);
        return;
      case 'conflict':
        if (attempt > 1) return keep(CLOUD_GRAPHS_COPY.retryRefused, answer.code);
        this.pendingStart = null;
        this.say(CLOUD_GRAPHS_COPY.startConflict, 'alert', answer.code);
        return;
      case 'unconfirmed':
        return keep(CLOUD_GRAPHS_COPY.startUnconfirmed, null);
      default: {
        const exhaustive: never = answer;
        return exhaustive;
      }
    }
  }
}
