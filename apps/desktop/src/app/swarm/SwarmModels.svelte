<script lang="ts">
  import { language, t } from '../../features/locale/language';
  import type { SwarmCommandV2, SwarmRowFactV2, SwarmRowV2, SwarmRunV2 } from '../../host-api/swarmClient';
  import { Button, Dialog, StatusDot } from '../../lib/ui';
  import { resetTime } from '../../shared/conversation/usageLimit';
  import HarnessMark from '../shell/HarnessMark.svelte';
  import type { WorkspaceStore } from '../workspaceStore.svelte';
  import { modelName } from './rowName';
  import { pluralIndex } from '../chat/transcript/toolKinds';
  import { rowParts } from './runView';
  import SwarmLevel from './SwarmLevel.svelte';

  interface Props {
    store: WorkspaceStore;
    run: SwarmRunV2;
    now: number;
    locked: boolean;
    editable: boolean;
    error: string;
    onSend: (command: SwarmCommandV2) => Promise<boolean>;
  }
  let { store, run, now, locked, editable, error, onSend }: Props = $props();

  type EditableLevel = 'work' | 'strong' | 'check';
  const EDITABLE: readonly EditableLevel[] = ['work', 'strong', 'check'];
  const LEVEL_LABEL: Record<EditableLevel, string> = { work: 'Done by', strong: 'Retried by', check: 'Reviewed by' };

  let open = $state(false);
  let drafts = $state.raw<Record<EditableLevel, SwarmRowV2[]>>({ work: [], strong: [], check: [] });

  const workspace = $derived(store.catalog.workspaces.find((item) => item.id === run.workspaceId));
  const harnesses = $derived(
    store.catalog.harnesses.map((item) => ({
      kind: item.kind,
      name: item.name,
      ...(item.version ? { version: item.version } : {}),
      available: item.status === 'available',
      ...(item.reason ? { reason: item.reason } : {}),
    })),
  );
  const levels = $derived(
    EDITABLE.map((level) => {
      const rows = run.recipe[level];
      // Repeats without rows of their own run on the work rows.
      const total = rows.reduce((sum, row) => sum + row.share, 0);
      const parts = rowParts(run, level);
      const planned = Object.values(parts).some((entry) => entry.part > 0);
      return {
        level,
        rows: rows.map((row) => ({
          row,
          target: total ? Math.round((row.share * 100) / total) : 0,
          ...(planned ? { tasks: parts[row.id] } : {}),
          fact: run.rows.find((fact) => fact.level === level && fact.rowId === row.id),
        })),
      };
    }).filter((item) => item.rows.length > 0),
  );
  const valid = $derived(drafts.work.some((row) => row.share > 0));

  function edit(): void {
    drafts = { work: run.recipe.work, strong: run.recipe.strong, check: run.recipe.check };
    open = true;
  }

  async function save(): Promise<void> {
    for (const level of EDITABLE) {
      const rows = drafts[level];
      if (JSON.stringify(rows) === JSON.stringify(run.recipe[level])) continue;
      if (!(await onSend({ type: 'setRows', runId: run.id, level, rows: $state.snapshot(rows) }))) return;
    }
    open = false;
  }

  function stateText(fact: SwarmRowFactV2 | undefined): string {
    if (!fact) return '';
    if (fact.blocked === 'sign-in') return $t('Sign-in needed');
    if (fact.blocked === 'unavailable') return $t('Unavailable');
    if (fact.limitedUntil !== undefined && fact.limitedUntil > now) return $t('waits until {0}', [resetTime(fact.limitedUntil, now, $language)]);
    return '';
  }
</script>

<div class="models">
  {#each levels as item (item.level)}
    <section>
      <h2>{$t(LEVEL_LABEL[item.level])}</h2>
      <ul>
        {#each item.rows as entry (entry.row.id)}
          {@const state = stateText(entry.fact)}
          <li>
            <HarnessMark kind={entry.row.harness} />
            <span class="ellipsis">{modelName(entry.row, $t('Default model'))}</span>
            {#if state}<span class="warn">{state}</span>{/if}
            <span class="running">{#if entry.fact?.running}<span role="img" aria-label={$t('Running')}><StatusDot status="running" /></span>{entry.fact.running}{/if}</span>
            <span class="count">{entry.tasks ? $t(pluralIndex(entry.tasks.part, $language) === 0 ? '{0} of {1} task' : '{0} of {1} tasks', [entry.tasks.taken, entry.tasks.part]) : `${entry.target}%`}</span>
          </li>
        {/each}
      </ul>
    </section>
  {/each}
  {#if editable}<div><Button size="sm" disabled={locked} onclick={edit}>{$t('Change shares')}</Button></div>{/if}
</div>

<Dialog bind:open title={$t('Change shares')} size="lg">
  <div class="shares">
    {#each EDITABLE as level (level)}
      <SwarmLevel
        label={$t(LEVEL_LABEL[level])}
        rows={drafts[level]}
        required={level === 'work'}
        {harnesses}
        workspaceId={run.workspaceId}
        trusted={workspace?.trust === 'trusted'}
        disabled={locked}
        problems={[]}
        onChange={(rows: SwarmRowV2[]) => (drafts = { ...drafts, [level]: rows })}
      />
    {/each}
  </div>
  {#if error}<p class="error" role="alert">{$t(error)}</p>{/if}
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (open = false)}>{$t('Cancel')}</Button>
    <Button variant="primary" disabled={locked || !valid} onclick={() => void save()}>{$t('Save')}</Button>
  {/snippet}
</Dialog>

<style>
  .models,
  .shares {
    display: grid;
    gap: var(--piui-space-4);
  }
  h2,
  p,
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
  li {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    min-height: 32px;
  }
  .ellipsis {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .running {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    min-width: 36px;
  }
  .count {
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .warn {
    color: var(--piui-warning-text);
    font-size: var(--piui-text-sm);
    white-space: nowrap;
  }
  .error {
    color: var(--piui-danger-text);
  }
</style>
