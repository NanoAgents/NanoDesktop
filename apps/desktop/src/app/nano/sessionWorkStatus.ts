import type { WorkStatusV1 } from '../../../../../contracts/work-status-v1';
import type { NanoExecutionRecoveryV1 } from '../../../../../contracts/nano-execution-ui-v1';
import type { SessionSnapshot, SessionStatus, WorkspaceSession } from '../../../../../contracts/workspace-v15';
import { writable } from 'svelte/store';
import { validTurn } from '../../host-api/workStopClient';
import { readWorkStatus, unknownWorkStatus } from '../../shared/work/workStatus';

/** Only the remote entry sets this, after verifying the host welcome. No device IDs. */
export const pairedDeviceName = writable<string | undefined>();

const states: Readonly<Record<SessionStatus, WorkStatusV1['state']>> = {
  starting: 'pending', idle: 'idle', running: 'running', stopping: 'stopping', closed: 'idle', failed: 'failed',
};

/** A cloud model may power a native agent. The workspace host still owns that agent. */
export function workspaceWorkStatus(state: WorkStatusV1['state'], remote: boolean, deviceName?: string): WorkStatusV1 {
  if (!remote) return { host: 'local', state, dependency: 'required' };
  return deviceName === undefined ? unknownWorkStatus
    : readWorkStatus({ host: 'paired', state, dependency: 'required', deviceName });
}

export function sessionWorkStatus(
  session: WorkspaceSession | undefined,
  snapshot: SessionSnapshot | undefined,
  stale: boolean,
  transfer: NanoExecutionRecoveryV1 | null | undefined,
  remote: boolean,
  deviceName?: string,
): WorkStatusV1 {
  if (transfer?.state === 'waiting-for-activation') return { ...unknownWorkStatus, state: 'pending' };
  if (transfer !== null || stale || !session || !snapshot || snapshot.session.id !== session.id
    || snapshot.session.status !== session.status || !Object.hasOwn(states, session.status)) return unknownWorkStatus;
  const turn = snapshot.session.turnV1;
  if (turn !== undefined) {
    if (!validTurn(turn) || turn.phase === 'unknown') return unknownWorkStatus;
    if (session.status === 'idle' && (turn.phase === 'stopped' || turn.phase === 'completed' || turn.phase === 'failed')) {
      return workspaceWorkStatus(turn.phase, remote, deviceName);
    }
    if ((session.status === 'running' || session.status === 'stopping') && turn.phase === 'stopping') return workspaceWorkStatus('stopping', remote, deviceName);
    if (session.status !== 'running' || turn.phase !== 'active') return unknownWorkStatus;
  }
  const state = session.status === 'running' && snapshot.approvals.length ? 'waiting' : states[session.status];
  return workspaceWorkStatus(state, remote, deviceName);
}
