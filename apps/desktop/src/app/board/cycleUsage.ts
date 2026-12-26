import type { BoardV1, CardV1 } from '../../host-api/boardClient';
import type { UsageReceipt } from '../../../../../contracts/orchestration-host-v6';
import { usageTotal } from '../../features/orchestration/runUsage';
import { childrenOf } from './situation';

export interface CycleRun { readonly runId: string; readonly teammateId: string | undefined }
/** `exact` is false when a run did not report its tokens, so `tokens` is only a part. */
export interface Spending { readonly runs: number; readonly tokens: number; readonly exact: boolean }

/** The ended runs of a cycle: the director, the workers and the reviews. */
export function cycleRuns(board: BoardV1, root: CardV1): CycleRun[] {
  const seen = new Set<string>();
  return [root, ...childrenOf(board, root)].flatMap((card) => card.activity.flatMap(({ change }) => {
    if (change.type !== 'runFinished' || seen.has(change.runId)) return [];
    seen.add(change.runId);
    const link = card.links.find((item) => item.kind === 'run' && item.runId === change.runId);
    return [{ runId: change.runId, teammateId: (link?.kind === 'run' ? link.teammateId : undefined) ?? card.assignee }];
  }));
}

export function runTokens(usage: Readonly<Record<string, UsageReceipt[]>>): Pick<Spending, 'tokens' | 'exact'> {
  const sessions = Object.values(usage).map((receipts) => usageTotal(receipts, 'totalTokens'));
  return { tokens: sessions.reduce<number>((sum, value) => sum + (value ?? 0), 0), exact: sessions.length > 0 && sessions.every((value) => value !== undefined) };
}

/** Spending of each teammate, the largest first, and of the whole cycle. */
export function cycleSpending(runs: readonly CycleRun[], tokens: Readonly<Record<string, Pick<Spending, 'tokens' | 'exact'>>>): { total: Spending; rows: (Spending & { teammateId: string | undefined })[] } {
  const sum = (items: readonly CycleRun[]): Spending => ({
    runs: items.length,
    tokens: items.reduce((value, item) => value + (tokens[item.runId]?.tokens ?? 0), 0),
    exact: items.every((item) => tokens[item.runId]?.exact === true),
  });
  const rows = [...new Set(runs.map((run) => run.teammateId))].map((teammateId) => ({ teammateId, ...sum(runs.filter((run) => run.teammateId === teammateId)) }));
  return { total: sum(runs), rows: rows.sort((left, right) => right.tokens - left.tokens || right.runs - left.runs) };
}
