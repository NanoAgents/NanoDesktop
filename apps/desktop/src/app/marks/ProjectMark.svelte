<script lang="ts">
  import Folder from '@lucide/svelte/icons/folder';
  import Mark from './Mark.svelte';
  import { marks } from './marks.svelte';

  interface Props {
    workspaceId: string;
    size?: number;
  }
  let { workspaceId, size = 18 }: Props = $props();
  const mark = $derived(marks.project(workspaceId));
</script>

{#if mark}
  <Mark {mark} {size} />
{:else}
  <span class="project-mark" data-mark="none" style="width: {size}px; height: {size}px" aria-hidden="true"><Folder size={Math.round(size * 0.8)} /></span>
{/if}

<style>
  .project-mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    color: var(--piui-text-muted);
  }
</style>
