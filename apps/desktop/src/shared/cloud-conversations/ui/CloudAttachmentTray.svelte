<script lang="ts">
  import { untrack } from 'svelte';
  // The picked files of the composer and their uploads; without files, nothing. The owner
  // picks them in the host's system dialog, no path reaches this component. `locked`: a send
  // carrying these files waits for its answer, so they can be neither removed nor resumed.
  import X from '@lucide/svelte/icons/x';
  import type { NanoCloudAttachmentPolicyV1 } from '../../../../../../contracts/nano-cloud-rich-v1';
  import { useTranslation } from '../../../features/locale/context';
  import { IconButton } from '../../../lib/ui';
  import type { TrayItem, UploadTray } from '../../cloud-transfer/uploadTray';

  let { tray, policy, locked = false }: {
    tray: UploadTray;
    policy: NanoCloudAttachmentPolicyV1;
    locked?: boolean;
  } = $props();
  const t = useTranslation();
  let items = $state<readonly TrayItem[]>(untrack(() => tray.get()));
  $effect(() => tray.subscribe((next) => { items = next; }));

  const percent = (item: TrayItem) =>
    item.upload.state === 'uploading' && item.upload.size > 0 ? Math.floor((item.upload.sent * 100) / item.upload.size) : item.upload.state === 'uploaded' ? 100 : 0;
  const sendable = $derived.by(() => { void items; return tray.sendable(policy); });
</script>

{#if items.length > 0}
  <section class="tray" aria-label={$t('Attachments')}>
    <ul>
      {#each items as item (item.file.file)}
        <li>
          <span class="name" title={item.file.name}>{item.file.name}</span>
          {#if item.failure !== null}
            <span class="note danger">{$t('Upload failed.')}</span>
          {:else if item.upload.state === 'paused'}
            <span class="note">{item.upload.reason === 'busy' ? $t('Another upload of this file is running.') : $t('Upload interrupted.')}</span>
          {:else if item.upload.state === 'uploading' || item.upload.state === 'uploaded'}
            <span class="note" role="progressbar" aria-label={$t('Upload of {0}', [item.file.name])} aria-valuemin="0" aria-valuemax="100" aria-valuenow={percent(item)}>{percent(item)}%</span>
          {/if}
          {#if item.file.route === 'upload' && item.upload.state !== 'uploaded' && !item.busy && !item.removing && (item.failure !== null || item.upload.state !== 'pending')}
            <button type="button" class="resume" disabled={locked} onclick={() => void tray.resume(item.file.file)}>{$t('Continue upload')}</button>
          {/if}
          <IconButton size="sm" label={$t('Remove {0}', [item.file.name])} disabled={item.removing || locked} onclick={() => void tray.remove(item.file.file)}><X /></IconButton>
        </li>
      {/each}
    </ul>
    {#if !sendable.ok}
      <p class="note" role="status">
        {#if sendable.code === 'attachment-count'}{$t('Too many attachments for one message.')}
        {:else if sendable.code === 'attachment-too-large'}{$t('The attachments are too large for one message.')}
        {:else if sendable.code === 'attachment-empty'}{$t('This file is empty.')}
        {:else}{$t('A file is still uploading. Send when every file is uploaded.')}{/if}
      </p>
    {/if}
  </section>
{/if}

<style>
  .tray { display: grid; gap: 6px; padding: 10px 12px 0; }
  ul { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; list-style: none; }
  li { display: inline-flex; align-items: center; gap: 8px; max-width: 100%; padding: 4px 4px 4px 10px; border: 1px solid var(--piui-border-subtle); border-radius: var(--piui-radius-md); background: var(--piui-bg-raised); }
  .name { min-width: 0; max-width: 240px; overflow: hidden; font-size: var(--piui-text-sm); text-overflow: ellipsis; white-space: nowrap; }
  .note { margin: 0; color: var(--piui-text-muted); font-size: var(--piui-text-sm); }
  .danger { color: var(--piui-danger); }
  .resume { padding: 0; border: 0; background: transparent; color: var(--piui-accent); font-size: var(--piui-text-sm); }
  .resume:disabled { color: var(--piui-text-disabled); }
</style>
