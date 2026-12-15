import { describe, expect, it } from 'vitest';
import type { WorkspaceSession } from '../../../../../contracts/workspace-v15';
import { CHATS_PER_PAGE, chatPage, chatTree } from './chatTree';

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

  it('keeps the current chat in view, including a nested one', () => {
    const lead = { session: chat('lead'), children: [chat('sidekick')] };
    const nested = chatPage([...items.slice(0, 6), lead, ...items.slice(6)], CHATS_PER_PAGE, 'sidekick');
    expect(nested.visible).toHaveLength(7);
    expect(nested.visible[6]).toBe(lead);
    expect(nested.hasMore).toBe(true);
  });
});
