import type { Page } from '@playwright/test';
import { expect, test, type Lab } from './fixtures';
import { workLocation } from './work-location';
import { NANO_CLOUD_CASES_COMMANDS_V2 as commands } from '../../../contracts/nano-cloud-cases-v2';

async function open(lab: Lab, page: Page, scenario = 'actions') {
  await lab.open('demo', '&nano=signed-in&cloudCases=' + scenario);
  await workLocation(page).choose('Nano Cloud');
  await lab.sidebar.getByRole('button', { name: 'Company cases' }).click();
  await page.getByRole('button', { name: /Synthetic reconciliation/ }).click();
  const panel = page.getByRole('region', { name: 'Synthetic reconciliation' });
  await expect(panel.getByText('Approve this draft?')).toBeVisible();
  return panel;
}

async function probe(page: Page, action: 'offline' | 'comment' | 'revoke' | 'posted' | 'changes') {
  return page.evaluate(async ([path, what]) => {
    const host = (await import(/* @vite-ignore */ path)) as {
      activeCaseLab(): { offline(): void; revoke(): void; comment(): void; posted: number; changes: number };
    };
    const state = host.activeCaseLab();
    if (what === 'posted' || what === 'changes') return state[what];
    state[what]();
    window.dispatchEvent(new Event('focus'));
    return 0;
  }, ['/src/host-api/lab/nanoCaseActionsFake.ts', action] as const);
}

test('read a filtered source, save, comment, follow the remote journal and decide', async ({ lab, page }) => {
  const panel = await open(lab, page);
  await expect(panel.locator('[data-nano-case-fact="cost"]')).toContainText('0');
  await panel.getByRole('combobox', { name: 'Report lines' }).selectOption('differences');
  const source = panel.getByRole('button', { name: 'Open invoice and tariffs' });
  await source.focus();
  await page.keyboard.press('Enter');
  await expect(panel.getByText('Invoice line 2')).toBeVisible();
  await expect(panel.getByText('Tariff line 4')).toBeVisible();
  await panel.getByRole('button', { name: 'Save Reconciliation.xlsx' }).click();
  await expect(panel.getByText('File saved.')).toBeVisible();
  await panel.getByLabel('Comment', { exact: true }).fill('A visible comment');
  await panel.getByRole('button', { name: 'Add comment' }).click();
  await expect(panel.getByText('A visible comment')).toBeVisible();
  await expect(panel.getByRole('heading', { level: 1 })).toBeFocused();
  const draft = panel.getByLabel('Decision note');
  await draft.fill('Checked manually');
  await probe(page, 'offline');
  await expect(panel.getByText('Could not reach Nano. Check your connection and try again.')).toBeVisible();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue('Checked manually');
  await probe(page, 'comment');
  await expect(panel.getByText('Synthetic web comment')).toBeVisible();
  expect(await probe(page, 'changes')).toBe(1);
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue('Checked manually');
  await expect(panel.getByText('Could not reach Nano. Check your connection and try again.')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Approve checked lines' }).click();
  await expect(panel.locator('[data-nano-case-fact="receipt"]')).toBeVisible();
  await expect(panel.getByText('Checked manually')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Approve checked lines' })).toHaveCount(0);
  expect(await probe(page, 'posted')).toBe(2);
});

test('a visible case loses its source, files, comment and decision on withdrawal', async ({ lab, page }) => {
  const panel = await open(lab, page);
  await panel.getByRole('button', { name: 'Open invoice and tariffs' }).click();
  await expect(panel.getByText('Invoice line 1')).toBeVisible();
  await panel.getByLabel('Comment', { exact: true }).fill('Synthetic private material');
  await probe(page, 'revoke');
  await expect(page.getByText('This case is no longer available.')).toBeVisible();
  await expect(page.getByText('Invoice line 1')).toHaveCount(0);
  await expect(page.getByText('Reconciliation.xlsx')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Approve checked lines' })).toHaveCount(0);
  await expect(page.getByLabel('Comment', { exact: true })).toHaveCount(0);
  expect(await probe(page, 'posted')).toBe(0);
});

test('explicit CSV selection, case creation, stop, retry and replacement', async ({ lab, page }) => {
  const panel = await open(lab, page);
  await panel.getByRole('button', { name: 'Company cases' }).click();
  await page.getByText('New delivery reconciliation', { exact: true }).click();
  await page.getByLabel('Case title').fill('New authorized case');
  await page.getByLabel('Who can receive this case and its files?').selectOption('restricted');
  const chooseFiles = async () => {
    await page.getByRole('button', { name: 'Choose tariffs CSV' }).click();
    await page.getByRole('button', { name: 'Choose invoice CSV' }).click();
  };
  await chooseFiles();
  expect(await probe(page, 'posted')).toBe(0);
  await page.getByRole('button', { name: 'Create case and calculate' }).click();
  const created = page.getByRole('region', { name: 'New authorized case' });
  await created.getByRole('button', { name: 'Stop calculation' }).click();
  await created.getByRole('button', { name: 'Retry calculation' }).click();
  await expect(created.getByRole('button', { name: 'Stop calculation' })).toBeVisible();
  await created.getByText('Replace documents', { exact: true }).click();
  await chooseFiles();
  const replace = created.getByRole('button', { name: 'Replace and recalculate' });
  await expect(replace).toBeDisabled();
  await created.getByRole('checkbox').click();
  await replace.click();
  await expect(created.getByText('Source files updated')).toBeVisible();
  expect(await probe(page, 'posted')).toBe(4);
});

test('a stale decision closes the stale snapshot without replay', async ({ lab, page }) => {
  const panel = await open(lab, page, 'changed');
  await panel.getByRole('button', { name: 'Approve checked lines' }).click();
  await expect(page.getByText('The case changed. Refresh the list to continue.')).toBeVisible();
  await expect(page.getByText('Approve this draft?')).toHaveCount(0);
  expect(await probe(page, 'posted')).toBe(1);
});

test('a background read cannot hide a confirmed receipt while the reply is pending', async ({ lab, page }) => {
  const panel = await open(lab, page, 'uncertain');
  const gate = (action: 'hold' | 'release') => page.evaluate(async ([path, key, name]) => {
    type Gate = { currentLabNanoCloud: { hold(command: string): void; release(command: string): void } };
    const fake = ((await import(/* @vite-ignore */ path)) as Gate).currentLabNanoCloud;
    fake[key](name);
  }, ['/src/host-api/lab/nanoCloudFake.ts', action, commands.receipt] as const);
  await panel.getByRole('button', { name: 'Return for revision' }).click();
  await gate('hold');
  const check = panel.getByRole('button', { name: 'Check receipt' });
  await check.click();
  await expect(check).toBeDisabled();
  await probe(page, 'comment');
  await expect(panel.getByText('Synthetic web comment')).toBeVisible();
  await gate('release');
  await expect(panel.getByText('The server confirmed the previous action.')).toBeVisible();
  await expect(check).toHaveCount(0);
  await expect(panel.locator('[data-nano-case-fact="receipt"]')).toBeVisible();
  expect(await probe(page, 'posted')).toBe(1);
});

for (const scenario of ['uncertain', 'unresolved']) {
  test('restore only a receipt after a lost response and reload · ' + scenario, async ({ lab, page }) => {
    const panel = await open(lab, page, scenario);
    if (scenario === 'uncertain') {
      await panel.getByLabel('Comment', { exact: true }).fill('Synthetic unpublished comment');
      await panel.getByRole('button', { name: 'Add comment' }).click();
      await expect(panel.getByRole('button', { name: 'Check receipt' })).toBeVisible();
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(panel.getByText('Synthetic unpublished comment')).toBeVisible();
    }
    await panel.getByLabel('Decision note').fill('Synthetic unpublished text');
    await panel.getByRole('button', { name: 'Return for revision' }).click();
    const expected = scenario === 'uncertain' ? 2 : 1;
    await expect(panel.getByRole('button', { name: 'Check receipt' })).toHaveCount(expected);
    await expect(panel.getByRole('button', { name: 'Approve checked lines' })).toBeDisabled();
    expect(await probe(page, 'posted')).toBe(expected);
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('Synthetic unpublished text');
    await page.reload();
    await lab.sidebar.getByRole('button', { name: 'Company cases' }).click();
    if (scenario === 'uncertain') {
      await expect(page.getByText('The server confirmed the previous action.')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Check receipt' })).toHaveCount(0);
      await page.getByRole('button', { name: 'Open confirmed case' }).click();
      await expect(panel.locator('[data-nano-case-fact="receipt"]')).toBeVisible();
      await expect(panel.getByRole('button', { name: 'Approve checked lines' })).toHaveCount(0);
    } else {
      await page.getByRole('button', { name: 'Check receipt' }).click();
      await expect(page.getByText('No confirmation yet. Check the receipt before making a new request.')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Check receipt' })).toBeVisible();
    }
    expect(await probe(page, 'posted')).toBe(0);
  });
}
