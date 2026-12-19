import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import fixture from '../../../../contracts/fixtures/unified-shell/nano-cloud-streams-v2.json';
import v1Fixture from '../../../../contracts/fixtures/unified-shell/nano-cloud-conversations-v1.json';
import type { CloudWorkLocationV1, HostFenceV1 } from '../../../../contracts/work-location-v1';
import { LOCAL_LOCATION, hostFence, requestFence } from '../shared/location/workLocation';
import {
  NANO_CLOUD_COMMANDS_V1,
  decodeNanoCloudAnswer,
  decodeNanoCloudStreamEvent,
  nanoCloudCloseStreamRequest,
  nanoCloudSendRequest,
  nanoCloudTurnEventsRequest,
  type NanoCloudAnswerCommandV1,
} from './nanoCloudWire';
import {
  NANO_CLOUD_COMMANDS_V2,
  NANO_CLOUD_STREAM_PROTOCOL,
  decodeNanoCloudStreamAnswer,
  decodeNanoCloudStreamError,
  nanoCloudReadStreamRequest,
  type NanoCloudErrorCodeV2,
  type NanoCloudStreamCommandV2,
} from './nanoCloudStreamWire';

const CONTRACT = readFileSync(new URL('../../../../contracts/nano-cloud-v2.ts', import.meta.url), 'utf8');
const V1_CONTRACT = readFileSync(new URL('../../../../contracts/nano-cloud-v1.ts', import.meta.url), 'utf8');

/** The string members of `export type <name> = 'a' | 'b' ...;` of a contract. */
function union(contract: string, name: string): string[] {
  const start = contract.indexOf(`export type ${name} =`);
  expect(start).toBeGreaterThanOrEqual(0);
  const body = contract.slice(start, contract.indexOf(';', start));
  return body.split("'").filter((_, index) => index % 2 === 1);
}

const STAMP = 'AAAAAAAAAAAAAAAAAAAAAA';
const stampCloudFence = <T,>(value: T): T => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (typeof record.location === 'string' && record.location.startsWith('["cloud",')
    && typeof record.accountGeneration === 'number' && !Object.hasOwn(record, 'custodyStamp')) {
    return { ...record, custodyStamp: STAMP } as T;
  }
  return value;
};
const stampPayload = (command: string, value: unknown): unknown => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (command === 'context') {
    if (typeof record.context === 'object' && record.context !== null && !Array.isArray(record.context)
      && !Object.hasOwn(record.context, 'custodyStamp')) {
      return { ...record, context: { ...(record.context as Record<string, unknown>), custodyStamp: STAMP } };
    }
    return value;
  }
  return Object.hasOwn(record, 'fence') ? { ...record, fence: stampCloudFence(record.fence) } : value;
};
const FENCE: HostFenceV1 = { ...(fixture.fence as HostFenceV1), custodyStamp: STAMP };
const location = v1Fixture.context.host.location as CloudWorkLocationV1;
const issued = requestFence(hostFence(location, FENCE.accountGeneration, STAMP), 3);
const STREAM = fixture.identity.streamId;

type Vector = { readonly command: string; readonly value: unknown };
const v2Command = (vector: Vector) => vector.command as NanoCloudStreamCommandV2;
const v1Command = (vector: Vector) => vector.command as NanoCloudAnswerCommandV1;

describe('v2 stream answers', () => {
  it('decodes every stamped answer the host serializes, refuses unstamped ones and freezes the result', () => {
    expect(fixture.hostAnswers.valid.length).toBe(18);
    for (const vector of fixture.hostAnswers.valid) {
      expect(decodeNanoCloudStreamAnswer(v2Command(vector), vector.value), 'unstamped refused').toBeUndefined();
      const stamped = stampPayload(vector.command, vector.value);
      const decoded = decodeNanoCloudStreamAnswer(v2Command(vector), stamped);
      expect(decoded, JSON.stringify(vector)).toEqual(stamped);
      expect(Object.isFrozen(decoded)).toBe(true);
    }
  });

  it('refuses every listed answer outside the contract', () => {
    for (const vector of fixture.hostAnswers.invalid) {
      expect(decodeNanoCloudStreamAnswer(v2Command(vector), vector.value), vector.case).toBeUndefined();
      expect(decodeNanoCloudStreamAnswer(v2Command(vector), stampPayload(vector.command, vector.value)), `${vector.case} (stamped)`).toBeUndefined();
    }
  });

  it('reads a frame through the v1 frame rules: every v1 host event frame is a v2 read frame', () => {
    expect(v1Fixture.hostEvents.length).toBeGreaterThan(0);
    for (const event of v1Fixture.hostEvents) {
      const answer = { protocol: 2, fence: stampCloudFence(event.fence), streamId: event.streamId, outcome: 'frame', turnId: event.turnId, frame: event.frame };
      expect(decodeNanoCloudStreamAnswer('readStream', answer)).toEqual(answer);
    }
    for (const event of v1Fixture.invalidHostEvents) {
      const value = event.value as { fence?: unknown; streamId?: unknown; turnId?: unknown; frame?: unknown; protocol?: unknown };
      if (typeof value !== 'object' || value === null || value.protocol !== 1) continue;
      const answer = { protocol: 2, fence: value.fence, streamId: value.streamId, outcome: 'frame', turnId: value.turnId, frame: value.frame };
      // A v1 event the v1 decoder refuses because of its fence, ids or frame is refused as a read answer too.
      if (decodeNanoCloudStreamEvent({ ...value, protocol: 1 }) === undefined && Object.keys(value).length === 5) {
        expect(decodeNanoCloudStreamAnswer('readStream', answer), event.case).toBeUndefined();
      }
    }
  });

  it('refuses hostile shapes: accessors, symbols, prototypes and hidden properties', () => {
    const base = stampPayload('readStream', fixture.hostAnswers.valid.find((vector) => vector.command === 'readStream')!.value) as Record<string, unknown>;
    const accessor = { ...base };
    Object.defineProperty(accessor, 'streamId', { get: () => STREAM, enumerable: true });
    expect(decodeNanoCloudStreamAnswer('readStream', accessor)).toBeUndefined();
    expect(decodeNanoCloudStreamAnswer('readStream', { ...base, [Symbol('x')]: 1 })).toBeUndefined();
    expect(decodeNanoCloudStreamAnswer('readStream', Object.assign(Object.create({ inherited: true }), base))).toBeUndefined();
    const hidden = { ...base };
    Object.defineProperty(hidden, 'extra', { value: 1, enumerable: false });
    expect(decodeNanoCloudStreamAnswer('readStream', hidden)).toBeUndefined();

    const send = stampPayload('send', fixture.hostAnswers.valid[0]!.value) as Record<string, unknown>;
    const getter = { ...send };
    Object.defineProperty(getter, 'protocol', { get: () => 2, enumerable: true });
    expect(decodeNanoCloudStreamAnswer('send', getter)).toBeUndefined();
    const hiddenSend = { ...send };
    Object.defineProperty(hiddenSend, 'frame', { value: {}, enumerable: false });
    expect(decodeNanoCloudStreamAnswer('send', hiddenSend)).toBeUndefined();
    expect(decodeNanoCloudStreamAnswer('send', [send])).toBeUndefined();
    expect(decodeNanoCloudStreamAnswer('send', null)).toBeUndefined();
    expect(decodeNanoCloudStreamAnswer('closeStream', 'closed')).toBeUndefined();
  });
});

describe('compatibility between stream protocols', () => {
  it('the v2 decoder refuses every v1 answer and the v1 decoder every v2 answer', () => {
    for (const vector of fixture.compatibility.v1AnswersRefusedByV2) {
      const stamped = stampPayload(vector.command, vector.value);
      expect(decodeNanoCloudAnswer(v1Command(vector), stamped), 'a valid v1 answer').toEqual(stamped);
      expect(decodeNanoCloudStreamAnswer(v2Command(vector), stamped)).toBeUndefined();
    }
    for (const vector of fixture.compatibility.v2AnswersRefusedByV1) {
      const stamped = stampPayload(vector.command, vector.value);
      expect(decodeNanoCloudStreamAnswer(v2Command(vector), stamped), 'a valid v2 answer').toEqual(stamped);
      expect(decodeNanoCloudAnswer(v1Command(vector), stamped)).toBeUndefined();
    }
    const pushed = stampPayload('event', fixture.compatibility.v1EventRefusedAsReadAnswer);
    expect(decodeNanoCloudStreamEvent(pushed)).toEqual(pushed);
    expect(decodeNanoCloudStreamAnswer('readStream', pushed)).toBeUndefined();
  });

  it('every v1 answer of the v1 fixture keeps decoding with its v1 decoder', () => {
    for (const vector of v1Fixture.hostAnswers.valid) {
      const stamped = stampPayload(vector.command, vector.value);
      expect(decodeNanoCloudAnswer(v1Command(vector), stamped)).toEqual(stamped);
    }
  });

  it('keeps the v1 requests for send, reconnect and close, and v1 commands for everything else', () => {
    const send = nanoCloudSendRequest(issued, { clientMessageId: 'msg-1', sessionId: null, message: 'Привет', model: null });
    expect(Object.keys(send).sort()).toEqual(['clientMessageId', 'fence', 'message', 'model', 'sessionId']);
    expect(nanoCloudTurnEventsRequest(issued, fixture.identity.turnId, 0)).toEqual({ fence: FENCE, turnId: fixture.identity.turnId, after: 0 });
    expect(nanoCloudCloseStreamRequest(issued, STREAM)).toEqual({ fence: FENCE, streamId: STREAM });
    expect(Object.values(NANO_CLOUD_COMMANDS_V2)).toEqual([
      'nano_cloud_send_v2',
      'nano_cloud_turn_events_v2',
      'nano_cloud_read_stream_v2',
      'nano_cloud_close_stream_v2',
    ]);
    // The v1 commands are all still named; v2 adds commands and replaces none.
    expect(Object.values(NANO_CLOUD_COMMANDS_V1)).toHaveLength(9);
    for (const command of Object.values(NANO_CLOUD_COMMANDS_V2)) expect(Object.values(NANO_CLOUD_COMMANDS_V1)).not.toContain(command);
    expect(NANO_CLOUD_STREAM_PROTOCOL).toBe(2);
  });
});

describe('v2 refusals', () => {
  it('decodes the v1 codes and read-pending, nothing else', () => {
    expect(union(CONTRACT, 'NanoCloudErrorCodeV2')).toEqual(['read-pending']);
    for (const code of [...union(V1_CONTRACT, 'NanoCloudErrorCodeV1'), 'read-pending']) {
      expect(decodeNanoCloudStreamError({ code })).toEqual({ code });
    }
    for (const code of fixture.errors.valid) expect(decodeNanoCloudStreamError({ code })).toEqual({ code });
    for (const vector of fixture.errors.invalid) expect(decodeNanoCloudStreamError(vector.value), vector.case).toBeUndefined();
    const pending: NanoCloudErrorCodeV2 = 'read-pending';
    expect(Object.isFrozen(decodeNanoCloudStreamError({ code: pending }))).toBe(true);
  });
});

describe('the read request', () => {
  it('is the host part of the fence and the issued stream id', () => {
    const request = nanoCloudReadStreamRequest(issued, STREAM);
    expect(request).toEqual({ ...fixture.requests.readStream.valid[0], fence: FENCE });
    expect(Object.isFrozen(request)).toBe(true);
    expect(Object.keys(request)).not.toContain('ownerGeneration');
  });

  it('refuses a request the host would refuse, before any host call', () => {
    for (const streamId of ['', ' ', ' ', '\ud800', 7 as unknown as string]) {
      expect(() => nanoCloudReadStreamRequest(issued, streamId), JSON.stringify(streamId)).toThrow(TypeError);
    }
    expect(() => nanoCloudReadStreamRequest(requestFence(hostFence(LOCAL_LOCATION, null), 1), STREAM)).toThrow(TypeError);
  });
});
