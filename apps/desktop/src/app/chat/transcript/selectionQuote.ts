/** Selected answer text as a quote for a composer: which selection counts, what is quoted, where the buttons go. */
export const QUOTE_LIMIT = 2000;

/** Fields, controls and live widgets of an answer: a selection that starts or ends in one is not a quote. */
const INTERACTIVE = 'input:not(:disabled), textarea, select, button, figcaption, [contenteditable]:not([contenteditable="false"]), pre.hui-host:not(.hui-host--raw)';
/** A code block's caption is chrome, not a widget: it is not selectable, so a selection may run over it. */
const CAPTION = '.code-block > figcaption';
const ANSWER = 'article.assistant .message-markdown';

export interface AnswerSelection {
  blockId: string;
  /** As selected, never blank. */
  text: string;
}

const elementOf = (node: Node): Element | null => (node instanceof Element ? node : node.parentElement);

/** The selection as part of one agent answer under `root`, or undefined. */
export function answerSelection(selection: Selection | null, root: Element): AnswerSelection | undefined {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return undefined;
  const range = selection.getRangeAt(0);
  const start = elementOf(range.startContainer);
  const answer = start?.closest(ANSWER);
  if (!start || !answer || !root.contains(answer) || start.closest(INTERACTIVE)) return undefined;
  if (answer.contains(range.endContainer)) {
    if (elementOf(range.endContainer)?.closest(INTERACTIVE)) return undefined;
  } else {
    // A triple click ends at the start of whatever follows the answer.
    const tail = answer.ownerDocument.createRange();
    tail.setStart(answer, answer.childNodes.length);
    tail.setEnd(range.endContainer, range.endOffset);
    if (tail.toString().trim() !== '') return undefined;
  }
  for (const element of answer.querySelectorAll(INTERACTIVE)) {
    if (!element.closest(CAPTION) && range.intersectsNode(element)) return undefined;
  }
  const blockId = answer.closest<HTMLElement>('[data-timeline-block]')?.dataset.timelineBlock;
  const text = selection.toString();
  return blockId && text.trim() ? { blockId, text } : undefined;
}

/** A markdown quote followed by the blank line the question goes after. */
export function quoteDraft(text: string): string {
  // Only blank lines at the ends go: the indentation of the first line is part of the quote.
  const characters = [...text.replace(/^(?:[^\S\n]*\n)+/u, '').trimEnd()];
  const kept = characters.length > QUOTE_LIMIT ? `${characters.slice(0, QUOTE_LIMIT - 1).join('').trimEnd()}…` : characters.join('');
  return `${kept.split(/\r?\n/u).map((line) => `> ${line}`).join('\n')}\n\n`;
}

interface Box { top: number; bottom: number; left: number; width: number }
interface Size { width: number; height: number }

/** The part of `box` seen through the viewport and every clipping ancestor of `from`, or undefined when none of it is. */
export function visiblePart(box: Box, from: Element): Box | undefined {
  let top = 0;
  let bottom = window.innerHeight;
  for (let node: Element | null = from; node && node !== document.body; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === '' || overflow === 'visible') continue;
    const rect = node.getBoundingClientRect();
    top = Math.max(top, rect.top);
    bottom = Math.min(bottom, rect.bottom);
  }
  if (box.bottom <= top || box.top >= bottom) return undefined;
  return { top: Math.max(box.top, top), bottom: Math.min(box.bottom, bottom), left: box.left, width: box.width };
}

/** Above the selection, or below it (first where a touch callout takes the top), inside the viewport. */
export function placeActions(selection: Box, size: Size, viewport: Size, preferBelow: boolean): { top: number; left: number } {
  const gap = 8;
  const above = selection.top - gap - size.height;
  const below = selection.bottom + gap;
  const fitsAbove = above >= gap;
  const fitsBelow = below + size.height <= viewport.height - gap;
  const top = fitsBelow && (preferBelow || !fitsAbove) ? below : fitsAbove ? above : viewport.height - gap - size.height;
  const centre = selection.left + selection.width / 2 - size.width / 2;
  return { top, left: Math.max(gap, Math.min(centre, viewport.width - size.width - gap)) };
}
