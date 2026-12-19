<script lang="ts">
  import type { InterfaceMode } from './interfaceMode.svelte';

  /** A small drawing of the window in each mode, in the colors of the current theme. */
  let { mode }: { mode: InterfaceMode } = $props();
  const full = $derived(mode === 'full');
</script>

<svg viewBox="0 0 240 150" aria-hidden="true">
  <rect class="window" width="240" height="150" />
  <rect class="side" width="72" height="150" />
  <path class="line" d="M20 0V150M72 0V150" />

  <!-- Rail -->
  <rect class="selected" x="4" y="7" width="12" height="12" rx="3" />
  {#each [10, 26, 42] as y (y)}<rect class="mark" x="7" y={y} width="6" height="6" rx="2" />{/each}
  {#if full}
    {#each [58, 74, 90] as y (y)}<rect class="extra" x="7" y={y} width="6" height="6" rx="2" />{/each}
  {/if}

  <!-- Chats -->
  <rect class="mark" x="27" y="10" width="26" height="4" rx="2" />
  {#each [22, 34, 46] as y, index (y)}<rect class="faint" x="33" y={y} width={[32, 24, 29][index]} height="4" rx="2" />{/each}

  {#if full}
    <!-- Agents joined into a pipeline -->
    <path class="link" d="M110 46H130C138 46 136 30 144 30H158M130 46H158M130 46C138 46 136 62 144 62H158" />
    <rect class="extra" x="88" y="38" width="24" height="16" rx="4" />
    {#each [23, 39, 55] as y (y)}<rect class="extra" x="158" y={y} width="24" height="14" rx="4" />{/each}
    <path class="link" d="M182 30C194 30 190 46 202 46M182 46H202M182 62C194 62 190 46 202 46" />
    <rect class="extra" x="202" y="38" width="24" height="16" rx="4" />
  {:else}
    <!-- A conversation -->
    <rect class="selected" x="156" y="18" width="68" height="16" rx="6" />
    <rect class="mark" x="164" y="24" width="50" height="4" rx="2" />
    {#each [46, 56, 66] as y, index (y)}<rect class="faint" x="88" y={y} width={[104, 88, 60][index]} height="4" rx="2" />{/each}
  {/if}

  <!-- Message field -->
  <rect class="field" x="88" y="94" width="136" height="42" rx="8" />
  <rect class="faint" x="97" y="103" width="46" height="4" rx="2" />
  {#each full ? [97, 121, 145, 169] : [97, 121] as x, index (x)}
    <rect class={index > 1 ? 'extra' : 'mark'} x={x} y="121" width="19" height="7" rx="3.5" />
  {/each}
  <circle class="send" cx="212" cy="124" r="6" />
</svg>

<style>
  svg {
    display: block;
    width: 100%;
    height: auto;
  }
  .window {
    fill: var(--piui-bg);
  }
  .side {
    fill: var(--piui-bg-raised);
  }
  .field {
    fill: var(--piui-surface-1);
    stroke: var(--piui-border-subtle);
  }
  .line {
    stroke: var(--piui-border-subtle);
  }
  .selected {
    fill: var(--piui-selected);
  }
  .mark {
    fill: var(--piui-text-muted);
  }
  .faint {
    fill: var(--piui-text-muted);
    opacity: 0.45;
  }
  .extra,
  .send {
    fill: var(--piui-action);
  }
  .link {
    fill: none;
    stroke: var(--piui-action);
    stroke-width: 1.5;
    opacity: 0.6;
  }
</style>
