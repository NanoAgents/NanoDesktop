<script lang="ts">
  import Cloud from '@lucide/svelte/icons/cloud';
  import { t } from '../../features/locale/language';
  import { Button, Dialog, EmptyState, Skeleton } from '../../lib/ui';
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
  const graphs = $derived(cloud?.graphs);
  const leave = $derived(cloud?.leave);
  const assistants = $derived(cloud?.shortcuts?.available('new') === true);
  const leaveBusy = $derived(graphs?.editor.busy === true);
  // The editor and its canvas load only when the pipelines are opened.
  const loadGraphs = () => import('./CloudGraphs.svelte');
</script>

{#if cloud === undefined || !cloud.bound || route === undefined}
  <div class="cloud-loading" role="status" aria-label={$t('Reading Nano Cloud…')}>
    <Skeleton lines={5} />
  </div>
{:else if route.name === 'graphs' && graphs !== undefined}
  {#key graphs}
    {#await loadGraphs()}
      <div class="cloud-loading" role="status" aria-label={$t('Loading cloud pipelines…')}><Skeleton lines={5} /></div>
    {:then view}
      <view.default {cloud} {graphs} {workspaceName} />
    {:catch}
      <EmptyState title={$t('This view could not be loaded')}>
        {#snippet actions()}
          <Button size="sm" onclick={() => cloud.open({ name: 'home' })}>{$t('Conversations')}</Button>
        {/snippet}
      </EmptyState>
    {/await}
  {/key}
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
      {#if assistants}
        <!-- Only where creating an assistant is actually offered; the entry itself stays in the sidebar. -->
        <p class="cloud-home__about">{$t('A new conversation talks to the selected assistant. For a different role and access, create an assistant; your conversations are not published.')}</p>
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

{#if cloud !== undefined && leave !== undefined}
  <!-- Leaving unsaved pipeline changes always waits for an explicit choice. -->
  <Dialog open title={$t('Save your pipeline changes before leaving?')} size="sm" dismissible={false}
    onOpenChange={(next) => { if (!next) void cloud.resolveLeave('keep'); }}>
    <p class="cloud-leave">{$t('The changes are saved to Nano Cloud as a new version. Nothing is started.')}</p>
    {#snippet footer()}
      <Button onclick={() => void cloud.resolveLeave('keep')} disabled={leaveBusy}>{$t('Keep editing')}</Button>
      <Button onclick={() => void cloud.resolveLeave('discard')} disabled={leaveBusy}>{$t('Discard changes')}</Button>
      <Button variant="primary" loading={leaveBusy} onclick={() => void cloud.resolveLeave('save')}>{$t('Save and continue')}</Button>
    {/snippet}
  </Dialog>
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
  .cloud-home__intro .cloud-home__about {
    max-width: 520px;
    font-size: var(--piui-text-sm);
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
  .cloud-leave {
    margin: 0;
  }
</style>
