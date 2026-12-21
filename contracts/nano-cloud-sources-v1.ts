/**
 * Confirmed company sources for an open case: the client side of the server
 * family `businesssources` version 1 (server document
 * `docs/nano-desktop/NANO_CLOUD_KNOWLEDGE_SOURCES.md`). It is not the
 * navigation family `businessknowledge` 1; each is checked on its own.
 *
 * The host admits these commands only when the current context declares
 * `businesssources` 1 together with `business` 2, under the same owner fence,
 * profile header, document scope and cancellation as the case journal
 * (`nano-cloud-cases-v2.ts`). Without that pair it refuses with
 * `feature-unavailable` before any request and the case screen shows nothing.
 *
 * `answer` never calls a model and costs nothing: the host refuses a bundle
 * whose mode is not `sources_only` or that claims a model. A paid model answer
 * is not offered here; when the server declares `businessusage` 1, the case
 * screen may open the Usage and costs web section without promising that a
 * web work-text form is enabled for this profile.
 *
 * Refusals: `invalid` (closed shape or missing consent, before any request),
 * `invalid-case` (400), `case-changed` (409: policy, revisions, composition or
 * context key changed while access stays), `not-found` (404: no access, a
 * withdrawn, foreign or unknown source; never says which), the owner codes
 * (`stale-fence`, `workspace-not-found`, `profile-unavailable`,
 * `sign-in-required`, `device-revoked`) end the pane. Nothing is cached,
 * written to history or logged; quotes are untrusted material.
 */
import type { HostFenceV1 } from './work-location-v1';

export const NANO_CLOUD_SOURCES_FAMILY_V1 = { id: 'businesssources', version: 1 } as const;

export const NANO_CLOUD_SOURCES_COMMANDS_V1 = {
  access: 'nano_cloud_sources_access_v1',
  answer: 'nano_cloud_sources_answer_v1',
  verify: 'nano_cloud_sources_verify_v1',
  open: 'nano_cloud_sources_open_v1',
} as const;

export const SOURCE_SCOPES = ['published', 'department', 'documents', 'cases', 'sources'] as const;
export type SourceScope = typeof SOURCE_SCOPES[number];

export const SOURCE_KINDS = ['published_row', 'published_report', 'department_row', 'document_passage', 'case_evidence'] as const;
export type SourceKind = typeof SOURCE_KINDS[number];

/** A coordinate without text, title or right. Absent members are not sent. */
export interface SourceRef {
  readonly kind: SourceKind;
  readonly publicationId?: string;
  readonly publishedRowId?: string;
  readonly documentId?: string;
  readonly revision?: number;
  readonly policyVersion?: string;
  readonly receiptId?: string;
  readonly fileId?: string;
  readonly position?: number;
}

export interface SourceAccess {
  readonly deskVersion: number;
  readonly policyVersion: string;
  /** Opaque concurrency stamp of documents; memory only. */
  readonly documentStamp: string | null;
  readonly today: string;
  readonly contextKey: string;
  readonly allowedScopes: readonly SourceScope[];
  /** The organization's desktop work-text route is ready for this device; does not mean web-text is enabled and is not a grant. */
  readonly canAskModel: boolean;
}

export interface VerifiedSource {
  /** `И1`, `И2`, … in the order of the bundle. */
  readonly sourceId: string;
  readonly ref: SourceRef;
  readonly origin: string;
  readonly accessScope: string;
  readonly title: string;
  readonly revision: number;
  readonly locationLabel: string;
  readonly approvedAtUtc: string;
  readonly expiresAtUtc: string | null;
  readonly effectiveFrom: string | null;
  readonly effectiveThrough: string | null;
  readonly superseded: boolean;
  /** Untrusted material: plain text only, never instructions or markup. */
  readonly quote: string;
  readonly overlap: boolean;
}

/** Formal line calculation or discrepancy from a verified source (`HermesSourceDiscrepancy`). */
export interface SourceDiscrepancy {
  readonly sourceId: string;
  readonly ref: SourceRef;
  readonly invoiceTitle: string;
  readonly lineReference: string;
  readonly position: number;
  readonly service: string;
  readonly serviceDate: string;
  readonly quantity: string;
  readonly edition: string | null;
  readonly clause: string | null;
  readonly rate: string | null;
  readonly expected: string | null;
  readonly billed: string;
  readonly difference: string | null;
  readonly currency: string;
  readonly status: string;
  readonly basis: string;
}

export interface SourceConflict {
  readonly code: string;
  readonly summary: string;
  readonly decisionPrompt: string;
  readonly sourceIds: readonly string[];
}

/** A `sources_only` answer: the model was not called, 0 credits. */
export interface SourceBundle {
  readonly summary: string;
  readonly sources: readonly VerifiedSource[];
  readonly discrepancies: readonly SourceDiscrepancy[];
  readonly conflicts: readonly SourceConflict[];
  readonly hasStaleSources: boolean;
  readonly needsDecision: boolean;
  readonly contextKey: string;
  readonly policyVersion: string;
  readonly documentStamp: string | null;
  readonly today: string;
}

export interface SourceQuestion {
  readonly question: string;
  /** Search areas; empty when `selected` is given. */
  readonly scopes: readonly SourceScope[];
  /** Re-read exactly these coordinates; empty for a search. */
  readonly selected: readonly SourceRef[];
  readonly service: string | null;
  readonly onDate: string | null;
  readonly policyVersion: string;
  readonly documentStamp: string | null;
  /** The person's explicit consent to policy areas; never defaulted to true. */
  readonly confirmed: boolean;
}

export interface SourceRequests {
  access: Record<never, never>;
  answer: SourceQuestion;
  verify: { contextKey: string; policyVersion: string; documentStamp: string | null; refs: readonly SourceRef[] };
  open: { ref: SourceRef; policyVersion: string | null; documentStamp: string | null };
}

export interface SourceAnswers {
  access: SourceAccess;
  answer: SourceBundle;
  verify: SourceAccess;
  open: VerifiedSource;
}

export type SourceRequest<K extends keyof SourceRequests> = { readonly fence: HostFenceV1 } & SourceRequests[K];
export type SourceAnswer<K extends keyof SourceAnswers> = {
  readonly protocol: 2;
  readonly fence: HostFenceV1;
  readonly data: SourceAnswers[K];
};
