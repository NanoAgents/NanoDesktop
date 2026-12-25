/**
 * Application state for the workbench shell: native catalog, session
 * snapshots, selection/routing, drafts and host actions.
 *
 * The algorithms for snapshot acceptance, event gaps and close reconciliation
 * are the ones proven in the previous shell (see features/workspace/workspaceState.ts);
 * this store adds per-frame event batching so streaming no longer re-renders
 * the whole transcript for every token.
 */
import { SWARM_RUN_PREFIX } from '../../../../contracts/swarm-v1';
import { projectsHost as host } from '../host-api/projectsClient';
import { SvelteMap } from 'svelte/reactivity';
import type { Preferences, ProjectSummary } from '../host-api/types';
import { composerRequest } from '../host-api/composerClient';
import type { ComposerImage } from '../host-api/composerInputsClient';
import { runtimeSettings } from '../host-api/runtimeSettings';
import { workspaceModel } from '../host-api/harnessModels';
import { deleteWorkspaceSession } from '../host-api/workspaceLifecycle';
import { harnessRegistryHost } from '../host-api/harnessRegistry';
import { fusionHost } from '../host-api/fusionClient';
import { staleTurn, stopUnavailable, stopWorkTurn, unknownStop, updateForStop } from '../host-api/workStopClient';
import { fusionMembership } from './fusion/fusionMembership.svelte';
import { marks } from './marks/marks.svelte';
import { lazyPipelines } from './chatPipelines/lazyPipelines.svelte';
/** Fusion's own words for its refusals load with the first one. */
const fusionErrorText = async (error: unknown) => (await import('./fusion/fusionCopy')).fusionErrorText(error);
import {
  workspaceHost,
  WorkspaceOperationError,
  type SessionSnapshot,
  type WorkspaceCatalog,
  type WorkspaceEvent,
  type WorkspaceResult,
} from '../host-api/workspaceClient';
import type {
  ApprovalDecision,
  HarnessKind,
  PermissionMode,
  WorkspaceApproval,
  WorkspaceModel,
  WorkspaceSession,
  WorkspaceSummary,
} from '../../../../contracts/workspace-v15';
import {
  acceptWorkspaceSnapshot,
  applyWorkspaceEvent,
  mergeCatalogSession,
  protectClosedCatalogSessions,
  resolveCloseAfterCatalog,
  sortedSessions,
} from '../features/workspace/workspaceState';
import { rememberHarnessNames } from './harnessMeta';
import { newChatPlacement, type PlacementRequest } from './worktrees/newChatPlacement.svelte';
import { placementRequest, placements } from './worktrees/placements.svelte';
import { REMOTE_UNAVAILABLE_COPY, remoteMode, routeAvailable } from './nano/remoteMode';
import type { AutoTitleWiring } from './chat/autoTitleWiring';

export type PipelineSection = 'systems' | 'runs' | 'schedules' | 'agents' | 'teams' | 'pipelines';
export type SettingsSection = 'general' | 'nano' | 'company' | 'harnesses' | 'extensions' | 'projects' | 'worktrees' | 'background' | 'notifications' | 'macros' | 'dictation' | 'shortcuts' | 'about' | 'plugins';

export type Route =
  | { name: 'home' }
  | { name: 'chat'; sessionId: string }
  | { name: 'inbox' }
  | { name: 'pipelines'; section: PipelineSection; runId?: string }
  | { name: 'settings'; section: SettingsSection }
  /** Read-only native session history of one folder (or personal chats). */
  | { name: 'history'; workspaceId: string; sessionId?: string }
  /** Project board (ADR-041); `cardId` opens its drawer. */
  | { name: 'board'; workspaceId: string; cardId?: string }
  /** Project teammates (ADR-041); `teammateId` selects one. */
  | { name: 'team'; workspaceId: string; teammateId?: string }
  | { name: 'swarm'; runId?: string };

export interface InboxApproval {
  approval: WorkspaceApproval;
  session: WorkspaceSession;
}

export interface NewChatRequest {
  /** One local creation request, issued by the verified Web importer. */
  webDialogRequestId?: string;
  workspaceId: string;
  harness: HarnessKind;
  model?: WorkspaceModel;
  permissionMode: PermissionMode;
  /** Applied through native runtime settings before the first message. */
  thinkingLevel?: string;
  serviceTier?: 'standard' | 'fast';
  text: string;
  /** The chat's name. Without one the host names the chat after its agent. */
  title?: string;
  /** Pending images sent with the first message (composer inputs v1). */
  attachments?: readonly ComposerImage[];
  /** A worktree and/or handoff link (workspace placement v1). */
  placement?: PlacementRequest;
  /** Runs once the chat exists, right before its first message; a failure keeps the message as the draft. Returns the text to send and what undoes it when the message does not leave. */
  beforeSend?: (sessionId: string) => Promise<{ undo: () => void; text: (text: string) => string }>;
}

const EMPTY_CATALOG: WorkspaceCatalog = { protocol: 15, safeMode: false, workspaces: [], sessions: [], harnesses: [] };
const DEFAULT_PREFERENCES: Preferences = {
  theme: 'system',
  density: 'comfortable',
  reducedMotion: 'system',
  fontSize: 'medium',
  chatWidth: 'wide',
};
const ROUTE_KEY = 'piui.shell.route.v1';
const SELECTION_KEY = 'piui.shell.workspace.v1';
const DRAFTS_KEY = 'piui.shell.drafts.v1';
const COLLAPSED_KEY = 'piui.shell.collapsed.v1';
const CHAT_PREFS_KEY = 'piui.shell.chatPrefs.v1';

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The workspace operation could not be completed.';
}

function readJson<T>(key: string): T | undefined {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? undefined : (JSON.parse(raw) as T);
  } catch {
    return undefined;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // UI metadata is optional; native sessions stay host-owned.
  }
}

/** Stored chat preferences are optional local UI metadata; a bad shape is ignored, never thrown. */
function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || entry === '' || seen.has(entry)) continue;
    seen.add(entry);
    result.push(entry);
  }
  return result;
}

/**
 * A remote browser (Nano Web) drives chats and the project list only: the other
 * screens call host commands the remote allowlist refuses, so they land on home.
 * On the desktop nothing changes.
 */
function allowedRoute(route: Route): Route {
  return routeAvailable(route) ? route : { name: 'home' };
}

/** The refusal of an action this window may not take (remote mode only); it reads as ordinary failure text. */
function refuseRemote(): void {
  if (remoteMode) throw new Error(REMOTE_UNAVAILABLE_COPY);
}

const PIPELINE_SECTIONS: readonly PipelineSection[] = ['systems', 'runs', 'schedules', 'agents', 'teams', 'pipelines'];
const SETTINGS_SECTIONS: readonly SettingsSection[] = ['general', 'nano', 'company', 'harnesses', 'extensions', 'projects', 'worktrees', 'background', 'notifications', 'macros', 'dictation', 'shortcuts', 'about', 'plugins'];

function isRoute(value: unknown): value is Route {
  if (typeof value !== 'object' || value === null || !('name' in value)) return false;
  switch ((value as Route).name) {
    case 'home':
    case 'inbox':
      return true;
    case 'chat':
      return typeof (value as { sessionId?: unknown }).sessionId === 'string';
    case 'pipelines': {
      const { section, runId } = value as { section?: unknown; runId?: unknown };
      return PIPELINE_SECTIONS.includes(section as PipelineSection) && (runId === undefined || typeof runId === 'string');
    }
    case 'settings':
      return SETTINGS_SECTIONS.includes((value as { section?: unknown }).section as SettingsSection);
    case 'history': {
      const { workspaceId, sessionId } = value as { workspaceId?: unknown; sessionId?: unknown };
      return typeof workspaceId === 'string' && (sessionId === undefined || typeof sessionId === 'string');
    }
    case 'board': {
      const { workspaceId, cardId } = value as { workspaceId?: unknown; cardId?: unknown };
      return typeof workspaceId === 'string' && (cardId === undefined || typeof cardId === 'string');
    }
    case 'team': {
      const { workspaceId, teammateId } = value as { workspaceId?: unknown; teammateId?: unknown };
      return typeof workspaceId === 'string' && (teammateId === undefined || typeof teammateId === 'string');
    }
    case 'swarm': {
      const { runId } = value as { runId?: unknown };
      return runId === undefined || typeof runId === 'string';
    }
    default:
      return false;
  }
}

/** The folder a route is about, for the routes that name one. */
function routeWorkspaceId(route: Route): string | undefined {
  return route.name === 'history' || route.name === 'board' || route.name === 'team' ? route.workspaceId : undefined;
}

const nextFrame: (callback: () => void) => void =
  typeof requestAnimationFrame === 'function'
    ? (callback) => requestAnimationFrame(() => callback())
    : (callback) => setTimeout(callback, 16);

export class WorkspaceStore {
  catalog = $state.raw<WorkspaceCatalog>(EMPTY_CATALOG);
  /** A catalog was read from the host: until then its safe mode is not known. */
  catalogKnown = $state(false);
  catalogLoading = $state(true);
  catalogError = $state<string>();
  snapshots = $state.raw<Record<string, SessionSnapshot>>({});
  route = $state<Route>({ name: 'home' });
  private settingsReturnRoute: Exclude<Route, { name: 'settings' }> = { name: 'home' };
  /**
   * The project chosen outside a chat (home, pipelines, a board, a newly added
   * project). While a chat is open its own project is the selected one, so the
   * sidebar and the chat header can never name different projects.
   */
  private chosenWorkspaceId = $state('');
  /** The last "New chat in <project>" request; the open new-chat composer switches to it. */
  newChatRequest = $state<{ workspaceId: string; seq: number; harness?: 'nano' } | undefined>(undefined);
  sessionLoading = $state(false);
  sessionError = $state<string>();
  /** Chats shown beside the selected one (split panes); set by the workbench. */
  shownSessions = $state.raw<ReadonlySet<string>>(new Set());
  paneLoading = $state.raw<ReadonlySet<string>>(new Set());
  paneErrors = $state.raw<Readonly<Record<string, string>>>({});
  drafts = $state.raw<Record<string, string>>({});
  /** Pending composer images per draft key (session id or the new-chat key). */
  attachmentDrafts = $state.raw<Record<string, ComposerImage[]>>({});
  collapsedProjects = $state.raw<string[]>([]);
  /** Chats pinned in the sidebar, in the order they were pinned. */
  pinnedChatIds = $state.raw<string[]>([]);
  /** Chats hidden from the active list in the sidebar. */
  archivedChatIds = $state.raw<string[]>([]);
  preferences = $state.raw<Preferences>(DEFAULT_PREFERENCES);
  /** Registry rows (agent kind, pin) that the v15 workspace catalog does not carry. */
  projectSummaries = $state.raw<ProjectSummary[]>([]);
  preferencesError = $state<string>();
  preferencesBusy = $state(false);
  interruptBusy = $state(false);
  sessionActionBusy = $state(false);
  approvalBusy = $state('');
  approvalErrors = $state.raw<Record<string, string>>({});
  addingProject = $state(false);
  /** Set by the pipeline editor; navigation away asks before discarding. */
  pipelineDirty = $state(false);
  pendingNavigation = $state<(() => void) | undefined>(undefined);
  /**
   * Set by the shell's work location: a navigation the person starts reaches
   * it first, after the unsaved-pipeline guard. `true` means the shown
   * location handled it and the local route stays exactly as it was.
   */
  navigationHook: ((route: Route) => boolean) | undefined = undefined;

  private catalogRequest = 0;
  private sessionRequest = 0;
  private pendingAcceptedSessionId = '';
  private reconciling = new Map<string, Promise<boolean>>();
  private statusChecks = new Map<string, symbol>();
  private reconcileAgain = new Set<string>();
  private reopenReconcile = new Set<string>();
  private pendingEvents = new SvelteMap<string, WorkspaceEvent[]>();
  private queuedEvents: WorkspaceEvent[] = [];
  private flushScheduled = false;
  private deleted = new Set<string>();
  private draftTimer: ReturnType<typeof setTimeout> | undefined;
  /** Edit identity belongs to the saved draft, not a particular mounted editor. */
  private draftEdits = new Map<string, symbol>();
  private attachmentEdits = new Map<string, symbol>();
  private unlisten: (() => void) | undefined;
  private stopSurfaces: (() => void) | undefined;
  private unlistenRegistry: (() => void) | undefined;
  private disposed = false;
  private preferencesRequest = 0;
  /** Names the chats started here after their first answer (ADR-102); loaded once the catalog is known (first-screen budget). */
  private autoTitles: AutoTitleWiring | undefined;
  private autoTitlesLoading: Promise<AutoTitleWiring> | undefined;
  /** Chats renamed or deleted here: never named again, even by a registration still on its way. */
  private readonly forgottenAutoTitles = new Set<string>();

  private loadAutoTitles(): Promise<AutoTitleWiring> {
    if (this.autoTitles) return Promise.resolve(this.autoTitles);
    this.autoTitlesLoading ??= import('./chat/autoTitleWiring').then(
      ({ wireAutoTitles }) => {
        this.autoTitles = wireAutoTitles({
          // The remote viewer reaches only the remote allowlist; it names no chats.
          enabled: () => !this.disposed && !remoteMode,
          safeMode: () => this.catalog.safeMode,
          live: (sessionId) => !this.disposed && !this.deleted.has(sessionId),
          titleOf: (sessionId) => this.titleOf(sessionId),
          rename: async (sessionId, title, still) => {
            const result = await workspaceHost.request({ type: 'renameSession', sessionId, title });
            return still() && (await this.applyRename(sessionId, result));
          },
        });
        for (const sessionId of this.forgottenAutoTitles) this.autoTitles.titles.forget(sessionId);
        // Chats already open may have answered while the code loaded.
        for (const snapshot of Object.values(this.snapshots)) this.observeTitle(snapshot);
        return this.autoTitles;
      },
      (error: unknown) => {
        this.autoTitlesLoading = undefined;
        throw error;
      },
    );
    return this.autoTitlesLoading;
  }

  /** Forgets a chat now when the code is here, else as soon as it is. */
  private forgetAutoTitle(sessionId: string): void {
    this.forgottenAutoTitles.add(sessionId);
    this.autoTitles?.titles.forget(sessionId);
  }

  constructor() {
    this.restoreChatPreferences();
  }

  // ---- derived views -------------------------------------------------------

  get safeMode(): boolean {
    return this.catalog.safeMode;
  }

  get selectedSessionId(): string {
    return this.route.name === 'chat' ? this.route.sessionId : '';
  }

  get selectedSession(): WorkspaceSession | undefined {
    const id = this.selectedSessionId;
    return id ? this.catalog.sessions.find((session) => session.id === id) : undefined;
  }

  get selectedSnapshot(): SessionSnapshot | undefined {
    const id = this.selectedSessionId;
    return id ? this.snapshots[id] : undefined;
  }

  get selectedWorkspaceId(): string {
    return this.selectedSession?.workspaceId ?? this.chosenWorkspaceId;
  }

  set selectedWorkspaceId(id: string) {
    this.chosenWorkspaceId = id;
  }

  get selectedWorkspace(): WorkspaceSummary | undefined {
    return this.catalog.workspaces.find((workspace) => workspace.id === this.selectedWorkspaceId);
  }

  sessionsFor(workspaceId: string): WorkspaceSession[] {
    return sortedSessions(this.catalog.sessions.filter((session) => session.workspaceId === workspaceId && !session.runId));
  }

  workspaceName(workspace: WorkspaceSummary | undefined, personalLabel: string): string {
    if (!workspace) return '';
    return workspace.personal ? personalLabel : workspace.name;
  }

  get inboxApprovals(): InboxApproval[] {
    const items: InboxApproval[] = [];
    for (const snapshot of Object.values(this.snapshots)) {
      for (const approval of snapshot.approvals) items.push({ approval, session: snapshot.session });
    }
    return items;
  }

  get runningSessions(): WorkspaceSession[] {
    return sortedSessions(this.catalog.sessions.filter((session) => ['starting', 'running', 'stopping'].includes(session.status)));
  }

  modelsFor(kind: HarnessKind): WorkspaceModel[] {
    const byId = new Map<string, WorkspaceModel>();
    for (const snapshot of Object.values(this.snapshots)) {
      if (snapshot.session.harness !== kind) continue;
      for (const model of snapshot.models) byId.set(JSON.stringify([model.provider, model.id]), model);
    }
    return [...byId.values()].sort((left, right) => left.name.localeCompare(right.name));
  }

  // ---- lifecycle ------------------------------------------------------------

  async start(): Promise<void> {
    this.restoreUiState();
    void this.loadPreferences();
    if (!remoteMode) void this.startExtensionSurfaces();
    // ACP discovery and registry changes alter the catalog's harness rows (ADR-034).
    void harnessRegistryHost.listen(() => void this.loadCatalog()).then((stop) => {
      if (this.disposed) stop();
      else this.unlistenRegistry = stop;
    }, () => undefined);
    await this.connect();
  }

  /**
   * Subscribes to host events, then loads the catalog and checks the restored
   * route against it. Idempotent: Retry after a failure resumes from the step
   * that failed, so a lost subscription is never hidden by a loaded catalog.
   */
  private async connect(): Promise<void> {
    try {
      if (!this.unlisten) {
        const stop = await workspaceHost.listen((event) => this.enqueueEvent(event));
        if (this.disposed) {
          stop();
          return;
        }
        this.unlisten = stop;
      }
      const restored = this.routeToRestore ? this.selectedSessionId : '';
      const restoredWorkspaceId = this.routeToRestore ? routeWorkspaceId(this.route) : undefined;
      const next = await this.loadCatalog();
      if (this.disposed || !next) return;
      this.routeToRestore = false;
      if (restored && next.sessions.some((session) => session.id === restored)) {
        await this.openSession(restored, { navigate: false });
      } else if (restored) {
        this.route = { name: 'home' };
      } else if (
        restoredWorkspaceId !== undefined &&
        routeWorkspaceId(this.route) === restoredWorkspaceId &&
        !next.workspaces.some((workspace) => workspace.id === restoredWorkspaceId)
      ) {
        // History, board or team of a folder PiUI no longer lists: start at home.
        this.route = { name: 'home' };
        writeJson(ROUTE_KEY, this.route);
      }
    } catch (error) {
      if (this.disposed) return;
      // Without the event stream the catalog never loads here; do not leave the sidebar loading.
      this.catalogError = errorMessage(error);
      this.catalogLoading = false;
    }
  }

  /** Retry after a failed start or catalog load: reconnects what is missing. */
  retryCatalog(): Promise<void> {
    return this.connect();
  }

  /** The route read at start is checked once, against the first catalog that loads. */
  private routeToRestore = true;

  dispose(): void {
    this.persistDraftsNow();
    this.disposed = true;
    this.unlisten?.();
    this.stopSurfaces?.();
    this.unlistenRegistry?.();
  }

  /** Extension notices, statuses and widgets of native sessions; loaded off the first-paint path. */
  private async startExtensionSurfaces(): Promise<void> {
    try {
      const { extensionSurfaces } = await import('./chat/extensions/extensionSurfaces.svelte');
      if (this.disposed) return;
      const stop = await extensionSurfaces.start(this);
      if (this.disposed) stop();
      else this.stopSurfaces = stop;
    } catch {
      // Chats work without extension surfaces; approvals still arrive through v15.
    }
  }

  // ---- navigation -----------------------------------------------------------

  /** Runs `action` now, or after the user confirms discarding pipeline edits. */
  guard(action: () => void): void {
    if (this.pipelineDirty && this.route.name === 'pipelines') {
      this.pendingNavigation = action;
      return;
    }
    action();
  }

  confirmPendingNavigation(): void {
    const action = this.pendingNavigation;
    this.pendingNavigation = undefined;
    this.pipelineDirty = false;
    action?.();
  }

  cancelPendingNavigation(): void {
    this.pendingNavigation = undefined;
  }

  private handledElsewhere(route: Route): boolean {
    return this.navigationHook?.(route) === true;
  }

  navigate(route: Route): void {
    this.guard(() => {
      if (this.handledElsewhere(route)) return;
      const next = allowedRoute(route);
      if (next.name === 'settings' && this.route.name !== 'settings') this.settingsReturnRoute = this.route;
      this.route = next;
      this.sessionError = undefined;
      writeJson(ROUTE_KEY, this.route);
    });
  }

  closeSettings(): void {
    if (this.route.name === 'settings') this.navigate(this.settingsReturnRoute);
  }

  /** Open a pipeline run in its own project, e.g. from a run's chat. */
  openRun(workspaceId: string, runId: string | undefined): void {
    if (runId?.startsWith(SWARM_RUN_PREFIX)) return this.navigate({ name: 'swarm', runId: runId.slice(SWARM_RUN_PREFIX.length) });
    this.guard(() => {
      const route: Route = runId ? { name: 'pipelines', section: 'runs', runId } : { name: 'pipelines', section: 'runs' };
      if (this.handledElsewhere(route)) return;
      this.selectWorkspace(workspaceId);
      this.route = allowedRoute(route);
      this.sessionError = undefined;
      writeJson(ROUTE_KEY, this.route);
    });
  }

  goHome(workspaceId?: string, harness?: 'nano'): void {
    this.guard(() => {
      if (this.handledElsewhere({ name: 'home' })) return;
      if (workspaceId) {
        this.selectWorkspace(workspaceId);
        this.newChatRequest = { workspaceId, ...(harness ? { harness } : {}), seq: (this.newChatRequest?.seq ?? 0) + 1 };
      }
      this.route = { name: 'home' };
      writeJson(ROUTE_KEY, this.route);
    });
  }

  selectWorkspace(id: string): void {
    this.selectedWorkspaceId = id;
    writeJson(SELECTION_KEY, id);
  }

  toggleProject(id: string): void {
    this.collapsedProjects = this.collapsedProjects.includes(id)
      ? this.collapsedProjects.filter((value) => value !== id)
      : [...this.collapsedProjects, id];
    writeJson(COLLAPSED_KEY, this.collapsedProjects);
  }

  // ---- chat preferences (local UI metadata) ---------------------------------

  isChatPinned(id: string): boolean {
    return this.pinnedChatIds.includes(id);
  }

  /** Pins a chat at the end of the stable pin order, or unpins it without reordering the rest. */
  toggleChatPin(id: string): void {
    if (this.isChatArchived(id)) return;
    this.pinnedChatIds = this.pinnedChatIds.includes(id)
      ? this.pinnedChatIds.filter((value) => value !== id)
      : [...this.pinnedChatIds, id];
    this.persistChatPreferences();
  }

  private readonly archivedSet = $derived(new Set(this.archivedChatIds));

  isChatArchived(id: string): boolean {
    return this.archivedSet.has(id);
  }

  /** Archiving removes a pin; unarchiving does not restore it. */
  toggleChatArchive(id: string): void {
    if (this.archivedChatIds.includes(id)) {
      this.archivedChatIds = this.archivedChatIds.filter((value) => value !== id);
    } else {
      this.archivedChatIds = [...this.archivedChatIds, id];
      if (this.pinnedChatIds.includes(id)) {
        this.pinnedChatIds = this.pinnedChatIds.filter((value) => value !== id);
      }
    }
    this.persistChatPreferences();
  }

  private restoreChatPreferences(): void {
    const stored = readJson<unknown>(CHAT_PREFS_KEY);
    if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return;
    const record = stored as Record<string, unknown>;
    const archived = stringList(record.archived);
    const archivedSet = new Set(archived);
    this.archivedChatIds = archived;
    this.pinnedChatIds = stringList(record.pinned).filter((id) => !archivedSet.has(id));
  }

  private persistChatPreferences(): void {
    writeJson(CHAT_PREFS_KEY, { pinned: this.pinnedChatIds, archived: this.archivedChatIds });
  }

  private forgetChatPreferences(id: string): void {
    const pinned = this.pinnedChatIds.filter((value) => value !== id);
    const archived = this.archivedChatIds.filter((value) => value !== id);
    if (pinned.length === this.pinnedChatIds.length && archived.length === this.archivedChatIds.length) return;
    this.pinnedChatIds = pinned;
    this.archivedChatIds = archived;
    this.persistChatPreferences();
  }

  // ---- drafts ---------------------------------------------------------------

  draftFor(key: string): string {
    return this.drafts[key] ?? '';
  }

  /**
   * Images attached to a draft (composer inputs v1). Memory only: the host
   * keeps their bytes in app data and forgets unsent ones on restart.
   */
  attachmentsFor(key: string): readonly ComposerImage[] {
    return this.attachmentDrafts[key] ?? [];
  }

  updateAttachments(key: string, images: readonly ComposerImage[]): void {
    this.attachmentEdits.set(key, Symbol());
    const next = { ...this.attachmentDrafts };
    if (images.length) next[key] = [...images];
    else delete next[key];
    this.attachmentDrafts = next;
  }

  updateDraft(key: string, text: string): void {
    this.draftEdits.set(key, Symbol());
    const next = { ...this.drafts };
    if (text) next[key] = text;
    else delete next[key];
    this.drafts = next;
    if (this.draftTimer !== undefined) clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(() => this.persistDraftsNow(), 400);
  }

  /**
   * A send acknowledgement clears unchanged fields even if their editor was
   * remounted. Any intervening edit, including the same text typed again,
   * retires the text acknowledgement. When submitted image IDs are known,
   * only those IDs leave the current draft. No attachment bytes are discarded.
   */
  captureDraftAcknowledgement(key: string, submittedIds?: readonly string[]): () => void {
    const textEdit = this.draftEdits.get(key);
    const imageEdit = this.attachmentEdits.get(key);
    const text = this.draftFor(key);
    const images = this.attachmentDrafts[key];
    return () => {
      if (this.disposed) return;
      if (this.draftEdits.get(key) === textEdit && this.draftFor(key) === text) this.updateDraft(key, '');
      if (submittedIds) {
        const current = this.attachmentsFor(key);
        const remaining = current.filter((image) => !submittedIds.includes(image.id));
        if (remaining.length !== current.length) this.updateAttachments(key, remaining);
      } else if (this.attachmentEdits.get(key) === imageEdit && this.attachmentDrafts[key] === images) {
        this.updateAttachments(key, []);
      }
    };
  }

  private persistDraftsNow(): void {
    if (this.draftTimer !== undefined) clearTimeout(this.draftTimer);
    this.draftTimer = undefined;
    writeJson(DRAFTS_KEY, this.drafts);
  }

  private restoreUiState(): void {
    const route = readJson<unknown>(ROUTE_KEY);
    if (isRoute(route)) this.route = allowedRoute(route);
    const workspace = readJson<unknown>(SELECTION_KEY);
    if (typeof workspace === 'string') this.selectedWorkspaceId = workspace;
    const drafts = readJson<unknown>(DRAFTS_KEY);
    if (drafts && typeof drafts === 'object') {
      this.drafts = Object.fromEntries(
        Object.entries(drafts).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
      );
    }
    const collapsed = readJson<unknown>(COLLAPSED_KEY);
    if (Array.isArray(collapsed)) this.collapsedProjects = collapsed.filter((id): id is string => typeof id === 'string');
  }

  // ---- preferences ----------------------------------------------------------

  private applyPreferences(next: Preferences): void {
    this.preferences = next;
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.dataset.theme = next.theme;
    root.dataset.density = next.density;
    root.dataset.reducedMotion = next.reducedMotion;
    root.dataset.fontSize = next.fontSize;
    root.dataset.chatWidth = next.chatWidth;
  }

  async loadPreferences(): Promise<void> {
    const request = this.preferencesRequest;
    try {
      const bootstrap = await host.bootstrap();
      if (!this.disposed) {
        // A save made while bootstrap was in flight is newer than its answer.
        if (request === this.preferencesRequest) this.applyPreferences(bootstrap.preferences);
        this.projectSummaries = bootstrap.projects;
      }
    } catch (error) {
      if (!this.disposed) this.preferencesError = errorMessage(error);
    }
  }

  async savePreferences(next: Preferences): Promise<void> {
    // The remote browser keeps its own look; the desktop's saved preferences are never written from there.
    if (remoteMode) return;
    // Only the latest save settles the shown preferences: an earlier answer
    // arriving late must not undo a choice made after it.
    const request = ++this.preferencesRequest;
    const previous = this.preferences;
    this.applyPreferences(next);
    this.preferencesBusy = true;
    this.preferencesError = undefined;
    try {
      const saved = await host.updatePreferences(next);
      if (request === this.preferencesRequest) this.applyPreferences(saved);
    } catch (error) {
      if (request === this.preferencesRequest) {
        this.applyPreferences(previous);
        this.preferencesError = errorMessage(error);
      }
    } finally {
      if (request === this.preferencesRequest) this.preferencesBusy = false;
    }
  }

  // ---- catalog and snapshots -----------------------------------------------

  async loadCatalog(preferredWorkspaceId?: string): Promise<WorkspaceCatalog | undefined> {
    const request = ++this.catalogRequest;
    this.catalogLoading = this.catalog.sessions.length === 0;
    this.catalogError = undefined;
    try {
      const received = await workspaceHost.catalog();
      if (this.disposed || request !== this.catalogRequest) return undefined;
      const next = protectClosedCatalogSessions(received, this.snapshots);
      next.sessions = next.sessions.filter((session) => !this.deleted.has(session.id));
      rememberHarnessNames(next.harnesses);
      this.catalog = next;
      lazyPipelines.code?.chatPipelines.recheckAutomatic((workspaceId, sessionId) => this.automaticAllowed(workspaceId, sessionId));
      this.catalogKnown = true;
      void this.loadAutoTitles().catch(() => undefined);
      // Chats whose lead is gone (deleted from another window or a restart) lose their cached Fusion role.
      fusionMembership.prune(new Set(next.sessions.map((session) => session.id)));
      // The project chosen for Home, not the open chat's, which only shadows it while the chat is open.
      const candidate = preferredWorkspaceId ?? this.chosenWorkspaceId;
      const workspaceId = next.workspaces.some((workspace) => workspace.id === candidate)
        ? candidate
        : (next.workspaces.find((workspace) => !workspace.missing && !workspace.personal)?.id ??
          next.workspaces.find((workspace) => !workspace.missing)?.id ??
          '');
      this.selectWorkspace(workspaceId);
      // Listeners may have been absent while the shell was closed. Reconcile
      // every non-closed session without blocking first paint.
      for (const session of next.sessions) if (session.status !== 'closed') void this.reconcileSession(session.id);
      return next;
    } catch (error) {
      if (!this.disposed && request === this.catalogRequest) this.catalogError = errorMessage(error);
      return undefined;
    } finally {
      if (!this.disposed && request === this.catalogRequest) this.catalogLoading = false;
    }
  }

  canUseAutomaticPipelines(workspaceId: string): boolean {
    return !this.catalog.safeMode && this.catalog.workspaces.some(workspace =>
      workspace.id === workspaceId && workspace.trust === 'trusted' && !workspace.missing);
  }

  private automaticAllowed(workspaceId: string, sessionId: string): boolean {
    return this.canUseAutomaticPipelines(workspaceId) && this.catalog.sessions.some(session =>
      session.id === sessionId && session.workspaceId === workspaceId
      && session.status !== 'closed' && session.status !== 'failed' && session.status !== 'stopping');
  }

  private observeAutomatic(snapshot: SessionSnapshot): void {
    const { id, workspaceId } = snapshot.session;
    lazyPipelines.code?.chatPipelines.observeAutomatic(snapshot, () =>
      this.automaticAllowed(workspaceId, id) ? this.snapshots[id] : undefined);
  }

  private storeSnapshot(next: SessionSnapshot, allowClosedReopen = false): void {
    if (this.deleted.has(next.session.id)) return;
    const current = this.snapshots[next.session.id];
    const accepted = acceptWorkspaceSnapshot(current, next, allowClosedReopen);
    if (accepted !== next) return;
    this.snapshots = { ...this.snapshots, [next.session.id]: next };
    if (this.pendingAcceptedSessionId === next.session.id) this.pendingAcceptedSessionId = '';
    this.catalog = mergeCatalogSession(this.catalog, next.session);
    lazyPipelines.code?.chatPipelines.observeAutomaticStatus(next.session.id, next.session.status);
    const queued = allowClosedReopen ? [] : (this.pendingEvents.get(next.session.id) ?? []);
    this.pendingEvents.delete(next.session.id);
    if (queued.length > 0) {
      this.applyEvents([...queued].sort((left, right) => left.revision - right.revision));
    }
    const stored = this.snapshots[next.session.id] ?? next;
    this.observeAutomatic(stored);
    this.observeTitle(stored);
  }

  private observeTitle(snapshot: SessionSnapshot): void {
    const titles = this.autoTitles?.titles;
    if (titles?.tracks(snapshot.session.id)) void titles.observe(snapshot).catch(() => undefined);
  }

  /** The title a chat shows now. A snapshot can lead the catalog, so it is read first. */
  private titleOf(sessionId: string): string | undefined {
    if (this.deleted.has(sessionId)) return undefined;
    return this.snapshots[sessionId]?.session.title ?? this.catalog.sessions.find((session) => session.id === sessionId)?.title;
  }

  async reconcileSession(sessionId: string, allowClosedReopen = false): Promise<void> {
    if (this.reconciling.has(sessionId)) {
      this.reconcileAgain.add(sessionId);
      if (allowClosedReopen) this.reopenReconcile.add(sessionId);
      return;
    }
    const refresh = this.reconcileSnapshot(sessionId, allowClosedReopen);
    this.reconciling.set(sessionId, refresh);
    await refresh;
  }

  private async reconcileSnapshot(sessionId: string, allowClosedReopen: boolean): Promise<boolean> {
    const beforeRevision = this.snapshots[sessionId]?.revision ?? -1;
    let receivedRevision = beforeRevision;
    try {
      const snapshot = await workspaceHost.snapshot(sessionId);
      receivedRevision = snapshot.revision;
      this.storeSnapshot(snapshot, allowClosedReopen);
      return true;
    } catch (error) {
      this.reportSessionError(sessionId, errorMessage(error));
      return false;
    } finally {
      this.reconciling.delete(sessionId);
      if (this.reconcileAgain.has(sessionId)) {
        this.reconcileAgain.delete(sessionId);
        const reopen = this.reopenReconcile.delete(sessionId);
        if (reopen || receivedRevision > beforeRevision) void this.reconcileSession(sessionId, reopen);
        else this.reportSessionError(sessionId, 'Session events changed while reconnecting. Check status to refresh from the host.');
      }
    }
  }

  /** Events are applied once per animation frame; token streams coalesce. */
  private enqueueEvent(event: WorkspaceEvent): void {
    this.queuedEvents.push(event);
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    nextFrame(() => {
      this.flushScheduled = false;
      const batch = this.queuedEvents;
      this.queuedEvents = [];
      this.applyEvents(batch);
    });
  }

  private applyEvents(events: WorkspaceEvent[]): void {
    let snapshots = this.snapshots;
    let catalog = this.catalog;
    let changed = false;
    const updatedSessions = new Set<string>();
    for (const incoming of events) {
      if (this.deleted.has(incoming.sessionId)) continue;
      const current = snapshots[incoming.sessionId];
      if (!current) {
        this.queuePending(incoming);
        continue;
      }
      const result = applyWorkspaceEvent(current, incoming);
      if (result.type === 'applied') {
        snapshots = { ...snapshots, [incoming.sessionId]: result.snapshot };
        if (incoming.event.type === 'session') catalog = mergeCatalogSession(catalog, result.snapshot.session);
        if (incoming.event.type === 'error') {
          lazyPipelines.code?.chatPipelines.cancelAutomatic(incoming.sessionId);
          this.reportSessionError(incoming.sessionId, incoming.event.message);
        }
        lazyPipelines.code?.chatPipelines.observeAutomaticStatus(incoming.sessionId, result.snapshot.session.status);
        updatedSessions.add(incoming.sessionId);
        changed = true;
      } else if (result.type === 'gap') {
        this.queuePending(incoming);
      }
    }
    if (changed) {
      this.snapshots = snapshots;
      this.catalog = catalog;
      for (const id of updatedSessions) {
        const snapshot = snapshots[id];
        if (!snapshot) continue;
        this.observeAutomatic(snapshot);
        this.observeTitle(snapshot);
      }
    }
  }

  private queuePending(incoming: WorkspaceEvent): void {
    const queued = this.pendingEvents.get(incoming.sessionId) ?? [];
    if (!queued.some((event) => event.revision === incoming.revision)) queued.push(incoming);
    this.pendingEvents.set(incoming.sessionId, queued);
    void this.reconcileSession(incoming.sessionId);
  }

  // ---- session actions ------------------------------------------------------

  async openSession(sessionId: string, options: { navigate?: boolean } = {}): Promise<void> {
    const navigate = options.navigate ?? true;
    if (navigate) {
      this.guard(() => {
        if (!this.handledElsewhere({ name: 'chat', sessionId })) void this.openSession(sessionId, { navigate: false });
      });
      return;
    }
    const session = this.catalog.sessions.find((item) => item.id === sessionId);
    if (session) this.selectWorkspace(session.workspaceId);
    this.route = { name: 'chat', sessionId };
    writeJson(ROUTE_KEY, this.route);
    this.sessionError = undefined;
    const request = ++this.sessionRequest;
    this.sessionLoading = true;
    try {
      if (this.catalog.safeMode || session?.runId) {
        await this.reconcileSession(sessionId);
        return;
      }
      const result = await workspaceHost.request({ type: 'openSession', sessionId });
      if (this.disposed || request !== this.sessionRequest || this.selectedSessionId !== sessionId) return;
      if (result.type === 'session') this.storeSnapshot(result.snapshot, true);
      else if (result.type === 'accepted') await this.reconcileSession(sessionId, true);
    } catch (error) {
      if (!this.disposed && request === this.sessionRequest && this.selectedSessionId === sessionId) {
        this.sessionError = errorMessage(error);
        await this.readSavedHistory(sessionId);
      }
    } finally {
      if (!this.disposed && request === this.sessionRequest) this.sessionLoading = false;
    }
  }

  /** An agent of a swarm. The host lists it once its chat is read, and starts nothing. */
  async openSwarmSession(sessionId: string): Promise<void> {
    if (await this.reconcileSnapshot(sessionId, false)) await this.openSession(sessionId);
  }

  /** A chat whose agent did not start still shows its saved messages; the open error stays the one reported. */
  private async readSavedHistory(sessionId: string): Promise<void> {
    if (this.snapshots[sessionId]) return;
    const saved = await workspaceHost.snapshot(sessionId).catch(() => undefined);
    if (saved && !this.disposed && !this.snapshots[sessionId]) this.storeSnapshot(saved);
  }

  setShownSessions(ids: readonly string[]): void {
    const current = this.shownSessions;
    if (current.size === ids.length && ids.every((id) => current.has(id))) return;
    const next = new Set(ids);
    this.shownSessions = next;
    const kept = Object.entries(this.paneErrors).filter(([id]) => next.has(id));
    if (kept.length !== Object.keys(this.paneErrors).length) this.paneErrors = Object.fromEntries(kept);
  }

  loadingFor(sessionId: string): boolean {
    return sessionId === this.selectedSessionId ? this.sessionLoading : this.paneLoading.has(sessionId);
  }

  hasEventGap(sessionId: string): boolean {
    return this.pendingEvents.has(sessionId);
  }

  errorFor(sessionId: string): string | undefined {
    return sessionId === this.selectedSessionId ? this.sessionError : this.paneErrors[sessionId];
  }

  dismissSessionError(sessionId: string): void {
    if (sessionId === this.selectedSessionId) this.sessionError = undefined;
    else this.forgetPaneError(sessionId);
  }

  async checkSessionStatus(sessionId: string): Promise<void> {
    const previousError = this.errorFor(sessionId);
    const check = Symbol();
    this.statusChecks.set(sessionId, check);
    try {
      if (!this.reconciling.has(sessionId)) void this.reconcileSession(sessionId);
      if (await this.reconciling.get(sessionId) && this.statusChecks.get(sessionId) === check && this.errorFor(sessionId) === previousError) {
        this.dismissSessionError(sessionId);
      }
    } finally {
      if (this.statusChecks.get(sessionId) === check) this.statusChecks.delete(sessionId);
    }
  }

  /** The selected chat shows its error in the header banner; a chat in a pane keeps its own. */
  private reportSessionError(sessionId: string, message: string): void {
    // Each report is a new occurrence, even when the previous text matches.
    this.statusChecks.delete(sessionId);
    if (this.selectedSessionId === sessionId) this.sessionError = message;
    else if (this.shownSessions.has(sessionId)) this.paneErrors = { ...this.paneErrors, [sessionId]: message };
  }

  private forgetPaneError(sessionId: string): void {
    if (!(sessionId in this.paneErrors)) return;
    const { [sessionId]: _error, ...rest } = this.paneErrors;
    this.paneErrors = rest;
  }

  /** Selects a chat that is already loaded and on screen: no host request. */
  focusSession(sessionId: string): void {
    if (sessionId === this.selectedSessionId) return;
    if (!this.snapshots[sessionId]) {
      void this.openSession(sessionId);
      return;
    }
    this.guard(() => {
      const session = this.catalog.sessions.find((item) => item.id === sessionId);
      if (session) this.selectWorkspace(session.workspaceId);
      // The chat being left stays on screen, so its error moves to its pane.
      const leaving = this.selectedSessionId;
      if (leaving && this.sessionError && this.shownSessions.has(sessionId)) {
        this.paneErrors = { ...this.paneErrors, [leaving]: this.sessionError };
      }
      this.sessionError = this.paneErrors[sessionId];
      this.forgetPaneError(sessionId);
      this.sessionRequest++;
      this.sessionLoading = false;
      this.route = { name: 'chat', sessionId };
      writeJson(ROUTE_KEY, this.route);
    });
  }

  /** Loads a chat for a pane without selecting it: same host calls as openSession, own loading and error. */
  async showSession(sessionId: string): Promise<void> {
    if (sessionId === this.selectedSessionId || this.paneLoading.has(sessionId)) return;
    this.paneLoading = new Set(this.paneLoading).add(sessionId);
    this.forgetPaneError(sessionId);
    try {
      const session = this.catalog.sessions.find((item) => item.id === sessionId);
      if (this.catalog.safeMode || session?.runId) {
        await this.reconcileSession(sessionId);
        return;
      }
      const result = await workspaceHost.request({ type: 'openSession', sessionId });
      if (this.disposed) return;
      if (result.type === 'session') this.storeSnapshot(result.snapshot, true);
      else if (result.type === 'accepted') await this.reconcileSession(sessionId, true);
    } catch (error) {
      if (!this.disposed) {
        this.reportSessionError(sessionId, errorMessage(error));
        await this.readSavedHistory(sessionId);
      }
    } finally {
      const next = new Set(this.paneLoading);
      next.delete(sessionId);
      this.paneLoading = next;
    }
  }

  /**
   * Creates a native session and queues the first message through the durable
   * composer outbox, so the prompt is delivered once the harness is idle.
   */
  async startChat(request: NewChatRequest): Promise<string> {
    // The new chat composer's worktree and handoff choices apply here only.
    const placement = request.placement ?? newChatPlacement.requestFor(request.workspaceId);
    const outcome = await this.createChat(placement ? { ...request, placement } : request, { open: true, ...(request.title ? { title: request.title } : {}) });
    if (placement) newChatPlacement.started(request.workspaceId);
    if (outcome.error) this.reportSessionError(outcome.sessionId, outcome.error);
    if (outcome.sessionId) this.registerAutoTitle(outcome.sessionId, request.title);
    return outcome.sessionId;
  }

  /** Only a chat started from the new-chat composer is named automatically; its own first title is the one to replace. */
  private registerAutoTitle(sessionId: string, requested: string | undefined): void {
    const title = this.titleOf(sessionId) ?? requested;
    if (title === undefined) return;
    // Never holds up the new chat; without its code the chat keeps the title it has.
    void this.loadAutoTitles().then(({ titles }) => {
      if (this.disposed || this.forgottenAutoTitles.has(sessionId)) return;
      titles.register(sessionId, title);
      // The first answer may have come while the code loaded.
      const snapshot = this.snapshots[sessionId];
      if (snapshot) this.observeTitle(snapshot);
    }, () => undefined);
  }

  /** A chat created through placement v1, as a v15 create result. */
  private async createPlacedSession(
    request: NewChatRequest,
    placement: PlacementRequest,
    model: WorkspaceModel | undefined,
    title: string | undefined,
  ): Promise<WorkspaceResult> {
    const result = await placementRequest({
      type: 'createChat',
      workspaceId: request.workspaceId,
      harness: request.harness,
      permissionMode: request.permissionMode,
      ...(model ? { model } : {}),
      ...(title ? { title } : {}),
      ...(placement.worktree ? { worktree: placement.worktree } : {}),
      ...(placement.continuedFrom ? { continuedFrom: placement.continuedFrom } : {}),
      ...(placement.branch ? { branch: placement.branch } : {}),
    }, request.webDialogRequestId);
    if (result.type !== 'created') throw new WorkspaceOperationError('CONFLICT', 'The host returned an unexpected create-session result.');
    placements.put(result.placement);
    return { type: 'session', snapshot: result.snapshot };
  }

  /**
   * Create a native chat and send its first message. `open: false` keeps the
   * current screen, e.g. for the pipeline assistant beside the editor; the
   * caller then reports `error` itself. Unsent text is kept as the draft.
   */
  async createChat(request: NewChatRequest, options: { open: boolean; title?: string }): Promise<{ sessionId: string; error?: string }> {
    const { open } = options;
    const harness = this.catalog.harnesses.find((item) => item.kind === request.harness);
    if (!harness || harness.status !== 'available') {
      throw new WorkspaceOperationError('UNAVAILABLE', harness?.reason ?? 'The selected harness is not available.');
    }
    // A catalog entry may carry catalog-only fields the session contract rejects.
    const model = request.model ? workspaceModel(request.model) : undefined;
    const result = request.placement
      ? await this.createPlacedSession(request, request.placement, model, options.title)
      : await workspaceHost.request({
          type: 'createSession',
          workspaceId: request.workspaceId,
          harness: request.harness,
          permissionMode: request.permissionMode,
          ...(model ? { model } : {}),
          ...(options.title ? { title: options.title } : {}),
        }, request.webDialogRequestId);
    if (result.type !== 'session' && result.type !== 'accepted') {
      throw new WorkspaceOperationError('CONFLICT', 'The host returned an unexpected create-session result.');
    }
    const sessionId = result.type === 'session' ? result.snapshot.session.id : result.sessionId;
    if (open) {
      this.pendingAcceptedSessionId = result.type === 'accepted' ? sessionId : '';
      this.selectWorkspace(request.workspaceId);
      this.route = { name: 'chat', sessionId };
      writeJson(ROUTE_KEY, this.route);
      // The error and the loading state of the chat left behind are not this one's.
      this.sessionRequest++;
      this.sessionLoading = false;
      this.sessionError = undefined;
    }
    if (result.type === 'session') this.storeSnapshot(result.snapshot);
    else await this.reconcileSession(sessionId);
    void this.loadCatalog(request.workspaceId);
    let error: string | undefined;
    if (model && (request.thinkingLevel || request.serviceTier)) {
      try {
        await runtimeSettings({
          type: 'set',
          sessionId,
          model,
          ...(request.thinkingLevel ? { thinkingLevel: request.thinkingLevel } : {}),
          ...(request.serviceTier ? { serviceTier: request.serviceTier } : {}),
        });
      } catch (cause) {
        // A requested setting was refused. Keep the chat and unsent draft for
        // correction; never submit the first prompt with different settings.
        this.updateDraft(sessionId, request.text);
        this.updateAttachments(sessionId, request.attachments ?? []);
        return { sessionId, error: errorMessage(cause) };
      }
    }
    const text = request.text.trim();
    const images = request.attachments ?? [];
    if (text) {
      let before: Awaited<ReturnType<NonNullable<NewChatRequest['beforeSend']>>> | undefined;
      try {
        before = await request.beforeSend?.(sessionId);
        await composerRequest({
          type: 'send',
          sessionId,
          requestId: crypto.randomUUID(),
          text: before?.text(request.text) ?? request.text,
          mode: 'prompt',
          ...(images.length ? { attachments: images.map((image) => image.id) } : {}),
        });
      } catch (cause) {
        before?.undo();
        // The chat exists; keep the unsent text and images as its draft so nothing is lost.
        this.updateDraft(sessionId, request.text);
        this.updateAttachments(sessionId, images);
        error = errorMessage(cause);
      }
    }
    return error ? { sessionId, error } : { sessionId };
  }

  stopReason(sessionId: string): string | undefined {
    if (this.safeMode) return 'Runtime actions are disabled in safe mode.';
    if (fusionMembership.isLead(sessionId) || fusionMembership.isSidekick(sessionId)) return undefined;
    return stopUnavailable(this.snapshots[sessionId]?.session, this.hasEventGap(sessionId) || this.loadingFor(sessionId));
  }

  async interrupt(sessionId = this.selectedSessionId, targetId: string | null = this.snapshots[sessionId]?.session.turnV1?.id ?? null): Promise<boolean> {
    if (!sessionId || this.interruptBusy || this.safeMode) return false;
    const before = this.stopReason(sessionId);
    if (before === 'Stopping…') return false;
    const sameTarget = () => targetId !== null && targetId === this.snapshots[sessionId]?.session.turnV1?.id;
    // Stop the pending local selection before an idle event can launch a
    // pipeline. A stale gesture cannot cancel a later selection.
    const cancelSelection = !before && sameTarget();
    if (cancelSelection) lazyPipelines.code?.chatPipelines.cancelAutomatic(sessionId);
    this.interruptBusy = true;
    try {
      // A Fusion pair stops through the broker (ADR-043, decision D9). The
      // lead's Stop is `stopPair`: the lead's turn is interrupted and the
      // sidekick's open round is stopped with its report withdrawn, so a late
      // report cannot start the lead again. A sidekick's Stop is
      // `stopSidekick`; the host refuses an ordinary interrupt for it.
      await fusionMembership.load(sessionId);
      const member = fusionMembership.peek(sessionId);
      if (targetId && !sameTarget()) {
        this.reportSessionError(sessionId, staleTurn);
        void this.reconcileSession(sessionId);
        return false;
      }
      if (member?.role === 'lead') {
        if (!cancelSelection) lazyPipelines.code?.chatPipelines.cancelAutomatic(sessionId);
        await fusionHost.request({ type: 'stopPair', leadSessionId: sessionId });
        void this.reconcileSession(sessionId);
        return true;
      }
      if (member?.role === 'sidekick') {
        if (!member.leadSessionId) {
          this.reportSessionError(sessionId, 'This action is not available here.');
          return false;
        }
        if (!cancelSelection) lazyPipelines.code?.chatPipelines.cancelAutomatic(sessionId);
        await fusionHost.request({ type: 'stopSidekick', leadSessionId: member.leadSessionId });
        void this.reconcileSession(sessionId);
        return true;
      }
      // Capture the displayed turn before the membership await above. A later
      // snapshot of the same chat cannot retarget this gesture.
      const reason = this.stopReason(sessionId);
      // An event gap already starts reconciliation. Do not turn the old
      // gesture into a stop if that refresh completed during membership lookup.
      if (before === 'Checking status…' || reason === 'Stopping…' || reason === 'Checking status…') return false;
      if (reason || !targetId) {
        this.reportSessionError(sessionId, reason ?? staleTurn);
        void this.reconcileSession(sessionId);
        return false;
      }
      const outcome = await stopWorkTurn(sessionId, targetId);
      if (outcome !== 'accepted') {
        this.reportSessionError(sessionId, outcome === 'unsupported' ? updateForStop : outcome === 'stale' ? staleTurn : unknownStop);
        void this.reconcileSession(sessionId);
        return false;
      }
      void this.reconcileSession(sessionId);
      return true;
    } catch (error) {
      this.reportSessionError(sessionId, fusionMembership.isSidekick(sessionId) || fusionMembership.isLead(sessionId) ? await fusionErrorText(error) : errorMessage(error));
      return false;
    } finally {
      this.interruptBusy = false;
    }
  }

  async rename(sessionId: string, title: string): Promise<boolean> {
    const trimmed = title.trim();
    if (!trimmed || this.sessionActionBusy) return false;
    this.forgetAutoTitle(sessionId);
    this.sessionActionBusy = true;
    try {
      // The host takes the person's title after an automatic one still on its way.
      await this.autoTitles?.settled(sessionId);
      await this.applyRename(sessionId, await workspaceHost.request({ type: 'renameSession', sessionId, title: trimmed }));
      return true;
    } catch (error) {
      this.reportSessionError(sessionId, errorMessage(error));
      return false;
    } finally {
      this.sessionActionBusy = false;
    }
  }

  /** Puts the host's answer to a rename into the store; false when the host answered anything else. */
  private async applyRename(sessionId: string, result: WorkspaceResult): Promise<boolean> {
    if (result.type === 'session') this.storeSnapshot(result.snapshot);
    else if (result.type === 'accepted') await this.reconcileSession(sessionId);
    else return false;
    return true;
  }

  /** Renames a chat from the list, which shows the returned error itself. */
  async renameChat(sessionId: string, title: string): Promise<string | undefined> {
    const trimmed = title.trim();
    if (!trimmed) return 'Enter a chat title.';
    if (this.sessionActionBusy) return 'Another chat action is still in progress. Try again in a moment.';
    this.forgetAutoTitle(sessionId);
    this.sessionActionBusy = true;
    try {
      // The host takes the person's title after an automatic one still on its way.
      await this.autoTitles?.settled(sessionId);
      await this.applyRename(sessionId, await workspaceHost.request({ type: 'renameSession', sessionId, title: trimmed }));
      return undefined;
    } catch (error) {
      return errorMessage(error);
    } finally {
      this.sessionActionBusy = false;
    }
  }

  async close(sessionId: string): Promise<void> {
    if (this.sessionActionBusy) return;
    const closing = this.catalog.sessions.find((session) => session.id === sessionId);
    if (!closing) return;
    lazyPipelines.code?.chatPipelines.cancelAutomatic(sessionId);
    this.sessionActionBusy = true;
    // The host routes the close of the sidekick in use through the broker (its open round
    // stops and its report is withdrawn); there is no second path from here. A refusal is
    // shown, in Fusion's own words.
    const brokered = fusionMembership.isCurrentSidekick(sessionId);
    try {
      const result = await workspaceHost.request({ type: 'closeSession', sessionId });
      if (result.type === 'session') this.storeSnapshot(result.snapshot);
      else if (result.type === 'accepted') await this.resolveClose(closing, undefined);
    } catch (error) {
      await this.resolveClose(closing, brokered ? await fusionErrorText(error) : errorMessage(error));
    } finally {
      this.sessionActionBusy = false;
    }
  }

  private async resolveClose(closing: WorkspaceSession, commandError: string | undefined): Promise<void> {
    const refreshed = await this.loadCatalog(closing.workspaceId);
    const catalogSession = refreshed?.sessions.find((session) => session.id === closing.id);
    const retained = this.snapshots[closing.id];
    let error = commandError;
    if (retained) {
      const resolution = resolveCloseAfterCatalog(retained, catalogSession, error);
      this.snapshots = { ...this.snapshots, [closing.id]: resolution.snapshot };
      error = resolution.error;
    } else if (!error && !catalogSession) {
      error = 'Close was accepted. Refresh to check its status.';
    }
    if (error) this.reportSessionError(closing.id, error);
  }

  async deleteChat(sessionId: string): Promise<void> {
    refuseRemote();
    lazyPipelines.code?.chatPipelines.cancelAutomatic(sessionId);
    this.forgetAutoTitle(sessionId);
    await deleteWorkspaceSession(sessionId);
    this.deleted.add(sessionId);
    this.forgetChatPreferences(sessionId);
    marks.forgetSession(sessionId);
    // A deleted lead takes its pair with it: its sidekick chats are asked about again.
    fusionMembership.forgetLead(sessionId);
    const { [sessionId]: _snapshot, ...snapshots } = this.snapshots;
    this.snapshots = snapshots;
    this.forgetPaneError(sessionId);
    const { [sessionId]: _draft, ...drafts } = this.drafts;
    this.drafts = drafts;
    this.persistDraftsNow();
    this.updateAttachments(sessionId, []);
    this.catalog = { ...this.catalog, sessions: this.catalog.sessions.filter((session) => session.id !== sessionId) };
    if (this.selectedSessionId === sessionId) {
      this.route = { name: 'home' };
      writeJson(ROUTE_KEY, this.route);
    }
  }

  approvalKey(sessionId: string, requestId: string): string {
    return `${sessionId}:${requestId}`;
  }

  async respond(sessionId: string, approval: WorkspaceApproval, decision: ApprovalDecision, text?: string): Promise<boolean> {
    const key = this.approvalKey(sessionId, approval.id);
    if (this.approvalBusy) return false;
    this.approvalBusy = key;
    this.approvalErrors = { ...this.approvalErrors, [key]: '' };
    try {
      const result = await workspaceHost.request({
        type: 'respond',
        sessionId,
        requestId: approval.id,
        decision,
        ...(text && text.trim() ? { text } : {}),
      });
      if (result.type === 'session') this.storeSnapshot(result.snapshot);
      return true;
    } catch (error) {
      this.approvalErrors = { ...this.approvalErrors, [key]: errorMessage(error) };
      return false;
    } finally {
      this.approvalBusy = '';
    }
  }

  // ---- projects -------------------------------------------------------------

  async addProject(): Promise<void> {
    if (this.addingProject) return;
    if (remoteMode) {
      this.catalogError = REMOTE_UNAVAILABLE_COPY;
      return;
    }
    this.addingProject = true;
    this.catalogError = undefined;
    try {
      const project = await host.pickAndAddProject();
      if (project) {
        await Promise.all([this.loadCatalog(project.id), this.loadProjects()]);
        // A project just added is where the next chat starts: open its new-chat screen,
        // so the selection is never a project other than the one on screen.
        if (this.catalog.workspaces.some((workspace) => workspace.id === project.id)) this.goHome(project.id);
      }
    } catch (error) {
      this.catalogError = errorMessage(error);
    } finally {
      this.addingProject = false;
    }
  }

  async trustProject(workspaceId: string): Promise<void> {
    refuseRemote();
    await host.setProjectTrust(workspaceId, 'trusted');
    await this.loadCatalog(workspaceId);
  }

  /** Registry rows for agent kind and pin state; the catalog carries names and trust. */
  async loadProjects(): Promise<void> {
    try {
      const bootstrap = await host.bootstrap();
      if (!this.disposed) this.projectSummaries = bootstrap.projects;
    } catch {
      // Menus keep the last rows; the next load refreshes pin labels.
    }
  }

  /** Renames PiUI's label only; the folder on disk keeps its name. */
  async renameProject(workspaceId: string, name: string): Promise<void> {
    refuseRemote();
    await host.renameProject(workspaceId, name);
    await Promise.all([this.loadCatalog(workspaceId), this.loadProjects()]);
  }

  /** Pinned folders sort first in the host registry order. */
  async setProjectPinned(workspaceId: string, pinned: boolean): Promise<void> {
    refuseRemote();
    await host.setProjectPinned(workspaceId, pinned);
    await Promise.all([this.loadCatalog(), this.loadProjects()]);
  }

  /**
   * Forgets a folder in PiUI. The host stops that folder's agents first; the
   * folder, its files and every harness's own history stay on disk.
   */
  async removeProject(workspaceId: string): Promise<void> {
    refuseRemote();
    await host.removeProject(workspaceId);
    marks.forgetProject(workspaceId);
    const route = this.route;
    const affected =
      (route.name === 'chat' && this.catalog.sessions.find((session) => session.id === route.sessionId)?.workspaceId === workspaceId) ||
      (route.name === 'history' && route.workspaceId === workspaceId) ||
      ((route.name === 'board' || route.name === 'team') && route.workspaceId === workspaceId) ||
      (route.name === 'pipelines' && this.selectedWorkspaceId === workspaceId);
    if (affected) {
      this.pipelineDirty = false;
      this.route = { name: 'home' };
      writeJson(ROUTE_KEY, this.route);
    }
    await Promise.all([this.loadCatalog(), this.loadProjects()]);
  }
}
