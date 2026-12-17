<script lang="ts">
  import { t } from '../../features/locale/language';
  import { Button } from '../../lib/ui';
  import { cloudErrorCopy, type CloudConversations, type CloudDetachReason } from './cloudConversations.svelte';

  interface Props {
    cloud: CloudConversations;
    conversation: string;
  }
  let { cloud, conversation }: Props = $props();

  const notice = $derived(cloud.notice(conversation));
  const status = $derived(cloud.status(conversation));
  let checking = $state(false);

  async function check(): Promise<void> {
    if (checking) return;
    checking = true;
    try {
      await cloud.check(conversation);
    } finally {
      checking = false;
    }
  }

  // Showing another location never stops following a reply (`cloudConversations.svelte.ts`): only these two remain.
  function detachedText(reason: CloudDetachReason): string {
    if (reason === 'found') return $t('A reply is still being written in Nano Cloud. Reconnect to follow it.');
    return $t('The connection to this reply was lost. It may still be running in Nano Cloud.');
  }
</script>

{#if notice?.kind === 'unconfirmed'}
  <div class="notice notice--warning" role="alert">
    <p>{$t('Nano Desktop could not confirm that Nano Cloud received this message. It was not sent again.')}</p>
    <div class="notice__actions">
      <Button size="sm" variant="ghost" loading={checking} onclick={() => void check()}>{$t('Check conversation')}</Button>
      <Button size="sm" variant="ghost" disabled={checking || status?.phase === 'sending'} onclick={() => void cloud.retry(conversation)}>{$t('Send again')}</Button>
    </div>
  </div>
{:else if notice !== undefined}
  <div class="notice" class:notice--danger={notice.kind === 'failed'} role={notice.kind === 'failed' ? 'alert' : 'status'}>
    <p>
      {#if notice.kind === 'busy'}
        {$t('Another reply is still being written in this conversation. Send your message when it has finished.')}
      {:else if notice.kind === 'lost'}
        {$t('Nano Cloud no longer knows this reply. The conversation shows what Nano Cloud saved; the end of the reply may be missing.')}
      {:else if notice.kind === 'reconnect-failed'}
        {$t('Could not reconnect to this reply. It may still be running in Nano Cloud.')}
      {:else if notice.kind === 'branch-unconfirmed'}
        {$t('It is not known whether the branch was created. It was not created again; the conversation list shows it if it was.')}
      {:else if notice.kind === 'download-interrupted'}
        {$t('The download broke off. Nothing was saved; the chosen file is unchanged.')}
      {:else if notice.kind === 'failed'}
        {$t(cloudErrorCopy(notice.code))}
      {/if}
    </p>
    <div class="notice__actions">
      <Button size="sm" variant="ghost" onclick={() => cloud.dismiss(conversation)}>{$t('Dismiss')}</Button>
    </div>
  </div>
{:else if status?.detached !== undefined}
  <div class="notice" role="status">
    <p>{detachedText(status.detached)}</p>
  </div>
{/if}

<style>
  .notice {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--piui-space-3);
    width: min(760px, calc(100% - 32px));
    margin: 0 auto var(--piui-space-2);
    padding: var(--piui-space-2) var(--piui-space-3);
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-md);
    background: var(--piui-surface-1);
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  .notice p {
    margin: 0;
    line-height: var(--piui-leading-normal);
  }
  .notice--warning {
    border-color: var(--piui-warning-border);
    background: var(--piui-warning-surface);
    color: var(--piui-warning-text);
  }
  .notice--danger {
    border-color: var(--piui-danger-border);
    background: var(--piui-danger-surface);
    color: var(--piui-danger-text);
  }
  .notice__actions {
    display: flex;
    flex: none;
    gap: var(--piui-space-1);
  }
</style>
