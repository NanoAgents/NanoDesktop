<script lang="ts">
  import Plus from '@lucide/svelte/icons/plus';
  import { t } from '../../features/locale/language';
  import type { SwarmModelV2, SwarmProblemV2, SwarmRowV2 } from '../../../../../contracts/swarm-v2';
  import type { FusionHarnessOption } from '../fusion/FusionRolePicker.svelte';
  import { nanoAccount } from '../nano/nanoAccount.svelte';
  import { ModelCatalogs } from './modelCatalogs.svelte';
  import { newRow, SWARM_PROBLEM_TEXT } from './recipe';
  import { addRow, removeRow, setShare } from './shares';
  import SwarmLine from './SwarmLine.svelte';
  import SwarmRow from './SwarmRow.svelte';

  interface Props {
    /** Already translated. */
    label: string;
    rows: readonly SwarmRowV2[];
    harnesses: readonly FusionHarnessOption[];
    workspaceId: string;
    trusted: boolean;
    disabled: boolean;
    /** The problems of this level. */
    problems: readonly SwarmProblemV2[];
    onChange: (rows: SwarmRowV2[]) => void;
    /** The last model cannot be removed. */
    required?: boolean;
    catalogs?: ModelCatalogs | undefined;
    fixAccess?: (() => void) | undefined;
  }
  let { label, rows, harnesses, workspaceId, trusted, disabled, problems, onChange, required = false, catalogs = undefined, fixAccess = undefined }: Props = $props();

  const own = $derived.by(() => {
    if (catalogs) return catalogs;
    void nanoAccount.catalogRevision;
    return new ModelCatalogs(workspaceId);
  });

  // A drag keeps splitting the shares it started from, so the other rows keep their ratio.
  let drag: { id: string; base: readonly SwarmRowV2[]; result: readonly SwarmRowV2[] } | undefined;
  function share(id: string, value: number): void {
    const base = drag?.id === id && drag.result === rows ? drag.base : rows;
    const result = setShare(base, id, value);
    drag = { id, base, result };
    onChange(result);
  }
  function model(id: string, next: SwarmModelV2): void {
    onChange(rows.map((row) => (row.id === id ? { id, share: row.share, ...next } : row)));
  }

  const textOf = (problem: SwarmProblemV2 | undefined): string | undefined => problem && SWARM_PROBLEM_TEXT[problem.code];
  const fixable = (problem: SwarmProblemV2 | undefined): boolean =>
    problem?.code === 'needs-full-access' || problem?.code === 'codex-sandbox-unverified';
  const unplaced = (problem: SwarmProblemV2): boolean => problem.rowId === undefined || !rows.some((row) => row.id === problem.rowId);
  const general = $derived(problems.filter(unplaced));

  /** A new row starts as a copy of the last agent and opens its picker at once. */
  let added = $state('');
  const nextHarness = $derived(rows.at(-1)?.harness ?? harnesses.find((item) => item.available)?.kind);
  function add(): void {
    if (!nextHarness) return;
    const row = newRow(nextHarness);
    added = row.id;
    onChange(addRow(rows, row));
  }
</script>

<SwarmLine {label}>
  {#if rows.length}
    <ul>
      {#each rows as row (row.id)}
        {@const problem = problems.find((item) => item.rowId === row.id)}
        <li>
          <SwarmRow
            value={row}
            choosing={row.id === added}
            share={rows.length > 1 ? row.share : undefined}
            {harnesses}
            catalogs={own}
            modelsEnabled={trusted}
            {disabled}
            problem={textOf(problem)}
            fixAccess={fixable(problem) ? fixAccess : undefined}
            onModel={(next) => model(row.id, next)}
            onShare={(value) => share(row.id, value)}
            onShareEnd={() => (drag = undefined)}
            onRemove={required && rows.length === 1 ? undefined : () => onChange(removeRow(rows, row.id))}
          />
        </li>
      {/each}
    </ul>
  {/if}
  <button type="button" class="add" disabled={disabled || !nextHarness} aria-label="{label}: {$t('Add model')}" onclick={add}>
    <Plus size={14} />{$t('Add model')}
  </button>
  {#each general as problem (problem)}
    <p class="problem" role="status">{$t(SWARM_PROBLEM_TEXT[problem.code])}</p>
  {/each}
</SwarmLine>

<style>
  .add {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: var(--piui-control-sm);
    padding: 0 8px;
    border: 0;
    border-radius: var(--piui-radius-sm);
    background: transparent;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  .add:hover:not(:disabled) {
    background: var(--piui-surface-2);
    color: var(--piui-text);
  }
  .add:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: 1px;
  }
  .add:disabled {
    opacity: 0.5;
  }
  ul {
    display: grid;
    gap: var(--piui-space-2);
    width: 100%;
    max-height: 40vh;
    margin: 0;
    padding: 0;
    overflow-y: auto;
    list-style: none;
  }
  .problem {
    margin: 0;
    color: var(--piui-warning-text);
    font-size: var(--piui-text-sm);
  }
</style>
