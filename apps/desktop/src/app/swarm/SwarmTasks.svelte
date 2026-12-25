<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import { t } from '../../features/locale/language';
  import type { SwarmLevelV2, SwarmRowV2, SwarmRunV2 } from '../../host-api/swarmClient';
  import { StatusDot } from '../../lib/ui';
  import HarnessMark from '../shell/HarnessMark.svelte';
  import { COLLAPSE_AFTER, TASK_DOT, TASK_STATUS_LABEL, groupTasks, type TaskGroup, type TaskGroupKind } from './runView';

  interface Props {
    run: SwarmRunV2;
    selectedId: string | undefined;
    onSelect: (id: string, element: HTMLElement) => void;
  }
  let { run, selectedId, onSelect }: Props = $props();

  const GROUP_LABEL: Record<TaskGroupKind, string> = { attention: 'Needs attention', active: 'Running', queued: 'Queued', done: 'Done' };

  let toggled = $state<Partial<Record<TaskGroupKind, boolean>>>({});
  const groups = $derived(groupTasks(run.tasks));

  function expanded(group: TaskGroup): boolean {
    const collapsible = group.kind === 'queued' || group.kind === 'done';
    return toggled[group.kind] ?? !(collapsible && group.tasks.length > COLLAPSE_AFTER);
  }

  function rowOf(level: SwarmLevelV2 | undefined, rowId: string | undefined): SwarmRowV2 | undefined {
    if (!level || level === 'lead' || !rowId) return undefined;
    return run.recipe[level].find((row) => row.id === rowId) ?? run.recipe.work.find((row) => row.id === rowId);
  }
</script>

<div class="groups">
  {#each groups as group (group.kind)}
    {@const open = expanded(group)}
    <section>
      <h2>
        <button type="button" class="toggle" aria-expanded={open} onclick={() => (toggled = { ...toggled, [group.kind]: !open })}>
          <span class="chevron" class:chevron--open={open}><ChevronRight size={14} /></span>
          {$t(GROUP_LABEL[group.kind])}
          <span class="count">{group.tasks.length}</span>
        </button>
      </h2>
      {#if open}
        <ul>
          {#each group.tasks as task (task.id)}
            {@const row = rowOf(task.level, task.rowId)}
            <li>
              <button type="button" class="task" class:task--active={task.id === selectedId} aria-pressed={task.id === selectedId} onclick={(event) => onSelect(task.id, event.currentTarget)}>
                <StatusDot status={TASK_DOT[task.status]} label={$t(TASK_STATUS_LABEL[task.status])} />
                <span class="ellipsis">{task.title}</span>
                {#if row}
                  <HarnessMark kind={row.harness} decorative={false} />
                  {#if row.model}<span class="small">{row.model.name}</span>{/if}
                {/if}
                {#if task.attempts > 1}<span class="small">{$t('Attempt {0}', [task.attempts])}</span>{/if}
                {#if task.note && task.status !== 'done'}<span class="note ellipsis">{task.note}</span>{/if}
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/each}
</div>

<style>
  .groups {
    display: grid;
    gap: var(--piui-space-4);
  }
  h2,
  ul {
    margin: 0;
  }
  h2 {
    font-size: var(--piui-text-md);
  }
  ul {
    padding: 0;
    list-style: none;
  }
  .toggle,
  .task {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    border: 0;
    border-radius: var(--piui-radius-sm);
    background: none;
    color: var(--piui-text);
    font: inherit;
    text-align: left;
  }
  .toggle {
    padding: 2px 0;
  }
  .chevron {
    display: inline-flex;
  }
  .chevron--open {
    transform: rotate(90deg);
  }
  .count,
  .small {
    color: var(--piui-text-muted);
    white-space: nowrap;
  }
  .count {
    font-variant-numeric: tabular-nums;
  }
  .small {
    font-size: var(--piui-text-sm);
  }
  li {
    content-visibility: auto;
    contain-intrinsic-size: auto 32px;
  }
  .task {
    flex-wrap: wrap;
    width: 100%;
    min-height: 32px;
    padding: 4px var(--piui-space-2);
  }
  .ellipsis {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .note {
    flex-basis: 100%;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  .task:hover {
    background: var(--piui-hover);
  }
  .task--active {
    background: var(--piui-selected);
  }
  .toggle:focus-visible,
  .task:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: -2px;
  }
</style>
