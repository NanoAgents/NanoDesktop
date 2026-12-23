// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { answerSelection, placeActions, quoteDraft, visiblePart, QUOTE_LIMIT } from './selectionQuote';

const FEED = `
  <div data-timeline-block="u1"><div class="user">My question</div></div>
  <div data-timeline-block="a1"><article class="assistant"><div class="message-markdown"><p>First answer</p><figure class="code-block"><figcaption><button>Copy</button></figcaption><pre>  code();</pre></figure><p>After</p></div></article></div>
  <div data-timeline-block="a2"><article class="assistant"><div class="message-markdown"><p>Second answer</p></div></article></div>`;

let feed: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = `<div id="feed">${FEED}</div><p id="outside">Outside</p>`;
  feed = document.getElementById('feed')!;
});

const text = (selector: string): Node => document.querySelector(selector)!.firstChild!;
function select(start: Node, from: number, end: Node, to: number): Selection {
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  const range = document.createRange();
  range.setStart(start, from);
  range.setEnd(end, to);
  selection.addRange(range);
  return selection;
}
const A1 = '[data-timeline-block="a1"] p';
const A2 = '[data-timeline-block="a2"] p';

describe('answerSelection', () => {
  it('takes a selection inside one answer, as selected', () => {
    expect(answerSelection(select(text(A1), 0, text(A1), 6), feed)).toEqual({ blockId: 'a1', text: 'First ' });
  });
  it('runs over a code block caption but not over a widget or a second range', () => {
    const after = '[data-timeline-block="a1"] p:last-child';
    expect(answerSelection(select(text(A1), 0, text(after), 5), feed)).toBeDefined();
    document.querySelector('pre')!.className = 'hui-host';
    expect(answerSelection(select(text(A1), 0, text(after), 5), feed)).toBeUndefined();
    const range = select(text(A1), 0, text(A1), 5).getRangeAt(0);
    const two = { isCollapsed: false, rangeCount: 2, getRangeAt: () => range, toString: () => 'First Outside' };
    expect(answerSelection(two as unknown as Selection, feed)).toBeUndefined();
  });
  it('accepts an end that only touches the next block', () => {
    const next = document.querySelector('[data-timeline-block="a2"]')!;
    expect(answerSelection(select(text(A1), 0, next, 0), feed)).toBeDefined();
  });
  it('refuses two answers, other messages, controls, whitespace and a collapsed caret', () => {
    expect(answerSelection(select(text(A1), 0, text(A2), 3), feed)).toBeUndefined();
    expect(answerSelection(select(text('.user'), 0, text('.user'), 2), feed)).toBeUndefined();
    expect(answerSelection(select(text('button'), 0, text('button'), 4), feed)).toBeUndefined();
    expect(answerSelection(select(text(A1), 0, text('button'), 2), feed)).toBeUndefined();
    expect(answerSelection(select(text(A1), 5, text(A1), 6), feed)).toBeUndefined();
    expect(answerSelection(select(text(A1), 2, text(A1), 2), feed)).toBeUndefined();
    expect(answerSelection(select(text('#outside'), 0, text('#outside'), 3), feed)).toBeUndefined();
  });
});

describe('quoteDraft', () => {
  it('quotes every line and leaves a blank line for the question', () => {
    expect(quoteDraft(' one\r\ntwo \n')).toBe('>  one\n> two\n\n');
    expect(quoteDraft('\n  \n    indented();\n}\n\n')).toBe('>     indented();\n> }\n\n');
  });
  it('cuts a long quote', () => {
    const quoted = quoteDraft('x'.repeat(QUOTE_LIMIT + 5));
    expect(quoted).toBe(`> ${'x'.repeat(QUOTE_LIMIT - 1)}…\n\n`);
  });
});

describe('a selection ending past the answer', () => {
  it('may run into empty space but not over a control', () => {
    const answer = document.querySelector('[data-timeline-block="a2"] article')!;
    answer.insertAdjacentHTML('beforeend', '<footer><span></span><button><svg></svg></button></footer>');
    const footer = answer.querySelector('footer')!;
    expect(answerSelection(select(text(A2), 0, footer, 0), feed)).toBeDefined();
    expect(answerSelection(select(text(A2), 0, footer, 2), feed)).toBeUndefined();
  });
});

describe('visiblePart', () => {
  it('clips to the scrolling feed and gives nothing outside it', () => {
    const scroller = document.createElement('div');
    scroller.style.overflowY = 'auto';
    scroller.getBoundingClientRect = () => ({ top: 100, bottom: 500 }) as DOMRect;
    document.body.append(scroller);
    const box = (top: number) => ({ top, bottom: top + 40, left: 0, width: 10 });
    expect(visiblePart(box(80), scroller)).toMatchObject({ top: 100, bottom: 120 });
    expect(visiblePart(box(20), scroller)).toBeUndefined();
    expect(visiblePart(box(600), scroller)).toBeUndefined();
  });
  it('clips a long line sideways too', () => {
    const scroller = document.createElement('div');
    scroller.style.overflowX = 'auto';
    scroller.getBoundingClientRect = () => ({ left: 100, right: 300 }) as DOMRect;
    document.body.append(scroller);
    const box = (left: number, width: number) => ({ top: 10, bottom: 30, left, width });
    expect(visiblePart(box(50, 900), scroller)).toMatchObject({ left: 100, width: 200 });
    expect(visiblePart(box(400, 50), scroller)).toBeUndefined();
  });
});

describe('placeActions', () => {
  const size = { width: 200, height: 40 };
  const viewport = { left: 0, top: 0, right: 400, bottom: 600 };
  const at = (top: number, left = 100) => ({ top, bottom: top + 20, left, width: 100 });
  it('stays above, moves below at the top edge or for touch, and inside the sides', () => {
    expect(placeActions(at(300), size, viewport, false)).toEqual({ top: 252, left: 50 });
    expect(placeActions(at(10), size, viewport, false).top).toBe(38);
    expect(placeActions(at(300), size, viewport, true).top).toBe(328);
    expect(placeActions(at(300, 0), size, viewport, false).left).toBe(8);
    expect(placeActions(at(300, 380), size, viewport, false).left).toBe(192);
  });
  it('stays inside the source feed', () => {
    const feed = { left: 400, top: 100, right: 800, bottom: 500 };
    expect(placeActions(at(110, 100), size, feed, false)).toEqual({ top: 138, left: 408 });
  });
});
