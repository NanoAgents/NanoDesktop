// @vitest-environment jsdom
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('svelte', () => import(/* @vite-ignore */ join(dirname(createRequire(import.meta.url).resolve('svelte/package.json')), 'src/index-client.js')));
vi.mock('../lib/ui', () => ({ toasts: { success: vi.fn(), error: vi.fn() } }));

const { flushSync, mount, unmount } = await import('svelte');
const { default: MarkdownContent } = await import('./MarkdownContent.svelte');
const { toasts } = await import('../lib/ui');
const url = 'https://docs.google.com/spreadsheets/d/example/edit?tab=details&lang=en#gid=42';
const writeText = vi.fn();
const open = vi.fn();
let app: ReturnType<typeof mount>;

function show(printMode = false, host = true) {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  open.mockResolvedValue(true);
  app = mount(MarkdownContent, { target: document.body, props: {
    source: `[**Sheet**](${url})`, printMode, ...(host ? { onOpenLink: open } : {}),
  } });
  flushSync();
  return document.querySelector<HTMLElement>('.safe-link')!;
}

afterEach(async () => {
  await unmount(app);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function menu(link: HTMLElement, keyboard = false) {
  link.focus();
  const init = { bubbles: true, cancelable: true };
  const event = keyboard ? new KeyboardEvent('keydown', { ...init, shiftKey: true, key: 'F10' }) : new MouseEvent('contextmenu', init);
  (keyboard ? link : link.querySelector('strong')!).dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(document.querySelectorAll('[role=menuitem]')).toHaveLength(3));
  return [...document.querySelectorAll<HTMLElement>('[role=menuitem]')];
}

describe('Markdown link menu', () => {
  it('copies the exact address without navigation or inline buttons', async () => {
    const link = show();
    expect(link.parentElement?.querySelector('button')).toBeNull();
    const items = await menu(link);
    expect(items.map(item => item.textContent?.trim())).toEqual(['Open in built-in browser', 'Open in external browser', 'Copy link']);
    items[2]!.click();
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('Link copied'));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(url);
    expect(open).not.toHaveBeenCalled();
  });

  it.each(['embedded', 'external'])('explicitly routes to %s from Shift+F10', async (target) => {
    const link = show();
    expect(link.tabIndex).toBe(0);
    const items = await menu(link, true);
    const item = items[target === 'embedded' ? 0 : 1]!;
    item.focus();
    item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(url, target));
    expect(writeText).not.toHaveBeenCalled();
  });

  it('keeps the normal click route', () => {
    show().click();
    expect(open).toHaveBeenCalledExactlyOnceWith(url, undefined);
  });

  it('keeps copy available without a host and reports clipboard refusal', async () => {
    writeText.mockRejectedValueOnce(new Error('clipboard denied'));
    const items = await menu(show(false, false));
    expect(items.slice(0, 2).every(item => item.hasAttribute('data-disabled'))).toBe(true);
    items[2]!.click();
    await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('Could not copy'));
    expect(toasts.success).not.toHaveBeenCalled();
  });

  it('prints only the label', () => {
    const link = show(true);
    expect(link.textContent).toBe('Sheet');
    expect(link.hasAttribute('aria-haspopup')).toBe(false);
  });
});
