<script lang="ts">
  import { tick, untrack } from 'svelte';
  import SquarePen from '@lucide/svelte/icons/square-pen';
  import Columns2 from '@lucide/svelte/icons/columns-2';
  import PanelLeftClose from '@lucide/svelte/icons/panel-left-close';
  import Workflow from '@lucide/svelte/icons/workflow';
  import Folder from '@lucide/svelte/icons/folder';
  import MessagesSquare from '@lucide/svelte/icons/messages-square';
  import Settings from '@lucide/svelte/icons/settings';
  import Plus from '@lucide/svelte/icons/plus';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Ellipsis from '@lucide/svelte/icons/ellipsis';
  import ShieldAlert from '@lucide/svelte/icons/shield-alert';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import ScrollText from '@lucide/svelte/icons/scroll-text';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Pin from '@lucide/svelte/icons/pin';
  import PinOff from '@lucide/svelte/icons/pin-off';
  import FolderMinus from '@lucide/svelte/icons/folder-minus';
  import GitBranch from '@lucide/svelte/icons/git-branch';
  import KanbanSquare from '@lucide/svelte/icons/square-kanban';
  import UsersRound from '@lucide/svelte/icons/users-round';
  import UserRound from '@lucide/svelte/icons/user-round';
  import SmilePlus from '@lucide/svelte/icons/smile-plus';
  import Trash from '@lucide/svelte/icons/trash-2';
  import MonitorSmartphone from '@lucide/svelte/icons/monitor-smartphone';
  import type { BoardRegistry } from '../board/boardStore.svelte';
  import { t, language } from '../../features/locale/language';
  import { placements } from '../worktrees/placements.svelte';
  import { ContextMenu, IconButton, Kbd, Menu, StatusDot, Skeleton, toasts, type MenuEntry, type Status } from '../../lib/ui';
  import type { WorkspaceSession, WorkspaceSummary } from '../../../../../contracts/workspace-v15';
  import { isPinned, type ProjectDialogRequest } from '../projects/projectActions';
  import { useWorkspace } from './context';
  import { fusionMembership } from '../fusion/fusionMembership.svelte';
  import { CHATS_PER_PAGE, chatPage, chatTree, projectChats } from './chatTree';
  import ArchiveBox from '@lucide/svelte/icons/archive';
  import ArchiveRestore from '@lucide/svelte/icons/archive-restore';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import Clock3 from '@lucide/svelte/icons/clock-3';
  import Sparkles from '@lucide/svelte/icons/sparkles';
  import HarnessMark from './HarnessMark.svelte';
  import { harnessMeta } from '../harnessMeta';
  import { dictationSource } from '../nano/dictationSource.svelte';
  import { nanoAccount } from '../nano/nanoAccount.svelte';
  import { isNativeWorkHarness, nanoWorkRecovery } from '../nano/nanoWorkRecovery.svelte';
  import { remoteMode, hostSupports, pipelineSectionAvailable } from '../nano/remoteMode';
  import { remoteShell } from '../nano/remoteShell.svelte';
  import { chipFor, creditsText } from '../nano/nanoView';
  import Mark from '../marks/Mark.svelte';
  import { marks } from '../marks/marks.svelte';

  interface Props {
    onTrust: (workspace: WorkspaceSummary) => void;
    onNavigate?: () => void;
    onDeleteSession: (sessionId: string) => void;
    onMoveWork: (sessionId: string) => void;
    /** Hides the sidebar; absent in a narrow window, where it is a drawer. */
    onCollapse?: () => void;
    /** Shows a chat in a new pane beside the current one (split panes). */
    onOpenBeside?: (sessionId: string) => void;
    /** Why a chat waits to be seen, if it does. */
    attentionKind?: (sessionId: string) => string | undefined;
    /** The chat a linked child (started by an agent, or a branch) is listed under; arrives after first paint. */
    linkParentOf?: (sessionId: string) => string | undefined;
    /** Asks the host for a chat's linked chats once (cached). */
    linkLoad?: (sessionId: string) => void;
  }
  let { onTrust, onNavigate = () => {}, onDeleteSession, onMoveWork, onCollapse = undefined, onOpenBeside = undefined, attentionKind = undefined, linkParentOf = undefined, linkLoad = undefined }: Props = $props();
  const store = useWorkspace();

  const projects = $derived(store.catalog.workspaces.filter((workspace) => !workspace.personal));
  const personal = $derived(store.catalog.workspaces.find((workspace) => workspace.personal));
  const approvalsBySession = $derived.by(() => {
    const counts = new Map<string, number>();
    for (const item of store.inboxApprovals) counts.set(item.session.id, (counts.get(item.session.id) ?? 0) + 1);
    return counts;
  });
  let now = $state(Date.now());
  $effect(() => {
    const timer = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(timer);
  });
  // Worktree markers: placement v1 is loaded whenever the chat list changes.
  $effect(() => placements.sync(store.catalog.sessions.map((session) => session.id)));
  // Fusion sidekick chats nest under their lead and linked children under their parent; every chat asks once (cached).
  $effect(() => {
    for (const session of store.catalog.sessions) {
      void fusionMembership.load(session.id);
      linkLoad?.(session.id);
    }
  });
  const parentOf = (sessionId: string): string | undefined => {
    const member = fusionMembership.peek(sessionId);
    return member?.role === 'sidekick' ? member.leadSessionId : linkParentOf?.(sessionId);
  };
  /**
   * Leads whose sidekick chats are shown. A lead opens itself when one of them
   * is current, and once when its pair starts working, so the sidekick's chat
   * is in view without being opened first. After that the person's choice stands.
   */
  let expandedLeads = $state<string[]>([]);
  /** Leads that opened for their pair's work once, or that the person opened or closed by hand. */
  const settledLeads = new Set<string>();
  $effect(() => {
    const lead = store.selectedSessionId ? parentOf(store.selectedSessionId) : undefined;
    if (lead && !untrack(() => expandedLeads).includes(lead)) expandedLeads = [...untrack(() => expandedLeads), lead];
  });
  $effect(() => {
    fusionMembership.watch();
    const fresh = [...fusionMembership.workingLeads].filter((lead) => !settledLeads.has(lead));
    if (fresh.length === 0) return;
    for (const lead of fresh) settledLeads.add(lead);
    const shown = untrack(() => expandedLeads);
    expandedLeads = [...shown, ...fresh.filter((lead) => !shown.includes(lead))];
  });
  function toggleLead(leadId: string): void {
    settledLeads.add(leadId);
    expandedLeads = expandedLeads.includes(leadId) ? expandedLeads.filter((id) => id !== leadId) : [...expandedLeads, leadId];
  }

  function sessionStatus(session: WorkspaceSession): Status | undefined {
    if (approvalsBySession.has(session.id)) return 'waiting';
    if (['starting', 'running', 'stopping'].includes(session.status)) return 'running';
    if (session.status === 'failed') return 'failed';
    return undefined;
  }

  function attentionLabel(kind: string | undefined): string {
    return kind === 'decision' ? $t('Needs your decision') : kind === 'failed' ? $t('Failed') : $t('New result');
  }

  function go(action: () => void): void {
    action();
    onNavigate();
  }

  async function newProjectChat(workspaceId: string): Promise<void> {
    go(() => store.goHome(workspaceId));
    await tick();
    if (store.route.name === 'home' && store.selectedWorkspaceId === workspaceId) {
      document.querySelector<HTMLTextAreaElement>('#main [data-nano-composer="editor"]')?.focus();
    }
  }

  /** Read-only history of this folder (or personal chats) across the connected harnesses. */
  function historyItem(workspace: WorkspaceSummary): MenuEntry {
    return {
      label: $t('Session history'),
      icon: ScrollText,
      onSelect: () => go(() => store.navigate({ name: 'history', workspaceId: workspace.id })),
    };
  }

  // Board state per project (ADR-041) loads after first paint, in its own chunk.
  let boards = $state.raw<BoardRegistry | undefined>();
  // Loaded once: project updates (a streaming chat) must not keep postponing it.
  $effect(() => {
    if (!hostSupports('board_command_v1', 'teammates_command_v1')) return;
    const timer = setTimeout(() => {
      void import('../board/boardStore.svelte')
        .then((module) => {
          boards = module.boards;
        })
        .catch(() => undefined);
    }, 1200);
    return () => clearTimeout(timer);
  });
  $effect(() => {
    const ids = projects.filter((workspace) => !workspace.missing && (!remoteMode || workspace.trust === 'trusted')).map((workspace) => workspace.id);
    const registry = boards;
    if (registry !== undefined) untrack(() => registry.ensure(ids));
  });

  /** "Board" when the project's board is on, else "Enable board"; then "Team". */
  function boardItems(workspace: WorkspaceSummary): MenuEntry[] {
    const open = (): void => go(() => { store.selectWorkspace(workspace.id); store.navigate({ name: 'board', workspaceId: workspace.id }); });
    const registry = boards;
    const board: MenuEntry = remoteMode || registry?.enabled(workspace.id)
      ? { label: $t('Board'), icon: KanbanSquare, onSelect: open }
      : {
          label: $t('Enable board'),
          icon: KanbanSquare,
          disabled: store.safeMode,
          onSelect: () =>
            void import('../board/boardStore.svelte')
              .then((module) => module.boards.get(workspace.id).setEnabled(true))
              .then(open, () => toasts.error($t('Could not enable the board'))),
        };
    return [
      board,
      { label: $t('Team'), icon: UsersRound, onSelect: () => go(() => { store.selectWorkspace(workspace.id); store.navigate({ name: 'team', workspaceId: workspace.id }); }) },
    ];
  }

  let projectDialog = $state<ProjectDialogRequest | undefined>();
  // Both are loaded on first use, like the project dialogs.
  let markTarget = $state<{ kind: 'project' | 'session'; id: string } | undefined>();
  let renamingId = $state<string | undefined>();
  let renameDraft = $state('');
  let renameError = $state('');
  let renameBusy = $state(false);
  let renameInput = $state<HTMLInputElement | null>(null);
  let renameFocusTimer: ReturnType<typeof setTimeout> | undefined;
  let chatTooltip = $state<{ sessionId: string; clipped: boolean; left: number; top: number } | undefined>();
  let tooltipTimer: ReturnType<typeof setTimeout> | undefined;
  let tooltipSourceId = '';

  async function focusChatRow(sessionId: string): Promise<void> {
    await tick();
    treeElement?.querySelector<HTMLElement>(`.chat[data-chat-id="${CSS.escape(sessionId)}"]`)?.focus();
  }

  async function startRename(session: WorkspaceSession): Promise<void> {
    if (renameBusy) return;
    stopChatTooltip();
    renamingId = session.id;
    renameDraft = session.title;
    renameError = '';
    await tick();
    const focusInput = (): void => {
      if (renamingId !== session.id || !renameInput) return;
      renameInput.focus();
      renameInput.select();
    };
    focusInput();
    clearTimeout(renameFocusTimer);
    renameFocusTimer = setTimeout(focusInput, 0);
  }

  function cancelRename(sessionId: string, restoreFocus: boolean): void {
    if (renamingId !== sessionId) return;
    clearTimeout(renameFocusTimer);
    renamingId = undefined;
    renameError = '';
    if (restoreFocus) void focusChatRow(sessionId);
  }

  async function saveRename(session: WorkspaceSession): Promise<void> {
    if (renameBusy || renamingId !== session.id) return;
    if (renameDraft.trim() === session.title) {
      cancelRename(session.id, true);
      return;
    }
    renameBusy = true;
    renameError = '';
    const failure = await store.renameChat(session.id, renameDraft);
    renameBusy = false;
    if (renamingId !== session.id) return;
    if (failure === undefined) {
      clearTimeout(renameFocusTimer);
      renamingId = undefined;
      renameError = '';
      void focusChatRow(session.id);
    } else {
      renameError = failure;
      await tick();
      if (renameInput && renamingId === session.id) {
        renameInput.focus();
        renameInput.select();
      }
    }
  }

  function startChatTooltip(session: WorkspaceSession, event: PointerEvent | FocusEvent): void {
    if ('pointerType' in event && event.pointerType === 'touch') return;
    const row = event.currentTarget;
    if (!(row instanceof HTMLElement)) return;
    if (event instanceof FocusEvent && !row.matches(':focus-visible')) return;
    clearTimeout(tooltipTimer);
    tooltipSourceId = session.id;
    tooltipTimer = setTimeout(() => {
      if (tooltipSourceId !== session.id || !row.isConnected) return;
      const box = row.getBoundingClientRect();
      const title = row.querySelector<HTMLElement>('.chat__title');
      chatTooltip = {
        sessionId: session.id,
        clipped: title !== null && title.scrollWidth > title.clientWidth + 1,
        left: Math.min(box.right + 8, Math.max(8, window.innerWidth - 348)),
        top: Math.min(Math.max(box.top + box.height / 2, 56), window.innerHeight - 56),
      };
    }, 500);
  }

  function stopChatTooltip(sessionId: string | undefined = undefined): void {
    clearTimeout(tooltipTimer);
    if (sessionId === undefined || tooltipSourceId === sessionId) tooltipSourceId = '';
    if (chatTooltip && (sessionId === undefined || chatTooltip.sessionId === sessionId)) chatTooltip = undefined;
  }

  function updatedLabel(iso: string | undefined, locale: 'en' | 'ru', current: number): string {
    if (!iso) return '';
    const time = new Date(iso).getTime();
    if (!Number.isFinite(time)) return '';
    const tag = locale === 'ru' ? 'ru-RU' : 'en-US';
    const absolute = new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short' }).format(time);
    const diff = time - current;
    const abs = Math.abs(diff);
    const relative = new Intl.RelativeTimeFormat(tag, { numeric: 'auto' });
    let text: string;
    if (abs < 60_000) text = relative.format(0, 'second');
    else if (abs < 3_600_000) text = relative.format(Math.round(diff / 60_000), 'minute');
    else if (abs < 86_400_000) text = relative.format(Math.round(diff / 3_600_000), 'hour');
    else if (abs < 30 * 86_400_000) text = relative.format(Math.round(diff / 86_400_000), 'day');
    else if (abs < 365 * 86_400_000) text = relative.format(Math.round(diff / (30 * 86_400_000)), 'month');
    else text = relative.format(Math.round(diff / (365 * 86_400_000)), 'year');
    return `${absolute} · ${text}`;
  }

  function withoutTabStop(props: Record<string, unknown>): Record<string, unknown> {
    const rest = { ...props };
    delete rest.tabindex;
    return rest;
  }

  function rowKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') stopChatTooltip();
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    event.stopPropagation();
    stopChatTooltip();
    const row = event.currentTarget;
    if (!(row instanceof HTMLElement)) return;
    const box = row.getBoundingClientRect();
    row.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: box.left + 24,
      clientY: box.top + box.height / 2,
    }));
  }

  /** Rename, pin, archive, mark and delete for one chat; a sidekick in use and a pipeline member cannot be deleted here. */
  function chatItems(session: WorkspaceSession, nested: boolean): MenuEntry[] {
    const running = ['starting', 'running', 'stopping'].includes(session.status);
    const approval = approvalsBySession.has(session.id);
    const child = nested || parentOf(session.id) !== undefined;
    const canOrganize = !child && !session.runId;
    const pinned = store.isChatPinned(session.id);
    const archived = store.isChatArchived(session.id);
    const deletable = !session.runId && !fusionMembership.isCurrentSidekick(session.id) && !remoteMode;
    const project = projects.find((row) => row.id === session.workspaceId);
    const canMove = !remoteMode && !store.safeMode && nanoAccount.signedIn
      && nanoAccount.status?.capabilities?.executionHosts === true && !session.runId
      && (isNativeWorkHarness(session.harness) || (session.harness === 'nano'
        && (session.model?.provider === undefined || session.model.provider === 'nano')))
      && (fusionMembership.peek(session.id)?.role === null || fusionMembership.isMovableLead(session.id)) && !linkParentOf?.(session.id)
      && project?.trust === 'trusted' && !project.missing;
    return [
      { label: $t('Rename…'), icon: Pencil, onSelect: () => void startRename(session) },
      ...(archived
        ? [{ label: $t('Restore chat'), icon: ArchiveRestore, disabled: !canOrganize, onSelect: () => store.toggleChatArchive(session.id) }]
        : [
            {
              label: pinned ? $t('Unpin chat') : $t('Pin chat'),
              icon: pinned ? PinOff : Pin,
              disabled: !canOrganize,
              onSelect: () => store.toggleChatPin(session.id),
            },
            {
              label: $t('Archive chat'),
              icon: ArchiveBox,
              disabled: !canOrganize || running || approval,
              onSelect: () => store.toggleChatArchive(session.id),
            },
          ]),
      { label: $t('Mark…'), icon: SmilePlus, onSelect: () => (markTarget = { kind: 'session', id: session.id }) },
      ...(onOpenBeside ? [{ label: $t('Open to the side'), icon: Columns2, onSelect: () => onOpenBeside?.(session.id) }] : []),
      ...(canMove ? [{ label: $t('Move work to another device…'), icon: MonitorSmartphone,
        disabled: session.status !== 'idle' && session.status !== 'running' &&
          (session.status !== 'closed' || !nanoWorkRecovery.get(session.id)),
        onSelect: () => go(() => onMoveWork(session.id)) }] : []),
      ...(deletable
        ? [
            { type: 'separator' as const },
            { label: $t('Delete chat…'), icon: Trash, danger: true, disabled: running || store.safeMode, onSelect: () => onDeleteSession(session.id) },
          ]
        : []),
    ];
  }
  /** Rename, pin and remove act on PiUI's registry only, never on the folder. */
  function manageItems(workspace: WorkspaceSummary): MenuEntry[] {
    const pinned = isPinned(store.projectSummaries, workspace.id);
    return [
      { type: 'separator' },
      ...(!remoteMode && !store.safeMode && workspace.trust === 'trusted' && !workspace.missing
        && hostSupports('workspace_native_sessions_v1', 'workspace_bind_native_session_v1')
        ? [{ label: $t('Open existing session…'), icon: ScrollText, onSelect: () => (projectDialog = { kind: 'open-native', workspace }) }]
        : []),
      { label: $t('Mark…'), icon: SmilePlus, onSelect: () => (markTarget = { kind: 'project', id: workspace.id }) },
      { label: $t('Rename…'), icon: Pencil, onSelect: () => (projectDialog = { kind: 'rename', workspace }) },
      {
        label: pinned ? $t('Unpin') : $t('Pin to top'),
        icon: pinned ? PinOff : Pin,
        onSelect: () => void store.setProjectPinned(workspace.id, !pinned).catch(() => toasts.error($t('Could not update the project'))),
      },
      { label: $t('Remove from Nano Desktop…'), icon: FolderMinus, danger: true, disabled: store.safeMode, onSelect: () => (projectDialog = { kind: 'remove', workspace }) },
    ];
  }

  const route = $derived(store.route);
  /** Top-level chats shown per project; "Show more" raises it by one page. */
  let chatLimits = $state<Record<string, number>>({});
  let archiveProject = $state<string>();
  function archiveMenu(id: string, count: number): MenuEntry[] {
    if (!count) return [];
    return [{ label: $t('Archived chats'), icon: ArchiveBox, onSelect: () => {
      archiveProject = id;
      if (store.collapsedProjects.includes(id)) store.toggleProject(id);
    } }];
  }
  $effect(() => {
    const id = archiveProject;
    if (id && !store.sessionsFor(id).some((session) => store.isChatArchived(session.id))) archiveProject = undefined;
  });
  function showMoreChats(workspaceId: string, shown: number): void {
    chatLimits = { ...chatLimits, [workspaceId]: shown + CHATS_PER_PAGE };
  }

  // Where dictation goes: a local settings read after first paint, never a network call.
  $effect(() => dictationSource.startLater());
  const nanoChip = $derived(chipFor(nanoAccount.status));
  // The scrollbar thumb appears only while scrolling; hover/path rules are in CSS.
  let treeElement = $state<HTMLDivElement | null>(null);
  let scrollTimer: ReturnType<typeof setTimeout> | undefined;
  function markScrolling(): void {
    const tree = treeElement;
    if (!tree) return;
    tree.dataset.scrolling = 'true';
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => delete tree.dataset.scrolling, 700);
  }
  $effect(() => () => {
    clearTimeout(scrollTimer);
    clearTimeout(tooltipTimer);
    clearTimeout(renameFocusTimer);
  });
</script>

{#if projectDialog}
  <!-- Loaded on first use so the first paint keeps its asset budget. -->
  {#await import('../projects/ProjectDialogs.svelte') then dialogs}
    {#key projectDialog}
      <dialogs.default request={projectDialog} onClose={() => (projectDialog = undefined)} {onNavigate} />
    {/key}
  {/await}
{/if}

{#if markTarget}
  {#await import('../marks/MarkPicker.svelte') then picker}
    {#key markTarget}
      <picker.default target={markTarget} onClose={() => (markTarget = undefined)} />
    {/key}
  {/await}
{/if}

<nav class="sidebar" aria-label={$t('Workspace navigation')}>
  {#if remoteShell.Indicator}
    <remoteShell.Indicator onOpen={() => go(() => store.navigate({ name: 'settings', section: 'nano' }))} />
  {/if}

  <div class="section-head">
    <span>{$t('Projects')}</span>
    {#if !remoteMode || onCollapse}
      <div class="section-head__actions">
        {#if !remoteMode}
          <button type="button" class="tiny-action" aria-label={$t('Add project')} onclick={() => void store.addProject()} disabled={store.addingProject}>
            <Plus size={14} />
          </button>
        {/if}
        {#if onCollapse}
          <IconButton label={$t('Hide sidebar')} shortcut="Mod+B" size="sm" data-sidebar-hide="" onclick={() => onCollapse?.()}><PanelLeftClose /></IconButton>
        {/if}
      </div>
    {/if}
  </div>

  <div class="tree" bind:this={treeElement} onscroll={() => { markScrolling(); stopChatTooltip(); }}>
    {#if store.catalogLoading}
      <div class="loading"><Skeleton lines={4} height="14px" /></div>
    {:else}
      <!-- The list holds project rows only; the empty-state hint stays outside it. -->
      {#if projects.length > 0 || personal}
        <div role="list">
          {#each projects as workspace (workspace.id)}
            {@render project(workspace, Folder, workspace.name)}
          {/each}
          {#if personal}{@render project(personal, MessagesSquare, $t('Personal chats'))}{/if}
        </div>
      {/if}
      {#if projects.length === 0 && !remoteMode}
        <div class="hint">
          <button type="button" class="link" onclick={() => void store.addProject()}>{$t('Add project…')}</button>
        </div>
      {/if}
    {/if}
  </div>

  {#if !remoteMode}
  <div class="footer">
    <button
      type="button"
      class="nav-item nano-chip"
      data-tone={nanoChip.tone}
      onclick={() => go(() => store.navigate({ name: 'settings', section: 'nano' }))}
      aria-current={route.name === 'settings' && route.section === 'nano' ? 'page' : undefined}
    >
      <UserRound size={16} />
      <span class="nav-item__label">{nanoChip.translate ? $t(nanoChip.label) : nanoChip.label}</span>
      {#if nanoChip.credits !== undefined}
        <span class="nano-chip__credits">{creditsText(nanoChip.credits, $language === 'ru' ? 'ru-RU' : 'en-US', true)}<span class="visually-hidden"> {$t('credits')}</span></span>
      {/if}
    </button>
    <button type="button" class="nav-item" onclick={() => go(() => store.navigate({ name: 'settings', section: 'general' }))} aria-current={route.name === 'settings' ? 'page' : undefined}>
      <Settings size={16} />
      <span class="nav-item__label">{$t('Settings')}</span>
      <Kbd keys="Mod+," />
    </button>
  </div>
  {/if}
</nav>

{#if chatTooltip}
  {@const tipSessionId = chatTooltip.sessionId}
  {@const tipLeft = chatTooltip.left}
  {@const tipTop = chatTooltip.top}
  {@const tipClipped = chatTooltip.clipped}
  {@const tipSession = store.catalog.sessions.find((item) => item.id === tipSessionId)}
  {#if tipSession}
    {@const tipWorktree = placements.get(tipSession.id)?.worktree}
    {@const tipUpdated = updatedLabel(tipSession.updatedAt, $language, now)}
    <div
      class="chat-tooltip"
      id="chat-tooltip"
      role="tooltip"
      style:left={`${tipLeft}px`}
      style:top={`${tipTop}px`}
    >
      {#if tipClipped}<div class="chat-tooltip__title">{tipSession.title}</div>{/if}
      {#if tipUpdated}
        <div class="chat-tooltip__row">
          <Clock3 size={12} aria-hidden="true" />
          <time datetime={tipSession.updatedAt}>{tipUpdated}</time>
        </div>
      {/if}
      <div class="chat-tooltip__row">
        <HarnessMark kind={tipSession.harness} size={12} />
        <span>{harnessMeta(tipSession.harness).label}</span>
        {#if tipSession.model?.name}
          <Sparkles size={12} aria-hidden="true" />
          <span class="chat-tooltip__model">{tipSession.model.name}</span>
        {/if}
      </div>
      {#if tipWorktree}
        <div class="chat-tooltip__row">
          <GitBranch size={12} aria-hidden="true" />
          <span>{tipWorktree.branch}</span>
        </div>
      {/if}
    </div>
  {/if}
{/if}

{#snippet chat(session: WorkspaceSession, hidden: WorkspaceSession[], nested: boolean)}
  {@const status = sessionStatus(session) ?? hidden.map(sessionStatus).find((value) => value !== undefined)}
  {@const worktree = placements.get(session.id)?.worktree}
  {@const mark = marks.session(session.id)}
  {@const pinned = store.isChatPinned(session.id)}
  {@const archived = store.isChatArchived(session.id)}
  {@const child = nested || parentOf(session.id) !== undefined}
  {@const canOrganize = !child && !session.runId}
  {@const renamingThis = renamingId === session.id}
  {#if renamingThis}
    <div class="chat chat--renaming">
      <input
        bind:this={renameInput}
        bind:value={renameDraft}
        class="chat__rename-input"
        aria-label={$t('Chat title')}
        aria-invalid={renameError ? 'true' : undefined}
        aria-describedby={renameError ? `chat-rename-error-${session.id}` : undefined}
        maxlength="120"
        disabled={renameBusy}
        onkeydown={(event) => {
          if (event.isComposing) return;
          if (event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            void saveRename(session);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            cancelRename(session.id, true);
          }
        }}
        onblur={(event) => {
          if (renameBusy) return;
          const next = event.relatedTarget;
          if (next instanceof Node && !(event.currentTarget.closest('li')?.contains(next))) cancelRename(session.id, false);
        }}
      />
    </div>
    {#if renameError}
      <p class="chat__rename-error" id={`chat-rename-error-${session.id}`} role="alert">{$t(renameError)}</p>
    {/if}
  {:else}
    <ContextMenu items={chatItems(session, nested)}>
      {#snippet target(menuProps)}
        <button
          {...withoutTabStop(menuProps)}
          type="button"
          class="chat"
          class:chat--current={store.selectedSessionId === session.id}
          data-chat-id={session.id}
          aria-current={store.selectedSessionId === session.id ? 'page' : undefined}
          aria-describedby={chatTooltip?.sessionId === session.id ? 'chat-tooltip' : undefined}
          aria-keyshortcuts="Shift+F10"
          draggable="true"
          ondragstart={(event) => {
            event.dataTransfer?.setData('application/x-piui-chat', session.id);
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
          }}
          onclick={() => {
            stopChatTooltip();
            go(() => void store.openSession(session.id));
          }}
          onkeydown={(event) => rowKeydown(event)}
          onpointerenter={(event) => startChatTooltip(session, event)}
          onpointerleave={() => stopChatTooltip(session.id)}
          onpointerdowncapture={() => stopChatTooltip(session.id)}
          oncontextmenucapture={() => stopChatTooltip(session.id)}
          onfocus={(event) => startChatTooltip(session, event)}
          onblur={() => stopChatTooltip(session.id)}
        >
          {#if worktree}
            <span class="chat__worktree" class:chat__worktree--gone={worktree.state !== 'ready'}><GitBranch size={12} /></span>
          {/if}
          {#if mark}<Mark {mark} size={13} />{/if}
          {#if pinned}<span class="chat__pin" aria-hidden="true"><Pin size={11} /></span>{/if}
          <span class="chat__title">{session.title}</span>
          {#if pinned}<span class="visually-hidden">{$t('Pinned')}</span>{/if}
          {#if worktree}<span class="visually-hidden">{$t('in worktree {0}', [worktree.branch])}</span>{/if}
          <span class="chat__end">
            {#if status}
              <StatusDot {status} label={status === 'waiting' ? $t('Needs your decision') : status === 'running' ? $t('Running') : $t('Failed')} />
            {:else if attentionKind?.(session.id)}
              <span class="chat__attention" role="img" aria-label={attentionLabel(attentionKind?.(session.id))}></span>
            {/if}
          </span>
        </button>
      {/snippet}
    </ContextMenu>
    <div class="chat__actions">
      <button
        type="button"
        class="tiny-action"
        aria-label={pinned ? $t('Unpin chat') : $t('Pin chat')}
        disabled={!canOrganize || archived}
        onclick={() => {
          stopChatTooltip();
          store.toggleChatPin(session.id);
        }}
      >
        {#if pinned}<PinOff size={13} />{:else}<Pin size={13} />{/if}
      </button>
      <button
        type="button"
        class="tiny-action"
        aria-label={$t('Rename chat')}
        onclick={() => void startRename(session)}
      >
        <Pencil size={13} />
      </button>
    </div>
  {/if}
{/snippet}

{#snippet project(workspace: WorkspaceSummary, Icon: typeof Folder, name: string)}
  {@const collapsed = store.collapsedProjects.includes(workspace.id)}
  {@const sessions = store.sessionsFor(workspace.id)}
  {@const groups = projectChats(chatTree(sessions, parentOf), store.pinnedChatIds, (id) => store.isChatArchived(id))}
  {@const archived = archiveProject === workspace.id && groups.archived.length > 0}
  {@const limitKey = archived ? `archive:${workspace.id}` : workspace.id}
  {@const page = chatPage(archived ? groups.archived : groups.active, chatLimits[limitKey] ?? CHATS_PER_PAGE, store.selectedSessionId, archived ? 0 : groups.pinnedCount)}
  {@const projectMark = marks.project(workspace.id)}
  <div class="project" role="listitem">
    <div class="project__row" class:project__row--current={workspace.id === store.selectedWorkspaceId}>
      <button
        type="button"
        class="project__toggle"
        aria-expanded={!collapsed}
        onclick={() => store.toggleProject(workspace.id)}
        title={name}
      >
        <span class="chevron" class:chevron--open={!collapsed}><ChevronRight size={12} /></span>
        {#if projectMark}<Mark mark={projectMark} size={15} />{:else}<Icon size={15} />{/if}
        <span class="project__name">{name}</span>
        {#if workspace.missing}
          <span class="tag">{$t('Missing')}</span>
        {:else if workspace.trust === 'restricted' && !workspace.personal}
          <span class="tag tag--warn" title={$t('Restricted until you trust this folder')}><ShieldAlert size={11} /></span>
        {/if}
      </button>
      <div class="project__actions">
        {#if !workspace.personal && !remoteMode}
          <Menu
            align="end"
            items={[
              ...(workspace.trust === 'restricted'
                ? [{ label: $t('Trust this folder…'), icon: ShieldCheck, onSelect: () => onTrust(workspace) }]
                : []),
              ...boardItems(workspace),
              { label: $t('Pipelines'), icon: Workflow, onSelect: () => go(() => { store.selectWorkspace(workspace.id); store.navigate({ name: 'pipelines', section: 'systems' }); }) },
              historyItem(workspace),
              ...archiveMenu(workspace.id, groups.archived.length),
              ...manageItems(workspace),
            ]}
          >
            {#snippet trigger(props)}
              <button type="button" class="tiny-action" aria-label={$t('Options for {0}', [name])} {...props}><Ellipsis size={14} /></button>
            {/snippet}
          </Menu>
        {:else}
          <Menu align="end" items={[
            ...(!workspace.personal && workspace.trust === 'trusted' && hostSupports('board_command_v1', 'teammates_command_v1') ? boardItems(workspace) : []),
            ...(!workspace.personal && pipelineSectionAvailable('systems') ? [{ label: $t('Pipelines'), icon: Workflow, onSelect: () => go(() => { store.selectWorkspace(workspace.id); store.navigate({ name: 'pipelines', section: 'systems' }); }) }] : []),
            historyItem(workspace),
            ...archiveMenu(workspace.id, groups.archived.length),
          ]}>
            {#snippet trigger(props)}
              <button type="button" class="tiny-action" aria-label={$t('Options for {0}', [name])} {...props}><Ellipsis size={14} /></button>
            {/snippet}
          </Menu>
        {/if}
        {#if !workspace.personal && boards?.enabled(workspace.id)}
          <button
            type="button"
            class="tiny-action"
            aria-label={$t('Board of {0}', [name])}
            aria-current={route.name === 'board' && route.workspaceId === workspace.id ? 'page' : undefined}
            onclick={() => go(() => { store.selectWorkspace(workspace.id); store.navigate({ name: 'board', workspaceId: workspace.id }); })}
          >
            <KanbanSquare size={13} />
          </button>
        {/if}
      </div>
      <IconButton
        class="project-new-chat"
        label={$t('New chat in {0}', [name])}
        tooltipSide="left"
        onclick={() => void newProjectChat(workspace.id)}
        disabled={workspace.missing}
      ><SquarePen /></IconButton>
    </div>
    {#if !collapsed}
      <ul class="chats">
        {#if archived}
          <li><button type="button" class="chats__more archive-back" onclick={() => (archiveProject = undefined)}>
            <ArrowLeft size={13} />{$t('Back to chats')}
          </button></li>
        {/if}
        {#each page.visible as item (item.session.id)}
          {@const open = item.children.length > 0 && expandedLeads.includes(item.session.id)}
          <li>
            {@render chat(item.session, item.children.length > 0 && !open ? item.children : [], false)}
            {#if item.children.length > 0}
              <button
                type="button"
                class="chat__toggle"
                aria-expanded={open}
                aria-label={item.children.every((child) => fusionMembership.isSidekick(child.id))
                  ? open ? $t('Hide sidekick chats') : $t('Show sidekick chats')
                  : open ? $t('Hide linked chats') : $t('Show linked chats')}
                onclick={() => toggleLead(item.session.id)}
              >
                <span class="chevron" class:chevron--open={open}><ChevronRight size={12} /></span>
                {#if item.children.length > 1}<span class="chat__count">{item.children.length}</span>{/if}
              </button>
            {/if}
            {#if open}
              <ul class="chats chats--nested">
                {#each item.children as child (child.id)}
                  <li>{@render chat(child, [], true)}</li>
                {/each}
              </ul>
            {/if}
          </li>
        {/each}
        {#if page.visible.length === 0}
          <li class="chats__empty">{$t('No chats yet')}</li>
        {/if}
        {#if page.hasMore}
          <li>
            <button type="button" class="chats__more" onclick={() => showMoreChats(limitKey, page.visible.length)}>
              {$t('Show more')}
            </button>
          </li>
        {/if}
      </ul>
    {/if}
  </div>
{/snippet}

<style>
  .sidebar {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    padding: 0 var(--piui-space-2);
    background: var(--piui-bg-raised);
  }
  .footer {
    display: grid;
    gap: 1px;
    flex: none;
  }
  .footer {
    padding: var(--piui-space-2) 0;
    border-top: 1px solid var(--piui-border-subtle);
  }
  .nav-item {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    height: 30px;
    padding: 0 var(--piui-space-2);
    border: 0;
    border-radius: var(--piui-radius-sm);
    background: transparent;
    color: var(--piui-text-muted);
    text-align: left;
    transition:
      background-color var(--piui-duration-fast) var(--piui-ease-out),
      color var(--piui-duration-fast) var(--piui-ease-out);
  }
  .nav-item:hover {
    background: var(--piui-hover);
    color: var(--piui-text);
  }
  .nav-item[aria-current='page'] {
    background: var(--piui-selected);
    color: var(--piui-text);
  }
  .nano-chip[data-tone='warning'] :global(svg) {
    color: var(--piui-warning);
  }
  .nano-chip[data-tone='danger'] :global(svg),
  .nano-chip[data-tone='danger'] .nano-chip__credits {
    color: var(--piui-danger);
  }
  .nano-chip__credits {
    flex: none;
    font-size: var(--piui-text-xs);
    font-variant-numeric: tabular-nums;
  }
  .nav-item__label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .nav-item :global(.kbd) {
    opacity: 0;
    transition: opacity var(--piui-duration-fast) var(--piui-ease-out);
  }
  .nav-item:hover :global(.kbd),
  .nav-item:focus-visible :global(.kbd) {
    opacity: 1;
  }
  .section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 28px;
    margin-top: var(--piui-space-2);
    padding: 0 var(--piui-space-2);
    color: var(--piui-text-muted);
    font-size: var(--piui-text-xs);
    font-weight: var(--piui-weight-semibold);
    letter-spacing: 0.04em;
    text-transform: uppercase;
    flex: none;
  }
  .section-head__actions,
  .project__actions {
    display: flex;
    gap: 2px;
  }
  .tiny-action {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: var(--piui-radius-xs);
    background: transparent;
    color: var(--piui-text-muted);
  }
  .tiny-action:hover:not(:disabled) {
    background: var(--piui-hover);
    color: var(--piui-text);
  }
  .tree {
    flex: 1;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
    /* The scrollbar sits at the sidebar edge, next to the splitter, without a gap. */
    margin-right: calc(-1 * var(--piui-space-2));
    padding-right: var(--piui-space-2);
    padding-bottom: var(--piui-space-3);
    scrollbar-gutter: stable;
    /* Fallback for engines without scrollbar pseudo-elements. */
    scrollbar-width: thin;
    scrollbar-color: transparent transparent;
  }
  @supports not selector(::-webkit-scrollbar) {
    .sidebar:hover .tree,
    .tree[data-scrolling] {
      scrollbar-color: color-mix(in srgb, var(--piui-border-strong) 28%, transparent) transparent;
    }
  }
  @supports selector(::-webkit-scrollbar) {
    /* Reset the global thin rule so the custom thumb below applies. */
    .tree {
      scrollbar-width: auto;
      scrollbar-color: auto;
    }
    .tree::-webkit-scrollbar {
      width: 8px;
    }
    .tree::-webkit-scrollbar-track,
    .tree::-webkit-scrollbar-corner {
      background: transparent;
    }
    .tree::-webkit-scrollbar-thumb {
      /* Keep the 8px drag target, with a 5px thumb clear of the splitter. */
      border-left: 1px solid transparent;
      border-right: 2px solid transparent;
      background-clip: padding-box;
      border-radius: var(--piui-radius-full);
      background-color: transparent;
    }
    /* A faint hint while the list scrolls without the pointer in the menu. */
    .tree[data-scrolling]::-webkit-scrollbar-thumb {
      background-color: color-mix(in srgb, var(--piui-border-strong) 28%, transparent);
    }
    /* Pointer anywhere in the menu: the same quiet presence as a hovered thumb. */
    .sidebar:hover .tree::-webkit-scrollbar-thumb {
      background-color: color-mix(in srgb, var(--piui-border-strong) 62%, transparent);
    }
    .sidebar:hover .tree::-webkit-scrollbar-thumb:hover {
      background-color: color-mix(in srgb, var(--piui-border-strong) 78%, transparent);
    }
    /* Pressed or dragged: strongest, independent of hover so it never vanishes mid-drag. */
    .tree::-webkit-scrollbar-thumb:active,
    .sidebar .tree::-webkit-scrollbar-thumb:active,
    .sidebar:hover .tree::-webkit-scrollbar-thumb:active {
      background-color: var(--piui-border-strong);
    }
  }
  .loading {
    padding: var(--piui-space-2);
  }
  .project {
    margin-top: 2px;
  }
  .project__row {
    display: flex;
    align-items: center;
    border-radius: var(--piui-radius-sm);
  }
  .project__row:hover {
    background: var(--piui-hover);
  }
  .project__row :global(.project-new-chat) {
    flex: none;
    margin-inline-end: var(--piui-space-1);
  }
  .project__row .project__actions {
    padding-right: 4px;
    opacity: 0;
  }
  .project__row:hover .project__actions,
  .project__row:focus-within .project__actions {
    opacity: 1;
  }
  @media (hover: none) {
    .project__row .project__actions { opacity: 1; }
    .project__actions .tiny-action,
    .project__row :global(.project-new-chat) { min-width: 44px; min-height: 44px; }
  }
  .project__toggle {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 1;
    min-width: 0;
    height: 30px;
    padding: 0 var(--piui-space-1) 0 2px;
    border: 0;
    background: transparent;
    color: var(--piui-text);
    text-align: left;
  }
  .project__toggle :global(svg) {
    flex: none;
    color: var(--piui-text-muted);
  }
  .project__name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    font-weight: var(--piui-weight-medium);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chevron {
    display: inline-flex;
    transition: transform var(--piui-duration-fast) var(--piui-ease-out);
  }
  .chevron--open {
    transform: rotate(90deg);
  }
  .tag {
    display: inline-flex;
    align-items: center;
    padding: 0 4px;
    border-radius: var(--piui-radius-xs);
    background: var(--piui-surface-2);
    color: var(--piui-text-muted);
    font-size: var(--piui-text-xs);
  }
  .tag--warn {
    background: var(--piui-warning-surface);
    color: var(--piui-warning);
  }
  .chats {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 1px;
    margin: 0;
    padding: 1px 0 4px 22px;
    list-style: none;
  }
  .chat {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    width: 100%;
    height: 28px;
    padding: 0 var(--piui-space-2);
    border: 0;
    border-radius: var(--piui-radius-sm);
    background: transparent;
    color: var(--piui-text-muted);
    text-align: left;
  }
  .chat:hover {
    background: var(--piui-hover);
    color: var(--piui-text);
  }
  .chat--current {
    background: var(--piui-selected);
    color: var(--piui-text);
  }
  .chat:focus-visible {
    outline-offset: -2px;
  }
  .chat__title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chat__pin {
    display: inline-flex;
    flex: none;
    color: var(--piui-accent);
  }
  .chat__end {
    display: inline-flex;
    align-items: center;
    flex: none;
  }
  .chat__actions {
    position: absolute;
    top: 3px;
    right: 4px;
    display: flex;
    gap: 1px;
    border-radius: var(--piui-radius-xs);
    pointer-events: none;
    opacity: 0;
    transition: opacity var(--piui-duration-fast) var(--piui-ease-out);
  }
  .chat__end:empty {
    display: none;
  }
  .chats > li:has(> .chat__toggle) > .chat__actions {
    right: 32px;
  }
  .chats > li:hover:not(:has(> .chats:hover)) > .chat__actions,
  .chats > li:focus-within:not(:has(> .chats:focus-within)) > .chat__actions {
    opacity: 1;
    pointer-events: auto;
  }
  .chats > li:hover:not(:has(> .chats:hover)),
  .chats > li:focus-within:not(:has(> .chats:focus-within)) {
    --row-actions: 48px;
  }
  .chats > li > button.chat {
    padding-right: calc(var(--piui-space-2) + var(--row-actions));
  }
  .chat--renaming {
    padding: 0 4px;
  }
  .chats > li:has(> .chat__toggle) > .chat--renaming {
    padding-right: 52px;
  }
  .chat__rename-input {
    width: 100%;
    height: 24px;
    padding: 0 var(--piui-space-1);
    border: 1px solid var(--piui-focus);
    border-radius: var(--piui-radius-xs);
    background: var(--piui-bg-raised);
    color: var(--piui-text);
    font: inherit;
    outline: none;
  }
  .chat__rename-error {
    margin: 2px 0;
    padding: 0 var(--piui-space-2);
    color: var(--piui-danger);
    font-size: var(--piui-text-xs);
    line-height: var(--piui-leading-tight);
  }
  .chat__attention {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--piui-accent);
    flex: none;
  }
  .chat__worktree {
    display: inline-flex;
    flex: none;
    color: var(--piui-accent);
  }
  .chat__worktree--gone {
    color: var(--piui-text-faint);
  }
  .chats > li {
    --row-actions: 0px;
    position: relative;
  }
  .chats > li:has(> .chat__toggle) > button.chat {
    padding-right: calc(44px + var(--row-actions));
  }
  .chat__toggle {
    position: absolute;
    top: 3px;
    right: 4px;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: 22px;
    padding: 0 4px;
    border: 0;
    border-radius: var(--piui-radius-xs);
    background: transparent;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-xs);
  }
  .chat__toggle:hover {
    background: var(--piui-hover);
    color: var(--piui-text);
  }
  .chat__count {
    font-variant-numeric: tabular-nums;
  }
  .chats--nested {
    margin-left: var(--piui-space-2);
    padding: 1px 0 2px var(--piui-space-2);
    border-left: 1px solid var(--piui-border);
    border-bottom-left-radius: var(--piui-radius-sm);
  }
  .chats__empty {
    margin: 2px 0 6px;
    padding: 0 var(--piui-space-2);
    color: var(--piui-text-faint);
    font-size: var(--piui-text-sm);
  }
  .chats__more {
    display: block;
    width: 100%;
    height: 26px;
    padding: 0 var(--piui-space-2);
    border: 0;
    border-radius: var(--piui-radius-sm);
    background: transparent;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
    text-align: left;
  }
  .chats__more.archive-back {
    display: flex;
    align-items: center;
    gap: var(--piui-space-1);
  }
  .chats__more:hover {
    background: var(--piui-hover);
    color: var(--piui-text);
  }
  .chat-tooltip {
    position: fixed;
    z-index: var(--piui-z-tooltip);
    display: grid;
    gap: 4px;
    max-width: min(340px, 100vw - 16px);
    padding: 8px 10px;
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-md);
    background: var(--piui-surface-3);
    color: var(--piui-text);
    box-shadow: var(--piui-shadow-2);
    font-size: var(--piui-text-sm);
    line-height: var(--piui-leading-tight);
    transform: translateY(-50%);
    pointer-events: none;
    animation: piui-fade-in var(--piui-duration-fast) var(--piui-ease-out);
  }
  .chat-tooltip__title {
    color: var(--piui-text);
    font-weight: var(--piui-weight-medium);
    overflow-wrap: anywhere;
  }
  .chat-tooltip__row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    color: var(--piui-text-muted);
  }
  .chat-tooltip__row :global(svg) {
    flex: none;
  }
  .chat-tooltip__row span,
  .chat-tooltip__row time {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chat-tooltip__model {
    color: var(--piui-text);
  }
  .hint {
    padding: var(--piui-space-2);
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  .link {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--piui-accent);
  }
</style>
