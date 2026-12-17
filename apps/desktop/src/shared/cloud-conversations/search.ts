import { trimLikeHost } from './cloudText';
/**
 * Search in the conversations of the current owner. The port's owner
 * confines it; a model belongs to one owner and
 * ends with it.
 *
 * - A search starts only explicitly (`submit`); no timer runs one.
 * - The query is trimmed as the host and the server trim it (Unicode
 *   White_Space, `trimLikeHost`), so the answer names the query that was
 *   sent; one shorter than the policy's minimum or longer than its maximum
 *   sends nothing.
 * - Only the answer of the latest submission is applied, and only when it
 *   names the query that was sent: a late answer neither replaces a newer
 *   list nor the list of another owner (an owner that is gone disposes its
 *   model, which applies nothing more).
 * - A refusal ends the search as failed, also `stale` while the model lives
 *   (the host refused this owner's fence; the owner reads its context again,
 *   `withFreshContext`): nothing stays pending, and only an explicit
 *   submission searches again.
 */
import type { NanoCloudRichPolicyV1, NanoCloudSearchHitV1 } from '../../../../../contracts/nano-cloud-rich-v1';
import { cell, failureCode, type PortFailureCode, type Readable } from '../cloud-transfer/transferPort';
import type { CloudConversationPort } from './richPort';

export type SearchStatus = 'idle' | 'too-short' | 'too-long' | 'searching' | 'done' | 'failed';

export interface SearchView {
  readonly status: SearchStatus;
  /** The trimmed query of the shown hits (or of the running search). */
  readonly query: string;
  readonly hits: readonly NanoCloudSearchHitV1[];
  /** The server is still indexing; the hits may be incomplete. */
  readonly indexing: boolean;
  readonly failure: PortFailureCode | null;
}

export interface SearchModel extends Readable<SearchView> {
  /** Searches `text` (trimmed) in every conversation of the owner, or in `sessionIds`. */
  submit(text: string, sessionIds?: readonly string[] | null): Promise<void>;
  clear(): void;
  dispose(): void;
}

const IDLE: SearchView = Object.freeze({ status: 'idle', query: '', hits: Object.freeze([]), indexing: false, failure: null });

/** Length as the server counts it (UTF-16 code units of .NET strings). */
const length = (text: string) => text.length;

export { trimLikeHost } from './cloudText';

export function createSearchModel(port: Pick<CloudConversationPort, 'search'>, limits: NanoCloudRichPolicyV1['search']): SearchModel {
  const view = cell<SearchView>(IDLE);
  let latest = 0;
  let disposed = false;
  const show = (next: Omit<SearchView, 'hits'> & { readonly hits?: readonly NanoCloudSearchHitV1[] }) =>
    view.set(Object.freeze({ ...next, hits: next.hits ?? Object.freeze([]) }));

  return {
    subscribe: view.subscribe,
    get: view.get,
    async submit(text, sessionIds = null) {
      if (disposed) return;
      const query = trimLikeHost(text);
      const ticket = ++latest;
      if (query.length === 0) return view.set(IDLE);
      if (length(query) < limits.minQueryLength) return show({ status: 'too-short', query, indexing: false, failure: null });
      if (length(query) > limits.maxQueryLength) return show({ status: 'too-long', query, indexing: false, failure: null });
      show({ status: 'searching', query, indexing: false, failure: null });
      try {
        const answer = await port.search(query, sessionIds);
        if (disposed || ticket !== latest) return;
        if (answer.query !== query) return show({ status: 'failed', query, indexing: false, failure: 'invalid-answer' });
        show({ status: 'done', query, hits: answer.hits, indexing: answer.indexing, failure: null });
      } catch (error) {
        if (disposed || ticket !== latest) return;
        show({ status: 'failed', query, indexing: false, failure: failureCode(error) });
      }
    },
    clear() {
      latest += 1;
      if (!disposed) view.set(IDLE);
    },
    dispose() {
      disposed = true;
      latest += 1;
    },
  };
}
