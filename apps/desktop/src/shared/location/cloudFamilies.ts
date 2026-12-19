import { NANO_CLOUD_CONTEXT_PROTOCOL_V3 } from '../../../../../contracts/work-location-v1';
import {
  CLOUD_FAMILY_VERSIONS_V2,
  type CloudFamilyIdV2,
  type CloudFamilyV2,
  type CloudLocationContextV2,
  type NanoCloudContextAnswerV2,
} from '../../../../../contracts/work-location-v2';
import { parseCloudLocationContext } from './workLocation';

/** Plain data properties only: guards never execute getters or repair a payload. */
function fields(value: unknown, keys: readonly string[]): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  if (Reflect.ownKeys(value).length !== keys.length) return undefined;
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (property === undefined || !('value' in property)) return undefined;
    result[key] = property.value;
  }
  return result;
}

function parseFamily(value: unknown): CloudFamilyV2 | undefined {
  const entry = fields(value, ['id', 'version']);
  if (entry === undefined || typeof entry.id !== 'string' || !Object.hasOwn(CLOUD_FAMILY_VERSIONS_V2, entry.id)) return undefined;
  const id = entry.id as CloudFamilyIdV2;
  const versions: readonly number[] = CLOUD_FAMILY_VERSIONS_V2[id];
  if (typeof entry.version !== 'number' || !versions.includes(entry.version)) return undefined;
  // `versions` above proves this dependent pair, which TypeScript cannot narrow.
  return Object.freeze({ id, version: entry.version }) as CloudFamilyV2;
}

/** Strict IPC projection; unsupported HTTP declarations must already have been removed by the host. */
export function parseCloudLocationContextV2(value: unknown): CloudLocationContextV2 | undefined {
  const data = fields(value, ['location', 'accountGeneration', 'families', 'custodyStamp']);
  if (data === undefined) return undefined;
  const base = parseCloudLocationContext({
    location: data.location,
    accountGeneration: data.accountGeneration,
    families: [],
    custodyStamp: data.custodyStamp,
  });
  if (base === undefined) return undefined;
  const list = data.families;
  if (!Array.isArray(list) || Object.getPrototypeOf(list) !== Array.prototype || Reflect.ownKeys(list).length !== list.length + 1) return undefined;
  const families: CloudFamilyV2[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < list.length; index += 1) {
    const property = Object.getOwnPropertyDescriptor(list, index);
    const family = property !== undefined && 'value' in property ? parseFamily(property.value) : undefined;
    if (family === undefined) return undefined;
    const key = `${family.id}:${family.version}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    families.push(family);
  }
  if (!seen.has('conversations:1')) return undefined;
  return Object.freeze({
    location: base.location,
    accountGeneration: base.accountGeneration,
    families: Object.freeze(families),
    custodyStamp: base.custodyStamp,
  });
}

/** Context protocol 3 only: an answer of another protocol is another host's and offers no location. */
export function parseNanoCloudContextAnswerV2(value: unknown): NanoCloudContextAnswerV2 | undefined {
  const data = fields(value, ['protocol', 'context']);
  if (data?.protocol !== NANO_CLOUD_CONTEXT_PROTOCOL_V3) return undefined;
  if (data.context === null) return Object.freeze({ protocol: NANO_CLOUD_CONTEXT_PROTOCOL_V3, context: null });
  const context = parseCloudLocationContextV2(data.context);
  return context === undefined ? undefined : Object.freeze({ protocol: NANO_CLOUD_CONTEXT_PROTOCOL_V3, context });
}

/** A declaration for presentation only; callers still go through their owner-bound port. */
export function hasCloudFamily(context: CloudLocationContextV2 | null | undefined, family: CloudFamilyV2): boolean {
  return context?.families.some((candidate) => candidate.id === family.id && candidate.version === family.version) ?? false;
}
