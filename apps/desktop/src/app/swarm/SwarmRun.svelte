<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import Minus from '@lucide/svelte/icons/minus';
  import Plus from '@lucide/svelte/icons/plus';
  import Pause from '@lucide/svelte/icons/pause';
  import Play from '@lucide/svelte/icons/play';
  import Square from '@lucide/svelte/icons/square';
  import Ellipsis from '@lucide/svelte/icons/ellipsis';
  import Network from '@lucide/svelte/icons/network';
  import Trash from '@lucide/svelte/icons/trash';
  import { t } from '../../features/locale/language';
  import { MAX_SWARM_CONCURRENT, swarmErrorText, swarmHost, type SwarmActivityV2, type SwarmCommandV2, type SwarmRunV2 } from '../../host-api/swarmClient';
  import { Button, Dialog, IconButton, Menu, Segmented, StatusDot, type MenuEntry } from '../../lib/ui';
  import type { WorkspaceStore } from '../workspaceStore.svelte';
  import { SwarmFeedStore } from './feed.svelte';
  import { castOf } from './bots';
  import { figureId, stageOf } from './stage';
  import SwarmAgentPanel from './SwarmAgentPanel.svelte';
  import SwarmFeed from './SwarmFeed.svelte';
  import SwarmModels from './SwarmModels.svelte';
  import SwarmSay from './SwarmSay.svelte';
  import SwarmStage from './SwarmStage.svelte';
  import SwarmTask from './SwarmTask.svelte';
  import SwarmTasks from './SwarmTasks.svelte';
  import { RUN_DOT, RUN_STATUS_LABEL, canApply, canPause, canResume, canRetry, canStop } from './runView';

  interface Props {
    store: WorkspaceStore;
    /** One run for the life of the component. */
    run: SwarmRunV2;
    onRefresh: () => Promise<void>;
    onDeleted: () => void;
  }
  let { store, run, onRefresh, onDeleted }: Props = $props();

  type Tab = 'feed' | 'tasks' | 'models';
  type Selection = { kind: 'agent' | 'task'; id: string };
  const PAUSE_LABEL = { restart: 'Paused after a restart', 'no-rows': 'No model can work', launches: 'Launch limit reached', branch: 'Switch Git to another branch' } as const;

  let busy = $state(false);
  let error = $state('');
  let stopOpen = $state(false);
  let deleteOpen = $state(false);
  let tab = $state<Tab>('feed');
  let selection = $state.raw<Selection>();
  let pointedId = $state<string>();
  let opener: HTMLElement | undefined;
  let now = $state(Date.now());
  let activity = $state.raw<Record<string, SwarmActivityV2>>({});

  const feed = new SwarmFeedStore(untrack(() => run.id));

  const locked = $derived(busy || store.safeMode);
  const finished = $derived(!canStop(run) && !canResume(run));
  const pauseText = $derived(run.pauseReason && run.pauseReason !== 'person' && run.status === 'paused' ? PAUSE_LABEL[run.pauseReason] : undefined);
  const model = $derived(stageOf(run, now));
  const cast = $derived(castOf(run.recipe));
  const agent = $derived(selection?.kind === 'agent' ? run.agents.find((item) => figureId(item.role, item.number) === selection?.id) : undefined);
  const task = $derived(selection?.kind === 'task' ? run.tasks.find((item) => item.id === selection?.id) : undefined);
  const panel = $derived(!!agent || !!task);
  const agentMood = $derived([...(model.lead ? [model.lead] : []), ...model.work, ...model.check].find((figure) => figure.id === selection?.id)?.mood ?? 'idle');
  const tabs = $derived([
    { value: 'feed' as const, label: $t('Feed') },
    { value: 'tasks' as const, label: run.tasks.length ? $t('Tasks: {0}', [run.tasks.length]) : $t('Tasks') },
    { value: 'models' as const, label: $t('Models') },
  ]);
  const menu = $derived<MenuEntry[]>([
    { label: $t('Swarms'), icon: Network, onSelect: () => store.navigate({ name: 'swarm' }) },
    { type: 'separator' },
    { label: $t('Delete'), icon: Trash, danger: true, disabled: locked, onSelect: () => (deleteOpen = true) },
  ]);

  $effect(() => {
    void feed.sync(run.lastSeq);
  });

  // Events lead the run they belong to, so they win over what it carries.
  $effect(() => {
    const { agents } = run;
    untrack(() => {
      const next = { ...activity };
      for (const item of agents) {
        if (!item.busy) delete next[item.attemptId];
        else if (item.activity && !next[item.attemptId]) next[item.attemptId] = item.activity;
      }
      activity = next;
    });
  });

  onMount(() => {
    let stop: (() => void) | undefined;
    let gone = false;
    const timer = setInterval(() => (now = Date.now()), 15_000);
    swarmHost
      .onActivity((event) => {
        if (event.runId !== run.id) return;
        activity = { ...activity, ...Object.fromEntries(event.items.map((item) => [item.attemptId, item.activity])) };
      })
      .then((unlisten) => {
        if (gone) unlisten();
        else stop = unlisten;
      })
      // The screen works without it: the run itself still says who works on what.
      .catch(() => undefined);
    return () => {
      gone = true;
      clearInterval(timer);
      feed.dispose();
      stop?.();
    };
  });

  async function send(command: SwarmCommandV2): Promise<boolean> {
    if (busy) return false;
    busy = true;
    error = '';
    try {
      await swarmHost.request(command);
      return true;
    } catch (cause) {
      error = swarmErrorText(cause);
      return false;
    } finally {
      busy = false;
      if (command.type !== 'deleteRun') void onRefresh();
    }
  }

  function setConcurrent(value: number): void {
    const concurrent = Math.min(MAX_SWARM_CONCURRENT, Math.max(1, value));
    if (concurrent !== run.recipe.concurrent) void send({ type: 'setConcurrent', runId: run.id, concurrent });
  }

  async function remove(): Promise<void> {
    const removed = await send({ type: 'deleteRun', runId: run.id });
    deleteOpen = false;
    if (removed) onDeleted();
  }

  function select(kind: Selection['kind'], id: string, element: HTMLElement): void {
    if (selection?.kind === kind && selection.id === id) return void closePanel();
    // From one panel to the other: closing returns to where the first was opened.
    if (!element.closest('aside')) opener = element;
    selection = { kind, id };
  }

  async function closePanel(): Promise<void> {
    selection = undefined;
    await tick();
    if (opener?.isConnected) opener.focus();
  }

  function keydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || event.defaultPrevented || !panel || stopOpen || deleteOpen) return;
    event.preventDefault();
    void closePanel();
  }
</script>

<svelte:window onkeydown={keydown} />

<div class="run">
  <div class="layout" class:layout--panel={panel}>
    <div class="main">
      <header>
        <h1 title={run.title}>{run.title}</h1>
        <span class="state" role="status"><StatusDot status={RUN_DOT[run.status]} />{$t(pauseText ?? RUN_STATUS_LABEL[run.status])}</span>
        <div class="controls">
          {#if !finished}
            <div class="stepper" role="group" aria-label={$t('At once')}>
              <span class="muted">{$t('At once')}</span>
              <IconButton label={$t('Fewer at once')} size="sm" disabled={locked || run.recipe.concurrent <= 1} onclick={() => setConcurrent(run.recipe.concurrent - 1)}><Minus /></IconButton>
              <span class="count">{run.recipe.concurrent}</span>
              <IconButton label={$t('More at once')} size="sm" disabled={locked || run.recipe.concurrent >= MAX_SWARM_CONCURRENT} onclick={() => setConcurrent(run.recipe.concurrent + 1)}><Plus /></IconButton>
            </div>
          {/if}
          {#if canPause(run)}
            <Button size="sm" disabled={locked} onclick={() => void send({ type: 'pause', runId: run.id })}>
              {#snippet leading()}<Pause />{/snippet}
              {$t('Pause')}
            </Button>
          {:else if canResume(run)}
            <Button size="sm" variant="primary" disabled={locked} onclick={() => void send({ type: 'resume', runId: run.id })}>
              {#snippet leading()}<Play />{/snippet}
              {$t('Resume')}
            </Button>
          {/if}
          {#if canStop(run)}
            <Button size="sm" variant="danger" disabled={locked} onclick={() => (stopOpen = true)}>
              {#snippet leading()}<Square />{/snippet}
              {$t('Stop')}
            </Button>
          {/if}
          <Menu items={menu} align="end">
            {#snippet trigger(props)}
              <IconButton {...props} label={$t('More')} size="sm"><Ellipsis /></IconButton>
            {/snippet}
          </Menu>
        </div>
      </header>

      <SwarmStage
        {model}
        recipe={run.recipe}
        {run}
        {activity}
        selectedId={selection?.kind === 'agent' ? selection.id : undefined}
        {pointedId}
        onSelect={(figure, element) => select('agent', figure.id, element)}
        onFailed={() => (tab = 'tasks')}
      />

      <div class="tabs"><Segmented bind:value={tab} options={tabs} label={$t('View')} size="sm" /></div>

      <!-- The feed stays, so that coming back finds the place where it was read. -->
      <div class="pane" hidden={tab !== 'feed'}>
        <SwarmFeed
          {feed}
          {run}
          {activity}
          {cast}
          onAgent={(id, element) => select('agent', id, element)}
          onTask={(id, element) => select('task', id, element)}
          onTasks={() => (tab = 'tasks')}
          onPoint={(id) => (pointedId = id)}
        />
      </div>
      {#if tab !== 'feed'}
        <div class="pane pane--scroll">
          <div class="column">
            {#if tab === 'tasks'}
              <SwarmTasks {run} selectedId={selection?.kind === 'task' ? selection.id : undefined} onSelect={(id, element) => select('task', id, element)} />
            {:else}
              <SwarmModels {store} {run} {now} {locked} {error} editable={!finished} onSend={send} />
            {/if}
          </div>
        </div>
      {/if}

      {#if run.error || error || run.changes?.files || canRetry(run)}
        <div class="notice">
          {#if run.error}<span class="danger" role="alert">{$t(swarmErrorText({ code: run.error }))}</span>{/if}
          {#if error}<span class="danger" role="alert">{$t(error)}</span>{/if}
          <span class="notice__actions">
            {#if canRetry(run)}
              <Button size="sm" disabled={locked} onclick={() => void send({ type: 'retry', runId: run.id })}>{$t('Repeat failed')}</Button>
            {/if}
            {#if run.changes?.files}
              <span class="muted">{$t('{0} files', [run.changes.files])}</span>
              {#if canApply(run)}
                <Button size="sm" variant="primary" disabled={locked} onclick={() => void send({ type: 'apply', runId: run.id })}>{$t('Add to project')}</Button>
              {:else if run.changes.applied}
                <span class="muted" role="status">{$t('Added to project')}</span>
              {/if}
            {/if}
          </span>
        </div>
      {/if}
      <SwarmSay lead={!!run.recipe.lead} disabled={store.safeMode} onSay={(text) => send({ type: 'say', runId: run.id, text })} />
    </div>

    {#if agent}
      <SwarmAgentPanel {store} {run} {agent} mood={agentMood} shape={cast(agent.harness, agent.modelName)} onTask={(id, element) => select('task', id, element)} onClose={() => void closePanel()} />
    {:else if task}
      <SwarmTask {run} {task} onOpenSession={(id) => void store.openSwarmSession(id)} onClose={() => void closePanel()} />
    {/if}
  </div>
</div>

<Dialog bind:open={stopOpen} title={$t('Stop this run?')} size="sm">
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (stopOpen = false)}>{$t('Cancel')}</Button>
    <Button variant="danger" loading={busy} onclick={async () => { await send({ type: 'stop', runId: run.id }); stopOpen = false; }}>{$t('Stop')}</Button>
  {/snippet}
</Dialog>

<Dialog bind:open={deleteOpen} title={$t('Delete this run?')} size="sm">
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (deleteOpen = false)}>{$t('Cancel')}</Button>
    <Button variant="danger" loading={busy} onclick={() => void remove()}>{$t('Delete')}</Button>
  {/snippet}
</Dialog>

<style>
  .run {
    container-type: inline-size;
    flex: 1;
    min-height: 0;
  }
  .layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
    height: 100%;
  }
  .layout--panel {
    grid-template-columns: minmax(0, 1fr) minmax(320px, 38%);
  }
  .main {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }
  header,
  .state,
  .controls,
  .stepper,
  .notice,
  .notice__actions {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
  }
  header {
    flex: none;
    flex-wrap: wrap;
    padding: var(--piui-space-3) var(--piui-space-4) 0;
  }
  h1 {
    flex: 0 1 auto;
    min-width: 0;
    max-width: 100%;
    margin: 0;
    overflow: hidden;
    font-size: var(--piui-text-lg);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .state {
    gap: 6px;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  .controls {
    flex-wrap: wrap;
    margin-left: auto;
  }
  .stepper {
    gap: 2px;
    margin-right: var(--piui-space-2);
  }
  .stepper .muted {
    margin-right: var(--piui-space-1);
  }
  .muted {
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  .count {
    min-width: 2ch;
    font-variant-numeric: tabular-nums;
    text-align: center;
  }
  .tabs {
    display: flex;
    flex: none;
    justify-content: center;
    padding: var(--piui-space-2) 0;
  }
  .pane {
    display: flex;
    flex: 1;
    min-height: 0;
  }
  .pane[hidden] {
    display: none;
  }
  .pane--scroll {
    display: block;
    overflow-y: auto;
  }
  .column,
  .notice {
    width: min(var(--piui-chat-column-width), 100%);
    margin: 0 auto;
    padding: var(--piui-space-3) var(--piui-chat-inline-padding);
  }
  .notice {
    flex: none;
    flex-wrap: wrap;
    padding-block: var(--piui-space-2);
  }
  .notice__actions {
    margin-left: auto;
  }
  .danger {
    color: var(--piui-danger-text);
  }
  @container (max-width: 760px) {
    .layout--panel {
      grid-template-columns: minmax(0, 1fr);
    }
    .layout--panel .main {
      display: none;
    }
  }
</style>
