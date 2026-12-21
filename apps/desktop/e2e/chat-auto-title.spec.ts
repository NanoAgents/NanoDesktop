import type { Locator, Page } from '@playwright/test';
/** The Lab fake's title (`LAB_NANO_CHAT_TITLE` in `src/host-api/lab/nanoAccountFake.ts`); importing that module would load JSON fixtures Node refuses here. */
const LAB_NANO_CHAT_TITLE = 'Synthetic chat title';
import { expect, test, type Lab } from './fixtures';

// The Lab's fake Nano account names every conversation `LAB_NANO_CHAT_TITLE`: the host's model call is not
// reachable from the browser, so this covers when the name is asked for, written and left alone.

const PROMPT = 'слушай, смотри, вход по ссылке не работает';

function home(page: Page): Locator {
  return page.getByRole('region', { name: 'What should we work on?' });
}

async function startChat(lab: Lab): Promise<void> {
  const composer = home(lab.page);
  await composer.getByRole('textbox', { name: 'Message' }).fill(PROMPT);
  await composer.getByRole('button', { name: 'Start chat' }).click();
  await expect(lab.page.getByRole('region', { name: 'Conversation messages' })).toBeVisible();
  await expect(lab.chat(PROMPT)).toBeVisible();
}

async function answerEnded(page: Page): Promise<void> {
  const transcript = page.getByRole('region', { name: 'Conversation messages' });
  // The scripted answer quotes the question; it arrives in chunks while the turn runs.
  await expect(transcript.getByRole('blockquote').filter({ hasText: PROMPT })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Stop turn' })).toBeHidden({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
}

test.describe('chat names written by the model', () => {
  test('a chat that starts with filler words is named by its subject after the first answer', async ({ lab, page }) => {
    test.slow(); // The native turn streams with real timers.
    await lab.open('demo', '&nano=signed-in');
    await startChat(lab);
    await answerEnded(page);
    await expect(lab.chat(LAB_NANO_CHAT_TITLE)).toBeVisible({ timeout: 15_000 });
    await expect(lab.chat(PROMPT)).toHaveCount(0);
    lab.expectNoErrors();
  });

  test('a name the person typed is never replaced', async ({ lab, page }) => {
    test.slow();
    await lab.open('demo', '&nano=signed-in');
    await startChat(lab);
    await lab.chat(PROMPT).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Rename…' }).click();
    const input = lab.sidebar.getByRole('textbox');
    await input.fill('Вход по ссылке, моё название');
    await page.keyboard.press('Enter');
    await expect(input).toBeHidden();
    await expect(lab.chat('Вход по ссылке, моё название')).toBeVisible();
    await answerEnded(page);
    // The automation had its chance: the title is still the typed one.
    await page.waitForTimeout(1_500);
    await expect(lab.chat('Вход по ссылке, моё название')).toBeVisible();
    await expect(lab.chat(LAB_NANO_CHAT_TITLE)).toHaveCount(0);
    lab.expectNoErrors();
  });

  test('without a Nano account the chat keeps the first line and nothing is shown', async ({ lab, page }) => {
    test.slow();
    await lab.open();
    await startChat(lab);
    await answerEnded(page);
    await page.waitForTimeout(1_500);
    await expect(lab.chat(PROMPT)).toBeVisible();
    await expect(lab.chat(LAB_NANO_CHAT_TITLE)).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    lab.expectNoErrors();
  });
});
