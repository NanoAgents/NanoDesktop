import type { Page } from '@playwright/test';
import { expect, test, type Lab } from './fixtures';

/** Opens New chat on Codex and sends a task with what should follow it. */
async function send(lab: Lab, page: Page, text: string): Promise<void> {
  await lab.open();
  await lab.main.getByTitle('Who answers').click();
  await lab.option('Codex').first().click();
  const message = lab.main.getByRole('textbox', { name: 'Message' });
  await message.fill(text);
  await expect(chips(lab)).toBeVisible();
  await message.press('Enter');
  await expect(strip(lab)).toBeVisible({ timeout: 20_000 });
}
const chips = (lab: Lab) => lab.main.getByRole('group', { name: 'After the answer' });
const strip = (lab: Lab) => lab.main.getByRole('region', { name: 'After the answer' });

test.describe('next steps after an answer', () => {
  test('steps come from the words, a person removes one, and an unknown reviewer is not replaced', async ({ lab, page }) => {
    await lab.open();
    const message = lab.main.getByRole('textbox', { name: 'Message' });
    await message.fill('Add a filter, then run the tests, review by sol, commit and open a PR');
    await expect(chips(lab)).toContainText('pnpm test');
    await expect(chips(lab)).toContainText('“sol”');
    await expect(chips(lab)).toContainText('Pull request');
    await chips(lab).getByRole('button', { name: 'Remove: Commit' }).press('Enter');
    await expect(chips(lab)).not.toContainText('Commit');

    await message.press('Enter');
    await expect(lab.toast('Choose a reviewer or remove this step.')).toBeVisible();
    await expect(message).toHaveValue(/Add a filter/);
  });

  test('goes from the answer to the pull request by itself', async ({ lab, page }) => {
    test.slow();
    await send(lab, page, 'Add a filter, then run the tests, review by opus, commit and open a PR');
    const allow = lab.main.getByRole('button', { name: 'Allow once' });
    const status = strip(lab).getByRole('status');
    await expect(async () => {
      if (await allow.count()) await allow.first().click();
      await expect(status).toHaveText('Done', { timeout: 500 });
    }).toPass({ timeout: 90_000 });
    await expect(strip(lab).getByRole('button', { name: 'Pull request #128' })).toBeVisible();

    // The app's own messages are folded lines, and the note for the agent is not shown.
    await expect(lab.main.getByText('Reviewers’ remarks')).toBeVisible();
    await expect(lab.main.getByText('[Nano Desktop')).toHaveCount(0);

    await strip(lab).getByRole('button', { name: 'Show details' }).press('Enter');
    await expect(strip(lab).getByText('Approved')).toBeVisible();
    await strip(lab).getByRole('button', { name: 'Dismiss' }).press('Enter');
    await expect(strip(lab)).toHaveCount(0);
  });

  test('a question from the agent waits for the person, who can finish here', async ({ lab, page }) => {
    test.slow();
    await send(lab, page, 'Add a filter /tail-question, then run the tests and commit');
    const allow = lab.main.getByRole('button', { name: 'Allow once' });
    await expect(async () => {
      if (await allow.count()) await allow.first().click();
      await expect(strip(lab).getByRole('status')).toHaveText('The agent asks you', { timeout: 500 });
    }).toPass({ timeout: 60_000 });
    await strip(lab).getByRole('button', { name: 'Finish here' }).press('Enter');
    await expect(strip(lab)).toHaveCount(0);
  });
});
