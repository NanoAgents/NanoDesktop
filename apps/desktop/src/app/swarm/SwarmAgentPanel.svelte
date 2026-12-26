<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import MessageSquare from '@lucide/svelte/icons/message-square';
  import X from '@lucide/svelte/icons/x';
  import { t } from '../../features/locale/language';
  import type { SwarmAgentV2, SwarmRunV2 } from '../../host-api/swarmClient';
  import { IconButton, Spinner } from '../../lib/ui';
  import { openLinkInHost } from '../chat/openChatLink';
  import Transcript from '../chat/transcript/Transcript.svelte';
  import HarnessMark from '../shell/HarnessMark.svelte';
  import type { WorkspaceStore } from '../workspaceStore.svelte';
  import { agentModel, speakerName } from './agentText';
  import { readableBlocks } from './swarmAnswer';
  import type { FigureMood } from './stage';
  import SwarmFigure from './SwarmFigure.svelte';

  interface Props {
    store: WorkspaceStore;
    run: SwarmRunV2;
    /** The place, not one attempt: the panel stays with the agent through its tasks. */
    agent: SwarmAgentV2;
    mood: FigureMood;
    shape: string;
    onTask: (id: string, element: HTMLElement) => void;
    onClose: () => void;
  }
  let { store, run, agent, mood, shape, onTask, onClose }: Props = $props();

  let title = $state<HTMLHeadingElement | null>(null);
  let failed = $state('');

  const name = $derived(speakerName(agent, $t));
  const task = $derived(run.tasks.find((item) => item.id === agent.taskId));
  const snapshot = $derived(store.snapshots[agent.sessionId]);
  // The first message is the task as the agent got it; its title is above.
  const blocks = $derived(snapshot ? readableBlocks(snapshot.blocks.slice(snapshot.blocks[0]?.kind === 'user' ? 1 : 0), $t) : []);

  // Reading a chat makes the host stream it here from now on.
  $effect(() => {
    const id = agent.sessionId;
    failed = '';
    // The store reads its snapshots first: following them here would ask again after every answer.
    void untrack(() => store.reconcileSession(id)).then(() => {
      if (id === agent.sessionId && !store.snapshots[id]) failed = id;
    });
  });
  onMount(() => title?.focus());
</script>

<aside class="panel" aria-labelledby="swarm-agent-title">
  <header>
    <SwarmFigure role={agent.role} harness={agent.harness} {shape} size={38} {mood} />
    <div class="who">
      <h2 id="swarm-agent-title" bind:this={title} tabindex="-1">{name}</h2>
      <span class="model"><HarnessMark kind={agent.harness} size={14} decorative={false} /><span class="muted ellipsis">{agentModel(agent)}</span></span>
    </div>
    <IconButton label={$t('Open chat')} size="sm" onclick={() => void store.openSwarmSession(agent.sessionId)}><MessageSquare /></IconButton>
    <IconButton label={$t('Close')} size="sm" onclick={onClose}><X /></IconButton>
  </header>
  {#if task}<button type="button" class="task" onclick={(event) => onTask(task.id, event.currentTarget)}>{task.title}</button>{/if}
  <div class="chat">
    {#if snapshot}
      <Transcript
        {blocks}
        loading={false}
        sessionKey={`swarm:${agent.sessionId}`}
        historySessionId={agent.sessionId}
        agentLabel={name}
        answerHarness={agent.harness}
        running={agent.busy}
        interactive={false}
        onOpenLink={openLinkInHost}
      />
    {:else if failed}
      <p class="muted">{$t('This chat is gone.')}</p>
    {:else}
      <div class="center"><Spinner size={16} /></div>
    {/if}
  </div>
</aside>

<style>
  .panel {
    --piui-chat-inline-padding: var(--piui-space-4);
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    border-left: 1px solid var(--piui-border-subtle);
    background: var(--piui-bg-raised);
  }
  header {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    padding: var(--piui-space-3) var(--piui-space-3) var(--piui-space-3) var(--piui-space-4);
  }
  .who {
    display: grid;
    flex: 1;
    min-width: 0;
    padding-left: 4px;
    line-height: 1.3;
  }
  h2:focus {
    outline: none;
  }
  .model {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }
  h2,
  p {
    margin: 0;
  }
  h2 {
    font-size: var(--piui-text-md);
  }
  .muted {
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  .ellipsis {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .task {
    flex: none;
    margin: 0 var(--piui-space-4);
    padding: var(--piui-space-2) var(--piui-space-3);
    border: 0;
    border-radius: var(--piui-radius-md);
    background: var(--piui-surface-1);
    color: var(--piui-text);
    font: inherit;
    font-size: var(--piui-text-sm);
    text-align: left;
    overflow-wrap: anywhere;
  }
  .task:hover {
    background: var(--piui-hover);
  }
  .task:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: 2px;
  }
  .chat {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }
  .chat > p,
  .center {
    padding: var(--piui-space-4);
  }
  .center {
    display: flex;
    justify-content: center;
  }
</style>
