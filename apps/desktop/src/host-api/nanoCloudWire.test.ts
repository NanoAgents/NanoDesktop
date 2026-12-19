import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import fixture from '../../../../contracts/fixtures/unified-shell/nano-cloud-conversations-v1.json';
import {
  NANO_CLOUD_CLIENT_MESSAGE_ID,
  NANO_CLOUD_PROFILE_HEADER,
  NANO_CLOUD_PROFILE_ID,
  NANO_CLOUD_TURN_ID,
  isNanoCloudBlank,
  isNanoCloudClientMessageId,
  isNanoCloudProfileId,
  isNanoCloudSessionId,
  isNanoCloudTurnId,
} from '../../../../contracts/nano-cloud-v1';
import type { CloudWorkLocationV1, HostFenceV1, RequestFenceV1 } from '../../../../contracts/work-location-v1';
import { LOCAL_LOCATION, hostFence, requestFence } from '../shared/location/workLocation';
import {
  NANO_CLOUD_COMMANDS_V1,
  NANO_CLOUD_HISTORY_PAGE_MAX,
  acceptNanoCloudFence,
  createNanoCloudClientMessageId,
  decodeNanoCloudAnswer,
  decodeNanoCloudError,
  decodeNanoCloudStreamEvent,
  nanoCloudApprovalRequest,
  nanoCloudCloseStreamRequest,
  nanoCloudCursorVerdict,
  nanoCloudFencedRequest,
  nanoCloudHistoryRequest,
  nanoCloudSendRequest,
  nanoCloudStopRequest,
  nanoCloudTurnEventsRequest,
  stepNanoCloudCursor,
  type NanoCloudAnswerCommandV1,
} from './nanoCloudWire';

const CONTRACT = readFileSync(new URL('../../../../contracts/nano-cloud-v1.ts', import.meta.url), 'utf8');

/** The string members of `export type <name> = 'a' | 'b' ...;` (as the Rust test reads them). */
function union(name: string): string[] {
  const start = CONTRACT.indexOf(`export type ${name} =`);
  expect(start).toBeGreaterThanOrEqual(0);
  const body = CONTRACT.slice(start, CONTRACT.indexOf(';', start));
  return body.split("'").filter((_, index) => index % 2 === 1);
}

const STAMP = 'AAAAAAAAAAAAAAAAAAAAAA';
const OTHER_STAMP = 'BBBBBBBBBBBBBBBBBBBBBB';
const stampCloudFence = <T,>(value: T): T => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (typeof record.location === 'string' && record.location.startsWith('["cloud",')
    && typeof record.accountGeneration === 'number' && !Object.hasOwn(record, 'custodyStamp')) {
    return { ...record, custodyStamp: STAMP } as T;
  }
  return value;
};
const stampEvent = <T extends Record<string, unknown>>(value: T): T =>
  (Object.hasOwn(value, 'fence') ? { ...value, fence: stampCloudFence(value.fence) } : value);
const stampAnswer = (command: string, value: unknown): unknown => {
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
const HOST_FENCE: HostFenceV1 = { ...(fixture.fenceCases.current as HostFenceV1), custodyStamp: STAMP };
const CONTEXT_HOST = { ...fixture.context.host, custodyStamp: STAMP };
const location = fixture.context.host.location as CloudWorkLocationV1;
const issued: RequestFenceV1 = requestFence(hostFence(location, HOST_FENCE.accountGeneration, STAMP), 2);
const TURN = fixture.identity.turnId;
const SESSION = fixture.identity.sessionId;

const transcripts = [...fixture.transcripts, ...fixture.protocolErrors];

const event = (frame: unknown) => ({ protocol: 1, fence: HOST_FENCE, streamId: 'str_synthetic01', turnId: TURN, frame });

describe('host events', () => {
  it('decodes every stamped host event of the fixture and refuses unstamped ones', () => {
    expect(fixture.hostEvents.length).toBeGreaterThan(0);
    for (const value of fixture.hostEvents) {
      expect(decodeNanoCloudStreamEvent(value)).toBeUndefined();
      const stamped = stampEvent(value as unknown as Record<string, unknown>);
      expect(decodeNanoCloudStreamEvent(stamped)).toEqual(stamped);
    }
  });

  it('accepts every event and end the host delivers for a transcript', () => {
    for (const transcript of transcripts) {
      for (const delivered of transcript.delivered) {
        const value = event({ type: 'event', event: delivered });
        expect(decodeNanoCloudStreamEvent(value), transcript.name).toEqual(value);
      }
      const end = event({ type: 'end', end: transcript.end, cursor: transcript.cursor });
      expect(decodeNanoCloudStreamEvent(end), transcript.name).toEqual(end);
    }
  });

  it('refuses every invalid host event as a whole', () => {
    for (const { case: name, value } of fixture.invalidHostEvents) {
      expect(decodeNanoCloudStreamEvent(value), name).toBeUndefined();
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        expect(decodeNanoCloudStreamEvent(stampEvent(value as Record<string, unknown>)), `${name} (stamped)`).toBeUndefined();
      }
    }
  });

  it('refuses accessors, prototypes, sparse arrays and lone surrogates', () => {
    const base = stampEvent(fixture.hostEvents[0] as unknown as Record<string, unknown>);
    const accessor = { ...base };
    Object.defineProperty(accessor, 'streamId', { get: () => 'str_synthetic01', enumerable: true });
    expect(decodeNanoCloudStreamEvent(accessor)).toBeUndefined();
    expect(decodeNanoCloudStreamEvent(Object.assign(Object.create({ extra: 1 }), base))).toBeUndefined();
    // The fourth event of the start transcript is its final message.
    const sparse = stampEvent(structuredClone(fixture.hostEvents[3]) as unknown as Record<string, unknown>) as unknown as {
      frame: { event: { message: { type: string; attachments: unknown[] } } };
    };
    expect(sparse.frame.event.message.type).toBe('final');
    expect(decodeNanoCloudStreamEvent(sparse)).toBeDefined();
    sparse.frame.event.message.attachments = new Array(1);
    expect(decodeNanoCloudStreamEvent(sparse)).toBeUndefined();
    expect(decodeNanoCloudStreamEvent({ ...base, streamId: 'str_\ud800' })).toBeUndefined();
  });

  it('knows every end problem of the contract and nothing else', () => {
    for (const problem of union('NanoCloudProtocolProblemV1')) {
      const value = event({ type: 'end', end: { reason: 'protocol-error', problem }, cursor: 0 });
      expect(decodeNanoCloudStreamEvent(value), problem).toEqual(value);
    }
  });
});

describe('host answers', () => {
  it('decodes every stamped valid answer, refuses unstamped cloud answers and refuses the invalid ones', () => {
    const commands = Object.keys(NANO_CLOUD_COMMANDS_V1);
    for (const { command, value } of fixture.hostAnswers.valid) {
      expect(commands).toContain(command);
      const stamped = stampAnswer(command, value);
      if (stamped !== value) expect(decodeNanoCloudAnswer(command as NanoCloudAnswerCommandV1, value), `${command} unstamped`).toBeUndefined();
      expect(decodeNanoCloudAnswer(command as NanoCloudAnswerCommandV1, stamped), command).toEqual(stamped);
    }
    for (const { case: name, command, value } of fixture.hostAnswers.invalid) {
      expect(decodeNanoCloudAnswer(command as NanoCloudAnswerCommandV1, value), name).toBeUndefined();
      expect(decodeNanoCloudAnswer(command as NanoCloudAnswerCommandV1, stampAnswer(command, value)), `${name} (stamped)`).toBeUndefined();
    }
  });

  it('refuses a context whose profile id is not canonical', () => {
    const answer = { protocol: 3, context: CONTEXT_HOST };
    expect(decodeNanoCloudAnswer('context', answer)).toEqual(answer);
    // A host before context protocol 3 answered 1: refused with or without a stamp.
    expect(decodeNanoCloudAnswer('context', { ...answer, protocol: 1 })).toBeUndefined();
    expect(decodeNanoCloudAnswer('context', { protocol: 1, context: fixture.context.host })).toBeUndefined();
    for (const profileId of fixture.profileIds.invalid) {
      const other = { protocol: 3, context: { ...CONTEXT_HOST, location: { ...location, profileId } } };
      expect(decodeNanoCloudAnswer('context', other), profileId).toBeUndefined();
    }
  });

  it('refuses an answer whose fence is the local location or not canonical', () => {
    const turns = { protocol: 1, fence: HOST_FENCE, turns: [] };
    expect(decodeNanoCloudAnswer('turns', turns)).toEqual(turns);
    expect(decodeNanoCloudAnswer('turns', { ...turns, fence: { location: '["local"]', accountGeneration: null } })).toBeUndefined();
    expect(decodeNanoCloudAnswer('turns', { ...turns, fence: { ...HOST_FENCE, location: HOST_FENCE.location.replaceAll(',', ', ') } })).toBeUndefined();
    expect(decodeNanoCloudAnswer('turns', { ...turns, fence: { ...HOST_FENCE, accountGeneration: -1 } })).toBeUndefined();
  });

  it('decodes refusals with a contract code only', () => {
    const codes = union('NanoCloudErrorCodeV1');
    expect(codes.length).toBe(20);
    for (const code of codes) expect(decodeNanoCloudError({ code }), code).toEqual({ code });
    for (const failure of fixture.failures) {
      if ('error' in failure) expect(codes).toContain(failure.error);
    }
    expect(decodeNanoCloudError({ code: 'synthetic_future_code' })).toBeUndefined();
    expect(decodeNanoCloudError({ code: 'offline', message: 'server text' })).toBeUndefined();
    expect(decodeNanoCloudError('offline')).toBeUndefined();
  });

  it('answers a changed profile as a stale fence, named by the host-owned header', () => {
    expect(NANO_CLOUD_PROFILE_HEADER).toBe('X-Nano-Cloud-Profile');
    expect(union('NanoCloudServerErrorCodeV1')).toContain('profile_changed');
    const changed = fixture.failures.filter((failure) => JSON.stringify(failure.body).includes('"profile_changed"'));
    expect(changed.map((failure) => failure.operation).sort())
      .toEqual(['approval', 'conversations', 'history', 'send', 'stop', 'turnEvents', 'turns']);
    for (const failure of changed) expect('error' in failure ? failure.error : undefined, failure.case).toBe('stale-fence');
    expect(decodeNanoCloudError({ code: 'stale-fence' })).toEqual({ code: 'stale-fence' });
  });

  it('decodes every send acceptance answer, and only interrupted for an unknown acceptance', () => {
    const { cases } = fixture.sendAcceptance;
    expect(cases.length).toBeGreaterThan(0);
    for (const entry of cases) {
      const outcome: unknown = entry.answer;
      if (typeof outcome === 'object' && outcome !== null && 'error' in outcome) {
        expect(decodeNanoCloudError({ code: outcome.error }), entry.case).toEqual({ code: outcome.error });
      } else {
        const value = { protocol: 1, fence: HOST_FENCE, ...(outcome as object) };
        expect(decodeNanoCloudAnswer('send', value), entry.case).toEqual(value);
      }
    }
    // A proxy's page, an untyped or unknown answer and the server's own
    // failures never claim that the message was not accepted.
    for (const entry of cases.filter((c) => 'rawBody' in c || ('body' in c && c.body === null))) {
      expect(entry.answer, entry.case).toEqual({ outcome: 'interrupted' });
    }
  });
});

describe('fences', () => {
  it('applies an answer only under the fence and custody stamp it was issued and repeats', () => {
    for (const { case: name, current, issued: sent, echoed, accepted } of fixture.acceptCases) {
      expect(
        acceptNanoCloudFence(
          (current == null ? undefined : stampCloudFence(current)) as RequestFenceV1 | undefined,
          stampCloudFence(sent) as RequestFenceV1,
          stampCloudFence(echoed),
        ),
        name,
      ).toBe(accepted);
    }
    expect(acceptNanoCloudFence(issued, issued, fixture.fenceCases.current)).toBe(false);
    expect(acceptNanoCloudFence(issued, issued, { ...HOST_FENCE, custodyStamp: OTHER_STAMP })).toBe(false);
    expect(acceptNanoCloudFence(requestFence(hostFence(location, HOST_FENCE.accountGeneration, OTHER_STAMP), 2), issued, HOST_FENCE)).toBe(false);
  });

  it('sends only the host part of a cloud fence', () => {
    const request = nanoCloudFencedRequest(issued);
    expect(request).toEqual({ fence: HOST_FENCE });
    expect(Object.keys(request.fence)).toEqual(['location', 'accountGeneration', 'custodyStamp']);
    expect(() => nanoCloudFencedRequest(requestFence(hostFence(LOCAL_LOCATION, null), 1))).toThrow(TypeError);
  });
});

describe('the cursor', () => {
  it('holds the cursor vectors', () => {
    for (const { cursor, seq, verdict } of fixture.cursorVectors) {
      expect(nanoCloudCursorVerdict(cursor, seq)).toBe(verdict);
      expect(stepNanoCloudCursor(cursor, seq)).toEqual({ verdict, cursor: verdict === 'accept' ? seq : cursor });
    }
    expect(() => stepNanoCloudCursor(0, 0)).toThrow(TypeError);
    expect(() => stepNanoCloudCursor(-1, 1)).toThrow(TypeError);
  });

  it('drops the replay of a resent send at or below the cursor', () => {
    const resend = fixture.transcripts.find((transcript) => transcript.name === 'resend-replays-from-start');
    expect(resend).toBeDefined();
    let cursor = resend?.webViewCursor ?? 0;
    const accepted: number[] = [];
    for (const { seq } of resend?.delivered ?? []) {
      const step = stepNanoCloudCursor(cursor, seq);
      expect(step.verdict).not.toBe('gap');
      if (step.verdict === 'accept') accepted.push(seq);
      cursor = step.cursor;
    }
    expect(accepted).toEqual(resend?.webViewAccepted);
  });
});

describe('requests', () => {
  const rules = fixture.requests;

  it('match the host rules of the fixture', () => {
    for (const value of rules.clientMessageIds.valid) expect(isNanoCloudClientMessageId(value), value).toBe(true);
    for (const value of rules.clientMessageIds.invalid) expect(isNanoCloudClientMessageId(value), value).toBe(false);
    for (const value of rules.turnIds.valid) expect(isNanoCloudTurnId(value), value).toBe(true);
    for (const value of rules.turnIds.invalid) expect(isNanoCloudTurnId(value), value).toBe(false);
    for (const value of rules.sessionIds.valid) expect(isNanoCloudSessionId(value), JSON.stringify(value)).toBe(true);
    for (const value of rules.sessionIds.invalid) expect(isNanoCloudSessionId(value), JSON.stringify(value)).toBe(false);
    for (const value of rules.messages.valid) expect(isNanoCloudBlank(value), value).toBe(false);
    for (const value of rules.messages.invalid) expect(isNanoCloudBlank(value), JSON.stringify(value)).toBe(true);
    for (const value of fixture.profileIds.valid) expect(isNanoCloudProfileId(value), value).toBe(true);
    for (const value of fixture.profileIds.invalid) expect(isNanoCloudProfileId(value), value).toBe(false);
  });

  it('are built in the host shape and refused outside the rules', () => {
    const clientMessageId = createNanoCloudClientMessageId();
    expect(isNanoCloudClientMessageId(clientMessageId)).toBe(true);
    expect(() => createNanoCloudClientMessageId(() => 'not a valid id')).toThrow(TypeError);

    const send = { clientMessageId, sessionId: null, message: 'Привет', model: null } as const;
    expect(nanoCloudSendRequest(issued, send)).toEqual({ fence: HOST_FENCE, ...send });
    for (const id of rules.clientMessageIds.invalid) {
      expect(() => nanoCloudSendRequest(issued, { ...send, clientMessageId: id }), id).toThrow(TypeError);
    }
    for (const message of rules.messages.invalid) {
      expect(() => nanoCloudSendRequest(issued, { ...send, message })).toThrow(TypeError);
    }
    for (const sessionId of rules.sessionIds.invalid) {
      expect(() => nanoCloudSendRequest(issued, { ...send, sessionId })).toThrow(TypeError);
      expect(() => nanoCloudHistoryRequest(issued, sessionId)).toThrow(TypeError);
    }
    expect(() => nanoCloudSendRequest(issued, { ...send, model: 'synthetic' as never })).toThrow(TypeError);
    expect(nanoCloudSendRequest(issued, { ...send, model: 'smart', sessionId: SESSION }).model).toBe('smart');

    expect(nanoCloudHistoryRequest(issued, SESSION)).toEqual({ fence: HOST_FENCE, sessionId: SESSION });
    expect(nanoCloudHistoryRequest(issued, SESSION, { offset: 0, limit: NANO_CLOUD_HISTORY_PAGE_MAX }))
      .toEqual({ fence: HOST_FENCE, sessionId: SESSION, offset: 0, limit: NANO_CLOUD_HISTORY_PAGE_MAX });
    for (const limit of rules.historyLimits.valid) expect(nanoCloudHistoryRequest(issued, SESSION, { limit }).limit).toBe(limit);
    for (const limit of rules.historyLimits.invalid) expect(() => nanoCloudHistoryRequest(issued, SESSION, { limit })).toThrow(TypeError);
    for (const offset of rules.historyOffsets.valid) expect(nanoCloudHistoryRequest(issued, SESSION, { offset }).offset).toBe(offset);
    for (const offset of rules.historyOffsets.invalid) expect(() => nanoCloudHistoryRequest(issued, SESSION, { offset })).toThrow(TypeError);

    for (const after of rules.afters.valid) {
      expect(nanoCloudTurnEventsRequest(issued, TURN, after)).toEqual({ fence: HOST_FENCE, turnId: TURN, after });
    }
    for (const after of rules.afters.invalid) expect(() => nanoCloudTurnEventsRequest(issued, TURN, after)).toThrow(TypeError);
    for (const turnId of rules.turnIds.invalid) {
      expect(() => nanoCloudTurnEventsRequest(issued, turnId, 0)).toThrow(TypeError);
      expect(() => nanoCloudStopRequest(issued, turnId)).toThrow(TypeError);
      expect(() => nanoCloudApprovalRequest(issued, turnId, 'apr_synthetic01', 'once')).toThrow(TypeError);
    }
    expect(nanoCloudStopRequest(issued, TURN)).toEqual({ fence: HOST_FENCE, turnId: TURN });
    expect(nanoCloudApprovalRequest(issued, TURN, 'apr_synthetic01', 'deny'))
      .toEqual({ fence: HOST_FENCE, turnId: TURN, requestId: 'apr_synthetic01', choice: 'deny' });
    for (const requestId of rules.approvalRequestIds.invalid) {
      expect(() => nanoCloudApprovalRequest(issued, TURN, requestId, 'once')).toThrow(TypeError);
    }
    expect(() => nanoCloudApprovalRequest(issued, TURN, 'apr_synthetic01', 'always' as never)).toThrow(TypeError);
    expect(nanoCloudCloseStreamRequest(issued, 'str_1')).toEqual({ fence: HOST_FENCE, streamId: 'str_1' });
    expect(() => nanoCloudCloseStreamRequest(issued, ' ')).toThrow(TypeError);
  });

  it('always carry sessionId and model in a send, null or not', () => {
    const keys = ['fence', 'clientMessageId', 'sessionId', 'message', 'model'];
    for (const { case: name, value } of rules.sendShapes.valid) {
      const { fence, ...send } = value;
      expect(stampCloudFence(fence), name).toEqual(HOST_FENCE);
      const request = nanoCloudSendRequest(issued, send as Parameters<typeof nanoCloudSendRequest>[1]);
      expect(request, name).toEqual({ ...value, fence: HOST_FENCE });
      expect(Object.keys(request), name).toEqual(keys);
    }
    // The host refuses these when it decodes them; the builder never writes one.
    for (const { case: name, value } of rules.sendShapes.invalid) {
      const { fence: _fence, ...send } = value as Record<string, unknown>;
      let built: unknown;
      try {
        built = nanoCloudSendRequest(issued, send as never);
      } catch (error) {
        expect(error, name).toBeInstanceOf(TypeError);
        continue;
      }
      expect(built, name).not.toEqual(value);
      expect(Object.keys(built as object), name).toEqual(keys);
    }
    const send = { clientMessageId: 'msg-synthetic_01', message: 'Привет' };
    expect(() => nanoCloudSendRequest(issued, { ...send, model: null } as never)).toThrow(TypeError);
    expect(() => nanoCloudSendRequest(issued, { ...send, sessionId: null } as never)).toThrow(TypeError);
    expect(() => nanoCloudSendRequest(issued, { ...send, sessionId: undefined, model: null } as never)).toThrow(TypeError);
  });

  it('end identifiers at the absolute end of the value', () => {
    // No flag changes what `$` means: the patterns end at the value's end.
    for (const pattern of [NANO_CLOUD_CLIENT_MESSAGE_ID, NANO_CLOUD_TURN_ID, NANO_CLOUD_PROFILE_ID]) expect(pattern.flags).toBe('');
    const streaming = fixture.hostAnswers.valid.find(({ command, value }) => command === 'send' && value.outcome === 'streaming');
    expect(streaming).toBeDefined();
    for (const end of ['\n', '\r', '\r\n']) {
      const label = JSON.stringify(end);
      const client = `msg-synthetic_01${end}`;
      expect(rules.clientMessageIds.invalid, label).toContain(client);
      expect(rules.turnIds.invalid, label).toContain(`${TURN}${end}`);
      expect(rules.sessionIds.invalid, label).toContain(`${SESSION}${end}`);
      expect(fixture.profileIds.invalid, label).toContain(`prf_101${end}`);
      expect(isNanoCloudClientMessageId(client), label).toBe(false);
      expect(isNanoCloudTurnId(`${TURN}${end}`), label).toBe(false);
      expect(isNanoCloudSessionId(`${SESSION}${end}`), label).toBe(false);
      expect(isNanoCloudProfileId(`prf_101${end}`), label).toBe(false);
      // Builders refuse them before a command, decoders refuse a host value with one.
      expect(() => nanoCloudSendRequest(issued, { clientMessageId: client, sessionId: null, message: 'Привет', model: null }), label)
        .toThrow(TypeError);
      expect(() => nanoCloudTurnEventsRequest(issued, `${TURN}${end}`, 0), label).toThrow(TypeError);
      const context = { protocol: 3, context: { ...CONTEXT_HOST, location: { ...location, profileId: `prf_101${end}` } } };
      expect(decodeNanoCloudAnswer('context', context), label).toBeUndefined();
      expect(decodeNanoCloudAnswer('send', { ...(stampAnswer('send', streaming?.value) as object), turnId: `${TURN}${end}` }), label).toBeUndefined();
      expect(decodeNanoCloudStreamEvent({ ...stampEvent(fixture.hostEvents[0] as unknown as Record<string, unknown>), turnId: `${TURN}${end}` }), label).toBeUndefined();
    }
    // A value that is not a string is no identifier, also for an untyped caller.
    expect(isNanoCloudClientMessageId(undefined as never)).toBe(false);
    expect(isNanoCloudTurnId(undefined as never)).toBe(false);
    expect(isNanoCloudProfileId(undefined as never)).toBe(false);
    expect(() => createNanoCloudClientMessageId(() => undefined as never)).toThrow(TypeError);
  });
});
