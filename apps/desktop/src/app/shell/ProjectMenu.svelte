<script lang="ts">
  import Ellipsis from '@lucide/svelte/icons/ellipsis';
  import FolderMinus from '@lucide/svelte/icons/folder-minus';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Pin from '@lucide/svelte/icons/pin';
  import PinOff from '@lucide/svelte/icons/pin-off';
  import ScrollText from '@lucide/svelte/icons/scroll-text';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import SmilePlus from '@lucide/svelte/icons/smile-plus';
  import UsersRound from '@lucide/svelte/icons/users-round';
  import Workflow from '@lucide/svelte/icons/workflow';
  import ArchiveBox from '@lucide/svelte/icons/archive';
  import KanbanSquare from '@lucide/svelte/icons/square-kanban';
  import { t } from '../../features/locale/language';
  import { Menu, toasts, type MenuEntry } from '../../lib/ui';
  import type { WorkspaceSummary } from '../../../../../contracts/workspace-v15';
  import type { BoardRegistry } from '../board/boardStore.svelte';
  import { isPinned, type ProjectDialogRequest } from '../projects/projectActions';
  import { useWorkspace } from './context';
  import { interfaceMode } from './interfaceMode.svelte';
  import { remoteMode, hostSupports, pipelineSectionAvailable } from '../nano/remoteMode';

  interface Props {
    workspace: WorkspaceSummary;
    name: string;
    archivedCount: number;
    boards: BoardRegistry | undefined;
    onTrust: (workspace: WorkspaceSummary) => void;
    onNavigate: () => void;
    onDialog: (request: ProjectDialogRequest) => void;
    onMark: (target: { kind: 'project'; id: string }) => void;
    onArchive: (workspaceId: string) => void;
  }
  let { workspace, name, archivedCount, boards, onTrust, onNavigate, onDialog, onMark, onArchive }: Props = $props();
  const store = useWorkspace();

  function go(action: () => void): void {
    action();
    onNavigate();
  }

  /** Read-only history of this folder (or personal chats) across the connected harnesses. */
  function historyItems(): MenuEntry[] {
    if (interfaceMode.hides('history')) return [];
    return [{
      label: $t('Session history'),
      icon: ScrollText,
      onSelect: () => go(() => store.navigate({ name: 'history', workspaceId: workspace.id })),
    }];
  }

  /** "Board" when the project's board is on, else "Enable board"; then "Team". */
  function boardItems(): MenuEntry[] {
    if (interfaceMode.hides('board')) return [];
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

  /** Rename, pin and remove act on PiUI's registry only, never on the folder. */
  function manageItems(): MenuEntry[] {
    const pinned = isPinned(store.projectSummaries, workspace.id);
    return [
      { type: 'separator' },
      ...(!interfaceMode.hides('history') && !remoteMode && !store.safeMode && workspace.trust === 'trusted' && !workspace.missing
        && hostSupports('workspace_native_sessions_v1', 'workspace_bind_native_session_v1')
        ? [{ label: $t('Open existing session…'), icon: ScrollText, onSelect: () => onDialog({ kind: 'open-native', workspace }) }]
        : []),
      ...(interfaceMode.hides('marks') ? [] : [{ label: $t('Mark…'), icon: SmilePlus, onSelect: () => onMark({ kind: 'project', id: workspace.id }) }]),
      { label: $t('Rename…'), icon: Pencil, onSelect: () => onDialog({ kind: 'rename', workspace }) },
      {
        label: pinned ? $t('Unpin') : $t('Pin to top'),
        icon: pinned ? PinOff : Pin,
        onSelect: () => void store.setProjectPinned(workspace.id, !pinned).catch(() => toasts.error($t('Could not update the project'))),
      },
      { label: $t('Remove from Nano Desktop…'), icon: FolderMinus, danger: true, disabled: store.safeMode, onSelect: () => onDialog({ kind: 'remove', workspace }) },
    ];
  }

  function archiveMenu(): MenuEntry[] {
    if (!archivedCount) return [];
    return [{ label: $t('Archived chats'), icon: ArchiveBox, onSelect: () => onArchive(workspace.id) }];
  }

  /** Personal chats, and any project in a remote browser. */
  const sharedItems = $derived<MenuEntry[]>([
    ...(!workspace.personal && workspace.trust === 'trusted' && hostSupports('board_command_v1', 'teammates_command_v1') ? boardItems() : []),
    ...(!workspace.personal && pipelineSectionAvailable('systems') ? [{ label: $t('Pipelines'), icon: Workflow, onSelect: () => go(() => { store.selectWorkspace(workspace.id); store.navigate({ name: 'pipelines', section: 'systems' }); }) }] : []),
    ...historyItems(),
    ...archiveMenu(),
  ]);
</script>

{#if !workspace.personal && !remoteMode}
  <Menu
    align="end"
    items={[
      ...(workspace.trust === 'restricted'
        ? [{ label: $t('Trust this folder…'), icon: ShieldCheck, onSelect: () => onTrust(workspace) }]
        : []),
      ...boardItems(),
      ...(interfaceMode.hides('pipelines') ? [] : [{ label: $t('Pipelines'), icon: Workflow, onSelect: () => go(() => { store.selectWorkspace(workspace.id); store.navigate({ name: 'pipelines', section: 'systems' }); }) }]),
      ...historyItems(),
      ...archiveMenu(),
      ...manageItems(),
    ]}
  >
    {#snippet trigger(props)}
      <button type="button" class="tiny-action" aria-label={$t('Options for {0}', [name])} {...props}><Ellipsis size={14} /></button>
    {/snippet}
  </Menu>
{:else if sharedItems.length}
  <Menu align="end" items={sharedItems}>
    {#snippet trigger(props)}
      <button type="button" class="tiny-action" aria-label={$t('Options for {0}', [name])} {...props}><Ellipsis size={14} /></button>
    {/snippet}
  </Menu>
{/if}
