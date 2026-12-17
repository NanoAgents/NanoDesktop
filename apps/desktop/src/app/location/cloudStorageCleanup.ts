/** Clears one verified cloud account after its pending writes were cancelled. */
import { LOCAL_LOCATION_KEY_V1 } from '../../../../../contracts/work-location-v1';
import { forgetTemporaryQueueMemory } from '../cloud-rich/temporaryQueueMemory';
import { LOCATION_STORAGE_PREFIX, SELECTED_LOCATION_KEY, locationStorage } from './locationKeys';

/** The account of a cloud location key (`["cloud", accountId, workspaceId, profileId]`), else undefined. */
export function cloudAccountOf(location: string): string | undefined {
  try {
    const parsed = JSON.parse(location) as unknown;
    return Array.isArray(parsed) && parsed[0] === 'cloud' && typeof parsed[1] === 'string' && parsed[1] !== '' ? parsed[1] : undefined;
  } catch {
    return undefined;
  }
}

/** The location key part of a scoped storage key, if it is one. */
function locationOfStorageKey(key: string): string | undefined {
  if (!key.startsWith(`${LOCATION_STORAGE_PREFIX}:`)) return undefined;
  const rest = key.slice(LOCATION_STORAGE_PREFIX.length + 1);
  const separator = rest.indexOf(':');
  return separator > 0 ? rest.slice(separator + 1) : undefined;
}

/**
 * Explicit sign-out of an owner identified by the host context. Every
 * stored cloud value (drafts, routes, views, the temporary queue) of
 * that account's cloud locations, in every workspace and profile, and a
 * remembered selection of one of them, are removed. A temporary queue this
 * run keeps in memory instead (its storage failed) is that account's as well
 * and goes first, also when storage cannot be reached. Local values and the
 * values of other accounts stay; those are shown only to their own owner.
 */
export function forgetCloudStorage(accountId: string): void {
  forgetTemporaryQueueMemory((location) => cloudAccountOf(location) === accountId);
  const target = locationStorage();
  if (target === undefined) return;
  try {
    const keys: string[] = [];
    for (let index = 0; index < target.length; index += 1) {
      const key = target.key(index);
      const location = key === null ? undefined : locationOfStorageKey(key);
      if (key !== null && location !== undefined && cloudAccountOf(location) === accountId) keys.push(key);
    }
    for (const key of keys) target.removeItem(key);
    // The remembered selection, read as `readSelectedLocation` reads it: a
    // value that cannot be read is no selection, and nothing follows it here.
    const stored = target.getItem(SELECTED_LOCATION_KEY);
    const selected: unknown = stored === null ? undefined : JSON.parse(stored);
    if (typeof selected === 'string' && selected !== LOCAL_LOCATION_KEY_V1 && cloudAccountOf(selected) === accountId) target.removeItem(SELECTED_LOCATION_KEY);
  } catch {
    // Storage is optional; the in-memory state was already dropped.
  }
}
