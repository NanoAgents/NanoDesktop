<script lang="ts">
  import Plus from '@lucide/svelte/icons/plus';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import { untrack } from 'svelte';
  import { t } from '../../features/locale/language';
  import { swarmErrorText, swarmHost, type SwarmAccessV1, type SwarmProblemV1, type SwarmRecipeV1, type SwarmSavedRecipeV1 } from '../../host-api/swarmClient';
  import type { HarnessKind } from '../../../../../contracts/workspace-v15';
  import { Button, Dialog, Menu, Segmented, toasts, type MenuEntry } from '../../lib/ui';
  import type { FusionHarnessOption } from '../fusion/FusionRolePicker.svelte';
  import { nanoAccount } from '../nano/nanoAccount.svelte';
  import { harnessEntries } from './addMenu';
  import { ModelCatalogs } from './modelCatalogs.svelte';
  import { defaultRecipe, itemLines, recipeKey, rememberRecipe, restoreRecipe, SWARM_PROBLEM_TEXT, SWARM_RECIPE_MEMORY_KEY, withAccess } from './recipe';
  import { modelName } from './rowName';
  import SwarmLevel from './SwarmLevel.svelte';
  import SwarmRow from './SwarmRow.svelte';

  interface Props {
    workspaceId: string;
    trusted: boolean;
    harnesses: readonly FusionHarnessOption[];
    preferred: HarnessKind | '';
    disabled: boolean;
    recipe?: SwarmRecipeV1 | undefined;
    /** One task per line, for a swarm without a lead. */
    items?: string;
    /** True while the host accepted exactly this recipe. */
    ready?: boolean;
  }
  let { workspaceId, trusted, harnesses, preferred, disabled, recipe = $bindable(undefined), items = $bindable(''), ready = $bindable(false) }: Props = $props();

  const CHECK_DELAY_MS = 250;
  const LEVELS = [
    { key: 'work', label: 'Workers' },
    { key: 'strong', label: 'Retries' },
    { key: 'check', label: 'Reviewers' },
  ] as const;

  const uid = $props.id();
  const catalogs = $derived.by(() => {
    void nanoAccount.catalogRevision;
    return new ModelCatalogs(workspaceId);
  });
  const availableKinds = $derived(harnesses.filter((item) => item.available).map((item) => item.kind));

  $effect.pre(() => {
    if (recipe !== undefined || availableKinds.length === 0) return;
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(SWARM_RECIPE_MEMORY_KEY);
    } catch {
      // Remembering is a convenience only.
    }
    recipe = restoreRecipe(raw, availableKinds) ?? defaultRecipe(availableKinds, untrack(() => preferred));
  });
  $effect(() => {
    if (recipe) rememberRecipe(recipe);
  });

  let verdict = $state.raw<{ key: string; problems: SwarmProblemV1[]; error: string } | undefined>();
  const key = $derived(recipe ? `${workspaceId}\n${recipeKey(recipe)}` : '');

  // The host judges the recipe; a stale answer never decides for a newer one.
  $effect(() => {
    const current = key;
    const id = workspaceId;
    if (!current || !id) return;
    const value = untrack(() => recipe);
    if (!value) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      swarmHost
        .request({ type: 'check', workspaceId: id, recipe: value })
        .then((result) => (result.type === 'check' ? { key: current, problems: result.problems, error: '' } : { key: current, problems: [], error: swarmErrorText(undefined) }))
        .catch((error: unknown) => ({ key: current, problems: [], error: swarmErrorText(error) }))
        .then((answer) => {
          if (!cancelled) verdict = answer;
        });
    }, CHECK_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  });

  const settled = $derived(verdict !== undefined && verdict.key === key);
  const problems = $derived(settled && verdict ? verdict.problems : []);
  $effect(() => {
    ready = settled && verdict?.error === '' && verdict.problems.length === 0 && Boolean(recipe && (recipe.lead || itemLines(items).length));
  });

  function update(change: Partial<SwarmRecipeV1>): void {
    if (recipe) recipe = { ...recipe, ...change };
  }
  function removeLead(): void {
    if (!recipe) return;
    const { lead: _lead, ...rest } = recipe;
    recipe = rest;
  }
  function setCommand(value: string): void {
    if (!recipe) return;
    const { checkCommand: _command, ...rest } = recipe;
    recipe = value.trim() ? { ...rest, checkCommand: value } : rest;
  }
  const fullAccess = (): void => {
    if (recipe) recipe = withAccess(recipe, 'full');
  };
  function bounded(input: HTMLInputElement, max: number, current: number): number {
    const value = Number.isFinite(input.valueAsNumber) ? Math.min(max, Math.max(1, Math.round(input.valueAsNumber))) : current;
    input.value = String(value);
    return value;
  }

  const leadProblem = $derived(problems.find((item) => item.level === 'lead'));
  const general = $derived(problems.filter((item) => item.level === undefined && item.code !== 'no-tasks'));
  const leadEntries = $derived(harnessEntries(harnesses, (text) => $t(text), (harness) => update({ lead: { harness } })));

  let saved = $state.raw<SwarmSavedRecipeV1[]>([]);
  let selectedId = $state('');
  let saving = $state(false);
  let removing = $state(false);
  let name = $state('');
  const selected = $derived(saved.find((item) => item.id === selectedId));

  async function reload(): Promise<void> {
    try {
      const result = await swarmHost.request({ type: 'recipes' });
      if (result.type === 'recipes') saved = result.recipes;
    } catch (error) {
      toasts.error($t(swarmErrorText(error)));
    }
  }
  $effect(() => {
    untrack(() => void reload());
  });

  async function save(): Promise<void> {
    const title = name.trim();
    if (!recipe || !title) return;
    const existing = saved.find((item) => item.name === title);
    try {
      await swarmHost.request({ type: 'saveRecipe', ...(existing ? { id: existing.id } : {}), name: title, recipe });
      saving = false;
      await reload();
      selectedId = saved.find((item) => item.name === title)?.id ?? '';
    } catch (error) {
      toasts.error($t(swarmErrorText(error)));
    }
  }
  async function remove(): Promise<void> {
    const id = selectedId;
    try {
      await swarmHost.request({ type: 'deleteRecipe', id });
      removing = false;
      selectedId = '';
      await reload();
    } catch (error) {
      toasts.error($t(swarmErrorText(error)));
    }
  }

  const savedEntries = $derived<MenuEntry[]>([
    ...saved.map((item): MenuEntry => ({
      label: item.name,
      checked: item.id === selectedId,
      onSelect: () => {
        selectedId = item.id;
        recipe = item.recipe;
      },
    })),
    ...(saved.length ? [{ type: 'separator' as const }] : []),
    { label: $t('Save…'), disabled: disabled || !recipe, onSelect: () => {
      name = selected?.name ?? '';
      setTimeout(() => (saving = true), 50);
    } },
    ...(selected ? [{ label: $t('Delete'), danger: true, disabled, onSelect: () => void setTimeout(() => (removing = true), 50) }] : []),
  ]);
</script>

<section class="picker swarm-picker" aria-label={$t('Swarm')}>
  {#if recipe}
    <section class="lead" aria-labelledby="{uid}-lead">
      <div class="head">
        <h3 id="{uid}-lead">{$t('Leader')}</h3>
        <Menu items={savedEntries} align="end">
          {#snippet trigger(props)}
            <button type="button" class="ghost" {...props}>{selected?.name ?? $t('My swarms')}<ChevronDown size={12} /></button>
          {/snippet}
        </Menu>
      </div>
      {#if recipe.lead}
        <SwarmRow
          value={recipe.lead}
          {harnesses}
          {catalogs}
          modelsEnabled={trusted}
          {disabled}
          problem={leadProblem ? SWARM_PROBLEM_TEXT[leadProblem.code] : undefined}
          fixAccess={leadProblem?.code === 'needs-full-access' || leadProblem?.code === 'codex-sandbox-unverified' ? fullAccess : undefined}
          removeLabel={$t('Remove {0}', [modelName(recipe.lead, $t('Default model'))])}
          onModel={(lead) => update({ lead })}
          onRemove={removeLead}
        />
      {:else}
        <Menu items={leadEntries}>
          {#snippet trigger(props)}
            <button type="button" class="ghost" {...props} {disabled}><Plus size={14} />{$t('Add leader')}</button>
          {/snippet}
        </Menu>
        <textarea class="field" rows="4" {disabled} bind:value={items} placeholder={$t('Tasks, one per line')} aria-label={$t('Tasks, one per line')}></textarea>
      {/if}
    </section>

    {#each LEVELS as level (level.key)}
      <SwarmLevel
        label={$t(level.label)}
        rows={recipe[level.key]}
        {harnesses}
        {workspaceId}
        {trusted}
        {disabled}
        {catalogs}
        problems={problems.filter((item) => item.level === level.key)}
        fixAccess={fullAccess}
        onChange={(rows) => update({ [level.key]: rows })}
      />
    {/each}

    <div class="limits">
      <Segmented
        value={recipe.access}
        label={$t('Access')}
        size="sm"
        options={[
          { value: 'read', label: $t('Read only'), disabled },
          { value: 'write', label: $t('Edit files'), disabled },
          { value: 'full', label: $t('Full access'), disabled },
        ]}
        onValueChange={(access: SwarmAccessV1) => {
          if (recipe) recipe = withAccess(recipe, access);
        }}
      />
      <label>{$t('At once')}
        <input class="field number" type="number" min="1" max="100" value={recipe.concurrent} {disabled} onchange={(event) => update({ concurrent: bounded(event.currentTarget, 100, recipe?.concurrent ?? 12) })} />
      </label>
      {#if recipe.lead}
        <label>{$t('Tasks up to')}
          <input class="field number" type="number" min="1" max="500" value={recipe.maxTasks} {disabled} onchange={(event) => update({ maxTasks: bounded(event.currentTarget, 500, recipe?.maxTasks ?? 50) })} />
        </label>
      {/if}
      <label>{$t('Attempts')}
        <input class="field number" type="number" min="1" max="5" value={recipe.attempts} {disabled} onchange={(event) => update({ attempts: bounded(event.currentTarget, 5, recipe?.attempts ?? 3) })} />
      </label>
      <div class="limit">
        <span>{$t('At a limit')}</span>
        <Segmented
          value={recipe.onLimit}
          label={$t('At a limit')}
          size="sm"
          options={[
            { value: 'wait', label: $t('Wait'), disabled },
            { value: 'others', label: $t('Others take over'), disabled },
          ]}
          onValueChange={(onLimit: SwarmRecipeV1['onLimit']) => update({ onLimit })}
        />
      </div>
    </div>
    {#if recipe.access !== 'read'}
      <input class="field" type="text" value={recipe.checkCommand ?? ''} {disabled} placeholder={$t('Check command')} aria-label={$t('Check command')} oninput={(event) => setCommand(event.currentTarget.value)} />
    {/if}

    {#each general as problem (problem)}
      <p class="problem" role="status">{$t(SWARM_PROBLEM_TEXT[problem.code])}</p>
    {/each}
    {#if settled && verdict?.error}<p class="problem" role="status">{$t(verdict.error)}</p>{/if}
  {/if}
</section>

<Dialog bind:open={saving} title={$t('Save swarm')} size="sm" closeLabel={$t('Close')}>
  <form
    class="save"
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <input class="field" bind:value={name} maxlength="80" aria-label={$t('Name')} placeholder={$t('Name')} />
    <Button type="submit" variant="primary" disabled={!name.trim()}>{$t('Save')}</Button>
  </form>
</Dialog>
<Dialog bind:open={removing} title={$t('Delete “{0}”?', [selected?.name ?? ''])} size="sm" closeLabel={$t('Close')}>
  <Button variant="danger" onclick={() => void remove()}>{$t('Delete')}</Button>
</Dialog>

<style>
  .picker {
    display: grid;
    gap: var(--piui-space-3);
    margin-bottom: var(--piui-space-2);
    padding: var(--piui-space-3);
    border: 1px solid var(--piui-border);
    border-radius: 14px;
    background: var(--piui-surface-1);
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--piui-space-2);
  }
  .lead {
    display: grid;
    gap: var(--piui-space-2);
    min-width: 0;
  }
  .lead > .ghost {
    justify-self: start;
  }
  h3 {
    margin: 0;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
    font-weight: var(--piui-weight-semibold);
  }
  .ghost {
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
  .field {
    min-width: 0;
    padding: 4px 8px;
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-sm);
    background: var(--piui-bg);
    color: var(--piui-text);
    font-family: var(--piui-font-ui);
    font-size: var(--piui-text-sm);
  }
  textarea.field {
    resize: vertical;
  }
  .number {
    width: 72px;
  }
  .limits {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--piui-space-3);
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  label,
  .limit {
    display: inline-flex;
    align-items: center;
    gap: var(--piui-space-2);
  }
  .save {
    display: flex;
    gap: var(--piui-space-2);
  }
  .save .field {
    flex: 1;
  }
  .ghost:focus-visible,
  .field:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: 1px;
  }
  .problem {
    margin: 0;
    color: var(--piui-warning-text);
    font-size: var(--piui-text-sm);
  }
</style>
