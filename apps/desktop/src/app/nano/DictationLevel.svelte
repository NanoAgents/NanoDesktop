<script lang="ts">
  import { t } from '../../features/locale/language';
  import { DICTATION_SILENCE_COPY } from './dictation';

  interface Props {
    /** The latest levels of the recorded stream, 0..1, the newest last. Nothing is drawn without them. */
    levels: readonly number[];
    /** The stream has been silent for a few seconds. */
    silent: boolean;
  }
  let { levels, silent }: Props = $props();
</script>

{#if levels.length > 0}
  <span class="level" data-dictation-level>
    <span class="level__hint" role="status">{#if silent}{$t(DICTATION_SILENCE_COPY)}{/if}</span>
    <span class="level__bars" aria-hidden="true">
      {#each levels as level, index (index)}
        <span class="level__bar" style:--level={level} data-live={level > 0 ? '' : undefined}></span>
      {/each}
    </span>
  </span>
{/if}

<style>
  .level {
    display: inline-flex;
    align-items: center;
    gap: var(--piui-space-2);
    min-width: 0;
    color: var(--piui-decoration-primary);
  }
  .level__hint {
    min-width: 0;
    overflow: hidden;
    color: var(--piui-warning-text);
    font-size: var(--piui-text-xs);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .level__hint:empty {
    display: none;
  }
  .level__bars {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 2px;
    height: 20px;
  }
  .level__bar {
    width: 2px;
    height: 100%;
    border-radius: 1px;
    background: currentColor;
    opacity: 0.45;
    /* Still bars keep a sliver of height; the voice raises them. */
    transform: scaleY(calc(0.1 + 0.9 * var(--level, 0)));
    transition: transform var(--piui-duration-fast) linear;
  }
  .level__bar[data-live] {
    opacity: 1;
  }
</style>
