<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import type { NanoCloudCaseCardV1 } from '../../../../../contracts/nano-cloud-cases-v1';
  import type { WorkStatusV1 } from '../../../../../contracts/work-status-v1';
  import { language, t } from '../../features/locale/language';
  import { Button, EmptyState, IconButton, Skeleton } from '../../lib/ui';
  import CaseFact from '../../shared/work/CaseFact.svelte';
  import WorkStatus from '../../shared/work/WorkStatus.svelte';
  import type { WorkLocationStore } from '../location/locationStore.svelte';
  import { CaseFeed } from './caseFeed.svelte';
  import CaseDecision from './CaseDecision.svelte';
  import CaseDocuments from './CaseDocuments.svelte';
  import CaseRows from './CaseRows.svelte';
  import CaseRecovery from './CaseRecovery.svelte';
  import CaseWorkCreate from './CaseWorkCreate.svelte';
  import CaseWorkFeed from './CaseWorkFeed.svelte';
  import CaseKnowledge from './CaseKnowledge.svelte';

  let { owner, workspaceName }: { owner: WorkLocationStore; workspaceName: string | undefined } = $props();
  // The enclosing shell keys the entire pane by cloudOwnerGeneration.
  const feed = untrack(() => new CaseFeed(owner));
  const detail = $derived(feed.detail);
  const live = $derived(feed.live);
  const locked = $derived(feed.opening || feed.writing);
  const isWork = (item: NanoCloudCaseCardV1) => item.kind === 'work';
  const needsDecision = (item: NanoCloudCaseCardV1) => !isWork(item) && item.canDecide && item.state === 'review';
  const decisionCards = $derived(feed.cards.filter(needsDecision));
  const otherCards = $derived(feed.cards.filter((item) => !needsDecision(item)));
  let heading = $state<HTMLElement>();

  function responsibility(item: NanoCloudCaseCardV1, untilUtc: string | null | undefined = undefined): string {
    return item.responsibility === 'substitute' || untilUtc != null
      ? 'Responsible: you (temporary replacement)'
      : 'Responsible: you';
  }

  function restoreFocus() {
    const active = document.activeElement;
    if (active === document.body || heading?.closest('section')?.contains(active)) {
      void tick().then(() => heading?.focus());
    }
  }

  onMount(() => feed.mount(restoreFocus));

  async function navigate(id: string | undefined = undefined) {
    await feed.refresh(id);
    await tick();
    heading?.focus();
  }

  // "Open" alone is the shared button verb ("Открыть"); the case state has its own catalog key.
  const OPEN_STATE = 'Open (case state)';

  const label = (state: string) => {
    switch (state) {
      case 'open': return OPEN_STATE;
      case 'queued': return 'Queued';
      case 'running': return 'Running';
      case 'review': return 'Needs review';
      case 'stopped': return 'Stopped';
      case 'failed': return 'Failed';
      case 'approved': return 'Approved';
      case 'returned': return 'Returned for revision';
      default: return 'Check status in the web app';
    }
  };

  /** The translated state; untranslated, the case-state key reads "Open". */
  function stateText(state: string): string {
    const text = $t(label(state));
    return text === OPEN_STATE ? 'Open' : text;
  }

  const activity = (action: string) => {
    switch (action) {
      case 'created': return 'Case created';
      case 'entry-added': return 'Entry added';
      case 'started': return 'Calculation started';
      case 'draft-ready': return 'Draft ready for review';
      case 'approve': return 'Approved';
      case 'reject': return 'Returned for revision';
      case 'transfer': return 'Case handed over';
      case 'return': return 'Case returned to its owner';
      case 'access-changed': return 'Access updated';
      case 'stop': return 'Stopped';
      case 'retry': return 'Calculation requested again';
      case 'replace': return 'Source files updated';
      case 'comment': return 'Comment added';
      case 'publish': return 'Published';
      case 'unpublish': return 'Publication withdrawn';
      default: return 'Case updated';
    }
  };

  function status(state: string): WorkStatusV1 {
    const states: Record<string, WorkStatusV1['state']> = {
      open: 'idle', queued: 'pending', running: 'running', review: 'review', stopped: 'stopped',
      failed: 'failed', approved: 'completed', returned: 'waiting',
    };
    return { host: 'managed', state: Object.hasOwn(states, state) ? states[state]! : 'unknown', dependency: 'unknown' };
  }

  function date(value: string): string {
    const instant = new Date(value);
    return Number.isFinite(instant.getTime()) ? instant.toLocaleString($language, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
  }

</script>

<section class="cases" aria-labelledby="case-heading">
  <header>
    {#if detail}
      <IconButton label={$t('Company cases')} onclick={() => void navigate()} disabled={locked}><ArrowLeft size={16} /></IconButton>
    {/if}
    <div>
      {#if workspaceName}<p>{workspaceName}</p>{/if}
      <h1 id="case-heading" bind:this={heading} tabindex="-1">{detail?.card.title ?? $t('Company cases')}</h1>
    </div>
    <IconButton label={$t('Refresh cases')} disabled={feed.loading || locked} onclick={() => void feed.refresh(detail?.card.id)}><RefreshCw size={16} /></IconButton>
  </header>
  {#if feed.writing}<p role="status">{$t('Waiting for the server…')}</p>{/if}
  {#if feed.notice}<p role="status">{$t(feed.notice)}</p>{/if}
  {#if feed.connection}<p role="status">{$t(feed.connection)}</p>{/if}
  {#if feed.journalIssue}<p role="alert">{$t('Could not update the local request record. Check the case before continuing.')}</p>{/if}
  {#if feed.recovered && feed.cards.some((card) => card.id === feed.recovered?.caseId)}
    {@const recovered = feed.recovered}
    <Button size="sm" disabled={locked || feed.loading} onclick={() => void navigate(recovered.caseId)}>{$t('Open confirmed case')}</Button>
  {/if}
  {#if !feed.writing}
    {#each feed.pending as entry (entry.requestId)}
      <CaseRecovery {entry} {feed} />
    {/each}
  {/if}
  {#if feed.loading}
    <div role="status" aria-label={$t('Reading Nano Cloud…')}><Skeleton lines={5} /></div>
  {:else if feed.issue}
    <p role="alert">{$t(feed.issue)}</p>
    <Button size="sm" onclick={() => void navigate()}>{$t('Refresh cases')}</Button>
  {:else if detail}
    {@const current = detail}
    {#if isWork(current.card)}
      {@const workUntil = feed.workFeed?.untilUtc ?? live?.untilUtc}
      <div class="facts">
        <p>{$t('Work case')} · {stateText(current.card.state)} · {$t(responsibility(current.card, workUntil))}</p>
        <Button variant="secondary" loading={feed.opening}
          disabled={feed.writing} onclick={() => void feed.openInCloud(current.card.id)}>
          <ExternalLink size={15} />{$t('Open case in Nano Cloud')}
        </Button>
      </div>
      {#if workUntil}<p>{$t('Temporary access until {0}', [date(workUntil)])}</p>{/if}
      {#if feed.workFeed?.scope === 'restricted'}
        <p>{$t('Only the responsible person sees entries and files. Restricted cases cannot be handed over.')}</p>
      {:else if feed.workFeed?.isSubstitute}
        <p>{$t('To return this case to its owner, open it in Nano Cloud.')}</p>
      {:else}
        <p>{$t('Handover and withdrawal are available in Nano Cloud.')}</p>
      {/if}
      {#if live && feed.knowledge}
        {#key [live.card.id, live.card.revision, live.deskVersion].join('/')}
          <CaseKnowledge {feed} view={live} seed={{ question: live.card.title, service: null, onDate: null }} />
        {/key}
      {/if}
      {#if live && feed.desk && feed.workFeed}
        {#key [live.card.id, live.deskVersion].join('/')}
          <CaseWorkFeed {feed} desk={feed.desk} view={live} workFeed={feed.workFeed} />
        {/key}
      {:else}
        <h2>{$t('Case history')}</h2>
        <ol>
          {#each current.history as item, index}
            <li>
              <span>{$t(activity(item.action))}
                {#if live?.history[index]?.note}<span class="note">{live.history[index]?.note}</span>{/if}
              </span>
              <small>{$t('Revision {0}', [item.revision])} · {date(item.atUtc)}</small>
            </li>
          {/each}
        </ol>
      {/if}
    {:else}
      <div class="facts">
        {#if live && feed.confirmed && live.card.state === 'running' && live.card.independent}
          <p role="status"><strong>{$t('The server is running this reconciliation. It no longer needs your computer.')}</strong></p>
        {:else if live && feed.confirmed && (live.card.state === 'review' || live.card.state === 'approved') && live.summary}
          <p role="status">{$t('The result is on the server. You can continue on another device.')}</p>
        {:else if live && (live.card.state === 'running' || live.card.state === 'queued')}
          <p role="status">{$t('Checking the server. Keep your computer on for now.')}</p>
        {:else}
          <WorkStatus status={status(current.card.state)} />
        {/if}
        <p>{$t('Revision {0}', [current.card.revision])} · {stateText(current.card.state)} · {$t(responsibility(current.card, live?.untilUtc))}</p>
        {#if live}<CaseDecision {feed} view={live} kind="control" />{/if}
        <Button variant={!live && current.card.canDecide ? 'primary' : 'secondary'} loading={feed.opening}
          disabled={feed.writing} onclick={() => void feed.openInCloud(current.card.id)}>
          <ExternalLink size={15} />{$t(!live && current.card.canDecide ? 'Review in Nano Cloud' : 'Open case in Nano Cloud')}
        </Button>
      </div>
      {#if live?.untilUtc}<p>{$t('Temporary access until {0}', [date(live.untilUtc)])}</p>{/if}
      {#if current.question}<CaseFact fact={{ kind: 'decision', question: current.question }} language={$language} />{/if}
      {#if current.summary}
        {@const report = current.summary}
        <h2>{$t('Reconciliation')}</h2>
        <CaseFact
          fact={{
            kind: 'result', billed: report.billed, verifiedBilled: report.verifiedBilled,
            expected: report.expected, difference: report.difference,
            currency: report.currency, unresolved: report.unresolved,
          }}
          language={$language}
        />
      {/if}
      {#if live}
        {#if live.summary}<CaseFact fact={{ kind: 'cost', credits: live.credits }} language={$language} />{/if}
        {#key [live.card.id, live.card.revision, live.deskVersion].join('/')}
          {#if live.rows?.length}<CaseRows {feed} view={live} />{/if}
          {#key live.decisionId}<CaseDecision {feed} view={live} kind="decision" />{/key}
        {/key}
      {/if}
      {#if current.receiptId}<CaseFact fact={{ kind: 'receipt', receipt: current.receiptId }} language={$language} />{/if}
      {#if current.files.length}
        <h2>{$t('Case files')}</h2>
        <ul>
          {#each current.files as file, index (live ? file.id : index)}
            <li>
              <CaseFact fact={{ kind: 'file', name: file.name, revision: file.revision }} language={$language} />
              {#if live && ['report', 'invoices', 'tariffs'].includes(file.kind)}
                {@const snapshot = live}
                <Button size="sm" disabled={feed.writing || !!feed.saving} loading={feed.saving === file.id}
                  aria-label={$t('Save {0}', [file.name])} onclick={() => void feed.save(snapshot, file)}>{$t('Save')}</Button>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
      {#if live && feed.desk && live.actions.includes('replace')}
        {#key [live.card.id, live.card.revision, live.deskVersion, live.card.state, live.decisionId].join('/')}
          <CaseDocuments {feed} desk={feed.desk} view={live} />
        {/key}
      {/if}
      <h2>{$t('Case history')}</h2>
      {#if live}
        {#key [live.card.id, live.card.revision, live.deskVersion].join('/')}<CaseDecision {feed} view={live} kind="comment" />{/key}
      {/if}
      <ol>
        {#each current.history as item, index}
          <li>
            <span>{$t(activity(item.action))}
              {#if live?.history[index]?.note}<span class="note">{live.history[index]?.note}</span>{/if}
            </span>
            <small>{$t('Revision {0}', [item.revision])} · {date(item.atUtc)}</small>
          </li>
        {/each}
      </ol>
    {/if}
  {:else}
    {#if feed.workCases && feed.desk?.canCreateWork}
      {#key feed.desk.deskVersion}<CaseWorkCreate {feed} desk={feed.desk} />{/key}
    {/if}
    {#if feed.desk?.canCreate}
      {#key feed.desk.deskVersion}<CaseDocuments {feed} desk={feed.desk} view={undefined} />{/key}
    {/if}
    {#if feed.cards.length === 0}
      <EmptyState title={$t('No company cases available')} />
    {:else}
      {#if decisionCards.length > 0}
        <section class="group group--decision" aria-labelledby="cases-decision-heading">
          <h2 id="cases-decision-heading">{$t('Awaiting your decision')} · {decisionCards.length}</h2>
          <ul>
            {#each decisionCards as item (item.id)}
              <li>
                <button type="button" onclick={() => void navigate(item.id)} disabled={locked}>
                  <span class="card-info">
                    <strong>{item.title}</strong>
                    {#if item.question}<small class="question">{item.question}</small>{/if}
                    <small>{$t(responsibility(item))} · {stateText(item.state)} · {date(item.updatedAtUtc)}</small>
                  </span>
                  <span class="decision-action">{$t('Review decision')}</span>
                  <ChevronRight size={16} />
                </button>
              </li>
            {/each}
          </ul>
        </section>
      {/if}
      {#if otherCards.length > 0}
        <section class="group" aria-labelledby={decisionCards.length > 0 ? 'cases-other-heading' : undefined}>
          {#if decisionCards.length > 0}
            <h2 id="cases-other-heading">{$t('My cases')} · {otherCards.length}</h2>
          {/if}
          <ul>
            {#each otherCards as item (item.id)}
              <li>
                <button type="button" onclick={() => void navigate(item.id)} disabled={locked}>
                  <span class="card-info">
                    <strong>{item.title}</strong>
                    <small>{isWork(item) ? `${$t('Work case')} · ` : ''}{$t(responsibility(item))} · {stateText(item.state)} · {date(item.updatedAtUtc)}</small>
                  </span>
                  <ChevronRight size={16} />
                </button>
              </li>
            {/each}
          </ul>
        </section>
      {/if}
    {/if}
  {/if}
</section>

<style>
  .cases {
    height: 100%;
    overflow-y: auto;
    width: min(100%, 780px);
    margin-inline: auto;
    box-sizing: border-box;
    padding: var(--piui-space-5);
    overflow-wrap: anywhere;
  }
  header, .facts, li, button { display: flex; align-items: center; gap: var(--piui-space-3); }
  header { margin-bottom: var(--piui-space-4); }
  header div, li > span, .card-info { flex: 1; min-width: 0; }
  h1, h2, p { margin: 0; }
  h1 { font-size: var(--piui-text-xl); }
  h2 { margin-top: var(--piui-space-6); font-size: var(--piui-text-md); }
  small, p { display: block; color: var(--piui-text-muted); font-size: var(--piui-text-sm); }
  .group--decision {
    padding: var(--piui-space-3);
    margin-top: var(--piui-space-3);
    border: 1px solid var(--piui-warning-border);
    border-radius: var(--piui-radius-md);
    background: var(--piui-warning-surface);
  }
  .group--decision h2 { margin-top: 0; color: var(--piui-warning-text); }
  .question { color: var(--piui-text); margin-top: var(--piui-space-1); }
  .decision-action {
    flex: none;
    color: var(--piui-accent);
    font-size: var(--piui-text-sm);
    font-weight: var(--piui-weight-medium);
    white-space: nowrap;
  }
  .note { display: block; white-space: pre-wrap; margin-top: var(--piui-space-1); }
  .facts, li { flex-wrap: wrap; }
  .facts > p { margin-right: auto; }
  ol, ul { list-style: none; padding: 0; }
  li { border-bottom: 1px solid var(--piui-border); padding: var(--piui-space-2) 0; }
  button { width: 100%; color: inherit; background: transparent; padding: var(--piui-space-2); border: 0; border-radius: var(--piui-radius-sm); text-align: left; }
  button:hover { background: var(--piui-hover); }
  button:focus-visible { outline: 2px solid var(--piui-focus); }
</style>
