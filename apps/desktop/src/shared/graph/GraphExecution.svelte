<script lang="ts">
  import type { Readable } from 'svelte/store';
  import type { GraphExecutionActionV1 } from '../../../../../contracts/graph-execution-v1';
  import { useTranslation } from '../../features/locale/context';
  import Button from '../../lib/ui/Button.svelte';
  import { executionReason, executionStatus, type ExecutionProjection } from './cloudExecution';
  import GraphRunUsage from './GraphRunUsage.svelte';

  interface Props {
    current: Readable<ExecutionProjection | null>;
    onAction: (action: GraphExecutionActionV1) => void | Promise<void>;
  }

  let { current, onAction }: Props = $props();
  const t = useTranslation();
  let reading = $state.raw<GraphExecutionActionV1>();
  let cancelling = $state(false);
  let failed = $state(false);
  let confirm = $state.raw<ExecutionProjection['stop']>();
  let scope = '';
  let generation = 0;
  let latest = 0;
  const stopDisabled = $derived(cancelling || !$current || $current.disabled);
  const readDisabled = $derived(!!reading || stopDisabled || !!confirm);
  let capabilities = $derived($current?.capabilities);
  let root = $derived($current?.rows[0]?.run);
  let usage = $derived($current?.usage);
  let section = $state<HTMLElement>();
  // The embedding root carries the panel language; a host document may use another one.
  const language = $derived(section?.closest('[lang]')?.getAttribute('lang') || 'en');
  let check = $derived($current?.checked);
  $effect.pre(() => {
    const key = $current ? [$current.draftId, root?.id].join(':') : '';
    if (key !== scope) {
      scope = key;
      generation++;
      failed = false;
      reading = undefined;
      cancelling = false;
      confirm = undefined;
    }
    const stop = $current?.stop;
    if (!stop || $current?.disconnected || $current?.pending || stop.rootId !== confirm?.rootId
      || stop.expectedRevision !== confirm.expectedRevision) confirm = undefined;
  });
  const names = new Map([
    ['agent', 'Agent'], ['llm', 'Model without tools'], ['script', 'Script'], ['pipeline', 'Nested pipeline'],
    ['roster', 'View the team'], ['observe', 'Observe'], ['spawn', 'Start a helper'],
  ]);

  async function request(action: GraphExecutionActionV1 | undefined) {
    const view = $current;
    if (!action || !view) return;
    const cancel = action.type === 'cancel';
    if (cancel) {
      if (stopDisabled || view.stop !== action || action.rootId !== confirm?.rootId
        || action.expectedRevision !== confirm.expectedRevision) return;
      cancelling = true;
      confirm = undefined;
    } else {
      if (readDisabled) return;
      reading = action;
    }
    const started = generation;
    const ticket = ++latest;
    failed = false;
    try { await onAction(action); }
    // A late read error must never look like a failed stop, even if the stop finished first.
    catch { if (started === generation && latest === ticket) failed = true; }
    finally {
      if (started === generation) {
        if (cancel) cancelling = false;
        else reading = undefined;
      }
    }
  }
</script>

{#snippet reason(code: string | null | undefined)}
  <span class="reason">{$t(executionReason(code))}</span>
{/snippet}

{#if $current}
  <section bind:this={section} aria-label={$t('Cloud execution')} aria-busy={cancelling}>
    {#if $current.disconnected}
      <p role="status">{$t('Connection lost. Refresh the run after reconnecting.')}</p>
    {/if}
    {#if capabilities?.kind === 'available' && capabilities.kernelProtocol === 2}
      <div class="line">
        <Button size="sm" aria-busy={reading?.type === 'preflight'}
          disabled={readDisabled || !$current.check} onclick={() => request($current?.check)}>{$t('Check in cloud')}</Button>
        <span class="hint">{$current.check
          ? $t('Checks saved version {0} without starting it.', [$current.revision])
          : $t('Save the draft before checking it.')}</span>
      </div>
      {#if capabilities.features}
        {@const features = capabilities.features}
        <details>
          <summary>{$t('Available for new runs')}</summary>
          <p>{$t('Step types')} · {features.executors.filter(key => key !== 'pipeline' || features.subpipelines)
            .map(key => $t(names.get(key) ?? 'Other')).join(', ') || $t('None')}</p>
          <p>{$t('Team actions')} · {features.coordinatorTools.map(key => $t(names.get(key) ?? 'Other')).join(', ') || $t('None')}</p>
        </details>
      {/if}
      {#if $current.checkFailure}
        <p role="status">{@render reason($current.checkFailure)}</p>
      {:else if check}
        <div role="status" class="outcome">
          {#if check.kind === 'admitted'}
            <strong>{$t('Check passed. The pipeline has not started.')}</strong>
          {:else}
            {@render reason(check.code)}
            {#if check.refusals.length}
              <ul>
                {#each check.refusals as refusal}
                  {@const subject = refusal.subject}
                  <li>
                    {@render reason(refusal.code)}
                    {#if subject.id}<bdi>{subject.id}</bdi>{/if}
                    {#if subject.fromMemberId || subject.toMemberId}
                      <bdi>{subject.fromMemberId}</bdi> → <bdi>{subject.toMemberId}</bdi>
                    {/if}
                    {#if refusal.pipelineId && refusal.pipelineId !== subject.id}
                      <small>{$t('Nested pipeline')} · <bdi>{refusal.pipelineId}</bdi></small>
                    {/if}
                  </li>
                {/each}
              </ul>
            {/if}
          {/if}
        </div>
      {/if}
    {:else if capabilities?.kind === 'unavailable'}
      <p>{@render reason(capabilities.code)}</p>
    {:else if capabilities}
      <p class="hint">{$t('This server does not support the cloud check.')}</p>
    {/if}

    {#if root}
      <div class="line">
        <strong>{$t('Run of version {0}', [root.draftRevision])}</strong>
        <span>{$t(root.paused ? 'Paused' : executionStatus[root.status])}</span>
        {#if root.cancelRequested && (root.status === 'running' || root.status === 'uncertain')}
          <span role="status">{$t('Stop requested. Waiting for confirmation.')}</span>
        {:else if $current.stop && !confirm}
          <Button size="sm" disabled={stopDisabled} onclick={() => { if (!stopDisabled) confirm = $current?.stop; }}>{$t('Stop run')}</Button>
        {/if}
      </div>
      {#if root.pauseCode}<p>{@render reason(root.pauseCode)}</p>{/if}
      {#if usage}<GraphRunUsage {usage} {language} />{/if}
      {#if $current.stop && confirm}
        <div class="confirm" role="group" aria-label={$t('Confirm stop')}>
          <p>{$t('Stop this run and its nested runs? Completed steps will remain in history.')}</p>
          <div class="line">
            <Button size="sm" onclick={() => { confirm = undefined; }}>{$t('Keep running')}</Button>
            <Button size="sm" disabled={stopDisabled} variant="danger" onclick={() => request($current?.stop)}>{$t('Confirm stop')}</Button>
          </div>
        </div>
      {/if}
      {#each $current.rows as row (row.run.id)}
        {#if row.depth || row.steps.length}
          <div class:nested={row.depth > 0}>
            {#if row.depth}
              <div class="line">
                <strong><bdi>{row.via}</bdi></strong>
                <span class="hint">{$t('Level {0} · Version {1}', [row.depth, row.run.draftRevision])}</span>
                <span>{$t(row.run.paused ? 'Paused' : executionStatus[row.run.status])}</span>
              </div>
              {#if row.run.pauseCode}<p>{@render reason(row.run.pauseCode)}</p>{/if}
            {/if}
            {#each row.steps as step (step.task.stepId)}
              <div class="step">
                <div class="line">
                  <bdi>{step.task.name || step.task.stepId}</bdi>
                  <span class="hint">{$t(executionStatus[step.task.status])}</span>
                  {#if step.child}
                    <Button size="sm" disabled={readDisabled} onclick={() => request(step.child)}
                      aria-busy={reading?.type === 'child' && reading.runId === row.run.id && reading.stepId === step.task.stepId}>
                      {$t(step.loaded ? 'Refresh nested run' : 'View nested run')}
                    </Button>
                  {/if}
                  {#if step.read}
                    <Button size="sm" disabled={readDisabled} onclick={() => request(step.read)}
                      aria-busy={reading?.type === 'result' && reading.runId === row.run.id && reading.stepId === step.task.stepId}>
                      {$t('View result')}
                    </Button>
                  {/if}
                </div>
                {#if step.task.failureCode}<p>{@render reason(step.task.failureCode)}</p>{/if}
                {#if step.result?.kind === 'available'}
                  {@const result = step.result}
                  <details open>
                    <summary>{$t('Step result')}</summary>
                    <details class="source">
                      <summary>{$t('Result source')}</summary>
                      <p>{$t('Pipeline')} · <bdi>{row.run.draftId}</bdi> · {$t('Version {0}', [row.run.draftRevision])}</p>
                      <p>{$t('Run ID')} · <bdi>{row.run.id}</bdi></p>
                      <p>{$t('Step')} · <bdi>{step.task.stepId}</bdi> · {$t('Version {0}', [step.task.revision])}</p>
                    </details>
                    {#if result.text != null && !result.outputs.some(output => output.text === result.text)}
                      <pre>{result.text}</pre>
                    {/if}
                    {#each result.outputs as output}
                      <strong><bdi>{output.name}</bdi></strong>
                      <pre>{output.text}</pre>
                    {/each}
                  </details>
                {:else if step.result}
                  <p>{@render reason(step.result.code)}</p>
                {/if}
              </div>
            {/each}
          </div>
        {/if}
      {/each}
    {/if}
    {#if failed}<p role="alert">{$t('The cloud did not confirm the action. Refresh the run before trying again.')}</p>{/if}
  </section>
{/if}

<style>
  section { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--piui-space-2); color: var(--piui-text); font-size: var(--piui-text-sm); overflow-wrap: anywhere; }
  .line { display: flex; align-items: center; flex-wrap: wrap; gap: var(--piui-space-2); }
  .hint, small, .source { color: var(--piui-text-muted); }
  .confirm, .outcome, .nested { padding: var(--piui-space-3); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-sm); background: var(--piui-surface-1); }
  .nested { border-inline-start: 3px solid var(--piui-border-strong); }
  p, ul, pre { margin: var(--piui-space-1) 0; }
  ul { padding-inline-start: var(--piui-space-4); }
  .step { padding-block: var(--piui-space-1); }
  .reason, [role="alert"] { color: var(--piui-danger-text); }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; padding: var(--piui-space-2); font-family: var(--piui-font-mono); background: var(--piui-bg); }
  summary { cursor: pointer; color: var(--piui-text); }
  summary:focus-visible { outline: 2px solid var(--piui-focus); outline-offset: 2px; }
  .line :global(button) { white-space: normal; min-height: var(--piui-control-sm); height: auto; max-width: 100%; }
</style>
