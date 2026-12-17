/**
 * Stop one identified native turn. Closing a session or disconnecting the
 * viewer is a different operation. A manifest or a turn ID grants no rights.
 * See work-stop-v1.json for server and paired owner mappings.
 */
export const WORK_STOP_COMMAND = 'workspace_stop_turn_v1' as const;
export interface WorkTurnV1 {
  /** Fresh lowercase UUID v4 per admitted turn, private to this live bridge. Never a provider ID. */
  readonly id: string;
  readonly phase: 'active' | 'stopping' | 'stopped' | 'completed' | 'failed' | 'unknown';
}
export interface StopTurnRequestV1 {
  readonly sessionId: string;
  readonly turnId: string;
  readonly commandId: string;
}
export interface StopTurnReceiptV1 extends StopTurnRequestV1 {
  readonly protocol: 1;
  /** Receipt of intent only. The owner reports a confirmed outcome through turnV1. */
  readonly outcome: 'accepted' | 'stale' | 'unsupported' | 'unknown';
}
export interface StopTurnHostV1 {
  workspace_stop_turn_v1(args: { request: StopTurnRequestV1 }): Promise<StopTurnReceiptV1>;
}
