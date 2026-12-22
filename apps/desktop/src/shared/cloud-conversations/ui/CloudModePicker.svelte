<script lang="ts">
  // The mode of the next sends: a chip that names it and opens the modes of the account.
  // The owner passes everything; nothing here reaches a host or an account store.
  import Brain from '@lucide/svelte/icons/brain';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import type { NanoModeIdV1 } from '../../../../../../contracts/nano-server-v1';
  import { useTranslation } from '../../../features/locale/context';
  import { Popover } from '../../../lib/ui';
  import { bindWorkChoices, workChoices } from '../../catalog/workChoice';
  import { modeTabStop, nextMode, type ModeOption } from '../turnTools';

  let { modes, onMode }: {
    /** From the account's entitlements only (`modeOptions`). */
    modes: readonly ModeOption[];
    onMode: (id: NanoModeIdV1) => void;
  } = $props();
  const t = useTranslation();
  const uid = $props.id();
  const lockText = { plan: 'Not in your plan', credits: 'Not enough credits', disabled: 'Turned off' } as const;
  let open = $state(false);
  let group = $state<HTMLElement | null>(null);
  let stepping = false;
  const selected = $derived(modes.find((mode) => mode.selected));
  // Same number as in the list where two modes share a visible name.
  const caption = $derived.by(() => {
    const row = workChoices(modes).find((entry) => entry.selected);
    return row === undefined ? $t('Default mode') : row.name + row.suffix;
  });
  // One Tab stop on an available mode; a selected mode that became locked keeps its selection.
  const tabStop = $derived(modeTabStop(modes));
  const ARROWS = new Map<string, 1 | -1>([['ArrowDown', 1], ['ArrowRight', 1], ['ArrowUp', -1], ['ArrowLeft', -1]]);

  function choose(id: NanoModeIdV1): void {
    onMode(id);
    if (!stepping) open = false;
  }

  /** An arrow moves the choice and leaves the list open; a click, Enter or Space also closes it. */
  function moveMode(event: KeyboardEvent): void {
    const step = ARROWS.get(event.key);
    if (step === undefined) return;
    event.preventDefault();
    const from = (event.target as HTMLElement | null)?.dataset.mode as NanoModeIdV1 | undefined;
    const next = nextMode(modes, from, step);
    if (next === undefined) return;
    stepping = true;
    group?.querySelector<HTMLButtonElement>(`[data-mode="${next}"]`)?.click();
    stepping = false;
    queueMicrotask(() => group?.querySelector<HTMLElement>(`[data-mode="${next}"]`)?.focus());
  }
</script>

{#if modes.length > 0}
  <Popover bind:open width="max-content" padded={false} label={$t('Mode')}>
    {#snippet trigger(props)}
      <button
        {...props}
        type="button"
        class="chip"
        class:chip--warn={selected?.available === false}
        aria-label={`${$t('Mode')}: ${caption}`}
        title={selected?.lockedReason ? $t(lockText[selected.lockedReason]) : undefined}
      >
        <Brain size={14} /><span>{caption}</span><ChevronDown size={12} />
      </button>
    {/snippet}
    <div class="modes" role="radiogroup" aria-label={$t('Mode')} tabindex="-1" data-nano-catalog="scope"
         bind:this={group} use:bindWorkChoices onkeydown={moveMode}>
      {#each modes as mode (mode.id)}
        <button
          type="button"
          role="radio"
          data-catalog-action="choose"
          data-mode={mode.id}
          aria-checked={mode.selected}
          aria-labelledby={`${uid}-${mode.id}`}
          aria-describedby={mode.lockedReason === null ? undefined : `${uid}-${mode.id}-lock`}
          tabindex={mode.id === tabStop ? 0 : -1}
          disabled={!mode.available}
          onclick={() => choose(mode.id)}
        >
          <span class="mark">{#if mode.selected}<Check size={14} />{/if}</span>
          <span id={`${uid}-${mode.id}`}><span data-choice-label>{mode.name}</span><span data-choice-suffix></span></span>
          {#if mode.lockedReason !== null}<small id={`${uid}-${mode.id}-lock`}>{$t(lockText[mode.lockedReason])}</small>{/if}
        </button>
      {/each}
    </div>
  </Popover>
{/if}

<style>
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 240px;
    height: 28px;
    padding: 0 8px;
    border: 0;
    border-radius: var(--piui-radius-sm);
    background: transparent;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
    white-space: nowrap;
  }
  .chip span {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .chip--warn {
    color: var(--piui-warning);
  }
  .chip:hover,
  .chip[data-state='open'] {
    background: var(--piui-hover);
    color: var(--piui-text);
  }
  .modes {
    display: grid;
    min-width: 160px;
    padding: 4px;
    outline: none;
  }
  .modes button {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    min-height: 30px;
    padding: 0 var(--piui-space-2);
    border: 0;
    border-radius: var(--piui-radius-sm);
    background: transparent;
    color: var(--piui-text);
    font-size: var(--piui-text-md);
    text-align: left;
  }
  .modes button:hover:not(:disabled) {
    background: var(--piui-hover);
  }
  .modes button:disabled {
    color: var(--piui-text-disabled);
  }
  .mark {
    display: inline-flex;
    width: 16px;
    color: var(--piui-text-muted);
  }
  small {
    margin-left: auto;
    padding-left: var(--piui-space-2);
    font-size: var(--piui-text-sm);
  }
</style>
