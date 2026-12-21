<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import Pencil from '@lucide/svelte/icons/pencil';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import { t } from '../../features/locale/language';
  import { hostRemote } from '../../host-api/transport';
  import {
    COMPANY_ORIGIN_VALIDATION_COPY,
    NANO_COMPANY_ERROR_COPY,
    nanoCompanyError,
    nanoCompanyHost,
    parseCompanyServerOrigin,
    type CompanyOriginValidationError,
    type NanoCompanyClient,
    type NanoCompanyErrorCode,
    type NanoCompanyStatusV1,
  } from '../../host-api/nanoCompany';
  import { Badge, Button, Field, Input, Skeleton } from '../../lib/ui';
  import { remoteMode } from '../nano/remoteMode';

  interface Props {
    /** Safe mode: no IPC is called and saved company server data stays hidden. */
    safeMode: boolean;
    /** Test seam; the settings screen uses the application's company client. */
    client?: NanoCompanyClient;
  }

  let { safeMode, client = nanoCompanyHost }: Props = $props();
  const uid = $props.id();

  type LoadState = 'idle' | 'loading' | 'ready' | 'error' | 'unsupported';
  type PendingAction = 'save' | 'open' | 'forget' | 'refresh';
  type SyncMode = 'initial' | 'background' | 'return';

  const CLOSE_RECHECK_DELAY_MS = 400;
  const POINTER_SYNC_COOLDOWN_MS = 1000;

  const blocked = $derived(safeMode || hostRemote || remoteMode);

  let status = $state.raw<NanoCompanyStatusV1 | undefined>(undefined);
  let loadState = $state<LoadState>('idle');
  let loadError = $state<NanoCompanyErrorCode | undefined>(undefined);
  let pendingAction = $state<PendingAction | undefined>(undefined);
  let actionError = $state<NanoCompanyErrorCode | undefined>(undefined);
  let actionNotice = $state<string | undefined>(undefined);

  let editing = $state(false);
  let draft = $state('');
  let submitted = $state(false);
  let blurred = $state(false);
  let confirmingOrigin = $state<string | undefined>(undefined);

  let originInput = $state<HTMLInputElement | null>(null);
  let formEl = $state<HTMLFormElement | null>(null);
  let confirmEl = $state<HTMLDivElement | null>(null);
  let changeButton = $state<HTMLButtonElement | null>(null);
  let forgetButton = $state<HTMLButtonElement | null>(null);
  let cancelForgetButton = $state<HTMLButtonElement | null>(null);
  let refreshButton = $state<HTMLButtonElement | null>(null);
  let editRefreshButton = $state<HTMLButtonElement | null>(null);

  let alive = true;
  let requestSeq = 0;
  let syncInFlight = false;
  let closeRecheckTimer: ReturnType<typeof setTimeout> | undefined = undefined;
  let lastStatusSyncAt = 0;

  const busy = $derived(pendingAction !== undefined);
  const showForm = $derived(status !== undefined && (status.origin === null || editing));
  const showForgetConfirm = $derived(
    status !== undefined && !editing && !status.open && confirmingOrigin !== undefined && status.origin === confirmingOrigin,
  );
  const parsedDraft = $derived(parseCompanyServerOrigin(draft));
  const typingHttpsPrefix = $derived(draft.length > 0 && 'https://'.startsWith(draft.toLowerCase()));
  const unchanged = $derived(status !== undefined && status.origin !== null && parsedDraft.ok && parsedDraft.origin === status.origin);
  const windowBlocksEdit = $derived(status !== undefined && status.origin !== null && status.open);

  const validationReason = $derived.by((): CompanyOriginValidationError | undefined => {
    if (parsedDraft.ok) return undefined;
    if (submitted) return parsedDraft.reason;
    if (draft.length === 0) return undefined;
    if (parsedDraft.reason === 'credentials-not-allowed' || parsedDraft.reason === 'origin-only') {
      return parsedDraft.reason;
    }
    if (parsedDraft.reason === 'https-required' && !typingHttpsPrefix) {
      return parsedDraft.reason;
    }
    return blurred ? parsedDraft.reason : undefined;
  });

  const fieldError = $derived(
    validationReason !== undefined
      ? $t(COMPANY_ORIGIN_VALIDATION_COPY[validationReason])
      : showForm && actionError === 'invalid-address'
        ? $t(NANO_COMPANY_ERROR_COPY['invalid-address'])
        : undefined,
  );

  const bannerError = $derived(
    actionError !== undefined && !(showForm && actionError === 'invalid-address')
      ? NANO_COMPANY_ERROR_COPY[actionError]
      : undefined,
  );

  function clearCloseRecheck(): void {
    if (closeRecheckTimer !== undefined) {
      clearTimeout(closeRecheckTimer);
      closeRecheckTimer = undefined;
    }
  }

  function scheduleCloseRecheck(): void {
    clearCloseRecheck();
    if (!alive || blocked || loadState === 'unsupported' || pendingAction !== undefined) return;
    closeRecheckTimer = setTimeout(() => {
      closeRecheckTimer = undefined;
      if (!alive || blocked || loadState === 'unsupported' || pendingAction !== undefined) return;
      if (status?.open !== true) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void syncStatus('background');
    }, CLOSE_RECHECK_DELAY_MS);
  }

  function resetAllState(): void {
    clearCloseRecheck();
    requestSeq += 1;
    syncInFlight = false;
    lastStatusSyncAt = 0;
    status = undefined;
    loadState = 'idle';
    loadError = undefined;
    pendingAction = undefined;
    actionError = undefined;
    actionNotice = undefined;
    editing = false;
    draft = '';
    submitted = false;
    blurred = false;
    confirmingOrigin = undefined;
  }

  function markUnsupportedHost(): void {
    clearCloseRecheck();
    status = undefined;
    loadState = 'unsupported';
    loadError = undefined;
    actionError = undefined;
    actionNotice = undefined;
    editing = false;
    confirmingOrigin = undefined;
  }

  function applyStatus(next: NanoCompanyStatusV1, preserveError: boolean = false): void {
    const previousOrigin = status?.origin;
    const originChanged = status !== undefined && previousOrigin !== next.origin;
    const wasEditing = editing;
    const hadUnsavedInitialDraft = previousOrigin === null && draft.trim().length > 0;
    status = next;
    loadState = 'ready';
    loadError = undefined;
    if (!next.open) {
      clearCloseRecheck();
    }
    if (next.open || (confirmingOrigin !== undefined && next.origin !== confirmingOrigin)) {
      confirmingOrigin = undefined;
    }
    if (!preserveError) {
      if (
        actionError === 'storage'
        || actionError === 'unavailable'
        || (!next.open && actionError === 'close-first')
      ) {
        actionError = undefined;
      }
    }
    if (originChanged) {
      if (next.origin === null) editing = false;
      if (next.origin !== null && !wasEditing) {
        draft = '';
        submitted = false;
        blurred = false;
        if (!preserveError && actionError === 'invalid-address') {
          actionError = undefined;
        }
      }
      if ((wasEditing || hadUnsavedInitialDraft) && !preserveError) {
        actionError = 'changed';
      }
    }
  }

  async function syncStatus(mode: SyncMode = 'background'): Promise<void> {
    if (!alive || blocked || loadState === 'unsupported' || pendingAction !== undefined) return;
    if (syncInFlight) {
      if (mode === 'return' && status?.open === true) {
        scheduleCloseRecheck();
      }
      return;
    }
    syncInFlight = true;
    const mySeq = ++requestSeq;
    lastStatusSyncAt = Date.now();
    if (mode === 'initial' && status === undefined) {
      loadState = 'loading';
      loadError = undefined;
    }
    try {
      const next = await client.status();
      if (!alive || blocked || mySeq !== requestSeq || pendingAction !== undefined) return;
      lastStatusSyncAt = Date.now();
      applyStatus(next);
      if (mode === 'return' && next.open) {
        scheduleCloseRecheck();
      }
    } catch (cause) {
      if (!alive || blocked || mySeq !== requestSeq) return;
      const err = nanoCompanyError(cause);
      if (err.code === 'unsupported-host') {
        markUnsupportedHost();
      } else if (status === undefined) {
        loadState = 'error';
        loadError = err.code;
      } else if (err.code === 'unavailable' || err.code === 'storage') {
        actionError = err.code;
      }
    } finally {
      if (mySeq === requestSeq) syncInFlight = false;
    }
  }

  async function refreshStatus(): Promise<void> {
    if (blocked || pendingAction !== undefined || status === undefined) return;
    const wasOpen = status.open;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const restoreFocus =
      active !== null && (active === refreshButton || active === editRefreshButton);

    clearCloseRecheck();
    const mySeq = ++requestSeq;
    syncInFlight = false;
    pendingAction = 'refresh';
    actionError = undefined;
    actionNotice = undefined;
    lastStatusSyncAt = Date.now();

    try {
      const next = await client.status();
      if (!alive || blocked || mySeq !== requestSeq) return;
      lastStatusSyncAt = Date.now();
      applyStatus(next, false);
      if (wasOpen && !next.open && restoreFocus) {
        void tick().then(() => {
          if (!alive || blocked) return;
          if (editing || status?.origin === null) {
            originInput?.focus();
          } else {
            changeButton?.focus();
          }
        });
      }
    } catch (cause) {
      if (!alive || blocked || mySeq !== requestSeq) return;
      const err = nanoCompanyError(cause);
      if (err.code === 'unsupported-host') {
        markUnsupportedHost();
        return;
      }
      actionError = err.code;
    } finally {
      if (mySeq === requestSeq) pendingAction = undefined;
    }
  }

  function handleSectionPointerEnter(): void {
    if (!alive || blocked || loadState === 'unsupported' || pendingAction !== undefined || syncInFlight) return;
    if (status?.open !== true) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    if (Date.now() - lastStatusSyncAt < POINTER_SYNC_COOLDOWN_MS) return;
    void syncStatus('background');
  }

  async function refreshAfterFailure(mySeq: number): Promise<void> {
    if (!alive || blocked || mySeq !== requestSeq) return;
    try {
      const next = await client.status();
      if (!alive || blocked || mySeq !== requestSeq) return;
      lastStatusSyncAt = Date.now();
      applyStatus(next, true);
    } catch (cause) {
      if (!alive || blocked || mySeq !== requestSeq) return;
      if (nanoCompanyError(cause).code === 'unsupported-host') {
        markUnsupportedHost();
      }
    }
  }

  $effect(() => {
    if (blocked) {
      resetAllState();
      return;
    }
    void untrack(() => {
      if (loadState === 'idle') void syncStatus('initial');
    });
  });

  onMount(() => {
    const handleReturn = (): void => {
      if (!alive || blocked || loadState === 'unsupported' || pendingAction !== undefined) return;
      void syncStatus('return');
    };
    const handleVisibility = (): void => {
      if (document.visibilityState === 'visible') handleReturn();
    };
    if (typeof window !== 'undefined') window.addEventListener('focus', handleReturn);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      alive = false;
      requestSeq += 1;
      clearCloseRecheck();
      if (typeof window !== 'undefined') window.removeEventListener('focus', handleReturn);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', handleVisibility);
    };
  });

  function startEdit(): void {
    if (blocked || busy || status === undefined || status.origin === null || status.open) return;
    confirmingOrigin = undefined;
    actionError = undefined;
    actionNotice = undefined;
    draft = status.origin;
    submitted = false;
    blurred = false;
    editing = true;
    void tick().then(() => {
      originInput?.focus();
      originInput?.select();
    });
  }

  function cancelEdit(): void {
    if (busy) return;
    editing = false;
    draft = '';
    submitted = false;
    blurred = false;
    if (actionError === 'invalid-address' || actionError === 'changed') {
      actionError = undefined;
    }
    void tick().then(() => changeButton?.focus());
  }

  function handleDraftInput(): void {
    actionNotice = undefined;
    if (actionError === 'invalid-address') actionError = undefined;
  }

  function handleEscape(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || event.defaultPrevented || busy) return;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (showForgetConfirm && confirmEl !== null && active !== null && confirmEl.contains(active)) {
      event.preventDefault();
      event.stopPropagation();
      cancelForget();
      return;
    }
    if (editing && status?.origin !== null && formEl !== null && active !== null && formEl.contains(active)) {
      event.preventDefault();
      event.stopPropagation();
      cancelEdit();
    }
  }

  async function saveAddress(): Promise<void> {
    if (blocked || pendingAction !== undefined || status === undefined) return;
    submitted = true;
    actionNotice = undefined;
    if (status.origin !== null && status.open) {
      actionError = 'close-first';
      return;
    }
    const parsed = parseCompanyServerOrigin(draft);
    if (!parsed.ok) {
      originInput?.focus();
      return;
    }
    if (status.origin !== null && parsed.origin === status.origin) return;

    clearCloseRecheck();
    const expected = status.origin;
    const mySeq = ++requestSeq;
    syncInFlight = false;
    pendingAction = 'save';
    actionError = undefined;
    confirmingOrigin = undefined;

    try {
      const next = await client.save(parsed.origin, expected);
      if (!alive || blocked || mySeq !== requestSeq) return;
      lastStatusSyncAt = Date.now();
      applyStatus(next, true);
      editing = false;
      draft = '';
      submitted = false;
      blurred = false;
      actionNotice = 'Server address saved. Nothing was opened or contacted.';
    } catch (cause) {
      if (!alive || blocked || mySeq !== requestSeq) return;
      const err = nanoCompanyError(cause);
      if (err.code === 'unsupported-host') {
        markUnsupportedHost();
        return;
      }
      actionError = err.code;
      if (err.code !== 'invalid-address') await refreshAfterFailure(mySeq);
    } finally {
      if (mySeq === requestSeq) pendingAction = undefined;
    }
  }

  function handleSubmit(event: SubmitEvent): void {
    event.preventDefault();
    void saveAddress();
  }

  async function openPortal(): Promise<void> {
    if (blocked || pendingAction !== undefined || status === undefined || status.origin === null) return;
    clearCloseRecheck();
    const expected = status.origin;
    const mySeq = ++requestSeq;
    syncInFlight = false;
    pendingAction = 'open';
    actionError = undefined;
    actionNotice = undefined;
    confirmingOrigin = undefined;
    lastStatusSyncAt = Date.now();

    try {
      const next = await client.open(expected);
      if (!alive || blocked || mySeq !== requestSeq) return;
      lastStatusSyncAt = Date.now();
      applyStatus(next, true);
    } catch (cause) {
      if (!alive || blocked || mySeq !== requestSeq) return;
      const err = nanoCompanyError(cause);
      if (err.code === 'unsupported-host') {
        markUnsupportedHost();
        return;
      }
      actionError = err.code;
      await refreshAfterFailure(mySeq);
    } finally {
      if (mySeq === requestSeq) pendingAction = undefined;
    }
  }

  function requestForget(): void {
    if (blocked || busy || status === undefined || status.origin === null || status.open) return;
    actionError = undefined;
    actionNotice = undefined;
    confirmingOrigin = status.origin;
    void tick().then(() => cancelForgetButton?.focus());
  }

  function cancelForget(): void {
    if (busy) return;
    confirmingOrigin = undefined;
    void tick().then(() => forgetButton?.focus());
  }

  async function confirmForget(): Promise<void> {
    if (
      blocked
      || pendingAction !== undefined
      || status === undefined
      || confirmingOrigin === undefined
      || status.origin !== confirmingOrigin
    ) {
      return;
    }
    if (status.open) {
      confirmingOrigin = undefined;
      actionError = 'close-first';
      return;
    }

    clearCloseRecheck();
    const expected = confirmingOrigin;
    const mySeq = ++requestSeq;
    syncInFlight = false;
    pendingAction = 'forget';
    actionError = undefined;
    actionNotice = undefined;

    try {
      const next = await client.forget(expected);
      if (!alive || blocked || mySeq !== requestSeq) return;
      lastStatusSyncAt = Date.now();
      confirmingOrigin = undefined;
      editing = false;
      draft = '';
      submitted = false;
      blurred = false;
      applyStatus(next, true);
      actionNotice = 'Saved company server was forgotten.';
    } catch (cause) {
      if (!alive || blocked || mySeq !== requestSeq) return;
      const err = nanoCompanyError(cause);
      if (err.code === 'unsupported-host') {
        markUnsupportedHost();
        return;
      }
      confirmingOrigin = undefined;
      actionError = err.code;
      await refreshAfterFailure(mySeq);
    } finally {
      if (mySeq === requestSeq) pendingAction = undefined;
    }
  }
</script>

<svelte:window onkeydown={handleEscape} />

<section
  class="company-server"
  aria-labelledby={`${uid}-heading`}
  onpointerenter={handleSectionPointerEnter}
>
  <div class="title-row">
    <h2 id={`${uid}-heading`}>{$t('Company server')}</h2>
    {#if !blocked && status !== undefined}
      {#if status.origin === null}
        <Badge>{$t('Not set')}</Badge>
      {:else if status.open}
        <Badge tone="success">{$t('Window open')}</Badge>
      {:else}
        <Badge tone="info">{$t('Address saved')}</Badge>
      {/if}
    {/if}
  </div>

  {#if safeMode}
    <p class="lead">{$t('Safe mode is on: company server settings are unavailable.')}</p>
  {:else if hostRemote || remoteMode}
    <p class="lead">{$t('Company server settings are only available on this computer.')}</p>
  {:else if loadState === 'unsupported'}
    <p class="lead">{$t('This version of Nano Desktop does not support a separate company server yet.')}</p>
  {:else if status === undefined && (loadState === 'idle' || loadState === 'loading')}
    <div class="loading" aria-busy="true"><Skeleton lines={2} /></div>
  {:else if status === undefined}
    <p class="notice notice--error" role="alert">
      <TriangleAlert size={14} aria-hidden="true" />
      <span>{$t(NANO_COMPANY_ERROR_COPY[loadError ?? 'unknown'])}</span>
    </p>
    <div class="actions">
      <Button size="sm" onclick={() => void syncStatus('initial')}>
        {#snippet leading()}<RefreshCw aria-hidden="true" />{/snippet}
        {$t('Check again')}
      </Button>
    </div>
  {:else}
    {#if showForm}
      <p class="lead">{$t('The portal opens in a separate window. Local chats and tools keep their current connections.')}</p>
    {/if}

    {#if bannerError}
      <p class="notice notice--error" role="alert">
        <TriangleAlert size={14} aria-hidden="true" />
        <span>{$t(bannerError)}</span>
      </p>
    {/if}

    {#if actionNotice}
      <p class="notice notice--status" role="status">{$t(actionNotice)}</p>
    {/if}

    {#if showForm}
      <form bind:this={formEl} class="rows" onsubmit={handleSubmit} novalidate>
        {#if editing && status.origin !== null}
          <div class="row">
            <div class="row__text">
              <span class="row__label">{$t('Current address')}</span>
              <code class="origin">{status.origin}</code>
            </div>
          </div>
        {/if}

        <div class="row row--stack">
          {#if windowBlocksEdit}
            <p class="inline-note" role="status">
              {$t('Close the company window before changing or forgetting its address.')}
            </p>
          {/if}

          <Field
            label={$t('Server address')}
            for={`${uid}-origin`}
            error={fieldError}
            description={$t('Enter an address starting with https://. Do not enter passwords or tokens here — sign in inside the company window.')}
          >
            <Input
              id={`${uid}-origin`}
              bind:ref={originInput}
              bind:value={draft}
              type="url"
              inputmode="url"
              placeholder="https://portal.example.com"
              invalid={fieldError !== undefined}
              disabled={busy || windowBlocksEdit}
              autocomplete="off"
              autocapitalize="none"
              spellcheck={false}
              oninput={handleDraftInput}
              onblur={() => { blurred = true; }}
            />
          </Field>

          {#if parsedDraft.ok && fieldError === undefined}
            <div class="preview" role="status">
              <span class="preview__label">{$t('Address to save')}</span>
              <code class="origin">{parsedDraft.origin}</code>
              {#if unchanged}
                <small>{$t('This address is already saved.')}</small>
              {:else}
                <small>{$t('Saving remembers this address on this device without opening the window or checking the network.')}</small>
              {/if}
            </div>
          {/if}

          <div class="actions">
            <Button
              type="submit"
              variant="primary"
              loading={pendingAction === 'save'}
              disabled={busy || windowBlocksEdit || unchanged}
            >
              {status.origin === null ? $t('Save address') : $t('Save new address')}
            </Button>
            {#if windowBlocksEdit}
              <Button
                bind:ref={editRefreshButton}
                variant="ghost"
                onclick={() => void refreshStatus()}
                loading={pendingAction === 'refresh'}
                disabled={busy}
              >
                {#snippet leading()}<RefreshCw aria-hidden="true" />{/snippet}
                {$t('Refresh status')}
              </Button>
            {/if}
            {#if editing && status.origin !== null}
              <Button variant="ghost" disabled={busy} onclick={cancelEdit}>{$t('Cancel')}</Button>
            {/if}
          </div>
        </div>
      </form>
    {:else if status.origin !== null}
      <div class="rows">
        <div class="row">
          <div class="row__text">
            <span class="row__label">{$t('Saved server')}</span>
            <code class="origin">{status.origin}</code>
            <small>
              {status.open
                ? $t('The company window is currently open. Close it before changing or forgetting the address.')
                : $t('Sign in inside the separate company window. This address is not used for local AI chats.')}
            </small>
          </div>
        </div>

        <div class="row row--actions">
          <div class="actions">
            <Button
              variant="primary"
              onclick={() => void openPortal()}
              loading={pendingAction === 'open'}
              disabled={busy}
            >
              {#snippet leading()}<ExternalLink aria-hidden="true" />{/snippet}
              {$t('Open')}
            </Button>
            {#if status.open}
              <Button
                bind:ref={refreshButton}
                variant="ghost"
                onclick={() => void refreshStatus()}
                loading={pendingAction === 'refresh'}
                disabled={busy}
              >
                {#snippet leading()}<RefreshCw aria-hidden="true" />{/snippet}
                {$t('Refresh status')}
              </Button>
            {/if}
            <Button
              bind:ref={changeButton}
              onclick={startEdit}
              disabled={busy || status.open}
            >
              {#snippet leading()}<Pencil aria-hidden="true" />{/snippet}
              {$t('Change')}
            </Button>
            <Button
              bind:ref={forgetButton}
              variant="ghost"
              onclick={requestForget}
              disabled={busy || status.open}
            >
              {#snippet leading()}<Trash2 aria-hidden="true" />{/snippet}
              {$t('Forget')}
            </Button>
          </div>
        </div>

        {#if showForgetConfirm}
          <div
            bind:this={confirmEl}
            class="row row--stack confirm"
            role="group"
            aria-labelledby={`${uid}-forget-title`}
          >
            <strong id={`${uid}-forget-title`}>{$t('Forget this company server address?')}</strong>
            <code class="origin">{status.origin}</code>
            <small>
              {$t('Removes the saved server address on this device. Your local AI chats and Nano account are not affected.')}
            </small>
            <div class="actions">
              <Button
                variant="danger"
                onclick={() => void confirmForget()}
                loading={pendingAction === 'forget'}
                disabled={busy}
              >
                {$t('Forget address')}
              </Button>
              <Button
                bind:ref={cancelForgetButton}
                variant="ghost"
                onclick={cancelForget}
                disabled={busy}
              >
                {$t('Cancel')}
              </Button>
            </div>
          </div>
        {/if}
      </div>
    {/if}
  {/if}
</section>

<style>
  .company-server {
    min-width: 0;
  }
  .title-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--piui-space-2) var(--piui-space-3);
    margin-bottom: var(--piui-space-3);
  }
  h2 {
    margin: 0;
    font-size: var(--piui-text-xl);
    font-weight: var(--piui-weight-semibold);
  }
  .lead {
    margin: 0 0 var(--piui-space-4);
    color: var(--piui-text-muted);
    line-height: var(--piui-leading-normal);
    overflow-wrap: anywhere;
  }
  .loading {
    padding: var(--piui-space-2) 0;
  }
  .rows {
    margin: 0;
    border: 1px solid var(--piui-border-subtle);
    border-radius: var(--piui-radius-md);
    background: var(--piui-bg-raised);
    min-width: 0;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--piui-space-3);
    padding: var(--piui-space-3) var(--piui-space-4);
    min-width: 0;
  }
  .row + .row {
    border-top: 1px solid var(--piui-border-subtle);
  }
  .row--stack {
    display: grid;
    align-items: stretch;
    justify-content: stretch;
    gap: var(--piui-space-3);
  }
  .row--actions {
    padding-block: var(--piui-space-3);
  }
  .row__text {
    display: grid;
    gap: var(--piui-space-1);
    flex: 1 1 220px;
    min-width: 0;
  }
  .row__label,
  .preview__label {
    color: var(--piui-text-muted);
    font-size: var(--piui-text-xs);
    font-weight: var(--piui-weight-medium);
  }
  .row__text small,
  .preview small,
  .confirm small {
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
    line-height: var(--piui-leading-normal);
    overflow-wrap: anywhere;
  }
  .origin {
    font-family: var(--piui-font-mono);
    font-size: var(--piui-text-sm);
    color: var(--piui-text);
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .preview {
    display: grid;
    gap: var(--piui-space-1);
    padding: var(--piui-space-2) var(--piui-space-3);
    border: 1px solid var(--piui-border-subtle);
    border-radius: var(--piui-radius-sm);
    background: var(--piui-bg-sunken);
    min-width: 0;
  }
  .inline-note {
    margin: 0;
    color: var(--piui-warning-text);
    font-size: var(--piui-text-sm);
    line-height: var(--piui-leading-normal);
    overflow-wrap: anywhere;
  }
  .confirm {
    background: var(--piui-bg-sunken);
  }
  .confirm strong {
    font-size: var(--piui-text-md);
    font-weight: var(--piui-weight-semibold);
    overflow-wrap: anywhere;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--piui-space-2);
    min-width: 0;
  }
  .notice {
    display: flex;
    align-items: flex-start;
    gap: var(--piui-space-2);
    margin: 0 0 var(--piui-space-4);
    padding: var(--piui-space-2) var(--piui-space-3);
    border-radius: var(--piui-radius-sm);
    font-size: var(--piui-text-sm);
    line-height: var(--piui-leading-normal);
    overflow-wrap: anywhere;
  }
  .notice :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .notice--error {
    border: 1px solid var(--piui-danger-border);
    background: var(--piui-danger-surface);
    color: var(--piui-danger-text);
  }
  .notice--status {
    border: 1px solid var(--piui-border-subtle);
    background: var(--piui-bg-sunken);
    color: var(--piui-text);
  }

  @media (max-width: 420px) {
    .row {
      padding: var(--piui-space-3);
    }
    .actions {
      gap: var(--piui-space-2);
    }
  }
</style>
