import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceStore } from './workspaceStore.svelte';

const deleteSession = vi.hoisted(() => vi.fn(async (_sessionId: string): Promise<void> => undefined));
vi.mock('../host-api/workspaceLifecycle', () => ({ deleteWorkspaceSession: deleteSession }));

const PREFS_KEY = 'piui.shell.chatPrefs.v1';

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const values = new Map(Object.entries(initial));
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

describe('WorkspaceStore chat preferences', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage());
    deleteSession.mockReset();
    deleteSession.mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps a stable pin order and unpins without reordering the rest', () => {
    const store = new WorkspaceStore();
    store.toggleChatPin('a');
    store.toggleChatPin('b');
    store.toggleChatPin('c');
    expect(store.pinnedChatIds).toEqual(['a', 'b', 'c']);
    expect(store.isChatPinned('b')).toBe(true);

    store.toggleChatPin('b');
    expect(store.pinnedChatIds).toEqual(['a', 'c']);
    expect(store.isChatPinned('b')).toBe(false);

    store.toggleChatPin('b');
    expect(store.pinnedChatIds).toEqual(['a', 'c', 'b']);
    store.dispose();
  });

  it('archiving removes the pin, and unarchiving does not restore it', () => {
    const store = new WorkspaceStore();
    store.toggleChatPin('a');
    store.toggleChatPin('b');
    store.toggleChatArchive('a');

    expect(store.isChatArchived('a')).toBe(true);
    expect(store.isChatPinned('a')).toBe(false);
    expect(store.pinnedChatIds).toEqual(['b']);

    store.toggleChatArchive('a');
    expect(store.isChatArchived('a')).toBe(false);
    expect(store.isChatPinned('a')).toBe(false);
    expect(store.pinnedChatIds).toEqual(['b']);
    store.dispose();
  });

  it('restores ordered pins and archived chats in a new store', () => {
    const first = new WorkspaceStore();
    first.toggleChatPin('a');
    first.toggleChatPin('b');
    first.toggleChatArchive('c');
    first.dispose();

    const reloaded = new WorkspaceStore();
    expect(reloaded.pinnedChatIds).toEqual(['a', 'b']);
    expect(reloaded.isChatPinned('a')).toBe(true);
    expect(reloaded.isChatArchived('c')).toBe(true);
    reloaded.dispose();
  });

  it('cleans a deleted chat out of both pins and archive, and persists the cleanup', async () => {
    const store = new WorkspaceStore();
    store.toggleChatPin('a');
    store.toggleChatPin('b');
    store.toggleChatArchive('c');

    await store.deleteChat('a');
    expect(store.pinnedChatIds).toEqual(['b']);
    await store.deleteChat('c');
    expect(store.isChatArchived('c')).toBe(false);
    expect(store.archivedChatIds).toEqual([]);
    store.dispose();

    const reloaded = new WorkspaceStore();
    expect(reloaded.pinnedChatIds).toEqual(['b']);
    expect(reloaded.archivedChatIds).toEqual([]);
    reloaded.dispose();
  });

  it('leaves preferences intact when deletion fails', async () => {
    const store = new WorkspaceStore();
    store.toggleChatPin('a');
    store.toggleChatArchive('b');
    deleteSession.mockRejectedValueOnce(new Error('Cannot delete'));

    await expect(store.deleteChat('a')).rejects.toThrow('Cannot delete');
    expect(store.isChatPinned('a')).toBe(true);
    expect(store.isChatArchived('b')).toBe(true);
    store.dispose();
  });

  it('degrades gracefully when storage fails or holds invalid data', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    } as unknown as Storage);
    const blocked = new WorkspaceStore();
    expect(() => blocked.toggleChatPin('a')).not.toThrow();
    expect(blocked.isChatPinned('a')).toBe(true);
    expect(() => blocked.toggleChatArchive('a')).not.toThrow();
    expect(blocked.isChatArchived('a')).toBe(true);
    expect(blocked.pinnedChatIds).toEqual([]);
    blocked.dispose();

    vi.stubGlobal('localStorage', memoryStorage({ [PREFS_KEY]: '{not json' }));
    expect(new WorkspaceStore().pinnedChatIds).toEqual([]);

    vi.stubGlobal(
      'localStorage',
      memoryStorage({ [PREFS_KEY]: JSON.stringify({ pinned: ['a', 2, 'a', ''], archived: ['b', 'a', null] }) }),
    );
    const sanitized = new WorkspaceStore();
    expect(sanitized.pinnedChatIds).toEqual([]);
    expect(sanitized.archivedChatIds).toEqual(['b', 'a']);
    sanitized.dispose();
  });
});
