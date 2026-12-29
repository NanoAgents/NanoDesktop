import { expect, test } from './fixtures';

test('the context ring shows the harness figures, compacts and then disappears', async ({ lab, page }) => {
  await lab.open();
  await lab.showMoreChats('piui');
  await lab.chat(/Route host calls through one transport/).click();
  const ring = page.getByRole('button', { name: 'Context: 172K of 200K, 86%' });
  await ring.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Compact context' }).click();
  await expect(ring).toBeHidden();
});
