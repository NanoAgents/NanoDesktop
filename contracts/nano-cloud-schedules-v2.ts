/**
 * Cloud schedule listings from the active desktop account. The v2 command
 * requires automation@2 and presents both sources in a single fenced read.
 * The runtime job API and the local orchestration calendar are unchanged.
 */
import type { NanoCloudScheduleV1 } from './nano-cloud-catalog-v1';
import type { HostFenceV1 } from './work-location-v1';

export const NANO_CLOUD_SCHEDULES_V2 = 'nano_cloud_schedules_v2' as const;

export interface NanoCloudGraphScheduleV2 {
  readonly source: 'graph';
  /** Schedule identity and saved graph identity are separate nonempty Guid values. */
  readonly id: string;
  readonly draftId: string;
  readonly draftRevision: number;
  readonly name: string;
  readonly enabled: boolean;
  readonly state: string;
  readonly scheduleKind: 'once' | 'interval';
  readonly intervalMinutes: number | null;
  /** UTC instants, never parsed as local wall time. */
  readonly runAt: string | null;
  readonly nextRunAt: string | null;
  readonly lastRunAt: string | null;
  readonly timeZone: string | null;
}

export interface NanoCloudSchedulesAnswerV2 {
  readonly protocol: 2;
  readonly fence: HostFenceV1;
  readonly items: readonly NanoCloudScheduleV1[];
  /** A missing or invalid graph projection is unavailable, never a verified empty list. */
  readonly graphSchedules: readonly NanoCloudGraphScheduleV2[] | null;
}
