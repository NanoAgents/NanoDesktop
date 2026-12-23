<script lang="ts">
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import Clock from '@lucide/svelte/icons/clock';
  import ListChecks from '@lucide/svelte/icons/list-checks';
  import Paperclip from '@lucide/svelte/icons/paperclip';
  import Plus from '@lucide/svelte/icons/plus';
  import Sparkles from '@lucide/svelte/icons/sparkles';
  import Square from '@lucide/svelte/icons/square';
  import { tick } from 'svelte';
  import { isNanoCloudBlank } from '../../../../../contracts/nano-cloud-v1';
  import { t } from '../../features/locale/language';
  import { IconButton, Menu, Spinner, type MenuEntry } from '../../lib/ui';
  import ComposerTextarea from '../../lib/ui/ComposerTextarea.svelte';
  import CloudAttachmentTray from '../../shared/cloud-conversations/ui/CloudAttachmentTray.svelte';
  import CloudCorrection from '../../shared/cloud-conversations/ui/CloudCorrection.svelte';
  import CloudModePicker from '../../shared/cloud-conversations/ui/CloudModePicker.svelte';
  import CloudTemporaryToggle from '../../shared/cloud-conversations/ui/CloudTemporaryToggle.svelte';
  import type { PortFailureCode } from '../../shared/cloud-transfer/transferPort';
  import type { TrayItem } from '../../shared/cloud-transfer/uploadTray';
  import { NEW_CONVERSATION } from './cloudDrafts';
  import CloudCatalog from './CloudCatalog.svelte';
  import { catalogLists } from './cloudCatalog';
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

  const locked = $derived(sending || running || !cloud.canSend(conversation));
  const LISTS = {
    skills: { label: 'Skills', icon: Sparkles },
    tasks: { label: 'Tasks', icon: ListChecks },
    schedules: { label: 'Schedule', icon: Clock },
  } as const;
  const lists = $derived(catalogLists(cloud.catalog, cloud.agentId(conversation)));
  let catalogView = $state<CloudCatalog>();
  // Attaching needs the live policy.
  const attach = $derived(
    rich === undefined || policy === undefined
      ? undefined
      : { disabled: rich.picking !== undefined || sending || files.length >= policy.attachments.maxCount, pick: () => void rich.pick(conversation) },
  );
  // As in a new chat on this computer: files alone are a paperclip, more to add makes it a menu.
  const addItems = $derived<readonly MenuEntry[]>(
    lists.length === 0
      ? []
      : [
          ...(attach === undefined ? [] : [{ label: $t('Attach files'), icon: Paperclip, disabled: attach.disabled, onSelect: attach.pick }]),
          ...lists.map((kind) => ({
            label: $t(LISTS[kind].label),
            icon: LISTS[kind].icon,
            disabled: kind === 'skills' && locked,
            onSelect: () => void catalogView?.show(kind),
          })),
        ],
  );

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

  // A quote asked for this editor, possibly before it was mounted: the caret goes after it.
  $effect(() => {
    const owner = cloud;
    const element = surface;
    if (owner.composerFocus !== conversation || !element) return;
    void tick().then(() => {
      const field = element.querySelector<HTMLTextAreaElement>('textarea');
      if (!field) return;
      owner.composerFocus = undefined;
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    });
  });

  // An unmounting editor writes its pending draft at once. The owner is captured: a view that
  // waits for a fresh context unmounts this editor after its `cloud` was already taken away.
  $effect(() => {
    const owner = cloud;
    return () => owner?.flushDrafts();
  });
</script>

<div class="cloud-composer" class:cloud-composer--new={conversation === NEW_CONVERSATION} data-nano-composer="root">
  {#key rich}
    <CloudCorrection {steer} {turnId} onMoveCorrection={moveCorrection} onCorrectionDone={focusMessage} />
  {/key}
  <div data-nano-composer="surface" bind:this={surface}>
    {#if tray !== undefined && policy !== undefined}
      <CloudAttachmentTray {tray} policy={policy.attachments} locked={sending} />
    {/if}
    <ComposerTextarea
      value={text}
      oninput={(event) => cloud.setDraft(conversation, event.currentTarget.value)}
      onSubmit={send}
      minRows={conversation === NEW_CONVERSATION ? 3 : 1}
      maxRows={14}
      aria-label={$t('Message')}
      {placeholder}
    />
    {#if rich?.pickFailure !== undefined}
      <p class="cloud-composer__note" role="alert">{$t(failureText(rich.pickFailure))}</p>
    {/if}
    {#if rich !== undefined && policy === undefined && rich.policyFailure !== undefined}
      <!-- Attachments and search need the live policy: its failure is said, and only Try again reads it again. -->
      <div class="cloud-composer__note">
        <span role="alert">{$t('Attachments and search are not available right now.')} {$t(failureText(rich.policyFailure))}</span>
        <!-- The button goes with the failure: the focus moves to the message field, not to the document. -->
        <button type="button" class="cloud-composer__retry" onclick={() => { rich.loadPolicy(); focusMessage(); }}>{$t('Try again')}</button>
      </div>
    {/if}
    <div data-nano-composer="bar">
      <div class="cloud-composer__chips">
        {#if addItems.length > 0}
          <Menu items={addItems}>
            {#snippet trigger(props)}
              <IconButton {...props} label={$t('Add')} title={$t('Add')} tooltip={false}>
                {#if rich?.picking !== undefined}<Spinner size={14} />{:else}<Plus />{/if}
              </IconButton>
            {/snippet}
          </Menu>
        {:else if attach !== undefined}
          <IconButton label={$t('Attach files')} disabled={attach.disabled} onclick={attach.pick}>
            {#if rich?.picking !== undefined}<Spinner size={14} />{:else}<Paperclip />{/if}
          </IconButton>
        {/if}
        {#if cloud.catalog}
          {#key cloud.catalog}
            <CloudCatalog bind:this={catalogView} {cloud} catalog={cloud.catalog} {conversation} attachments={files.length > 0} {locked} onPick={focusMessage} />
          {/key}
        {/if}
        {#if rich !== undefined}
          {#key rich}
            {@const owner = rich}
            <CloudModePicker modes={cloud.modes} onMode={(id) => cloud.selectMode(id, owner)} />
          {/key}
        {/if}
      </div>
      <div class="cloud-composer__actions">
        {#if temporary !== undefined}
          <CloudTemporaryToggle active={temporary.active} available={temporary.available} onToggle={() => cloud.toggleTemporary()} />
        {/if}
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
  {#if temporary?.active}
    <!-- The marker is this device's (as on the web, the server has none): a deletion still waiting usually goes with the account's values at a sign-out (`temporary.ts`). -->
    <p class="cloud-composer__temporary">{$t('It is not shown in the conversation list here. If Nano cannot delete it when you leave it, it tries again the next time you open this place on this device. If you sign out before that, it may stay undeleted and come back as an ordinary conversation.')}</p>
  {/if}
</div>

<style>
  .cloud-composer {
    width: min(760px, calc(100% - 48px));
    margin: 0 auto var(--piui-space-4);
  }
  .cloud-composer--new {
    --nano-composer-editor-padding: 14px 16px 6px;
    --nano-composer-bar-padding: 6px 8px 8px 10px;
  }
  .cloud-composer__chips {
    display: flex;
    flex: 1;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    min-width: 0;
  }
  .cloud-composer__actions {
    display: flex;
    align-items: center;
    flex: none;
    gap: 4px;
  }
  .cloud-composer__note {
    margin: 4px 12px;
    color: var(--piui-danger-text);
    font-size: var(--piui-text-sm);
  }
  .cloud-composer__retry {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--piui-accent);
  }
  .cloud-composer__temporary {
    margin: var(--piui-space-2) 4px 0;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
</style>
