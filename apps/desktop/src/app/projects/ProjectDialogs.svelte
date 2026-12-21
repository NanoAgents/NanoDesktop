<script lang="ts">
  import { untrack } from 'svelte';
  import { t } from '../../features/locale/language';
  import { Button, Dialog, Input, toasts } from '../../lib/ui';
  import { errorMessage } from '../workspaceStore.svelte';
  import { useWorkspace } from '../shell/context';
  import OpenNativeSessionDialog from '../shell/OpenNativeSessionDialog.svelte';
  import Mark from '../marks/Mark.svelte';
  import { marks } from '../marks/marks.svelte';
  import ProjectMark from '../marks/ProjectMark.svelte';
  import ProjectMarkPicker from '../marks/ProjectMarkPicker.svelte';
  import { projectRemoval, type ProjectDialogRequest } from './projectActions';
  import { chosenMark, saveProjectSettings, startingLook, withColor, withIcon } from './projectSettings';

  interface Props {
    request: ProjectDialogRequest | undefined;
    onClose: () => void;
    onNavigate: () => void;
  }
  let { request, onClose, onNavigate }: Props = $props();
  const store = useWorkspace();

  let name = $state(untrack(() => (request?.kind === 'settings' ? request.workspace.name : '')));
  /** An emoji or shape mark stays, and nothing is checked, until a color or an icon is chosen. */
  let look = $state(untrack(() => startingLook(request?.kind === 'settings' ? marks.project(request.workspace.id) : undefined)));
  let busy = $state(false);
  let error = $state('');
  const removal = $derived(request?.kind === 'remove' ? projectRemoval(request.workspace.id, store.catalog.sessions) : undefined);
  const trimmed = $derived(name.trim());
  const nameChanged = $derived(request?.kind === 'settings' && trimmed !== '' && trimmed !== request.workspace.name);
  const newMark = $derived(chosenMark(request?.kind === 'settings' ? marks.project(request.workspace.id) : undefined, look));

  function close(): void {
    if (busy) return;
    error = '';
    onClose();
  }

  function openNative(sessionId: string): void {
    const projectId = request?.workspace.id;
    onClose();
    void store.loadCatalog(projectId).then(() => store.openSession(sessionId))
      .catch(() => toasts.error($t('Could not open the session')));
    onNavigate();
  }

  async function save(): Promise<void> {
    if (request?.kind !== 'settings' || busy || !trimmed || !(nameChanged || newMark)) return;
    const id = request.workspace.id;
    busy = true;
    error = '';
    try {
      await saveProjectSettings({
        rename: nameChanged ? () => store.renameProject(id, trimmed) : undefined,
        mark: newMark,
        writeMark: (mark) => marks.setProject(id, mark),
      });
      busy = false;
      onClose();
    } catch (cause) {
      error = errorMessage(cause);
      busy = false;
    }
  }

  async function remove(): Promise<void> {
    if (!request || busy || removal?.blocked) return;
    const label = request.workspace.name;
    busy = true;
    error = '';
    try {
      await store.removeProject(request.workspace.id);
      busy = false;
      onClose();
      toasts.success($t('Folder removed from Nano Desktop'), label);
    } catch (cause) {
      error = errorMessage(cause);
      busy = false;
    }
  }
</script>

{#if request?.kind === 'open-native'}
  <OpenNativeSessionDialog projectId={request.workspace.id} {onClose} onOpen={openNative} />
{:else if request?.kind === 'settings'}
  <Dialog
    open
    title={$t('Project settings')}
    size="sm"
    closeLabel={$t('Close')}
    onOpenChange={(open) => {
      if (!open) close();
    }}
  >
    <div class="settings">
      <form
        id="project-settings-form"
        onsubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {#if look.color && look.icon}
          <Mark mark={{ kind: 'icon', icon: look.icon, color: look.color }} size={28} />
        {:else}
          <ProjectMark workspaceId={request.workspace.id} size={28} />
        {/if}
        <Input bind:value={name} aria-label={$t('Project name')} maxlength={120} disabled={busy} invalid={!trimmed} />
      </form>
      <ProjectMarkPicker
        color={look.color}
        icon={look.icon}
        disabled={busy}
        onColor={(value) => {
          if (!busy) look = withColor(look, value);
        }}
        onIcon={(value) => {
          if (!busy) look = withIcon(look, value);
        }}
      />
    </div>
    {#if error}<p class="error" role="alert">{$t(error)}</p>{/if}
    {#snippet footer()}
      <Button variant="ghost" onclick={close} disabled={busy}>{$t('Cancel')}</Button>
      <Button variant="primary" type="submit" form="project-settings-form" loading={busy} disabled={!trimmed || !(nameChanged || newMark)}>{$t('Save')}</Button>
    {/snippet}
  </Dialog>
{:else if request?.kind === 'remove'}
  <Dialog
    open
    title={$t('Remove {0} from Nano Desktop?', [request.workspace.name])}
    size="sm"
    closeLabel={$t('Close')}
    onOpenChange={(open) => {
      if (!open) close();
    }}
  >
    <p class="text">{$t('Nano Desktop forgets this folder. Its chats, pipelines and automations disappear from Nano Desktop, and automations stop running.')}</p>
    <p class="text"><strong>{$t('Nothing is deleted from disk.')}</strong> {$t('Adding the folder again starts a new entry.')}</p>
    {#if removal?.blocked}
      <p class="error" role="alert">{$t('Stop the agents running in this folder first ({0}).', [removal.running])}</p>
    {:else if removal && removal.chats > 0}
      <p class="muted">{$t('{0} chats will be hidden.', [removal.chats])}</p>
    {/if}
    {#if error}<p class="error" role="alert">{$t(error)}</p>{/if}
    {#snippet footer()}
      <Button variant="ghost" onclick={close} disabled={busy}>{$t('Cancel')}</Button>
      <Button variant="danger" loading={busy} disabled={removal?.blocked} onclick={() => void remove()}>{$t('Remove from Nano Desktop')}</Button>
    {/snippet}
  </Dialog>
{/if}

<style>
  .settings {
    display: grid;
    gap: var(--piui-space-3);
  }
  form {
    display: flex;
    align-items: center;
    gap: var(--piui-space-3);
  }
  form :global(.input) {
    flex: 1;
    min-width: 0;
  }
  .text {
    margin: 0 0 var(--piui-space-2);
    color: var(--piui-text-muted);
    line-height: var(--piui-leading-normal);
  }
  .text strong {
    color: var(--piui-text);
  }
  .muted {
    margin: 0;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  .error {
    margin: var(--piui-space-2) 0 0;
    color: var(--piui-danger);
  }
</style>
