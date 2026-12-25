import type { Route } from '../workspaceStore.svelte';

/** Rail entries in display and tab order. */
export const RAIL_ITEMS = ['home', 'search', 'inbox', 'pipelines'] as const;
export type RailItem = (typeof RAIL_ITEMS)[number];

/**
 * The rail entry that owns a route. The editor, runs, automations and the library
 * are tabs of Pipelines. Search is an action.
 */
export function railCurrent(route: Route): RailItem | undefined {
  if (route.name === 'home') return 'home';
  if (route.name === 'inbox') return 'inbox';
  return route.name === 'pipelines' ? 'pipelines' : undefined;
}
