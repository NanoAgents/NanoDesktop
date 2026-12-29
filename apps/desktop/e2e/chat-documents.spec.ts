import { expect, test } from './fixtures';

/** The built-in viewer of the demo chat's documents (ADR-116). */
const CHAT = /Route host calls through one transport/;

test('opens a document, decides its changes and shows a sheet', async ({ lab, page }) => {
  await lab.open();
  await lab.showMoreChats('piui');
  await lab.chat(CHAT).click();

  await page.locator('[data-file-name="contract.docx"]').getByRole('button', { name: 'contract.docx' }).click();
  const panel = page.getByRole('complementary', { name: 'contract.docx' });
  await expect(panel.getByText('Changes (5)')).toBeVisible();
  await panel.getByRole('button', { name: 'Accept change: Replace «30» with «45»' }).press('Enter');
  await expect(panel.getByText('Changes (4)')).toBeVisible();
  await panel.getByRole('button', { name: 'Reject all' }).click();
  await expect(panel.getByText(/Changes \(/)).toHaveCount(0);
  await panel.getByRole('button', { name: 'Close document' }).click();

  await page.locator('[data-file-name="estimate.xlsx"]').getByRole('button', { name: 'estimate.xlsx' }).click();
  const sheet = page.getByRole('complementary', { name: 'estimate.xlsx' });
  await expect(sheet.getByRole('cell', { name: 'Позиция 1', exact: true })).toBeVisible();
  // Only the rows in view are drawn.
  expect(await sheet.locator('tr.row').count()).toBeLessThan(200);
  await sheet.getByRole('button', { name: 'Итоги' }).click();
  await expect(sheet.getByRole('cell', { name: 'Всего' })).toBeVisible();
});
