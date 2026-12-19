import type { GraphDraftPersistence } from '../../../../../contracts/graph-drafts-v1';
import type { RequestFenceV1 } from '../../../../../contracts/work-location-v1';
import {
  NANO_CLOUD_GRAPHS_ERROR_COPY,
  NanoCloudGraphsOperationError,
  refusedForCertain,
  type NanoCloudGraphsClientErrorCode,
  type NanoCloudGraphsPort,
} from '../../host-api/nanoCloudGraphsPort';
import { accepts, sameRequestFence } from '../../shared/location/workLocation';

/**
 * The cloud location's side of the ONE shared pipeline editor
 * (`shared/graph/GraphEditor.svelte` with `PortableGraphDraft`): the
 * `GraphDraftPersistence` port over the cloud graphs port of one location
 * owner. Nothing here compiles, schedules or admits a graph; the server's
 * graph owner does (contracts/nano-cloud-graphs-v1.ts).
 *
 * - A request is sent only while its fence is still the owner's
 *   ({@link ownedCall}); an answer is applied only while the fence it was
 *   issued under is still the owner's and the host repeated it
 *   ({@link ownedAnswer}). A dropped answer is an error of the call, never a
 *   partial update, so a late answer of an earlier profile never reaches the
 *   screen of the next one.
 * - CAS is the server's. `conflict` keeps the open draft and its expected
 *   revision (PortableGraphDraft offers "Keep as a new draft"). A save whose
 *   outcome is unknown throws: the editor keeps the draft open and
 *   `saveUncertain`, and an explicit Save sends the identical request, which
 *   the server answers with its replayed acknowledgement when the first one
 *   landed. A certain refusal is shown and changes nothing.
 * - There is deliberately no delete here: D35 offers no destructive action.
 */
export interface CloudGraphOwner {
  /** The fence every request of this owner is issued with. */
  readonly fence: RequestFenceV1;
  /** The presentation owner's fence now; undefined once it is bound elsewhere. */
  current(): RequestFenceV1 | undefined;
  /** A refusal that means the location changed (`stale-fence`, workspace or profile gone). */
  stale(code: NanoCloudGraphsClientErrorCode): void;
}

/** English catalog source strings (features/locale/ru/cloudGraphs.ts). */
export const CLOUD_GRAPH_PERSISTENCE_COPY = {
  dropped: 'The cloud location changed. Nothing from the previous location was applied.',
  unconfirmed: 'Nano Cloud did not confirm the save. Your draft is still open; Save again to send the same change.',
  invalidDocument: 'Nano Cloud refused this pipeline document. Nothing was saved.',
  unsupportedContract: 'This pipeline has an unsupported contract. Nothing was saved.',
} as const;

export class CloudGraphAnswerDropped extends Error {
  constructor() {
    super(CLOUD_GRAPH_PERSISTENCE_COPY.dropped);
    this.name = 'CloudGraphAnswerDropped';
  }
}

/** The codes after which the location store reads the host's context again (as `CloudConversations.failed`). */
export function staleCode(code: NanoCloudGraphsClientErrorCode): boolean {
  return code === 'stale-fence' || code === 'workspace-not-found' || code === 'profile-unavailable';
}

/** Applies an answer only while its issuing fence is the owner's and the host repeated it. */
export function ownedAnswer<T extends { readonly fence: unknown }>(owner: CloudGraphOwner, answer: T): T {
  if (!accepts(owner.current(), owner.fence, answer.fence)) throw new CloudGraphAnswerDropped();
  return answer;
}

/**
 * One request of this owner: refused locally (`stale-fence`, no host call)
 * once the owner is not current, and its answer applied only while it still
 * is. A refusal that means the location changed tells the owner.
 */
export async function ownedCall<T extends { readonly fence: unknown }>(owner: CloudGraphOwner, call: (fence: RequestFenceV1) => Promise<T>): Promise<T> {
  const current = owner.current();
  if (current === undefined || !sameRequestFence(current, owner.fence)) throw new NanoCloudGraphsOperationError('stale-fence');
  let answer: T;
  try {
    answer = await call(owner.fence);
  } catch (error) {
    if (error instanceof NanoCloudGraphsOperationError && staleCode(error.code) && owner.current() !== undefined) owner.stale(error.code);
    throw error;
  }
  return ownedAnswer(owner, answer);
}

/** The English source of a failure, for a notice; host and server text is never shown. */
export function failureCopy(error: unknown): string {
  if (error instanceof CloudGraphAnswerDropped) return CLOUD_GRAPH_PERSISTENCE_COPY.dropped;
  if (error instanceof NanoCloudGraphsOperationError) return NANO_CLOUD_GRAPHS_ERROR_COPY[error.code];
  return NANO_CLOUD_GRAPHS_ERROR_COPY.unknown;
}

export function cloudGraphPersistence(port: NanoCloudGraphsPort, owner: CloudGraphOwner): GraphDraftPersistence {
  return {
    async list() {
      try {
        return [...(await ownedCall(owner, (fence) => port.list(fence))).drafts];
      } catch (error) {
        throw new Error(failureCopy(error));
      }
    },
    async load(id) {
      try {
        return (await ownedCall(owner, (fence) => port.read(fence, id))).draft;
      } catch (error) {
        throw new Error(failureCopy(error));
      }
    },
    async save(request) {
      if (request.contractVersion !== 1) return { kind: 'rejected', message: CLOUD_GRAPH_PERSISTENCE_COPY.unsupportedContract };
      let answer;
      try {
        answer = await ownedCall(owner, (fence) => port.save(fence, request.id, request.expectedRevision, request.document));
      } catch (error) {
        // Refused for certain: nothing changed. Anything else is an unknown outcome;
        // throwing leaves the editor `saveUncertain` with the identical request.
        if (refusedForCertain(error)) return { kind: 'rejected', message: failureCopy(error) };
        throw error;
      }
      switch (answer.outcome) {
        case 'saved': return { kind: 'saved', snapshot: answer.snapshot };
        case 'conflict': return { kind: 'conflict' };
        case 'rejected': return { kind: 'rejected', message: CLOUD_GRAPH_PERSISTENCE_COPY.invalidDocument };
        case 'unconfirmed': throw new Error(CLOUD_GRAPH_PERSISTENCE_COPY.unconfirmed);
        default: {
          const exhaustive: never = answer;
          return exhaustive;
        }
      }
    },
  };
}
