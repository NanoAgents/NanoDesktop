<script lang="ts">
  import { tick, untrack } from 'svelte';
  import Printer from '@lucide/svelte/icons/printer';
  import type { ConversationOwner } from '../../../../../contracts/conversation-presentation-v1';
  import { t, language } from '../../features/locale/language';
  import { Button, EmptyState, IconButton, toasts } from '../../lib/ui';
  import SelectionActions from '../chat/transcript/SelectionActions.svelte';
  import { quoteDraft } from '../chat/transcript/selectionQuote';
  import ConversationSurface from '../../shared/conversation/ConversationSurface.svelte';
  import { ConversationController } from '../../shared/conversation/conversationController.svelte';
  import CloudLinkedSuggestions from '../../shared/cloud-conversations/ui/CloudLinkedSuggestions.svelte';
  import WorkStatus from '../../shared/work/WorkStatus.svelte';
  import { cloudWorkStatus } from './cloudWorkStatus';
  import CloudComposer from './CloudComposer.svelte';
  import CloudNotice from './CloudNotice.svelte';
  import { cloudErrorCopy, type CloudConversations } from './cloudConversations.svelte';
  import type { CloudCopy } from './cloudPresentation';

  interface Props {
    cloud: CloudConversations;
    sessionId: string;
    onNew: () => void;
  }
  let { cloud, sessionId, onNew }: Props = $props();

  const rich = $derived(cloud.rich);
  const copy = $derived<CloudCopy>({
    // A server file of a rich owner is downloadable; every other attachment keeps the generic card.
    attachmentUnavailable: $t('Cloud attachments cannot be opened in Nano Desktop yet.'),
    working: $t('Working…'),
    failed: $t('The reply could not be completed.'),
    stopped: $t('The reply was stopped.'),
  });
  const snapshot = $derived(cloud.snapshot(sessionId, copy));
  const identity = $derived(cloud.identity(sessionId));
  const status = $derived(cloud.status(sessionId));
  const failure = $derived(cloud.historyError(sessionId));
  const record = $derived(cloud.conversations.find((item) => item.id === sessionId));
  // The temporary conversation is never listed: it is named as what it is.
  const title = $derived(record?.title?.trim() || (rich?.temporarySession === sessionId ? $t('Temporary chat') : $t('Untitled conversation')));
  const running = $derived(status?.phase === 'sending' || status?.phase === 'streaming');

  let portal = $state<HTMLElement | null>(null);
  let controller = $state.raw<ConversationController>();
  // A cloud side question is the owner's own branch at that answer.
  const branchControl = (blockId: string) => snapshot?.messageControls
    ?.find((control) => control.blockId === blockId && control.actions.some((item) => item.kind === 'branch' && !item.disabled));

  let asking = $state(false);
  async function askAbout(text: string, blockId: string): Promise<void> {
    const control = branchControl(blockId);
    if (!control || asking) return;
    asking = true;
    try {
      // A refused or unconfirmed branch quotes nothing and says so on its source.
      const unopened = await cloud.askInBranch(sessionId, control.id, quoteDraft(text));
      if (unopened !== undefined) {
        toasts.show({ tone: 'neutral', title: $t('Branch created.'), action: { label: $t('Open'), run: () => cloud.open({ name: 'conversation', sessionId: unopened }) } });
      }
    } catch {
      toasts.error($t('Could not complete the message action.'));
    } finally {
      asking = false;
    }
  }

  // Display lifetime only: the cloud owner keeps history, streams, files and decisions. Every
  // operation goes to the store, which applies it to its current owner or refuses it.
  function owner(): ConversationOwner {
    return {
      identity: identity!,
      respond: (requestId, decision) => cloud.respond(sessionId, requestId, decision === 'deny' ? 'deny' : 'once'),
      loadOlder: () => cloud.loadOlder(sessionId),
      reconnect: async () => {
        await cloud.reconnect(sessionId);
        const next = cloud.snapshot(sessionId, untrack(() => copy));
        if (next === undefined) throw new Error('The cloud conversation is no longer shown.');
        return next;
      },
      actOnMessage: async (controlId, action) => void (await cloud.actOnMessage(sessionId, controlId, action)),
      downloadAttachment: (attachmentId) => cloud.downloadAttachment(sessionId, attachmentId),
    };
  }

  $effect(() => {
    const next = snapshot;
    if (next === undefined || identity === undefined) return;
    untrack(() => {
      if (controller === undefined) controller = new ConversationController(owner(), next);
      else controller.update(controller.owner!.identity, next);
    });
  });
  $effect(() => () => controller?.dispose());

  // Print: one immutable snapshot of the whole conversation read from the server, shown by the
  // same surface in print mode, then the WebView's own print. Nothing is printed from memory.
  let printPortal = $state<HTMLElement | null>(null);
  let printController = $state.raw<ConversationController>();
  let printing = $state(false);
  let printFailed = $state(false);
  let printAbort: AbortController | undefined;

  function endPrint(): void {
    document.body.classList.remove('cloud-dialog-printing');
    printController?.dispose();
    printController = undefined;
  }

  async function print(): Promise<void> {
    if (printing || identity === undefined) return;
    printing = true;
    printFailed = false;
    endPrint();
    printAbort?.abort();
    const abort = new AbortController();
    printAbort = abort;
    try {
      const full = await cloud.printSnapshot(sessionId, untrack(() => copy), abort.signal);
      if (abort.signal.aborted) return;
      printController = new ConversationController({ identity: identity! }, full);
      await tick();
      if (abort.signal.aborted) return;
      document.body.classList.add('cloud-dialog-printing');
      window.print();
    } catch {
      if (!abort.signal.aborted) {
        endPrint();
        printFailed = true;
      }
    } finally {
      if (printAbort === abort) printing = false;
    }
  }

  $effect(() => {
    const done = () => endPrint();
    window.addEventListener('afterprint', done);
    return () => {
      window.removeEventListener('afterprint', done);
      printAbort?.abort();
      endPrint();
    };
  });

</script>

<section class="cloud-conversation" aria-label={title}>
  <header class="cloud-conversation__head">
    <h1 title={title}>{title}</h1>
    {#if rich !== undefined && failure === undefined}
      <IconButton label={printing ? $t('Preparing the conversation for printing…') : $t('Print conversation')} variant="subtle" disabled={printing} onclick={() => void print()}>
        <Printer size={16} />
      </IconButton>
    {/if}
    <WorkStatus status={cloudWorkStatus(status)} />
  </header>
  {#if printFailed}
    <p class="cloud-conversation__print-failed" role="alert">{$t('Could not prepare the conversation for printing. Try again.')}</p>
  {/if}

  {#if failure !== undefined}
    <div class="cloud-conversation__failure">
      {#if failure === 'not-found'}
        <EmptyState title={$t('This conversation is no longer available.')}>
          {#snippet actions()}
            <Button size="sm" onclick={onNew}>{$t('New conversation')}</Button>
          {/snippet}
        </EmptyState>
      {:else}
        <EmptyState title={$t('Could not load this conversation')} description={$t(cloudErrorCopy(failure))}>
          {#snippet actions()}
            <Button size="sm" onclick={() => void cloud.readHistory(sessionId, true)}>{$t('Retry')}</Button>
          {/snippet}
        </EmptyState>
      {/if}
    </div>
  {:else}
    <div class="cloud-conversation__surface" bind:this={portal}>
      {#if controller && portal}
        <ConversationSurface {controller} language={$language} agentLabel={$t('Nano')} portalTarget={portal} />
      {/if}
    </div>
    <SelectionActions root={portal} resetKey={sessionId} canAsk={(id) => !asking && !!branchControl(id)}
      onAsk={(text, blockId) => void askAbout(text, blockId)} onReply={(text) => cloud.quoteInto(sessionId, quoteDraft(text))} />
    {#if rich !== undefined}
      <div class="cloud-conversation__linked">
        <CloudLinkedSuggestions model={rich.linked} {sessionId} onOpen={(id) => cloud.open({ name: 'conversation', sessionId: id })} />
      </div>
    {/if}
    <CloudNotice {cloud} conversation={sessionId} />
    <CloudComposer
      {cloud}
      conversation={sessionId}
      placeholder={$t('Reply to Nano…')}
      sending={status?.phase === 'sending'}
      {running}
      canStop={status?.mayRun === true}
      stopping={status?.stopping === true}
      onStop={cloud.stopAction(sessionId)}
    />
  {/if}
  <div class="cloud-conversation__print" bind:this={printPortal}>
    {#if printController && printPortal}
      <ConversationSurface controller={printController} language={$language} agentLabel={$t('Nano')} portalTarget={printPortal} printMode={true} />
    {/if}
  </div>
</section>

<style>
  .cloud-conversation {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  .cloud-conversation__head {
    display: flex;
    align-items: center;
    gap: var(--piui-space-2);
    min-height: 44px;
    padding: 0 var(--piui-space-4);
    border-bottom: 1px solid var(--piui-border-subtle);
    flex: none;
  }
  .cloud-conversation__head h1 {
    flex: 1;
    min-width: 0;
    margin: 0;
    overflow: hidden;
    font-size: var(--piui-text-md);
    font-weight: var(--piui-weight-semibold);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cloud-conversation__surface {
    flex: 1;
    min-height: 0;
  }
  .cloud-conversation__linked {
    width: min(760px, calc(100% - 32px));
    margin: 0 auto;
  }
  .cloud-conversation__linked:empty {
    display: none;
  }
  .cloud-conversation__print-failed {
    margin: var(--piui-space-2) var(--piui-space-4) 0;
    color: var(--piui-danger-text);
    font-size: var(--piui-text-sm);
  }
  .cloud-conversation__failure {
    flex: 1;
    display: grid;
    place-items: center;
  }
  /* The print copy is never on screen; in print only it is shown. */
  .cloud-conversation__print {
    display: none;
  }
  @media print {
    .cloud-conversation__print {
      display: block;
    }
    :global(body.cloud-dialog-printing *) {
      visibility: hidden;
    }
    .cloud-conversation__print,
    .cloud-conversation__print :global(*) {
      visibility: visible;
    }
    .cloud-conversation__print {
      position: absolute;
      inset: 0 auto auto 0;
      width: 100%;
    }
  }
</style>
