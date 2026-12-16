import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import ChatTooltip from './ChatTooltip.svelte';

function tooltip(updatedAt: string): string {
  const session = { id: 's', workspaceId: 'w', harness: 'codex', title: 'Chat', status: 'idle', updatedAt } as const;
  return render(ChatTooltip, { props: { session, clipped: false, left: 0, top: 0 } }).body.replace(/<!--[\s\S]*?-->/g, '');
}

afterEach(() => { vi.useRealTimers(); });

it('shows only relative activity for recent native timestamps and a date for older chats', () => {
  vi.useFakeTimers();
  const now = new Date(2026, 11, 16, 12);
  vi.setSystemTime(now);
  const recent = now.getTime() - 10 * 86_400_000;
  const markup = tooltip(String(recent));
  expect(markup).toContain(`datetime="${new Date(recent).toISOString()}"`);
  expect(markup).toContain('>1 week ago</time>');
  expect(tooltip(new Date(2026, 8, 15).toISOString())).toContain('>09/15</time>');
});

it('omits invalid activity without hiding the chat details', () => {
  const markup = tooltip('not-a-date');
  expect(markup).not.toContain('<time');
  expect(markup).toContain('Codex');
});
