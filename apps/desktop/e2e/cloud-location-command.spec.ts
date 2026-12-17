import { expect, test, type Lab } from './fixtures';
import type { Page } from '@playwright/test';

async function chooseCloud(lab: Lab, page: Page): Promise<void> {
  await lab.nav('Search').focus();
  await page.keyboard.press('Enter');
  const palette = page.getByRole('dialog', { name: 'Search and commands' });
  const search = palette.getByPlaceholder('Search chats, projects and commands…');
  await expect(search).toBeFocused();
  await search.fill('Open Nano Cloud');
  const option = palette.getByRole('option', { name: 'Open Nano Cloud', exact: true });
  await expect(option).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(palette).toBeHidden();
}

test('the cloud command selects the same shell location and retains the local draft', async ({ lab, page }) => {
  await lab.open('demo', '&nano=signed-in');
  await lab.chat('Plan a weekend in Lisbon').click();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Stay on this computer');
  await chooseCloud(lab, page);
  await expect(page.getByRole('heading', { name: 'New conversation', level: 1 })).toBeVisible();
  await expect(lab.sidebar.getByRole('list', { name: 'Conversations' })).toBeVisible();
  await expect(lab.toast('Opening Nano Cloud…')).toHaveCount(0);
  // A local palette destination returns to the local route without submitting its draft.
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Search and commands' });
  await palette.getByPlaceholder('Search chats, projects and commands…').fill('Plan a weekend in Lisbon');
  await palette.getByRole('option', { name: /Plan a weekend in Lisbon/ }).click();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('Stay on this computer');
  expect(page.context().pages()).toHaveLength(1);
});

test('the cloud command respects an unsaved pipeline and returns keyboard focus after cancellation', async ({ lab, page }) => {
  await lab.open('demo', '&nano=signed-in');
  const editor = await lab.openPipelines();
  await editor.getByRole('button', { name: /^Chain/ }).click();
  await editor.getByRole('textbox', { name: 'Pipeline name' }).fill('Do not discard');
  await chooseCloud(lab, page);
  const dialog = page.getByRole('dialog', { name: 'Leave the pipeline editor?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Keep editing', exact: true }).press('Enter');
  await expect(dialog).toBeHidden();
  await expect(editor.getByRole('textbox', { name: 'Pipeline name' })).toHaveValue('Do not discard');
  await expect(lab.nav('Search')).toBeFocused();
  await chooseCloud(lab, page);
  await dialog.getByRole('button', { name: 'Discard changes', exact: true }).press('Enter');
  await expect(page.getByRole('heading', { name: 'New conversation', level: 1 })).toBeVisible();
});

test('the palette offers no cloud action without a cloud location', async ({ lab, page }) => {
  for (const [scenario, account] of [['demo', 'signed-out'], ['demo', 'free'], ['safe', 'signed-in']] as const) {
    await lab.open(scenario, `&nano=${account}`);
    await lab.nav('Search').click();
    const palette = page.getByRole('dialog', { name: 'Search and commands' });
    await palette.getByPlaceholder('Search chats, projects and commands…').fill('Open Nano Cloud');
    await expect(palette.getByRole('option', { name: 'Open Nano Cloud', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
  }
});
