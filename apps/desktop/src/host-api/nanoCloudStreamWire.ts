/**
 * The WebView side of the consumer-driven stream transport of the Nano cloud
 * conversations family (ADR-084 decision 10, contracts/nano-cloud-v2.ts):
 * strict decoders of the v2 stream answers and refusals, and the one new
 * request. Pure: no Svelte state, transport, timers, storage or network.
 *
 * v2 changes only the stream transport. Its send, reconnect and close requests
 * are the v1 requests, built by `nanoCloudWire.ts`; its answers are the v1
 * outcomes with `protocol: 2`, decoded here by checking the v2 envelope and
 * handing the rest to the strict v1 decoders unchanged. A read answer carries
 * one v1 stream frame, decoded by the v1 frame rules. So a v2 answer is
 * exactly as strict as its v1 counterpart, and neither protocol's decoder takes
 * the other's answer (the fixture's `compatibility` vectors).
 */
import {
  NANO_CLOUD_COMMANDS_V2,
  NANO_CLOUD_STREAM_PROTOCOL,
  type NanoCloudCloseStreamAnswerV2,
  type NanoCloudErrorCodeV2,
  type NanoCloudErrorV2,
  type NanoCloudReadStreamAnswerV2,
  type NanoCloudReadStreamRequestV2,
  type NanoCloudSendAnswerV2,
  type NanoCloudTurnEventsAnswerV2,
} from '../../../../contracts/nano-cloud-v2';
import { NANO_CLOUD_PROTOCOL, isNanoCloudBlank } from '../../../../contracts/nano-cloud-v1';
import type { HostFenceV1, RequestFenceV1 } from '../../../../contracts/work-location-v1';
import { hostPart } from '../shared/location/workLocation';
import { decodeNanoCloudAnswer, decodeNanoCloudError, decodeNanoCloudStreamEvent } from './nanoCloudWire';

export type * from '../../../../contracts/nano-cloud-v2';
export { NANO_CLOUD_COMMANDS_V2, NANO_CLOUD_STREAM_PROTOCOL } from '../../../../contracts/nano-cloud-v2';

type Fields = Readonly<Record<string, unknown>>;

/** The values of a plain object with exactly `keys` as own data properties, else undefined (as in nanoCloudWire.ts). */
function exact(value: unknown, keys: readonly string[]): Fields | undefined {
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

/** The own data property names of a plain object, else undefined. */
function ownKeys(value: unknown): readonly string[] | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const keys = Reflect.ownKeys(value);
  return keys.every((key) => typeof key === 'string') ? (keys as string[]) : undefined;
}

/** What each v2 stream command answers. */
export interface NanoCloudStreamAnswersV2 {
  readonly send: NanoCloudSendAnswerV2;
  readonly turnEvents: NanoCloudTurnEventsAnswerV2;
  readonly readStream: NanoCloudReadStreamAnswerV2;
  readonly closeStream: NanoCloudCloseStreamAnswerV2;
}

export type NanoCloudStreamCommandV2 = keyof NanoCloudStreamAnswersV2;

/**
 * A v1 answer of `command` with `protocol: 2`: the envelope is checked here
 * (a plain object of own data properties with `protocol` exactly 2), every
 * other field by the v1 decoder of that command, read once each.
 */
function asV1<C extends 'send' | 'turnEvents' | 'closeStream'>(command: C, value: unknown) {
  const keys = ownKeys(value);
  if (keys === undefined || !keys.includes('protocol')) return undefined;
  const fields = exact(value, keys);
  if (fields === undefined || fields.protocol !== NANO_CLOUD_STREAM_PROTOCOL) return undefined;
  const decoded = decodeNanoCloudAnswer(command, { ...fields, protocol: NANO_CLOUD_PROTOCOL });
  return decoded === undefined ? undefined : Object.freeze({ ...decoded, protocol: NANO_CLOUD_STREAM_PROTOCOL });
}

function decodeReadStream(value: unknown): NanoCloudReadStreamAnswerV2 | undefined {
  const notOpen = exact(value, ['protocol', 'fence', 'streamId', 'outcome']);
  if (notOpen !== undefined) {
    if (notOpen.protocol !== NANO_CLOUD_STREAM_PROTOCOL || notOpen.outcome !== 'not-open') return undefined;
    // The v1 event decoder checks the fence and the stream id with a frame that cannot fail.
    const checked = decodeNanoCloudStreamEvent({
      protocol: NANO_CLOUD_PROTOCOL,
      fence: notOpen.fence,
      streamId: notOpen.streamId,
      turnId: '0'.repeat(32),
      frame: { type: 'end', end: { reason: 'closed' }, cursor: 0 },
    });
    return checked === undefined
      ? undefined
      : Object.freeze({ protocol: NANO_CLOUD_STREAM_PROTOCOL, fence: checked.fence, streamId: checked.streamId, outcome: 'not-open' as const });
  }
  const frame = exact(value, ['protocol', 'fence', 'streamId', 'outcome', 'turnId', 'frame']);
  if (frame === undefined || frame.protocol !== NANO_CLOUD_STREAM_PROTOCOL || frame.outcome !== 'frame') return undefined;
  const event = decodeNanoCloudStreamEvent({
    protocol: NANO_CLOUD_PROTOCOL,
    fence: frame.fence,
    streamId: frame.streamId,
    turnId: frame.turnId,
    frame: frame.frame,
  });
  return event === undefined
    ? undefined
    : Object.freeze({
        protocol: NANO_CLOUD_STREAM_PROTOCOL,
        fence: event.fence,
        streamId: event.streamId,
        outcome: 'frame' as const,
        turnId: event.turnId,
        frame: event.frame,
      });
}

const DECODERS: { readonly [C in NanoCloudStreamCommandV2]: (value: unknown) => NanoCloudStreamAnswersV2[C] | undefined } = {
  send: (value) => asV1('send', value) as NanoCloudSendAnswerV2 | undefined,
  turnEvents: (value) => asV1('turnEvents', value) as NanoCloudTurnEventsAnswerV2 | undefined,
  readStream: decodeReadStream,
  closeStream: (value) => asV1('closeStream', value) as NanoCloudCloseStreamAnswerV2 | undefined,
};

/** The answer of a v2 stream command, or undefined. Its fence is checked by `acceptNanoCloudFence`. */
export function decodeNanoCloudStreamAnswer<C extends NanoCloudStreamCommandV2>(command: C, value: unknown): NanoCloudStreamAnswersV2[C] | undefined {
  return DECODERS[command](value);
}

/** The `{ code }` of a refused v2 command, or undefined for anything else. */
export function decodeNanoCloudStreamError(value: unknown): NanoCloudErrorV2 | undefined {
  const own = exact(value, ['code']);
  if (own?.code === 'read-pending') return Object.freeze({ code: 'read-pending' satisfies NanoCloudErrorCodeV2 });
  return decodeNanoCloudError(value);
}

/** `nano_cloud_read_stream_v2`: the stream id the host issued under this fence. */
export function nanoCloudReadStreamRequest(fence: RequestFenceV1, streamId: string): NanoCloudReadStreamRequestV2 {
  const host: HostFenceV1 = hostPart(fence);
  if (host.accountGeneration === null) throw new TypeError('A cloud request needs a cloud fence.');
  if (typeof streamId !== 'string' || isNanoCloudBlank(streamId) || /\p{Cs}/u.test(streamId)) {
    throw new TypeError('A stream id is the one the host issued.');
  }
  return Object.freeze({ fence: host, streamId });
}
