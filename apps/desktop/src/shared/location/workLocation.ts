/**
 * Work locations in the WebView (ADR-084, contracts/work-location-v1.ts):
 * strict guards for what the host reports, request fences, the locations the
 * shell may offer, memory for account-scoped state and the presentation
 * identity of a cloud conversation.
 *
 * Pure: no Svelte state, transport, persistence, timers or network. It imports
 * only from `contracts/`, so the shared browser bundles of `packages/nano-ui`
 * may contain it.
 */
import type { ConversationIdentity } from '../../../../../contracts/conversation-presentation-v1';
import type { NanoAccountStateV1 } from '../../../../../contracts/nano-account-v1';
import {
  CUSTODY_STAMP_RE_V1,
  LOCAL_LOCATION_KEY_V1,
  workLocationKeyV1,
  type CloudFamilyIdV1,
  type CloudFamilyV1,
  type CloudLocationContextV1,
  type CloudWorkLocationV1,
  type HostFenceV1,
  type LocalWorkLocationV1,
  type LocationKeyV1,
  type RequestFenceV1,
  type WorkLocationV1,
} from '../../../../../contracts/work-location-v1';

export const LOCAL_LOCATION: LocalWorkLocationV1 = Object.freeze({ kind: 'local' });

/** Every family v1 names, with the only version it defines; an added id fails to compile here. */
const FAMILY_VERSIONS: { readonly [Id in CloudFamilyIdV1]: CloudFamilyV1['version'] } = { conversations: 1 };

/** The host's identifiers are Rust strings: they never contain a lone UTF-16 surrogate. */
const LONE_SURROGATE = /\p{Cs}/u;

const NULL_RULE = 'The local location has no account generation or custody stamp and a cloud location always has both.';

const isId = (value: unknown): value is string => typeof value === 'string' && value !== '' && !LONE_SURROGATE.test(value);

const isGeneration = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** Exact wire shape of a host-issued 128-bit base64url custody stamp (22 ASCII chars, no padding). */
export const isCustodyStamp = (value: unknown): value is string => typeof value === 'string' && CUSTODY_STAMP_RE_V1.test(value);

/** The values of a plain object that has exactly `keys` as own data properties, else undefined. */
function exact(value: unknown, keys: readonly string[]): Readonly<Record<string, unknown>> | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  if (Reflect.ownKeys(value).length !== keys.length) return undefined;
  const fields: Record<string, unknown> = {};
  for (const key of keys) {
    const property = Object.getOwnPropertyDescriptor(value, key);
    // Each value is read once: an accessor could answer differently on every read.
    if (property === undefined || !('value' in property)) return undefined;
    fields[key] = property.value;
  }
  return fields;
}

// ---- guards ---------------------------------------------------------------

/** A work location from an untrusted value, or undefined. Nothing is repaired. */
export function parseWorkLocation(value: unknown): WorkLocationV1 | undefined {
  const local = exact(value, ['kind']);
  if (local !== undefined) return local.kind === 'local' ? LOCAL_LOCATION : undefined;
  const cloud = exact(value, ['kind', 'accountId', 'workspaceId', 'profileId']);
  if (cloud === undefined) return undefined;
  const { kind, accountId, workspaceId, profileId } = cloud;
  return kind === 'cloud' && isId(accountId) && isId(workspaceId) && isId(profileId)
    ? Object.freeze({ kind, accountId, workspaceId, profileId })
    : undefined;
}

function parseFamilies(value: unknown): readonly CloudFamilyV1[] | undefined {
  // A dense array without other properties has exactly its indices and `length`.
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype
    || Reflect.ownKeys(value).length !== value.length + 1) return undefined;
  const families: CloudFamilyV1[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const property = Object.getOwnPropertyDescriptor(value, index);
    const family = property !== undefined && 'value' in property ? exact(property.value, ['id', 'version']) : undefined;
    if (family === undefined) return undefined;
    const { id, version } = family;
    if (typeof id !== 'string' || !Object.hasOwn(FAMILY_VERSIONS, id)) return undefined;
    const known = id as CloudFamilyIdV1;
    if (FAMILY_VERSIONS[known] !== version || families.some((item) => item.id === known)) return undefined;
    families.push(Object.freeze({ id: known, version: FAMILY_VERSIONS[known] }));
  }
  return Object.freeze(families);
}

/**
 * The cloud location context of an untrusted host answer, or undefined. An
 * unknown family id or version, a repeated family or any other deviation
 * refuses the whole payload: nothing of it is offered.
 */
export function parseCloudLocationContext(value: unknown): CloudLocationContextV1 | undefined {
  const context = exact(value, ['location', 'accountGeneration', 'families', 'custodyStamp']);
  if (context === undefined) return undefined;
  const location = parseWorkLocation(context.location);
  const families = parseFamilies(context.families);
  const { accountGeneration, custodyStamp } = context;
  return location?.kind === 'cloud' && isGeneration(accountGeneration) && families !== undefined && isCustodyStamp(custodyStamp)
    ? Object.freeze({ location, accountGeneration, families, custodyStamp })
    : undefined;
}

// ---- fences ---------------------------------------------------------------

/** The location a key names, when it is the canonical key of a valid location. */
function locationOfKey(key: unknown): WorkLocationV1 | undefined {
  if (key === LOCAL_LOCATION_KEY_V1) return LOCAL_LOCATION;
  if (typeof key !== 'string') return undefined;
  let parts: unknown;
  try {
    parts = JSON.parse(key);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parts) || parts.length !== 4 || parts[0] !== 'cloud') return undefined;
  const location = parseWorkLocation({ kind: 'cloud', accountId: parts[1], workspaceId: parts[2], profileId: parts[3] });
  return location !== undefined && workLocationKeyV1(location) === key ? location : undefined;
}

function validHostFence(fence: HostFenceV1): boolean {
  const location = locationOfKey(fence.location);
  if (location === undefined) return false;
  return location.kind === 'local'
    ? fence.accountGeneration === null && fence.custodyStamp === undefined
    : isGeneration(fence.accountGeneration) && isCustodyStamp(fence.custodyStamp);
}

/** The part of a fence the host verifies. Local has neither generation nor stamp; cloud always has both. */
export function hostFence(location: WorkLocationV1, accountGeneration: number | null, custodyStamp?: string): HostFenceV1 {
  const checked = parseWorkLocation(location);
  if (checked === undefined) throw new TypeError('A fence needs a valid work location.');
  if (checked.kind === 'local') {
    if (accountGeneration !== null || custodyStamp !== undefined) throw new TypeError(NULL_RULE);
    return Object.freeze({ location: workLocationKeyV1(checked), accountGeneration: null });
  }
  if (!isGeneration(accountGeneration) || !isCustodyStamp(custodyStamp)) throw new TypeError(NULL_RULE);
  return Object.freeze({ location: workLocationKeyV1(checked), accountGeneration, custodyStamp });
}

/** A request fence: the host part and the generation of the presentation owner that issues the request. */
export function requestFence(host: HostFenceV1, ownerGeneration: number): RequestFenceV1 {
  if (!validHostFence(host)) throw new TypeError(NULL_RULE);
  if (!isGeneration(ownerGeneration)) throw new TypeError('An owner generation is a non-negative safe integer.');
  if (host.accountGeneration === null) {
    return Object.freeze({ location: host.location, accountGeneration: null, ownerGeneration });
  }
  if (!isCustodyStamp(host.custodyStamp)) throw new TypeError(NULL_RULE);
  return Object.freeze({ location: host.location, accountGeneration: host.accountGeneration, custodyStamp: host.custodyStamp, ownerGeneration });
}

/** Exactly the host part of a fence, as a command sends it: the owner generation never leaves the WebView. */
export function hostPart(fence: HostFenceV1): HostFenceV1 {
  if (!validHostFence(fence)) throw new TypeError(NULL_RULE);
  if (fence.accountGeneration === null) {
    return Object.freeze({ location: fence.location, accountGeneration: null });
  }
  if (!isCustodyStamp(fence.custodyStamp)) throw new TypeError(NULL_RULE);
  return Object.freeze({ location: fence.location, accountGeneration: fence.accountGeneration, custodyStamp: fence.custodyStamp });
}

/** Equal location, account generation and custody stamp; an owner generation is not compared. */
export function sameHostFence(a: HostFenceV1, b: HostFenceV1): boolean {
  return a.location === b.location && a.accountGeneration === b.accountGeneration && a.custodyStamp === b.custodyStamp;
}

export function sameRequestFence(a: RequestFenceV1, b: RequestFenceV1): boolean {
  return sameHostFence(a, b) && a.ownerGeneration === b.ownerGeneration;
}

/**
 * Whether an answer or a stream event may be applied: one rule for both.
 * `issued` is the fence its request was sent under, `echoed` the host fence
 * the host repeated in that answer or event, and `current` the fence of the
 * presentation owner now (undefined when none is bound). It is applied only
 * when all three are equal in every field; otherwise it is dropped and
 * neither shown, stored nor acted on.
 */
export function accepts(current: RequestFenceV1 | undefined, issued: RequestFenceV1, echoed: unknown): boolean {
  if (current === undefined || !validHostFence(issued) || !sameRequestFence(current, issued)) return false;
  if (issued.accountGeneration === null) {
    const echo = exact(echoed, ['location', 'accountGeneration']);
    return echo !== undefined && echo.location === issued.location && echo.accountGeneration === null;
  }
  const echo = exact(echoed, ['location', 'accountGeneration', 'custodyStamp']);
  return echo !== undefined
    && echo.location === issued.location
    && echo.accountGeneration === issued.accountGeneration
    && isCustodyStamp(echo.custodyStamp)
    && echo.custodyStamp === issued.custodyStamp;
}

// ---- availability and capabilities -----------------------------------------

/** What the offered locations depend on; each value is already in the WebView. */
export interface LocationInputs {
  /** The workspace catalog's safe mode. Only `false` permits the cloud. */
  readonly safeMode: boolean;
  /** `NanoAccountStatusV1.state`; undefined before the host status was read. */
  readonly accountState: NanoAccountStateV1 | undefined;
  /** From {@link parseCloudLocationContext}; null when the host reported none. */
  readonly context: CloudLocationContextV1 | null;
}

const LOCAL_ONLY: readonly WorkLocationV1[] = Object.freeze([LOCAL_LOCATION]);

function offeredContext({ safeMode, accountState, context }: LocationInputs): CloudLocationContextV1 | undefined {
  return safeMode === false && accountState === 'signed-in' && context !== null && context.families.length > 0
    ? context
    : undefined;
}

/**
 * The locations the shell may offer, local first. In safe mode, when not
 * signed in, without a host context or when the context declares no family,
 * it is exactly the local location. Computing it reads and requests nothing.
 */
export function availableLocations(inputs: LocationInputs): readonly WorkLocationV1[] {
  const context = offeredContext(inputs);
  return context === undefined ? LOCAL_ONLY : Object.freeze([LOCAL_LOCATION, context.location]);
}

/** The declared cloud family, only while the cloud location is offered. */
export function cloudFamily(inputs: LocationInputs, id: CloudFamilyIdV1): CloudFamilyV1 | undefined {
  return offeredContext(inputs)?.families.find((family) => family.id === id);
}

// ---- account-scoped state ----------------------------------------------------

/**
 * Only local state may persist under this live-fence binding. A process
 * generation alone cannot authorize a stored cloud value after restart.
 * Stable-owner draft storage needs its own fresh authorization before
 * rebinding to a live fence; it is not implemented by this helper (ADR-084).
 */
export function mayPersist(fence: HostFenceV1): boolean {
  return fence.location === LOCAL_LOCATION_KEY_V1 && fence.accountGeneration === null && fence.custodyStamp === undefined;
}

/**
 * Memory for account-scoped values (drafts, cached lists, snapshots), each
 * bound to the host fence (including custody stamp) it was set under. `get`
 * answers a value only under exactly that fence: it stays with its location
 * while the shell shows another one and is not returned once the host
 * rotates the custody stamp. `retire` drops every cloud value of another
 * account generation; local values are never retired.
 */
export class FencedValues<T> {
  private readonly entries = new Map<string, { readonly fence: HostFenceV1; readonly value: T }>();

  set(fence: HostFenceV1, key: string, value: T): void {
    const bound = hostPart(fence);
    this.entries.set(JSON.stringify([bound.location, key]), { fence: bound, value });
  }

  get(current: HostFenceV1 | undefined, key: string): T | undefined {
    if (current === undefined) return undefined;
    const entry = this.entries.get(JSON.stringify([current.location, key]));
    return entry !== undefined && sameHostFence(entry.fence, current) ? entry.value : undefined;
  }

  /** Removes the value only when it is bound to exactly this fence. */
  delete(fence: HostFenceV1, key: string): void {
    const slot = JSON.stringify([fence.location, key]);
    const entry = this.entries.get(slot);
    if (entry !== undefined && sameHostFence(entry.fence, fence)) this.entries.delete(slot);
  }

  /** Keeps local values and the cloud values of `accountGeneration`; `null` keeps no cloud value. */
  retire(accountGeneration: number | null): void {
    for (const [slot, entry] of this.entries) {
      if (entry.fence.accountGeneration !== null && entry.fence.accountGeneration !== accountGeneration) this.entries.delete(slot);
    }
  }
}

// ---- conversation identity ---------------------------------------------------

/**
 * The presentation identity of a cloud conversation (ADR-084): `scopeId` is
 * the location key and `sessionId` the server's session id, so equal server
 * session ids of different accounts, workspaces or profiles never share a
 * conversation key. A local conversation keeps location `native` and its
 * existing scope.
 */
export function cloudConversationIdentity(location: CloudWorkLocationV1, sessionId: string): ConversationIdentity {
  const checked = parseWorkLocation(location);
  if (checked?.kind !== 'cloud' || !isId(sessionId)) throw new TypeError('A cloud conversation needs its cloud location and server session id.');
  return { location: 'cloud', scopeId: workLocationKeyV1(checked), sessionId };
}

/** The location that owns a conversation, or undefined when its scope is not a cloud location key. */
export function conversationLocationKey(identity: ConversationIdentity): LocationKeyV1 | undefined {
  if (identity.location === 'native') return LOCAL_LOCATION_KEY_V1;
  return identity.location === 'cloud' && locationOfKey(identity.scopeId)?.kind === 'cloud' ? identity.scopeId : undefined;
}
