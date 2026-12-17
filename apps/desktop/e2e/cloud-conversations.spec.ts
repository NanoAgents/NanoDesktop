import type { Locator, Page } from '@playwright/test';
import { workLocation } from './work-location';
import { NANO_CLOUD_COMMANDS_V1 as C } from '../../../contracts/nano-cloud-v1';
import { NANO_CLOUD_COMMANDS_V2 as S } from '../../../contracts/nano-cloud-v2';
import { expect, test, type Lab } from './fixtures';

/**
 * Personal Nano Cloud conversations in the same shell (ADR-084) on
 * the synthetic UI Lab host. Every conversation, reply and decision here is
 * synthetic (`src/host-api/lab/nanoCloudFake.ts`); no model, account or
 * server is involved. Probes import that module from the dev server to read
 * the host's call log and to hold a command's answers. Streams use the
 * consumer-driven v2 commands (`S`); the shell calls no v1 stream command.
 */
const CLOUD_FAKE = '/src/host-api/lab/nanoCloudFake.ts';
const TRANSPORT = '/src/host-api/transport.ts';
const PORTO = 'Synthetic: trip ideas for Porto';
const MEALS = 'Synthetic: weekly meal plan';
const RETRO = 'Synthetic: team retro notes';

interface CloudProbe {
  calls: string[];
  hold(command: string): void;
  release(command: string): void;
  openStreams(): number;
}

async function probe<T>(page: Page, run: string, argument: string = ''): Promise<T> {
  return page.evaluate(
    async ([path, action, value]) => {
      const fake = ((await import(/* @vite-ignore */ path)) as { currentLabNanoCloud?: CloudProbe }).currentLabNanoCloud;
      if (fake === undefined) throw new Error('No Lab cloud host.');
      if (action === 'calls') return [...fake.calls];
      if (action === 'streams') return fake.openStreams();
      if (action === 'hold') return fake.hold(value);
      return fake.release(value);
    },
    [CLOUD_FAKE, run, argument] as const,
  ) as Promise<T>;
}

const cloudCalls = (page: Page): Promise<string[]> => probe<string[]>(page, 'calls');
const openStreams = (page: Page): Promise<number> => probe<number>(page, 'streams');
const hold = (page: Page, command: string): Promise<void> => probe<void>(page, 'hold', command);
const release = (page: Page, command: string): Promise<void> => probe<void>(page, 'release', command);
const count = (calls: readonly string[], command: string): number => calls.filter((call) => call === command).length;

/** Another window or device chose another Nano workspace: the host's account status changes. */
async function selectWorkspace(page: Page, workspaceId: string): Promise<void> {
  await page.evaluate(
    async ([path, id]) => {
      const transport = (await import(/* @vite-ignore */ path)) as { hostInvoke(command: string, args?: Record<string, unknown>): Promise<unknown> };
      await transport.hostInvoke('nano_account_select_workspace_v1', { request: { workspaceId: id } });
    },
    [TRANSPORT, workspaceId] as const,
  );
}

function shell(lab: Lab, page: Page) {
  const picker = workLocation(page);
  return {
    picker,
    conversations: lab.sidebar.getByRole('list', { name: 'Conversations' }),
    newConversation: lab.sidebar.getByRole('button', { name: /^New conversation/ }),
    composer: page.getByRole('textbox', { name: 'Message', exact: true }),
    messages: page.getByRole('region', { name: 'Conversation messages' }),
    title: (name: string): Locator => page.getByRole('heading', { name, level: 1 }),
  };
}

async function openCloud(lab: Lab, page: Page) {
  const view = shell(lab, page);
  await view.picker.choose('Nano Cloud');
  await expect(view.conversations.getByRole('button', { name: PORTO })).toBeVisible();
  return view;
}

test('each location keeps its route and drafts across switches and a reload; nothing is sent or stopped', async ({ lab, page }) => {
  await lab.open('demo', '&nano=signed-in');
  await lab.chat('Plan a weekend in Lisbon').click();
  const view = shell(lab, page);
  await expect(view.messages).toBeVisible();
  await view.composer.fill('A local draft');

  await openCloud(lab, page);
  await expect(view.title('New conversation')).toBeVisible();
  await view.composer.fill('A new cloud conversation');
  await view.conversations.getByRole('button', { name: MEALS }).click();
  await expect(view.title(MEALS)).toBeVisible();
  await expect(view.messages.getByText('Synthetic update: Friday is now vegetable tacos.')).toBeVisible();
  await expect(view.conversations.getByRole('button', { name: MEALS })).toHaveAttribute('aria-current', 'page');
  await expect(view.composer).toHaveValue('');
  await view.composer.fill('A reply about meals');

  await view.picker.choose('This computer');
  await expect(view.messages).toBeVisible();
  await expect(view.composer).toHaveValue('A local draft');
  await view.picker.choose('Nano Cloud');
  await expect(view.title(MEALS)).toBeVisible();
  await expect(view.composer).toHaveValue('A reply about meals');
  await view.composer.fill('A reply about meals, edited');

  // A reload right after typing: the cloud of the last run shows again once the host reports exactly that owner.
  await page.reload();
  await expect(lab.sidebar).toBeVisible();
  await expect(view.picker.trigger).toHaveAccessibleName('Work location: Nano Cloud');
  await expect(view.title(MEALS)).toBeVisible();
  await expect(view.composer).toHaveValue('A reply about meals, edited');
  await view.newConversation.click();
  await expect(view.title('New conversation')).toBeVisible();
  await expect(view.composer).toHaveValue('A new cloud conversation');
  await view.picker.choose('This computer');
  await expect(view.messages).toBeVisible();
  await expect(view.composer).toHaveValue('A local draft');

  const calls = await cloudCalls(page);
  for (const command of [C.send, S.send, C.stop, C.approval]) expect(calls, `no ${command}`).not.toContain(command);
});

test('a running reply keeps streaming while this computer is shown without sending, stopping or reconnecting', async ({ lab, page }) => {
  await lab.open('demo', '&nano=signed-in');
  const view = await openCloud(lab, page);
  await view.conversations.getByRole('button', { name: PORTO }).click();
  await expect(view.title(PORTO)).toBeVisible();
  await view.composer.fill('Please write a long synthetic answer');
  await view.composer.press('Enter');
  await expect(view.messages.getByText('Please write a long synthetic answer')).toBeVisible();
  await expect(view.messages.getByText(/Synthetic part 1\./)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop reply' })).toBeVisible();
  expect(await openStreams(page)).toBe(1);

  await view.picker.choose('This computer');
  await expect(view.picker.trigger).toHaveAccessibleName('Work location: This computer');
  let calls = await cloudCalls(page);
  expect(count(calls, S.send)).toBe(1);
  expect(count(calls, C.stop)).toBe(0);
  expect(count(calls, S.closeStream), 'switching locations must preserve the same reader').toBe(0);

  await view.picker.choose('Nano Cloud');
  await expect(view.title(PORTO)).toBeVisible();
  await expect(view.composer).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Reconnect', exact: true })).toHaveCount(0);
  await expect(view.messages.getByText(/Synthetic part 16\./)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Stop reply' })).toHaveCount(0);
  await expect(page.getByText(/stopped following this reply/)).toHaveCount(0);

  calls = await cloudCalls(page);
  expect(count(calls, S.send), 'sent exactly once').toBe(1);
  expect(count(calls, C.stop), 'never stopped').toBe(0);
  expect(count(calls, S.turnEvents), 'the reader was never replaced').toBe(0);
  expect(count(calls, S.closeStream), 'the reader finished on its own').toBe(0);
  await expect.poll(() => openStreams(page)).toBe(0);
  for (const command of [C.send, C.turnEvents, C.closeStream]) expect(calls, `no v1 ${command}`).not.toContain(command);
  // The person's message is shown once, as the history saved it.
  await expect(view.messages.getByText('Please write a long synthetic answer', { exact: true })).toHaveCount(1);
});

test('an approval is answered once; Stop stops only the shown reply', async ({ lab, page }) => {
  await lab.open('demo', '&nano=signed-in');
  const view = await openCloud(lab, page);
  await view.composer.fill('This needs approval before it runs');
  await view.composer.press('Enter');
  const allow = page.getByRole('button', { name: 'Allow once', exact: true });
  await expect(allow).toBeVisible();
  await expect(page.getByText('echo synthetic')).toBeVisible();
  // The server named the new conversation; it is open and listed.
  await expect(view.title('This needs approval before it runs')).toBeVisible();
  await allow.click();
  await expect(view.messages.getByText('This is a synthetic Nano Cloud reply.')).toBeVisible();
  await expect(allow).toHaveCount(0);
  expect(count(await cloudCalls(page), C.approval)).toBe(1);
  await expect(view.conversations.getByRole('button', { name: 'This needs approval before it runs' })).toBeVisible();

  await view.composer.fill('Now a long one to stop');
  await view.composer.press('Enter');
  await expect(view.messages.getByText(/Synthetic part 1\./)).toBeVisible();
  await page.getByRole('button', { name: 'Stop reply' }).click();
  await expect(page.getByRole('button', { name: /^Stop reply|^Stopping/ })).toHaveCount(0);
  const calls = await cloudCalls(page);
  expect(count(calls, C.stop)).toBe(1);
  expect(count(calls, S.send)).toBe(2);
  await expect(view.messages.getByText(/Synthetic part 16\./)).toHaveCount(0);
});

test('a late answer never paints another conversation or another owner', async ({ lab, page }) => {
  await lab.open('demo', '&nano=signed-in');
  const view = await openCloud(lab, page);

  // Two history reads in flight: the first one's answer arrives while the second conversation is shown.
  await hold(page, C.history);
  await view.conversations.getByRole('button', { name: PORTO }).click();
  await view.conversations.getByRole('button', { name: MEALS }).click();
  await expect(view.title(MEALS)).toBeVisible();
  await release(page, C.history);
  await expect(view.messages.getByText('Synthetic update: Friday is now vegetable tacos.')).toBeVisible();
  await expect(page.getByText(/Ribeira/)).toHaveCount(0);
  await view.composer.fill('A draft of the personal workspace');

  // The list of the personal workspace is still read when another window selects the team workspace.
  await hold(page, C.conversations);
  await lab.sidebar.getByRole('button', { name: 'Refresh conversations' }).click();
  await selectWorkspace(page, 'ws_synthetic02');
  await expect(page.getByText('Saved in Nano Cloud, workspace Team.', { exact: true })).toBeVisible();
  await expect(view.title(MEALS)).toHaveCount(0);
  await release(page, C.conversations);
  await expect(view.conversations.getByRole('button', { name: RETRO })).toBeVisible();
  await expect(view.conversations.getByRole('button', { name: PORTO })).toHaveCount(0);
  await expect(view.conversations.getByRole('button', { name: MEALS })).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(view.composer, 'drafts belong to their owner').toHaveValue('');

  await selectWorkspace(page, 'ws_synthetic01');
  await expect(view.conversations.getByRole('button', { name: PORTO })).toBeVisible();
  await expect(view.title(MEALS)).toBeVisible();
  await expect(view.composer).toHaveValue('A draft of the personal workspace');
});

test('a device revoked halfway through a reply retires the cloud owner; nothing is sent again, stopped or read after it', async ({ lab, page }) => {
  await lab.open('demo', '&nano=signed-in&cloud=revoked');
  const view = await openCloud(lab, page);
  await view.conversations.getByRole('button', { name: PORTO }).click();
  await expect(view.title(PORTO)).toBeVisible();
  await view.composer.fill('Please write a long synthetic answer');
  await view.composer.press('Enter');
  await expect(view.messages.getByText(/Synthetic part 1\./)).toBeVisible();
  // The host's one check after the cut finds the device revoked: the account expired, so no cloud location is offered.
  await expect(view.picker.trigger).toHaveCount(0);
  await expect(view.conversations, 'the cloud navigation is gone').toHaveCount(0);
  await expect(lab.rail.getByRole('button', { name: 'Pipelines', exact: true })).toBeVisible();
  await expect(lab.chat('Plan a weekend in Lisbon'), 'local projects and chats are shown').toBeVisible();
  const calls = await cloudCalls(page);
  expect(count(calls, S.send)).toBe(1);
  expect(count(calls, C.stop)).toBe(0);
  expect(count(calls, S.turnEvents)).toBe(0);
  expect(await openStreams(page), 'the host dropped the reader').toBe(0);
  await page.waitForTimeout(750);
  expect(count(await cloudCalls(page), S.readStream), 'nothing is read after the revoked end').toBe(count(calls, S.readStream));
});

test('a connection dropped halfway through a reply keeps the cloud location; only Reconnect follows the reply again', async ({ lab, page }) => {
  await lab.open('demo', '&nano=signed-in&cloud=dropped');
  const view = await openCloud(lab, page);
  await view.conversations.getByRole('button', { name: PORTO }).click();
  await expect(view.title(PORTO)).toBeVisible();
  await view.composer.fill('Please write a long synthetic answer');
  await view.composer.press('Enter');
  await expect(view.messages.getByText(/Synthetic part 1\./)).toBeVisible();
  await expect(page.getByText('The connection to this reply was lost. It may still be running in Nano Cloud.')).toBeVisible();
  await expect(view.picker.trigger).toHaveAccessibleName('Work location: Nano Cloud');
  await view.composer.fill('A draft written while disconnected');
  // A detached turn may still be running. A second send must not replace its
  // identity/cursor or remove the way back to it, even through keyboard submit.
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await view.composer.press('Enter');
  expect(count(await cloudCalls(page), S.send), 'the original request is still the only send').toBe(1);
  await expect(view.composer).toHaveValue('A draft written while disconnected');
  await page.waitForTimeout(750);
  expect(count(await cloudCalls(page), S.turnEvents), 'nothing reconnects by itself').toBe(0);
  await page.getByRole('button', { name: 'Reconnect', exact: true }).click();
  await expect(view.messages.getByText(/Synthetic part 16\./)).toBeVisible({ timeout: 20_000 });
  await expect(view.composer).toHaveValue('A draft written while disconnected');
  const calls = await cloudCalls(page);
  expect(count(calls, S.send)).toBe(1);
  expect(count(calls, S.turnEvents)).toBe(1);
  expect(count(calls, C.stop)).toBe(0);
});

test('signing out forgets the cloud drafts of that account and keeps this computer as it was', async ({ lab, page }) => {
  await lab.open('demo', '&nano=signed-in');
  await lab.chat('Plan a weekend in Lisbon').click();
  const view = shell(lab, page);
  await view.composer.fill('A local draft');
  await openCloud(lab, page);
  await view.composer.fill('A cloud draft to forget');
  await view.picker.choose('This computer');
  await expect(view.composer).toHaveValue('A local draft');
  const cloudKeys = () => page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes('"cloud"')));
  await expect.poll(cloudKeys).not.toEqual([]);

  const sections = await lab.openSettings();
  await sections.getByRole('button', { name: 'Nano account' }).press('Enter');
  await page.getByRole('button', { name: 'Sign out', exact: true }).press('Enter');
  await expect(view.picker.trigger).toHaveCount(0);
  await expect.poll(cloudKeys).toEqual([]);
  const after = (await cloudCalls(page)).length;
  await page.waitForTimeout(750);
  expect((await cloudCalls(page)).length, 'nothing is asked after the sign-out').toBe(after);

  await lab.chat('Plan a weekend in Lisbon').click();
  await expect(view.composer).toHaveValue('A local draft');

  // The Lab signs in again on a reload: the forgotten draft and the cloud selection do not come back.
  await page.reload();
  await expect(lab.sidebar).toBeVisible();
  await expect(view.picker.trigger).toHaveAccessibleName('Work location: This computer');
  await view.picker.choose('Nano Cloud');
  await expect(view.title('New conversation')).toBeVisible();
  await expect(view.composer).toHaveValue('');
});
