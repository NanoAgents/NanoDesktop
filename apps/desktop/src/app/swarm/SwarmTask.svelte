<script lang="ts">
  import X from '@lucide/svelte/icons/x';
  import MessageSquare from '@lucide/svelte/icons/message-square';
  import MarkdownContent from '../../components/MarkdownContent.svelte';
  import { t } from '../../features/locale/language';
  import { swarmErrorText, swarmHost, type SwarmAttemptV2, type SwarmRunV2, type SwarmTaskDetailV2, type SwarmTaskV2 } from '../../host-api/swarmClient';
  import { Button, IconButton, Spinner } from '../../lib/ui';
  import { openLinkInHost } from '../chat/openChatLink';
  import HarnessMark from '../shell/HarnessMark.svelte';

  interface Props {
    run: SwarmRunV2;
    task: SwarmTaskV2;
    onOpenSession: (sessionId: string) => void;
    onClose: () => void;
  }
  let { run, task, onOpenSession, onClose }: Props = $props();

  const OUTCOME_LABEL: Record<SwarmAttemptV2['outcome'], string> = {
    running: 'Running',
    answer: 'Answer',
    limited: 'Limit reached',
    failed: 'Failed',
    stopped: 'Stopped',
  };

  let detail = $state.raw<SwarmTaskDetailV2>();
  let error = $state('');
  let close = $state<HTMLButtonElement | null>(null);
  let request = 0;

  const shown = $derived(detail?.task.id === task.id ? detail : undefined);

  $effect(() => {
    void run.revision;
    void load(run.id, task.id);
  });

  $effect(() => {
    void task.id;
    close?.focus();
  });

  async function load(runId: string, taskId: string): Promise<void> {
    const current = ++request;
    try {
      const result = await swarmHost.request({ type: 'task', runId, taskId });
      if (current !== request || result.type !== 'task') return;
      detail = result.detail;
      error = '';
    } catch (cause) {
      if (current === request) error = swarmErrorText(cause);
    }
  }
</script>

<aside class="panel" aria-labelledby="swarm-task-title">
  <header class="head">
    <h2 id="swarm-task-title">{task.title}</h2>
    <IconButton bind:ref={close} label={$t('Close')} size="sm" onclick={onClose}><X /></IconButton>
  </header>
  <div class="body">
    {#if error}<p class="error" role="alert">{$t(error)}</p>{/if}
    {#if shown}
      <section>
        <h3>{$t('Task')}</h3>
        <MarkdownContent source={shown.brief} compact={true} onOpenLink={openLinkInHost} />
      </section>
      {#each shown.attempts as attempt, index (attempt.id)}
        <section aria-label={$t('Attempt {0}', [index + 1])}>
          <div class="attempt">
            <HarnessMark kind={attempt.harness} decorative={false} />
            <h3>{attempt.modelName ?? $t('Default model')}</h3>
            <span class="muted">{$t(OUTCOME_LABEL[attempt.outcome])}</span>
          </div>
          {#if attempt.text}<MarkdownContent source={attempt.text} compact={true} onOpenLink={openLinkInHost} />{/if}
          {#if attempt.sessionId}
            <div>
              <Button size="sm" onclick={() => onOpenSession(attempt.sessionId)}>
                {#snippet leading()}<MessageSquare />{/snippet}
                {$t('Open chat')}
              </Button>
            </div>
          {/if}
        </section>
      {/each}
    {:else if !error}
      <Spinner size={16} />
    {/if}
  </div>
</aside>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    border-left: 1px solid var(--piui-border-subtle);
    background: var(--piui-bg-raised);
  }
  .head,
  .attempt {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
  }
  .head {
    justify-content: space-between;
    padding: var(--piui-space-3) var(--piui-space-4);
  }
  h2,
  h3,
  p {
    margin: 0;
    overflow-wrap: anywhere;
  }
  h2 {
    font-size: var(--piui-text-lg);
  }
  h3 {
    font-size: var(--piui-text-md);
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--piui-space-4);
    min-height: 0;
    padding: 0 var(--piui-space-4) var(--piui-space-4);
    overflow: auto;
  }
  section {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: var(--piui-space-2);
  }
  .muted {
    color: var(--piui-text-muted);
  }
  .error {
    color: var(--piui-danger-text);
  }
</style>
