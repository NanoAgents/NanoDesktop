// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { catalogFilter, catalogStep, mountWorkCatalog } from './workCatalog';
import { currentWorkChoice, workChoices } from './workChoice';

function open(kind: 'models' | 'agents' | 'schedules' = 'agents') {
  document.body.innerHTML = '<section data-nano-catalog="scope"><div id="target"></div><div data-catalog-group><button data-catalog-row="Отчёт Продажи" data-catalog-action>A</button><button data-catalog-row="Сверка цен" data-catalog-action disabled>B</button><button data-catalog-row="Склад" data-catalog-action>C</button><button data-catalog-row="Запустить" class="run">D</button></div></section>';
  const target = document.getElementById('target')!;
  const kit = mountWorkCatalog(target, { contractVersion: 1, kind, search: 'Найти', empty: 'Нет совпадений' });
  const input = target.querySelector('input')!;
  const buttons = [...document.querySelectorAll('button')];
  function filter(value: string) {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  return { kit, target, input, buttons, filter };
}

function key(node: HTMLElement, key: string) {
  node.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

afterEach(() => document.body.replaceChildren());

describe('shared work catalog', () => {
  it('never returns hidden fields, selects by private key and rejects duplicate keys or lost access', () => {
    const entry = { id: 7, name: 'Аналитик', available: true, selected: false, instructions: 'private' };
    const other = { ...entry, id: 12 };
    const visible = workChoices([entry, other]);
    expect(visible[0]).toEqual({ id: 7, name: 'Аналитик', available: true, selected: false, suffix: ' · 1/2' });
    expect(currentWorkChoice(visible[1]!, visible)).toBe(true);
    expect(currentWorkChoice(visible[1]!, workChoices([other, entry]))).toBe(false);
    expect(currentWorkChoice(visible[1]!, workChoices([entry, { ...other, available: false }]))).toBe(false);
    expect(currentWorkChoice(visible[1]!, workChoices([entry, { ...other, selected: true }]))).toBe(false);
    expect(workChoices([entry, entry]).every(item => !item.available)).toBe(true);
  });

  it.each(['agents', 'models'] as const)('guards %s between press and activation, including a new owner with the same names', async kind => {
    const { kit, buttons, filter } = open(kind);
    const first = buttons[0]!;
    const second = buttons[2]!;
    for (const button of [first, second]) {
      button.dataset.catalogAction = 'choose';
      button.innerHTML = '<strong data-choice-label>Редактор</strong><span data-choice-suffix></span>';
    }
    await Promise.resolve();
    expect(first.textContent).toBe('Редактор · 1/2');
    expect(second.textContent).toBe('Редактор · 2/2');
    const choose = vi.fn();
    second.addEventListener('click', choose);
    second.click();
    expect(choose).toHaveBeenCalledOnce();
    key(second, ' ');
    first.setAttribute(kind === 'agents' ? 'aria-current' : 'aria-checked', 'true');
    await Promise.resolve();
    second.click();
    expect(choose).toHaveBeenCalledOnce();
    if (kind === 'agents') {
      filter(second.dataset.catalogRow!);
      await Promise.resolve();
      expect(second.textContent).toBe('Редактор · 2/2');
    }
    second.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    second.setAttribute('aria-disabled', 'true');
    second.click();
    expect(choose).toHaveBeenCalledOnce();
    second.removeAttribute('aria-disabled');
    await Promise.resolve();
    second.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    second.querySelector('[data-choice-label]')!.textContent = 'Другой';
    await Promise.resolve();
    key(second, 'Shift');
    second.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, repeat: true }));
    second.click();
    expect(choose).toHaveBeenCalledOnce();
    second.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    second.dispatchEvent(new Event('pointercancel', { bubbles: true }));
    second.querySelector('[data-choice-label]')!.textContent = 'Редактор';
    await Promise.resolve();
    second.click();
    expect(choose).toHaveBeenCalledTimes(2);
    second.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    const replacement = second.cloneNode(true) as HTMLButtonElement;
    replacement.addEventListener('click', choose);
    second.replaceWith(replacement);
    await Promise.resolve();
    replacement.click();
    expect(choose).toHaveBeenCalledTimes(2);
    key(replacement, 'Enter');
    replacement.click();
    expect(choose).toHaveBeenCalledTimes(3);
    kit.dispose();
    expect(replacement.textContent).toBe('Редактор');
  });

  it('matches separated words and folds Cyrillic, without regex input', () => {
    expect(catalogFilter('продажи ОТЧЕТ')('Отчёт отдела продажИ')).toBe(true);
    expect(catalogFilter('.*')('Отчёт')).toBe(false);
    expect(catalogFilter('   ')('')).toBe(true);
    expect(catalogStep([], -1, -1)).toBeUndefined();
    expect(catalogStep([1, 2], 1, 1)).toBe(1);
  });

  it('focuses only marked available choices and never runs an action for the host', () => {
    const { kit, input, buttons, filter } = open();
    const activated = vi.fn();
    for (const button of buttons) button.addEventListener('click', activated);
    filter('отчет');
    input.focus();
    key(input, 'Enter');
    expect(document.activeElement).toBe(input);
    const composing = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, cancelable: true, bubbles: true });
    const owner = vi.fn();
    document.body.addEventListener('keydown', owner, { once: true });
    expect(input.dispatchEvent(composing)).toBe(true);
    expect(owner).not.toHaveBeenCalled();
    document.body.removeEventListener('keydown', owner);
    key(input, 'ArrowDown');
    expect(document.activeElement).toBe(buttons[0]);
    filter('');
    key(buttons[0]!, 'ArrowDown');
    expect(document.activeElement).toBe(buttons[2]);
    key(buttons[2]!, 'ArrowDown');
    expect(document.activeElement).toBe(buttons[0]);
    filter('запустить');
    input.focus();
    key(input, 'Enter');
    expect(document.activeElement).toBe(input);
    expect(activated).not.toHaveBeenCalled();
    kit.dispose();
  });

  it('keeps pending rows visible, updates groups after a host render and restores the fallback', async () => {
    const { kit, input, target, buttons, filter } = open('schedules');
    filter('нет');
    expect(target.textContent).toContain('Нет совпадений');
    expect(document.querySelector('[data-catalog-group]')?.hasAttribute('data-catalog-filtered')).toBe(true);
    buttons[0]!.dataset.catalogPinned = 'true';
    await Promise.resolve();
    expect(buttons[0]!.hasAttribute('data-catalog-filtered')).toBe(false);
    expect(target.textContent).toContain('1 / 4');
    buttons[1]!.dataset.catalogRow = 'Нет данных';
    await Promise.resolve();
    expect(target.textContent).toContain('2 / 4');
    key(input, 'Escape');
    expect(input.value).toBe('');
    filter('запустить');
    kit.dispose();
    kit.dispose();
    expect(document.querySelector('[data-catalog-filtered]')).toBeNull();
    expect(target.children).toHaveLength(0);
  });

  it('leaves mode selection to the host, including locks and menu dismissal', () => {
    const { kit, target, buttons } = open('models');
    expect(target.hidden).toBe(true);
    key(buttons[0]!, 'ArrowRight');
    expect(document.activeElement).toBe(buttons[2]);
    kit.dispose();
  });

  it('clears a recycled row and preserves search focus while a list shrinks', async () => {
    const { kit, input, target, buttons, filter } = open();
    input.focus();
    filter('отчет');
    for (const row of buttons.slice(1)) delete row.dataset.catalogRow;
    await Promise.resolve();
    expect(buttons[1]!.hasAttribute('data-catalog-filtered')).toBe(false);
    filter('');
    expect(target.hidden).toBe(false);
    input.blur();
    expect(target.hidden).toBe(true);
    kit.dispose();
  });

  it('keeps a changed row while it holds focus', async () => {
    const { kit, input, buttons, filter } = open('schedules');
    filter('отчет');
    buttons[0]!.focus();
    buttons[0]!.dataset.catalogRow = 'Остановлено';
    await Promise.resolve();
    expect(buttons[0]!.hasAttribute('data-catalog-filtered')).toBe(false);
    input.focus();
    await Promise.resolve();
    expect(buttons[0]!.hasAttribute('data-catalog-filtered')).toBe(true);
    kit.dispose();
  });
});
