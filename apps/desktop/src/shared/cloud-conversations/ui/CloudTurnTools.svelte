<script lang="ts">
  // Mode choice, the temporary switch and corrections into a running reply. The owner passes
  // everything; nothing here reaches a host or an account store.
  import type { NanoModeIdV1 } from '../../../../../../contracts/nano-server-v1';
  import { useTranslation } from '../../../features/locale/context';
  import { modeTabStop, nextMode, type ModeOption, type SteerModel, type SteerView } from '../turnTools';
  import { bindWorkChoices } from '../../catalog/workChoice';

  let { modes, onMode, temporary, onTemporary, steer, turnId, onMoveCorrection, onCorrectionDone }: {
    /** From the account's entitlements only (`modeOptions`). */
    modes: readonly ModeOption[];
    onMode: (id: NanoModeIdV1) => void;
    /** Offered only in the new conversation and while a conversation is temporary; absent, no switch. */
    temporary?: { readonly active: boolean; readonly available: boolean };
    onTemporary?: () => void;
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
  const lockText = { plan: 'Not in your plan', credits: 'Not enough credits', disabled: 'Turned off' } as const;
  let steerView = $state<SteerView | undefined>(undefined);
  $effect(() => steer?.subscribe((next) => { steerView = next; }));
  let group = $state<HTMLElement | null>(null);
  // One Tab stop on an available mode; a selected mode that became locked keeps its selection.
  const tabStop = $derived(modeTabStop(modes));
  const ARROWS = new Map<string, 1 | -1>([['ArrowDown', 1], ['ArrowRight', 1], ['ArrowUp', -1], ['ArrowLeft', -1]]);
  // A correction stays while its reply runs, while it is sent, and after the reply if it holds text.
  const showSteer = $derived(steerView !== undefined && (turnId !== null || steerView.sending || steerView.text !== ''));

  function moveMode(event: KeyboardEvent): void {
    const step = ARROWS.get(event.key);
    if (step === undefined) return;
    event.preventDefault();
    const from = (event.target as HTMLElement | null)?.dataset.mode as NanoModeIdV1 | undefined;
    const next = nextMode(modes, from, step);
    if (next === undefined) return;
    group?.querySelector<HTMLButtonElement>(`[data-mode="${next}"]`)?.click();
    queueMicrotask(() => group?.querySelector<HTMLElement>(`[data-mode="${next}"]`)?.focus());
  }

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

<div class="turn-tools">
  {#if modes.length > 0}
    <div class="modes" role="radiogroup" aria-label={$t('Mode')} tabindex="-1" data-nano-catalog="scope"
         bind:this={group} use:bindWorkChoices onkeydown={moveMode}>
      {#each modes as mode (mode.id)}
        <button
          type="button"
          role="radio"
          data-catalog-action="choose"
          data-mode={mode.id}
          aria-checked={mode.selected}
          tabindex={mode.id === tabStop ? 0 : -1}
          disabled={!mode.available}
          title={mode.lockedReason === null ? undefined : $t(lockText[mode.lockedReason])}
          onclick={() => onMode(mode.id)}
        ><span data-choice-label>{mode.name}</span><span data-choice-suffix></span></button>
      {/each}
    </div>
  {/if}
  {#if temporary !== undefined}
    <button
      type="button"
      class="temporary"
      aria-pressed={temporary.active}
      disabled={!temporary.active && !temporary.available}
      title={temporary.active ? $t('Leave the temporary chat — Nano deletes the conversation if it can') : $t('Temporary chat: deleted when you leave it, if Nano can')}
      onclick={() => onTemporary?.()}
    >{$t('Temporary chat')}</button>
    <!-- The marker is this device's (as on the web, the server has none): a deletion still waiting usually goes with the account's values at a sign-out (`temporary.ts`). -->
    {#if temporary.active}<p class="note">{$t('It is not shown in the conversation list here. If Nano cannot delete it when you leave it, it tries again the next time you open this place on this device. If you sign out before that, it may stay undeleted and come back as an ordinary conversation.')}</p>{/if}
  {/if}
  {#if steer !== undefined && steerView !== undefined && showSteer}
    <div class="steer">
      <label>
        <span>{turnId !== null ? $t('Correct the running reply') : $t('Your correction')}</span>
        <textarea rows="2" value={steerView.text} oninput={(event) => steer.setText(event.currentTarget.value)} onkeydown={steerKey} disabled={steerView.sending}></textarea>
      </label>
      {#if turnId !== null}
        <button type="button" disabled={steerView.sending || steerView.text.trim() === ''} onclick={() => void steer.submit(turnId)}>{$t('Send correction')}</button>
      {:else}
        <div class="actions">
          {#if onMoveCorrection !== undefined}
            <button type="button" disabled={steerView.sending || steerView.text.trim() === ''} onclick={moveCorrection}>{$t('Move to the message field')}</button>
          {/if}
          <button type="button" disabled={steerView.sending} onclick={discardCorrection}>{$t('Discard correction')}</button>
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
</div>

<style>
  .turn-tools { display: grid; gap: var(--piui-space-2); }
  .modes { display: flex; flex-wrap: wrap; gap: var(--piui-space-1); }
  button { padding: var(--piui-space-1) var(--piui-space-2); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-md); background: var(--piui-surface-1); color: inherit; cursor: pointer; }
  button[aria-checked='true'], button[aria-pressed='true'] { border-color: var(--piui-accent); }
  button:disabled { color: var(--piui-text-disabled); cursor: default; }
  .steer { display: grid; gap: var(--piui-space-1); }
  .actions { display: flex; flex-wrap: wrap; gap: var(--piui-space-1); }
  label { display: grid; gap: var(--piui-space-1); font-size: var(--piui-text-sm); }
  textarea { width: 100%; padding: var(--piui-space-2); border: 1px solid var(--piui-border); border-radius: var(--piui-radius-md); background: var(--piui-surface-1); color: inherit; resize: vertical; }
  .note { margin: 0; color: var(--piui-text-muted); font-size: var(--piui-text-sm); }
</style>
