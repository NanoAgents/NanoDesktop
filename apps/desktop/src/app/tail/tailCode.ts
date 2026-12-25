import type { TailStepV1 } from '../../../../../contracts/chat-tail-v1';
import { TailOperationError } from '../../host-api/tailClient';
import { tailDraft } from './tailDraft.svelte';
import { withNote } from './tailMessage';
import { TAIL_ERROR_COPY, tails } from './tails.svelte';

export { default as TailSteps } from './TailSteps.svelte';
export { default as TailAdd } from './TailAdd.svelte';
export { prepareTail, tailDraft } from './tailDraft.svelte';
export { tails, withNote };

/** Arms the steps right before the message. Throws the reason of a refusal. */
export async function beginTail(sessionId: string, steps: readonly TailStepV1[]): Promise<void> {
  try {
    await tails.begin(sessionId, steps, 'after-turn');
  } catch (cause) {
    throw new Error(cause instanceof TailOperationError ? TAIL_ERROR_COPY[cause.code] : TAIL_ERROR_COPY.unavailable);
  }
}

/** The same for the first message of a new chat: whatever fails, the steps wait in that chat for the next try. */
export async function beginNewTail(sessionId: string, steps: readonly TailStepV1[], from: string): Promise<{ undo: () => void; text: (text: string) => string }> {
  tailDraft(from).clear();
  tailDraft(sessionId).fix(steps);
  await beginTail(sessionId, steps);
  tailDraft(sessionId).clear();
  return {
    text: (text) => withNote(text, steps),
    undo: () => {
      tailDraft(sessionId).fix(steps);
      void tails.withdraw(sessionId);
    },
  };
}

/** The message left: the next one starts without what was set by hand for this one. */
export async function tailSent(sessionId: string, armed: boolean): Promise<void> {
  tailDraft(sessionId).clear();
  if (!armed) await tails.leave(sessionId);
}
