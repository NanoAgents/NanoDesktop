<script lang="ts">
  import { untrack } from 'svelte';
  import type { NanoWebSendPreviewV1, NanoWebSendV2 } from '../../../../../contracts/nano-web-send-v1';
  import { t } from '../../features/locale/language';
  import { listChatFiles, type ChatFileV1 } from '../../host-api/chatFilesClient';
  import { NANO_WEB_SEND_ERROR_COPY, NanoWebSendOperationError, nanoWebSend } from '../../host-api/nanoWebSendClient';
  import { Button, Dialog } from '../../lib/ui';
  import { useLocation } from '../location/context';
  import { nanoAccount } from '../nano/nanoAccount.svelte';
  import WebContextLink from './WebContextLink.svelte';

  interface Props {
    sessionId: string;
    onClose: () => void;
  }
  let { sessionId, onClose }: Props = $props();

  const location = useLocation();
  let files = $state.raw<ChatFileV1[]>([]);
  let loading = $state(false);
  let sending = $state(false);
  let checking = $state(false);
  let workspaceId = $state<string>();
  let approved = $state.raw<ReadonlySet<string>>(new Set());
  let included = $state.raw<ReadonlySet<string>>(new Set());
  let consent = $state(false);
  let separate = $state(false);
  let error = $state('');
  let notice = $state('');
  let preview = $state.raw<NanoWebSendPreviewV1>();
  let result = $state.raw<NanoWebSendV2>();
  let sequence = 0;

  const signedIn = $derived(nanoAccount.status?.state === 'signed-in' && nanoAccount.status?.capabilities?.contextTransfer !== false);
  const workspaces = $derived(signedIn ? (nanoAccount.status?.workspaces ?? []) : []);
  const target = $derived(workspaces.find((workspace) => workspace.id === workspaceId));
  const owner = $derived(JSON.stringify([sessionId, signedIn, nanoAccount.status?.server.origin, nanoAccount.status?.device?.id,
    nanoAccount.status?.selectedWorkspaceId, location.current?.cloudOwnerGeneration, target?.id, target?.name, target?.role]));
  const pending = $derived(preview?.pending);
  const retry = $derived(!!pending && !separate);
  const messages = $derived((preview?.messages ?? []).filter((m) => included.has(m.id)).map((m) => m.id));
  const attachmentIds = $derived(retry && pending ? pending.attachmentIds : files.filter((file) => approved.has(file.id)).map((file) => file.id));
  const available = $derived(new Set(files.filter((file) => !file.unavailable).map((file) => file.id)));
  const missing = $derived((retry && pending?.unavailable) || attachmentIds.some((id) => !available.has(id)));
  const busy = $derived(sending || checking);
  const ready = $derived(signedIn && !!target && !!preview && messages.length > 0 && !missing && !busy && !loading);

  $effect(() => {
    if (workspaceId === undefined && workspaces.length === 1) workspaceId = workspaces[0]?.id;
    else if (workspaceId !== undefined && target === undefined) workspaceId = undefined;
  });

  // A change of account, workspace, profile or local session drops both the
  // request and every displayed result. A → B → A also advances sequence.
  $effect(() => {
    const key = owner;
    untrack(() => { void load(key); });
    return () => { sequence += 1; };
  });

  function reason(failure: unknown): string {
    const code = failure instanceof NanoWebSendOperationError ? failure.code : 'unavailable';
    return NANO_WEB_SEND_ERROR_COPY[code];
  }

  async function load(key: string, failure = '', preserve = false): Promise<void> {
    const oldMessages = included;
    const oldFiles = approved;
    const wasEditing = preserve && separate;
    const revision = ++sequence;
    const id = target?.id;
    loading = !!id;
    preview = undefined;
    result = undefined;
    sending = checking = separate = consent = false;
    files = [];
    approved = new Set();
    included = new Set();
    error = failure;
    notice = '';
    if (!id) return;
    try {
      const [copy, listing] = await Promise.all([
        nanoWebSend.preview({ sessionId, workspaceId: id }),
        listChatFiles(sessionId).catch(() => undefined),
      ]);
      if (sequence !== revision || owner !== key) return;
      files = listing ?? [];
      if (!listing) notice = 'The chat files could not be listed. The chat can still be sent without files.';
      preview = copy;
      // On a final refusal never widen a reviewed subset to the whole chat.
      // A missing row or file requires a fresh, empty selection.
      const saved = copy.pending;
      const matchesEdit = saved && saved.messages.length === oldMessages.size && saved.messages.every((id) => oldMessages.has(id))
        && saved.attachmentIds.length === oldFiles.size && saved.attachmentIds.every((id) => oldFiles.has(id));
      if (copy.pending && (!wasEditing || matchesEdit)) {
        included = new Set(copy.pending.messages);
        approved = new Set(copy.pending.attachmentIds);
      } else if (preserve) {
        separate = !!copy.pending;
        const same = [...oldMessages].every((id) => copy.messages.some((row) => row.id === id))
          && [...oldFiles].every((id) => files.some((file) => file.id === id && !file.unavailable));
        if (same) {
          included = oldMessages;
          approved = oldFiles;
        }
      } else {
        included = new Set(copy.messages.map((item) => item.id));
      }
    } catch (problem) {
      if (sequence === revision && owner === key) {
        error = problem instanceof NanoWebSendOperationError && problem.code === 'offline'
          ? 'Nano could not be reached. Nothing was changed.' : reason(problem);
      }
    } finally {
      if (sequence === revision) loading = false;
    }
  }

  function changed(): void {
    consent = false;
    error = '';
  }

  function toggle(collection: ReadonlySet<string>, id: string, on: boolean): ReadonlySet<string> {
    const next = new Set(collection);
    if (on) next.add(id);
    else next.delete(id);
    changed();
    return next;
  }

  function edit(): void {
    separate = true;
    included = new Set();
    approved = new Set();
    changed();
  }

  async function send(): Promise<void> {
    if (!ready || !consent || !target || !preview) return;
    const revision = sequence;
    const key = owner;
    sending = true;
    error = '';
    try {
      const response = await nanoWebSend.send({
        sessionId,
        workspaceId: target.id,
        selection: { ticket: preview.ticket, messages, intent: retry ? 'retry' : separate ? 'separate' : 'copy' },
        attachmentIds,
        consent: true,
      });
      if (sequence === revision && owner === key) result = response;
    } catch (failure) {
      if (sequence === revision && owner === key) await load(key, reason(failure), true);
    } finally {
      if (sequence === revision) sending = false;
    }
  }

  async function checkReceipt(): Promise<void> {
    if (!target || !preview || !pending?.canCheck || busy) return;
    const revision = sequence;
    const key = owner;
    checking = true;
    changed();
    try {
      const response = await nanoWebSend.receipt({ sessionId, workspaceId: target.id, ticket: preview.ticket });
      if (sequence !== revision || owner !== key) return;
      if (response) result = response;
      else error = 'No accessible receipt was found. Nothing was sent again.';
    } catch (failure) {
      if (sequence === revision && owner === key) error = reason(failure);
    } finally {
      if (sequence === revision) checking = false;
    }
  }
</script>

<Dialog open title={$t('Continue in Nano Web')} size="sm" closeLabel={$t('Close')} dismissible={!busy}
  onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
  {#if !signedIn}
    <p>{$t('Sign in to Nano to continue this chat in Nano Web.')}</p>
  {:else if result && target}
    <p role="status">
      {#if result.replayed}
        {$t('This copy is already in {0}. No second dialog was created.', [result.workspaceName])}
      {:else}
        {$t('Sent to {0}', [result.workspaceName])} · {$t(result.imported === 1 ? '{0} message' : '{0} messages', [result.imported])} · {$t(result.attachments === 1 ? '{0} file' : '{0} files', [result.attachments])}
      {/if}
    </p>
    {#if result.transferId}
      <WebContextLink workspaceId={target.id} transferId={result.transferId} />
    {/if}
  {:else if busy}
    <p role="status">{$t(checking ? 'Checking for a copy without resending…' : 'Sending this chat to Nano Web…')}</p>
  {:else}
    <p>{$t('Only the selected messages and files go to the workspace. The copy follows its access rules. The original chat and local permissions stay here.')}</p>
    {#if workspaces.length}
      <fieldset>
        <legend>{$t('Nano workspace')}</legend>
        {#each workspaces as workspace (workspace.id)}
          <label class="choice">
            <input type="radio" name="workspace" value={workspace.id} bind:group={workspaceId} onchange={changed} />
            <span>{workspace.name}</span>
          </label>
        {/each}
      </fieldset>
    {:else}
      <p>{$t('No Nano workspace is available.')}</p>
    {/if}
    {#if loading}
      <p role="status">{$t('Checking messages and files…')}</p>
    {:else if target && preview}
      {#if preview.previousTransferId}
        <WebContextLink workspaceId={target.id} transferId={preview.previousTransferId} />
      {/if}
      {#if pending}
        <div class="pending">
          <p>{$t('The last copy has no confirmation yet. Checking a receipt sends no chat content.')}</p>
          {#if pending.canCheck}
            <Button variant="ghost" onclick={() => void checkReceipt()}>{$t('Check for existing copy')}</Button>
          {/if}
          {#if retry}
            {#if missing}<p class="error">{$t('The profile, a message or a file changed. This copy cannot be sent again.')}</p>{/if}
            <Button variant="ghost" onclick={edit}>{$t('Choose a different selection')}</Button>
          {:else}
            <p>{$t('Sending a different selection can create another dialog. It replaces this pending attempt on the computer.')}</p>
          {/if}
        </div>
      {/if}
      <fieldset>
        <legend>{$t('Messages to copy · {0} of {1}', [messages.length, preview.messages.length])}</legend>
        {#if preview.messages.length}
          {#if !retry}
            <Button variant="ghost" onclick={() => {
              included = new Set(messages.length ? [] : preview?.messages.map((m) => m.id));
              changed();
            }}>{$t(messages.length ? 'Clear message selection' : 'Select all messages')}</Button>
          {/if}
          <div class="message-list">
            {#each preview.messages as row, index (row.id)}
              <div class="choice">
                <input type="checkbox" aria-label={$t('Select message {0}', [index + 1])} checked={included.has(row.id)} disabled={retry}
                  onchange={(event) => (included = toggle(included, row.id, event.currentTarget.checked))} />
                <details>
                  <summary><b>{$t(row.role === 'user' ? 'You' : 'Assistant')}</b> · {row.text}</summary>
                  <p>{row.text}</p>
                </details>
              </div>
            {/each}
          </div>
        {:else}
          <p>{$t('This chat has no complete messages to send yet. Nothing was changed.')}</p>
        {/if}
      </fieldset>
      <fieldset>
        <legend>{$t('Chat files to send')}</legend>
        {#if files.length}
          <p class="hint">{$t('No file is sent unless you select it.')}</p>
          {#each files as file (file.id)}
            <label class="choice">
              <input type="checkbox" checked={approved.has(file.id)} disabled={retry || file.unavailable === true}
                onchange={(event) => (approved = toggle(approved, file.id, event.currentTarget.checked))} />
              <span>{file.name}{#if file.unavailable} <small>· {$t('Unavailable on this device')}</small>{/if}</span>
            </label>
          {/each}
        {:else}
          <p class="hint">{$t('This chat has no files.')}</p>
        {/if}
      </fieldset>
      <label class="choice consent">
        <input type="checkbox" bind:checked={consent} disabled={!ready} />
        <span>{$t('I agree to send this chat selection to “{0}”.', [target.name])}
          {$t(messages.length === 1 ? '{0} message' : '{0} messages', [messages.length])} · {$t(attachmentIds.length === 1 ? '{0} file' : '{0} files', [attachmentIds.length])}
        </span>
      </label>
      {#if notice}<p class="hint">{$t(notice)}</p>{/if}
    {:else if target}
      <Button variant="ghost" onclick={() => void load(owner, '', true)}>{$t('Review selection again')}</Button>
    {/if}
  {/if}
  {#if error}<p class="error" role="alert">{$t(error)}</p>{/if}
  {#snippet footer()}
    {#if !busy}<Button variant="ghost" onclick={onClose}>{$t('Close')}</Button>{/if}
    {#if !busy && !result && signedIn}
      <Button variant="primary" disabled={!ready || !consent} onclick={() => void send()}>{$t(retry ? 'Retry this copy' : 'Send to Nano Web')}</Button>
    {/if}
  {/snippet}
</Dialog>

<style>
  fieldset, .pending { display: grid; min-width: 0; gap: var(--piui-space-2); margin: 0; padding: var(--piui-space-2); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-sm); }
  p { margin: 0; overflow-wrap: anywhere; }
  .choice { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--piui-space-2); align-items: center; min-height: 32px; overflow-wrap: anywhere; }
  .message-list { max-height: 25vh; overflow-y: auto; }
  details { min-width: 0; }
  summary { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; cursor: pointer; }
  details p { margin: var(--piui-space-2) 0; white-space: pre-wrap; }
  .consent { margin-top: var(--piui-space-3); }
  .hint, small { color: var(--piui-text-muted); }
  .error { color: var(--piui-danger); }
  input { accent-color: var(--piui-accent); }
  input:focus-visible, summary:focus-visible { outline: 2px solid var(--piui-focus); outline-offset: -1px; }
</style>
