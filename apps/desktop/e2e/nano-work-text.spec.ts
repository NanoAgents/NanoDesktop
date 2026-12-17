import { expect, test, type Lab } from './fixtures';

async function workPanel(lab: Lab, fixture: string) {
  await lab.open('demo', '&nano=signed-in&nanoBusiness=' + fixture);
  const sections = await lab.openSettings();
  await sections.getByRole('button', { name: 'Nano account', exact: true }).press('Enter');
  const panel = lab.page.getByRole('region', { name: 'One work request' });
  await panel.getByRole('button', { name: 'Open', exact: true }).click();
  return panel;
}

test('the employee sees payer, both recipients and balance, then confirms the final text once', async ({ lab, page }) => {
  const panel = await workPanel(lab, 'ready');
  await expect(panel).toContainText('Paid by UI Lab · Work');
  await expect(panel).toContainText('My balance · 4 of 4 credits');
  await expect(panel).toContainText('Gateway · Lab Gateway · A');
  await expect(panel).toContainText('Model provider · Lab Model · B');
  const field = panel.getByRole('textbox', { name: 'Work text' });
  const approval = panel.getByRole('checkbox');
  const send = panel.getByRole('button', { name: 'Send work text' });
  await expect(approval).toBeDisabled();
  await field.fill('Synthetic work draft');
  await expect(send).toBeDisabled();
  await approval.check();
  await field.fill('Synthetic work draft with edits');
  await expect(approval).not.toBeChecked();
  await expect(send).toBeDisabled();
  await approval.check();
  await send.click();
  await expect(panel).toContainText('✓ UI Lab · Work result');
  await expect(panel).toContainText('My balance · 3 of 4 credits');
  await expect(send).toHaveCount(0);
  expect(await page.evaluate(() => /Synthetic work draft|Work result/.test(JSON.stringify([localStorage, sessionStorage])))).toBe(false);
  await panel.getByRole('button', { name: 'Start a new request' }).click();
  await expect(field).toHaveValue('');
  await expect(approval).not.toBeChecked();
  await page.getByRole('button', { name: 'Sign out', exact: true }).press('Enter');
  await expect(panel).toHaveCount(0);
});

test('a full work budget has no send action', async ({ lab }) => {
  const panel = await workPanel(lab, 'ready&workText=limit');
  await expect(panel).toContainText('My balance · 0 of 4 credits');
  await expect(panel).toContainText('A spending limit has been reached');
  await expect(panel.getByRole('textbox')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Send work text' })).toHaveCount(0);
});

test('lost answers keep one reserve and refreshing terms never resends', async ({ lab }) => {
  const panel = await workPanel(lab, 'uncertain');
  await panel.getByRole('textbox').fill('Synthetic timeout');
  await panel.getByRole('checkbox').check();
  await panel.getByRole('button', { name: 'Send work text' }).click();
  await expect(panel.getByRole('alert')).toContainText('It will not be sent again automatically.');
  await panel.getByRole('button', { name: 'Refresh terms' }).click();
  await expect(panel).toContainText('My balance · 3 of 4 credits');
  await expect(panel).toContainText('Reserved 1');
  await expect(panel.getByRole('button', { name: 'Send work text' })).toHaveCount(0);
  await lab.chat('Plan a weekend in Lisbon').click();
  await expect(panel).toHaveCount(0);
  const sections = await lab.openSettings();
  await sections.getByRole('button', { name: 'Nano account', exact: true }).press('Enter');
  await expect(panel.getByRole('alert')).toContainText('It will not be sent again automatically.');
  await panel.getByRole('button', { name: 'Start a new request' }).click();
  await expect(panel.getByRole('textbox')).toHaveValue('');
  await expect(panel).toContainText('Reserved 1');
});

test('a processor change before submission keeps the draft but resets approval without a reserve', async ({ lab }) => {
  const panel = await workPanel(lab, 'ready&workText=changed');
  const send = panel.getByRole('button', { name: 'Send work text' });
  await panel.getByRole('textbox').fill('Synthetic draft');
  await panel.getByRole('checkbox').check();
  await send.click();
  await expect(panel).toContainText('Your text was not sent.');
  await expect(panel).toContainText('Model provider · Lab Model · C');
  await expect(panel).toContainText('My balance · 4 of 4 credits');
  await expect(panel).toContainText('Reserved 0');
  await expect(panel.getByRole('textbox')).toHaveValue('Synthetic draft');
  await expect(panel.getByRole('checkbox')).not.toBeChecked();
  await expect(send).toBeDisabled();
  await panel.getByRole('checkbox').check();
  await send.click();
  await expect(panel).toContainText('✓ UI Lab · Work result');
  await expect(panel).toContainText('My balance · 3 of 4 credits');
});

test('returning to settings discloses a late paid reply without leaking its contents', async ({ lab, page }) => {
  const panel = await workPanel(lab, 'ready&workText=deferred');
  await panel.getByRole('textbox').fill('Synthetic deferred');
  await panel.getByRole('checkbox').check();
  await panel.getByRole('button', { name: 'Send work text' }).click();
  await lab.chat('Plan a weekend in Lisbon').click();
  await expect(panel).toHaveCount(0);
  const sections = await lab.openSettings();
  await sections.getByRole('button', { name: 'Nano account', exact: true }).press('Enter');
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Send work text' })).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('lab-work-text-release')));
  await expect(panel.getByRole('alert')).toContainText('The answer was not saved.');
  await expect(panel).toContainText('My balance · 3 of 4 credits');
  await expect(panel).not.toContainText('Work result');
  await expect(panel.getByRole('textbox')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Start a new request' }).click();
  await expect(panel.getByRole('textbox')).toHaveValue('');
});
