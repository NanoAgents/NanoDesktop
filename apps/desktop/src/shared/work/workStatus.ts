import type { WorkStatusV1 } from '../../../../../contracts/work-status-v1';

export const unknownWorkStatus: WorkStatusV1 = { host: 'unknown', state: 'unknown', dependency: 'unknown' };
export const workHosts: Readonly<Record<WorkStatusV1['host'], string>> = {
  local: 'This computer',
  paired: 'Paired computer',
  managed: 'Nano server',
  unknown: 'Execution location unknown',
};
export const workStates: Readonly<Record<WorkStatusV1['state'], string>> = {
  idle: 'No active turn',
  running: 'Running',
  waiting: 'Waiting for input',
  stopping: 'Stopping…',
  stopped: 'Stopped',
  completed: 'Completed',
  failed: 'Failed',
  review: 'Needs review',
  pending: 'Checking the launch…',
  unknown: 'Checking status…',
};

/** Unknown versions and unsupported claims replace the previous view, never retain it. */
export function readWorkStatus(input: WorkStatusV1): WorkStatusV1 {
  if (!input || typeof input.host !== 'string' || !Object.hasOwn(workHosts, input.host)
    || typeof input.state !== 'string' || !Object.hasOwn(workStates, input.state)
    || (input.dependency !== 'required' && input.dependency !== 'unknown')
    || (input.host === 'unknown' && (input.state !== 'pending' || input.dependency !== 'unknown'))
    || input.state === 'unknown') return unknownWorkStatus;

  const { host, state, dependency } = input;
  const name = host === 'paired' && typeof input.deviceName === 'string' && input.deviceName.trim();
  return name ? { host, state, dependency, deviceName: name } : { host, state, dependency };
}

export function workDependency(status: WorkStatusV1): string {
  if (status.state === 'pending') return 'The launch has not been confirmed. Keep the computer on.';
  if (status.state === 'unknown') return 'Check the current status before turning off the computer.';
  if (status.dependency !== 'required') return 'It is not known whether this task needs the computer.';
  if (status.host === 'paired') return 'You control the paired computer. If it turns off, work there stops.';
  if (status.host === 'local') return 'Keep this computer on while the agent works.';
  return 'The server still needs access to the computer. Keep it on.';
}
