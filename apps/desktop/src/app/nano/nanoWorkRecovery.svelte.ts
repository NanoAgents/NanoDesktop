import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import type { NanoExecutionRecoveryV1 } from '../../../../../contracts/nano-execution-ui-v1';
import type { WorkspaceSession } from '../../../../../contracts/workspace-v15';
/** The host client loads with its first use, not with the first paint. */
const loadExecution = () => import('../../host-api/nanoExecutionClient');

export function isNativeWorkHarness(harness: WorkspaceSession['harness'] | undefined): boolean {
  return harness === 'claude-code' || harness === 'codex' || harness === 'acp:antigravity';
}

export const NANO_WORK_STATUS_COPY: Readonly<Record<NanoExecutionRecoveryV1['state'], string>> = {
  'waiting-for-activation': 'Paused here. Destination confirmation is still pending.',
  moved: 'Transfer confirmed. Check the run on the destination device.',
};

const saved = new SvelteMap<string, NanoExecutionRecoveryV1 | null>();
const reads = new Map<string, Promise<NanoExecutionRecoveryV1 | null>>();
const unconfirmed = new SvelteSet<string>();

/** Only a visible chat pane or an explicitly opened move dialog reads the local journal. */
export const nanoWorkRecovery = {
  get: (id: string) => saved.get(id),
  // A pending or failed read cannot confirm a previous "no transfer" result.
  confirmed: (id: string) => unconfirmed.has(id) ? undefined : saved.get(id),
  load(id: string): Promise<NanoExecutionRecoveryV1 | null> {
    const pending = reads.get(id);
    if (pending) return pending;
    unconfirmed.add(id);
    const read = loadExecution().then(({ nanoExecution }) => nanoExecution.recovery(id)).then((value) => {
      if (reads.get(id) !== read) return saved.get(id) ?? null;
      saved.set(id, value);
      unconfirmed.delete(id);
      return value;
    }).finally(() => {
      if (reads.get(id) === read) reads.delete(id);
    });
    reads.set(id, read);
    return read;
  },
  update(id: string, value: NanoExecutionRecoveryV1 | null): void {
    reads.delete(id);
    unconfirmed.delete(id);
    saved.set(id, value);
  },
};
