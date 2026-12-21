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
  import { revisionCopy } from '../../features/locale/revisionReview';
  import { workTextGuides } from '../../features/locale/workTextGuides';
  import MeetingNote from '../../shared/catalog/MeetingNote.svelte';
  import { Button } from '../../lib/ui';
  import { nanoAccountError } from '../../host-api/nanoAccountClient';
  import { workText, type NanoBusinessScopeV1, type NanoWorkTextAnswerV1, type NanoWorkTextOfferV1 } from '../../host-api/subscriptionCounters';

  let { scope, origin, maxRequestBytes, onAvailabilityChange = undefined }: {
    scope: NanoBusinessScopeV1; origin: string; maxRequestBytes?: number;
    onAvailabilityChange?: (state: 'loading' | 'available' | 'unavailable') => void;
  } = $props();
  let offer = $state.raw<NanoWorkTextOfferV1>();
  let loaded = $state(false);
  $effect(() => {
    onAvailabilityChange?.(!loaded ? 'loading' : offer ? 'available' : 'unavailable');
  });
  let expanded = $state(false);
  let busy = $state(false);
  let stale = $state(false);
  let notice = $state<Notice>();
  let unconfirmedVersion = $state<string>();
  let changed = $state(false);
  let approved = $state(false);
  let draft = $state('');
  let answer = $state('');
  let answerSource = $state('');
  let backup = $state.raw<{ value: string; prefix: string; original: string }>();
  let canRestore = $state(false);
  type Comparison = { base: string; original: string; revision: string; owner: NanoWorkTextOfferV1 };
  let comparison = $state.raw<Comparison>();
  const reviewText = $derived(revisionCopy[$language]);
  let meetingOpen = $state(false);
  let guideOpen = $state(false);
  let guideLabel = $state('');
  let inserted = $state('');
  let tooLong = $state(false);
  const guides = $derived(workTextGuides($language));
  const instruction = $derived(guides.find(([label]) => label === guideLabel)?.[1]);
  let active = true;
  const key = $derived(JSON.stringify([origin, scope.deviceId, scope.workspaceId]));
  const usable = $derived(offer?.status === 'ready' && !!offer.version && !stale && !busy && !notice);
  // The last paid answer may itself exhaust the budget. Only existing
  // material stays open locally, never the controls for a new request.
  const paused = $derived(!busy && !stale && !notice &&
    (offer?.status === 'limit' || offer?.status === 'expired' || offer?.status === 'review'));
  const canReview = $derived(usable || (paused && !!(answerSource || comparison || backup)));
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

  function openComparison() {
    if (!active || !canReview || !offer || guideOpen || meetingOpen || comparison) return;
    approved = tooLong = false;
    comparison = {
      base: draft, owner: offer, revision: answer,
      original: answer ? answerSource : draft.slice(inserted.length),
    };
  }

  function takeReview(owner: Comparison, reviewed: string, original: string): boolean {
    if (!active || !canReview || !offer || comparison !== owner || owner.owner !== offer
      || owner.base !== draft || owner.revision !== answer || !reviewed.trim() || !original.trim()) return false;
    const prior = answer ? answerSource : draft;
    const prefix = answer ? '' : inserted;
    const next = prefix + reviewed;
    approved = false;
    if (offer.version && !fits(next, offer.version)) return false;
    backup = { value: prior || original, prefix, original };
    canRestore = backup.value !== next;
    draft = next;
    inserted = prefix;
    answer = answerSource = '';
    return true;
  }

  function restore() {
    if (!backup || !canRestore || !canReview || !offer || comparison || guideOpen || meetingOpen) return;
    approved = false;
    if (offer.version && !fits(backup.value, offer.version)) return;
    draft = backup.value;
    inserted = backup.prefix;
    canRestore = false;
  }

  function toggleGuides(open: boolean): void {
    comparison = undefined;
    meetingOpen = false;
    guideOpen = open;
    guideLabel = '';
    approved = false;
    tooLong = false;
  }

  // The server bounds the complete UTF-8 JSON body, not the number of characters.
  // Use the same wire fields as work_text_answer; an actual UUID is allocated only for send.
  function fits(text: string, version: string, requestId = '00000000-0000-0000-0000-000000000000'): boolean {
    tooLong = maxRequestBytes !== undefined
      && new TextEncoder().encode(JSON.stringify({ version, requestId, text })).length > maxRequestBytes;
    if (tooLong) approved = false;
    return !tooLong;
  }

  function appendMeetingNote(note: string): boolean {
    if (!active || !usable || !offer?.version || !meetingOpen || !note.trim()) return false;
    if (draft === note || draft.endsWith('\n\n' + note)) return true;
    const next = draft ? draft + '\n\n' + note : note;
    approved = false;
    if (!fits(next, offer.version)) return false;
    canRestore = false;
    draft = next;
    return true;
  }

  function insertGuide(): void {
    if (!usable || !offer?.version || !guideOpen || inserted || !instruction || !draft.trim() || draft.startsWith(instruction)) return;
    const prefix = instruction + '\n\n';
    const next = prefix + draft;
    if (!fits(next, offer.version)) return;
    canRestore = false;
    inserted = prefix;
    draft = next;
    toggleGuides(false);
  }

  function removeGuide(): void {
    if (!usable || !inserted || !draft.startsWith(inserted)) return;
    canRestore = false;
    draft = draft.slice(inserted.length);
    inserted = '';
    toggleGuides(false);
  }

  function edit(value: string): void {
    canRestore = false;
    if (!value.startsWith(inserted)) inserted = '';
    approved = false;
    tooLong = false;
  }

  async function refresh(): Promise<void> {
    if (busy) return;
    busy = true;
    toggleGuides(false);
    try {
      const inFlight = new Map(sending);
      let updated = await workText.offer(scope);
      if (!active) return;
      const member = noticeKey(key, updated.workspaceMemberId);
      const pending = sending.get(member) ?? inFlight.get(member);
      if (pending) {
        await pending;
        if (!active) return;
        updated = await workText.offer(scope);
        if (!active) return;
      }
      if (offer && offer.workspaceMemberId !== updated.workspaceMemberId) clear();
      if (updated.status === 'unavailable') clear();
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
      if (active) loaded = true;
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
      answerSource = draft.slice(inserted.length);
      answer = response;
      draft = inserted = '';
      backup = undefined;
    } catch (error) {
      if (nanoAccountError(error).code === 'safe-mode') return;
      notices.set(owner, 'unconfirmed');
      if (active) {
        backup = undefined;
        unconfirmedVersion = offer?.version ?? undefined;
        notice = 'unconfirmed';
      }
    }
  }

  function clear(): void {
    inserted = '';
    draft = '';
    answer = answerSource = '';
    backup = undefined;
    toggleGuides(false);
    notice = undefined;
    unconfirmedVersion = undefined;
    changed = false;
  }

  function startNew(): void {
    if (offer) notices.delete(noticeKey(key, offer.workspaceMemberId));
    clear();
  }

  async function send(): Promise<void> {
    if (!usable || !offer?.version || !approved || comparison || guideOpen || meetingOpen || !draft.trim()) return;
    const owner = noticeKey(key, offer.workspaceMemberId);
    if (sending.has(owner)) return;
    const requestId = crypto.randomUUID();
    if (!fits(draft, offer.version, requestId)) return;
    // Keep the local source if terms changed before any text was sent.
    // The reply and uncertain paths in receive() both discard that copy.
    changed = false;
    const pending = receive(owner,
      workText.answer({ scope, requestId, version: offer.version, text: draft }));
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
      <Button variant="ghost" disabled={busy || !!comparison} onclick={() => { expanded = !expanded; toggleGuides(false); }}>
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
      {#if canReview && !guideOpen && !meetingOpen && (!answer || answerSource)}
        <div class="actions">
          <Button variant="ghost" aria-expanded={!!comparison}
            onclick={() => { if (comparison) toggleGuides(false); else openComparison(); }}>
            {comparison ? reviewText.close : answer ? reviewText.reply : reviewText.title}
          </Button>
          {#if !comparison && backup && canRestore}
            <Button variant="ghost" onclick={restore}>
              {backup.value === backup.prefix + backup.original ? reviewText.undo : reviewText.previous}
            </Button>
          {/if}
        </div>
        {#if backup && !comparison}
          <details>
            <summary>{reviewText.source}</summary>
            <textarea aria-label={reviewText.source} rows="4" readonly value={backup.original} autocomplete="off" spellcheck={false}></textarea>
          </details>
        {/if}
        {#if comparison}
          {@const owner = comparison}
          {#if inserted && !answer}<p>{reviewText.prefix}</p>{/if}
          {#await import('../../shared/catalog/RevisionReview.svelte')}
            <p role="status">{reviewText.busy}</p>
          {:then module}
            {@const Review = module.default}
            <Review language={$language} original={owner.original} revision={owner.revision}
              apply={(text, original) => takeReview(owner, text, original)} />
          {:catch}
            <p role="alert">{reviewText.missing}</p>
          {/await}
        {/if}
      {/if}
      {#if answer}
        <div class="details">
          <strong>{$t('Answer')}</strong>
          <p class="answer">{answer}</p>
        </div>
      {:else if notice === 'discarded'}
        <p role="alert">{$t('The request finished after you left. The answer was not saved. A new request may use more credits.')}</p>
      {:else if notice === 'unconfirmed'}
        <p role="alert">{$t('No answer was confirmed. This request may have used credits. It will not be sent again automatically.')}</p>
        {#if draft && !busy && !stale && offer.status === 'ready' && offer.version && offer.version === unconfirmedVersion}
          <label>
            {$t('Work text')}
            <textarea rows="4" readonly value={draft} spellcheck={false} autocomplete="off"></textarea>
          </label>
        {/if}
      {:else if paused && draft}
        <label>
          {$t('Work text')}
          <textarea rows="4" readonly value={draft} spellcheck={false} autocomplete="off"></textarea>
        </label>
        <p>{$t('The draft and answer are cleared when you leave these settings.')}</p>
      {:else if offer.status === 'ready' && !stale}
        {#if usable && !comparison && !guideOpen}
          <div class="actions">
            <Button variant="ghost" aria-expanded={meetingOpen}
              onclick={() => { meetingOpen = !meetingOpen; approved = false; tooLong = false; }}>
              {meetingOpen ? $t('Close subtitle review') : $t('Check against subtitles')}
            </Button>
          </div>
          {#if meetingOpen}
            <MeetingNote language={$language} append={appendMeetingNote} />
          {/if}
        {/if}
        {#if usable && !comparison && !meetingOpen && inserted}
          <div class="actions">
            <Button variant="ghost" onclick={removeGuide}>{$t('Remove inserted task')}</Button>
          </div>
        {:else if usable && !comparison && !meetingOpen}
          <div class="actions">
            <Button variant="ghost" aria-expanded={guideOpen} onclick={() => toggleGuides(!guideOpen)}>
              {guideOpen ? $t('Hide tasks') : $t('Document tasks')}
            </Button>
          </div>
          {#if guideOpen}
            <div class="details">
              <p>{$t('Paste only text you may share with the listed recipients. Remove secrets and unnecessary personal data. Check the result against the original before using it.')}</p>
              <label>
                {$t('Document task')}
                <select bind:value={guideLabel} onchange={() => { approved = false; tooLong = false; }}>
                  <option value="">{$t('Choose a task')}</option>
                  {#each guides as [label] (label)}
                    <option value={label}>{label}</option>
                  {/each}
                </select>
              </label>
              {#if instruction}
                <p role="status">{instruction}</p>
                <div class="actions">
                  <Button disabled={!draft.trim() || draft.startsWith(instruction)} onclick={insertGuide}>
                    {$t('Insert before my text')}
                  </Button>
                </div>
              {/if}
            </div>
          {/if}
        {/if}
        {#if tooLong}
          <p role="alert">{$t('The request exceeds the size limit. Shorten the text and try again.')}</p>
        {/if}
        <label>
          {$t('Work text')}
          <textarea rows="4" bind:value={draft} readonly={meetingOpen || !!comparison} spellcheck={false} autocomplete="off" disabled={busy}
            oninput={(event) => edit(event.currentTarget.value)}></textarea>
        </label>
        <label class="approval">
          <input type="checkbox" bind:checked={approved} disabled={!draft.trim() || busy || !!comparison || guideOpen || meetingOpen || tooLong} />
          <span>{$t('I agree to send this text to the listed recipients at the expense of {0}.', [offer.payer])}</span>
        </label>
        <p>{$t('The draft and answer are cleared when you leave these settings.')}</p>
      {/if}
      <div class="actions">
        {#if answer || notice}
          <Button disabled={busy || !!comparison} onclick={startNew}>{$t('Start a new request')}</Button>
        {:else if offer.status === 'ready' && !stale}
          <Button variant="primary" loading={busy} disabled={!usable || !approved || !!comparison || guideOpen || meetingOpen || !draft.trim()} onclick={() => void send()}>
            {$t('Send work text')}
          </Button>
        {/if}
        <Button variant="ghost" disabled={busy || !!comparison} onclick={() => void refresh()}>{$t('Refresh terms')}</Button>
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
  .details, textarea, select { border: 1px solid var(--piui-border); border-radius: var(--piui-radius-md); padding: var(--piui-space-3); }
  .details { background: var(--piui-bg-raised); }
  textarea, select, option { font: inherit; color: var(--piui-text); background: var(--piui-bg); min-width: 0; }
  textarea { resize: vertical; }
  select { max-width: 100%; }
  textarea:focus-visible, select:focus-visible, input:focus-visible { outline: 2px solid var(--piui-focus); }
  details > textarea { width: 100%; box-sizing: border-box; }
  details summary { cursor: pointer; }
  .answer { white-space: pre-wrap; }
  .answer, [role="alert"], .approval { color: var(--piui-text); }
</style>
