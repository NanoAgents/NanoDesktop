import type { Locator, Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Lab } from './fixtures';

/** Simple and Full interface (ADR-098): the first-run question, what Simple hides and what it never hides. */
const KEY = 'piui.interface.mode';
const question = (page: Page): Locator => page.getByRole('dialog', { name: 'Choose an interface' });
const saved = (page: Page): Promise<string | null> => page.evaluate((key) => localStorage.getItem(key), KEY);
const railNames = (lab: Lab): Promise<(string | null)[]> =>
  lab.rail.getByRole('button').evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')));

async function openSimple(lab: Lab, page: Page, scenario: 'demo' | 'empty' = 'demo'): Promise<void> {
  await page.addInitScript((key) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, 'simple');
  }, KEY);
  await lab.open(scenario);
}

async function command(page: Page, name: string): Promise<void> {
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').getByRole('combobox').fill(name);
  await page.getByRole('option', { name, exact: true }).click();
}

test.describe('first run', () => {
  test('asks once, answers from the keyboard and leaves the caret in the message', async ({ lab, page }) => {
    await lab.open('empty', '&firstRun=1');
    await expect(question(page)).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Full' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(question(page)).toBeVisible();
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByRole('radio', { name: 'Simple' })).toBeChecked();
    await page.keyboard.press('Enter');
    await expect(question(page)).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Message' })).toBeFocused();
    expect(await saved(page)).toBe('simple');
    await page.reload();
    await expect(lab.nav('Inbox')).toBeVisible();
    await expect(lab.nav('Pipelines')).toHaveCount(0);
    await expect(question(page)).toHaveCount(0);
  });

  test('asks again after a restart without an answer; Full is the default answer', async ({ lab, page }) => {
    await lab.open('empty', '&firstRun=1');
    await expect(question(page)).toBeVisible();
    expect(await saved(page)).toBe('ask');
    await page.reload();
    await expect(question(page)).toBeVisible();
    await question(page).getByRole('button', { name: 'Continue' }).click();
    await expect(question(page)).toHaveCount(0);
    expect(await saved(page)).toBe('full');
    await expect(lab.nav('Pipelines')).toBeVisible();
  });

  test('holds the shortcuts back and focuses the answer in a narrow window', async ({ lab, page }) => {
    await page.setViewportSize({ width: 480, height: 640 });
    await page.goto('/?lab=empty&firstRun=1');
    await expect(page.getByRole('radio', { name: 'Full' })).toBeFocused();
    await page.keyboard.press('Control+k');
    await page.keyboard.press('Control+,');
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(page.getByRole('navigation', { name: 'Settings sections' })).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(question(page)).toHaveCount(0);
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('dialog', { name: 'Search and commands' })).toBeVisible();
    void lab;
  });

  test('waits while safe mode is on', async ({ lab, page }) => {
    await lab.open('safe', '&firstRun=1');
    await expect(page.getByText(/^Safe mode: history is read-only/)).toBeVisible();
    await expect(question(page)).toHaveCount(0);
    expect(await saved(page)).toBe('ask');
  });

  test('switches its language, stacks in a narrow window and passes axe', async ({ lab, page }) => {
    await lab.open('empty', '&firstRun=1');
    await expect(question(page)).toBeVisible();
    // The opening transition changes colors that axe measures.
    await question(page).evaluate((node) => Promise.all(node.getAnimations({ subtree: true }).map((animation) => animation.finished)));
    const audit = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(audit.violations).toEqual([]);
    await question(page).getByRole('radio', { name: 'Русский' }).click();
    const russian = page.getByRole('dialog', { name: 'Выберите интерфейс' });
    await expect(russian.getByText('Только чат с агентом.')).toBeVisible();
    await page.setViewportSize({ width: 480, height: 640 });
    const simple = await russian.locator('label').nth(0).boundingBox();
    const full = await russian.locator('label').nth(1).boundingBox();
    expect(full?.y ?? 0).toBeGreaterThan((simple?.y ?? 0) + (simple?.height ?? 0));
    await russian.getByRole('button', { name: 'Продолжить' }).click();
    await expect(russian).toHaveCount(0);
  });
});

test.describe('Simple', () => {
  test('is switched in Settings and back, and changes nothing else that is stored', async ({ lab, page }) => {
    await lab.open();
    await expect(page.getByRole('radio', { name: 'Fusion' })).toBeVisible();
    await lab.openSettings();
    // The model catalog cache fills on its own.
    const stored = () =>
      page.evaluate((key) => JSON.stringify(Object.entries(localStorage).filter(([name]) => name !== key && !name.startsWith('piui.harness.catalog.')).sort()), KEY);
    const before = await stored();
    const control = page.getByRole('radiogroup', { name: 'Interface' }).or(page.getByRole('group', { name: 'Interface' }));
    await control.getByText('Simple', { exact: true }).click();
    const sections = page.getByRole('navigation', { name: 'Settings sections' });
    for (const name of ['Extensions', 'Macros']) await expect(sections.getByRole('button', { name })).toHaveCount(0);
    for (const name of ['Harnesses', 'Plugins', 'Background']) await expect(sections.getByRole('button', { name })).toBeVisible();
    expect(await stored()).toBe(before);
    expect(await saved(page)).toBe('simple');
    await lab.nav('New chat').click();
    await expect(page.getByRole('radio', { name: 'Fusion' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0);
    await lab.openSettings();
    await control.getByText('Full', { exact: true }).click();
    await expect(sections.getByRole('button', { name: 'Extensions' })).toBeVisible();
    await expect(lab.nav('Pipelines')).toBeVisible();
  });

  test('offers agents only in the picker, and short project and chat menus', async ({ lab, page }) => {
    await openSimple(lab, page, 'demo');
    await page.getByTitle('Who answers').click();
    await expect(page.getByRole('option', { name: 'Codex' })).toBeVisible();
    await expect(page.getByText('Pipelines', { exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await lab.sidebar.getByRole('button', { name: 'Options for piui' }).click();
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: 'Project settings…' })).toBeVisible();
    for (const name of ['Board', 'Enable board', 'Team', 'Pipelines', 'Session history', 'Mark…']) {
      await expect(menu.getByRole('menuitem', { name, exact: true })).toHaveCount(0);
    }
    await page.keyboard.press('Escape');
    await lab.chat('Pi extension playground').click({ button: 'right' });
    await expect(menu.getByRole('menuitem', { name: 'Delete chat…' })).toBeVisible();
    for (const name of ['Mark…', 'Open to the side']) await expect(menu.getByRole('menuitem', { name })).toHaveCount(0);
  });

  test('keeps approvals, the inbox count and a running pipeline in sight', async ({ lab, page }) => {
    await openSimple(lab, page);
    await expect(lab.rail.getByRole('button', { name: /^Inbox \d+ waiting$/ })).toBeVisible();
    await lab.nav('Pipelines').click();
    await expect(page.getByRole('navigation', { name: 'Runs' })).toBeVisible();
    await lab.nav('Inbox').click();
    await expect(page.getByRole('button', { name: /Approve|Allow/ }).first()).toBeVisible();
  });

  test('stays on an open hidden screen until the person leaves it; the palette follows the mode', async ({ lab, page }) => {
    await lab.open();
    const editor = await lab.openPipelines();
    await command(page, 'Switch to Simple interface');
    await expect(editor).toBeVisible();
    await expect(lab.nav('Pipelines')).toHaveAttribute('aria-current', 'page');
    await lab.nav('New chat').click();
    // A pipeline has run here, so its entry stays and opens the runs.
    await expect(lab.nav('Pipelines')).not.toHaveAttribute('aria-current', 'page');
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox').fill('Open pipelines');
    await expect(page.getByRole('option', { name: 'Open pipelines' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await command(page, 'Switch to Full interface');
    await expect(lab.nav('Pipelines')).toBeVisible();
  });

  test('shows the working permission and an untrusted folder', async ({ lab, page }) => {
    await openSimple(lab, page);
    await page.getByRole('button', { name: /^Project and permissions/ }).click();
    await expect(page.getByText('Where the chat works')).toHaveCount(0);
    await page.getByRole('radio', { name: /Full access/ }).check();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /^Project and permissions.*Full access/ })).toBeVisible();
    await lab.sidebar.getByRole('button', { name: 'New chat in legacy-repo' }).click();
    await expect(page.getByRole('button', { name: 'Review trust…' })).toBeVisible();
  });

  test('never changes who answers: a remembered pipeline is restored and can be left', async ({ lab, page }) => {
    await lab.open();
    const answers = page.getByTitle('Who answers');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Code review' }).click();
    await expect(answers).toHaveText('Code review');
    await command(page, 'Switch to Simple interface');
    await expect(answers).toHaveText('Code review');
    await page.reload();
    await expect(answers).toHaveText('Code review');
    await answers.click();
    await page.getByRole('group', { name: 'Executor type' }).getByRole('radio', { name: 'Direct' }).click();
    await page.getByRole('option', { name: 'Codex' }).click();
    await expect(answers).toContainText('Codex');
    await answers.click();
    await expect(page.getByRole('group', { name: 'Executor type' })).toHaveCount(0);
  });

  test('leaves a Fusion pair without losing the focus', async ({ lab, page }) => {
    await lab.open();
    await page.getByRole('radio', { name: 'Fusion' }).click();
    await command(page, 'Switch to Simple interface');
    await page.getByRole('radio', { name: 'Chat', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('radio', { name: 'Chat', exact: true })).toBeFocused();
    await expect(page.getByTitle('Who answers')).toBeVisible();
  });

  test('does not suggest /run and shows no empty menu', async ({ lab, page }) => {
    await openSimple(lab, page);
    await lab.chat('Pi extension playground').click();
    const message = page.getByRole('textbox', { name: 'Message' });
    await message.fill('/');
    await expect(page.getByRole('option', { name: /^\/btw/ })).toBeVisible();
    await expect(page.getByRole('option', { name: /^\/run/ })).toHaveCount(0);
    await message.fill('/run');
    await message.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(lab.sidebar.getByRole('button', { name: 'Options for piui' })).toHaveCount(1);
    await expect(lab.sidebar.getByRole('button', { name: 'Options for Personal chats' })).toHaveCount(0);
  });

  test('keeps Macros while there is one', async ({ lab, page }) => {
    await page.addInitScript(() => localStorage.setItem('piui.macros.v1', JSON.stringify([{ id: 'm1', name: 'review', prompt: 'Review the diff.' }])));
    await openSimple(lab, page);
    const sections = await lab.openSettings();
    await expect(sections.getByRole('button', { name: 'Macros' })).toBeVisible();
    await expect(sections.getByRole('button', { name: 'Extensions' })).toHaveCount(0);
  });

  test('an empty workspace has three rail entries', async ({ lab, page }) => {
    await openSimple(lab, page, 'empty');
    await expect(lab.nav('Pipelines')).toHaveCount(0);
    expect(await railNames(lab)).toEqual(['New chat', 'Search', 'Inbox']);
  });
});
