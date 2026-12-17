import type { Page } from '@playwright/test';
import { NANO_CLOUD_OPEN_ASSISTANT_V1 } from '../../../contracts/nano-cloud-assistants-v1';
import { NANO_CLOUD_OPEN_BUSINESS_SECTION_V1 as SECTION } from '../../../contracts/nano-cloud-business-sections-v1';
import { expect, test } from './fixtures';
import { workLocation } from './work-location';

async function launches(page: Page, action: 'hold' | 'release' | 'count' = 'count', command: string = NANO_CLOUD_OPEN_ASSISTANT_V1) {
  return page.evaluate(async ([path, name, key]) => {
    const { currentLabNanoCloud: host } = await import(/* @vite-ignore */ path) as {
      currentLabNanoCloud: { calls: string[]; hold(id: string): void; release(id: string): void };
    };
    if (name === 'hold') host.hold(key);
    if (name === 'release') host.release(key);
    return host.calls.filter((call) => call === key).length;
  }, ['/src/host-api/lab/nanoCloudFake.ts', action, command] as const);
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

for (const audience of ['legacy', 'member', 'admin']) {
  test('company shortcuts for ' + audience, async ({ lab, page }) => {
    await lab.open('demo', '&nano=signed-in&cloudCases=ready&cloudSections=' + audience);
    await workLocation(page).choose('Nano Cloud');
    const view = lab.sidebar;
    await expect(view.getByRole('button', { name: 'Synthetic: trip ideas for Porto' })).toBeVisible();
    const section = view.getByRole('group', { name: 'Company sections' });
    await expect(section).toHaveCount(audience === 'legacy' ? 0 : 1);
    expect(await launches(page, 'count', SECTION)).toBe(0);
    if (audience === 'legacy') return;
    const usage = section.getByRole('button', { name: 'Usage and costs' });
    await expect(usage).toHaveAccessibleDescription('Employees see their own costs. Company reports require separate access.');
    await expect(section.getByRole('button', { name: 'Company employees' })).toBeVisible();
    for (const name of ['Company devices', 'Company audit log']) {
      await expect(section.getByRole('button', { name })).toHaveCount(audience === 'admin' ? 1 : 0);
    }
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('Do not send');
    await launches(page, 'hold', SECTION);
    await usage.focus();
    await page.keyboard.press('Enter');
    await expect(usage).toHaveAttribute('aria-busy', 'true');
    await expect(section.getByRole('button', { name: 'Company employees' })).toBeDisabled();
    expect(await launches(page, 'release', SECTION)).toBe(1);
    await expect(usage).toBeEnabled();
    await expect(composer).toHaveValue('Do not send');
  });
}

test('a revoked company section is not retried, and does not open a fallback', async ({ lab, page }) => {
  await lab.open('demo', '&nano=signed-in&cloudCases=ready&cloudSections=revoked');
  await workLocation(page).choose('Nano Cloud');
  const audit = lab.sidebar.getByRole('button', { name: 'Company audit log' });
  await audit.click();
  await expect(audit).toHaveCount(0);
  await expect(lab.sidebar.getByRole('alert')).toHaveText('This company section is unavailable. Check your access in the cloud.');
  await lab.sidebar.getByRole('button', { name: 'Company employees' }).click();
  await expect.poll(() => launches(page, 'count', SECTION)).toBe(2);
  await expect(audit).toHaveCount(0);
  await expect(lab.sidebar.getByRole('alert')).toHaveCount(0);
});
