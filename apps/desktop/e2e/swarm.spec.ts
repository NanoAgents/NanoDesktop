import { expect, test } from './fixtures';

test.describe('Swarm composition', () => {
  test('rows of several harnesses share 100 percent and the run opens', async ({ lab, page }) => {
    test.slow();
    await lab.open();
    await page.getByLabel('Chat type').getByRole('radio', { name: 'Swarm' }).click();
    const picker = lab.main.getByRole('region', { name: 'Swarm', exact: true });
    const workers = picker.getByRole('group', { name: 'Done by' });
    const sliders = workers.getByRole('slider');
    // One model has nothing to share and cannot be removed.
    await expect(workers.getByRole('button', { name: /Default model/ })).toHaveCount(1);
    await expect(sliders).toHaveCount(0);
    await expect(workers.getByRole('button', { name: /^Remove / })).toHaveCount(0);

    for (const [index, harness] of ['Claude Code', 'Codex'].entries()) {
      await workers.getByRole('button', { name: 'Done by: Add model' }).press('Enter');
      await expect(page.getByPlaceholder('Search models')).toBeFocused();
      const agent = page.getByRole('group', { name: 'Agent', exact: true }).getByRole('button', { name: harness });
      await agent.press('Enter');
      await expect(agent).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('Escape');
      await expect(workers.getByRole('button', { name: `${harness} · Default model`, exact: true })).toBeVisible();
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
    await expect(sliders).toHaveCount(0);
    await expect(remove).toHaveCount(0);

    await lab.main.getByRole('textbox', { name: 'Message' }).fill('Review every module of the uploader');
    const start = lab.main.getByRole('button', { name: 'Start swarm' });
    await expect(start).toBeEnabled();
    await start.click();
    await expect(lab.main.getByRole('heading', { name: /Review every module of the uploader/ })).toBeVisible({ timeout: 30_000 });
  });

  test('the rest of the settings stay folded and an own list replaces the planner', async ({ lab, page }) => {
    await lab.open();
    await page.getByLabel('Chat type').getByRole('radio', { name: 'Swarm' }).click();
    const picker = lab.main.getByRole('region', { name: 'Swarm', exact: true });
    await expect(picker.getByRole('group', { name: 'Planned by' })).toBeVisible();
    await expect(picker.getByText('Attempts per task')).toBeHidden();
    const agents = picker.getByRole('spinbutton', { name: 'Agents at once' });
    await picker.getByRole('group', { name: 'Agents at once' }).getByRole('button', { name: 'Increase' }).press('Enter');
    await expect(agents).toHaveValue('13');
    await agents.fill('900');
    await agents.press('Tab');
    await expect(agents).toHaveValue('100');

    await picker.getByText('More settings').press('Enter');
    await picker.getByRole('radio', { name: 'My own list' }).click();
    await expect(picker.getByRole('group', { name: 'Planned by' })).toHaveCount(0);
    const start = lab.main.getByRole('button', { name: 'Start swarm' });
    await lab.main.getByRole('textbox', { name: 'Message' }).fill('Port the widgets');
    await expect(start).toBeDisabled();
    await picker.getByRole('textbox', { name: 'Tasks', exact: true }).fill('Buttons\nMenus');
    await expect(start).toBeEnabled();
    await picker.getByRole('radio', { name: 'A model writes it' }).click();
    await expect(picker.getByRole('group', { name: 'Planned by' })).toBeVisible();

    await picker.getByRole('button', { name: 'Reviewed by: Add model' }).press('Enter');
    await expect(page.getByPlaceholder('Search models')).toBeFocused();
    await page.keyboard.press('Escape');
    await picker.getByRole('button', { name: 'Save this swarm…' }).press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Save swarm' });
    await dialog.getByRole('textbox', { name: 'Name' }).fill('Widgets');
    await dialog.getByRole('button', { name: 'Save' }).press('Enter');
    await expect(picker.getByRole('button', { name: 'Widgets' })).toBeVisible();

    // A swarm with a reviewer comes back with that setting in sight.
    await page.getByLabel('Chat type').getByRole('radio', { name: 'Chat' }).click();
    await page.getByLabel('Chat type').getByRole('radio', { name: 'Swarm' }).click();
    await expect(picker.getByText('Attempts per task')).toBeVisible();
  });

  test('a stopped run keeps its results and goes on, and an agent opens as a chat', async ({ lab, page }) => {
    test.slow();
    await lab.open();
    await page.getByLabel('Chat type').getByRole('radio', { name: 'Swarm' }).click();
    await lab.main.getByRole('radio', { name: 'Edit files' }).click();
    await lab.main.getByRole('textbox', { name: 'Message' }).fill('Port the widgets');
    // Pi cannot be held to editing only, so the run does not start before that is settled.
    const workers = lab.main.getByRole('group', { name: 'Done by' });
    await expect(workers.getByText('Needs full access')).toBeVisible();
    await expect(lab.main.getByRole('button', { name: 'Start swarm' })).toBeDisabled();
    await workers.getByRole('button', { name: 'Allow' }).press('Enter');
    await lab.main.getByRole('button', { name: 'Start swarm' }).click();
    await expect(lab.main.getByRole('heading', { name: 'Port the widgets', level: 1 })).toBeVisible({ timeout: 30_000 });

    // The run is a chat of its project.
    await expect(lab.sidebar.getByRole('button', { name: /Port the widgets/ })).toHaveAttribute('aria-current', 'page');
    const agents = lab.main.getByRole('group', { name: 'Agents', exact: true });
    const feed = lab.main.getByRole('log', { name: 'Feed' });
    await expect(feed.getByText('New tasks: 24')).toBeVisible({ timeout: 30_000 });
    await expect(feed.getByRole('list', { name: 'At work' }).getByRole('listitem').first()).toBeVisible();
    await lab.main.getByRole('radio', { name: 'Models' }).click();
    await expect(lab.main.getByText(/^\d+ of \d+ tasks?$/).first()).toBeVisible();
    await lab.main.getByRole('radio', { name: 'Feed' }).click();
    const progress = lab.main.getByRole('progressbar', { name: 'Progress' });
    await expect(progress).not.toHaveAttribute('aria-valuenow', '0', { timeout: 30_000 });
    await lab.main.getByRole('button', { name: 'Stop', exact: true }).press('Enter');
    await page.getByRole('dialog', { name: 'Stop this run?' }).getByRole('button', { name: 'Stop', exact: true }).press('Enter');
    await expect(lab.main.getByRole('button', { name: 'Add to project' })).toBeVisible();

    // The lead's plan reads as a list of tasks, not as the JSON the swarm takes it from.
    await agents.getByRole('button', { name: /^Lead\b/ }).click();
    const plan = lab.main.getByRole('complementary');
    await expect(plan.getByRole('listitem').filter({ hasText: 'Check error handling in api/users.ts' })).toBeVisible();
    await expect(plan.getByText('"tasks"')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(plan).toHaveCount(0);

    await lab.main.getByRole('button', { name: 'Resume' }).press('Enter');
    await expect(progress).toHaveAttribute('aria-valuenow', '24', { timeout: 60_000 });
    await lab.main.getByRole('button', { name: 'Add to project' }).press('Enter', { timeout: 30_000 });
    await expect(lab.main.getByText('Added to project').first()).toBeVisible();

    // A finished run goes on when the person writes to it.
    await lab.main.getByRole('textbox', { name: 'Message' }).fill('Add the settings screen');
    await page.keyboard.press('Enter');
    await expect(progress).toHaveAttribute('aria-valuemax', '27', { timeout: 30_000 });

    // One stop for the keyboard, arrows between the agents.
    const first = agents.getByRole('button', { name: /^(Lead|Agent 1)\b/ }).first();
    await first.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    const panel = lab.main.getByRole('complementary');
    await expect(panel.getByRole('heading', { level: 2 })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);

    await lab.main.getByRole('radio', { name: /^Tasks/ }).click();
    const done = lab.main.getByRole('button', { name: /^Done \d+$/ });
    if ((await done.getAttribute('aria-expanded')) === 'false') await done.press('Enter');
    await lab.main.getByRole('button', { name: /^Done Check error handling in api\/users\.ts/ }).press('Enter');
    await panel.getByRole('button', { name: 'Open chat' }).first().press('Enter');
    await lab.main.getByRole('button', { name: 'Open swarm' }).press('Enter');
    await expect(lab.main.getByRole('heading', { name: 'Port the widgets', level: 1 })).toBeVisible();
  });
});
