import { expect, test, type Lab } from './fixtures';

async function workPanel(lab: Lab, fixture: string) {
  await lab.open('demo', '&nano=signed-in&nanoBusiness=' + fixture);
  const sections = await lab.openSettings();
  await sections.getByRole('button', { name: 'Company', exact: true }).press('Enter');
  const panel = lab.page.getByRole('region', { name: 'One work request' });
  await panel.getByRole('button', { name: 'Open', exact: true }).click();
  return panel;
}

async function signOutAndReturnToCompany({ page }: Lab) {
  const sections = page.getByRole('navigation', { name: 'Settings sections' });
  await sections.getByRole('button', { name: 'Nano account', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Sign out', exact: true }).press('Enter');
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await sections.getByRole('button', { name: 'Company', exact: true }).press('Enter');
}

test('the employee sees payer, both recipients and balance, then confirms the final text once', async ({ lab, page }) => {
  const panel = await workPanel(lab, 'ready');
  await expect(panel).toContainText('Paid by UI Lab · Work');
  await expect(panel).toContainText('My balance · 4 of 4 credits');
  await expect(panel).toContainText('Gateway · Lab Gateway · A');
  await expect(panel).toContainText('Model provider · Lab Model · B');
  const field = panel.getByRole('textbox', { name: 'Work text' });
  const approval = panel.getByRole('checkbox');
  const send = panel.getByRole('button', { name: 'Send work text' });
  await expect(approval).toBeDisabled();
  await field.fill('Synthetic work draft');
  await expect(send).toBeDisabled();
  await approval.check();
  await field.fill('Synthetic work draft with edits');
  await expect(approval).not.toBeChecked();
  await expect(send).toBeDisabled();
  await approval.check();
  await send.click();
  await expect(panel).toContainText('✓ UI Lab · Work result');
  await expect(panel).toContainText('My balance · 3 of 4 credits');
  await expect(send).toHaveCount(0);
  expect(await page.evaluate(() => /Synthetic work draft|Work result/.test(JSON.stringify([localStorage, sessionStorage])))).toBe(false);
  await panel.getByRole('button', { name: 'Start a new request' }).click();
  await expect(field).toHaveValue('');
  await expect(approval).not.toBeChecked();
  await signOutAndReturnToCompany(lab);
  await expect(panel).toHaveCount(0);
});

test('a full work budget has no send action', async ({ lab }) => {
  const panel = await workPanel(lab, 'ready&workText=limit');
  await expect(panel).toContainText('My balance · 0 of 4 credits');
  await expect(panel).toContainText('A spending limit has been reached');
  await expect(panel.getByRole('textbox')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Send work text' })).toHaveCount(0);
});

test('lost answers keep one reserve and refreshing terms never resends', async ({ lab }) => {
  const panel = await workPanel(lab, 'uncertain');
  await panel.getByRole('textbox').fill('Synthetic timeout');
  await panel.getByRole('checkbox').check();
  await panel.getByRole('button', { name: 'Send work text' }).click();
  await expect(panel.getByRole('alert')).toContainText('It will not be sent again automatically.');
  await panel.getByRole('button', { name: 'Refresh terms' }).click();
  await expect(panel).toContainText('My balance · 3 of 4 credits');
  await expect(panel).toContainText('Reserved 1');
  await expect(panel.getByRole('button', { name: 'Send work text' })).toHaveCount(0);
  await lab.chat('Plan a weekend in Lisbon').click();
  await expect(panel).toHaveCount(0);
  const sections = await lab.openSettings();
  await sections.getByRole('button', { name: 'Company', exact: true }).press('Enter');
  await expect(panel.getByRole('alert')).toContainText('It will not be sent again automatically.');
  await panel.getByRole('button', { name: 'Start a new request' }).click();
  await expect(panel.getByRole('textbox')).toHaveValue('');
  await expect(panel).toContainText('Reserved 1');
});

test('a processor change before submission keeps the draft but resets approval without a reserve', async ({ lab }) => {
  const panel = await workPanel(lab, 'ready&workText=changed');
  const send = panel.getByRole('button', { name: 'Send work text' });
  await panel.getByRole('textbox').fill('Before change');
  await panel.getByRole('button', { name: 'Compare revisions' }).click();
  const review = panel.getByRole('group', { name: 'Compare revisions' });
  await review.getByRole('textbox', { name: 'Revision' }).fill('Synthetic draft');
  await review.getByRole('button', { name: 'Show changes' }).click();
  await review.getByRole('button', { name: 'Accept change' }).click();
  await review.getByRole('checkbox').check();
  await review.getByRole('button', { name: 'Use as draft' }).click();
  await panel.getByRole('button', { name: 'Close comparison' }).click();
  await panel.getByRole('checkbox').check();
  await send.click();
  await expect(panel).toContainText('Your text was not sent.');
  await expect(panel).toContainText('Model provider · Lab Model · C');
  await expect(panel).toContainText('My balance · 4 of 4 credits');
  await expect(panel).toContainText('Reserved 0');
  await expect(panel.getByRole('textbox', { name: 'Work text' })).toHaveValue('Synthetic draft');
  await expect(panel.getByRole('button', { name: 'Restore original' })).toBeVisible();
  await panel.locator('summary').filter({ hasText: 'Original before edits' }).click();
  await expect(panel.getByRole('textbox', { name: 'Original before edits' })).toHaveValue('Before change');
  await expect(panel.getByRole('checkbox')).not.toBeChecked();
  await expect(send).toBeDisabled();
  await panel.getByRole('checkbox').check();
  await send.click();
  await expect(panel).toContainText('✓ UI Lab · Work result');
  await expect(panel).toContainText('My balance · 3 of 4 credits');
});

test('returning to settings discloses a late paid reply without leaking its contents', async ({ lab, page }) => {
  const panel = await workPanel(lab, 'ready&workText=deferred');
  await panel.getByRole('textbox').fill('Synthetic deferred');
  await panel.getByRole('checkbox').check();
  await panel.getByRole('button', { name: 'Send work text' }).click();
  await lab.chat('Plan a weekend in Lisbon').click();
  await expect(panel).toHaveCount(0);
  const sections = await lab.openSettings();
  await sections.getByRole('button', { name: 'Company', exact: true }).press('Enter');
  // The request panel waits for the outstanding reply. Check the signed-in
  // workspace before resolving the simulated request.
  await expect(page.getByRole('combobox', { name: 'Organization or workspace' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Send work text' })).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('lab-work-text-release')));
  await expect(panel.getByRole('alert')).toContainText('The answer was not saved.');
  await expect(panel).toContainText('My balance · 3 of 4 credits');
  await expect(panel).not.toContainText('Work result');
  await expect(panel.getByRole('textbox')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Start a new request' }).click();
  await expect(panel.getByRole('textbox')).toHaveValue('');
});

test('an instruction is previewed, inserted and removed without replacing the draft or consent', async ({ lab }) => {
  const panel = await workPanel(lab, 'ready');
  const field = panel.getByRole('textbox', { name: 'Work text' });
  const approval = panel.getByRole('checkbox');
  const send = panel.getByRole('button', { name: 'Send work text' });
  const draft = '  Original draft · 10–12\nKeep the last line.\n';
  await field.fill(draft);
  await approval.check();
  await panel.getByRole('button', { name: 'Document tasks' }).press('Enter');
  await expect(approval).not.toBeChecked();
  await expect(approval).toBeDisabled();
  await panel.getByRole('combobox', { name: 'Document task' }).selectOption({ label: 'Meeting minutes' });
  const hint = panel.getByRole('status').filter({ hasText: 'timestamps' });
  await expect(hint).toBeVisible();
  const instruction = await hint.textContent();
  await expect(field).toHaveValue(draft);
  await panel.getByRole('button', { name: 'Insert before my text' }).click();
  await expect(field).toHaveValue(instruction + '\n\n' + draft);
  await expect(send).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'Remove inserted task' })).toBeVisible();
  await expect(panel.getByRole('button', { name: /^(Document tasks|Hide tasks)$/ })).toHaveCount(0);
  await approval.check();
  await panel.getByRole('button', { name: 'Remove inserted task' }).click();
  await expect(field).toHaveValue(draft);
  await expect(approval).not.toBeChecked();
  await expect(send).toBeDisabled();
  await expect(panel).toContainText('My balance · 4 of 4 credits');
});

test('only chosen decision and deadline cues enter the draft, and sending needs a fresh click', async ({ lab }) => {
  const panel = await workPanel(lab, 'ready');
  const field = panel.getByRole('textbox', { name: 'Work text' });
  const approval = panel.getByRole('checkbox', { name: /I agree to send/ });
  const send = panel.getByRole('button', { name: 'Send work text' });
  const recorded = () => lab.page.evaluate(() =>
    /FixtureVoice|UnselectedFixture|FixtureDecision|ConfirmedFixture/.test(JSON.stringify([localStorage, sessionStorage])));
  const draft = 'Existing request';
  await field.fill(draft);
  await approval.check();
  await panel.getByRole('button', { name: 'Check against subtitles' }).click();
  const review = panel.getByRole('group', { name: 'Check against subtitles' });
  await expect(approval).not.toBeChecked();
  await expect(approval).toBeDisabled();
  await expect(field).not.toBeEditable();
  await review.getByRole('textbox', { name: 'Subtitle text' }).fill([
    'WEBVTT', '', '00:00.100 --> 00:02.000', '<v FixtureVoice>Check the fixture invoice.',
    '', '00:04.100 --> 00:05.200', 'By Friday.', '', '00:10.000 --> 00:11.000', 'UnselectedFixture',
  ].join('\n'));
  await review.getByRole('button', { name: 'Show cues' }).click();
  await review.getByRole('combobox', { name: 'Cue for the decision or action' }).selectOption('0');
  await expect(review).toContainText('Voice label, unverified · FixtureVoice');
  const add = review.getByRole('button', { name: 'Add excerpt to draft' });
  const speaker = review.getByRole('textbox', { name: 'Speaker, if verified' });
  await expect(speaker).toHaveValue('');
  await review.getByRole('textbox', { name: 'Decision or action' }).fill('FixtureDecision');
  await speaker.fill('ConfirmedFixture');
  await expect(add).toBeDisabled();
  await review.getByRole('checkbox').check();
  await review.getByRole('textbox', { name: 'Deadline', exact: true }).fill('Friday');
  await expect(add).toBeDisabled();
  await review.getByRole('combobox', { name: 'Cue for the deadline' }).selectOption('1');
  const note = await review.getByRole('textbox', { name: 'Review the excerpt' }).inputValue();
  expect(note).toContain('[00:00.100 – 00:02.000]\n> Check the fixture invoice.');
  expect(note).toContain('[00:04.100 – 00:05.200]\n> By Friday.');
  expect(note).toContain('ConfirmedFixture');
  expect(note).not.toMatch(/UnselectedFixture|FixtureVoice/);
  await expect(field).toHaveValue(draft);
  expect(await recorded()).toBe(false);
  await add.click();
  await expect(field).toHaveValue(draft + '\n\n' + note);
  await expect(add).toBeDisabled();
  await expect(send).toBeDisabled();
  expect(await recorded()).toBe(false);
  await panel.getByRole('button', { name: 'Close subtitle review' }).click();
  await expect(approval).not.toBeChecked();
  await expect(send).toBeDisabled();
  await expect(panel).toContainText('My balance · 4 of 4 credits');
  await approval.check();
  await send.click();
  await expect(panel).toContainText('✓ UI Lab · Work result');
  await expect(panel).toContainText('My balance · 3 of 4 credits');
  expect(await recorded()).toBe(false);
});

test('bad intervals and ALM fail visibly, a new SRT cannot inherit a prior decision', async ({ lab }) => {
  const panel = await workPanel(lab, 'ready');
  const field = panel.getByRole('textbox', { name: 'Work text' });
  await field.fill('Original');
  await panel.getByRole('button', { name: 'Check against subtitles' }).click();
  const review = panel.getByRole('group', { name: 'Check against subtitles' });
  const source = review.getByRole('textbox', { name: 'Subtitle text' });
  const parse = review.getByRole('button', { name: 'Show cues' });
  const cue = review.getByRole('combobox', { name: 'Cue for the decision or action' });
  const decision = review.getByRole('textbox', { name: 'Decision or action' });
  const add = review.getByRole('button', { name: 'Add excerpt to draft' });
  const first = '1\n00:00:00,000 --> 00:00:03,000\nFirst text';
  for (const bad of [first.replace('03,000', '00,000'), first + ' \u061C10-12']) {
    await source.fill(bad);
    await parse.click();
    await expect(review.getByRole('alert')).toBeVisible();
    await expect(source).toHaveValue(bad);
    await expect(cue).toHaveCount(0);
  }
  await source.fill(first);
  await parse.click();
  await cue.selectOption('0');
  await decision.fill('Review');
  await review.getByRole('textbox', { name: 'Deadline', exact: true }).fill('\u061C10-12');
  await review.getByRole('combobox', { name: 'Cue for the deadline' }).selectOption('0');
  await expect(review.getByRole('alert')).toContainText('hidden control');
  await expect(add).toBeDisabled();
  await expect(review.getByRole('textbox', { name: 'Review the excerpt' })).toHaveCount(0);
  await review.getByRole('textbox', { name: 'Deadline', exact: true }).fill('10-12');
  await review.getByRole('combobox', { name: 'Cue for the deadline' }).selectOption('0');
  await expect(add).toBeEnabled();
  await source.fill(first.replace('First text', 'Second text'));
  await parse.click();
  await cue.selectOption('0');
  await expect(decision).toHaveValue('');
  await expect(review.getByRole('textbox', { name: 'Deadline', exact: true })).toHaveValue('');
  await expect(add).toBeDisabled();
  await expect(field).toHaveValue('Original');
  await expect(panel).toContainText('My balance · 4 of 4 credits');
});

test('review an edit and a move locally, invalidate consent and restore the exact original', async ({ lab, page }) => {
  const panel = await workPanel(lab, 'ready');
  const draft = panel.getByRole('textbox', { name: 'Work text', exact: true });
  const approval = panel.getByRole('checkbox', { name: /I agree to send/ });
  const source = '1. AppendixOne\n2. Fee 4 ₽\n3. AppendixThree';
  const revision = '3. AppendixThree\n1. AppendixOne\n2. Fee 5 ₽';
  await draft.fill(source);
  await approval.check();
  await panel.getByRole('button', { name: 'Compare revisions' }).press('Enter');
  const review = panel.getByRole('group', { name: 'Compare revisions' });
  await expect(review.getByRole('textbox', { name: 'Original' })).toHaveValue(source);
  await expect(approval).not.toBeChecked();
  await expect(approval).toBeDisabled();
  await expect(draft).toHaveAttribute('readonly', '');
  const candidate = review.getByRole('textbox', { name: 'Revision' });
  await candidate.fill(revision + '\u061c');
  await expect(review.getByRole('alert')).toContainText('hidden control');
  await candidate.fill(revision);
  await review.getByRole('button', { name: 'Show changes' }).press('Enter');
  await expect(review).toContainText('Before · line 3');
  await review.getByRole('button', { name: 'Accept change' }).press('Enter');
  await expect(review.getByRole('button', { name: 'Use as draft' })).toHaveCount(0);
  await review.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(review).toContainText('Numbers and dates');
  await review.getByRole('button', { name: 'Keep original' }).click();
  const final = '3. AppendixThree\n1. AppendixOne\n2. Fee 4 ₽';
  await expect(review.getByRole('textbox', { name: 'Final text' })).toHaveValue(final);
  const checked = review.getByRole('checkbox');
  await checked.check();
  await review.getByRole('button', { name: 'Accept change' }).click();
  await expect(checked).not.toBeChecked();
  await expect(review.getByRole('button', { name: 'Use as draft' })).toBeDisabled();
  await review.getByRole('button', { name: 'Keep original' }).click();
  await checked.check();
  await review.getByRole('button', { name: 'Use as draft' }).press('Enter');
  await expect(draft).toHaveValue(final);
  await expect(review).toContainText('Draft updated');
  await panel.getByRole('button', { name: 'Close comparison' }).click();
  await expect(approval).not.toBeChecked();
  await expect(panel.getByRole('button', { name: 'Send work text' })).toBeDisabled();
  await panel.getByRole('button', { name: 'Restore original' }).click();
  await expect(draft).toHaveValue(source);
  await expect(panel).toContainText('My balance · 4 of 4 credits');
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]).includes('AppendixOne'))).toBe(false);
});

test('open a reply with its original, never send a second request, discard it on leaving', async ({ lab }) => {
  const panel = await workPanel(lab, 'ready');
  const original = 'SyntheticSource';
  await panel.getByRole('textbox', { name: 'Work text' }).fill(original);
  await panel.getByRole('button', { name: 'Document tasks' }).click();
  await panel.getByRole('combobox', { name: 'Document task' }).selectOption({ index: 1 });
  await panel.getByRole('button', { name: 'Insert before my text' }).click();
  await panel.getByRole('checkbox').check();
  await panel.getByRole('button', { name: 'Send work text' }).click();
  await panel.getByRole('button', { name: 'Compare with original' }).click();
  const review = panel.getByRole('group', { name: 'Compare revisions' });
  await expect(review.getByRole('textbox', { name: 'Original' })).toHaveValue(original);
  const result = '✓ UI Lab · Work result';
  await expect(review.getByRole('textbox', { name: 'Revision' })).toHaveValue(result);
  await review.getByRole('button', { name: 'Show changes' }).click();
  await review.getByRole('button', { name: 'Accept change' }).click();
  await review.getByRole('checkbox').check();
  await review.getByRole('button', { name: 'Use as draft' }).click();
  await expect(panel.getByRole('textbox', { name: 'Work text' })).toHaveValue(result);
  await panel.getByRole('button', { name: 'Close comparison' }).click();
  await expect(panel.getByRole('checkbox')).not.toBeChecked();
  await expect(panel.getByRole('button', { name: 'Send work text' })).toBeDisabled();
  await expect(panel).toContainText('My balance · 3 of 4 credits');
  await panel.getByRole('button', { name: 'Compare revisions' }).click();
  await lab.chat('Plan a weekend in Lisbon').click();
  await expect(panel).toHaveCount(0);
  const sections = await lab.openSettings();
  await sections.getByRole('button', { name: 'Company', exact: true }).press('Enter');
  await panel.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(panel.getByRole('textbox', { name: 'Work text' })).toHaveValue('');
  await expect(review).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Restore original' })).toHaveCount(0);
});

test('compare pasted documents without a draft, keep the original readable after a manual edit', async ({ lab, page }) => {
  const panel = await workPanel(lab, 'ready');
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  const source = 'OriginalOnlyMarker 123';
  const result = 'NewTextOnlyMarker 456';
  await button('Compare revisions').click();
  const review = panel.getByRole('group', { name: 'Compare revisions' });
  await expect(button('Refresh terms')).toBeDisabled();
  await expect(button('Collapse')).toBeDisabled();
  await review.getByRole('textbox', { name: 'Original' }).fill(source);
  await review.getByRole('textbox', { name: 'Revision' }).fill(result);
  await button('Show changes').click();
  await button('Accept change').click();
  await review.getByRole('checkbox').check();
  await button('Use as draft').click();
  await button('Close comparison').click();
  const field = panel.getByRole('textbox', { name: 'Work text' });
  await expect(field).toHaveValue(result);
  await expect(button('Restore original')).toBeVisible();
  await field.fill('Revised manually');
  await expect(button('Restore original')).toHaveCount(0);
  await panel.locator('summary').filter({ hasText: 'Original before edits' }).click();
  await expect(panel.getByRole('textbox', { name: 'Original before edits' })).toHaveValue(source);
  await expect(field).toHaveValue('Revised manually');
  await expect(button('Send work text')).toBeDisabled();
  expect(await page.evaluate(() => /OriginalOnlyMarker|NewTextOnlyMarker/.test(JSON.stringify([localStorage, sessionStorage])))).toBe(false);
  await signOutAndReturnToCompany(lab);
  await expect(panel).toHaveCount(0);
});

test('the final paid answer remains reviewable locally when the budget is exhausted', async ({ lab }) => {
  const panel = await workPanel(lab, 'ready');
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  const draft = panel.getByRole('textbox', { name: 'Work text' });
  // This fixture supplies four work credits, one per successful request.
  for (let i = 1; i <= 4; i++) {
    await draft.fill('Source ' + i);
    await panel.getByRole('checkbox').check();
    await button('Send work text').click();
    await expect(panel).toContainText('✓ UI Lab · Work result');
    if (i < 4) await button('Start a new request').click();
  }
  await expect(panel).toContainText('A spending limit has been reached');
  await button('Compare with original').click();
  const review = panel.getByRole('group', { name: 'Compare revisions' });
  await expect(review.getByRole('textbox', { name: 'Original' })).toHaveValue('Source 4');
  await button('Show changes').click();
  await button('Accept change').click();
  await review.getByRole('checkbox').check();
  await button('Use as draft').click();
  await button('Close comparison').click();
  await expect(draft).toHaveValue('✓ UI Lab · Work result');
  await expect(draft).not.toBeEditable();
  await expect(button('Send work text')).toHaveCount(0);
  await button('Restore original').click();
  await expect(draft).toHaveValue('Source 4');
  await expect(panel).toContainText('My balance · 0 of 4 credits');
  await expect(panel.getByRole('checkbox')).toHaveCount(0);
});
