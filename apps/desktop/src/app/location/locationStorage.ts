/**
 * WebView storage scoped by work location (ADR-084).
 *
 * Local sessions and device preferences retain their existing keys.
 * A cloud value is stored under its stable owner (account, workspace and
 * profile: the cloud location key), never under a process account
 * generation. It is shown again only after the host reported a fresh context
 * of exactly that owner (`app/cloud/cloudDrafts.ts`), and the cloud values of
 * an account are removed on explicit sign-out for that verified owner.
 */
import type { LocationKeyV1 } from '../../../../../contracts/work-location-v1';
import { LOCATION_STORAGE_PREFIX, SELECTED_LOCATION_KEY, locationStorage } from './locationKeys';

export { LOCATION_STORAGE_PREFIX, locationStorageKey } from './locationKeys';

export function readStoredJson(key: string): unknown {
  try {
    const raw = locationStorage()?.getItem(key) ?? null;
    return raw === null ? undefined : (JSON.parse(raw) as unknown);
  } catch {
    return undefined;
  }
}

export function writeStoredJson(key: string, value: unknown): void {
  try {
    locationStorage()?.setItem(key, JSON.stringify(value));
  } catch {
    // UI metadata is optional; host-owned data is unaffected.
  }
}

export function removeStored(key: string): void {
  try {
    locationStorage()?.removeItem(key);
  } catch {
    // Nothing to remove when storage is unavailable.
  }
}

export function readSelectedLocation(): LocationKeyV1 | undefined {
  const value = readStoredJson(SELECTED_LOCATION_KEY);
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export function writeSelectedLocation(location: LocationKeyV1): void {
  writeStoredJson(SELECTED_LOCATION_KEY, location);
}

/**
 * The record of the account an earlier build confirmed for one credential
 * (before ADR-084) is removed unread at start. It cannot establish identity.
 */
const CONFIRMED_ACCOUNT_KEY = `${LOCATION_STORAGE_PREFIX}:confirmed-account`;

export function forgetConfirmedAccount(): void {
  removeStored(CONFIRMED_ACCOUNT_KEY);
}
