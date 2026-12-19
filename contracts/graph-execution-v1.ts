/**
 * Optional presentation port of nano-graph.js. The embedding host owns all
 * account checks, requests, preflight admission, retries and command ids.
 * This protocol is separate from the portable draft and execution kernel.
 */
export const GRAPH_EXECUTION_PORT_V1 = 1 as const;

export type GraphRunStatusV1 = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'uncertain';
export type GraphTaskStatusV1 = GraphRunStatusV1 | 'awaitingApproval' | 'ready' | 'skipped';

export interface GraphCloudCapabilitiesV1 {
  readonly contractVersion?: 1;
  readonly kind: 'available' | 'unavailable';
  /** Missing on hosts that only implement kernel 1. */
  readonly kernelProtocol?: number;
  readonly features?: {
    readonly subpipelines: boolean;
    readonly coordinatorTools: readonly string[];
    readonly executors: readonly string[];
  } | null;
  readonly code?: string | null;
}

export interface GraphCloudRefusalV1 {
  readonly code: string;
  readonly subject: {
    readonly kind: string;
    readonly id?: string | null;
    readonly fromMemberId?: string | null;
    readonly toMemberId?: string | null;
  };
  readonly pipelineId?: string | null;
}

export interface GraphCloudPreflightV1 {
  readonly contractVersion: 1;
  readonly kernelProtocol: number;
  readonly kind: 'admitted' | 'refused' | 'conflict' | 'unavailable' | 'rejected';
  readonly refusals: readonly GraphCloudRefusalV1[];
  readonly code?: string | null;
}

export interface GraphCloudTaskV1 {
  readonly stepId: string;
  readonly name: string;
  readonly revision: number;
  readonly status: GraphTaskStatusV1;
  readonly failureCode?: string | null;
  readonly resultAvailable?: boolean;
  readonly executor?: string | null;
  readonly childRunId?: string | null;
}

export interface GraphCloudRunV1 {
  readonly contractVersion: 1;
  readonly id: string;
  readonly draftId: string;
  readonly draftRevision: number;
  readonly revision: number;
  readonly status: GraphRunStatusV1;
  readonly cancelRequested: boolean;
  readonly createdAtUtc: string;
  readonly paused: boolean;
  readonly tasks: readonly GraphCloudTaskV1[];
  readonly kernelProtocol?: number;
  readonly pauseCode?: string | null;
  readonly parentRunId?: string | null;
  readonly parentStepId?: string | null;
  /** Additive. Only on a fresh read of a top-level run; absent on older hosts and command receipts. */
  readonly usage?: GraphCloudRunUsageV1 | null;
}

/**
 * Attempts recorded by the server under one top-level run and its nested runs. Every number is null unless
 * `kind` is `recorded`. `confirmedCredits` is null while any attempt is unpriced: an unknown price is never zero. * Credits may be fractional. No money, provider or model is part of this summary. Additive within port 1: a port
 * that renders the summary marks that element `data-graph-usage`, so a host keeps its own summary when it is absent.
 */
export interface GraphCloudRunUsageV1 {
  readonly kind: 'recorded' | 'partial' | 'unmetered';
  readonly attempts?: number | null;
  readonly unpriced?: number | null;
  readonly confirmedCredits?: number | null;
  readonly inputTokens?: number | null;
  readonly outputTokens?: number | null;
  /** Model attempts that reported no tokens. */
  readonly withoutTokens?: number | null;
}

export interface GraphCloudResultV1 {
  readonly contractVersion: 1;
  readonly runId: string;
  readonly stepId: string;
  readonly taskRevision: number;
  readonly kind: 'available' | 'unavailable';
  readonly outputs: readonly { readonly name: string; readonly text: string }[];
  readonly text?: string | null;
  readonly code?: string | null;
}

export interface GraphExecutionStateV1 {
  readonly protocol: 1;
  readonly draftId: string;
  /** Send null while dirty or unsaved. Drop preflight on any edit or scope change. */
  readonly draftRevision: number | null;
  readonly capabilities: GraphCloudCapabilitiesV1 | null;
  readonly preflight: GraphCloudPreflightV1 | null;
  /** Only the selected top-level run. Its own task results stay in the host. */
  readonly root: GraphCloudRunV1 | null;
  readonly descendants: readonly GraphCloudRunV1[];
  /** Only explicitly requested, accessible results of current descendant tasks. */
  readonly results: readonly GraphCloudResultV1[];
  /** A host mutation owns the controls. Pending reads must leave stop available. */
  readonly busy: boolean;
  readonly pending: boolean;
  readonly disconnected: boolean;
}

interface GraphExecutionStepV1 {
  readonly protocol: 1;
  readonly rootId: string;
  readonly runId: string;
  readonly stepId: string;
  readonly taskRevision: number;
}

export type GraphExecutionActionV1 =
  | { readonly protocol: 1; readonly type: 'preflight'; readonly draftId: string; readonly draftRevision: number }
  | (GraphExecutionStepV1 & { readonly type: 'child'; readonly childRunId: string })
  | (GraphExecutionStepV1 & { readonly type: 'result' })
  | { readonly protocol: 1; readonly type: 'cancel'; readonly rootId: string; readonly expectedRevision: number };

export interface GraphExecutionOptionsV1 {
  readonly contractVersion: 1;
  readonly language: 'en' | 'ru';
  readonly appearance?: 'light' | 'dark' | 'system';
  readonly state: GraphExecutionStateV1 | null;
  /** Validate again against the active owner and revision on the host. */
  readonly onAction: (action: GraphExecutionActionV1) => void | Promise<void>;
}

export interface GraphExecutionHandleV1 {
  /** False on a detached or disposed panel, or after clearing a rejected snapshot. Keep host controls available on rejection. */
  update(state: GraphExecutionStateV1 | null): boolean;
  setAppearance(value: 'light' | 'dark' | 'system'): void;
  dispose(): Promise<void>;
}
