<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import { t } from '../../features/locale/language';
  import { swarmErrorText, swarmHost, swarmRun, swarmRuns, type SwarmRunSummaryV1, type SwarmRunV1 } from '../../host-api/swarmClient';
  import { Button, IconButton, Spinner } from '../../lib/ui';
  import { chatModeRequest } from '../shell/chatModeRequest';
  import type { WorkspaceStore } from '../workspaceStore.svelte';
  import SwarmRun from './SwarmRun.svelte';
  import { RUN_STATUS_LABEL, throttle } from './runView';

  interface Props {
    store: WorkspaceStore;
    runId: string | undefined;
  }
  let { store, runId }: Props = $props();

  let runs = $state.raw<SwarmRunSummaryV1[]>();
  let run = $state.raw<SwarmRunV1>();
  let error = $state('');
  let disposed = false;
  let listRequest = 0;

  const projects = $derived(new Map(store.catalog.workspaces.map((item) => [item.id, item.name])));
  const shown = $derived(run && run.id === runId ? run : undefined);

  async function loadRuns(): Promise<void> {
    const request = ++listRequest;
    try {
      const next = await swarmRuns(undefined);
      if (disposed || request !== listRequest) return;
      runs = next;
    } catch (cause) {
      if (!disposed && request === listRequest) error = swarmErrorText(cause);
    }
  }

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

  const refreshRuns = throttle(() => void loadRuns(), 1000);
  const refreshRun = throttle(() => void loadRun(), 250);

  $effect(() => {
    void runId;
    untrack(() => {
      error = '';
      refreshRun.cancel();
      void loadRun();
    });
  });

  onMount(() => {
    let unsubscribe: (() => void) | undefined;
    refreshRuns();
    swarmHost
      .onChanged((event) => {
        refreshRuns();
        if (event.runId === runId) refreshRun();
      })
      .then((stop) => {
        if (disposed) stop();
        else unsubscribe = stop;
      })
      .catch((cause: unknown) => (error = swarmErrorText(cause)));
    return () => {
      disposed = true;
      refreshRuns.cancel();
      refreshRun.cancel();
      unsubscribe?.();
    };
  });

  function open(id: string | undefined): void {
    store.navigate(id ? { name: 'swarm', runId: id } : { name: 'swarm' });
  }

  function deleted(): void {
    runs = runs?.filter((item) => item.id !== runId);
    open(undefined);
    refreshRuns();
  }
</script>

<div class="swarm">
  <div class="layout" class:layout--selected={!!runId}>
    <nav class="list" aria-label={$t('Runs')}>
      {#if !runs}
        {#if !error}<div class="center"><Spinner size={16} /></div>{/if}
      {:else if runs.length === 0}
        <div class="center"><Button variant="primary" onclick={() => { chatModeRequest.ask('swarm'); store.navigate({ name: 'home' }); }}>{$t('Start a swarm')}</Button></div>
      {:else}
        <ul>
          {#each runs as item (item.id)}
            <li>
              <button type="button" class="item" class:item--active={item.id === runId} aria-current={item.id === runId ? 'page' : undefined} onclick={() => open(item.id)}>
                <span class="item__title">{item.title}</span>
                <span class="item__meta">
                  <span class="item__project">{projects.get(item.workspaceId) ?? ''}</span>
                  <span>{$t(RUN_STATUS_LABEL[item.status])}</span>
                  <span class="item__count">{item.done}/{item.total}</span>
                </span>
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </nav>
    <div class="detail">
      {#if runId}
        <div class="back"><IconButton label={$t('Back')} size="sm" onclick={() => open(undefined)}><ArrowLeft /></IconButton></div>
      {/if}
      {#if error}
        <div class="error" role="alert">
          <span>{$t(error)}</span>
          <Button size="sm" onclick={() => { error = ''; void loadRuns(); void loadRun(); }}>{$t('Retry')}</Button>
        </div>
      {/if}
      {#if shown}
        {#key shown.id}
          <SwarmRun {store} run={shown} onRefresh={loadRun} onDeleted={deleted} />
        {/key}
      {:else if runId && !error}
        <div class="center"><Spinner size={16} /></div>
      {/if}
    </div>
  </div>
</div>

<style>
  .swarm {
    container-type: inline-size;
    flex: 1;
    min-width: 0;
    min-height: 0;
    height: 100%;
  }
  .layout {
    display: grid;
    grid-template-columns: 260px minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
    height: 100%;
  }
  .list {
    min-height: 0;
    overflow: auto;
    border-right: 1px solid var(--piui-border-subtle);
  }
  ul {
    margin: 0;
    padding: var(--piui-space-2);
    list-style: none;
  }
  .item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 100%;
    padding: var(--piui-space-2);
    border: 0;
    border-radius: var(--piui-radius-sm);
    background: none;
    color: var(--piui-text);
    text-align: left;
    content-visibility: auto;
    contain-intrinsic-size: auto 48px;
  }
  .item:hover {
    background: var(--piui-hover);
  }
  .item--active {
    background: var(--piui-selected);
  }
  .item:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: -2px;
  }
  .item__title,
  .item__project {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .item__meta {
    display: flex;
    gap: var(--piui-space-2);
    color: var(--piui-text-muted);
    font-size: var(--piui-text-xs);
  }
  .item__project {
    flex: 1;
    min-width: 0;
  }
  .item__count {
    font-variant-numeric: tabular-nums;
  }
  .detail {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }
  .back {
    display: none;
    padding: var(--piui-space-1) var(--piui-space-2) 0;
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
  @container (max-width: 700px) {
    .layout {
      grid-template-columns: minmax(0, 1fr);
    }
    .layout:not(.layout--selected) .detail:not(:has(.error)),
    .layout--selected .list {
      display: none;
    }
    .back {
      display: block;
    }
  }
</style>
