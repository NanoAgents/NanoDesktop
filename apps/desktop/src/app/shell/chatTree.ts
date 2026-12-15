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
 * Slices the tree to the visible page. The current chat is always in view,
 * even when it sits past the page.
 */
export function chatPage(
  items: readonly ChatTreeItem[],
  limit: number,
  currentId: string | undefined,
): { visible: ChatTreeItem[]; hasMore: boolean } {
  const current = currentId === undefined
    ? -1
    : items.findIndex((item) => item.session.id === currentId || item.children.some((child) => child.id === currentId));
  const count = Math.min(items.length, Math.max(limit, current + 1));
  return { visible: items.slice(0, count), hasMore: count < items.length };
}
