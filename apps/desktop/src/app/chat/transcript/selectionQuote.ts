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
    // A button or a field there counts as much as text: an icon button has none.
    if (tail.toString().trim() !== '' || tail.cloneContents().querySelector(INTERACTIVE)) return undefined;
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
interface Bounds { top: number; right: number; bottom: number; left: number }

/** What the viewport and every clipping ancestor of `from`, itself included, leave visible. */
export function visibleBounds(from: Element): Bounds {
  const bounds = { top: 0, right: window.innerWidth, bottom: window.innerHeight, left: 0 };
  const clips = (overflow: string) => overflow !== '' && overflow !== 'visible';
  for (let node: Element | null = from; node && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    const x = clips(style.overflowX);
    const y = clips(style.overflowY);
    if (!x && !y) continue;
    const rect = node.getBoundingClientRect();
    if (x) {
      bounds.left = Math.max(bounds.left, rect.left);
      bounds.right = Math.min(bounds.right, rect.right);
    }
    if (y) {
      bounds.top = Math.max(bounds.top, rect.top);
      bounds.bottom = Math.min(bounds.bottom, rect.bottom);
    }
  }
  return bounds;
}

/** The part of `box` seen from `from`, or undefined when none of it is. */
export function visiblePart(box: Box, from: Element): Box | undefined {
  const bounds = visibleBounds(from);
  const top = Math.max(box.top, bounds.top);
  const bottom = Math.min(box.bottom, bounds.bottom);
  const left = Math.max(box.left, bounds.left);
  const right = Math.min(box.left + box.width, bounds.right);
  return top < bottom && left < right ? { top, bottom, left, width: right - left } : undefined;
}

/** Above the selection, or below it (first where a touch callout takes the top), inside `bounds`. */
export function placeActions(selection: Box, size: Size, bounds: Bounds, preferBelow: boolean): { top: number; left: number } {
  const gap = 8;
  const above = selection.top - gap - size.height;
  const below = selection.bottom + gap;
  const fitsAbove = above >= bounds.top + gap;
  const fitsBelow = below + size.height <= bounds.bottom - gap;
  const top = fitsBelow && (preferBelow || !fitsAbove) ? below : fitsAbove ? above : bounds.bottom - gap - size.height;
  const centre = selection.left + selection.width / 2 - size.width / 2;
  return { top, left: Math.max(bounds.left + gap, Math.min(centre, bounds.right - size.width - gap)) };
}
