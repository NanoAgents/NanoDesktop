<script lang="ts">
  import Monitor from '@lucide/svelte/icons/monitor';
  import Cloud from '@lucide/svelte/icons/cloud';
  import { t } from '../../features/locale/language';
  import { nanoAccount } from './nanoAccount.svelte';
  import { openNanoCloud } from './openCloud';
  import { LOCAL_LOCATION_KEY_V1, workLocationKeyV1 } from '../../../../../contracts/work-location-v1';
  import { useLocation } from '../location/context';
  import LocationPicker from '../location/LocationPicker.svelte';
  import { useWorkspace } from '../shell/context';

  let { onNavigate = () => {} }: { onNavigate?: () => void } = $props();
  const location = useLocation();
  const store = useWorkspace();
  const options = $derived((location.current?.available ?? []).map((item) => ({
    key: workLocationKeyV1(item), kind: item.kind,
    label: item.kind === 'cloud' ? $t('Nano Cloud') : $t('This computer'),
  })));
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
  <div class="locations" role="group" aria-label={$t('Work location')}>
    {#if location.current?.view === 'cloud-pending'}
      <button class="location" type="button" aria-label={$t('Show this computer')} title={$t('Show this computer')}
        onclick={() => { location.current?.showLocal(); onNavigate(); }}>
        <Monitor size={18} aria-hidden="true" />
      </button>
    {:else if options.length > 1}
      <LocationPicker {options} selected={shown} label={$t('Work location')} onSelect={choose} />
    {:else}
      <span class="location current" role="img" aria-current="location" aria-label={$t('This computer')} title={$t('This computer')}>
        <Monitor size={18} aria-hidden="true" />
      </span>
    {/if}
    <button class="location" type="button" aria-label={$t('Open Nano Cloud')} title={$t('Open Nano Cloud')}
      disabled={nanoAccount.action === 'cloud'} onclick={() => void openNanoCloud()}>
      <Cloud size={18} aria-hidden="true" />
    </button>
  </div>
{/if}

<style>
  .locations { display: flex; flex-direction: column; align-items: center; gap: var(--piui-space-1); }
  .location { display: inline-flex; align-items: center; justify-content: center; flex: none; width: var(--piui-control-md); height: var(--piui-control-md); padding: 0; border: 0; border-radius: var(--piui-radius-sm); background: transparent; color: var(--piui-text-muted); }
  .current { background: var(--piui-surface-1); color: var(--piui-text); }
  button:hover { background: var(--piui-hover); color: var(--piui-text); }
  button:disabled { opacity: .5; }
  button:focus-visible { outline: 2px solid var(--piui-accent); outline-offset: 2px; }
</style>
