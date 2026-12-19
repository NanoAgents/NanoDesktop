import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import fixture from '../../../../../contracts/fixtures/unified-shell/work-location-v1.json';
import type { ConversationSnapshot } from '../../../../../contracts/conversation-presentation-v1';
import type { NanoAccountStateV1 } from '../../../../../contracts/nano-account-v1';
import {
  LOCAL_LOCATION_KEY_V1,
  workLocationKeyV1,
  type CloudLocationContextV1,
  type CloudWorkLocationV1,
  type HostFenceV1,
  type WorkLocationV1,
} from '../../../../../contracts/work-location-v1';
import { ConversationController, conversationKey } from '../conversation/conversationController.svelte';
import {
  FencedValues,
  LOCAL_LOCATION,
  accepts,
  availableLocations,
  cloudConversationIdentity,
  cloudFamily,
  conversationLocationKey,
  hostFence,
  hostPart,
  mayPersist,
  parseCloudLocationContext,
  parseWorkLocation,
  requestFence,
  sameHostFence,
  sameRequestFence,
  type LocationInputs,
} from './workLocation';

const cloud = (accountId: string, workspaceId: string, profileId: string): CloudWorkLocationV1 => ({ kind: 'cloud', accountId, workspaceId, profileId });
const first = cloud('usr_synthetic01', 'ws_synthetic01', 'prf_synthetic01');
const otherWorkspace = cloud('usr_synthetic01', 'ws_synthetic02', 'prf_synthetic02');
const otherAccount = cloud('usr_synthetic02', 'ws_synthetic01', 'prf_synthetic01');
const STAMP = 'AAAAAAAAAAAAAAAAAAAAAA';
const OTHER_STAMP = 'BBBBBBBBBBBBBBBBBBBBBB';
const context = (location: CloudWorkLocationV1, accountGeneration: number, custodyStamp: string = STAMP): CloudLocationContextV1 =>
  ({ location, accountGeneration, families: [{ id: 'conversations', version: 1 }], custodyStamp });
const owners = (location: WorkLocationV1): string[] =>
  location.kind === 'local' ? ['local'] : ['cloud', location.accountId, location.workspaceId, location.profileId];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function snapshot(sessionId: string): ConversationSnapshot {
  return {
    blocks: [{ id: 'user', kind: 'user', text: 'Synthetic question', status: 'complete' }, { id: 'answer', kind: 'assistant', text: 'Synthetic answer', status: 'streaming' }],
    approvals: [{ id: 'approval', sessionId, kind: 'command', title: 'Run tests', description: 'Synthetic approval', decisions: ['approve-once', 'deny'] }],
    attachments: [],
    connection: 'connected', loading: false,
  };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('work location keys', () => {
  it.each(fixture.keyVectors)('matches the shared key vector $key', ({ location, key }) => {
    const parsed = parseWorkLocation(location);
    if (parsed === undefined) throw new Error('Every key vector location is valid.');
    expect(parsed).toEqual(location);
    expect(workLocationKeyV1(parsed)).toBe(key);
    // The key is the JSON text of the kind and every owner identifier, in order.
    expect(JSON.parse(key)).toEqual(owners(parsed));
    expect(parseWorkLocation(JSON.parse(JSON.stringify(location)))).toEqual(location);
  });

  it('gives every shared vector its own key and keeps the local key for the local location only', () => {
    const keys = fixture.keyVectors.map((entry) => entry.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(fixture.keyVectors.map((entry) => JSON.stringify(entry.location))).size).toBe(keys.length);
    expect(keys.filter((key) => key === LOCAL_LOCATION_KEY_V1)).toHaveLength(1);
    expect(workLocationKeyV1(LOCAL_LOCATION)).toBe(LOCAL_LOCATION_KEY_V1);
  });
});

describe('guards', () => {
  it.each(fixture.locationGuardVectors.invalid)('refuses a location: $case', ({ value }) => {
    expect(parseWorkLocation(value)).toBeUndefined();
  });

  it('refuses accessors, class instances, symbol keys and lone surrogates', () => {
    class LocalClass { kind = 'local'; }
    const accessor = { kind: 'cloud', accountId: 'usr_synthetic01', workspaceId: 'ws_synthetic01', get profileId() { return 'prf_synthetic01'; } };
    const symbol = { kind: 'local', [Symbol('owner')]: 'usr_synthetic01' };
    const surrogate = cloud('usr_synthetic01', `ws_${String.fromCharCode(0xd800)}`, 'prf_synthetic01');
    for (const value of [accessor, new LocalClass(), symbol, surrogate]) expect(parseWorkLocation(value)).toBeUndefined();
  });

  it('answers a frozen copy and repairs nothing', () => {
    const wire = { kind: 'cloud', accountId: 'usr_synthetic01', workspaceId: 'ws_synthetic01', profileId: 'prf_synthetic01' };
    const parsed = parseWorkLocation(wire);
    wire.accountId = 'usr_synthetic02';
    expect(parsed).toEqual(first);
    expect(Object.isFrozen(parsed)).toBe(true);
    const padded = parseWorkLocation({ ...first, accountId: ' usr_synthetic01 ' });
    expect(padded).toEqual({ ...first, accountId: ' usr_synthetic01 ' });
    expect(workLocationKeyV1(padded!)).not.toBe(workLocationKeyV1(first));
  });

  it.each(fixture.contextGuardVectors.valid)('accepts a context with a valid custody stamp and refuses an unstamped one (generation $accountGeneration)', (value) => {
    expect(parseCloudLocationContext(value)).toBeUndefined();
    const stamped = { ...value, custodyStamp: STAMP };
    const parsed = parseCloudLocationContext(stamped);
    expect(parsed).toEqual(stamped);
    expect(Object.isFrozen(parsed) && Object.isFrozen(parsed?.location) && Object.isFrozen(parsed?.families)).toBe(true);
  });

  it.each(fixture.contextGuardVectors.invalid)('refuses a whole context: $case', ({ value }) => {
    expect(parseCloudLocationContext(value)).toBeUndefined();
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      expect(parseCloudLocationContext({ ...value, custodyStamp: STAMP })).toBeUndefined();
    }
  });

  it.each([undefined, null, '', 'short', 'A'.repeat(23), `${'A'.repeat(21)}=`, 123])('refuses an invalid custody stamp %j', (custodyStamp) => {
    expect(parseCloudLocationContext({ ...context(first, 0), custodyStamp })).toBeUndefined();
  });

  it.each([Number.MAX_SAFE_INTEGER + 1, 2 ** 64, Number.NaN, Number.POSITIVE_INFINITY, -0.5])('refuses the account generation %s', (accountGeneration) => {
    expect(parseCloudLocationContext({ ...context(first, 0), accountGeneration })).toBeUndefined();
  });

  it('refuses sparse or decorated family lists and accepts the largest safe generation', () => {
    const sparse: unknown[] = [];
    sparse[1] = { id: 'conversations', version: 1 };
    const decorated = Object.assign([{ id: 'conversations', version: 1 }], { extra: true });
    for (const families of [sparse, decorated]) expect(parseCloudLocationContext({ ...context(first, 0), families })).toBeUndefined();
    expect(parseCloudLocationContext(context(first, Number.MAX_SAFE_INTEGER))).toEqual(context(first, Number.MAX_SAFE_INTEGER));
  });
});

describe('request fences', () => {
  it('constructs a fence only when local has neither generation nor stamp and cloud has both', () => {
    expect(hostFence(LOCAL_LOCATION, null)).toEqual({ location: LOCAL_LOCATION_KEY_V1, accountGeneration: null });
    expect(hostFence(first, 0, STAMP)).toEqual({ location: workLocationKeyV1(first), accountGeneration: 0, custodyStamp: STAMP });
    expect(() => hostFence(LOCAL_LOCATION, 0)).toThrow(TypeError);
    expect(() => hostFence(LOCAL_LOCATION, null, STAMP)).toThrow(TypeError);
    expect(() => hostFence(first, null, STAMP)).toThrow(TypeError);
    expect(() => hostFence(first, 0)).toThrow(TypeError);
    expect(() => hostFence(first, 0, 'bad')).toThrow(TypeError);
    for (const generation of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN]) expect(() => hostFence(first, generation, STAMP)).toThrow(TypeError);
    expect(() => hostFence({ kind: 'device', accountId: 'usr_synthetic01', hostId: 'hst_synthetic01' } as never, 1, STAMP)).toThrow(TypeError);
    expect(requestFence(hostFence(first, 3, STAMP), 2)).toEqual({ location: workLocationKeyV1(first), accountGeneration: 3, custodyStamp: STAMP, ownerGeneration: 2 });
    for (const owner of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) expect(() => requestFence(hostFence(first, 3, STAMP), owner)).toThrow(TypeError);
  });

  it('re-checks a host fence that was not built here', () => {
    const forged: HostFenceV1[] = [
      { location: LOCAL_LOCATION_KEY_V1, accountGeneration: 3 },
      { location: LOCAL_LOCATION_KEY_V1, accountGeneration: null, custodyStamp: STAMP },
      { location: workLocationKeyV1(first), accountGeneration: null, custodyStamp: STAMP },
      { location: workLocationKeyV1(first), accountGeneration: 3 },
      { location: workLocationKeyV1(first), accountGeneration: 3, custodyStamp: 'bad' },
      { location: '["device","usr_synthetic01","hst_synthetic01"]', accountGeneration: 3, custodyStamp: STAMP },
      { location: '[ "local" ]', accountGeneration: null },
      { location: '[ "cloud", "usr_synthetic01", "ws_synthetic01", "prf_synthetic01" ]', accountGeneration: 3, custodyStamp: STAMP },
      { location: JSON.stringify(['cloud', 'usr_synthetic01', 'ws_synthetic01', '']), accountGeneration: 3, custodyStamp: STAMP },
      { location: 'usr_synthetic01', accountGeneration: 3, custodyStamp: STAMP },
    ];
    for (const host of forged) {
      expect(() => requestFence(host, 1)).toThrow(TypeError);
      expect(() => hostPart(host)).toThrow(TypeError);
    }
  });

  it('sends exactly the host part, which the host then repeats', () => {
    const issued = requestFence(hostFence(first, 3, STAMP), 4);
    const sent = hostPart(issued);
    expect(Reflect.ownKeys(sent)).toEqual(['location', 'accountGeneration', 'custodyStamp']);
    expect(sent).toEqual(hostFence(first, 3, STAMP));
    const localSent = hostPart(requestFence(hostFence(LOCAL_LOCATION, null), 4));
    expect(Reflect.ownKeys(localSent)).toEqual(['location', 'accountGeneration']);
    expect(localSent).toEqual({ location: LOCAL_LOCATION_KEY_V1, accountGeneration: null });
    expect(accepts(issued, issued, JSON.parse(JSON.stringify(sent)))).toBe(true);
  });

  it('compares host fences without and request fences with the owner generation', () => {
    const host = hostFence(first, 3, STAMP);
    expect(sameHostFence(host, hostFence(first, 3, STAMP))).toBe(true);
    expect(sameHostFence(host, hostFence(first, 3, OTHER_STAMP))).toBe(false);
    expect(sameHostFence(host, hostFence(first, 4, STAMP))).toBe(false);
    expect(sameHostFence(host, hostFence(otherWorkspace, 3, STAMP))).toBe(false);
    expect(sameHostFence(requestFence(host, 1), requestFence(host, 2))).toBe(true);
    expect(sameRequestFence(requestFence(host, 1), requestFence(host, 1))).toBe(true);
    expect(sameRequestFence(requestFence(host, 1), requestFence(host, 2))).toBe(false);
  });

  it('drops an answer or event when the location, account generation, custody stamp or owner generation differs', () => {
    const issued = requestFence(hostFence(first, 3, STAMP), 1);
    const echo = hostFence(first, 3, STAMP);
    expect(accepts(issued, issued, echo)).toBe(true);
    expect(accepts(requestFence(hostFence(otherWorkspace, 3, STAMP), 1), issued, echo)).toBe(false);
    expect(accepts(requestFence(hostFence(otherAccount, 3, STAMP), 1), issued, echo)).toBe(false);
    expect(accepts(requestFence(hostFence(LOCAL_LOCATION, null), 1), issued, echo)).toBe(false);
    expect(accepts(requestFence(hostFence(first, 4, STAMP), 1), issued, echo)).toBe(false);
    expect(accepts(requestFence(hostFence(first, 3, OTHER_STAMP), 1), issued, echo)).toBe(false);
    expect(accepts(requestFence(hostFence(first, 3, STAMP), 2), issued, echo)).toBe(false);
    expect(accepts(undefined, issued, echo)).toBe(false);
  });

  it('drops an answer or event whose host echo is not exactly the issued fence', () => {
    const issued = requestFence(hostFence(first, 3, STAMP), 1);
    const echoes: unknown[] = [undefined, null, hostFence(first, 4, STAMP), hostFence(first, 3, OTHER_STAMP),
      hostFence(otherWorkspace, 3, STAMP), issued, { location: issued.location, accountGeneration: 3 },
      { location: issued.location }, { location: issued.location, accountGeneration: '3', custodyStamp: STAMP }, [issued.location, 3]];
    for (const echoed of echoes) expect(accepts(issued, issued, echoed)).toBe(false);
  });

  it('applies the same rule to the answer and every event of one stream', () => {
    const issued = requestFence(hostFence(first, 3, STAMP), 1);
    let current = issued;
    const applied: string[] = [];
    const deliver = (id: string, echoed: unknown) => { if (accepts(current, issued, echoed)) applied.push(id); };
    deliver('answer', hostFence(first, 3, STAMP));
    deliver('event 1', hostFence(first, 3, STAMP));
    // The view was bound to another owner and back (A -> B -> A): same location, new custody stamp and owner generation.
    current = requestFence(hostFence(first, 3, OTHER_STAMP), 3);
    deliver('event 2', hostFence(first, 3, STAMP));
    current = requestFence(hostFence(first, 4, STAMP), 3);
    deliver('event 3', hostFence(first, 4, STAMP));
    expect(applied).toEqual(['answer', 'event 1']);
  });
});

describe('account-scoped state', () => {
  it('answers a value only under the exact fence and custody stamp it was set under', () => {
    const values = new FencedValues<string>();
    values.set(hostFence(first, 5, STAMP), 'new-chat', 'Cloud draft');
    expect(values.get(hostFence(first, 5, STAMP), 'new-chat')).toBe('Cloud draft');
    expect(values.get(hostFence(first, 5, OTHER_STAMP), 'new-chat')).toBeUndefined();
    expect(values.get(hostFence(first, 6, STAMP), 'new-chat')).toBeUndefined();
    expect(values.get(hostFence(otherWorkspace, 5, STAMP), 'new-chat')).toBeUndefined();
    expect(values.get(hostFence(otherAccount, 5, STAMP), 'new-chat')).toBeUndefined();
    expect(values.get(hostFence(LOCAL_LOCATION, null), 'new-chat')).toBeUndefined();
    expect(values.get(undefined, 'new-chat')).toBeUndefined();
    // Showing another location keeps it; it is shown again on return within the same custody stamp.
    expect(values.get(requestFence(hostFence(first, 5, STAMP), 9), 'new-chat')).toBe('Cloud draft');
    values.retire(6);
    expect(values.get(hostFence(first, 5, STAMP), 'new-chat')).toBeUndefined();
  });

  it('keeps local values through every account generation change', () => {
    const values = new FencedValues<string>();
    const local = hostFence(LOCAL_LOCATION, null);
    values.set(local, 'new-chat', 'Local draft');
    values.set(hostFence(first, 5, STAMP), 'new-chat', 'Cloud draft');
    for (const generation of [6, null, 5]) values.retire(generation);
    expect(values.get(local, 'new-chat')).toBe('Local draft');
    expect(values.get(hostFence(first, 5, STAMP), 'new-chat')).toBeUndefined();
  });

  it('retires cloud values of another generation, and every cloud value without one', () => {
    const values = new FencedValues<string>();
    values.set(hostFence(first, 5, STAMP), 'list', 'old generation');
    values.set(hostFence(otherWorkspace, 6, OTHER_STAMP), 'list', 'current generation');
    values.retire(6);
    expect(values.get(hostFence(first, 5, STAMP), 'list')).toBeUndefined();
    expect(values.get(hostFence(otherWorkspace, 6, OTHER_STAMP), 'list')).toBe('current generation');
    values.retire(null);
    expect(values.get(hostFence(otherWorkspace, 6, OTHER_STAMP), 'list')).toBeUndefined();
  });

  it('deletes only under the exact fence and refuses a forged fence', () => {
    const values = new FencedValues<string>();
    values.set(hostFence(first, 6, STAMP), 'new-chat', 'current');
    values.delete(hostFence(first, 5, STAMP), 'new-chat');
    values.delete(hostFence(first, 6, OTHER_STAMP), 'new-chat');
    expect(values.get(hostFence(first, 6, STAMP), 'new-chat')).toBe('current');
    values.delete(hostFence(first, 6, STAMP), 'new-chat');
    expect(values.get(hostFence(first, 6, STAMP), 'new-chat')).toBeUndefined();
    expect(() => values.set({ location: LOCAL_LOCATION_KEY_V1, accountGeneration: 6 }, 'new-chat', 'x')).toThrow(TypeError);
    expect(() => values.set({ location: workLocationKeyV1(first), accountGeneration: null }, 'new-chat', 'x')).toThrow(TypeError);
    expect(() => values.set({ location: workLocationKeyV1(first), accountGeneration: 6 }, 'new-chat', 'x')).toThrow(TypeError);
  });

  it('permits persistence for local state only', () => {
    expect(mayPersist(hostFence(LOCAL_LOCATION, null))).toBe(true);
    expect(mayPersist(requestFence(hostFence(LOCAL_LOCATION, null), 4))).toBe(true);
    expect(mayPersist(hostFence(first, 0, STAMP))).toBe(false);
    expect(mayPersist({ location: LOCAL_LOCATION_KEY_V1, accountGeneration: 0 })).toBe(false);
    expect(mayPersist({ location: LOCAL_LOCATION_KEY_V1, accountGeneration: null, custodyStamp: STAMP })).toBe(false);
  });
});

describe('availability', () => {
  const inputs = (value: Partial<LocationInputs> = {}): LocationInputs =>
    ({ safeMode: false, accountState: 'signed-in', context: context(first, 3), ...value });
  const notSignedIn: (NanoAccountStateV1 | undefined)[] = ['signed-out', 'signing-in', 'expired', 'unsupported', 'offline', undefined];

  it.each(notSignedIn)('offers only this computer while the account is %s', (accountState) => {
    expect(availableLocations(inputs({ accountState }))).toEqual([LOCAL_LOCATION]);
    expect(cloudFamily(inputs({ accountState }), 'conversations')).toBeUndefined();
  });

  it('offers only this computer in safe mode, without a context or without a family', () => {
    const cases = [inputs({ safeMode: true }), inputs({ safeMode: undefined as unknown as boolean }), inputs({ context: null }),
      inputs({ context: { ...context(first, 3), families: [] } })];
    for (const value of cases) {
      expect(availableLocations(value)).toEqual([LOCAL_LOCATION]);
      expect(cloudFamily(value, 'conversations')).toBeUndefined();
    }
  });

  it('offers the reported cloud location and its family when every condition holds', () => {
    expect(availableLocations(inputs())).toEqual([LOCAL_LOCATION, first]);
    expect(cloudFamily(inputs(), 'conversations')).toEqual({ id: 'conversations', version: 1 });
  });

  it('computes without network, storage or host access', () => {
    const io = vi.fn(() => { throw new Error('I/O while computing locations'); });
    for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource']) vi.stubGlobal(name, io);
    for (const name of ['localStorage', 'sessionStorage', 'indexedDB', '__TAURI_INTERNALS__']) vi.stubGlobal(name, new Proxy({}, { get: io, has: io }));
    for (const accountState of [...notSignedIn, 'signed-in' as const]) {
      for (const safeMode of [false, true]) {
        for (const value of [null, context(first, 3)]) {
          availableLocations({ safeMode, accountState, context: value });
          cloudFamily({ safeMode, accountState, context: value }, 'conversations');
        }
      }
    }
    vi.unstubAllGlobals();
    expect(io).not.toHaveBeenCalled();
  });
});

describe('conversation identity', () => {
  it('names the cloud location in the scope and keeps native conversations local', () => {
    const identity = cloudConversationIdentity(first, 'srv_session01');
    expect(identity).toEqual({ location: 'cloud', scopeId: workLocationKeyV1(first), sessionId: 'srv_session01' });
    expect(conversationLocationKey(identity)).toBe(workLocationKeyV1(first));
    expect(conversationLocationKey({ location: 'native', scopeId: 'workspace', sessionId: 'chat' })).toBe(LOCAL_LOCATION_KEY_V1);
    expect(conversationLocationKey({ location: 'cloud', scopeId: 'synthetic-account', sessionId: 'synthetic-cloud' })).toBeUndefined();
    expect(conversationLocationKey({ location: 'cloud', scopeId: LOCAL_LOCATION_KEY_V1, sessionId: 'chat' })).toBeUndefined();
    expect(() => cloudConversationIdentity(LOCAL_LOCATION as never, 'srv_session01')).toThrow(TypeError);
    expect(() => cloudConversationIdentity(first, '')).toThrow(TypeError);
  });

  it('gives an equal server session id its own conversation key per account, workspace and profile', () => {
    const locations = fixture.keyVectors.map((entry) => parseWorkLocation(entry.location))
      .filter((location): location is CloudWorkLocationV1 => location?.kind === 'cloud');
    const keys = locations.map((location) => conversationKey(cloudConversationIdentity(location, 'srv_session01')));
    expect(locations.length).toBe(fixture.keyVectors.length - 1);
    expect(new Set(keys).size).toBe(locations.length);
  });

  it('does not apply a late answer for the first account after the real controller moves to the second', async () => {
    const sessionId = 'srv_session01';
    const firstIdentity = cloudConversationIdentity(first, sessionId);
    const secondIdentity = cloudConversationIdentity(otherAccount, sessionId);
    expect(conversationKey(firstIdentity)).not.toBe(conversationKey(secondIdentity));
    const history = deferred<ConversationSnapshot['blocks']>();
    const controller = new ConversationController({ identity: firstIdentity, readHistory: () => history.promise }, snapshot(sessionId));
    const issued = requestFence(hostFence(first, 3, STAMP), controller.generation);
    const late = expect(controller.readHistory()).rejects.toMatchObject({ name: 'AbortError' });
    controller.setOwner({ identity: secondIdentity }, snapshot(sessionId));
    const current = requestFence(hostFence(otherAccount, 3, OTHER_STAMP), controller.generation);
    history.resolve([{ id: 'private', kind: 'assistant', status: 'complete', text: 'History of the first account' }]);
    await late;
    expect(controller.owner?.identity).toEqual(secondIdentity);
    expect(controller.snapshot?.blocks.map((block) => block.id)).toEqual(['user', 'answer']);
    // A late stream snapshot of the first owner is refused as well.
    expect(() => controller.update(firstIdentity, snapshot(sessionId))).toThrow('another conversation');
    expect(accepts(current, issued, hostFence(first, 3, STAMP))).toBe(false);
  });
});

describe('shared bundle boundary', () => {
  it('imports only contracts and uses no storage, network, timer, host or Svelte state', () => {
    const source = readFileSync(new URL('./workLocation.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"]([^'"]+)['"]/g)].map((match) => match[1]);
    expect(specifiers.length).toBeGreaterThan(0);
    for (const specifier of specifiers) expect(specifier).toMatch(/^(?:\.\.\/){5}contracts\/[\w-]+$/);
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/\b(?:localStorage|sessionStorage|indexedDB|fetch|XMLHttpRequest|WebSocket|EventSource|setTimeout|setInterval|requestAnimationFrame|invoke|__TAURI\w*)\b|\$(?:state|derived|effect)\b/);
  });
});
