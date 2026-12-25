<script lang="ts">
  import ListChecks from '@lucide/svelte/icons/list-checks';
  import { t } from '../../features/locale/language';
  import { Menu, toasts, type MenuEntry } from '../../lib/ui';
  import { freshStep, readySteps, sameSteps, STEP_KINDS, type StepKind } from './tailPlan';
  import { plannedSteps, planInput, tailDraft, type TailContext } from './tailDraft.svelte';
  import { tailErrorCopy, tails } from './tails.svelte';
  import { STEP_LABEL } from './tailText';

  /** Adds and removes the steps that run after the answer. */
  interface Props {
    context: TailContext;
    disabled?: boolean;
  }
  let { context, disabled = false }: Props = $props();

  const draft = $derived(tailDraft(context.scope));
  const steps = $derived(plannedSteps(context));
  const ready = $derived(readySteps(steps));
  const always = $derived(tails.project(context.workspaceId)?.always);

  function toggle(kind: StepKind): void {
    if (steps.some((step) => step.kind === kind)) {
      draft.set(kind, null);
      return;
    }
    const step = freshStep(kind, planInput(context), $t('Deploy this work the way this project does it.'));
    draft.set(kind, step);
    // Nothing is known to run: ask for the command at once. After the menu has given the focus back.
    if (step.kind === 'check' && !step.command) setTimeout(() => (draft.opened = 'check'), 0);
  }

  const items = $derived.by((): MenuEntry[] => {
    const usual = always !== undefined && (ready === undefined || steps.length === 0 || sameSteps(always, ready));
    return [
      { type: 'label', label: $t('After the answer') },
      ...STEP_KINDS.map((kind): MenuEntry => ({ label: $t(STEP_LABEL[kind]), checked: steps.some((step) => step.kind === kind), onSelect: () => toggle(kind) })),
      { type: 'separator' },
      {
        label: $t('Always in this project'),
        checked: usual,
        disabled: !usual && !ready?.length,
        onSelect: () => void tails.always(context.workspaceId, usual ? undefined : ready).catch((cause: unknown) => toasts.error($t(tailErrorCopy(cause)))),
      },
    ];
  });
</script>

<Menu {items}>
  {#snippet trigger(props)}
    <button {...props} type="button" class="add" class:add--on={steps.length > 0} aria-label={$t('After the answer')} title={$t('After the answer')} {disabled}><ListChecks size={16} /></button>
  {/snippet}
</Menu>

<style>
  .add {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: var(--piui-control-md);
    height: var(--piui-control-md);
    padding: 0;
    border: 1px solid transparent;
    border-radius: var(--piui-radius-sm);
    background: transparent;
    color: var(--piui-text-muted);
  }
  .add:hover:not(:disabled) { background: var(--piui-hover); color: var(--piui-text); }
  .add--on { color: var(--piui-accent); }
  .add:disabled { opacity: 0.5; }
</style>
