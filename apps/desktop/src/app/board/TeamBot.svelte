<script lang="ts">
  import type { TeammateV1 } from '../../host-api/teammatesClient';
  import { portrait, type BotLook } from '../swarm/bots';
  import { solidColor } from './botColor';

  interface Props {
    teammate: Pick<TeammateV1, 'color'>;
    shape: string | undefined;
    role?: BotLook['role'];
    size: number;
    label?: string | undefined;
    /** At work: it hops. */
    hop?: boolean;
  }
  let { teammate, shape, role = 'work', size, label = undefined, hop = false }: Props = $props();
</script>

<img class:hop src={portrait({ shape: shape ?? 'circle', role, color: solidColor(teammate.color), face: 'open' })} width={size} height={size} alt={label ?? ''} draggable="false" />

<style>
  img {
    display: block;
    flex: none;
  }
  .hop {
    transform-origin: 50% 90%;
    animation: bot-hop 0.9s ease-in-out infinite;
  }
  @keyframes bot-hop {
    0%, 100% { transform: scale(1.05, 0.94); }
    45% { transform: translateY(-12%); }
  }
</style>
