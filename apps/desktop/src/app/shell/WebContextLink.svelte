<script lang="ts">
  import { t } from '../../features/locale/language';
  import { cloudCaseClient } from '../../host-api/nanoCloudCases';
  import { requestFence } from '../../shared/location/workLocation';
  import { useLocation } from '../location/context';

  interface Props {
    workspaceId: string;
    transferId: string;
    original?: boolean;
    disabled?: boolean;
  }
  let { workspaceId, transferId, original = false, disabled = false }: Props = $props();
  const location = useLocation();
  const current = () => {
    const owner = location.current;
    const fence = owner?.cloudFence;
    return owner && fence && owner.cloudLocation?.workspaceId === workspaceId
      ? requestFence(fence, owner.cloudOwnerGeneration) : undefined;
  };
  const client = cloudCaseClient(current);
  const offered = $derived(current() !== undefined);
  let opening = $state(false);
  let failed = $state(false);
  async function open(): Promise<void> {
    if (disabled || opening || !current()) return;
    failed = false;
    opening = true;
    try {
      await client.open('context', transferId);
    } catch {
      failed = true;
    } finally {
      opening = false;
    }
  }
</script>

{#if offered}
  <button class="web-context-link" type="button" disabled={disabled || opening} aria-busy={opening || undefined}
    onclick={() => void open()}>{$t(original ? 'Open original in Nano Web' : 'Open copy in Nano Web')}</button>
  {#if failed}<span role="alert">{$t('Access to this dialog could not be confirmed.')}</span>{/if}
{:else}
  <small>{$t('Select this workspace in your Nano account to open the Web dialog.')}</small>
{/if}

<style>
  .web-context-link {
    font: inherit;
    color: var(--piui-accent);
    background: none;
    border: 0;
    padding: var(--piui-space-1);
    text-decoration: underline;
    text-underline-offset: 0.2em;
  }
  .web-context-link:focus-visible { outline: 2px solid var(--piui-focus); }
  .web-context-link:disabled, small { color: var(--piui-text-muted); }
  [role="alert"] { color: var(--piui-danger); }
</style>
