import type { OrchestrationClient, OrchestrationRunV6 } from '../../host-api/orchestrationClient';
import type { AttentionKind } from './attentionRules';

/** Key of a pipeline run among the waiting chats. */
export const RUN_KEY = 'run:';

/** What a run asks of a person now; `undefined` while it works or was stopped by hand. */
export function runPhase(run: Pick<OrchestrationRunV6, 'status' | 'tasks'>): AttentionKind | undefined {
  switch (run.status) {
    case 'succeeded': return 'finished';
    case 'failed': return 'failed';
    case 'uncertain': return 'decision';
    case 'running': return run.tasks.some((task) => task.status === 'awaitingApproval') ? 'decision' : undefined;
    case 'cancelled': return undefined;
  }
}

/** A run first heard of after its end is news only when it has just ended. */
const FRESH_MS = 60_000;

/**
 * Follows the runs of every project and says once when one ends, fails or needs a person.
 * A sub-pipeline's run is its parent's business. Returns what stops it.
 */
export function watchRuns(
  client: Pick<OrchestrationClient, 'listen' | 'orchestration_get_run_v6'>,
  changed: (run: { id: string; workspaceId: string }, kind: AttentionKind | undefined, name?: string) => void,
  now: () => number = Date.now,
): () => void {
  const phases = new Map<string, AttentionKind | undefined>();
  const revisions = new Map<string, number>();
  let stopped = false;
  let stop: (() => void) | undefined;

  function accept(workspaceId: string, run: OrchestrationRunV6): void {
    if (run.revision < (revisions.get(run.id) ?? 0) || run.trigger?.kind === 'pipeline') return;
    revisions.set(run.id, run.revision);
    const phase = runPhase(run);
    const known = phases.has(run.id);
    if (known && phases.get(run.id) === phase) return;
    phases.set(run.id, phase);
    const old = !known && run.endedAt !== undefined && now() - Date.parse(run.endedAt) > FRESH_MS;
    if (!old) changed({ id: run.id, workspaceId }, phase, run.definition?.launchCommand?.name || run.definition?.pipeline.name);
  }

  void client
    .listen((event) => {
      if (event.revision <= (revisions.get(event.runId) ?? -1)) return;
      void client.orchestration_get_run_v6({ workspaceId: event.workspaceId, runId: event.runId }).then(
        (run) => {
          if (stopped) return;
          if (run) accept(event.workspaceId, run);
          else changed({ id: event.runId, workspaceId: event.workspaceId }, undefined);
        },
        () => undefined,
      );
    })
    .then((off) => {
      if (stopped) off();
      else stop = off;
    }, () => undefined);
  return () => {
    stopped = true;
    stop?.();
  };
}
