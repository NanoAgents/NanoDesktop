import { expect, it, vi } from 'vitest';
import { hostFence, requestFence } from '../shared/location/workLocation';
import { nanoCloudHost } from './nanoCloudClient';
import { nanoCloudContextHost } from './nanoCloudContextClient';
import { nanoCloudRichHost } from './nanoCloudRichClient';
import { nanoCloudShellHost } from './nanoCloudStreamClient';
import { cloudCaseClient } from './nanoCloudCases';
import { hostInvoke, hostListen } from './transport';

vi.mock('./transport', () => ({ hostRemote: true, hostInvoke: vi.fn(), hostListen: vi.fn() }));

it('never routes credentials, messages, files or company pages through a remote desktop peer', async () => {
  const fence = requestFence(hostFence({
    kind: 'cloud', accountId: 'usr_synthetic01', workspaceId: 'ws_synthetic01', profileId: 'prf_101',
  }, 2), 1);
  expect(await nanoCloudHost.context()).toBeNull();
  expect(await nanoCloudContextHost.context()).toBeNull();
  await expect(nanoCloudHost.subscribe(() => undefined)).rejects.toMatchObject({ code: 'stale-fence' });
  await expect(nanoCloudShellHost.turns(fence)).rejects.toMatchObject({ code: 'stale-fence' });
  await expect(nanoCloudShellHost.readStream(fence, 'str_hidden')).rejects.toMatchObject({ code: 'stale-fence' });
  await expect(nanoCloudRichHost.pickFiles(fence)).rejects.toMatchObject({ code: 'stale-fence' });
  await expect(cloudCaseClient(() => fence).list()).rejects.toMatchObject({ code: 'stale-fence' });
  expect(hostInvoke).not.toHaveBeenCalled();
  expect(hostListen).not.toHaveBeenCalled();
});
