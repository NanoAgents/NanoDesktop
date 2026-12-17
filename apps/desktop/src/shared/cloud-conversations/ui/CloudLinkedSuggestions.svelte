<script lang="ts">
  import { untrack } from 'svelte';
  // Linked conversations and the agent's suggestions of one conversation. A suggestion
  // runs only after the user accepts it; the owner passes its model.
  import type { NanoCloudLinkedDecisionV1 } from '../../../../../../contracts/nano-cloud-rich-v1';
  import { useTranslation } from '../../../features/locale/context';
  import { decisionsFor, isProposal, type LinkedModel, type LinkedView } from '../linked';

  let { model, sessionId, onOpen }: {
    model: LinkedModel;
    sessionId: string;
    onOpen: (sessionId: string) => void;
  } = $props();
  const t = useTranslation();
  const labels: Record<NanoCloudLinkedDecisionV1, string> = { accept: 'Start', dismiss: 'Dismiss', stop: 'Stop' };
  let view = $state<LinkedView>(untrack(() => model.get()));
  $effect(() => model.subscribe((next) => { view = next; }));
  const items = $derived(view.items.filter((item) => item.parentSessionId === sessionId));
</script>

{#if items.length > 0}
  <section class="linked" aria-label={$t('Linked conversations')}>
    <ul>
      {#each items as item (item.id)}
        <li>
          <div class="text">
            {#if item.sessionId !== '' && !isProposal(item)}
              <button type="button" class="open" onclick={() => onOpen(item.sessionId)}>{item.title}</button>
            {:else}<strong>{item.title}</strong>{/if}
            {#if isProposal(item) && item.prompt !== null}<span>{item.prompt}</span>{/if}
            {#if view.unconfirmed.has(item.id)}<span role="status">{$t('It is not known whether your decision arrived. It was not sent again.')}</span>{/if}
            {#if view.refused.has(item.id)}<span role="status" class="danger">{$t('The decision was not taken.')}</span>{/if}
          </div>
          {#each decisionsFor(item) as decision (decision)}
            <button type="button" disabled={view.deciding.has(item.id)} onclick={() => void model.decide(item.id, decision)}>{$t(labels[decision])}</button>
          {/each}
        </li>
      {/each}
    </ul>
  </section>
{/if}

<style>
  .linked ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--piui-space-2); }
  li { display: flex; flex-wrap: wrap; align-items: center; gap: var(--piui-space-2); padding: var(--piui-space-2); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-md); }
  .text { flex: 1 1 auto; min-width: 0; display: grid; gap: var(--piui-space-1); }
  span { color: var(--piui-text-muted); font-size: var(--piui-text-sm); white-space: pre-wrap; overflow-wrap: anywhere; }
  .danger { color: var(--piui-danger); }
  button { padding: var(--piui-space-1) var(--piui-space-2); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-md); background: var(--piui-surface-1); color: inherit; cursor: pointer; }
  button.open { border: none; padding: 0; background: none; text-align: left; font-weight: var(--piui-weight-semibold); text-decoration: underline; }
  button:disabled { color: var(--piui-text-disabled); cursor: default; }
</style>
