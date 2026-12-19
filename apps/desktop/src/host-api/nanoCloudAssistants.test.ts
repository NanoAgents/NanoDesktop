import { describe, expect, it } from 'vitest';
import type { AssistantDestinationV1 } from '../../../../contracts/nano-cloud-assistants-v1';
import { hostFence, requestFence } from '../shared/location/workLocation';
import { parseCloudLocationContextV2 } from '../shared/location/cloudFamilies';
import { cloudShortcutClient } from './nanoCloudAssistants';
import type { HostInvoke } from './transport';

const STAMP = 'AAAAAAAAAAAAAAAAAAAAAA';
const location = { kind: 'cloud', accountId: 'usr_synthetic01', workspaceId: 'ws_synthetic01', profileId: 'prf_101' } as const;
const fence = hostFence(location, 4, STAMP);
const reply = { protocol: 1, fence };

function source(grants: string[], answer: unknown = reply) {
  const context = parseCloudLocationContextV2({ location, accountGeneration: 4,
    families: ['conversations', ...grants].map((id) => ({ id, version: 1 })), custodyStamp: STAMP })!;
  let generation = 7;
  const calls: { command: string; args: unknown }[] = [];
  const invoke: HostInvoke = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
    calls.push({ command, args });
    return answer as T;
  };
  const client = cloudShortcutClient(context, () => requestFence(fence, generation), invoke);
  return { calls, client, rebind: () => generation++ };
}

describe('fixed assistant destinations', () => {
  it.each([
    ['assistantcreate', 'new', 'department'],
    ['departmentassistants', 'department', 'new'],
  ] as const)('requires its own grant for %s and sends only the destination and host fence', async (grant, destination, other) => {
    const { client, calls } = source([grant]);
    expect(client.allows(destination)).toBe(true);
    expect(client.allows(other)).toBe(false);
    await expect(client.open(other)).rejects.toMatchObject({ code: 'feature-unavailable' });
    await client.open(destination);
    expect(calls).toEqual([{ command: 'nano_cloud_open_assistant_v1', args: { request: { fence, destination } } }]);
  });

  it('rejects legacy grants, unknown choices and address input before IPC', async () => {
    const old = source(['business', 'personas']);
    for (const key of ['department', 'new'] as const) {
      await expect(old.client.open(key)).rejects.toMatchObject({ code: 'feature-unavailable' });
    }
    const { client, calls } = source(['assistantcreate', 'departmentassistants']);
    for (const key of ['constructor', 'assistant/new', 'business/assistants', 'https://invalid.example/', 'new?return=/']) {
      await expect(client.open(key as AssistantDestinationV1)).rejects.toMatchObject({ code: 'feature-unavailable' });
    }
    expect([...old.calls, ...calls]).toEqual([]);
  });

  it('rejects a mismatched owner or response with extra fields, including an address', async () => {
    for (const invalid of [{ ...reply, protocol: 2 }, { ...reply, url: 'https://invalid.example/' }, null]) {
      await expect(source(['assistantcreate'], invalid).client.open('new')).rejects.toMatchObject({ code: 'invalid-answer' });
    }
    const stale = source(['assistantcreate'], { ...reply, fence: { ...fence, accountGeneration: 5 } });
    await expect(stale.client.open('new')).rejects.toMatchObject({ code: 'stale-fence' });
    const rotated = source(['assistantcreate'], { ...reply, fence: { ...fence, custodyStamp: 'BBBBBBBBBBBBBBBBBBBBBB' } });
    await expect(rotated.client.open('new')).rejects.toMatchObject({ code: 'stale-fence' });
    const { client, rebind } = source(['departmentassistants']);
    const opening = client.open('department');
    rebind();
    await expect(opening).rejects.toMatchObject({ code: 'stale-fence' });
  });
});

describe('company section launches', () => {
  it.each(['people', 'usage', 'devices', 'audit'] as const)('requires both grants for %s', async (destination) => {
    const grant = 'business' + destination;
    for (const unavailable of [['business', 'workcatalog', 'departmentassistants'], [grant]]) {
      const { client, calls } = source(unavailable);
      await expect(client.open(destination)).rejects.toMatchObject({ code: 'feature-unavailable' });
      expect(calls).toEqual([]);
    }
    const { client, calls } = source(['business', grant]);
    const other = destination === 'people' ? 'usage' : 'people';
    await expect(client.open(other)).rejects.toMatchObject({ code: 'feature-unavailable' });
    await client.open(destination);
    expect(calls).toEqual([{ command: 'nano_cloud_open_business_section_v1', args: { request: { fence, destination } } }]);
  });

  it('rejects changed custody or an untrusted launch answer', async () => {
    const grants = ['business', 'businessaudit'];
    const { client, rebind } = source(grants);
    const pending = client.open('audit');
    rebind();
    await expect(pending).rejects.toMatchObject({ code: 'stale-fence' });
    await expect(source(grants, { ...reply, url: 'https://invalid.example/' }).client.open('audit'))
      .rejects.toMatchObject({ code: 'invalid-answer' });
  });
});
