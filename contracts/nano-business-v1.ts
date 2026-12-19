/** Desktop account extension. Local and human-initiated only.
 * 2: adds the `codex-window` source and its manual read and share commands.
 * Every v1 command, field and value is unchanged.
 * 3: every `NanoBusinessScopeV1` (also of nano-work-text-v1.ts) carries the
 * `custodyStamp` of the same `NanoAccountStatusV1`, which names this protocol
 * in `businessProtocol`. Command names and other fields are unchanged. The
 * host refuses a scope without its current stamp with `sign-in-required`
 * before any local effect, token or request; the WebView sends none unless
 * `businessProtocol` equals this value. */
export const NANO_BUSINESS_PROTOCOL = 3 as const;

export interface NanoBusinessScopeV1 {
  workspaceId: string;
  deviceId: string;
  /** Opaque 22-char base64url stamp captured from the same `NanoAccountStatusV1` snapshot. Local IPC only. */
  custodyStamp: string;
}
/** `codex-window` is the account-wide Codex usage window in percent (protocol 2). */
export type NanoCounterSourceV1 = 'codex' | 'claude' | 'pi' | 'prime' | 'acp' | 'codex-window';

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

/** Why `nano_business_codex_window_v1` shows no value. */
export type NanoCodexWindowReasonV1 =
  | 'no-running-codex'
  | 'several-accounts'
  | 'not-subscription'
  | 'no-window'
  | 'unsupported-version'
  | 'not-read'
  | 'changed'
  | 'outdated';

/** One manual read of the main Codex usage window of the whole Codex account
 * (every device and app on it), read from an open Codex chat. Nothing is sent. */
export type NanoCodexWindowV1 =
  | {
      status: 'available';
      /** Single-use id of this reading. A newer read replaces it. */
      readingId: string;
      /** Consent version the reading was taken under. */
      version: string;
      /** Whole percent, 0 to 100, exactly as reported by Codex. */
      usedPercent: number;
      remainingPercent: number;
      /** When this window resets; null when Codex does not say. */
      resetsAtUtc: string | null;
      /** The server's `serverUtc` of the consent row fetched for this read,
       * with its digits kept (sub-second ones included); the host writes the
       * UTC designator as `T…Z`. Send this text back unchanged; never
       * re-encode it through `Date`. */
      observedAtUtc: string;
    }
  | { status: 'unavailable'; reason: NanoCodexWindowReasonV1 };

/** Shares the shown reading once. Every field must equal the reading. */
export interface NanoShareCodexWindowV1 {
  scope: NanoBusinessScopeV1;
  version: string;
  readingId: string;
  usedPercent: number;
  resetsAtUtc: string | null;
  observedAtUtc: string;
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
