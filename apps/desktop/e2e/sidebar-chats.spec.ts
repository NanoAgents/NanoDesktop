import { expect, test } from './fixtures';

test('Linux chat scrollbar follows repeated menu entry, exit and scrolling outside', async ({ lab, page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'Linux x86_64' }));
  await lab.open('many');
  const tree = lab.sidebar.locator('.tree');
  await tree.evaluate((el) => { el.style.maxHeight = '100px'; });
  const cover = () => tree.evaluate((el) => getComputedStyle(el.parentElement!, '::after').opacity);
  for (let i = 0; i < 2; i++) {
    await tree.hover();
    await expect.poll(cover).toBe('0');
    await page.mouse.move(800, 200);
    await expect.poll(cover).toBe('1');
  }
  await tree.evaluate((el) => { el.scrollTop = 60; });
  await expect(tree).toHaveAttribute('data-scrolling', 'true');
  await expect.poll(cover).toBe('0.55');
  await expect.poll(cover).toBe('1');
});

for (const platform of ['Linux x86_64', 'Win32']) {
  test(`running status on ${platform} stays visible with platform motion policy`, async ({ lab, page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.addInitScript((value) => Object.defineProperty(navigator, 'platform', { value }), platform);
    await lab.open('demo');
    const dot = page.locator('.dot--running').first();
    await expect(dot).toBeVisible();
    const pulse = () => dot.evaluate((el) => getComputedStyle(el, '::after').animationName);
    await expect.poll(pulse).toMatch(/pulse/);
    const timing = await dot.evaluate((el) => getComputedStyle(el, '::after').animationTimingFunction);
    expect(timing).toMatch(platform === 'Win32' ? /^cubic-bezier/ : /^steps\(16/);
    const ring = () => dot.evaluate((el) => getComputedStyle(el, '::after').transform);
    const initial = await ring();
    await expect.poll(ring).not.toBe(initial);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(ring).toBe('none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect.poll(ring).not.toBe('none');
    await page.evaluate(() => { document.documentElement.dataset.reducedMotion = 'reduce'; });
    await expect.poll(pulse).toBe('none');
    await expect(dot).toBeVisible();
  });
}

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
