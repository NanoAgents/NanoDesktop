import { composerRequest } from '../../host-api/composerClient';
import type { SessionSnapshot } from '../../host-api/workspaceClient';
import { limitReset } from '../../shared/conversation/usageLimit';

/** A provider opens a window a moment after its time. */
export const LIMIT_GRACE_MS = 30_000;
/** The clock is read this often: one long timer would stop while the computer sleeps. */
const LOOK_MS = 5_000;

interface WaitingChat {
  message: string;
  snapshot: () => SessionSnapshot | undefined;
  failed: (error: unknown) => void;
}

/** Chats that go on by themselves once their usage limit resets, by its time. */
class LimitContinue {
  waiting = $state<Record<string, number>>({});
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly chats = new Map<string, WaitingChat>();

  start(sessionId: string, reset: number, chat: WaitingChat): void {
    this.waiting = { ...this.waiting, [sessionId]: reset };
    this.chats.set(sessionId, chat);
    this.timer ??= setInterval(() => this.look(), LOOK_MS);
  }

  cancel(sessionId: string): void {
    const { [sessionId]: _, ...rest } = this.waiting;
    this.waiting = rest;
    this.chats.delete(sessionId);
    if (Object.keys(rest).length === 0) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private look(): void {
    for (const [sessionId, reset] of Object.entries(this.waiting)) {
      const chat = this.chats.get(sessionId);
      const snapshot = chat?.snapshot();
      // Someone went on already, or the chat is closed.
      if (!chat || !snapshot || limitReset(snapshot) !== reset) this.cancel(sessionId);
      else if (Date.now() >= reset + LIMIT_GRACE_MS) {
        this.cancel(sessionId);
        void this.go(sessionId, chat.message).catch(chat.failed);
      }
    }
  }

  /** Messages the person queued meanwhile say what comes next; the limit paused them. */
  private async go(sessionId: string, message: string): Promise<void> {
    let { queue } = await composerRequest({ type: 'snapshot', sessionId });
    if (!queue.items.some((item) => item.status === 'queued')) {
      ({ queue } = await composerRequest({ type: 'send', sessionId, requestId: crypto.randomUUID(), text: message, mode: 'prompt' }));
    }
    if (queue.paused) await composerRequest({ type: 'resume', sessionId });
  }
}

export const limitContinue = new LimitContinue();
