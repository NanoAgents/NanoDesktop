import { hostInvoke, hostListen, type HostInvoke, type HostListen } from './transport';
import {
  SWARM_CHANGED_EVENT_V1,
  SWARM_PROTOCOL,
  type SwarmChangedEventV1,
  type SwarmCommandV1,
  type SwarmErrorCodeV1,
  type SwarmResultV1,
  type SwarmRunSummaryV1,
  type SwarmRunV1,
} from '../../../../contracts/swarm-v1';
import { isRecord } from './sessionToolErrors';

export type * from '../../../../contracts/swarm-v1';
export {
  MAX_SWARM_ATTEMPTS,
  MAX_SWARM_CONCURRENT,
  MAX_SWARM_SHARE,
  MAX_SWARM_TASKS,
  SWARM_CHANGED_EVENT_V1,
  SWARM_PROTOCOL,
} from '../../../../contracts/swarm-v1';

export const SWARM_ERROR_CODES = [
  'SAFE_MODE',
  'INVALID_ARGUMENT',
  'NOT_FOUND',
  'CONFLICT',
  'NOT_TRUSTED',
  'IO_ERROR',
  'GIT_FAILED',
  'APPLY_CONFLICT',
  'LEAD_FAILED',
  'SIGN_IN_REQUIRED',
  'unknown',
] as const satisfies readonly (SwarmErrorCodeV1 | 'unknown')[];

export type SwarmErrorCode = (typeof SWARM_ERROR_CODES)[number];

export class SwarmError extends Error {
  constructor(readonly code: SwarmErrorCode) {
    super(`swarm:${code}`);
    this.name = 'SwarmError';
  }
}

/** Maps a rejected invoke (object or JSON string) to a typed error. */
export function swarmError(cause: unknown): SwarmError {
  if (cause instanceof SwarmError) return cause;
  let value: unknown = cause;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      value = undefined;
    }
  }
  const code = isRecord(value) ? value.code : undefined;
  return new SwarmError(SWARM_ERROR_CODES.find((item) => item === code) ?? 'unknown');
}

const ERROR_TEXT: Readonly<Record<SwarmErrorCode, string>> = {
  SAFE_MODE: 'Safe mode is on: swarms cannot change.',
  INVALID_ARGUMENT: 'Check the swarm settings.',
  NOT_FOUND: 'This swarm no longer exists.',
  CONFLICT: 'The swarm has changed. Try again.',
  NOT_TRUSTED: 'Trust this project first.',
  IO_ERROR: 'The swarm could not be saved.',
  GIT_FAILED: 'Git could not complete the operation.',
  APPLY_CONFLICT: 'The project has changed. Nothing was added.',
  LEAD_FAILED: 'The lead did not finish.',
  SIGN_IN_REQUIRED: 'Sign in to the agent first.',
  unknown: 'The swarm request failed.',
};

/** English locale key of a short sentence for the failure. */
export function swarmErrorText(error: unknown): string {
  return ERROR_TEXT[swarmError(error).code];
}

const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const every = (value: unknown, test: (item: Record<string, unknown>) => boolean): boolean =>
  Array.isArray(value) && value.every((item) => isRecord(item) && test(item));

const isRecipe = (value: unknown): boolean => isRecord(value) && Array.isArray(value.work) && Array.isArray(value.strong) && Array.isArray(value.check);

function isSummary(value: Record<string, unknown>): boolean {
  return text(value.id) && text(value.workspaceId) && typeof value.title === 'string' && text(value.status) && count(value.done) && count(value.total);
}

function isRun(value: unknown): boolean {
  return isRecord(value)
    && isSummary(value)
    && count(value.revision)
    && typeof value.goal === 'string'
    && isRecipe(value.recipe)
    && every(value.tasks, (task) => text(task.id) && typeof task.title === 'string' && text(task.status))
    && every(value.rows, (row) => text(row.level) && text(row.rowId))
    && count(value.running);
}

export function decodeSwarmResult(value: unknown): SwarmResultV1 | undefined {
  if (!isRecord(value)) return undefined;
  const valid = (() => {
    switch (value.type) {
      case 'recipes':
        return every(value.recipes, (item) => text(item.id) && text(item.name) && isRecipe(item.recipe));
      case 'check':
        return every(value.problems, (item) => text(item.code));
      case 'runs':
        return every(value.runs, isSummary);
      case 'run':
        return isRun(value.run);
      case 'task':
        return isRecord(value.detail) && isRecord(value.detail.task) && text(value.detail.task.id)
          && typeof value.detail.brief === 'string' && every(value.detail.attempts, (item) => text(item.id) && text(item.outcome));
      case 'ok':
        return true;
      default:
        return false;
    }
  })();
  return valid ? (value as unknown as SwarmResultV1) : undefined;
}

export function decodeSwarmChanged(value: unknown): SwarmChangedEventV1 | undefined {
  if (!isRecord(value) || value.protocol !== SWARM_PROTOCOL || !text(value.runId) || !text(value.workspaceId) || !count(value.revision)) return undefined;
  return value as unknown as SwarmChangedEventV1;
}

export interface SwarmClient {
  request(command: SwarmCommandV1): Promise<SwarmResultV1>;
  /** Subscribes to `piui://swarm-changed-v1`; malformed payloads are dropped. */
  onChanged(listener: (event: SwarmChangedEventV1) => void): Promise<() => void>;
}

export function createSwarmClient(invoke: HostInvoke, listen: HostListen): SwarmClient {
  return {
    async request(command) {
      let result: unknown;
      try {
        result = await invoke<unknown>('swarm_command_v1', { command });
      } catch (error) {
        throw swarmError(error);
      }
      const decoded = decodeSwarmResult(result);
      if (decoded === undefined) throw new SwarmError('unknown');
      return decoded;
    },
    onChanged(listener) {
      return listen<unknown>(SWARM_CHANGED_EVENT_V1, (payload) => {
        const event = decodeSwarmChanged(payload);
        if (event !== undefined) listener(event);
      });
    },
  };
}

export const swarmHost: SwarmClient = createSwarmClient(
  (command, args) => hostInvoke(command, args),
  (channel, handler) => hostListen(channel, handler),
);

export async function swarmRun(runId: string): Promise<SwarmRunV1> {
  const result = await swarmHost.request({ type: 'run', runId });
  if (result.type !== 'run') throw new SwarmError('unknown');
  return result.run;
}

export async function swarmRuns(workspaceId: string | undefined): Promise<SwarmRunSummaryV1[]> {
  const result = await swarmHost.request({ type: 'runs', ...(workspaceId ? { workspaceId } : {}) });
  if (result.type !== 'runs') throw new SwarmError('unknown');
  return result.runs;
}
