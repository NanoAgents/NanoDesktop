import { WORK_STOP_COMMAND, type StopTurnReceiptV1, type StopTurnRequestV1, type WorkTurnV1 } from '../../../../contracts/work-stop-v1';
import type { WorkspaceSession } from '../../../../contracts/workspace-v15';
import { hostInvoke, hostSupports } from './transport';

const turnId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const phases: readonly WorkTurnV1['phase'][] = ['active', 'stopping', 'completed', 'failed', 'stopped', 'unknown'];
const outcomes: readonly StopTurnReceiptV1['outcome'][] = ['accepted', 'stale', 'unsupported', 'unknown'];

export function validTurn(turn?: WorkTurnV1): turn is WorkTurnV1 {
  return typeof turn?.id === 'string' && turnId.test(turn.id) && phases.includes(turn.phase);
}

export const updateForStop = 'Update the desktop app and remote viewer to stop a specific turn.';
export const staleTurn = 'The active turn changed. Check its status before stopping it.';
export const unknownStop = 'Stop was not confirmed. Check the current status.';

export function stopUnavailable(session: WorkspaceSession | undefined, stale: boolean): string | undefined {
  if (!hostSupports(WORK_STOP_COMMAND) || typeof globalThis.crypto?.randomUUID !== 'function') return updateForStop;
  if (stale) return 'Checking status…';
  if (!session) return staleTurn;
  if (session.status === 'stopping' || session.turnV1?.phase === 'stopping') return 'Stopping…';
  if (session.status !== 'running') return staleTurn;
  if (session.turnV1 === undefined) return 'Check the current status before stopping a turn.';
  if (!validTurn(session.turnV1)) return updateForStop;
  if (session.turnV1.phase !== 'active') return unknownStop;
  return undefined;
}

/** A receipt acknowledges intent. Only a matching native outcome can confirm a stop.
 * Never retry an uncertain command or fall back to a session-wide interrupt. */
export async function stopWorkTurn(sessionId: string, target: string): Promise<StopTurnReceiptV1['outcome']> {
  if (!hostSupports(WORK_STOP_COMMAND) || typeof globalThis.crypto?.randomUUID !== 'function') return 'unsupported';
  if (!turnId.test(target)) return 'stale';
  const request: StopTurnRequestV1 = { sessionId, turnId: target, commandId: crypto.randomUUID() };
  try {
    const receipt = await hostInvoke<StopTurnReceiptV1>(WORK_STOP_COMMAND, { request });
    if (receipt?.protocol === 1 && receipt.sessionId === sessionId && receipt.turnId === target
      && receipt.commandId === request.commandId && outcomes.includes(receipt.outcome)) return receipt.outcome;
  } catch {
    // Loss of transport cannot distinguish a refused request from a lost reply.
  }
  return 'unknown';
}
