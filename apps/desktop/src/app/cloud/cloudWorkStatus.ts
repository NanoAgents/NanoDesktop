import type { WorkStatusV1 } from '../../../../../contracts/work-status-v1';
import type { CloudTurnStatus } from './cloudConversations.svelte';

/** Server chat transport alone cannot certify that the computer may shut down. */
export function cloudWorkStatus(turn: CloudTurnStatus | undefined): WorkStatusV1 {
  const state: WorkStatusV1['state'] = !turn ? 'idle'
    : turn.stopped ? 'stopped'
    : turn.failed ? 'failed'
    : turn.stopping ? 'stopping'
    : turn.waiting ? 'waiting'
    : turn.phase === 'sending' ? 'pending'
    : turn.phase === 'streaming' ? 'running'
    : turn.phase === 'finished' ? 'idle'
    : 'unknown';
  return { host: 'managed', state, dependency: 'unknown' };
}
