<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Minus from '@lucide/svelte/icons/minus';
  import Plus from '@lucide/svelte/icons/plus';
  import Pause from '@lucide/svelte/icons/pause';
  import Play from '@lucide/svelte/icons/play';
  import Square from '@lucide/svelte/icons/square';
  import Ellipsis from '@lucide/svelte/icons/ellipsis';
  import Trash from '@lucide/svelte/icons/trash';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import MarkdownContent from '../../components/MarkdownContent.svelte';
  import { language, t } from '../../features/locale/language';
  import { MAX_SWARM_CONCURRENT, swarmErrorText, swarmHost, type SwarmCommandV1, type SwarmLevelV1, type SwarmRowFactV1, type SwarmRowV1, type SwarmRunV1 } from '../../host-api/swarmClient';
  import { Button, Dialog, IconButton, Menu, Spinner, StatusDot, type MenuEntry } from '../../lib/ui';
  import { openLinkInHost } from '../chat/openChatLink';
  import HarnessMark from '../shell/HarnessMark.svelte';
  import { resetTime } from '../../shared/conversation/usageLimit';
  import type { WorkspaceStore } from '../workspaceStore.svelte';
  import { modelName } from './rowName';
  import SwarmLevel from './SwarmLevel.svelte';
  import SwarmTask from './SwarmTask.svelte';
  import {
    COLLAPSE_AFTER,
    RUN_STATUS_LABEL,
    TASK_DOT,
    TASK_STATUS_LABEL,
    canApply,
    canPause,
    canResume,
    canRetry,
    canStop,
    groupTasks,
    progress,
    rowActual,
    type TaskGroup,
    type TaskGroupKind,
  } from './runView';

  interface Props {
    store: WorkspaceStore;
    run: SwarmRunV1;
    onRefresh: () => Promise<void>;
    onDeleted: () => void;
  }
  let { store, run, onRefresh, onDeleted }: Props = $props();

  type EditableLevel = 'work' | 'strong' | 'check';
  const EDITABLE: readonly EditableLevel[] = ['work', 'strong', 'check'];
  const LEVEL_LABEL: Record<EditableLevel, string> = { work: 'Workers', strong: 'Retries', check: 'Reviewers' };
  const GROUP_LABEL: Record<TaskGroupKind, string> = { attention: 'Needs attention', active: 'Running', queued: 'Queued', done: 'Done' };
  const PAUSE_LABEL = { restart: 'Paused after a restart', 'no-rows': 'No model can work', launches: 'Launch limit reached', branch: 'Switch Git to another branch' } as const;

  let busy = $state(false);
  let error = $state('');
  let stopOpen = $state(false);
  let deleteOpen = $state(false);
  let sharesOpen = $state(false);
  let drafts = $state.raw<Record<EditableLevel, SwarmRowV1[]>>({ work: [], strong: [], check: [] });
  let selectedId = $state<string>();
  let opener: HTMLElement | undefined;
  let toggled = $state<Partial<Record<TaskGroupKind, boolean>>>({});
  let now = $state(Date.now());

  onMount(() => {
    const timer = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(timer);
  });

  const locked = $derived(busy || store.safeMode);
  const groups = $derived(groupTasks(run.tasks));
  const bar = $derived(progress(run));
  const selected = $derived(run.tasks.find((task) => task.id === selectedId));
  const finished = $derived(!canStop(run) && !canResume(run));
  const pauseText = $derived(run.pauseReason && run.pauseReason !== 'person' && run.status === 'paused' ? PAUSE_LABEL[run.pauseReason] : undefined);
  const workspace = $derived(store.catalog.workspaces.find((item) => item.id === run.workspaceId));
  const harnesses = $derived(
    store.catalog.harnesses.map((item) => ({
      kind: item.kind,
      name: item.name,
      ...(item.version ? { version: item.version } : {}),
      available: item.status === 'available',
      ...(item.reason ? { reason: item.reason } : {}),
    })),
  );
  const levels = $derived(
    EDITABLE.map((level) => {
      const rows = run.recipe[level];
      // Repeats without rows of their own run on the work rows.
      const total = rows.reduce((sum, row) => sum + row.share, 0);
      const actual = rowActual(run.rows, level);
      return {
        level,
        rows: rows.map((row) => ({
          row,
          target: total ? Math.round((row.share * 100) / total) : 0,
          actual: actual[row.id] ?? 0,
          fact: run.rows.find((fact) => fact.level === level && fact.rowId === row.id),
        })),
      };
    }).filter((item) => item.rows.length > 0),
  );
  const menu = $derived<MenuEntry[]>([{ label: $t('Delete'), icon: Trash, danger: true, disabled: locked, onSelect: () => (deleteOpen = true) }]);
  const sharesValid = $derived(drafts.work.some((row) => row.share > 0));

  async function send(command: SwarmCommandV1): Promise<boolean> {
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

  function editShares(): void {
    drafts = { work: run.recipe.work, strong: run.recipe.strong, check: run.recipe.check };
    error = '';
    sharesOpen = true;
  }

  async function saveShares(): Promise<void> {
    for (const level of EDITABLE) {
      const rows = drafts[level];
      if (JSON.stringify(rows) === JSON.stringify(run.recipe[level])) continue;
      if (!(await send({ type: 'setRows', runId: run.id, level, rows: $state.snapshot(rows) }))) return;
    }
    sharesOpen = false;
  }

  async function remove(): Promise<void> {
    if (await send({ type: 'deleteRun', runId: run.id })) {
      deleteOpen = false;
      onDeleted();
    } else deleteOpen = false;
  }

  function rowOf(level: SwarmLevelV1 | undefined, rowId: string | undefined): SwarmRowV1 | undefined {
    if (!level || level === 'lead' || !rowId) return undefined;
    return run.recipe[level].find((row) => row.id === rowId) ?? run.recipe.work.find((row) => row.id === rowId);
  }

  function stateText(fact: SwarmRowFactV1 | undefined): string {
    if (!fact) return '';
    if (fact.blocked === 'sign-in') return $t('Sign-in needed');
    if (fact.blocked === 'unavailable') return $t('Unavailable');
    if (fact.limitedUntil !== undefined && fact.limitedUntil > now) {
      return $t('waits until {0}', [resetTime(fact.limitedUntil, now, $language)]);
    }
    return '';
  }

  function expanded(group: TaskGroup): boolean {
    const collapsible = group.kind === 'queued' || group.kind === 'done';
    return toggled[group.kind] ?? !(collapsible && group.tasks.length > COLLAPSE_AFTER);
  }

  function select(id: string, element: HTMLElement): void {
    selectedId = id;
    opener = element;
  }

  async function closeTask(): Promise<void> {
    selectedId = undefined;
    await tick();
    if (opener?.isConnected) opener.focus();
  }

  function keydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || event.defaultPrevented || !selected || stopOpen || deleteOpen || sharesOpen) return;
    event.preventDefault();
    void closeTask();
  }
</script>

<svelte:window onkeydown={keydown} />

<div class="run">
  <div class="layout" class:layout--task={!!selected}>
    <div class="main">
      <header class="head">
        <h1>{run.title}</h1>
        <span class="muted" role="status">{$t(RUN_STATUS_LABEL[run.status])}</span>
        <span class="count">{run.done} / {run.total}</span>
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

      <div class="bar" role="progressbar" aria-label={$t('Progress')} aria-valuemin={0} aria-valuemax={run.total} aria-valuenow={run.done}>
        <span class="bar__done" style:--share={bar.done}></span>
        <span class="bar__active" style:--share={bar.active}></span>
        <span class="bar__failed" style:--share={bar.failed}></span>
        <span class="bar__queued" style:--share={bar.queued}></span>
      </div>

      {#if pauseText}<p class="line">{$t(pauseText)}</p>{/if}
      {#if run.error}<p class="line line--danger" role="alert">{$t(swarmErrorText({ code: run.error }))}</p>{/if}
      {#if error && !sharesOpen}<p class="line line--danger" role="alert">{$t(error)}</p>{/if}

      {#if run.answer || run.changes?.files || canRetry(run)}
        <section class="result">
          {#if run.answer}<MarkdownContent source={run.answer} onOpenLink={openLinkInHost} />{/if}
          <div class="actions">
            {#if run.changes?.files}
              <span>{$t('{0} files', [run.changes.files])}</span>
              {#if canApply(run)}
                <Button size="sm" variant="primary" disabled={locked} onclick={() => void send({ type: 'apply', runId: run.id })}>{$t('Add to project')}</Button>
              {:else if run.changes.applied}
                <span class="muted" role="status">{$t('Added to project')}</span>
              {/if}
            {/if}
            {#if canRetry(run)}
              <Button size="sm" disabled={locked} onclick={() => void send({ type: 'retry', runId: run.id })}>{$t('Repeat failed')}</Button>
            {/if}
          </div>
        </section>
      {/if}

      <section aria-labelledby="swarm-models">
        <div class="section-head">
          <h2 id="swarm-models">{$t('Models')}</h2>
          {#if !finished}<Button size="sm" variant="ghost" disabled={locked} onclick={editShares}>{$t('Change shares')}</Button>{/if}
        </div>
        {#each levels as item (item.level)}
          {#if levels.length > 1}<h3>{$t(LEVEL_LABEL[item.level])}</h3>{/if}
          <ul class="models">
            {#each item.rows as entry (entry.row.id)}
              {@const state = stateText(entry.fact)}
              <li>
                <HarnessMark kind={entry.row.harness} />
                <span class="ellipsis">{modelName(entry.row, $t('Default model'))}</span>
                {#if state}<span class="warn">{state}</span>{/if}
                <span class="running">{#if entry.fact?.running}<span role="img" aria-label={$t('Running')}><StatusDot status="running" /></span>{entry.fact.running}{/if}</span>
                <span class="count" role="img" aria-label={$t('{0}% of {1}%', [entry.actual, entry.target])}>{entry.actual}% <span class="muted">/ {entry.target}%</span></span>
              </li>
            {/each}
          </ul>
        {/each}
      </section>

      {#each groups as group (group.kind)}
        {@const open = expanded(group)}
        <section>
          <h2>
            <button type="button" class="toggle" aria-expanded={open} onclick={() => (toggled = { ...toggled, [group.kind]: !open })}>
              <span class="chevron" class:chevron--open={open}><ChevronRight size={14} /></span>
              {$t(GROUP_LABEL[group.kind])}
              <span class="count muted">{group.tasks.length}</span>
            </button>
          </h2>
          {#if open}
            <ul class="tasks">
              {#each group.tasks as task (task.id)}
                {@const row = rowOf(task.level, task.rowId)}
                <li>
                  <button type="button" class="task" class:task--active={task.id === selectedId} aria-pressed={task.id === selectedId} onclick={(event) => select(task.id, event.currentTarget)}>
                    <StatusDot status={TASK_DOT[task.status]} label={$t(TASK_STATUS_LABEL[task.status])} />
                    <span class="ellipsis">{task.title}</span>
                    {#if row}
                      <HarnessMark kind={row.harness} decorative={false} />
                      {#if row.model}<span class="muted small">{row.model.name}</span>{/if}
                    {/if}
                    {#if task.attempts > 1}<span class="muted small">{$t('Attempt {0}', [task.attempts])}</span>{/if}
                    {#if task.note && task.status !== 'done'}<span class="note ellipsis">{task.note}</span>{/if}
                  </button>
                </li>
              {/each}
            </ul>
          {/if}
        </section>
      {/each}
    </div>

    {#if selected}
      <SwarmTask {run} task={selected} onOpenSession={(id) => void store.openSwarmSession(id)} onClose={() => void closeTask()} />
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

<Dialog bind:open={sharesOpen} title={$t('Change shares')} size="lg">
  <div class="shares">
    {#each EDITABLE as level (level)}
      <SwarmLevel
        label={$t(LEVEL_LABEL[level])}
        rows={drafts[level]}
        {harnesses}
        workspaceId={run.workspaceId}
        trusted={workspace?.trust === 'trusted'}
        disabled={locked}
        problems={[]}
        onChange={(rows: SwarmRowV1[]) => (drafts = { ...drafts, [level]: rows })}
      />
    {/each}
  </div>
  {#if error}<p class="line line--danger" role="alert">{$t(error)}</p>{/if}
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (sharesOpen = false)}>{$t('Cancel')}</Button>
    <Button variant="primary" loading={busy} disabled={locked || !sharesValid} onclick={() => void saveShares()}>{$t('Save')}</Button>
  {/snippet}
</Dialog>

<style>
  .shares {
    display: grid;
    gap: var(--piui-space-4);
  }
  .run {
    container-type: inline-size;
    flex: 1;
    min-height: 0;
  }
  .layout {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
    height: 100%;
  }
  .layout--task {
    grid-template-columns: minmax(0, 1fr) minmax(300px, 40%);
  }
  .main {
    display: flex;
    flex-direction: column;
    gap: var(--piui-space-4);
    min-width: 0;
    min-height: 0;
    padding: var(--piui-space-4);
    overflow: auto;
  }
  .main > * {
    flex: none;
  }
  .head,
  .controls,
  .stepper,
  .actions,
  .section-head,
  .running {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
  }
  .head {
    flex-wrap: wrap;
  }
  h1,
  h2,
  h3,
  p,
  ul {
    margin: 0;
  }
  h1 {
    font-size: var(--piui-text-xl);
    overflow-wrap: anywhere;
  }
  h2 {
    font-size: var(--piui-text-md);
  }
  h3 {
    margin-top: var(--piui-space-2);
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  ul {
    padding: 0;
    list-style: none;
  }
  .controls {
    flex-wrap: wrap;
    margin-left: auto;
  }
  .muted {
    color: var(--piui-text-muted);
  }
  .small {
    font-size: var(--piui-text-sm);
    white-space: nowrap;
  }
  .warn {
    color: var(--piui-warning-text);
    font-size: var(--piui-text-sm);
    white-space: nowrap;
  }
  .count {
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .ellipsis {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .bar {
    display: flex;
    height: 6px;
    overflow: hidden;
    border-radius: var(--piui-radius-full);
    background: var(--piui-surface-2);
  }
  .bar span {
    flex: var(--share) 0 0;
  }
  .bar__done {
    background: var(--piui-success);
  }
  .bar__active {
    background: var(--piui-accent);
  }
  .bar__failed {
    background: var(--piui-danger);
  }
  .line--danger {
    color: var(--piui-danger-text);
  }
  .section-head {
    justify-content: space-between;
  }
  .models li {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    min-height: 30px;
  }
  .models .ellipsis {
    flex: 1;
  }
  .running {
    min-width: 36px;
  }
  .toggle,
  .task {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    border: 0;
    border-radius: var(--piui-radius-sm);
    background: none;
    color: var(--piui-text);
    font: inherit;
    text-align: left;
  }
  .toggle {
    padding: 2px 0;
  }
  .chevron {
    display: inline-flex;
  }
  .chevron--open {
    transform: rotate(90deg);
  }
  .tasks li {
    content-visibility: auto;
    contain-intrinsic-size: auto 32px;
  }
  .task {
    flex-wrap: wrap;
    width: 100%;
    min-height: 32px;
    padding: 4px var(--piui-space-2);
  }
  .task .ellipsis {
    flex: 1;
  }
  .task .note {
    flex-basis: 100%;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  .task:hover {
    background: var(--piui-hover);
  }
  .task--active {
    background: var(--piui-selected);
  }
  .toggle:focus-visible,
  .task:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: -2px;
  }
  .result {
    display: flex;
    flex-direction: column;
    gap: var(--piui-space-3);
  }
  @container (max-width: 640px) {
    .layout--task {
      grid-template-columns: minmax(0, 1fr);
    }
    .layout--task .main {
      display: none;
    }
  }
</style>
