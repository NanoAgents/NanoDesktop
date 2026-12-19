import {
  ASSISTANT_GRANTS_V1, NANO_CLOUD_OPEN_ASSISTANT_V1, type AssistantDestinationV1, type NanoCloudAssistantRequestV1,
} from '../../../../contracts/nano-cloud-assistants-v1';
import {
  BUSINESS_SECTION_GRANTS_V1, NANO_CLOUD_OPEN_BUSINESS_SECTION_V1, type BusinessSectionV1,
  type NanoCloudBusinessSectionRequestV1,
} from '../../../../contracts/nano-cloud-business-sections-v1';
import type { CloudLocationContextV2, RequestFenceV1 } from '../../../../contracts/work-location-v2';
import { hasCloudFamily } from '../shared/location/cloudFamilies';
import { hostFence, sameHostFence } from '../shared/location/workLocation';
import { acceptNanoCloudFence, cloudFields, nanoCloudFencedRequest } from './nanoCloudWire';
import { NanoCloudOperationError, nanoCloudError } from './nanoCloudErrors';
import { hostInvoke, hostRemote, type HostInvoke } from './transport';

export type CloudShortcut = AssistantDestinationV1 | BusinessSectionV1;

function isCompanySection(destination: CloudShortcut): destination is BusinessSectionV1 {
  return Object.hasOwn(BUSINESS_SECTION_GRANTS_V1, destination);
}

/** Bound to a single declaration. A changed context retires its owner, even for A → B → A. */
export function cloudShortcutClient(
  context: CloudLocationContextV2,
  current: () => RequestFenceV1 | undefined,
  invoke: HostInvoke = hostInvoke,
) {
  const expected = hostFence(context.location, context.accountGeneration, context.custodyStamp);
  function allows(destination: CloudShortcut): boolean {
    if (hostRemote || typeof destination !== 'string') return false;
    if (isCompanySection(destination)) {
      return hasCloudFamily(context, { id: 'business', version: 1 })
        && hasCloudFamily(context, BUSINESS_SECTION_GRANTS_V1[destination]);
    }
    return Object.hasOwn(ASSISTANT_GRANTS_V1, destination) && hasCloudFamily(context, ASSISTANT_GRANTS_V1[destination]);
  }

  async function open(destination: CloudShortcut): Promise<void> {
    const issued = current();
    if (!issued || !sameHostFence(expected, issued)) throw new NanoCloudOperationError('stale-fence');
    if (!allows(destination)) throw new NanoCloudOperationError('feature-unavailable');
    const payload = nanoCloudFencedRequest(issued);
    let raw: unknown;
    try {
      if (isCompanySection(destination)) {
        const request: NanoCloudBusinessSectionRequestV1 = { ...payload, destination };
        raw = await invoke<unknown>(NANO_CLOUD_OPEN_BUSINESS_SECTION_V1, { request });
      } else {
        const request: NanoCloudAssistantRequestV1 = { ...payload, destination };
        raw = await invoke<unknown>(NANO_CLOUD_OPEN_ASSISTANT_V1, { request });
      }
    } catch (error) {
      throw nanoCloudError(error);
    }
    const result = cloudFields(raw, ['protocol', 'fence']);
    if (result?.protocol !== 1) throw new NanoCloudOperationError('invalid-answer');
    if (!acceptNanoCloudFence(current(), issued, result.fence)) throw new NanoCloudOperationError('stale-fence');
  }

  return { allows, open };
}
