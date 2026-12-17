import type { WorkChoiceRowV1, WorkChoiceV1 } from '../../../../../contracts/work-choice-v1';

/** Only the caller's visible labels are numbered. Filtering never renumbers a list. */
export function workChoices<Key>(items: readonly WorkChoiceV1<Key>[]): readonly WorkChoiceRowV1<Key>[] {
  const names = items.map(item => item.name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase());
  const totals = new Map<string, number>();
  const keys = new Map<Key, number>();
  const positions = new Map<string, number>();
  for (const name of names) totals.set(name, (totals.get(name) ?? 0) + 1);
  for (const item of items) keys.set(item.id, (keys.get(item.id) ?? 0) + 1);
  return items.map(({ id, name, selected, available }, index) => {
    const group = names[index]!;
    const ordinal = (positions.get(group) ?? 0) + 1;
    positions.set(group, ordinal);
    const suffix = totals.get(group) === 1 ? '' : ' · ' + ordinal + '/' + totals.get(group);
    return { id, name, selected, available: available && keys.get(id) === 1, suffix };
  });
}

/** Never match by caption, silently choose another key or revive a disabled option. */
export function currentWorkChoice<Key>(
  presented: WorkChoiceRowV1<Key>, current: readonly WorkChoiceRowV1<Key>[],
): boolean {
  const matches = current.filter(item => item.id === presented.id);
  const row = matches[0];
  return matches.length === 1 && row !== undefined && presented.available && row.available
    && row.name === presented.name && row.suffix === presented.suffix && row.selected === presented.selected;
}

/**
 * Both hosts keep their own buttons and keyed lifetimes. A button is the private
 * key of a choice in this view. No account identifiers or extra data attributes
 * with hidden contents are needed. Only an empty suffix span is owned here.
 */
export function bindWorkChoices(scope: HTMLElement) {
  type Row = WorkChoiceRowV1<HTMLButtonElement>;
  const owner = '[data-nano-catalog="scope"]';
  const selector = 'button[data-catalog-action="choose"]';
  let shown: readonly Row[] = [];
  let pressed: { button: HTMLButtonElement; rows: readonly Row[] } | undefined;
  const read = () => workChoices(Array.from(scope.querySelectorAll<HTMLButtonElement>(selector)).flatMap(id => {
    if (id.closest(owner) !== scope) return [];
    const label = id.querySelector('[data-choice-label]');
    if (!label) return []; // A v1 host supplies its complete button.
    return [{
      id, name: label.textContent ?? '',
      available: !id.matches(':disabled,[aria-disabled="true"]') && !id.closest('[inert],[hidden],[data-catalog-filtered]'),
      selected: id.matches('[aria-current="true"],[aria-checked="true"]'),
    }];
  }));
  function render() {
    shown = read();
    for (const row of shown) {
      const slot = row.id.querySelector('[data-choice-suffix]');
      if (slot && slot.textContent !== row.suffix) slot.textContent = row.suffix;
    }
  }
  function start(event: Event) {
    if (event instanceof KeyboardEvent && (event.repeat || (event.key !== 'Enter' && event.key !== ' '))) return;
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(selector) : null;
    pressed = button?.closest(owner) === scope ? { button, rows: shown } : undefined;
  }
  function release(event: Event) {
    if (event.type === 'pointercancel' || !(event.target instanceof Node) || !pressed?.button.contains(event.target)) pressed = undefined;
  }
  function check(event: Event) {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(selector) : null;
    const before = pressed?.rows ?? shown;
    const mismatch = pressed && pressed.button !== button;
    pressed = undefined;
    if (!button || button.closest(owner) !== scope || !button.querySelector('[data-choice-label]')) return;
    const choice = before.find(item => item.id === button);
    const now = read();
    if (!mismatch && choice && currentWorkChoice(choice, now)
      && before.find(item => item.selected)?.id === now.find(item => item.selected)?.id) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  const observer = new MutationObserver(render);
  observer.observe(scope, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ['aria-current', 'aria-checked', 'disabled', 'aria-disabled', 'inert', 'hidden', 'data-catalog-filtered'],
  });
  scope.addEventListener('pointerdown', start, true);
  scope.ownerDocument.addEventListener('pointerup', release, true);
  scope.ownerDocument.addEventListener('pointercancel', release, true);
  scope.addEventListener('keydown', start, true);
  scope.addEventListener('click', check, true);
  render();
  return {
    destroy() {
      observer.disconnect();
      scope.removeEventListener('pointerdown', start, true);
      scope.ownerDocument.removeEventListener('pointerup', release, true);
      scope.ownerDocument.removeEventListener('pointercancel', release, true);
      scope.removeEventListener('keydown', start, true);
      scope.removeEventListener('click', check, true);
      for (const row of shown) row.id.querySelector('[data-choice-suffix]')?.replaceChildren();
    },
  };
}
