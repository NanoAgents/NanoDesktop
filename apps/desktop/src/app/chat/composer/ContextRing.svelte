<script lang="ts">
  import { language, t } from '../../../features/locale/language';
  import { Button, Popover } from '../../../lib/ui';

  interface Props {
    /** What the harness reports; without it there is no indicator. */
    context: { used: number; size: number } | undefined;
    /** Absent where the harness cannot compact. */
    onCompact?: () => void;
    compactDisabled?: boolean;
  }
  let { context, onCompact = undefined, compactDisabled = false }: Props = $props();

  let open = $state(false);
  const percent = $derived(context ? Math.min(100, Math.round((context.used / context.size) * 100)) : 0);
  const number = $derived(new Intl.NumberFormat($language, { notation: 'compact', maximumFractionDigits: 1 }));
  const values = $derived(context ? [number.format(context.used), number.format(context.size), percent] : []);
  const label = $derived($t('Context: {0} of {1}, {2}%', values));
</script>

{#if context}
  <Popover bind:open side="top" align="end" width="auto" {label}>
    {#snippet trigger(props)}
      <button
        {...props}
        type="button"
        class="context-ring"
        class:context-ring--high={percent >= 80}
        class:context-ring--full={percent >= 95}
        aria-label={label}
        title={label}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle class="context-ring__track" cx="8" cy="8" r="6" />
          <circle class="context-ring__fill" cx="8" cy="8" r="6" pathLength="100" stroke-dasharray="{percent} 100" />
        </svg>
        {#if percent >= 80}<span>{percent}%</span>{/if}
      </button>
    {/snippet}
    <div class="context-ring__details">
      <span>{$t('{0} of {1}, {2}%', values)}</span>
      {#if onCompact}
        <Button size="sm" disabled={compactDisabled} onclick={() => { open = false; onCompact(); }}>{$t('Compact context')}</Button>
      {/if}
    </div>
  </Popover>
{/if}

<style>
  .context-ring {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-width: 28px;
    height: 28px;
    padding: 0 6px;
    border: 0;
    border-radius: var(--piui-radius-md);
    background: transparent;
    color: var(--piui-text-faint);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }
  .context-ring:hover {
    background: var(--piui-surface-1);
    color: var(--piui-text);
  }
  .context-ring--high {
    color: var(--piui-warning);
  }
  .context-ring--full {
    color: var(--piui-danger);
  }
  svg {
    width: 16px;
    height: 16px;
    transform: rotate(-90deg);
  }
  circle {
    fill: none;
    stroke: currentColor;
    stroke-width: 2.5;
  }
  .context-ring__track {
    opacity: 0.3;
  }
  .context-ring__details {
    display: flex;
    align-items: center;
    gap: var(--piui-space-3);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
</style>
