import type { NanoCloudErrorCodeV2 } from '../../../../contracts/nano-cloud-v2';
import { decodeNanoCloudError, type NanoCloudErrorCodeV1 } from './nanoCloudWire';

/**
 * The error codes of the Nano cloud conversations family and their English
 * copy (ADR-084), shared by every client of it. Pure: no transport and no
 * host singleton, so the browser shell bundles it with the presentation it
 * shares with Desktop. The codes include `read-pending` of the v2 stream
 * reads (`nanoCloudStreamClient.ts`); no v1 command answers it.
 */
export type NanoCloudClientErrorCode = NanoCloudErrorCodeV1 | NanoCloudErrorCodeV2 | 'invalid-answer' | 'unknown';

/** English source strings of the locale catalog; host text is never shown. */
export const NANO_CLOUD_ERROR_COPY: Readonly<Record<NanoCloudClientErrorCode, string>> = {
  invalid: 'Nano Cloud did not accept this request.',
  'safe-mode': 'Nano Cloud is off in safe mode.',
  'stale-fence': 'Your Nano account or workspace changed. The list was refreshed.',
  'sign-in-required': 'Sign in to your Nano account to continue.',
  'device-revoked': 'This device was signed out of your Nano account. Sign in again.',
  'client-too-old': 'This version of Nano Desktop is too old for the Nano server. Update the app to continue.',
  'scope-missing': 'Sign in again to let Nano Desktop use your cloud conversations.',
  'feature-unavailable': 'This feature is not available on your plan.',
  'mode-locked': 'This Nano mode is not available to you.',
  'workspace-not-found': 'That workspace is no longer available.',
  'profile-unavailable': 'Your profile in this workspace is not active.',
  'not-found': 'This conversation is no longer available.',
  'turn-not-found': 'Nano Cloud no longer knows this reply.',
  'turn-not-running': 'This reply has already finished.',
  'approval-not-pending': 'This request was already answered.',
  'credits-exhausted': 'You are out of Nano credits.',
  'rate-limited': 'Nano is receiving too many requests. Try again in a moment.',
  offline: 'Could not reach Nano. Check your connection and try again.',
  'upstream-unavailable': 'Nano Cloud is unavailable right now. Try again later.',
  'unsupported-server': 'This Nano server does not support cloud conversations in Nano Desktop yet.',
  'read-pending': 'Nano Desktop is already reading this reply.',
  'invalid-answer': 'Nano Desktop could not read the answer of Nano Cloud.',
  unknown: 'The Nano Cloud action could not be completed.',
};

export class NanoCloudOperationError extends Error {
  constructor(readonly code: NanoCloudClientErrorCode) {
    super(NANO_CLOUD_ERROR_COPY[code]);
    this.name = 'NanoCloudOperationError';
  }
}

/** A rejected invoke as a typed error: a host `{ code }` the contract names, else `unknown`. */
export function nanoCloudError(cause: unknown): NanoCloudOperationError {
  if (cause instanceof NanoCloudOperationError) return cause;
  let value: unknown = cause;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      value = undefined;
    }
  }
  return new NanoCloudOperationError(decodeNanoCloudError(value)?.code ?? 'unknown');
}
