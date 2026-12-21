/**
 * Read-only company activity in the signed-in cloud location (ADR-084).
 * The host gets these records with X-Nano-Cloud-Profile under the current
 * device account. The client supplies neither a profile nor a destination URL.
 */
import type { HostFenceV1 } from './work-location-v1';

export const NANO_CLOUD_CASES_COMMANDS_V1 = {
  cases: 'nano_cloud_cases_v1',
  detail: 'nano_cloud_case_v1',
  openTarget: 'nano_cloud_open_target_v1',
} as const;

export const NANO_CLOUD_CASE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const NANO_CLOUD_TRANSFER_ID = /^ctr_[A-Za-z0-9_-]{22}$/;

export type NanoCloudCaseResponsibilityV1 = 'owner' | 'substitute';
export type NanoCloudCaseKindV1 = 'delivery' | 'work';

export interface NanoCloudCaseCardV1 {
  readonly id: string;
  readonly title: string;
  readonly version: number;
  readonly revision: number;
  readonly state: string;
  readonly updatedAtUtc: string;
  readonly canDecide: boolean;
  readonly independent: boolean;
  /** Factual responsibility of the signed-in employee; never a raw member id or email. */
  readonly responsibility?: NanoCloudCaseResponsibilityV1;
  /** Pending decision prompt when this review case awaits this employee's decision. */
  readonly question?: string;
  /** Additive case kind from servers with migration 371 (`delivery` or `work`). Absent on older servers. */
  readonly kind?: NanoCloudCaseKindV1;
}

export interface NanoCloudCaseEventV1 {
  readonly version: number;
  readonly atUtc: string;
  readonly action: string;
  readonly revision: number;
}

export interface NanoCloudCaseFileV1 {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly revision: number;
  readonly sha256: string;
  readonly atUtc: string;
}

/** The host preserves .NET decimal amounts as text across JavaScript IPC. */
export interface NanoCloudCaseSummaryV1 {
  readonly billed: string;
  readonly verifiedBilled: string;
  readonly expected: string;
  readonly difference: string;
  readonly unresolved: number;
  readonly currency: string;
}

export interface NanoCloudCaseDetailV1 {
  readonly card: NanoCloudCaseCardV1;
  readonly history: readonly NanoCloudCaseEventV1[];
  readonly files: readonly NanoCloudCaseFileV1[];
  readonly summary: NanoCloudCaseSummaryV1 | null;
  readonly question: string | null;
  readonly receiptId: string | null;
}

export interface NanoCloudCasesRequestV1 {
  readonly fence: HostFenceV1;
}

export interface NanoCloudCaseRequestV1 extends NanoCloudCasesRequestV1 {
  readonly id: string;
}

export interface NanoCloudTargetRequestV1 extends NanoCloudCaseRequestV1 {
  /** Business case GUID or original context transfer ID. */
  readonly kind: 'business' | 'context';
}

export interface NanoCloudCasesAnswerV1 extends NanoCloudCasesRequestV1 {
  readonly protocol: 1;
  readonly cases: readonly NanoCloudCaseCardV1[];
}

export interface NanoCloudCaseAnswerV1 extends NanoCloudCasesRequestV1 {
  readonly protocol: 1;
  readonly detail: NanoCloudCaseDetailV1;
}

/** The native window opened. SSO confirmation and any decision still happen there. */
export interface NanoCloudTargetAnswerV1 extends NanoCloudCasesRequestV1 {
  readonly protocol: 1;
}
