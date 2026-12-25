<script lang="ts">
  import CornerDownRight from '@lucide/svelte/icons/corner-down-right';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import GitCommitHorizontal from '@lucide/svelte/icons/git-commit-horizontal';
  import GitPullRequest from '@lucide/svelte/icons/git-pull-request';
  import Plus from '@lucide/svelte/icons/plus';
  import Rocket from '@lucide/svelte/icons/rocket';
  import SquareTerminal from '@lucide/svelte/icons/square-terminal';
  import X from '@lucide/svelte/icons/x';
  import { untrack } from 'svelte';
  import { TAIL_MAX_REVIEWERS_V1, type TailReviewerV1 } from '../../../../../contracts/chat-tail-v1';
  import { t } from '../../features/locale/language';
  import { Input, Picker, Popover, Spinner, Textarea, type PickerItem } from '../../lib/ui';
  import { harnessMeta } from '../harnessMeta';
  import HarnessMark from '../shell/HarnessMark.svelte';
  import { loadReviewModels, plannedSteps, planInput, reviewAgents, tailDraft, type TailContext } from './tailDraft.svelte';
  import type { PlannedStep, ReviewerSlot, StepKind } from './tailPlan';
  import { tails } from './tails.svelte';
  import { reviewerName, STEP_LABEL } from './tailText';

  /** What happens after the answer: one chip per step, in the order they run. */
  interface Props {
    context: TailContext;
    disabled?: boolean;
  }
  let { context, disabled = false }: Props = $props();

  const draft = $derived(tailDraft(context.scope));
  const steps = $derived(plannedSteps(context));
  const checks = $derived(planInput(context).checks);
  $effect(() => {
    const id = context.workspaceId;
    untrack(() => void tails.loadProject(id));
  });
  // A named model is looked up as soon as it is named, so Send does not wait for it.
  const asked = $derived(steps.some((step) => step.kind === 'review' && step.slots.some((slot) => slot.loading)));
  $effect(() => {
    if (asked) untrack(() => loadReviewModels(context));
  });

  let picking = $state<number | undefined>();
  const items = $derived.by((): PickerItem[] => {
    if (picking === undefined) return [];
    return reviewAgents(context).flatMap((agent) => {
      const group = harnessMeta(agent.harness).label;
      return [
        { value: JSON.stringify({ harness: agent.harness }), label: agent.loading ? $t('{0}: loading models…', [group]) : $t('{0}: default model', [group]), group },
        ...agent.models.map((model) => ({ value: JSON.stringify({ harness: agent.harness, model: { provider: model.provider ?? '', id: model.id, name: model.name } }), label: model.name, group })),
      ];
    });
  });

  const slotsOf = (step: PlannedStep): readonly ReviewerSlot[] => (step.kind === 'review' ? step.slots : []);
  function setSlots(slots: readonly ReviewerSlot[]): void {
    draft.set('review', slots.length ? { kind: 'review', slots } : null);
  }
  function choose(step: PlannedStep, index: number, value: string): void {
    const reviewer = JSON.parse(value) as TailReviewerV1;
    const slots = [...slotsOf(step)];
    const asked = slots[index]?.asked;
    slots[index] = { reviewer };
    // "Two sol": one answer settles both.
    setSlots(slots.map((slot) => (asked !== undefined && slot.asked === asked && !slot.reviewer ? { reviewer } : slot)));
  }
  function openPicker(index: number, open: boolean): void {
    picking = open ? index : undefined;
    if (open) loadReviewModels(context);
    if (!open && draft.opened === 'review') draft.opened = undefined;
  }
  // Send stops at a step that is not ready and opens its choice.
  $effect(() => {
    if (draft.opened !== 'review') return;
    const step = steps.find((item) => item.kind === 'review');
    const empty = step ? slotsOf(step).findIndex((slot) => !slot.reviewer) : -1;
    if (empty >= 0) untrack(() => openPicker(empty, true));
  });

  const removeLabel = (kind: StepKind, name: string | undefined = undefined): string => $t('Remove: {0}', [name ?? $t(STEP_LABEL[kind])]);
</script>

{#snippet cross(label: string, onclick: () => void)}
  <button type="button" class="chip__x" aria-label={label} title={label} {disabled} {onclick}><X size={11} /></button>
{/snippet}

{#if steps.length}
  <div class="steps" role="group" aria-label={$t('After the answer')}>
    <CornerDownRight size={14} aria-hidden="true" />
    {#each steps as step, place (step.kind)}
      {#if place > 0}<span class="next" aria-hidden="true"><ChevronRight size={12} /></span>{/if}
      {#if step.kind === 'check'}
        <span class="chip" class:chip--open={!step.command.trim()}>
          <Popover width={340} label={$t('Check command')} open={draft.opened === 'check'} onOpenChange={(open) => (draft.opened = open ? 'check' : undefined)}>
            {#snippet trigger(props)}
              <button {...props} type="button" class="chip__main" {disabled} aria-label={$t('Check: {0}', [step.command || $t('choose a command')])}>
                <SquareTerminal size={13} />
                {#if step.command.trim()}<code>{step.command}</code>{:else}<span>{$t('Choose a command')}</span>{/if}
              </button>
            {/snippet}
            <div class="edit">
              <Input value={step.command} aria-label={$t('Check command')} spellcheck={false} autocomplete="off"
                oninput={(event) => draft.set('check', { kind: 'check', command: event.currentTarget.value.replace(/[\r\n]+/gu, ' ') })}
                onkeydown={(event) => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); draft.opened = undefined; } }} />
              {#each checks.filter((command) => command !== step.command) as command (command)}
                <button type="button" class="edit__row" onclick={() => { draft.set('check', { kind: 'check', command }); draft.opened = undefined; }}><code>{command}</code></button>
              {/each}
            </div>
          </Popover>
          {@render cross(removeLabel('check'), () => draft.set('check', null))}
        </span>
      {:else if step.kind === 'review'}
        {#each step.slots as slot, index (index)}
          {@const name = slot.reviewer ? reviewerName(slot.reviewer) : slot.asked ? `“${slot.asked}”` : $t('Choose a reviewer')}
          <span class="chip" class:chip--open={!slot.reviewer && !slot.loading}>
            <Picker {items} width={300} label={$t('Reviewer')} searchPlaceholder={$t('Search models…')} emptyText={$t('Nothing found')}
              value={slot.reviewer ? JSON.stringify(slot.reviewer) : undefined}
              bind:open={() => picking === index, (open) => openPicker(index, open)}
              onSelect={(value) => choose(step, index, value)}>
              {#snippet trigger(props)}
                <button {...props} type="button" class="chip__main" {disabled} aria-label={$t('Review: {0}', [name])}>
                  {#if slot.reviewer}<HarnessMark kind={slot.reviewer.harness} size={15} />{:else if slot.loading}<Spinner size={11} />{/if}
                  <span>{index === 0 ? $t('Review: {0}', [name]) : name}</span>
                </button>
              {/snippet}
            </Picker>
            {@render cross(removeLabel('review', name), () => setSlots(step.slots.filter((_, at) => at !== index)))}
          </span>
        {/each}
        {#if step.slots.length < TAIL_MAX_REVIEWERS_V1 && step.slots.every((slot) => slot.reviewer)}
          <Picker {items} width={300} label={$t('Reviewer')} searchPlaceholder={$t('Search models…')} emptyText={$t('Nothing found')}
            bind:open={() => picking === step.slots.length, (open) => openPicker(step.slots.length, open)}
            onSelect={(value) => choose(step, step.slots.length, value)}>
            {#snippet trigger(props)}
              <button {...props} type="button" class="more" {disabled} aria-label={$t('Add a reviewer')} title={$t('Add a reviewer')}><Plus size={13} /></button>
            {/snippet}
          </Picker>
        {/if}
      {:else if step.kind === 'deploy'}
        <span class="chip" class:chip--open={!step.text.trim()}>
          <Popover width={360} label={$t('Deploy')} open={draft.opened === 'deploy'} onOpenChange={(open) => (draft.opened = open ? 'deploy' : undefined)}>
            {#snippet trigger(props)}
              <button {...props} type="button" class="chip__main" {disabled} title={step.text}><Rocket size={13} /><span>{$t('Deploy')}</span></button>
            {/snippet}
            <Textarea value={step.text} minRows={3} maxRows={8} aria-label={$t('Deploy instructions')} oninput={(event) => draft.set('deploy', { kind: 'deploy', text: event.currentTarget.value })} />
          </Popover>
          {@render cross(removeLabel('deploy'), () => draft.set('deploy', null))}
        </span>
      {:else}
        <span class="chip">
          <span class="chip__main">
            {#if step.kind === 'commit'}<GitCommitHorizontal size={13} />{:else}<GitPullRequest size={13} />{/if}
            <span>{$t(STEP_LABEL[step.kind])}</span>
          </span>
          {@render cross(removeLabel(step.kind), () => draft.set(step.kind, null))}
        </span>
      {/if}
    {/each}
  </div>
{/if}

<style>
  .steps {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 2px var(--piui-space-3) 6px;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  .next { display: inline-flex; color: var(--piui-text-faint); }
  .chip {
    display: inline-flex;
    align-items: center;
    max-width: 100%;
    height: 26px;
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-full);
    background: var(--piui-surface-2);
    color: var(--piui-text);
  }
  .chip--open { border-color: var(--piui-warning-border); background: var(--piui-warning-surface); color: var(--piui-warning-text); }
  .chip__main {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    height: 100%;
    padding: 0 2px 0 9px;
    border: 0;
    border-radius: inherit;
    background: transparent;
    color: inherit;
    font-size: inherit;
  }
  .chip__main :global(svg) { flex: none; }
  .chip__main > span:last-child, .chip__main code { max-width: 260px; overflow: hidden; line-height: 1.35; text-overflow: ellipsis; white-space: nowrap; }
  code { font-family: var(--piui-font-mono); font-size: var(--piui-text-xs); }
  .chip__x, .more {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 22px;
    height: 24px;
    padding: 0;
    border: 0;
    border-radius: var(--piui-radius-full);
    background: transparent;
    color: var(--piui-text-muted);
  }
  .more { width: 26px; height: 26px; border: 1px dashed var(--piui-border); }
  .chip__x:hover:not(:disabled), .more:hover:not(:disabled) { background: var(--piui-hover); color: var(--piui-text); }
  button:disabled { opacity: 0.55; }
  .edit { display: grid; gap: 2px; }
  .edit :global(.input) { margin-bottom: 4px; }
  .edit__row {
    min-height: 30px;
    padding: 0 var(--piui-space-2);
    border: 0;
    border-radius: var(--piui-radius-sm);
    background: transparent;
    color: var(--piui-text);
    text-align: start;
  }
  .edit__row:hover { background: var(--piui-hover); }
</style>
