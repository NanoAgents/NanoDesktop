<script lang="ts">
  import { readWebOrigin } from '../../host-api/nanoWebDialogClient';
  import { useLocation } from '../location/context';
  import { nanoAccount } from '../nano/nanoAccount.svelte';
  import WebContextLink from './WebContextLink.svelte';

  let { sessionId }: { sessionId: string } = $props();
  const location = useLocation();
  const workspaceId = $derived(nanoAccount.status?.selectedWorkspaceId);
  const owner = $derived(JSON.stringify([sessionId, nanoAccount.status?.server.origin,
    nanoAccount.status?.device?.id, workspaceId, location.current?.cloudOwnerGeneration]));
</script>

<!-- Replacing the keyed boundary also retires an old asynchronous answer. -->
{#if workspaceId && location.current?.cloudFence && location.current.cloudLocation?.workspaceId === workspaceId}
  {#key owner}
    {#await readWebOrigin({ sessionId }) then origin}
      {#if origin?.workspaceId === workspaceId}
        <div class="web-origin"><WebContextLink {...origin} original /></div>
      {/if}
    {/await}
  {/key}
{/if}

<style>
  .web-origin {
    padding-inline: var(--piui-space-3);
    font-size: var(--piui-text-sm);
    overflow-wrap: anywhere;
  }
</style>
