import type { Page } from '@playwright/test';
import { NANO_CLOUD_OPEN_CATALOG_V1 } from '../../../contracts/nano-cloud-schedules-v3';
import { expect, test } from './fixtures';
import { workLocation } from './work-location';

/** Opens a cloud list from the message field's Add menu. */
async function openList(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Add', exact: true }).press('Enter');
  await page.getByRole('menuitem', { name, exact: true }).click();
}

for (const scenario of ['runtime', 'graphs']) {
  test('the cloud calendar keeps jobs and graph revisions distinct · ' + scenario, async ({ lab, page }) => {
    await lab.open('demo', '&nano=signed-in&cloudSchedules=' + scenario);
    await workLocation(page).choose('Nano Cloud');
    await openList(page, 'Schedule');
    const dialog = page.getByRole('dialog', { name: 'Cloud schedules' });
    const jobs = dialog.locator('[data-catalog-row]');
    await expect(jobs.filter({ hasText: 'Cloud job' })).toContainText('Synthetic digest');
    await expect(jobs.locator('button')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Manage schedules' })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Open cloud graphs' })).toHaveCount(0);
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

test('cloud page buttons are explicit, keep the draft and show the last outcome separately', async ({ lab, page }) => {
  const launches = () => page.evaluate(async ([path, command]) => {
    const { currentLabNanoCloud: host } = await import(/* @vite-ignore */ path) as { currentLabNanoCloud: { calls: string[] } };
    return host.calls.filter((call) => call === command).length;
  }, ['/src/host-api/lab/nanoCloudFake.ts', NANO_CLOUD_OPEN_CATALOG_V1] as const);
  await lab.open('demo', '&nano=signed-in&cloudSchedules=catalog');
  await workLocation(page).choose('Nano Cloud');
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  await composer.fill('Keep my draft');
  let count = 0;
  for (const [kind, label, action] of [
    ['Skills', 'Compare totals', 'Open skill settings'],
    ['Tasks', 'Synthetic report', 'Open task board'],
    ['Schedule', 'Last run failed', 'Manage schedules'],
  ]) {
    await openList(page, kind);
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('[data-work-line]').filter({ hasText: label })).toBeVisible();
    expect(await launches()).toBe(count);
    await dialog.getByRole('button', { name: action }).press('Enter');
    await expect.poll(launches).toBe(++count);
    if (kind === 'Schedule') {
      const row = dialog.locator('[data-work-line]').filter({ hasText: 'Last run failed' });
      await expect(row).toContainText('Paused');
      await dialog.getByRole('button', { name: 'Open cloud graphs' }).click();
      await expect.poll(launches).toBe(++count);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(composer).toHaveValue('Keep my draft');
  }
});
