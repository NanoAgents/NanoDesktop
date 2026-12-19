<script lang="ts">
  import Play from '@lucide/svelte/icons/play';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import { writable } from 'svelte/store';
  import type { GraphCloudRunV1, GraphCloudTaskV1 } from '../../../../../contracts/graph-execution-v1';
  import type { RunInputValue } from '../../../../../contracts/orchestration-v6';
  import { language, t } from '../../features/locale/language';
  import { Button } from '../../lib/ui';
  import GraphEditor from '../../shared/graph/GraphEditor.svelte';
  import GraphExecution from '../../shared/graph/GraphExecution.svelte';
  import GraphRunUsage from '../../shared/graph/GraphRunUsage.svelte';
  import {
    executionReason, executionStatus, projectExecution, readRunUsage, type ExecutionProjection,
  } from '../../shared/graph/cloudExecution';
  import { nanoCloudError } from '../../host-api/nanoCloudErrors';
  import RunInputsDialog from '../pipelines/inputs/RunInputsDialog.svelte';
  import { failureCopy } from '../cloudGraphs/cloudGraphPersistence';
  import { cloudErrorCopy, type CloudConversations } from './cloudConversations.svelte';
  import type { CloudGraphStartForm, CloudGraphs } from './cloudGraphState.svelte';

  interface Props {
    cloud: CloudConversations;
    graphs: CloudGraphs;
    /** The selected Nano workspace's name (presentation only). */
    workspaceName: string | undefined;
  }
  let { cloud, graphs, workspaceName }: Props = $props();

  let portal = $state<HTMLElement>();
  let form = $state.raw<CloudGraphStartForm>();
  let startOpen = $state(false);
  let confirmForget = $state(false);
  let confirmStop = $state.raw<{ readonly rootId: string; readonly revision: number }>();
  let opening = $state(false);
  let windowIssue = $state<string>();
  let readingStep = $state<string>();
  let stepIssue = $state.raw<{ readonly key: string; readonly copy: string }>();

  // The shared run view reads a store; every state is projected (and detached) again on change.
  const projection = writable<ExecutionProjection | null>(null);
  $effect(() => {
    projection.set(projectExecution(graphs.executionState));
  });

  const capabilities = $derived(graphs.capabilities);
  const scope = $derived(graphs.scope);
  const root = $derived(graphs.root);
  const pending = $derived(graphs.pendingStart);
  const notice = $derived(graphs.notice);
  const refusal = $derived(graphs.startRefusal !== null && scope !== null && !scope.dirty
    && graphs.startRefusal.draftId === scope.id && graphs.startRefusal.revision === scope.revision ? graphs.startRefusal : null);
  // The shared view draws the root, its stop and its usage only for a kernel-2 run it accepted.
  const ownRoot = $derived(root !== null && (root.kernelProtocol !== 2 || $projection === null || $projection.rows.length === 0));
  const rootShownByPanel = $derived(($projection?.rows.length ?? 0) > 0);
  // The same reading as the shared panel; only a top-level run carries a summary of its own.
  const usage = $derived(ownRoot && root !== null && root.parentRunId == null ? readRunUsage(root.usage) : undefined);
  const canStopOwn = $derived(root !== null && ownRoot && !root.cancelRequested && (root.status === 'running' || root.status === 'uncertain'));
  const awaiting = $derived(root?.tasks.some((task) => task.status === 'awaitingApproval' || task.status === 'uncertain') ?? false);
  const startBlocked = $derived(graphs.startBlocked);
  const canStart = $derived(graphs.runnable && !graphs.busy && startBlocked === null && !graphs.editor.busy);
  const windowAvailable = $derived(cloud.catalog?.canOpen?.('graphs') === true);
  const schedulesAvailable = $derived(!!cloud.catalog?.schedulesV2);
  // The shown run's own steps and their results. This host presents them itself (ADR-089,
  // contracts/graph-execution-v1.ts): the shared view draws nested runs only. A result is read on request only.
  const rootSteps = $derived((root?.tasks ?? []).map((task) => {
    const readable = task.resultAvailable === true && task.revision > 0
      && (task.status === 'succeeded' || task.status === 'awaitingApproval');
    const result = readable && !graphs.disconnected
      ? graphs.rootResults.find((item) => item.stepId === task.stepId && item.taskRevision === task.revision)
      : undefined;
    return { task, readable, result };
  }));

  // A stop confirmation refers to one exact run revision; anything else drops it.
  $effect.pre(() => {
    if (confirmStop && (root === null || root.id !== confirmStop.rootId || root.revision !== confirmStop.revision || !canStopOwn)) confirmStop = undefined;
  });
  $effect.pre(() => {
    if (pending === null) confirmForget = false;
  });

  function when(run: GraphCloudRunV1): string {
    const time = Date.parse(run.createdAtUtc);
    return Number.isFinite(time)
      ? new Intl.DateTimeFormat($language, { dateStyle: 'medium', timeStyle: 'short' }).format(time)
      : run.createdAtUtc;
  }

  function openStart(): void {
    const next = graphs.startForm();
    if (next === undefined) return;
    form = next;
    startOpen = true;
  }

  async function confirmStart(values: Record<string, RunInputValue>): Promise<boolean> {
    const subject = form;
    if (subject === undefined) return false;
    // The dialog closes once the request was made; its outcome is shown here.
    return graphs.start(subject, values);
  }

  async function stopOwn(): Promise<void> {
    const target = confirmStop;
    confirmStop = undefined;
    if (target === undefined) return;
    try {
      await graphs.stop(target.rootId, target.revision);
    } catch {
      // The notice says that the stop was not confirmed; nothing is sent again by itself.
    }
  }

  const stepKey = (runId: string, task: GraphCloudTaskV1): string => JSON.stringify([runId, task.stepId, task.revision]);

  // A top-level step is not nested: the shared reason of this code names the nested run.
  const rootStepReason = (code: string | null | undefined): string =>
    code === 'task_revision_changed' ? 'The step changed. Refresh the run.' : executionReason(code);

  async function readStepResult(runId: string, task: GraphCloudTaskV1): Promise<void> {
    if (readingStep !== undefined) return;
    const key = stepKey(runId, task);
    readingStep = key;
    stepIssue = undefined;
    try {
      await graphs.readRootResult(runId, task.stepId, task.revision);
    } catch (error) {
      // Shown next to its step; nothing is read again by itself.
      stepIssue = { key, copy: failureCopy(error) };
    } finally {
      if (readingStep === key) readingStep = undefined;
    }
  }

  async function openWindow(): Promise<void> {
    const catalog = cloud.catalog;
    const open = catalog?.open;
    if (opening || catalog === undefined || open === undefined || catalog.canOpen?.('graphs') !== true) return;
    opening = true;
    windowIssue = undefined;
    try {
      await open('graphs');
    } catch (error) {
      const code = nanoCloudError(error).code;
      windowIssue = cloudErrorCopy(code);
      cloud.catalogFailed(catalog, code);
    } finally {
      opening = false;
    }
  }
</script>

<section class="cloud-graphs" aria-labelledby="cloud-graphs-title">
  <header class="head">
    <div>
      <h1 id="cloud-graphs-title">{$t('Cloud pipelines')}</h1>
      <p class="hint">
        {#if cloud.company}
          {workspaceName ? $t('Company workspace {0}. Your pipelines here are company work; they run on the Nano server, not on this computer.', [workspaceName])
            : $t('Company workspace. Your pipelines here are company work; they run on the Nano server, not on this computer.')}
        {:else}
          {workspaceName ? $t('Workspace {0}. These pipelines run on the Nano server, not on this computer.', [workspaceName])
            : $t('These pipelines run on the Nano server, not on this computer.')}
        {/if}
      </p>
    </div>
    <Button size="sm" variant="ghost" disabled={capabilities.kind === 'reading' || graphs.runsLoading} onclick={() => void graphs.refresh()}>
      {#snippet leading()}<RefreshCw />{/snippet}
      {$t('Refresh')}
    </Button>
  </header>

  {#if cloud.graphsClosed}
    <div class="notice" role="status">
      <p>{$t(cloud.graphsClosed === 'unsaved'
        ? 'The account, workspace or profile changed. Unsaved pipeline changes of the previous one were closed and not carried over.'
        : 'The account, workspace or profile changed. A request of the previous one was not confirmed; check its runs there.')}</p>
      <Button size="sm" variant="ghost" onclick={() => cloud.dismissGraphsClosed()}>{$t('Hide notice')}</Button>
    </div>
  {/if}

  {#if capabilities.kind === 'failed'}
    <div class="notice notice--error" role="alert">
      <p>{$t(capabilities.copy)}</p>
      <Button size="sm" onclick={() => void graphs.readCapabilities()}>{$t('Retry')}</Button>
    </div>
  {:else if capabilities.kind === 'read' && capabilities.value.kind === 'unavailable'}
    <p class="notice" role="status">{$t('Pipelines cannot run in this workspace now. You can still edit and save them.')}
      <span class="reason">{$t(executionReason((capabilities.value as unknown as { readonly code?: string | null }).code))}</span></p>
  {/if}

  {#if notice}
    <div class="notice" class:notice--error={notice.tone === 'alert'} role={notice.tone === 'alert' ? 'alert' : 'status'}>
      <p>{$t(notice.template, notice.args)}</p>
      {#if notice.code}<p class="reason">{$t(executionReason(notice.code))} <small><bdi>{notice.code}</bdi></small></p>{/if}
      <Button size="sm" variant="ghost" onclick={() => graphs.dismissNotice()}>{$t('Hide notice')}</Button>
    </div>
  {/if}

  {#if pending}
    <div class="notice notice--error" role="group" aria-label={$t('Unconfirmed start')}>
      <p>{$t('The start of “{0}” is not confirmed. Check the run before starting again.', [pending.name || $t('pipeline')])}</p>
      <div class="actions">
        <Button size="sm" disabled={pending.sending || graphs.busy} onclick={() => void graphs.inspectStart()}>{$t('Check the run')}</Button>
        <Button size="sm" disabled={pending.sending || graphs.busy} loading={pending.sending} onclick={() => void graphs.retryStart()}>{$t('Send the same start again')}</Button>
        {#if !confirmForget}
          <Button size="sm" variant="ghost" disabled={pending.sending} onclick={() => (confirmForget = true)}>{$t('Forget this start…')}</Button>
        {/if}
      </div>
      {#if confirmForget}
        <div class="confirm" role="group" aria-label={$t('Confirm forget')}>
          <p>{$t('Forget this start here? If it reached Nano Cloud, the run continues there.')}</p>
          <div class="actions">
            <Button size="sm" onclick={() => (confirmForget = false)}>{$t('Keep the start')}</Button>
            <Button size="sm" variant="danger" disabled={pending.sending} onclick={() => { confirmForget = false; graphs.forgetStart(); }}>{$t('Forget the start')}</Button>
          </div>
        </div>
      {/if}
    </div>
  {/if}

  <div class="editor" bind:this={portal}>
    {#if portal}
      {#key graphs.editor}
        <GraphEditor editor={graphs.editor} portalTarget={portal} onDraftState={(state) => graphs.draftChanged(state)} />
      {/key}
    {/if}
  </div>

  <section class="runs" aria-labelledby="cloud-graph-runs-title">
    <div class="line">
      <h2 id="cloud-graph-runs-title">{$t('Runs in Nano Cloud')}</h2>
      {#if graphs.runnable}
        <Button variant="primary" size="sm" disabled={!canStart} onclick={openStart}>
          {#snippet leading()}<Play />{/snippet}
          {$t('Start in cloud…')}
        </Button>
      {/if}
    </div>
    {#if graphs.runnable}
      <p class="hint">
        {#if startBlocked}{$t(startBlocked)}
        {:else if scope?.revision != null}{$t('Starts saved version {0} on the Nano server after you confirm. It may use credits or company usage.', [scope.revision])}{/if}
      </p>
    {/if}

    {#if refusal}
      <div class="notice notice--error" role="alert">
        <p>{$t(executionReason(refusal.code))}</p>
        {#if refusal.refusals.length}
          <ul>
            {#each refusal.refusals as item}
              <li>{$t(executionReason(item.code))}
                {#if 'id' in item.subject && item.subject.id}<bdi>{item.subject.id}</bdi>{/if}</li>
            {/each}
          </ul>
        {/if}
      </div>
    {/if}

    {#if scope === null || scope.revision === null}
      <p class="hint">{$t('Save the pipeline to see its runs.')}</p>
    {:else if graphs.runsError && !graphs.runs.length}
      <div class="notice notice--error" role="alert">
        <p>{$t(graphs.runsError)}</p>
        <Button size="sm" onclick={() => void graphs.refreshRuns()}>{$t('Retry')}</Button>
      </div>
    {:else if graphs.runsLoading && !graphs.runs.length}
      <p class="hint" role="status">{$t('Loading runs…')}</p>
    {:else if !graphs.runs.length}
      <p class="hint">{$t('No runs of this pipeline yet.')}</p>
    {:else}
      <div class="line">
        <label class="picker">{$t('Run')}
          <select value={root?.id ?? ''} onchange={(event) => graphs.selectRun(event.currentTarget.value)}>
            {#each graphs.runs as run (run.id)}
              <option value={run.id}>{when(run)} · {$t('Version {0}', [run.draftRevision])} · {$t(run.paused ? 'Paused' : executionStatus[run.status])}</option>
            {/each}
          </select>
        </label>
        {#if root}
          <Button size="sm" variant="ghost" onclick={() => void graphs.readRoot()}>{$t('Refresh run')}</Button>
        {/if}
      </div>
    {/if}

    {#if root && ownRoot}
      <div class="own" role="group" aria-label={$t('Selected run')}>
        {#if !rootShownByPanel}
          <div class="line">
            <strong>{$t('Run of version {0}', [root.draftRevision])}</strong>
            <span>{$t(root.paused ? 'Paused' : executionStatus[root.status])}</span>
          </div>
          {#if root.pauseCode}<p class="reason">{$t(executionReason(root.pauseCode))}</p>{/if}
        {/if}
        {#if root.cancelRequested && (root.status === 'running' || root.status === 'uncertain')}
          <p role="status">{$t('Stop requested. Waiting for confirmation.')}</p>
        {:else if canStopOwn && !confirmStop}
          <Button size="sm" disabled={graphs.busy} onclick={() => { if (root) confirmStop = { rootId: root.id, revision: root.revision }; }}>{$t('Stop run')}</Button>
        {/if}
        {#if confirmStop}
          <div class="confirm" role="group" aria-label={$t('Confirm stop')}>
            <p>{$t('Stop this run and its nested runs? Completed steps will remain in history.')}</p>
            <div class="actions">
              <Button size="sm" onclick={() => (confirmStop = undefined)}>{$t('Keep running')}</Button>
              <Button size="sm" variant="danger" disabled={graphs.busy} onclick={() => void stopOwn()}>{$t('Confirm stop')}</Button>
            </div>
          </div>
        {/if}
        {#if usage}<GraphRunUsage {usage} language={$language} />{/if}
      </div>
    {/if}

    <GraphExecution current={projection} onAction={(action) => graphs.act(action)} />

    {#if root && rootSteps.length}
      <div class="own" role="group" aria-label={$t('Steps of this run')}>
        {#each rootSteps as step (step.task.stepId)}
          {@const key = stepKey(root.id, step.task)}
          <div class="step">
            <div class="line">
              <bdi>{step.task.name || step.task.stepId}</bdi>
              <span class="hint">{$t(executionStatus[step.task.status])}</span>
              {#if step.readable && step.result?.kind !== 'available'}
                <Button size="sm" disabled={readingStep !== undefined || graphs.disconnected} aria-busy={readingStep === key}
                  onclick={() => { if (root) void readStepResult(root.id, step.task); }}>{$t('View result')}</Button>
              {/if}
            </div>
            {#if step.task.failureCode}<p class="reason">{$t(executionReason(step.task.failureCode))}</p>{/if}
            {#if step.result?.kind === 'available'}
              {@const result = step.result}
              <details open>
                <summary>{$t('Step result')}</summary>
                {#if result.text != null && !result.outputs.some((output) => output.text === result.text)}<pre>{result.text}</pre>{/if}
                {#each result.outputs as output}
                  <strong><bdi>{output.name}</bdi></strong>
                  <pre>{output.text}</pre>
                {/each}
              </details>
            {:else if step.result}
              <p class="reason">{$t(rootStepReason(step.result.code))}</p>
            {/if}
            {#if stepIssue?.key === key}<p role="alert" class="reason">{$t(stepIssue.copy)}</p>{/if}
          </div>
        {/each}
      </div>
    {/if}

    {#if graphs.disconnected}
      <p role="status" class="hint">{$t('Connection lost. Refresh the run after reconnecting.')}</p>
    {/if}

    {#if windowAvailable}
      <div class="window">
        <p class="hint">{awaiting
          ? $t(schedulesAvailable
            ? 'This run waits for a decision or a step retry. Decisions, retries and schedules are made in the Nano Cloud window.'
            : 'This run waits for a decision or a step retry. Decisions and retries are made in the Nano Cloud window.')
          : $t(schedulesAvailable
            ? 'Decisions, step retries and schedules are made in the Nano Cloud window.'
            : 'Decisions and step retries are made in the Nano Cloud window.')}</p>
        <Button size="sm" variant="ghost" disabled={opening} title={$t('Opens in a separate cloud window')} onclick={() => void openWindow()}>
          {$t('Open cloud graphs')}
          {#snippet trailing()}<ExternalLink />{/snippet}
        </Button>
        {#if windowIssue}<p role="alert" class="reason">{$t(windowIssue)}</p>{/if}
      </div>
    {/if}
  </section>

  {#if form}
    <RunInputsDialog bind:open={startOpen} pipelineName={form.name} inputs={form.inputs} busy={graphs.busy}
      onStart={(values) => confirmStart(values)} />
  {/if}
</section>

<style>
  .cloud-graphs {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    align-content: start;
    gap: var(--piui-space-3);
    height: 100%;
    min-height: 0;
    overflow-y: auto;
    padding: var(--piui-space-4);
    box-sizing: border-box;
  }
  .head, .line, .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--piui-space-2);
  }
  .head { justify-content: space-between; align-items: flex-start; }
  h1 { margin: 0; font-size: var(--piui-text-xl); font-weight: var(--piui-weight-semibold); }
  h2 { margin: 0; font-size: var(--piui-text-md); }
  p { margin: 0; }
  .hint, small { color: var(--piui-text-muted); font-size: var(--piui-text-sm); overflow-wrap: anywhere; }
  .reason { color: var(--piui-danger-text); }
  .notice, .confirm, .own {
    display: grid;
    gap: var(--piui-space-2);
    padding: var(--piui-space-3);
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-sm);
    background: var(--piui-surface-1);
    font-size: var(--piui-text-sm);
    overflow-wrap: anywhere;
  }
  .notice--error { color: var(--piui-danger-text); background: var(--piui-danger-surface); border-color: var(--piui-danger-border); }
  .notice :global(button), .actions :global(button), .line :global(button) { white-space: normal; height: auto; min-height: var(--piui-control-sm); max-width: 100%; }
  .editor { min-width: 0; border: 1px solid var(--piui-border); border-radius: var(--piui-radius-md); }
  .runs { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--piui-space-2); }
  .picker { display: flex; flex-wrap: wrap; align-items: center; gap: var(--piui-space-2); min-width: 0; font-size: var(--piui-text-sm); }
  .picker select {
    min-width: 0;
    max-width: 100%;
    border: 1px solid var(--piui-border-strong);
    border-radius: var(--piui-radius-sm);
    padding: 4px 8px;
    background: var(--piui-surface-1);
    color: var(--piui-text);
    font: inherit;
  }
  .picker select:focus-visible { outline: 2px solid var(--piui-focus); outline-offset: 2px; }
  ul { margin: 0; padding-inline-start: var(--piui-space-4); }
  .step { display: grid; gap: var(--piui-space-1); min-width: 0; }
  .step summary { cursor: pointer; }
  .step summary:focus-visible { outline: 2px solid var(--piui-focus); outline-offset: 2px; }
  .step pre { margin: var(--piui-space-1) 0 0; white-space: pre-wrap; overflow-wrap: anywhere; padding: var(--piui-space-2); font-family: var(--piui-font-mono); background: var(--piui-bg); }
  .window { display: grid; gap: var(--piui-space-1); justify-items: start; }
  @media (max-width: 640px) {
    .cloud-graphs { padding: var(--piui-space-2); }
  }
</style>
