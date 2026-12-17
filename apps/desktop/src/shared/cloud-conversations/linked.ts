/**
 * Linked conversations and suggestions:
 * `HermesSubSessionView` read through the port.
 *
 * - A suggestion (`state` proposed) runs only after the user accepts it;
 *   nothing here decides by itself, and there is no default decision.
 * - The decisions offered follow the server's derived flags
 *   (`HermesSubSessionModels.cs`): a proposal can be accepted or dismissed, a
 *   live conversation (queued or running) can be stopped.
 * - One decision per conversation is outstanding at a time. A decision whose
 *   answer was lost is `unconfirmed`: it is shown as unknown and never sent
 *   again by itself; the list is read again (a read, not the effect).
 * - Only the latest read is applied; an owner that is gone disposes the
 *   model, which applies nothing more. A refusal ends a read or a decision,
 *   also `stale` while the model lives (the host refused this owner's fence;
 *   the owner reads its context again, `withFreshContext`): nothing stays
 *   pending, and a refused decision may be made again explicitly.
 */
import type { NanoCloudLinkedDecisionV1, NanoCloudLinkedV1 } from '../../../../../contracts/nano-cloud-rich-v1';
import { cell, failureCode, type PortFailureCode, type Readable } from '../cloud-transfer/transferPort';
import type { CloudConversationPort } from './richPort';

export const isProposal = (item: NanoCloudLinkedV1) => item.state === 'proposed';
export const isLive = (item: NanoCloudLinkedV1) => item.state === 'queued' || item.state === 'running';
export const isBranch = (item: NanoCloudLinkedV1) => item.initiation === 'branch';

/** The decisions the user can take on `item` now. */
export function decisionsFor(item: NanoCloudLinkedV1): readonly NanoCloudLinkedDecisionV1[] {
  if (isProposal(item)) return ['accept', 'dismiss'];
  if (isLive(item)) return ['stop'];
  return [];
}

export interface LinkedView {
  readonly loaded: boolean;
  readonly items: readonly NanoCloudLinkedV1[];
  readonly activeSessionIds: readonly string[];
  readonly wakePending: boolean;
  readonly loading: boolean;
  readonly failure: PortFailureCode | null;
  /** The outstanding decision of each conversation id. */
  readonly deciding: ReadonlyMap<number, NanoCloudLinkedDecisionV1>;
  /** Decisions whose effect is unknown, until a read shows the conversation's state. */
  readonly unconfirmed: ReadonlySet<number>;
  /** The refusal of the last decision of each id. */
  readonly refused: ReadonlyMap<number, PortFailureCode>;
}

export interface LinkedModel extends Readable<LinkedView> {
  refresh(): Promise<void>;
  /** The user's explicit decision. Resolves false when it was not sent. */
  decide(id: number, decision: NanoCloudLinkedDecisionV1): Promise<boolean>;
  /** The suggestions of one conversation, in the server's order. */
  suggestionsOf(sessionId: string): readonly NanoCloudLinkedV1[];
  dispose(): void;
}

export function createLinkedModel(port: Pick<CloudConversationPort, 'linked' | 'decideLinked'>): LinkedModel {
  const view = cell<LinkedView>(Object.freeze({
    loaded: false,
    items: [] as readonly NanoCloudLinkedV1[],
    activeSessionIds: [] as readonly string[],
    wakePending: false,
    loading: false,
    failure: null,
    deciding: new Map<number, NanoCloudLinkedDecisionV1>(),
    unconfirmed: new Set<number>(),
    refused: new Map<number, PortFailureCode>(),
  } satisfies LinkedView));
  let disposed = false;
  let latest = 0;
  /** The read ticket current when each decision turned out unknown: only a later read resolves it. */
  const unknownSince = new Map<number, number>();
  const set = (change: Partial<LinkedView>) => {
    if (!disposed) view.set(Object.freeze({ ...view.get(), ...change }));
  };

  async function refresh(): Promise<void> {
    if (disposed) return;
    const ticket = ++latest;
    set({ loading: true, failure: null });
    try {
      const answer = await port.linked();
      if (disposed || ticket !== latest) return;
      // A read that started after a decision turned out unknown shows its effect (the state, or the conversation gone).
      for (const [id, since] of unknownSince) if (since < ticket) unknownSince.delete(id);
      const unconfirmed = new Set(unknownSince.keys());
      set({ loaded: true, loading: false, items: answer.linked, activeSessionIds: answer.activeSessionIds, wakePending: answer.wakePending, unconfirmed });
    } catch (error) {
      if (disposed || ticket !== latest) return;
      set({ loading: false, failure: failureCode(error) });
    }
  }

  return {
    subscribe: view.subscribe,
    get: view.get,
    refresh,
    async decide(id, decision) {
      const current = view.get();
      const item = current.items.find((entry) => entry.id === id);
      if (disposed || item === undefined || current.deciding.has(id) || !decisionsFor(item).includes(decision)) return false;
      const refused = new Map(current.refused);
      refused.delete(id);
      set({ deciding: new Map([...current.deciding, [id, decision]]), refused });
      const settle = (change: Partial<LinkedView>) => {
        const deciding = new Map(view.get().deciding);
        deciding.delete(id);
        set({ ...change, deciding });
      };
      try {
        const answer = await port.decideLinked(id, decision);
        if (disposed) return true;
        if (answer.outcome === 'decided') {
          settle({ items: view.get().items.map((entry) => (entry.id === id ? answer.linked : entry)) });
        } else {
          unknownSince.set(id, latest);
          settle({ unconfirmed: new Set(unknownSince.keys()) });
          await refresh();
        }
      } catch (error) {
        if (disposed) return true;
        const code = failureCode(error);
        settle({ refused: new Map([...view.get().refused, [id, code]]) });
        if (code === 'proposal-closed' || code === 'linked-not-found') await refresh();
      }
      return true;
    },
    suggestionsOf(sessionId) {
      return view.get().items.filter((item) => item.parentSessionId === sessionId);
    },
    dispose() {
      disposed = true;
      latest += 1;
    },
  };
}
