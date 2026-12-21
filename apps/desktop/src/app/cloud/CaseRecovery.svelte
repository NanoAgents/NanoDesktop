<script lang="ts">
  import { t } from '../../features/locale/language';
  import { Button, Checkbox } from '../../lib/ui';
  import type { PendingCase } from './caseJournal';
  import type { CaseFeed } from './caseFeed.svelte';

  let { entry, feed }: { entry: PendingCase; feed: CaseFeed } = $props();
  let checked = $state(false);
  const actions: Record<PendingCase['action'], string> = {
    create: 'New delivery reconciliation', replace: 'Replace documents', comment: 'Add comment',
    approve: 'Approve checked lines', reject: 'Return for revision', stop: 'Stop calculation', retry: 'Retry calculation',
    'work-create': 'New work case', 'work-append': 'Add to work feed',
  };
</script>

<aside>
  <strong>{$t(actions[entry.action])} · {$t('Awaiting confirmation')}</strong>
  <p>{$t('Request {0}', [entry.requestId])}</p>
  <Button size="sm" disabled={feed.checking || feed.writing} onclick={() => void feed.check(entry)}>{$t('Check receipt')}</Button>
  <details>
    <summary>{$t('Already checked manually?')}</summary>
    <Checkbox bind:checked disabled={feed.checking || feed.writing}
      label={$t('I checked the case separately. Removing this reminder does not cancel the request.')} />
    <Button size="sm" disabled={!checked || feed.checking || feed.writing} onclick={() => feed.acknowledge(entry)}>
      {$t('Remove reminder')}
    </Button>
  </details>
</aside>

<style>
  aside { padding: var(--piui-space-3); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-md); margin-block: var(--piui-space-3); }
  p, summary { font-size: var(--piui-text-sm); color: var(--piui-text-muted); }
  summary { width: fit-content; cursor: pointer; margin-block: var(--piui-space-2); }
  summary:focus-visible { outline: 2px solid var(--piui-focus); }
</style>
