<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Repeat from '@lucide/svelte/icons/repeat';
  import type { AgentGraph } from '../../features/orchestration/agentGraph';
  import { t } from '../../features/locale/language';
  import StepAccess from './StepAccess.svelte';
  import { sketchGraph } from './stepAccess';

  /** A template drawn as what will run: its steps in order and who may change files. */
  interface Props {
    title: string;
    graph: Pick<AgentGraph, 'nodes' | 'edges'>;
    note?: string;
    disabled?: boolean;
    onclick: () => void;
  }
  let { title, graph, note = '', disabled = false, onclick }: Props = $props();
  const columns = $derived(sketchGraph(graph));
  const repeats = $derived(graph.nodes.some((node) => node.review));
</script>

<button type="button" class="card" {disabled} {onclick}>
  <strong>{title}</strong>
  <span class="sketch">
    {#each columns as column, index (index)}
      <span class="stage">
      {#if index > 0}<ChevronRight size={12} aria-hidden="true" />{/if}
      <span class="column">
        {#each column as step (step.id)}
          <span class="step"><span class="step__name">{step.name}</span>{#if step.mode}<StepAccess mode={step.mode} iconOnly />{/if}</span>
        {/each}
      </span>
      </span>
    {/each}
    {#if repeats}<span class="repeat" title={$t('Repeats until the reviewer approves')}><Repeat size={12} aria-hidden="true" /><span class="visually-hidden">{$t('Repeats until the reviewer approves')}</span></span>{/if}
  </span>
  {#if note}<small>{note}</small>{/if}
</button>

<style>
  .card {
    display: grid;
    align-content: start;
    gap: 8px;
    min-width: 0;
    padding: 12px 14px;
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-md);
    background: var(--piui-surface-1);
    color: var(--piui-text);
    text-align: left;
    transition: border-color var(--piui-duration-fast) var(--piui-ease-out), background var(--piui-duration-fast) var(--piui-ease-out);
  }
  .card:hover:not(:disabled) { border-color: var(--piui-accent); background: var(--piui-hover); }
  .card:disabled { opacity: 0.55; }
  strong { font-weight: var(--piui-weight-semibold); }
  .sketch { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; color: var(--piui-text-faint); }
  .stage { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }
  .column { display: grid; gap: 3px; min-width: 0; }
  .step { display: inline-flex; align-items: center; gap: 5px; width: fit-content; max-width: 100%; padding: 2px 7px; border-radius: var(--piui-radius-sm); background: var(--piui-surface-3); color: var(--piui-text-muted); font-size: var(--piui-text-xs); }
  .step__name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .repeat { display: inline-flex; color: var(--piui-text-muted); }
  small { color: var(--piui-text-muted); font-size: var(--piui-text-xs); }
</style>
