// @vitest-environment jsdom
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimelineBlock } from '../../host-api/types';

// Vitest resolves `svelte` to its server build, which cannot mount: take the browser one.
vi.mock('svelte', () => import(/* @vite-ignore */ join(dirname(createRequire(import.meta.url).resolve('svelte/package.json')), 'src/index-client.js')));

const { flushSync, mount, unmount } = await import('svelte');
const { default: Harness } = await import('./testing/TranscriptHarness.svelte');

const VIEW = 600;
const TURNS = 400;
const frames = { shown: 0 };
const wait = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A long chat: far more rows than the transcript renders at once, as in a chat that has run for a long time. */
function history(turns: number): TimelineBlock[] {
  const blocks: TimelineBlock[] = [];
  for (let turn = 0; turn < turns; turn += 1) {
    blocks.push({ id: `user-${turn}`, kind: 'user', label: 'You', status: 'complete', text: `Question ${turn}` });
    blocks.push({ id: `answer-${turn}`, kind: 'assistant', label: 'Pi', status: 'complete', text: `Answer ${turn}` });
  }
  return blocks;
}

const typed = (id: string): TimelineBlock => ({ id, kind: 'user', label: 'You', status: 'streaming', text: 'A new message' });

interface Scroll {
  top: number;
  readonly end: number;
  /** Simulates lazy rows gaining their real height after the first paint. */
  setHeight: (height: number) => void;
}

/** jsdom has no layout: give the scroll box a height and a scroll position that, like a real one, reads 0 once it is out of the page. */
function layout(scroller: HTMLElement, initialHeight = 40_000): Scroll {
  const state = { top: 0, height: initialHeight };
  const clamp = (value: number): number => Math.max(0, Math.min(value, state.height - VIEW));
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => state.height, configurable: true },
    clientHeight: { get: () => VIEW, configurable: true },
    scrollTop: { get: () => (scroller.isConnected ? state.top : 0), set: (value: number) => { state.top = clamp(value); }, configurable: true },
  });
  scroller.scrollTo = ((options: ScrollToOptions) => { state.top = clamp(options.top ?? 0); }) as typeof scroller.scrollTo;
  return {
    get top() { return state.top; },
    set top(value: number) { state.top = clamp(value); },
    get end() { return state.height - VIEW; },
    setHeight(height: number) {
      state.height = height;
      state.top = clamp(state.top);
    },
  };
}

interface Mounted {
  props: { blocks: TimelineBlock[]; running: boolean };
  scroller: HTMLElement;
  scroll: Scroll;
  latest: () => HTMLElement | null;
  /** The reader scrolls to `top` by hand. */
  readerScrollsTo: (top: number) => void;
  close: () => void;
}

const open: Array<ReturnType<typeof mount>> = [];

async function render(
  positionStore?: { read: (key: string) => { top: number; following: boolean } | undefined; write: (key: string, value: { top: number; following: boolean }) => void },
  initialHeight = 40_000,
): Promise<Mounted> {
  const props = $state({ blocks: history(TURNS), running: false });
  const target = document.createElement('div');
  document.body.append(target);
  const app = mount(Harness, {
    target,
    props: {
      get blocks() { return props.blocks; },
      get running() { return props.running; },
      ...(positionStore ? { positionStore } : {}),
    },
  });
  open.push(app);
  const scroller = target.querySelector<HTMLElement>('.scroller')!;
  const scroll = layout(scroller, initialHeight);
  // The transcript ignores the reader until it has put the view in place, one frame after it is shown.
  await vi.waitFor(() => expect(frames.shown).toBeGreaterThan(0), { timeout: 10_000 });
  await wait();
  flushSync();
  return {
    props,
    scroller,
    scroll,
    latest: () => target.querySelector<HTMLElement>('button.latest'),
    readerScrollsTo(top) {
      scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 }));
      scroll.top = top;
      scroller.dispatchEvent(new Event('scroll'));
      flushSync();
    },
    close: () => {
      open.splice(open.indexOf(app), 1);
      void unmount(app);
    },
  };
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  frames.shown = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => { callback(performance.now()); frames.shown += 1; }, 0));
});

afterEach(() => {
  for (const app of open.splice(0)) void unmount(app);
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('a long chat', () => {
  it('starts at its end, following', async () => {
    const view = await render();
    expect(view.scroll.top).toBe(view.scroll.end);
    expect(view.latest()).toBeNull();
  });

  it('follows the reader\'s own message to the end when the reader was above it', async () => {
    const view = await render();
    view.readerScrollsTo(20_000);
    expect(view.latest()).not.toBeNull();

    // The composer's message is shown at once, before the agent's runtime reports it.
    view.props.blocks = [...view.props.blocks, typed('piui-steer-echo:1')];
    flushSync();
    await wait();
    flushSync();

    expect(view.scroll.top).toBe(view.scroll.end);
    expect(view.latest()).toBeNull();
  });

  it('keeps following when the viewport clamps and grows again during send', async () => {
    const view = await render();
    const before = view.props.blocks;
    view.props.blocks = [...before, typed('piui-prompt-echo:1')];
    flushSync();
    await wait();
    // The browser clamps the offset before delivering scroll, then the live turn arrives.
    view.scroll.setHeight(39_500);
    view.scroll.setHeight(40_200);
    view.props.blocks = [...before, ...history(TURNS + 1).slice(-2)];
    flushSync();
    view.scroller.dispatchEvent(new Event('scroll'));
    await wait();
    expect(view.latest()).toBeNull();
    expect(view.scroll.top).toBe(view.scroll.end);
  });

  it('respects manual scrolling while a send is acknowledged', async () => {
    const view = await render();
    const before = view.props.blocks;
    view.props.blocks = [...before, typed('piui-prompt-echo:1')];
    flushSync();
    await wait();
    view.readerScrollsTo(20_000);
    view.props.blocks = [...before, ...history(TURNS + 1).slice(-2)];
    flushSync();
    await wait();
    expect(view.scroll.top).toBe(20_000);
    expect(view.latest()).not.toBeNull();
  });

  it('follows a new prompt batched with the first agent block', async () => {
    const view = await render();
    view.readerScrollsTo(20_000);
    view.props.blocks = history(TURNS + 1);
    flushSync();
    await wait();
    expect(view.scroll.top).toBe(view.scroll.end);
  });

  it('leaves a reader who is reading earlier messages where they are while the agent works', async () => {
    const view = await render();
    view.readerScrollsTo(20_000);

    view.props.blocks = [...view.props.blocks, { id: 'answer-new', kind: 'assistant', label: 'Pi', status: 'streaming', text: 'Working' }];
    flushSync();
    await wait();

    expect(view.scroll.top).toBe(20_000);
    expect(view.latest()).not.toBeNull();
  });

  it('does not mistake older history plus agent progress for a send', async () => {
    const view = await render();
    view.readerScrollsTo(20_000);
    view.props.blocks = [
      { ...typed('older'), status: 'complete' }, ...view.props.blocks,
      { id: 'thinking', kind: 'thinking', status: 'streaming', text: 'Working' },
    ];
    flushSync();
    await wait();
    expect(view.scroll.top).toBe(20_000);
    expect(view.latest()).not.toBeNull();
  });

  it('does not take the reader away when a fresh snapshot renames the same messages', async () => {
    const view = await render();
    view.readerScrollsTo(20_000);

    // The runtime's history uses other ids for the same messages: the same number of messages is not a send.
    view.props.blocks = history(TURNS).map((block) => ({ ...block, id: `entry-${block.id}` }));
    flushSync();
    await wait();

    expect(view.scroll.top).toBe(20_000);
    expect(view.latest()).not.toBeNull();
  });
});

describe('switching back to a chat', () => {
  it('restores the reading place after lazy rows gain their real height', async () => {
    const callbacks: ResizeObserverCallback[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) { callbacks.push(callback); }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    });
    const view = await render({ read: () => ({ top: 300, following: false }), write: () => {} }, VIEW);
    // WebKit measures content-visibility rows by their intrinsic size until the first paint:
    // the restore was clamped at the top, and has to run again when the real height arrives.
    expect(view.scroll.top).toBe(0);

    view.scroll.setHeight(40_000);
    for (const callback of callbacks) callback([], {} as ResizeObserver);
    flushSync();
    await wait();
    expect(view.scroll.top).toBe(300);

    // Once the reader scrolls, later layout changes leave the view where the reader put it.
    view.readerScrollsTo(5_000);
    view.scroll.setHeight(41_000);
    for (const callback of callbacks) callback([], {} as ResizeObserver);
    flushSync();
    expect(view.scroll.top).toBe(5_000);
  });
});

describe('closing a long chat', () => {
  it('remembers where the reader was, not the top of an empty box', async () => {
    const writes: Array<{ top: number; following: boolean }> = [];
    const view = await render({ read: () => undefined, write: (_key, value) => void writes.push(value) });
    view.readerScrollsTo(20_000);
    await wait(260);

    view.close();

    expect(writes.at(-1)).toMatchObject({ top: 20_000, following: false });
  });
});
