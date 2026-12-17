import { expect, test } from './fixtures';
import { workLocation } from './work-location';

test('only a declared company grant adds cases to the cloud location', async ({ lab, page }) => {
  await lab.open('demo', '&nano=signed-in');
  await workLocation(page).choose('Nano Cloud');
  await expect(lab.sidebar.getByRole('button', { name: 'Synthetic: trip ideas for Porto' })).toBeVisible();
  await expect(lab.sidebar.getByRole('button', { name: 'Company cases' })).toHaveCount(0);
});

for (const scenario of ['ready', 'missing', 'conflict', 'revoked']) {
  test('company cases stay in the current workspace and leave conversations available · ' + scenario, async ({ lab, page }) => {
    await lab.open('demo', '&nano=signed-in&cloudCases=' + scenario);
    await workLocation(page).choose('Nano Cloud');
    await lab.sidebar.getByRole('button', { name: 'Company cases' }).click();
    await page.getByRole('button', { name: /Synthetic reconciliation/ }).click();
    const record = page.getByRole('region', { name: 'Synthetic reconciliation' });
    if (scenario === 'ready' || scenario === 'revoked') {
      await expect(record.getByText('Approve this draft?')).toBeVisible();
      await expect(record.getByText('1.50 RUB', { exact: true })).toBeVisible();
      await expect(record.locator('[data-nano-case-fact="decision"]')).toContainText('Approve this draft?');
      await expect(record.locator('[data-nano-case-fact="result"]')).toContainText('1.50 RUB');
      await expect(record.locator('[data-nano-case-fact="file"]').filter({ hasText: 'Reconciliation.csv' })).toBeVisible();
      await expect(record.getByText('Reconciliation.csv')).toBeVisible();
      await expect(record.getByText('Draft ready for review')).toBeVisible();
      await record.getByRole('button', { name: 'Review in Nano Cloud' }).click();
    }
    if (scenario !== 'ready') {
      const issue = scenario === 'conflict' ? 'The case changed. Refresh the list to continue.' : 'This case is no longer available.';
      await expect(page.getByText(issue)).toBeVisible();
      await expect(page.getByText('Approve this draft?')).toHaveCount(0);
      await expect(page.getByText('Reconciliation.csv')).toHaveCount(0);
    } else {
      await record.getByRole('button', { name: 'Company cases' }).click();
      await expect(page.getByRole('button', { name: /Synthetic reconciliation/ })).toBeVisible();
    }
    await lab.sidebar.getByRole('button', { name: 'Synthetic: trip ideas for Porto' }).click();
    await expect(page.getByRole('heading', { name: 'Synthetic: trip ideas for Porto', level: 1 })).toBeVisible();
    await expect(page.getByText('Approve this draft?')).toHaveCount(0);
  });
}
