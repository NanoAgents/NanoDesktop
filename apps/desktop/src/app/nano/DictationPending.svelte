<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import Download from '@lucide/svelte/icons/download';
  import MicOff from '@lucide/svelte/icons/mic-off';
  import RotateCw from '@lucide/svelte/icons/rotate-cw';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import { t } from '../../features/locale/language';
  import { dictationHost, type DictationClient } from '../../host-api/dictationClient';
  import { nanoAccountHost, type NanoAccountClient } from '../../host-api/nanoAccountClient';
  import { Button, toasts } from '../../lib/ui';
  import { DICTATION_ERROR_COPY, bytesToBase64, dictationClock } from './dictation';
  import { dictationPending, partOf, type PendingRecording, type PendingRecordings } from './dictationPendingStore.svelte';
  import { dictationTransport, retryRecording } from './dictationTransport';
  import { dictationSource as sharedSource, type DictationSource } from './dictationSource.svelte';

  interface Props {
    /** The composer this bar belongs to; the same string the dictation button of that composer gets. */
    scope: string;
    /** Receives the recognized words; the composer puts them at its caret. */
    onText: (text: string, scope: string) => boolean | void;
    disabled?: boolean;
    /** Test seams. */
    client?: Pick<NanoAccountClient, 'dictate'>;
    provider?: Pick<DictationClient, 'transcribe' | 'saveRecording'>;
    source?: DictationSource;
    pending?: PendingRecordings;
  }
  let { scope, onText, disabled = false, client = nanoAccountHost, provider = dictationHost, source = sharedSource, pending = dictationPending }: Props = $props();

  let working = $state<'retry' | 'save' | undefined>();
  // Keep progress visible here while other composers cannot retry the same clip.
  const recording = $derived(working === 'retry' ? pending.get(scope) : pending.visible(scope));
  let confirming = $state(false);
  let alive = true;

  // Clips another window of the app left appear as well.
  onMount(() => void pending.refresh());
  onDestroy(() => (alive = false));

  const text = $derived.by(() => {
    if (recording === undefined) return '';
    // A long recording waits as several segments; the person sees one recording.
    const clock = dictationClock(pending.durationMs(scope));
    if (recording.reason === 'unsent') return $t('Recording {0} was not sent', [clock]);
    if (recording.reason === 'too-large') return $t('Recording {0} was too large to send', [clock]);
    return $t('Recording {0} was not transcribed', [clock]);
  });

  /** Sends the segments that are left, in order, and puts the words in as they come; stops at the first that fails. */
  async function retry(): Promise<void> {
    const first = recording;
    if (first === undefined || working !== undefined || pending.visible(first.scope)?.id !== first.id) return;
    pending.hold(first.id);
    working = 'retry';
    try {
      const transport = dictationTransport(source, client, provider);
      const silent: PendingRecording[] = [];
      let spoken = false;
      for (const segment of pending.segments(first.scope)) {
        if (pending.get(first.scope)?.id !== first.id) return;
        const outcome = await retryRecording(segment, transport, source.maxBytes);
        if (pending.get(first.scope)?.id !== first.id) return;
        if (outcome.ok) {
          // A composer that went away cannot take the words: leave the clip available there.
          if (!alive || scope !== first.scope || onText(outcome.text, first.scope) === false) return;
          spoken = true;
          await pending.remove(first.scope, first.id, partOf(segment));
          // The composer places these words before the next ones come in.
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        } else if (outcome.reason === 'empty') {
          silent.push(segment);
        } else {
          await pending.replace(first.scope, first.id, { ...segment, reason: outcome.reason, error: outcome.error });
          if (alive && scope === first.scope) {
            toasts.show({ tone: 'warning', title: $t('Dictation did not finish'), description: $t(outcome.error), duration: 6000 });
          }
          return;
        }
      }
      // Silence between words is no failure; a recording with no words at all is.
      if (spoken) {
        for (const segment of silent) await pending.remove(first.scope, first.id, partOf(segment));
      } else if (silent.length > 0) {
        for (const segment of silent) await pending.replace(first.scope, first.id, { ...segment, reason: 'empty', error: DICTATION_ERROR_COPY.empty });
        if (alive && scope === first.scope) {
          toasts.show({ tone: 'warning', title: $t('Dictation did not finish'), description: $t(DICTATION_ERROR_COPY.empty), duration: 6000 });
        }
      }
    } finally {
      pending.release(first.id);
      working = undefined;
    }
  }

  /** Saves what is left, a file for each segment; the person is asked for each name and stops by closing a dialog. */
  async function save(): Promise<void> {
    const segments = pending.segments(scope);
    if (segments.length === 0 || working !== undefined) return;
    working = 'save';
    try {
      let saved = 0;
      for (const segment of segments) {
        const audioBase64 = bytesToBase64(new Uint8Array(await segment.blob.arrayBuffer()));
        const answer = await provider.saveRecording({ audioBase64, mimeType: segment.mimeType });
        if (!answer.saved) break;
        saved += 1;
      }
      if (saved > 0) toasts.show({ tone: 'success', title: $t('Audio saved.'), duration: 4500 });
    } catch {
      toasts.show({ tone: 'warning', title: $t('Could not save the audio.'), duration: 6000 });
    }
    working = undefined;
  }

  function remove(): void {
    const current = recording;
    if (current === undefined) return;
    // The clip is the only copy of what was said: the first press asks, the second deletes.
    if (!confirming) {
      confirming = true;
      return;
    }
    confirming = false;
    void pending.remove(scope, current.id);
  }
</script>

{#if recording}
  <div class="pending" role="group" aria-label={$t('Unsent recording')}>
    <MicOff size={15} aria-hidden="true" />
    <div class="pending__text">
      <span>{text}</span>
      {#if pending.isVolatile(scope)}<span class="pending__note">{$t('Kept only until the app closes')}</span>{/if}
    </div>
    <div class="pending__actions">
      <Button size="sm" variant="ghost" loading={working === 'retry'} disabled={disabled || !source.available || working === 'save'} onclick={() => void retry()}>
        {#snippet leading()}<RotateCw size={14} />{/snippet}
        {$t('Retry')}
      </Button>
      <Button size="sm" variant="ghost" loading={working === 'save'} disabled={working === 'retry'} onclick={() => void save()}>
        {#snippet leading()}<Download size={14} />{/snippet}
        {$t('Save audio')}
      </Button>
      <Button
        size="sm"
        variant={confirming ? 'danger' : 'ghost'}
        disabled={working !== undefined}
        onclick={remove}
        onblur={() => (confirming = false)}
      >
        {#snippet leading()}<Trash2 size={14} />{/snippet}
        {confirming ? $t('Confirm delete') : $t('Delete')}
      </Button>
    </div>
  </div>
{/if}

<style>
  .pending {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--piui-space-2);
    margin: 8px 12px 0;
    padding: 4px 6px 4px 10px;
    border: 1px solid var(--piui-warning-border);
    border-radius: var(--piui-radius-sm);
    background: var(--piui-warning-surface);
    color: var(--piui-warning-text);
    font-size: var(--piui-text-sm);
  }
  .pending__text {
    flex: 1 1 12rem;
    min-width: 0;
    font-variant-numeric: tabular-nums;
  }
  .pending__note {
    display: block;
    opacity: 0.85;
  }
  .pending__actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--piui-space-1);
  }
</style>
