<script lang="ts">
  import Minus from '@lucide/svelte/icons/minus';
  import Plus from '@lucide/svelte/icons/plus';
  import { t } from '../../features/locale/language';
  import { IconButton } from '../../lib/ui';

  interface Props {
    value: number;
    max: number;
    disabled: boolean;
    /** Id of the element that names this number. */
    labelledby: string;
    onChange: (value: number) => void;
  }
  let { value, max, disabled, labelledby, onChange }: Props = $props();

  function commit(input: HTMLInputElement): void {
    const next = Number.isFinite(input.valueAsNumber) ? Math.min(max, Math.max(1, Math.round(input.valueAsNumber))) : value;
    input.value = String(next);
    if (next !== value) onChange(next);
  }
</script>

<div class="count">
  <IconButton label={$t('Decrease')} tooltip={false} size="sm" disabled={disabled || value <= 1} onclick={() => onChange(value - 1)}><Minus size={14} /></IconButton>
  <input type="number" min="1" {max} {value} {disabled} aria-labelledby={labelledby} onchange={(event) => commit(event.currentTarget)} />
  <IconButton label={$t('Increase')} tooltip={false} size="sm" disabled={disabled || value >= max} onclick={() => onChange(value + 1)}><Plus size={14} /></IconButton>
</div>

<style>
  .count {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  input {
    width: 48px;
    height: var(--piui-control-sm);
    padding: 0 4px;
    appearance: textfield;
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-sm);
    background: var(--piui-bg);
    color: var(--piui-text);
    font-size: var(--piui-text-sm);
    text-align: center;
  }
  input::-webkit-inner-spin-button {
    appearance: none;
  }
  input:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: 1px;
  }
</style>
