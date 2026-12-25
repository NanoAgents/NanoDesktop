import type {
  SwarmLevelV2,
  SwarmRowFactV2,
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

/** Whole percents of the level's started attempts by row id; they sum to 100 (largest remainder) or are all 0. */
export function rowActual(facts: readonly SwarmRowFactV2[], level: SwarmLevelV2): Record<string, number> {
  const rows = facts.filter((fact) => fact.level === level);
  const total = rows.reduce((sum, fact) => sum + fact.started, 0);
  if (total === 0) return Object.fromEntries(rows.map((fact) => [fact.rowId, 0]));
  const parts = rows.map((fact) => ({ id: fact.rowId, floor: Math.floor((fact.started * 100) / total), rest: (fact.started * 100) % total }));
  let left = 100 - parts.reduce((sum, part) => sum + part.floor, 0);
  for (const part of [...parts].sort((a, b) => b.rest - a.rest)) {
    if (left === 0) break;
    part.floor += 1;
    left -= 1;
  }
  return Object.fromEntries(parts.map((part) => [part.id, part.floor]));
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
