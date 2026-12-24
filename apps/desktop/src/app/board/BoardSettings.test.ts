// @vitest-environment jsdom
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoardSettingsV1, BoardV1 } from '../../host-api/boardClient';
import { DEFAULT_BOARD_SETTINGS } from '../../host-api/boardClient';
import type { BoardStore } from './boardStore.svelte';

// Vitest resolves `svelte` to its server build, which cannot mount: take the browser one.
vi.mock('svelte', () => import(/* @vite-ignore */ join(dirname(createRequire(import.meta.url).resolve('svelte/package.json')), 'src/index-client.js')));
vi.mock('../workspaceStore.svelte', () => ({
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : 'The workspace operation could not be completed.'),
}));

const { flushSync, mount, unmount } = await import('svelte');
const { default: BoardSettings } = await import('./BoardSettings.svelte');

const mounted: Array<ReturnType<typeof mount>> = [];

function boardWith(settings: BoardSettingsV1): BoardV1 {
  return {
    workspaceId: 'ws',
    enabled: true,
    settings,
    cards: [],
    proposals: [],
    pendingStarts: [],
    nextNumber: 1,
    revision: 7,
    updatedAt: '2026-09-28T10:00:00Z',
  };
}

function mountSettings(settings: BoardSettingsV1, updateSettings = vi.fn(async () => ({ protocol: 1 as const, type: 'board' as const, board: boardWith(settings) }))) {
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  const target = document.createElement('div');
  document.body.append(target);
  const store = {
    board: boardWith(settings),
    updateSettings,
    setEnabled: vi.fn(async () => ({ protocol: 1 as const, type: 'board' as const, board: boardWith(settings) })),
  } as unknown as BoardStore;
  mounted.push(mount(BoardSettings, { target, props: { board: store } }));
  flushSync();
  target.querySelector<HTMLButtonElement>('button[aria-label="Board settings"]')!.click();
  return { target, updateSettings };
}

async function openSettings(settings: BoardSettingsV1) {
  const mountedSettings = mountSettings(settings);
  await vi.waitFor(() => expect(document.body.textContent).toContain('Enable board tool for Pi (new sessions)'));
  const label = [...document.querySelectorAll<HTMLLabelElement>('label')].find((item) =>
    item.textContent?.includes('Enable board tool for Pi (new sessions)'),
  );
  const checkbox = label?.querySelector<HTMLButtonElement>('[role="checkbox"]');
  if (!checkbox) throw new Error('missing Pi board tool checkbox');
  return { ...mountedSettings, label: label!, checkbox };
}

afterEach(() => {
  for (const component of mounted.splice(0)) void unmount(component);
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('Board settings → Pi board tool', () => {
  it('shows the explicit toggle off for an old board that lacks the additive field, with the permissions warning', async () => {
    const legacy: BoardSettingsV1 = { ...DEFAULT_BOARD_SETTINGS };
    delete legacy.piBoardTool;
    const { checkbox, label } = await openSettings(legacy);
    expect(checkbox.getAttribute('aria-checked')).toBe('false');
    expect(label.textContent).toContain('Chat permissions also apply.');
  });

  it('saves an explicit opt-in together with the other board settings', async () => {
    const { checkbox, updateSettings } = await openSettings(DEFAULT_BOARD_SETTINGS);
    expect(checkbox.getAttribute('aria-checked')).toBe('false');
    checkbox.click();
    flushSync();
    expect(checkbox.getAttribute('aria-checked')).toBe('true');
    const save = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === 'Save');
    if (!save) throw new Error('missing Save button');
    save.click();
    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
    expect(updateSettings).toHaveBeenCalledWith({ ...DEFAULT_BOARD_SETTINGS, piBoardTool: true });
  });

  it('turns an already enabled setting off explicitly', async () => {
    const { checkbox, updateSettings } = await openSettings({ ...DEFAULT_BOARD_SETTINGS, piBoardTool: true });
    expect(checkbox.getAttribute('aria-checked')).toBe('true');
    checkbox.click();
    flushSync();
    expect(checkbox.getAttribute('aria-checked')).toBe('false');
    const save = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === 'Save');
    if (!save) throw new Error('missing Save button');
    save.click();
    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ ...DEFAULT_BOARD_SETTINGS, piBoardTool: false }));
  });
});
