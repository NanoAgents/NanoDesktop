import {
  NANO_CLOUD_CONTEXT_COMMAND_V2,
  type CloudLocationContextV2,
} from '../../../../contracts/work-location-v2';
import { parseNanoCloudContextAnswerV2 } from '../shared/location/cloudFamilies';
import { hostRemote, hostInvoke, type HostInvoke } from './transport';

/** Location discovery only. Constructing this port invokes nothing. */
export interface NanoCloudContextClient {
  context(): Promise<CloudLocationContextV2 | null>;
}

export function createNanoCloudContextClient(invoke: HostInvoke): NanoCloudContextClient {
  return {
    async context() {
      if (hostRemote) return null;
      try {
        const answer: unknown = await invoke(NANO_CLOUD_CONTEXT_COMMAND_V2);
        return parseNanoCloudContextAnswerV2(answer)?.context ?? null;
      } catch {
        // An older/unavailable host offers no additional cloud location. No
        // retry or account bootstrap is hidden in a presentation import.
        return null;
      }
    },
  };
}

export const nanoCloudContextHost = createNanoCloudContextClient(hostInvoke);
