<script module lang="ts">
  // A navigation inside Settings must not drop a paid answer or offer another send.
  const sending = new Map<string, Promise<void>>();
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { language, t } from '../../features/locale/language';
  import { Button } from '../../lib/ui';
  import {
    subscriptionCounters as api,
    type NanoBusinessScopeV1,
    type NanoPracticeOfferV1,
    type NanoPracticeMessageV1,
  } from '../../host-api/subscriptionCounters';
  import { PracticeStore, type PracticeJournal } from './nanoPracticeStore';

  let { scope, origin, onAvailabilityChange = undefined }: {
    scope: NanoBusinessScopeV1; origin: string;
    onAvailabilityChange?: (state: 'loading' | 'available' | 'unavailable') => void;
  } = $props();
  let offer = $state<NanoPracticeOfferV1>();
  let store = $state.raw<PracticeStore>();
  let journal = $state<PracticeJournal>();
  let busy = $state(false);
  let loaded = $state(false);
  let unavailable = $state(false);
  let staleReport = $state(false);
  let saved = $state(false);
  let confirmErase = $state(false);
  let alive = true;
  const locale = $derived($language === 'ru' ? 'ru-RU' : 'en-US');
  const date = (value: string): string => new Date(value).toLocaleDateString(locale);

  $effect(() => {
    onAvailabilityChange?.(!loaded ? 'loading' : offer ? 'available' : 'unavailable');
  });

  onMount(() => {
    void api.practice(scope).then((preview) => {
      if (alive) offer = preview;
    }).catch(() => {}).finally(() => {
      if (alive) loaded = true;
    });
    return () => { alive = false; journal = undefined; };
  });

  async function act(action: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    unavailable = false;
    saved = false;
    try {
      await action();
    } catch {
      unavailable = true;
    } finally {
      busy = false;
    }
  }

  async function refreshTerms(): Promise<void> {
    const latest = await api.practice(scope).catch(() => undefined);
    if (!alive) return;
    staleReport = !latest;
    if (!latest) return;
    if (offer?.version !== latest.version) {
      journal = undefined;
      store = undefined;
      confirmErase = false;
    }
    offer = latest;
  }

  async function open(): Promise<void> {
    if (!offer) return;
    const version = offer.version;
    store = new PracticeStore(scope, offer.workspaceMemberId, origin);
    let restored = await store.load();
    const running = restored.pending && sending.get(restored.pending.id);
    if (running) {
      await running.catch(() => undefined);
      if (!alive) return;
      restored = await store.load();
    }
    // The previous panel may have finished a request after this panel mounted.
    await refreshTerms();
    if (!alive || offer.version !== version) return;
    journal = restored;
  }

  async function save(): Promise<void> {
    if (!journal || !store) return;
    await store.save($state.snapshot(journal));
    saved = true;
  }

  async function send(): Promise<void> {
    if (!journal || !store || !offer || staleReport || !journal.draft.trim()) return;
    const target = store;
    const before = $state.snapshot(journal);
    const version = offer.version;
    const request = before.pending ?? { id: crypto.randomUUID(), version };
    if (request.version !== version || sending.has(request.id)) return;
    const messages: NanoPracticeMessageV1[] = [
      ...before.history, { role: 'user', content: before.draft },
    ];
    const operation = (async () => {
      await target.save({ ...before, pending: request });
      if (!alive || !journal) {
        if (!before.pending) await target.save(before);
        return;
      }
      journal.pending = request;
      const answer = await api.answer({ scope, version, requestId: request.id, messages });
      const completed: PracticeJournal = {
        history: [...messages, { role: 'assistant', content: answer }],
        memory: before.memory, draft: '', pending: null,
      };
      if (alive && journal?.pending?.id === request.id) journal = completed;
      await target.save(completed);
      if (alive) saved = true;
    })();
    sending.set(request.id, operation);
    try {
      await operation;
    } finally {
      sending.delete(request.id);
      // A failed or interrupted response may still have used credits. A failed
      // report lookup must never turn a confirmed answer into a payment error.
      if (alive) await refreshTerms();
    }
  }

  async function discardPending(): Promise<void> {
    if (!journal || !store) return;
    await store.save({ ...$state.snapshot(journal), pending: null });
    journal.pending = null;
    journal = undefined;
    await refreshTerms();
  }

  async function erase(): Promise<void> {
    if (!store) return;
    await store.erase();
    journal = undefined;
    confirmErase = false;
  }
</script>

{#if offer}
  <section>
    <strong>{$t('Personal practice')} · {offer.payer}</strong>
    <p>{$t('Paid by your company. Processed by')} {offer.processors}.</p>
    <p>{$t('The gateway and external model receive the conversation. Administrators of this device or server may have access.')}</p>
    <div class="report">
      <strong>{$t('Visible to your employer')}</strong>
      <span>{date(offer.periodStartUtc)} – {date(offer.periodEndUtc)} · {$t('Employee')} #{offer.workspaceMemberId}</span>
      {#if staleReport}
        <span role="status">{$t('Current credits and terms are unavailable. Refresh before sending.')}</span>
        <Button disabled={busy} onclick={() => void act(refreshTerms)}>{$t('Refresh terms')}</Button>
      {:else}
        <span>{$t('Credits used')} · {offer.confirmedCredits} · {$t('Reserved')} · {offer.reservedCredits}</span>
      {/if}
      <small>{offer.funding === 'fixed' ? $t('Shared practice quota') :
        offer.funding === 'share' ? $t('Shared portion of the company budget') : $t('Shared company budget')}</small>
    </div>
    <p>{$t('The local copy is separate from your work chats. Personal notes stay on this device.')}</p>
    {#if !journal}
      <Button onclick={() => void act(open)} disabled={busy}>{$t('Open personal space')}</Button>
    {:else}
      <div class="history">
        {#each journal.history as message}
          <div>
            <strong>{message.role === 'user' ? $t('You') : $t('Nano')}</strong>
            <p>{message.content}</p>
          </div>
        {/each}
      </div>
      <label>
        <span>{$t('Personal note · never sent automatically')}</span>
        <textarea bind:value={journal.memory} disabled={busy} spellcheck="false" oninput={() => { saved = false; }}></textarea>
      </label>
      <label>
        <span>{$t('Personal draft')}</span>
        <textarea bind:value={journal.draft} disabled={busy || !!journal.pending} spellcheck="false" oninput={() => { saved = false; }}></textarea>
      </label>
      <p>{$t('Sending shares this draft and the conversation above with the listed processors.')}</p>
      {#if journal.pending && !busy}
        <p role="alert">{$t('No answer was confirmed. This request may have used credits. It will not be sent again automatically.')}</p>
        {#if !staleReport && journal.pending.version === offer.version}
          <p>{$t('Retry uses the same request ID. An accepted request cannot be charged again or replayed.')}</p>
          <Button disabled={busy} onclick={() => void act(send)}>{$t('Retry the same request')}</Button>
        {/if}
        <p>{$t('Keeping the draft ends this attempt. Sending it as a new request may use more credits.')}</p>
        <Button disabled={busy} onclick={() => void act(discardPending)}>{$t('Keep draft and review terms')}</Button>
      {:else}
        <div class="actions">
          <Button variant="primary" disabled={busy || staleReport || !journal.draft.trim()} onclick={() => void act(send)}>
            {$t('Send using company credits')}
          </Button>
          <Button disabled={busy} onclick={() => void act(save)}>{saved ? $t('Saved on this device') : $t('Save locally')}</Button>
        </div>
      {/if}
    {/if}
    {#if unavailable}
      <p role="alert">{$t('Could not confirm the change. Check your connection and personal storage.')}</p>
    {/if}
    {#if store && (journal || unavailable)}
      {#if confirmErase}
        <p>{$t('Delete this personal history, draft and note from this device?')}</p>
        <div class="actions">
          <Button disabled={busy} onclick={() => void act(erase)}>{$t('Delete local data')}</Button>
          <Button disabled={busy} onclick={() => { confirmErase = false; }}>{$t('Cancel')}</Button>
        </div>
      {:else}
        <Button variant="ghost" disabled={busy} onclick={() => { confirmErase = true; }}>{$t('Clear personal space')}</Button>
      {/if}
    {/if}
  </section>
{/if}

<style>
  section, label, .report, .history { display: grid; gap: var(--piui-space-2); min-width: 0; }
  section { margin-top: var(--piui-space-5); overflow-wrap: anywhere; }
  .actions { display: flex; align-items: center; gap: var(--piui-space-2); flex-wrap: wrap; }
  p, small, label { margin: 0; color: var(--piui-text-muted); font-size: var(--piui-text-sm); }
  .history p { white-space: pre-wrap; color: var(--piui-text); }
  .report, textarea { padding: var(--piui-space-3); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-md); }
  .report { background: var(--piui-bg-raised); }
  textarea { background: var(--piui-bg); color: var(--piui-text); resize: vertical; font: inherit; min-width: 0; }
  textarea:focus-visible { outline: 2px solid var(--piui-focus); }
  [role="alert"] { color: var(--piui-text); }
</style>
