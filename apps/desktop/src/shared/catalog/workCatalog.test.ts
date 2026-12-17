// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { catalogFilter, catalogStep, mountWorkCatalog } from './workCatalog';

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
