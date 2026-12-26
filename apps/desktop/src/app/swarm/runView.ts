import type {
  SwarmLevelV2,
  SwarmRunStatusV2,
  SwarmRunV2,
  SwarmTaskStatusV2,
  SwarmTaskV2,
} from '../../../../../contracts/swarm-v2';

export type TaskGroupKind = 'attention' | 'active' | 'queued' | 'done';
export interface TaskGroup { kind: TaskGroupKind; tasks: SwarmTaskV2[] }

export const COLLAPSE_AFTER = 12;

const GROUP_ORDER: readonly TaskGroupKind[] = ['attention', 'active', 'queued', 'done'];

function groupOf(status: SwarmTaskStatusV2): TaskGroupKind {
  switch (status) {
    case 'failed':
    case 'uncertain':
      return 'attention';
    case 'running':
    case 'checking':
    case 'merging':
      return 'active';
    case 'queued':
      return 'queued';
    case 'done':
      return 'done';
    default: {
      const unknown: never = status;
      return unknown;
    }
  }
}

/** Non-empty groups, in the order a person needs them. */
export function groupTasks(tasks: readonly SwarmTaskV2[]): TaskGroup[] {
  const groups: Record<TaskGroupKind, SwarmTaskV2[]> = { attention: [], active: [], queued: [], done: [] };
  for (const task of tasks) groups[groupOf(task.status)].push(task);
  return GROUP_ORDER.filter((kind) => groups[kind].length > 0).map((kind) => ({ kind, tasks: groups[kind] }));
}

/** Tasks of the level that no row has taken yet. */
function untaken(run: Pick<SwarmRunV2, 'tasks' | 'recipe' | 'rows'>, level: SwarmLevelV2): number {
  const count = (test: (task: SwarmTaskV2) => boolean): number => run.tasks.filter(test).length;
  if (level === 'check') {
    const reviewing = run.rows.reduce((sum, fact) => sum + (fact.level === 'check' ? fact.running : 0), 0);
    return Math.max(0, count((task) => task.status === 'queued' || task.status === 'running' || task.status === 'checking') - reviewing);
  }
  const repeats = run.recipe.strong.length > 0;
  if (level === 'strong') return repeats ? count((task) => task.status === 'queued' && task.attempts > 0) : 0;
  return count((task) => task.status === 'queued' && (!repeats || task.attempts === 0));
}

export interface RowPart { taken: number; part: number }

/** Tasks each row of the level took, and its part of them all by the shares. The parts sum to all tasks of the level. */
export function rowParts(run: Pick<SwarmRunV2, 'tasks' | 'recipe' | 'rows'>, level: 'work' | 'strong' | 'check'): Record<string, RowPart> {
  const facts = new Map(run.rows.filter((fact) => fact.level === level).map((fact) => [fact.rowId, fact]));
  const rows = run.recipe[level].map((row) => {
    const fact = facts.get(row.id);
    const able = !fact?.blocked && (run.recipe.onLimit === 'wait' || fact?.limitedUntil === undefined);
    return { id: row.id, share: able ? row.share : 0, taken: fact?.started ?? 0 };
  });
  const all = rows.reduce((sum, row) => sum + row.taken, untaken(run, level));
  // A row already past its part keeps what it took; the others split the rest.
  let open = rows.filter((row) => row.share > 0);
  for (;;) {
    const shares = open.reduce((sum, row) => sum + row.share, 0);
    const rest = all - rows.reduce((sum, row) => sum + (open.includes(row) ? 0 : row.taken), 0);
    const within = open.filter((row) => row.taken <= Math.ceil((rest * row.share) / shares));
    if (within.length < open.length) {
      open = within;
      continue;
    }
    const parts = new Map(open.map((row) => [row, Math.max(row.taken, Math.floor((rest * row.share) / shares))]));
    let left = rest - [...parts.values()].reduce((sum, part) => sum + part, 0);
    const byRest = [...open].sort((a, b) => ((rest * b.share) % shares) - ((rest * a.share) % shares));
    for (const row of byRest) {
      const part = parts.get(row) ?? 0;
      if (left <= 0) break;
      if (part >= Math.ceil((rest * row.share) / shares)) continue;
      parts.set(row, part + 1);
      left -= 1;
    }
    return Object.fromEntries(rows.map((row) => [row.id, { taken: row.taken, part: parts.get(row) ?? row.taken }]));
  }
}

type Run = Pick<SwarmRunV2, 'status'>;

const ACTIVE: readonly SwarmRunStatusV2[] = ['planning', 'working', 'summing'];

export function canPause(run: Run): boolean {
  return ACTIVE.includes(run.status);
}
export function canResume(run: Run): boolean {
  return run.status === 'paused' || run.status === 'stopped' || run.status === 'failed';
}
export function canStop(run: Run): boolean {
  return canPause(run) || run.status === 'paused';
}
export function canRetry(run: Pick<SwarmRunV2, 'status' | 'tasks'>): boolean {
  return !canPause(run) && run.tasks.some((task) => groupOf(task.status) === 'attention');
}
export function canApply(run: Pick<SwarmRunV2, 'status' | 'changes'>): boolean {
  return !canStop(run) && !!run.changes && !run.changes.applied && run.changes.files > 0;
}

/** Runs `action` at most once per interval: at once when idle, else once more when the interval ends. */
export function throttle(action: () => void, interval: number): { (): void; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = false;
  const fire = (): void => {
    pending = false;
    action();
    timer = setTimeout(() => {
      timer = undefined;
      if (pending) fire();
    }, interval);
  };
  const call = (): void => {
    if (timer === undefined) fire();
    else pending = true;
  };
  call.cancel = (): void => {
    pending = false;
    clearTimeout(timer);
    timer = undefined;
  };
  return call;
}

export const RUN_STATUS_LABEL: Record<SwarmRunStatusV2, string> = {
  planning: 'Planning',
  working: 'Working',
  summing: 'Summing up',
  paused: 'Paused',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
};

export const RUN_DOT: Record<SwarmRunStatusV2, 'idle' | 'running' | 'waiting' | 'failed' | 'done'> = {
  planning: 'running',
  working: 'running',
  summing: 'running',
  paused: 'waiting',
  done: 'done',
  failed: 'failed',
  stopped: 'idle',
};

export const TASK_STATUS_LABEL: Record<SwarmTaskStatusV2, string> = {
  queued: 'Queued',
  running: 'Running',
  checking: 'Checking',
  merging: 'Merging',
  done: 'Done',
  failed: 'Failed',
  uncertain: 'Uncertain',
};

export const TASK_DOT: Record<SwarmTaskStatusV2, 'idle' | 'running' | 'waiting' | 'failed' | 'done'> = {
  queued: 'idle',
  running: 'running',
  checking: 'running',
  merging: 'running',
  done: 'done',
  failed: 'failed',
  uncertain: 'waiting',
};
