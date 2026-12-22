<script lang="ts">
  // A correction into a running reply. The owner passes everything; nothing here reaches a
  // host or an account store.
  import { useTranslation } from '../../../features/locale/context';
  import { Button } from '../../../lib/ui';
  import type { SteerModel, SteerView } from '../turnTools';

  let { steer, turnId, onMoveCorrection, onCorrectionDone }: {
    /** The conversation's correction: while its reply runs, and after it if the reply did not take it. */
    steer: SteerModel | undefined;
    /** The running reply a correction goes into; none, a kept correction is only moved or discarded. */
    turnId: string | null;
    /** Puts a correction the reply did not take into the message field; absent, Move is not offered. */
    onMoveCorrection?: (text: string) => void;
    /** A kept correction was moved or discarded: the owner takes the focus back. */
    onCorrectionDone?: () => void;
  } = $props();
  const t = useTranslation();
  let steerView = $state<SteerView | undefined>(undefined);
  $effect(() => steer?.subscribe((next) => { steerView = next; }));
  // A correction stays while its reply runs, while it is sent, and after the reply if it holds text.
  const showSteer = $derived(steerView !== undefined && (turnId !== null || steerView.sending || steerView.text !== ''));

  function steerKey(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey && turnId !== null) { event.preventDefault(); void steer?.submit(turnId); }
  }

  function moveCorrection(): void {
    const text = steerView?.text ?? '';
    if (steer === undefined || text.trim() === '') return;
    onMoveCorrection?.(text);
    steer.setText('');
    onCorrectionDone?.();
  }

  function discardCorrection(): void {
    steer?.setText('');
    onCorrectionDone?.();
  }
</script>

{#if steer !== undefined && steerView !== undefined && showSteer}
  <div class="steer">
    <label>
      <span>{turnId !== null ? $t('Correct the running reply') : $t('Your correction')}</span>
      <textarea rows="2" value={steerView.text} oninput={(event) => steer.setText(event.currentTarget.value)} onkeydown={steerKey} disabled={steerView.sending}></textarea>
    </label>
    {#if turnId !== null}
      <div class="actions">
        <Button size="sm" disabled={steerView.sending || steerView.text.trim() === ''} onclick={() => void steer.submit(turnId)}>{$t('Send correction')}</Button>
      </div>
    {:else}
      <div class="actions">
        {#if onMoveCorrection !== undefined}
          <Button size="sm" disabled={steerView.sending || steerView.text.trim() === ''} onclick={moveCorrection}>{$t('Move to the message field')}</Button>
        {/if}
        <Button size="sm" variant="ghost" disabled={steerView.sending} onclick={discardCorrection}>{$t('Discard correction')}</Button>
      </div>
    {/if}
    <p class="note" role="status" aria-live="polite">
      {#if steerView.result === 'steered'}{$t('The reply takes your correction into account.')}
      {:else if steerView.result === 'unconfirmed'}{$t('It is not known whether the correction arrived. It was not sent again.')}
      {:else if steerView.failure === 'too-long'}{$t('This correction is too long.')}
      {:else if steerView.failure === 'steer-not-accepted' || steerView.failure === 'turn-not-running'}{$t('Nano cannot take a correction right now. Send it as a new message instead.')}
      {:else if steerView.failure !== null}{$t('The correction was not sent.')}
      {:else if turnId === null && !steerView.sending}{$t('The reply ended before this correction was sent. You can send it as a new message.')}{/if}
    </p>
  </div>
{/if}

<style>
  .steer { display: grid; gap: var(--piui-space-1); margin-bottom: var(--piui-space-2); }
  .actions { display: flex; flex-wrap: wrap; gap: var(--piui-space-1); }
  label { display: grid; gap: var(--piui-space-1); font-size: var(--piui-text-sm); }
  textarea { width: 100%; padding: var(--piui-space-2); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-md); background: var(--piui-surface-1); color: inherit; resize: vertical; }
  .note { margin: 0; color: var(--piui-text-muted); font-size: var(--piui-text-sm); }
</style>
