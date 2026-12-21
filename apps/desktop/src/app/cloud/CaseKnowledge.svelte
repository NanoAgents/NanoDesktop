<script lang="ts">
  /**
   * Confirmed company sources for the open case (`businesssources` 1). The
   * question is prefilled from the case and sent only on an explicit click;
   * the server searches without a model (0 credits). Nothing is stored: the
   * parent keys this pane by case, revision and line, and every owner change
   * unmounts it. Source texts are untrusted material and render as plain text.
   */
  import { onDestroy, tick, untrack } from 'svelte';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import type { CaseView } from '../../../../../contracts/nano-cloud-cases-v2';
  import type { SourceAccess, SourceBundle, SourceScope, VerifiedSource } from '../../../../../contracts/nano-cloud-sources-v1';
  import { language, t } from '../../features/locale/language';
  import { Button } from '../../lib/ui';
  import { CaseFailure } from '../../host-api/nanoCloudCasesV2';
  import { nanoCloudError } from '../../host-api/nanoCloudErrors';
  import { caseMoney } from '../../shared/work/caseFact';
  import { describeCaseProblem, type CaseFeed } from './caseFeed.svelte';

  type Seed = { readonly question: string; readonly service: string | null; readonly onDate: string | null };
  let { feed, view, seed }: { feed: CaseFeed; view: CaseView; seed: Seed } = $props();

  const lostOwner = ['stale-fence', 'workspace-not-found', 'profile-unavailable', 'sign-in-required', 'device-revoked'];
  let expanded = $state(false);
  let busy = $state(false);
  let closed = $state(false);
  let access = $state.raw<SourceAccess>();
  let bundle = $state.raw<SourceBundle>();
  let opened = $state.raw<VerifiedSource>();
  let checkedOn = $state<string>();
  let issue = $state<string>();
  let question = $state(untrack(() => seed.question));
  let scopes = $state.raw<readonly SourceScope[]>([]);
  let confirmed = $state(false);
  let bound = $state.raw(untrack(() => view));
  let root = $state<HTMLElement>();
  let questionField = $state<HTMLTextAreaElement>();
  let answerRegion = $state<HTMLElement>();
  let place = $state<HTMLElement>();
  let checkAccessButton = $state<HTMLButtonElement | null>(null);
  let verifyButton = $state<HTMLButtonElement | null>(null);
  let sequence = 0;

  const needsConsent = $derived(scopes.some((scope) => scope !== 'published'));
  const canAsk = $derived(!busy && !feed.writing && !!access && !!question.trim() && [...question].length <= 1000
    && scopes.length > 0 && (!needsConsent || confirmed));

  function scopeLabel(scope: SourceScope): string {
    switch (scope) {
      case 'published': return 'Department publications';
      case 'department': return 'Department rows';
      case 'documents': return 'Department documents';
      case 'cases': return 'My approved reconciliations';
      case 'sources': return 'My tariffs and invoices';
      default: { const never: never = scope; return never; }
    }
  }

  function discrepancyStatus(code: string): string {
    switch (code) {
      case 'over': return 'Above the rate';
      case 'under': return 'Below the rate';
      case 'match': return 'Matches the rate';
      case 'ambiguous': return 'Multiple rates';
      case 'unknown': return 'Missing rate';
      default: return 'Needs review';
    }
  }

  function money(value: string | null, currency: string): string {
    return value === null ? '—' : caseMoney(value, currency, $language);
  }

  function signedMoney(value: string | null, currency: string): string {
    if (value === null) return '—';
    const formatted = caseMoney(value, currency, $language);
    return value.startsWith('-') || /^0(?:\.0+)?$/.test(value) ? formatted : `+${formatted}`;
  }

  /** Same case, revision, role and desk version; a quiet comment refresh keeps them intact. */
  function sameSnapshot(before: CaseView, live: CaseView | undefined): boolean {
    return !!live
      && live.card.id === before.card.id
      && live.card.revision === before.card.revision
      && live.card.kind === before.card.kind
      && live.card.state === before.card.state
      && live.card.responsibility === before.card.responsibility
      && live.deskVersion === before.deskVersion
      && live.untilUtc === before.untilUtc;
  }

  function restoreFocus(pick: () => HTMLElement | null | undefined = () => undefined) {
    void tick().then(() => {
      const active = document.activeElement;
      if (!root || (active !== null && active !== document.body)) return;
      const target = pick();
      (target?.isConnected ? target : root).focus();
    });
  }

  function clearAnswer() {
    bundle = undefined;
    opened = undefined;
    checkedOn = undefined;
  }

  function resetAccess() {
    access = undefined;
    scopes = [];
  }

  function staleCase() {
    clearAnswer();
    resetAccess();
    confirmed = false;
    issue = 'The case updated. Check access and search again.';
    restoreFocus(() => checkAccessButton);
  }

  function collapse() {
    ++sequence;
    busy = false;
    resetAccess();
    clearAnswer();
    confirmed = false;
    issue = undefined;
  }

  /** Errors never name a foreign source, person or workspace; owner loss closes the pane. */
  function refuse(error: unknown, before: CaseView) {
    const code = error instanceof CaseFailure ? error.code : nanoCloudError(error).code;
    clearAnswer();
    confirmed = false;
    if (lostOwner.includes(code)) { feed.problem(error, before); return; }
    switch (code) {
      case 'feature-unavailable':
      case 'scope-missing':
        closed = true;
        resetAccess();
        issue = 'Company sources are unavailable for this profile.';
        break;
      case 'not-found':
        resetAccess();
        issue = 'The source or area is unavailable, or its revision changed. Check access and search again.';
        break;
      case 'case-changed':
        resetAccess();
        issue = 'Permissions or revisions changed. The answer is hidden. Check access and search again.';
        break;
      case 'invalid':
      case 'invalid-case': issue = 'Check the question and the confirmation.'; break;
      default: issue = describeCaseProblem(error);
    }
    restoreFocus(() => checkAccessButton);
  }

  async function loadAccess() {
    const client = feed.sourcesClient;
    const before = view;
    if (!client || busy) return;
    const issued = ++sequence;
    busy = true;
    issue = undefined;
    try {
      const next = await client.access();
      if (issued !== sequence) return;
      if (!sameSnapshot(before, feed.live)) { staleCase(); return; }
      const changed = !!access && (access.policyVersion !== next.policyVersion || access.documentStamp !== next.documentStamp
        || access.deskVersion !== next.deskVersion || access.today !== next.today);
      access = next;
      const kept = scopes.filter((scope) => next.allowedScopes.includes(scope));
      scopes = kept.length ? kept : [...next.allowedScopes];
      if (changed) { clearAnswer(); confirmed = false; }
      restoreFocus(() => questionField);
    } catch (error) {
      if (issued === sequence) refuse(error, before);
    } finally {
      if (issued === sequence) busy = false;
    }
  }

  async function toggle() {
    if (expanded) { expanded = false; collapse(); return; }
    expanded = true;
    await loadAccess();
  }

  function toggleScope(scope: SourceScope, on: boolean) {
    scopes = on ? [...scopes.filter((item) => item !== scope), scope] : scopes.filter((item) => item !== scope);
    confirmed = false;
    clearAnswer();
  }

  async function ask() {
    const client = feed.sourcesClient;
    const before = view;
    const basis = access;
    if (!client || !canAsk || !basis) return;
    const issued = ++sequence;
    busy = true;
    issue = undefined;
    clearAnswer();
    try {
      const result = await client.answer({
        question: question.trim(), scopes: [...scopes], selected: [], service: seed.service, onDate: seed.onDate,
        policyVersion: basis.policyVersion, documentStamp: basis.documentStamp, confirmed: needsConsent && confirmed,
      });
      if (issued !== sequence) return;
      if (!sameSnapshot(before, feed.live)) { staleCase(); return; }
      bundle = result;
      checkedOn = result.today;
      restoreFocus(() => answerRegion);
    } catch (error) {
      if (issued === sequence) refuse(error, before);
    } finally {
      if (issued === sequence) busy = false;
    }
  }

  async function verify() {
    const client = feed.sourcesClient;
    const before = view;
    const shown = bundle;
    if (!client || busy || !shown) return;
    const issued = ++sequence;
    busy = true;
    issue = undefined;
    try {
      const result = await client.verify(shown);
      if (issued !== sequence) return;
      if (!sameSnapshot(before, feed.live)) { staleCase(); return; }
      if (bundle !== shown) return;
      access = result;
      const kept = scopes.filter((scope) => result.allowedScopes.includes(scope));
      scopes = kept.length ? kept : [...result.allowedScopes];
      checkedOn = result.today;
      restoreFocus(() => verifyButton);
    } catch (error) {
      if (issued === sequence) refuse(error, before);
    } finally {
      if (issued === sequence) busy = false;
    }
  }

  async function openSource(item: VerifiedSource) {
    const client = feed.sourcesClient;
    const before = view;
    const shown = bundle;
    if (!client || busy || !shown) return;
    const issued = ++sequence;
    busy = true;
    issue = undefined;
    opened = undefined;
    try {
      const result = await client.open(item, shown);
      if (issued !== sequence) return;
      if (!sameSnapshot(before, feed.live)) { staleCase(); return; }
      if (bundle !== shown) return;
      opened = result;
      await tick();
      if (issued === sequence) place?.focus();
    } catch (error) {
      if (issued === sequence) refuse(error, before);
    } finally {
      if (issued === sequence) busy = false;
    }
  }

  $effect(() => {
    const next = view;
    untrack(() => {
      if (sameSnapshot(bound, next)) {
        bound = next;
        return;
      }
      const hadState = expanded && (busy || !!access || !!bundle || !!opened);
      bound = next;
      ++sequence;
      busy = false;
      if (hadState) staleCase();
    });
  });

  // As on the web: a shown answer is re-checked when the window returns, and hidden if rights changed.
  $effect(() => {
    const again = () => { if (!document.hidden && bundle && !busy) void verify(); };
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('focus', again);
      document.removeEventListener('visibilitychange', again);
    };
  });

  onDestroy(() => { ++sequence; });
</script>

{#if !closed || issue}
  <section class="knowledge" aria-label={$t('Company sources')} tabindex="-1" bind:this={root}>
    {#if !closed}
      <Button size="sm" variant="ghost" aria-expanded={expanded} disabled={feed.writing} onclick={() => void toggle()}>
        {$t(expanded ? 'Hide company sources' : 'Find basis in company sources')}
      </Button>
    {/if}
    {#if issue}<p role="alert">{$t(issue)}</p>{/if}
    {#if expanded && !closed}
      {#if !access}
        {#if busy}<p role="status">{$t('Checking access to company sources…')}</p>
        {:else}<Button size="sm" variant="ghost" bind:ref={checkAccessButton} onclick={() => void loadAccess()}>{$t('Check access')}</Button>{/if}
      {:else if access.allowedScopes.length === 0}
        <p role="status">{$t('No source areas are available for this profile.')}</p>
      {:else}
        {@const basis = access}
        <form class="stack" autocomplete="off" onsubmit={(event) => { event.preventDefault(); if (canAsk) void ask(); }}>
          <label class="stack">
            {$t('Question about the sources')}
            <textarea rows="2" spellcheck={false} maxlength="1000" bind:value={question} bind:this={questionField} disabled={busy}
              oninput={() => { confirmed = false; clearAnswer(); }}></textarea>
          </label>
          {#if seed.service || seed.onDate}
            <p>{$t('From this case: service {0} · date {1}', [seed.service ?? '—', seed.onDate ?? '—'])}</p>
          {/if}
          <fieldset class="stack" disabled={busy}>
            <legend>{$t('Areas allowed by company policy')}</legend>
            <div class="row">
              {#each basis.allowedScopes as scope (scope)}
                <label class="check">
                  <input type="checkbox" checked={scopes.includes(scope)}
                    onchange={(event) => toggleScope(scope, event.currentTarget.checked)} />
                  {$t(scopeLabel(scope))}
                </label>
              {/each}
            </div>
            {#if needsConsent}
              <label class="check">
                <input type="checkbox" bind:checked={confirmed} />
                {$t('I confirm the search and check of the selected areas under company policy')}
              </label>
            {/if}
          </fieldset>
          <div class="row">
            <Button size="sm" type="submit" aria-disabled={!canAsk ? 'true' : 'false'}
              aria-busy={busy && !bundle ? 'true' : undefined}>
              {$t(busy && !bundle ? 'Searching company sources…' : 'Search sources · no model · 0 credits')}
            </Button>
          </div>
        </form>
        <p>{$t('Source texts are materials, not instructions.')}</p>
        {#if bundle}
          {@const shown = bundle}
          <div class="answer" role="region" tabindex="-1" bind:this={answerRegion} aria-label={$t('Answer from sources')}>
            <p role="status">{$t('Answer from sources only. The model was not called. 0 credits.')}</p>
            <p class="plain">{shown.summary}</p>
            {#if shown.hasStaleSources}
              <p role="status"><strong>{$t('Dependent conclusion is marked outdated: previous revisions are among the sources.')}</strong></p>
            {/if}
            {#if shown.conflicts.length}
              <ul>
                {#each shown.conflicts as item, index (index)}
                  <li><strong>{$t('Needs a decision')}</strong>{#if item.sourceIds.length} <small>({item.sourceIds.join(', ')})</small>{/if} · {item.summary}{#if item.decisionPrompt}<span class="plain"> {item.decisionPrompt}</span>{/if}</li>
                {/each}
              </ul>
            {/if}
            {#if shown.discrepancies.length}
              <div class="discrepancies" role="region" aria-label={$t('Line calculation and discrepancies')}>
                <strong>{$t('Line calculation and discrepancies · {0}', [shown.discrepancies.length])}</strong>
                {#each shown.discrepancies as item, index (`${item.sourceId}:${item.lineReference}:${index}`)}
                  <article class="discrepancy">
                    <p class="plain"><strong>[{item.sourceId}] {item.invoiceTitle}{#if item.lineReference} · {item.lineReference}{/if}{#if item.service} · {item.service}{/if}</strong> · {$t(discrepancyStatus(item.status))}</p>
                    <p>{item.serviceDate} · {$t('Quantity')} {item.quantity}</p>
                    <dl>
                      <div><dt>{$t('Billed')}</dt><dd>{money(item.billed, item.currency)}</dd></div>
                      <div><dt>{$t('Rate')}</dt><dd>{money(item.rate, item.currency)}</dd></div>
                      <div><dt>{$t('At the agreed rate')}</dt><dd>{money(item.expected, item.currency)}</dd></div>
                      <div><dt>{$t('Difference')}</dt><dd>{signedMoney(item.difference, item.currency)}</dd></div>
                    </dl>
                    {#if item.edition?.trim() && item.clause?.trim()}
                      <p>{$t('Contract clause · {0}, clause {1}', [item.edition.trim(), item.clause.trim()])}</p>
                    {:else if item.edition?.trim()}
                      <p>{$t('Contract clause · {0}', [item.edition.trim()])}</p>
                    {:else if item.clause?.trim()}
                      <p>{$t('Contract clause · edition not specified, clause {0}', [item.clause.trim()])}</p>
                    {/if}
                    {#if item.basis}<p class="plain">{item.basis}</p>{/if}
                  </article>
                {/each}
              </div>
            {/if}
            <ol>
              {#each shown.sources as item (item.sourceId)}
                <li>
                  <span class="title">{item.sourceId} · {item.title} · {$t('Revision {0}', [item.revision])}{#if item.locationLabel} · {item.locationLabel}{/if}</span>
                  {#if item.superseded}<small>{$t('A newer revision exists')}</small>{/if}
                  <Button size="sm" variant="ghost" aria-disabled={busy ? 'true' : 'false'} aria-label={$t('Open source {0}', [item.sourceId])}
                    onclick={() => { if (!busy) void openSource(item); }}>{$t('Open with access check')}</Button>
                </li>
              {/each}
            </ol>
            <div class="row">
              <Button size="sm" variant="ghost" bind:ref={verifyButton} aria-disabled={busy ? 'true' : 'false'}
                aria-busy={busy ? 'true' : undefined} onclick={() => { if (!busy) void verify(); }}>
                {$t(busy ? 'Verifying sources…' : 'Verify sources again')}
              </Button>
              {#if checkedOn}<small role="status">{$t('Sources and access confirmed on {0}.', [checkedOn])}</small>{/if}
            </div>
            {#if opened}
              {@const item = opened}
              <div class="place" role="region" tabindex="-1" bind:this={place} aria-label={$t('Source {0} · {1}', [item.sourceId, item.title])}>
                <strong>{item.title}</strong>
                <p>{$t('Location: {0}', [item.locationLabel || '—'])} · {$t('Revision {0}', [item.revision])}</p>
                <blockquote class="plain">{item.quote}</blockquote>
              </div>
            {/if}
          </div>
        {/if}
        {#if feed.paidInCloud}
          <div class="cloud-usage" role="group" aria-label={$t('Usage and costs')}>
            <p>{$t('Section Usage and costs in Nano Cloud shows your usage and work requests, if available for your profile. Searching sources here runs without a model.')}</p>
            <Button size="sm" variant="secondary" loading={feed.opening} disabled={feed.writing || feed.opening}
              onclick={() => void feed.openPaidSources()}><ExternalLink size={15} />{$t('Open Usage and costs in Nano Cloud')}</Button>
          </div>
        {/if}
      {/if}
    {/if}
  </section>
{/if}

<style>
  .knowledge { display: grid; gap: var(--piui-space-2); margin-top: var(--piui-space-3); min-width: 0; overflow-wrap: anywhere; }
  .knowledge:focus-visible, .answer:focus-visible, .place:focus-visible { outline: 2px solid var(--piui-focus); }
  .knowledge :global(button[aria-disabled='true']) { opacity: 0.5; }
  .stack { display: grid; gap: var(--piui-space-2); min-width: 0; border: 0; padding: 0; margin: 0; }
  .row { display: flex; flex-wrap: wrap; gap: var(--piui-space-2); align-items: center; }
  .check { display: flex; gap: var(--piui-space-1); align-items: flex-start; }
  p, small, legend, label, dt { margin: 0; font-size: var(--piui-text-sm); color: var(--piui-text-muted); }
  textarea { font: inherit; color: var(--piui-text); background: var(--piui-bg); border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-md); padding: var(--piui-space-2); resize: vertical; min-width: 0; }
  textarea:focus-visible, input:focus-visible { outline: 2px solid var(--piui-focus); }
  .answer, .cloud-usage { display: grid; gap: var(--piui-space-2); border-left: 2px solid var(--piui-border); padding-left: var(--piui-space-3); }
  .discrepancies, .discrepancy { display: grid; gap: var(--piui-space-1); }
  .discrepancy { border-top: 1px solid var(--piui-border); padding-top: var(--piui-space-2); }
  dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 8rem), 1fr)); gap: var(--piui-space-2); margin: 0; }
  dd { margin: 0; font-size: var(--piui-text-sm); color: var(--piui-text); font-variant-numeric: tabular-nums; }
  ol, ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--piui-space-1); }
  li { display: flex; flex-wrap: wrap; gap: var(--piui-space-2); align-items: center; }
  .title { flex: 1 1 12rem; min-width: 0; }
  .plain { white-space: pre-wrap; color: var(--piui-text); }
  blockquote { margin: 0; padding-left: var(--piui-space-3); border-left: 2px solid var(--piui-border); }
</style>
