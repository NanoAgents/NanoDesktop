import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NanoAccountStatusV1 } from '../../../../contracts/nano-account-v1';
import { chatTitleHost } from '../host-api/chatTitleClient';
import { WorkspaceStore } from './workspaceStore.svelte';
import { CHAT_AUTO_TITLE_KEY, parseAutoTitles } from './chat/autoTitle';
import { nanoAccount } from './nano/nanoAccount.svelte';

// Extension surfaces are their own chunk with their own tests.
vi.mock('./chat/extensions/extensionSurfaces.svelte', () => ({
  extensionSurfaces: { start: async () => () => undefined },
}));

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, String(value)),
  };
}

const FIRST = 'слушай, смотри, вход не работает';
const signedIn = {
  state: 'signed-in',
  capabilities: { gateway: true },
  entitlements: { features: { localAgent: true }, modes: [{ id: 'free', available: true }] },
} as unknown as NanoAccountStatusV1;

const stored = () => parseAutoTitles(localStorage.getItem(CHAT_AUTO_TITLE_KEY));

/** Lets the Lab's scripted turn run to its end. */
async function untilIdleWithAnswer(store: WorkspaceStore, sessionId: string): Promise<void> {
  for (let step = 0; step < 120; step += 1) {
    await vi.advanceTimersByTimeAsync(250);
    const snapshot = store.snapshots[sessionId];
    if (snapshot?.session.status === 'idle' && snapshot.blocks.some((block) => block.kind === 'assistant' && block.status === 'complete')) break;
  }
  await vi.advanceTimersByTimeAsync(500);
}

describe('WorkspaceStore automatic chat titles', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', memoryStorage());
    nanoAccount.status = signedIn;
  });
  afterEach(() => {
    nanoAccount.status = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function started(): Promise<{ store: WorkspaceStore; workspaceId: string }> {
    const store = new WorkspaceStore();
    await store.start();
    const workspaceId = store.catalog.workspaces.find((workspace) => workspace.trust === 'trusted' && !workspace.personal)!.id;
    return { store, workspaceId };
  }
  const titleOf = (store: WorkspaceStore, id: string): string | undefined => store.catalog.sessions.find((session) => session.id === id)?.title;

  it('names a chat started here after its first answer, once', async () => {
    const suggest = vi.spyOn(chatTitleHost, 'suggest').mockResolvedValue({ title: 'Вход по ссылке' });
    const { store, workspaceId } = await started();
    const id = await store.startChat({ workspaceId, harness: 'codex', permissionMode: 'native', text: FIRST, title: FIRST });
    expect(titleOf(store, id)).toBe(FIRST);
    expect(stored().get(id)).toMatchObject({ auto: 'pending', initialTitle: FIRST });

    await untilIdleWithAnswer(store, id);
    expect(suggest).toHaveBeenCalledTimes(1);
    const request = suggest.mock.calls[0]![0];
    expect(request.messages[0]).toMatchObject({ role: 'user' });
    expect(request.messages[0]!.text).toContain('вход не работает');
    expect(request.messages[1]).toMatchObject({ role: 'assistant' });
    expect(request).not.toHaveProperty('currentTitle');
    expect(titleOf(store, id)).toBe('Вход по ссылке');
    expect(stored().get(id)).toMatchObject({ auto: 'named', lastAutoTitle: 'Вход по ссылке' });
    store.dispose();
  }, 30_000);

  it('asks nothing when signed out and keeps the first line as the title', async () => {
    nanoAccount.status = undefined;
    const suggest = vi.spyOn(chatTitleHost, 'suggest').mockResolvedValue({ title: 'Вход по ссылке' });
    const { store, workspaceId } = await started();
    const id = await store.startChat({ workspaceId, harness: 'codex', permissionMode: 'native', text: FIRST, title: FIRST });
    await untilIdleWithAnswer(store, id);
    expect(suggest).not.toHaveBeenCalled();
    expect(titleOf(store, id)).toBe(FIRST);
    store.dispose();
  }, 30_000);

  it('keeps a failed naming silent', async () => {
    const suggest = vi.spyOn(chatTitleHost, 'suggest').mockRejectedValue(new Error('credits'));
    const { store, workspaceId } = await started();
    const id = await store.startChat({ workspaceId, harness: 'codex', permissionMode: 'native', text: FIRST, title: FIRST });
    await untilIdleWithAnswer(store, id);
    expect(suggest).toHaveBeenCalled();
    expect(titleOf(store, id)).toBe(FIRST);
    expect(store.sessionError).toBeUndefined();
    store.dispose();
  }, 30_000);

  it('leaves a chat the person renamed alone, from either rename path', async () => {
    const suggest = vi.spyOn(chatTitleHost, 'suggest').mockResolvedValue({ title: 'Вход по ссылке' });
    const { store, workspaceId } = await started();
    const byList = await store.startChat({ workspaceId, harness: 'codex', permissionMode: 'native', text: FIRST, title: FIRST });
    expect(await store.renameChat(byList, 'Моё название')).toBeUndefined();
    expect(stored().has(byList)).toBe(false);
    await untilIdleWithAnswer(store, byList);
    expect(suggest).not.toHaveBeenCalled();
    expect(titleOf(store, byList)).toBe('Моё название');

    const byHeader = await store.startChat({ workspaceId, harness: 'codex', permissionMode: 'native', text: FIRST, title: FIRST });
    expect(await store.rename(byHeader, 'Заголовок')).toBe(true);
    expect(stored().has(byHeader)).toBe(false);
    await untilIdleWithAnswer(store, byHeader);
    expect(suggest).not.toHaveBeenCalled();
    expect(titleOf(store, byHeader)).toBe('Заголовок');
    store.dispose();
  }, 30_000);

  it('does not register chats created by other flows, and forgets a deleted chat', async () => {
    const suggest = vi.spyOn(chatTitleHost, 'suggest').mockResolvedValue({ title: 'Вход по ссылке' });
    const { store, workspaceId } = await started();
    const other = await store.createChat({ workspaceId, harness: 'codex', permissionMode: 'native', text: FIRST }, { open: false, title: FIRST });
    expect(stored().has(other.sessionId)).toBe(false);
    await untilIdleWithAnswer(store, other.sessionId);
    expect(suggest).not.toHaveBeenCalled();

    const own = await store.startChat({ workspaceId, harness: 'codex', permissionMode: 'native', text: FIRST, title: FIRST });
    expect(stored().has(own)).toBe(true);
    await store.deleteChat(own);
    expect(stored().has(own)).toBe(false);
    store.dispose();
  }, 30_000);
});
