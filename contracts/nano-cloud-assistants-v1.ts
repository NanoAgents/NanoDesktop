/** Fixed entry points for the signed-in desktop shell (ADR-093).
 * The native host maps the destination to a route, verifies the server
 * confirmation and owns the isolated window. No URL or code crosses IPC. */
import type { CloudFamilyV2, HostFenceV1 } from './work-location-v2';
import type { NanoCloudTargetAnswerV1 } from './nano-cloud-cases-v1';

export const NANO_CLOUD_OPEN_ASSISTANT_V1 = 'nano_cloud_open_assistant_v1' as const;
export const ASSISTANT_GRANTS_V1 = {
  new: { id: 'assistantcreate', version: 1 },
  department: { id: 'departmentassistants', version: 1 },
} as const satisfies Record<string, CloudFamilyV2>;

export type AssistantDestinationV1 = keyof typeof ASSISTANT_GRANTS_V1;
export interface NanoCloudAssistantRequestV1 {
  readonly fence: HostFenceV1;
  readonly destination: AssistantDestinationV1;
}

/** Confirms opening only. Creation, testing and publication happen in the window. */
export type NanoCloudAssistantAnswerV1 = NanoCloudTargetAnswerV1;
