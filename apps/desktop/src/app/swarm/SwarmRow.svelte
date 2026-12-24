<script lang="ts">
  import X from '@lucide/svelte/icons/x';
  import Zap from '@lucide/svelte/icons/zap';
  import { t } from '../../features/locale/language';
  import { reasoningLabel } from '../../features/locale/reasoningLabel';
  import { workspaceModel } from '../../host-api/harnessModels';
  import type { SwarmModelV1 } from '../../../../../contracts/swarm-v1';
  import { IconButton, Spinner } from '../../lib/ui';
  import HarnessMark from '../shell/HarnessMark.svelte';
  import ModelPicker, { type ModelOption } from '../shell/ModelPicker.svelte';
  import type { FusionHarnessOption } from '../fusion/FusionRolePicker.svelte';
  import type { ModelCatalogs } from './modelCatalogs.svelte';
  import { modelName } from './rowName';

  interface Props {
    value: SwarmModelV1;
    /** Absent for the lead: it has no share. */
    share?: number | undefined;
    only?: boolean;
    color?: string | undefined;
    harnesses: readonly FusionHarnessOption[];
    catalogs: ModelCatalogs;
    modelsEnabled: boolean;
    disabled: boolean;
    problem?: string | undefined;
    fixAccess?: (() => void) | undefined;
    removeLabel: string;
    onModel: (next: SwarmModelV1) => void;
    onShare?: ((value: number) => void) | undefined;
    onShareEnd?: (() => void) | undefined;
    onRemove: () => void;
  }
  let {
    value, share = undefined, only = false, color = undefined, harnesses, catalogs, modelsEnabled, disabled,
    problem = undefined, fixAccess = undefined, removeLabel, onModel, onShare = undefined, onShareEnd = undefined, onRemove,
  }: Props = $props();

  let open = $state(false);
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

  function emit(model: SwarmModelV1['model'], level: string | undefined, quick: boolean): void {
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

<div class="row" class:row--lead={share === undefined}>
  {#if share !== undefined}<span class="dot" style:--dot={color} aria-hidden="true"></span>{/if}
  <HarnessMark kind={value.harness} />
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
  >
    {#snippet trigger(props)}
      <button type="button" class="model" {...props} {disabled}>
        {#if catalog?.loading}<Spinner size={12} />{/if}
        <span class="model__name">{name}</span>
        {#if value.thinkingLevel}<span class="model__sub">{reasoningLabel(value.thinkingLevel, $t)}</span>{/if}
        {#if fast}<Zap size={12} />{/if}
      </button>
    {/snippet}
  </ModelPicker>
  {#if share !== undefined}
    <input
      class="range"
      type="range"
      min="0"
      max="100"
      step="1"
      value={share}
      disabled={disabled || only}
      style:--fill="{share}%"
      aria-label={$t('{0}: share', [name])}
      oninput={(event) => onShare?.(event.currentTarget.valueAsNumber)}
      onchange={() => onShareEnd?.()}
    />
    <span class="percent">
      {#if share === 0}
        <span class="spare">{$t('Spare')}</span>
      {:else}
        <input
          type="number"
          min="0"
          max="100"
          value={share}
          disabled={disabled || only}
          aria-label={$t('{0}: share, percent', [name])}
          onchange={(event) => {
            onShare?.(event.currentTarget.valueAsNumber);
            onShareEnd?.();
          }}
        />%
      {/if}
    </span>
  {/if}
  <IconButton label={removeLabel} tooltip={false} size="sm" {disabled} onclick={onRemove}><X size={14} /></IconButton>
</div>
{#if problem || missing}
  <p class="problem" role="status">
    {$t(problem ?? 'This model is missing from the current catalog. Choose another model.')}
    {#if fixAccess}<button type="button" class="fix" {disabled} onclick={fixAccess}>{$t('Full access')}</button>{/if}
  </p>
{/if}

<style>
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--piui-space-2);
    min-width: 0;
  }
  .dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: var(--piui-radius-full);
    background: var(--dot);
  }
  .model {
    display: inline-flex;
    flex: 1 1 180px;
    align-items: center;
    gap: 6px;
    min-width: 0;
    height: var(--piui-control-sm);
    padding: 0 8px;
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-sm);
    background: var(--piui-bg);
    color: var(--piui-text);
    font-size: var(--piui-text-sm);
    text-align: left;
    white-space: nowrap;
  }
  .row--lead .model {
    flex: 0 1 320px;
  }
  .model__name {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .model__sub {
    color: var(--piui-text-muted);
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
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: flex-end;
    gap: 2px;
    width: 72px;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  .percent input {
    width: 52px;
    height: var(--piui-control-sm);
    padding: 0 4px;
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-sm);
    background: var(--piui-bg);
    color: var(--piui-text);
    font-size: var(--piui-text-sm);
    text-align: right;
  }
  .model:focus-visible,
  .range:focus-visible,
  .percent input:focus-visible,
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
