/**
 * Additive cloud-family discovery (ADR-084).
 *
 * The v1 location identity, stable storage key and local fence are unchanged.
 * `nano_cloud_context_v1` continues to return its v1 projection, containing
 * only conversations version 1. A new client asks `nano_cloud_context_v2` for
 * the families it can actually use. Neither command authorizes an operation.
 * Both answer context protocol 3 (`NANO_CLOUD_CONTEXT_PROTOCOL_V3`,
 * work-location-v1.ts) with the same host `custodyStamp` for one custody.
 *
 * The HTTP context keeps conversations v1 and may add family/version pairs.
 * The Rust host intersects that declaration with implementations registered in
 * this build, under the same account custody and location epoch as v1. Unknown
 * HTTP pairs are ignored; duplicate pairs invalidate the context. An operation
 * requires its pair before making any request, then applies its normal owner,
 * entitlement and resource policy. Advertising a family does not promise that
 * a particular run, tool, model or write operation is permitted.
 *
 * This catalog names the families of the unified-shell registry. A catalog
 * entry alone never registers, advertises or enables an implementation. A
 * family is registered only when every operation in its version is wired.
 * Local execution and connected-device discovery have their own host policy;
 * they are never inferred from these cloud declarations.
 *
 * `businessbookmark` 1 is the personal "continue from this line" mark of a
 * business/2 report (`nano-cloud-cases-v2.ts`). `businesswork` 1 is regular
 * organization work cases without CSV (`nano-cloud-work-cases-v1.ts`). The
 * host offers either only together with business 2. `businesssources` 1 is
 * the search, check and opening of confirmed company sources from an open
 * case (`nano-cloud-sources-v1.ts`); the host also offers it only with
 * business 2. It is independent of the navigation family `businessknowledge` 1.
 */
import type {
  CloudWorkLocationV1,
  HostFenceV1,
  LocationKeyV1,
  RequestFenceV1,
  WorkLocationV1,
} from './work-location-v1';

export type { CloudWorkLocationV1, HostFenceV1, LocationKeyV1, RequestFenceV1, WorkLocationV1 };

export const NANO_CLOUD_CONTEXT_COMMAND_V2 = 'nano_cloud_context_v2' as const;
/** The answer protocol of `nano_cloud_context_v2` before custody stamps; refused since context protocol 3. */
export const NANO_CLOUD_CONTEXT_PROTOCOL_V2 = 2 as const;

export const CLOUD_FAMILY_VERSIONS_V2 = {
  conversations: [1, 2],
  business: [1, 2],
  businessbookmark: [1],
  businesswork: [1],
  graphs: [1],
  graphpage: [1],
  personas: [1],
  assistantcreate: [1],
  departmentassistants: [1],
  businessknowledge: [1],
  businesssources: [1],
  businessforms: [1],
  businesspeople: [1],
  businessusage: [1],
  businessdevices: [1],
  businessaudit: [1],
  workcatalog: [1],
  files: [1],
  results: [1],
  documents: [1],
  publications: [1],
  collaboration: [1],
  automation: [1, 2],
  skills: [1],
  memory: [1],
  integrations: [1],
  channels: [1],
  sites: [1],
  activity: [1],
  screen: [1],
  terminal: [1],
  voice: [1],
} as const;

export type CloudFamilyIdV2 = keyof typeof CLOUD_FAMILY_VERSIONS_V2;
export type CloudFamilyV2 = {
  [Id in CloudFamilyIdV2]: {
    readonly id: Id;
    readonly version: (typeof CLOUD_FAMILY_VERSIONS_V2)[Id][number];
  };
}[CloudFamilyIdV2];

export interface CloudLocationContextV2 {
  readonly location: CloudWorkLocationV1;
  readonly accountGeneration: number;
  /** Each pair once, including conversations v1. Both conversation versions may be present. */
  readonly families: readonly CloudFamilyV2[];
  /** Opaque 128-bit base64url custody stamp matching v1 for this location custody. Local IPC only. */
  readonly custodyStamp: string;
}

/** No credential, header, endpoint or selected JavaScript identity is returned. */
export interface NanoCloudContextAnswerV2 {
  /** Context protocol 3; any other value is an incompatible host. */
  readonly protocol: 3;
  /** Absent under precisely the same custody/availability rules as context v1. */
  readonly context: CloudLocationContextV2 | null;
}
