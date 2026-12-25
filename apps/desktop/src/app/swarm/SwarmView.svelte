<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { t } from '../../features/locale/language';
  import { swarmErrorText, swarmHost, swarmRun, type SwarmRunV2 } from '../../host-api/swarmClient';
  import { Button, Spinner, StatusDot } from '../../lib/ui';
  import { chatModeRequest } from '../shell/chatModeRequest';
  import type { WorkspaceStore } from '../workspaceStore.svelte';
  import { swarmRunList } from './runList.svelte';
  import SwarmRun from './SwarmRun.svelte';
  import { RUN_DOT, RUN_STATUS_LABEL, throttle } from './runView';

  interface Props {
    store: WorkspaceStore;
    runId: string | undefined;
  }
  let { store, runId }: Props = $props();

  let run = $state.raw<SwarmRunV2>();
  let error = $state('');
  let disposed = false;

  const projects = $derived(new Map(store.catalog.workspaces.map((item) => [item.id, item.name])));
  const shown = $derived(run && run.id === runId ? run : undefined);
  const runs = $derived(swarmRunList.runs);

  async function loadRun(): Promise<void> {
    const id = runId;
    if (!id) return;
    try {
      const next = await swarmRun(id);
      if (disposed || id !== runId) return;
      if (!run || run.id !== next.id || next.revision >= run.revision) run = next;
      error = '';
    } catch (cause) {
      if (!disposed && id === runId) error = swarmErrorText(cause);
    }
  }
  const refresh = throttle(() => void loadRun(), 250);

  $effect(() => {
    void runId;
    untrack(() => {
      error = '';
      refresh.cancel();
      void loadRun();
    });
  });
  $effect(() => swarmRunList.use());

  onMount(() => {
    let unsubscribe: (() => void) | undefined;
    swarmHost
      .onChanged((event) => {
        if (event.runId === runId) refresh();
      })
      .then((stop) => {
        if (disposed) stop();
        else unsubscribe = stop;
      })
      .catch((cause: unknown) => (error = swarmErrorText(cause)));
    return () => {
      disposed = true;
      refresh.cancel();
      unsubscribe?.();
    };
  });

  function deleted(): void {
    if (runId) swarmRunList.forget(runId);
    store.navigate({ name: 'swarm' });
    void swarmRunList.load();
  }
</script>

<div class="swarm">
  {#if error || (!runId && swarmRunList.error)}
    <div class="error" role="alert">
      <span>{$t(error || swarmRunList.error)}</span>
      <Button size="sm" onclick={() => { error = ''; void swarmRunList.load(); void loadRun(); }}>{$t('Retry')}</Button>
    </div>
  {/if}
  {#if shown}
    {#key shown.id}
      <SwarmRun {store} run={shown} onRefresh={loadRun} onDeleted={deleted} />
    {/key}
  {:else if runId}
    {#if !error}<div class="center"><Spinner size={16} /></div>{/if}
  {:else}
    <div class="all">
      <div class="column">
        <h1>{$t('Swarms')}</h1>
        {#if !runs}
          {#if !swarmRunList.error}<div class="center"><Spinner size={16} /></div>{/if}
        {:else if runs.length === 0}
          <div class="center"><Button variant="primary" onclick={() => { chatModeRequest.ask('swarm'); store.navigate({ name: 'home' }); }}>{$t('Start a swarm')}</Button></div>
        {:else}
          <ul>
            {#each runs as item (item.id)}
              <li>
                <button type="button" onclick={() => store.navigate({ name: 'swarm', runId: item.id })}>
                  <StatusDot status={RUN_DOT[item.status]} label={$t(RUN_STATUS_LABEL[item.status])} />
                  <span class="title">{item.title}</span>
                  <span class="muted">{projects.get(item.workspaceId) ?? ''}</span>
                  <span class="muted count">{item.done}/{item.total}</span>
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    </div>
  {/if}
</div>

<style>
  .swarm {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    height: 100%;
  }
  .all {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
  }
  .column {
    width: min(720px, 100%);
    margin: 0 auto;
    padding: var(--piui-space-6) var(--piui-space-4);
  }
  h1 {
    margin: 0 0 var(--piui-space-4);
    padding: 0 var(--piui-space-3);
    font-size: var(--piui-text-xl);
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    content-visibility: auto;
    contain-intrinsic-size: auto 38px;
  }
  button {
    font: inherit;
  }
  li button {
    display: flex;
    align-items: center;
    gap: var(--piui-space-3);
    width: 100%;
    min-height: 38px;
    padding: 0 var(--piui-space-3);
    border: 0;
    border-radius: var(--piui-radius-sm);
    background: none;
    color: var(--piui-text);
    text-align: left;
  }
  li button:hover {
    background: var(--piui-hover);
  }
  li button:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: -2px;
  }
  .title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .muted {
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
    white-space: nowrap;
  }
  .count {
    min-width: 48px;
    font-variant-numeric: tabular-nums;
    text-align: right;
  }
  .center {
    display: flex;
    justify-content: center;
    padding: var(--piui-space-6);
  }
  .error {
    display: flex;
    align-items: center;
    gap: var(--piui-space-3);
    padding: var(--piui-space-2) var(--piui-space-4);
    color: var(--piui-danger-text);
  }
</style>
