/**
 * Read-only view of the execution owner. No capability, session identifier,
 * filesystem path, transfer token or account identity belongs in this projection.
 * A host is the executor, not the selected model, the viewer or the data location.
 */
export const WORK_STATUS_CONTRACT = 1 as const;
export interface WorkStatusV1 {
  readonly host: 'local' | 'paired' | 'managed' | 'unknown';
  readonly state: 'idle' | 'running' | 'waiting' | 'stopping' | 'stopped' | 'completed' | 'failed' | 'review' | 'pending' | 'unknown';
  /** Dependence on the indicated computer. v1 cannot certify independence. */
  readonly dependency: 'required' | 'unknown';
  /** Display only, from this connection's accepted welcome. */
  readonly deviceName?: string;
}

export interface WorkStatusOptionsV1 {
  readonly contractVersion: typeof WORK_STATUS_CONTRACT;
  readonly language: 'en' | 'ru';
  readonly appearance?: 'light' | 'dark' | 'system';
  readonly status: WorkStatusV1;
}

export interface WorkStatusHandleV1 {
  /** The owner replaces the whole view, including on loss of connection. */
  update(status: WorkStatusV1): void;
  setAppearance(value: NonNullable<WorkStatusOptionsV1['appearance']>): void;
  dispose(): Promise<void>;
}
