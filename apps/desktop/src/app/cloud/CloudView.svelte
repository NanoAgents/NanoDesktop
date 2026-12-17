<script lang="ts">
  import Cloud from '@lucide/svelte/icons/cloud';
  import { t } from '../../features/locale/language';
  import { Skeleton } from '../../lib/ui';
  import { NEW_CONVERSATION } from './cloudDrafts';
  import type { CloudConversations } from './cloudConversations.svelte';
  import CloudComposer from './CloudComposer.svelte';
  import CloudConversation from './CloudConversation.svelte';
  import CloudNotice from './CloudNotice.svelte';
  import WorkStatus from '../../shared/work/WorkStatus.svelte';
  import { cloudWorkStatus } from './cloudWorkStatus';

  interface Props {
    /** Undefined while the cloud owner or a fresh context is read. */
    cloud: CloudConversations | undefined;
    /** The selected Nano workspace's name, shown with the location (never part of an identity). */
    workspaceName: string | undefined;
  }
  let { cloud, workspaceName }: Props = $props();

  const route = $derived(cloud?.route);
  const status = $derived(cloud?.status(NEW_CONVERSATION));
  const pending = $derived(cloud?.pendingMessage(NEW_CONVERSATION));
</script>

{#if cloud === undefined || !cloud.bound || route === undefined}
  <div class="cloud-loading" role="status" aria-label={$t('Reading Nano Cloud…')}>
    <Skeleton lines={5} />
  </div>
{:else if route.name === 'conversation'}
  {#key route.sessionId}
    <CloudConversation {cloud} sessionId={route.sessionId} onNew={() => cloud.open({ name: 'home' })} />
  {/key}
{:else}
  <section class="cloud-home" aria-labelledby="cloud-home-title">
    <div class="cloud-home__intro">
      <span class="cloud-home__mark" aria-hidden="true"><Cloud size={22} /></span>
      <h1 id="cloud-home-title">{$t('New conversation')}</h1>
      <WorkStatus status={cloudWorkStatus(status)} />
      {#if workspaceName}
        <p>{$t('Saved in Nano Cloud, workspace {0}.', [workspaceName])}</p>
      {:else}
        <p>{$t('Saved in Nano Cloud.')}</p>
      {/if}
    </div>
    {#if pending !== undefined}
      <!-- The server has not named the new conversation yet; it opens as soon as it does. -->
      <div class="cloud-home__pending" role="status">
        <p class="cloud-home__message">{pending}</p>
        <p>{$t('Starting the conversation…')}</p>
      </div>
    {/if}
    <CloudNotice {cloud} conversation={NEW_CONVERSATION} />
    <CloudComposer
      {cloud}
      conversation={NEW_CONVERSATION}
      placeholder={$t('Ask Nano anything…')}
      sending={status?.phase === 'sending'}
      running={status?.phase === 'streaming'}
      canStop={status?.mayRun === true}
      stopping={status?.stopping === true}
      onStop={cloud.stopAction(NEW_CONVERSATION)}
    />
  </section>
{/if}

<style>
  .cloud-loading {
    width: min(760px, calc(100% - 48px));
    margin: var(--piui-space-12) auto;
  }
  .cloud-home {
    display: flex;
    flex-direction: column;
    justify-content: center;
    height: 100%;
    min-height: 0;
    overflow-y: auto;
  }
  .cloud-home__intro {
    display: grid;
    justify-items: center;
    gap: var(--piui-space-2);
    margin-bottom: var(--piui-space-6);
    padding: 0 var(--piui-space-4);
    text-align: center;
  }
  .cloud-home__mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 40px;
    border-radius: var(--piui-radius-full);
    background: var(--piui-surface-2);
    color: var(--piui-text-muted);
  }
  .cloud-home__intro h1 {
    margin: 0;
    font-size: var(--piui-text-2xl);
    font-weight: var(--piui-weight-semibold);
  }
  .cloud-home__intro p {
    margin: 0;
    color: var(--piui-text-muted);
  }
  .cloud-home__pending {
    width: min(760px, calc(100% - 32px));
    margin: 0 auto var(--piui-space-3);
    color: var(--piui-text-muted);
  }
  .cloud-home__pending p {
    margin: 0 0 var(--piui-space-1);
  }
  .cloud-home__message {
    color: var(--piui-text);
    white-space: pre-wrap;
  }
</style>
