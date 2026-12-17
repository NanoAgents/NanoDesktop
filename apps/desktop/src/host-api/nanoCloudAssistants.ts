import {
  ASSISTANT_GRANTS_V1, NANO_CLOUD_OPEN_ASSISTANT_V1, type AssistantDestinationV1, type NanoCloudAssistantRequestV1,
} from '../../../../contracts/nano-cloud-assistants-v1';
import type { CloudLocationContextV2, RequestFenceV1 } from '../../../../contracts/work-location-v2';
import { hasCloudFamily } from '../shared/location/cloudFamilies';
import { hostFence, sameHostFence } from '../shared/location/workLocation';
import { acceptNanoCloudFence, cloudFields, nanoCloudFencedRequest } from './nanoCloudWire';
import { NanoCloudOperationError, nanoCloudError } from './nanoCloudErrors';
import { hostInvoke, hostRemote, type HostInvoke } from './transport';

/** Bound to a single declaration. A changed context retires its owner, even for A → B → A. */
export function cloudAssistantClient(
  context: CloudLocationContextV2,
  current: () => RequestFenceV1 | undefined,
  invoke: HostInvoke = hostInvoke,
) {
  const expected = hostFence(context.location, context.accountGeneration);
  const allows = (destination: AssistantDestinationV1) => !hostRemote && typeof destination === 'string'
    && Object.hasOwn(ASSISTANT_GRANTS_V1, destination) && hasCloudFamily(context, ASSISTANT_GRANTS_V1[destination]);

  async function open(destination: AssistantDestinationV1): Promise<void> {
    const issued = current();
    if (!issued || !sameHostFence(expected, issued)) throw new NanoCloudOperationError('stale-fence');
    if (!allows(destination)) throw new NanoCloudOperationError('feature-unavailable');
    const request: NanoCloudAssistantRequestV1 = { ...nanoCloudFencedRequest(issued), destination };
    let raw: unknown;
    try {
      raw = await invoke<unknown>(NANO_CLOUD_OPEN_ASSISTANT_V1, { request });
    } catch (error) {
      throw nanoCloudError(error);
    }
    const result = cloudFields(raw, ['protocol', 'fence']);
    if (result?.protocol !== 1) throw new NanoCloudOperationError('invalid-answer');
    if (!acceptNanoCloudFence(current(), issued, result.fence)) throw new NanoCloudOperationError('stale-fence');
  }

  return { allows, open };
}
