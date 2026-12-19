import type { CloudFamilyV2, HostFenceV1 } from './work-location-v2';
import type { NanoCloudTargetAnswerV1 } from './nano-cloud-cases-v1';

/** Each link requires business@1 plus its own declaration. No URL, member, role or session data. */
export const NANO_CLOUD_OPEN_BUSINESS_SECTION_V1 = 'nano_cloud_open_business_section_v1' as const;
export const BUSINESS_SECTION_GRANTS_V1 = {
  knowledge: { id: 'businessknowledge', version: 1 },
  forms: { id: 'businessforms', version: 1 },
  people: { id: 'businesspeople', version: 1 },
  usage: { id: 'businessusage', version: 1 },
  devices: { id: 'businessdevices', version: 1 },
  audit: { id: 'businessaudit', version: 1 },
} as const satisfies Record<string, CloudFamilyV2>;

export type BusinessSectionV1 = keyof typeof BUSINESS_SECTION_GRANTS_V1;
export interface NanoCloudBusinessSectionRequestV1 {
  readonly fence: HostFenceV1;
  readonly destination: BusinessSectionV1;
}

export type NanoCloudBusinessSectionAnswerV1 = NanoCloudTargetAnswerV1;
