<script lang="ts">
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import ShieldQuestion from '@lucide/svelte/icons/shield-question';
  import MarkdownContent from '../../components/MarkdownContent.svelte';
  import { t } from '../../features/locale/language';
  import type { OrchestrationRunV6 } from '../../host-api/orchestrationClient';
  import { Button, Spinner } from '../../lib/ui';
  import { lazyPipelines } from '../chatPipelines/lazyPipelines.svelte';
  import { failureText } from './runGraph';
  import { STEP_LABEL, needsAttention, resultFields, type StepView } from './runPresentation';

  /** Under the run's header: what stopped it and needs the person, else what it produced. */
  interface Props {
    run: OrchestrationRunV6;
    views: readonly StepView[];
    selectedId: string;
    onSelect: (stepId: string) => void;
  }
  let { run, views, selectedId, onSelect }: Props = $props();

  const waiting = $derived(
    run.status === 'succeeded' || run.status === 'cancelled'
      ? []
      : views.filter((view) => needsAttention(view.state) && view.stepId !== selectedId && view.task?.failure?.code !== 'dependency-failed'),
  );
  const ACTION = { awaitingApproval: 'Decide', uncertain: 'Decide', failed: 'See why', missing: 'See why' } as const;

  let answer = $state<string | undefined>();
  let loading = $state(false);
  /** A step with declared fields answers in JSON: its fields are shown, not its braces. */
  const fields = $derived(answer ? resultFields(answer) : undefined);
  $effect(() => {
    const finished = run.status === 'succeeded' ? run : undefined;
    answer = undefined;
    if (!finished) return;
    let gone = false;
    loading = true;
    lazyPipelines
      .load()
      .then(({ chatPipelines }) => chatPipelines.answer(finished))
      .then((text) => { if (!gone) answer = text.trim(); })
      .catch(() => undefined)
      .finally(() => { if (!gone) loading = false; });
    return () => (gone = true);
  });
</script>

{#if waiting.length}
  <ul class="waiting" aria-label={$t('Needs you')}>
    {#each waiting as view (view.stepId)}
      <li class:bad={view.state === 'failed'}>
        {#if view.state === 'awaitingApproval'}<ShieldQuestion size={15} aria-hidden="true" />{:else}<CircleAlert size={15} aria-hidden="true" />{/if}
        <span><b>{view.name}</b> {view.task?.failure ? $t(failureText(view.task.failure.code)) : $t(STEP_LABEL[view.state])}</span>
        <Button size="sm" variant={view.state === 'failed' ? 'secondary' : 'primary'} aria-label={`${$t(ACTION[view.state as keyof typeof ACTION])}: ${view.name}`} onclick={() => onSelect(view.stepId)}>{$t(ACTION[view.state as keyof typeof ACTION])}</Button>
      </li>
    {/each}
  </ul>
{:else if loading}
  <p class="loading"><Spinner size={13} /> {$t('Result')}</p>
{:else if answer}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (A scrollable region has to be reachable by keyboard.) -->
  <section class="result" tabindex="0" aria-label={$t('Result')}>
    {#if fields}
      <dl>
        {#each fields as field (field.name)}<div><dt>{field.name}</dt><dd><MarkdownContent source={field.text} compact={true} /></dd></div>{/each}
      </dl>
    {:else}
      <MarkdownContent source={answer} compact={true} />
    {/if}
  </section>
{/if}

<style>
  .waiting { display: grid; flex: none; max-height: 30%; margin: 0; padding: 4px 0; overflow: auto; border-bottom: 1px solid var(--piui-warning-border); background: var(--piui-warning-surface); list-style: none; }
  li { display: flex; align-items: center; gap: var(--piui-space-2); padding: 4px var(--piui-space-3) 4px var(--piui-space-4); font-size: var(--piui-text-sm); }
  li > :global(svg) { flex: none; color: var(--piui-warning); }
  li.bad > :global(svg) { color: var(--piui-danger); }
  li > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  b { margin-right: 4px; font-weight: var(--piui-weight-semibold); }
  .result { flex: none; max-height: 38%; padding: var(--piui-space-3) var(--piui-space-4); overflow: auto; border-bottom: 1px solid var(--piui-border-subtle); background: var(--piui-surface-1); }
  dl { display: grid; gap: var(--piui-space-2); margin: 0; }
  dl > div { display: grid; grid-template-columns: minmax(80px, max-content) minmax(0, 1fr); gap: var(--piui-space-3); }
  dt { color: var(--piui-text-muted); }
  dd { min-width: 0; margin: 0; }
  .result:focus-visible { outline: 2px solid var(--piui-focus); outline-offset: -2px; }
  .loading { display: flex; align-items: center; gap: 6px; margin: 0; padding: 8px var(--piui-space-4); color: var(--piui-text-muted); font-size: var(--piui-text-sm); }
</style>
