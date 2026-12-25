import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SwarmEntryV2 } from '../../../../../contracts/swarm-v2';

const host = vi.hoisted(() => ({ total: 0, calls: [] as unknown[], fail: false }));
const entry = (seq: number, text = `entry ${seq}`): SwarmEntryV2 => ({ seq, at: '2026-12-25T10:00:00Z', kind: 'report', from: { role: 'work', number: 1 }, text });

vi.mock('../../host-api/swarmClient', () => ({
  swarmErrorText: () => 'The swarm request failed.',
  swarmEntry: async (_run: string, seq: number) => entry(seq, 'whole'),
  swarmFeed: async (_run: string, page: { before?: number; after?: number; limit?: number }) => {
    host.calls.push(page);
    if (host.fail) throw new Error('down');
    const limit = page.limit ?? 50;
    if (page.after !== undefined) {
      const to = Math.min(host.total, page.after + limit);
      return { entries: Array.from({ length: to - page.after }, (_, index) => entry((page.after ?? 0) + index + 1)), more: to < host.total };
    }
    const to = page.before === undefined ? host.total : page.before - 1;
    const from = Math.max(1, to - limit + 1);
    return { entries: Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => entry(from + index)), more: from > 1 };
  },
}));

const { SwarmFeedStore } = await import('./feed.svelte');
const seqs = (feed: InstanceType<typeof SwarmFeedStore>): number[] => feed.entries.map((item) => item.seq);

describe('swarm feed', () => {
  beforeEach(() => Object.assign(host, { total: 0, calls: [], fail: false }));

  it('starts at the end, reads on without gaps and pages back', async () => {
    host.total = 60;
    const feed = new SwarmFeedStore('r');
    await feed.sync(60);
    expect(seqs(feed)).toEqual(Array.from({ length: 50 }, (_, index) => index + 11));
    expect(feed.more).toBe(true);
    host.total = 230;
    await feed.sync(230);
    expect(seqs(feed).at(-1)).toBe(230);
    await feed.older();
    expect(seqs(feed)).toEqual(Array.from({ length: 230 }, (_, index) => index + 1));
    expect(feed.more).toBe(false);
  });

  it('lets go of what is far above the end and pages back to it', async () => {
    host.total = 50;
    const feed = new SwarmFeedStore('r');
    await feed.sync(50);
    host.total = 150;
    await feed.sync(150);
    feed.trim();
    expect(seqs(feed)).toHaveLength(150);
    host.total = 200;
    await feed.sync(200);
    feed.trim();
    expect(seqs(feed)).toEqual(Array.from({ length: 80 }, (_, index) => index + 121));
    expect(feed.more).toBe(true);
    await feed.older();
    expect(seqs(feed)[0]).toBe(71);
  });

  it('starts again when it fell far behind, and asks nothing when it did not', async () => {
    host.total = 10;
    const feed = new SwarmFeedStore('r');
    await feed.sync(10);
    await feed.sync(10);
    expect(host.calls).toHaveLength(1);
    host.total = 1000;
    await feed.sync(1000);
    expect(seqs(feed)[0]).toBe(951);
  });

  it('shows a failure, recovers, and fills a cut entry', async () => {
    host.total = 2;
    host.fail = true;
    const feed = new SwarmFeedStore('r');
    await feed.sync(2);
    expect(feed.error).toBe('The swarm request failed.');
    host.fail = false;
    await feed.sync(2);
    expect(feed.error).toBe('');
    await feed.whole(2);
    expect(feed.entries[1]?.text).toBe('whole');
  });
});
