/**
 * The desktop side of the shared rich-conversation port: the host commands of `contracts/nano-cloud-rich-v1.ts` bound to the
 * current cloud presentation owner.
 *
 * Each call is issued under the owner's fence at its start; its answer is
 * applied only when `acceptNanoCloudFence` accepts it (the owner still has
 * that fence and the host repeated it). Otherwise the call rejects with
 * `PortFailure('stale')`, so a late answer never reaches another owner. Safe
 * mode, signed-out and a location without the family are refused by the host
 * before any Nano request; this adapter adds no fallback.
 */
import type { NanoCloudHistoryPageV1 } from '../../../../../contracts/nano-cloud-v1';
import type { RequestFenceV1 } from '../../../../../contracts/work-location-v1';
import { acceptNanoCloudFence } from '../../host-api/nanoCloudWire';
import { sameRequestFence } from '../../shared/location/workLocation';
import type { NanoCloudRichClient } from '../../host-api/nanoCloudRichClient';
import { historyBlocks, type CloudCopy } from '../cloud/cloudPresentation';
import { PortFailure, failureCode, type FileTransferPort } from '../../shared/cloud-transfer/transferPort';
import { sameCloudSession, type Body, type CloudConversationPort, type RichOwner } from '../../shared/cloud-conversations/richPort';
import type { TemporaryQueueStore } from '../../shared/cloud-conversations/temporary';
import { locationStorage, locationStorageKey } from '../location/locationKeys';
import { temporaryQueueMemory } from './temporaryQueueMemory';

export type { RichOwner } from '../../shared/cloud-conversations/richPort';

function strip<A extends { readonly protocol: unknown; readonly fence: unknown }>(answer: A): Body<A> {
  const { protocol: _protocol, fence: _fence, ...body } = answer;
  return body as Body<A>;
}

export function createDesktopRichPort(client: NanoCloudRichClient, owner: RichOwner): CloudConversationPort {
  async function call<A extends { readonly protocol: unknown; readonly fence: unknown }>(
    run: (fence: RequestFenceV1) => Promise<A>,
    dropped?: (issued: RequestFenceV1, answer: A) => void,
  ): Promise<A> {
    const issued = owner.fence();
    if (issued === undefined) throw new PortFailure('stale');
    let answer: A;
    try {
      answer = await run(issued);
    } catch (error) {
      const now = owner.fence();
      const code = failureCode(error);
      // A refusal for an owner that is gone, or the host's own fence refusal, belongs to no current owner.
      if (now === undefined || !sameRequestFence(now, issued)
        || code === 'stale-fence' || code === 'workspace-not-found' || code === 'profile-unavailable') {
        throw new PortFailure('stale');
      }
      throw new PortFailure(code);
    }
    if (!acceptNanoCloudFence(owner.fence(), issued, answer.fence)) {
      dropped?.(issued, answer);
      throw new PortFailure('stale');
    }
    return answer;
  }

  /** An answer about one file must name that file. */
  const forFile = <A extends { readonly file: string }>(file: string, answer: A): A => {
    if (answer.file !== file) throw new PortFailure('invalid-answer');
    return answer;
  };

  const transfer: FileTransferPort = {
    pick: async () => strip(await call((fence) => client.pickFiles(fence))),
    uploadStep: async (file) => forFile(file, await call((fence) => client.uploadStep(fence, file))).upload,
    cancelUpload: async (file) => forFile(file, await call((fence) => client.cancelUpload(fence, file))).outcome,
    release: async (files) => (await call((fence) => client.releaseFiles(fence, files))).released,
    save: async (file) => strip(await call((fence) => client.saveFile(fence, file))),
  };

  return {
    owner: owner.key,
    policy: async () => (await call((fence) => client.policy(fence))).policy,
    steer: async (turnId, text) => {
      const answer = await call((fence) => client.steer(fence, turnId, text));
      if (answer.outcome === 'steered' && answer.turn.turnId !== turnId) throw new PortFailure('invalid-answer');
      return strip(answer);
    },
    search: async (query, sessionIds) => strip(await call((fence) => client.search(fence, query, sessionIds))),
    deleteConversation: async (sessionId) => (await call((fence) => client.deleteConversation(fence, sessionId))).outcome,
    branch: async (sessionId, messageId) => {
      const answer = await call((fence) => client.branch(fence, sessionId, messageId));
      if (answer.outcome === 'branched' && answer.branch.parentSessionId.toLowerCase() !== sessionId.toLowerCase()) {
        throw new PortFailure('invalid-answer');
      }
      return strip(answer);
    },
    linked: async () => strip(await call((fence) => client.linked(fence))),
    decideLinked: async (id, decision) => {
      const answer = await call((fence) => client.decideLinked(fence, id, decision));
      if (answer.outcome === 'decided' && answer.linked.id !== id) throw new PortFailure('invalid-answer');
      return strip(answer);
    },
    history: async (sessionId, page) => {
      const answer = await call((fence) => client.history(fence, sessionId, page));
      if (answer.page.sessionId.toLowerCase() !== sessionId.toLowerCase()) throw new PortFailure('invalid-answer');
      return strip(answer);
    },
    // A streaming answer that is not delivered names a reader nobody reads: its read owner closes it.
    send: async (message) => strip(await call(async (fence) => {
      const answer = message.agentId === undefined
        ? await client.send(fence, message)
        : await client.send(fence, message, message.agentId);
      if ((answer.outcome === 'streaming' || answer.outcome === 'answered')
        && !sameCloudSession(message.sessionId, answer.sessionId)) {
        if (answer.outcome === 'streaming') owner.abandonStream?.(fence, answer.streamId);
        throw new PortFailure('invalid-answer');
      }
      return answer;
    }, (issued, answer) => {
      if (answer.outcome === 'streaming') owner.abandonStream?.(issued, answer.streamId);
    })),
    transfer,
  };
}

/**
 * The presentation's attachment id of `page.messages[message].attachments[attachment]`,
 * made by the same `historyBlocks` that shows the page (no second id scheme).
 */
export function historyAttachmentId(page: NanoCloudHistoryPageV1, copy: CloudCopy): (message: number, attachment: number) => string | undefined {
  return (message, attachment) => {
    const entry = page.messages[message];
    return entry === undefined ? undefined : historyBlocks([entry], page.offset + message, copy).attachments[attachment]?.id;
  };
}

/** The scoped name of one agent's queue: `piui.location.v1:cloud.temporary-chats.{agent}:{location}`. */
const queueKey = (key: string): string | undefined => {
  // The model's key is `{location}:{agent}` (`cloudRich.svelte.ts`); the location key itself is JSON.
  const separator = key.lastIndexOf(':');
  const agent = key.slice(separator + 1);
  return separator > 0 && /^[0-9]+$/.test(agent) ? locationStorageKey(key.slice(0, separator), `cloud.temporary-chats.${agent}`) : undefined;
};

/**
 * The temporary queue in the WebView's location storage (session ids only,
 * as the web keeps them), under the cloud location's own key, so the
 * explicit sign-out of that account removes it with the location's other
 * values (`forgetCloudStorage`).
 *
 * Storage is reached only when the queue is used, never at construction. A
 * storage that cannot be reached or used (a denied getter, a full or broken
 * store) switches the queue to memory for the rest of the run: one
 * authority at a time, and a queued id still waits for the owner's next
 * entry in this run. That memory is the account's as the stored queue is:
 * the account's host-verified sign-out cleanup forgets it with the stored
 * values (`temporaryQueueMemory.ts`), and nothing else does.
 */
export function storageTemporaryQueue(storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined = locationStorage): TemporaryQueueStore {
  const memory = temporaryQueueMemory();
  let fallback = false;
  const reach = () => {
    if (fallback) return undefined;
    try {
      const target = storage();
      if (target === undefined) fallback = true;
      return target;
    } catch {
      fallback = true;
      return undefined;
    }
  };
  return {
    read(key) {
      const name = queueKey(key);
      const target = name === undefined ? undefined : reach();
      if (name === undefined || target === undefined) return memory.get(key) ?? [];
      try {
        const value = JSON.parse(target.getItem(name) ?? '[]') as unknown;
        return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && id.length > 0) : [];
      } catch (error) {
        // A value that is not a list is no queue; a store that cannot be read is replaced by memory.
        if (!(error instanceof SyntaxError)) fallback = true;
        return memory.get(key) ?? [];
      }
    },
    write(key, sessionIds) {
      const name = queueKey(key);
      const target = name === undefined ? undefined : reach();
      if (name !== undefined && target !== undefined) {
        try {
          if (sessionIds.length === 0) target.removeItem(name);
          else target.setItem(name, JSON.stringify(sessionIds));
          return;
        } catch {
          fallback = true;
        }
      }
      if (sessionIds.length === 0) memory.delete(key);
      else memory.set(key, Object.freeze([...sessionIds]));
    },
  };
}
