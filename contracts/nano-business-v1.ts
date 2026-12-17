/** Desktop account extension v1. Local and human-initiated only. */
export const NANO_BUSINESS_PROTOCOL = 1 as const;

export interface NanoBusinessScopeV1 {
  workspaceId: string;
  deviceId: string;
}
export type NanoCounterSourceV1 = 'codex' | 'claude' | 'pi' | 'prime' | 'acp';

export interface NanoCounterSnapshotV1 {
  observedAtUtc: string;
  status: 'available' | 'unavailable';
  unit: 'tokens' | 'credits' | 'requests' | 'percent';
  used: number | null;
  remaining: number | null;
  expiresAtUtc: string | null;
}

export interface NanoCounterV1 {
  source: NanoCounterSourceV1;
  enabled: boolean;
  available: boolean;
  version: string;
  sinceUtc: string | null;
  serverUtc: string;
  snapshot: NanoCounterSnapshotV1 | null;
}

export interface NanoCounterViewV1 {
  state: NanoCounterV1;
  counting: boolean;
  /** Since opt-in on this device, from retained native receipts only. Null is unknown. */
  previewTokens: number | null;
}

export interface NanoConsentV1 {
  scope: NanoBusinessScopeV1;
  source: NanoCounterSourceV1;
  version: string;
  enabled: boolean;
}

export interface NanoPublishCounterV1 {
  scope: NanoBusinessScopeV1;
  source: NanoCounterSourceV1;
  version: string;
  /** Host re-reads the local aggregate. An intervening change requires a new preview. */
  previewTokens: number | null;
}

export interface NanoPracticeOfferV1 {
  version: string;
  payer: string;
  processors: string;
  workspaceMemberId: number;
  periodStartUtc: string;
  periodEndUtc: string;
  funding: 'pool' | 'fixed' | 'share';
  confirmedCredits: number;
  reservedCredits: number;
}

export interface NanoPracticeMessageV1 {
  role: 'user' | 'assistant';
  content: string;
}

export interface NanoPracticeRequestV1 {
  scope: NanoBusinessScopeV1;
  version: string;
  /** Single operation id. Never reuse an id for a different draft. */
  requestId: string;
  messages: NanoPracticeMessageV1[];
}
