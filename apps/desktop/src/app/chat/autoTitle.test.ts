import { describe, expect, it, vi } from 'vitest';
import type { NanoAccountStatusV1 } from '../../../../../contracts/nano-account-v1';
import type { DesktopTimelineBlock } from '../../../../../contracts/runtime-protocol';
import type { SessionStatus } from '../../../../../contracts/workspace-v15';
import {
  CHAT_AUTO_TITLE_KEY,
  CHAT_AUTO_TITLE_MAX_ENTRIES,
  ChatAutoTitles,
  autoTitleAvailable,
  completedExchanges,
  parseAutoTitles,
  serializeAutoTitles,
  titleIsAutomatic,
  titleRequest,
  type AutoTitleDeps,
} from './autoTitle';

const block = (kind: DesktopTimelineBlock['kind'], text: string, status: DesktopTimelineBlock['status'] = 'complete'): DesktopTimelineBlock => ({
  id: `${kind}-${text}`,
  kind,
  label: kind,
  text,
  status,
});
const exchange = (n: number): DesktopTimelineBlock[] => [block('user', `question ${n}`), block('assistant', `answer ${n}`)];

function snapshot(id: string, title: string, blocks: DesktopTimelineBlock[], status: SessionStatus = 'idle') {
  return { session: { id, workspaceId: 'w', harness: 'pi', title, status, updatedAt: '2026-12-21T00:00:00Z' }, blocks } as Parameters<ChatAutoTitles['observe']>[0];
}

function memory(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), values };
}

function setup(over: Partial<AutoTitleDeps> & { initial?: Record<string, string> } = {}) {
  const storage = memory(over.initial);
  const titles = new Map<string, string>([['s1', 'слушай, смотри, вход не работает']]);
  const rename = vi.fn(async (id: string, title: string) => {
    titles.set(id, title);
    return true;
  });
  const suggest = vi.fn(async (_request: unknown) => 'Вход по ссылке');
  const deps: AutoTitleDeps = {
    storage: () => storage,
    available: () => true,
    suggest,
    titleOf: (id) => titles.get(id),
    rename,
    ...over,
  };
  return { titles, storage, rename, suggest, titler: new ChatAutoTitles(deps) };
}

const FIRST = 'слушай, смотри, вход не работает';

describe('exchanges and requests', () => {
  it('counts a turn only when an assistant text is complete', () => {
    expect(completedExchanges([block('user', 'q'), block('assistant', 'a')])).toEqual([{ user: 'q', assistant: 'a' }]);
    expect(completedExchanges([block('user', 'q'), block('assistant', 'part', 'streaming')])).toEqual([]);
    expect(completedExchanges([block('user', 'q'), block('assistant', 'part', 'interrupted')])).toEqual([]);
    expect(completedExchanges([block('assistant', 'orphan')])).toEqual([]);
    expect(completedExchanges([block('user', 'q1'), block('tool', 'x'), block('assistant', 'a1'), block('assistant', 'a2'), block('user', 'q2'), block('thinking', 't')])).toEqual([
      { user: 'q1', assistant: 'a1 a2' },
    ]);
  });

  it('sends the first replies as plain text, each cut, with the title only when naming again', () => {
    const exchanges = [1, 2, 3, 4].flatMap((n) => completedExchanges(exchange(n)));
    const first = titleRequest(exchanges, 1);
    expect(first).toEqual({ messages: [{ role: 'user', text: 'question 1' }, { role: 'assistant', text: 'answer 1' }] });
    const again = titleRequest(exchanges, 3, 'Вход по ссылке');
    expect(again.messages).toHaveLength(6);
    expect(again.currentTitle).toBe('Вход по ссылке');
    const long = titleRequest([{ user: '😀'.repeat(5000), assistant: 'a' }], 1);
    expect([...long.messages[0]!.text]).toHaveLength(2000);
    expect(JSON.parse(JSON.stringify(long))).toEqual(long);
    expect(titleRequest([{ user: '  ', assistant: 'a' }], 1).messages).toEqual([{ role: 'assistant', text: 'a' }]);
  });

  it('recognises only its own titles', () => {
    const entry = { initialTitle: 'First line', lastAutoTitle: 'Written' };
    expect(titleIsAutomatic(entry, 'First line')).toBe(true);
    expect(titleIsAutomatic(entry, 'Written')).toBe(true);
    expect(titleIsAutomatic(entry, 'Mine')).toBe(false);
    expect(titleIsAutomatic({ initialTitle: 'First line' }, 'undefined')).toBe(false);
  });
});

describe('automatic naming', () => {
  it('names a new chat after the first answer and writes it through the host', async () => {
    const { titler, suggest, rename, titles, storage } = setup();
    titler.register('s1', FIRST);
    await titler.observe(snapshot('s1', FIRST, [block('user', FIRST)], 'running'));
    await titler.observe(snapshot('s1', FIRST, [block('user', FIRST), block('assistant', 'part', 'streaming')], 'running'));
    expect(suggest).not.toHaveBeenCalled();

    await titler.observe(snapshot('s1', FIRST, [block('user', FIRST), block('assistant', 'Проверю.')]));
    expect(suggest).toHaveBeenCalledTimes(1);
    expect(suggest.mock.calls[0]![0]).toEqual({ messages: [{ role: 'user', text: FIRST }, { role: 'assistant', text: 'Проверю.' }] });
    expect(rename).toHaveBeenCalledWith('s1', 'Вход по ссылке');
    expect(titles.get('s1')).toBe('Вход по ссылке');
    const stored = parseAutoTitles(storage.values.get(CHAT_AUTO_TITLE_KEY));
    expect(stored.get('s1')).toEqual({ auto: 'named', initialTitle: FIRST, lastAutoTitle: 'Вход по ссылке', attempts: 0 });

    // The same snapshot again, and the next idle moments, ask nothing more until the third answer.
    await titler.observe(snapshot('s1', 'Вход по ссылке', [...exchange(1), ...exchange(2)]));
    expect(suggest).toHaveBeenCalledTimes(1);
  });

  it('names a chat only once at a time', async () => {
    let release!: (title: string) => void;
    const suggest = vi.fn(() => new Promise<string>((resolve) => { release = resolve; }));
    const { titler } = setup({ suggest });
    titler.register('s1', FIRST);
    const blocks = [block('user', FIRST), block('assistant', 'a')];
    const first = titler.observe(snapshot('s1', FIRST, blocks));
    await titler.observe(snapshot('s1', FIRST, blocks));
    expect(suggest).toHaveBeenCalledTimes(1);
    release('Title');
    await first;
  });

  it('never touches a title the person (or the harness) gave', async () => {
    const { titler, suggest, rename, storage } = setup();
    titler.register('s1', FIRST);
    await titler.observe(snapshot('s1', 'My own name', exchange(1)));
    expect(suggest).not.toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
    expect(titler.tracks('s1')).toBe(false);
    expect(parseAutoTitles(storage.values.get(CHAT_AUTO_TITLE_KEY)).size).toBe(0);
    // Not even after it was reset to the original text.
    await titler.observe(snapshot('s1', FIRST, exchange(1)));
    expect(suggest).not.toHaveBeenCalled();
  });

  it('drops the naming when the person renamed the chat while the host was answering', async () => {
    let release!: (title: string) => void;
    const suggest = vi.fn(() => new Promise<string>((resolve) => { release = resolve; }));
    const { titler, rename, titles } = setup({ suggest });
    titler.register('s1', FIRST);
    const running = titler.observe(snapshot('s1', FIRST, exchange(1)));
    titles.set('s1', 'Mine');
    titler.forget('s1');
    release('Model title');
    await running;
    expect(rename).not.toHaveBeenCalled();
    expect(titles.get('s1')).toBe('Mine');

    // The title changed without a forget (another window): the live title decides.
    const second = setup({ suggest });
    second.titler.register('s1', FIRST);
    const pending = second.titler.observe(snapshot('s1', FIRST, exchange(1)));
    second.titles.set('s1', 'Renamed elsewhere');
    release('Model title');
    await pending;
    expect(second.rename).not.toHaveBeenCalled();
    expect(second.titler.tracks('s1')).toBe(false);
  });

  it('does not overwrite a rename that came in while it was renaming', async () => {
    const { titler, titles } = setup({
      rename: async (id, title) => {
        titler.forget(id);
        titles.set(id, 'Mine');
        void title;
        return true;
      },
    });
    titler.register('s1', FIRST);
    await titler.observe(snapshot('s1', FIRST, exchange(1)));
    expect(titler.tracks('s1')).toBe(false);
  });

  it('refines the name once after the third answer, and the model may keep it', async () => {
    const { titler, suggest, rename, titles, storage } = setup();
    titler.register('s1', FIRST);
    await titler.observe(snapshot('s1', FIRST, exchange(1)));
    expect(titles.get('s1')).toBe('Вход по ссылке');

    suggest.mockResolvedValueOnce('Вход по ссылке');
    const three = [...exchange(1), ...exchange(2), ...exchange(3)];
    await titler.observe(snapshot('s1', 'Вход по ссылке', three));
    expect(suggest).toHaveBeenCalledTimes(2);
    expect(suggest.mock.calls[1]![0]).toMatchObject({ currentTitle: 'Вход по ссылке' });
    expect((suggest.mock.calls[1]![0] as { messages: unknown[] }).messages).toHaveLength(6);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(parseAutoTitles(storage.values.get(CHAT_AUTO_TITLE_KEY)).get('s1')?.auto).toBe('refined');

    await titler.observe(snapshot('s1', 'Вход по ссылке', [...three, ...exchange(4)]));
    expect(suggest).toHaveBeenCalledTimes(2);
  });

  it('writes a new name when the topic moved on', async () => {
    const { titler, suggest, rename, titles } = setup();
    titler.register('s1', FIRST);
    await titler.observe(snapshot('s1', FIRST, exchange(1)));
    suggest.mockResolvedValueOnce('Настройка сборки');
    await titler.observe(snapshot('s1', 'Вход по ссылке', [...exchange(1), ...exchange(2), ...exchange(3)]));
    expect(rename).toHaveBeenLastCalledWith('s1', 'Настройка сборки');
    expect(titles.get('s1')).toBe('Настройка сборки');
    expect(titler.tracks('s1')).toBe(true);
  });

  it('asks nothing while the account cannot name chats, then names the chat once it can', async () => {
    let ready = false;
    const { titler, suggest } = setup({ available: () => ready });
    titler.register('s1', FIRST);
    await titler.observe(snapshot('s1', FIRST, exchange(1)));
    expect(suggest).not.toHaveBeenCalled();
    expect(titler.tracks('s1')).toBe(true);
    ready = true;
    await titler.observe(snapshot('s1', FIRST, exchange(1)));
    expect(suggest).toHaveBeenCalledTimes(1);
  });

  it('keeps the title quietly after two failures and never calls the host again', async () => {
    const suggest = vi.fn(async () => {
      throw new Error('credits');
    });
    const { titler, rename, titles } = setup({ suggest });
    titler.register('s1', FIRST);
    await titler.observe(snapshot('s1', FIRST, exchange(1)));
    expect(titler.tracks('s1')).toBe(true);
    await titler.observe(snapshot('s1', FIRST, exchange(1)));
    expect(suggest).toHaveBeenCalledTimes(2);
    expect(titler.tracks('s1')).toBe(false);
    await titler.observe(snapshot('s1', FIRST, exchange(1)));
    expect(suggest).toHaveBeenCalledTimes(2);
    expect(rename).not.toHaveBeenCalled();
    expect(titles.get('s1')).toBe(FIRST);
  });

  it('keeps a first name when the refinement fails twice', async () => {
    const { titler, suggest, titles } = setup();
    titler.register('s1', FIRST);
    await titler.observe(snapshot('s1', FIRST, exchange(1)));
    suggest.mockRejectedValue(new Error('offline'));
    const three = [...exchange(1), ...exchange(2), ...exchange(3)];
    await titler.observe(snapshot('s1', 'Вход по ссылке', three));
    await titler.observe(snapshot('s1', 'Вход по ссылке', three));
    await titler.observe(snapshot('s1', 'Вход по ссылке', three));
    expect(suggest).toHaveBeenCalledTimes(3);
    expect(titles.get('s1')).toBe('Вход по ссылке');
  });

  it('counts a refused rename as a failure and leaves the title', async () => {
    const { titler, titles } = setup({ rename: async () => false });
    titler.register('s1', FIRST);
    await titler.observe(snapshot('s1', FIRST, exchange(1)));
    expect(titles.get('s1')).toBe(FIRST);
    expect(titler.tracks('s1')).toBe(true);
  });

  it('ignores a chat it never registered', async () => {
    const { titler, suggest } = setup();
    await titler.observe(snapshot('other', 'Imported chat', exchange(1)));
    expect(suggest).not.toHaveBeenCalled();
  });

  it('restores its entries in a new instance and forgets a deleted chat', async () => {
    const first = setup();
    first.titler.register('s1', FIRST);
    first.titler.register('s2', 'Other');
    first.titler.forget('s2');
    const second = setup({ initial: Object.fromEntries(first.storage.values) });
    expect(second.titler.tracks('s1')).toBe(true);
    expect(second.titler.tracks('s2')).toBe(false);
    await second.titler.observe(snapshot('s1', FIRST, exchange(1)));
    expect(second.suggest).toHaveBeenCalledTimes(1);
  });
});

describe('stored entries', () => {
  it('parse as nothing from a bad shape and skip bad rows', () => {
    for (const raw of [undefined, null, '', 'nope', '[]', '{}', '{"entries":3}']) expect(parseAutoTitles(raw).size, String(raw)).toBe(0);
    const rows = [
      { id: 'a', auto: 'named', initialTitle: 'T', lastAutoTitle: 'U', attempts: 0 },
      { id: 'a', auto: 'pending', initialTitle: 'duplicate', attempts: 0 },
      { id: '', auto: 'pending', initialTitle: 'T', attempts: 0 },
      { id: 'b', auto: 'bogus', initialTitle: 'T', attempts: 0 },
      { id: 'c', auto: 'pending', initialTitle: 5, attempts: 0 },
      { id: 'd', auto: 'pending', initialTitle: 'T', lastAutoTitle: 7, attempts: 0 },
      { id: 'e', auto: 'pending', initialTitle: 'T', attempts: -3 },
      { id: 'f', auto: 'refined', initialTitle: 'x'.repeat(401), attempts: 0 },
      'row',
      null,
    ];
    const parsed = parseAutoTitles(JSON.stringify({ entries: rows }));
    expect([...parsed.keys()]).toEqual(['a', 'e']);
    expect(parsed.get('a')).toEqual({ auto: 'named', initialTitle: 'T', lastAutoTitle: 'U', attempts: 0 });
    expect(parsed.get('e')?.attempts).toBe(0);
  });

  it('keep only the newest entries', () => {
    const many = Array.from({ length: CHAT_AUTO_TITLE_MAX_ENTRIES + 5 }, (_, index) => ({ id: `s${index}`, auto: 'pending', initialTitle: 'T', attempts: 0 }));
    const parsed = parseAutoTitles(JSON.stringify({ entries: many }));
    expect(parsed.size).toBe(CHAT_AUTO_TITLE_MAX_ENTRIES);
    expect(parsed.has('s0')).toBe(false);
    expect(parsed.has(`s${CHAT_AUTO_TITLE_MAX_ENTRIES + 4}`)).toBe(true);
    expect(parseAutoTitles(serializeAutoTitles(parsed))).toEqual(parsed);

    const { titler, storage } = setup();
    for (let index = 0; index < CHAT_AUTO_TITLE_MAX_ENTRIES + 3; index += 1) titler.register(`r${index}`, 'T');
    expect(parseAutoTitles(storage.values.get(CHAT_AUTO_TITLE_KEY)).size).toBe(CHAT_AUTO_TITLE_MAX_ENTRIES);
    expect(titler.tracks('r0')).toBe(false);
  });

  it('survive storage that throws', async () => {
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    const { titler, suggest } = setup({ storage: () => broken });
    titler.register('s1', FIRST);
    await titler.observe(snapshot('s1', FIRST, exchange(1)));
    expect(suggest).toHaveBeenCalledTimes(1);
  });
});

describe('who may be asked', () => {
  const status = (patch: Record<string, unknown> = {}, modes: { id: string; available: boolean }[] = [{ id: 'free', available: true }]): NanoAccountStatusV1 =>
    ({
      state: 'signed-in',
      capabilities: { gateway: true },
      entitlements: { features: { localAgent: true }, modes },
      ...patch,
    }) as unknown as NanoAccountStatusV1;

  it('needs a signed-in account with the gateway, the local agent and an open cheap mode, outside safe mode', () => {
    expect(autoTitleAvailable(status(), false)).toBe(true);
    expect(autoTitleAvailable(status(), true)).toBe(false);
    expect(autoTitleAvailable(undefined, false)).toBe(false);
    expect(autoTitleAvailable(status({ state: 'expired' }), false)).toBe(false);
    expect(autoTitleAvailable(status({ state: 'signed-out' }), false)).toBe(false);
    expect(autoTitleAvailable(status({ capabilities: { gateway: false } }), false)).toBe(false);
    expect(autoTitleAvailable(status({ capabilities: null }), false)).toBe(false);
    expect(autoTitleAvailable(status({ entitlements: null }), false)).toBe(false);
    expect(autoTitleAvailable(status({ entitlements: { features: { localAgent: false }, modes: [{ id: 'free', available: true }] } }), false)).toBe(false);
    expect(autoTitleAvailable(status({}, [{ id: 'smart', available: true }, { id: 'free', available: false }]), false)).toBe(false);
    expect(autoTitleAvailable(status({}, [{ id: 'auto', available: true }]), false)).toBe(true);
  });
});
