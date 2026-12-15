import { describe, expect, it } from 'vitest';
import type { WorkspaceSession } from '../../../../../contracts/workspace-v15';
import { CHATS_PER_PAGE, chatPage, chatTree, projectChats } from './chatTree';

const chat = (id: string): WorkspaceSession => ({ id, workspaceId: 'w', harness: 'codex', title: id, status: 'idle', updatedAt: '2026-10-22T00:00:00Z' });

describe('chatTree', () => {
  it('nests sidekicks under their listed lead in list order', () => {
    const parents: Record<string, string> = { s1: 'lead', s2: 'lead' };
    const tree = chatTree([chat('s1'), chat('a'), chat('lead'), chat('s2')], (id) => parents[id]);
    expect(tree.map((item) => [item.session.id, item.children.map((child) => child.id)])).toEqual([
      ['a', []],
      ['lead', ['s1', 's2']],
    ]);
  });

  it('keeps a chat on top when its parent is not listed or is itself nested', () => {
    const parents: Record<string, string> = { orphan: 'gone', b: 'a', c: 'b' };
    const tree = chatTree([chat('orphan'), chat('a'), chat('b'), chat('c')], (id) => parents[id]);
    expect(tree.map((item) => [item.session.id, item.children.map((child) => child.id)])).toEqual([
      ['orphan', []],
      ['a', ['b']],
      ['c', []],
    ]);
  });
});

describe('projectChats', () => {
  const item = (id: string, children: string[] = []) => ({ session: chat(id), children: children.map(chat) });

  it('splits active and archived roots while keeping nested chats grouped with their root', () => {
    const items = [item('lead', ['sidekick']), item('other'), item('old', ['old-sidekick'])];
    const result = projectChats(items, [], (id) => id === 'old');
    expect(result.active.map((entry) => [entry.session.id, entry.children.map((child) => child.id)])).toEqual([
      ['lead', ['sidekick']],
      ['other', []],
    ]);
    expect(result.archived.map((entry) => [entry.session.id, entry.children.map((child) => child.id)])).toEqual([
      ['old', ['old-sidekick']],
    ]);
    expect(result.pinnedCount).toBe(0);
  });

  it('puts pinned roots first in stable pinned order, followed by the remaining order', () => {
    const items = [item('a'), item('b'), item('c'), item('d')];
    const result = projectChats(items, ['d', 'b'], () => false);
    expect(result.active.map((entry) => entry.session.id)).toEqual(['d', 'b', 'a', 'c']);
    expect(result.pinnedCount).toBe(2);
    expect(result.archived).toEqual([]);
  });

  it('ignores unknown and archived pinned ids when counting pins', () => {
    const items = [item('a'), item('b'), item('c')];
    const result = projectChats(items, ['missing', 'c', 'a', 'c'], (id) => id === 'c');
    expect(result.active.map((entry) => entry.session.id)).toEqual(['a', 'b']);
    expect(result.archived.map((entry) => entry.session.id)).toEqual(['c']);
    expect(result.pinnedCount).toBe(1);
  });
});

describe('chatPage', () => {
  const items = Array.from({ length: 12 }, (_, index) => chatTree([chat(`s${index}`)], () => undefined)[0]!);

  it('shows the first page and has more while chats remain', () => {
    const page = chatPage(items, CHATS_PER_PAGE, undefined);
    expect(page.visible.map((item) => item.session.id)).toEqual(['s0', 's1', 's2', 's3', 's4']);
    expect(page.hasMore).toBe(true);
  });

  it('hides "Show more" once every chat fits', () => {
    const page = chatPage(items.slice(0, 5), CHATS_PER_PAGE, undefined);
    expect(page.visible).toHaveLength(5);
    expect(page.hasMore).toBe(false);
  });

  it('keeps the current chat in view, including a nested one, without expanding the page', () => {
    const lead = { session: chat('lead'), children: [chat('sidekick')] };
    const nested = chatPage([...items.slice(0, 6), lead, ...items.slice(6)], CHATS_PER_PAGE, 'sidekick');
    expect(nested.visible).toHaveLength(CHATS_PER_PAGE);
    expect(nested.visible.at(-1)).toBe(lead);
    expect(nested.hasMore).toBe(true);
  });

  it('replaces the last unpinned slot with a far-down selected chat and keeps all pins visible', () => {
    const page = chatPage(items, CHATS_PER_PAGE, 's10', 2);
    expect(page.visible.map((item) => item.session.id)).toEqual(['s0', 's1', 's2', 's3', 's10']);
    expect(page.hasMore).toBe(true);
  });

  it('does not offer an empty page when the current chat is the only unpinned one', () => {
    expect(chatPage(items.slice(0, 6), 5, items[5]!.session.id, 5).hasMore).toBe(false);
  });

  it('appends the selected chat when every visible slot is pinned', () => {
    const page = chatPage(items, CHATS_PER_PAGE, 's10', CHATS_PER_PAGE);
    expect(page.visible.map((item) => item.session.id)).toEqual(['s0', 's1', 's2', 's3', 's4', 's10']);
    expect(page.hasMore).toBe(true);
  });

  it('keeps all pinned chats visible even when the limit is smaller than the pin count', () => {
    const page = chatPage(items, 2, undefined, 4);
    expect(page.visible.map((item) => item.session.id)).toEqual(['s0', 's1', 's2', 's3']);
    expect(page.hasMore).toBe(true);
  });
});
