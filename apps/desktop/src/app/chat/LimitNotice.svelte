<script lang="ts">
  import { language, t } from '../../features/locale/language';
  import type { SessionSnapshot } from '../../host-api/workspaceClient';
  import { Button, toasts } from '../../lib/ui';
  import { resetTime } from '../../shared/conversation/usageLimit';
  import { errorMessage } from '../workspaceStore.svelte';
  import { limitContinue } from './limitContinue.svelte';

  let { sessionId, reset, snapshot }: { sessionId: string; reset: number; snapshot: () => SessionSnapshot | undefined } = $props();
  const waits = $derived(limitContinue.waiting[sessionId] === reset);
  const time = $derived(resetTime(reset, Date.now(), $language));

  function wait(): void {
    limitContinue.start(sessionId, reset, {
      message: $t('Continue from where you stopped.'), snapshot, failed: (error) => toasts.error($t(errorMessage(error))),
    });
  }
</script>

<p class="limit" role="status">
  {$t(waits ? 'Continues after {0}' : 'Limit until {0}', [time])}
  {#if waits}
    <Button size="sm" variant="ghost" onclick={() => limitContinue.cancel(sessionId)}>{$t('Cancel')}</Button>
  {:else}
    <Button size="sm" variant="ghost" onclick={wait}>{$t('Continue then')}</Button>
  {/if}
</p>

<style>
  .limit {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    margin: 0;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
</style>
