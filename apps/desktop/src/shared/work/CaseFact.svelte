<script lang="ts">
  import FileText from '@lucide/svelte/icons/file-text';
  import type { CaseFactV1 } from '../../../../../contracts/case-fact-v1';
  import { useTranslation } from '../../features/locale/context';
  import { caseMoney } from './caseFact';

  let { fact, language }: { fact: CaseFactV1; language: string } = $props();
  const t = useTranslation();
</script>

{#if fact.kind === 'result'}
  {@const currency = fact.currency}
  <dl data-nano-case-fact="result">
    <div><dt>{$t('Full invoice')}</dt><dd>{caseMoney(fact.billed, currency, language)}</dd></div>
    <div><dt>{$t('Verified invoice lines')}</dt><dd>{caseMoney(fact.verifiedBilled, currency, language)}</dd></div>
    <div><dt>{$t('At the agreed rate')}</dt><dd>{caseMoney(fact.expected, currency, language)}</dd></div>
    <div><dt>{$t('Difference')}</dt><dd>{caseMoney(fact.difference, currency, language)}</dd></div>
    {#if fact.unresolved > 0}
      <div class="pending"><dt>{$t('Unresolved items')}</dt><dd>{fact.unresolved}</dd></div>
    {/if}
  </dl>
{:else}
  <div data-nano-case-fact={fact.kind}>
    {#if fact.kind === 'file'}
      <FileText size={16} aria-hidden="true" />
      <bdi>{fact.name}</bdi>
      <small>{$t('Revision {0}', [fact.revision])}</small>
    {:else if fact.kind === 'source'}
      <span>{$t('Source · {0}, clause {1}', [fact.edition, fact.clause])}</span>
    {:else if fact.kind === 'decision'}
      <span>{fact.question}</span>
    {:else if fact.kind === 'receipt'}
      <span>{$t('Decision receipt')} · <bdi>{fact.receipt}</bdi></span>
    {:else if fact.kind === 'cost'}
      <span>{fact.credits === null ? $t('Cost not yet confirmed') : $t('Credits used · {0}', [language === 'ru' ? fact.credits.replace('.', ',') : fact.credits])}</span>
    {/if}
  </div>
{/if}

<style>
  [data-nano-case-fact] {
    min-width: 0;
    box-sizing: border-box;
    overflow-wrap: anywhere;
    font-size: var(--piui-text-sm);
    line-height: var(--piui-leading-normal);
    color: var(--piui-text-muted);
  }
  dl[data-nano-case-fact] {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr));
    gap: var(--piui-space-3);
    margin: var(--piui-space-3) 0;
  }
  dl[data-nano-case-fact] > div { min-width: 0; }
  [data-nano-case-fact] dd {
    color: var(--piui-text);
    font-size: var(--piui-text-lg);
    font-variant-numeric: tabular-nums;
    font-weight: 600;
    margin: 0;
  }
  [data-nano-case-fact] .pending { display: flex; align-items: baseline; gap: var(--piui-space-2); grid-column: 1 / -1; }
  [data-nano-case-fact] .pending dd { font-size: inherit; }
  [data-nano-case-fact="file"] { display: flex; align-items: center; flex-wrap: wrap; gap: var(--piui-space-2); }
  [data-nano-case-fact="file"] bdi { color: var(--piui-text); flex: 1; min-width: 0; font-weight: 600; }
  [data-nano-case-fact="file"] small { font-size: inherit; }
  [data-nano-case-fact="decision"] {
    font-size: inherit;
    color: inherit;
    padding-block: var(--piui-space-3);
    white-space: pre-wrap;
  }
</style>
