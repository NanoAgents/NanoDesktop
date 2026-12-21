<script lang="ts">
  import { t } from '../../features/locale/language';
  import { Input } from '../../lib/ui';
  import Mark from './Mark.svelte';
  import { DEFAULT_COLOR_ORDER, PROJECT_COLORS, type ProjectColor, type ProjectIcon } from './projectIcons';
  import { searchProjectIcons } from './projectIconSearch';
  import { roving } from './roving';

  interface Props {
    /** Undefined: nothing is checked yet. */
    color: ProjectColor | undefined;
    icon: ProjectIcon | undefined;
    disabled?: boolean;
    onColor: (color: ProjectColor) => void;
    onIcon: (icon: ProjectIcon) => void;
  }
  let { color, icon, disabled = false, onColor, onIcon }: Props = $props();
  /** The icons are drawn in the chosen color, else in the first of the defaults. */
  const shown = $derived(color ?? DEFAULT_COLOR_ORDER[0] ?? 'blue');

  const COLUMNS = 8;
  let query = $state('');
  const found = $derived(searchProjectIcons(query));

  const colorNames: Record<ProjectColor, string> = {
    black: 'Black',
    red: 'Red',
    orange: 'Orange',
    yellow: 'Yellow',
    green: 'Green',
    blue: 'Blue',
    purple: 'Purple',
    pink: 'Pink',
  };
</script>

<div class="picker">
  <div class="row" role="radiogroup" aria-label={$t('Color')} {@attach roving(PROJECT_COLORS.length)}>
    {#each PROJECT_COLORS as value (value)}
      <button
        type="button"
        role="radio"
        aria-checked={color === value}
        aria-label={$t(colorNames[value])}
        data-color={value}
        {disabled}
        class="swatch"
        style="--swatch: var(--piui-mark-{value})"
        onclick={() => onColor(value)}
      ></button>
    {/each}
  </div>
  <Input type="search" size="sm" bind:value={query} aria-label={$t('Search icons')} placeholder={$t('Search')} autocomplete="off" {disabled} />
  <!-- A new group per search, so the roving tab stop starts again on the chosen or first icon. -->
  {#key query}
    <div class="grid" role="radiogroup" aria-label={$t('Icon')} {@attach roving(COLUMNS)}>
      {#each found as item (item.id)}
        <button
          type="button"
          role="radio"
          aria-checked={icon === item.id}
          aria-label={$t(item.label)}
          title={$t(item.label)}
          data-icon={item.id}
          {disabled}
          class="cell"
          onclick={() => onIcon(item.id)}
        >
          <Mark mark={{ kind: 'icon', icon: item.id, color: shown }} size={24} />
        </button>
      {/each}
    </div>
  {/key}
</div>

<style>
  .picker {
    display: grid;
    gap: var(--piui-space-3);
  }
  .picker :global(.input) {
    width: 100%;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--piui-space-1);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(8, 1fr);
    gap: 2px;
    max-height: 168px;
    overflow-y: auto;
  }
  .swatch,
  .cell {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: 0;
    background: transparent;
  }
  .swatch {
    width: 28px;
    height: 28px;
    border-radius: var(--piui-radius-full);
  }
  .swatch::before {
    content: '';
    width: 16px;
    height: 16px;
    border-radius: var(--piui-radius-full);
    background: var(--swatch);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--piui-text) 20%, transparent);
  }
  .cell {
    height: 36px;
    border-radius: var(--piui-radius-sm);
  }
  .cell:hover,
  .swatch:hover {
    background: var(--piui-hover);
  }
  .swatch[aria-checked='true'] {
    box-shadow: inset 0 0 0 2px var(--swatch);
  }
  .cell[aria-checked='true'] {
    background: var(--piui-selected);
    box-shadow: inset 0 0 0 1px var(--piui-focus);
  }
  .swatch:disabled,
  .cell:disabled {
    opacity: 0.5;
    pointer-events: none;
  }
  .swatch:focus-visible,
  .cell:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: 1px;
  }
</style>
