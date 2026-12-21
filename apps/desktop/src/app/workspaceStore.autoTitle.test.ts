import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NanoAccountStatusV1 } from '../../../../contracts/nano-account-v1';
import type { WorkspaceResult } from '../../../../contracts/workspace-v15';
import { chatTitleHost } from '../host-api/chatTitleClient';
import { workspaceHost } from '../host-api/workspaceClient';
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

/** Steps the Lab's clock until `done`. */
async function until(done: () => boolean): Promise<void> {
  for (let step = 0; step < 120 && !done(); step += 1) await vi.advanceTimersByTimeAsync(250);
}

/** Holds the host's answer to a rename to `title` until `release()`. `log` lists each rename sent and finished. */
function holdRename(title: string): { log: string[]; release(): void } {
  const original = workspaceHost.request.bind(workspaceHost);
  const log: string[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(workspaceHost, 'request').mockImplementation(async (command, webDialogRequestId) => {
    if (command.type !== 'renameSession') return original(command, webDialogRequestId);
    log.push(`sent:${command.title}`);
    if (command.title === title) await gate;
    const result = await original(command, webDialogRequestId);
    log.push(`done:${command.title}`);
    return result;
  });
  return { log, release: () => release() };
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
    // The naming code loads once the catalog is known; a chat started after that registers at once.
    await store['loadAutoTitles']();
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

  it('puts a rename by the person after an automatic one that is still on its way', async () => {
    vi.spyOn(chatTitleHost, 'suggest').mockResolvedValue({ title: 'Вход по ссылке' });
    const { store, workspaceId } = await started();
    const held = holdRename('Вход по ссылке');
    const id = await store.startChat({ workspaceId, harness: 'codex', permissionMode: 'native', text: FIRST, title: FIRST });
    await until(() => held.log.length > 0);
    expect(held.log).toEqual(['sent:Вход по ссылке']);

    const manual = store.rename(id, 'Моё название');
    expect(stored().has(id)).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(held.log).toEqual(['sent:Вход по ссылке']);

    held.release();
    await vi.advanceTimersByTimeAsync(500);
    expect(await manual).toBe(true);
    expect(held.log).toEqual(['sent:Вход по ссылке', 'done:Вход по ссылке', 'sent:Моё название', 'done:Моё название']);
    expect(titleOf(store, id)).toBe('Моё название');
    expect(stored().has(id)).toBe(false);
    store.dispose();
  }, 30_000);

  it('forgets a chat before it is deleted, and an automatic rename in flight ends with it', async () => {
    vi.spyOn(chatTitleHost, 'suggest').mockResolvedValue({ title: 'Вход по ссылке' });
    const { store, workspaceId } = await started();
    const held = holdRename('Вход по ссылке');
    const id = await store.startChat({ workspaceId, harness: 'codex', permissionMode: 'native', text: FIRST, title: FIRST });
    await until(() => held.log.length > 0);

    const removing = store.deleteChat(id);
    expect(stored().has(id)).toBe(false);
    held.release();
    await vi.advanceTimersByTimeAsync(500);
    await removing;
    await vi.advanceTimersByTimeAsync(500);
    expect(store.snapshots[id]).toBeUndefined();
    expect(titleOf(store, id)).toBeUndefined();
    store.dispose();
  }, 30_000);

  it('asks the host for no rename once the store is disposed', async () => {
    let answer: (result: { title: string }) => void = () => undefined;
    const suggest = vi.spyOn(chatTitleHost, 'suggest').mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const { store, workspaceId } = await started();
    const renames = holdRename('never');
    const id = await store.startChat({ workspaceId, harness: 'codex', permissionMode: 'native', text: FIRST, title: FIRST });
    await until(() => suggest.mock.calls.length > 0);
    store.dispose();
    answer({ title: 'Вход по ссылке' });
    await vi.advanceTimersByTimeAsync(500);
    expect(renames.log).toEqual([]);
    expect(titleOf(store, id)).toBe(FIRST);
  }, 30_000);

  it('does not apply the answer to a rename after the store is disposed', async () => {
    vi.spyOn(chatTitleHost, 'suggest').mockResolvedValue({ title: 'Вход по ссылке' });
    const { store, workspaceId } = await started();
    const held = holdRename('Вход по ссылке');
    await store.startChat({ workspaceId, harness: 'codex', permissionMode: 'native', text: FIRST, title: FIRST });
    await until(() => held.log.length > 0);
    store.dispose();
    const snapshot = vi.spyOn(workspaceHost, 'snapshot');
    held.release();
    await vi.advanceTimersByTimeAsync(500);
    expect(held.log).toContain('done:Вход по ссылке');
    expect(snapshot).not.toHaveBeenCalled();
  }, 30_000);

  it('counts a rename the host did not take as a failed naming', async () => {
    vi.spyOn(chatTitleHost, 'suggest').mockResolvedValue({ title: 'Вход по ссылке' });
    const original = workspaceHost.request.bind(workspaceHost);
    vi.spyOn(workspaceHost, 'request').mockImplementation(async (command, webDialogRequestId) =>
      command.type === 'renameSession' ? ({ type: 'catalog' } as unknown as WorkspaceResult) : original(command, webDialogRequestId),
    );
    const { store, workspaceId } = await started();
    const id = await store.startChat({ workspaceId, harness: 'codex', permissionMode: 'native', text: FIRST, title: FIRST });
    await untilIdleWithAnswer(store, id);
    expect(titleOf(store, id)).toBe(FIRST);
    expect(stored().get(id)).toMatchObject({ auto: 'pending', initialTitle: FIRST, attempts: 1 });
    store.dispose();
  }, 30_000);

  it('reads the title of a chat from its snapshot before the catalog, and none for a deleted chat', async () => {
    const { store } = await started();
    const id = store.catalog.sessions[0]!.id;
    const catalogTitle = titleOf(store, id);
    const read = (): string | undefined => store['titleOf'](id);
    expect(read()).toBe(catalogTitle);
    const snapshot = await workspaceHost.snapshot(id);
    store.snapshots = { ...store.snapshots, [id]: { ...snapshot, session: { ...snapshot.session, title: 'Свежее название' } } };
    expect(read()).toBe('Свежее название');
    const { [id]: _gone, ...rest } = store.snapshots;
    store.snapshots = rest;
    expect(read()).toBe(catalogTitle);
    store['deleted'].add(id);
    expect(read()).toBeUndefined();
    store.dispose();
  }, 30_000);

  it('leaves alone a chat renamed by the person before the naming code came', async () => {
    const suggest = vi.spyOn(chatTitleHost, 'suggest').mockResolvedValue({ title: 'Вход по ссылке' });
    const store = new WorkspaceStore();
    // The code is slow to come: the chat is started and renamed meanwhile.
    let arrive: () => void = () => undefined;
    const late = new Promise<void>((resolve) => (arrive = resolve));
    const load = store['loadAutoTitles'].bind(store);
    store['loadAutoTitles'] = () => late.then(load);
    await store.start();
    const workspaceId = store.catalog.workspaces.find((workspace) => workspace.trust === 'trusted' && !workspace.personal)!.id;
    const id = await store.startChat({ workspaceId, harness: 'codex', permissionMode: 'native', text: FIRST, title: FIRST });
    expect(await store.renameChat(id, 'Моё название')).toBeUndefined();
    arrive();
    await untilIdleWithAnswer(store, id);
    expect(suggest).not.toHaveBeenCalled();
    expect(stored().has(id)).toBe(false);
    expect(titleOf(store, id)).toBe('Моё название');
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
