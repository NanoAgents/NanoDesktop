<script lang="ts">
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import Square from '@lucide/svelte/icons/square';
  import { isNanoCloudBlank } from '../../../../../contracts/nano-cloud-v1';
  import { t } from '../../features/locale/language';
  import { IconButton, Spinner } from '../../lib/ui';
  import ComposerTextarea from '../../lib/ui/ComposerTextarea.svelte';
  import CloudAttachmentTray from '../../shared/cloud-conversations/ui/CloudAttachmentTray.svelte';
  import CloudTurnTools from '../../shared/cloud-conversations/ui/CloudTurnTools.svelte';
  import type { PortFailureCode } from '../../shared/cloud-transfer/transferPort';
  import type { TrayItem } from '../../shared/cloud-transfer/uploadTray';
  import { NEW_CONVERSATION } from './cloudDrafts';
  import CloudCatalog from './CloudCatalog.svelte';
  import { cloudErrorCopy, type CloudConversations } from './cloudConversations.svelte';

  interface Props {
    cloud: CloudConversations;
    /** A server session id, or the new conversation. */
    conversation: string;
    placeholder: string;
    /** A send waits for its answer. */
    sending: boolean;
    /** A reply runs: the next message waits until it finished. */
    running: boolean;
    /** The reply may still run on the server: Stop is offered. */
    canStop: boolean;
    stopping: boolean;
    onStop: () => void;
  }
  let { cloud, conversation, placeholder, sending, running, canStop, stopping, onStop }: Props = $props();

  // The draft belongs to the cloud owner and conversation; this editor keeps no copy.
  const text = $derived(cloud.draft(conversation));
  // The full personal conversations of an owner that declares them; none, the v1 composer.
  const rich = $derived(cloud.rich);
  const policy = $derived(rich?.policy);
  const tray = $derived(rich !== undefined && policy !== undefined ? rich.tray(conversation) : undefined);
  let files = $state.raw<readonly TrayItem[]>([]);
  $effect(() => {
    const current = tray;
    if (current === undefined) {
      files = [];
      return;
    }
    return current.subscribe((next) => (files = next));
  });
  const turnId = $derived(rich === undefined ? null : cloud.runningTurn(conversation));
  // A correction goes into the running reply; one the reply did not take stays offered after it ended.
  const steer = $derived(
    rich === undefined || conversation === NEW_CONVERSATION ? undefined : turnId !== null ? rich.steer(conversation) : rich.existingSteer(conversation),
  );
  // The switch is offered in the new conversation, and in the conversation that is temporary.
  const temporary = $derived(
    rich !== undefined && (conversation === NEW_CONVERSATION || (rich.temporaryActive && rich.temporarySession === conversation))
      ? { active: rich.temporaryActive, available: cloud.temporaryAvailable }
      : undefined,
  );
  // A reply that may still run, also one this window does not follow, keeps Send off; the conversation's
  // notice says why, and Reconnect or Stop lead back to it (the store refuses such a send as well).
  // A message may be blank only with files (the store checks the tray against the live policy).
  const canSend = $derived(!sending && !running && cloud.canSend(conversation) && (!isNanoCloudBlank(text) || files.length > 0));

  function send(): void {
    if (canSend) void cloud.send(conversation, text);
  }

  /** A refusal of a rich command, said as the cloud says it (`stale`: the location changed). */
  const failureText = (code: PortFailureCode): string => (code === 'stale' ? cloudErrorCopy('stale-fence') : cloudErrorCopy(code));

  let surface = $state<HTMLElement | null>(null);

  /** A correction the reply did not take becomes part of the message; the draft keeps what it held. */
  function moveCorrection(correction: string): void {
    cloud.setDraft(conversation, isNanoCloudBlank(text) ? correction : `${text}

${correction}`);
  }

  function focusMessage(): void {
    queueMicrotask(() => surface?.querySelector<HTMLTextAreaElement>('textarea')?.focus());
  }

  // An unmounting editor writes its pending draft at once. The owner is captured: a view that
  // waits for a fresh context unmounts this editor after its `cloud` was already taken away.
  $effect(() => {
    const owner = cloud;
    return () => owner?.flushDrafts();
  });
</script>

<div class="cloud-composer" data-nano-composer="root">
  {#if cloud.catalog}
    {#key cloud.catalog}
      <CloudCatalog {cloud} catalog={cloud.catalog} {conversation} attachments={files.length > 0}
                    locked={sending || running || !cloud.canSend(conversation)} onPick={focusMessage} />
    {/key}
  {/if}
  {#if rich !== undefined}
    {#key rich}
      {@const owner = rich}
      <CloudTurnTools
        modes={cloud.modes}
        onMode={(id) => cloud.selectMode(id, owner)}
        {temporary}
        onTemporary={() => cloud.toggleTemporary()}
        {steer}
        {turnId}
        onMoveCorrection={moveCorrection}
        onCorrectionDone={focusMessage}
      />
    {/key}
  {/if}
  <div data-nano-composer="surface" bind:this={surface}>
    <ComposerTextarea
      value={text}
      oninput={(event) => cloud.setDraft(conversation, event.currentTarget.value)}
      onSubmit={send}
      minRows={1}
      maxRows={12}
      aria-label={$t('Message')}
      {placeholder}
    />
    {#if rich !== undefined && tray !== undefined && policy !== undefined}
      <CloudAttachmentTray {tray} policy={policy.attachments} picking={rich.picking !== undefined} locked={sending} onPick={() => void rich.pick(conversation)} />
      {#if rich.pickFailure !== undefined}
        <p class="cloud-composer__note" role="alert">{$t(failureText(rich.pickFailure))}</p>
      {/if}
    {:else if rich !== undefined && rich.policyFailure !== undefined}
      <!-- Attachments and search need the live policy: its failure is said, and only Try again reads it again. -->
      <div class="cloud-composer__policy">
        <p class="cloud-composer__note" role="alert">{$t('Attachments and search are not available right now.')} {$t(failureText(rich.policyFailure))}</p>
        <!-- The button goes with the failure: the focus moves to the message field, not to the document. -->
        <button type="button" class="cloud-composer__retry" onclick={() => { rich.loadPolicy(); focusMessage(); }}>{$t('Try again')}</button>
      </div>
    {/if}
    <div data-nano-composer="bar">
      <span></span>
      <div class="cloud-composer__actions">
        {#if canStop}
          <IconButton data-nano-composer="action" label={stopping ? $t('Stopping…') : $t('Stop reply')} shortcut="Mod+." variant="subtle" disabled={stopping} onclick={onStop}>
            <Square />
          </IconButton>
        {/if}
        <button type="button" data-nano-composer="send" onclick={send} disabled={!canSend} aria-label={$t('Send')}>
          {#if sending}<Spinner size={14} />{:else}<ArrowUp size={16} />{/if}
        </button>
      </div>
    </div>
  </div>
</div>

<style>
  .cloud-composer {
    width: min(760px, calc(100% - 32px));
    margin: 0 auto var(--piui-space-4);
  }
  .cloud-composer__actions {
    display: flex;
    align-items: center;
    gap: var(--piui-space-1);
  }
  .cloud-composer__note {
    margin: var(--piui-space-1) var(--piui-space-3);
    color: var(--piui-danger-text);
    font-size: var(--piui-text-sm);
  }
  .cloud-composer__policy {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--piui-space-1);
  }
  .cloud-composer__retry {
    margin: 0 var(--piui-space-3);
    padding: var(--piui-space-1) var(--piui-space-2);
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-md);
    background: var(--piui-surface-1);
    color: inherit;
    cursor: pointer;
  }
</style>
