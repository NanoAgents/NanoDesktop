import type { WorkspaceSession } from '../../../../../contracts/workspace-v15';

/** A sidebar chat with the chats nested under it (a Fusion lead's sidekicks). */
export interface ChatTreeItem {
  session: WorkspaceSession;
  children: WorkspaceSession[];
}

/** How many top-level chats a project shows before "Show more". */
export const CHATS_PER_PAGE = 5;

/**
 * Nests every chat whose parent (`parentOf`) is in the same list under that
 * parent, keeping list order; a chat whose parent is not listed stays on top.
 */
export function chatTree(sessions: readonly WorkspaceSession[], parentOf: (sessionId: string) => string | undefined): ChatTreeItem[] {
  const listed = new Set(sessions.map((session) => session.id));
  const children = new Map<string, WorkspaceSession[]>();
  const top: WorkspaceSession[] = [];
  for (const session of sessions) {
    const parent = parentOf(session.id);
    if (parent !== undefined && parent !== session.id && listed.has(parent) && parentOf(parent) === undefined) {
      const list = children.get(parent) ?? [];
      list.push(session);
      children.set(parent, list);
    } else {
      top.push(session);
    }
  }
  return top.map((session) => ({ session, children: children.get(session.id) ?? [] }));
}

/**
 * Splits top-level chat groups into active and archived projects. A nested
 * chat stays with its root, and archived roots leave the active list. Pinned
 * active roots come first in the stable order of `pinnedIds`, followed by the
 * remaining roots in their existing order. `pinnedCount` is the number of
 * leading pinned groups in `active` (used by `chatPage`).
 */
export function projectChats(
  items: readonly ChatTreeItem[],
  pinnedIds: readonly string[],
  isArchived: (id: string) => boolean,
): { active: ChatTreeItem[]; archived: ChatTreeItem[]; pinnedCount: number } {
  const active: ChatTreeItem[] = [];
  const archived: ChatTreeItem[] = [];
  for (const item of items) {
    if (isArchived(item.session.id)) archived.push(item);
    else active.push(item);
  }
  const pinnedPosition = new Map<string, number>();
  for (let index = 0; index < pinnedIds.length; index += 1) {
    const id = pinnedIds[index];
    if (id !== undefined && !pinnedPosition.has(id)) pinnedPosition.set(id, index);
  }
  const pinned: ChatTreeItem[] = [];
  const others: ChatTreeItem[] = [];
  for (const item of active) {
    if (pinnedPosition.has(item.session.id)) pinned.push(item);
    else others.push(item);
  }
  pinned.sort((left, right) => (pinnedPosition.get(left.session.id) ?? 0) - (pinnedPosition.get(right.session.id) ?? 0));
  return { active: [...pinned, ...others], archived, pinnedCount: pinned.length };
}

/**
 * Slices the tree to the visible page. Pinned groups (the first `pinnedCount`
 * items) stay visible, and a current chat past the page replaces the last
 * unpinned slot instead of expanding the whole list. When every visible slot
 * is pinned, the current group is appended after them.
 */
export function chatPage(
  items: readonly ChatTreeItem[],
  limit: number,
  currentId: string | undefined,
  pinnedCountRaw = 0,
): { visible: ChatTreeItem[]; hasMore: boolean } {
  const pinnedCount = Math.max(0, Math.min(items.length, Math.floor(pinnedCountRaw)));
  const baseCount = Math.min(items.length, Math.max(0, Math.floor(limit), pinnedCount));
  const current = currentId === undefined
    ? -1
    : items.findIndex((item) => item.session.id === currentId || item.children.some((child) => child.id === currentId));
  if (current < baseCount) {
    return { visible: items.slice(0, baseCount), hasMore: baseCount < items.length };
  }
  const visible = items.slice(0, baseCount > pinnedCount ? baseCount - 1 : baseCount);
  visible.push(items[current]!);
  return { visible, hasMore: items.length > visible.length };
}
