import { expect, test } from './fixtures';

test('opens browser chrome, navigates with the keyboard and keeps separate tabs', async ({ page, lab }) => {
  await lab.open();
  const [browser] = await Promise.all([
    page.context().waitForEvent('page'),
    lab.page.getByRole('button', { name: 'Browser', exact: true }).click(),
  ]);
  const address = browser.getByRole('textbox', { name: 'Website address' });
  await address.fill('example.org/docs');
  await address.press('Enter');
  await expect(address).toHaveValue('https://example.org/docs');
  await browser.getByRole('button', { name: 'New tab', exact: true }).click();
  await expect(address).toHaveValue('');
  await address.fill('file:///etc/passwd');
  await address.press('Enter');
  await expect(browser.getByRole('status')).toHaveText('Enter a valid HTTP or HTTPS address.');
  await browser.getByRole('button', { name: 'example.org', exact: true }).click();
  await expect(address).toHaveValue('https://example.org/docs');
  const closeTab = browser.getByRole('button', { name: 'Close browser tab' });
  await closeTab.last().click();
  await expect(closeTab).toHaveCount(1);
  await expect(address).toHaveValue('https://example.org/docs');
  await Promise.all([browser.waitForEvent('close'), closeTab.press('Space', { noWaitAfter: true })]);

  const [reopened] = await Promise.all([
    page.context().waitForEvent('page'),
    lab.page.getByRole('button', { name: 'Browser', exact: true }).click(),
  ]);
  await expect(reopened.getByRole('button', { name: 'Close browser tab' })).toHaveCount(1);
  await expect(reopened.getByRole('textbox', { name: 'Website address' })).toHaveValue('');
  await reopened.close();
});

test('closes a browser tab with the middle mouse button', async ({ page, lab }) => {
  await lab.open();
  const [browser] = await Promise.all([
    page.context().waitForEvent('page'),
    lab.page.getByRole('button', { name: 'Browser', exact: true }).click(),
  ]);
  const address = browser.getByRole('textbox', { name: 'Website address' });
  await address.fill('example.org');
  await address.press('Enter');
  await browser.getByRole('button', { name: 'New tab', exact: true }).click();
  const closeTab = browser.getByRole('button', { name: 'Close browser tab' });
  await expect(closeTab).toHaveCount(2);
  await browser.getByRole('button', { name: 'example.org', exact: true }).click({ button: 'middle' });
  await expect(closeTab).toHaveCount(1);
  await expect(browser.getByRole('button', { name: 'New tab', exact: true }).first()).toBeVisible();
  await browser.close();
});
