import { expect, test } from './fixtures';

test.describe('Swarm composition', () => {
  test('rows of several harnesses share 100 percent and the run opens', async ({ lab, page }) => {
    test.slow();
    await lab.open();
    await page.getByLabel('Chat type').getByRole('radio', { name: 'Swarm' }).click();
    const picker = lab.main.getByRole('region', { name: 'Swarm', exact: true });
    const workers = picker.getByRole('region', { name: 'Workers' });
    const sliders = workers.getByRole('slider');
    await expect(sliders).toHaveCount(1);
    await expect(sliders).toBeDisabled();

    for (const [index, harness] of [/^Claude Code/, /^Codex/].entries()) {
      await workers.getByRole('button', { name: 'Workers: Add' }).press('Enter');
      await page.getByRole('menuitem', { name: harness }).press('Enter');
      await expect(sliders).toHaveCount(index + 2);
    }
    const total = () => sliders.evaluateAll((inputs) => inputs.reduce((sum, input) => sum + Number((input as HTMLInputElement).value), 0));
    expect(await total()).toBe(100);

    const first = sliders.first();
    const before = Number(await first.inputValue());
    await first.focus();
    await page.keyboard.press('ArrowRight');
    await expect(first).toHaveValue(String(before + 1));
    expect(await total()).toBe(100);

    const box = await first.boundingBox();
    if (!box) throw new Error('The slider has no box');
    await page.mouse.click(box.x + box.width * 0.8, box.y + box.height / 2);
    expect(Number(await first.inputValue())).toBeGreaterThan(before + 1);
    expect(await total()).toBe(100);

    const remove = workers.getByRole('button', { name: /^Remove / });
    await remove.last().press('Enter');
    await remove.last().press('Enter');
    await expect(sliders).toHaveCount(1);
    await expect(sliders).toHaveValue('100');
    await expect(sliders).toBeDisabled();

    await lab.main.getByRole('textbox', { name: 'Message' }).fill('Review every module of the uploader');
    const start = lab.main.getByRole('button', { name: 'Start swarm' });
    await expect(start).toBeEnabled();
    await start.click();
    await expect(lab.main.getByRole('heading', { name: /Review every module of the uploader/ })).toBeVisible({ timeout: 30_000 });
  });

  test('a stopped run keeps its results and goes on, and an agent opens as a chat', async ({ lab, page }) => {
    test.slow();
    await lab.open();
    await page.getByLabel('Chat type').getByRole('radio', { name: 'Swarm' }).click();
    await lab.main.getByRole('radio', { name: 'Edit files' }).click();
    await lab.main.getByRole('textbox', { name: 'Message' }).fill('Port the widgets');
    // Pi cannot be held to editing only, so the run does not start before that is settled.
    const workers = lab.main.getByRole('region', { name: 'Workers' });
    await expect(workers.getByText('Needs full access')).toBeVisible();
    await expect(lab.main.getByRole('button', { name: 'Start swarm' })).toBeDisabled();
    await workers.getByRole('button', { name: 'Full access' }).press('Enter');
    await lab.main.getByRole('button', { name: 'Start swarm' }).click();
    await expect(lab.main.getByRole('heading', { name: 'Port the widgets', level: 1 })).toBeVisible({ timeout: 30_000 });

    const done = lab.main.getByRole('button', { name: /^Done \d+$/ });
    await expect(done).toBeVisible({ timeout: 30_000 });
    await lab.main.getByRole('button', { name: 'Stop', exact: true }).press('Enter');
    await page.getByRole('dialog', { name: 'Stop this run?' }).getByRole('button', { name: 'Stop', exact: true }).press('Enter');
    await expect(lab.main.getByRole('button', { name: 'Add to project' })).toBeVisible();

    await lab.main.getByRole('button', { name: 'Resume' }).press('Enter');
    await expect(lab.main.getByText('24 / 24')).toBeVisible({ timeout: 60_000 });
    await lab.main.getByRole('button', { name: 'Add to project' }).press('Enter', { timeout: 30_000 });
    await expect(lab.main.getByText('Added to project')).toBeVisible();

    if ((await done.getAttribute('aria-expanded')) === 'false') await done.press('Enter');
    await lab.main.getByRole('button', { name: /^Done Part 1: Port the widgets/ }).press('Enter');
    await lab.main.getByRole('button', { name: 'Open chat' }).press('Enter');
    await lab.main.getByRole('button', { name: 'Open swarm' }).press('Enter');
    await expect(lab.main.getByRole('heading', { name: 'Port the widgets', level: 1 })).toBeVisible();
  });
});
