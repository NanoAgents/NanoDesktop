import {
  HARNESS_UPDATE_PROTOCOL,
  type HarnessUpdateCommandV1,
  type HarnessUpdateResultV1,
  type HarnessUpdateV1,
} from '../../../../contracts/harness-update-v1';
import type { HarnessKind } from '../../../../contracts/workspace-v15';
import { hostInvoke } from './transport';

/** Client of `harness_update_v1` (ADR-105). Rejections carry the host's message. */
async function run(command: HarnessUpdateCommandV1): Promise<HarnessUpdateResultV1> {
  const result = await hostInvoke<HarnessUpdateResultV1>('harness_update_v1', { command });
  if (result?.protocol !== HARNESS_UPDATE_PROTOCOL) throw new Error('Invalid update answer');
  return result;
}

export async function checkHarnessUpdates(): Promise<HarnessUpdateV1[]> {
  const result = await run({ type: 'check' });
  return result.type === 'checked' ? result.updates : [];
}

export async function updateHarness(harness: HarnessKind): Promise<void> {
  await run({ type: 'update', harness });
}
