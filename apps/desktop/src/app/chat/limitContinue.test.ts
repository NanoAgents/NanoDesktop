import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionSnapshot } from '../../host-api/workspaceClient';

const request = vi.hoisted(() => vi.fn());
vi.mock('../../host-api/composerClient', () => ({ composerRequest: request }));
import { LIMIT_GRACE_MS, limitContinue } from './limitContinue.svelte';

const RESET = Date.parse('2026-12-24T15:00:00.000Z');
const limited = {
  session: { status: 'idle' },
  blocks: [{ kind: 'user' }, { kind: 'custom', label: 'Usage limit', status: 'failed', text: 'Limit. It resets at 2026-12-24T15:00:00.000Z.' }],
} as unknown as SessionSnapshot;
const queue = (paused: boolean, ...items: { status: string }[]) => request.mockResolvedValueOnce({ queue: { paused, items } });
const sent = () => request.mock.calls.map(([command]) => command.type);

describe('a chat that waits for its usage limit', () => {
  let snapshot: SessionSnapshot | undefined;
  const failed = vi.fn();
  const start = () => limitContinue.start('chat', RESET, { message: 'Continue.', snapshot: () => snapshot, failed });

  beforeEach(() => {
    vi.useFakeTimers({ now: RESET - 60_000 });
    request.mockReset().mockResolvedValue({});
    failed.mockReset();
    snapshot = limited;
  });
  afterEach(() => {
    limitContinue.cancel('chat');
    vi.useRealTimers();
  });

  it('goes on once, after the reset', async () => {
    queue(false);
    queue(false);
    start();
    await vi.advanceTimersByTimeAsync(60_000 + LIMIT_GRACE_MS - 6_000);
    expect(request).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent()).toEqual(['snapshot', 'send']);
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 'chat', text: 'Continue.', mode: 'prompt' }));
    expect(limitContinue.waiting).toEqual({});
  });

  it('lets messages the person queued speak instead', async () => {
    queue(true, { status: 'queued' });
    start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sent()).toEqual(['snapshot', 'resume']);
  });

  it('is not held by the queue the limit paused', async () => {
    queue(true);
    queue(true, { status: 'queued' });
    start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sent()).toEqual(['snapshot', 'send', 'resume']);
  });

  it('stands down when cancelled, continued by hand or closed', async () => {
    start();
    limitContinue.cancel('chat');
    await vi.advanceTimersByTimeAsync(120_000);
    vi.setSystemTime(RESET - 60_000);
    start();
    snapshot = { ...limited, blocks: [...limited.blocks, { kind: 'user' }] } as unknown as SessionSnapshot;
    await vi.advanceTimersByTimeAsync(120_000);
    vi.setSystemTime(RESET - 60_000);
    start();
    snapshot = undefined;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(request).not.toHaveBeenCalled();
    expect(limitContinue.waiting).toEqual({});
  });

  it('says when the message could not be sent', async () => {
    const error = new Error('closed');
    request.mockRejectedValueOnce(error);
    start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(failed).toHaveBeenCalledWith(error);
  });
});
