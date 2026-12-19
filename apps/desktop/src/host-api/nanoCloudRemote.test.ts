import { expect, it, vi } from 'vitest';
import { hostFence, requestFence } from '../shared/location/workLocation';
import { nanoCloudHost } from './nanoCloudClient';
import { nanoCloudContextHost } from './nanoCloudContextClient';
import { nanoCloudRichHost } from './nanoCloudRichClient';
import { nanoCloudShellHost } from './nanoCloudStreamClient';
import { cloudCaseClient } from './nanoCloudCases';
import { cloudShortcutClient } from './nanoCloudAssistants';
import { hostInvoke, hostListen } from './transport';

vi.mock('./transport', () => ({ hostRemote: true, hostInvoke: vi.fn(), hostListen: vi.fn() }));

const STAMP = 'rmtStamp00000000000001';

it('never routes credentials, messages, files or company pages through a remote desktop peer', async () => {
  const location = {
    kind: 'cloud', accountId: 'usr_synthetic01', workspaceId: 'ws_synthetic01', profileId: 'prf_101',
  } as const;
  const fence = requestFence(hostFence(location, 2, STAMP), 1);
  expect(await nanoCloudHost.context()).toBeNull();
  expect(await nanoCloudContextHost.context()).toBeNull();
  await expect(nanoCloudHost.subscribe(() => undefined)).rejects.toMatchObject({ code: 'stale-fence' });
  await expect(nanoCloudShellHost.turns(fence)).rejects.toMatchObject({ code: 'stale-fence' });
  await expect(nanoCloudShellHost.readStream(fence, 'str_hidden')).rejects.toMatchObject({ code: 'stale-fence' });
  await expect(nanoCloudRichHost.pickFiles(fence)).rejects.toMatchObject({ code: 'stale-fence' });
  await expect(cloudCaseClient(() => fence).list()).rejects.toMatchObject({ code: 'stale-fence' });
  const assistants = cloudShortcutClient({
    location,
    accountGeneration: 2,
    custodyStamp: STAMP,
    families: [
      { id: 'conversations', version: 1 }, { id: 'assistantcreate', version: 1 },
      { id: 'business', version: 1 }, { id: 'businessaudit', version: 1 },
    ],
  }, () => fence);
  expect(assistants.allows('new')).toBe(false);
  await expect(assistants.open('new')).rejects.toMatchObject({ code: 'feature-unavailable' });
  expect(assistants.allows('audit')).toBe(false);
  await expect(assistants.open('audit')).rejects.toMatchObject({ code: 'feature-unavailable' });
  expect(hostInvoke).not.toHaveBeenCalled();
  expect(hostListen).not.toHaveBeenCalled();
});
