import { chatTitleHost } from '../../host-api/chatTitleClient';
import { nanoAccount } from '../nano/nanoAccount.svelte';
import { ChatAutoTitles, autoTitleAvailable } from './autoTitle';

/** What the workspace store lends the automatic titles (ADR-102). */
export interface AutoTitleStore {
  /** The store lives and the window may name chats (not a remote viewer). */
  enabled(): boolean;
  safeMode(): boolean;
  /** The store lives and the chat is not deleted. */
  live(sessionId: string): boolean;
  titleOf(sessionId: string): string | undefined;
  /** One host rename; the answer is applied only while `still()` holds. True only when the host took the title. */
  rename(sessionId: string, title: string, still: () => boolean): Promise<boolean>;
}

export interface AutoTitleWiring {
  readonly titles: ChatAutoTitles;
  /** The automatic rename of a chat still on its way; a rename by the person waits for it. */
  settled(sessionId: string): Promise<boolean> | undefined;
}

/** Loaded after the first screen (first-screen budget). */
export function wireAutoTitles(store: AutoTitleStore): AutoTitleWiring {
  const inflight = new Map<string, Promise<boolean>>();
  // The person renamed or deleted the chat, or the store closed: the automation writes nothing more.
  const may = (sessionId: string): boolean => store.live(sessionId) && titles.tracks(sessionId);
  const titles: ChatAutoTitles = new ChatAutoTitles({
    storage: () => (typeof localStorage === 'undefined' ? undefined : localStorage),
    available: () => store.enabled() && autoTitleAvailable(nanoAccount.status, store.safeMode()),
    suggest: async (request) => (await chatTitleHost.suggest(request)).title,
    titleOf: (sessionId) => store.titleOf(sessionId),
    rename: async (sessionId, title) => {
      if (!may(sessionId)) return false;
      const renamed = store.rename(sessionId, title, () => may(sessionId)).catch(() => false);
      inflight.set(sessionId, renamed);
      try {
        return await renamed;
      } finally {
        if (inflight.get(sessionId) === renamed) inflight.delete(sessionId);
      }
    },
  });
  return { titles, settled: (sessionId) => inflight.get(sessionId) };
}
