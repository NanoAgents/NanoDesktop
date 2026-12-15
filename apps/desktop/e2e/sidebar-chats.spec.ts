import { expect, test } from './fixtures';

test('pins count toward five, survive reload and can be archived and restored locally', async ({ lab, page }) => {
  await lab.open('many');
  const project = lab.sidebar.locator('.project').filter({ hasText: 'alpha-many' });
  const chats = project.locator('.chat');
  const target = project.getByRole('button', { name: /^03 · Cache invalidation notes/ });
  await expect(chats).toHaveCount(5);
  await target.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Pin chat', exact: true }).click();
  await expect(chats.first()).toContainText('03 ·');
  await expect(chats).toHaveCount(5);
  await project.getByRole('button', { name: 'Show more' }).click();
  await expect(chats).toHaveCount(10);
  await page.reload();
  await expect(chats.first()).toContainText('03 ·');
  await target.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Archive chat' }).click();
  await expect(target).toHaveCount(0);
  await page.reload();
  await expect(chats).toHaveCount(5);
  await expect(target).toHaveCount(0);
  await project.getByRole('button', { name: 'Options for alpha-many' }).click();
  await page.getByRole('menuitem', { name: 'Archived chats' }).click();
  await expect(chats).toHaveCount(1);
  await target.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Restore chat' }).click();
  await expect(chats).toHaveCount(5);
  await expect(chats.nth(2)).toContainText('03 ·');
});

test('chat metadata is available on hover without reserving date space', async ({ lab, page }) => {
  await lab.open('many');
  const row = lab.sidebar.locator('.chat').first();
  await expect(row.locator('.chat__time')).toHaveCount(0);
  await row.hover();
  const tip = page.getByRole('tooltip');
  await expect(tip).toContainText(/Codex/i);
  await expect(tip).toContainText(/Sep|09/);
  await expect(tip).not.toContainText('Last activity');
});
