<script lang="ts">
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import { untrack } from 'svelte';
  import { t } from '../../features/locale/language';
  import { swarmErrorText, swarmHost, type SwarmAccessV2, type SwarmProblemV2, type SwarmLevelV2, type SwarmModelV2, type SwarmRecipeV2, type SwarmSavedRecipeV2 } from '../../host-api/swarmClient';
  import type { HarnessKind } from '../../../../../contracts/workspace-v15';
  import { Button, Dialog, Menu, Segmented, toasts, type MenuEntry } from '../../lib/ui';
  import type { FusionHarnessOption } from '../fusion/FusionRolePicker.svelte';
  import { nanoAccount } from '../nano/nanoAccount.svelte';
  import { ModelCatalogs } from './modelCatalogs.svelte';
  import { MAX_SWARM_ATTEMPTS, MAX_SWARM_CONCURRENT, MAX_SWARM_TASKS } from '../../../../../contracts/swarm-v2';
  import { defaultRecipe, hasExtras, itemLines, recipeKey, rememberRecipe, restoreRecipe, splitsWork, SWARM_PROBLEM_TEXT, SWARM_RECIPE_MEMORY_KEY, withAccess } from './recipe';
  import SwarmCount from './SwarmCount.svelte';
  import SwarmLevel from './SwarmLevel.svelte';
  import SwarmLine from './SwarmLine.svelte';
  import SwarmRow from './SwarmRow.svelte';
  import SwarmStage from './SwarmStage.svelte';
  import { stageOfRecipe } from './stage';

  interface Props {
    workspaceId: string;
    trusted: boolean;
    harnesses: readonly FusionHarnessOption[];
    preferred: HarnessKind | '';
    disabled: boolean;
    recipe?: SwarmRecipeV2 | undefined;
    /** One task per line, for a swarm without a lead. */
    items?: string;
    /** True while the host accepted exactly this recipe. */
    ready?: boolean;
  }
  let { workspaceId, trusted, harnesses, preferred, disabled, recipe = $bindable(undefined), items = $bindable(''), ready = $bindable(false) }: Props = $props();

  const CHECK_DELAY_MS = 250;
  const catalogs = $derived.by(() => {
    void nanoAccount.catalogRevision;
    return new ModelCatalogs(workspaceId);
  });
  const availableKinds = $derived(harnesses.filter((item) => item.available).map((item) => item.kind));

  /** The settings most swarms leave alone; open while one of them is in use. */
  let more = $state(untrack(() => recipe !== undefined && hasExtras(recipe)));

  $effect.pre(() => {
    if (recipe !== undefined || availableKinds.length === 0) return;
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(SWARM_RECIPE_MEMORY_KEY);
    } catch {
      // Remembering is a convenience only.
    }
    recipe = restoreRecipe(raw, availableKinds) ?? defaultRecipe(availableKinds, untrack(() => preferred));
    more = hasExtras(recipe);
  });
  $effect(() => {
    if (recipe) rememberRecipe(recipe);
  });

  let verdict = $state.raw<{ key: string; problems: SwarmProblemV2[]; error: string } | undefined>();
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

  function update(change: Partial<SwarmRecipeV2>): void {
    if (recipe) recipe = { ...recipe, ...change };
  }
  let lastLead: SwarmModelV2 | undefined;
  /** The planner writes the task list, or the person does. */
  function plan(byModel: boolean): void {
    if (!recipe) return;
    const { lead, ...rest } = recipe;
    lastLead = lead ?? lastLead;
    const harness = recipe.work[0]?.harness ?? availableKinds[0];
    if (!byModel) recipe = rest;
    else if (lastLead) recipe = { ...rest, lead: lastLead };
    else if (harness) recipe = { ...rest, lead: { harness } };
  }
  function setCommand(value: string): void {
    if (!recipe) return;
    const { checkCommand: _command, ...rest } = recipe;
    recipe = value.trim() ? { ...rest, checkCommand: value } : rest;
  }
  const fullAccess = (): void => {
    if (recipe) recipe = withAccess(recipe, 'full');
  };

  const leadProblem = $derived(problems.find((item) => item.level === 'lead'));
  const general = $derived(problems.filter((item) => item.level === undefined && item.code !== 'no-tasks'));
  $effect(() => {
    if (problems.some((item) => item.level === 'strong' || item.level === 'check')) more = true;
  });

  let saved = $state.raw<SwarmSavedRecipeV2[]>([]);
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
        more = hasExtras(item.recipe);
      },
    })),
    ...(selected ? [{ type: 'separator' as const }, { label: $t('Delete'), danger: true, disabled, onSelect: () => void setTimeout(() => (removing = true), 50) }] : []),
  ]);
</script>

{#snippet level(key: Exclude<SwarmLevelV2, 'lead'>, label: string)}
  {#if recipe}
    <SwarmLevel
      {label}
      rows={recipe[key]}
      required={key === 'work'}
      {harnesses}
      {workspaceId}
      {trusted}
      {disabled}
      {catalogs}
      problems={problems.filter((item) => item.level === key)}
      fixAccess={fullAccess}
      onChange={(rows) => update({ [key]: rows })}
    />
  {/if}
{/snippet}

<section class="picker swarm-picker" aria-label={$t('Swarm')}>
  {#if recipe}
    <div class="preview"><SwarmStage model={stageOfRecipe(recipe)} {recipe} /></div>
    {#if recipe.lead}
      <SwarmLine label={$t('Planned by')}>
        {#snippet children()}
          {#if recipe?.lead}
            <SwarmRow
              value={recipe.lead}
              {harnesses}
              {catalogs}
              modelsEnabled={trusted}
              {disabled}
              problem={leadProblem ? SWARM_PROBLEM_TEXT[leadProblem.code] : undefined}
              fixAccess={leadProblem?.code === 'needs-full-access' || leadProblem?.code === 'codex-sandbox-unverified' ? fullAccess : undefined}
              onModel={(lead) => update({ lead })}
            />
          {/if}
        {/snippet}
      </SwarmLine>
    {:else}
      <SwarmLine label={$t('Tasks')}>
        {#snippet children(id)}
          <textarea class="field" rows="4" {disabled} bind:value={items} placeholder={$t('One per line')} aria-labelledby={id}></textarea>
        {/snippet}
      </SwarmLine>
    {/if}
    {@render level('work', $t('Done by'))}
    <SwarmLine label={$t('Agents at once')}>
      {#snippet children(id)}
        <SwarmCount value={recipe?.concurrent ?? 1} max={MAX_SWARM_CONCURRENT} {disabled} labelledby={id} onChange={(concurrent) => update({ concurrent })} />
      {/snippet}
    </SwarmLine>
    <SwarmLine label={$t('Access')}>
      <Segmented
        value={recipe.access}
        label={$t('Access')}
        size="sm"
        options={[
          { value: 'read', label: $t('Read only'), disabled },
          { value: 'write', label: $t('Edit files'), disabled },
          { value: 'full', label: $t('Full access'), disabled },
        ]}
        onValueChange={(access: SwarmAccessV2) => {
          if (recipe) recipe = withAccess(recipe, access);
        }}
      />
    </SwarmLine>

    <div class="more">
      <details bind:open={more}>
        <summary>{$t('More settings')}</summary>
        <div class="more__body">
          <SwarmLine label={$t('Task list')}>
            <Segmented
              value={recipe.lead ? 'model' : 'own'}
              label={$t('Task list')}
              size="sm"
              options={[
                { value: 'model', label: $t('A model writes it'), disabled },
                { value: 'own', label: $t('My own list'), disabled },
              ]}
              onValueChange={(by: 'model' | 'own') => plan(by === 'model')}
            />
          </SwarmLine>
          {#if recipe.lead}
            <SwarmLine label={$t('Tasks at most')}>
              {#snippet children(id)}
                <SwarmCount value={recipe?.maxTasks ?? 1} max={MAX_SWARM_TASKS} {disabled} labelledby={id} onChange={(maxTasks) => update({ maxTasks })} />
              {/snippet}
            </SwarmLine>
          {/if}
          {@render level('check', $t('Reviewed by'))}
          {#if recipe.access !== 'read'}
            <SwarmLine label={$t('Check command')}>
              {#snippet children(id)}
                <input class="field" type="text" value={recipe?.checkCommand ?? ''} {disabled} placeholder="pnpm test" aria-labelledby={id} oninput={(event) => setCommand(event.currentTarget.value)} />
              {/snippet}
            </SwarmLine>
          {/if}
          {@render level('strong', $t('Retried by'))}
          <SwarmLine label={$t('Attempts per task')}>
            {#snippet children(id)}
              <SwarmCount value={recipe?.attempts ?? 1} max={MAX_SWARM_ATTEMPTS} {disabled} labelledby={id} onChange={(attempts) => update({ attempts })} />
            {/snippet}
          </SwarmLine>
          {#if splitsWork(recipe)}
            <SwarmLine label={$t('At a usage limit')}>
              <Segmented
                value={recipe.onLimit}
                label={$t('At a usage limit')}
                size="sm"
                options={[
                  { value: 'wait', label: $t('Wait'), disabled },
                  { value: 'others', label: $t('Others take over'), disabled },
                ]}
                onValueChange={(onLimit: SwarmRecipeV2['onLimit']) => update({ onLimit })}
              />
            </SwarmLine>
          {/if}
          <button
            type="button"
            class="ghost"
            {disabled}
            onclick={() => {
              name = selected?.name ?? '';
              saving = true;
            }}>{$t('Save this swarm…')}</button>
        </div>
      </details>
      {#if saved.length}
        <Menu items={savedEntries} align="end">
          {#snippet trigger(props)}
            <button type="button" class="ghost" {...props}>{selected?.name ?? $t('My swarms')}<ChevronDown size={12} /></button>
          {/snippet}
        </Menu>
      {/if}
    </div>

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
  /* A picture of the settings; a short window needs the room for them. */
  @media (max-height: 760px) {
    .preview {
      display: none;
    }
  }
  .more {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--piui-space-2);
  }
  details {
    flex: 1;
    min-width: 0;
  }
  summary {
    width: fit-content;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
    line-height: var(--piui-control-sm);
    cursor: pointer;
  }
  .more__body {
    display: grid;
    gap: var(--piui-space-3);
    padding-top: var(--piui-space-2);
  }
  .more__body > .ghost {
    justify-self: start;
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
    width: 100%;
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
  .save {
    display: flex;
    gap: var(--piui-space-2);
  }
  .save .field {
    flex: 1;
  }
  .ghost:focus-visible,
  summary:focus-visible,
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
