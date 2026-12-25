import { hostInvoke, hostListen, type HostInvoke, type HostListen } from './transport';
import { isHarnessId } from '../../../../contracts/harness-identity-v3';
import {
  CHAT_TAIL_EVENT_V1,
  TAIL_MAX_REVIEWERS_V1,
  type TailChangedV1,
  type TailCommandV1,
  type TailErrorCodeV1,
  type TailProjectV1,
  type TailResultV1,
  type TailReviewerV1,
  type TailReviewV1,
  type TailStepV1,
  type TailV1,
} from '../../../../contracts/chat-tail-v1';

export * from '../../../../contracts/chat-tail-v1';

const errorCodes: readonly TailErrorCodeV1[] = ['invalid', 'unknown-session', 'not-allowed', 'no-git', 'reviewer-unsupported', 'commands-refused', 'busy', 'read-only', 'io', 'unavailable'];
const stepOrder: readonly TailStepV1['kind'][] = ['check', 'review', 'commit', 'pr', 'deploy'];
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const maybe = (value: unknown, valid: (value: unknown) => boolean): boolean => value === undefined || valid(value);
const isString = (value: unknown): value is string => typeof value === 'string';
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const time = (value: unknown): value is string => text(value) && Number.isFinite(Date.parse(value));
const oneOf = (value: unknown, values: readonly string[]): boolean => typeof value === 'string' && values.includes(value);

function reviewer(value: unknown): value is TailReviewerV1 {
  return isRecord(value) && isHarnessId(value.harness) && maybe(value.thinkingLevel, text)
    && maybe(value.model, (model) => isRecord(model) && isString(model.provider) && text(model.id) && maybe(model.name, isString));
}

function step(value: unknown): value is TailStepV1 {
  if (!isRecord(value)) return false;
  switch (value.kind) {
    case 'check': return text(value.command);
    case 'review': return Array.isArray(value.reviewers) && value.reviewers.length > 0 && value.reviewers.length <= TAIL_MAX_REVIEWERS_V1 && value.reviewers.every(reviewer);
    case 'commit':
    case 'pr': return true;
    case 'deploy': return text(value.text);
    default: return false;
  }
}

/** Every known step at most once, in the fixed order. */
function steps(value: unknown): value is TailStepV1[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every(step)) return false;
  const ranks = value.map((item: TailStepV1) => stepOrder.indexOf(item.kind));
  return ranks.every((rank, index) => index === 0 || rank > ranks[index - 1]!);
}

function review(value: unknown): value is TailReviewV1 {
  return isRecord(value) && reviewer(value.reviewer) && maybe(value.sessionId, text) && maybe(value.text, isString)
    && oneOf(value.state, ['waiting', 'running', 'approved', 'remarks', 'failed']);
}

export function isTail(value: unknown): value is TailV1 {
  return isRecord(value) && text(value.sessionId) && count(value.revision)
    && oneOf(value.state, ['armed', 'running', 'paused', 'needs-you', 'done', 'stopped'])
    && steps(value.steps) && count(value.step) && value.step <= value.steps.length && count(value.round)
    && maybe(value.activity, (item) => oneOf(item, ['author', 'checking', 'reviewing', 'fixing', 'finishing', 'limit']))
    && maybe(value.reason, (item) => oneOf(item, ['question', 'nothing-changed', 'author-failed', 'author-stopped', 'not-done', 'check-failed', 'check-unavailable', 'remarks-left', 'review-failed', 'deploy', 'restarted', 'unavailable']))
    && Array.isArray(value.reviews) && value.reviews.every(review)
    && maybe(value.check, (item) => isRecord(item) && typeof item.ok === 'boolean' && maybe(item.output, isString))
    && maybe(value.changedFiles, count) && maybe(value.url, text) && maybe(value.resumesAt, time)
    && time(value.startedAt) && maybe(value.endedAt, time);
}

function project(value: unknown): value is TailProjectV1 {
  return isRecord(value) && text(value.workspaceId) && Array.isArray(value.checks) && value.checks.every(text)
    && maybe(value.always, steps) && maybe(value.offer, steps) && maybe(value.last, steps);
}

export function decodeTailResult(value: unknown): TailResultV1 | undefined {
  if (!isRecord(value)) return undefined;
  if (value.type === 'tail' && text(value.sessionId) && maybe(value.tail, (tail) => isTail(tail) && tail.sessionId === value.sessionId)) {
    return { type: 'tail', sessionId: value.sessionId, ...(value.tail === undefined ? {} : { tail: value.tail as TailV1 }) };
  }
  if (value.type === 'tails' && Array.isArray(value.tails) && value.tails.every(isTail)) return { type: 'tails', tails: value.tails };
  if (value.type === 'project' && project(value.project)) return { type: 'project', project: value.project };
  return undefined;
}

export function decodeTailChanged(value: unknown): TailChangedV1 | undefined {
  if (!isRecord(value) || !text(value.sessionId)) return undefined;
  if (value.tail === undefined) return { sessionId: value.sessionId };
  return isTail(value.tail) && value.tail.sessionId === value.sessionId ? { sessionId: value.sessionId, tail: value.tail } : undefined;
}

export class TailOperationError extends Error {
  constructor(readonly code: TailErrorCodeV1, message: string) {
    super(message);
    this.name = 'TailOperationError';
  }
}

function operationError(cause: unknown): TailOperationError {
  if (cause instanceof TailOperationError) return cause;
  let value = cause;
  if (typeof value === 'string') { try { value = JSON.parse(value) as unknown; } catch { value = undefined; } }
  return isRecord(value) && oneOf(value.code, errorCodes) && text(value.message)
    ? new TailOperationError(value.code as TailErrorCodeV1, value.message)
    : new TailOperationError('unavailable', 'Next steps are unavailable right now.');
}

/** What each command must be answered with. */
function answers(command: TailCommandV1, result: TailResultV1): boolean {
  if (command.op === 'list') return result.type === 'tails';
  if ('workspaceId' in command) return result.type === 'project' && result.project.workspaceId === command.workspaceId;
  return result.type === 'tail' && result.sessionId === command.sessionId;
}

export interface TailClient {
  request(command: TailCommandV1): Promise<TailResultV1>;
  onChanged(handler: (event: TailChangedV1) => void): Promise<() => void>;
}

export function createTailClient(invoke: HostInvoke, listen: HostListen): TailClient {
  return {
    async request(command) {
      try {
        const result = decodeTailResult(await invoke<unknown>('chat_tail_command_v1', { command }));
        if (!result || !answers(command, result)) throw new TailOperationError('unavailable', 'The host returned an invalid answer about next steps.');
        return result;
      } catch (cause) {
        throw operationError(cause);
      }
    },
    onChanged(handler) {
      return listen<unknown>(CHAT_TAIL_EVENT_V1, (payload) => {
        const event = decodeTailChanged(payload);
        if (event) handler(event);
      });
    },
  };
}

export const tailHost = createTailClient(hostInvoke, hostListen);
