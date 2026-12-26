import { expect, test } from './fixtures';
import { workLocation } from './work-location';

test('cloud entry names the work location and preserves the local chat', async ({ lab, page }) => {
  await lab.open('demo', '&nano=signed-in');
  await lab.chat('Plan a weekend in Lisbon').click();
  const { trigger, menu, local } = workLocation(page);
  await expect(trigger).toHaveText('');
  await expect(trigger).toHaveAccessibleName('Work location: This computer');
  // The switch shares its row with the account and Settings.
  // The status bar may still be appearing between two measurements.
  await expect(async () => {
    const [switchBox, settingsBox] = [await trigger.boundingBox(), await lab.nav('Settings').boundingBox()];
    expect(switchBox && settingsBox && Math.abs(switchBox.y + switchBox.height / 2 - settingsBox.y - settingsBox.height / 2)).toBeLessThan(2);
  }).toPass({ timeout: 5_000 });

  await trigger.press('Enter');
  await expect(local).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.press('Enter');
  await menu.getByRole('menuitem', { name: 'Open the Nano Cloud window' }).press('Enter');
  await expect(page.getByText('Opening Nano Cloud…', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Conversation messages' })).toBeVisible();
  await expect(trigger).toHaveAccessibleName('Work location: This computer');

  for (const [scenario, account] of [['demo', 'signed-out'], ['demo', 'free'], ['safe', 'signed-in']] as const) {
    await lab.open(scenario, `&nano=${account}`);
    await expect(lab.nav('New chat')).toBeVisible();
    await expect(trigger).toHaveCount(0);
  }
});
