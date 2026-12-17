<script lang="ts">
  import type { WorkLineV1 } from '../../../../../contracts/work-line-v1';

  let { line }: { line: WorkLineV1 } = $props();
</script>

<span data-nano-catalog="line" data-work-line={line.kind}>
  <strong><bdi>{line.title}</bdi></strong>
  {#if line.state || line.detail}
    <small>{#if line.state}{line.state}{/if}{#if line.state && line.detail} · {/if}{#if line.detail}<bdi>{line.detail}</bdi>{/if}</small>
  {/if}
  {#if line.previous}<small class="previous">{line.previous}</small>{/if}
</span>

<style>
  [data-nano-catalog="line"] {
    display: grid;
    min-width: 0;
    gap: var(--piui-space-1, .25rem);
    overflow-wrap: anywhere;
    text-align: start;
  }
  [data-nano-catalog="line"] small { font-size: var(--piui-text-sm, .875rem); color: var(--piui-text-secondary, inherit); }
  [data-nano-catalog="line"] .previous { color: inherit; }
</style>
