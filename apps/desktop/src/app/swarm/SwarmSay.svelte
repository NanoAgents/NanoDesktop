<script lang="ts">
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import { t } from '../../features/locale/language';
  import ComposerTextarea from '../../lib/ui/ComposerTextarea.svelte';

  interface Props {
    /** Without a lead every line becomes a task. */
    lead: boolean;
    disabled: boolean;
    /** Resolves true once the run has the text. */
    onSay: (text: string) => Promise<boolean>;
  }
  let { lead, disabled, onSay }: Props = $props();

  let value = $state('');
  let sending = $state(false);
  const ready = $derived(!disabled && !sending && value.trim() !== '');

  async function send(): Promise<void> {
    if (!ready) return;
    const text = value;
    sending = true;
    const accepted = await onSay(text.trim());
    sending = false;
    if (accepted && value === text) value = '';
  }
</script>

<form class="say" data-nano-composer="root" onsubmit={(event) => { event.preventDefault(); void send(); }}>
  <div class="surface" data-nano-composer="surface">
    <ComposerTextarea
      bind:value
      minRows={1}
      maxRows={8}
      {disabled}
      aria-label={$t('Message')}
      placeholder={lead ? $t('Write to the swarm') : $t('Add tasks, one per line')}
      onSubmit={() => void send()}
    />
    <button type="submit" data-nano-composer="send" aria-label={$t('Send')} disabled={!ready}><ArrowUp size={16} /></button>
  </div>
</form>

<style>
  .say {
    --nano-composer-editor-padding: 9px 12px;
    flex: none;
    width: min(var(--piui-chat-column-width), 100%);
    margin: 0 auto;
    padding: 0 var(--piui-chat-inline-padding) var(--piui-space-4);
  }
  .surface {
    display: flex;
    align-items: flex-end;
  }
  .surface :global(textarea) {
    flex: 1;
  }
  .surface button {
    margin: 4px;
  }
</style>
