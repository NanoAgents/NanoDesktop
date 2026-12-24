import { HARNESS_UPDATE_PROTOCOL, type HarnessUpdateCommandV1, type HarnessUpdateResultV1 } from '../../../../../contracts/harness-update-v1';
import type { LabEventBus } from './labBus';
import type { LabHandlers } from './labHandlers';
import type { LabState } from './labState';

/**
 * UI Lab fake of `harness_update_v1` (ADR-105): the Lab's Claude Code has one
 * newer release; nothing is installed. Safe mode refuses both commands.
 */
const LATEST = '99.0.0';

export function harnessUpdateHandlers(state: LabState, bus: LabEventBus): LabHandlers {
  const outdated = () => state.harnesses.find((item) => item.kind === 'claude-code' && item.installed && item.version && item.version !== LATEST);
  return {
    harness_update_v1: (args): HarnessUpdateResultV1 => {
      const command = args.command as HarnessUpdateCommandV1 | undefined;
      if (state.safeMode) throw { code: 'SAFE_MODE', message: 'Safe mode is on: nothing is installed.', recoverable: true };
      const item = outdated();
      if (command?.type === 'check') {
        return { protocol: HARNESS_UPDATE_PROTOCOL, type: 'checked', updates: item?.version ? [{ harness: item.kind, installed: item.version, latest: LATEST }] : [] };
      }
      if (command?.type === 'update' && item && command.harness === item.kind) {
        item.version = LATEST;
        bus.emit('piui://harness-registry-v1', { protocol: 1, revision: 0 });
        return { protocol: HARNESS_UPDATE_PROTOCOL, type: 'updated', harness: item.kind };
      }
      throw { code: 'NOT_SUPPORTED', message: 'Nano Desktop cannot update this harness.', recoverable: true };
    },
  };
}
