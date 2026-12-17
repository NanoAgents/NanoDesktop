<script lang="ts">
  import type { CaseView } from '../../../../../contracts/nano-cloud-cases-v2';
  import { t } from '../../features/locale/language';
  import { Button, Textarea } from '../../lib/ui';
  import type { CaseFeed } from './caseFeed.svelte';

  let { feed, view, kind }: { feed: CaseFeed; view: CaseView; kind: 'decision' | 'comment' | 'control' } = $props();
  let note = $state('');

  function act(action: 'comment' | 'stop' | 'retry' | 'approve' | 'reject') {
    if (feed.live !== view) return;
    const command = {
      id: view.card.id, version: view.card.version, requestId: crypto.randomUUID(), deskVersion: view.deskVersion,
    };
    if (action === 'approve' || action === 'reject') {
      if (view.decisionId) void feed.post({ ...command, action, note: note.trim() || null, decisionId: view.decisionId });
    } else if (action === 'comment') {
      if (note.trim()) void feed.post({ ...command, action, note: note.trim() });
    } else void feed.post({ ...command, action });
  }
</script>

{#if kind === 'control'}
  {#if view.actions.includes('stop')}
    <Button disabled={feed.blocked('stop')} onclick={() => act('stop')}>{$t('Stop calculation')}</Button>
  {:else if view.actions.includes('retry')}
    <Button disabled={feed.blocked('retry')} onclick={() => act('retry')}>{$t('Retry calculation')}</Button>
  {/if}
{:else if kind === 'decision' && view.decisionId && (view.actions.includes('approve') || view.actions.includes('reject'))}
  <div class="decision">
    <label for="case-decision-note">{$t('Decision note')}</label>
    <Textarea id="case-decision-note" bind:value={note} minRows={2} disabled={feed.writing} />
    <span>{$t('Approval applies to revision {0}. It does not send a payment.', [view.card.revision])}</span>
    <div class="actions">
      {#if view.actions.includes('approve')}
        <Button variant="primary" disabled={feed.blocked('approve')} onclick={() => act('approve')}>{$t('Approve checked lines')}</Button>
      {/if}
      {#if view.actions.includes('reject')}
        <Button disabled={feed.blocked('reject')} onclick={() => act('reject')}>{$t('Return for revision')}</Button>
      {/if}
    </div>
  </div>
{:else if kind === 'comment' && view.actions.includes('comment')}
  <div class="decision">
    <label for="case-comment">{$t('Comment')}</label>
    <Textarea id="case-comment" bind:value={note} minRows={2} disabled={feed.writing} />
    <div class="actions">
      <Button size="sm" disabled={!note.trim() || feed.blocked('comment')} onclick={() => act('comment')}>{$t('Add comment')}</Button>
    </div>
  </div>
{/if}

<style>
  .decision { display: grid; gap: var(--piui-space-2); margin-block: var(--piui-space-3); }
  .actions { display: flex; flex-wrap: wrap; gap: var(--piui-space-2); }
  span { font-size: var(--piui-text-sm); color: var(--piui-text-muted); }
</style>
