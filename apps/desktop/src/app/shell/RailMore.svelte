<script lang="ts">
  import { mergeProps } from 'bits-ui';
  import Ellipsis from '@lucide/svelte/icons/ellipsis';
  import { t } from '../../features/locale/language';
  import { IconButton, Menu, Tooltip } from '../../lib/ui';
  import { useWorkspace } from './context';
  import { railMore } from './railMore';

  interface Props {
    go: (action: () => void) => void;
    onAccess: () => void;
  }
  let { go, onAccess }: Props = $props();
  const store = useWorkspace();
  let open = $state(false);
  const items = $derived(railMore(store, { t: $t, go, onAccess }));
</script>

{#if items.length}
  <Menu side="right" align="start" bind:open {items}>
    {#snippet trigger(menu)}
      <Tooltip content={$t('More')} side="right" disabled={open}>
        {#snippet trigger(tooltip)}
          <IconButton size="lg" label={$t('More')} tooltip={false} {...mergeProps(tooltip, menu)}><Ellipsis /></IconButton>
        {/snippet}
      </Tooltip>
    {/snippet}
  </Menu>
{/if}
