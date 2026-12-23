import type { BesideOutcome } from './branchChat';

/** The shell's own breakpoint: below it the selected chat is shown alone and no panes are drawn. */
const NARROW_QUERY = '(max-width: 760px)';

/** Opens a chat in a pane beside the one showing `source` (else the active one), and says what came of it. Everything about the screen layout stays here. */
export async function openBesideChat(sessionId: string, source: string | undefined = undefined): Promise<BesideOutcome> {
  try {
    const narrow = window.matchMedia(NARROW_QUERY).matches;
    if (narrow && source === undefined) return 'in-place';
    const { workbench } = await import('../shell/panes/workbench.svelte');
    if (narrow) return workbench.activeSessionId === source ? 'in-place' : 'gone';
    const { paneOf } = await import('../shell/panes/paneLayout');
    const pane = source === undefined ? undefined : paneOf(workbench.layout, source)?.id;
    if (source !== undefined && pane === undefined) return 'gone';
    if (workbench.openBeside(sessionId, 'right', pane)) return 'opened';
    return workbench.full ? 'full' : 'in-place';
  } catch {
    return 'in-place';
  }
}
