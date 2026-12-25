import { describe, expect, it } from 'vitest';
import type { SwarmRunSummaryV2 } from '../../../../../contracts/swarm-v2';
import { projectRuns } from './runList.svelte';

const run = (id: string, status: SwarmRunSummaryV2['status'], workspaceId = 'w'): SwarmRunSummaryV2 => ({ id, workspaceId, title: id, status, createdAt: '', updatedAt: '', done: 0, total: 0 });

describe('runs in the sidebar', () => {
  it('keeps every live run, the latest ended ones and the open one', () => {
    const runs = [run('a', 'done'), run('b', 'working'), run('x', 'done', 'other'), run('c', 'failed'), run('d', 'done'), run('e', 'done'), run('f', 'paused')];
    expect(projectRuns(runs, 'w', undefined).map((item) => item.id)).toEqual(['a', 'b', 'c', 'f']);
    expect(projectRuns(runs, 'w', 'e').map((item) => item.id)).toEqual(['a', 'b', 'c', 'e', 'f']);
  });
});
