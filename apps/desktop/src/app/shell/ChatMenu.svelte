<script lang="ts">
  import type { Snippet } from 'svelte';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Pin from '@lucide/svelte/icons/pin';
  import PinOff from '@lucide/svelte/icons/pin-off';
  import ArchiveBox from '@lucide/svelte/icons/archive';
  import ArchiveRestore from '@lucide/svelte/icons/archive-restore';
  import SmilePlus from '@lucide/svelte/icons/smile-plus';
  import Columns2 from '@lucide/svelte/icons/columns-2';
  import MonitorSmartphone from '@lucide/svelte/icons/monitor-smartphone';
  import MessageSquareShare from '@lucide/svelte/icons/message-square-share';
  import Trash from '@lucide/svelte/icons/trash-2';
  import { t } from '../../features/locale/language';
  import { ContextMenu, type MenuEntry } from '../../lib/ui';
  import type { WorkspaceSession, WorkspaceSummary } from '../../../../../contracts/workspace-v15';
  import { useWorkspace } from './context';
  import { interfaceMode } from './interfaceMode.svelte';
  import { fusionMembership } from '../fusion/fusionMembership.svelte';
  import { nanoAccount } from '../nano/nanoAccount.svelte';
  import { isNativeWorkHarness, nanoWorkRecovery } from '../nano/nanoWorkRecovery.svelte';
  import { remoteMode } from '../nano/remoteMode';

  interface Props {
    session: WorkspaceSession;
    canOrganize: boolean;
    approval: boolean;
    project: WorkspaceSummary | undefined;
    linkParentOf?: (sessionId: string) => string | undefined;
    row: Snippet<[Record<string, unknown>]>;
    onRename: (session: WorkspaceSession) => void;
    onMark: (target: { kind: 'session'; id: string }) => void;
    onOpenBeside?: (sessionId: string) => void;
    onMoveWork: (sessionId: string, destination?: 'web') => void;
    onDeleteSession: (sessionId: string) => void;
    onNavigate: () => void;
  }
  let { session, canOrganize, approval, project, linkParentOf = undefined, row, onRename, onMark, onOpenBeside = undefined, onMoveWork, onDeleteSession, onNavigate }: Props = $props();
  const store = useWorkspace();

  function go(action: () => void): void {
    action();
    onNavigate();
  }

  /** Rename, pin, archive, mark and delete for one chat; a sidekick in use and a pipeline member cannot be deleted here. */
  function chatItems(): MenuEntry[] {
    const running = ['starting', 'running', 'stopping'].includes(session.status);
    const pinned = store.isChatPinned(session.id);
    const archived = store.isChatArchived(session.id);
    const deletable = !session.runId && !fusionMembership.isCurrentSidekick(session.id) && !remoteMode;
    const transferable = !remoteMode && !store.safeMode && nanoAccount.signedIn && !session.runId
      && (fusionMembership.peek(session.id)?.role === null || fusionMembership.isMovableLead(session.id)) && !linkParentOf?.(session.id)
      && project?.trust === 'trusted' && !project.missing;
    const personal = session.harness === 'nano' && (session.model?.provider === undefined || session.model.provider === 'nano');
    const capabilities = nanoAccount.status?.capabilities;
    // A move that has started can always be finished: its chat is paused until then.
    const moving = nanoWorkRecovery.get(session.id);
    const canMove = transferable && (moving || !interfaceMode.hides('transfer')) && capabilities?.executionHosts === true && (isNativeWorkHarness(session.harness) || personal);
    const canCopy = transferable && !interfaceMode.hides('transfer') && personal && capabilities?.contextTransfer === true && !moving;
    return [
      { label: $t('Rename…'), icon: Pencil, onSelect: () => onRename(session) },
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
      ...(interfaceMode.hides('marks') ? [] : [{ label: $t('Mark…'), icon: SmilePlus, onSelect: () => onMark({ kind: 'session', id: session.id }) }]),
      ...(onOpenBeside && !interfaceMode.hides('split') ? [{ label: $t('Open to the side'), icon: Columns2, onSelect: () => onOpenBeside?.(session.id) }] : []),
      ...(canCopy ? [{ label: $t('Continue in Nano Web'), icon: MessageSquareShare,
        disabled: session.status !== 'idle' && session.status !== 'running' && session.status !== 'closed',
        onSelect: () => go(() => onMoveWork(session.id, 'web')) }] : []),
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
</script>

<ContextMenu items={chatItems()}>
  {#snippet target(menuProps)}
    {@render row(menuProps)}
  {/snippet}
</ContextMenu>
