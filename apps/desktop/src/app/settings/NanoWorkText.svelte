<script module lang="ts">
  // Closing settings must not make a second paid click available on return.
  // No draft, response or request ID is written to persistent storage.
  // A new settings instance waits for completion but never inherits the reply.
  const sending = new Map<string, Promise<void>>();
  // Only the warning survives a settings remount, until the user acknowledges it.
  type Notice = 'unconfirmed' | 'discarded';
  const notices = new Map<string, Notice>();
  const noticeKey = (scope: string, member: number) => JSON.stringify([scope, member]);
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { language, t } from '../../features/locale/language';
  import { Button } from '../../lib/ui';
  import { nanoAccountError } from '../../host-api/nanoAccountClient';
  import { workText, type NanoBusinessScopeV1, type NanoWorkTextAnswerV1, type NanoWorkTextOfferV1 } from '../../host-api/subscriptionCounters';

  let { scope, origin }: { scope: NanoBusinessScopeV1; origin: string } = $props();
  let offer = $state.raw<NanoWorkTextOfferV1>();
  let expanded = $state(false);
  let busy = $state(false);
  let stale = $state(false);
  let notice = $state<Notice>();
  let changed = $state(false);
  let approved = $state(false);
  let draft = $state('');
  let answer = $state('');
  let active = true;
  const key = $derived(JSON.stringify([origin, scope.deviceId, scope.workspaceId]));
  const usable = $derived(offer?.status === 'ready' && !!offer.version && !stale && !busy && !notice);
  const status: Record<Exclude<NanoWorkTextOfferV1['status'], 'ready'>, string> = {
    limit: 'A spending limit has been reached or is reserved for pending requests.',
    review: 'Charges are being checked. New requests are paused.',
    expired: 'There is no active budget period.',
    unavailable: 'Work text is unavailable for this account.',
  };
  const number = (value: number | null): string => value === null
    ? $t('Unknown') : $language === 'ru' ? String(value).replace('.', ',') : String(value);
  function through(value: string): string {
    const end = new Date(value);
    return Number.isFinite(end.getTime())
      ? end.toLocaleString($language === 'ru' ? 'ru-RU' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' })
      : $t('Unknown');
  }

  onMount(() => {
    void refresh();
    return () => { active = false; };
  });

  async function refresh(): Promise<void> {
    if (busy) return;
    busy = true;
    approved = false;
    try {
      const pending = sending.get(key);
      if (pending) {
        await pending;
        if (!active) return;
      }
      const updated = await workText.offer(scope);
      if (!active) return;
      if (offer && offer.workspaceMemberId !== updated.workspaceMemberId) clear();
      offer = updated;
      notice = notices.get(noticeKey(key, updated.workspaceMemberId));
      if (notice) expanded = true;
      stale = false;
    } catch (error) {
      if (!active) return;
      const code = nanoAccountError(error).code;
      if (['sign-in-required', 'device-revoked', 'workspace-not-found', 'feature-unavailable', 'safe-mode'].includes(code)) {
        clear();
        offer = undefined;
      }
      stale = true;
    } finally {
      busy = false;
    }
  }

  async function receive(owner: string, pending: Promise<NanoWorkTextAnswerV1>): Promise<void> {
    try {
      const response = await pending;
      if (!active) {
        if (response !== null) notices.set(owner, 'discarded');
        return;
      }
      if (response === null) {
        changed = true;
        return;
      }
      answer = response;
      draft = '';
    } catch {
      notices.set(owner, 'unconfirmed');
      if (active) notice = 'unconfirmed';
    }
  }

  function clear(): void {
    draft = '';
    answer = '';
    approved = false;
    notice = undefined;
    changed = false;
  }

  function startNew(): void {
    if (offer) notices.delete(noticeKey(key, offer.workspaceMemberId));
    clear();
  }

  async function send(): Promise<void> {
    if (!usable || !offer?.version || !approved || !draft.trim() || sending.has(key)) return;
    const owner = key;
    changed = false;
    const pending = receive(noticeKey(owner, offer.workspaceMemberId),
      workText.answer({ scope, requestId: crypto.randomUUID(), version: offer.version, text: draft }));
    sending.set(owner, pending);
    busy = true;
    approved = false;
    try {
      await pending;
    } finally {
      if (sending.get(owner) === pending) sending.delete(owner);
      busy = false;
      if (active) await refresh();
    }
  }
</script>

{#if offer}
  <section aria-label={$t('One work request')}>
    <div class="heading">
      <strong>{$t('One work request')}</strong>
      <Button variant="ghost" disabled={busy} onclick={() => { expanded = !expanded; approved = false; }}>
        {expanded ? $t('Collapse') : $t('Open')}
      </Button>
    </div>
    <p>{$t('Paid by {0}', [offer.payer])}</p>
    <p>{offer.personalLimitCredits === null ? $t('Shared company budget')
      : $t('My balance · {0} of {1} credits', [number(offer.personalAvailableCredits), number(offer.personalLimitCredits)])}
      · {$t('Reserved')} {number(offer.personalReservedCredits)}</p>
    {#if stale}
      <p role="alert">{$t('Current credits and terms are unavailable. Refresh before sending.')}</p>
    {:else if offer.status !== 'ready'}
      <p role="status">{$t(status[offer.status])}</p>
    {/if}
    {#if expanded}
      {#if changed}
        <p role="status">{$t('Terms changed. Your text was not sent. Review the new terms before confirming.')}</p>
      {/if}
      <p>{$t('Across all company workspaces, including practice. Until {0}.', [through(offer.periodEndUtc)])}</p>
      <div class="details">
        <strong>{$t('Who receives the text')}</strong>
        <p>{$t('Gateway')} · {offer.recipients.gatewayOperator} · {offer.recipients.gatewayRegion}</p>
        <p>{$t('Model provider')} · {offer.recipients.providerOperator} · {offer.recipients.providerRegion}</p>
        <p>{$t('Fast mode sends only this text. Files, chat history and personal notes stay out.')}</p>
      </div>
      {#if answer}
        <div class="details">
          <strong>{$t('Answer')}</strong>
          <p class="answer">{answer}</p>
        </div>
      {:else if notice === 'discarded'}
        <p role="alert">{$t('The request finished after you left. The answer was not saved. A new request may use more credits.')}</p>
      {:else if notice === 'unconfirmed'}
        <p role="alert">{$t('No answer was confirmed. This request may have used credits. It will not be sent again automatically.')}</p>
      {:else if offer.status === 'ready' && !stale}
        <label>
          {$t('Work text')}
          <textarea rows="4" bind:value={draft} spellcheck={false} autocomplete="off" disabled={busy}
            oninput={() => { approved = false; }}></textarea>
        </label>
        <label class="approval">
          <input type="checkbox" bind:checked={approved} disabled={!draft.trim() || busy} />
          <span>{$t('I agree to send this text to the listed recipients at the expense of {0}.', [offer.payer])}</span>
        </label>
        <p>{$t('The draft and answer are cleared when you leave these settings.')}</p>
      {/if}
      <div class="actions">
        {#if answer || notice}
          <Button disabled={busy} onclick={startNew}>{$t('Start a new request')}</Button>
        {:else if offer.status === 'ready' && !stale}
          <Button variant="primary" loading={busy} disabled={!usable || !approved || !draft.trim()} onclick={() => void send()}>
            {$t('Send work text')}
          </Button>
        {/if}
        <Button variant="ghost" disabled={busy} onclick={() => void refresh()}>{$t('Refresh terms')}</Button>
      </div>
    {/if}
  </section>
{/if}

<style>
  section, .details, label { display: grid; gap: var(--piui-space-2); min-width: 0; }
  section { margin-top: var(--piui-space-5); overflow-wrap: anywhere; }
  .heading, .actions, .approval { display: flex; gap: var(--piui-space-2); align-items: center; }
  .heading { justify-content: space-between; }
  .actions { flex-wrap: wrap; }
  .approval { align-items: flex-start; }
  p, label { margin: 0; font-size: var(--piui-text-sm); color: var(--piui-text-muted); }
  .details, textarea { border: 1px solid var(--piui-border); border-radius: var(--piui-radius-md); padding: var(--piui-space-3); }
  .details { background: var(--piui-bg-raised); }
  textarea { font: inherit; color: var(--piui-text); background: var(--piui-bg); min-width: 0; resize: vertical; }
  textarea:focus-visible, input:focus-visible { outline: 2px solid var(--piui-focus); }
  .answer { white-space: pre-wrap; }
  .answer, [role="alert"], .approval { color: var(--piui-text); }
</style>
