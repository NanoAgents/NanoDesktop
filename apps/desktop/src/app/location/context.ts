import { getContext, setContext } from 'svelte';
import type { WorkLocationStore } from './locationStore.svelte';

/**
 * The shell's work location. Its store is its own chunk: the shell loads it
 * after first paint, once an account status can concern a cloud location.
 * Until then, and whenever `current` is undefined, the shell shows this
 * computer only and reads nothing of a cloud.
 */
export interface LocationHandle {
  readonly current: WorkLocationStore | undefined;
}

const KEY = Symbol('piui.work-location');

export function provideLocation(handle: LocationHandle): LocationHandle {
  return setContext(KEY, handle);
}

export function useLocation(): LocationHandle {
  const handle = getContext<LocationHandle | undefined>(KEY);
  if (handle === undefined) throw new Error('Work location is not provided.');
  return handle;
}

/** The context key, for component tests that render with a location of their own. */
export const LOCATION_CONTEXT: symbol = KEY;
