<script lang="ts">
  import { untrack } from 'svelte';
  // The picked files of the composer and their uploads. Picking opens the host's system
  // dialog; no path reaches this component. `locked`: a send carrying these files waits for
  // its answer, so they can be neither removed nor resumed.
  import type { NanoCloudAttachmentPolicyV1 } from '../../../../../../contracts/nano-cloud-rich-v1';
  import { useTranslation } from '../../../features/locale/context';
  import type { TrayItem, UploadTray } from '../../cloud-transfer/uploadTray';

  let { tray, policy, picking = false, locked = false, onPick }: {
    tray: UploadTray;
    policy: NanoCloudAttachmentPolicyV1;
    picking?: boolean;
    locked?: boolean;
    onPick: () => void;
  } = $props();
  const t = useTranslation();
  let items = $state<readonly TrayItem[]>(untrack(() => tray.get()));
  $effect(() => tray.subscribe((next) => { items = next; }));

  const percent = (item: TrayItem) =>
    item.upload.state === 'uploading' && item.upload.size > 0 ? Math.floor((item.upload.sent * 100) / item.upload.size) : item.upload.state === 'uploaded' ? 100 : 0;
  const sendable = $derived.by(() => { void items; return tray.sendable(policy); });
</script>

<section class="tray" aria-label={$t('Attachments')}>
  {#if items.length > 0}
    <ul>
      {#each items as item (item.file.file)}
        <li>
          <span class="name">{item.file.name}</span>
          {#if item.failure !== null}
            <span class="note danger">{$t('Upload failed.')}</span>
          {:else if item.upload.state === 'paused'}
            <span class="note">{item.upload.reason === 'busy' ? $t('Another upload of this file is running.') : $t('Upload interrupted.')}</span>
          {:else if item.upload.state === 'uploading' || item.upload.state === 'uploaded'}
            <span role="progressbar" aria-label={$t('Upload of {0}', [item.file.name])} aria-valuemin="0" aria-valuemax="100" aria-valuenow={percent(item)}>{percent(item)}%</span>
          {/if}
          {#if item.file.route === 'upload' && item.upload.state !== 'uploaded' && !item.busy && !item.removing && (item.failure !== null || item.upload.state !== 'pending')}
            <button type="button" disabled={locked} onclick={() => void tray.resume(item.file.file)}>{$t('Continue upload')}</button>
          {/if}
          <button type="button" disabled={item.removing || locked} onclick={() => void tray.remove(item.file.file)} aria-label={$t('Remove {0}', [item.file.name])}>{$t('Remove')}</button>
        </li>
      {/each}
    </ul>
  {/if}
  <div class="actions">
    <button type="button" disabled={picking || locked || items.length >= policy.maxCount} onclick={onPick}>{$t('Attach files')}</button>
    {#if !sendable.ok && items.length > 0}
      <span class="note" role="status">
        {#if sendable.code === 'attachment-count'}{$t('Too many attachments for one message.')}
        {:else if sendable.code === 'attachment-too-large'}{$t('The attachments are too large for one message.')}
        {:else if sendable.code === 'attachment-empty'}{$t('This file is empty.')}
        {:else}{$t('A file is still uploading. Send when every file is uploaded.')}{/if}
      </span>
    {/if}
  </div>
</section>

<style>
  .tray { display: grid; gap: var(--piui-space-2); }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--piui-space-1); }
  li { display: flex; flex-wrap: wrap; align-items: center; gap: var(--piui-space-2); padding: var(--piui-space-1) var(--piui-space-2); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-md); }
  .name { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
  .note { color: var(--piui-text-muted); font-size: var(--piui-text-sm); }
  .danger { color: var(--piui-danger); }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--piui-space-2); }
  button { padding: var(--piui-space-1) var(--piui-space-2); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-md); background: var(--piui-surface-1); color: inherit; cursor: pointer; }
  button:disabled { color: var(--piui-text-disabled); cursor: default; }
</style>
