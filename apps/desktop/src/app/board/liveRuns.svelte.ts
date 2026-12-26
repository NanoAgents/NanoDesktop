import { orchestrationHost, type OrchestrationClient, type OrchestrationRunV6 } from '../../host-api/orchestrationClient';
import type { SessionSnapshot } from '../../host-api/workspaceClient';
import { hostSupports } from '../nano/remoteMode';
import { activityText } from '../swarm/agentText';

type Translate = (key: string, values?: (string | number)[]) => string;

/** Runs of one board that are followed at once. */
const MAX_FOLLOWED = 12;

/**
 * What the runs behind the claimed cards of a board do this second. A run is
 * read when it appears and after each change event; its agents' own events
 * keep their snapshots current.
 */
export class LiveRuns {
  runs = $state.raw<Readonly<Record<string, OrchestrationRunV6>>>({});
  #wanted = new Set<string>();
  #reading = new Set<string>();
  #again = new Set<string>();
  #asked = new Set<string>();
  #stop: (() => void) | undefined;
  #disposed = false;

  constructor(
    private readonly workspaceId: string,
    private readonly loadSession: (sessionId: string) => void,
    private readonly client: OrchestrationClient = orchestrationHost,
  ) {}

  start(): () => void {
    this.#disposed = false;
    if (hostSupports('orchestration_get_run_v6')) {
      void this.client.listen((event) => {
        if (event.workspaceId === this.workspaceId && this.#wanted.has(event.runId)) void this.#read(event.runId);
      }).then((stop) => {
        if (this.#disposed) stop();
        else this.#stop = stop;
      }).catch(() => undefined);
    }
    return () => {
      this.#disposed = true;
      this.#stop?.();
      this.#stop = undefined;
    };
  }

  follow(runIds: readonly string[]): void {
    const next = new Set(runIds.slice(0, MAX_FOLLOWED));
    const added = [...next].filter((id) => !this.#wanted.has(id));
    this.#wanted = next;
    if (Object.keys(this.runs).some((id) => !next.has(id))) this.runs = Object.fromEntries(Object.entries(this.runs).filter(([id]) => next.has(id)));
    if (hostSupports('orchestration_get_run_v6')) for (const id of added) void this.#read(id);
  }

  async #read(runId: string): Promise<void> {
    if (this.#reading.has(runId)) {
      this.#again.add(runId);
      return;
    }
    this.#reading.add(runId);
    try {
      const run = await this.client.orchestration_get_run_v6({ workspaceId: this.workspaceId, runId });
      if (this.#disposed || !run || !this.#wanted.has(runId) || (this.runs[runId]?.revision ?? -1) > run.revision) return;
      this.runs = { ...this.runs, [runId]: run };
      for (const id of sessionsOf(run)) {
        if (this.#asked.has(id)) continue;
        this.#asked.add(id);
        this.loadSession(id);
      }
    } catch {
      // The card still shows that a run works on it.
    } finally {
      this.#reading.delete(runId);
      if (this.#again.delete(runId) && !this.#disposed) void this.#read(runId);
    }
  }

  /** In a few words; empty when the run says nothing now. */
  activity(runId: string | undefined, snapshots: Readonly<Record<string, SessionSnapshot>>, t: Translate): string {
    const run = runId === undefined ? undefined : this.runs[runId];
    if (!run) return '';
    for (const id of sessionsOf(run)) {
      const snapshot = snapshots[id];
      if (!snapshot) continue;
      if (snapshot.approvals.length) return t('Waiting for your approval');
      const block = snapshot.blocks.filter((item) => item.status === 'streaming').at(-1);
      if (!block) continue;
      if (block.kind !== 'tool') return activityText({ kind: block.kind === 'thinking' ? 'thinking' : 'writing' }, t);
      return activityText({ kind: 'tool', label: block.label, ...(block.toolName ? { toolName: block.toolName } : {}), ...(block.title ? { title: block.title } : {}) }, t);
    }
    return '';
  }

  /** Steps of a run with more than one. */
  steps(runId: string | undefined): { done: number; total: number } | undefined {
    const run = runId === undefined ? undefined : this.runs[runId];
    const total = run?.definition.pipeline.steps.length ?? 0;
    return run && total > 1 ? { done: run.tasks.filter((task) => task.status === 'succeeded').length, total } : undefined;
  }
}

function sessionsOf(run: OrchestrationRunV6): string[] {
  const native = new Set(run.definition.pipeline.steps.filter((step) => !['script', 'plugin', 'pipeline'].includes(step.executor?.type ?? '')).map((step) => step.id));
  return run.tasks.flatMap((task) => (task.status === 'running' && native.has(task.stepId) && task.execution?.id ? [task.execution.id] : []));
}
