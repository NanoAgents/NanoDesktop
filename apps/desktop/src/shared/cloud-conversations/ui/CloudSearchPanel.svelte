<script lang="ts">
  import { untrack } from 'svelte';
  // Search in the owner's conversations: the model and the conversation titles come
  // from the owner.
  import { useTranslation } from '../../../features/locale/context';
  import type { SearchModel, SearchView } from '../search';

  let { model, titleOf, onOpen }: {
    model: SearchModel;
    /** The list's title of a session; the hit's own snippet is shown as plain text. */
    titleOf: (sessionId: string) => string | undefined;
    onOpen: (sessionId: string) => void;
  } = $props();
  const t = useTranslation();
  let text = $state('');
  let view = $state<SearchView>(untrack(() => model.get()));
  let results = $state<HTMLElement | null>(null);
  $effect(() => model.subscribe((next) => { view = next; }));

  function keydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') { event.preventDefault(); void model.submit(text); }
    else if (event.key === 'Escape' && text !== '') { event.preventDefault(); text = ''; model.clear(); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); results?.querySelector<HTMLButtonElement>('button')?.focus(); }
  }

  function move(event: KeyboardEvent): void {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const buttons = [...(results?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    buttons[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
  }
</script>

<section class="cloud-search" aria-label={$t('Search conversations')}>
  <input
    type="search"
    bind:value={text}
    onkeydown={keydown}
    placeholder={$t('Search conversations')}
    aria-label={$t('Search conversations')}
    aria-describedby="cloud-search-status"
  />
  <p id="cloud-search-status" class="status" role="status" aria-live="polite">
    {#if view.status === 'searching'}{$t('Searching…')}
    {:else if view.status === 'too-short'}{$t('Type a longer query.')}
    {:else if view.status === 'too-long'}{$t('This query is too long.')}
    {:else if view.status === 'failed'}{$t('Search failed. Try again.')}
    {:else if view.status === 'done' && view.hits.length === 0}{$t('Nothing found.')}
    {:else if view.status === 'done'}{$t('{0} found', [view.hits.length])}{/if}
    {#if view.indexing}<span>{$t('Conversations are still being indexed; some may be missing.')}</span>{/if}
  </p>
  {#if view.hits.length > 0}
    <ul bind:this={results}>
      {#each view.hits as hit, index (`${hit.sessionId}:${index}`)}
        <li>
          <button type="button" onkeydown={move} onclick={() => onOpen(hit.sessionId)}>
            <strong>{titleOf(hit.sessionId) ?? $t('Conversation')}</strong>
            <span>{hit.snippet}</span>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .cloud-search { display: grid; gap: var(--piui-space-2); }
  input { width: 100%; padding: var(--piui-space-2); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-md); background: var(--piui-surface-1); color: inherit; }
  .status { margin: 0; color: var(--piui-text-muted); font-size: var(--piui-text-sm); display: grid; gap: var(--piui-space-1); }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--piui-space-1); }
  button { display: grid; gap: var(--piui-space-1); width: 100%; text-align: left; padding: var(--piui-space-2); border: 1px solid transparent; border-radius: var(--piui-radius-md); background: none; color: inherit; cursor: pointer; }
  button:hover, button:focus-visible { border-color: var(--piui-border-strong); background: var(--piui-surface-2); }
  span { color: var(--piui-text-muted); font-size: var(--piui-text-sm); white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
