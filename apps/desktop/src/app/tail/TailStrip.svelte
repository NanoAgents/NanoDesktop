<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import CircleCheck from '@lucide/svelte/icons/circle-check';
  import Clock from '@lucide/svelte/icons/clock';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import Pause from '@lucide/svelte/icons/pause';
  import Play from '@lucide/svelte/icons/play';
  import Square from '@lucide/svelte/icons/square';
  import X from '@lucide/svelte/icons/x';
  import type { TailReviewStateV1, TailV1 } from '../../../../../contracts/chat-tail-v1';
  import MarkdownContent from '../../components/MarkdownContent.svelte';
  import { language, t } from '../../features/locale/language';
  import { Badge, Button, IconButton, Spinner, toasts } from '../../lib/ui';
  import { openLinkInHost } from '../chat/openChatLink';
  import HarnessMark from '../shell/HarnessMark.svelte';
  import { useWorkspace } from '../shell/context';
  import { tailErrorCopy, tails, type TailAction } from './tails.svelte';
  import { requestNumber, resumeLabel, reviewerName, stepMark, stepText, tailStatus } from './tailText';

  /** The steps after the answer, on one line; what reviewers said and what the command printed open under it. */
  interface Props {
    tail: TailV1;
  }
  let { tail }: Props = $props();
  const store = useWorkspace();

  const time = (iso: string): string => new Date(iso).toLocaleTimeString($language === 'ru' ? 'ru-RU' : 'en-US', { hour: '2-digit', minute: '2-digit' });
  const status = $derived(tailStatus(tail, $t, time));
  const waiting = $derived(tail.state === 'needs-you');
  const ended = $derived(tail.state === 'done' || tail.state === 'stopped');
  const spins = $derived(tail.state === 'running' && tail.activity !== 'limit');
  const reviews = $derived(tail.reviews.filter((review) => review.sessionId !== undefined || review.text !== undefined));
  const hasDetails = $derived(reviews.length > 0 || Boolean(tail.check?.output));
  const deploy = $derived(tail.reason === 'deploy' ? tail.steps.find((step) => step.kind === 'deploy') : undefined);
  /** The decision needs the text itself. */
  const needed = $derived(tail.reason === 'remarks-left' || tail.reason === 'check-failed');
  let opened = $state<boolean | undefined>();
  const open = $derived(hasDetails && (opened ?? needed));

  const REVIEW: Readonly<Record<TailReviewStateV1, { label: string; tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' }>> = {
    waiting: { label: 'Waiting', tone: 'neutral' },
    running: { label: 'Reading', tone: 'accent' },
    approved: { label: 'Approved', tone: 'success' },
    remarks: { label: 'Remarks', tone: 'warning' },
    failed: { label: 'Failed', tone: 'danger' },
  };

  let busy = $state<TailAction | undefined>();
  async function act(action: TailAction): Promise<void> {
    if (busy) return;
    busy = action;
    try {
      await tails.act(tail.sessionId, action);
      // Stopped by hand: there is nothing left to read here.
      if (action === 'stop') await tails.act(tail.sessionId, 'dismiss');
    } catch (cause) {
      toasts.error($t(tailErrorCopy(cause)));
    } finally {
      busy = undefined;
    }
  }
</script>

<section class="tail" class:tail--ask={waiting} class:tail--done={tail.state === 'done'} aria-label={$t('After the answer')}>
  <div class="line">
    <span class="mark" aria-hidden="true">
      {#if spins}<Spinner size={13} />{:else if tail.state === 'done'}<CircleCheck size={15} />{:else if waiting}<CircleAlert size={15} />{:else if tail.state === 'paused'}<Pause size={14} />{:else}<Clock size={14} />{/if}
    </span>
    <strong role="status">{status}</strong>
    <ol class="chain">
      {#each tail.steps as step, index (step.kind)}
        {@const mark = stepMark(tail, index)}
        {#if index > 0}<li class="chain__gap" aria-hidden="true"><ChevronRight size={12} /></li>{/if}
        <li class="step step--{mark}" aria-current={mark === 'current' ? 'step' : undefined}>
          {#if mark === 'done'}<Check size={12} aria-label={$t('Done')} />{/if}
          <span class:step__code={step.kind === 'check'} title={stepText(step, $t)}>{stepText(step, $t)}</span>
          {#if step.kind === 'review' && mark === 'current' && tail.round > 1}<small>{$t('round {0}', [tail.round])}</small>{/if}
        </li>
      {/each}
    </ol>
    <span class="actions">
      {#if tail.url}
        {@const url = tail.url}
        <Button size="sm" variant={tail.state === 'done' ? 'primary' : 'ghost'} onclick={() => void openLinkInHost(url)}>
          {#snippet leading()}<ExternalLink />{/snippet}
          {requestNumber(url) ? $t('Pull request #{0}', [requestNumber(url)]) : $t('Pull request')}
        </Button>
      {/if}
      {#if waiting}
        <!-- An answer in the chat goes on by itself. -->
        {#if tail.reason !== 'question'}
          <Button size="sm" variant="primary" loading={busy === 'resume' || busy === 'approve'} disabled={store.safeMode} onclick={() => void act(tail.reason === 'deploy' ? 'approve' : 'resume')}>{$t(resumeLabel(tail))}</Button>
        {/if}
        <Button size="sm" variant="ghost" loading={busy === 'stop'} disabled={store.safeMode} onclick={() => void act('stop')}>{$t('Finish here')}</Button>
      {:else if tail.state === 'paused'}
        <Button size="sm" loading={busy === 'resume'} disabled={store.safeMode} onclick={() => void act('resume')}>
          {#snippet leading()}<Play />{/snippet}{$t('Continue')}
        </Button>
        <IconButton size="sm" label={$t('Stop the next steps')} disabled={store.safeMode} onclick={() => void act('stop')}><Square /></IconButton>
      {:else if ended}
        <IconButton size="sm" label={$t('Dismiss')} disabled={store.safeMode} onclick={() => void act('dismiss')}><X /></IconButton>
      {:else}
        <IconButton size="sm" label={$t('Pause the next steps')} disabled={store.safeMode} onclick={() => void act('pause')}><Pause /></IconButton>
        <IconButton size="sm" label={$t('Stop the next steps')} disabled={store.safeMode} onclick={() => void act('stop')}><Square /></IconButton>
      {/if}
      {#if hasDetails}
        <IconButton size="sm" label={open ? $t('Hide details') : $t('Show details')} aria-expanded={open} onclick={() => (opened = !open)}><span class="turn" class:turn--open={open}><ChevronDown /></span></IconButton>
      {/if}
    </span>
  </div>
  {#if deploy?.kind === 'deploy'}<p class="deploy">{deploy.text}</p>{/if}
  {#if open}
    <div class="details">
      {#if tail.check?.output}
        <!-- svelte-ignore a11y_no_noninteractive_tabindex (A scrollable region has to be reachable by keyboard.) -->
        <pre class:bad={!tail.check.ok} tabindex="0" aria-label={$t('Command output')}>{tail.check.output}</pre>
      {/if}
      {#each reviews as review, index (index)}
        <article>
          <header>
            <HarnessMark kind={review.reviewer.harness} size={16} />
            <b>{reviewerName(review.reviewer)}</b>
            <Badge tone={REVIEW[review.state].tone}>{$t(REVIEW[review.state].label)}</Badge>
            {#if review.sessionId}
              {@const chat = review.sessionId}
              <Button size="sm" variant="ghost" onclick={() => void store.openSession(chat)}>{$t('Open chat')}</Button>
            {/if}
          </header>
          {#if review.text}<MarkdownContent source={review.text} compact={true} />{/if}
        </article>
      {/each}
    </div>
  {/if}
</section>

<style>
  .tail {
    display: grid;
    gap: 6px;
    min-width: 0;
    /* Long step names wrap here; they never widen the chat. */
    contain: inline-size;
    padding: 6px 6px 6px 12px;
    border: 1px solid var(--piui-border-subtle);
    border-radius: var(--piui-radius-md);
    background: var(--piui-surface-1);
    font-size: var(--piui-text-sm);
  }
  .tail--ask { border-color: var(--piui-warning-border); }
  .line { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-width: 0; }
  .mark { display: inline-flex; justify-content: center; flex: none; width: 16px; color: var(--piui-text-muted); }
  .tail--ask .mark { color: var(--piui-warning); }
  .tail--done .mark { color: var(--piui-success); }
  strong { font-weight: var(--piui-weight-medium); overflow-wrap: anywhere; }
  .chain { display: flex; flex: 1 1 240px; flex-wrap: wrap; align-items: center; gap: 4px; min-width: 0; margin: 0; padding: 0; color: var(--piui-text-muted); list-style: none; }
  .chain__gap { display: inline-flex; color: var(--piui-text-faint); }
  .step { display: inline-flex; align-items: center; gap: 4px; min-width: 0; max-width: 100%; }
  .step > span { overflow: hidden; max-width: 240px; text-overflow: ellipsis; white-space: nowrap; }
  .step__code { font-family: var(--piui-font-mono); font-size: var(--piui-text-xs); }
  .step--done :global(svg) { flex: none; color: var(--piui-success); }
  .step--current { color: var(--piui-text); }
  .step--waiting { color: var(--piui-text-faint); }
  small { font-size: var(--piui-text-xs); }
  .actions { display: inline-flex; align-items: center; gap: 2px; margin-left: auto; }
  .turn { display: inline-flex; transition: transform var(--piui-duration-fast) var(--piui-ease-out); }
  .turn--open { transform: rotate(180deg); }
  .deploy { margin: 0 0 4px 24px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .details { display: grid; gap: var(--piui-space-3); max-height: min(320px, 40vh); padding: var(--piui-space-2) var(--piui-space-2) var(--piui-space-2) 24px; overflow: auto; border-top: 1px solid var(--piui-border-subtle); }
  pre { max-height: 160px; margin: 0; padding: var(--piui-space-2) var(--piui-space-3); overflow: auto; border-radius: var(--piui-radius-sm); background: var(--piui-code-surface); font-family: var(--piui-font-mono); font-size: var(--piui-text-xs); white-space: pre-wrap; }
  pre.bad { box-shadow: inset 2px 0 var(--piui-danger); }
  article { display: grid; gap: 4px; min-width: 0; }
  header { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  header b { font-weight: var(--piui-weight-medium); }
  @media (prefers-reduced-motion: reduce) { .turn { transition: none; } }
</style>
