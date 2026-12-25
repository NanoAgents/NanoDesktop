<script lang="ts">
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import X from '@lucide/svelte/icons/x';
  import Zap from '@lucide/svelte/icons/zap';
  import { onMount } from 'svelte';
  import { t } from '../../features/locale/language';
  import { reasoningLabel } from '../../features/locale/reasoningLabel';
  import { workspaceModel } from '../../host-api/harnessModels';
  import type { SwarmModelV2 } from '../../../../../contracts/swarm-v2';
  import { IconButton, Spinner } from '../../lib/ui';
  import HarnessMark from '../shell/HarnessMark.svelte';
  import ModelPicker, { type ModelOption } from '../shell/ModelPicker.svelte';
  import type { FusionHarnessOption } from '../fusion/FusionRolePicker.svelte';
  import type { ModelCatalogs } from './modelCatalogs.svelte';
  import { harnessMeta } from '../harnessMeta';
  import { modelName } from './rowName';

  interface Props {
    value: SwarmModelV2;
    /** Absent for the planner and for a level's only model: there is nothing to split. */
    share?: number | undefined;
    /** Opens the picker when the row appears. */
    choosing?: boolean;
    harnesses: readonly FusionHarnessOption[];
    catalogs: ModelCatalogs;
    modelsEnabled: boolean;
    disabled: boolean;
    problem?: string | undefined;
    fixAccess?: (() => void) | undefined;
    onModel: (next: SwarmModelV2) => void;
    onShare?: ((value: number) => void) | undefined;
    onShareEnd?: (() => void) | undefined;
    /** Absent: this row must stay. */
    onRemove?: (() => void) | undefined;
  }
  let {
    value, share = undefined, choosing = false, harnesses, catalogs, modelsEnabled, disabled,
    problem = undefined, fixAccess = undefined, onModel, onShare = undefined, onShareEnd = undefined, onRemove = undefined,
  }: Props = $props();

  let open = $state(false);
  onMount(() => {
    if (choosing) setTimeout(() => (open = true));
  });
  const agents = $derived(harnesses.filter((item) => item.available || item.kind === value.harness));
  const available = $derived(harnesses.some((item) => item.kind === value.harness && item.available));
  const enabled = $derived(modelsEnabled && available);
  $effect(() => {
    if (enabled && (open || value.model)) catalogs.load(value.harness);
  });
  const catalog = $derived(catalogs.get(value.harness));
  const models = $derived(catalog?.models ?? []);
  const keyOf = (model: { provider?: string | null | undefined; id: string }): string => JSON.stringify([model.provider ?? null, model.id]);
  const options = $derived<ModelOption[]>(
    models.map((item) => ({
      key: keyOf(item),
      name: item.name,
      id: item.id,
      ...(item.provider ? { provider: item.provider } : {}),
      reasoning: Boolean(item.thinkingLevels?.length),
      fast: false,
    })),
  );
  const modelKey = $derived(value.model ? keyOf(value.model) : '');
  const selected = $derived(models.find((item) => keyOf(item) === modelKey));
  const levels = $derived(selected?.thinkingLevels ?? value.model?.thinkingLevels ?? []);
  const fast = $derived(value.serviceTier === 'fast');
  const missing = $derived(Boolean(value.model && catalog && !catalog.loading && !catalog.error && !selected));
  const name = $derived(modelName(value, $t('Default model')));

  function emit(model: SwarmModelV2['model'], level: string | undefined, quick: boolean): void {
    onModel({
      harness: value.harness,
      ...(model ? { model } : {}),
      ...(level ? { thinkingLevel: level } : {}),
      ...(quick ? { serviceTier: 'fast' as const } : {}),
    });
  }
  function chooseModel(key: string): void {
    if (key === '') return emit(undefined, undefined, false);
    const found = models.find((item) => keyOf(item) === key);
    if (!found) return;
    const level = value.thinkingLevel && found.thinkingLevels?.includes(value.thinkingLevel) ? value.thinkingLevel : undefined;
    emit(workspaceModel(found), level, fast && Boolean(found.supportsFast));
  }
</script>

{#snippet agentStrip()}
  <div class="agents" role="group" aria-label={$t('Agent')}>
    {#each agents as item (item.kind)}
      <button
        type="button"
        class="agent"
        aria-pressed={item.kind === value.harness}
        disabled={disabled || !item.available}
        onclick={() => {
          if (item.kind !== value.harness) onModel({ harness: item.kind });
        }}
      ><HarnessMark kind={item.kind} />{harnessMeta(item.kind).label}</button>
    {/each}
  </div>
{/snippet}

<div class="row">
  <ModelPicker
    bind:open
    models={options}
    harness={value.harness}
    value={modelKey}
    defaultOption
    loading={catalog?.loading ?? false}
    error={catalog?.error ?? ''}
    {levels}
    level={value.thinkingLevel ?? ''}
    levelDefault
    fastAvailable={Boolean(selected?.supportsFast)}
    {fast}
    busy={disabled}
    width={340}
    onModel={chooseModel}
    onLevel={(level) => emit(value.model, level, fast)}
    onFast={(quick) => emit(value.model, value.thinkingLevel, quick)}
    header={agents.length > 1 ? agentStrip : undefined}
  >
    {#snippet trigger(props)}
      <button type="button" class="model" {...props} {disabled}>
        {#if catalog?.loading}<Spinner size={12} />{:else}<HarnessMark kind={value.harness} />{/if}
        <span class="model__name">{name}</span>
        {#if value.thinkingLevel}<span class="model__sub">{reasoningLabel(value.thinkingLevel, $t)}</span>{/if}
        {#if fast}<Zap size={12} />{/if}
        <span class="model__chevron"><ChevronDown size={14} /></span>
      </button>
    {/snippet}
  </ModelPicker>
  {#if share !== undefined || onRemove}
    <div class="split" class:split--share={share !== undefined}>
      {#if share !== undefined}
        <input
          class="range"
          type="range"
          min="0"
          max="100"
          step="1"
          value={share}
          {disabled}
          style:--fill="{share}%"
          aria-label={$t('{0}: share', [name])}
          oninput={(event) => onShare?.(event.currentTarget.valueAsNumber)}
          onchange={() => onShareEnd?.()}
        />
        <span class="percent">{share === 0 ? $t('Spare') : `${share}%`}</span>
      {/if}
      {#if onRemove}
        <IconButton label={$t('Remove {0}', [name])} tooltip={false} size="sm" {disabled} onclick={onRemove}><X size={14} /></IconButton>
      {/if}
    </div>
  {/if}
</div>
{#if problem || missing}
  <p class="problem" role="status">
    {$t(problem ?? 'This model is missing from the current catalog. Choose another model.')}
    {#if fixAccess}<button type="button" class="fix" {disabled} onclick={fixAccess}>{$t('Allow')}</button>{/if}
  </p>
{/if}

<style>
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--piui-space-2);
    width: 100%;
    min-width: 0;
  }
  .agents {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    padding: var(--piui-space-3) var(--piui-space-3) var(--piui-space-1);
  }
  .agent {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: var(--piui-control-sm);
    padding: 0 8px 0 4px;
    border: 1px solid transparent;
    border-radius: var(--piui-radius-sm);
    background: transparent;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  .agent:hover:not(:disabled) {
    background: var(--piui-surface-2);
    color: var(--piui-text);
  }
  .agent[aria-pressed='true'] {
    border-color: var(--piui-border);
    background: var(--piui-surface-2);
    color: var(--piui-text);
  }
  .model {
    display: inline-flex;
    flex: 0 1 340px;
    align-items: center;
    gap: 6px;
    min-width: 0;
    height: var(--piui-control-sm);
    padding: 0 8px 0 4px;
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-sm);
    background: var(--piui-bg);
    color: var(--piui-text);
    font-size: var(--piui-text-sm);
    text-align: left;
    white-space: nowrap;
  }
  .model__name {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .model__sub {
    color: var(--piui-text-muted);
  }
  .model__chevron {
    display: inline-flex;
    margin-left: auto;
    color: var(--piui-text-muted);
  }
  .split {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
  }
  .split--share {
    flex: 1 1 180px;
  }
  .range {
    flex: 1 1 100px;
    min-width: 80px;
    height: 20px;
    margin: 0;
    appearance: none;
    background: transparent;
    cursor: pointer;
  }
  .range::-webkit-slider-runnable-track {
    height: 4px;
    border-radius: var(--piui-radius-full);
    background: linear-gradient(to right, var(--piui-accent) var(--fill), var(--piui-surface-3) var(--fill));
  }
  .range::-webkit-slider-thumb {
    width: 14px;
    height: 14px;
    margin-top: -5px;
    appearance: none;
    border: 2px solid var(--piui-accent);
    border-radius: var(--piui-radius-full);
    background: var(--piui-bg-raised);
  }
  .range:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .percent {
    flex: none;
    min-width: 40px;
    color: var(--piui-text);
    font-size: var(--piui-text-sm);
    font-variant-numeric: tabular-nums;
    text-align: right;
  }
  .model:focus-visible,
  .range:focus-visible,
  .agent:focus-visible,
  .fix:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: 1px;
  }
  .problem {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--piui-space-2);
    margin: 0;
    color: var(--piui-warning-text);
    font-size: var(--piui-text-sm);
  }
  .fix {
    padding: 2px 8px;
    border: 1px solid var(--piui-warning-border);
    border-radius: var(--piui-radius-sm);
    background: var(--piui-warning-surface);
    color: var(--piui-warning-text);
    font-size: var(--piui-text-sm);
  }
</style>
