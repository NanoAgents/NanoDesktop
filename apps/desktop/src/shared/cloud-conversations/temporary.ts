/**
 * Temporary conversations, as the web does them
 * (`NanoAgentProject.HermesWebApp/Pages/Home.Temporary.cs`):
 *
 * - The switch is available only in a new empty conversation: no session,
 *   no running reply and no draft. A started conversation never becomes
 *   temporary. The caller holds the ordinary draft; the temporary one starts
 *   empty, is never written (the web's composer keeps it in the field only)
 *   and is cleared when the user leaves it (it is never kept as an ordinary
 *   draft).
 * - Each start is a new temporary conversation with its own id
 *   (`conversation()`); a send records the id it was sent in.
 * - The first answer names the session; its id is queued (per owner and
 *   agent, the web's last 20) before anything else, and the session is
 *   hidden from the conversation list.
 * - Leaving (another conversation, a new one, another profile or account):
 *   without a session nothing is deleted; while a reply runs the turn is
 *   stopped and the id stays queued (the runtime does not delete a busy
 *   session); otherwise the session is deleted. `deleted` and
 *   `already-gone` dequeue it; `unconfirmed` or a refusal keeps it queued.
 * - A first send still waiting for its session when the user left keeps that
 *   obligation: the answer that names its session later (`remember` answers
 *   `left`) queues and hides it at once, and the caller leaves it the same
 *   way (`leaveNamed`) once the session holds the turn. It is never opened
 *   or listed again.
 * - The next entry of the same owner (once its list loaded) hides every
 *   queued id at once, before any deletion is awaited, then deletes each the
 *   same way.
 * - Another owner never deletes: its port is another port, and a disposed
 *   model dispatches nothing and writes nothing, also for an answer it was
 *   already waiting for. Nothing is promised about a closed window
 *   beyond the queue: the desktop has no page-close beacon, so a session
 *   left by a closed window is deleted at the owner's next entry.
 *
 * The marker is the client's alone, as on the web: the server keeps every
 * session and has no temporary flag, so another client lists the session as
 * an ordinary one while it exists. The queue lives under the cloud
 * location's key (the desktop store), so the account's host-verified
 * sign-out cleanup removes it with the account's other stored values
 * (`app/location/cloudStorageCleanup.ts`, `forgetCloudStorage`), and no other store
 * keeps it: a deletion still waiting then is not retried, and the
 * conversation comes back as an ordinary one at the next sign-in. A sign-out
 * whose owner the host cannot name erases nothing, and that account's next
 * entry here deletes what is queued. The web keeps its queue across a
 * sign-out in the same browser; the desktop's verified cleanup does not.
 * The copy says no more than this ("may", `app/cloud/CloudComposer.svelte`), and
 * `app/cloud/cloudTemporarySignOut.svelte.test.ts` pins both sides through
 * `NanoAccount.signOut` and the shell's actual effects.
 */
import { cell, type Readable } from '../cloud-transfer/transferPort';
import type { CloudConversationPort } from './richPort';

/** The web's bound of the queue (`TakeLast(20)` of `Home.Temporary.cs`). */
export const TEMPORARY_QUEUE_KEEPS = 20;

/** Where queued ids survive a reload (the web uses localStorage `hermes.temporary-chats:{workspace}:{profile}:{agent}`). */
export interface TemporaryQueueStore {
  read(key: string): readonly string[];
  write(key: string, sessionIds: readonly string[]): void;
}

export interface TemporaryView {
  readonly active: boolean;
  readonly sessionId: string | null;
  /** Sessions this owner left as temporary; the list does not show them. */
  readonly hidden: ReadonlySet<string>;
}

export interface TemporaryContext {
  readonly sessionId: string | null;
  readonly replyRunning: boolean;
  readonly hasDraft: boolean;
  /** Chat is available and the owner may manage sessions. */
  readonly available: boolean;
}

export type LeaveOutcome = 'none' | 'deleted' | 'queued';

/**
 * What naming a session did: `kept`, it is the temporary conversation's
 * session now; `left`, the user left that conversation before the session was
 * named, so it was queued and hidden and the caller leaves it
 * (`leaveNamed`); `known`, nothing new (the session is hidden already: this
 * conversation's, one left, or one an earlier visit queued; or the model is
 * gone).
 */
export type RememberOutcome = 'kept' | 'left' | 'known';

export interface TemporaryModel extends Readable<TemporaryView> {
  canStart(context: TemporaryContext): boolean;
  /** Turns the new empty conversation temporary; false when `canStart` is false. */
  start(context: TemporaryContext): boolean;
  /** The id of the temporary conversation that is on now, or null; a send records it. */
  conversation(): number | null;
  /** An answer named the session of the temporary conversation `conversation` (the id its send recorded). */
  remember(sessionId: string, conversation: number): RememberOutcome;
  /** Leaves the temporary conversation; the caller clears the temporary draft. */
  leave(replyRunning: boolean): Promise<LeaveOutcome>;
  /** Leaves a session `remember` answered `left` for, as `leave` leaves one; only such a session, once. */
  leaveNamed(sessionId: string, replyRunning: boolean): Promise<LeaveOutcome>;
  /** Hides what earlier visits of this owner left queued, all at once, and deletes it, once. */
  cleanUpLeftovers(): Promise<void>;
  isHidden(sessionId: string): boolean;
  /** The id waits in this owner's queue for its deletion (an earlier visit left it). */
  queued(sessionId: string): boolean;
  dispose(): void;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function createTemporaryModel(dependencies: {
  readonly port: Pick<CloudConversationPort, 'deleteConversation'>;
  readonly store: TemporaryQueueStore;
  /** The owner and the agent: `{port.owner}:{agentId}`. */
  readonly key: string;
  /** Stops the running reply of `sessionId` with the owner's existing stop. */
  readonly stopReply: (sessionId: string) => Promise<void>;
}): TemporaryModel {
  const { port, store, key, stopReply } = dependencies;
  const view = cell<TemporaryView>(Object.freeze({ active: false, sessionId: null, hidden: new Set<string>() }));
  let disposed = false;
  let cleaned = false;
  /** The id of the latest temporary conversation, and of the one that is on now. */
  let started = 0;
  let current: number | null = null;
  /** Sessions named after their conversation was left, until `leaveNamed` leaves them (lower case). */
  const left = new Set<string>();

  const set = (change: Partial<TemporaryView>) => view.set(Object.freeze({ ...view.get(), ...change }));
  const hide = (...sessionIds: string[]) => set({ hidden: new Set([...view.get().hidden, ...sessionIds]) });
  const isHidden = (sessionId: string) => {
    for (const id of view.get().hidden) if (same(id, sessionId)) return true;
    return false;
  };
  const queue = (): string[] => [...store.read(key)];
  const enqueue = (sessionId: string) => {
    const pending = queue();
    if (!pending.some((id) => same(id, sessionId))) store.write(key, [...pending, sessionId].slice(-TEMPORARY_QUEUE_KEEPS));
  };
  const dequeue = (sessionId: string) => {
    const pending = queue();
    const kept = pending.filter((id) => !same(id, sessionId));
    if (kept.length !== pending.length) store.write(key, kept);
  };
  /** The temporary session `sessionId` is the one that is on now. */
  const onNow = (sessionId: string) => {
    const now = view.get();
    return now.active && now.sessionId !== null && same(now.sessionId, sessionId);
  };

  async function remove(sessionId: string): Promise<LeaveOutcome> {
    if (disposed) return 'queued';
    try {
      const outcome = await port.deleteConversation(sessionId);
      // The answer of a disposed model is dropped and writes nothing: a verified sign-out may have erased the
      // queue meanwhile, and the next entry of this owner deletes what is still queued (`already-gone` dequeues).
      if (disposed || outcome === 'unconfirmed') return 'queued';
      dequeue(sessionId);
      return 'deleted';
    } catch {
      // `turn-busy`, offline, stale or any refusal: the id waits for the next entry.
      return 'queued';
    }
  }

  /** Leaves a named temporary session: a running reply is stopped and the id stays queued, otherwise it is deleted. */
  async function exit(sessionId: string, replyRunning: boolean): Promise<LeaveOutcome> {
    hide(sessionId);
    if (replyRunning) {
      try {
        await stopReply(sessionId);
      } catch {
        // The id stays queued either way.
      }
      return 'queued';
    }
    return remove(sessionId);
  }

  const canStart = (context: TemporaryContext) =>
    !disposed && context.available && !context.replyRunning && context.sessionId === null && !context.hasDraft && !view.get().active;

  return {
    subscribe: view.subscribe,
    get: view.get,
    canStart,
    start(context) {
      if (!canStart(context)) return false;
      started += 1;
      current = started;
      set({ active: true, sessionId: null });
      return true;
    },
    conversation: () => (!disposed && view.get().active ? current : null),
    remember(sessionId, conversation) {
      // Nothing new: the model is gone, or the session is hidden already (this conversation's, one left, or one an
      // earlier visit queued). A hidden session never becomes a conversation's session again.
      if (disposed || isHidden(sessionId)) return 'known';
      const now = view.get();
      if (now.active && conversation === current) {
        set({ sessionId });
        hide(sessionId);
        enqueue(sessionId);
        return 'kept';
      }
      // The user left this temporary conversation before its first answer named the session: it keeps that obligation.
      left.add(sessionId.toLowerCase());
      hide(sessionId);
      enqueue(sessionId);
      return 'left';
    },
    async leave(replyRunning) {
      const now = view.get();
      if (disposed || !now.active) return 'none';
      const { sessionId } = now;
      current = null;
      set({ active: false, sessionId: null });
      if (sessionId === null) return 'none';
      return exit(sessionId, replyRunning);
    },
    async leaveNamed(sessionId, replyRunning) {
      if (disposed || !left.delete(sessionId.toLowerCase())) return disposed ? 'queued' : 'none';
      return exit(sessionId, replyRunning);
    },
    async cleanUpLeftovers() {
      if (disposed || cleaned) return;
      cleaned = true;
      const pending = queue().filter((sessionId) => !onNow(sessionId));
      // Every queued session leaves the list at once, before any deletion is awaited.
      if (pending.length > 0) hide(...pending);
      for (const sessionId of pending) {
        if (disposed) return;
        if (onNow(sessionId)) continue;
        await remove(sessionId);
      }
    },
    isHidden,
    queued: (sessionId) => queue().some((id) => same(id, sessionId)),
    dispose() {
      disposed = true;
    },
  };
}
