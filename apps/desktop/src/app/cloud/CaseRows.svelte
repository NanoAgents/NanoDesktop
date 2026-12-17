<script lang="ts">
  import { onDestroy } from 'svelte';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import type { CaseSources, CaseView } from '../../../../../contracts/nano-cloud-cases-v2';
  import { language, t } from '../../features/locale/language';
  import { Button, IconButton, Input } from '../../lib/ui';
  import CaseFact from '../../shared/work/CaseFact.svelte';
  import { caseMoney } from '../../shared/work/caseFact';
  import type { CaseFeed } from './caseFeed.svelte';

  let { feed, view }: { feed: CaseFeed; view: CaseView } = $props();
  let filter = $state('all');
  let search = $state('');
  let index = $state(0);
  let loading = $state(false);
  let sources = $state.raw<CaseSources>();
  let sequence = 0;
  const rows = $derived.by(() => {
    const query = search.trim().toLocaleLowerCase();
    return (view.rows ?? []).map((row, i) => ({ row, position: i + 1 })).filter(({ row }) =>
      (filter === 'all' || (filter === 'differences' ? ['under', 'over'] : ['unknown', 'ambiguous']).includes(row.status))
      && (!query || row.reference.toLocaleLowerCase().includes(query) || row.service.toLocaleLowerCase().includes(query)));
  });
  const selected = $derived(rows[index]);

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

  function move(next: number) {
    ++sequence;
    index = next;
    sources = undefined;
    loading = false;
  }

  async function toggle() {
    if (!feed.client || feed.writing || !selected || loading) return;
    if (sources) { move(index); return; }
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

  onDestroy(() => { ++sequence; });
</script>

<section aria-label={$t('Report lines')}>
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
  {#if selected}
    {@const item = selected.row}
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
    <Button size="sm" {loading} disabled={feed.writing} aria-expanded={!!sources} onclick={toggle}>
      {$t(sources ? 'Hide source records' : 'Open invoice and tariffs')}
    </Button>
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
  {:else}
    <p>{$t('No matching lines')}</p>
  {/if}
</section>

<style>
  section { margin-block: var(--piui-space-3); padding-block: var(--piui-space-3); border-block: 1px solid var(--piui-border); }
  .tools, .steps { display: flex; align-items: center; gap: var(--piui-space-2); flex-wrap: wrap; }
  .tools { justify-content: space-between; }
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
