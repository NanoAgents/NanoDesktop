import type { Locator } from '@playwright/test';
import { expect, test } from './fixtures';

const PIUI_CHAT = 'Route host calls through one transport';
const VIDEO_CHAT = 'Storyboard the launch trailer';
const PERSONAL_CHAT = 'Plan a weekend in Lisbon';

/** The badge a project wears in the sidebar; a restricted project adds a note to its button name. */
const projectBadge = (sidebar: Locator, name: string) =>
  sidebar.getByRole('button', { name: new RegExp(`^${name}(?: |$)`) }).locator('[data-mark="icon"]');

test.describe('project color and icon (ADR-101)', () => {
  test('projects start in different colors, and two chats of different projects differ on their tabs', async ({ lab, page }) => {
    await lab.open();
    const colors = await Promise.all(['piui', 'video-studio', 'legacy-repo'].map((name) => projectBadge(lab.sidebar, name).getAttribute('data-mark-color')));
    expect(colors.every(Boolean)).toBe(true);
    expect(new Set(colors).size).toBe(3);

    await lab.showMoreChats('piui');
    await lab.chat(PIUI_CHAT).click();
    await lab.chat(VIDEO_CHAT).click();
    const piuiTab = page.getByRole('tab', { name: PIUI_CHAT });
    const videoTab = page.getByRole('tab', { name: VIDEO_CHAT });
    await expect(videoTab).toBeVisible();
    await expect(piuiTab.locator('[data-mark="icon"]')).toHaveAttribute('data-mark-color', colors[0] ?? '');
    await expect(videoTab.locator('[data-mark="icon"]')).toHaveAttribute('data-mark-color', colors[1] ?? '');

    // A personal chat has no project: its tab keeps the harness mark.
    await lab.chat(PERSONAL_CHAT).click();
    const personalTab = page.getByRole('tab', { name: PERSONAL_CHAT });
    await expect(personalTab).toBeVisible();
    await expect(personalTab.locator('[data-mark="icon"]')).toHaveCount(0);
    // The tab shows the project, so the open chat names its harness.
    await expect(page.locator('.chat__harness')).toContainText('Pi');
  });

  test('a color and an icon chosen in the project settings reach the sidebar and the tabs, and survive a reload', async ({ lab, page }) => {
    await lab.open();
    await lab.showMoreChats('piui');
    await lab.chat(PIUI_CHAT).click();
    const tab = page.getByRole('tab', { name: PIUI_CHAT });
    await expect(tab).toBeVisible();

    await lab.sidebar.getByRole('button', { name: 'Options for piui' }).click();
    await page.getByRole('menuitem', { name: 'Project settings…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Project settings' });
    await expect(dialog).toBeVisible();
    const save = dialog.getByRole('button', { name: 'Save' });
    await expect(save).toBeDisabled();

    await expect(dialog.getByRole('radiogroup', { name: 'Color' }).getByRole('radio')).toHaveCount(8);
    await dialog.getByRole('radio', { name: 'Red' }).click();
    await expect(dialog.getByRole('radio', { name: 'Red' })).toHaveAttribute('aria-checked', 'true');
    await expect(save).toBeEnabled();

    // The search finds an icon by its English or Russian word.
    const search = dialog.getByRole('searchbox', { name: 'Search icons' });
    await search.fill('terminal');
    const icons = dialog.getByRole('radiogroup', { name: 'Icon' }).getByRole('radio');
    await expect(icons).toHaveCount(1);
    await search.fill('гиря');
    await expect(icons).toHaveCount(1);
    await expect(icons.first()).toHaveAccessibleName('Weight');
    await search.fill('');
    await expect(icons).toHaveCount(29);
    await dialog.getByRole('radio', { name: 'Terminal' }).click();
    await expect(dialog.getByRole('radio', { name: 'Terminal' })).toHaveAttribute('aria-checked', 'true');

    await save.click();
    await expect(dialog).toBeHidden();
    const sidebarBadge = projectBadge(lab.sidebar, 'piui');
    await expect(sidebarBadge).toHaveAttribute('data-mark-icon', 'terminal');
    await expect(sidebarBadge).toHaveAttribute('data-mark-color', 'red');
    await expect(tab.locator('[data-mark="icon"][data-mark-icon="terminal"][data-mark-color="red"]')).toBeVisible();

    await page.reload();
    await expect(lab.sidebar).toBeVisible();
    await expect(projectBadge(lab.sidebar, 'piui')).toHaveAttribute('data-mark-icon', 'terminal');
    await expect(projectBadge(lab.sidebar, 'piui')).toHaveAttribute('data-mark-color', 'red');
    // The project name and its color are one dialog: renaming leaves the look as it is.
    await lab.sidebar.getByRole('button', { name: 'Options for piui' }).click();
    await page.getByRole('menuitem', { name: 'Project settings…' }).click();
    await expect(dialog.getByRole('radio', { name: 'Red' })).toHaveAttribute('aria-checked', 'true');
    await expect(dialog.getByRole('radio', { name: 'Terminal' })).toHaveAttribute('aria-checked', 'true');
    await dialog.getByRole('textbox', { name: 'Project name' }).fill('piui core');
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(projectBadge(lab.sidebar, 'piui core')).toHaveAttribute('data-mark-icon', 'terminal');
  });

  test('the picker is operated by keyboard and Cancel keeps the old look', async ({ lab, page }) => {
    await lab.open();
    await lab.sidebar.getByRole('button', { name: 'Options for piui' }).click();
    await page.getByRole('menuitem', { name: 'Project settings…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Project settings' });
    const before = await projectBadge(lab.sidebar, 'piui').getAttribute('data-mark-color');

    const blue = dialog.getByRole('radio', { name: 'Blue' });
    await blue.focus();
    await page.keyboard.press('ArrowRight');
    await expect(dialog.getByRole('radio', { name: 'Purple' })).toBeFocused();
    await page.keyboard.press('Space');
    await expect(dialog.getByRole('radio', { name: 'Purple' })).toHaveAttribute('aria-checked', 'true');

    const folder = dialog.getByRole('radio', { name: 'Folder' });
    await folder.focus();
    await page.keyboard.press('ArrowRight');
    await expect(dialog.getByRole('radio', { name: 'Money' })).toBeFocused();
    await page.keyboard.press('Space');
    await expect(dialog.getByRole('radio', { name: 'Money' })).toHaveAttribute('aria-checked', 'true');
    await expect(dialog.getByRole('radiogroup', { name: 'Icon' }).getByRole('radio', { checked: true })).toHaveCount(1);

    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(projectBadge(lab.sidebar, 'piui')).toHaveAttribute('data-mark-color', before ?? '');
    await expect(projectBadge(lab.sidebar, 'piui')).toHaveAttribute('data-mark-icon', 'folder');
  });

  test('a long chat title is cut with an ellipsis and does not run into the next tab', async ({ lab, page }) => {
    await lab.open();
    await lab.showMoreChats('piui');
    await lab.chat(PIUI_CHAT).click();
    await lab.chat(VIDEO_CHAT).click();
    const long = 'Listen, look at how the whole project is put together and then decide what to do about the long names';
    await lab.chat(PIUI_CHAT).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Rename…' }).click();
    const input = lab.sidebar.getByRole('textbox');
    await input.fill(long);
    await page.keyboard.press('Enter');
    const first = page.getByRole('tab', { name: long });
    const second = page.getByRole('tab', { name: VIDEO_CHAT });
    await expect(first).toBeVisible();
    const title = first.locator('.tab__title');
    expect(await title.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
    expect(await title.evaluate((node) => getComputedStyle(node).textOverflow)).toBe('ellipsis');
    const a = await first.boundingBox();
    const b = await second.boundingBox();
    expect(a && b && a.x + a.width <= b.x + 1).toBe(true);
  });
});
