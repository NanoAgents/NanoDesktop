/**
 * Regular company work cases without CSV tables (`businesswork` version 1,
 * server migration 371).
 *
 * The host admits every command under `businesswork@1` and `business@2` in one
 * custody snapshot. Only the trusted main window may call these commands;
 * remote viewers and the cloud window are excluded. Local paths, file bytes,
 * staff directories, raw member IDs and personal payers never cross IPC.
 *
 * Receipt recovery uses the existing `business@2` receipt route
 * (`nano_cloud_case_receipt_v2`); handover, return and withdrawal stay in the
 * isolated cloud window (`nano_cloud_open_target_v1`).
 */
import type { NanoCloudErrorCodeV1 } from './nano-cloud-v1';
import type { HostFenceV1 } from './work-location-v1';
import type { CaseIssue, CaseReceipt, CaseRow, CaseScope, CaseSource } from './nano-cloud-cases-v2';

export const NANO_CLOUD_WORK_CASES_FAMILY = {
  id: 'businesswork',
  version: 1,
} as const;

export const NANO_CLOUD_WORK_CASES_COMMANDS_V1 = {
  feed: 'nano_cloud_work_feed_v1',
  create: 'nano_cloud_work_create_v1',
  append: 'nano_cloud_work_append_v1',
  pick: 'nano_cloud_work_pick_v1',
  release: 'nano_cloud_work_release_v1',
  save: 'nano_cloud_work_save_v1',
} as const;

export const WORK_ENTRY_KINDS = ['message', 'reference', 'material'] as const;
export type WorkEntryKind = (typeof WORK_ENTRY_KINDS)[number];

export const WORK_REFERENCE_KINDS = [
  'department_document',
  'department_publication',
  'department_source_row',
  'department_guide',
] as const;
export type WorkReferenceKind = (typeof WORK_REFERENCE_KINDS)[number];

export const WORK_ENTRY_ORIGINS = [
  'manual',
  'department_document',
  'department_publication',
  'department_source_row',
  'department_guide',
  'case_material',
] as const;
export type WorkEntryOrigin = (typeof WORK_ENTRY_ORIGINS)[number];

export const WORK_ENTRY_STATUSES = ['available', 'unavailable'] as const;
export type WorkEntryStatus = (typeof WORK_ENTRY_STATUSES)[number];

export const WORK_ACTIONS = ['append', 'comment'] as const;
export type WorkAction = (typeof WORK_ACTIONS)[number];

export type WorkCaseError = { readonly code: NanoCloudErrorCodeV1 | CaseIssue };

/** Explicit coordinate of an allowed department material. Never a URL, local path or copied text. */
export type WorkReferenceInput =
  | {
      readonly kind: 'department_document';
      readonly id: string;
      readonly revision: number;
      readonly position: number;
      readonly policyVersion: string;
    }
  | {
      readonly kind: 'department_publication';
      readonly id: string;
      readonly position?: number;
    }
  | {
      readonly kind: 'department_source_row';
      readonly id: string;
      readonly policyVersion: string;
    }
  | {
      readonly kind: 'department_guide';
      readonly id: string;
      readonly revision: number;
    };

export interface WorkMaterial {
  readonly id: string;
  readonly revision: number;
  readonly isOwnAuthor: boolean;
  readonly name: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly atUtc: string;
}

export interface WorkReport {
  readonly rows: readonly CaseRow[];
  readonly billed: string;
  readonly verifiedBilled: string;
  readonly expected: string;
  readonly difference: string;
  readonly unresolved: number;
  readonly currency: string;
}

/**
 * Live server-checked reference. When `status` is `unavailable`, every
 * descriptive field is `null` so withdrawn or restricted content never leaks.
 */
export interface WorkReferenceView {
  readonly originKind: WorkReferenceKind;
  readonly id: string | null;
  readonly revision: number | null;
  readonly position: number | null;
  readonly status: WorkEntryStatus;
  readonly title: string | null;
  readonly text: string | null;
  readonly format: string | null;
  readonly from: string | null;
  readonly through: string | null;
  readonly sourceHash: string | null;
  readonly row: CaseRow | null;
  readonly fact: CaseSource['fact'] | null;
  readonly report: WorkReport | null;
}

export interface WorkEntry {
  readonly id: string;
  readonly sequence: number;
  readonly caseVersion: number;
  readonly revision: number;
  readonly isOwnAuthor: boolean;
  readonly entryKind: WorkEntryKind;
  readonly originKind: WorkEntryOrigin;
  readonly accessScope: CaseScope;
  readonly status: WorkEntryStatus;
  readonly atUtc: string;
  readonly body: string | null;
  readonly reference: WorkReferenceView | null;
  readonly material: WorkMaterial | null;
}

/** Desktop work-feed projection: no staff directory, no departmentId and no other members' IDs. */
export interface WorkCaseFeed {
  readonly caseId: string;
  readonly deskVersion: number;
  readonly version: number;
  readonly revision: number;
  readonly kind: 'work';
  readonly scope: CaseScope;
  readonly state: string;
  readonly isCreator: boolean;
  readonly isSubstitute: boolean;
  readonly untilUtc: string | null;
  readonly entries: readonly WorkEntry[];
  readonly materials: readonly WorkMaterial[];
  readonly actions: readonly WorkAction[];
}

/** Opaque handle of a picked local file; the path stays in the Rust host. */
export interface WorkPickedMaterial {
  readonly handle: string;
  readonly name: string;
  readonly size: number;
}

export interface WorkCreateCommand {
  readonly requestId: string;
  readonly deskVersion: number;
  readonly title: string;
  readonly scope: CaseScope;
  readonly message?: string;
  readonly reference?: WorkReferenceInput;
  readonly materialHandle?: string;
}

export interface WorkAppendCommand {
  readonly id: string;
  readonly requestId: string;
  readonly deskVersion: number;
  readonly version: number;
  readonly message?: string;
  readonly reference?: WorkReferenceInput;
  readonly materialHandle?: string;
}

export interface WorkCaseRequests {
  feed: { readonly id: string };
  create: WorkCreateCommand;
  append: WorkAppendCommand;
  pick: Record<never, never>;
  release: { readonly handle: string };
  save: {
    readonly id: string;
    readonly materialId: string;
    readonly version: number;
    readonly sha256: string;
  };
}

export interface WorkCaseAnswers {
  feed: WorkCaseFeed;
  create: CaseReceipt;
  append: CaseReceipt;
  pick: WorkPickedMaterial | null;
  release: null;
  save: boolean;
}

export type WorkCaseRequest<K extends keyof WorkCaseRequests> = {
  readonly fence: HostFenceV1;
} & WorkCaseRequests[K];

export type WorkCaseAnswer<K extends keyof WorkCaseAnswers> = {
  readonly protocol: 1;
  readonly fence: HostFenceV1;
  readonly data: WorkCaseAnswers[K];
};
