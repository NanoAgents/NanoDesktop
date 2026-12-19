/**
 * Company cases, versioned server commands and a checked journal cursor.
 * Only the trusted main window may issue a command. The account and target
 * profile live in the native owner. Paths and CSV contents never cross IPC.
 * The HTTP payload contains UTF-8 tables in place of the two opaque handles.
 *
 * `bookmark` and `mark` are additive commands of the family `businessbookmark`
 * version 1 (server migration 367). Without that declared pair the host
 * refuses them with `feature-unavailable` before any request, and the UI shows
 * nothing. The existing commands and their shapes are unchanged.
 *
 * Refusals of both: `not-found` (server 404 `case_not_found`, which also covers
 * a business refusal of access and a reader who is not the owner) closes the
 * mark and re-reads the case once per report revision, again only after a mark was shown;
 * `unsupported-server` (a 404 without an error body from a node that has no
 * route yet) and `feature-unavailable` close it quietly; `case-changed` (409)
 * is followed by one read, never by another save; 404 `workspace_not_found`,
 * 401 `device_revoked` and the other owner codes end the pane. The host sends
 * `mark` once. A save without an answer is not repeated: only an explicit
 * refresh reads the mark again. The server never answers 403 here except
 * `scope_missing` from authorization.
 */
import type { NanoCloudErrorCodeV1 } from './nano-cloud-v1';
import type { HostFenceV1 } from './work-location-v1';
import type { NanoCloudCaseCardV1, NanoCloudCaseDetailV1, NanoCloudCaseEventV1 } from './nano-cloud-cases-v1';

export const NANO_CLOUD_CASES_COMMANDS_V2 = {
  desk: 'nano_cloud_case_desk_v2',
  view: 'nano_cloud_case_view_v2',
  changes: 'nano_cloud_case_changes_v2',
  sources: 'nano_cloud_case_sources_v2',
  bookmark: 'nano_cloud_case_bookmark_v2',
  mark: 'nano_cloud_case_mark_v2',
  receipt: 'nano_cloud_case_receipt_v2',
  post: 'nano_cloud_case_post_v2',
  pick: 'nano_cloud_case_pick_v2',
  release: 'nano_cloud_case_release_v2',
  save: 'nano_cloud_case_save_v2',
} as const;

export const CASE_ISSUES = ['case-changed', 'invalid-case', 'file-changed', 'file-unavailable', 'file-too-large', 'unconfirmed'] as const;
export type CaseIssue = typeof CASE_ISSUES[number];
export type CaseError = { readonly code: NanoCloudErrorCodeV1 | CaseIssue };

export const CASE_ACTIONS = ['comment', 'stop', 'retry', 'approve', 'reject', 'replace'] as const;
export type CaseAction = typeof CASE_ACTIONS[number];
export type CaseScope = 'case' | 'department' | 'restricted';
export type CaseTable = 'tariffs' | 'invoices';

export interface CaseDesk {
  readonly deskVersion: number;
  readonly canCreate: boolean;
  /** Additive capability from servers with migration 371; absent on older servers. */
  readonly canCreateWork?: boolean;
  readonly canUseDepartment: boolean;
  readonly cases: readonly NanoCloudCaseCardV1[];
}

export interface CaseEntry extends NanoCloudCaseEventV1 {
  readonly note: string | null;
}

/** Monetary values and quantities are decimal text throughout IPC. */
export interface CaseRow {
  readonly reference: string;
  readonly date: string;
  readonly service: string;
  readonly quantity: string;
  readonly billed: string;
  readonly rate: string | null;
  readonly expected: string | null;
  readonly difference: string | null;
  readonly edition: string | null;
  readonly clause: string | null;
  readonly status: string;
}

export interface CaseView extends NanoCloudCaseDetailV1 {
  readonly deskVersion: number;
  readonly actions: readonly CaseAction[];
  readonly decisionId: string | null;
  readonly untilUtc: string | null;
  readonly history: readonly CaseEntry[];
  readonly rows: readonly CaseRow[] | null;
  readonly credits: string | null;
}

export interface CaseChanges {
  readonly caseId: string;
  readonly afterVersion: number;
  readonly version: number;
  readonly revision: number;
  readonly deskVersion: number;
  readonly reload: boolean;
  readonly entries: readonly CaseEntry[];
}

export interface CaseSource {
  /** One-based position in the full document, never a filtered list. */
  readonly position: number;
  readonly fact: {
    readonly service: string;
    readonly from: string;
    readonly through: string | null;
    readonly reference: string | null;
    readonly edition: string | null;
    readonly clause: string | null;
    readonly quantity: string | null;
    readonly billed: string | null;
    readonly rate: string | null;
  };
}

export interface CaseSources {
  readonly caseId: string;
  readonly version: number;
  readonly revision: number;
  readonly invoice: CaseSource;
  readonly tariffs: readonly CaseSource[];
}

/**
 * The current employee's personal mark of one immutable report. It is not in
 * the case history, version or events, and the server drops it on handover,
 * temporary replacement, access change, a new report revision or withdrawal.
 */
export interface CaseBookmark {
  readonly caseId: string;
  readonly version: number;
  readonly revision: number;
  /** One-based position in the full report (`rows`), never a filtered index. `null`: no mark. */
  readonly position: number | null;
  /**
   * Opaque concurrency tag of this device for the next explicit save. Not a
   * credential; each channel has its own. Memory only: never stored, logged
   * or compared with another device's stamp.
   */
  readonly stamp: string;
}

export interface CaseReceipt {
  readonly caseId: string;
  readonly version: number;
  readonly state: string;
  readonly requestId: string;
  readonly receiptId: string | null;
}

export interface CaseCsv {
  readonly handle: string;
  readonly name: string;
  readonly size: number;
}

type Inputs = Readonly<Record<CaseTable, string>>;
type Command = { readonly requestId: string; readonly deskVersion: number };
type Existing = Command & { readonly id: string; readonly version: number };

export type CasePost =
  | (Command & { readonly action: 'create'; readonly title: string; readonly scope: CaseScope; readonly inputs: Inputs })
  | (Existing & { readonly action: 'approve' | 'reject'; readonly decisionId: string; readonly note: string | null })
  | (Existing & { readonly action: 'comment'; readonly note: string })
  | (Existing & { readonly action: 'replace'; readonly inputs: Inputs })
  | (Existing & { readonly action: 'stop' | 'retry' });

export interface CaseRequests {
  desk: Record<never, never>;
  view: { id: string };
  changes: { id: string; after: number; revision: number; deskVersion: number };
  sources: { id: string; version: number; position: number };
  bookmark: { id: string; version: number; revision: number };
  mark: { id: string; version: number; revision: number; position: number; stamp: string };
  receipt: { requestId: string };
  post: { command: CasePost };
  pick: { table: CaseTable };
  release: { handle: string };
  save: { id: string; version: number; fileId: string; sha256: string };
}

export interface CaseAnswers {
  desk: CaseDesk;
  view: CaseView;
  changes: CaseChanges;
  sources: CaseSources;
  bookmark: CaseBookmark;
  mark: CaseBookmark;
  receipt: CaseReceipt;
  post: CaseReceipt;
  pick: CaseCsv | null;
  release: null;
  save: boolean;
}

export type CaseRequest<K extends keyof CaseRequests> = { readonly fence: HostFenceV1 } & CaseRequests[K];
export type CaseAnswer<K extends keyof CaseAnswers> = {
  readonly protocol: 2;
  readonly fence: HostFenceV1;
  readonly data: CaseAnswers[K];
};
