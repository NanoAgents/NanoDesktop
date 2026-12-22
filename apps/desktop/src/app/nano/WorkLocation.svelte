<script lang="ts">
  import Monitor from '@lucide/svelte/icons/monitor';
  import { t } from '../../features/locale/language';
  import { IconButton } from '../../lib/ui';
  import { nanoAccount } from './nanoAccount.svelte';
  import { openNanoCloud } from './openCloud';
  import { LOCAL_LOCATION_KEY_V1, workLocationKeyV1 } from '../../../../../contracts/work-location-v1';
  import { useLocation } from '../location/context';
  import LocationPicker, { type LocationPickerOption } from '../location/LocationPicker.svelte';
  import { useWorkspace } from '../shell/context';

  let { onNavigate = () => {} }: { onNavigate?: () => void } = $props();
  const location = useLocation();
  const store = useWorkspace();
  const options = $derived<LocationPickerOption[]>([
    { key: LOCAL_LOCATION_KEY_V1, kind: 'local', label: $t('This computer') },
    ...(location.current?.available ?? []).filter((item) => item.kind === 'cloud')
      .map((item) => ({ key: workLocationKeyV1(item), kind: item.kind, label: $t('Nano Cloud') })),
  ]);
  const shown = $derived(location.current?.cloudShown ? location.current.selected : LOCAL_LOCATION_KEY_V1);

  function choose(key: string): void {
    if (key === shown) return;
    if (key === LOCAL_LOCATION_KEY_V1) {
      location.current?.showLocal();
      onNavigate();
      return;
    }
    store.guard(() => {
      if (location.current?.select(key)) onNavigate();
    });
  }
</script>

{#if nanoAccount.canUseCloud}
  {#if location.current?.view === 'cloud-pending'}
    <IconButton size="lg" label={$t('Show this computer')} tooltipSide="right"
      onclick={() => { location.current?.showLocal(); onNavigate(); }}><Monitor /></IconButton>
  {:else}
    <LocationPicker {options} selected={shown} label={$t('Work location')} onSelect={choose}
      link={{ label: $t('Open the Nano Cloud window'), disabled: nanoAccount.action === 'cloud', onSelect: () => void openNanoCloud() }} />
  {/if}
{/if}
