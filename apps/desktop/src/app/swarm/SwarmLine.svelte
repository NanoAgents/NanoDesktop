<script lang="ts">
  import type { Snippet } from 'svelte';

  /** One setting of a swarm: its name beside its control, above it in a narrow place. */
  interface Props {
    /** Already translated. */
    label: string;
    /** Gets the id of the name, for controls that need one of their own. */
    children: Snippet<[string]>;
  }
  let { label, children }: Props = $props();
  const id = $props.id();
</script>

<div class="line" role="group" aria-labelledby={id}>
  <div class="grid">
    <span class="label" {id}>{label}</span>
    <div class="content">{@render children(id)}</div>
  </div>
</div>

<style>
  .line {
    min-width: 0;
    container-type: inline-size;
  }
  .grid {
    display: grid;
    grid-template-columns: 150px minmax(0, 1fr);
    gap: 4px var(--piui-space-3);
  }
  .label {
    align-self: start;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
    line-height: var(--piui-control-sm);
  }
  .content {
    display: grid;
    gap: var(--piui-space-2);
    justify-items: start;
    min-width: 0;
  }
  @container (max-width: 460px) {
    .grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
