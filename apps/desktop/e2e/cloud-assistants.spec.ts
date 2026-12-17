import type { Page } from '@playwright/test';
import { NANO_CLOUD_OPEN_ASSISTANT_V1 } from '../../../contracts/nano-cloud-assistants-v1';
import { expect, test } from './fixtures';
import { workLocation } from './work-location';

async function launches(page: Page, action: 'hold' | 'release' | 'count' = 'count') {
  return page.evaluate(async ([path, name, key]) => {
    const { currentLabNanoCloud: host } = await import(/* @vite-ignore */ path) as {
      currentLabNanoCloud: { calls: string[]; hold(id: string): void; release(id: string): void };
    };
    if (name === 'hold') host.hold(key);
    if (name === 'release') host.release(key);
    return host.calls.filter((call) => call === key).length;
  }, ['/src/host-api/lab/nanoCloudFake.ts', action, NANO_CLOUD_OPEN_ASSISTANT_V1] as const);
}

for (const grant of ['none', 'new', 'department']) {
  test('only an advertised assistant action appears · ' + grant, async ({ lab, page }) => {
    await lab.open('demo', '&nano=signed-in&cloudRich=off&cloudAssistants=' + grant);
    await workLocation(page).choose('Nano Cloud');
    await expect(lab.sidebar.getByRole('button', { name: 'Synthetic: trip ideas for Porto' })).toBeVisible();
    await expect(lab.sidebar.getByRole('button', { name: 'Create assistant' })).toHaveCount(grant === 'new' ? 1 : 0);
    await expect(lab.sidebar.getByRole('button', { name: 'Department assistants' })).toHaveCount(grant === 'department' ? 1 : 0);
    expect(await launches(page)).toBe(0);
  });
}

test('keyboard launches keep the current conversation and draft, even while the window opens', async ({ lab, page }) => {
  await lab.open('demo', '&nano=signed-in&cloudAssistants=both');
  await workLocation(page).choose('Nano Cloud');
  const create = lab.sidebar.getByRole('button', { name: 'Create assistant', exact: true });
  const department = lab.sidebar.getByRole('button', { name: 'Department assistants', exact: true });
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Keep this draft');
  await launches(page, 'hold');
  await lab.sidebar.getByRole('button', { name: /^New conversation/ }).focus();
  await page.keyboard.press('Tab');
  await expect(create).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(create).toHaveAttribute('aria-busy', 'true');
  await expect(department).toBeDisabled();
  expect(await launches(page, 'release')).toBe(1);
  await expect(create).toBeEnabled();
  await create.focus();
  await page.keyboard.press('Tab');
  await expect(department).toBeFocused();
  await page.keyboard.press('Space');
  await expect.poll(() => launches(page)).toBe(2);
  await expect(department).toBeEnabled();
  await expect(composer).toHaveValue('Keep this draft');
  await expect(page.getByRole('heading', { name: 'New conversation', level: 1 })).toBeVisible();
  await expect(lab.sidebar.getByRole('alert')).toHaveCount(0);
});

test('a revoked creation grant leaves other actions available without retry', async ({ lab, page }) => {
  await lab.open('demo', '&nano=signed-in&cloudAssistants=revoked');
  await workLocation(page).choose('Nano Cloud');
  const create = lab.sidebar.getByRole('button', { name: 'Create assistant' });
  await create.click();
  await expect(lab.sidebar.getByRole('alert')).toHaveText('Assistant creation is unavailable in this workspace.');
  await expect(create).toHaveCount(0);
  await lab.sidebar.getByRole('button', { name: 'Department assistants' }).click();
  await expect.poll(() => launches(page)).toBe(2);
  await expect(lab.sidebar.getByRole('alert')).toHaveCount(0);
  await expect(create).toHaveCount(0);
});
