<script lang="ts">
  import User from '@lucide/svelte/icons/user';
  import type { SwarmSpeakerV2 } from '../../../../../contracts/swarm-v2';
  import { harnessMeta } from '../harnessMeta';
  import { portrait } from './bots';
  import type { FigureMood } from './stage';

  interface Props {
    role: SwarmSpeakerV2['role'];
    /** Gives the colour; without one the bot is grey. */
    harness?: string | undefined;
    /** Of the model (castOf). */
    shape?: string | undefined;
    size: number;
    mood?: FigureMood;
  }
  let { role, harness = undefined, shape = 'egg', size, mood = 'busy' }: Props = $props();
</script>

{#if role === 'person'}
  <span class="person" style:width="{size}px" style:height="{size}px" aria-hidden="true"><User size={size * 0.56} /></span>
{:else}
  <img src={portrait({ shape, role, color: harness ? harnessMeta(harness).hue : '#8b938f', face: mood === 'happy' ? 'happy' : mood === 'asleep' ? 'shut' : 'open' })} width={size} height={size} alt="" draggable="false" />
{/if}

<style>
  img {
    display: block;
    flex: none;
  }
  .person {
    display: grid;
    flex: none;
    place-items: center;
    border-radius: 50%;
    background: var(--piui-surface-3);
    color: var(--piui-text);
  }
</style>
