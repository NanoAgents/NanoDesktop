/** One confirmed corporate text request. No session, local project or personal diary. */
import type { NanoBusinessScopeV1 } from './nano-business-v1';

/** The work-text fields. Its `scope` follows `NANO_BUSINESS_PROTOCOL` (3: bound to the custody stamp). */
export const NANO_WORK_TEXT_PROTOCOL = 1 as const;

export interface NanoWorkTextOfferV1 {
  workspaceMemberId: number;
  payer: string;
  periodStartUtc: string;
  periodEndUtc: string;
  /** Shared across the employee's workspaces. Null does not imply a zero balance. */
  personalLimitCredits: number | null;
  personalAvailableCredits: number | null;
  personalReservedCredits: number | null;
  status: 'ready' | 'limit' | 'review' | 'expired' | 'unavailable';
  recipients: {
    gatewayOperator: string;
    gatewayRegion: string;
    providerOperator: string;
    providerRegion: string;
  };
  /** Bound by the server to the current device, employee, budget, payer and recipients. */
  version: string | null;
}

export interface NanoWorkTextRequestV1 {
  scope: NanoBusinessScopeV1;
  requestId: string;
  version: string;
  text: string;
}

/** Null only for a changed offer identified locally before POST. A failed POST rejects. */
export type NanoWorkTextAnswerV1 = string | null;
