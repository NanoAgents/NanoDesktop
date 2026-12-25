<script lang="ts">
  import Network from '@lucide/svelte/icons/network';
  import { t } from '../../features/locale/language';
  import { StatusDot } from '../../lib/ui';
  import { projectRuns, swarmRunList } from './runList.svelte';
  import { RUN_DOT, RUN_STATUS_LABEL } from './runView';

  interface Props {
    workspaceId: string;
    currentId: string | undefined;
    onOpen: (runId: string) => void;
  }
  let { workspaceId, currentId, onOpen }: Props = $props();

  $effect(() => swarmRunList.use());
  const runs = $derived(projectRuns(swarmRunList.runs ?? [], workspaceId, currentId));
</script>

{#each runs as run (run.id)}
  {@const dot = RUN_DOT[run.status]}
  <li class="swarm-row">
    <button type="button" class:current={run.id === currentId} aria-current={run.id === currentId ? 'page' : undefined} title={run.title} onclick={() => onOpen(run.id)}>
      <span class="end">{#if dot !== 'done' && dot !== 'idle'}<StatusDot status={dot} label={$t(RUN_STATUS_LABEL[run.status])} />{/if}</span>
      <Network size={13} aria-label={$t('Swarm')} />
      <span class="title">{run.title}</span>
      {#if run.total}<span class="count">{run.done}/{run.total}</span>{/if}
    </button>
  </li>
{/each}

<style>
  /* The size and the marks of a chat row (Sidebar.svelte). */
  li {
    position: relative;
  }
  button {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    width: 100%;
    height: 30px;
    padding: 0 var(--piui-space-2);
    border: 0;
    border-radius: var(--piui-radius-sm);
    background: transparent;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-lg);
    text-align: left;
  }
  button:hover {
    background: var(--piui-hover);
    color: var(--piui-text);
  }
  button.current {
    background: var(--piui-selected);
    color: var(--piui-text);
  }
  button:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: -2px;
  }
  button :global(svg) {
    flex: none;
  }
  .title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .count {
    color: var(--piui-text-faint);
    font-size: var(--piui-text-xs);
    font-variant-numeric: tabular-nums;
  }
  .end {
    position: absolute;
    top: 50%;
    left: -14px;
    display: inline-flex;
    transform: translateY(-50%);
  }
</style>
