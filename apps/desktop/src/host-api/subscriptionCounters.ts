import { hostInvoke, hostRemote } from './transport';
import { nanoAccountError } from './nanoAccountClient';
import type { NanoWorkTextAnswerV1, NanoWorkTextOfferV1, NanoWorkTextRequestV1 } from '../../../../contracts/nano-work-text-v1';
import type {
  NanoBusinessScopeV1, NanoCodexWindowV1, NanoConsentV1, NanoCounterV1, NanoCounterViewV1,
  NanoPracticeOfferV1, NanoPracticeRequestV1, NanoPublishCounterV1, NanoShareCodexWindowV1,
} from '../../../../contracts/nano-business-v1';

export type * from '../../../../contracts/nano-business-v1';
export type * from '../../../../contracts/nano-work-text-v1';

async function local<T>(command: string, request: object): Promise<T> {
  if (hostRemote) throw nanoAccountError({ code: 'feature-unavailable' });
  try {
    return await hostInvoke<T>(command, { request });
  } catch (error) {
    throw nanoAccountError(error);
  }
}

export const subscriptionCounters = {
  list: (scope: NanoBusinessScopeV1) => local<NanoCounterViewV1[]>('nano_business_counters_v1', scope),
  consent: (request: NanoConsentV1) => local<NanoCounterV1>('nano_business_consent_v1', request),
  publish: (request: NanoPublishCounterV1) => local<NanoCounterV1>('nano_business_snapshot_v1', request),
  /** One manual read from an open Codex chat. Never repeated automatically. */
  readCodexWindow: (scope: NanoBusinessScopeV1) => local<NanoCodexWindowV1>('nano_business_codex_window_v1', scope),
  shareCodexWindow: (request: NanoShareCodexWindowV1) =>
    local<NanoCounterV1>('nano_business_codex_window_share_v1', request),
  practice: (scope: NanoBusinessScopeV1) => local<NanoPracticeOfferV1>('nano_business_practice_v1', scope),
  answer: (request: NanoPracticeRequestV1) => local<string>('nano_business_answer_v1', request),
};

export const workText = {
  offer: (scope: NanoBusinessScopeV1) => local<NanoWorkTextOfferV1>('nano_work_text_offer_v1', scope),
  answer: (request: NanoWorkTextRequestV1) => local<NanoWorkTextAnswerV1>('nano_work_text_answer_v1', request),
};
