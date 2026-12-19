<script lang="ts">
  import { useTranslation } from '../../features/locale/context';
  import { formatCredits, type ExecutionUsage } from './cloudExecution';

  /**
   * One run usage line for every surface that draws it: the shared execution panel and a host's own line for a run
   * the panel does not draw. `usage` comes only from `readRunUsage`, so no figure here is derived or defaulted.
   */
  let { usage, language }: { usage: ExecutionUsage; language: string } = $props();
  const t = useTranslation();
</script>

<!-- data-graph-usage tells an embedding host that this port rendered the summary itself. -->
<p class="usage" data-graph-usage>
  {#if usage.kind === 'unmetered'}
    {$t('Attempts are not recorded in this space.')}
  {:else if usage.kind === 'partial'}
    {$t('Attempt records for this run are incomplete, so totals are hidden.')}
  {:else if usage.kind === 'none'}
    {$t('No attempts yet.')}
  {:else}
    <!-- Svelte drops whitespace at the start of a block, so each separator carries its own space. -->
    {$t('Attempts: {0}', [usage.attempts])}{#if usage.inputTokens !== null || usage.outputTokens !== null}{' · '}{$t('tokens: input {0}, output {1}', [usage.inputTokens ?? $t('no data'), usage.outputTokens ?? $t('no data')])}{/if}{#if usage.withoutTokens}{' ('}{$t('without a token report: {0}', [usage.withoutTokens])}){/if}{#if usage.unpriced}{' · '}{$t('without a confirmed price: {0}', [usage.unpriced])}. <strong>{$t('Cost not confirmed.')}</strong>
    {:else if usage.confirmedCredits !== null}{' · '}{$t('confirmed credits: {0}', [formatCredits(usage.confirmedCredits, language)])}
    {:else}. <strong>{$t('Cost not confirmed.')}</strong>
    {/if}
  {/if}
</p>

<style>
  /* The owner's grid spaces the line; the paragraph adds no margin of its own. */
  .usage { margin: 0; color: var(--piui-text-muted); font-size: var(--piui-text-sm); overflow-wrap: anywhere; }
</style>
