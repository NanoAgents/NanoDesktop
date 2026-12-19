/**
 * The public transfer state of one session, for a paired viewer (ADR-082).
 * An additive capability on nano-remote.v1, like `workspace_stop_turn_v1`:
 * the frozen base list in nano-remote-v1.ts and its fixture stay unchanged.
 *
 * The answer names no device, grant, work, generation or journal entry, and
 * the read changes nothing on the host. A host that does not declare the
 * command, a refusal, a lost reply or any other answer means "unknown".
 * Reading grants no right to send, stop or move: those keep the execution
 * owner's own checks on the host.
 */
export const WORK_TRANSFER_STATUS_COMMAND = 'workspace_transfer_status_v1' as const;

/**
 * `none`: this computer still owns the session's work.
 * `waiting-for-activation`: handed over; the destination has not confirmed it.
 * `moved`: the destination confirmed it.
 * `unknown`: the host could not tell.
 */
export type WorkTransferStateV1 = 'none' | 'waiting-for-activation' | 'moved' | 'unknown';

export interface WorkTransferStatusRequestV1 {
  readonly sessionId: string;
}

export interface WorkTransferStatusV1 {
  readonly protocol: 1;
  readonly sessionId: string;
  readonly state: WorkTransferStateV1;
}

export interface WorkTransferStatusHostV1 {
  workspace_transfer_status_v1(args: { request: WorkTransferStatusRequestV1 }): Promise<WorkTransferStatusV1>;
}

const STATES: readonly string[] = ['none', 'waiting-for-activation', 'moved', 'unknown'] satisfies readonly WorkTransferStateV1[];
const KEYS = 'protocol,sessionId,state';

/** Only an exact v1 answer for the requested session counts. Anything else, extra fields included, is unknown. */
export function readTransferStatus(value: unknown, sessionId: string): WorkTransferStateV1 {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'unknown';
  if (Object.keys(value).sort().join(',') !== KEYS) return 'unknown';
  const { protocol, sessionId: answered, state } = value as Readonly<Record<keyof WorkTransferStatusV1, unknown>>;
  if (protocol !== 1 || answered !== sessionId || typeof state !== 'string' || !STATES.includes(state)) return 'unknown';
  return state as WorkTransferStateV1;
}
