import { hostInvoke, hostRemote } from './transport';
import { nanoAccountError } from './nanoAccountClient';
import { isCustodyStamp } from '../shared/location/workLocation';
import type { NanoAccountStatusV1 } from '../../../../contracts/nano-account-v1';
import type { NanoWorkTextAnswerV1, NanoWorkTextOfferV1, NanoWorkTextRequestV1 } from '../../../../contracts/nano-work-text-v1';
import {
  NANO_BUSINESS_PROTOCOL,
  type NanoBusinessScopeV1, type NanoCodexWindowV1, type NanoConsentV1, type NanoCounterV1, type NanoCounterViewV1,
  type NanoPracticeOfferV1, type NanoPracticeRequestV1, type NanoPublishCounterV1, type NanoShareCodexWindowV1,
} from '../../../../contracts/nano-business-v1';

export type * from '../../../../contracts/nano-business-v1';
export type * from '../../../../contracts/nano-work-text-v1';

/**
 * Captures a bound business scope atomically from one `NanoAccountStatusV1`
 * snapshot. Returns `undefined` outside local `signed-in` custody, when the
 * host did not issue a valid custody stamp, or when the host names another
 * business protocol than this client's (an older host names none); callers
 * never substitute a newer status when executing an already-captured action.
 */
export function businessScopeOf(status: NanoAccountStatusV1 | undefined): NanoBusinessScopeV1 | undefined {
  if (
    hostRemote
    || status === undefined
    || status.state !== 'signed-in'
    || status.selectedWorkspaceId === null
    || status.device === null
    || status.businessProtocol !== NANO_BUSINESS_PROTOCOL
    || !isCustodyStamp(status.businessCustodyStamp)
  ) {
    return undefined;
  }
  return Object.freeze({
    workspaceId: status.selectedWorkspaceId,
    deviceId: status.device.id,
    custodyStamp: status.businessCustodyStamp,
  });
}

function validBusinessScope(scope: unknown): scope is NanoBusinessScopeV1 {
  if (typeof scope !== 'object' || scope === null || Array.isArray(scope)) return false;
  const { workspaceId, deviceId, custodyStamp } = scope as Record<string, unknown>;
  return typeof workspaceId === 'string' && workspaceId.length > 0
    && typeof deviceId === 'string' && deviceId.length > 0
    && isCustodyStamp(custodyStamp);
}

async function local<T>(command: string, request: object, scope: NanoBusinessScopeV1): Promise<T> {
  if (hostRemote) throw nanoAccountError({ code: 'feature-unavailable' });
  // Fail closed before IPC if the caller did not capture a valid custody stamp
  // from its own account status snapshot. Never refresh a stale scope here.
  if (!validBusinessScope(scope)) throw nanoAccountError({ code: 'sign-in-required' });
  try {
    return await hostInvoke<T>(command, { request });
  } catch (error) {
    throw nanoAccountError(error);
  }
}

export const subscriptionCounters = {
  list: (scope: NanoBusinessScopeV1) => local<NanoCounterViewV1[]>('nano_business_counters_v1', scope, scope),
  consent: (request: NanoConsentV1) => local<NanoCounterV1>('nano_business_consent_v1', request, request.scope),
  publish: (request: NanoPublishCounterV1) => local<NanoCounterV1>('nano_business_snapshot_v1', request, request.scope),
  /** One manual read from an open Codex chat. Never repeated automatically. */
  readCodexWindow: (scope: NanoBusinessScopeV1) => local<NanoCodexWindowV1>('nano_business_codex_window_v1', scope, scope),
  shareCodexWindow: (request: NanoShareCodexWindowV1) =>
    local<NanoCounterV1>('nano_business_codex_window_share_v1', request, request.scope),
  practice: (scope: NanoBusinessScopeV1) => local<NanoPracticeOfferV1>('nano_business_practice_v1', scope, scope),
  answer: (request: NanoPracticeRequestV1) => local<string>('nano_business_answer_v1', request, request.scope),
};

export const workText = {
  offer: (scope: NanoBusinessScopeV1) => local<NanoWorkTextOfferV1>('nano_work_text_offer_v1', scope, scope),
  answer: (request: NanoWorkTextRequestV1) => local<NanoWorkTextAnswerV1>('nano_work_text_answer_v1', request, request.scope),
};
