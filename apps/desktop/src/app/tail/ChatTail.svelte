<script lang="ts">
  import { untrack } from 'svelte';
  import type { SessionSnapshot } from '../../host-api/workspaceClient';
  import { t } from '../../features/locale/language';
  import { Button, toasts } from '../../lib/ui';
  import { useWorkspace } from '../shell/context';
  import TailAdd from './TailAdd.svelte';
  import TailSteps from './TailSteps.svelte';
  import TailStrip from './TailStrip.svelte';
  import { changedFiles } from './changedFiles';
  import { plannedSteps, planInput, prepareTail, tailDraft, type TailContext } from './tailDraft.svelte';
  import { freshStep, plannedFrom } from './tailPlan';
  import { TAIL_ERROR_COPY, tailErrorCopy, tails } from './tails.svelte';
  import { stepText } from './tailText';
  import { TailOperationError } from '../../host-api/tailClient';

  /** Above the composer: the steps at work, "Finish" for an answer that changed files, or the offer to keep the steps. */
  interface Props {
    snapshot: SessionSnapshot;
    /** The chat takes messages now. */
    writable: boolean;
  }
  let { snapshot, writable }: Props = $props();
  const store = useWorkspace();
  const id = $derived(snapshot.session.id);
  const workspaceId = $derived(snapshot.session.workspaceId);

  $effect(() => {
    untrack(() => void tails.start());
  });
  const tail = $derived(tails.get(id));
  const project = $derived(tails.project(workspaceId));
  // A finished tail may have made the project's habit: it is read again then.
  const ended = $derived(tail?.state === 'done' ? tail.startedAt : undefined);
  $effect(() => {
    const project = workspaceId;
    const again = ended !== undefined;
    untrack(() => void tails.loadProject(project, again));
  });

  const idle = $derived(writable && snapshot.session.status === 'idle' && snapshot.approvals.length === 0);
  const offer = $derived(idle && (tail === undefined || tail.state === 'done') ? project?.offer : undefined);
  const finishable = $derived(idle && tail === undefined && !offer && snapshot.session.turnV1?.phase !== 'failed' && changedFiles(snapshot.blocks));

  let finishing = $state(false);
  let busy = $state(false);
  $effect(() => {
    if (!finishable) finishing = false;
  });
  const context = $derived<TailContext>({
    scope: `finish:${id}`, sessionId: id, workspaceId, text: '',
    harness: snapshot.session.harness, provider: snapshot.session.model?.provider ?? undefined, harnesses: store.catalog.harnesses,
  });

  async function finish(): Promise<void> {
    await tails.loadProject(workspaceId);
    const draft = tailDraft(context.scope);
    const known = project?.last ?? project?.always;
    draft.clear();
    if (known) for (const step of known) draft.set(step.kind, plannedFrom(step));
    else {
      const input = planInput(context);
      if (input.checks.length) draft.set('check', freshStep('check', input, ''));
      draft.set('review', freshStep('review', input, ''));
    }
    finishing = true;
  }

  async function start(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      const steps = await prepareTail(context);
      if (steps) await tails.begin(id, steps, 'now');
      finishing = false;
    } catch (cause) {
      toasts.error($t(cause instanceof TailOperationError ? TAIL_ERROR_COPY[cause.code] : cause instanceof Error ? cause.message : TAIL_ERROR_COPY.unavailable));
    } finally {
      busy = false;
    }
  }

  async function answer(yes: boolean): Promise<void> {
    if (!offer) return;
    try {
      if (yes) await tails.always(workspaceId, offer);
      else await tails.mute(workspaceId, offer);
    } catch (cause) {
      toasts.error($t(tailErrorCopy(cause)));
    }
  }
</script>

{#if tail}
  <TailStrip {tail} />
{/if}
{#if offer}
  <div class="row" role="group" aria-label={$t('Always in this project')}>
    <span class="row__text">{$t('Always do this here: {0}?', [offer.map((step) => stepText(step, $t)).join(' › ')])}</span>
    <Button size="sm" onclick={() => void answer(true)}>{$t('Always')}</Button>
    <Button size="sm" variant="ghost" onclick={() => void answer(false)}>{$t('No')}</Button>
  </div>
{:else if finishable}
  <div class="row" class:row--open={finishing}>
    {#if finishing}
      <div class="row__steps"><TailSteps {context} disabled={busy} /></div>
      <TailAdd {context} disabled={busy} />
      <Button size="sm" variant="primary" loading={busy} disabled={plannedSteps(context).length === 0} onclick={() => void start()}>{$t('Start')}</Button>
      <Button size="sm" variant="ghost" onclick={() => (finishing = false)}>{$t('Cancel')}</Button>
    {:else}
      <Button size="sm" variant="ghost" onclick={() => void finish()}>{$t('Check and finish…')}</Button>
    {/if}
  </div>
{/if}

<style>
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    min-width: 0;
    font-size: var(--piui-text-sm);
  }
  .row--open { padding: 6px; border: 1px solid var(--piui-border-subtle); border-radius: var(--piui-radius-md); background: var(--piui-surface-1); }
  .row__text { flex: 1; min-width: 0; color: var(--piui-text-muted); overflow-wrap: anywhere; }
  .row__steps { flex: 1; min-width: 200px; }
  .row__steps :global(.steps) { padding: 0; }
</style>
