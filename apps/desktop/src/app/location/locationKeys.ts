/** Location keys for cloud UI data. This computer keeps its existing local keys. */
import type { LocationKeyV1 } from '../../../../../contracts/work-location-v1';

export const LOCATION_STORAGE_PREFIX = 'piui.location.v1';
/** The location the shell showed last (a location key). */
export const SELECTED_LOCATION_KEY = `${LOCATION_STORAGE_PREFIX}:selected`;

/** The storage key of one named value of one location. */
export function locationStorageKey(location: LocationKeyV1, name: string): string {
  return `${LOCATION_STORAGE_PREFIX}:${name}:${location}`;
}

export function locationStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
