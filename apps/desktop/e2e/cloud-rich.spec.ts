import type { Locator, Page } from '@playwright/test';
import { workLocation } from './work-location';
import { NANO_CLOUD_COMMANDS_V2 as S } from '../../../contracts/nano-cloud-v2';
import { NANO_CLOUD_RICH_COMMANDS_V1 as R } from '../../../contracts/nano-cloud-rich-v1';
import { NANO_CLOUD_CONTEXT_COMMAND_V2 } from '../../../contracts/work-location-v2';
import { expect, test, type Lab } from './fixtures';

/**
 * Full personal Nano Cloud conversations (contracts/nano-cloud-rich-v1.ts) in
 * the mounted shell on the synthetic UI Lab host: the real store, the desktop
 * rich port and the real clients over `src/host-api/lab/nanoCloudRichFake.ts`
 * (which shares its conversations and v2 readers with `nanoCloudFake.ts`).
 * Every file, reply and decision is synthetic; no model, account, server or
 * native dialog is involved: the Lab's dialogs answer what a probe set, and
 * `window.print` is replaced before the page loads.
 */
const CLOUD_FAKE = '/src/host-api/lab/nanoCloudFake.ts';
const RICH_FAKE = '/src/host-api/lab/nanoCloudRichFake.ts';
/** The shell's account store; its `apply` takes the host's account event (`NanoAccountEventV1`). */
const NANO_ACCOUNT = '/src/app/nano/nanoAccount.svelte.ts';
const PORTO = 'Synthetic: trip ideas for Porto';
const MEALS = 'Synthetic: weekly meal plan';
const RICH = Object.values(R) as readonly string[];

type Probe =
  | { readonly kind: 'calls' }
  | { readonly kind: 'requests' }
  | { readonly kind: 'saved' }
  | { readonly kind: 'pick'; readonly files: readonly { readonly name: string; readonly size: number }[] }
  | { readonly kind: 'lose'; readonly command: string }
  | { readonly kind: 'refuse'; readonly command: string; readonly code: string }
  | { readonly kind: 'hold'; readonly command: string }
  | { readonly kind: 'release'; readonly command: string }
  | { readonly kind: 'messages'; readonly sessionId: string };

/** The Lab rich host's log and seams (imported from the dev server). */
async function rich<T>(page: Page, probe: Probe): Promise<T> {
  return page.evaluate(
    async ([path, request]) => {
      type Fake = {
        calls: string[];
        requests: string[];
        saved: { target: string; bytes: number }[];
        setPick(files: unknown): void;
        loseNextAnswer(command: string): void;
        refuseNext(command: string, code: string): void;
        hold(command: string): void;
        release(command: string): void;
        messagesOf(sessionId: string): { role: string; content: string; attachments: { name: string | null }[] }[] | undefined;
      };
      const fake = ((await import(/* @vite-ignore */ path)) as { currentLabNanoCloudRich?: Fake }).currentLabNanoCloudRich;
      if (fake === undefined) return request.kind === 'calls' || request.kind === 'requests' ? [] : undefined;
      switch (request.kind) {
        case 'calls':
          return [...fake.calls];
        case 'requests':
          return [...fake.requests];
        case 'saved':
          return [...fake.saved];
        case 'pick':
          return fake.setPick(request.files);
        case 'lose':
          return fake.loseNextAnswer(request.command);
        case 'refuse':
          return fake.refuseNext(request.command, request.code);
        case 'hold':
          return fake.hold(request.command);
        case 'release':
          return fake.release(request.command);
        case 'messages':
          return fake.messagesOf(request.sessionId)?.map((message) => ({ role: message.role, content: message.content, files: message.attachments.map((file) => file.name) }));
      }
    },
    [RICH_FAKE, probe] as const,
  ) as Promise<T>;
}

const richCalls = (page: Page) => rich<string[]>(page, { kind: 'calls' });
const richRequests = (page: Page) => rich<string[]>(page, { kind: 'requests' });
const messagesOf = (page: Page, sessionId: string) => rich<{ role: string; content: string; files: (string | null)[] }[] | undefined>(page, { kind: 'messages', sessionId });

async function cloudProbe(page: Page): Promise<{ calls: string[]; streams: number }> {
  return page.evaluate(async (path) => {
    const fake = ((await import(/* @vite-ignore */ path)) as { currentLabNanoCloud?: { calls: string[]; openStreams(): number } }).currentLabNanoCloud;
    return fake === undefined ? { calls: [], streams: 0 } : { calls: [...fake.calls], streams: fake.openStreams() };
  }, CLOUD_FAKE);
}

const count = (calls: readonly string[], command: string): number => calls.filter((call) => call === command).length;

/** Holds the next call of a command of the Lab cloud host (`nanoCloudFake.ts`), or releases it. */
async function cloudGate(page: Page, action: 'hold' | 'release', command: string): Promise<void> {
  await page.evaluate(
    async ([path, gate, name]) => {
      const fake = ((await import(/* @vite-ignore */ path)) as { currentLabNanoCloud?: { hold(command: string): void; release(command: string): void } }).currentLabNanoCloud;
      if (fake === undefined) throw new Error('No Lab cloud host.');
      if (gate === 'hold') fake.hold(name);
      else fake.release(name);
    },
    [CLOUD_FAKE, action, command] as const,
  );
}

/** Whether any stored value of this origin contains `text`. */
const storedText = (page: Page, text: string): Promise<boolean> =>
  page.evaluate((value) => Object.keys(localStorage).some((key) => (localStorage.getItem(key) ?? '').includes(value)), text);

function shell(lab: Lab, page: Page) {
  return {
    picker: workLocation(page),
    conversations: lab.sidebar.getByRole('list', { name: 'Conversations' }),
    newConversation: lab.sidebar.getByRole('button', { name: /^New conversation/ }),
    search: page.getByRole('searchbox', { name: 'Search conversations' }),
    composer: page.getByRole('textbox', { name: 'Message', exact: true }),
    attach: page.getByRole('button', { name: 'Attach files' }),
    tray: page.getByRole('region', { name: 'Attachments' }),
    messages: page.getByRole('region', { name: 'Conversation messages' }).first(),
    title: (name: string | RegExp): Locator => page.getByRole('heading', { name, level: 1 }),
  };
}

/** The mode chip of the message field and its list. */
function modePicker(page: Page) {
  const list = page.getByRole('radiogroup', { name: 'Mode' });
  return {
    list,
    chip: (name: string): Locator => page.getByRole('button', { name: `Mode: ${name}`, exact: true }),
    option: (name: string): Locator => list.getByRole('radio', { name, exact: true }),
  };
}

async function openCloud(lab: Lab, page: Page, search = '') {
  await lab.open('demo', `&nano=signed-in${search}`);
  const view = shell(lab, page);
  await view.picker.choose('Nano Cloud');
  await expect(view.conversations.getByRole('button', { name: PORTO })).toBeVisible();
  // The list comes from the sidebar; the conversation view is a lazy module of its own. A view that
  // never loaded is reported here, not as a conversation that would not open.
  await expect(view.title('New conversation')).toBeVisible();
  return view;
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A list row by the start of its name (the name ends with the row's time). */
const row = (view: ReturnType<typeof shell>, title: string): Locator => view.conversations.getByRole('button', { name: new RegExp(`^${escape(title)}`) });

async function openConversation(view: ReturnType<typeof shell>, title: string) {
  await row(view, title).click();
  await expect(view.title(title)).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  // No native print dialog: the WebView's print is counted instead.
  await page.addInitScript(() => {
    (window as unknown as { __printed: number }).__printed = 0;
    window.print = () => {
      (window as unknown as { __printed: number }).__printed += 1;
    };
  });
});

test('the field of a new conversation keeps files, the mode and the temporary switch in its bottom row, reached in order with Tab', async ({ lab, page }) => {
  await page.setViewportSize({ width: 1000, height: 700 });
  const view = await openCloud(lab, page);
  const modes = modePicker(page);
  const temporary = page.getByRole('button', { name: 'Temporary chat' });
  const field = page.locator('[data-nano-composer="surface"]');
  const send = page.getByRole('button', { name: 'Send', exact: true });

  const surface = (await field.boundingBox())!;
  const editor = (await view.composer.boundingBox())!;
  const row = await Promise.all([view.attach, modes.chip('Default mode'), temporary, send].map(async (control) => (await control.boundingBox())!));
  row.forEach((box, index) => {
    expect(box.y, 'under the text').toBeGreaterThanOrEqual(editor.y + editor.height);
    expect(box.y + box.height, 'inside the field').toBeLessThan(surface.y + surface.height);
    expect(Math.abs(box.y + box.height / 2 - row[0]!.y - row[0]!.height / 2), 'on one line').toBeLessThan(2);
    if (index > 0) expect(box.x).toBeGreaterThanOrEqual(row[index - 1]!.x + row[index - 1]!.width);
  });
  expect(row[0]!.x - surface.x, 'clear of the field border').toBeGreaterThanOrEqual(8);
  expect(row[2]!.width, 'compact while off').toBeLessThanOrEqual(32);

  await view.composer.focus();
  await page.keyboard.press('Tab');
  await expect(view.attach).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(modes.chip('Default mode')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(modes.option('Auto')).toBeFocused();
  await expect(modes.list.getByRole('radio', { checked: true })).toHaveCount(0);
  await page.keyboard.press('Space');
  await expect(modes.list).toHaveCount(0);
  await expect(modes.chip('Auto')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(temporary).toBeFocused();
  await page.keyboard.press('Space');
  await expect(temporary).toHaveAttribute('aria-pressed', 'true');
  await expect(temporary).toHaveText('Temporary chat');
  await expect(temporary).toBeFocused();
});

test('upload and send: the file uploads, the message is sent once with it, the reply streams and the server file downloads', async ({ lab, page }) => {
  const view = await openCloud(lab, page);
  await openConversation(view, MEALS);
  await rich(page, { kind: 'pick', files: [{ name: 'table.csv', size: 10 }] });
  await view.attach.click();
  await expect(view.tray.getByText('table.csv')).toBeVisible();
  await expect(view.tray.getByRole('progressbar', { name: 'Upload of table.csv' })).toHaveAttribute('aria-valuenow', '100');

  await view.composer.fill('Synthetic: read the attached table');
  await view.composer.press('Enter');
  await expect(view.messages.getByText('Synthetic: read the attached table')).toBeVisible();
  await expect(view.tray.getByText('table.csv')).toHaveCount(0);
  await expect(view.composer).toHaveValue('');
  await expect(view.messages.getByText(/Synthetic part 1\.|This is a synthetic Nano Cloud reply/).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Stop reply' })).toHaveCount(0, { timeout: 20_000 });

  // The history names the server file of the attachment: it can be saved to the path the dialog grants.
  const download = view.messages.getByRole('button', { name: 'Download attachment' });
  await expect(download).toHaveCount(1);
  await download.click();
  await expect.poll(() => rich<{ bytes: number }[]>(page, { kind: 'saved' })).toEqual([expect.objectContaining({ bytes: 10 })]);

  const calls = await richCalls(page);
  expect(count(calls, R.send), 'sent once with its files').toBe(1);
  const cloud = await cloudProbe(page);
  expect(count(cloud.calls, S.send), 'no v2 text send for a message with files').toBe(0);
  expect(cloud.streams, 'every reader is gone after the end').toBe(0);
  const users = (await messagesOf(page, 'cs-meals-02'))?.filter((message) => message.content === 'Synthetic: read the attached table') ?? [];
  expect(users).toEqual([{ role: 'user', content: 'Synthetic: read the attached table', files: ['table.csv'] }]);

  // Print: one immutable snapshot read from the server, shown in print only.
  await page.getByRole('button', { name: 'Print conversation' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __printed: number }).__printed)).toBe(1);
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByText('Synthetic: read the attached table').last()).toBeVisible();
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await expect(page.locator('body')).not.toHaveClass(/cloud-dialog-printing/);
  await workLocation(page).choose('This computer');
  await page.emulateMedia({ media: 'print' });
  await expect(lab.chat('Plan a weekend in Lisbon')).toBeVisible();
  await page.emulateMedia({ media: 'screen' });
});

const UNCONFIRMED = 'Nano Desktop could not confirm that Nano Cloud received this message. It was not sent again.';
const LOST = 'Synthetic: answer lost on the way';

/** MEALS open, `table.csv` uploaded and the text typed: the send that follows has its answer lost. */
async function loseNextSendWithFile(lab: Lab, page: Page) {
  const view = await openCloud(lab, page);
  await openConversation(view, MEALS);
  await rich(page, { kind: 'pick', files: [{ name: 'table.csv', size: 10 }] });
  await view.attach.click();
  await expect(view.tray.getByRole('progressbar', { name: 'Upload of table.csv' })).toHaveAttribute('aria-valuenow', '100');
  await view.composer.fill(LOST);
  await rich(page, { kind: 'lose', command: 'send' });
  return view;
}

test('a lost answer the history has not settled keeps the message and its file; the explicit retry is the same message, never a second one', async ({ lab, page }) => {
  const view = await loseNextSendWithFile(lab, page);
  // The history read that follows the lost answer arrives late: until it does, nothing shows that the message arrived.
  await rich(page, { kind: 'hold', command: 'history' });
  await view.composer.press('Enter');
  await expect(page.getByText(UNCONFIRMED)).toBeVisible();
  await expect(view.composer).toHaveValue(LOST);
  await expect(view.tray.getByText('table.csv')).toBeVisible();
  expect(count(await richCalls(page), R.send)).toBe(1);
  expect((await cloudProbe(page)).streams, 'no reader of a lost answer').toBe(0);

  // The notice's own button: each sent message also offers 'Edit and send again'.
  await page.getByRole('button', { name: 'Send again', exact: true }).click();
  await expect(page.getByText(/could not confirm/)).toHaveCount(0);
  await expect(view.composer).toHaveValue('');
  await expect(view.tray.getByText('table.csv')).toHaveCount(0);
  await rich(page, { kind: 'release', command: 'history' });
  await expect(page.getByRole('button', { name: 'Stop reply' })).toHaveCount(0, { timeout: 20_000 });
  expect(count(await richCalls(page), R.send), 'the retry is one explicit send').toBe(2);
  const users = (await messagesOf(page, 'cs-meals-02'))?.filter((message) => message.content === LOST) ?? [];
  expect(users, 'the server keeps the message once').toEqual([{ role: 'user', content: LOST, files: ['table.csv'] }]);
  await expect(view.messages.getByText(LOST, { exact: true })).toHaveCount(1);
});

test('a lost answer the history shows is not settled by it; Send again is the frozen message, and a refused one keeps it', async ({ lab, page }) => {
  const view = await loseNextSendWithFile(lab, page);
  await view.composer.press('Enter');
  // The history read after the lost answer shows the message, which names no client message id: it settles nothing.
  await expect(view.messages.getByText(LOST, { exact: true })).toHaveCount(1);
  await expect(page.getByText(UNCONFIRMED)).toBeVisible();
  await expect(view.composer).toHaveValue(LOST);
  await expect(view.tray.getByText('table.csv')).toBeVisible();
  expect(count(await richCalls(page), R.send), 'nothing was sent again').toBe(1);

  // The person writes something newer, then sends the lost message again; that attempt is refused.
  const newer = 'Synthetic: a newer thought';
  await view.composer.fill(newer);
  await rich(page, { kind: 'refuse', command: 'send', code: 'upstream-unavailable' });
  await page.getByRole('button', { name: 'Send again', exact: true }).click();
  const refusal = page.getByRole('alert').filter({ hasText: 'Nano Cloud is unavailable right now. Try again later.' });
  await expect(refusal).toBeVisible();
  await expect(page.getByText(UNCONFIRMED)).toHaveCount(0);
  // Read: the message of unknown outcome is said again, with its action.
  await refusal.getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.getByText(UNCONFIRMED)).toBeVisible();

  await page.getByRole('button', { name: 'Send again', exact: true }).click();
  await expect(page.getByText(/could not confirm/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Stop reply' })).toHaveCount(0, { timeout: 20_000 });
  expect(count(await richCalls(page), R.send), 'two explicit attempts, one of them refused').toBe(3);
  // The frozen message, file and id: the server keeps the message once; the newer text stays in the composer.
  const users = (await messagesOf(page, 'cs-meals-02'))?.filter((message) => message.content === LOST) ?? [];
  expect(users, 'the server keeps the message once').toEqual([{ role: 'user', content: LOST, files: ['table.csv'] }]);
  await expect(view.messages.getByText(LOST, { exact: true })).toHaveCount(1);
  await expect(view.composer).toHaveValue(newer);
  await expect(view.tray.getByText('table.csv')).toHaveCount(0);
  expect((await messagesOf(page, 'cs-meals-02'))?.some((message) => message.content === newer), 'the newer text was not sent').toBe(false);
});

test('Repeat sends the question again as a new turn and leaves the draft in the composer alone', async ({ lab, page }) => {
  const view = await openCloud(lab, page);
  await openConversation(view, PORTO);
  const draft = 'Synthetic: a draft that has nothing to do with it';
  await view.composer.fill(draft);
  await view.messages.getByRole('button', { name: 'Repeat request' }).last().click();
  await expect(page.getByRole('button', { name: 'Stop reply' })).toHaveCount(0, { timeout: 20_000 });
  await expect(view.composer).toHaveValue(draft);
  await expect.poll(() => storedText(page, draft)).toBe(true);
});

test('a policy read that fails is said with Try again: attachments and search come back only when the person asks', async ({ lab, page }) => {
  await lab.open('demo', '&nano=signed-in');
  const view = shell(lab, page);
  // The Lab host starts with the shell's first host command; the refusal is armed on it before the cloud is shown,
  // so the first policy read of the cloud owner is refused.
  await expect.poll(() => page.evaluate(async (path) => ((await import(/* @vite-ignore */ path)) as { currentLabNanoCloudRich?: unknown }).currentLabNanoCloudRich !== undefined, RICH_FAKE)).toBe(true);
  await rich(page, { kind: 'refuse', command: 'policy', code: 'upstream-unavailable' });
  expect(count(await richCalls(page), R.policy), 'armed before any policy read').toBe(0);
  await view.picker.choose('Nano Cloud');
  await expect(view.title('New conversation')).toBeVisible();
  const composer = page.locator('[data-nano-composer="root"]');
  const failure = composer.getByRole('alert');
  await expect.poll(async () => count(await richCalls(page), R.policy)).toBe(1);
  await expect(failure).toContainText('Attachments and search are not available right now.');
  await expect(failure).toContainText('Nano Cloud is unavailable right now. Try again later.');
  await expect(view.attach).toHaveCount(0);
  await expect(view.search).toHaveCount(0);
  expect(count(await richCalls(page), R.policy), 'read once, never again by itself').toBe(1);

  // Keyboard only: Tab from the message field reaches Try again, Enter reads the policy again, and the focus
  // returns to the message field when the button goes with the failure.
  const retry = composer.getByRole('button', { name: 'Try again', exact: true });
  await view.composer.focus();
  await page.keyboard.press('Tab');
  await expect(retry).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(view.attach).toBeVisible();
  await expect(view.search).toBeVisible();
  await expect(failure).toHaveCount(0);
  await expect(view.composer).toBeFocused();
  expect(count(await richCalls(page), R.policy)).toBe(2);
});

test('a correction outlives its reply: once the reply has ended its text stays, moves into the message field or is discarded', async ({ lab, page }) => {
  const view = await openCloud(lab, page);
  await openConversation(view, PORTO);
  const running = page.getByRole('textbox', { name: 'Correct the running reply' });
  const pending = page.getByRole('textbox', { name: 'Your correction' });
  const correction = 'Synthetic: shorter, please';

  await view.composer.fill('Please write a long synthetic answer');
  await view.composer.press('Enter');
  await expect(page.getByRole('button', { name: 'Stop reply' })).toBeVisible();
  await running.fill(correction);
  await rich(page, { kind: 'refuse', command: 'steer', code: 'steer-not-accepted' });
  await page.getByRole('button', { name: 'Send correction', exact: true }).click();
  await expect(page.getByText('Nano cannot take a correction right now. Send it as a new message instead.')).toBeVisible();
  // The reply ends: the refused correction is still there, with its text and its note.
  await expect(page.getByRole('button', { name: 'Stop reply' })).toHaveCount(0, { timeout: 20_000 });
  const offered = (text: string) => page.locator('textarea').evaluateAll((areas, value) => areas.some((area) => (area as HTMLTextAreaElement).value === value), text);
  await expect.poll(() => offered(correction), { message: 'whatever it is called, a field still holds the correction' }).toBe(true);
  await expect(pending).toHaveValue(correction);
  await expect(page.getByText('Nano cannot take a correction right now. Send it as a new message instead.')).toBeVisible();
  await view.composer.fill('Synthetic: a draft of my own');
  // Keyboard only: Tab from the kept correction reaches Move, and Enter moves it; the focus goes to the message field.
  const move = page.getByRole('button', { name: 'Move to the message field', exact: true });
  const discard = page.getByRole('button', { name: 'Discard correction', exact: true });
  await pending.focus();
  await page.keyboard.press('Tab');
  await expect(move).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(view.composer).toHaveValue(`Synthetic: a draft of my own\n\n${correction}`);
  await expect(view.composer).toBeFocused();
  await expect(pending).toHaveCount(0);
  expect(count(await richCalls(page), R.steer), 'the correction was sent once, never again').toBe(1);

  // A correction typed but never sent stays too once its reply ends, until it is discarded.
  await view.composer.fill('Please write a long synthetic answer');
  await view.composer.press('Enter');
  await expect(page.getByRole('button', { name: 'Stop reply' })).toBeVisible();
  await running.fill('Synthetic: never sent');
  await expect(page.getByRole('button', { name: 'Stop reply' })).toHaveCount(0, { timeout: 20_000 });
  await expect(pending).toHaveValue('Synthetic: never sent');
  await view.composer.fill('Synthetic: untouched');
  // Keyboard only: Move, then Discard, are the next stops after the kept correction; Space discards it.
  await pending.focus();
  await page.keyboard.press('Tab');
  await expect(move).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(discard).toBeFocused();
  await page.keyboard.press('Space');
  await expect(pending).toHaveCount(0);
  await expect(view.composer).toBeFocused();
  await expect(view.composer).toHaveValue('Synthetic: untouched');
  expect(count(await richCalls(page), R.steer), 'a discarded correction is not sent').toBe(1);
});

test('a selected mode that becomes locked stays selected, and the keyboard still reaches the available modes', async ({ lab, page }) => {
  const view = await openCloud(lab, page);
  await openConversation(view, PORTO);
  const modes = modePicker(page);
  await modes.chip('Default mode').click();
  await modes.option('Smart').focus();
  await page.keyboard.press('Space');
  await expect(modes.chip('Smart')).toBeFocused();
  // The account's next status, as the host's account event brings it: Smart needs more credits now.
  await page.evaluate(async (path) => {
    type Mode = { id: string; available: boolean; lockedReason: string | null };
    type Status = { revision: number; entitlements: { modes: Mode[] } | null };
    type Account = { status: Status | undefined; apply(event: { type: 'status'; status: Status }): void };
    const { nanoAccount } = (await import(/* @vite-ignore */ path)) as { nanoAccount: Account };
    const status = nanoAccount.status;
    if (status?.entitlements == null) throw new Error('No signed-in account status.');
    const locked = status.entitlements.modes.map((entry) => (entry.id === 'smart' ? { ...entry, available: false, lockedReason: 'credits' } : entry));
    nanoAccount.apply({ type: 'status', status: { ...status, revision: status.revision + 1, entitlements: { ...status.entitlements, modes: locked } } });
  }, NANO_ACCOUNT);
  await expect(modes.chip('Smart')).toHaveAccessibleDescription('Not enough credits');

  // Keyboard only: the list opens on an available mode; nothing is switched by it.
  await page.keyboard.press('Enter');
  await expect(modes.option('Auto')).toBeFocused();
  await expect(modes.option('Auto')).toHaveAttribute('aria-checked', 'false');
  await expect(modes.option('Smart')).toBeDisabled();
  await expect(modes.option('Smart')).toHaveAttribute('aria-checked', 'true');
  await expect(modes.option('Smart')).toHaveAccessibleDescription('Not enough credits');
  // Only an arrow changes the choice, and it passes over the locked mode; the list stays open.
  await page.keyboard.press('ArrowLeft');
  await expect(modes.option('Fast')).toBeFocused();
  await expect(modes.option('Fast')).toHaveAttribute('aria-checked', 'true');
  await expect(modes.option('Smart')).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');
  await expect(modes.list).toHaveCount(0);
  await expect(modes.chip('Fast')).toBeFocused();
});

test('modes with the same visible name stay distinct and a renamed choice needs a fresh activation', async ({ lab, page }) => {
  const view = await openCloud(lab, page);
  await openConversation(view, PORTO);
  const modes = modePicker(page);
  const fast = modes.list.locator('[data-mode="fast"]');
  const smart = modes.list.locator('[data-mode="smart"]');
  await modes.chip('Default mode').click();
  await fast.click();
  await modes.chip('Fast').click();
  await smart.dispatchEvent('pointerdown');
  await page.evaluate(async (path) => {
    type Mode = { id: string; name: string };
    type Status = { revision: number; entitlements: { modes: Mode[] } | null };
    type Account = { status?: Status; apply(event: { type: 'status'; status: Status }): void };
    const { nanoAccount } = (await import(/* @vite-ignore */ path)) as { nanoAccount: Account };
    const status = nanoAccount.status;
    if (!status?.entitlements) throw new Error('No signed-in account status.');
    const modes = status.entitlements.modes.map(entry =>
      entry.id === 'smart' || entry.id === 'fast' ? { ...entry, name: 'Synthetic mode' } : entry);
    nanoAccount.apply({ type: 'status', status: { ...status, revision: status.revision + 1, entitlements: { ...status.entitlements, modes } } });
  }, NANO_ACCOUNT);
  await expect(fast).toHaveAccessibleName('Synthetic mode · 1/2');
  await expect(smart).toHaveAccessibleName('Synthetic mode · 2/2');
  await smart.dispatchEvent('click');
  await expect(fast).toHaveAttribute('aria-checked', 'true');
  await smart.press('Space');
  // The chip carries the same number as the list.
  await modes.chip('Synthetic mode · 2/2').click();
  await expect(smart).toHaveAttribute('aria-checked', 'true');
  await expect(fast).toHaveAttribute('aria-checked', 'false');
});

test('a refused attachment keeps the draft and the file; another owner cannot use a picked file', async ({ lab, page }) => {
  const view = await openCloud(lab, page);
  await openConversation(view, MEALS);
  await rich(page, { kind: 'pick', files: [{ name: 'table.csv', size: 10 }] });
  await view.attach.click();
  await expect(view.tray.getByRole('progressbar', { name: 'Upload of table.csv' })).toHaveAttribute('aria-valuenow', '100');
  await view.composer.fill('Synthetic: refused file');
  await rich(page, { kind: 'refuse', command: 'send', code: 'attachment-format' });
  await view.composer.press('Enter');
  await expect(page.getByRole('alert').getByText('Nano Cloud does not accept this file type or content.')).toBeVisible();
  await expect(view.composer).toHaveValue('Synthetic: refused file');
  await expect(view.tray.getByText('table.csv')).toBeVisible();

  // Another owner (another workspace) starts with its own empty tray; the picked handle stays with its owner.
  await page.evaluate(async (path) => {
    const transport = (await import(/* @vite-ignore */ path)) as { hostInvoke(command: string, args?: Record<string, unknown>): Promise<unknown> };
    await transport.hostInvoke('nano_account_select_workspace_v1', { request: { workspaceId: 'ws_synthetic02' } });
  }, '/src/host-api/transport.ts');
  await expect(view.tray.getByText('table.csv')).toHaveCount(0, { timeout: 15_000 });
  expect(count(await richCalls(page), R.send), 'nothing more was sent').toBe(1);
});

test('a temporary conversation is never listed and is deleted when it is left', async ({ lab, page }) => {
  const view = await openCloud(lab, page);
  const toggle = page.getByRole('button', { name: 'Temporary chat' });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  // The copy promises no more than the device can keep: a sign-out before a pending deletion usually loses it.
  await expect(page.getByText(/It is not shown in the conversation list here\..*If you sign out before that, it may stay undeleted/)).toBeVisible();
  await view.composer.fill('Synthetic: a temporary question');
  await view.composer.press('Enter');
  // It opens as the temporary chat; the list never shows it.
  await expect(view.title('Temporary chat')).toBeVisible();
  await expect(view.messages.getByText('Synthetic: a temporary question')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop reply' })).toHaveCount(0, { timeout: 20_000 });
  await expect(view.conversations.getByRole('button', { name: /Synthetic: a temporary question/ })).toHaveCount(0);

  await view.newConversation.click();
  await expect(view.title('New conversation')).toBeVisible();
  await expect.poll(async () => count(await richCalls(page), R.delete)).toBe(1);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(view.conversations.getByRole('button', { name: /Synthetic: a temporary question/ })).toHaveCount(0);
  await expect(view.composer).toHaveValue('');
});

test('leaving a temporary chat before its first answer: it never opens or shows, its reply is stopped, and the new conversation is free again', async ({ lab, page }) => {
  const view = await openCloud(lab, page);
  const toggle = page.getByRole('button', { name: 'Temporary chat' });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  const question = 'Synthetic: a long temporary question';
  await cloudGate(page, 'hold', S.send);
  await view.composer.fill(question);
  await view.composer.press('Enter');
  await expect(page.getByText(question, { exact: true })).toBeVisible();
  // Left while the send still waits for its answer.
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByText(question, { exact: true }), 'its text is not shown in the ordinary new conversation').toHaveCount(0);
  await expect(view.composer).toHaveValue('');

  await cloudGate(page, 'release', S.send);
  // Its session is named now: queued and hidden, its running reply stopped, and nothing opens.
  await expect.poll(async () => count((await cloudProbe(page)).calls, 'nano_cloud_stop_v1')).toBe(1);
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes('temporary-chats')).length)).toBe(1);
  await expect(view.title('New conversation')).toBeVisible();
  await expect(view.conversations.getByRole('button', { name: new RegExp(escape(question)) })).toHaveCount(0);
  expect(count(await richCalls(page), R.delete), 'a busy session is not deleted').toBe(0);
  // The new conversation is free again for an ordinary question.
  await view.composer.fill('Synthetic: an ordinary question');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled({ timeout: 20_000 });
  await expect(view.conversations.getByRole('button', { name: new RegExp(escape(question)) })).toHaveCount(0);
});

test('a temporary chat\'s text is never stored: after a reload the composer is empty, and an ordinary draft is kept', async ({ lab, page }) => {
  const view = await openCloud(lab, page);
  await openConversation(view, PORTO);
  const ordinary = 'Synthetic: an ordinary draft';
  await view.composer.fill(ordinary);
  await expect.poll(() => storedText(page, ordinary)).toBe(true);
  await view.newConversation.click();
  await expect(view.title('New conversation')).toBeVisible();
  const toggle = page.getByRole('button', { name: 'Temporary chat' });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  const temporary = 'Synthetic: a temporary line, never kept';
  await view.composer.fill(temporary);
  // A reload right after typing writes every pending draft first (`pagehide`); the temporary one is not among them.
  await page.reload();
  await expect(lab.sidebar).toBeVisible();
  await expect(view.picker.trigger).toHaveAccessibleName('Work location: Nano Cloud');
  await expect(view.title('New conversation')).toBeVisible();
  await expect(view.composer).toHaveValue('');
  expect(await storedText(page, temporary), 'the temporary text was never written').toBe(false);
  await openConversation(view, PORTO);
  await expect(view.composer).toHaveValue(ordinary);
});

test('a sign-out before a pending deletion: the queue and a stored draft go with the account, and its next sign-in lists the conversation as an ordinary one', async ({ lab, page }) => {
  const view = await openCloud(lab, page);
  const question = 'Synthetic: a temporary question left undeleted';
  await page.getByRole('button', { name: 'Temporary chat' }).click();
  await view.composer.fill(question);
  await view.composer.press('Enter');
  await expect(view.title('Temporary chat')).toBeVisible();
  await expect(view.messages.getByText(question)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop reply' })).toHaveCount(0, { timeout: 20_000 });
  // Nano cannot delete it when it is left: its id waits in this device's queue, and the list keeps it hidden.
  await rich(page, { kind: 'refuse', command: 'delete', code: 'upstream-unavailable' });
  await view.newConversation.click();
  await expect(view.title('New conversation')).toBeVisible();
  await expect.poll(async () => count(await richCalls(page), R.delete)).toBe(1);
  const queued = () => page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes('temporary-chats')));
  await expect.poll(queued).toHaveLength(1);
  await expect(row(view, question)).toHaveCount(0);
  // A line typed in the new conversation: the composer's write for this place lands.
  const draft = 'Synthetic: a line typed just before the sign-out';
  const stored = () => page.evaluate((text) => Object.keys(localStorage).some((key) => (localStorage.getItem(key) ?? '').includes(text)), draft);
  await view.composer.fill(draft);
  await expect.poll(stored).toBe(true);

  // Explicit sign-out clears the verified owner's stored values after cancelling pending writes.
  const sections = await lab.openSettings();
  await sections.getByRole('button', { name: 'Nano account' }).press('Enter');
  await page.getByRole('button', { name: 'Sign out', exact: true }).press('Enter');
  await expect(view.picker.trigger).toHaveCount(0);
  await expect.poll(queued).toEqual([]);
  await expect.poll(stored).toBe(false);

  // The same account signs in again (the Lab's sign-in takes a second) and opens its cloud.
  await page.getByRole('button', { name: 'Sign in', exact: true }).press('Enter');
  await expect(view.picker.trigger).toBeVisible({ timeout: 15_000 });
  await view.picker.choose('Nano Cloud');
  await expect(view.conversations.getByRole('button', { name: PORTO })).toBeVisible();
  // Nothing was retried: the conversation is still on the server and is listed as an ordinary one.
  await expect(row(view, question)).toBeVisible();
  expect(count(await richCalls(page), R.delete), 'the pending deletion is not retried').toBe(1);
  expect(await queued()).toEqual([]);
  // The draft went with the account's values, and nothing of the ended sign-in was written back since.
  await expect(view.title('New conversation')).toBeVisible();
  await expect(view.composer).toHaveValue('');
  expect(await stored(), 'no draft of the signed-out account is stored again').toBe(false);
});

test('search trims the query as the host does: a trailing U+0085 is white space, so the answer is the one asked for', async ({ lab, page }) => {
  const view = await openCloud(lab, page);
  await view.search.fill('tacos\u0085');
  await view.search.press('Enter');
  const results = page.getByRole('region', { name: 'Search conversations' });
  await expect(results.getByRole('button', { name: new RegExp(escape(MEALS)) }).first()).toBeVisible();
  await expect(results.getByText('Search failed. Try again.')).toHaveCount(0);
  expect(count(await richCalls(page), R.search)).toBe(1);
  // A query of white space only is no query: nothing is sent.
  await view.search.fill('\u0085\u2028 ');
  await view.search.press('Enter');
  await expect(results.getByRole('button', { name: new RegExp(escape(MEALS)) })).toHaveCount(0);
  expect(count(await richCalls(page), R.search)).toBe(1);
});

test('search answers only the latest query: a late answer of an earlier one is dropped', async ({ lab, page }) => {
  const view = await openCloud(lab, page);
  await rich(page, { kind: 'hold', command: 'search' });
  await view.search.fill('Porto');
  await view.search.press('Enter');
  await expect(page.getByRole('status').getByText('Searching…')).toBeVisible();
  await view.search.fill('tacos');
  await view.search.press('Enter');
  const results = page.getByRole('region', { name: 'Search conversations' });
  const hits = results.getByRole('button', { name: new RegExp(escape(MEALS)) });
  await expect(hits.first()).toBeVisible();
  const shown = await hits.count();
  await rich(page, { kind: 'release', command: 'search' });
  // The earlier answer arrived after the newer one: it replaces nothing.
  await expect.poll(async () => count(await richCalls(page), R.search)).toBe(2);
  await expect(results.getByText(`${shown} found`)).toBeVisible();
  await expect(hits).toHaveCount(shown);
  await expect(results.getByRole('button', { name: new RegExp(escape(PORTO)) })).toHaveCount(0);
  expect(count(await richCalls(page), R.search)).toBe(2);
  // Keyboard: the first hit takes the focus with ArrowDown and opens with Enter.
  await view.search.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(view.title(MEALS)).toBeVisible();
});

test('a search the host refuses for a stale fence does not stay pending: the context is read again once, nothing is retried', async ({ lab, page }) => {
  const view = await openCloud(lab, page);
  const contextReads = async () => count((await cloudProbe(page)).calls, NANO_CLOUD_CONTEXT_COMMAND_V2);
  const before = await contextReads();
  await rich(page, { kind: 'refuse', command: 'search', code: 'stale-fence' });
  await view.search.fill('tacos');
  await view.search.press('Enter');
  await expect.poll(contextReads, { message: 'the context is read again' }).toBe(before + 1);
  const results = page.getByRole('region', { name: 'Search conversations' });
  await expect(results.getByText('Searching…')).toHaveCount(0);
  expect(count(await richCalls(page), R.search), 'nothing is retried').toBe(1);
  // The location comes back with its context: a new search is answered, and nothing else reads the context.
  await expect(view.conversations.getByRole('button', { name: PORTO })).toBeVisible();
  await view.search.fill('tacos');
  await view.search.press('Enter');
  await expect(results.getByRole('button', { name: new RegExp(escape(MEALS)) }).first()).toBeVisible();
  expect(count(await richCalls(page), R.search)).toBe(2);
  expect(await contextReads()).toBe(before + 1);
});

test('a branch opens as its own conversation and the source keeps its history', async ({ lab, page }) => {
  const view = await openCloud(lab, page);
  await openConversation(view, PORTO);
  const before = await messagesOf(page, 'cs-porto-01');
  const branch = view.messages.getByRole('button', { name: 'Branch into a new chat' }).first();
  await expect(branch).toBeVisible();
  await branch.click();
  await expect(view.title(/^Branch of /)).toBeVisible();
  expect(count(await richCalls(page), R.branch), 'one branch request').toBe(1);
  expect(await messagesOf(page, 'cs-porto-01'), 'the source is unchanged').toEqual(before);
  await openConversation(view, PORTO);
  await expect(view.messages.getByText(/Porto/).first()).toBeVisible();
});

test('a suggestion runs only after it is accepted explicitly', async ({ lab, page }) => {
  const view = await openCloud(lab, page);
  await openConversation(view, PORTO);
  const linked = page.getByRole('region', { name: 'Linked conversations' });
  await expect(linked.getByText('Quarterly numbers', { exact: true })).toBeVisible();
  expect(await richCalls(page), 'nothing is decided by itself').not.toContain(R.decideLinked);
  await linked.getByRole('button', { name: 'Start' }).click();
  await expect.poll(async () => count(await richCalls(page), R.decideLinked)).toBe(1);
  await expect(linked.getByRole('button', { name: 'Start' })).toHaveCount(0);
  expect(await richRequests(page)).toContain('POST sub-sessions/{id}/accept');
});

test('keyboard only: attach, type and send with Enter', async ({ lab, page }) => {
  const view = await openCloud(lab, page);
  await openConversation(view, MEALS);
  await rich(page, { kind: 'pick', files: [{ name: 'notes.txt', size: 8 }] });
  await view.attach.focus();
  await page.keyboard.press('Enter');
  await expect(view.tray.getByText('notes.txt')).toBeVisible();
  await view.composer.focus();
  await page.keyboard.type('Synthetic: sent from the keyboard');
  await page.keyboard.press('Enter');
  await expect(view.messages.getByText('Synthetic: sent from the keyboard')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop reply' })).toHaveCount(0, { timeout: 20_000 });
  expect(count(await richCalls(page), R.send)).toBe(1);
});

test('safe mode, signed out and a place without the family make no rich request', async ({ lab, page }) => {
  await lab.open('safe', '&nano=signed-in');
  await expect(lab.sidebar).toBeVisible();
  expect(await richCalls(page), 'safe mode').toEqual([]);
  expect(await richRequests(page)).toEqual([]);

  await lab.open('demo');
  await expect(lab.sidebar).toBeVisible();
  expect(await richCalls(page), 'signed out').toEqual([]);

  const view = await openCloud(lab, page, '&cloudRich=off');
  await openConversation(view, MEALS);
  await expect(view.attach).toHaveCount(0);
  await expect(view.search).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Temporary chat' })).toHaveCount(0);
  const calls = await richCalls(page);
  expect(calls.filter((call) => RICH.includes(call)), 'a v1 place').toEqual([]);
  expect(await richRequests(page)).toEqual([]);
});
