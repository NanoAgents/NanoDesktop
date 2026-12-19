import type { Page } from '@playwright/test';
import { test, expect } from './browserFixture';
import type {
  GraphCloudRunV1, GraphExecutionActionV1, GraphExecutionHandleV1, GraphExecutionStateV1,
} from '../../../contracts/graph-execution-v1';

declare global {
  interface Window {
    execution: GraphExecutionHandleV1;
    requests: GraphExecutionActionV1[];
    rejectAction?: () => void;
    resolveAction?: () => void;
    delay: boolean;
  }
}

const draft = '4257bdea-4a7e-4842-9b81-b589cdabef77';
const id = 'b21d26f9-16a9-4ae8-8061-bbdb47edd9ae';
const childId = '325eafdd-b607-48e4-8a72-4737d3e06abf';
const root: GraphCloudRunV1 = {
  contractVersion: 1, id, draftId: draft, draftRevision: 3, revision: 2, kernelProtocol: 2, status: 'running',
  paused: false, cancelRequested: false, createdAtUtc: '2026-12-17T12:00:00Z',
  tasks: [{ stepId: 'launch', revision: 1, name: 'Analysis', status: 'running', executor: 'pipeline', childRunId: childId }],
};
const child: GraphCloudRunV1 = {
  ...root, id: childId, parentRunId: id, parentStepId: 'launch',
  tasks: [{ stepId: 'summary', name: 'Summary', revision: 4, status: 'succeeded', resultAvailable: true }],
};
const initial: GraphExecutionStateV1 = {
  protocol: 1, draftId: draft, draftRevision: 5, busy: false, pending: false, disconnected: false,
  capabilities: {
    contractVersion: 1, kind: 'available', kernelProtocol: 2,
    features: { executors: ['agent', 'llm', 'pipeline'], coordinatorTools: ['roster', 'observe', 'spawn'], subpipelines: true },
  },
  root, descendants: [], results: [], preflight: null,
};

async function open(page: Page, language: 'ru' | 'en') {
  await page.goto('/tests/host.html');
  await page.waitForFunction(() => Boolean(window.nanoGraphFixture));
  await page.evaluate(async ({ state, language }) => {
    const entry = '../dist/nano-graph.js';
    const { mountGraphExecution } = await import(entry) as typeof import('../src');
    window.requests = [];
    window.execution = mountGraphExecution(document.querySelector<HTMLElement>('#second')!, {
      contractVersion: 1, language, state, appearance: 'dark',
      onAction(action) {
        window.requests.push(action);
        if (window.delay) return new Promise<void>((resolve, reject) => {
          window.resolveAction = resolve;
          window.rejectAction = () => reject(new Error('do not show this to the user'));
        });
      },
    });
  }, { state: initial, language });
}
const update = (page: Page, state: GraphExecutionStateV1 | null) => page.evaluate(value => window.execution.update(value), state);
const requests = (page: Page) => page.evaluate(() => window.requests);

test('cloud checks are explicit and do not grant execution on a dirty or legacy draft', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 690 });
  await open(page, 'ru');
  const panel = page.getByRole('region', { name: 'Выполнение в облаке' });
  const button = panel.getByRole('button', { name: 'Проверить в облаке' });
  await expect(panel).toContainText('сохранённой версии 5');
  await expect(panel).toContainText('Запуск версии 3');
  await panel.getByText('Доступно для новых запусков').click();
  await expect(panel.getByText(/Модель без инструментов/)).toBeVisible();
  await expect(panel.getByText(/Просмотр состава, Наблюдение, Запуск помощника/)).toBeVisible();
  expect(await requests(page)).toEqual([]);
  await button.press('Enter');
  expect(await requests(page)).toEqual([{ protocol: 1, type: 'preflight', draftId: draft, draftRevision: 5 }]);
  const refused: GraphExecutionStateV1 = { ...initial, preflight: {
    contractVersion: 1, kernelProtocol: 2, kind: 'refused', code: 'admission_refused',
    refusals: ['graph_route_restricted', 'graph_metered_route_required', 'subpipeline-cycle', 'subpipeline-depth']
      .map(code => ({ code, subject: { kind: 'step', id: 'Review' }, pipelineId: childId })),
  } };
  await update(page, refused);
  for (const text of ['Организация запрещает', 'Организация требует', 'циклическую связь', 'Глубина вложенности'])
    await expect(panel).toContainText(text);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await update(page, { ...refused, draftRevision: null });
  await expect(button).toBeDisabled();
  await expect(panel).not.toContainText('циклическую связь');
  await update(page, { ...initial, capabilities: { kind: 'available' }, root: { ...root, kernelProtocol: 1 } });
  await expect(button).toHaveCount(0);
  await expect(panel).toContainText('не поддерживает проверку');
  await expect(panel.getByRole('button')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.lang)).toBe('fr');
  expect(await requests(page)).toHaveLength(1);
});

test('nested readback is scoped, rendered once as plain text and cleared on disconnect and disposal', async ({ page }) => {
  await open(page, 'en');
  const panel = page.getByRole('region', { name: 'Cloud execution' });
  await panel.getByRole('button', { name: 'View nested run' }).press('Enter');
  expect((await requests(page))[0]).toEqual({
    protocol: 1, type: 'child', rootId: id, runId: id, stepId: 'launch', taskRevision: 1, childRunId: childId,
  });
  await update(page, { ...initial, descendants: [child] });
  const show = panel.getByRole('button', { name: 'View result' });
  await show.press('Enter');
  expect((await requests(page))[1]).toEqual({
    protocol: 1, type: 'result', rootId: id, runId: childId, stepId: 'summary', taskRevision: 4,
  });
  const text = '<img src=x onerror=alert(1)> report';
  const opened: GraphExecutionStateV1 = {
    ...initial, descendants: [child], results: [{
      contractVersion: 1, kind: 'available', runId: childId, stepId: 'summary', taskRevision: 4,
      text, outputs: [{ name: 'Totals', text }],
    }],
  };
  await update(page, opened);
  await expect(panel.locator('pre')).toHaveText([text]);
  await panel.getByText('Result source').click();
  await expect(panel.getByText(childId)).toBeVisible();
  await expect(panel.getByText(/Step · summary · Version 4/)).toBeVisible();
  await expect(panel.locator('img')).toHaveCount(0);
  await expect(show).toHaveCount(0);
  await update(page, { ...opened, disconnected: true });
  await expect(panel.locator('pre')).toHaveCount(0);
  await expect(show).toBeDisabled();
  await update(page, { ...opened, descendants: [] });
  await expect(panel).not.toContainText(text);
  await update(page, opened);
  await update(page, null);
  await expect(panel).toHaveCount(0);
  await page.evaluate(async state => {
    window.execution.setAppearance('system');
    await window.execution.dispose();
    window.execution.update(state);
    await window.execution.dispose();
  }, opened);
  await expect(page.locator('#second > *')).toHaveCount(0);
  expect(await requests(page)).toHaveLength(2);
});

test('stop confirmation survives an unchanged poll and never applies to the next revision', async ({ page }) => {
  await open(page, 'en');
  const panel = page.getByRole('region', { name: 'Cloud execution' });
  const stop = panel.getByRole('button', { name: 'Stop run' });
  const confirm = panel.getByRole('button', { name: 'Confirm stop' });
  await stop.click();
  await update(page, initial);
  await expect(confirm).toBeVisible();
  const next = { ...root, revision: 3 };
  await update(page, { ...initial, root: next });
  await expect(confirm).toHaveCount(0);
  expect(await requests(page)).toHaveLength(0);
  await stop.click();
  await update(page, { ...initial, root: next });
  await confirm.press('Enter');
  expect(await requests(page)).toEqual([{ protocol: 1, type: 'cancel', rootId: id, expectedRevision: 3 }]);
  await update(page, { ...initial, root: next, pending: true });
  await expect(stop).toBeDisabled();
  await update(page, { ...initial, root: { ...next, cancelRequested: true } });
  await expect(panel.getByRole('status')).toHaveText('Stop requested. Waiting for confirmation.');
  await expect(stop).toHaveCount(0);
  await update(page, { ...initial, root: { ...next, cancelRequested: true, status: 'cancelled' } });
  await expect(panel.getByText('Stopped', { exact: true })).toBeVisible();
  await expect(panel.getByText(/Stop requested/)).toHaveCount(0);
});

test('an uncertain host response is visible only in the initiating scope', async ({ page }) => {
  await open(page, 'en');
  await page.evaluate(() => { window.delay = true; });
  const panel = page.getByRole('region', { name: 'Cloud execution' });
  const check = panel.getByRole('button', { name: 'Check in cloud' });
  await check.click();
  await expect(check).toBeDisabled();
  await update(page, { ...initial, busy: true });
  await update(page, initial);
  await page.evaluate(() => window.rejectAction!());
  await expect(panel.getByRole('alert')).toContainText('did not confirm');
  await expect(page.locator('body')).not.toContainText('do not show');
  await check.click();
  await update(page, null);
  await update(page, initial);
  await page.evaluate(() => window.rejectAction!());
  await expect(check).toBeEnabled();
  await expect(panel.getByRole('alert')).toHaveCount(0);
});

for (const [type, label] of [
  ['preflight', 'Check in cloud'], ['child', 'View nested run'], ['result', 'View result'],
] as const) {
  test('a delayed ' + type + ' read leaves the confirmed root stop available', async ({ page }) => {
    await open(page, 'en');
    const state = type === 'result' ? { ...initial, descendants: [child] } : initial;
    expect(await update(page, state)).toBe(true);
    await page.evaluate(() => { window.delay = true; });
    const panel = page.getByRole('region', { name: 'Cloud execution' });
    const read = panel.getByRole('button', { name: label });
    const stop = panel.getByRole('button', { name: 'Stop run' });
    const confirm = panel.getByRole('button', { name: 'Confirm stop' });
    await read.press('Enter');
    const rejectRead = await page.evaluateHandle(() => window.rejectAction!);
    await expect(read).toBeDisabled();
    await expect(read).toHaveAttribute('aria-busy', 'true');
    await expect(panel).toHaveAttribute('aria-busy', 'false');
    await expect(stop).toBeEnabled();
    await update(page, { ...state, busy: true });
    await expect(stop).toBeDisabled();
    await update(page, state);
    await stop.press('Enter');
    await update(page, state);
    await confirm.press('Enter');
    await expect(stop).toBeDisabled();
    await rejectRead.evaluate(reject => reject());
    await expect(stop).toBeDisabled();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await update(page, { ...state, pending: true });
    await page.evaluate(() => window.resolveAction!());
    await expect(stop).toBeDisabled();
    expect(await requests(page)).toEqual([
      expect.objectContaining({ type }), { protocol: 1, type: 'cancel', rootId: id, expectedRevision: 2 },
    ]);
  });
}

test('the root usage summary is plain text, says when cost is unconfirmed and never shows a missing figure as zero', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 690 });
  await open(page, 'ru');
  const panel = page.getByRole('region', { name: 'Выполнение в облаке' });
  const buttons = await panel.getByRole('button').count();
  await expect(panel).not.toContainText('Попыток'); // An older server sends no summary.
  const usage = { kind: 'recorded', attempts: 3, unpriced: 2, confirmedCredits: null, inputTokens: 1200, outputTokens: null, withoutTokens: 1 } as const;
  await update(page, { ...initial, root: { ...root, usage } });
  await expect(panel).toContainText('Попыток: 3');
  await expect(panel).toContainText('токены: вход 1200, выход нет данных');
  await expect(panel).toContainText('без отчёта о токенах: 1');
  await expect(panel).toContainText('Стоимость не подтверждена.');
  await expect(panel).not.toContainText('кредиты');
  await expect(panel.getByRole('button')).toHaveCount(buttons);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await update(page, { ...initial, root: { ...root, usage: { kind: 'recorded', attempts: 2, unpriced: 0, confirmedCredits: 0, withoutTokens: 0 } } });
  await expect(panel).toContainText('подтверждено, кредиты: 0');
  await expect(panel).not.toContainText('Стоимость не подтверждена');
  // Fractional credits as sent, in the panel language, not rounded to whole credits.
  await update(page, { ...initial, root: { ...root, usage: { kind: 'recorded', attempts: 2, unpriced: 0, confirmedCredits: 0.125, withoutTokens: 0 } } });
  await expect(panel).toContainText('подтверждено, кредиты: 0,125');
  await update(page, { ...initial, root: { ...root, usage: { kind: 'unmetered' } } });
  await expect(panel).toContainText('Учёт попыток в этом пространстве не ведётся.');
  await update(page, { ...initial, root: { ...root, usage: { kind: 'partial' } } });
  await expect(panel).toContainText('итоги не показаны');
  await expect(panel).not.toContainText('Попыток:');
  // A recorded run without attempts: "none yet", never a zero cost.
  await update(page, { ...initial, root: { ...root, usage: { kind: 'recorded', attempts: 0, unpriced: 0, confirmedCredits: null, withoutTokens: 0 } } });
  await expect(panel.locator('[data-graph-usage]')).toHaveText('Попыток пока не было.');
  await expect(panel).not.toContainText('кредиты');
  // A sum next to an unpriced attempt is never sent by the server: the summary and its marker are hidden, so the
  // host keeps its own line; no figure, zero included, is shown.
  await update(page, { ...initial, root: { ...root, usage: { ...usage, confirmedCredits: 0 } } });
  await expect(panel).not.toContainText('Попыток');
  await expect(panel).not.toContainText('кредиты');
  await expect(panel.locator('[data-graph-usage]')).toHaveCount(0);
  // Invalid counts hide the summary and its marker, so the host shows its own; never the run or its stop.
  await update(page, { ...initial, root: { ...root, usage: { ...usage, attempts: -1 } } });
  await expect(panel).not.toContainText('Попыток');
  await expect(panel.locator('[data-graph-usage]')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Остановить запуск' })).toBeEnabled();
  // A protocol 1 root has no projected row: no summary or marker, the host keeps its own.
  await update(page, { ...initial, root: { ...root, kernelProtocol: 1, usage } });
  await expect(panel.locator('[data-graph-usage]')).toHaveCount(0);
  expect(await requests(page)).toEqual([]);
});

test('the summary of a stopped root stays visible after its stop is settled', async ({ page }) => {
  await open(page, 'en');
  const panel = page.getByRole('region', { name: 'Cloud execution' });
  const usage = { kind: 'recorded', attempts: 2, unpriced: 2, confirmedCredits: null, withoutTokens: 2 } as const;
  await update(page, { ...initial, root: { ...root, usage } });
  await panel.getByRole('button', { name: 'Stop run' }).click();
  await panel.getByRole('button', { name: 'Confirm stop' }).press('Enter');
  expect(await requests(page)).toEqual([{ protocol: 1, type: 'cancel', rootId: id, expectedRevision: 2 }]);
  // The host's receipt has no summary; its single follow-up read of the settled root brings it back.
  await update(page, { ...initial, root: { ...root, revision: 3, cancelRequested: true, status: 'cancelled' } });
  await expect(panel.locator('[data-graph-usage]')).toHaveCount(0);
  await update(page, { ...initial, root: { ...root, revision: 3, cancelRequested: true, status: 'cancelled', usage } });
  await expect(panel.getByText('Stopped', { exact: true })).toBeVisible();
  await expect(panel.locator('[data-graph-usage]')).toContainText('Attempts: 2');
  await expect(panel.getByRole('button', { name: 'Stop run' })).toHaveCount(0);
});

test('the usage summary has an English label set', async ({ page }) => {
  await open(page, 'en');
  const panel = page.getByRole('region', { name: 'Cloud execution' });
  await update(page, { ...initial, root: { ...root, usage: { kind: 'recorded', attempts: 1, unpriced: 1, confirmedCredits: null, withoutTokens: 1 } } });
  await expect(panel).toContainText('Attempts: 1');
  await expect(panel).toContainText('without a token report: 1');
  await expect(panel).toContainText('Cost not confirmed.');
  await expect(panel).not.toContainText('tokens: input');
});

test('the host can keep its stop control when a snapshot is rejected', async ({ page }) => {
  await open(page, 'en');
  const panel = page.getByRole('region', { name: 'Cloud execution' });
  expect(await update(page, initial)).toBe(true);
  await expect(panel).toBeVisible();
  expect(await update(page, { ...initial, root: { ...root, draftId: childId } })).toBe(false);
  await expect(panel).toHaveCount(0);
  expect(await update(page, null)).toBe(true);
  expect(await update(page, initial)).toBe(true);
  await expect(panel.getByRole('button', { name: 'Stop run' })).toBeEnabled();
  expect(await page.evaluate(() => {
    const target = document.querySelector('#second')!;
    const detached = target.firstElementChild!;
    detached.remove();
    const accepted = window.execution.update(null);
    target.append(detached);
    return accepted;
  })).toBe(false);
  await expect(panel).toHaveCount(0);
  expect(await update(page, initial)).toBe(true);
  expect(await page.evaluate(state => {
    const target = document.querySelector('#second')!;
    const read = Array.from(target.querySelectorAll('button')).find(button => button.textContent?.trim() === 'Check in cloud');
    if (!read || read.disabled) throw new Error('No active preflight button.');
    target.remove();
    read.click();
    const accepted = window.execution.update(state);
    document.body.append(target);
    return accepted;
  }, initial)).toBe(false);
  await expect(panel).toHaveCount(0);
  await page.evaluate(() => window.execution.dispose());
  expect(await update(page, initial)).toBe(false);
  expect(await requests(page)).toHaveLength(0);
});
