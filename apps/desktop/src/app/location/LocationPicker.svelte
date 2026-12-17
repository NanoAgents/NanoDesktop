<script lang="ts" module>
  export interface LocationPickerOption {
    key: string;
    label: string;
    kind: 'local' | 'cloud';
  }
</script>

<script lang="ts">
  import { DropdownMenu } from 'bits-ui';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import Cloud from '@lucide/svelte/icons/cloud';
  import Monitor from '@lucide/svelte/icons/monitor';

  interface Props {
    options: readonly LocationPickerOption[];
    selected: string;
    /** Localized name of the control; option labels are localized by its owner. */
    label: string;
    onSelect: (key: string) => void;
  }
  let { options, selected, label, onSelect }: Props = $props();
  let open = $state(false);
  let trigger = $state<HTMLButtonElement>();
  let pending = $state<string>();
  const current = $derived(options.find((option) => option.key === selected));

  function select(key: string): void {
    pending = key === selected ? undefined : key;
    open = false;
  }

  function closed(event: Event): void {
    const key = pending;
    pending = undefined;
    if (key === undefined) return;
    // A selection may open the unsaved-pipeline dialog. Finish the menu's
    // focus restoration first, so that dialog returns to the lasting trigger,
    // not to an option that disappeared when the menu closed.
    event.preventDefault();
    trigger?.focus();
    if (options.some((option) => option.key === key)) onSelect(key);
  }
</script>

{#if options.length > 1 && current}
  <div class="location-picker">
    <DropdownMenu.Root bind:open>
      <DropdownMenu.Trigger>
        {#snippet child({ props })}
          <button
            {...props}
            bind:this={trigger}
            type="button"
            class="location-picker__trigger"
            aria-label={`${label}: ${current.label}`}
            title={current.label}
          >
            <span class="location-picker__icon" role="img" aria-current="location" aria-label={current.label}>
              {#if current.kind === 'cloud'}<Cloud size={18} aria-hidden="true" />{:else}<Monitor size={18} aria-hidden="true" />{/if}
            </span>
            <ChevronDown size={12} aria-hidden="true" />
          </button>
        {/snippet}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          class="location-picker__menu"
          align="start"
          side="bottom"
          sideOffset={4}
          collisionPadding={8}
          aria-label={label}
          onCloseAutoFocus={closed}
        >
          <DropdownMenu.RadioGroup value={selected} onValueChange={select} aria-label={label}>
            {#each options as option (option.key)}
              <DropdownMenu.RadioItem class="location-picker__option" value={option.key} textValue={option.label}>
                {#if option.kind === 'cloud'}<Cloud size={16} aria-hidden="true" />{:else}<Monitor size={16} aria-hidden="true" />{/if}
                <span class="location-picker__name">{option.label}</span>
                <span class="location-picker__check" aria-hidden="true">
                  {#if option.key === selected}<Check size={14} />{/if}
                </span>
              </DropdownMenu.RadioItem>
            {/each}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  </div>
{/if}

<style>
  .location-picker {
    display: flex;
  }
  .location-picker__icon {
    display: inline-flex;
  }
  .location-picker__trigger {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0;
    height: var(--piui-control-md);
    padding: 0 var(--piui-space-1);
    border: 0;
    border-radius: var(--piui-radius-sm);
    background: transparent;
    color: var(--piui-text-muted);
  }
  .location-picker__trigger:hover,
  .location-picker__trigger[data-state='open'] {
    background: var(--piui-hover);
    color: var(--piui-text);
  }
  .location-picker__trigger:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: 2px;
  }
  :global(.location-picker__menu) {
    z-index: var(--piui-z-dropdown);
    max-height: var(--bits-dropdown-menu-content-available-height);
    padding: var(--piui-space-1);
    overflow-y: auto;
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-md);
    background: var(--piui-surface-1);
    box-shadow: var(--piui-shadow-2);
    outline: none;
  }
  :global(.location-picker__option) {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    min-height: var(--piui-control-md);
    padding: 0 var(--piui-space-2);
    border-radius: var(--piui-radius-sm);
    color: var(--piui-text);
    font-size: var(--piui-text-md);
    cursor: default;
    outline: none;
    user-select: none;
  }
  :global(.location-picker__option[data-highlighted]) {
    background: var(--piui-hover);
  }
  .location-picker__name {
    flex: 1;
    white-space: nowrap;
  }
  .location-picker__check {
    display: inline-flex;
    width: 14px;
  }
</style>
