/** Opt-in workcatalog@1. Older hosts and servers keep using their v1/v2 lists. */
import type { NanoCloudScheduleV1 } from './nano-cloud-catalog-v1';
import type { NanoCloudGraphScheduleV2 } from './nano-cloud-schedules-v2';
import type { CloudFamilyV2, HostFenceV1 } from './work-location-v2';

export const NANO_CLOUD_SCHEDULES_V3 = 'nano_cloud_schedules_v3' as const;
export const NANO_CLOUD_OPEN_CATALOG_V1 = 'nano_cloud_open_catalog_v1' as const;
export const CATALOG_PAGE_GRANTS = {
  skills: { id: 'skills', version: 1 },
  tasks: { id: 'automation', version: 1 },
  schedule: { id: 'automation', version: 1 },
  graphs: { id: 'automation', version: 2 },
} as const satisfies Record<string, CloudFamilyV2>;
/** Allows opening the cloud graphs page when schedules (`automation@2`) are disabled. */
export const CATALOG_GRAPHS_FALLBACK_GRANT: CloudFamilyV2 = { id: 'graphpage', version: 1 };

export type CatalogDestinationV1 = keyof typeof CATALOG_PAGE_GRANTS;
export interface NanoCloudCatalogRequestV1 {
  readonly fence: HostFenceV1;
  readonly destination: CatalogDestinationV1;
}

export interface NanoCloudScheduleV3 extends NanoCloudScheduleV1 {
  /** A previous outcome says nothing about whether the rule is enabled. */
  readonly lastRunFailed: boolean | null;
}

export interface NanoCloudSchedulesAnswerV3 {
  readonly protocol: 3;
  readonly fence: HostFenceV1;
  readonly items: readonly NanoCloudScheduleV3[];
  /** Only a separately admitted automation@2 owner can read graph schedules. */
  readonly graphSchedules: readonly NanoCloudGraphScheduleV2[] | null;
}
