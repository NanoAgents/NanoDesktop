import { DICTATION_ERROR_COPY } from './dictation';
import { partOf, type PendingRecording, type PendingRecordings } from './dictationPendingStore.svelte';
import type { DictationTransport } from './dictationSession.svelte';
import { retryRecording } from './dictationTransport';

export type RetryRun =
  /** Every segment was handled and none failed. */
  | { readonly kind: 'done' }
  /** Nothing more may be sent or inserted (the composer left, the source went away, the recording was replaced): what is left stays. */
  | { readonly kind: 'stopped' }
  /** A segment failed or no words were heard; its reason is written to the store. `error` is English source copy. */
  | { readonly kind: 'failed'; readonly error: string };

/**
 * Sends the segments of a waiting recording again, first to say first, and puts
 * the words in as they come; stops at the first segment that fails, so the
 * words never come out of order. Everything is asked again before each
 * segment: whether it may go on at all, and which source takes it.
 */
export async function retryPending(options: {
  readonly pending: PendingRecordings;
  readonly scope: string;
  /** The id of the recording that is retried. */
  readonly id: string;
  /** Read for every segment: the source that is active now. */
  readonly transport: () => DictationTransport;
  readonly maxBytes: () => number | undefined;
  /** False once nothing may be uploaded any more (the composer left, the source went away). */
  readonly canSend: () => boolean;
  /** False once words may not be put in any more (the composer left); words already paid for still go in when only the source went away. */
  readonly canDeliver: () => boolean;
  /** Takes the words; false when they could not be put in. */
  readonly onText: (text: string) => boolean | void;
  /** A turn for the composer to place words before the next ones come. */
  readonly pause: () => Promise<void>;
}): Promise<RetryRun> {
  const { pending, scope, id } = options;
  const replaced = (): boolean => pending.get(scope)?.id !== id;
  const silent: PendingRecording[] = [];
  let spoken = false;
  for (const segment of pending.segments(scope)) {
    if (!options.canSend() || replaced()) return { kind: 'stopped' };
    const outcome = await retryRecording(segment, options.transport(), options.maxBytes());
    if (!options.canDeliver() || replaced()) return { kind: 'stopped' };
    if (outcome.ok) {
      if (options.onText(outcome.text) === false) return { kind: 'stopped' };
      spoken = true;
      // Words have come: the silent stretches that waited for them are not kept.
      for (const clip of silent.splice(0)) await pending.remove(scope, id, partOf(clip));
      await pending.remove(scope, id, partOf(segment));
      await options.pause();
    } else if (outcome.reason === 'empty') {
      if (spoken) await pending.remove(scope, id, partOf(segment));
      else silent.push(segment);
    } else {
      await pending.replace(scope, id, { ...segment, reason: outcome.reason, error: outcome.error });
      return { kind: 'failed', error: outcome.error };
    }
  }
  // Silence between words is no failure; a recording with no words at all is.
  if (!spoken && silent.length > 0) {
    for (const clip of silent) await pending.replace(scope, id, { ...clip, reason: 'empty', error: DICTATION_ERROR_COPY.empty });
    return { kind: 'failed', error: DICTATION_ERROR_COPY.empty };
  }
  return { kind: 'done' };
}
