import { describe, expect, it } from 'vitest';
import fixture from '../../../../contracts/fixtures/unified-shell/nano-cloud-rich-v1.json';
import type { HostFenceV1 } from '../../../../contracts/work-location-v1';
import { NANO_CLOUD_ERROR_COPY } from './nanoCloudClient';
import { NANO_CLOUD_RICH_CODES, NANO_CLOUD_RICH_COMMANDS_V1 } from './nanoCloudRichWire';
import {
  NANO_CLOUD_RICH_ERROR_COPY,
  NanoCloudRichOperationError,
  createNanoCloudRichClient,
  nanoCloudRichError,
  nanoCloudRichErrorCopy,
} from './nanoCloudRichClient';
import { requestFence } from '../shared/location/workLocation';
import type { HostInvoke } from './transport';

const STAMP = 'AAAAAAAAAAAAAAAAAAAAAA';
const FENCE: HostFenceV1 = { ...(fixture.fence as HostFenceV1), custodyStamp: STAMP };
const fence = requestFence(FENCE, 3);
const host = { location: FENCE.location, accountGeneration: FENCE.accountGeneration, custodyStamp: STAMP };
const searchAnswer = { ...fixture.search.hostAnswer, fence: host };
const [HANDLE] = fixture.handles.valid;
const SESSION = fixture.steer.answerWire.sessionId;
const TURN = fixture.steer.answerWire.turnId;

/** A client whose host answers `answer` and records each call. */
function setup(answer: (command: string) => unknown) {
  const calls: { command: string; args: Record<string, unknown> | undefined }[] = [];
  const invoke: HostInvoke = async <T,>(command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    const value = answer(command);
    if (value instanceof Error || (typeof value === 'object' && value !== null && 'reject' in value)) {
      throw (value as { reject: unknown }).reject ?? value;
    }
    return value as T;
  };
  return { calls, client: createNanoCloudRichClient(invoke) };
}

describe('nano cloud rich client', () => {
  it('invokes each named command once with the request envelope', async () => {
    const { calls, client } = setup((command) =>
      command === NANO_CLOUD_RICH_COMMANDS_V1.search ? searchAnswer : { protocol: 1, fence: host, outcome: 'deleted' });
    await expect(client.search(fence, fixture.search.input, null)).resolves.toEqual(searchAnswer);
    await expect(client.deleteConversation(fence, SESSION)).resolves.toEqual({ protocol: 1, fence: host, outcome: 'deleted' });
    expect(calls).toEqual([
      { command: 'nano_cloud_search_v1', args: { request: { fence: host, query: fixture.search.input, sessionIds: null } } },
      { command: 'nano_cloud_delete_v1', args: { request: { fence: host, sessionId: SESSION } } },
    ]);
  });

  it('refuses a request it would not send without a host call', async () => {
    const { calls, client } = setup(() => ({}));
    const refused = [
      client.steer(fence, TURN, '  '),
      client.steer(fence, 'turn', 'x'),
      client.search(fence, '', null),
      client.branch(fence, SESSION, 0),
      client.decideLinked(fence, 7, 'run' as never),
      client.uploadStep(fence, 'not-a-handle'),
      client.saveFile(fence, ''),
      client.releaseFiles(fence, [HANDLE, 'x']),
      client.send(fence, { clientMessageId: 'cm_1', sessionId: null, message: ' ', model: null, files: [] }),
      client.send(fence, { clientMessageId: 'cm_1', sessionId: null, message: 'x', model: null, files: [HANDLE, HANDLE] }),
    ];
    for (const result of refused) await expect(result).rejects.toMatchObject({ name: 'NanoCloudRichOperationError', code: 'invalid' });
    expect(calls).toEqual([]);
  });

  it('turns an answer outside the contract into invalid-answer, also for a foreign fence shape', async () => {
    const { client } = setup(() => ({ protocol: 1, fence: { ...host, ownerGeneration: 3 }, outcome: 'deleted' }));
    await expect(client.deleteConversation(fence, SESSION)).rejects.toMatchObject({ code: 'invalid-answer' });
    const { client: other } = setup(() => ({ protocol: 1, fence: host, outcome: 'saved' }));
    await expect(other.saveFile(fence, HANDLE)).rejects.toMatchObject({ code: 'invalid-answer' });
  });

  it('keeps the code of a host refusal and nothing else', async () => {
    for (const code of [...NANO_CLOUD_RICH_CODES, 'stale-fence', 'safe-mode']) {
      const { client } = setup(() => ({ reject: { code } }));
      await expect(client.pickFiles(fence)).rejects.toMatchObject({ code });
      const { client: serialized } = setup(() => ({ reject: JSON.stringify({ code }) }));
      await expect(serialized.pickFiles(fence)).rejects.toMatchObject({ code });
    }
    for (const reject of [new Error('command not found'), { code: 'turn_busy' }, { code: 'turn-busy', detail: 'x' }, 'not json']) {
      const { client } = setup(() => ({ reject }));
      await expect(client.policy(fence)).rejects.toMatchObject({ code: 'unknown' });
    }
  });

  it('has an English source string for every code it reports', () => {
    expect(Object.keys(NANO_CLOUD_RICH_ERROR_COPY).sort()).toEqual([...NANO_CLOUD_RICH_CODES].sort());
    for (const code of [...NANO_CLOUD_RICH_CODES, ...Object.keys(NANO_CLOUD_ERROR_COPY)] as const) {
      const copy = nanoCloudRichErrorCopy(code as never);
      expect(typeof copy === 'string' && copy.length > 0, code).toBe(true);
    }
    expect(new NanoCloudRichOperationError('file-changed').message).toBe(NANO_CLOUD_RICH_ERROR_COPY['file-changed']);
    expect(nanoCloudRichError({ code: 'handle-unknown' }).code).toBe('handle-unknown');
  });
});
