import type { RequestFenceV1 } from '../../../../contracts/work-location-v1';
import { accepts, sameRequestFence } from '../shared/location/workLocation';
import {
  NANO_CLOUD_GRAPHS_EFFECT_ERRORS_V1,
  decodeNanoCloudGraphsError,
  type NanoCloudGraphCommandInput,
  type NanoCloudGraphStartInput,
  type NanoCloudGraphsAnswersV1,
  type NanoCloudGraphsErrorCodeV1,
} from './nanoCloudGraphsWire';

export type * from './nanoCloudGraphsWire';

/**
 * The typed port of the Nano cloud graphs family (contracts/nano-cloud-graphs-v1.ts):
 * what the Desktop cloud pipelines owner (`app/cloud`) calls, and the
 * family's typed errors.
 *
 * - Desktop binds it to its named host commands (`createNanoCloudGraphsClient`
 *   in `nanoCloudGraphsClient.ts`) and wraps it per custody with
 *   {@link fencedNanoCloudGraphsPort}. The owner and views import only this
 *   module.
 * - Pure: no Tauri, transport, Svelte, timers or storage.
 *
 * What every implementation keeps, because the owner relies on it:
 * - One call is one request; nothing is retried, ever. An effect (save,
 *   start, command) is sent at most once per call.
 * - Each answer repeats the fence it was answered for (`fence`) and answers
 *   THIS request: the draft, run, step and task revision it names are the
 *   requested ones. Anything else rejects with `invalid-answer`.
 * - Failures reject with {@link NanoCloudGraphsOperationError}. Only
 *   {@link refusedForCertain} errors prove that an effect changed nothing;
 *   every other failure leaves its outcome unknown, exactly like
 *   `unconfirmed`.
 */
export type NanoCloudGraphsClientErrorCode = NanoCloudGraphsErrorCodeV1 | 'invalid-answer' | 'dropped' | 'unknown';

/** English source strings of the locale catalog; host or server text is never shown. */
export const NANO_CLOUD_GRAPHS_ERROR_COPY: Readonly<Record<NanoCloudGraphsClientErrorCode, string>> = {
  invalid: 'Nano Cloud did not accept this request.',
  'safe-mode': 'Nano Cloud is off in safe mode.',
  'stale-fence': 'Your Nano account or workspace changed. Open the cloud pipelines again to continue.',
  'sign-in-required': 'Sign in to your Nano account to continue.',
  'device-revoked': 'This device was signed out of your Nano account. Sign in again.',
  'client-too-old': 'This version of Nano Desktop is too old for the Nano server. Update the app to continue.',
  'scope-missing': 'Sign in again to let Nano Desktop use your cloud pipelines.',
  'feature-unavailable': 'Cloud pipelines are not available here.',
  'mode-locked': 'This Nano mode is not available to you.',
  'workspace-not-found': 'That workspace is no longer available.',
  'profile-unavailable': 'Your profile in this workspace is not active.',
  'credits-exhausted': 'You are out of Nano credits.',
  'rate-limited': 'Nano is receiving too many requests. Try again in a moment.',
  offline: 'Could not reach Nano. Check your connection and try again.',
  'upstream-unavailable': 'Nano Cloud is unavailable right now. Try again later.',
  'unsupported-server': 'This Nano server does not support cloud pipelines in Nano Desktop yet.',
  'invalid-answer': 'Nano Desktop could not read the answer of Nano Cloud.',
  dropped: 'This answer belongs to an account or workspace that is no longer open.',
  unknown: 'The Nano Cloud action could not be completed.',
};

export class NanoCloudGraphsOperationError extends Error {
  constructor(readonly code: NanoCloudGraphsClientErrorCode) {
    super(NANO_CLOUD_GRAPHS_ERROR_COPY[code]);
    this.name = 'NanoCloudGraphsOperationError';
  }
}

/**
 * A rejected call as a typed error: a `{ code }` this family names (also as
 * its JSON text, as Tauri may deliver it), else `unknown`. Messages, stacks
 * and host or server text are never kept.
 */
export function nanoCloudGraphsError(cause: unknown): NanoCloudGraphsOperationError {
  if (cause instanceof NanoCloudGraphsOperationError) return cause;
  let value: unknown = cause;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      value = undefined;
    }
  }
  return new NanoCloudGraphsOperationError(decodeNanoCloudGraphsError(value)?.code ?? 'unknown');
}

/**
 * Whether a failed effect certainly applied nothing: its code is `refused`
 * in `NANO_CLOUD_GRAPHS_EFFECT_ERRORS_V1`, or the request was refused before
 * it was sent (local `invalid`, a remote bundle, a fence that was no longer
 * current). `offline`, `upstream-unavailable`, `invalid-answer`, `dropped`,
 * `unknown` and anything that is not this family's error leave the outcome
 * unknown.
 */
export function refusedForCertain(error: unknown): error is NanoCloudGraphsOperationError {
  if (!(error instanceof NanoCloudGraphsOperationError)) return false;
  const { code } = error;
  return code !== 'invalid-answer' && code !== 'dropped' && code !== 'unknown' && NANO_CLOUD_GRAPHS_EFFECT_ERRORS_V1[code] === 'refused';
}

type Answers = NanoCloudGraphsAnswersV1;

export interface NanoCloudGraphsPort {
  capabilities(fence: RequestFenceV1): Promise<Answers['capabilities']>;
  list(fence: RequestFenceV1): Promise<Answers['list']>;
  read(fence: RequestFenceV1, draftId: string): Promise<Answers['read']>;
  /** Once; `unconfirmed` keeps the request for an explicit identical retry. */
  save(fence: RequestFenceV1, draftId: string, expectedRevision: number | null, document: string): Promise<Answers['save']>;
  preflight(fence: RequestFenceV1, draftId: string, draftRevision: number): Promise<Answers['preflight']>;
  runs(fence: RequestFenceV1, draftId: string): Promise<Answers['runs']>;
  run(fence: RequestFenceV1, runId: string): Promise<Answers['run']>;
  start(fence: RequestFenceV1, start: NanoCloudGraphStartInput): Promise<Answers['start']>;
  /** Only `cancel`. */
  command(fence: RequestFenceV1, command: NanoCloudGraphCommandInput): Promise<Answers['command']>;
  /** `taskRevision` >= 1: a task at revision 0 has no result yet. */
  result(fence: RequestFenceV1, runId: string, stepId: string, taskRevision: number): Promise<Answers['result']>;
}

/**
 * The port of one custody (one account generation, location and owner
 * generation): the only way the app should call the family.
 *
 * - Before a call: when `current()` is not exactly `fence` (signed out,
 *   another account, workspace or profile, revoked device, closed owner), it
 *   rejects with `stale-fence` and sends nothing. That refusal is certain.
 * - After a call: the answer, or the failure, is delivered only while
 *   `accepts(current(), fence, answer.fence)` holds. Otherwise it rejects with
 *   `dropped` and nothing of it reaches the caller: a late answer of an
 *   earlier custody never changes the current screen. `dropped` is not
 *   certain: the effect may have been applied under the old custody, and its
 *   owner must read it again there.
 */
export function fencedNanoCloudGraphsPort(port: NanoCloudGraphsPort, current: () => RequestFenceV1 | undefined): NanoCloudGraphsPort {
  async function issued<T extends { readonly fence: unknown }>(fence: RequestFenceV1, call: () => Promise<T>): Promise<T> {
    const before = current();
    if (before === undefined || !sameRequestFence(before, fence)) throw new NanoCloudGraphsOperationError('stale-fence');
    let answer: T;
    try {
      answer = await call();
    } catch (error) {
      const now = current();
      if (now === undefined || !sameRequestFence(now, fence)) throw new NanoCloudGraphsOperationError('dropped');
      throw nanoCloudGraphsError(error);
    }
    if (!accepts(current(), fence, answer.fence)) throw new NanoCloudGraphsOperationError('dropped');
    return answer;
  }
  return Object.freeze({
    capabilities: (fence) => issued(fence, () => port.capabilities(fence)),
    list: (fence) => issued(fence, () => port.list(fence)),
    read: (fence, draftId) => issued(fence, () => port.read(fence, draftId)),
    save: (fence, draftId, expectedRevision, document) => issued(fence, () => port.save(fence, draftId, expectedRevision, document)),
    preflight: (fence, draftId, draftRevision) => issued(fence, () => port.preflight(fence, draftId, draftRevision)),
    runs: (fence, draftId) => issued(fence, () => port.runs(fence, draftId)),
    run: (fence, runId) => issued(fence, () => port.run(fence, runId)),
    start: (fence, start) => issued(fence, () => port.start(fence, start)),
    command: (fence, command) => issued(fence, () => port.command(fence, command)),
    result: (fence, runId, stepId, taskRevision) => issued(fence, () => port.result(fence, runId, stepId, taskRevision)),
  } satisfies NanoCloudGraphsPort);
}
