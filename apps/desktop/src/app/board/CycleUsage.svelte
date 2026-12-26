<script lang="ts">
  import { untrack } from 'svelte';
  import type { BoardV1, CardV1 } from '../../host-api/boardClient';
  import { orchestrationHost } from '../../host-api/orchestrationClient';
  import { language, t } from '../../features/locale/language';
  import { hostSupports } from '../nano/remoteMode';
  import { cycleRuns, cycleSpending, runTokens, type Spending } from './cycleUsage';

  interface Props {
    board: BoardV1;
    root: CardV1;
    workspaceId: string;
    handleOf: (teammateId: string | undefined) => string;
  }
  let { board, root, workspaceId, handleOf }: Props = $props();

  let tokens = $state.raw<Record<string, Pick<Spending, 'tokens' | 'exact'>>>({});
  const asked = new Set<string>();
  const runs = $derived(cycleRuns(board, root));
  const spending = $derived(cycleSpending(runs, tokens));

  $effect(() => {
    if (!hostSupports('orchestration_run_usage_v6')) return;
    const added = runs.filter((run) => !asked.has(run.runId));
    untrack(() => {
      for (const { runId } of added) {
        asked.add(runId);
        // A run whose history is gone stays unknown.
        void orchestrationHost.orchestration_run_usage_v6({ workspaceId, runId })
          .then((usage) => (tokens = { ...tokens, [runId]: runTokens(usage) }), () => undefined);
      }
    });
  });

  function spent(value: Spending): string {
    const count = $t('runs: {0}', [value.runs]);
    if (!value.tokens) return count;
    const amount = value.tokens.toLocaleString($language);
    return `${count} · ${value.exact ? $t('tokens: {0}', [amount]) : $t('tokens: at least {0}', [amount])}`;
  }
</script>

{#if runs.length}
  <section class="spent" aria-labelledby="cycle-spent-title">
    <h3 id="cycle-spent-title">{$t('Spent')}</h3>
    <dl>
      <dt>{$t('Total')}</dt><dd>{spent(spending.total)}</dd>
      {#each spending.rows as row (row.teammateId)}
        <dt>{handleOf(row.teammateId)}</dt><dd>{spent(row)}</dd>
      {/each}
    </dl>
  </section>
{/if}

<style>
  .spent {
    display: grid;
    gap: 6px;
  }
  h3 {
    margin: 0;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
    font-weight: 500;
  }
  dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 4px var(--piui-space-3);
    margin: 0;
    font-size: var(--piui-text-sm);
  }
  dt {
    color: var(--piui-text-muted);
  }
  dt:first-child,
  dd:nth-child(2) {
    color: var(--piui-text);
    font-weight: 600;
  }
  dd {
    margin: 0;
    font-variant-numeric: tabular-nums;
  }
</style>
