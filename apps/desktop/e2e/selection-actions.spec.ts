import type { Locator, Page } from '@playwright/test';
import { expect, test, type Lab } from './fixtures';
import { workLocation } from './work-location';

/** Ask and Reply to this on selected answer text, on the UI Lab's Codex chat and a Nano Cloud conversation. */
const SOURCE = 'Route host calls through one transport';
const BRANCH = `${SOURCE} (branch)`;

const transcript = (page: Page) => page.getByRole('region', { name: 'Conversation messages' });
const actions = (page: Page) => page.getByRole('toolbar', { name: 'Selection actions' });
const answers = (page: Page) => transcript(page).locator('article.assistant .message-markdown p');

async function openSource(lab: Lab): Promise<void> {
  await lab.open();
  await lab.showMoreChats('piui');
  await lab.chat(new RegExp(SOURCE)).click();
  await expect(transcript(lab.page)).toContainText('Done: one host transport');
}

/** A mouse drag over the whole first line of a paragraph. */
async function drag(page: Page, from: Locator, to: Locator = from): Promise<void> {
  await from.scrollIntoViewIfNeeded();
  const lineBox = (target: Locator) => target.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = range.getClientRects();
    const first = rects[0]!;
    const last = rects[rects.length - 1]!;
    return { x1: first.left, y1: first.top + first.height / 2, x2: last.right, y2: last.top + last.height / 2 };
  });
  const start = await lineBox(from);
  const end = await lineBox(to);
  await page.mouse.move(start.x1 + 1, start.y1);
  await page.mouse.down();
  await page.mouse.move(end.x2 - 1, end.y2, { steps: 8 });
  await page.mouse.up();
}

const selected = (page: Page) => page.evaluate(() => document.getSelection()!.toString().trim());
const quoted = (text: string) => `${text.split('\n').map((line) => `> ${line}`).join('\n')}\n\n`;

test('Reply to this appends the quote to the draft and puts the caret after it', async ({ lab, page }) => {
  await openSource(lab);
  const message = page.getByRole('textbox', { name: 'Message' });
  await message.fill('My draft');
  await drag(page, answers(page).first());
  await expect(actions(page)).toBeVisible();
  const text = await selected(page);
  const bar = (await actions(page).boundingBox())!;
  const selection = await page.evaluate(() => document.getSelection()!.getRangeAt(0).getBoundingClientRect().toJSON() as DOMRect);
  expect(bar.y + bar.height <= selection.top || bar.y >= selection.bottom).toBe(true);
  expect(bar.x).toBeGreaterThanOrEqual(0);
  await actions(page).getByRole('button', { name: 'Reply to this' }).click();
  await expect(message).toHaveValue(`My draft\n\n${quoted(text)}`);
  await expect(message).toBeFocused();
  expect(await message.evaluate((field: HTMLTextAreaElement) => field.selectionStart === field.value.length)).toBe(true);
  await expect(actions(page)).toHaveCount(0);
  lab.expectNoErrors();
});

test('Ask opens a branch beside with the quote waiting and the source untouched', async ({ lab, page }) => {
  await openSource(lab);
  await page.getByRole('textbox', { name: 'Message' }).fill('My draft');
  await drag(page, answers(page).first());
  const text = await selected(page);
  await actions(page).getByRole('button', { name: 'Ask' }).click();
  const pane = (title: string) => page.getByRole('region', { name: title, exact: true });
  const branch = pane(BRANCH).getByRole('textbox', { name: 'Message' });
  await expect(branch).toHaveValue(quoted(text));
  await expect(branch).toBeFocused();
  expect(await branch.evaluate((field: HTMLTextAreaElement) => field.selectionStart === field.value.length)).toBe(true);
  await expect(pane(SOURCE).getByRole('textbox', { name: 'Message' })).toHaveValue('My draft');
  // Nothing was sent: the quote is in the composer only.
  await expect(pane(BRANCH).getByRole('region', { name: 'Conversation messages' })).not.toContainText(`> ${text}`);
  lab.expectNoErrors();
});

test('a keyboard selection is reached with Tab and hidden with Escape', async ({ lab, page }) => {
  await openSource(lab);
  const paragraph = answers(page).first();
  // Caret browsing and screen readers select without a pointer: only the selection changes.
  const extend = (length: number) => paragraph.evaluate((node, end) => {
    const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode()!;
    document.getSelection()!.setBaseAndExtent(text, 0, text, end);
  }, length);
  await paragraph.scrollIntoViewIfNeeded();
  await transcript(page).focus();
  await extend(4);
  await expect(actions(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(actions(page)).toHaveCount(0);
  await extend(5);
  await expect(actions(page)).toBeVisible();
  const text = await selected(page);
  await page.keyboard.press('Tab');
  await expect(actions(page).getByRole('button', { name: 'Ask' })).toBeFocused();
  // A selection made elsewhere takes the buttons away even while one has the focus.
  await transcript(page).getByText('Does anything still import Tauri').evaluate((node) => document.getSelection()!.selectAllChildren(node));
  await expect(actions(page)).toHaveCount(0);
  await transcript(page).focus();
  await extend(5);
  await expect(actions(page)).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(actions(page).getByRole('button', { name: 'Reply to this' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue(quoted(text));
  lab.expectNoErrors();
});

test('own messages, two answers and scrolling give no buttons', async ({ lab, page }) => {
  await openSource(lab);
  await drag(page, transcript(page).getByText('Does anything still import Tauri'));
  expect(await selected(page)).not.toBe('');
  await expect(actions(page)).toHaveCount(0);
  await drag(page, answers(page).first(), answers(page).last());
  expect(await selected(page)).not.toBe('');
  await expect(actions(page)).toHaveCount(0);
  await page.evaluate(() => document.getSelection()!.removeAllRanges());
  await drag(page, answers(page).first());
  await expect(actions(page)).toBeVisible();
  await page.evaluate(() => document.getSelection()!.removeAllRanges());
  await expect(actions(page)).toHaveCount(0);
  await drag(page, answers(page).first());
  await expect(actions(page)).toBeVisible();
  await transcript(page).evaluate((node) => node.dispatchEvent(new Event('scroll')));
  await expect(actions(page)).toHaveCount(0);
});

test('Reply to this keeps the composer as it is', async ({ lab, page }) => {
  await openSource(lab);
  const message = page.getByRole('textbox', { name: 'Message' });
  await message.fill('My draft');
  // The same element afterwards: nothing the composer holds (dictation, queue edit, parameters) was mounted again.
  const before = (await message.elementHandle())!;
  await drag(page, answers(page).first());
  const text = await selected(page);
  await actions(page).getByRole('button', { name: 'Reply to this' }).click();
  await expect(message).toHaveValue(`My draft\n\n${quoted(text)}`);
  await expect(message).toBeFocused();
  expect(await before.evaluate((node) => node.isConnected)).toBe(true);
  lab.expectNoErrors();
});

test('Ctrl+Tab stays with the tabs, and scrolled-away buttons wait for a new selection', async ({ lab, page }) => {
  await openSource(lab);
  await drag(page, answers(page).first());
  await expect(actions(page)).toBeVisible();
  await page.keyboard.press('Control+Tab');
  await expect(actions(page).locator(':focus')).toHaveCount(0);
  await openSource(lab);
  await drag(page, answers(page).first());
  await transcript(page).evaluate((node) => node.dispatchEvent(new Event('scroll')));
  await expect(actions(page)).toHaveCount(0);
  await page.keyboard.press('Shift');
  // Longer than the delay of a selection change.
  await page.waitForTimeout(400);
  await expect(actions(page)).toHaveCount(0);
  await drag(page, answers(page).last());
  await expect(actions(page)).toBeVisible();
});

test('a selection runs over a code block without quoting its caption', async ({ lab, page }) => {
  await lab.open();
  await lab.showMoreChats('piui');
  await lab.chat(/lifetimes/i).click();
  const markdown = transcript(page).locator('article.assistant .message-markdown').filter({ has: page.locator('.code-block') }).first();
  await markdown.locator('.code-block').first().scrollIntoViewIfNeeded();
  const [caption, text] = await markdown.evaluate((node) => {
    const block = node.querySelector('.code-block')!;
    const range = document.createRange();
    range.setStartBefore(block.previousElementSibling!);
    range.setEndAfter(block);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return [block.querySelector('figcaption')!.innerText, selection.toString()];
  });
  await expect(actions(page)).toBeVisible();
  expect(text.toLowerCase()).not.toContain(caption.toLowerCase().split('\n').join(''));
  await actions(page).getByRole('button', { name: 'Reply to this' }).click();
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue(/^> (?![\s\S]*> Copy)/);
});

test('a cloud side question that fails or is left behind touches no other draft', async ({ lab, page }) => {
  await lab.open('demo', '&nano=signed-in');
  await workLocation(page).choose('Nano Cloud');
  const list = lab.sidebar.getByRole('list', { name: 'Conversations' });
  await list.getByRole('button', { name: 'Synthetic: weekly meal plan' }).click();
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  const title = page.getByRole('heading', { level: 1 });
  await expect(answers(page).first()).toBeVisible();
  await message.fill('Source draft');
  const probe = (name: 'refuseNext' | 'hold' | 'release') => page.evaluate(async (call) => {
    // The dev server hands the page the same module the Lab host runs on.
    const path = '/src/host-api/lab/nanoCloudRichFake.ts';
    const host = (await import(/* @vite-ignore */ path)).currentLabNanoCloudRich;
    if (call === 'refuseNext') host.refuseNext('branch', 'session-rejected');
    else host[call]('branch');
  }, name);
  const ask = async () => {
    await drag(page, answers(page).first());
    await actions(page).getByRole('button', { name: 'Ask' }).click();
  };
  const source = (await title.textContent())!;
  await probe('refuseNext');
  await ask();
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(title).toHaveText(source);
  await expect(message).toHaveValue('Source draft');

  await probe('hold');
  await ask();
  await list.getByRole('button').filter({ hasNotText: source }).first().click();
  await expect(title).not.toHaveText(source);
  const other = (await title.textContent())!;
  await message.fill('Other draft');
  await probe('release');
  // The branch is made and listed; the conversation on screen stays with its own text.
  await expect(page.getByText('Branch created.')).toBeVisible();
  await expect(title).toHaveText(other);
  await expect(message).toHaveValue('Other draft');
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(title).not.toHaveText(other);
  await expect(message).toHaveValue(/> /);
});

test('an Enter held after Reply to this sends nothing', async ({ lab, page }) => {
  await openSource(lab);
  const message = page.getByRole('textbox', { name: 'Message' });
  await drag(page, answers(page).first());
  const text = await selected(page);
  await actions(page).getByRole('button', { name: 'Reply to this' }).focus();
  await page.keyboard.down('Enter');
  await expect(message).toBeFocused();
  // A second down without an up is the auto-repeat.
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(message).toHaveValue(quoted(text));
});

test('only the active pane has the buttons', async ({ lab, page }) => {
  await openSource(lab);
  await drag(page, answers(page).first());
  await actions(page).getByRole('button', { name: 'Ask' }).click();
  const pane = (title: string) => page.getByRole('region', { name: title, exact: true });
  await expect(pane(BRANCH).getByRole('textbox', { name: 'Message' })).toBeFocused();
  await drag(page, pane(SOURCE).locator('article.assistant .message-markdown p').first());
  await expect(actions(page)).toBeVisible();
  // A button takes the focus without collapsing the selection.
  await pane(BRANCH).getByRole('button').first().focus();
  await expect(actions(page)).toHaveCount(0);
  expect(await selected(page)).not.toBe('');
});

test('safe mode has no buttons', async ({ lab, page }) => {
  await lab.open('safe');
  await lab.showMoreChats('piui');
  await lab.chat(new RegExp(SOURCE)).click();
  await expect(answers(page).first()).toBeVisible();
  await drag(page, answers(page).first());
  expect(await selected(page)).not.toBe('');
  await expect(actions(page)).toHaveCount(0);
});

test('a Nano Cloud answer is quoted into the reply and asked in its own branch', async ({ lab, page }) => {
  await lab.open('demo', '&nano=signed-in');
  await workLocation(page).choose('Nano Cloud');
  await lab.sidebar.getByRole('list', { name: 'Conversations' }).getByRole('button', { name: 'Synthetic: weekly meal plan' }).click();
  const answer = answers(page).first();
  await expect(answer).toBeVisible();
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  const title = page.getByRole('heading', { level: 1 });
  const source = await title.textContent();
  await drag(page, answer);
  const text = await selected(page);
  await actions(page).getByRole('button', { name: 'Reply to this' }).click();
  await expect(message).toHaveValue(quoted(text));
  await message.fill('');
  await drag(page, answer);
  await actions(page).getByRole('button', { name: 'Ask' }).click();
  await expect(title).not.toHaveText(source!);
  await expect(message).toHaveValue(new RegExp(`> ${text.slice(0, 10)}`));
  await expect(message).toBeFocused();
});
