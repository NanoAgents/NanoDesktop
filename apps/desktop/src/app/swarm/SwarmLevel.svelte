<script lang="ts">
  import Plus from '@lucide/svelte/icons/plus';
  import { t } from '../../features/locale/language';
  import type { SwarmModelV1, SwarmProblemV1, SwarmRowV1 } from '../../../../../contracts/swarm-v1';
  import { Menu } from '../../lib/ui';
  import type { FusionHarnessOption } from '../fusion/FusionRolePicker.svelte';
  import { nanoAccount } from '../nano/nanoAccount.svelte';
  import { harnessEntries } from './addMenu';
  import { rowColor } from './colors';
  import { ModelCatalogs } from './modelCatalogs.svelte';
  import { newRow, SWARM_PROBLEM_TEXT } from './recipe';
  import { modelName } from './rowName';
  import { addRow, removeRow, setShare } from './shares';
  import SwarmRow from './SwarmRow.svelte';

  interface Props {
    /** Already translated. */
    label: string;
    rows: readonly SwarmRowV1[];
    harnesses: readonly FusionHarnessOption[];
    workspaceId: string;
    trusted: boolean;
    disabled: boolean;
    /** The problems of this level. */
    problems: readonly SwarmProblemV1[];
    onChange: (rows: SwarmRowV1[]) => void;
    catalogs?: ModelCatalogs | undefined;
    fixAccess?: (() => void) | undefined;
  }
  let { label, rows, harnesses, workspaceId, trusted, disabled, problems, onChange, catalogs = undefined, fixAccess = undefined }: Props = $props();

  const uid = $props.id();
  const own = $derived.by(() => {
    if (catalogs) return catalogs;
    void nanoAccount.catalogRevision;
    return new ModelCatalogs(workspaceId);
  });

  // A drag keeps splitting the shares it started from, so the other rows keep their ratio.
  let drag: { id: string; base: readonly SwarmRowV1[]; result: readonly SwarmRowV1[] } | undefined;
  function share(id: string, value: number): void {
    const base = drag?.id === id && drag.result === rows ? drag.base : rows;
    const result = setShare(base, id, value);
    drag = { id, base, result };
    onChange(result);
  }
  function model(id: string, next: SwarmModelV1): void {
    onChange(rows.map((row) => (row.id === id ? { id, share: row.share, ...next } : row)));
  }

  const textOf = (problem: SwarmProblemV1 | undefined): string | undefined => problem && SWARM_PROBLEM_TEXT[problem.code];
  const fixable = (problem: SwarmProblemV1 | undefined): boolean =>
    problem?.code === 'needs-full-access' || problem?.code === 'codex-sandbox-unverified';
  const unplaced = (problem: SwarmProblemV1): boolean => problem.rowId === undefined || !rows.some((row) => row.id === problem.rowId);
  const general = $derived(problems.filter(unplaced));
  const items = $derived(harnessEntries(harnesses, (key) => $t(key), (kind) => onChange(addRow(rows, newRow(kind)))));
</script>

<section class="level" aria-labelledby="{uid}-title">
  <div class="head">
    <h3 id="{uid}-title">{label}</h3>
    <Menu {items}>
      {#snippet trigger(props)}
        <button type="button" class="add" {...props} {disabled} aria-label="{label}: {$t('Add')}">
          <Plus size={14} />{$t('Add')}
        </button>
      {/snippet}
    </Menu>
  </div>
  {#if rows.length}
    <div class="bar" aria-hidden="true">
      {#each rows as row, index (row.id)}
        <span style:--share={row.share} style:--dot={rowColor(index)}></span>
      {/each}
    </div>
    <ul>
      {#each rows as row, index (row.id)}
        {@const problem = problems.find((item) => item.rowId === row.id)}
        <li>
          <SwarmRow
            value={row}
            share={row.share}
            only={rows.length === 1}
            color={rowColor(index)}
            {harnesses}
            catalogs={own}
            modelsEnabled={trusted}
            {disabled}
            problem={textOf(problem)}
            fixAccess={fixable(problem) ? fixAccess : undefined}
            removeLabel={$t('Remove {0}', [modelName(row, $t('Default model'))])}
            onModel={(next) => model(row.id, next)}
            onShare={(value) => share(row.id, value)}
            onShareEnd={() => (drag = undefined)}
            onRemove={() => onChange(removeRow(rows, row.id))}
          />
        </li>
      {/each}
    </ul>
  {/if}
  {#each general as problem (problem)}
    <p class="problem" role="status">{$t(SWARM_PROBLEM_TEXT[problem.code])}</p>
  {/each}
</section>

<style>
  .level {
    display: grid;
    gap: var(--piui-space-2);
    min-width: 0;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--piui-space-2);
  }
  h3 {
    margin: 0;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
    font-weight: var(--piui-weight-semibold);
  }
  .add {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: var(--piui-control-sm);
    padding: 0 8px;
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-sm);
    background: transparent;
    color: var(--piui-text);
    font-size: var(--piui-text-sm);
  }
  .add:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: 1px;
  }
  .add:disabled {
    opacity: 0.5;
  }
  .bar {
    display: flex;
    height: 6px;
    overflow: hidden;
    border-radius: var(--piui-radius-full);
    background: var(--piui-surface-3);
  }
  .bar span {
    flex: var(--share) 1 0;
    background: var(--dot);
  }
  ul {
    display: grid;
    gap: var(--piui-space-2);
    max-height: 40vh;
    margin: 0;
    padding: 3px;
    overflow-y: auto;
    list-style: none;
  }
  .problem {
    margin: 0;
    color: var(--piui-warning-text);
    font-size: var(--piui-text-sm);
  }
</style>
