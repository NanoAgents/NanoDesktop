import type { GraphCreationProfile, GraphDraftPersistence, GraphDraftSnapshot, GraphDraftSummary, GraphEditorDraftState } from '../../../../../contracts/graph-drafts-v1';
import { checkedCreationProfile, cloudProfile } from './cloudCreationProfile';
import type { GraphCanvasController } from '../../app/pipelines/canvas/graphCanvasController';
import { inputNameFrom } from '../../app/pipelines/inputs/runInputs';
import {
  emptyGraph, graphIssues, newGraphNode, type AgentGraph, type ConnectionKind, type GraphIssue, type GraphLayout, type GraphNode,
} from '../../features/orchestration/agentGraph';
import {
  forgetBlockPositions, freeStepPosition, readBlockPositions, resetBlockPositions, withBlockPositions, writeBlockPositions,
} from '../../features/orchestration/graphBlocks';
import { autoLayout, edgeKey, syncRouterInputs } from '../../features/orchestration/graphCanvasEditing';
import { connectAgents, connectRoute } from '../../features/orchestration/graphConnections';
import { GraphHistory } from '../../features/orchestration/graphHistory';
import { graphToSystemFile, parseSystemFile, serializeSystemFile, systemFileToGraph } from '../../features/orchestration/systemFile';
import { MAX_PIPELINE_OUTPUTS, SUBPIPELINE_ISSUES, type SubpipelineInfo } from '../../host-api/subpipelines';

// ---- where the Start/Output block places are kept ---------------------------
//
// The places of the Start and Output blocks are the only thing this editor
// keeps outside its instance: rebuildable coordinates keyed by graph id, never
// the document, a name, a task, a header or an account value.
//
// - Omitted (`undefined`): the historic shared `'portable'` scope. The web
//   island and every existing caller keep exactly this behaviour.
// - `null`: protected, nothing on disk. Places live only in this instance and
//   are dropped with it.
// - A scope from `graphBlockStorageScope`: protected, kept on disk under an
//   opaque partition the caller derived for one account, workspace and profile.
//
// In both protected modes `dispose()` also clears everything the instance
// shows, so a retired owner leaves no graph, list, error or pending text.

/** The historic scope of the shared editor; only an omitted parameter selects it. */
const SHARED_BLOCK_SCOPE = 'portable';
/** An opaque partition: base64url-like, at least 128 bits, no '.', '@' or spaces (so no raw e-mail, name or URL). */
const PARTITION = /^[A-Za-z0-9_-]{22,128}$/;
/** Graph ids written into a partition key; anything else stays in memory. */
const SAFE_GRAPH_ID = /^[A-Za-z0-9_-]{1,128}$/;

const issuedScopes = new WeakMap<object, string>();

/**
 * An issued, validated partition. Only `graphBlockStorageScope` creates one;
 * any other object (a copy, a structural look-alike) is treated as `null`.
 */
export class GraphBlockStorageScope {
  readonly kind = 'graph-block-partition' as const;
  private constructor() { Object.freeze(this); }
  /** Same as `graphBlockStorageScope`. */
  static issue(partition: unknown): GraphBlockStorageScope | null {
    if (typeof partition !== 'string' || !PARTITION.test(partition)) return null;
    const scope = new GraphBlockStorageScope();
    issuedScopes.set(scope, `${SHARED_BLOCK_SCOPE}~${partition}`);
    return scope;
  }
}

/**
 * A disk partition for block places, or `null` (nothing on disk) when the
 * value is not an opaque partition. The caller must derive it from the
 * account, workspace and profile it is bound to without embedding any of them
 * in readable form; the value is written to localStorage as part of a key.
 */
export function graphBlockStorageScope(partition: unknown): GraphBlockStorageScope | null {
  return GraphBlockStorageScope.issue(partition);
}

/** Removes every block place stored under this partition (sign-out, revocation, a retired profile). */
export function forgetGraphBlockStorage(scope: GraphBlockStorageScope | null | undefined): void {
  const stored = scope ? issuedScopes.get(scope) : undefined;
  if (stored !== undefined) forgetBlockPositions(stored);
}

/** How an editor instance keeps block places; for owners and tests to assert their mode. */
export type GraphBlockStorageMode = 'shared' | 'memory' | 'partition';

type BlockStorage =
  | { readonly mode: 'shared' }
  | { readonly mode: 'memory' }
  | { readonly mode: 'partition'; readonly scope: string };

function resolveBlockStorage(value: GraphBlockStorageScope | null | undefined): BlockStorage {
  if (value === undefined) return { mode: 'shared' };
  const scope = value === null ? undefined : issuedScopes.get(value);
  // Anything that is not an issued partition fails closed to memory only.
  return scope === undefined ? { mode: 'memory' } : { mode: 'partition', scope };
}

const copyLayout = (layout: GraphLayout): GraphLayout => ({ start: { ...layout.start }, output: { ...layout.output } });

/** A document editor only: it has no native host, model catalog, execution or network dependency. */
export class PortableGraphDraft implements GraphCanvasController {
  readonly executionLocation = 'cloud-draft';
  graph = $state.raw<AgentGraph>(emptyGraph());
  summaries = $state.raw<GraphDraftSummary[]>([]);
  revision = $state<number | null>(null);
  private selectionId = $state('');
  selectedBlock = $state<'start' | 'output' | undefined>();
  get selectedId(): string { return this.selectionId; }
  set selectedId(value: string) { this.selectionId = value; this.selectedBlock = undefined; }
  selectedEdge = $state('');
  connectKind = $state<ConnectionKind>('result');
  showCollaboration = $state(true);
  busy = $state(false);
  canUndo = $state(false);
  canRedo = $state(false);
  errors = $state.raw<string[]>([]);
  notice = $state('');
  conflict = $state(false);
  saveUncertain = $state(false);
  /** Text in the advanced editor that has not yet passed the portable parser. */
  pendingDocument = $state<string | undefined>();
  issues = $state.raw<GraphIssue[]>([]);
  readonly preflight: readonly unknown[] = [];
  readonly subpipelines: ReadonlyMap<string, SubpipelineInfo> = new Map();
  private baseline = $state(JSON.stringify(this.graph));
  private history = new GraphHistory(this.graph);
  private disposed = false;
  creationProfile = $state.raw<GraphCreationProfile | null>(null);
  private readonly blockStorage: BlockStorage;
  /** Block places of saved graphs in protected modes; never shared with another instance. */
  private readonly keptBlocks = new Map<string, GraphLayout>();

  /**
   * @param storageScope Omit it (or pass `undefined`) for the historic shared
   * scope. Pass `null`, or a scope from `graphBlockStorageScope`, for an
   * account-bound owner: see the notes above `PortableGraphDraft`.
   */
  constructor(
    private readonly persistence: GraphDraftPersistence,
    profile: GraphCreationProfile | null | undefined = undefined,
    storageScope: GraphBlockStorageScope | null | undefined = undefined,
  ) {
    this.blockStorage = resolveBlockStorage(storageScope);
    this.creationProfile = checkedCreationProfile(profile);
  }

  /** `shared` only when the caller omitted the storage scope. */
  get blockStorageMode(): GraphBlockStorageMode { return this.blockStorage.mode; }

  draftState(): GraphEditorDraftState { return { id: this.graph.id, revision: this.revision, dirty: this.dirty }; }
  setCreationProfile(profile: GraphCreationProfile | null): void {
    if (!this.disposed) this.creationProfile = checkedCreationProfile(profile);
  }

  get unavailable(): boolean { return this.busy || this.disposed; }
  /** Pending JSON owns editing until explicitly applied or discarded. */
  get readOnly(): boolean { return this.unavailable || this.pendingDocument !== undefined; }
  get canReload(): boolean { return this.revision !== null || this.conflict || this.saveUncertain; }
  get dirty(): boolean { return this.pendingDocument !== undefined || JSON.stringify(this.graph) !== this.baseline; }
  get selected(): GraphNode | undefined { return this.graph.nodes.find(node => node.id === this.selectedId); }

  /**
   * Ends this instance: no late answer is applied after it. With an explicit
   * storage scope (protected mode) it also clears everything the instance
   * holds, so a retired account owner leaves nothing on screen or in memory.
   * The shared mode keeps its historic behaviour (the graph stays as it was).
   */
  dispose(): void {
    this.disposed = true;
    if (this.blockStorage.mode !== 'shared') this.clear();
  }

  private clear(): void {
    const blank = emptyGraph();
    this.graph = blank;
    this.summaries = [];
    this.revision = null;
    this.selectionId = '';
    this.selectedBlock = undefined;
    this.selectedEdge = '';
    this.history.reset(blank);
    this.canUndo = this.canRedo = false;
    this.errors = [];
    this.notice = '';
    this.conflict = false;
    this.saveUncertain = false;
    this.pendingDocument = undefined;
    this.issues = [];
    this.creationProfile = null;
    this.baseline = JSON.stringify(blank);
    this.keptBlocks.clear();
  }

  private readBlocks(id: string): GraphLayout | undefined {
    const storage = this.blockStorage;
    if (storage.mode === 'shared') return readBlockPositions(SHARED_BLOCK_SCOPE, id);
    const kept = this.keptBlocks.get(id);
    if (kept) return copyLayout(kept);
    return storage.mode === 'partition' && SAFE_GRAPH_ID.test(id) ? readBlockPositions(storage.scope, id) : undefined;
  }

  private writeBlocks(graph: AgentGraph): void {
    const storage = this.blockStorage;
    if (storage.mode === 'shared') { writeBlockPositions(SHARED_BLOCK_SCOPE, graph); return; }
    if (graph.layout) this.keptBlocks.set(graph.id, copyLayout(graph.layout));
    else this.keptBlocks.delete(graph.id);
    if (storage.mode === 'partition' && SAFE_GRAPH_ID.test(graph.id)) writeBlockPositions(storage.scope, graph);
  }

  private accept(graph: AgentGraph, revision: number | null, saved: boolean): void {
    const settled = withBlockPositions(graph);
    this.graph = settled;
    this.revision = revision;
    this.history.reset(settled);
    this.canUndo = this.canRedo = false;
    this.selectedId = this.selectedEdge = '';
    this.conflict = false;
    this.saveUncertain = false;
    this.errors = [];
    this.issues = [];
    this.notice = '';
    this.pendingDocument = undefined;
    this.baseline = saved ? JSON.stringify(settled) : '';
  }

  newDraft(): void {
    if (!this.unavailable) this.accept(emptyGraph(), null, true);
  }

  async refresh(): Promise<void> {
    try {
      const values = await this.persistence.list();
      if (!this.disposed) this.summaries = values;
    } catch {
      if (!this.disposed) this.errors = ['Could not load saved pipelines.'];
    }
  }

  private decode(snapshot: GraphDraftSnapshot, expectedId: string): AgentGraph {
    if (snapshot.contractVersion !== 1 || snapshot.id !== expectedId || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 1) {
      throw new Error('The saved pipeline has an unsupported contract.');
    }
    // The portable parser rejects unsupported fields; no partial projection is adopted.
    return { ...systemFileToGraph(parseSystemFile(snapshot.document)), id: snapshot.id };
  }

  async open(id: string): Promise<boolean> {
    if (this.unavailable) return false;
    this.busy = true;
    this.errors = [];
    try {
      const snapshot = await this.persistence.load(id);
      if (this.disposed) return false;
      if (snapshot === null) throw new Error('The saved pipeline is no longer available.');
      const graph = this.decode(snapshot, id);
      const blocks = this.readBlocks(id);
      this.accept(blocks ? { ...graph, layout: blocks } : graph, snapshot.revision, true);
      return true;
    } catch (error) {
      if (!this.disposed) this.errors = [error instanceof Error ? error.message : 'Could not load the pipeline.'];
      return false;
    } finally { this.busy = false; }
  }

  /** Import is a new unsaved identity even if the file came from an existing draft. */
  importText(text: string): boolean {
    if (this.unavailable) return false;
    try {
      const graph = systemFileToGraph(parseSystemFile(text));
      this.accept(graph, null, false);
      this.notice = 'Imported as a new draft.';
      return true;
    } catch (error) {
      this.errors = [error instanceof Error ? error.message : 'Could not import the system.'];
      return false;
    }
  }

  /** A full-document edit retains storage identity; parser failure preserves the graph. */
  applyDocument(text: string): boolean {
    if (this.unavailable) return false;
    try {
      const next = systemFileToGraph(parseSystemFile(text));
      this.commit({ ...next, id: this.graph.id, teamId: this.graph.teamId, pipelineId: this.graph.pipelineId, layout: this.graph.layout }, true);
      this.pendingDocument = undefined;
      this.errors = [];
      return true;
    } catch (error) {
      this.errors = [error instanceof Error ? error.message : 'Could not apply the document.'];
      return false;
    }
  }

  documentText(): string { return JSON.stringify(graphToSystemFile(this.graph), null, 2) + '\n'; }
  discardDocument(): void { if (!this.unavailable) this.pendingDocument = undefined; }
  exportText(): string {
    if (this.pendingDocument !== undefined && !this.applyDocument(this.pendingDocument)) {
      throw new Error(this.errors[0] ?? 'Could not validate the pipeline.');
    }
    return serializeSystemFile(this.graph);
  }

  async save(): Promise<boolean> {
    if (this.unavailable) return false;
    if (this.pendingDocument !== undefined && !this.applyDocument(this.pendingDocument)) return false;
    this.errors = [];
    this.notice = '';
    this.issues = graphIssues(this.graph);
    let document: string;
    try { document = this.exportText(); }
    catch (error) {
      this.errors = [error instanceof Error ? error.message : 'Could not validate the pipeline.'];
      return false;
    }
    const request = { contractVersion: 1 as const, id: this.graph.id, expectedRevision: this.revision, document };
    this.busy = true;
    try {
      const result = await this.persistence.save(request);
      if (this.disposed) return false;
      if (result.kind === 'conflict') {
        this.conflict = true;
        this.errors = [];
        return false;
      }
      if (result.kind === 'rejected') {
        this.errors = [result.message];
        return false;
      }
      const saved = this.decode(result.snapshot, request.id);
      if (serializeSystemFile(saved) !== document) throw new Error('The server returned a different pipeline. The local draft was kept.');
      this.revision = result.snapshot.revision;
      this.baseline = JSON.stringify(this.graph);
      this.writeBlocks(this.graph);
      this.conflict = false;
      this.saveUncertain = false;
      this.notice = 'Pipeline saved.';
      await this.refresh();
      return true;
    } catch {
      if (!this.disposed) { this.saveUncertain = true; this.errors = ['Could not confirm the save. Your draft is still open.']; }
      return false;
    } finally { this.busy = false; }
  }

  /** A conflict never changes expectedRevision; Save as new explicitly forks storage identity. */
  saveAsNew(): boolean {
    if (this.unavailable) return false;
    if (this.pendingDocument !== undefined && !this.applyDocument(this.pendingDocument)) return false;
    this.accept({ ...this.graph, id: crypto.randomUUID() }, null, false);
    return true;
  }

  private commit(next: AgentGraph, fromDocument = false): void {
    if (this.unavailable || (!fromDocument && this.pendingDocument !== undefined)) return;
    this.graph = withBlockPositions(syncRouterInputs(next));
    this.history.record(this.graph);
    this.canUndo = this.history.canUndo;
    this.canRedo = this.history.canRedo;
    this.notice = '';
    this.issues = graphIssues(this.graph);
  }

  rename(name: string): void { this.commit({ ...this.graph, name }); }
  updateNode(id: string, change: Partial<GraphNode>): void {
    this.commit({ ...this.graph, nodes: this.graph.nodes.map(node => node.id === id ? { ...node, ...change } : node) });
  }
  addAgent(position: { x: number; y: number }): void {
    if (this.readOnly) return;
    const node = newGraphNode(this.graph.nodes.length);
    if (this.creationProfile) node.profile = cloudProfile(node.profile, this.creationProfile);
    Object.assign(node, freeStepPosition(this.graph, { x: Math.max(0, Math.round(position.x)), y: Math.max(0, Math.round(position.y)) }));
    this.commit({ ...this.graph, nodes: [...this.graph.nodes, node] });
    this.selectedId = node.id;
  }
  nodeProblems(id: string): GraphIssue[] { return this.issues.filter(issue => issue.nodeIds.includes(id)); }
  connect(source: string, target: string, sourceHandle: string | null | undefined): string | undefined {
    if (this.readOnly) return undefined;
    const branch = sourceHandle?.startsWith('branch:') ? sourceHandle.slice('branch:'.length) : undefined;
    const result = branch ? connectRoute(this.graph, source, target, branch) : connectAgents(this.graph, source, target, this.connectKind, 'forward');
    if (result.error) return result.error;
    this.commit({ ...this.graph, edges: result.edges });
    return undefined;
  }
  connectOutput(source: string): string | undefined {
    if (this.readOnly) return undefined;
    if (this.connectKind !== 'result') return 'Only result connections can connect to Output.';
    const node = this.graph.nodes.find(item => item.id === source);
    if (!node) return 'Choose a source step for Output.';
    if (node.kind === 'router') return 'A router exposes branch routes, not a result output.';
    if (node.executionMode === 'callable') return 'Callable agents exchange results through their caller, not pipeline dependencies.';
    const outputs = this.graph.outputs ?? [];
    if (outputs.some(output => output.sourceStepId === source)) return undefined;
    if (outputs.length >= MAX_PIPELINE_OUTPUTS) return SUBPIPELINE_ISSUES.outputs;
    const name = inputNameFrom('result', new Set(outputs.map(output => output.name)));
    this.commit({ ...this.graph, outputs: [...outputs, { name, kind: 'text', sourceStepId: source }] });
    return undefined;
  }
  removeSelection(nodeIds: readonly string[], edgeKeys: readonly string[], outputSources: readonly string[] = []): void {
    if (!nodeIds.length && !edgeKeys.length && !outputSources.length) return;
    const nodes = new Set(nodeIds), edges = new Set(edgeKeys), sources = new Set(outputSources);
    const outputs = (this.graph.outputs ?? []).filter(output => !sources.has(output.sourceStepId));
    this.commit({
      ...this.graph,
      nodes: this.graph.nodes.filter(node => !nodes.has(node.id)),
      edges: this.graph.edges.filter(edge => !nodes.has(edge.from) && !nodes.has(edge.to) && !edges.has(edgeKey(edge))),
      ...(sources.size ? { outputs: outputs.length ? outputs : undefined } : {}),
    });
    if (nodes.has(this.selectedId)) this.selectedId = '';
    if (edges.has(this.selectedEdge)) this.selectedEdge = '';
  }
  movedNodes(moves: readonly { id: string; x: number; y: number }[], blocks: Partial<GraphLayout> | undefined = undefined): void {
    const byId = new Map(moves.map(move => [move.id, move]));
    let changed = false;
    const nodes = this.graph.nodes.map(node => {
      const move = byId.get(node.id);
      if (!move) return node;
      const x = Math.max(0, Math.round(move.x)), y = Math.max(0, Math.round(move.y));
      if (x === node.x && y === node.y) return node;
      changed = true;
      return { ...node, x, y };
    });
    const current = this.graph.layout;
    let layout = current;
    if (current && blocks) {
      const round = (place: { x: number; y: number }) => ({ x: Math.round(place.x), y: Math.round(place.y) });
      const start = blocks.start ? round(blocks.start) : current.start;
      const output = blocks.output ? round(blocks.output) : current.output;
      if (start.x !== current.start.x || start.y !== current.start.y || output.x !== current.output.x || output.y !== current.output.y) {
        layout = { start, output };
        changed = true;
      }
    }
    if (changed) this.commit({ ...this.graph, nodes, layout });
  }
  arrange(heights: ReadonlyMap<string, number>): void { this.commit(resetBlockPositions(autoLayout(this.graph, heights))); }
  undo(): void {
    if (this.readOnly) return;
    const next = this.history.undo();
    if (next) this.graph = next;
    this.canUndo = this.history.canUndo; this.canRedo = this.history.canRedo;
    this.issues = graphIssues(this.graph);
  }
  redo(): void {
    if (this.readOnly) return;
    const next = this.history.redo();
    if (next) this.graph = next;
    this.canUndo = this.history.canUndo; this.canRedo = this.history.canRedo;
    this.issues = graphIssues(this.graph);
  }
}
