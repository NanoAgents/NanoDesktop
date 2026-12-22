<script lang="ts" module>
  export interface LocationPickerOption {
    key: string;
    label: string;
    kind: 'local' | 'cloud';
  }
</script>

<script lang="ts">
  import { DropdownMenu, mergeProps } from 'bits-ui';
  import Check from '@lucide/svelte/icons/check';
  import Cloud from '@lucide/svelte/icons/cloud';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import Monitor from '@lucide/svelte/icons/monitor';
  import { IconButton, Tooltip } from '../../lib/ui';

  interface Props {
    options: readonly LocationPickerOption[];
    selected: string;
    /** Localized name of the control; option labels are localized by its owner. */
    label: string;
    onSelect: (key: string) => void;
    /** Opens elsewhere and leaves the location as it is. */
    link: { label: string; disabled: boolean; onSelect: () => void };
  }
  let { options, selected, label, onSelect, link }: Props = $props();
  let open = $state(false);
  let button = $state<HTMLButtonElement | null>(null);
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
    button?.focus();
    if (options.some((option) => option.key === key)) onSelect(key);
  }
</script>

{#snippet icon(kind: LocationPickerOption['kind'])}
  {#if kind === 'cloud'}<Cloud size={14} aria-hidden="true" />{:else}<Monitor size={14} aria-hidden="true" />{/if}
{/snippet}

{#if current}
  <DropdownMenu.Root bind:open>
    <DropdownMenu.Trigger>
      {#snippet child({ props: menu })}
        <Tooltip content={current.label} side="right" disabled={open}>
          {#snippet trigger(tooltip)}
            <IconButton
              {...mergeProps(tooltip, menu)}
              bind:ref={button}
              size="lg"
              tooltip={false}
              label={`${label}: ${current.label}`}
              class={current.kind === 'cloud' ? 'location-picker--cloud' : ''}
            >{@render icon(current.kind)}</IconButton>
          {/snippet}
        </Tooltip>
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        class="piui-menu"
        align="end"
        side="right"
        sideOffset={4}
        collisionPadding={8}
        style="min-width: 200px"
        aria-label={label}
        onCloseAutoFocus={closed}
      >
        <DropdownMenu.RadioGroup value={selected} onValueChange={select} aria-label={label}>
          {#each options as option (option.key)}
            <DropdownMenu.RadioItem class="piui-menu__item" value={option.key} textValue={option.label}>
              <span class="icon">{@render icon(option.kind)}</span>
              <span class="name">{option.label}</span>
              {#if option.key === selected}<Check size={14} aria-hidden="true" />{/if}
            </DropdownMenu.RadioItem>
          {/each}
        </DropdownMenu.RadioGroup>
        <DropdownMenu.Separator class="piui-menu__separator" />
        <DropdownMenu.Item class="piui-menu__item" disabled={link.disabled} textValue={link.label} onSelect={link.onSelect}>
          <span class="icon"><ExternalLink size={14} aria-hidden="true" /></span>
          <span class="name">{link.label}</span>
        </DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>
{/if}

<style>
  :global(.icon-btn.location-picker--cloud) {
    color: var(--piui-accent);
  }
  .icon {
    display: inline-flex;
    justify-content: center;
    width: 16px;
    color: var(--piui-text-muted);
  }
  .name {
    flex: 1;
    white-space: nowrap;
  }
</style>
