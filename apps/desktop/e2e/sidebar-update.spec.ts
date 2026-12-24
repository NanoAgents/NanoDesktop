import { expect, test } from './fixtures';
import { workLocation } from './work-location';

/**
 * The sidebar update button (ADR-103) in the UI Lab: it appears beside Settings
 * only while a newer version is offered, and installing still asks first.
 */
test('an offered update shows a button left of Settings that asks before installing', async ({ lab, page }) => {
  await page.goto('/?lab=demo&updates=available');
  const update = lab.sidebar.getByRole('button', { name: 'Update to Nano Desktop 0.2.1' });
  await expect(update).toBeVisible({ timeout: 15_000 });
  const settings = lab.nav('Settings');
  // The sidebar still settles while its lists load, so both boxes are read again until they agree.
  await expect(async () => {
    const [updateBox, settingsBox] = [await update.boundingBox(), await settings.boundingBox()];
    expect(updateBox && settingsBox && updateBox.x < settingsBox.x && Math.abs(updateBox.y - settingsBox.y) < 8).toBe(true);
  }).toPass({ timeout: 10_000 });
  await update.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Install Nano Desktop 0.2.1?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await update.click();
  await dialog.getByRole('button', { name: 'Download and restart' }).click();
  await expect(lab.sidebar.getByRole('button', { name: /^Downloading the update|^Installing the update/ })).toBeVisible();
});

test('an up-to-date build shows no update button', async ({ lab, page }) => {
  await page.goto('/?lab=demo&updates=current');
  await expect(lab.nav('Settings')).toBeVisible();
  await page.waitForTimeout(5_000);
  await expect(lab.sidebar.getByRole('button', { name: /^Update to/ })).toHaveCount(0);
});

test('the Nano Cloud sidebar ends with the same row', async ({ lab, page }) => {
  await lab.open('demo', '&nano=signed-in&updates=available');
  await workLocation(page).choose('Nano Cloud');
  await expect(lab.sidebar.getByRole('list', { name: 'Conversations' })).toBeVisible();
  const account = lab.sidebar.getByRole('button', { name: /^Synthetic Person/ });
  const update = lab.sidebar.getByRole('button', { name: 'Update to Nano Desktop 0.2.1' });
  await expect(update).toBeVisible({ timeout: 15_000 });
  await expect(async () => {
    const boxes = [await account.boundingBox(), await update.boundingBox(), await lab.nav('Settings').boundingBox()];
    expect(boxes[0]!.x < boxes[1]!.x && boxes[1]!.x < boxes[2]!.x && Math.abs(boxes[0]!.y - boxes[2]!.y) < 8).toBe(true);
  }).toPass({ timeout: 10_000 });
  await account.press('Enter');
  await expect(page.getByRole('navigation', { name: 'Settings sections' })).toBeVisible();
});
