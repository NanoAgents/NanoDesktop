import type { Mark } from '../marks/marks.svelte';
import { DEFAULT_COLOR_ORDER, DEFAULT_ICON, type ProjectColor, type ProjectIcon } from '../marks/projectIcons';

/** What the settings dialog has chosen; undefined means nothing is chosen yet. */
export interface ProjectLook {
  readonly color: ProjectColor | undefined;
  readonly icon: ProjectIcon | undefined;
}

/** The dialog opens on an icon mark's own choice. An emoji, a shape or no mark leaves both unchosen. */
export function startingLook(current: Mark | undefined): ProjectLook {
  return current?.kind === 'icon' ? { color: current.color, icon: current.icon } : { color: undefined, icon: undefined };
}

/** Choosing one half fills the other, so what is checked is what is saved. */
export function withColor(look: ProjectLook, color: ProjectColor): ProjectLook {
  return { color, icon: look.icon ?? DEFAULT_ICON };
}

export function withIcon(look: ProjectLook, icon: ProjectIcon): ProjectLook {
  return { color: look.color ?? DEFAULT_COLOR_ORDER[0] ?? 'blue', icon };
}

/** The mark to save: none while nothing is chosen or the choice is the mark the project already has. */
export function chosenMark(current: Mark | undefined, look: ProjectLook): Mark | undefined {
  if (look.color === undefined || look.icon === undefined) return undefined;
  if (current?.kind === 'icon' && current.color === look.color && current.icon === look.icon) return undefined;
  return { kind: 'icon', icon: look.icon, color: look.color };
}

/** The name goes to the host first; the mark is written only once that has succeeded, so a refused rename leaves the look as it was. */
export async function saveProjectSettings(change: {
  rename: (() => Promise<void>) | undefined;
  mark: Mark | undefined;
  writeMark: (mark: Mark) => void;
}): Promise<void> {
  if (change.rename) await change.rename();
  if (change.mark) change.writeMark(change.mark);
}
