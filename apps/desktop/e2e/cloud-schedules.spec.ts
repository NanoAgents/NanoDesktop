import { expect, test } from './fixtures';
import { workLocation } from './work-location';

for (const scenario of ['runtime', 'graphs']) {
  test('the cloud calendar keeps jobs and graph revisions distinct · ' + scenario, async ({ lab, page }) => {
    await lab.open('demo', '&nano=signed-in&cloudSchedules=' + scenario);
    await workLocation(page).choose('Nano Cloud');
    await page.getByRole('button', { name: 'Schedule', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Cloud schedules' });
    const jobs = dialog.locator('[data-catalog-row]');
    await expect(jobs.filter({ hasText: 'Cloud job' })).toContainText('Synthetic digest');
    await expect(jobs.locator('button')).toHaveCount(0);
    if (scenario === 'runtime') {
      await expect(jobs).toHaveCount(1);
      await expect(dialog.locator('summary')).toHaveCount(0);
      return;
    }
    await expect(jobs).toHaveCount(2);
    const graph = jobs.filter({ hasText: 'Cloud graph · Revision 7' });
    await expect(graph).toContainText('Synthetic digest');
    await expect(graph).toContainText('Every 30 min');
    await expect(graph).toContainText('Next run');
    await expect(graph).toContainText('Last run');
    const filter = dialog.getByRole('searchbox', { name: 'Filter this list' });
    await filter.fill('cc5296d2');
    await expect(jobs.filter({ hasText: 'Cloud job' })).toBeHidden();
    await expect(graph).toBeVisible();
    await graph.locator('summary').press('Enter');
    await expect(graph.getByText('cc5296d2-0cc0-4d95-a392-4c097253a5fa')).toBeVisible();
    await expect(graph.getByText('bf0bb3ce-c528-4c40-8674-b295e62e9fba')).toBeVisible();
    await expect(graph.getByText('UTC', { exact: true })).toBeVisible();
    await filter.clear();
    await expect(jobs.filter({ hasText: 'Cloud job' })).toBeVisible();
  });
}
