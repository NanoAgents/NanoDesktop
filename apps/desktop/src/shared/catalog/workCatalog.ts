import { WORK_CATALOG_KINDS, type WorkCatalogHandleV1, type WorkCatalogOptionsV1 } from '../../../../../contracts/work-catalog-v1';
import './workCatalog.css';
import { bindWorkChoices } from './workChoice';

const normalize = (value: string): string => value.normalize('NFKC').toLowerCase().replace(/ё/g, 'е');

/** Literal terms can be spread across displayed title, status and assignee. */
export function catalogFilter(query: string): (display: string) => boolean {
  const terms = normalize(query).split(/\s+/u).filter(Boolean);
  if (!terms.length) return () => true;
  return (display) => {
    const source = normalize(display);
    return terms.every((term) => source.includes(term));
  };
}

/** Shared traversal after the host filters locked, missing and disabled choices. */
export function catalogStep<T>(choices: readonly T[], from: number, direction: 1 | -1): T | undefined {
  if (!choices.length) return;
  if (from < 0) return direction === 1 ? choices[0] : choices[choices.length - 1];
  return choices[(from + direction + choices.length) % choices.length];
}

const SCOPE = '[data-nano-catalog="scope"]';
const ROW = '[data-catalog-row]';
const FILTERED = 'data-catalog-filtered';
const picked = new WeakSet<Element>();

/**
 * One control in a host-owned scope. A row supplies the visible text to match.
 * Only an explicitly marked choice may receive focus from the keyboard. The
 * user activates it via the native button, preserving the host's own checks.
 */
export function mountWorkCatalog(target: HTMLElement, options: WorkCatalogOptionsV1): WorkCatalogHandleV1 {
  const scope = target.parentElement?.closest<HTMLElement>(SCOPE);
  if (!scope || picked.has(scope) || target.childNodes.length || options.contractVersion !== 1
    || !WORK_CATALOG_KINDS.includes(options.kind) || typeof options.search !== 'string' || typeof options.empty !== 'string') {
    throw new Error('Invalid work catalog host.');
  }
  const controls = target.ownerDocument.createElement('div');
  controls.dataset.nanoCatalog = 'filter';
  const input = target.ownerDocument.createElement('input');
  input.type = 'search';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.placeholder = options.search;
  input.setAttribute('aria-label', options.search);
  const count = target.ownerDocument.createElement('span');
  count.setAttribute('role', 'status');
  const marked = new Set<HTMLElement>();
  const local = (selector: string) => Array.from(scope.querySelectorAll<HTMLElement>(selector)).filter((node) => node.closest(SCOPE) === scope);
  let disposed = false;

  function mark(element: HTMLElement, hide: boolean): void {
    if (hide) {
      element.setAttribute(FILTERED, '');
      marked.add(element);
    } else if (marked.delete(element)) element.removeAttribute(FILTERED);
  }

  function refresh(): void {
    if (disposed) return;
    for (const element of marked) {
      if (element.closest(SCOPE) !== scope || !element.matches(ROW + ',[data-catalog-group]')) mark(element, false);
    }
    const rows = local(ROW);
    const search = input.value.trim();
    const matches = catalogFilter(search);
    let found = 0;
    for (const row of rows) {
      const visible = row.dataset.catalogPinned === 'true' || row.contains(target.ownerDocument.activeElement)
        || matches(row.dataset.catalogRow ?? '');
      mark(row, !visible);
      if (visible) found += 1;
    }
    for (const group of local('[data-catalog-group]')) {
      mark(group, !!search && !rows.some((row) => !marked.has(row) && group.contains(row)));
    }
    const label = !search ? '' : found ? String(found) + ' / ' + String(rows.length) : options.empty;
    if (count.textContent !== label) count.textContent = label;
    target.hidden = options.kind === 'models' || (!search && rows.length < 2 && target.ownerDocument.activeElement !== input);
  }

  function keydown(event: KeyboardEvent): void {
    if (event.defaultPrevented) return;
    const composing = event.isComposing || event.keyCode === 229;
    const source = event.target;
    if (!(source instanceof HTMLElement) || source.closest(SCOPE) !== scope) return;
    // Keep Enter, including key repeat, in the filter. Only an arrow moves focus
    // to native buttons, and only an explicit activation chooses an item.
    if (source === input && event.key === 'Enter') {
      if (!composing) event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (composing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (source === input && event.key === 'Escape' && input.value) {
      event.preventDefault();
      event.stopPropagation();
      input.value = '';
      refresh();
      return;
    }
    if (source !== input && !source.matches('button[data-catalog-action]')) return;
    const vertical = event.key === 'ArrowDown' || event.key === 'ArrowUp';
    const horizontal = options.kind === 'models' && (event.key === 'ArrowLeft' || event.key === 'ArrowRight');
    if (!vertical && !horizontal) return;
    const choices = local('button[data-catalog-action]').filter((choice) =>
      !choice.matches(':disabled,[aria-disabled="true"]') && !choice.closest('[hidden],[inert],[data-catalog-filtered]'));
    const direction = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1;
    const next = catalogStep(choices, choices.indexOf(source), direction);
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    next.focus();
  }

  const observer = new MutationObserver((records) => {
    if (records.some((record) => !target.contains(record.target))) refresh();
  });
  function focusLeft(): void {
    // A changed status may stop matching after the user pauses a schedule.
    // Do not discard the focused action until the browser has moved focus.
    queueMicrotask(refresh);
  }
  controls.append(input, count);
  target.append(controls);
  const choices = options.kind === 'agents' || options.kind === 'models' ? bindWorkChoices(scope) : undefined;
  input.addEventListener('input', refresh);
  input.addEventListener('blur', refresh);
  scope.addEventListener('keydown', keydown);
  scope.addEventListener('focusout', focusLeft);
  observer.observe(scope, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-catalog-row', 'data-catalog-pinned', 'data-catalog-group'] });
  picked.add(scope);
  refresh();
  return {
    refresh,
    dispose() {
      if (disposed) return;
      disposed = true;
      observer.disconnect();
      choices?.destroy();
      scope.removeEventListener('keydown', keydown);
      scope.removeEventListener('focusout', focusLeft);
      input.removeEventListener('input', refresh);
      input.removeEventListener('blur', refresh);
      for (const element of marked) mark(element, false);
      controls.remove();
      target.hidden = false;
      picked.delete(scope);
    },
  };
}
