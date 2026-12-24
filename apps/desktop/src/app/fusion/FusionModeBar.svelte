<script lang="ts">
  import Swords from '@lucide/svelte/icons/swords';
  import Network from '@lucide/svelte/icons/network';
  import MessageSquare from '@lucide/svelte/icons/message-square';
  import { t } from '../../features/locale/language';
  import type { FusionPairV1 } from '../../host-api/fusionClient';
  import type { SwarmRecipeV1 } from '../../host-api/swarmClient';
  import type { HarnessKind } from '../../../../../contracts/workspace-v15';
  import { Segmented } from '../../lib/ui';
  import type { FusionHarnessOption } from './FusionRolePicker.svelte';
  import { isFusionLead } from './fusionPair';

  /**
   * "Chat | Fusion | Swarm" switch of the new-chat composer (ADR-043, ADR-104).
   * Each mode shows its picker above the composer; the composer's text box stays
   * the place for the first message, and its send button starts it.
   */
  type Mode = 'chat' | 'fusion' | 'swarm';
  interface Props {
    workspaceId: string;
    trusted: boolean;
    harnesses: readonly FusionHarnessOption[];
    disabled: boolean;
    mode?: Mode;
    pair?: FusionPairV1 | undefined;
    ready?: boolean;
    preferred?: HarnessKind | '';
    recipe?: SwarmRecipeV1 | undefined;
    items?: string;
    swarmReady?: boolean;
  }
  let {
    workspaceId, trusted, harnesses, disabled, mode = $bindable('chat'), pair = $bindable(undefined), ready = $bindable(false),
    preferred = '', recipe = $bindable(undefined), items = $bindable(''), swarmReady = $bindable(false),
  }: Props = $props();

  // Without a harness for a mode there is nothing to switch to.
  const canLead = $derived(harnesses.some((item) => item.available && isFusionLead(item.kind)));
  const canSwarm = $derived(harnesses.some((item) => item.available));
  const options = $derived([
    { value: 'chat' as const, label: $t('Chat'), icon: MessageSquare },
    ...(canLead || mode === 'fusion' ? [{ value: 'fusion' as const, label: $t('Fusion'), icon: Swords, disabled }] : []),
    ...(canSwarm || mode === 'swarm' ? [{ value: 'swarm' as const, label: $t('Swarm'), icon: Network, disabled }] : []),
  ]);
  // The pickers load on first use, outside the first-paint bundle.
  const loadPicker = () => import('./FusionPairPicker.svelte');
  const loadSwarm = () => import('../swarm/SwarmPicker.svelte');
</script>

{#if options.length > 1}
  <div class="bar">
    <Segmented value={mode} label={$t('Chat type')} size="sm" {options} onValueChange={(value: Mode) => (mode = value)} />
  </div>
  {#if mode === 'fusion'}
    {#await loadPicker() then { default: FusionPairPicker }}
      <FusionPairPicker {workspaceId} {trusted} {harnesses} {disabled} bind:pair bind:ready />
    {/await}
  {:else if mode === 'swarm'}
    {#await loadSwarm() then { default: SwarmPicker }}
      <SwarmPicker {workspaceId} {trusted} {harnesses} {preferred} {disabled} bind:recipe bind:items bind:ready={swarmReady} />
    {/await}
  {/if}
{/if}

<style>
  .bar {
    display: flex;
    margin-bottom: var(--piui-space-2);
  }
</style>
