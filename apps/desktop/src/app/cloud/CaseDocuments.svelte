<script lang="ts">
  import { onDestroy } from 'svelte';
  import FilePlus2 from '@lucide/svelte/icons/file-plus-2';
  import type { CaseCsv, CaseTable, CaseScope, CaseDesk, CaseView } from '../../../../../contracts/nano-cloud-cases-v2';
  import { t } from '../../features/locale/language';
  import { Button, Checkbox, Input } from '../../lib/ui';
  import { describeCaseProblem, type CaseFeed } from './caseFeed.svelte';

  let { feed, desk, view }: { feed: CaseFeed; desk: CaseDesk; view: CaseView | undefined } = $props();
  let tariffs = $state.raw<CaseCsv>();
  let invoices = $state.raw<CaseCsv>();
  let title = $state('');
  let scope = $state<CaseScope | ''>('');
  let agreed = $state(false);
  let picking = $state<CaseTable>();
  let problem = $state<string>();
  let mounted = true;
  const action = $derived(view ? 'replace' : 'create');
  const locked = $derived(feed.blocked(action) || !!picking);
  const ready = $derived(!!tariffs && !!invoices && (view ? agreed : !!scope && !!title.trim()));

  async function release(item: CaseCsv | undefined) {
    if (item) await feed.client?.release(item.handle).catch(() => undefined);
  }

  async function choose(table: CaseTable) {
    if (locked || !feed.client) return;
    picking = table;
    problem = undefined;
    try {
      const next = await feed.client.pick(table);
      if (!next) return;
      if (!mounted) { await release(next); return; }
      const prior = table === 'tariffs' ? tariffs : invoices;
      if (table === 'tariffs') tariffs = next;
      else invoices = next;
      agreed = false;
      await release(prior);
    } catch (error) {
      if (mounted) problem = describeCaseProblem(error);
    } finally { picking = undefined; }
  }

  function submit() {
    if (locked || !ready || !tariffs || !invoices || !mounted) return;
    const common = { requestId: crypto.randomUUID(), deskVersion: desk.deskVersion,
      inputs: { tariffs: tariffs.handle, invoices: invoices.handle } };
    if (view) {
      void feed.post({ ...common, action: 'replace', id: view.card.id, version: view.card.version });
    } else if (scope) {
      void feed.post({ ...common, action: 'create', title: title.trim(), scope });
    }
  }

  onDestroy(() => {
    mounted = false;
    void release(tariffs);
    void release(invoices);
  });
</script>

<details>
  <summary>{$t(view ? 'Replace documents' : 'New delivery reconciliation')}</summary>
  <div class="fields">
    {#if !view}
      <label for="case-name">{$t('Case title')}</label>
      <Input id="case-name" bind:value={title} disabled={locked} />
      <label for="case-grant">{$t('Who can receive this case and its files?')}</label>
      <select id="case-grant" bind:value={scope} disabled={locked}>
        <option value="" disabled>{$t('Select a transfer rule')}</option>
        <option value="restricted">{$t('No one')}</option>
        {#if desk.canUseDepartment}<option value="department">{$t('My department only')}</option>{/if}
        <option value="case">{$t('An employee of this organization')}</option>
      </select>
    {/if}
    <details class="schema">
      <summary>{$t('CSV format and column names')}</summary>
      <p>{$t('Use UTF-8 and semicolons. Copy the first rows exactly. Use YYYY-MM-DD dates.')}</p>
      <code>Услуга;С;По;Ставка;Редакция;Пункт</code>
      <code>Строка;Дата;Услуга;Количество;Начислено</code>
    </details>
    {#each ['tariffs', 'invoices'] as row}
      {@const table = row === 'tariffs' ? 'tariffs' : 'invoices'}
      {@const picked = table === 'tariffs' ? tariffs : invoices}
      <div class="file">
        <Button size="sm" disabled={locked} loading={picking === table} onclick={() => choose(table)}>
          <FilePlus2 size={15} />{$t(table === 'tariffs' ? 'Choose tariffs CSV' : 'Choose invoice CSV')}
        </Button>
        {#if picked}<span>{picked.name} · {$t('{0} bytes', [picked.size])}</span>{/if}
      </div>
    {/each}
    {#if view}
      <Checkbox bind:checked={agreed} disabled={locked}
        label={$t('Replacing both files stops the current calculation and invalidates its decision and publication.')} />
    {/if}
    {#if problem}<p role="alert">{$t(problem)}</p>{/if}
    <div>
      <Button variant="primary" disabled={locked || !ready} onclick={submit}>
        {$t(view ? 'Replace and recalculate' : 'Create case and calculate')}
      </Button>
    </div>
  </div>
</details>

<style>
  details { margin-block: var(--piui-space-4); }
  summary { cursor: pointer; font-weight: var(--piui-weight-medium); width: fit-content; }
  .fields { display: grid; gap: var(--piui-space-2); margin-top: var(--piui-space-3); max-width: 100%; min-width: 0; }
  select, option { background: var(--piui-surface-1); color: var(--piui-text); }
  select { max-width: 100%; height: var(--piui-control-md); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-sm); }
  summary:focus-visible, select:focus-visible { outline: 2px solid var(--piui-focus); }
  .file { display: flex; align-items: center; flex-wrap: wrap; gap: var(--piui-space-2); }
  .schema { margin-block: var(--piui-space-2); }
  .schema p, .file span { color: var(--piui-text-muted); }
  code { display: block; font-size: var(--piui-text-sm); }
</style>
