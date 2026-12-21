import { storableKey, type Mark, type Marks } from './marks.svelte';
import { DEFAULT_ICON, nextProjectColor, type ProjectColor } from './projectIcons';

/**
 * Gives each project without a mark its own color, once, in registry order: the color the fewest
 * projects use. A mark of a newer build counts as a mark. Personal chats are not passed in.
 * Loaded after the first screen (first-screen budget).
 */
export function ensureProjectDefaults(marks: Marks, projectIds: readonly string[]): void {
  const used: ProjectColor[] = [];
  for (const id of new Set(projectIds)) {
    const mark = marks.project(id);
    if (mark?.kind === 'icon') used.push(mark.color);
  }
  const added: Record<string, Mark> = {};
  let room = marks.projectRoom();
  for (const id of projectIds) {
    if (room <= 0) break;
    if (!storableKey(id) || marks.storesProject(id) || Object.hasOwn(added, id)) continue;
    const color = nextProjectColor(used);
    used.push(color);
    added[id] = { kind: 'icon', icon: DEFAULT_ICON, color };
    room -= 1;
  }
  marks.addProjects(added);
}
