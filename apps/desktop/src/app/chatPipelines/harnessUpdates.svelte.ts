import type { HarnessUpdateV1 } from '../../../../../contracts/harness-update-v1';
import type { HarnessKind } from '../../../../../contracts/workspace-v15';
import { forgetHarnessCatalogs } from '../../host-api/harnessModels';
import { checkHarnessUpdates, updateHarness } from '../../host-api/harnessUpdate';

const CHECK_AGAIN_MS = 60 * 60 * 1000;

/** Newer harness releases, asked for when the harness picker opens (ADR-105). */
class HarnessUpdates {
  available = $state<HarnessUpdateV1[]>([]);
  busy = $state<HarnessKind | ''>('');
  error = $state('');
  #checkedAt = 0;

  of(harness: HarnessKind): HarnessUpdateV1 | undefined {
    return this.available.find((item) => item.harness === harness);
  }

  async check(): Promise<void> {
    if (Date.now() - this.#checkedAt < CHECK_AGAIN_MS) return;
    this.#checkedAt = Date.now();
    try {
      this.available = await checkHarnessUpdates();
    } catch {
      // Safe mode or no network: nothing is offered; the next opening asks again.
      this.#checkedAt = 0;
    }
  }

  async install(harness: HarnessKind): Promise<void> {
    if (this.busy) return;
    this.busy = harness;
    this.error = '';
    try {
      await updateHarness(harness);
      this.available = this.available.filter((item) => item.harness !== harness);
      // The new CLI lists its own models.
      forgetHarnessCatalogs(harness);
    } catch (cause) {
      const message = (cause as { message?: unknown } | null)?.message;
      this.error = typeof message === 'string' ? message : 'The update failed.';
    } finally {
      this.busy = '';
    }
  }
}

export const harnessUpdates = new HarnessUpdates();
