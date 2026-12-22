<script lang="ts">
  // The temporary switch: an icon while it is off, its name beside the icon while it is on.
  import MessageCircleDashed from '@lucide/svelte/icons/message-circle-dashed';
  import { useTranslation } from '../../../features/locale/context';
  import { Tooltip } from '../../../lib/ui';

  let { active, available, onToggle }: {
    active: boolean;
    available: boolean;
    onToggle: () => void;
  } = $props();
  const t = useTranslation();
</script>

<Tooltip content={active ? $t('Leave the temporary chat — Nano deletes the conversation if it can') : $t('Temporary chat: deleted when you leave it, if Nano can')}>
  {#snippet trigger(props)}
    <button
      {...props}
      type="button"
      class="temporary"
      aria-label={$t('Temporary chat')}
      aria-pressed={active}
      disabled={!active && !available}
      onclick={onToggle}
    >
      <MessageCircleDashed size={16} />{#if active}<span>{$t('Temporary chat')}</span>{/if}
    </button>
  {/snippet}
</Tooltip>

<style>
  .temporary {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    flex: none;
    min-width: var(--piui-control-md);
    height: var(--piui-control-md);
    padding: 0 7px;
    border: 0;
    border-radius: var(--piui-radius-sm);
    background: transparent;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
    white-space: nowrap;
  }
  .temporary:hover:not(:disabled) {
    background: var(--piui-hover);
    color: var(--piui-text);
  }
  .temporary[aria-pressed='true'] {
    background: var(--piui-selected);
    color: var(--piui-text);
  }
  .temporary:disabled {
    color: var(--piui-text-disabled);
  }
</style>
