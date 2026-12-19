import { describe, expect, it } from 'vitest';
import { hasCloudFamily, parseCloudLocationContextV2, parseNanoCloudContextAnswerV2 } from './cloudFamilies';
import { parseCloudLocationContext } from './workLocation';

const location = { kind: 'cloud', accountId: 'synthetic-owner', workspaceId: 'ws_1', profileId: 'prf_1' };
const family = { id: 'conversations', version: 1 };
const STAMP = 'AAAAAAAAAAAAAAAAAAAAAA';
const context = { location, accountGeneration: 7, families: [family, { id: 'conversations', version: 2 }, { id: 'graphs', version: 1 }], custodyStamp: STAMP };

describe('cloud family context v2', () => {
  it('accepts the implemented family pairs, keeping both conversation versions', () => {
    const decoded = parseNanoCloudContextAnswerV2({ protocol: 3, context });
    expect(decoded?.context).toEqual(context);
    expect(hasCloudFamily(decoded?.context, { id: 'graphs', version: 1 })).toBe(true);
    expect(hasCloudFamily(decoded?.context, { id: 'voice', version: 1 })).toBe(false);
    expect(Object.isFrozen(decoded?.context?.families)).toBe(true);
  });

  it('keeps v1 strict and accepts absence without offering any family', () => {
    expect(parseCloudLocationContext(context)).toBeUndefined();
    expect(parseCloudLocationContext({ ...context, families: [family] })).toBeDefined();
    expect(parseNanoCloudContextAnswerV2({ protocol: 3, context: null })).toEqual({ protocol: 3, context: null });
    expect(hasCloudFamily(null, { id: 'graphs', version: 1 })).toBe(false);
  });

  it.each([
    [],
    [{ id: 'conversations', version: 2 }],
    [family, family],
    [family, { id: 'future', version: 1 }],
    [family, { id: 'graphs', version: 2 }],
    [family, { id: 'graphs', version: '1' }],
    [family, { id: 'graphs', version: 1, endpoint: 'forbidden' }],
  ])('refuses missing baseline, duplicates and unsupported IPC declarations: %j', (...families) => {
    expect(parseCloudLocationContextV2({ ...context, families })).toBeUndefined();
  });

  it('refuses accessors, sparse arrays and extra properties without running code', () => {
    let called = false;
    const bad = { get id() { called = true; return 'graphs'; }, version: 1 };
    expect(parseCloudLocationContextV2({ ...context, families: [family, bad] })).toBeUndefined();
    expect(called).toBe(false);
    expect(parseCloudLocationContextV2({ ...context, families: [family, , { id: 'graphs', version: 1 }] })).toBeUndefined();
    expect(parseNanoCloudContextAnswerV2({ protocol: 3, context, token: 'forbidden' })).toBeUndefined();
    // Another context protocol is another host: 1 and 2 (before custody stamps), even with a stamp, and a newer one.
    for (const protocol of [1, 2, 4]) expect(parseNanoCloudContextAnswerV2({ protocol, context })).toBeUndefined();
  });

  it('requires a cloud identity and valid account generation', () => {
    expect(parseCloudLocationContextV2({ ...context, location: { kind: 'local' } })).toBeUndefined();
    expect(parseCloudLocationContextV2({ ...context, accountGeneration: null })).toBeUndefined();
    expect(parseCloudLocationContextV2({ ...context, accountGeneration: -1 })).toBeUndefined();
    expect(parseCloudLocationContextV2({ ...context, location: { ...location, accountId: '' } })).toBeUndefined();
    const { custodyStamp: _omitted, ...unstamped } = context;
    expect(parseCloudLocationContextV2(unstamped)).toBeUndefined();
    expect(parseCloudLocationContextV2({ ...context, custodyStamp: null })).toBeUndefined();
    expect(parseCloudLocationContextV2({ ...context, custodyStamp: 'too-short' })).toBeUndefined();
  });
});
