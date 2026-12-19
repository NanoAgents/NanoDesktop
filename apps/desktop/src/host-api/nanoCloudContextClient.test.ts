import { describe, expect, it } from 'vitest';
import { NANO_CLOUD_CONTEXT_COMMAND_V2, type CloudLocationContextV2 } from '../../../../contracts/work-location-v2';
import { createNanoCloudContextClient } from './nanoCloudContextClient';
import type { HostInvoke } from './transport';

const STAMP = 'ctxStamp00000000000001';
const context: CloudLocationContextV2 = {
  location: { kind: 'cloud', accountId: 'usr_synthetic', workspaceId: 'ws_synthetic', profileId: 'prf_1' },
  accountGeneration: 4,
  families: [{ id: 'conversations', version: 1 }, { id: 'conversations', version: 2 }],
  custodyStamp: STAMP,
};

function source(answer: unknown) {
  const calls: { command: string; args: unknown }[] = [];
  const invoke: HostInvoke = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
    calls.push({ command, args });
    if (answer instanceof Error) throw answer;
    return answer as T;
  };
  return { calls, client: createNanoCloudContextClient(invoke) };
}

describe('additive cloud family discovery', () => {
  it('constructs without I/O and reads only the named v2 context command', async () => {
    const { calls, client } = source({ protocol: 3, context });
    expect(calls).toEqual([]);
    expect(await client.context()).toEqual(context);
    expect(calls).toEqual([{ command: NANO_CLOUD_CONTEXT_COMMAND_V2, args: undefined }]);
  });

  it('offers no location for a refused, old, malformed or unsupported host answer', async () => {
    const { custodyStamp: _omitted, ...unstamped } = context;
    const answers = [new Error('synthetic refused'), null, { protocol: 3, context: null },
      // Hosts of another context protocol: before custody stamps (1 and 2, with
      // or without a stamp) and a newer one. None of them yields a fence.
      { protocol: 1, context }, { protocol: 2, context: unstamped }, { protocol: 2, context }, { protocol: 4, context },
      { protocol: 3, context: unstamped },
      { protocol: 3, context: { ...context, custodyStamp: 'too-short' } },
      { protocol: 3, context: { ...context, families: [{ id: 'graphs', version: 1 }] } },
      { protocol: 3, context: { ...context, families: [...context.families, { id: 'future', version: 1 }] } },
      { protocol: 3, context, secret: 'unexpected' }];
    for (const answer of answers) {
      const { calls, client } = source(answer);
      expect(await client.context()).toBeNull();
      expect(calls).toHaveLength(1);
    }
  });
});
