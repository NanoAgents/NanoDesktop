import { expect, test } from './fixtures';

test('a chat stopped by a usage limit can go on by itself after the reset', async ({ lab, page }) => {
  await lab.open();
  await lab.chat(/Map pipeline editor shortcuts/).click();
  const message = lab.main.getByRole('textbox', { name: 'Message' });
  await message.fill('/usage-limit 7200');
  await message.press('Enter');

  const transcript = page.getByRole('region', { name: 'Conversation messages' });
  await expect(transcript.getByRole('note').filter({ hasText: /Claude subscription usage limit was reached\. It resets at/ })).toBeVisible();

  await lab.main.getByRole('button', { name: 'Continue then' }).press('Enter');
  await expect(lab.main.getByText(/^Continues after /)).toBeVisible();
  await lab.main.getByRole('button', { name: 'Cancel', exact: true }).press('Enter');
  await expect(lab.main.getByText(/^Limit until /)).toBeVisible();

  // A message sent by hand ends the wait.
  await message.fill('Thanks, go on');
  await message.press('Enter');
  await expect(lab.main.getByText(/^Limit until /)).toBeHidden();
});
