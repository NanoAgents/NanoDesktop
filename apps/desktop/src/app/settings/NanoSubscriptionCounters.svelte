<script lang="ts">
  import { onMount } from 'svelte';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import { language, t } from '../../features/locale/language';
  import { Button } from '../../lib/ui';
  import NanoCodexWindow from './NanoCodexWindow.svelte';
  import {
    subscriptionCounters as api,
    type NanoBusinessScopeV1,
    type NanoCounterSourceV1,
    type NanoCounterViewV1,
  } from '../../host-api/subscriptionCounters';

  let { scope, workspaceName, onAvailabilityChange = undefined }: {
    scope: NanoBusinessScopeV1; workspaceName: string;
    onAvailabilityChange?: (state: 'loading' | 'available' | 'unavailable') => void;
  } = $props();
  const names: Record<NanoCounterSourceV1, string> = {
    codex: 'Codex', claude: 'Claude Code', pi: 'Pi', acp: 'ACP', prime: 'Prime', 'codex-window': 'Codex',
  };
  const locale = $derived($language === 'ru' ? 'ru-RU' : 'en-US');
  let items = $state<NanoCounterViewV1[]>([]);
  let busy = $state(false);
  let loaded = $state(false);
  let failure = $state(false);
  let alive = true;
  $effect(() => {
    onAvailabilityChange?.(!loaded ? 'loading' : items.length > 0 ? 'available' : 'unavailable');
  });

  const date = (value: string): string => new Date(value).toLocaleString(locale);
  const amount = (value: number | null): string => value === null ? $t('Unavailable') : value.toLocaleString(locale);
  const unit = (value: string): string => value === 'percent' ? '%' : value === 'credits' ? $t('Credits')
    : value === 'requests' ? $t('Requests') : $t('Tokens');

  async function refresh(change: (() => Promise<unknown>) | undefined = undefined): Promise<void> {
    if (busy) return;
    busy = true;
    failure = false;
    try {
      if (change) await change();
      if (!alive) return;
      items = await api.list(scope);
    } catch {
      failure = items.length > 0;
    } finally {
      busy = false;
      if (alive) loaded = true;
    }
  }

  onMount(() => {
    void refresh();
    return () => { alive = false; };
  });
</script>

{#if items.length}
  <section>
    <header>
      <strong>{$t('Local subscription counters')}</strong>
      <Button variant="ghost" disabled={busy} onclick={() => void refresh()}>
        {#snippet leading()}<RefreshCw />{/snippet}
        {$t('Refresh preview')}
      </Button>
    </header>
    <p>{workspaceName} · {$t('Your employee number, source and connection date are visible when you opt in. Share only the previewed reading or its unavailable status and the update time.')}</p>
    <p>{$t('Counts new local turns with receipts while enabled in this app session. Closing the app stops counting and drops unsent changes. No chat or sign-in data is shared.')}</p>
    {#each items as item (item.state.source)}
      {@const row = item.state}
      {@const last = row.snapshot}
      {#if row.source === 'codex-window'}
        <NanoCodexWindow {scope} {item} {busy} {refresh} />
      {:else}
        <article>
          <header>
            <strong>{names[row.source]}</strong>
            <Button disabled={busy || (!row.available && !row.enabled)}
              onclick={() => void refresh(() => api.consent({ scope, source: row.source, version: row.version, enabled: !row.enabled }))}>
              {row.enabled ? $t('Stop and remove snapshot') : $t('Start counting locally')}
            </Button>
          </header>
          {#if row.enabled && row.sinceUtc}
            <small>{$t('Connected')} · {date(row.sinceUtc)}</small>
            {#if last}
              <p>{$t('Last shared')} · {date(last.observedAtUtc)} · {last.status === 'unavailable' ? $t('Unavailable') : amount(last.used)}{#if last.status === 'available'}{' '}{unit(last.unit)}{/if}
              </p>
              <small>{$t('Remaining')} · {amount(last.remaining)}{#if last.remaining !== null}{' '}{unit(last.unit)}{/if}
                {#if last.expiresAtUtc} · {$t('Expires')} {date(last.expiresAtUtc)}{/if}
              </small>
            {/if}
            {#if row.available && !item.counting}
              <Button disabled={busy} onclick={() => void refresh(() => api.consent({
                scope, source: row.source, version: row.version, enabled: true,
              }))}>{$t('Start counting locally')}</Button>
            {:else if row.available}
              <header>
                <span>{$t('Reading to share')} · {amount(item.previewTokens)}{#if item.previewTokens !== null}{' '}{$t('Tokens')}{/if}</span>
                <Button disabled={busy || failure} onclick={() => void refresh(() => api.publish({
                  scope, source: row.source, version: row.version, previewTokens: item.previewTokens,
                }))}>{item.previewTokens === null ? $t('Share unavailable status') : $t('Share this reading')}</Button>
              </header>
            {:else}
              <p>{$t('The company has paused this source. You can still withdraw consent.')}</p>
            {/if}
          {/if}
        </article>
      {/if}
    {/each}
    {#if failure}
      <p role="alert">{$t('The change is unconfirmed. Refresh the preview and check the source.')}</p>
    {/if}
  </section>
{/if}

<style>
  section { display: grid; gap: var(--piui-space-2); margin-top: var(--piui-space-5); }
  header { display: flex; align-items: center; justify-content: space-between; gap: var(--piui-space-2); flex-wrap: wrap; }
  article { display: grid; gap: var(--piui-space-2); padding: var(--piui-space-3); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-md); }
  p, small { margin: 0; color: var(--piui-text-muted); font-size: var(--piui-text-sm); }
  [role="alert"] { color: var(--piui-text); }
</style>
