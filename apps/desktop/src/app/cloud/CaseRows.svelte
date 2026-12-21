<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import type { CaseSources, CaseView } from '../../../../../contracts/nano-cloud-cases-v2';
  import { language, t } from '../../features/locale/language';
  import { Button, IconButton, Input } from '../../lib/ui';
  import CaseFact from '../../shared/work/CaseFact.svelte';
  import { caseMoney } from '../../shared/work/caseFact';
  import { CaseBookmarkState, bookmarkNoteText } from './caseBookmark.svelte';
  import type { CaseFeed } from './caseFeed.svelte';
  import CaseKnowledge from './CaseKnowledge.svelte';

  let { feed, view }: { feed: CaseFeed; view: CaseView } = $props();
  let filter = $state('all');
  let search = $state('');
  let index = $state(0);
  let loading = $state(false);
  let sources = $state.raw<CaseSources>();
  // Set only by "Go to line": the stepper starts there, totals still cover the whole selection.
  let from = $state<number | undefined>();
  let sequence = 0;
  const rows = $derived.by(() => {
    const query = search.trim().toLocaleLowerCase();
    // `position` is the original index in the full report, taken before any filter.
    return (view.rows ?? []).map((row, i) => ({ row, position: i + 1 })).filter(({ row }) =>
      (filter === 'all' || (filter === 'differences' ? ['under', 'over'] : ['unknown', 'ambiguous']).includes(row.status))
      && (!query || row.reference.toLocaleLowerCase().includes(query) || row.service.toLocaleLowerCase().includes(query)));
  });
  const selected = $derived(rows[index]);

  // Personal mark of the current owner. The host and server decide; this only presents.
  const mark = new CaseBookmarkState({
    get client() { return feed.client; },
    problem: (error, before) => feed.problem(error, before),
    reload: (before) => feed.recheck(before),
  });
  $effect(() => {
    const current = view;
    const available = feed.bookmarks;
    untrack(() => {
      const reading = mark.sync(current, available);
      if (!reading) return;
      // A background read (new comment) drops "Go to line" at once and may close the mark later.
      void keepFocus(Promise.resolve());
      void keepFocus(reading);
    });
  });
  const saved = $derived(typeof mark.position === 'number' ? mark.position : undefined);
  const savedAt = $derived(saved === undefined ? -1 : rows.findIndex((entry) => entry.position === saved));
  const note = $derived(mark.note && bookmarkNoteText(mark.note));

  function charge(value: string | null): string {
    return value === null ? '—' : caseMoney(value, view.summary?.currency ?? '', $language);
  }

  function status(code: string): string {
    switch (code) {
      case 'over': return 'Above the rate';
      case 'under': return 'Below the rate';
      case 'match': return 'Matches the rate';
      case 'ambiguous': return 'Multiple rates';
      case 'unknown': return 'Missing rate';
      default: return 'Needs review';
    }
  }

  /** Keep only a single-line service name within the host IPC limit; otherwise omit it so the row stays searchable. */
  function seedService(value: string): string | null {
    const trimmed = value.trim();
    let count = 0;
    for (const ch of trimmed) {
      const code = ch.codePointAt(0) ?? 0;
      if (code === 0x0a || code === 0x0d || (code <= 0x1f && code !== 0x09) || (code >= 0x7f && code <= 0x9f)) {
        return null;
      }
      if (++count > 200) return null;
    }
    return count > 0 ? trimmed : null;
  }

  function move(next: number, origin: number | undefined = undefined) {
    ++sequence;
    index = next;
    from = origin;
    sources = undefined;
    loading = false;
  }

  async function toggle() {
    if (!feed.client || feed.writing || !selected || loading) return;
    if (sources) { move(index, from); return; }
    const current = ++sequence;
    const before = view;
    loading = true;
    try {
      const answer = await feed.client.sources(before, selected.position);
      if (current === sequence && feed.live === before) sources = answer;
    } catch (error) {
      if (current === sequence) feed.problem(error, before);
    } finally { if (current === sequence) loading = false; }
  }

  let root = $state<HTMLElement>();
  let refreshButton = $state<HTMLButtonElement | null>(null);

  /**
   * A failed or closed mark removes the pressed control (the row button,
   * "Go to line", or the whole group) and the browser drops focus to the page.
   * Keep it in this pane: "Refresh mark" while the mark is shown, otherwise the
   * line list. A background read of a verified mark keeps the row button
   * (inactive) and its focus; only if that read fails does the button go and
   * focus move. Focus the person moved elsewhere meanwhile is left alone.
   */
  async function keepFocus(action: Promise<unknown>) {
    const inside = !!root && root.contains(document.activeElement);
    await action;
    await tick();
    const active = document.activeElement;
    if (!inside || !root || (active !== null && active !== document.body)) return;
    (refreshButton?.isConnected ? refreshButton : root).focus();
  }

  /** Explicit save of the shown row's full-report position. Never with an old or missing stamp. */
  function keep(position: number) {
    if (!mark.ready || mark.busy || feed.writing || position === saved) return;
    void keepFocus(mark.save(position));
  }

  /** Read first, then move without touching the filter or the search. */
  async function resume() {
    if (mark.busy) return;
    const before = view;
    const position = await mark.resume();
    if (position === undefined || before !== view) return;
    const at = rows.findIndex((entry) => entry.position === position);
    if (at >= 0) move(at, at === 0 ? undefined : position);
  }

  onDestroy(() => { ++sequence; mark.dispose(); });
</script>

<section aria-label={$t('Report lines')} tabindex="-1" bind:this={root}>
  <div class="tools">
    <select aria-label={$t('Report lines')} bind:value={filter} onchange={() => move(0)}>
      <option value="all">{$t('All lines')}</option>
      <option value="differences">{$t('Discrepancies')}</option>
      <option value="unresolved">{$t('Unresolved items')}</option>
    </select>
    <Input size="sm" type="search" aria-label={$t('Find a line or service')} placeholder={$t('Find a line or service')}
      bind:value={search} oninput={() => move(0)} />
    <div class="steps">
      <IconButton label={$t('Previous line')} disabled={!index} onclick={() => move(index - 1)}><ArrowLeft size={14} /></IconButton>
      <span aria-live="polite">{$t('{0} of {1}', [selected ? index + 1 : 0, rows.length])}</span>
      <IconButton label={$t('Next line')} disabled={index + 1 >= rows.length} onclick={() => move(index + 1)}><ArrowRight size={14} /></IconButton>
    </div>
  </div>
  {#if mark.shown}
    <div class="mark" role="group" aria-label={$t('Continue from a line')}>
      {#if saved !== undefined}
        {#if savedAt < 0}
          <p>{$t('Line {0} is hidden by the filter or search. Choose All lines or clear the search.', [saved])}</p>
        {:else}
          <Button size="sm" aria-disabled={mark.busy ? 'true' : 'false'} onclick={() => void keepFocus(resume())}>
            {$t('Go to line {0}', [saved])}
          </Button>
        {/if}
      {/if}
      <Button size="sm" variant="ghost" aria-disabled={mark.busy ? 'true' : 'false'} bind:ref={refreshButton}
        onclick={() => { if (!mark.busy) void keepFocus(mark.refresh()); }}>{$t('Refresh mark')}</Button>
      <p role="status">{note ? $t(note[0], note[1]) : ''}</p>
    </div>
  {/if}
  {#if from !== undefined}
    <div class="mark">
      <p role="status">{$t('Showing from line {0}. Totals include the whole selection.', [from])}</p>
      <Button size="sm" variant="ghost" onclick={() => move(0)}>{$t('From the start')}</Button>
    </div>
  {/if}
  {#if selected}
    {@const item = selected.row}
    {@const line = selected.position}
    <h3>{item.reference} · {item.service} · {$t(status(item.status))}</h3>
    <p>{item.date} · {$t('Quantity')} {item.quantity}</p>
    <dl>
      <div><dt>{$t('Billed')}</dt><dd>{charge(item.billed)}</dd></div>
      <div><dt>{$t('Rate')}</dt><dd>{charge(item.rate)}</dd></div>
      <div><dt>{$t('At the agreed rate')}</dt><dd>{charge(item.expected)}</dd></div>
      <div><dt>{$t('Difference')}</dt><dd>{charge(item.difference)}</dd></div>
    </dl>
    {#if item.edition && item.clause}
      <CaseFact fact={{ kind: 'source', edition: item.edition, clause: item.clause }} language={$language} />
    {/if}
    <div class="actions">
      <Button size="sm" {loading} disabled={feed.writing} aria-expanded={!!sources} onclick={toggle}>
        {$t(sources ? 'Hide source records' : 'Open invoice and tariffs')}
      </Button>
      {#if mark.ready || mark.held}
        <!-- Only with a verified stamp. During a background read of a verified mark it stays,
             inactive, so focus is not lost; after any failure it is gone until a read succeeds. -->
        <Button size="sm" aria-disabled={!mark.ready || mark.busy || feed.writing || line === saved ? 'true' : 'false'}
          onclick={() => keep(line)}>
          {$t(line === saved ? 'Marked · {0}' : 'Continue from this line · {0}', [item.reference])}
        </Button>
      {/if}
    </div>
    {#if sources}
      {@const invoice = sources.invoice}
      <div class="records" role="region" aria-label={$t('Source records')}>
        <strong>{$t('Invoice line {0}', [invoice.position])}</strong>
        <p>{invoice.fact.reference} · {invoice.fact.service} · {invoice.fact.from} · {invoice.fact.quantity} · {charge(invoice.fact.billed)}</p>
        {#each sources.tariffs as { position, fact } (position)}
          <strong>{$t('Tariff line {0}', [position])}</strong>
          <p>{fact.service} · {fact.from} – {fact.through ?? $t('Open-ended')} · {charge(fact.rate)}</p>
          {#if fact.edition && fact.clause}
            <CaseFact fact={{ kind: 'source', edition: fact.edition, clause: fact.clause }} language={$language} />
          {/if}
        {:else}
          <p>{$t('Missing rate')}</p>
        {/each}
      </div>
    {/if}
    {#if feed.knowledge}
      {#key `${view.card.id}/${view.card.revision}/${line}`}
        <CaseKnowledge {feed} {view}
          seed={{ question: $t('Basis for line {0}: {1}', [item.reference, item.service]), service: seedService(item.service), onDate: item.date }} />
      {/key}
    {/if}
  {:else}
    <p>{$t('No matching lines')}</p>
  {/if}
</section>

<style>
  section { margin-block: var(--piui-space-3); padding-block: var(--piui-space-3); border-block: 1px solid var(--piui-border); }
  .tools, .steps, .mark, .actions { display: flex; align-items: center; gap: var(--piui-space-2); flex-wrap: wrap; }
  .tools { justify-content: space-between; }
  .mark { margin-top: var(--piui-space-2); }
  .mark p { margin: 0; }
  select, option { background: var(--piui-surface-1); color: var(--piui-text); }
  select { padding: var(--piui-space-1); border-radius: var(--piui-radius-sm); border: 1px solid var(--piui-border); }
  select:focus-visible { outline: 2px solid var(--piui-focus); }
  h3 { font-size: var(--piui-text-md); margin-bottom: var(--piui-space-1); }
  p, dt { font-size: var(--piui-text-sm); color: var(--piui-text-muted); }
  p { margin: 0 0 var(--piui-space-2); }
  dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 8rem), 1fr)); gap: var(--piui-space-2); }
  dd { margin: 0; font-variant-numeric: tabular-nums; }
  .records { border-left: 2px solid var(--piui-border); padding-left: var(--piui-space-3); margin-top: var(--piui-space-3); }
</style>
